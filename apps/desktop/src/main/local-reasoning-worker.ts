// LocalReasoningWorker: isolated, lazy, loopback-only llama-server sidecar.
//
// Design boundaries (WP 12.3):
// - Strictly lazy: never spawns on app startup; starts only on explicit warm()
//   or complete().
// - Loopback-only (`127.0.0.1`) ephemeral OS-assigned port with a
//   cryptographically random 32-byte hex per-launch bearer token passed via
//   `--api-key`. Never binds to `0.0.0.0` or any external interface.
// - Non-elevated child process with no OS/UIA/microphone/file-write authority.
// - Zero raw prompts, UI labels, bearer tokens, or model outputs in logs or
//   thrown error messages.
// - Single-flight warm, configurable idle unload (default 5 min), crash
//   containment (no silent auto-retry, zero cloud fallback), and persistent
//   confirmed-exit tracking for ModelManager mutation fencing.

import { randomBytes } from "node:crypto";
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import { join, resolve } from "node:path";

export type ReasoningWorkerErrorCode =
  | "reasoning_worker_crashed"
  | "reasoning_worker_unavailable"
  | "reasoning_worker_timeout"
  | "reasoning_worker_cancelled"
  | "reasoning_worker_disposed"
  | "reasoning_worker_invalid_response"
  | "model_worker_unconfirmed";

export class ReasoningWorkerError extends Error {
  constructor(readonly code: ReasoningWorkerErrorCode) {
    super(code);
    this.name = "ReasoningWorkerError";
  }
}

export type ReasoningWorkerState = "stopped" | "starting" | "ready" | "dead" | "disposed";

export type ReasoningPaths = {
  exePath: string;
  modelPath: string;
  mmprojPath?: string;
  backend: "cpu" | "vulkan";
};

export type ReasoningCompletionRequest = {
  systemPrompt: string;
  userPrompt: string;
  grammar?: string;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type ReasoningVisionRequest = {
  systemPrompt: string;
  userPrompt: string;
  imagePng: Buffer;
  grammar?: string;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type ReasoningCompletionResult = {
  text: string;
  elapsedMs: number;
};

export type ReasoningCancelResult = {
  reason: string;
  turnInvalidatedMs: number;
  cooperativeCancellationMs: number;
  hardKillInitiationMs: number | null;
  killed: boolean;
  rejected: number;
};

export type ReasoningChildHandle = {
  pid?: number | undefined;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill: (signal?: NodeJS.Signals | number) => boolean;
  once: (event: string, listener: (...args: any[]) => void) => unknown;
  off: (event: string, listener: (...args: any[]) => void) => unknown;
};

export type LocalReasoningWorkerOptions = {
  packaged?: boolean;
  resourcesRoot?: string;
  appRoot?: string;
  backend?: "cpu" | "vulkan";
  modelFilename?: string;
  resolveModelPath?: () => Promise<string | null>;
  resolveMmprojPath?: () => Promise<string | null>;
  idleUnloadMs?: number;
  healthTimeoutMs?: number;
  healthPollMs?: number;
  exitGraceMs?: number;
  killTimeoutMs?: number;
  cancelFenceMs?: number;
  cancelKillReserveMs?: number;
  contextSize?: number;
  threads?: number;
  resolvePaths?: () => Promise<ReasoningPaths>;
  spawnImpl?: (exePath: string, args: readonly string[]) => ReasoningChildHandle;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  allocatePort?: () => Promise<number>;
  killTree?: (pid: number) => Promise<boolean>;
  tokenFactory?: () => string;
};

const DEFAULT_IDLE_UNLOAD_MS = 5 * 60_000;
const DEFAULT_HEALTH_TIMEOUT_MS = 60_000;
const DEFAULT_HEALTH_POLL_MS = 100;
const DEFAULT_EXIT_GRACE_MS = 500;
const DEFAULT_KILL_TIMEOUT_MS = 5_000;
const DEFAULT_CANCEL_FENCE_MS = 250;
const DEFAULT_CANCEL_KILL_RESERVE_MS = 50;
const DEFAULT_COMPLETION_TIMEOUT_MS = 30_000;
const DEFAULT_CONTEXT_SIZE = 2048;
const DEFAULT_MAX_TOKENS = 192;
const DEFAULT_MODEL_FILENAME = "qwen2.5-1.5b-instruct-q4_k_m.gguf";
const MAX_VISION_IMAGE_BYTES = 8 * 1024 * 1024;
const LOOPBACK_HOST = "127.0.0.1";

function allocateEphemeralLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.once("error", () => rejectPort(new ReasoningWorkerError("reasoning_worker_unavailable")));
    server.listen(0, LOOPBACK_HOST, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(err => {
        if (err || !Number.isInteger(port) || port <= 0) {
          rejectPort(new ReasoningWorkerError("reasoning_worker_unavailable"));
          return;
        }
        resolvePort(port);
      });
    });
  });
}

function defaultKillTree(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(true);
  if (process.platform === "win32") {
    return new Promise(resolveKill => {
      const killer = nodeSpawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true
      });
      killer.once("error", () => resolveKill(false));
      killer.once("exit", () => resolveKill(true));
    });
  }
  try {
    process.kill(pid, "SIGKILL");
    return Promise.resolve(true);
  } catch (error) {
    return Promise.resolve((error as NodeJS.ErrnoException).code === "ESRCH");
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    const reason = signal.reason;
    return Promise.reject(reason instanceof ReasoningWorkerError ? reason : new ReasoningWorkerError("reasoning_worker_cancelled"));
  }
  return new Promise<T>((resolveRace, rejectRace) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      const reason = signal.reason;
      rejectRace(reason instanceof ReasoningWorkerError ? reason : new ReasoningWorkerError("reasoning_worker_cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolveRace(value);
      },
      error => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        rejectRace(error);
      }
    );
  });
}

function isExited(child: ReasoningChildHandle): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function waitForChildExit(child: ReasoningChildHandle, timeoutMs: number): Promise<boolean> {
  if (isExited(child)) return Promise.resolve(true);
  return new Promise(resolveExit => {
    let settled = false;
    const finish = (exited: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("close", onExit);
      resolveExit(exited);
    };
    const onExit = (): void => finish(true);
    const timer = setTimeout(() => finish(isExited(child)), Math.max(1, timeoutMs));
    timer.unref?.();
    child.once("exit", onExit);
    child.once("close", onExit);
  });
}

type PendingExitRecord = {
  pid: number | undefined;
  child: ReasoningChildHandle;
};

type ActiveInstance = {
  child: ReasoningChildHandle;
  port: number;
  token: string;
  generation: number;
  mmprojLoaded: boolean;
};

export class LocalReasoningWorker {
  private readonly packaged: boolean;
  private readonly resourcesRoot: string | null;
  private readonly appRoot: string;
  private readonly preferredBackend: "cpu" | "vulkan";
  private readonly modelFilename: string;
  private readonly resolveModelPathImpl: (() => Promise<string | null>) | null;
  private readonly resolveMmprojPathImpl: (() => Promise<string | null>) | null;
  private readonly idleUnloadMs: number;
  private readonly healthTimeoutMs: number;
  private readonly healthPollMs: number;
  private readonly exitGraceMs: number;
  private readonly killTimeoutMs: number;
  private readonly cancelFenceMs: number;
  private readonly cancelKillReserveMs: number;
  private readonly contextSize: number;
  private readonly threads: number;
  private readonly resolvePathsImpl: () => Promise<ReasoningPaths>;
  private readonly spawnImpl: (exePath: string, args: readonly string[]) => ReasoningChildHandle;
  private readonly fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  private readonly allocatePortImpl: () => Promise<number>;
  private readonly killTreeImpl: (pid: number) => Promise<boolean>;
  private readonly tokenFactory: () => string;

  private state: ReasoningWorkerState = "stopped";
  private instance: ActiveInstance | null = null;
  private warmPromise: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private turnGeneration = 0;
  private disposed = false;
  private readonly activeRequests = new Set<AbortController>();
  private readonly activeInFlight = new Set<Promise<void>>();
  private readonly pendingExitChecks: PendingExitRecord[] = [];

  constructor(options: LocalReasoningWorkerOptions = {}) {
    this.packaged = options.packaged ?? false;
    this.resourcesRoot = options.resourcesRoot ?? (this.packaged ? process.resourcesPath : null);
    this.appRoot = options.appRoot ?? process.cwd();
    this.preferredBackend = options.backend ?? "cpu";
    this.modelFilename = options.modelFilename ?? DEFAULT_MODEL_FILENAME;
    this.resolveModelPathImpl = options.resolveModelPath ?? null;
    this.resolveMmprojPathImpl = options.resolveMmprojPath ?? null;
    this.idleUnloadMs = options.idleUnloadMs ?? DEFAULT_IDLE_UNLOAD_MS;
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    this.healthPollMs = options.healthPollMs ?? DEFAULT_HEALTH_POLL_MS;
    this.exitGraceMs = options.exitGraceMs ?? DEFAULT_EXIT_GRACE_MS;
    this.killTimeoutMs = options.killTimeoutMs ?? DEFAULT_KILL_TIMEOUT_MS;
    this.cancelFenceMs = options.cancelFenceMs ?? DEFAULT_CANCEL_FENCE_MS;
    this.cancelKillReserveMs = options.cancelKillReserveMs ?? DEFAULT_CANCEL_KILL_RESERVE_MS;
    this.contextSize = options.contextSize ?? DEFAULT_CONTEXT_SIZE;
    this.threads = options.threads ?? Math.max(1, Math.min(8, Math.floor(os.cpus().length / 2)));
    this.resolvePathsImpl = options.resolvePaths ?? (() => this.defaultResolvePaths());
    this.spawnImpl =
      options.spawnImpl ??
      ((exePath, args) =>
        nodeSpawn(exePath, [...args], {
          stdio: ["ignore", "ignore", "ignore"],
          windowsHide: true
        }));
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.allocatePortImpl = options.allocatePort ?? allocateEphemeralLoopbackPort;
    this.killTreeImpl = options.killTree ?? defaultKillTree;
    this.tokenFactory = options.tokenFactory ?? (() => randomBytes(32).toString("hex"));
  }

  get currentState(): ReasoningWorkerState {
    return this.state;
  }

  /** Safe loopback endpoint metadata without exposing the bearer token. */
  endpointInfo(): { host: "127.0.0.1"; port: number } | null {
    if (!this.instance || this.state !== "ready") return null;
    return { host: LOOPBACK_HOST, port: this.instance.port };
  }

  get isLoaded(): boolean {
    return this.state === "ready" && this.instance !== null;
  }

  private async defaultResolvePaths(): Promise<ReasoningPaths> {
    if (this.packaged) {
      if (!this.resourcesRoot) throw new ReasoningWorkerError("reasoning_worker_unavailable");
      const exePath = join(this.resourcesRoot, "native", "reasoning", "llama-server.exe");
      const modelPath = this.resolveModelPathImpl ? await this.resolveModelPathImpl() : null;
      if (!existsSync(exePath) || !modelPath || !existsSync(modelPath)) {
        throw new ReasoningWorkerError("reasoning_worker_unavailable");
      }
      const mmprojPath = this.resolveMmprojPathImpl ? await this.resolveMmprojPathImpl() : null;
      return {
        exePath,
        modelPath,
        ...(mmprojPath && existsSync(mmprojPath) ? { mmprojPath } : {}),
        backend: this.preferredBackend
      };
    }
    const base = resolve(this.appRoot, ".test-artifacts", "local-ai", "reasoning");
    const backend = this.preferredBackend;
    const exePath = join(base, backend, "llama-server.exe");
    const modelPath = this.resolveModelPathImpl
      ? await this.resolveModelPathImpl()
      : join(base, "models", this.modelFilename);
    if (!existsSync(exePath) || !modelPath || !existsSync(modelPath)) {
      throw new ReasoningWorkerError("reasoning_worker_unavailable");
    }
    const mmprojPath = this.resolveMmprojPathImpl ? await this.resolveMmprojPathImpl() : null;
    return {
      exePath,
      modelPath,
      ...(mmprojPath && existsSync(mmprojPath) ? { mmprojPath } : {}),
      backend
    };
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleUnload(): void {
    this.clearIdleTimer();
    if (this.disposed || this.idleUnloadMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      if (this.activeRequests.size > 0) {
        this.scheduleIdleUnload();
        return;
      }
      void this.unload({ terminate: true }).catch(() => {});
    }, this.idleUnloadMs);
    this.idleTimer.unref?.();
  }

  private abortActiveRequests(code: ReasoningWorkerErrorCode): void {
    for (const controller of this.activeRequests) {
      if (!controller.signal.aborted) {
        controller.abort(new ReasoningWorkerError(code));
      }
    }
    this.activeRequests.clear();
  }

  private trackPendingExit(child: ReasoningChildHandle): void {
    if (isExited(child)) return;
    if (this.pendingExitChecks.some(record => record.child === child)) return;
    this.pendingExitChecks.push({ pid: child.pid, child });
  }

  private async terminateChild(child: ReasoningChildHandle): Promise<boolean> {
    if (isExited(child)) return true;
    try {
      child.kill();
    } catch {
      // Fall through to wait + killTree fallback.
    }
    if (await waitForChildExit(child, this.exitGraceMs)) return true;
    if (typeof child.pid === "number" && child.pid > 0) {
      await this.killTreeImpl(child.pid).catch(() => false);
    }
    const exited = await waitForChildExit(child, this.killTimeoutMs);
    if (!exited) this.trackPendingExit(child);
    return exited;
  }

  async warm(): Promise<void> {
    if (this.disposed) throw new ReasoningWorkerError("reasoning_worker_disposed");
    if (this.state === "ready" && this.instance && !isExited(this.instance.child)) {
      this.scheduleIdleUnload();
      return;
    }
    if (this.warmPromise) return await this.warmPromise;

    const myGeneration = ++this.generation;
    this.state = "starting";
    const promise = this.startInstance(myGeneration).finally(() => {
      if (this.warmPromise === promise) this.warmPromise = null;
    });
    this.warmPromise = promise;
    return await promise;
  }

  private async startInstance(myGeneration: number): Promise<void> {
    const paths = await this.resolvePathsImpl();
    if (this.disposed || this.generation !== myGeneration) {
      throw new ReasoningWorkerError(this.disposed ? "reasoning_worker_disposed" : "reasoning_worker_cancelled");
    }

    const port = await this.allocatePortImpl();
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new ReasoningWorkerError("reasoning_worker_unavailable");
    }
    const token = this.tokenFactory();
    if (typeof token !== "string" || token.length < 32) {
      throw new ReasoningWorkerError("reasoning_worker_unavailable");
    }

    const args = [
      "-m",
      paths.modelPath,
      ...(paths.mmprojPath ? ["--mmproj", paths.mmprojPath] : []),
      "--host",
      LOOPBACK_HOST,
      "--port",
      String(port),
      "--api-key",
      token,
      "-c",
      String(this.contextSize),
      "-t",
      String(this.threads),
      "--no-webui",
      "-ngl",
      paths.backend === "vulkan" ? "99" : "0"
    ];

    let child: ReasoningChildHandle;
    try {
      child = this.spawnImpl(paths.exePath, args);
    } catch {
      if (this.generation === myGeneration && !this.disposed) this.state = "dead";
      throw new ReasoningWorkerError("reasoning_worker_unavailable");
    }

    const instance: ActiveInstance = { child, port, token, generation: myGeneration, mmprojLoaded: Boolean(paths.mmprojPath) };
    this.instance = instance;

    child.once("exit", () => {
      if (this.instance === instance && this.generation === myGeneration) {
        this.instance = null;
        this.clearIdleTimer();
        if (!this.disposed) this.state = "dead";
        this.abortActiveRequests("reasoning_worker_crashed");
      }
    });

    try {
      await this.waitForHealth(instance, myGeneration);
      if (this.disposed || this.generation !== myGeneration || this.instance !== instance) {
        await this.terminateChild(child);
        throw new ReasoningWorkerError(this.disposed ? "reasoning_worker_disposed" : "reasoning_worker_cancelled");
      }
      this.state = "ready";
      this.scheduleIdleUnload();
    } catch (error) {
      await this.terminateChild(child);
      if (this.instance === instance) this.instance = null;
      if (this.generation === myGeneration && !this.disposed) this.state = "dead";
      if (error instanceof ReasoningWorkerError) throw error;
      throw new ReasoningWorkerError("reasoning_worker_crashed");
    }
  }

  private async waitForHealth(instance: ActiveInstance, myGeneration: number): Promise<void> {
    const baseUrl = `http://${LOOPBACK_HOST}:${instance.port}`;
    const deadline = Date.now() + this.healthTimeoutMs;
    while (Date.now() < deadline) {
      if (this.disposed || this.generation !== myGeneration) {
        throw new ReasoningWorkerError(this.disposed ? "reasoning_worker_disposed" : "reasoning_worker_cancelled");
      }
      if (isExited(instance.child)) {
        throw new ReasoningWorkerError("reasoning_worker_crashed");
      }
      try {
        const response = await this.fetchImpl(`${baseUrl}/health`, {
          headers: { Authorization: `Bearer ${instance.token}` }
        });
        if (response.ok) return;
      } catch {
        // Server still initializing.
      }
      await new Promise<void>(resolveDelay => {
        const timer = setTimeout(resolveDelay, this.healthPollMs);
        timer.unref?.();
      });
    }
    throw new ReasoningWorkerError("reasoning_worker_timeout");
  }

  async complete(request: ReasoningCompletionRequest): Promise<ReasoningCompletionResult> {
    return await this.runCompletion(
      [
        { role: "system", content: request.systemPrompt },
        { role: "user", content: request.userPrompt }
      ],
      request,
      false
    );
  }

  /** In-memory multimodal completion using the loaded `--mmproj` vision pack.
   * Zero temp files; fails closed with `reasoning_worker_unavailable` if no
   * `mmprojPath` is configured (never falls back to Gemini Vision). */
  async completeVision(request: ReasoningVisionRequest): Promise<ReasoningCompletionResult> {
    if (!Buffer.isBuffer(request.imagePng) || request.imagePng.length === 0 || request.imagePng.length > MAX_VISION_IMAGE_BYTES) {
      throw new ReasoningWorkerError("reasoning_worker_invalid_response");
    }
    const base64 = request.imagePng.toString("base64");
    return await this.runCompletion(
      [
        { role: "system", content: request.systemPrompt },
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
            { type: "text", text: request.userPrompt }
          ]
        }
      ],
      request,
      true
    );
  }

  private async runCompletion(
    messages: readonly unknown[],
    request: { grammar?: string; maxTokens?: number; timeoutMs?: number; signal?: AbortSignal },
    requireVision: boolean
  ): Promise<ReasoningCompletionResult> {
    if (this.disposed) throw new ReasoningWorkerError("reasoning_worker_disposed");
    if (request.signal?.aborted) throw new ReasoningWorkerError("reasoning_worker_cancelled");

    const myTurnGeneration = this.turnGeneration;
    await this.warm();
    if (this.disposed || this.turnGeneration !== myTurnGeneration) {
      throw new ReasoningWorkerError(this.disposed ? "reasoning_worker_disposed" : "reasoning_worker_cancelled");
    }
    const instance = this.instance;
    if (!instance || this.state !== "ready" || isExited(instance.child)) {
      throw new ReasoningWorkerError("reasoning_worker_crashed");
    }
    if (requireVision && !instance.mmprojLoaded) {
      throw new ReasoningWorkerError("reasoning_worker_unavailable");
    }

    const myGeneration = instance.generation;
    const timeoutMs = request.timeoutMs ?? DEFAULT_COMPLETION_TIMEOUT_MS;
    const controller = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new ReasoningWorkerError("reasoning_worker_timeout"));
    }, timeoutMs);
    timer.unref?.();

    const onCallerAbort = (): void => {
      controller.abort(new ReasoningWorkerError("reasoning_worker_cancelled"));
    };
    request.signal?.addEventListener("abort", onCallerAbort, { once: true });

    let resolveInFlight!: () => void;
    const inFlightPromise = new Promise<void>(resolveDone => {
      resolveInFlight = resolveDone;
    });
    this.activeRequests.add(controller);
    this.activeInFlight.add(inFlightPromise);
    this.clearIdleTimer();
    const started = performance.now();

    try {
      const body: Record<string, unknown> = {
        messages,
        temperature: 0,
        max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
        chat_template_kwargs: { enable_thinking: false }
      };
      if (typeof request.grammar === "string" && request.grammar.length > 0) {
        body.grammar = request.grammar;
      }

      const fetchPromise = this.fetchImpl(`http://${LOOPBACK_HOST}:${instance.port}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${instance.token}`
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      // Keep the raw transport promise tracked so cancel() only treats the
      // turn as cooperatively cancelled once the underlying transport settles.
      let resolveTransport!: () => void;
      const transportDone = new Promise<void>(resolveDone => {
        resolveTransport = resolveDone;
      });
      this.activeInFlight.delete(inFlightPromise);
      this.activeInFlight.add(transportDone);
      fetchPromise.then(
        () => {
          this.activeInFlight.delete(transportDone);
          resolveTransport();
        },
        () => {
          this.activeInFlight.delete(transportDone);
          resolveTransport();
        }
      );

      const response = await raceWithAbort(fetchPromise, controller.signal);

      if (this.disposed || this.generation !== myGeneration || this.turnGeneration !== myTurnGeneration) {
        throw new ReasoningWorkerError(this.disposed ? "reasoning_worker_disposed" : "reasoning_worker_cancelled");
      }
      if (!response.ok) {
        throw new ReasoningWorkerError("reasoning_worker_invalid_response");
      }
      const data = (await raceWithAbort(response.json(), controller.signal)) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      if (this.disposed || this.generation !== myGeneration || this.turnGeneration !== myTurnGeneration) {
        throw new ReasoningWorkerError(this.disposed ? "reasoning_worker_disposed" : "reasoning_worker_cancelled");
      }
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        throw new ReasoningWorkerError("reasoning_worker_invalid_response");
      }
      return {
        text: content,
        elapsedMs: Number((performance.now() - started).toFixed(1))
      };
    } catch (error) {
      if (error instanceof ReasoningWorkerError) throw error;
      if (this.turnGeneration !== myTurnGeneration) throw new ReasoningWorkerError("reasoning_worker_cancelled");
      if (timedOut) throw new ReasoningWorkerError("reasoning_worker_timeout");
      if (request.signal?.aborted) throw new ReasoningWorkerError("reasoning_worker_cancelled");
      if (controller.signal.aborted) {
        const reason = controller.signal.reason;
        if (reason instanceof ReasoningWorkerError) throw reason;
        throw new ReasoningWorkerError("reasoning_worker_cancelled");
      }
      if (!isExited(instance.child)) {
        throw new ReasoningWorkerError("reasoning_worker_unavailable");
      }
      throw new ReasoningWorkerError("reasoning_worker_crashed");
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onCallerAbort);
      this.activeRequests.delete(controller);
      this.activeInFlight.delete(inFlightPromise);
      resolveInFlight();
      if (this.state === "ready" && this.instance === instance && !this.disposed) {
        this.scheduleIdleUnload();
      }
    }
  }

  /** Generation-fenced cancellation meeting the <= 250 ms budget via cooperative
   * wait followed by hard kill if an in-flight request does not yield. */
  async cancel(reason = "stop"): Promise<ReasoningCancelResult> {
    const started = performance.now();
    this.turnGeneration += 1;
    const rejected = this.activeRequests.size;
    const pending = [...this.activeInFlight];
    this.abortActiveRequests("reasoning_worker_cancelled");
    const turnInvalidatedMs = Number((performance.now() - started).toFixed(2));

    if (pending.length === 0 && !this.warmPromise) {
      return {
        reason,
        turnInvalidatedMs,
        cooperativeCancellationMs: turnInvalidatedMs,
        hardKillInitiationMs: null,
        killed: false,
        rejected
      };
    }

    const cooperativeBudgetMs = Math.max(1, this.cancelFenceMs - this.cancelKillReserveMs);
    const settled = await new Promise<boolean>(resolveSettled => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolveSettled(false);
      }, cooperativeBudgetMs);
      timer.unref?.();
      Promise.allSettled(pending).then(() => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolveSettled(this.activeInFlight.size === 0 && !this.warmPromise);
      });
    });

    const cooperativeCancellationMs = Number((performance.now() - started).toFixed(2));
    if (settled) {
      return {
        reason,
        turnInvalidatedMs,
        cooperativeCancellationMs,
        hardKillInitiationMs: null,
        killed: false,
        rejected
      };
    }

    const hardKillInitiationMs = Number((performance.now() - started).toFixed(2));
    this.clearIdleTimer();
    this.generation += 1;
    const instance = this.instance;
    this.instance = null;
    if (!this.disposed) this.state = "stopped";
    if (instance) {
      await this.terminateChild(instance.child);
    }
    return {
      reason,
      turnInvalidatedMs,
      cooperativeCancellationMs,
      hardKillInitiationMs,
      killed: instance !== null,
      rejected
    };
  }

  async unload(options: { terminate?: boolean } = {}): Promise<{ unloaded: boolean; exited: boolean }> {
    this.clearIdleTimer();
    this.generation += 1;
    this.turnGeneration += 1;
    this.abortActiveRequests("reasoning_worker_cancelled");

    const instance = this.instance;
    this.instance = null;
    if (!this.disposed) this.state = "stopped";

    if (!instance) {
      const allExited = await this.waitForExit(this.exitGraceMs);
      return { unloaded: true, exited: allExited };
    }

    if (options.terminate === false) {
      this.trackPendingExit(instance.child);
      return { unloaded: true, exited: isExited(instance.child) };
    }

    const exited = await this.terminateChild(instance.child);
    if (!exited) this.trackPendingExit(instance.child);
    return { unloaded: true, exited };
  }

  async waitForExit(timeoutMs = DEFAULT_KILL_TIMEOUT_MS): Promise<boolean> {
    if (this.instance) {
      this.trackPendingExit(this.instance.child);
    }
    if (this.pendingExitChecks.length === 0) return true;

    const remaining: PendingExitRecord[] = [];
    for (const record of this.pendingExitChecks) {
      const exited = await waitForChildExit(record.child, timeoutMs);
      if (!exited) remaining.push(record);
    }
    this.pendingExitChecks.length = 0;
    this.pendingExitChecks.push(...remaining);
    return remaining.length === 0;
  }

  /** Mutation-fencing helper mirroring releaseSpeechWorkerForMutation(). */
  async releaseForMutation(timeoutMs = DEFAULT_KILL_TIMEOUT_MS): Promise<void> {
    const result = await this.unload({ terminate: true });
    const confirmed = result.exited && (await this.waitForExit(timeoutMs));
    if (!confirmed) {
      throw new ReasoningWorkerError("model_worker_unconfirmed");
    }
  }

  /** Terminal, idempotent shutdown reserved for app quit. */
  async shutdown(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.state = "disposed";
    this.clearIdleTimer();
    this.generation += 1;
    this.turnGeneration += 1;
    this.abortActiveRequests("reasoning_worker_disposed");
    const instance = this.instance;
    this.instance = null;
    if (instance) {
      await this.terminateChild(instance.child);
    }
    await this.waitForExit(this.killTimeoutMs);
  }
}
