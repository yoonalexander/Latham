// Parent-side manager for the isolated local speech worker.
//
// Responsibilities the worker cannot have:
//   * lifecycle — spawn, warm, idle unload, explicit unload, restart;
//   * the cancellation fence — a cancelled turn can never resolve later;
//   * hard termination — a cooperative abort that does not land in time ends
//     in TerminateProcess, never in a silent hang;
//   * crash containment — a dead worker fails the pending turn and stays dead
//     until the next explicit warm-up. It never auto-retries and never falls
//     back to a cloud provider.
//
// The manager holds no microphone, network or OS-authority surface either: it
// only moves bounded PCM in and validated text out.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { MAX_LINE_BYTES, MAX_PCM16_BYTES, MIN_PCM16_BYTES, parseResult, validateTranscript } from "./protocol.mjs";

export const States = Object.freeze({
  stopped: "stopped",
  loading: "loading",
  warm: "warm",
  inferring: "inferring",
  dead: "dead"
});

const defaultOptions = {
  workerPath: null,
  modelPath: null,
  modulePath: null,
  device: "auto",
  threads: 0,
  // External hard deadline for SIGKILL issuance after cancel() starts.
  cancelFenceMs: 250,
  // Scheduling reserve carved out of cancelFenceMs for the cooperative wait.
  // A timer armed for the full fence always fires late by the platform timer
  // granularity plus event-loop delay (measured up to ~16 ms on Windows), so
  // the cooperative wait ends early enough that kill initiation still lands
  // inside cancelFenceMs. See docs/evaluation.md for the measurement.
  cancelKillReserveMs: 50,
  inferenceTimeoutMs: 20_000,
  loadTimeoutMs: 60_000,
  idleUnloadMs: 5 * 60_000,
  terminateOnIdleUnload: true,
  // Maximum wait per killed child for a positive exit confirmation before
  // waitForExit() reports it as still unresolved (the record is retained).
  exitWaitMs: 5_000,
  execPath: process.execPath
};

export class LocalSpeechWorker {
  #options;
  #child = null;
  #state = States.stopped;
  #pending = new Map();
  #generation = 0;
  #turnCounter = 0;
  #requestCounter = 0;
  #activeTurn = null;
  #activeRequestId = null;
  #cancelAck = null;
  #idleTimer = null;
  #startedAt = 0;
  #warmAt = 0;
  #lastError = null;
  #loads = 0;
  #warmPromise = null;
  // Single-flight cancellation: concurrent cancel() calls share the same
  // operation so overlapping cancels cannot corrupt active-turn/request state.
  #cancelPromise = null;
  // Persistent hard-kill exit confirmations. Each hard-killed child stays
  // tracked by its ChildProcess identity (never by reusable PID alone) until
  // its own positive exit is observed. Spawning a new child, killing a second
  // child, repeated unloads, or recovery after cancellation never discards an
  // earlier unresolved record. Removed only after `exited === true`.
  #pendingExitChecks = [];
  #loadedModelPath = null;
  #loadedModulePath = null;
  // Monotonic warm ownership. Every hard kill/cancellation/unload invalidates
  // the in-flight load so a late `ready` frame can never resurrect a model
  // path or state after the model files were removed or replaced.
  #warmToken = 0;

  constructor(options = {}) {
    this.#options = { ...defaultOptions, ...options };
    if (!this.#options.workerPath) throw new Error("missing_worker_path");
    this.#options.workerPath = resolve(this.#options.workerPath);
    if (this.#options.modelPath) this.#options.modelPath = resolve(this.#options.modelPath);
    if (this.#options.modulePath) this.#options.modulePath = resolve(this.#options.modulePath);
  }

  get state() { return this.#state; }
  get generation() { return this.#generation; }
  get lastError() { return this.#lastError; }
  get pid() { return this.#child?.pid ?? null; }
  get loads() { return this.#loads; }
  get loaded() { return this.#state === States.warm || this.#state === States.inferring; }
  get uptimeMs() { return this.#startedAt ? Date.now() - this.#startedAt : 0; }
  get warmSinceMs() { return this.#warmAt ? Date.now() - this.#warmAt : 0; }

  // Spawns and loads the model. Idempotent while warm or loading. Optional
  // `modelPath`/`modulePath` overrides let the main process bind a newly
  // resolved model from the ModelManager without respawning the worker child.
  async warm(overrides = {}) {
    const modelPath = typeof overrides.modelPath === "string" ? resolve(overrides.modelPath) : this.#options.modelPath;
    const modulePath = typeof overrides.modulePath === "string" ? resolve(overrides.modulePath) : this.#options.modulePath;
    if (this.#state === States.warm) {
      if (modelPath !== this.#loadedModelPath || modulePath !== this.#loadedModulePath) throw new Error("model_changed");
      return { loadMs: 0, reused: true, device: null };
    }
    if (this.#state === States.loading && this.#warmPromise) return this.#warmPromise;
    if (this.#state === States.dead) {
      this.#state = States.stopped;
      this.#child = null;
      this.#warmPromise = null;
    }
    this.#spawn();
    const child = this.#child;
    const token = ++this.#warmToken;
    const generation = this.#generation;
    this.#state = States.loading;
    const warmPromise = this.#request({
      t: "init",
      modelPath,
      modulePath,
      device: this.#options.device,
      threads: this.#options.threads
    }, this.#options.loadTimeoutMs)
      .then(message => {
        // Ownership fence: a cancel, hard kill, unload or newer warm owns the
        // lifecycle now. A stale completion must never set loaded paths/state,
        // increment loads, arm an idle timer, or report success to the caller.
        if (generation !== this.#generation || this.#child !== child || token !== this.#warmToken || this.#state !== States.loading) {
          throw new Error("cancelled");
        }
        this.#state = States.warm;
        this.#loadedModelPath = modelPath;
        this.#loadedModulePath = modulePath;
        this.#warmAt = Date.now();
        this.#loads += 1;
        this.#armIdleTimer();
        return { loadMs: message.loadMs, device: message.device, modelBytes: message.modelBytes, reused: false };
      })
      .catch(error => {
        // A stale load rejection must not overwrite the newer lifecycle state.
        if (generation !== this.#generation || this.#child !== child || token !== this.#warmToken) {
          throw error;
        }
        this.#lastError = error.message;
        // A cancellation is a state change the caller asked for, not a crash.
        // Any other load failure leaves the worker dead until warm() is retried.
        // If cancellation already moved us out of loading (hard kill to
        // stopped), the rejection that follows must not overwrite that state
        // with dead.
        if (error.message === "cancelled") {
          if (this.#state === States.loading) this.#hardKill(States.stopped);
        } else if (this.#state === States.loading) {
          this.#hardKill(States.dead);
        }
        throw error;
      });
    this.#warmPromise = warmPromise;
    return warmPromise;
  }

  // One bounded utterance. Rejects with `cancelled` and can never resolve later
  // if cancel()/kill()/dispose() runs first.
  async transcribe(pcm16, { language = "en", style = "verbatim", timeoutMs } = {}) {
    if (!(pcm16 instanceof Uint8Array) || pcm16.byteLength === 0) throw new Error("invalid_audio");
    if (pcm16.byteLength % 2 !== 0) throw new Error("invalid_audio");
    if (pcm16.byteLength < MIN_PCM16_BYTES) throw new Error("audio_too_short");
    // Bounded before the IPC hop: an oversized utterance must never become a
    // multi-megabyte frame that the worker has to parse and discard.
    if (pcm16.byteLength > MAX_PCM16_BYTES) throw new Error("audio_too_large");
    if (this.#state === States.dead) throw new Error("worker_crashed");
    // Cancellation is pending: no fresh inference may start until the current
    // cancel() has fully completed and the worker is quiescent.
    if (this.#cancelPromise) throw new Error("cancelled");
    if (this.#state === States.stopped) await this.warm();
    // Re-check after the async warm-up boundary: a cancel() may have landed
    // while warm-up was in flight.
    if (this.#cancelPromise) throw new Error("cancelled");
    if (this.#state !== States.warm) throw new Error("worker_not_ready");
    this.#clearIdleTimer();
    const turnId = `turn-${++this.#turnCounter}-${randomUUID().slice(0, 8)}`;
    const generation = this.#generation;
    this.#state = States.inferring;
    this.#activeTurn = turnId;
    try {
      const message = await this.#request({
        t: "transcribe",
        turnId,
        pcm16: Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength).toString("base64"),
        language,
        style
      }, timeoutMs ?? this.#options.inferenceTimeoutMs, generation);
      if (generation !== this.#generation) throw new Error("stale_result");
      return parseResult(message, { turnId });
    } finally {
      if (this.#activeTurn === turnId) this.#activeTurn = null;
      this.#activeRequestId = null;
      if (this.#state === States.inferring) this.#state = this.#child ? States.warm : States.dead;
      if (this.#state === States.warm) this.#armIdleTimer();
    }
  }

  // Generation fence. The in-flight turn is rejected synchronously, so no
  // caller can act on it again; a late worker result is discarded by turn id.
  // `cancelFenceMs` is the external deadline for SIGKILL issuance, not the
  // cooperative wait: the worker gets `cancelFenceMs - cancelKillReserveMs` to
  // stand down cooperatively, leaving room for timer granularity and event-loop
  // scheduling before the process is terminated.
  async cancel(reason = "cancelled") {
    // Single-flight cancellation at the manager boundary: concurrent cancel()
    // calls share the same operation so overlapping cancels cannot interleave
    // or corrupt the active-turn/request state.
    if (this.#cancelPromise) {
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

  // Monotonic timing marks for the most recent cancellation. All values are
  // milliseconds relative to the start of the cancel() call:
  //   turnInvalidatedMs        - in-flight turn rejection / generation fence
  //   cooperativeCancellationMs - cooperative ack (or fence expiry if it times out)
  //   hardKillInitiationMs     - SIGKILL issuance; absent when no kill occurred
  async #performCancellation(reason) {
    const startedAt = performance.now();
    this.#generation += 1;
    const activeTurn = this.#activeTurn;
    const requestId = this.#activeRequestId;
    this.#activeTurn = null;
    this.#clearIdleTimer();
    const rejected = this.#rejectAll(reason);
    const timings = { turnInvalidatedMs: performance.now() - startedAt };
    if (!this.#child || this.#state === States.stopped) {
      return { rejected, killed: false, latencyMs: 0, turnId: activeTurn, timings };
    }
    // A native model load cannot be interrupted cooperatively, so
    // cancelling during load ends the process rather than leaving a
    // half-loaded model resident behind a request nobody is waiting for.
    if (this.#state === States.loading) {
      const killedAt = this.#hardKill(States.stopped);
      timings.hardKillInitiationMs = killedAt - startedAt;
      return { rejected, killed: true, latencyMs: 0, turnId: activeTurn, duringLoad: true, timings };
    }
    if (!requestId) {
      if (this.#state === States.inferring) this.#state = States.warm;
      return { rejected, killed: false, latencyMs: 0, turnId: activeTurn, timings };
    }
    const t0 = Date.now();
    const child = this.#child;
    const ack = new Promise(resolveAck => { this.#cancelAck = { id: requestId, resolve: resolveAck }; });
    try {
      child.stdin.write(`${JSON.stringify({ t: "cancel", id: requestId })}\n`);
    } catch {
      const killedAt = this.#hardKill(States.dead);
      timings.hardKillInitiationMs = killedAt - startedAt;
      return { rejected, killed: true, latencyMs: Date.now() - t0, turnId: activeTurn, timings };
    }
    // The cooperative wait is bounded by a monotonic deadline shorter than the
    // external fence, so the kill that follows still starts inside
    // cancelFenceMs. The reserve never consumes more than half a custom fence.
    const fenceMs = this.#options.cancelFenceMs;
    const reserveMs = Math.min(this.#options.cancelKillReserveMs, fenceMs / 2);
    const cooperativeWait = this.#deadlineWait(startedAt + fenceMs - reserveMs);
    let cooperative;
    try {
      cooperative = await Promise.race([ack, cooperativeWait.promise]);
    } finally {
      // A cooperative ack wins the race: stop the deadline timer chain so no
      // stray timer survives the cancellation.
      cooperativeWait.cancel();
    }
    timings.cooperativeCancellationMs = performance.now() - startedAt;
    this.#cancelAck = null;
    if (cooperative) {
      if (this.#state === States.inferring) this.#state = States.warm;
      this.#armIdleTimer();
      return { rejected, killed: false, latencyMs: Date.now() - t0, turnId: activeTurn, cooperative: true, timings };
    }
    const killedAt = this.#hardKill(States.dead);
    timings.hardKillInitiationMs = killedAt - startedAt;
    return { rejected, killed: true, latencyMs: Date.now() - t0, turnId: activeTurn, cooperative: false, timings };
  }

  // Disposes the model. `terminate: true` ends the process, reclaiming the Koffi
  // and DLL pages plus the Node heap. `terminate: false` disposes the model but
  // keeps the process, so a later warm() reloads the GGUF without a respawn.
  async unload({ terminate = this.#options.terminateOnIdleUnload } = {}) {
    this.#clearIdleTimer();
    if (terminate) {
      // Model mutation boundary: an existing worker process is terminated and
      // its exit is confirmed separately through waitForExit(). Even when no
      // child exists, clear every residual loaded path so a later warm cannot
      // reuse a removed/replaced model.
      if (this.#child) {
        this.#hardKill(States.stopped);
        return { terminated: true };
      }
      this.#warmToken += 1;
      this.#generation += 1;
      this.#state = States.stopped;
      this.#loadedModelPath = null;
      this.#loadedModulePath = null;
      this.#warmAt = 0;
      this.#warmPromise = null;
      this.#activeTurn = null;
      this.#activeRequestId = null;
      this.#cancelAck = null;
      this.#rejectAll("worker_stopped");
      return { terminated: false };
    }
    if (!this.#child) {
      this.#state = States.stopped;
      this.#loadedModelPath = null;
      this.#loadedModulePath = null;
      this.#warmAt = 0;
      return { terminated: false };
    }
    // Already cooperatively unloaded: keep the resident process for the next warm.
    if (this.#state === States.stopped) return { terminated: false };
    try {
      await this.#request({ t: "unload" }, 10_000);
    } catch {
      this.#hardKill(States.stopped);
      return { terminated: true };
    }
    // Cooperative disposal succeeded: the model is gone, the process stays.
    this.#state = States.stopped;
    this.#loadedModelPath = null;
    this.#loadedModulePath = null;
    this.#warmAt = 0;
    this.#rejectAll("worker_stopped");
    return { terminated: false };
  }

  // Unintentional death: the caller sees `worker_killed`/`worker_crashed` and
  // the worker stays dead until an explicit warm().
  kill() {
    this.#hardKill(States.dead);
    return true;
  }

  async stats() {
    if (!this.#child) return { loaded: false, rss: 0, state: this.#state };
    const message = await this.#request({ t: "stats" }, 5_000);
    return { loaded: message.loaded, rss: message.rss, heapUsed: message.heapUsed, device: message.device, loadMs: message.loadMs, state: this.#state };
  }

  // Confirms that every hard-killed child process actually exited. Each kill
  // record is retained across new spawns, later kills, unloads and recovery
  // until that exact child positively exits (bounded 5 s wait per record, then
  // stable unconfirmed until a later check sees the child's exit). With no
  // pending kill the answer reflects whether a current child still exists, so
  // a caller can distinguish quiescence (no process) from an alive worker.
  // Resolves { exited: false, ms: null } when a still-alive or unresolved
  // killed child exists; the wait itself is bounded so callers cannot hang.
  async waitForExit() {
    let confirmed = true;
    let ms = null;
    for (const record of [...this.#pendingExitChecks]) {
      let result = this.#exitRecordConfirmed(record)
        ? { exited: true, ms: record.exitMs ?? 0 }
        : null;
      if (!result) {
        try {
          result = await record.promise;
        } catch {
          result = { exited: false, ms: null };
        }
        if (result?.exited === true) {
          record.exited = true;
          if (typeof result.ms === "number") record.exitMs = result.ms;
        } else if (this.#exitRecordConfirmed(record)) {
          // The child exited after the bounded wait but before this re-check.
          result = { exited: true, ms: record.exitMs ?? 0 };
        }
      }
      if (typeof result?.ms === "number") ms = ms === null ? result.ms : Math.max(ms, result.ms);
      if (result?.exited === true) {
        const index = this.#pendingExitChecks.indexOf(record);
        if (index >= 0) this.#pendingExitChecks.splice(index, 1);
      } else {
        confirmed = false;
      }
    }
    if (this.#child !== null) confirmed = false;
    return { exited: confirmed, ms };
  }

  async dispose() {
    await this.unload({ terminate: true });
  }

  // ---- internals ----

  // Monotonic deadline wait. Platform timers have coarse granularity and can
  // be delayed by event-loop scheduling, so the callback re-checks
  // performance.now() and re-arms for the remaining time instead of trusting
  // one timer to land on the deadline. `cancel()` stops the chain when a
  // cooperative ack wins the race. Resolves false once the deadline is reached.
  #deadlineWait(deadline) {
    let timer = null;
    let done = false;
    const promise = new Promise(resolveWait => {
      const arm = () => {
        if (done) return;
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          done = true;
          resolveWait(false);
          return;
        }
        timer = setTimeout(arm, Math.ceil(remaining));
        timer.unref?.();
      };
      arm();
    });
    return {
      promise,
      cancel() {
        done = true;
        if (timer) { clearTimeout(timer); timer = null; }
      }
    };
  }

  // Tracks one hard-killed child until positive exit. The record retains the
  // ChildProcess reference so a reused PID cannot be mistaken for this child.
  #exitRecordConfirmed(record) {
    if (record.exited) return true;
    if (record.child.exitCode !== null || record.child.signalCode !== null) {
      record.exited = true;
      if (record.exitMs === null) record.exitMs = performance.now() - record.killedAt;
    }
    return record.exited;
  }

  #recordHardKillExit(child, killedAt) {
    const record = {
      pid: child.pid ?? null,
      child,
      killedAt,
      exited: child.exitCode !== null || child.signalCode !== null,
      exitMs: null,
      promise: null,
    };
    if (record.exited) record.exitMs = 0;
    record.promise = new Promise(resolveExit => {
      if (record.exited) {
        resolveExit({ exited: true, ms: 0 });
        return;
      }
      const timer = setTimeout(() => {
        resolveExit({ exited: false, ms: performance.now() - killedAt });
      }, this.#options.exitWaitMs);
      timer.unref?.();
      child.once("exit", () => {
        clearTimeout(timer);
        this.#exitRecordConfirmed(record);
        resolveExit({ exited: true, ms: record.exitMs ?? performance.now() - killedAt });
      });
    });
    this.#pendingExitChecks.push(record);
    return record;
  }

  #hardKill(nextState) {
    const child = this.#child;
    this.#child = null;
    this.#loadedModelPath = null;
    this.#loadedModulePath = null;
    this.#generation += 1;
    this.#warmToken += 1;
    this.#warmPromise = null;
    this.#clearIdleTimer();
    this.#activeTurn = null;
    this.#activeRequestId = null;
    this.#cancelAck = null;
    this.#rejectAll(nextState === States.dead ? "worker_killed" : "worker_stopped");
    this.#state = nextState;
    if (child) {
      // Timestamp taken immediately at SIGKILL issuance: both the cancellation
      // initiation mark and confirmed-exit latency are measured from here.
      const killedAt = performance.now();
      this.#recordHardKillExit(child, killedAt);
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      return killedAt;
    } else {
      // No child existed to kill: preserve every prior hard-kill exit record
      // (confirmed or unresolved) rather than replacing it with a synthetic
      // success. A timeout followed by a failed unload must still be unconfirmed.
      return performance.now();
    }
  }

  #spawn() {
    if (this.#child) return;
    const child = spawn(this.#options.execPath, [this.#options.workerPath], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", LATHAM_ASR_WORKER: "1" }
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", () => {});
    child.stdin.on("error", () => {});
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", line => this.#onLine(line));
    child.once("error", error => {
      this.#lastError = error.message;
      if (this.#child === child) this.#child = null;
      this.#rejectAll("worker_unavailable");
      this.#state = States.dead;
    });
    child.once("exit", code => {
      if (this.#child === child) {
        this.#child = null;
        this.#lastError = `worker_exit_${code}`;
        this.#rejectAll(this.#state === States.dead ? "worker_killed" : "worker_crashed");
        this.#state = States.dead;
      }
    });
    this.#child = child;
    // Never clear #pendingExitChecks here: an older killed child that has not
    // positively exited remains unresolved even while a new child runs.
    this.#startedAt = Date.now();
  }

  #onLine(line) {
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
      this.#rejectAll("frame_too_large");
      this.#hardKill(States.dead);
      return;
    }
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.#rejectAll("malformed_frame");
      this.#hardKill(States.dead);
      return;
    }
    if (!message || typeof message !== "object") return;
    // A cancelled request is acknowledged by any terminal frame for its id: an
    // `error`/`cancelled`, or a `result` that arrived after the abort was
    // requested (native compute cannot always stop mid-flight). Either way the
    // worker has stood down and the process can stay alive.
    if (this.#cancelAck && message.id === this.#cancelAck.id) {
      this.#cancelAck.resolve(true);
      return;
    }
    if (message.t === "cancelled" || message.t === "pong") return;
    if (message.t === "error") {
      const pending = message.id ? this.#pending.get(message.id) : null;
      if (!pending) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.reject(new Error(typeof message.code === "string" ? message.code : "worker_error"));
      return;
    }
    const pending = message.id ? this.#pending.get(message.id) : null;
    if (!pending) return; // late result for a fenced turn: never delivered
    this.#pending.delete(message.id);
    clearTimeout(pending.timer);
    pending.resolve(message);
  }

  #request(payload, timeoutMs, generation = this.#generation) {
    return new Promise((resolvePromise, rejectPromise) => {
      if (!this.#child) { rejectPromise(new Error("worker_not_running")); return; }
      if (generation !== this.#generation) { rejectPromise(new Error("cancelled")); return; }
      const id = `req-${++this.#requestCounter}-${randomUUID().slice(0, 8)}`;
      if (payload.t === "transcribe") this.#activeRequestId = id;
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        rejectPromise(new Error("timeout"));
        // A timeout means the native library stopped cooperating. Restart
        // cleanly rather than leaving a wedged model resident.
        this.#hardKill(States.dead);
      }, timeoutMs);
      this.#pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      try {
        this.#child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`);
      } catch {
        clearTimeout(timer);
        this.#pending.delete(id);
        rejectPromise(new Error("worker_not_running"));
      }
    });
  }

  #rejectAll(code) {
    let count = 0;
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(code));
      this.#pending.delete(id);
      count += 1;
    }
    return count;
  }

  #armIdleTimer() {
    this.#clearIdleTimer();
    const ms = this.#options.idleUnloadMs;
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.#idleTimer = setTimeout(() => { void this.unload(); }, ms);
    this.#idleTimer.unref?.();
  }

  #clearIdleTimer() {
    if (this.#idleTimer) { clearTimeout(this.#idleTimer); this.#idleTimer = null; }
  }
}

export { validateTranscript };
