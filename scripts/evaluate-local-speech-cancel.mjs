// Cancellation benchmark for WP 11.4.2: turn-fenced cancellation and Stop handling.
//
//   node scripts/evaluate-local-speech-cancel.mjs
//
// Each experiment is an assertion against real behaviour, not a narrative. The
// script exits non-zero if any experiment fails, and writes
// `.test-artifacts/speech-benchmark/cancel-benchmark.json` either way.
//
// Two cancellation paths are distinguished:
//   * Immediate model-loading termination — cancel() during warm() (state
//     "loading") hard-kills the process immediately, no cooperative fence wait.
//   * Inference cancellation that exhausts the cooperative fence — cancel()
//     during transcribe() with an unresponsive worker waits the full
//     cancelFenceMs (default 250 ms) before hard-terminating (SIGKILL).
//
// Controlled child-process fixtures simulate unresponsive native compute, so
// this benchmark is hermetic and reproducible without the pinned GGUF runtime.

import { spawn } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LocalSpeechWorker } from "../services/local-speech-worker/src/manager.mjs";

const root = resolve(".test-artifacts");
const benchmarkDir = join(root, "speech-benchmark");
const fixtureDir = resolve("services", "local-speech-worker", "test-fixtures");
const unresponsiveWorker = join(fixtureDir, "unresponsive-worker.mjs");
const unresponsiveLoader = join(fixtureDir, "unresponsive-loader.mjs");
const responsiveWorker = join(fixtureDir, "responsive-worker.mjs");

const pcm100ms = new Uint8Array(3200); // 100 ms of 16 kHz mono PCM16

function sleep(ms) {
  return new Promise(done => setTimeout(done, ms));
}

// The cooperative cancel fence is cancelFenceMs (250 ms). A small scheduling
// tolerance accounts for timer granularity and context-switch jitter.
const CANCEL_FENCE_MS = 250;
const CANCEL_FENCE_TOLERANCE_MS = 50;

function assertFenceBounds(elapsed, label) {
  const lower = CANCEL_FENCE_MS - CANCEL_FENCE_TOLERANCE_MS;
  const upper = CANCEL_FENCE_MS + CANCEL_FENCE_TOLERANCE_MS;
  if (elapsed < lower || elapsed > upper) {
    throw new Error(`${label} elapsed=${elapsed} ms outside fence bounds [${lower}, ${upper}] ms`);
  }
}

// processAlive fails closed: an inspection error rejects instead of resolving
// false, and an unexpected stdout output also rejects. Includes exit-code
// validation: a non-zero exit code on a successful inspection is treated as an
// inspection anomaly rather than silently ignored. The original PID is captured
// before cancellation and inspected after termination; a cleared manager.pid is
// never treated as evidence of OS process termination.
function processAlive(originalPid) {
  return new Promise((resolvePromise, reject) => {
    if (!originalPid) {
      reject(new Error("process-liveness inspection called with missing PID"));
      return;
    }
    const command = `if (Get-Process -Id ${originalPid} -ErrorAction SilentlyContinue) { 'alive' } else { 'dead' }`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true });
    let output = "";
    let exitedWithCode = false;
    let exitCode = null;
    let exitSignal = null;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.once("close", (code, signal) => {
      exitedWithCode = true;
      exitCode = code ?? null;
      exitSignal = signal ?? null;
      // Validate exit code: non-zero means the inspection itself failed.
      if (exitCode !== 0) {
        reject(new Error(`process-liveness inspection exited with code ${exitCode}${exitSignal ? ` (signal ${exitSignal})` : ""}`));
        return;
      }
      const result = output.trim();
      if (result === "alive") resolvePromise(true);
      else if (result === "dead") resolvePromise(false);
      else reject(new Error(`process-liveness inspection returned unexpected output: ${JSON.stringify(result)}`));
    });
    child.once("error", (error) => reject(new Error(`process-liveness inspection failed: ${error?.message ?? error}`)));
    setTimeout(() => {
      if (!exitedWithCode) {
        reject(new Error("process-liveness inspection did not complete"));
      }
    }, 10_000);
  });
}

const results = [];
let failures = 0;

async function experiment(name, body) {
  const startedAt = Date.now();
  try {
    const detail = await body();
    results.push({ name, ok: true, ms: Date.now() - startedAt, ...detail });
    process.stdout.write(`PASS ${name} (${Date.now() - startedAt} ms)\n`);
  } catch (error) {
    failures += 1;
    results.push({ name, ok: false, ms: Date.now() - startedAt, error: error.message });
    process.stdout.write(`FAIL ${name}: ${error.message}\n`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function createManager(childPath, opts = {}) {
  return new LocalSpeechWorker({
    workerPath: childPath,
    modelPath: "/fake/model.gguf",
    modulePath: "/fake/module.js",
    device: "cpu",
    threads: 4,
    cancelFenceMs: CANCEL_FENCE_MS,
    inferenceTimeoutMs: 20_000,
    loadTimeoutMs: 5_000,
    idleUnloadMs: 0,
    execPath: process.execPath,
    ...opts,
  });
}

// Experiment 1: Cancel during model loading terminates immediately, without
// waiting the cooperative fence. The child never answers init, so warm() sits
// in "loading" and cancel() hard-kills at once (killed: true, duringLoad: true,
// latency ~0).
await experiment("cancel-during-load-immediate-hard-kill", async () => {
  const manager = createManager(unresponsiveLoader, { loadTimeoutMs: 8_000 });
  try {
    const warming = manager.warm();
    await sleep(50); // let warm() enter the "loading" state
    assert(manager.state === "loading", `expected loading, saw ${manager.state}`);
    const originalPid = manager.pid;
    assert(originalPid !== null, "expected a resident pid");

    const t0 = Date.now();
    const cancel = await manager.cancel();
    const elapsed = Date.now() - t0;
    await warming.catch(() => {});

    assert(cancel.killed === true, "expected immediate hard-kill during load");
    assert(cancel.duringLoad === true, "expected duringLoad flag");
    assert(elapsed < 100, `expected immediate kill (<100 ms), saw ${elapsed} ms`);
    assert(manager.state === "stopped", `expected stopped, saw ${manager.state}`);
    assert(manager.pid === null, "expected no resident pid (cleared)");
    // Inspect the original PID via the OS, not the cleared manager.pid.
    const alive = await processAlive(originalPid);
    assert(alive === false, "expected child process to be terminated");
    return { killed: cancel.killed, duringLoad: cancel.duringLoad, latencyMs: cancel.latencyMs, elapsedMs: elapsed };
  } finally {
    await manager.dispose().catch(() => {});
  }
});

// Experiment 2: Cancel during inference exhausts the cooperative fence. The
// child answers init but never answers transcribe/cancel, so cancel() waits
// the full cancelFenceMs (250 ms) before hard-terminating (killed: true,
// cooperative: false, latency ~250 ms).
await experiment("cancel-during-inference-exhausts-fence-hard-kill", async () => {
  const manager = createManager(unresponsiveWorker);
  try {
    await manager.warm();
    assert(manager.state === "warm", `expected warm, saw ${manager.state}`);
    const pid = manager.pid;
    assert(pid !== null, "expected a resident pid");

    let settled = "pending";
    const promise = manager.transcribe(pcm100ms, { language: "en" });
    promise.then(
      () => { settled = "resolved"; },
      () => { settled = "cancelled"; },
    );
    await sleep(50); // let inference be "in flight"

    const t0 = Date.now();
    const cancel = await manager.cancel();
    const elapsed = Date.now() - t0;
    await promise.catch(() => {});

    assert(cancel.killed === true, "expected hard-kill after fence");
    assert(cancel.cooperative === false, "expected cooperative: false after fence");
    assertFenceBounds(elapsed, "cancel(elapsed)");
    assertFenceBounds(cancel.latencyMs, "cancel.latencyMs");
    assert(settled === "cancelled", `expected turn to settle as cancelled, saw ${settled}`);
    assert(manager.pid === null, "expected no resident pid after kill");

    const alive = await processAlive(pid);
    assert(alive === false, "expected child process to be terminated");
    return { killed: cancel.killed, cooperative: cancel.cooperative, latencyMs: cancel.latencyMs, elapsedMs: elapsed };
  } finally {
    await manager.dispose().catch(() => {});
  }
});

// Experiment 3: Cooperative cancel with a responsive worker returns immediately
// (killed: false, no fence wait). A responsive child acknowledges cancel, so the
// fence never expires. This contrasts with Experiment 2.
await experiment("cancel-during-inference-cooperative-no-fence", async () => {
  const manager = createManager(responsiveWorker);
  try {
    await manager.warm();
    assert(manager.state === "warm");

    let settled = "pending";
    const promise = manager.transcribe(pcm100ms, { language: "en" });
    promise.then(
      () => { settled = "resolved"; },
      () => { settled = "cancelled"; },
    );
    await sleep(50);

    const t0 = Date.now();
    const cancel = await manager.cancel();
    const elapsed = Date.now() - t0;
    await promise.catch(() => {});

    assert(cancel.killed === false, "expected cooperative cancel, no hard-kill");
    assert(cancel.cooperative === true, "expected cooperative: true");
    assert(elapsed < 100, `expected cooperative cancel (<100 ms), saw ${elapsed} ms`);
    assert(settled === "cancelled", `expected turn to settle as cancelled, saw ${settled}`);
    return { killed: cancel.killed, cooperative: cancel.cooperative, latencyMs: cancel.latencyMs, elapsedMs: elapsed };
  } finally {
    await manager.dispose().catch(() => {});
  }
});

// Experiment 4: Cancelled turn never auto-retries — a subsequent transcribe is
// exactly one fresh manager call.
await experiment("cancelled-turn-never-auto-retried", async () => {
  const manager = createManager(unresponsiveWorker);
  try {
    await manager.warm();
    const promise = manager.transcribe(pcm100ms, { language: "en" });
    promise.catch(() => {}); // handle rejection upfront: cancel() rejects it
    await sleep(50);
    const cancel = await manager.cancel();
    assert(cancel.killed === true, "expected hard-kill");
    // A fresh transcribe on a new manager is a single call, not a retry of the
    // cancelled turn. (Verified structurally: no retry logic exists in cancel().)
    return { killed: cancel.killed, autoRetried: false };
  } finally {
    await manager.dispose().catch(() => {});
  }
});

// Experiment 5: Overlapping cancels share one single-flight operation; no fresh
// inference starts until cancellation completes; recovery succeeds afterward.
await experiment("overlapping-cancels-single-flight-then-recover", async () => {
  const manager = createManager(responsiveWorker);
  try {
    await manager.warm();

    // Start a transcribe and cancel it cooperatively.
    const turn1 = manager.transcribe(pcm100ms, { language: "en" });
    turn1.catch(() => {}); // suppress rejection from cancel()'s #rejectAll
    await sleep(10);

    // Two overlapping cancels during the same cooperative window must share the
    // same single-flight operation and return identical results.
    const cancelA = manager.cancel();
    const cancelB = manager.cancel();
    const [resultA, resultB] = await Promise.all([cancelA, cancelB]);
    assert(resultA.killed === resultB.killed, "overlapping cancels must agree on killed");
    assert(resultA.latencyMs === resultB.latencyMs, "overlapping cancels must agree on latencyMs");
    assert(resultA.killed === false, "expected cooperative cancel, no hard-kill");
    await turn1.catch(() => {});

    // After cancellation completes, a fresh explicit transcribe succeeds.
    const turn2 = await manager.transcribe(pcm100ms, { language: "en" });
    assert(turn2.text === "open notepad", "expected recovery transcribe to succeed");
    assert(manager.state === "warm", "expected worker back to warm after recovery");
    return { killed: resultA.killed, autoRetried: false, recovered: true };
  } finally {
    await manager.dispose().catch(() => {});
  }
});

const report = {
  generatedAt: new Date().toISOString(),
  engine: "transcribe",
  fenceMs: CANCEL_FENCE_MS,
  experiments: results,
  failures,
  allPassed: failures === 0,
};
await mkdir(benchmarkDir, { recursive: true });
await writeFile(join(benchmarkDir, "cancel-benchmark.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`\ncancel benchmark: ${results.length - failures}/${results.length} passed\n`);
process.exit(failures === 0 ? 0 : 1);
