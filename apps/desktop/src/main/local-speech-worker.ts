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
import { randomUUID } from "node:crypto";
import { requireSpeechEnergy } from "../../../../packages/speech/src/providers";
import type { ModelRuntimePaths } from "./model-manager";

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

// Monotonic cancellation timing marks (milliseconds from cancel() start).
export interface SpeechCancelTimings {
  turnInvalidatedMs: number;
  cooperativeCancellationMs?: number;
  hardKillInitiationMs?: number;
}

export type SpeechCancelResult = {
  rejected: number;
  killed: boolean;
  timings?: SpeechCancelTimings;
};

export interface SpeechWorkerManager {
  readonly state: string;
  readonly pid: number | null;
  readonly loads: number;
  readonly lastError: string | null;
  warm(overrides?: { modelPath?: string; modulePath?: string }): Promise<{ loadMs: number; reused?: boolean }>;
  transcribe(
    pcm: Uint8Array,
    options?: { language?: string; style?: string; timeoutMs?: number },
  ): Promise<{ text: string; elapsedMs: number }>;
  cancel(reason?: string): Promise<SpeechCancelResult>;
  unload(options?: { terminate?: boolean }): Promise<{ terminated: boolean }>;
  stats(): Promise<{ loaded: boolean }>;
  dispose(): Promise<void>;
  kill(): void;
  waitForExit?(): Promise<{ exited: boolean; ms: number | null }>;
}

type ManagerConstructor = new (options: Record<string, unknown>) => SpeechWorkerManager;

export interface SpeechTranscribeResult {
  text: string;
  elapsedMs: number;
  turnId: string;
}

// An unresolved stale-manager process exit. The stale manager reference is
// retained so each later mutation attempt re-checks the actual process/manager
// confirmation instead of a consumed boolean or a current wrapper PID. A
// record is removed only after a positive `exited === true` confirmation;
// missing capability, false or rejected confirmation keeps failing closed on
// every retry.
interface PendingWorkerExit {
  manager: SpeechWorkerManager;
}

export class LocalSpeechWorker {
  #manager: SpeechWorkerManager | null = null;
  #initPromise: Promise<SpeechWorkerManager> | null = null;
  #initReject: ((error: Error) => void) | null = null;
  #disposed = false;
  #cancelPromise: Promise<SpeechCancelResult> | null = null;
  #turnCounter = 0;
  #generation = 0;
  // Lifecycle generation fences model-path resolution, manager initialization
  // and warm-up against cancellation, disposal and model mutation. It is
  // separate from the turn generation so ordinary turn fencing cannot make an
  // unrelated pending initialization stale.
  #lifecycleGeneration = 0;
  // In-flight manager factory calls. Mutation waits for every pending
  // initialization to settle (and stale managers to be disposed) before it
  // allows a filesystem change.
  #pendingInits = new Set<Promise<void>>();
  // Unresolved exit confirmations for stale managers disposed while
  // initialization was stale. Records retain the manager reference until a
  // positive exit confirmation; unresolved checks are never consumed/dropped.
  #pendingExitChecks: PendingWorkerExit[] = [];
  #warmSerial = 0;
  #activeTurnId: string | null = null;
  #resolveSessionPaths: (() => Promise<ModelRuntimePaths>) | null;
  readonly options: {
    workerPath: string;
    managerPath: string;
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
      managerPath: string;
      modelPath: string;
      modulePath: string;
      device: string;
      threads: number;
      idleUnloadMs: number;
      cancelFenceMs: number;
      inferenceTimeoutMs: number;
      loadTimeoutMs: number;
      resolveSessionPaths: () => Promise<ModelRuntimePaths>;
    }> = {},
    managerFactory: (
      options: Record<string, unknown>,
    ) => Promise<SpeechWorkerManager> = LocalSpeechWorker.#createManager,
  ) {
    const root = repoRoot();
    this.#resolveSessionPaths = options.resolveSessionPaths ?? null;
    this.options = {
      workerPath: options.workerPath ?? resolve(root, WORKER_SOURCE),
      managerPath: options.managerPath ?? resolve(root, MANAGER_SOURCE),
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

  #managerFactory: (options: Record<string, unknown>) => Promise<SpeechWorkerManager>;

  // The manager is the source of truth for lifecycle state once it exists.
  // After disposal the worker is terminally stopped.
  get state(): LocalSpeechWorkerState {
    if (this.#disposed) return "stopped";
    if (this.#manager) return this.#manager.state as LocalSpeechWorkerState;
    return "stopped";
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

  // Single-flight manager creation. Concurrent callers share one in-flight
  // initialization so a pending warm() can never spawn a duplicate worker.
  // Once settled, #initPromise is cleared so a later (re)initialization can
  // proceed. If disposal/cancellation/model mutation races initialization, the
  // newly created manager is disposed and initialization fails closed instead
  // of resurrecting a worker after shutdown or loading a removed model.
  async #ensureManager(runtimePaths?: ModelRuntimePaths, lifecycle = this.#lifecycleGeneration): Promise<SpeechWorkerManager> {
    if (this.#manager) return this.#manager;
    if (this.#initPromise) return this.#initPromise;
    let initResolve!: (manager: SpeechWorkerManager) => void;
    let initReject!: (error: Error) => void;
    const initPromise = new Promise<SpeechWorkerManager>((resolve, reject) => {
      initResolve = resolve;
      initReject = reject;
    });
    this.#initPromise = initPromise;
    this.#initReject = initReject;
    const task = (async () => {
      try {
        const managerOptions = runtimePaths
          ? { ...this.options, workerPath: runtimePaths.workerPath, managerPath: runtimePaths.managerPath }
          : this.options;
        const manager = await this.#managerFactory(managerOptions);
        if (this.#disposed) {
          await this.#disposeStaleManager(manager);
          initReject(new Error("worker_disposed"));
          return;
        }
        // Ownership fence: a cancel, unload or newer lifecycle invalidated this
        // initialization. Dispose the stale manager before it can be adopted
        // or spawn a worker against model files that may be removed next.
        if (this.#initReject !== initReject || this.#lifecycleGeneration !== lifecycle) {
          await this.#disposeStaleManager(manager);
          initReject(new Error("cancelled"));
          return;
        }
        this.#manager = manager;
        initResolve(manager);
      } catch (error) {
        initReject(error as Error);
      }
    })();
    this.#pendingInits.add(task);
    void task.finally(() => { this.#pendingInits.delete(task); });
    try {
      return await initPromise;
    } finally {
      if (this.#initPromise === initPromise) {
        this.#initPromise = null;
        this.#initReject = null;
      }
    }
  }

  // Fails a pending initialization promptly and clears the single-flight slot
  // so a later explicit activation can start a fresh manager. The underlying
  // factory task remains tracked in #pendingInits so a stale manager is
  // disposed before model mutation proceeds.
  #rejectPendingInit(reason: string): void {
    const initReject = this.#initReject;
    this.#initReject = null;
    this.#initPromise = null;
    if (initReject) initReject(new Error(reason));
  }

  async #waitPendingInits(): Promise<void> {
    while (this.#pendingInits.size > 0) {
      await Promise.allSettled([...this.#pendingInits]);
    }
  }

  // A manager created for an initialization that lost ownership must be
  // disposed before model files can be mutated, and its process exit must be
  // confirmed before mutation proceeds. The stale manager reference becomes a
  // persistent pending-exit record: it is removed only after waitForExit()
  // later observes a positive `exited === true`. A manager that never spawned
  // a process has nothing to confirm; a failed disposal or missing
  // waitForExit capability remains unconfirmable on every retry.
  async #disposeStaleManager(manager: SpeechWorkerManager): Promise<void> {
    const hadProcess = manager.pid !== null;
    try {
      await manager.dispose();
    } catch {
      // The unresolved exit record below still fails closed until a later
      // waitForExit() positively confirms exit.
    }
    if (!hadProcess) return;
    this.#pendingExitChecks.push({ manager });
  }

  // Re-checks one retained stale-manager exit record without consuming it.
  // Only a positive `exited === true` result confirms exit; a missing
  // capability, false result, or rejection fails closed and keeps the record.
  async #checkPendingWorkerExit(record: PendingWorkerExit): Promise<{ exited: boolean; ms: number | null }> {
    if (typeof record.manager.waitForExit !== "function") {
      return { exited: false, ms: null };
    }
    try {
      const result = await record.manager.waitForExit();
      if (!result || result.exited !== true) return { exited: false, ms: result?.ms ?? null };
      return { exited: true, ms: result.ms ?? null };
    } catch {
      return { exited: false, ms: null };
    }
  }

  // A warm-up that lost its lifecycle ownership may have loaded a model after
  // a mutation began (for example a cooperative reload completing late). Only
  // clean up when this is still the newest warm attempt for the same manager,
  // so a newer activation's load is never unloaded by a stale one.
  async #cleanupStaleWarm(manager: SpeechWorkerManager, serial: number, lifecycle: number): Promise<void> {
    if (this.#disposed || this.#lifecycleGeneration === lifecycle) return;
    if (this.#manager !== manager || this.#warmSerial !== serial) return;
    try { await manager.unload({ terminate: true }); } catch { /* mutation boundary still fails closed */ }
  }

  #staleWarmError(error: unknown, lifecycle: number): Error {
    if (this.#disposed) return new Error("worker_disposed");
    if (this.#lifecycleGeneration !== lifecycle) return new Error("cancelled");
    return error as Error;
  }

  // Spawns and loads the model. Idempotent while warm or loading: concurrent
  // callers share the manager's own in-flight warm promise, and a warmed
  // worker is reused without reload. A dead worker is recovered by an
  // explicit warm() (the manager respawns); a failed turn is never
  // auto-retried.
  async warm(): Promise<{ loadMs: number; reused: boolean }> {
    if (this.#disposed) throw new Error("worker_disposed");
    const lifecycle = this.#lifecycleGeneration;
    const serial = ++this.#warmSerial;
    if (!this.#resolveSessionPaths && this.state === "warm") return { loadMs: 0, reused: true };
    // Resolve the verified model/runtime at each session boundary when a
    // ModelManager resolver is supplied. A missing/corrupt model or busy
    // mutation fails here before any worker process is spawned. A mutation
    // that begins while this resolution is pending invalidates the lifecycle:
    // stale paths must never reach manager creation or warm-up.
    const runtimePaths = this.#resolveSessionPaths ? await this.#resolveSessionPaths() : null;
    if (this.#disposed) throw new Error("worker_disposed");
    if (this.#lifecycleGeneration !== lifecycle) throw new Error("cancelled");
    const manager = await this.#ensureManager(runtimePaths ?? undefined, lifecycle);
    if (this.#disposed) throw new Error("worker_disposed");
    if (this.#lifecycleGeneration !== lifecycle) {
      await this.#cleanupStaleWarm(manager, serial, lifecycle);
      throw new Error("cancelled");
    }
    let result: { loadMs: number; reused?: boolean };
    try {
      if (runtimePaths) {
        try {
          result = await manager.warm({ modelPath: runtimePaths.modelPath, modulePath: runtimePaths.modulePath });
        } catch (error) {
          // The installed model changed on disk while a previous model stayed
          // resident. Dispose it cooperatively in the same worker process and
          // load the newly resolved verified file; never fall back silently.
          if ((error as Error).message !== "model_changed") throw error;
          if (this.#lifecycleGeneration !== lifecycle) throw new Error("cancelled");
          await manager.unload({ terminate: false });
          if (this.#lifecycleGeneration !== lifecycle) throw new Error("cancelled");
          result = await manager.warm({ modelPath: runtimePaths.modelPath, modulePath: runtimePaths.modulePath });
        }
      } else {
        result = await manager.warm();
      }
    } catch (error) {
      await this.#cleanupStaleWarm(manager, serial, lifecycle);
      throw this.#staleWarmError(error, lifecycle);
    }
    if (this.#disposed) {
      await this.#cleanupStaleWarm(manager, serial, lifecycle);
      throw new Error("worker_disposed");
    }
    if (this.#lifecycleGeneration !== lifecycle) {
      await this.#cleanupStaleWarm(manager, serial, lifecycle);
      throw new Error("cancelled");
    }
    return { loadMs: result.loadMs, reused: Boolean(result.reused) };
  }

  // One bounded utterance, fenced by turnId. Rejects with `cancelled` and can
  // never resolve later if cancel()/dispose() runs first. A late worker result
  // for a superseded turn is discarded by the manager's turnId check.
  async transcribe(
    pcm16: Uint8Array,
    options: { language?: string; style?: string; vocabulary?: string; timeoutMs?: number } = {},
  ): Promise<SpeechTranscribeResult> {
    if (!(pcm16 instanceof Uint8Array) || pcm16.byteLength === 0) throw new Error("invalid_audio");
    if (pcm16.byteLength % 2 !== 0) throw new Error("invalid_audio");
    if (pcm16.byteLength < MIN_PCM16_BYTES) throw new Error("audio_too_short");
    if (pcm16.byteLength > MAX_PCM16_BYTES) throw new Error("audio_too_large");
    // Cohere Transcribe 2 Nano exposes no vocabulary/prompt API: custom
    // vocabulary cannot be applied to inference. Disclose this explicitly
    // rather than silently ignoring it (WP 11.2 finding #2).
    if (options.vocabulary !== undefined && options.vocabulary.trim().length > 0) throw new Error("unsupported_vocabulary");
    // Pre-model energy/silence gate: silence and non-speech audio must never
    // reach the Cohere recognition model, which hallucinates plausible text on
    // digital silence. Cohere Nano uses the benchmark-supported, lower (more
    // permissive) RMS floor of 0.002 than the 0.003 floor used by existing
    // providers in voice.ts. This is an energy floor, not a full VAD: it does
    // not reject every non-speech signal.
    requireSpeechEnergy(pcm16, 0.002);
    if (this.#disposed) throw new Error("worker_disposed");
    if (this.state === "dead") throw new Error("worker_crashed");
    // Cancellation is pending: no fresh inference may start until the current
    // cancel() has fully completed and the worker is quiescent.
    if (this.#cancelPromise) throw new Error("cancelled");
    // Capture generation before any await so a cancel() during pending
    // initialization or model loading is detected before inference starts.
    const generationBefore = this.#generation;
    if (this.state === "stopped") {
      try {
        await this.warm();
      } catch (error) {
        if (generationBefore !== this.#generation) throw new Error("cancelled");
        throw error;
      }
    }
    if (generationBefore !== this.#generation) throw new Error("cancelled");
    if (this.state !== "warm") throw new Error("worker_not_ready");
    const manager = await this.#ensureManager();
    if (generationBefore !== this.#generation) throw new Error("cancelled");
    if (this.#cancelPromise) throw new Error("cancelled");
    const turnId = `turn-${++this.#turnCounter}-${randomUUID().slice(0, 8)}`;
    this.#generation += 1;
    const generation = this.#generation;
    this.#activeTurnId = turnId;
    const result = await manager.transcribe(pcm16, options).catch((error) => {
      // A cancel/kill that fenced this turn: report `cancelled` regardless of
      // the underlying manager error (worker_stopped, worker_killed, etc.).
      if (generation !== this.#generation || this.#activeTurnId !== turnId) {
        throw new Error("cancelled");
      }
      throw error;
    });
    // A cancel or superseding turn fenced this result: never return it.
    if (generation !== this.#generation || this.#activeTurnId !== turnId) {
      throw new Error("cancelled");
    }
    return { ...result, turnId };
  }

  // Returns true while `turnId` is still the active (un-cancelled, un-superseded)
  // turn. Callers use this to reject late results from cancelled turns.
  isCurrent(turnId: string): boolean {
    return this.#activeTurnId === turnId;
  }

  // Generation fence: cancels the in-flight turn and, if the worker does not
  // stand down within cancelFenceMs, terminates it. Increments the wrapper
  // generation so any in-flight transcribe() promise rejects with `cancelled`,
  // and clears the active turnId so late results are discarded by isCurrent().
  // Cancel only affects an existing manager: it never spawns a worker. If a
  // warm() is pending, its initPromise is rejected so transcribe()/warm()
  // settle within the cancellation boundary instead of waiting for a slow
  // model load to complete.
  async cancel(reason = "cancelled"): Promise<SpeechCancelResult> {
    if (this.#disposed) return { rejected: 0, killed: false };
    // Single-flight cancellation: concurrent cancel() calls share the same
    // cancellation operation so overlapping cancels cannot interleave or
    // corrupt the active-turn state.
    if (this.#cancelPromise) {
      // Even when sharing an in-flight cancel, model mutation must still fence
      // pending initialization and model loads immediately.
      if (reason === "model_mutation") {
        this.#lifecycleGeneration += 1;
        this.#rejectPendingInit("cancelled");
      }
      return this.#cancelPromise;
    }

    const operation = this.#performCancellation(reason);
    this.#cancelPromise = operation;

    try {
      return await operation;
    } finally {
      if (this.#cancelPromise === operation) {
        this.#cancelPromise = null;
      }
    }
  }

  async #performCancellation(reason: string): Promise<SpeechCancelResult> {
    this.#generation += 1;
    this.#activeTurnId = null;
    // Model mutation is a lifecycle boundary: pending model-path resolution,
    // manager creation and model loads must be invalidated so they can never
    // resurrect or load a model whose files are about to change. Ordinary
    // cancellation only rejects a pending initialization promptly.
    if (reason === "model_mutation") this.#lifecycleGeneration += 1;
    // Reject any pending initialization so transcribe()/warm() settle
    // promptly instead of waiting for a slow model load.
    if (this.#initReject) this.#rejectPendingInit("cancelled");
    const manager = this.#manager;
    if (!manager) return { rejected: 0, killed: false };
    return await manager.cancel(reason);
  }

  // Disposes the model. terminate: true ends the process; false keeps it.
  // Never creates a manager (and therefore never resolves/spawns a worker)
  // just to unload: packaged production must not touch dev manager paths.
  // With terminate: true every pending initialization is invalidated and
  // awaited so a stale manager cannot spawn a worker before model files change.
  async unload(options: { terminate?: boolean } = {}): Promise<{ terminated: boolean }> {
    if (this.#disposed) return { terminated: false };
    if (options.terminate) {
      this.#lifecycleGeneration += 1;
      this.#rejectPendingInit("cancelled");
    }
    const manager = this.#manager;
    if (!manager) {
      if (options.terminate) await this.#waitPendingInits();
      return { terminated: false };
    }
    const result = await manager.unload(options);
    if (options.terminate) await this.#waitPendingInits();
    return result;
  }

  async stats(): Promise<{ loaded: boolean }> {
    if (this.#disposed) return { loaded: false };
    const manager = this.#manager;
    if (!manager) return { loaded: false };
    return manager.stats();
  }

  // Confirms that no worker process remains: settles pending initialization
  // (retaining stale managers for exit checks), re-checks every retained
  // stale-manager exit record until positively confirmed, then asks the
  // current manager whether its most recent hard-killed child actually exited.
  // Unresolved records are never consumed: repeated attempts keep failing
  // closed until `exited === true`. A manager without waitForExit or a
  // false/rejected confirmation fails closed. No manager after pending
  // initialization settled means there is no current process to confirm.
  async waitForExit(): Promise<{ exited: boolean; ms: number | null }> {
    await this.#waitPendingInits();
    let confirmed = true;
    let ms: number | null = null;
    const confirmedRecords = new Set<PendingWorkerExit>();
    for (const record of [...this.#pendingExitChecks]) {
      const result = await this.#checkPendingWorkerExit(record);
      if (result.exited === true) {
        confirmedRecords.add(record);
      } else {
        confirmed = false;
      }
      if (typeof result.ms === "number") ms = ms === null ? result.ms : Math.max(ms, result.ms);
    }
    if (confirmedRecords.size > 0) {
      this.#pendingExitChecks = this.#pendingExitChecks.filter(record => !confirmedRecords.has(record));
    }
    const manager = this.#manager;
    if (!manager) return { exited: confirmed, ms };
    if (typeof manager.waitForExit !== "function") return { exited: false, ms };
    let result: { exited: boolean; ms: number | null };
    try {
      result = await manager.waitForExit();
    } catch {
      return { exited: false, ms };
    }
    if (!result || result.exited !== true) return { exited: false, ms };
    if (typeof result.ms === "number") ms = ms === null ? result.ms : Math.max(ms, result.ms);
    return { exited: confirmed, ms };
  }

  // Terminal and idempotent disposal. After dispose() the worker cannot be
  // re-used: warm()/transcribe() reject with worker_disposed and further
  // dispose() calls are no-ops. Any already-loaded manager is terminated
  // immediately. Bounded: the manager hard-kills the worker process rather
  // than waiting on a cooperative fence that could hang.
  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#lifecycleGeneration += 1;
    this.#generation += 1;
    this.#activeTurnId = null;
    const manager = this.#manager;
    this.#manager = null;
    if (manager) await manager.dispose().catch(() => {});
    // Bounded disposal: do not wait for a slow manager factory. A pending
    // factory completion observes #disposed and disposes its manager instead
    // of adopting it (see #ensureManager).
  }

  // Bounded shutdown for application quit. Cancels any in-flight turn
  // cooperatively within the cancel fence, then hard-terminates the worker
  // if it is still resident, and disposes the manager. Idempotent and
  // reentrancy-safe: repeated shutdown() calls are no-ops after the first,
  // and a pending initialization is failed closed (worker_disposed) rather
  // than allowed to spawn or resurrect a worker. Bounded by the cancel fence
  // plus an immediate SIGKILL, so Electron's before-quit handler can await
  // it without hanging the process exit.
  async shutdown(options: { shutdownTimeoutMs?: number } = {}): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#lifecycleGeneration += 1;
    this.#generation += 1;
    this.#activeTurnId = null;
    const manager = this.#manager;
    this.#manager = null;
    if (!manager) return;
    // Cooperatively cancel the in-flight turn within the cancel fence.
    try {
      await manager.cancel("shutdown");
    } catch {}
    // If the worker is still resident after the fence, force-terminate it.
    if (manager.pid) {
      try { manager.kill(); } catch {}
    }
    await manager.dispose().catch(() => {});
    // shutdownTimeoutMs is a documented upper bound the caller may enforce;
    // the hard kill above makes cleanup deterministic and fast. Pending
    // manager initialization is failed closed by the #disposed fence in
    // #ensureManager (the stale manager is disposed, never adopted) without
    // waiting on a slow factory.
    void options.shutdownTimeoutMs;
  }

  // ---- factory ----

  static async #createManager(options: Record<string, unknown>): Promise<SpeechWorkerManager> {
    const managerPath = typeof options.managerPath === "string" && options.managerPath.length > 0
      ? resolve(options.managerPath)
      : resolve(repoRoot(), MANAGER_SOURCE);
    const module = (await import(pathToFileURL(managerPath).href)) as {
      LocalSpeechWorker: ManagerConstructor;
    };
    return new module.LocalSpeechWorker(options);
  }
}

// Mutation boundary for ModelManager install/repair/remove. Cancels any
// in-flight inference, cooperatively unloads the model while keeping the child
// process resident for the next warm, and fails closed unless the worker
// confirms it is quiescent (and that any hard kill it issued actually exited).
// Never used by routine transcription; terminal shutdown() remains reserved for
// application quit/disposal.
export async function releaseSpeechWorkerForMutation(worker: Pick<
  LocalSpeechWorker,
  "cancel" | "unload" | "waitForExit" | "loaded"
>): Promise<void> {
  let exit: { exited: boolean; ms: number | null };
  try {
    await worker.cancel("model_mutation");
    await worker.unload({ terminate: true });
    exit = await worker.waitForExit();
  } catch {
    throw new Error("model_worker_unconfirmed");
  }
  if (!exit || exit.exited !== true) throw new Error("model_worker_unconfirmed");
  if (worker.loaded) throw new Error("model_worker_unconfirmed");
}
