// LocalSpeechWorker sidecar integration for the Electron main process.
//
// Wraps the isolated Phase 11.1 worker prototype
// (services/local-speech-worker/src/manager.mjs) and binds it to the
// application lifecycle: warm on first use, configurable idle unload, crash
// containment, and disposal on shutdown.
//
// The native ASR runtime never runs inside Electron main: the manager spawns
// it as an isolated child process. Audio crosses the boundary as bounded
// in-memory PCM16; no temporary audio or transcript file is ever created. On
// worker crash or forced termination the worker fails closed, is never
// auto-retried, and there is no cloud fallback.
//
// WP 11.5's ModelManager will own installed-path resolution and model downloads.
// Until then this module resolves the existing pinned/dev runtime layout under
// the gitignored .test-artifacts tree.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// protocol.mjs is untyped ESM; the bounds it exports are the single source of
// truth for audio framing and are mirrored here for fast client-side rejection.
// @ts-ignore
import { MAX_PCM16_BYTES, MIN_PCM16_BYTES } from "../../../../services/local-speech-worker/src/protocol.mjs";

const WORKER_SOURCE = "services/local-speech-worker/src/worker.mjs";
const MANAGER_SOURCE = "services/local-speech-worker/src/manager.mjs";

// Dev/default runtime layout. The pinned runtime and models live under the
// gitignored .test-artifacts tree (installed by
// scripts/setup-local-speech-runtime.mjs). The default quantization is the
// WP 11.2 measured CPU baseline candidate Q5_K_M.
function repoRoot(): string {
  // Bundled main.cjs lives in dist/ (__dirname = dist -> one level up is the
  // repo root). Under vitest the source tree lives at
  // apps/desktop/src/main/ (__dirname -> four levels up is the repo root).
  if (__dirname.endsWith("\\dist") || __dirname.endsWith("/dist")) {
    return resolve(__dirname, "..");
  }
  return resolve(__dirname, "..", "..", "..", "..");
}

const defaultOptions = {
  device: "cpu",
  threads: 4,
  cancelFenceMs: 250,
  inferenceTimeoutMs: 20_000,
  loadTimeoutMs: 60_000,
  idleUnloadMs: 5 * 60_000,
} as const;

export type LocalSpeechWorkerState = "stopped" | "loading" | "warm" | "inferring" | "dead";

export interface SpeechWorkerManager {
  readonly state: string;
  readonly pid: number | null;
  readonly loads: number;
  readonly lastError: string | null;
  warm(): Promise<{ loadMs: number; reused?: boolean }>;
  transcribe(
    pcm: Uint8Array,
    options?: { language?: string; style?: string; timeoutMs?: number },
  ): Promise<{ text: string; elapsedMs: number }>;
  cancel(reason?: string): Promise<{ rejected: number; killed: boolean }>;
  unload(options?: { terminate?: boolean }): Promise<{ terminated: boolean }>;
  stats(): Promise<{ loaded: boolean }>;
  dispose(): Promise<void>;
}

type ManagerConstructor = new (options: Record<string, unknown>) => SpeechWorkerManager;

export class LocalSpeechWorker {
  #manager: SpeechWorkerManager | null = null;
  #state: LocalSpeechWorkerState = "stopped";
  #managerFactory: (options: Record<string, unknown>) => Promise<SpeechWorkerManager>;
  readonly options: {
    workerPath: string;
    modelPath: string;
    modulePath: string;
    device: string;
    threads: number;
    idleUnloadMs: number;
    cancelFenceMs: number;
    inferenceTimeoutMs: number;
    loadTimeoutMs: number;
  };

  constructor(
    options: Partial<{
      workerPath: string;
      modelPath: string;
      modulePath: string;
      device: string;
      threads: number;
      idleUnloadMs: number;
      cancelFenceMs: number;
      inferenceTimeoutMs: number;
      loadTimeoutMs: number;
    }> = {},
    managerFactory: (
      options: Record<string, unknown>,
    ) => Promise<SpeechWorkerManager> = LocalSpeechWorker.#createManager,
  ) {
    const root = repoRoot();
    this.options = {
      workerPath: options.workerPath ?? resolve(root, WORKER_SOURCE),
      modelPath:
        options.modelPath ??
        resolve(root, ".test-artifacts", "local-ai", "asr", "models", "cohere-transcribe-2.0-nano-Q5_K_M.gguf"),
      modulePath:
        options.modulePath ??
        resolve(
          root,
          ".test-artifacts",
          "local-ai",
          "asr",
          "node_modules",
          "transcribe-cpp",
          "dist",
          "index.js",
        ),
      device: options.device ?? defaultOptions.device,
      threads: options.threads ?? defaultOptions.threads,
      idleUnloadMs: options.idleUnloadMs ?? defaultOptions.idleUnloadMs,
      cancelFenceMs: options.cancelFenceMs ?? defaultOptions.cancelFenceMs,
      inferenceTimeoutMs: options.inferenceTimeoutMs ?? defaultOptions.inferenceTimeoutMs,
      loadTimeoutMs: options.loadTimeoutMs ?? defaultOptions.loadTimeoutMs,
    };
    this.#managerFactory = managerFactory;
  }

  // The manager is the source of truth for lifecycle state once it exists;
  // before that the wrapper tracks its own initial "stopped" state.
  get state(): LocalSpeechWorkerState {
    if (this.#manager) return this.#manager.state as LocalSpeechWorkerState;
    return this.#state;
  }

  get pid(): number | null {
    return this.#manager?.pid ?? null;
  }

  get loads(): number {
    return this.#manager?.loads ?? 0;
  }

  get lastError(): string | null {
    return this.#manager?.lastError ?? null;
  }

  get loaded(): boolean {
    return this.state === "warm" || this.state === "inferring";
  }

  async #ensureManager(): Promise<SpeechWorkerManager> {
    if (this.#manager) return this.#manager;
    const manager = await this.#managerFactory(this.options);
    this.#manager = manager;
    return manager;
  }

  // Spawns and loads the model. Idempotent while warm or loading. A dead
  // worker is recovered by an explicit warm() (the manager respawns); a failed
  // turn is never auto-retried.
  async warm(): Promise<{ loadMs: number; reused: boolean }> {
    if (this.state === "warm") return { loadMs: 0, reused: true };
    const manager = await this.#ensureManager();
    const result = await manager.warm();
    return { loadMs: result.loadMs, reused: Boolean(result.reused) };
  }

  // One bounded utterance. Rejects with `cancelled` and can never resolve later
  // if cancel()/dispose() runs first.
  async transcribe(
    pcm16: Uint8Array,
    options: { language?: string; style?: string; timeoutMs?: number } = {},
  ): Promise<{ text: string; elapsedMs: number }> {
    if (!(pcm16 instanceof Uint8Array) || pcm16.byteLength === 0) throw new Error("invalid_audio");
    if (pcm16.byteLength % 2 !== 0) throw new Error("invalid_audio");
    if (pcm16.byteLength < MIN_PCM16_BYTES) throw new Error("audio_too_short");
    if (pcm16.byteLength > MAX_PCM16_BYTES) throw new Error("audio_too_large");
    if (this.state === "dead") throw new Error("worker_crashed");
    if (this.state === "stopped") await this.warm();
    if (this.state !== "warm") throw new Error("worker_not_ready");
    const manager = await this.#ensureManager();
    return await manager.transcribe(pcm16, options);
  }

  // Generation fence: cancels the in-flight turn and, if the worker does not
  // stand down within cancelFenceMs, terminates it.
  async cancel(reason = "cancelled"): Promise<{ rejected: number; killed: boolean }> {
    const manager = await this.#ensureManager();
    if (!manager) return { rejected: 0, killed: false };
    return manager.cancel(reason);
  }

  // Disposes the model. terminate: true ends the process; false keeps it.
  async unload(options: { terminate?: boolean } = {}): Promise<{ terminated: boolean }> {
    const manager = await this.#ensureManager();
    if (!manager) return { terminated: false };
    return manager.unload(options);
  }

  async stats(): Promise<{ loaded: boolean }> {
    const manager = await this.#ensureManager();
    if (!manager) return { loaded: false };
    return manager.stats();
  }

  async dispose(): Promise<void> {
    const manager = this.#manager;
    this.#manager = null;
    this.#state = "stopped";
    if (manager) await manager.dispose().catch(() => {});
  }

  // ---- factory ----

  static async #createManager(options: Record<string, unknown>): Promise<SpeechWorkerManager> {
    const managerPath = resolve(repoRoot(), MANAGER_SOURCE);
    const module = (await import(pathToFileURL(managerPath).href)) as {
      LocalSpeechWorker: ManagerConstructor;
    };
    return new module.LocalSpeechWorker(options);
  }
}
