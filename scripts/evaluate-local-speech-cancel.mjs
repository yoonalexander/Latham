// Cancellation benchmark for WP 11.4.2 / 11.4.4: turn-fenced cancellation and Stop handling.
//
//   node scripts/evaluate-local-speech-cancel.mjs
//
// Each experiment is an assertion against real behaviour, not a narrative. The
// script exits non-zero if any experiment fails, and writes
// `.test-artifacts/speech-benchmark/cancel-benchmark.json` either way.
//
// Two cancellation paths are distinguished:
//   * Immediate model-loading termination - cancel() during warm() (state
//     "loading") hard-kills the process immediately, no cooperative fence wait.
//   * Inference cancellation that exhausts the cooperative fence - cancel()
//     during transcribe() with an unresponsive worker waits
//     `cancelFenceMs - cancelKillReserveMs` (default 200 ms) before
//     hard-terminating (SIGKILL), so kill initiation still lands inside the
//     external 250 ms fence.
//
// Controlled child-process fixtures simulate unresponsive native compute, so
// this benchmark is hermetic and reproducible without the pinned GGUF runtime.
//
// Monotonic timing definitions (performance.now(), except scenarioDurationMs
// which wraps the whole experiment body):
//   scenarioDurationMs        - entire scenario body, start to finish.
//   turnInvalidationMs        - cancel() invocation to the in-flight turn
//                               promise rejecting/observing cancellation
//                               (external; manager's internal synchronous
//                               fence is also recorded in managerTimings).
//   cooperativeCancellationMs - cancel() invocation to cooperative ack, or to
//                               cooperative fence expiry when the worker does
//                               not stand down (null when no cooperative wait
//                               was attempted, e.g. cancel during model load).
//   hardKillInitiationMs      - cancel() invocation to SIGKILL issuance
//                               (null when no hard kill occurred).
//   processExitMs             - SIGKILL issuance to confirmed child process
//                               exit (null when no hard kill occurred).
//   recoveryMs                - cancellation completion to the next explicit,
//                               successful fresh operation (null when no
//                               recovery is part of the scenario).

import { spawn } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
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

const metric = value => (value === null || value === undefined ? null : Number(value.toFixed(2)));

// CANCEL_FENCE_MS is the external hard deadline for SIGKILL issuance. The
// cooperative wait is shorter by CANCEL_KILL_RESERVE_MS so that timer
// granularity and event-loop scheduling cannot push kill initiation past the
// fence. The reserve was sized from measured overshoot (see docs/evaluation.md).
const CANCEL_FENCE_MS = 250;
const CANCEL_KILL_RESERVE_MS = 50;
const COOPERATIVE_WAIT_MS = CANCEL_FENCE_MS - CANCEL_KILL_RESERVE_MS;

// Hard-kill initiation is the acceptance metric: it must never exceed the
// external fence, measured from the unrounded monotonic timing mark.
function assertHardKillWithinFence(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} is missing a hard-kill initiation timing`);
  }
  if (value > CANCEL_FENCE_MS) {
    throw new Error(`${label} hard-kill initiation ${value} ms exceeds the ${CANCEL_FENCE_MS} ms fence`);
  }
}

// The cooperative wait must reach its own deadline (not fire early) and must
// not consume the whole external fence, which is what leaves the reserve.
function assertCooperativeWait(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} is missing a cooperative cancellation timing`);
  }
  if (value < COOPERATIVE_WAIT_MS - 5) {
    throw new Error(`${label} cooperative wait ${value} ms ended before its ${COOPERATIVE_WAIT_MS} ms deadline`);
  }
  if (value > CANCEL_FENCE_MS) {
    throw new Error(`${label} cooperative wait ${value} ms consumed the ${CANCEL_FENCE_MS} ms fence`);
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

// Wraps a cancel() call with an external monotonic observation of when the
// in-flight turn promise observes cancellation.
async function trackTurn(promise) {
  const state = { rejectedAt: null, settled: "pending" };
  promise.then(
    () => { state.settled = "resolved"; },
    () => { state.settled = "cancelled"; state.rejectedAt = performance.now(); },
  );
  return state;
}

const results = [];
let failures = 0;

async function experiment(name, body) {
  const startedAt = performance.now();
  try {
    const detail = await body();
    const scenarioDurationMs = performance.now() - startedAt;
    results.push({ name, ok: true, ms: Math.round(scenarioDurationMs), scenarioDurationMs: metric(scenarioDurationMs), ...detail });
    process.stdout.write(`PASS ${name} (scenario ${metric(scenarioDurationMs)} ms)\n`);
  } catch (error) {
    const scenarioDurationMs = performance.now() - startedAt;
    failures += 1;
    results.push({ name, ok: false, ms: Math.round(scenarioDurationMs), scenarioDurationMs: metric(scenarioDurationMs), error: error.message });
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
    cancelKillReserveMs: CANCEL_KILL_RESERVE_MS,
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
    void warming.catch(() => {});
    await sleep(50); // let warm() enter the "loading" state
    assert(manager.state === "loading", `expected loading, saw ${manager.state}`);
    const originalPid = manager.pid;
    assert(originalPid !== null, "expected a resident pid");

    let warmingRejectedAt = null;
    const warmingObserved = warming.catch(error => {
      warmingRejectedAt = performance.now();
      throw error;
    });
    void warmingObserved.catch(() => {});

    const cancelStartedAt = performance.now();
    const cancel = await manager.cancel();
    const elapsed = performance.now() - cancelStartedAt;
    await warmingObserved.catch(() => {});

    assert(cancel.killed === true, "expected immediate hard-kill during load");
    assert(cancel.duringLoad === true, "expected duringLoad flag");
    assert(elapsed < 100, `expected immediate kill (<100 ms), saw ${elapsed} ms`);
    assert(manager.state === "stopped", `expected stopped, saw ${manager.state}`);
    assert(manager.pid === null, "expected no resident pid (cleared)");

    const turnInvalidationMs = warmingRejectedAt === null ? null : warmingRejectedAt - cancelStartedAt;
    assert(turnInvalidationMs !== null && turnInvalidationMs < 100, `expected immediate turn invalidation, saw ${turnInvalidationMs} ms`);
    const hardKillInitiationMs = cancel.timings?.hardKillInitiationMs ?? null;
    assert(hardKillInitiationMs !== null && hardKillInitiationMs < 100, `expected immediate hard-kill initiation, saw ${hardKillInitiationMs} ms`);
    assertHardKillWithinFence(hardKillInitiationMs, "cancel-during-load");

    const exit = await manager.waitForExit();
    assert(exit.exited === true, "expected hard-killed loader process to be confirmed exited");
    const processExitMs = exit.ms;

    // Inspect the original PID via the OS, not the cleared manager.pid.
    const alive = await processAlive(originalPid);
    assert(alive === false, "expected child process to be terminated");
    return {
      killed: cancel.killed,
      duringLoad: cancel.duringLoad,
      latencyMs: cancel.latencyMs,
      elapsedMs: metric(elapsed),
      turnInvalidationMs: metric(turnInvalidationMs),
      cooperativeCancellationMs: null,
      hardKillInitiationMs: metric(hardKillInitiationMs),
      processExitMs: metric(processExitMs),
      recoveryMs: null,
      managerTimings: cancel.timings ?? null,
    };
  } finally {
    await manager.dispose().catch(() => {});
  }
});

// Experiment 2: Cancel during inference exhausts the cooperative wait. The
// child answers init but never answers transcribe/cancel, so cancel() waits
// the internal deadline (cancelFenceMs - cancelKillReserveMs = 200 ms) before
// hard-terminating (killed: true, cooperative: false), with SIGKILL issuance
// asserted inside the external 250 ms fence. Then an explicit fresh warm()
// recovers.
await experiment("cancel-during-inference-exhausts-fence-hard-kill", async () => {
  const manager = createManager(unresponsiveWorker);
  try {
    await manager.warm();
    assert(manager.state === "warm", `expected warm, saw ${manager.state}`);
    const pid = manager.pid;
    assert(pid !== null, "expected a resident pid");

    const promise = manager.transcribe(pcm100ms, { language: "en" });
    const turn = await trackTurn(promise);
    await sleep(50); // let inference be "in flight"

    const cancelStartedAt = performance.now();
    const cancel = await manager.cancel();
    const elapsed = performance.now() - cancelStartedAt;
    await promise.catch(() => {});

    assert(cancel.killed === true, "expected hard-kill after fence");
    assert(cancel.cooperative === false, "expected cooperative: false after fence");
    assert(turn.settled === "cancelled", `expected turn to settle as cancelled, saw ${turn.settled}`);
    assert(manager.pid === null, "expected no resident pid after kill");

    const turnInvalidationMs = turn.rejectedAt - cancelStartedAt;
    assert(turnInvalidationMs < 100, `expected immediate turn invalidation, saw ${turnInvalidationMs} ms`);
    const cooperativeCancellationMs = cancel.timings?.cooperativeCancellationMs ?? null;
    assertCooperativeWait(cooperativeCancellationMs, "cooperativeCancellationMs");
    const hardKillInitiationMs = cancel.timings?.hardKillInitiationMs ?? null;
    assertHardKillWithinFence(hardKillInitiationMs, "hardKillInitiationMs");
    // cancel() resolves immediately after SIGKILL issuance, so its externally
    // observed completion must also stay inside the fence.
    assert(elapsed <= CANCEL_FENCE_MS, `expected cancel() to complete inside the fence, saw ${elapsed} ms`);
    assert(cancel.latencyMs <= CANCEL_FENCE_MS, `expected cancel latency inside the fence, saw ${cancel.latencyMs} ms`);

    const exit = await manager.waitForExit();
    assert(exit.exited === true, "expected hard-killed worker process to be confirmed exited");
    const processExitMs = exit.ms;

    const alive = await processAlive(pid);
    assert(alive === false, "expected child process to be terminated");

    // Recovery is explicit only: the cancelled turn is never auto-retried, but
    // a fresh warm() call must succeed (the fixture answers init).
    const recoveryStartedAt = performance.now();
    await manager.warm();
    const recoveryMs = performance.now() - recoveryStartedAt;
    assert(manager.state === "warm", `expected warm after explicit recovery, saw ${manager.state}`);

    return {
      killed: cancel.killed,
      cooperative: cancel.cooperative,
      latencyMs: cancel.latencyMs,
      elapsedMs: metric(elapsed),
      turnInvalidationMs: metric(turnInvalidationMs),
      cooperativeCancellationMs: metric(cooperativeCancellationMs),
      hardKillInitiationMs: metric(hardKillInitiationMs),
      processExitMs: metric(processExitMs),
      recoveryMs: metric(recoveryMs),
      managerTimings: cancel.timings ?? null,
    };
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

    const promise = manager.transcribe(pcm100ms, { language: "en" });
    const turn = await trackTurn(promise);
    await sleep(50);

    const cancelStartedAt = performance.now();
    const cancel = await manager.cancel();
    const cancelCompletedAt = performance.now();
    const elapsed = cancelCompletedAt - cancelStartedAt;
    await promise.catch(() => {});

    assert(cancel.killed === false, "expected cooperative cancel, no hard-kill");
    assert(cancel.cooperative === true, "expected cooperative: true");
    assert(elapsed < 100, `expected cooperative cancel (<100 ms), saw ${elapsed} ms`);
    assert(turn.settled === "cancelled", `expected turn to settle as cancelled, saw ${turn.settled}`);

    const turnInvalidationMs = turn.rejectedAt - cancelStartedAt;
    assert(turnInvalidationMs < 100, `expected immediate turn invalidation, saw ${turnInvalidationMs} ms`);
    const cooperativeCancellationMs = cancel.timings?.cooperativeCancellationMs ?? null;
    assert(cooperativeCancellationMs !== null && cooperativeCancellationMs < 100,
      `expected cooperativeCancellationMs <100 ms, saw ${cooperativeCancellationMs} ms`);
    const exit = await manager.waitForExit();
    assert(exit.exited === false, "expected no process termination on cooperative cancel");

    const recoveryStartedAt = performance.now();
    const recovered = await manager.transcribe(pcm100ms, { language: "en" });
    const recoveryMs = performance.now() - recoveryStartedAt;
    assert(recovered.text === "open notepad", `expected recovery transcribe, saw ${recovered.text}`);
    const processExitMs = null;

    return {
      killed: cancel.killed,
      cooperative: cancel.cooperative,
      latencyMs: cancel.latencyMs,
      elapsedMs: metric(elapsed),
      turnInvalidationMs: metric(turnInvalidationMs),
      cooperativeCancellationMs: metric(cooperativeCancellationMs),
      hardKillInitiationMs: null,
      processExitMs,
      recoveryMs: metric(recoveryMs),
      managerTimings: cancel.timings ?? null,
    };
  } finally {
    await manager.dispose().catch(() => {});
  }
});

// Experiment 4: Cancelled turn never auto-retries - after a hard-kill cancel
// the manager stays dead with no resident process and no fresh spawn; only an
// explicit caller action could recover it.
await experiment("cancelled-turn-never-auto-retried", async () => {
  const manager = createManager(unresponsiveWorker);
  try {
    await manager.warm();
    const pid = manager.pid;
    const loadsBefore = manager.loads;
    const promise = manager.transcribe(pcm100ms, { language: "en" });
    const turn = await trackTurn(promise);
    promise.catch(() => {}); // handle rejection upfront: cancel() rejects it
    await sleep(50);
    const cancelStartedAt = performance.now();
    const cancel = await manager.cancel();
    assert(cancel.killed === true, "expected hard-kill");
    assert(cancel.cooperative === false, "expected cooperative: false after fence");
    assert(turn.settled === "cancelled", `expected turn cancelled, saw ${turn.settled}`);
    const turnInvalidationMs = turn.rejectedAt - cancelStartedAt;
    assert(turnInvalidationMs < 100, `expected immediate turn invalidation, saw ${turnInvalidationMs} ms`);
    const cooperativeCancellationMs = cancel.timings?.cooperativeCancellationMs ?? null;
    assertCooperativeWait(cooperativeCancellationMs, "no-auto-retry cooperativeCancellationMs");
    const hardKillInitiationMs = cancel.timings?.hardKillInitiationMs ?? null;
    assertHardKillWithinFence(hardKillInitiationMs, "no-auto-retry hardKillInitiationMs");
    const exit = await manager.waitForExit();
    assert(exit.exited === true, "expected hard-killed process exit confirmed");

    // Give any hypothetical retry/restart loop a chance to run, then verify no
    // fresh process, load, or state transition occurred.
    await sleep(150);
    assert(manager.pid === null, "expected no spawned resident process after cancel");
    assert(manager.state === "dead", `expected dead state, saw ${manager.state}`);
    assert(manager.loads === loadsBefore, `expected no automatic reload, loads ${loadsBefore} -> ${manager.loads}`);
    assert((await processAlive(pid)) === false, "expected original process terminated");

    return {
      killed: cancel.killed,
      autoRetried: false,
      residentAfterWait: manager.pid !== null,
      turnInvalidationMs: metric(turnInvalidationMs),
      cooperativeCancellationMs: metric(cancel.timings?.cooperativeCancellationMs ?? null),
      hardKillInitiationMs: metric(cancel.timings?.hardKillInitiationMs ?? null),
      processExitMs: metric(exit.ms),
      recoveryMs: null,
      managerTimings: cancel.timings ?? null,
    };
  } finally {
    await manager.dispose().catch(() => {});
  }
});

// Experiment 5: Overlapping cancels share one single-flight operation; repeated
// sequential cancel cycles are safe; no fresh inference starts until cancellation
// completes; each explicit recovery transcribe succeeds afterward.
await experiment("overlapping-and-repeated-cancels-single-flight-then-recover", async () => {
  const manager = createManager(responsiveWorker);
  try {
    await manager.warm();

    // Cycle 1: two overlapping cancels during the same cooperative window must
    // share the same single-flight operation and return identical results.
    const turn1 = manager.transcribe(pcm100ms, { language: "en" });
    const tracked1 = await trackTurn(turn1);
    await sleep(10);
    const cancel1StartedAt = performance.now();
    const cancelA = manager.cancel();
    const cancelB = manager.cancel();
    const [resultA, resultB] = await Promise.all([cancelA, cancelB]);
    const cancel1CompletedAt = performance.now();
    assert(resultA.killed === resultB.killed, "overlapping cancels must agree on killed");
    assert(resultA.latencyMs === resultB.latencyMs, "overlapping cancels must agree on latencyMs");
    assert(JSON.stringify(resultA.timings ?? null) === JSON.stringify(resultB.timings ?? null),
      "overlapping cancels must agree on timings");
    assert(resultA.killed === false, "expected cooperative cancel, no hard-kill");
    await turn1.catch(() => {});
    assert(tracked1.settled === "cancelled", "expected first turn cancelled");
    const turnInvalidation1 = tracked1.rejectedAt - cancel1StartedAt;

    // Explicit recovery after cycle 1.
    const recovery1StartedAt = performance.now();
    const turn2 = await manager.transcribe(pcm100ms, { language: "en" });
    const recovery1Ms = performance.now() - recovery1StartedAt;
    assert(turn2.text === "open notepad", "expected recovery transcribe to succeed");
    assert(manager.state === "warm", "expected worker back to warm after first recovery");

    // Cycle 2: repeated cancellation on the same manager after recovery.
    const turn3 = manager.transcribe(pcm100ms, { language: "en" });
    const tracked3 = await trackTurn(turn3);
    await sleep(10);
    const cancel2StartedAt = performance.now();
    const cancel2 = await manager.cancel();
    const cancel2CompletedAt = performance.now();
    await turn3.catch(() => {});
    assert(cancel2.killed === false, "expected repeated cooperative cancel");
    assert(cancel2.cooperative === true, "expected repeated cooperative: true");
    assert(tracked3.settled === "cancelled", "expected repeated turn cancelled");
    const turnInvalidation2 = tracked3.rejectedAt - cancel2StartedAt;

    const recovery2StartedAt = performance.now();
    const turn4 = await manager.transcribe(pcm100ms, { language: "en" });
    const recovery2Ms = performance.now() - recovery2StartedAt;
    assert(turn4.text === "open notepad", "expected second recovery transcribe to succeed");
    assert(manager.state === "warm", "expected worker back to warm after second recovery");

    // No inference start is allowed while a cancellation is still pending:
    // verify the completed cancel left no single-flight guard stuck.
    await manager.cancel();
    assert(manager.state === "warm", "expected idle cancel to leave the worker warm");

    const turnInvalidationMs = Math.max(turnInvalidation1, turnInvalidation2);
    const recoveryMs = Math.max(recovery1Ms, recovery2Ms);
    assert(turnInvalidationMs < 100, `expected immediate invalidation, saw ${turnInvalidationMs} ms`);
    assert(recoveryMs < 2000, `expected bounded recovery, saw ${recoveryMs} ms`);

    return {
      killed: resultA.killed,
      autoRetried: false,
      recovered: true,
      latencyMs: resultA.latencyMs,
      cancel1CompletedMs: metric(cancel1CompletedAt - cancel1StartedAt),
      cancel2CompletedMs: metric(cancel2CompletedAt - cancel2StartedAt),
      turnInvalidationMs: metric(turnInvalidationMs),
      cooperativeCancellationMs: metric(Math.max(
        resultA.timings?.cooperativeCancellationMs ?? 0,
        cancel2.timings?.cooperativeCancellationMs ?? 0,
      )),
      hardKillInitiationMs: null,
      processExitMs: null,
      recoveryMs: metric(recoveryMs),
      repeatedCancelTurnInvalidationMs: [metric(turnInvalidation1), metric(turnInvalidation2)],
      recoverySamplesMs: [metric(recovery1Ms), metric(recovery2Ms)],
      managerTimings: resultA.timings ?? null,
    };
  } finally {
    await manager.dispose().catch(() => {});
  }
});

const report = {
  generatedAt: new Date().toISOString(),
  engine: "transcribe",
  clock: "performance.now() monotonic; scenarioDurationMs wraps each scenario",
  fenceMs: CANCEL_FENCE_MS,
  internalCooperativeWaitMs: COOPERATIVE_WAIT_MS,
  killReserveMs: CANCEL_KILL_RESERVE_MS,
  timingDefinitions: {
    scenarioDurationMs: "entire scenario body, start to finish",
    turnInvalidationMs: "cancel() invocation to in-flight turn promise observing cancellation",
    cooperativeCancellationMs: "cancel() invocation to cooperative ack, or to the internal cooperative deadline (fenceMs - killReserveMs) when it expires (null when no cooperative wait was attempted)",
    hardKillInitiationMs: "cancel() invocation to SIGKILL issuance (null when no hard kill occurred); must be <= fenceMs (250 ms)",
    processExitMs: "SIGKILL issuance to confirmed child process exit (null when no hard kill occurred)",
    recoveryMs: "cancellation completion to the next explicit successful fresh operation (null when not applicable); repeated scenario reports the slowest recovery with samples",
  },
  experiments: results,
  failures,
  allPassed: failures === 0,
};
await mkdir(benchmarkDir, { recursive: true });
await writeFile(join(benchmarkDir, "cancel-benchmark.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`\ncancel benchmark: ${results.length - failures}/${results.length} passed\n`);
process.exit(failures === 0 ? 0 : 1);
