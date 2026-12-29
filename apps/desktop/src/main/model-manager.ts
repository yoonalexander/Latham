// ModelManager: trusted embedded manifest verification, resumable downloads,
// atomic installation, repair, removal, and runtime resolution.
//
// Design boundaries (WP 11.5):
// - The component manifest is embedded in the build from
//   `scripts/local-speech-manifest.mjs` and validated strictly at load. The
//   renderer can never supply URLs, hashes, paths, or manifest overrides.
// - Only pinned Hugging Face revision URLs from the manifest can be fetched;
//   redirects are validated manually against an exact CDN host allowlist.
// - Downloads are streamed to `.part` files bound to component identity,
//   revision, expected size, and SHA-256. Verification uses streaming SHA-256
//   and constant-time comparison before the same-volume atomic rename commit.
// - Mutations are serialized by an in-process operation guard plus an atomic
//   exclusive lockfile, and are coordinated with the speech worker through
//   caller-supplied hooks. Cancellation is generation-fenced, with a final
//   check immediately before the rename commit.
// - Packaging bundles the native speech runtime under production resource
//   paths. Packaged production never falls back to `.test-artifacts` or
//   roaming AppData. Development/test mode preserves explicit dev resolution.

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import {
  mkdir, open, lstat, readFile, realpath, rename, rm, statfs
} from "node:fs/promises";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import os from "node:os";
import {
  deepFreezeModelManifest,
  isSafeRelativeInstallPath,
  recommendReasoningTier,
  validateModelManifest,
  MANAGED_MODEL_COMPONENT_ID,
  type ModelComponent,
  type ModelErrorCode,
  type ModelManifest,
  type ModelSource,
  type ModelStatus,
  type ReasoningTierRecommendation
} from "../../../../packages/contracts/src/models";
import { generatedModelManifest } from "../../../../packages/contracts/src/model-manifest.generated";

export const MODEL_REDIRECT_HOSTS = Object.freeze(["cdn-lfs.huggingface.co", "us.aws.cdn.hf.co"] as const);
export const MODEL_COMPONENT_ID = MANAGED_MODEL_COMPONENT_ID;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const HASH_CHUNK_BYTES = 1024 * 1024;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 150;
const DEFAULT_LOCK_STALE_MS = 30 * 60_000;
const PROGRESS_THROTTLE_MS = 100;
const USER_AGENT = "Latham/0.9 ModelManager";
const LOCK_RECORD_BYTES = 1024;
const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);

export class ModelManagerError extends Error {
  constructor(readonly code: ModelErrorCode) {
    super(code);
    this.name = "ModelManagerError";
  }
}

export function modelErrorCode(error: unknown): ModelErrorCode {
  return error instanceof ModelManagerError ? error.code : "model_operation_failed";
}

export type ModelRuntimePaths = {
  workerPath: string;
  managerPath: string;
  modulePath: string;
  modelPath: string;
  source: ModelSource;
};

export type ModelManagerHooks = {
  beforeMutation: (componentId: string, kind: ModelMutationKind) => Promise<void>;
  releaseReasoningWorkerForMutation?: (componentId: string, kind: ModelMutationKind) => Promise<void>;
  afterMutation?: () => void | Promise<void>;
  onStatusChange?: () => void;
};

export type ReasoningHardwareInfo = {
  totalRamMb: number;
  vulkanAvailable: boolean;
  recommendation: ReasoningTierRecommendation;
};

// Read-only local hardware tier detection: inspects total system RAM and checks
// for the Vulkan loader DLL without executing native code or emitting telemetry.
export function detectReasoningHardware(deps: {
  totalMemBytes?: () => number;
  vulkanAvailable?: () => boolean;
  systemRoot?: string;
} = {}): ReasoningHardwareInfo {
  const bytes = (deps.totalMemBytes ?? (() => os.totalmem()))();
  const totalRamMb = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes / (1024 * 1024)) : 0;
  const vulkanAvailable = deps.vulkanAvailable
    ? deps.vulkanAvailable()
    : existsSync(join(deps.systemRoot ?? process.env.SystemRoot ?? "C:\\Windows", "System32", "vulkan-1.dll"));
  return {
    totalRamMb,
    vulkanAvailable,
    recommendation: recommendReasoningTier({ totalRamMb, vulkanAvailable })
  };
}

export type ModelMutationKind = "install" | "repair" | "remove";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ModelManagerOptions = {
  packaged?: boolean;
  platform?: string;
  arch?: string;
  argv?: readonly string[];
  env?: Record<string, string | undefined>;
  /** Explicit isolated storage root for tests. Production resolves LocalAppData. */
  storageRoot?: string;
  /** Repo/app root for dev/test runtime and explicit dev model resolution. */
  appRoot?: string;
  /** Packaged resources root (defaults to process.resourcesPath when packaged). */
  resourcesRoot?: string;
  /** Root containing `bundled-models/...`; defaults to resourcesRoot when packaged. */
  bundledRoot?: string;
  /** Allow explicit development fallback under `.test-artifacts/local-ai`. */
  allowDevFallback?: boolean;
  fetchImpl?: FetchLike;
  freeSpace?: (path: string) => Promise<number>;
  now?: () => number;
  idleTimeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  lockStaleMs?: number;
  hooks?: Partial<ModelManagerHooks>;
  /** Override embedded manifest only for validation/keying tests. */
  manifest?: ModelManifest;
  /** Deterministic test seam invoked after verification, just before the commit fence. */
  beforeCommitForTesting?: () => void | Promise<void>;
};

type LockRecord = {
  token: string;
  pid: number;
  createdAt: number;
  componentId: string;
  kind: ModelMutationKind;
  version: 1;
  processStartedAt?: number;
  heartbeatAt?: number;
};

type VerificationCacheEntry = {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  sha256: string;
};

type VerificationCache = {
  version: 1;
  entries: Record<string, VerificationCacheEntry>;
};

type PartialMetadata = {
  version: 1;
  componentId: string;
  revision: string;
  expectedBytes: number;
  sha256: string;
};

type ActiveOperation = {
  generation: number;
  kind: ModelMutationKind;
  componentId: string;
  controller: AbortController;
  status: ModelStatus;
  /** True once the operation has passed its commit point (atomic rename for
   * install/repair, completed deletion for removal). Cancellation after this
   * point reports the actual committed state instead of a rollback. */
  committed: boolean;
  done: Promise<void>;
  resolveDone: () => void;
};

type RuntimeDescriptor = ModelManifest["runtime"];

type ModelPaths = {
  storageRoot: string;
  modelsDir: string;
  downloadsDir: string;
  manifestsDir: string;
  cacheDir: string;
};

const manifestFromSource = deepFreezeModelManifest(validateModelManifest(generatedModelManifest));

function modelRootFromAppRoot(appRoot: string): string {
  return join(appRoot, ".test-artifacts", "local-ai", "asr");
}

function reasoningRootFromAppRoot(appRoot: string): string {
  return join(appRoot, ".test-artifacts", "local-ai", "reasoning");
}

function visionRootFromAppRoot(appRoot: string): string {
  return join(appRoot, ".test-artifacts", "local-ai", "vision");
}

function isLlamaCppComponent(component: ModelComponent): boolean {
  return component.type === "reasoning-model" || component.type === "vision-model" || component.type === "vision-mmproj";
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

// Canonical case-insensitive containment for Windows real paths. Uses path
// relative() so sibling prefixes (`C:\\models-evil`) can never pass.
function isWithinOrEqualNormalized(root: string, candidate: string): boolean {
  const normalizedRoot = normalizeWindowsPath(root);
  const normalizedCandidate = normalizeWindowsPath(candidate);
  if (normalizedRoot === normalizedCandidate) return true;
  return isWithin(normalizedRoot, normalizedCandidate);
}

// Resolve the LocalAppData-backed storage root. Test mode is only honored when
// both trusted test-mode conditions are present: `--latham-test` argv plus the
// explicit `LATHAM_TEST_DATA_DIR` environment variable. Packaged production
// never falls back to roaming AppData or a source checkout.
export function resolveModelStorageRoot(options: {
  argv?: readonly string[];
  env?: Record<string, string | undefined>;
  platform?: string;
  arch?: string;
} = {}): string {
  const argv = options.argv ?? process.argv;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  if (platform !== "win32" || arch !== "x64") throw new ModelManagerError("model_unsupported_platform");
  const testDir = env.LATHAM_TEST_DATA_DIR;
  if (argv.includes("--latham-test") && typeof testDir === "string" && testDir.trim().length > 0) {
    // The existing test-mode boot resolves LATHAM_TEST_DATA_DIR under the
    // isolated test directory; keep model storage inside it as required.
    return join(resolve(testDir), "local-app-data", "Latham");
  }
  const localAppData = env.LOCALAPPDATA;
  if (typeof localAppData !== "string" || localAppData.trim().length === 0 || !isAbsolute(localAppData)) {
    throw new ModelManagerError("model_storage_unavailable");
  }
  // Never fall back to roaming AppData even if LOCALAPPDATA is misconfigured.
  // Windows path comparison is case-insensitive; compare normalized resolved
  // paths so `c:\users\...` and `C:\Users\...` cannot bypass the check.
  const roaming = env.APPDATA;
  if (typeof roaming === "string" && roaming.trim().length > 0 &&
      normalizeWindowsPath(roaming) === normalizeWindowsPath(localAppData)) {
    throw new ModelManagerError("model_storage_unavailable");
  }
  return resolve(localAppData, "Latham");
}

function normalizeWindowsPath(value: string): string {
  return resolve(value).replace(/[\\/]+$/, "").toLowerCase();
}

function pathSegmentsFromRoot(target: string): string[] {
  const resolved = resolve(target);
  const filesystemRoot = parse(resolved).root;
  const segments = [filesystemRoot];
  let current = filesystemRoot;
  for (const segment of relative(filesystemRoot, resolved).split(sep)) {
    if (!segment || segment === ".") continue;
    current = join(current, segment);
    segments.push(current);
  }
  return segments;
}

// Read-only ancestor validation: every existing path component from the
// filesystem root down to the storage root must be a real directory, never a
// symlink/junction/reparse point. Missing trailing components are valid because
// status queries must not create directories.
function checkStorageRootReadOnly(root: string): boolean {
  for (const candidate of pathSegmentsFromRoot(root)) {
    let info;
    try {
      info = lstatSync(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      return false;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) return false;
  }
  return true;
}

function manifestComponent(manifest: ModelManifest, componentId: string): ModelComponent {
  const component = manifest.components.find(item => item.id === componentId);
  if (!component) throw new ModelManagerError("model_component_unknown");
  return component;
}

function validateComponentInput(manifest: ModelManifest, input: unknown): ModelComponent {
  if (typeof input !== "string" || input.length === 0 || input.length > 64) throw new ModelManagerError("model_component_unknown");
  return manifestComponent(manifest, input);
}

function validatePinnedSourceUrl(component: ModelComponent): URL {
  if (!Array.isArray(component.sources) || component.sources.length !== 1) throw new ModelManagerError("model_manifest_invalid");
  const source = component.sources[0];
  if (typeof source !== "string") throw new ModelManagerError("model_manifest_invalid");
  let parsed: URL;
  let repo: URL;
  try {
    parsed = new URL(source);
    repo = new URL(component.sourceRepository);
  } catch { throw new ModelManagerError("model_manifest_invalid"); }
  if (parsed.protocol !== "https:" || parsed.hostname !== "huggingface.co" || parsed.port !== "" ||
      parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") {
    throw new ModelManagerError("model_manifest_invalid");
  }
  const expectedPath = `${repo.pathname}/resolve/${component.revision}/${component.sourceFilename}`;
  if (parsed.pathname !== expectedPath) throw new ModelManagerError("model_manifest_invalid");
  if (parsed.href !== source) throw new ModelManagerError("model_manifest_invalid");
  return parsed;
}

function validateRedirectUrl(location: string, current: URL): URL {
  if (typeof location !== "string" || location.length === 0 || location.length > 2048) throw new ModelManagerError("model_download_failed");
  let parsed: URL;
  try { parsed = new URL(location, current); } catch { throw new ModelManagerError("model_download_failed"); }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || parsed.hash !== "") {
    throw new ModelManagerError("model_download_failed");
  }
  // URL normalizes the default :443 port away, so reject explicit port
  // syntax in the raw authority as well as non-default parsed ports.
  const rawAuthority = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(location)?.[1] ?? /^\/\/([^/?#]*)/.exec(location)?.[1];
  if (rawAuthority !== undefined && /[@:]/.test(rawAuthority)) throw new ModelManagerError("model_download_failed");
  if (parsed.port !== "" && parsed.port !== "443") throw new ModelManagerError("model_download_failed");
  if (!(MODEL_REDIRECT_HOSTS as readonly string[]).includes(parsed.hostname)) throw new ModelManagerError("model_download_failed");
  if (parsed.hostname !== parsed.hostname.toLowerCase()) throw new ModelManagerError("model_download_failed");
  return parsed;
}

function constantTimeEqualHex(actualHex: string, expectedHex: string): boolean {
  if (!SHA256_PATTERN.test(actualHex) || !SHA256_PATTERN.test(expectedHex)) return false;
  return timingSafeEqual(Buffer.from(actualHex, "hex"), Buffer.from(expectedHex, "hex"));
}

async function hashFile(
  path: string,
  signal?: AbortSignal
): Promise<{ bytes: number; sha256: string; identity: { size: number; mtimeMs: number; ctimeMs: number } }> {
  if (signal?.aborted) throw abortError();
  const handle = await open(path, "r");
  try {
    const initial = await handle.stat();
    if (!initial.isFile()) throw new ModelManagerError("model_corrupt");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    let position = 0;
    let bytes = 0;
    while (true) {
      if (signal?.aborted) throw abortError();
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      bytes += bytesRead;
      position += bytesRead;
      hash.update(buffer.subarray(0, bytesRead));
    }
    if (signal?.aborted) throw abortError();
    const final = await handle.stat();
    if (final.size !== initial.size || final.mtimeMs !== initial.mtimeMs || final.ctimeMs !== initial.ctimeMs || bytes !== initial.size) {
      throw new ModelManagerError("model_corrupt");
    }
    return {
      bytes,
      sha256: hash.digest("hex"),
      identity: { size: initial.size, mtimeMs: initial.mtimeMs, ctimeMs: initial.ctimeMs }
    };
  } finally {
    await handle.close();
  }
}

async function hashFileSize(
  path: string,
  expectedBytes: number,
  expectedSha: string,
  signal?: AbortSignal
): Promise<{ ok: true; identity: VerificationCacheEntry } | { ok: false; reason: "missing" | "size" | "checksum" | "io" | "cancelled" }> {
  if (signal?.aborted) return { ok: false, reason: "cancelled" };
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) return { ok: false, reason: "size" };
    if (info.size !== expectedBytes) return { ok: false, reason: "size" };
  } catch (error) {
    return { ok: false, reason: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "io" };
  }
  try {
    const result = await hashFile(path, signal);
    if (result.bytes !== expectedBytes) return { ok: false, reason: "size" };
    if (!constantTimeEqualHex(result.sha256, expectedSha)) return { ok: false, reason: "checksum" };
    return { ok: true, identity: { size: result.identity.size, mtimeMs: result.identity.mtimeMs, ctimeMs: result.identity.ctimeMs, sha256: result.sha256 } };
  } catch (error) {
    if (error instanceof ModelManagerError && error.code === "model_cancelled") return { ok: false, reason: "cancelled" };
    return { ok: false, reason: "io" };
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseJsonRecord(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function validateLockRecord(input: unknown): LockRecord | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (value.version !== 1 || typeof value.token !== "string" || value.token.length < 8 || value.token.length > 128) return null;
  if (typeof value.pid !== "number" || !Number.isInteger(value.pid) || value.pid <= 0) return null;
  if (typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt)) return null;
  if (typeof value.componentId !== "string" || typeof value.kind !== "string") return null;
  if (!["install", "repair", "remove"].includes(value.kind)) return null;
  if (value.processStartedAt !== undefined && (typeof value.processStartedAt !== "number" || !Number.isFinite(value.processStartedAt) || value.processStartedAt < 0)) return null;
  if (value.heartbeatAt !== undefined && (typeof value.heartbeatAt !== "number" || !Number.isFinite(value.heartbeatAt) || value.heartbeatAt < 0)) return null;
  return {
    token: value.token,
    pid: value.pid,
    createdAt: value.createdAt,
    componentId: value.componentId,
    kind: value.kind as ModelMutationKind,
    version: 1,
    ...(value.processStartedAt !== undefined ? { processStartedAt: value.processStartedAt } : {}),
    ...(value.heartbeatAt !== undefined ? { heartbeatAt: value.heartbeatAt } : {})
  };
}

function parseLockRecord(raw: string): LockRecord | null {
  if (typeof raw !== "string" || raw.length === 0 || Buffer.byteLength(raw, "utf8") > LOCK_RECORD_BYTES) return null;
  return validateLockRecord(parseJsonRecord(raw));
}

// Bounded lock reader: never reads an oversized, symlinked or non-file path.
async function readLockRecordFile(path: string): Promise<LockRecord | null> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile() || info.size <= 0 || info.size > LOCK_RECORD_BYTES) return null;
    return parseLockRecord(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

function encodeLockRecord(record: LockRecord): string {
  const payload = JSON.stringify(record);
  if (Buffer.byteLength(payload) + 1 > LOCK_RECORD_BYTES) throw new ModelManagerError("model_io_error");
  return `${payload.padEnd(LOCK_RECORD_BYTES - 1, " ")}\n`;
}

function validatePartialMetadata(input: unknown): PartialMetadata | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (value.version !== 1 || typeof value.componentId !== "string" || typeof value.revision !== "string" ||
      typeof value.expectedBytes !== "number" || !Number.isSafeInteger(value.expectedBytes) || value.expectedBytes <= 0 ||
      typeof value.sha256 !== "string" || !SHA256_PATTERN.test(value.sha256)) return null;
  return {
    version: 1,
    componentId: value.componentId,
    revision: value.revision,
    expectedBytes: value.expectedBytes,
    sha256: value.sha256
  };
}

function parseContentRange(value: string | null): { start: number; end: number; total: number } | null {
  if (typeof value !== "string") return null;
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value.trim());
  if (!match) return null;
  const start = Number(match[1]), end = Number(match[2]), total = Number(match[3]);
  if (![start, end, total].every(Number.isSafeInteger) || start < 0 || end < start || total <= 0 || end >= total) return null;
  return { start, end, total };
}

function parseUnsatisfiedRange(value: string | null): number | null {
  if (typeof value !== "string") return null;
  const match = /^bytes \*\/(\d+)$/.exec(value.trim());
  if (!match) return null;
  const total = Number(match[1]);
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

function parseContentLength(value: string | null): number | null | "invalid" {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return "invalid";
  const length = Number(trimmed);
  return Number.isSafeInteger(length) && length >= 0 ? length : "invalid";
}

function isIdentityEncoding(value: string | null): boolean {
  if (value === null || value === undefined) return true;
  return value.trim().toLowerCase() === "identity";
}

function abortError(): ModelManagerError {
  return new ModelManagerError("model_cancelled");
}

// Races a promise (fetch, body read) against an AbortSignal so cancellation and
// idle timeouts are bounded even when the underlying operation is not
// cooperative. Late resolutions/rejections are drained without leaking an
// unhandled rejection.
function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal, reason: () => ModelManagerError): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(reason());
  }
  return new Promise<T>((resolveRace, rejectRace) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      rejectRace(reason());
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

type RequestContext = {
  signal: AbortSignal;
  timedOut: () => boolean;
  arm: () => void;
  disarm: () => void;
  dispose: () => void;
};

function createRequestContext(outer: AbortSignal, idleTimeoutMs: number): RequestContext {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  const onOuterAbort = (): void => controller.abort();
  if (outer.aborted) controller.abort();
  else outer.addEventListener("abort", onOuterAbort, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    arm: () => {
      if (timer) clearTimeout(timer);
      if (controller.signal.aborted) return;
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, idleTimeoutMs);
      timer.unref?.();
    },
    disarm: () => {
      if (timer) { clearTimeout(timer); timer = null; }
    },
    dispose: () => {
      if (timer) { clearTimeout(timer); timer = null; }
      outer.removeEventListener("abort", onOuterAbort);
    }
  };
}

async function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal.aborted) throw abortError();
    return;
  }
  await new Promise<void>((resolveWait, rejectWait) => {
    const timer = setTimeout(() => { cleanup(); resolveWait(); }, ms);
    const onAbort = (): void => { cleanup(); rejectWait(abortError()); };
    const cleanup = (): void => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

export class ModelManager {
  readonly manifest: ModelManifest;
  readonly storageRoot: string | null;
  readonly storageError: ModelErrorCode | null;
  readonly manifestError: ModelErrorCode | null;
  private readonly packaged: boolean;
  private readonly platform: string;
  private readonly arch: string;
  private readonly appRoot: string;
  private readonly resourcesRoot: string | null;
  private readonly bundledRoot: string | null;
  private readonly allowDevFallback: boolean;
  private readonly fetchImpl: FetchLike;
  private readonly freeSpaceImpl: (path: string) => Promise<number>;
  private readonly now: () => number;
  private readonly idleTimeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly lockStaleMs: number;
  private readonly hooks: Partial<ModelManagerHooks>;
  private readonly beforeCommitForTesting: (() => void | Promise<void>) | null;
  private readonly statuses = new Map<string, ModelStatus>();
  private readonly verificationCache = new Map<string, VerificationCacheEntry>();
  private cacheLoaded = false;
  private cacheWriteFailed = false;
  private activeOperation: ActiveOperation | null = null;
  private operationGeneration = 0;
  private lastProgressEmit = 0;
  private runtimeStamp: string | null = null;
  private runtimeValidated = false;
  private lockToken: string | null = null;
  private lockHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lockHeartbeatToken: string | null = null;
  private lockHeartbeatInFlight: Promise<void> | null = null;

  constructor(options: ModelManagerOptions = {}) {
    this.packaged = options.packaged ?? false;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.appRoot = options.appRoot ?? process.cwd();
    this.resourcesRoot = options.resourcesRoot ?? (this.packaged ? process.resourcesPath : null);
    this.bundledRoot = options.bundledRoot ?? this.resourcesRoot;
    this.allowDevFallback = options.allowDevFallback ?? !this.packaged;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.freeSpaceImpl = options.freeSpace ?? (async path => {
      const info = await statfs(path);
      return Number(info.bavail) * Number(info.bsize);
    });
    this.now = options.now ?? (() => Date.now());
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    this.lockStaleMs = options.lockStaleMs ?? DEFAULT_LOCK_STALE_MS;
    this.hooks = options.hooks ?? {};
    this.beforeCommitForTesting = options.beforeCommitForTesting ?? null;

    let validatedManifest: ModelManifest | null = null;
    try {
      validatedManifest = deepFreezeModelManifest(validateModelManifest(options.manifest ?? generatedModelManifest));
    } catch {
      validatedManifest = null;
    }
    this.manifestError = validatedManifest ? null : "model_manifest_invalid";
    this.manifest = validatedManifest ?? manifestFromSource;
    for (const component of this.manifest.components) {
      this.statuses.set(component.id, { id: component.id, state: "missing", expectedBytes: component.expectedBytes });
    }

    let storageRoot: string | null = options.storageRoot ? resolve(options.storageRoot) : null;
    let storageError: ModelErrorCode | null = null;
    if (!storageRoot) {
      try {
        storageRoot = resolveModelStorageRoot({
          ...(options.argv !== undefined ? { argv: options.argv } : {}),
          ...(options.env !== undefined ? { env: options.env } : {}),
          platform: this.platform,
          arch: this.arch
        });
      } catch (error) {
        storageRoot = null;
        storageError = modelErrorCode(error);
      }
    }
    if (!storageRoot && !storageError) storageError = "model_storage_unavailable";
    this.storageRoot = storageRoot;
    this.storageError = storageError;
    if (storageRoot && !checkStorageRootReadOnly(storageRoot)) {
      this.storageRoot = null;
      this.storageError = "model_storage_unavailable";
    }
  }

  private paths(): ModelPaths {
    if (!this.storageRoot || this.storageError) throw new ModelManagerError(this.storageError ?? "model_storage_unavailable");
    const root = this.storageRoot;
    return {
      storageRoot: root,
      modelsDir: join(root, "models"),
      downloadsDir: join(root, "downloads"),
      manifestsDir: join(root, "manifests"),
      cacheDir: join(root, "cache")
    };
  }

  private assertManifest(): void {
    if (this.manifestError || !this.manifest) throw new ModelManagerError("model_manifest_invalid");
  }

  private assertStorage(): void {
    if (!this.storageRoot || this.storageError) throw new ModelManagerError(this.storageError ?? "model_storage_unavailable");
  }

  private installedPath(component: ModelComponent): string {
    const base = this.paths().storageRoot;
    const candidate = resolveSafeRelative(base, component.installRelativePath);
    return candidate;
  }

  private bundledPath(component: ModelComponent): string | null {
    if (!this.bundledRoot) return null;
    return resolveSafeRelative(this.bundledRoot, component.bundledRelativePath);
  }

  private devModelPath(component: ModelComponent): string | null {
    if (this.packaged || !this.allowDevFallback) return null;
    const base = component.type === "vision-model" || component.type === "vision-mmproj"
      ? visionRootFromAppRoot(this.appRoot)
      : component.type === "reasoning-model"
        ? reasoningRootFromAppRoot(this.appRoot)
        : modelRootFromAppRoot(this.appRoot);
    return resolveSafeRelative(base, `models/${component.sourceFilename}`);
  }

  private partialPaths(component: ModelComponent, paths: ModelPaths): { part: string; meta: string } {
    const safeId = component.id;
    return {
      part: join(paths.downloadsDir, `${safeId}.part`),
      meta: join(paths.downloadsDir, `${safeId}.part.json`)
    };
  }

  private cachePath(paths: ModelPaths): string {
    return join(paths.cacheDir, "model-verification.json");
  }

  private lockPath(paths: ModelPaths): string {
    return join(paths.downloadsDir, "install.lock");
  }

  private runtimeRoot(): { root: string; workerPath: string; managerPath: string; modulePath: string } {
    if (this.packaged) {
      if (!this.resourcesRoot) throw new ModelManagerError("model_runtime_missing");
      const root = join(this.resourcesRoot, "native", "speech");
      return {
        root,
        workerPath: join(root, "worker", "worker.mjs"),
        managerPath: join(root, "worker", "manager.mjs"),
        modulePath: join(root, "runtime", "node_modules", "transcribe-cpp", "dist", "index.js")
      };
    }
    const asr = modelRootFromAppRoot(this.appRoot);
    return {
      root: asr,
      workerPath: join(this.appRoot, "services", "local-speech-worker", "src", "worker.mjs"),
      managerPath: join(this.appRoot, "services", "local-speech-worker", "src", "manager.mjs"),
      modulePath: join(asr, "node_modules", "transcribe-cpp", "dist", "index.js")
    };
  }

  private runtimeNativeDir(): string {
    if (this.packaged) {
      if (!this.resourcesRoot) throw new ModelManagerError("model_runtime_missing");
      return join(this.resourcesRoot, "native", "speech", "runtime", "node_modules", "@transcribe-cpp", "win32-x64-cpu-vulkan");
    }
    return join(modelRootFromAppRoot(this.appRoot), "node_modules", "@transcribe-cpp", "win32-x64-cpu-vulkan");
  }

  private runtimeNodeModules(): string {
    if (this.packaged) {
      if (!this.resourcesRoot) throw new ModelManagerError("model_runtime_missing");
      return join(this.resourcesRoot, "native", "speech", "runtime", "node_modules");
    }
    return join(modelRootFromAppRoot(this.appRoot), "node_modules");
  }

  async status(componentId: unknown = MODEL_COMPONENT_ID): Promise<ModelStatus> {
    this.assertManifest();
    const component = validateComponentInput(this.manifest, componentId);
    if (this.platform !== component.os || this.arch !== component.arch) {
      const unsupported: ModelStatus = {
        id: component.id,
        state: "unsupported",
        expectedBytes: component.expectedBytes,
        error: "model_unsupported_platform"
      };
      this.setStatus(unsupported);
      return cloneStatus(unsupported);
    }
    if (this.activeOperation && this.activeOperation.componentId === component.id) {
      return { ...this.activeOperation.status, ...(this.activeOperation.status.progress ? { progress: { ...this.activeOperation.status.progress } } : {}) };
    }
    if (!this.storageRoot || this.storageError) {
      const failed: ModelStatus = { id: component.id, state: "failed", expectedBytes: component.expectedBytes, error: this.storageError ?? "model_storage_unavailable" };
      this.setStatus(failed);
      return failed;
    }
    const computed = await this.computeStatus(component);
    this.setStatus(computed);
    return cloneStatus(computed);
  }

  currentStatus(componentId: string = MODEL_COMPONENT_ID): ModelStatus {
    const existing = this.statuses.get(componentId);
    if (existing) return cloneStatus(existing);
    const component = this.manifest.components.find(item => item.id === componentId);
    return { id: componentId, state: "missing", expectedBytes: component?.expectedBytes ?? 0 };
  }

  private assertPlatformUnsupportedStatus(component: ModelComponent): void {
    if (this.platform === component.os && this.arch === component.arch) return;
    this.setStatus({ id: component.id, state: "unsupported", expectedBytes: component.expectedBytes, error: "model_unsupported_platform" });
    throw new ModelManagerError("model_unsupported_platform");
  }


  private setStatus(status: ModelStatus): void {
    this.statuses.set(status.id, cloneStatus(status));
    this.emitStatus();
  }

  private emitStatus(force = false): void {
    const onChange = this.hooks.onStatusChange;
    if (!onChange) return;
    const now = this.now();
    if (!force && now - this.lastProgressEmit < PROGRESS_THROTTLE_MS) return;
    this.lastProgressEmit = now;
    try { onChange(); } catch { /* status listeners cannot break model state */ }
  }

  async initialize(): Promise<ModelStatus> {
    try {
      return await this.status(MODEL_COMPONENT_ID);
    } catch {
      // An unsupported platform or unavailable storage is represented in state.
      return this.currentStatus(MODEL_COMPONENT_ID);
    }
  }

  snapshot(): ModelStatus {
    return this.currentStatus(MODEL_COMPONENT_ID);
  }

  async cancel(): Promise<{ cancelled: boolean }> {
    const active = this.activeOperation;
    if (!active) return { cancelled: false };
    active.controller.abort();
    return { cancelled: true };
  }

  // Bounded shutdown helper: abort any active mutation and wait up to
  // `timeoutMs` for its cleanup (partial preservation, lock release) to settle.
  async cancelAndWait(timeoutMs = 5000): Promise<void> {
    const active = this.activeOperation;
    if (!active) return;
    active.controller.abort();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        active.done,
        new Promise<void>(resolveWait => { timer = setTimeout(resolveWait, timeoutMs); timer.unref?.(); })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async install(componentId: unknown): Promise<ModelStatus> {
    return await this.mutate(componentId, "install");
  }

  async repair(componentId: unknown): Promise<ModelStatus> {
    return await this.mutate(componentId, "repair");
  }

  async remove(componentId: unknown): Promise<ModelStatus> {
    return await this.mutate(componentId, "remove");
  }

  private async mutate(componentId: unknown, kind: ModelMutationKind): Promise<ModelStatus> {
    this.assertManifest();
    const component = validateComponentInput(this.manifest, componentId);
    if (this.platform !== component.os || this.arch !== component.arch) {
      this.assertPlatformUnsupportedStatus(component);
    }
    this.assertStorage();
    if (this.activeOperation) throw new ModelManagerError("model_busy");
    if (typeof this.hooks.beforeMutation !== "function") throw new ModelManagerError("model_operation_failed");
    const paths = this.paths();

    // Reserve the single mutation slot synchronously before any await so
    // overlapping calls receive the stable busy error instead of racing.
    const generation = ++this.operationGeneration;
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>(resolvePromise => { resolveDone = resolvePromise; });
    const initialState: ModelStatus = kind === "remove"
      ? { id: component.id, state: "removing", expectedBytes: component.expectedBytes }
      : { id: component.id, state: "verifying", expectedBytes: component.expectedBytes };
    const operation: ActiveOperation = { generation, kind, componentId: component.id, controller, status: initialState, committed: false, done, resolveDone };
    this.activeOperation = operation;
    this.setStatus(initialState);

    let lockAcquired = false;
    let token: string | null = null;
    let mutationHookInvoked = false;
    try {
      try {
        await this.ensureStorageLayout(paths);
      } catch (error) {
        if (error instanceof ModelManagerError) throw error;
        throw new ModelManagerError("model_storage_unavailable");
      }
      if (controller.signal.aborted || this.activeOperation !== operation) throw abortError();

      if (kind !== "remove") {
        const pre = await this.computeStatus(component, true);
        if (pre.state === "installed" && pre.error === undefined) {
          this.setStatus(pre);
          return cloneStatus(pre);
        }
        if (pre.state === "bundled" && pre.error === undefined) {
          this.setStatus(pre);
          return cloneStatus(pre);
        }
        if (kind === "repair" && pre.error === "model_runtime_missing") throw new ModelManagerError("model_runtime_missing");
      }

      if (controller.signal.aborted || this.activeOperation !== operation) throw abortError();

      // Removal must still be possible when the runtime is missing/corrupt;
      // install/repair require a verified pinned runtime for ASR components.
      // Reasoning models skip the ASR runtime check until WP 12.3/12.7 wires llama-server.
      if (kind !== "remove" && component.type === "asr-model") {
        try {
          await this.verifyRuntimeLayout(operation);
        } catch (error) {
          if (controller.signal.aborted) throw abortError();
          if (error instanceof ModelManagerError) throw error;
          throw new ModelManagerError("model_runtime_missing");
        }
      }

      token = await this.acquireLock(paths, component.id, kind, controller.signal);
      lockAcquired = true;

      mutationHookInvoked = true;
      if (isLlamaCppComponent(component) && typeof this.hooks.releaseReasoningWorkerForMutation === "function") {
        await this.hooks.releaseReasoningWorkerForMutation(component.id, kind);
      } else {
        await this.hooks.beforeMutation!(component.id, kind);
      }
      if (controller.signal.aborted) throw abortError();

      let result: ModelStatus;
      if (kind === "remove") {
        result = await this.performRemove(component, paths, operation);
      } else {
        await this.preflightDisk(component, paths, operation);
        if (controller.signal.aborted) throw abortError();
        result = await this.performInstallOrRepair(component, paths, operation);
      }
      if (this.activeOperation !== operation) throw new ModelManagerError("model_busy");
      this.setStatus(result);
      return cloneStatus(result);
    } catch (error) {
      const code = modelErrorCode(error);
      if (code === "model_cancelled") {
        const next = await this.statusAfterCancelledOperation(component).catch(() => null);
        if (operation.committed) {
          // The cancellation lost the race with the commit point. Report the
          // actual committed state; never roll back and never attach a
          // contradictory cancellation error to a verified model.
          const committed = next && next.error === undefined
            ? next
            : {
                id: component.id,
                state: kind === "remove" ? "missing" as const : "installed" as const,
                expectedBytes: component.expectedBytes,
                ...(kind === "remove" ? {} : { source: "downloaded" as const })
              };
          operation.status = cloneStatus(committed);
          this.setStatus(committed);
          return cloneStatus(committed);
        }
        // Pre-commit cancellation still rejects. Preserve the real model state
        // where one is already usable (e.g. a cancelled removal that had not
        // deleted anything) rather than marking it corrupt or failed.
        const status: ModelStatus = next ?? { id: component.id, state: "failed", expectedBytes: component.expectedBytes, error: "model_cancelled" };
        if (status.error === undefined && status.state !== "installed" && status.state !== "bundled") {
          status.error = "model_cancelled";
        }
        operation.status = cloneStatus(status);
        this.setStatus(status);
        throw new ModelManagerError("model_cancelled");
      }
      if (code === "model_bundled_not_removable" || code === "model_missing") {
        // Removal rejected before any deletion: report the actual model state
        // (bundled or missing) instead of a synthetic failed state while still
        // rejecting with the stable, actionable error code.
        const actual = await this.computeStatus(component).catch(() => null);
        if (actual) {
          operation.status = cloneStatus(actual);
          this.setStatus(actual);
          throw error instanceof ModelManagerError ? error : new ModelManagerError(code);
        }
      }
      if (operation.committed) {
        // A post-commit local failure must never report the committed model as
        // failed or roll it back; recompute and report the actual state.
        const actual = await this.computeStatus(component).catch(() => null);
        if (actual) {
          operation.status = cloneStatus(actual);
          this.setStatus(actual);
        }
        throw error instanceof ModelManagerError ? error : new ModelManagerError(code);
      }
      const failed: ModelStatus = {
        id: component.id,
        state: code === "model_checksum_mismatch" || code === "model_size_mismatch" || code === "model_corrupt" || code === "model_bundled_corrupt" ? "corrupt" : "failed",
        expectedBytes: component.expectedBytes,
        error: code
      };
      operation.status = cloneStatus(failed);
      this.setStatus(failed);
      throw error instanceof ModelManagerError ? error : new ModelManagerError(code);
    } finally {
      try {
        if (lockAcquired && token) await this.releaseLock(paths, token).catch(() => {});
        if (this.activeOperation === operation) this.activeOperation = null;
        if (mutationHookInvoked) {
          try { await this.hooks.afterMutation?.(); } catch { /* model state cannot be corrupted by listener cleanup */ }
        }
        this.emitStatus(true);
      } finally {
        operation.resolveDone();
      }
    }
  }

  private async statusAfterCancelledOperation(component: ModelComponent): Promise<ModelStatus> {
    return await this.computeStatus(component);
  }

  private async computeStatus(component: ModelComponent, fresh = false): Promise<ModelStatus> {
    if (this.platform !== component.os || this.arch !== component.arch) {
      return { id: component.id, state: "unsupported", expectedBytes: component.expectedBytes, error: "model_unsupported_platform" };
    }
    if (!this.storageRoot || this.storageError) {
      return { id: component.id, state: "failed", expectedBytes: component.expectedBytes, error: this.storageError ?? "model_storage_unavailable" };
    }
    const paths = this.paths();
    const installedPath = this.installedPath(component);
    const bundledPath = this.bundledPath(component);
    const devPath = this.devModelPath(component);

    const installed = await this.inspectModelFile(component, "downloaded", installedPath, paths, fresh);
    const bundled = bundledPath ? await this.inspectModelFile(component, "bundled", bundledPath, paths, fresh) : { exists: false, valid: false, reason: "missing" as const };
    const dev = devPath ? await this.inspectModelFile(component, "dev", devPath, paths, fresh) : { exists: false, valid: false, reason: "missing" as const };

    if (installed.valid) {
      const runtimeError = component.type === "asr-model" ? await this.runtimeErrorForStatus() : null;
      if (runtimeError) return { id: component.id, state: "failed", expectedBytes: component.expectedBytes, source: "downloaded", error: runtimeError };
      return { id: component.id, state: "installed", expectedBytes: component.expectedBytes, source: "downloaded" };
    }
    if (bundled.valid) {
      const runtimeError = component.type === "asr-model" ? await this.runtimeErrorForStatus() : null;
      if (runtimeError) return { id: component.id, state: "failed", expectedBytes: component.expectedBytes, source: "bundled", error: runtimeError };
      return { id: component.id, state: "bundled", expectedBytes: component.expectedBytes, source: "bundled" };
    }
    if (dev.valid) {
      const runtimeError = component.type === "asr-model" ? await this.runtimeErrorForStatus() : null;
      if (runtimeError) return { id: component.id, state: "failed", expectedBytes: component.expectedBytes, source: "dev", error: runtimeError };
      return { id: component.id, state: "installed", expectedBytes: component.expectedBytes, source: "dev" };
    }

    // Corrupt downloaded files must not override a verified bundled model
    // (handled above) and must not trigger automatic downloads.
    if (installed.exists) {
      return { id: component.id, state: "corrupt", expectedBytes: component.expectedBytes, source: "downloaded", error: "model_corrupt" };
    }
    if (bundled.exists) {
      return { id: component.id, state: "corrupt", expectedBytes: component.expectedBytes, source: "bundled", error: "model_bundled_corrupt" };
    }
    if (dev.exists) {
      return { id: component.id, state: "corrupt", expectedBytes: component.expectedBytes, source: "dev", error: "model_corrupt" };
    }

    const progress = await this.validPartialProgress(component, paths).catch(() => null);
    if (progress && progress.receivedBytes > 0) {
      return { id: component.id, state: "missing", expectedBytes: component.expectedBytes, progress };
    }
    return { id: component.id, state: "missing", expectedBytes: component.expectedBytes };
  }

  private async runtimeErrorForStatus(): Promise<ModelErrorCode | null> {
    try {
      await this.verifyRuntime();
      return null;
    } catch (error) {
      return modelErrorCode(error);
    }
  }

  private async inspectModelFile(
    component: ModelComponent,
    source: ModelSource,
    path: string,
    paths: ModelPaths,
    fresh: boolean
  ): Promise<{ exists: boolean; valid: boolean; reason: "missing" | "size" | "checksum" | "io" | "cancelled" }> {
    await this.loadVerificationCache();
    const cacheKey = this.verificationCacheKey(source, component.id, path);
    let info;
    try {
      info = await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") this.clearVerificationCacheEntry(cacheKey);
      return { exists: (error as NodeJS.ErrnoException).code !== "ENOENT", valid: false, reason: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "io" };
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      this.clearVerificationCacheEntry(cacheKey);
      return { exists: true, valid: false, reason: "io" };
    }
    if (info.size !== component.expectedBytes) {
      this.clearVerificationCacheEntry(cacheKey);
      return { exists: true, valid: false, reason: "size" };
    }
    if (source === "downloaded") {
      try { await assertSafeExistingContainment(paths.storageRoot, path); }
      catch {
        this.clearVerificationCacheEntry(cacheKey);
        return { exists: true, valid: false, reason: "io" };
      }
    } else if (source === "bundled" && this.bundledRoot) {
      try { await assertSafeExistingContainment(this.bundledRoot, path); }
      catch {
        this.clearVerificationCacheEntry(cacheKey);
        return { exists: true, valid: false, reason: "io" };
      }
    } else if (source === "dev" && !this.packaged) {
      // Explicit dev path is outside storage but must still resolve within
      // the pinned `.test-artifacts/local-ai/{asr,reasoning,vision}` tree without reparse points.
      const devRoot = component.type === "vision-model" || component.type === "vision-mmproj"
        ? visionRootFromAppRoot(this.appRoot)
        : component.type === "reasoning-model"
          ? reasoningRootFromAppRoot(this.appRoot)
          : modelRootFromAppRoot(this.appRoot);
      try { await assertSafeExistingContainment(devRoot, path); }
      catch {
        this.clearVerificationCacheEntry(cacheKey);
        return { exists: true, valid: false, reason: "io" };
      }
    }
    const cached = this.verificationCache.get(cacheKey);
    if (!fresh && cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs && cached.ctimeMs === info.ctimeMs &&
        constantTimeEqualHex(cached.sha256, component.sha256)) {
      return { exists: true, valid: true, reason: "missing" };
    }
    const result = await hashFileSize(path, component.expectedBytes, component.sha256);
    if (!result.ok) {
      this.clearVerificationCacheEntry(cacheKey);
      return { exists: result.reason !== "missing", valid: false, reason: result.reason };
    }
    this.verificationCache.set(cacheKey, result.identity);
    await this.saveVerificationCache().catch(() => {});
    return { exists: true, valid: true, reason: "missing" };
  }

  private verificationCacheKey(source: ModelSource, componentId: string, path: string): string {
    return `${source}:${componentId}:${resolve(path).toLowerCase()}`;
  }

  private async verifyRuntimeLayout(operation: ActiveOperation): Promise<void> {
    if (operation.controller.signal.aborted) throw abortError();
    await this.verifyRuntime();
  }

  private clearRuntimeValidity(): void {
    this.runtimeStamp = null;
    this.runtimeValidated = false;
  }

  // Verifies pinned runtime files, FFI addon, package versions, and worker
  // entrypoints. Packaged mode resolves only under resources; dev mode uses the
  // explicit .test-artifacts layout. Returns the validated runtime paths.
  async resolveRuntime(): Promise<{ workerPath: string; managerPath: string; modulePath: string; runtime: RuntimeDescriptor }> {
    this.assertManifest();
    await this.verifyRuntime();
    const paths = this.runtimeRoot();
    return { workerPath: paths.workerPath, managerPath: paths.managerPath, modulePath: paths.modulePath, runtime: this.manifest.runtime };
  }

  private async verifyRuntime(): Promise<void> {
    this.assertManifest();
    const runtime = this.manifest.runtime;
    const paths = this.runtimeRoot();
    const nativeDir = this.runtimeNativeDir();
    const nodeModules = this.runtimeNodeModules();
    const files: Array<{ path: string; bytes: number; sha256: string }> = [
      ...runtime.files.map(file => ({ path: join(nativeDir, file.name), bytes: file.bytes, sha256: file.sha256 })),
      ...runtime.ffi.map(file => ({ path: join(nodeModules, file.owner, "win32_x64", file.name), bytes: file.bytes, sha256: file.sha256 }))
    ];
    // Runtime paths are inside the packaged resources tree (or, for explicit
    // development/test resolution, the app root); ensure containment/no
    // reparse points on every existing component before trusting files.
    const containmentRoot = this.packaged ? this.resourcesRoot : this.appRoot;
    if (!containmentRoot) throw new ModelManagerError("model_runtime_missing");
    try {
      await assertSafeExistingContainment(containmentRoot, paths.workerPath);
      await assertSafeExistingContainment(containmentRoot, paths.managerPath);
      await assertSafeExistingContainment(containmentRoot, paths.modulePath);
      await assertSafeExistingContainment(containmentRoot, nativeDir);
      await assertSafeExistingContainment(containmentRoot, nodeModules);
    } catch {
      throw new ModelManagerError("model_runtime_integrity_failed");
    }
    const stats: string[] = [];
    for (const path of [paths.workerPath, paths.managerPath, paths.modulePath, ...files.map(file => file.path)]) {
      let info;
      try {
        info = await lstat(path);
      } catch {
        throw new ModelManagerError("model_runtime_missing");
      }
      if (info.isSymbolicLink() || !info.isFile()) throw new ModelManagerError("model_runtime_integrity_failed");
      stats.push(`${path}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`);
    }
    for (const item of runtime.npm) {
      const packageDir = join(nodeModules, ...item.name.split("/"));
      const packagePath = join(packageDir, "package.json");
      let packageInfo;
      try {
        packageInfo = await lstat(packagePath);
        if (packageInfo.isSymbolicLink() || !packageInfo.isFile()) throw new ModelManagerError("model_runtime_integrity_failed");
        await assertSafeExistingContainment(containmentRoot, packagePath);
      } catch (error) {
        if (error instanceof ModelManagerError) throw error;
        throw new ModelManagerError("model_runtime_missing");
      }
      stats.push(`${packagePath}:${packageInfo.size}:${packageInfo.mtimeMs}:${packageInfo.ctimeMs}`);
      let raw: string;
      try { raw = await readFile(packagePath, "utf8"); } catch { throw new ModelManagerError("model_runtime_missing"); }
      const parsed = parseJsonRecord(raw);
      if (!parsed || typeof parsed.name !== "string" || parsed.name !== item.name) throw new ModelManagerError("model_runtime_integrity_failed");
      if (typeof parsed.version !== "string" || parsed.version !== item.version) throw new ModelManagerError("model_runtime_incompatible");
      if (parsed.integrity !== undefined && parsed.integrity !== item.integrity) {
        throw new ModelManagerError("model_runtime_integrity_failed");
      }
      if (parsed._integrity !== undefined && parsed._integrity !== item.integrity) {
        throw new ModelManagerError("model_runtime_integrity_failed");
      }
    }
    const koffiPkg = runtime.npm.find(item => item.name === "koffi");
    for (const ffiFile of runtime.ffi) {
      const ownerPackagePath = join(nodeModules, ...ffiFile.owner.split("/"), "package.json");
      let ownerInfo;
      try {
        ownerInfo = await lstat(ownerPackagePath);
        if (ownerInfo.isSymbolicLink() || !ownerInfo.isFile()) throw new ModelManagerError("model_runtime_integrity_failed");
        await assertSafeExistingContainment(containmentRoot, ownerPackagePath);
      } catch (error) {
        if (error instanceof ModelManagerError) throw error;
        throw new ModelManagerError("model_runtime_missing");
      }
      stats.push(`${ownerPackagePath}:${ownerInfo.size}:${ownerInfo.mtimeMs}:${ownerInfo.ctimeMs}`);
      let ownerRaw: string;
      try { ownerRaw = await readFile(ownerPackagePath, "utf8"); } catch { throw new ModelManagerError("model_runtime_missing"); }
      const ownerParsed = parseJsonRecord(ownerRaw);
      if (!ownerParsed || ownerParsed.name !== ffiFile.owner) throw new ModelManagerError("model_runtime_integrity_failed");
      if (koffiPkg && ownerParsed.version !== koffiPkg.version) throw new ModelManagerError("model_runtime_incompatible");
    }
    const transcribePkg = runtime.npm.find(item => item.name === "transcribe-cpp");
    const platformPkg = runtime.npm.find(item => item.name === "@transcribe-cpp/win32-x64-cpu-vulkan");
    if (!transcribePkg || !platformPkg || platformPkg.version !== transcribePkg.version ||
        runtime.version !== `${transcribePkg.name}-${transcribePkg.version}`) {
      throw new ModelManagerError("model_runtime_incompatible");
    }
    if (this.manifest.components.some(component => component.type === "asr-model" && component.requiredRuntimeVersion !== runtime.version)) {
      throw new ModelManagerError("model_runtime_incompatible");
    }
    const stamp = stats.join("|");
    if (this.runtimeValidated && this.runtimeStamp === stamp) return;
    for (const item of files) {
      let info;
      try { info = await lstat(item.path); } catch { throw new ModelManagerError("model_runtime_missing"); }
      if (info.isSymbolicLink() || !info.isFile()) throw new ModelManagerError("model_runtime_integrity_failed");
      if (info.size !== item.bytes) throw new ModelManagerError("model_runtime_integrity_failed");
      const result = await hashFile(item.path).catch(() => null);
      if (!result || result.bytes !== item.bytes || !constantTimeEqualHex(result.sha256, item.sha256)) {
        this.clearRuntimeValidity();
        throw new ModelManagerError("model_runtime_integrity_failed");
      }
    }
    this.runtimeStamp = stamp;
    this.runtimeValidated = true;
  }

  // Resolve the verified model path and pinned runtime at the speech-session
  // boundary. Never downloads, never changes provider settings, and returns a
  // stable error if a mutation is in progress or the model is unavailable.
  async resolveSpeechPaths(): Promise<ModelRuntimePaths> {
    this.assertManifest();
    const component = validateComponentInput(this.manifest, MODEL_COMPONENT_ID);
    if (this.platform !== component.os || this.arch !== component.arch) throw new ModelManagerError("model_unsupported_platform");
    this.assertStorage();
    if (this.activeOperation) throw new ModelManagerError("model_busy");
    const generation = this.operationGeneration;
    const assertNoMutation = (): void => {
      if (this.activeOperation || this.operationGeneration !== generation) throw new ModelManagerError("model_busy");
    };
    const status = await this.computeStatus(component);
    assertNoMutation();
    if (status.state === "installed" || status.state === "bundled") {
      const runtime = await this.resolveRuntime();
      assertNoMutation();
      const modelPath = status.source === "downloaded"
        ? this.installedPath(component)
        : status.source === "bundled"
          ? this.bundledPath(component)
          : this.devModelPath(component);
      if (!modelPath) throw new ModelManagerError("model_missing");
      {
        const base = status.source === "bundled"
          ? this.bundledRoot
          : status.source === "dev"
            ? modelRootFromAppRoot(this.appRoot)
            : this.paths().storageRoot;
        if (!base) throw new ModelManagerError("model_io_error");
        try {
          await assertSafeExistingContainment(base, modelPath);
        } catch (error) {
          if (error instanceof ModelManagerError && error.code === "model_io_error") throw error;
          throw new ModelManagerError("model_io_error");
        }
      }
      assertNoMutation();
      return {
        workerPath: runtime.workerPath,
        managerPath: runtime.managerPath,
        modulePath: runtime.modulePath,
        modelPath,
        source: status.source ?? "downloaded"
      };
    }
    if (status.state === "corrupt") {
      throw new ModelManagerError(status.error ?? "model_corrupt");
    }
    if (status.error) throw new ModelManagerError(status.error);
    throw new ModelManagerError("model_missing");
  }

  // ---- mutation phases ----

  private async preflightDisk(component: ModelComponent, paths: ModelPaths, operation: ActiveOperation): Promise<void> {
    if (operation.controller.signal.aborted) throw abortError();
    const progress = await this.validPartialProgress(component, paths).catch(() => null);
    const partialBytes = progress?.receivedBytes ?? 0;
    const remaining = Math.max(0, component.expectedBytes - partialBytes);
    // Conservative 1.5x policy: accounts for resumable partial progress,
    // existing/corrupt files already consuming volume space, atomic staging
    // headroom, and filesystem allocation overhead. Never marks hardware or
    // disk shortfall as permanently unsupported.
    const requiredBytes = Math.ceil(remaining * 1.5);
    let free: number;
    try {
      free = await this.freeSpaceImpl(paths.storageRoot);
    } catch {
      throw new ModelManagerError("model_storage_unavailable");
    }
    if (!Number.isFinite(free) || free < requiredBytes) throw new ModelManagerError("model_disk_space_insufficient");
  }

  private async performInstallOrRepair(component: ModelComponent, paths: ModelPaths, operation: ActiveOperation): Promise<ModelStatus> {
    const signal = operation.controller.signal;
    if (signal.aborted) throw abortError();
    // A complete valid partial can bypass the network and go straight to
    // verification/install (e.g., after cancellation just before commit).
    let offset = await this.preparePartial(component, paths, signal);
    if (offset < component.expectedBytes) {
      await this.downloadComponent(component, paths, operation, offset);
      offset = await this.verifyPartialSize(component, paths, signal);
    }
    if (offset !== component.expectedBytes) throw new ModelManagerError("model_download_failed");
    const verifiedIdentity = await this.verifyPartialDigest(component, paths, signal);

    // Final generation/cancellation fence immediately before the atomic
    // rename commit point.
    const commitFence = (): void => {
      if (signal.aborted || this.activeOperation !== operation || operation.generation !== this.operationGeneration) {
        throw abortError();
      }
    };
    if (this.beforeCommitForTesting) await this.beforeCommitForTesting();
    commitFence();

    const finalPath = this.installedPath(component);
    await ensureSafeDirectoryChain(paths.storageRoot, dirname(finalPath));
    const { part, meta } = this.partialPaths(component, paths);
    await assertSafeExistingFile(part);
    // Flush and close the verified file before the same-volume atomic rename.
    // Any open/sync/close failure discards the partial rather than risking an
    // unflushed or unverified install.
    let openFailure: ModelManagerError | null = null;
    const handle = await open(part, "r+").catch(() => null);
    if (!handle) throw new ModelManagerError("model_io_error");
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== verifiedIdentity.size ||
          opened.mtimeMs !== verifiedIdentity.mtimeMs || opened.ctimeMs !== verifiedIdentity.ctimeMs) {
        openFailure = new ModelManagerError("model_corrupt");
      } else {
        try { await handle.sync(); } catch { openFailure = new ModelManagerError("model_io_error"); }
      }
    } catch {
      openFailure = new ModelManagerError("model_io_error");
    }
    let closeFailed = false;
    try {
      await handle.close();
    } catch {
      closeFailed = true;
    }
    if (openFailure || closeFailed) {
      await this.deletePartial(component, paths).catch(() => {});
      throw openFailure ?? new ModelManagerError("model_io_error");
    }
    // Post-close identity check closes the replacement window between hashing
    // and the rename commit.
    const closed = await lstat(part).catch(() => null);
    if (!closed || closed.isSymbolicLink() || !closed.isFile() || closed.size !== verifiedIdentity.size ||
        closed.mtimeMs !== verifiedIdentity.mtimeMs || closed.ctimeMs !== verifiedIdentity.ctimeMs) {
      await this.deletePartial(component, paths).catch(() => {});
      throw new ModelManagerError("model_corrupt");
    }
    commitFence();

    const existing = await lstat(finalPath).catch(() => null);
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isFile()) throw new ModelManagerError("model_io_error");
      // Never overwrite a verified installed model. A corrupt file of the
      // expected size may be replaced by the verified partial.
      if (existing.size === component.expectedBytes) {
        const existingCheck = await hashFileSize(finalPath, component.expectedBytes, component.sha256, signal);
        if (existingCheck.ok) {
          await this.deletePartial(component, paths).catch(() => {});
          this.verificationCache.set(this.verificationCacheKey("downloaded", component.id, finalPath), existingCheck.identity);
          await this.saveVerificationCache().catch(() => {});
          operation.committed = true;
          return { id: component.id, state: "installed", expectedBytes: component.expectedBytes, source: "downloaded" };
        }
        if (existingCheck.reason === "cancelled") throw abortError();
      }
    }
    commitFence();

    try {
      await rename(part, finalPath);
    } catch {
      // Keep the verified partial on a failed replacement; never mark installed.
      throw new ModelManagerError("model_install_failed");
    }
    // Installation commit point reached. Cancellation after this reports the
    // actual committed state rather than rolling back.
    operation.committed = true;
    await rm(meta, { force: true }).catch(() => {});
    await this.loadVerificationCache();
    const statInfo = await lstat(finalPath).catch(() => null);
    if (statInfo && !statInfo.isSymbolicLink() && statInfo.isFile() &&
        statInfo.size === component.expectedBytes) {
      this.verificationCache.set(this.verificationCacheKey("downloaded", component.id, finalPath), {
        size: statInfo.size,
        mtimeMs: statInfo.mtimeMs,
        ctimeMs: statInfo.ctimeMs,
        sha256: component.sha256
      });
      await this.saveVerificationCache().catch(() => {});
    }
    return { id: component.id, state: "installed", expectedBytes: component.expectedBytes, source: "downloaded" };
  }

  private partialMetadata(component: ModelComponent): PartialMetadata {
    return {
      version: 1,
      componentId: component.id,
      revision: component.revision,
      expectedBytes: component.expectedBytes,
      sha256: component.sha256
    };
  }

  private async validPartialProgress(component: ModelComponent, paths: ModelPaths): Promise<{ receivedBytes: number; totalBytes: number } | null> {
    const offset = await this.preparePartial(component, paths, new AbortController().signal, true).catch(() => -1);
    if (offset <= 0) return null;
    return { receivedBytes: Math.min(offset, component.expectedBytes), totalBytes: component.expectedBytes };
  }

  private async preparePartial(component: ModelComponent, paths: ModelPaths, signal: AbortSignal, readOnly = false): Promise<number> {
    const { part, meta } = this.partialPaths(component, paths);
    if (!readOnly) {
      await ensureSafeDirectoryChain(paths.storageRoot, paths.downloadsDir);
      await assertSafeExistingFile(part);
      await assertSafeExistingFile(meta);
    }
    const metaInfo = await lstat(meta).catch(() => null);
    const partInfo = await lstat(part).catch(() => null);
    if (!partInfo) {
      if (metaInfo && !readOnly) await rm(meta, { force: true }).catch(() => {});
      return 0;
    }
    if (partInfo.isSymbolicLink() || !partInfo.isFile()) {
      if (!readOnly) { await rm(part, { force: true }).catch(() => {}); await rm(meta, { force: true }).catch(() => {}); }
      return 0;
    }
    const expectedMeta = this.partialMetadata(component);
    let metadataValid = false;
    if (metaInfo && !metaInfo.isSymbolicLink() && metaInfo.isFile()) {
      try {
        const parsed = validatePartialMetadata(JSON.parse(await readFile(meta, "utf8")));
        metadataValid = !!parsed && parsed.componentId === expectedMeta.componentId && parsed.revision === expectedMeta.revision &&
          parsed.expectedBytes === expectedMeta.expectedBytes && parsed.sha256 === expectedMeta.sha256;
      } catch { metadataValid = false; }
    }
    if (!metadataValid || partInfo.size > component.expectedBytes) {
      if (readOnly) return 0;
      await rm(part, { force: true }).catch(() => {});
      await rm(meta, { force: true }).catch(() => {});
      return 0;
    }
    if (!readOnly && signal.aborted) throw abortError();
    return partInfo.size;
  }

  private async writePartialMetadata(component: ModelComponent, paths: ModelPaths): Promise<void> {
    const { meta } = this.partialPaths(component, paths);
    // Unique exclusive temp file prevents pre-existing-file/symlink clobbering;
    // the record is flushed and synced before atomic rename.
    const temp = `${meta}.${randomUUID()}.tmp`;
    try {
      await ensureSafeDirectoryChain(paths.storageRoot, paths.downloadsDir);
      await assertSafeExistingFile(meta);
      await assertSafeExistingFile(temp);
      const payload = `${JSON.stringify(this.partialMetadata(component))}\n`;
      const handle = await open(temp, "wx", 0o600);
      try {
        await handle.writeFile(payload, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, meta);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      if (error instanceof ModelManagerError && error.code === "model_storage_unavailable") throw error;
      throw new ModelManagerError("model_io_error");
    }
  }

  private async deletePartial(component: ModelComponent, paths: ModelPaths): Promise<void> {
    const { part, meta } = this.partialPaths(component, paths);
    await rm(part, { force: true }).catch(() => {});
    await rm(meta, { force: true }).catch(() => {});
  }

  private async verifyPartialSize(component: ModelComponent, paths: ModelPaths, signal: AbortSignal): Promise<number> {
    if (signal.aborted) throw abortError();
    const { part } = this.partialPaths(component, paths);
    const info = await lstat(part).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isFile()) throw new ModelManagerError("model_download_failed");
    if (info.size > component.expectedBytes) {
      await this.deletePartial(component, paths);
      throw new ModelManagerError("model_size_mismatch");
    }
    return info.size;
  }

  private async verifyPartialDigest(component: ModelComponent, paths: ModelPaths, signal: AbortSignal): Promise<VerificationCacheEntry> {
    if (signal.aborted) throw abortError();
    const { part } = this.partialPaths(component, paths);
    let info;
    try { info = await lstat(part); } catch { throw new ModelManagerError("model_download_failed"); }
    if (info.isSymbolicLink() || !info.isFile()) {
      await this.deletePartial(component, paths);
      throw new ModelManagerError("model_corrupt");
    }
    if (info.size !== component.expectedBytes) {
      if (info.size > component.expectedBytes) {
        await this.deletePartial(component, paths);
        throw new ModelManagerError("model_size_mismatch");
      }
      throw new ModelManagerError("model_download_failed");
    }
    let result: Awaited<ReturnType<typeof hashFile>>;
    try {
      result = await hashFile(part, signal);
    } catch (error) {
      if (signal.aborted || (error instanceof ModelManagerError && error.code === "model_cancelled")) throw abortError();
      const corrupt = error instanceof ModelManagerError && error.code === "model_corrupt";
      await this.deletePartial(component, paths);
      throw new ModelManagerError(corrupt ? "model_corrupt" : "model_io_error");
    }
    if (signal.aborted) throw abortError();
    if (result.bytes !== component.expectedBytes) {
      await this.deletePartial(component, paths);
      throw new ModelManagerError("model_size_mismatch");
    }
    if (!constantTimeEqualHex(result.sha256, component.sha256)) {
      await this.deletePartial(component, paths);
      throw new ModelManagerError("model_checksum_mismatch");
    }
    // Detect replacement/tampering between the hashing handle closing and the
    // rename commit.
    const after = await lstat(part).catch(() => null);
    if (!after || after.isSymbolicLink() || !after.isFile() || after.size !== result.identity.size ||
        after.mtimeMs !== result.identity.mtimeMs || after.ctimeMs !== result.identity.ctimeMs) {
      await this.deletePartial(component, paths);
      throw new ModelManagerError("model_corrupt");
    }
    return { size: result.identity.size, mtimeMs: result.identity.mtimeMs, ctimeMs: result.identity.ctimeMs, sha256: result.sha256 };
  }

  private async downloadComponent(component: ModelComponent, paths: ModelPaths, operation: ActiveOperation, initialOffset: number): Promise<void> {
    const sourceUrl = validatePinnedSourceUrl(component);
    const outerSignal = operation.controller.signal;
    let offset = initialOffset;
    let lastError: ModelErrorCode = "model_download_failed";
    let resetAfter416 = false;
    let resetAfterRangeMismatch = false;

    attempt: for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      if (outerSignal.aborted) throw abortError();
      offset = await this.preparePartial(component, paths, outerSignal);
      if (offset >= component.expectedBytes) return;
      let url = sourceUrl;
      const visited = new Set<string>([url.href]);

      for (let redirects = 0; redirects <= 5; redirects += 1) {
        if (outerSignal.aborted) throw abortError();
        const ctx = createRequestContext(outerSignal, this.idleTimeoutMs);
        let response: Response | null = null;
        try {
          const headers: Record<string, string> = {
            "Accept-Encoding": "identity",
            "Accept": "application/octet-stream",
            "User-Agent": USER_AGENT
          };
          if (offset > 0) headers.Range = `bytes=${offset}-`;
          const requestAbortReason = (): ModelManagerError =>
            outerSignal.aborted
              ? abortError()
              : ctx.timedOut()
                ? new ModelManagerError("model_download_timeout")
                : new ModelManagerError("model_cancelled");
          ctx.arm();
          response = await raceWithSignal(this.fetchImpl(url.href, {
            method: "GET",
            redirect: "manual",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            headers,
            signal: ctx.signal
          }), ctx.signal, requestAbortReason);
          ctx.arm();
        } catch (error) {
          ctx.dispose();
          if (outerSignal.aborted) throw abortError();
          if (error instanceof ModelManagerError && error.code === "model_cancelled") throw error;
          lastError = ctx.timedOut() ? "model_download_timeout" : "model_network_error";
          if (attempt < this.maxAttempts) {
            await waitWithAbort(this.retryDelay(attempt), outerSignal);
            continue attempt;
          }
          throw new ModelManagerError(lastError);
        }

        try {
          const status = response.status;
          if ([301, 302, 303, 307, 308].includes(status)) {
            const location = response.headers.get("location");
            if (redirects >= 5 || typeof location !== "string") throw new ModelManagerError("model_download_failed");
            let next: URL;
            try { next = validateRedirectUrl(location, url); } catch { throw new ModelManagerError("model_download_failed"); }
            if (visited.has(next.href)) throw new ModelManagerError("model_download_failed");
            visited.add(next.href);
            url = next;
            continue;
          }

          if (!isIdentityEncoding(response.headers.get("content-encoding"))) {
            throw new ModelManagerError("model_download_failed");
          }

          if (status === 416) {
            const total = parseUnsatisfiedRange(response.headers.get("content-range"));
            const rangeHeader = response.headers.get("content-range");
            if ((rangeHeader !== null && total === null) || (total !== null && total !== component.expectedBytes) ||
                offset === 0 || resetAfter416) {
              throw new ModelManagerError("model_download_failed");
            }
            // Safely reset inconsistent/unsatisfiable ranges and retry once from zero.
            resetAfter416 = true;
            await this.deletePartial(component, paths);
            offset = 0;
            lastError = "model_download_failed";
            if (attempt < this.maxAttempts) continue attempt;
            throw new ModelManagerError("model_download_failed");
          }

          let responseOffset = offset;
          let expectedSpan: number | null = null;
          let declaredLength: number | null = null;
          if (status === 200) {
            const declared = parseContentLength(response.headers.get("content-length"));
            if (declared === "invalid") throw new ModelManagerError("model_download_failed");
            if (declared !== null && declared > component.expectedBytes) throw new ModelManagerError("model_size_mismatch");
            declaredLength = declared;
            // 200 restarts from zero even if a partial existed.
            responseOffset = 0;
          } else if (status === 206) {
            if (offset === 0) throw new ModelManagerError("model_download_failed");
            const range = parseContentRange(response.headers.get("content-range"));
            if (!range || range.start !== offset || range.total !== component.expectedBytes) {
              // Inconsistent range metadata is handled by deleting the partial
              // and retrying once from zero; bounded to prevent loops.
              if (!resetAfterRangeMismatch) {
                resetAfterRangeMismatch = true;
                await this.deletePartial(component, paths);
                offset = 0;
                lastError = "model_download_failed";
                if (attempt < this.maxAttempts) continue attempt;
                throw new ModelManagerError("model_download_failed");
              }
              await this.deletePartial(component, paths);
              throw new ModelManagerError("model_download_failed");
            }
            const span = range.end - range.start + 1;
            const declared = parseContentLength(response.headers.get("content-length"));
            if (declared === "invalid" || (declared !== null && declared !== span)) {
              await this.deletePartial(component, paths);
              throw new ModelManagerError("model_download_failed");
            }
            expectedSpan = span;
            responseOffset = offset;
          } else if (status === 408 || status === 429 || (status >= 500 && status <= 599)) {
            lastError = status === 429 ? "model_download_failed" : "model_network_error";
            if (attempt < this.maxAttempts) {
              await waitWithAbort(this.retryDelay(attempt), outerSignal);
              continue attempt;
            }
            throw new ModelManagerError(lastError);
          } else {
            throw new ModelManagerError("model_download_failed");
          }

          if (!response.body) throw new ModelManagerError("model_download_failed");
          const outcome = await this.streamResponse(
            component,
            paths,
            operation,
            ctx,
            response,
            responseOffset,
            status === 206,
            expectedSpan,
            declaredLength
          );
          if (outcome.kind === "complete") return;
          offset = outcome.offset;
          lastError = outcome.error;
          if (attempt < this.maxAttempts) {
            await waitWithAbort(this.retryDelay(attempt), outerSignal);
            continue attempt;
          }
          throw new ModelManagerError(lastError);
        } catch (error) {
          if (outerSignal.aborted) throw abortError();
          if (error instanceof ModelManagerError) throw error;
          throw new ModelManagerError("model_network_error");
        } finally {
          ctx.dispose();
          if (response?.body) {
            try { void response.body.cancel().catch(() => {}); } catch { /* ignore */ }
          }
        }
      }
      throw new ModelManagerError(lastError);
    }
    throw new ModelManagerError(lastError);
  }

  private async sanitizePartialAfterInterruption(component: ModelComponent, paths: ModelPaths): Promise<void> {
    const { part, meta } = this.partialPaths(component, paths);
    const info = await lstat(part).catch(() => null);
    if (!info) {
      await rm(meta, { force: true }).catch(() => {});
      return;
    }
    if (info.isSymbolicLink() || !info.isFile() || info.size > component.expectedBytes) {
      await this.deletePartial(component, paths);
    }
  }

  private async streamResponse(
    component: ModelComponent,
    paths: ModelPaths,
    operation: ActiveOperation,
    ctx: RequestContext,
    response: Response,
    offset: number,
    isRange: boolean,
    expectedSpan: number | null,
    declaredLength: number | null
  ): Promise<{ kind: "complete" } | { kind: "retry"; offset: number; error: ModelErrorCode }> {
    const outerSignal = operation.controller.signal;
    const { part } = this.partialPaths(component, paths);
    let fileHandle: Awaited<ReturnType<typeof open>> | null = null;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let wroteThisResponse = 0;
    let discardPartial = false;

    const abortReason = (): ModelManagerError =>
      outerSignal.aborted
        ? abortError()
        : ctx.timedOut()
          ? new ModelManagerError("model_download_timeout")
          : new ModelManagerError("model_cancelled");

    try {
      if (outerSignal.aborted) throw abortError();
      await ensureSafeDirectoryChain(paths.storageRoot, paths.downloadsDir);
      await assertSafeExistingFile(part);
      if (!isRange) {
        // Persist identity metadata before truncating/creating the part so a
        // metadata failure cannot destroy a previously valid partial.
        await this.writePartialMetadata(component, paths);
        if (outerSignal.aborted) throw abortError();
        try {
          fileHandle = await open(part, "w", 0o600);
        } catch {
          throw new ModelManagerError("model_io_error");
        }
      } else {
        const existing = await lstat(part).catch(() => null);
        if (!existing || existing.isSymbolicLink() || !existing.isFile() || existing.size !== offset) {
          await this.deletePartial(component, paths);
          throw new ModelManagerError("model_download_failed");
        }
        try {
          fileHandle = await open(part, "a");
        } catch {
          throw new ModelManagerError("model_io_error");
        }
      }
      reader = response.body!.getReader();
      while (true) {
        if (outerSignal.aborted) throw abortError();
        if (ctx.timedOut()) throw new ModelManagerError("model_download_timeout");
        const read = await raceWithSignal(reader.read(), ctx.signal, abortReason);
        if (outerSignal.aborted) throw abortError();
        if (ctx.timedOut()) throw new ModelManagerError("model_download_timeout");
        if (read.done) break;
        ctx.arm();
        const value = read.value;
        if (!value || value.byteLength === 0) continue;
        const nextSize = offset + wroteThisResponse + value.byteLength;
        if (nextSize > component.expectedBytes) {
          discardPartial = true;
          throw new ModelManagerError("model_size_mismatch");
        }
        if ((expectedSpan !== null && wroteThisResponse + value.byteLength > expectedSpan) ||
            (declaredLength !== null && wroteThisResponse + value.byteLength > declaredLength)) {
          discardPartial = true;
          throw new ModelManagerError("model_download_failed");
        }
        const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        let written = 0;
        while (written < chunk.byteLength) {
          if (outerSignal.aborted) throw abortError();
          let result: { bytesWritten: number };
          try {
            result = await fileHandle.write(chunk, written, chunk.byteLength - written, null);
          } catch {
            throw new ModelManagerError("model_io_error");
          }
          if (!result || result.bytesWritten <= 0) throw new ModelManagerError("model_io_error");
          written += result.bytesWritten;
        }
        wroteThisResponse += chunk.byteLength;
        operation.status = {
          id: component.id,
          state: "downloading",
          expectedBytes: component.expectedBytes,
          source: "downloaded",
          progress: { receivedBytes: offset + wroteThisResponse, totalBytes: component.expectedBytes }
        };
        this.statuses.set(component.id, cloneStatus(operation.status));
        this.emitStatus();
      }
      if (outerSignal.aborted) throw abortError();
      // Flush and close failures must fail the operation rather than being
      // swallowed as success.
      try {
        await fileHandle.sync();
      } catch {
        discardPartial = true;
        throw new ModelManagerError("model_io_error");
      }
      const handleToClose = fileHandle;
      fileHandle = null;
      try {
        await handleToClose.close();
      } catch {
        discardPartial = true;
        throw new ModelManagerError("model_io_error");
      }
      if (outerSignal.aborted) throw abortError();
    } catch (error) {
      if (reader) {
        const activeReader = reader;
        reader = null;
        try { void activeReader.cancel().catch(() => {}); } catch { /* ignore */ }
      }
      if (fileHandle) {
        const handle = fileHandle;
        fileHandle = null;
        try { await handle.close(); } catch { discardPartial = true; }
      }
      if (outerSignal.aborted) {
        await this.sanitizePartialAfterInterruption(component, paths).catch(() => {});
        throw abortError();
      }
      if (error instanceof ModelManagerError && error.code === "model_cancelled") throw error;
      if (error instanceof ModelManagerError && (error.code === "model_size_mismatch" || error.code === "model_corrupt")) {
        await this.deletePartial(component, paths).catch(() => {});
        throw error;
      }
      if (error instanceof ModelManagerError && error.code === "model_storage_unavailable") throw error;
      if (discardPartial) {
        await this.deletePartial(component, paths).catch(() => {});
      } else {
        // Preserve a valid partial after recoverable interruption; delete
        // unsafe or oversized artifacts. A failure to persist its metadata
        // propagates as the stable local I/O error instead of being swallowed.
        await this.sanitizePartialAfterInterruption(component, paths).catch(() => {});
        await this.writePartialMetadata(component, paths);
      }
      let code: ModelErrorCode;
      if (error instanceof ModelManagerError && (error.code === "model_io_error" || error.code === "model_download_failed")) {
        code = error.code;
      } else if (ctx.timedOut() || (error instanceof ModelManagerError && error.code === "model_download_timeout")) {
        code = "model_download_timeout";
      } else {
        code = "model_network_error";
      }
      const partialInfo = await lstat(part).catch(() => null);
      const partialOffset = partialInfo && partialInfo.isFile() && !partialInfo.isSymbolicLink() &&
        partialInfo.size <= component.expectedBytes ? partialInfo.size : 0;
      return { kind: "retry", offset: partialOffset, error: code };
    } finally {
      if (reader) {
        try { void reader.cancel().catch(() => {}); } catch { /* ignore */ }
      }
      if (fileHandle) await fileHandle.close().catch(() => {});
    }

    if (isRange) {
      const span = expectedSpan!;
      if (wroteThisResponse > span) {
        await this.deletePartial(component, paths);
        throw new ModelManagerError("model_download_failed");
      }
      if (wroteThisResponse < span) {
        return { kind: "retry", offset: offset + wroteThisResponse, error: "model_network_error" };
      }
      const nextOffset = offset + wroteThisResponse;
      if (nextOffset < component.expectedBytes) {
        return { kind: "retry", offset: nextOffset, error: "model_network_error" };
      }
      return { kind: "complete" };
    }
    // 200 restarted from zero.
    if (declaredLength !== null && wroteThisResponse < declaredLength) {
      return { kind: "retry", offset: wroteThisResponse, error: "model_network_error" };
    }
    if (wroteThisResponse < component.expectedBytes) {
      return { kind: "retry", offset: wroteThisResponse, error: "model_network_error" };
    }
    return { kind: "complete" };
  }

  private retryDelay(attempt: number): number {
    return this.retryBaseDelayMs > 0 ? Math.min(this.retryBaseDelayMs * (2 ** Math.max(0, attempt - 1)), 2000) : 0;
  }

  private async performRemove(component: ModelComponent, paths: ModelPaths, operation: ActiveOperation): Promise<ModelStatus> {
    const signal = operation.controller.signal;
    if (signal.aborted) throw abortError();
    const installedPath = this.installedPath(component);
    const bundledPath = this.bundledPath(component);
    const installedInfo = await lstat(installedPath).catch(() => null);
    const { part, meta } = this.partialPaths(component, paths);
    const partInfo = await lstat(part).catch(() => null);
    const metaInfo = await lstat(meta).catch(() => null);
    const hasDownloadedArtifact = !!installedInfo || !!partInfo || !!metaInfo;
    const bundledExists = bundledPath ? !!await lstat(bundledPath).catch(() => null) : false;

    if (!hasDownloadedArtifact) {
      if (bundledExists) throw new ModelManagerError("model_bundled_not_removable");
      throw new ModelManagerError("model_missing");
    }
    // Validate every artifact before mutating; refuse symlinks, directories,
    // and unsafe containment rather than deleting through them.
    for (const [artifact, info] of [[installedPath, installedInfo], [part, partInfo], [meta, metaInfo]] as const) {
      if (!info) continue;
      if (info.isSymbolicLink() || !info.isFile()) throw new ModelManagerError("model_io_error");
      if (artifact === installedPath) await assertSafeExistingContainment(paths.storageRoot, artifact);
      else {
        try { await assertSafeExistingContainment(paths.storageRoot, artifact); }
        catch { throw new ModelManagerError("model_io_error"); }
      }
    }
    if (signal.aborted) throw abortError();
    if (installedInfo) await rm(installedPath, { force: true }).catch(() => { throw new ModelManagerError("model_io_error"); });
    // Once the installed model is removed (or was already absent), the model
    // is uninstalled; remaining partial/metadata cleanup is post-commit.
    operation.committed = true;
    if (partInfo) await rm(part, { force: true }).catch(() => { throw new ModelManagerError("model_io_error"); });
    if (metaInfo) await rm(meta, { force: true }).catch(() => { throw new ModelManagerError("model_io_error"); });
    await this.loadVerificationCache();
    this.verificationCache.delete(this.verificationCacheKey("downloaded", component.id, installedPath));
    await this.saveVerificationCache().catch(() => {});

    const remaining = await this.computeStatus(component);
    return remaining;
  }

  // ---- storage safety and lock ----

  private async ensureStorageLayout(paths: ModelPaths): Promise<void> {
    // Mutations may create the storage tree; status queries never do. Validate
    // existing ancestors / root and create safely before using subdirectories.
    mkdirSyncSafe(paths.storageRoot);
    await ensureSafeDirectoryChain(paths.storageRoot, paths.modelsDir);
    await ensureSafeDirectoryChain(paths.storageRoot, paths.downloadsDir);
    await ensureSafeDirectoryChain(paths.storageRoot, paths.manifestsDir);
    await ensureSafeDirectoryChain(paths.storageRoot, paths.cacheDir);
  }

  private async acquireLock(paths: ModelPaths, componentId: string, kind: ModelMutationKind, signal: AbortSignal): Promise<string> {
    const lockPath = this.lockPath(paths);
    await ensureSafeDirectoryChain(paths.storageRoot, paths.downloadsDir);
    await assertSafeExistingFile(lockPath);
    const token = randomUUID();
    const now = this.now();
    const record: LockRecord = {
      version: 1,
      token,
      pid: process.pid,
      createdAt: now,
      heartbeatAt: now,
      processStartedAt: PROCESS_STARTED_AT,
      componentId,
      kind
    };
    const payload = encodeLockRecord(record);
    for (let tries = 0; tries < 2; tries += 1) {
      if (signal.aborted) throw abortError();
      try {
        const handle = await open(lockPath, "wx", 0o600);
        try {
          await handle.writeFile(payload, "utf8");
          await handle.sync();
          await handle.close();
        } catch (error) {
          await handle.close().catch(() => {});
          // We created this path with wx; quarantine and token-check before
          // deleting so cleanup can never remove another operation's lock.
          const quarantine = `${lockPath}.failed.${token}`;
          try {
            await rename(lockPath, quarantine);
            const movedInfo = await lstat(quarantine).catch(() => null);
            const moved = movedInfo && !movedInfo.isSymbolicLink() && movedInfo.isFile()
              ? await readLockRecordFile(quarantine)
              : null;
            if (moved && (moved.token !== token || moved.pid !== process.pid)) {
              if (!existsSync(lockPath)) await rename(quarantine, lockPath).catch(() => {});
            } else if (movedInfo && !movedInfo.isSymbolicLink() && movedInfo.isFile()) {
              await rm(quarantine, { force: true }).catch(() => {});
            } else if (!existsSync(lockPath)) {
              await rename(quarantine, lockPath).catch(() => {});
            }
          } catch { /* conservative: leave quarantined or original for stale recovery */ }
          throw new ModelManagerError("model_io_error");
        }
        this.lockToken = token;
        this.startLockHeartbeat(paths, token);
        return token;
      } catch (error) {
        if (error instanceof ModelManagerError) throw error;
        const event = error as NodeJS.ErrnoException;
        const code = event.code;
        if (code !== "EEXIST") throw new ModelManagerError("model_busy");
        const existingInfo = await lstat(lockPath).catch(() => null);
        if (!existingInfo || existingInfo.isSymbolicLink() || !existingInfo.isFile()) throw new ModelManagerError("model_busy");
        let raw = "";
        if (existingInfo.size > 0 && existingInfo.size <= LOCK_RECORD_BYTES) {
          try { raw = await readFile(lockPath, "utf8"); } catch { throw new ModelManagerError("model_busy"); }
        }
        const existing = parseLockRecord(raw);
        const observed = this.now();
        if (!existing) {
          // Conservative malformed-lock handling: only an old malformed record
          // is eligible for quarantine recovery. A lock left by an incomplete
          // atomic `wx` write can never belong to a live writer after the full
          // conservative stale age. Quarantine first and re-verify the moved
          // file before deleting so cleanup can never remove another
          // operation's lock.
          const modifiedAt = existingInfo.mtimeMs;
          if (!Number.isFinite(modifiedAt) || modifiedAt > observed) throw new ModelManagerError("model_busy");
          const malformedAge = observed - modifiedAt;
          if (malformedAge < this.lockStaleMs) throw new ModelManagerError("model_busy");
          const quarantine = `${lockPath}.malformed.${token}`;
          try {
            await rename(lockPath, quarantine);
          } catch {
            throw new ModelManagerError("model_busy");
          }
          const movedInfo = await lstat(quarantine).catch(() => null);
          let movedRecord: LockRecord | null = null;
          try { movedRecord = await readLockRecordFile(quarantine); } catch { movedRecord = null; }
          if (!movedInfo || movedInfo.isSymbolicLink() || !movedInfo.isFile() ||
              movedInfo.size !== existingInfo.size || movedInfo.mtimeMs !== existingInfo.mtimeMs || movedRecord !== null) {
            // It changed while being quarantined (another active operation):
            // never delete it; restore when the destination is free.
            if (!existsSync(lockPath)) await rename(quarantine, lockPath).catch(() => {});
            throw new ModelManagerError("model_busy");
          }
          await rm(quarantine, { force: true }).catch(() => { throw new ModelManagerError("model_busy"); });
          continue;
        }
        const lastActivity = Math.max(existing.createdAt, existing.heartbeatAt ?? existing.createdAt);
        if (!Number.isFinite(lastActivity) || lastActivity > observed) throw new ModelManagerError("model_busy");
        // PID-reuse awareness: a lock claiming our own PID with a different
        // process start time cannot belong to this process instance. Any
        // live live-owner PID is otherwise conservative busy; recovery
        // requires a dead or reused owner AND the full conservative stale age.
        const pidReuse = existing.pid === process.pid && existing.processStartedAt !== PROCESS_STARTED_AT;
        const alive = isProcessAlive(existing.pid);
        const age = observed - lastActivity;
        if ((alive && !pidReuse) || age < this.lockStaleMs) throw new ModelManagerError("model_busy");
        // Stale candidate: atomically move to a quarantine path, verify the
        // observed token still matches, and only then discard. This prevents
        // cleanup from deleting another operation's freshly acquired lock.
        const quarantine = `${lockPath}.stale.${token}`;
        try {
          await rename(lockPath, quarantine);
        } catch {
          throw new ModelManagerError("model_busy");
        }
        try {
          let moved: LockRecord | null = null;
          try { moved = await readLockRecordFile(quarantine); } catch { moved = null; }
          if (!moved || moved.token !== existing.token || moved.pid !== existing.pid) {
            // Never delete mismatched ownership; try to restore if free.
            if (!existsSync(lockPath)) await rename(quarantine, lockPath).catch(() => {});
            throw new ModelManagerError("model_busy");
          }
          await rm(quarantine, { force: true });
        } catch (error) {
          if (error instanceof ModelManagerError) throw error;
          throw new ModelManagerError("model_busy");
        }
      }
    }
    throw new ModelManagerError("model_busy");
  }

  private startLockHeartbeat(paths: ModelPaths, token: string): void {
    this.stopLockHeartbeat();
    this.lockHeartbeatToken = token;
    const intervalMs = Math.max(10, Math.min(30_000, Math.floor(this.lockStaleMs / 3) || 10));
    const timer = setInterval(() => {
      if (this.lockHeartbeatToken !== token) return;
      if (this.lockHeartbeatInFlight) return;
      const run = this.refreshLockHeartbeat(paths, token).catch(() => {});
      this.lockHeartbeatInFlight = run;
      void run.finally(() => {
        if (this.lockHeartbeatInFlight === run) this.lockHeartbeatInFlight = null;
      });
    }, intervalMs);
    timer.unref?.();
    this.lockHeartbeatTimer = timer;
  }

  private async refreshLockHeartbeat(paths: ModelPaths, token: string): Promise<void> {
    const lockPath = this.lockPath(paths);
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      let info;
      try { info = await lstat(lockPath); } catch { this.stopLockHeartbeat(token); return; }
      if (info.isSymbolicLink() || !info.isFile() || info.size !== LOCK_RECORD_BYTES) {
        this.stopLockHeartbeat(token);
        return;
      }
      // Read and rewrite through the same open handle, verifying ownership of
      // that exact file before modifying it. If the path was stale-recovered
      // and replaced by another operation, the handle sees their token and we
      // stop without overwriting their lock.
      handle = await open(lockPath, "r+");
      const openedInfo = await handle.stat();
      if (!openedInfo.isFile() || openedInfo.size !== LOCK_RECORD_BYTES) {
        this.stopLockHeartbeat(token);
        return;
      }
      const buffer = Buffer.alloc(LOCK_RECORD_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, LOCK_RECORD_BYTES, 0);
      if (bytesRead !== LOCK_RECORD_BYTES) {
        this.stopLockHeartbeat(token);
        return;
      }
      const existing = parseLockRecord(buffer.toString("utf8"));
      if (!existing || existing.token !== token || existing.pid !== process.pid) {
        this.stopLockHeartbeat(token);
        return;
      }
      const next: LockRecord = { ...existing, heartbeatAt: this.now() };
      const encoded = Buffer.from(encodeLockRecord(next), "utf8");
      let written = 0;
      while (written < encoded.byteLength) {
        const result = await handle.write(encoded, written, encoded.byteLength - written, written);
        if (!result || result.bytesWritten <= 0) return;
        written += result.bytesWritten;
      }
      await handle.sync();
    } catch {
      // A failed heartbeat is non-fatal; release and stale recovery remain
      // token-verified and conservative.
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
  }

  private stopLockHeartbeat(token?: string): void {
    if (token !== undefined && this.lockHeartbeatToken !== token) return;
    if (this.lockHeartbeatTimer) {
      clearInterval(this.lockHeartbeatTimer);
      this.lockHeartbeatTimer = null;
    }
    this.lockHeartbeatToken = null;
  }

  private async releaseLock(paths: ModelPaths, token: string): Promise<void> {
    this.stopLockHeartbeat(token);
    if (this.lockToken === token) this.lockToken = null;
    const inFlight = this.lockHeartbeatInFlight;
    if (inFlight) await inFlight.catch(() => {});
    const lockPath = this.lockPath(paths);
    try {
      const info = await lstat(lockPath);
      if (info.isSymbolicLink() || !info.isFile() || info.size > LOCK_RECORD_BYTES) return;
      const parsed = await readLockRecordFile(lockPath);
      if (!parsed || parsed.token !== token || parsed.pid !== process.pid) return;
      // Owner-only release: quarantine by rename, re-verify ownership, and only
      // delete the record that still carries our token.
      const quarantine = `${lockPath}.release.${token}`;
      try {
        await rename(lockPath, quarantine);
      } catch {
        return;
      }
      let moved: LockRecord | null = null;
      try { moved = await readLockRecordFile(quarantine); } catch { moved = null; }
      if (!moved || moved.token !== token || moved.pid !== process.pid) {
        if (!existsSync(lockPath)) await rename(quarantine, lockPath).catch(() => {});
        return;
      }
      await rm(quarantine, { force: true }).catch(() => {});
    } catch {
      // Missing/inaccessible lock: nothing to release.
    }
  }

  // ---- verification cache ----

  private async loadVerificationCache(): Promise<void> {
    if (this.cacheLoaded) return;
    this.cacheLoaded = true;
    if (!this.storageRoot || this.storageError) return;
    const paths = this.paths();
    try {
      const path = this.cachePath(paths);
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isFile()) return;
      // A cache under a junction/reparse-point ancestor must never be trusted
      // (or even read); verification falls back to hashing the real files.
      await assertSafeExistingContainment(paths.storageRoot, path);
      const parsed = parseJsonRecord(await readFile(path, "utf8"));
      if (!parsed || parsed.version !== 1 || typeof parsed.entries !== "object" || parsed.entries === null || Array.isArray(parsed.entries)) return;
      for (const [key, raw] of Object.entries(parsed.entries as Record<string, unknown>)) {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
        const entry = raw as Record<string, unknown>;
        if (typeof entry.size !== "number" || !Number.isSafeInteger(entry.size) || entry.size <= 0 ||
            typeof entry.mtimeMs !== "number" || !Number.isFinite(entry.mtimeMs) ||
            typeof entry.ctimeMs !== "number" || !Number.isFinite(entry.ctimeMs) ||
            typeof entry.sha256 !== "string" || !SHA256_PATTERN.test(entry.sha256)) continue;
        this.verificationCache.set(key, {
          size: entry.size,
          mtimeMs: entry.mtimeMs,
          ctimeMs: entry.ctimeMs,
          sha256: entry.sha256
        });
      }
    } catch {
      // Missing or malformed cache is ignored; files are rehashed.
    }
  }

  private clearVerificationCacheEntry(key: string): void {
    const existed = this.verificationCache.delete(key);
    if (!existed || !this.storageRoot || this.storageError) return;
    this.saveVerificationCache().catch(() => {});
  }

  private async saveVerificationCache(): Promise<void> {
    if (this.cacheWriteFailed || !this.storageRoot || this.storageError) return;
    const paths = this.paths();
    // Status queries are read-only: never create the storage/cache tree just
    // to persist a verification cache entry.
    if (!existsSync(paths.cacheDir)) return;
    const path = this.cachePath(paths);
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await ensureSafeDirectoryChain(paths.storageRoot, paths.cacheDir);
      await assertSafeExistingContainment(paths.storageRoot, path);
      await assertSafeExistingFile(path);
      await assertSafeExistingFile(temp);
      const entries: Record<string, VerificationCacheEntry> = {};
      for (const [key, value] of this.verificationCache) entries[key] = value;
      const payload = JSON.stringify({ version: 1, entries } satisfies VerificationCache, null, 2) + "\n";
      const handle = await open(temp, "wx", 0o600);
      try {
        await handle.writeFile(payload, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, path);
    } catch {
      this.cacheWriteFailed = true;
      await rm(temp, { force: true }).catch(() => {});
    }
  }
}

function cloneStatus(status: ModelStatus): ModelStatus {
  const copy: ModelStatus = { id: status.id, state: status.state, expectedBytes: status.expectedBytes };
  if (status.source !== undefined) copy.source = status.source;
  if (status.progress !== undefined) copy.progress = { ...status.progress };
  if (status.error !== undefined) copy.error = status.error;
  return copy;
}

function mkdirSyncSafe(root: string): void {
  // Walk every component from the filesystem root down, rejecting any
  // symlink/junction/reparse point in an ancestor as well as the destination.
  // Create one level at a time (never recursive) so traversal cannot escape.
  for (const current of pathSegmentsFromRoot(root)) {
    let info;
    try {
      info = lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("unsafe_storage_ancestor");
      try {
        mkdirSync(current, { mode: 0o700 });
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw new Error("unsafe_storage_ancestor");
      }
      try {
        info = lstatSync(current);
      } catch {
        throw new Error("unsafe_storage_ancestor");
      }
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("unsafe_storage_ancestor");
  }
}

function resolveSafeRelative(root: string, relativePath: string): string {
  if (!isSafeRelativeInstallPath(relativePath)) throw new ModelManagerError("model_manifest_invalid");
  const base = resolve(root);
  const candidate = resolve(base, ...relativePath.split("/"));
  if (!isWithin(base, candidate)) throw new ModelManagerError("model_manifest_invalid");
  return candidate;
}

// Checks every existing path component from the filesystem root through `root`
// for symlinks/junctions/reparse points, and requires `root` itself to be a
// real directory.
async function assertSafeExistingAncestorDirectories(root: string): Promise<void> {
  for (const candidate of pathSegmentsFromRoot(root)) {
    let info;
    try {
      info = await lstat(candidate);
    } catch {
      throw new ModelManagerError("model_io_error");
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new ModelManagerError("model_io_error");
  }
}

// Checks every existing path component from `root` to `target` for symlinks,
// junctions/reparse points, and canonical containment. Missing leaf segments
// are allowed so callers can create them under the verified safe parent.
async function assertSafeExistingContainment(root: string, target: string): Promise<void> {
  const rootResolved = resolve(root);
  let rootReal: string;
  try {
    await assertSafeExistingAncestorDirectories(rootResolved);
    rootReal = await realpath(rootResolved);
  } catch (error) {
    if (error instanceof ModelManagerError) throw error;
    throw new ModelManagerError("model_io_error");
  }
  const targetResolved = resolve(target);
  if (!isWithin(rootResolved, targetResolved) && targetResolved !== rootResolved) throw new ModelManagerError("model_io_error");
  // Walk existing components from root to target using both lexical and real
  // paths, rejecting any symlink/reparse point before mutation.
  const rel = relative(rootResolved, targetResolved);
  const segments = rel === "" ? [] : rel.split(sep);
  let current = rootResolved;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") throw new ModelManagerError("model_io_error");
    current = join(current, segment);
    let info;
    try { info = await lstat(current); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
      throw new ModelManagerError("model_io_error");
    }
    if (info.isSymbolicLink()) throw new ModelManagerError("model_io_error");
    const realCurrent = await realpath(current).catch(() => null);
    if (!realCurrent || !isWithinOrEqualNormalized(rootReal, realCurrent)) throw new ModelManagerError("model_io_error");
  }
}

async function ensureSafeDirectoryChain(root: string, targetDir: string): Promise<void> {
  const rootResolved = resolve(root);
  const targetResolved = resolve(targetDir);
  if (targetResolved !== rootResolved && !isWithin(rootResolved, targetResolved)) throw new ModelManagerError("model_io_error");
  try {
    await assertSafeExistingAncestorDirectories(rootResolved);
  } catch (error) {
    if (error instanceof ModelManagerError) throw error;
    throw new ModelManagerError("model_storage_unavailable");
  }
  const rel = relative(rootResolved, targetResolved);
  const segments = rel === "" ? [] : rel.split(sep);
  let current = rootResolved;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") throw new ModelManagerError("model_io_error");
    current = join(current, segment);
    let currentInfo;
    try {
      currentInfo = await lstat(current);
      if (currentInfo.isSymbolicLink() || !currentInfo.isDirectory()) throw new ModelManagerError("model_io_error");
    } catch (error) {
      if (error instanceof ModelManagerError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new ModelManagerError("model_io_error");
      await mkdir(current, { mode: 0o700 }).catch(() => { throw new ModelManagerError("model_io_error"); });
      currentInfo = await lstat(current).catch(() => null);
      if (!currentInfo || currentInfo.isSymbolicLink() || !currentInfo.isDirectory()) throw new ModelManagerError("model_io_error");
    }
    const rootReal = await realpath(rootResolved);
    const currentReal = await realpath(current);
    if (!isWithinOrEqualNormalized(rootReal, currentReal)) throw new ModelManagerError("model_io_error");
  }
}

async function assertSafeExistingFile(path: string): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) throw new ModelManagerError("model_io_error");
  } catch (error) {
    if (error instanceof ModelManagerError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new ModelManagerError("model_io_error");
  }
}

export function listModelCacheFiles(root: string): string[] {
  // Diagnostic helper used by tests/verification without exposing paths via IPC.
  try { return readdirSync(join(root, "cache")); } catch { return []; }
}
