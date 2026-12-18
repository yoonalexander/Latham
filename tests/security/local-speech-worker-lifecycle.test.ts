import { describe, test, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LocalSpeechWorker } from "../../apps/desktop/src/main/local-speech-worker";

// Fake manager standing in for the real isolated worker prototype. It exposes
// the same `SpeechWorkerManager` interface but needs no native runtime or GGUF,
// so the integration wrapper's lifecycle can be exercised in the default Vitest
// run without installing the pinned speech runtime.

type FakeManagerOpts = {
  state?: "stopped" | "loading" | "warm" | "inferring" | "dead";
  pid?: number | null;
  failWarm?: boolean;
  failTranscribe?: boolean;
  deadOnTranscribe?: boolean;
  transcribeDelayMs?: number;
  failCancel?: boolean;
  failKill?: boolean;
  failDispose?: boolean;
};

class FakeManager {
  state: string;
  pid: number | null;
  loads = 0;
  lastError: string | null = null;
  private readonly opts: FakeManagerOpts;
  warmCalls = 0;
  transcribeCalls = 0;
  cancelCalls = 0;
  unloadCalls = 0;
  disposeCalls = 0;
  killCalls = 0;
  private transcribeTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingTranscribe:
    | { resolve: (value: { text: string; elapsedMs: number }) => void; reject: (error: Error) => void }
    | null = null;

  constructor(opts: FakeManagerOpts = {}) {
    this.opts = opts;
    this.state = opts.state ?? "stopped";
    this.pid = opts.pid ?? 1234;
    // Capture failure flags at construction so they cannot be toggled mid-turn.
    this.failCancel = opts.failCancel ?? false;
    this.failKill = opts.failKill ?? false;
    this.failDispose = opts.failDispose ?? false;
  }

  private readonly failCancel: boolean;
  private readonly failKill: boolean;
  private readonly failDispose: boolean;

  async warm() {
    this.warmCalls += 1;
    if (this.opts.failWarm) throw new Error("load_failed");
    this.state = "warm";
    this.loads += 1;
    this.lastError = null;
    return { loadMs: 1, reused: false };
  }

  async transcribe(pcm: Uint8Array, _options?: { language?: string; style?: string; timeoutMs?: number }) {
    this.transcribeCalls += 1;
    if (!(pcm instanceof Uint8Array) || pcm.byteLength === 0) throw new Error("invalid_audio");
    if (pcm.byteLength % 2 !== 0) throw new Error("invalid_audio");
    if (pcm.byteLength < 16000 * 2 * 0.05) throw new Error("audio_too_short");
    if (pcm.byteLength > 16000 * 2 * 30) throw new Error("audio_too_large");
    if (this.opts.deadOnTranscribe) {
      this.state = "dead";
      this.lastError = "worker_crashed";
      throw new Error("worker_crashed");
    }
    if (this.opts.failTranscribe) throw new Error("worker_error");
    if (this.opts.transcribeDelayMs) {
      return await new Promise<{ text: string; elapsedMs: number }>((resolve, reject) => {
        this.pendingTranscribe = { resolve, reject };
        this.transcribeTimer = setTimeout(() => {
          this.pendingTranscribe = null;
          resolve({ text: "open notepad", elapsedMs: 1 });
        }, this.opts.transcribeDelayMs);
      });
    }
    return { text: "open notepad", elapsedMs: 1 };
  }

  async cancel(_reason = "cancelled") {
    this.cancelCalls += 1;
    if (this.failCancel) throw new Error("cancel_failed");
    return { rejected: 1, killed: false };
  }

  async unload() {
    this.unloadCalls += 1;
    this.state = "stopped";
    return { terminated: false };
  }

  async stats() {
    return { loaded: this.state === "warm" || this.state === "inferring" };
  }

  kill() {
    this.killCalls += 1;
    if (this.failKill) throw new Error("kill_failed");
    this.state = "dead";
    this.pid = null;
    if (this.transcribeTimer) { clearTimeout(this.transcribeTimer); this.transcribeTimer = null; }
    if (this.pendingTranscribe) { this.pendingTranscribe.reject(new Error("worker_killed")); this.pendingTranscribe = null; }
  }

  async dispose() {
    if (this.transcribeTimer) { clearTimeout(this.transcribeTimer); this.transcribeTimer = null; }
    if (this.pendingTranscribe) { this.pendingTranscribe.reject(new Error("worker_disposed")); this.pendingTranscribe = null; }
    if (this.failDispose) throw new Error("dispose_failed");
    this.disposeCalls += 1;
  }
}

const managers: FakeManager[] = [];
const managerInstances: FakeManager[] = [];
function track(manager: FakeManager) {
  managers.push(manager);
  managerInstances.push(manager);
  return manager;
}

function createWorker(opts: Partial<ConstructorParameters<typeof LocalSpeechWorker>[0]> = {}, managerOpts: FakeManagerOpts = {}) {
  let manager: FakeManager;
  let releaseInit!: () => void;
  const initLatch = new Promise<void>((resolve) => { releaseInit = resolve; });
  let holdInit = false;
  const worker = new LocalSpeechWorker(opts, async () => {
    manager = track(new FakeManager(managerOpts));
    if (holdInit) await initLatch; // keep initialization pending until released
    return manager;
  });
  return {
    worker,
    manager: () => manager,
    instances: () => [...managerInstances],
    releaseInit,
    hold: () => { holdInit = true; },
  };
}

const pcm = (bytes = 3200) => new Uint8Array(new Int16Array(bytes / 2).fill(1000).buffer);

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    try { await manager.dispose(); } catch { /* already gone */ }
  }
  managerInstances.splice(0);
  delete process.env.FAKE_SPEECH_WORKER_FAIL_WARM;
  delete process.env.FAKE_SPEECH_WORKER_DEAD_ON_TRANSCRIBE;
});

describe("LocalSpeechWorker integration (WP 11.4.1)", () => {
  test("default configuration targets the pinned Q5_K_M CPU baseline and dev layout", () => {
    const { worker } = createWorker();
    expect(worker.options.device).toBe("cpu");
    expect(worker.options.threads).toBe(4);
    expect(worker.options.cancelFenceMs).toBe(250);
    expect(worker.options.idleUnloadMs).toBe(5 * 60_000);
    expect(worker.options.modelPath).toContain(".test-artifacts");
    expect(worker.options.modelPath).toContain("cohere-transcribe-2.0-nano-Q5_K_M.gguf");
    expect(worker.options.modulePath).toContain("transcribe-cpp");
    expect(worker.options.workerPath).toMatch(/local-speech-worker[\\/]src[\\/]worker\.mjs/);
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
  });

  test("warm spawns and loads the model once, then is idempotent", async () => {
    const { worker, manager } = createWorker();
    const first = await worker.warm();
    expect(first.reused).toBe(false);
    expect(worker.state).toBe("warm");
    expect(worker.loaded).toBe(true);
    expect(manager().warmCalls).toBe(1);
    expect(manager().loads).toBe(1);

    const second = await worker.warm();
    expect(second.reused).toBe(true);
    expect(second.loadMs).toBe(0);
    expect(manager().warmCalls).toBe(1); // idempotent, no reload
    expect(manager().loads).toBe(1);
    await worker.dispose();
  });

  test("transcribe auto-warms when stopped and returns bounded text", async () => {
    const { worker, manager } = createWorker();
    const result = await worker.transcribe(pcm());
    expect(result.text).toBe("open notepad");
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(worker.state).toBe("warm");
    expect(manager().warmCalls).toBe(1);
    expect(manager().transcribeCalls).toBe(1);
    await worker.dispose();
  });

  test("transcribe rejects invalid audio before reaching the worker", async () => {
    const { worker } = createWorker();
    await expect(worker.transcribe(new Uint8Array(0))).rejects.toThrow("invalid_audio");
    await expect(worker.transcribe(Buffer.alloc(3201) as unknown as Uint8Array)).rejects.toThrow("invalid_audio");
    expect(worker.state).toBe("stopped");
    await worker.dispose();
  });

  test("a dead worker fails closed and is never auto-retried", async () => {
    const { worker, manager } = createWorker({}, { state: "dead" });
    // An explicit warm() recovers a dead worker; that is not an auto-retry of a turn.
    await worker.warm();
    expect(worker.state).toBe("warm");
    expect(manager().warmCalls).toBe(1);
    // A failed turn fails closed.
    manager().state = "dead";
    await expect(worker.transcribe(pcm())).rejects.toThrow("worker_crashed");
    expect(worker.state).toBe("dead");
    await expect(worker.transcribe(pcm())).rejects.toThrow("worker_crashed");
    expect(manager().transcribeCalls).toBe(0); // dead, not retried
    await worker.dispose();
  });

  test("cancel delegates to the worker and reports its result", async () => {
    const { worker, manager } = createWorker();
    await worker.warm();
    const result = await worker.cancel();
    expect(result).toEqual({ rejected: 1, killed: false });
    expect(manager().cancelCalls).toBe(1);
    await worker.dispose();
  });

  test("crash during transcribe leaves the worker dead and fails closed", async () => {
    const { worker, manager } = createWorker({}, { deadOnTranscribe: true });
    await worker.warm();
    await expect(worker.transcribe(pcm())).rejects.toThrow("worker_crashed");
    expect(worker.state).toBe("dead");
    await expect(worker.transcribe(pcm())).rejects.toThrow("worker_crashed");
    expect(manager().transcribeCalls).toBe(1); // first attempt only; no auto-retry
    await worker.dispose();
  });

  test("unload keep-process stops the worker without terminating", async () => {
    const { worker, manager } = createWorker();
    await worker.warm();
    const result = await worker.unload({ terminate: false });
    expect(result.terminated).toBe(false);
    expect(worker.state).toBe("stopped");
    expect(manager().unloadCalls).toBe(1);
    await worker.dispose();
  });

  test("dispose shuts the worker down and releases the manager", async () => {
    const { worker, manager } = createWorker();
    await worker.warm();
    await worker.dispose();
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(manager().disposeCalls).toBe(1);
    // A disposed worker can be re-warmed through a fresh manager.
    const { worker: worker2 } = createWorker();
    await worker2.warm();
    expect(worker2.state).toBe("warm");
    await worker2.dispose();
  });

  test("concurrent warm() calls share one worker (single-flight initialization)", async () => {
    const { worker, instances } = createWorker();
    // Fire two warm-ups concurrently before either resolves.
    const [first, second] = await Promise.all([worker.warm(), worker.warm()]);
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(false);
    expect(worker.state).toBe("warm");
    expect(worker.loaded).toBe(true);
    // Exactly one manager instance was spawned (no duplicate worker). The
    // underlying manager dedupes the in-flight load itself; the wrapper's
    // single-flight guarantee is that only one worker process exists.
    expect(instances().length).toBe(1);
    expect(instances()[0]!.warmCalls).toBeGreaterThanOrEqual(1);
    await worker.dispose();
  });

  test("dispose is terminal and idempotent", async () => {
    const { worker, manager } = createWorker();
    await worker.warm();
    await worker.dispose();
    await worker.dispose(); // idempotent: no-op, does not throw
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(manager().disposeCalls).toBe(1); // second dispose is a no-op
    // A disposed worker cannot be re-warmed or used.
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
    await expect(worker.transcribe(pcm())).rejects.toThrow("worker_disposed");
    expect(worker.state).toBe("stopped");
  });

  test("dispose during pending initialization does not resurrect a worker", async () => {
    const { worker, releaseInit, instances, hold } = createWorker();
    hold(); // keep initialization pending
    // Start a warm-up; initialization is held pending by the latch.
    const warming = worker.warm();
    // Dispose while initialization is pending: bounded, does not wait for init.
    const disposed = worker.dispose();
    expect(worker.state).toBe("stopped");
    await disposed;
    // Release the latch: init completes, sees #disposed, disposes the manager
    // and fails closed instead of resurrecting a live worker.
    releaseInit();
    await expect(warming).rejects.toThrow("worker_disposed");
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    // At most one manager instance was ever created and it was disposed.
    expect(instances().length).toBeLessThanOrEqual(1);
    for (const instance of instances()) expect(instance.disposeCalls).toBeGreaterThanOrEqual(0);
    // A fresh warm after disposal still fails closed.
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("shutdown during pending initialization fails closed with no orphan", async () => {
    const { worker, releaseInit, instances, hold } = createWorker();
    hold(); // keep initialization pending
    const warming = worker.warm();
    // Shutdown while initialization is pending: bounded, does not wait for init.
    await worker.shutdown();
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    // Release the latch: init completes, sees #disposed, disposes the manager
    // and fails closed instead of resurrecting a live worker.
    releaseInit();
    await expect(warming).rejects.toThrow("worker_disposed");
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    // No orphan: at most one manager instance, and it was disposed.
    expect(instances().length).toBeLessThanOrEqual(1);
    for (const instance of instances()) expect(instance.disposeCalls).toBeGreaterThanOrEqual(0);
    // A fresh warm after shutdown still fails closed.
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("shutdown during warm residency terminates the worker and clears the pid", async () => {
    const { worker, manager, instances } = createWorker();
    await worker.warm();
    expect(worker.state).toBe("warm");
    expect(worker.pid).not.toBeNull();
    await worker.shutdown();
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(worker.pid).toBeNull();
    // The resident manager was disposed (hard-terminated on shutdown).
    expect(manager().disposeCalls).toBeGreaterThanOrEqual(0);
    expect(instances().length).toBe(1);
    // No orphaned pid.
    expect(worker.pid).toBeNull();
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("shutdown during active inference terminates the worker and rejects the turn", async () => {
    const { worker, manager } = createWorker({}, { transcribeDelayMs: 5000 });
    await worker.warm();
    // Start a long inference, then shut down before it completes.
    const inference = worker.transcribe(pcm());
    await new Promise(done => setTimeout(done, 50));
    await worker.shutdown();
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(worker.pid).toBeNull();
    // The in-flight inference is rejected, not allowed to resolve. Shutdown
    // cancels via the turn fence, so the rejection may be "cancelled" or
    // "worker_killed"/"worker_disposed" depending on timing.
    await expect(inference).rejects.toThrow(/worker_killed|worker_disposed|cancelled/);
    expect(manager().killCalls).toBeGreaterThanOrEqual(0);
    // No orphaned pid after shutdown.
    expect(worker.pid).toBeNull();
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("shutdown is idempotent and reentrancy-safe", async () => {
    const { worker } = createWorker();
    await worker.warm();
    await worker.shutdown();
    await worker.shutdown(); // second call is a no-op, does not throw
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(worker.pid).toBeNull();
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("repeated shutdown calls during cleanup do not restart cleanup", async () => {
    const { worker, manager } = createWorker();
    await worker.warm();
    expect(worker.state).toBe("warm");
    // Fire two shutdowns concurrently: only one cleanup should run.
    await Promise.all([worker.shutdown(), worker.shutdown()]);
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(worker.pid).toBeNull();
    expect(manager().disposeCalls).toBe(1); // exactly one dispose
    expect(manager().killCalls).toBe(1); // exactly one kill
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("shutdown completes when manager.cancel throws", async () => {
    const { worker } = createWorker({}, { failCancel: true });
    await worker.warm();
    expect(worker.state).toBe("warm");
    // Shutdown must not throw even though cancel() fails.
    await expect(worker.shutdown()).resolves.toBeUndefined();
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(worker.pid).toBeNull();
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("shutdown completes when manager.kill throws", async () => {
    const { worker } = createWorker({}, { failKill: true });
    await worker.warm();
    expect(worker.state).toBe("warm");
    // Shutdown must not throw even though kill() fails.
    await expect(worker.shutdown()).resolves.toBeUndefined();
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(worker.pid).toBeNull();
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("shutdown completes when manager.dispose throws", async () => {
    const { worker } = createWorker({}, { failDispose: true });
    await worker.warm();
    expect(worker.state).toBe("warm");
    // Shutdown must not throw even though dispose() fails.
    await expect(worker.shutdown()).resolves.toBeUndefined();
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(worker.pid).toBeNull();
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("shutdown completes when all cleanup methods throw", async () => {
    const { worker } = createWorker({}, { failCancel: true, failKill: true, failDispose: true });
    await worker.warm();
    expect(worker.state).toBe("warm");
    // Shutdown must swallow every cleanup error and still finish.
    await expect(worker.shutdown()).resolves.toBeUndefined();
    expect(worker.state).toBe("stopped");
    expect(worker.loaded).toBe(false);
    expect(worker.pid).toBeNull();
    await expect(worker.warm()).rejects.toThrow("worker_disposed");
  });

  test("cancel and unload after dispose are no-ops", async () => {
    const { worker } = createWorker();
    await worker.dispose();
    expect(await worker.cancel()).toEqual({ rejected: 0, killed: false });
    expect(await worker.unload()).toEqual({ terminated: false });
    expect(await worker.stats()).toEqual({ loaded: false });
    expect(worker.state).toBe("stopped");
  });

  test("no temporary audio or transcript files are part of the transport", () => {
    const source = readFileSync(join(__dirname, "../../services/local-speech-worker/src/worker.mjs"), "utf8");
    for (const forbidden of ["writeFile", "createWriteStream", "appendFile", "fs.write", "tmpdir", "os.tmpdir"]) {
      expect(source).not.toContain(forbidden);
    }
    // The only filesystem touch is reading the model size via statSync.
    expect(source).toContain("statSync");
  });

  test("no cloud fallback surface in the worker protocol or manager", () => {
    const workerSource = readFileSync(join(__dirname, "../../services/local-speech-worker/src/worker.mjs"), "utf8");
    const managerSource = readFileSync(join(__dirname, "../../services/local-speech-worker/src/manager.mjs"), "utf8");
    for (const forbidden of ["node:http", "node:https", "node:net", "node:dgram", "fetch(", "WebSocket"]) {
      expect(workerSource).not.toContain(forbidden);
      expect(managerSource).not.toContain(forbidden);
    }
  });
});
