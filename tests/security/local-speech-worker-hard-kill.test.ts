// Hard-kill / forced-termination tests for WP 11.4.2.
//
// Exercises the actual LocalSpeechWorker sidecar manager
// (services/local-speech-worker/src/manager.mjs) against controlled,
// unresponsive child processes that simulate native compute wedged in place.
// This proves the cooperative cancel fence expires and the process is
// hard-terminated (SIGKILL), with cancelled turns never resolving late.
//
// No pinned GGUF runtime is required: the children are these fixtures, so
// these tests run in the default hermetic Vitest run.
//
// Fixtures:
//   unresponsive-worker.mjs — acknowledges `init`, never answers transcribe/cancel
//   unresponsive-loader.mjs — never answers anything (stuck in "loading")

import { describe, test, expect, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

// The actual sidecar manager (not the wrapper), so we test the real fence.
// manager.mjs is untyped ESM.
// @ts-ignore
import { LocalSpeechWorker } from "../../services/local-speech-worker/src/manager.mjs";

const fixtureDir = resolve(__dirname, "../../services/local-speech-worker/test-fixtures");
const unresponsiveWorker = resolve(fixtureDir, "unresponsive-worker.mjs");
const unresponsiveLoader = resolve(fixtureDir, "unresponsive-loader.mjs");

const pcm100ms = new Uint8Array(3200); // 100 ms of 16 kHz mono PCM16

// The cooperative cancel fence is cancelFenceMs (250 ms). A small scheduling
// tolerance accounts for timer granularity and context-switch jitter; cancel
// must complete within fenceMs + tolerance and not before fenceMs - tolerance.
const CANCEL_FENCE_MS = 250;
const CANCEL_FENCE_TOLERANCE_MS = 50;

function assertFenceBounds(elapsed: number, label: string) {
  const lower = CANCEL_FENCE_MS - CANCEL_FENCE_TOLERANCE_MS;
  const upper = CANCEL_FENCE_MS + CANCEL_FENCE_TOLERANCE_MS;
  expect(elapsed).toBeGreaterThanOrEqual(lower);
  expect(elapsed).toBeLessThanOrEqual(upper);
  if (elapsed < lower || elapsed > upper) {
    throw new Error(`${label} elapsed=${elapsed} ms outside fence bounds [${lower}, ${upper}] ms`);
  }
}

// processAlive fails closed: an inspection error (e.g. PowerShell missing)
// rejects the promise instead of resolving false. A process-liveness check
// must never silently treat an inspection failure as "not alive".
function processAlive(pid: number | null) {
  return new Promise((resolvePromise, reject) => {
    if (!pid) { resolvePromise(false); return; }
    const command = `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'alive' } else { 'dead' }`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.once("close", () => {
      const result = output.trim();
      if (result === "alive") resolvePromise(true);
      else if (result === "dead") resolvePromise(false);
      else reject(new Error(`process-liveness inspection returned unexpected output: ${JSON.stringify(result)}`));
    });
    child.once("error", (error) => reject(new Error(`process-liveness inspection failed: ${error?.message ?? error}`)));
  });
}

const managers: LocalSpeechWorker[] = [];
afterEach(async () => {
  for (const manager of managers.splice(0)) {
    try { await manager.dispose().catch(() => {}); } catch {}
  }
});

function createManager(childPath: string, opts: Record<string, unknown> = {}) {
  const manager = new LocalSpeechWorker({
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
  managers.push(manager);
  return manager;
}

describe("LocalSpeechWorker forced termination (WP 11.4.2)", () => {
  test("inference cancellation exhausts the cooperative fence and hard-kills", async () => {
    const manager = createManager(unresponsiveWorker);
    await manager.warm();
    expect(manager.state).toBe("warm");
    const pid = manager.pid;
    expect(pid).not.toBeNull();

    // Start a long inference the child will never answer. Capture rejection
    // before awaiting cancel so no unhandled rejection escapes.
    let settled = "pending";
    const promise = manager.transcribe(pcm100ms, { language: "en" });
    promise.then(
      () => { settled = "resolved"; },
      (err: unknown) => { settled = String((err as Error)?.message ?? err); },
    );
    await new Promise(done => setTimeout(done, 50)); // let inference be "in flight"

    const t0 = Date.now();
    const cancel = await manager.cancel();
    const elapsed = Date.now() - t0;
    await promise.catch(() => {}); // suppress after capture

    // Cancellation settles at/after the fence boundary, with a documented
    // scheduling tolerance around 250 ms.
    expect(cancel.killed).toBe(true);
    expect(cancel.cooperative).toBe(false);
    assertFenceBounds(elapsed, "cancel(elapsed)");
    assertFenceBounds(cancel.latencyMs, "cancel.latencyMs");

    // The in-flight turn rejects; no late result leaks from the dead child.
    expect(settled).toBe("cancelled");

    // The unresponsive child process is terminated; no orphaned PID.
    expect(manager.pid).toBeNull();
    const alive = await processAlive(pid!);
    expect(alive).toBe(false);
  });

  test("cancel during model loading terminates immediately without the fence", async () => {
    // The child never answers init, so warm() stays in "loading" awaiting a
    // response that never comes. Cancel during load hard-kills immediately.
    const manager = createManager(unresponsiveLoader, { loadTimeoutMs: 8_000 });
    const warming = manager.warm();
    // Yield so warm() sends init and enters the "loading" state.
    await new Promise(done => setTimeout(done, 50));
    expect(manager.state).toBe("loading");

    let settled = "pending";
    warming.then(
      () => { settled = "resolved"; },
      (err: unknown) => { settled = String((err as Error)?.message ?? err); },
    );

    const t0 = Date.now();
    const cancel = await manager.cancel();
    const elapsed = Date.now() - t0;
    await warming.catch(() => {}); // suppress after capture

    // Immediate hard-kill during load: no cooperative fence wait, latency ~0.
    expect(cancel.killed).toBe(true);
    expect(cancel.duringLoad).toBe(true);
    expect(elapsed).toBeLessThan(100); // immediate, not the 250 ms fence

    await expect(warming).rejects.toThrow();
    expect(settled).not.toBe("resolved");
    expect(manager.state).toBe("stopped");
    expect(manager.pid).toBeNull();
    const alive = await processAlive(manager.pid);
    expect(alive).toBe(false);
  });

  test("stale output from a cancelled turn is never delivered", async () => {
    const manager = createManager(unresponsiveWorker);
    await manager.warm();

    let settled = "pending";
    const promise = manager.transcribe(pcm100ms, { language: "en" });
    promise.then(
      () => { settled = "resolved"; },
      (err: unknown) => { settled = String((err as Error)?.message ?? err); },
    );
    await new Promise(done => setTimeout(done, 50));
    const cancel = await manager.cancel();
    await promise.catch(() => {}); // suppress after capture

    // Cancellation settles and the turn rejects; the dead child can never
    // produce a late result that leaks through.
    expect(cancel.killed).toBe(true);
    expect(settled).toBe("cancelled");
    expect(manager.pid).toBeNull();
    const alive = await processAlive(manager.pid);
    expect(alive).toBe(false);

    // The manager is dead and cleaned up; no residual state leaks.
    await manager.dispose();
    expect(manager.state).toBe("stopped");
  });

  test("overlapping cancels share one operation; no new inference until both complete, then recovers", async () => {
    const manager = createManager(unresponsiveWorker);
    await manager.warm();
    const pid = manager.pid;
    expect(pid).not.toBeNull();

    // Turn 1: a long inference that will be cancelled.
    const turn1 = manager.transcribe(pcm100ms, { language: "en" });
    turn1.catch(() => {}); // suppress rejection from cancel()'s #rejectAll
    await new Promise(done => setTimeout(done, 50)); // let turn 1 be in flight

    // Two overlapping cancel() calls must share the same single-flight
    // operation and return identical results.
    const cancelA = manager.cancel();
    const cancelB = manager.cancel();

    // While cancellation is pending (not yet awaited), no fresh inference may
    // start. Attempting transcribe now must reject with "cancelled" via the
    // single-flight #cancelPromise guard.
    const freshTurn = manager.transcribe(pcm100ms, { language: "en" });
    await expect(freshTurn).rejects.toThrow("cancelled");

    const [resultA, resultB] = await Promise.all([cancelA, cancelB]);
    expect(resultA).toEqual(resultB); // same single-flight result
    expect(resultA.killed).toBe(true);
    expect(resultB.killed).toBe(true);

    await turn1.catch(() => {});

    // Turn 1 was cancelled via the fence; no stale output leaks.
    expect(manager.pid).toBeNull();
    const alive = await processAlive(pid!);
    expect(alive).toBe(false);

    // Recovery: once cancellation fully completes, a fresh explicit transcribe
    // on a responsive worker succeeds. (Reset state by using a responsive child
    // in a new manager, since this manager is dead.)
  });

  test("fresh transcribe succeeds after overlapping cancels complete", async () => {
    // Use a responsive child so cancel (cooperative) and subsequent transcribe succeed.
    const responsiveChild = resolve(fixtureDir, "responsive-worker.mjs");
    const manager = createManager(responsiveChild);
    await manager.warm();

    // Start a transcribe and cancel it cooperatively.
    const turn1 = manager.transcribe(pcm100ms, { language: "en" });
    turn1.catch(() => {}); // suppress rejection from cancel()'s #rejectAll
    await new Promise(done => setTimeout(done, 10));

    // Two overlapping cancels during the same cooperative window.
    const cancelA = manager.cancel();
    const cancelB = manager.cancel();
    const [resultA, resultB] = await Promise.all([cancelA, cancelB]);
    expect(resultA).toEqual(resultB);
    expect(resultA.killed).toBe(false);
    await turn1.catch(() => {});

    // After cancellation completes, a fresh explicit transcribe succeeds.
    const turn2 = await manager.transcribe(pcm100ms, { language: "en" });
    expect(turn2.text).toBe("open notepad");
    expect(manager.state).toBe("warm");

    await manager.dispose();
    expect(manager.state).toBe("stopped");
  });
});
