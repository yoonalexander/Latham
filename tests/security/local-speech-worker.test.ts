import { describe, test, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The worker prototype is plain ESM (`.mjs`) rather than TypeScript: it has to
// run under `node` directly, because the production build must never load
// experimental native inference into the Electron main process. The type shape
// below is the contract this test relies on; `src/protocol.mjs` is the same
// module both the worker and the manager import, so checking it here checks the
// wire contract itself.
type Protocol = {
  MAX_PCM16_BYTES: number;
  MIN_PCM16_BYTES: number;
  decodePcm16Base64(value: unknown): Uint8Array;
  pcm16ToFloat32(bytes: Uint8Array): Float32Array;
  validateTranscript(value: unknown): string;
  parseInit(message: Record<string, unknown>): unknown;
  parseTranscribe(message: Record<string, unknown>): unknown;
  parseResult(message: Record<string, unknown>, expected: { turnId: string }): { text: string; elapsedMs: number; language: string };
};
type Manager = {
  readonly state: string;
  readonly pid: number | null;
  readonly loads: number;
  readonly lastError: string | null;
  warm(): Promise<{ loadMs: number; reused?: boolean }>;
  transcribe(pcm: Uint8Array, options?: { language?: string; style?: string; timeoutMs?: number }): Promise<{ text: string; elapsedMs: number }>;
  cancel(reason?: string): Promise<{ rejected: number; killed: boolean; duringLoad?: boolean }>;
  unload(options?: { terminate?: boolean }): Promise<{ terminated: boolean }>;
  stats(): Promise<{ loaded: boolean }>;
  dispose(): Promise<void>;
};
type ManagerConstructor = new (options: Record<string, unknown>) => Manager;

const protocolUrl = new URL("../../services/local-speech-worker/src/protocol.mjs", import.meta.url).href;
const managerUrl = new URL("../../services/local-speech-worker/src/manager.mjs", import.meta.url).href;
const fixtureWorker = new URL("../fixtures/fake-speech-worker.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

const protocol = (await import(protocolUrl)) as Protocol;
const { LocalSpeechWorker } = (await import(managerUrl)) as { LocalSpeechWorker: ManagerConstructor };

const pcm = (bytes = 3200) => new Uint8Array(bytes);

function createWorker(overrides: Record<string, unknown> = {}) {
  return new LocalSpeechWorker({
    workerPath: fixtureWorker,
    modelPath: join(tmpdir(), "fake-model.gguf"),
    modulePath: join(tmpdir(), "fake-module.mjs"),
    device: "cpu",
    threads: 1,
    idleUnloadMs: 0,
    ...overrides
  });
}

const workers: Manager[] = [];
function track(worker: Manager) {
  workers.push(worker);
  return worker;
}

afterEach(async () => {
  for (const worker of workers.splice(0)) {
    try { await worker.dispose(); } catch { /* already gone */ }
  }
  delete process.env.FAKE_SPEECH_DELAY_MS;
  delete process.env.FAKE_SPEECH_IGNORE_CANCEL;
  delete process.env.FAKE_SPEECH_CRASH_ON;
  delete process.env.FAKE_SPEECH_GARBAGE;
  delete process.env.FAKE_SPEECH_HUGE;
  delete process.env.FAKE_SPEECH_WRONG_TURN;
});

describe("local speech wire contract", () => {
  test("audio bounds are enforced before native code sees a byte", () => {
    expect(() => protocol.decodePcm16Base64("")).toThrow("invalid_audio");
    expect(() => protocol.decodePcm16Base64(undefined)).toThrow("invalid_audio");
    expect(() => protocol.decodePcm16Base64(Buffer.alloc(640).toString("base64"))).toThrow("audio_too_short");
    expect(() => protocol.decodePcm16Base64(Buffer.alloc(protocol.MAX_PCM16_BYTES + 2).toString("base64"))).toThrow("audio_too_large");
    expect(() => protocol.decodePcm16Base64(Buffer.alloc(3201).toString("base64"))).toThrow("invalid_audio");
    const samples = new Int16Array(800);
    samples[1] = 16384;
    samples[2] = -16384;
    const decoded = protocol.decodePcm16Base64(Buffer.from(samples.buffer).toString("base64"));
    expect(decoded.byteLength).toBe(1600);
    const float = protocol.pcm16ToFloat32(decoded);
    expect(float.length).toBe(800);
    expect(Array.from(float.subarray(0, 3))).toEqual([0, 0.5, -0.5]);
  });

  test("transcribe frames reject unknown languages, styles and ids", () => {
    const valid = { t: "transcribe", id: "req-1", turnId: "turn-1", language: "en", style: "verbatim", pcm16: Buffer.alloc(3200).toString("base64") };
    expect(() => protocol.parseTranscribe({ ...valid, language: "en-US" })).toThrow("unsupported_language");
    expect(() => protocol.parseTranscribe({ ...valid, style: "raw" })).toThrow("unsupported_style");
    expect(() => protocol.parseTranscribe({ ...valid, id: "../escape" })).toThrow("invalid_request");
    expect(() => protocol.parseTranscribe({ ...valid, turnId: "" })).toThrow("invalid_turn");
    expect(() => protocol.parseInit({ t: "init", id: "req-1", modelPath: "m", modulePath: "x", device: "cuda" })).toThrow("invalid_device");
    expect(() => protocol.parseInit({ t: "init", id: "req-1", modelPath: "m", modulePath: "x", threads: 99 })).toThrow("invalid_threads");
  });

  test("a hostile transcript is sanitised or refused, never passed through", () => {
    expect(protocol.validateTranscript("  open\u0000 notepad \n")).toBe("open notepad");
    expect(protocol.validateTranscript(undefined)).toBe("");
    expect(() => protocol.validateTranscript("x".repeat(2001))).toThrow("transcript_too_long");
    expect(() => protocol.validateTranscript(42)).toThrow("invalid_transcript");
    expect(() => protocol.parseResult({ turnId: "turn-other", text: "hi", elapsedMs: 1 }, { turnId: "turn-1" })).toThrow("stale_result");
    expect(() => protocol.parseResult({ turnId: "turn-1", text: "hi", elapsedMs: -1 }, { turnId: "turn-1" })).toThrow("invalid_result");
  });

  test("the worker source imports no network, file-write or spawn capability", () => {
    const workerSource = readFileSync(new URL("../../services/local-speech-worker/src/worker.mjs", import.meta.url), "utf8");
    for (const forbidden of ["node:http", "node:https", "node:net", "node:dgram", "node:child_process", "writeFile", "createWriteStream", "appendFile", "createServer", "exec("]) {
      expect(workerSource).not.toContain(forbidden);
    }
    // `statSync` is the only filesystem touch, and it only reads the model size.
    expect(workerSource).toContain("statSync");
    expect(workerSource).not.toContain("readFileSync");
  });
});

describe("local speech manager", () => {
  test("loads once, transcribes, and terminates on dispose", async () => {
    const worker = track(createWorker());
    const warm = await worker.warm();
    expect(warm.loadMs).toBeGreaterThanOrEqual(0);
    const result = await worker.transcribe(pcm());
    expect(result.text).toBe("open notepad");
    expect(worker.state).toBe("warm");
    expect(worker.loads).toBe(1);
    await worker.dispose();
    expect(worker.state).toBe("stopped");
    expect(worker.pid).toBeNull();
  });

  test("a cancelled turn rejects now and can never resolve later", async () => {
    process.env.FAKE_SPEECH_DELAY_MS = "400";
    const worker = track(createWorker());
    await worker.warm();
    let settled = "pending";
    const pending = worker.transcribe(pcm()).then(() => { settled = "resolved"; }, error => { settled = error.message; });
    await new Promise(done => setTimeout(done, 20));
    const cancel = await worker.cancel();
    await pending;
    await new Promise(done => setTimeout(done, 600));
    expect(settled).toBe("cancelled");
    expect(cancel.rejected).toBe(1);
  });

  test("a worker that ignores cancellation is terminated within the fence", async () => {
    process.env.FAKE_SPEECH_DELAY_MS = "1500";
    process.env.FAKE_SPEECH_IGNORE_CANCEL = "1";
    const worker = track(createWorker({ cancelFenceMs: 100 }));
    await worker.warm();
    const pid = worker.pid;
    const pending = worker.transcribe(pcm()).catch(error => error.message);
    await new Promise(done => setTimeout(done, 20));
    const cancel = await worker.cancel();
    expect(cancel.killed).toBe(true);
    expect(await pending).toBe("cancelled");
    expect(worker.state).toBe("dead");
    expect(pid).not.toBeNull();
  });

  test("a crashed worker fails the pending turn and stays dead", async () => {
    process.env.FAKE_SPEECH_CRASH_ON = "transcribe";
    const worker = track(createWorker());
    await worker.warm();
    await expect(worker.transcribe(pcm())).rejects.toThrow(/worker_crashed|worker_killed|worker_not_running/);
    expect(worker.state).toBe("dead");
    await expect(worker.transcribe(pcm())).rejects.toThrow("worker_crashed");
  });

  test("a garbage result is refused and the worker is replaced", async () => {
    process.env.FAKE_SPEECH_GARBAGE = "1";
    const worker = track(createWorker());
    await worker.warm();
    await expect(worker.transcribe(pcm())).rejects.toThrow(/malformed_frame|worker_crashed/);
    expect(worker.state).toBe("dead");
  });

  test("an oversized result line is refused as a framing fault", async () => {
    process.env.FAKE_SPEECH_HUGE = "1";
    const worker = track(createWorker());
    await worker.warm();
    await expect(worker.transcribe(pcm())).rejects.toThrow(/frame_too_large|worker_crashed/);
    expect(worker.state).toBe("dead");
  });

  test("a result for the wrong turn is rejected as stale", async () => {
    process.env.FAKE_SPEECH_WRONG_TURN = "1";
    const worker = track(createWorker());
    await worker.warm();
    await expect(worker.transcribe(pcm())).rejects.toThrow("stale_result");
  });

  test("a stuck inference hits the timeout and the process is reclaimed", async () => {
    process.env.FAKE_SPEECH_DELAY_MS = "2000";
    const worker = track(createWorker({ inferenceTimeoutMs: 60 }));
    await worker.warm();
    await expect(worker.transcribe(pcm())).rejects.toThrow("timeout");
    expect(worker.state).toBe("dead");
  });

  test("keep-process unload disposes the model and reuses the pid", async () => {
    const worker = track(createWorker());
    await worker.warm();
    const pid = worker.pid;
    const unload = await worker.unload({ terminate: false });
    expect(unload.terminated).toBe(false);
    expect(worker.pid).toBe(pid);
    expect(worker.state).toBe("stopped");
    await worker.warm();
    expect(worker.pid).toBe(pid);
    expect(worker.loads).toBe(2);
  });

  test("stats are answered while warm and after unload", async () => {
    const worker = track(createWorker());
    await worker.warm();
    expect((await worker.stats()).loaded).toBe(true);
    await worker.unload({ terminate: false });
    expect((await worker.stats()).loaded).toBe(false);
  });
});
