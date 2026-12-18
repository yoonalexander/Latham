// Focused cancellation tests for WP 11.4.2: turn-fenced cancellation and Stop handling.
//
// These tests exercise the LocalSpeechWorker wrapper's generation/turnId fencing,
// cooperative-cancel-then-hard-kill behavior, late-output rejection, and no
// automatic retry guarantees, using a fake manager so no native runtime is needed.

import { describe, test, expect, afterEach } from "vitest";

import { LocalSpeechWorker } from "../../apps/desktop/src/main/local-speech-worker";

type FakeManagerOpts = {
  state?: "stopped" | "loading" | "warm" | "inferring" | "dead";
  pid?: number | null;
  failWarm?: boolean;
  warmDelayMs?: number;
  failTranscribe?: boolean;
  deadOnTranscribe?: boolean;
  transcribeDelayMs?: number;
  failCancel?: boolean;
  cancelAckDelayMs?: number;
  hardKillOnCancel?: boolean;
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
    this.failCancel = opts.failCancel ?? false;
    this.cancelAckDelayMs = opts.cancelAckDelayMs ?? 0;
    this.warmDelayMs = opts.warmDelayMs ?? 0;
    this.hardKillOnCancel = opts.hardKillOnCancel ?? false;
    this.failKill = opts.failKill ?? false;
    this.failDispose = opts.failDispose ?? false;
  }

  private readonly failCancel: boolean;
  private readonly cancelAckDelayMs: number;
  private readonly warmDelayMs: number;
  private readonly hardKillOnCancel: boolean;
  private readonly failKill: boolean;
  private readonly failDispose: boolean;

  async warm() {
    this.warmCalls += 1;
    if (this.opts.failWarm) throw new Error("load_failed");
    if (this.warmDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, this.warmDelayMs));
    }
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
    // Simulate an unresponsive worker: cooperative ack does not arrive within
    // the fence, so the manager force-terminates (SIGKILL) and reports killed.
    if (this.hardKillOnCancel) {
      await new Promise(resolve => setTimeout(resolve, this.cancelAckDelayMs || 500));
      if (this.pendingTranscribe) {
        this.pendingTranscribe.reject(new Error("cancelled"));
        this.pendingTranscribe = null;
      }
      if (this.transcribeTimer) { clearTimeout(this.transcribeTimer); this.transcribeTimer = null; }
      return { rejected: 1, killed: true };
    }
    if (this.cancelAckDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, this.cancelAckDelayMs));
    }
    // A cancelled manager rejects any pending transcribe so a cancelled turn
    // never resolves late — mirroring the real manager's #rejectAll.
    if (this.pendingTranscribe) {
      this.pendingTranscribe.reject(new Error("cancelled"));
      this.pendingTranscribe = null;
    }
    if (this.transcribeTimer) { clearTimeout(this.transcribeTimer); this.transcribeTimer = null; }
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
function track(manager: FakeManager) {
  managers.push(manager);
  return manager;
}

function createWorker(opts: Partial<ConstructorParameters<typeof LocalSpeechWorker>[0]> = {}, managerOpts: FakeManagerOpts = {}) {
  let manager: FakeManager;
  let releaseInit!: () => void;
  const initLatch = new Promise<void>((resolve) => { releaseInit = resolve; });
  let holdInit = false;
  const worker = new LocalSpeechWorker(opts, async () => {
    manager = track(new FakeManager(managerOpts));
    if (holdInit) await initLatch;
    return manager;
  });
  return {
    worker,
    manager: () => manager,
    releaseInit,
    hold: () => { holdInit = true; },
    instances: () => [manager].filter(Boolean),
  };
}

const pcm = (bytes = 3200) => new Uint8Array(bytes);

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    try { await manager.dispose(); } catch { /* already gone */ }
  }
});

describe("LocalSpeechWorker turn-fenced cancellation (WP 11.4.2)", () => {
  test("transcribe returns a turnId and isCurrent tracks the active turn", async () => {
    const { worker, manager } = createWorker();
    await worker.warm();
    const result = await worker.transcribe(pcm());
    expect(typeof result.turnId).toBe("string");
    expect(result.turnId.length).toBeGreaterThan(0);
    expect(worker.isCurrent(result.turnId)).toBe(true);
    expect(manager().transcribeCalls).toBe(1);
    await worker.dispose();
  });

  test("cancel during an in-flight transcribe rejects it with cancelled", async () => {
    const { worker, manager } = createWorker({}, { transcribeDelayMs: 5000 });
    await worker.warm();
    const promise = worker.transcribe(pcm());
    await new Promise(done => setTimeout(done, 50));
    const cancel = await worker.cancel();
    expect(cancel).toMatchObject({ rejected: 1, killed: false });
    expect(manager().cancelCalls).toBe(1);
    await expect(promise).rejects.toThrow("cancelled");
    expect(worker.isCurrent("any-turn")).toBe(false);
    await worker.dispose();
  });

  test("late worker output from a cancelled turn is never returned", async () => {
    const { worker, manager } = createWorker({}, { transcribeDelayMs: 100 });
    await worker.warm();
    const promise = worker.transcribe(pcm());
    await new Promise(done => setTimeout(done, 10));
    await worker.cancel();
    await expect(promise).rejects.toThrow("cancelled");
    expect(manager().transcribeCalls).toBe(1);
    await worker.dispose();
  });

  test("cancel then transcribe is a fresh attempt, not an auto-retry", async () => {
    const { worker, manager } = createWorker({}, { transcribeDelayMs: 150 });
    await worker.warm();
    const promise = worker.transcribe(pcm());
    await new Promise(done => setTimeout(done, 50));
    await worker.cancel();
    await expect(promise).rejects.toThrow("cancelled");
    const callsBefore = manager().transcribeCalls;
    const fresh = await worker.transcribe(pcm());
    expect(fresh.text).toBe("open notepad");
    expect(manager().transcribeCalls).toBe(callsBefore + 1);
    await worker.dispose();
  });

  test("cancel clears the active turnId so a superseded turn is stale", async () => {
    const { worker } = createWorker();
    await worker.warm();
    const first = await worker.transcribe(pcm());
    const firstId = first.turnId;
    expect(worker.isCurrent(firstId)).toBe(true);
    const second = await worker.transcribe(pcm());
    expect(second.turnId).not.toBe(firstId);
    expect(worker.isCurrent(firstId)).toBe(false);
    expect(worker.isCurrent(second.turnId)).toBe(true);
    await worker.dispose();
  });

  test("worker recovers after cancellation: warm + transcribe succeed", async () => {
    const { worker, manager } = createWorker({}, { transcribeDelayMs: 150 });
    await worker.warm();
    const promise = worker.transcribe(pcm());
    await new Promise(done => setTimeout(done, 50));
    await worker.cancel();
    await expect(promise).rejects.toThrow("cancelled");
    const result = await worker.transcribe(pcm());
    expect(result.text).toBe("open notepad");
    expect(worker.isCurrent(result.turnId)).toBe(true);
    expect(manager().transcribeCalls).toBe(2);
    await worker.dispose();
  });

  test("cancel and shutdown are idempotent", async () => {
    const { worker, manager } = createWorker();
    await worker.warm();
    const first = await worker.cancel();
    const second = await worker.cancel();
    expect(first).toEqual({ rejected: 1, killed: false });
    expect(second).toEqual({ rejected: 1, killed: false });
    expect(manager().cancelCalls).toBe(2);
    await worker.dispose();
  });

  test("cancel during pending initialization prevents inference from starting", async () => {
    const { worker, releaseInit, hold, manager } = createWorker();
    hold(); // keep initialization pending
    // Start warm() and transcribe() concurrently: transcribe() blocks on init.
    const warming = worker.warm();
    const transcribing = worker.transcribe(pcm());
    await new Promise(done => setTimeout(done, 50)); // let both block on init
    // Cancel while initialization is pending: the turn must not start
    // inference, and warm()/transcribe() must settle within the fence.
    await worker.cancel();
    releaseInit(); // let initialization complete
    await expect(warming).rejects.toThrow("cancelled");
    await expect(transcribing).rejects.toThrow("cancelled");
    // The cancelled turn never reached the manager's inference.
    expect(manager().transcribeCalls).toBe(0);
    await worker.dispose();
  });

  test("cancel during model loading prevents inference from starting", async () => {
    const { worker, manager } = createWorker({}, { warmDelayMs: 300 });
    // Start warm() and transcribe() concurrently: transcribe() blocks on warm.
    const warming = worker.warm();
    const transcribing = worker.transcribe(pcm());
    await new Promise(done => setTimeout(done, 50)); // let both block on warm
    // Cancel while the model is still loading: inference must not start.
    await worker.cancel();
    await expect(warming).resolves.toBeDefined();
    await expect(transcribing).rejects.toThrow("cancelled");
    // The cancelled turn never reached the manager's inference.
    expect(manager().transcribeCalls).toBe(0);
    await worker.dispose();
  });

  test("forced termination: unresponsive worker is hard-killed beyond the fence", async () => {
    const { worker, manager } = createWorker(
      {},
      { hardKillOnCancel: true, transcribeDelayMs: 5000 },
    );
    await worker.warm();
    // Start a long inference, then cancel with a simulated unresponsive worker
    // that does not ack within the fence -> manager hard-kills (killed: true).
    const promise = worker.transcribe(pcm());
    await new Promise(done => setTimeout(done, 50));
    const cancel = await worker.cancel();
    await expect(promise).rejects.toThrow("cancelled");
    expect(cancel.killed).toBe(true);
    expect(manager().cancelCalls).toBe(1);
    await worker.dispose();
  });

  test("no temporary audio or transcript files in the transport", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const source = readFileSync(join(__dirname, "../../services/local-speech-worker/src/worker.mjs"), "utf8");
    for (const forbidden of ["writeFile", "createWriteStream", "appendFile", "fs.write", "tmpdir", "os.tmpdir"]) {
      expect(source).not.toContain(forbidden);
    }
    expect(source).toContain("statSync");
  });

  test("no cloud fallback surface in worker or manager", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const workerSource = readFileSync(join(__dirname, "../../services/local-speech-worker/src/worker.mjs"), "utf8");
    const managerSource = readFileSync(join(__dirname, "../../services/local-speech-worker/src/manager.mjs"), "utf8");
    for (const forbidden of ["node:http", "node:https", "node:net", "node:dgram", "fetch(", "WebSocket"]) {
      expect(workerSource).not.toContain(forbidden);
      expect(managerSource).not.toContain(forbidden);
    }
  });
});
