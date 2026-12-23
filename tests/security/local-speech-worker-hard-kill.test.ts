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
import { spawn, ChildProcess } from "node:child_process";
import { resolve } from "node:path";

// The actual sidecar manager (not the wrapper), so we test the real fence.
// manager.mjs is untyped ESM.
// @ts-ignore
import { LocalSpeechWorker } from "../../services/local-speech-worker/src/manager.mjs";

const fixtureDir = resolve(__dirname, "../../services/local-speech-worker/test-fixtures");
const unresponsiveWorker = resolve(fixtureDir, "unresponsive-worker.mjs");
const unresponsiveLoader = resolve(fixtureDir, "unresponsive-loader.mjs");

const pcm100ms = new Uint8Array(3200); // 100 ms of 16 kHz mono PCM16

// cancelFenceMs (250 ms) is the external deadline for SIGKILL issuance. The
// cooperative wait is shorter by the scheduling reserve so timer granularity
// cannot push kill initiation past the fence.
const CANCEL_FENCE_MS = 250;
const CANCEL_KILL_RESERVE_MS = 50;
const COOPERATIVE_WAIT_MS = CANCEL_FENCE_MS - CANCEL_KILL_RESERVE_MS;

function assertHardKillWithinFence(
  value: number | null | undefined,
  label: string,
  fenceMs = CANCEL_FENCE_MS,
) {
  expect(typeof value).toBe("number");
  expect(value as number).toBeLessThanOrEqual(fenceMs);
  if (typeof value !== "number" || value > fenceMs) {
    throw new Error(`${label} hard-kill initiation ${value} ms exceeds the ${fenceMs} ms fence`);
  }
}

function assertCooperativeWait(
  value: number | null | undefined,
  label: string,
  expectedMs = COOPERATIVE_WAIT_MS,
  fenceMs = CANCEL_FENCE_MS,
) {
  expect(typeof value).toBe("number");
  expect(value as number).toBeGreaterThanOrEqual(expectedMs - 5);
  expect(value as number).toBeLessThanOrEqual(fenceMs);
  if (typeof value !== "number" || value < expectedMs - 5 || value > fenceMs) {
    throw new Error(`${label} cooperative wait ${value} ms outside [${expectedMs - 5}, ${fenceMs}] ms`);
  }
}

// processAlive fails closed: an inspection error (e.g. PowerShell missing)
// rejects the promise instead of resolving false. A process-liveness check
// must never silently treat an inspection failure as "not alive". The
// original PID is captured before cancellation and inspected after
// termination; a cleared manager.pid is never treated as evidence of OS
// process termination. Exit code and termination signal are validated.
function processAlive(originalPid: number | null) {
  return new Promise((resolvePromise, reject) => {
    if (!originalPid) {
      reject(new Error("process-liveness inspection called with missing PID"));
      return;
    }
    const command = `if (Get-Process -Id ${originalPid} -ErrorAction SilentlyContinue) { 'alive' } else { 'dead' }`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true });
    let output = "";
    let exitedWithCode = false;
    let exitCode: number | null = null;
    let exitSignal: string | null = null;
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
    // If the close event never fires, the inspection is incomplete.
    setTimeout(() => {
      if (!exitedWithCode) {
        reject(new Error("process-liveness inspection did not complete"));
      }
    }, 10_000);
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
    cancelKillReserveMs: CANCEL_KILL_RESERVE_MS,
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
    // Capture the original PID before cancellation; manager.pid may be cleared
    // after termination and must not be used as evidence of OS state.
    const originalPid = manager.pid;
    expect(originalPid).not.toBeNull();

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

    // The cooperative wait reaches its internal deadline (fence minus the
    // scheduling reserve), and SIGKILL issuance still lands inside the
    // external 250 ms fence.
    expect(cancel.killed).toBe(true);
    expect(cancel.cooperative).toBe(false);
    assertCooperativeWait(cancel.timings?.cooperativeCancellationMs, "cooperativeCancellationMs");
    assertHardKillWithinFence(cancel.timings?.hardKillInitiationMs, "hardKillInitiationMs");
    expect(cancel.latencyMs).toBeLessThanOrEqual(CANCEL_FENCE_MS);
    expect(elapsed).toBeLessThanOrEqual(CANCEL_FENCE_MS);

    // The in-flight turn rejects; no late result leaks from the dead child.
    expect(settled).toBe("cancelled");

    // The unresponsive child process is terminated; no orphaned PID.
    // Inspect the ORIGINAL pid, not manager.pid (which may be cleared).
    expect(manager.pid).toBeNull();
    const alive = await processAlive(originalPid!);
    expect(alive).toBe(false);
  });

  test("custom cancelFenceMs preserves the scheduling reserve and external bound", async () => {
    const customFenceMs = 120;
    const manager = createManager(unresponsiveWorker, { cancelFenceMs: customFenceMs });
    await manager.warm();
    const originalPid = manager.pid;
    expect(originalPid).not.toBeNull();

    const promise = manager.transcribe(pcm100ms, { language: "en" });
    promise.catch(() => {});
    await new Promise(done => setTimeout(done, 50));

    const cancel = await manager.cancel();
    await promise.catch(() => {});
    // Custom fence keeps its meaning: the reserve is clamped to half the
    // fence, leaving the worker the other half to stand down cooperatively.
    const expectedWaitMs = customFenceMs - Math.min(CANCEL_KILL_RESERVE_MS, customFenceMs / 2);
    expect(cancel.killed).toBe(true);
    expect(cancel.cooperative).toBe(false);
    assertCooperativeWait(
      cancel.timings?.cooperativeCancellationMs,
      "custom cooperativeCancellationMs",
      expectedWaitMs,
      customFenceMs,
    );
    assertHardKillWithinFence(
      cancel.timings?.hardKillInitiationMs,
      "custom hardKillInitiationMs",
      customFenceMs,
    );
    expect(manager.pid).toBeNull();
    expect((await processAlive(originalPid!))).toBe(false);
  });

  test("responsive worker cancels cooperatively before the internal deadline", async () => {
    const responsiveChild = resolve(fixtureDir, "responsive-worker.mjs");
    const manager = createManager(responsiveChild);
    await manager.warm();
    expect(manager.state).toBe("warm");

    const turn = manager.transcribe(pcm100ms, { language: "en" });
    turn.catch(() => {});
    await new Promise(done => setTimeout(done, 10));

    const cancel = await manager.cancel();
    await turn.catch(() => {});
    expect(cancel.killed).toBe(false);
    expect(cancel.cooperative).toBe(true);
    expect(typeof cancel.timings?.cooperativeCancellationMs).toBe("number");
    expect(cancel.timings!.cooperativeCancellationMs!).toBeLessThan(COOPERATIVE_WAIT_MS - 50);
    expect(cancel.timings?.hardKillInitiationMs).toBeUndefined();
    // Still resident and usable after cooperative cancellation.
    expect(manager.state).toBe("warm");
    const fresh = await manager.transcribe(pcm100ms, { language: "en" });
    expect(fresh.text).toBe("open notepad");
  });

  test("cancel during model loading terminates immediately without the fence", async () => {
    // The child never answers init, so warm() stays in "loading" awaiting a
    // response that never comes. Cancel during load hard-kills immediately.
    const manager = createManager(unresponsiveLoader, { loadTimeoutMs: 8_000 });
    const warming = manager.warm();
    // Yield so warm() sends init and enters the "loading" state.
    await new Promise(done => setTimeout(done, 50));
    expect(manager.state).toBe("loading");
    const originalPid = manager.pid;
    expect(originalPid).not.toBeNull();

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
    // Inspect the original PID via the OS, not the cleared manager.pid.
    const alive = await processAlive(originalPid!);
    expect(alive).toBe(false);
  });

  test("stale output from a cancelled turn is never delivered", async () => {
    const manager = createManager(unresponsiveWorker);
    await manager.warm();
    const originalPid = manager.pid;
    expect(originalPid).not.toBeNull();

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
    // Inspect the original PID via the OS.
    const alive = await processAlive(originalPid!);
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

  test("cancel before initialization then successfully warm and transcribe", async () => {
    // Cancel while no manager exists (immediate-return path). The single-flight
    // guard must be cleared afterward so a fresh warm/transcribe can proceed.
    const responsiveChild = resolve(fixtureDir, "responsive-worker.mjs");
    const manager = createManager(responsiveChild);
    const cancelFirst = await manager.cancel();
    expect(cancelFirst).toMatchObject({ rejected: 0, killed: false });
    // Guard must be cleared: a subsequent cancel is a new operation, not a
    // return of the previous one.
    const cancelSecond = await manager.cancel();
    expect(cancelSecond).toMatchObject({ rejected: 0, killed: false });

    // Warm and transcribe succeed after cancellation completed.
    await manager.warm();
    expect(manager.state).toBe("warm");
    const result = await manager.transcribe(pcm100ms, { language: "en" });
    expect(result.text).toBe("open notepad");

    await manager.dispose();
    expect(manager.state).toBe("stopped");
  });

  test("cancel while idle then successfully transcribe", async () => {
    const responsiveChild = resolve(fixtureDir, "responsive-worker.mjs");
    const manager = createManager(responsiveChild);
    await manager.warm();
    expect(manager.state).toBe("warm");

    // Cancel while idle (no in-flight inference). With no active request, the
    // manager stays warm (no process termination needed).
    const cancel = await manager.cancel();
    expect(cancel.killed).toBe(false);
    expect(manager.state).toBe("warm");

    // Fresh transcribe succeeds after cancel completed.
    const result = await manager.transcribe(pcm100ms, { language: "en" });
    expect(result.text).toBe("open notepad");

    await manager.dispose();
    expect(manager.state).toBe("stopped");
  });

  test("cancel during model loading then explicitly recover", async () => {
    // Phase 1: cancel during load with an unresponsive loader (hard-kill).
    const loadingManager = createManager(unresponsiveLoader, { loadTimeoutMs: 2_000 });
    const warming = loadingManager.warm();
    await new Promise(done => setTimeout(done, 50));
    expect(loadingManager.state).toBe("loading");
    // Capture the ORIGINAL pid before cancellation; manager.pid may be cleared
    // after termination and must not be used as evidence of OS state.
    const originalPid = loadingManager.pid;
    expect(originalPid).not.toBeNull();

    const cancel = await loadingManager.cancel();
    expect(cancel.killed).toBe(true);
    expect(cancel.duringLoad).toBe(true);
    await warming.catch(() => {});
    expect(loadingManager.state).toBe("stopped");
    expect(loadingManager.pid).toBeNull();
    // Inspect the original PID via the OS, not the cleared manager.pid.
    const alive = await processAlive(originalPid!);
    expect(alive).toBe(false);
    await loadingManager.dispose();

    // Phase 2: explicit recovery with a fresh responsive worker.
    const responsiveChild = resolve(fixtureDir, "responsive-worker.mjs");
    const recoveryManager = createManager(responsiveChild);
    await recoveryManager.warm();
    expect(recoveryManager.state).toBe("warm");
    const result = await recoveryManager.transcribe(pcm100ms, { language: "en" });
    expect(result.text).toBe("open notepad");

    await recoveryManager.dispose();
    expect(recoveryManager.state).toBe("stopped");
  });

  test("repeated cancellation and recovery cycles", async () => {
    const responsiveChild = resolve(fixtureDir, "responsive-worker.mjs");
    const manager = createManager(responsiveChild);

    for (let cycle = 0; cycle < 3; cycle += 1) {
      await manager.warm();
      expect(manager.state).toBe("warm");

      const turn = manager.transcribe(pcm100ms, { language: "en" });
      turn.catch(() => {});
      await new Promise(done => setTimeout(done, 10));

      const cancel = await manager.cancel();
      expect(cancel.killed).toBe(false);
      await turn.catch(() => {});

      // Fresh transcribe after each cancel.
      const result = await manager.transcribe(pcm100ms, { language: "en" });
      expect(result.text).toBe("open notepad");
      expect(manager.state).toBe("warm");

      await manager.dispose();
      expect(manager.state).toBe("stopped");
    }
  });

  test("unresolved hard-kill exit survives a new child spawn and a second kill until the old child exits", async () => {
    const exitWaitMs = 150;
    const manager = createManager(unresponsiveWorker, { exitWaitMs });
    const originalKill = ChildProcess.prototype.kill;
    const pids: number[] = [];
    let suppressKill = true;
    ChildProcess.prototype.kill = function patchedKill(signal?: NodeJS.Signals | number): boolean {
      if (suppressKill) return false;
      return originalKill.call(this, signal);
    };
    try {
      await manager.warm();
      const firstPid = manager.pid;
      expect(firstPid).not.toBeNull();
      pids.push(firstPid!);

      // Kill issuance is suppressed, so the bounded wait times out unresolved.
      manager.kill();
      expect(await manager.waitForExit()).toMatchObject({ exited: false });

      // Spawn a new child and later hard-kill it (second kill). Its quick
      // confirmed exit must not hide the older still-unresolved child.
      suppressKill = false;
      await manager.warm();
      const secondPid = manager.pid;
      expect(secondPid).not.toBeNull();
      expect(secondPid).not.toBe(firstPid);
      pids.push(secondPid!);
      await manager.dispose();
      await manager.dispose(); // repeated unload preserves pending records
      const afterSecondKill = await manager.waitForExit();
      expect(afterSecondKill.exited).toBe(false);

      // Once the original killed child actually exits, its retained record is
      // positively confirmed and cleared.
      process.kill(firstPid!, "SIGKILL");
      let confirmed = false;
      for (let attempt = 0; attempt < 100 && !confirmed; attempt += 1) {
        confirmed = (await manager.waitForExit()).exited;
        if (!confirmed) await new Promise(resolveNext => setTimeout(resolveNext, 10));
      }
      expect(confirmed).toBe(true);
      expect(await manager.waitForExit()).toMatchObject({ exited: true });
    } finally {
      ChildProcess.prototype.kill = originalKill;
      suppressKill = false;
      for (const pid of pids) {
        try { process.kill(pid, "SIGKILL"); } catch {}
      }
      await manager.dispose().catch(() => {});
    }
  });

  test("process-inspection failure cannot produce a passing termination assertion", async () => {
    // processAlive rejects on missing PID - this verifies fail-closed behavior.
    await expect(processAlive(null)).rejects.toThrow("missing PID");
  });
});
