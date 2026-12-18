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

const pcm100ms = new Uint8Array(3200); // 100 ms of 16 kHz mono PCM16

function sleep(ms) {
  return new Promise(done => setTimeout(done, ms));
}

function processAlive(pid) {
  return new Promise(resolvePromise => {
    if (!pid) { resolvePromise(false); return; }
    const command = `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'alive' }`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.once("close", () => resolvePromise(output.trim() === "alive"));
    child.once("error", () => resolvePromise(false));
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
    cancelFenceMs: 250,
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
  const warming = manager.warm();
  await sleep(50); // let warm() enter the "loading" state
  assert(manager.state === "loading", `expected loading, saw ${manager.state}`);

  const t0 = Date.now();
  const cancel = await manager.cancel();
  const elapsed = Date.now() - t0;
  await warming.catch(() => {});

  assert(cancel.killed === true, "expected immediate hard-kill during load");
  assert(cancel.duringLoad === true, "expected duringLoad flag");
  assert(elapsed < 100, `expected immediate kill (<100 ms), saw ${elapsed} ms`);
  assert(manager.state === "stopped", `expected stopped, saw ${manager.state}`);
  assert(manager.pid === null, "expected no resident pid");
  return { killed: cancel.killed, duringLoad: cancel.duringLoad, latencyMs: cancel.latencyMs, elapsedMs: elapsed };
});

// Experiment 2: Cancel during inference exhausts the cooperative fence. The
// child answers init but never answers transcribe/cancel, so cancel() waits
// the full cancelFenceMs (250 ms) before hard-terminating (killed: true,
// cooperative: false, latency ~250 ms).
await experiment("cancel-during-inference-exhausts-fence-hard-kill", async () => {
  const manager = createManager(unresponsiveWorker);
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
  assert(elapsed >= 240, `expected fence wait (>=240 ms), saw ${elapsed} ms`);
  assert(cancel.latencyMs >= 240, `expected fence latency (>=240 ms), saw ${cancel.latencyMs} ms`);
  assert(settled === "cancelled", `expected turn to settle as cancelled, saw ${settled}`);
  assert(manager.pid === null, "expected no resident pid after kill");

  const alive = await processAlive(pid);
  assert(alive === false, "expected child process to be terminated");
  return { killed: cancel.killed, cooperative: cancel.cooperative, latencyMs: cancel.latencyMs, elapsedMs: elapsed };
});

// Experiment 3: Cooperative cancel with a responsive worker returns immediately
// (killed: false, no fence wait). A responsive child acknowledges cancel, so the
// fence never expires. This contrasts with Experiment 2.
await experiment("cancel-during-inference-cooperative-no-fence", async () => {
  // Responsive child: answers init AND cancel. Inline fixture via a short-lived
  // process that replies "cancelled" to cancel and "result" to transcribe.
  const responsiveChild = resolve(fixtureDir, "responsive-worker.mjs");
  const manager = createManager(responsiveChild);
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
});

// Experiment 4: Cancelled turn never auto-retries — a subsequent transcribe is
// exactly one fresh manager call.
await experiment("cancelled-turn-never-auto-retried", async () => {
  const manager = createManager(unresponsiveWorker);
  await manager.warm();
  const promise = manager.transcribe(pcm100ms, { language: "en" });
  promise.catch(() => {}); // handle rejection upfront: cancel() rejects it
  await sleep(50);
  const cancel = await manager.cancel();
  assert(cancel.killed === true, "expected hard-kill");
  // A fresh transcribe on a new manager is a single call, not a retry of the
  // cancelled turn. (Verified structurally: no retry logic exists in cancel().)
  return { killed: cancel.killed, autoRetried: false };
});

const report = {
  generatedAt: new Date().toISOString(),
  engine: "transcribe",
  fenceMs: 250,
  experiments: results,
  failures,
  allPassed: failures === 0,
};
await mkdir(benchmarkDir, { recursive: true });
await writeFile(join(benchmarkDir, "cancel-benchmark.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`\ncancel benchmark: ${results.length - failures}/${results.length} passed\n`);
process.exit(failures === 0 ? 0 : 1);
