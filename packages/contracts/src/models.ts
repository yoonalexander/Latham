// ModelManager contracts and strict embedded-manifest validation.
//
// The production manifest is generated into `model-manifest.generated.ts` from
// `scripts/local-speech-manifest.mjs` and embedded in the application. These
// validators reject malformed, unresolvable, traversal-prone, absolute, ADS,
// reserved-name, unpinned or unexpected-extension entries before any filesystem
// or network operation. No renderer input can supply or override a manifest.

export const modelStates = [
  "missing",
  "verifying",
  "installed",
  "bundled",
  "downloading",
  "corrupt",
  "failed",
  "removing",
  "unsupported"
] as const;
export type ModelState = (typeof modelStates)[number];

export const modelErrorCodes = [
  "model_component_unknown",
  "model_busy",
  "model_storage_unavailable",
  "model_unsupported_platform",
  "model_unsupported_hardware",
  "model_disk_space_insufficient",
  "model_download_failed",
  "model_download_timeout",
  "model_network_error",
  "model_checksum_mismatch",
  "model_size_mismatch",
  "model_corrupt",
  "model_verification_failed",
  "model_cancelled",
  "model_io_error",
  "model_runtime_missing",
  "model_runtime_incompatible",
  "model_runtime_integrity_failed",
  "model_bundled_corrupt",
  "model_bundled_not_removable",
  "model_not_removable",
  "model_remove_failed",
  "model_install_failed",
  "model_worker_unconfirmed",
  "model_missing",
  "model_manifest_invalid",
  "model_operation_failed"
] as const;
export type ModelErrorCode = (typeof modelErrorCodes)[number];

export type ModelSource = "downloaded" | "bundled" | "dev";

export type ModelProgress = {
  receivedBytes: number;
  totalBytes: number;
};

export type ModelStatus = {
  id: string;
  state: ModelState;
  expectedBytes: number;
  source?: ModelSource;
  progress?: ModelProgress;
  error?: ModelErrorCode;
};

export type ModelRuntimeFile = {
  name: string;
  bytes: number;
  sha256: string;
};

export type ModelRuntimeFfiFile = ModelRuntimeFile & {
  owner: string;
};

export type ModelRuntimeNpmPackage = {
  name: string;
  version: string;
  integrity: string;
};

export type ModelRuntimeUpstream = {
  repository: string;
  tag: string;
  commit: string;
  releasedAt: string;
  releaseAsset: string;
  releaseAssetBytes: number;
  releaseAssetSha256: string;
};

export type ModelRuntimeDescriptor = {
  id: string;
  version: string;
  engine: string;
  os: "win32";
  arch: "x64";
  license: string;
  upstream: ModelRuntimeUpstream;
  npm: ModelRuntimeNpmPackage[];
  files: ModelRuntimeFile[];
  ffi: ModelRuntimeFfiFile[];
};

export type ModelComponentType = "asr-model" | "reasoning-model" | "vision-model" | "vision-mmproj";
export type ReasoningTier = "compact" | "standard";
export type ReasoningTierProfile = {
  totalRamMb: number;
  vulkanAvailable: boolean;
};
export type ReasoningTierRecommendation = {
  tier: ReasoningTier | "unsupported";
  componentId: (typeof REASONING_MODEL_COMPONENT_IDS)[ReasoningTier] | null;
  reason: "insufficient_ram" | "ram_and_vulkan_available" | "ram_below_standard_tier" | "cpu_only_or_no_vulkan";
};

export type ModelComponent = {
  id: string;
  type: ModelComponentType;
  engine: string;
  quantization: "Q5_K_M" | "Q4_K_M" | "Q8_0";
  tier?: ReasoningTier;
  recommendedGpu?: boolean;
  version: string;
  os: "win32";
  arch: "x64";
  minRamMb: number;
  requiresAvx2: boolean;
  revision: string;
  sourceRepository: string;
  sourceFilename: string;
  sources: string[];
  expectedBytes: number;
  sha256: string;
  license: string;
  convertedFrom: string;
  requiredRuntimeVersion: string;
  installRelativePath: string;
  bundledRelativePath: string;
};

export type ModelManifest = {
  manifestVersion: 1;
  runtime: ModelRuntimeDescriptor;
  components: ModelComponent[];
};

export const MANAGED_MODEL_COMPONENT_ID = "cohere-transcribe-2-nano-q5_k_m";
export const REASONING_MODEL_COMPONENT_IDS = {
  compact: "qwen2.5-1.5b-instruct-q4_k_m",
  standard: "qwen3-4b-q4_k_m"
} as const;
export const VISION_MODEL_COMPONENT_IDS = {
  base: "smolvlm2-2.2b-instruct-q4_k_m",
  mmproj: "smolvlm2-2.2b-instruct-mmproj-q8_0"
} as const;
export const PINNED_MODEL_SOURCE_REPOSITORY = "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf";
export const PINNED_REASONING_SOURCE_REPOSITORIES = Object.freeze([
  "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF",
  "https://huggingface.co/Qwen/Qwen3-4B-GGUF"
] as const);
export const PINNED_VISION_SOURCE_REPOSITORIES = Object.freeze([
  "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF"
] as const);
export const PINNED_RUNTIME_UPSTREAM_REPOSITORY = "https://github.com/handy-computer/transcribe.cpp";

export function recommendReasoningTier(profile: ReasoningTierProfile): ReasoningTierRecommendation {
  const totalRamMb = Number.isFinite(profile.totalRamMb) ? profile.totalRamMb : 0;
  if (totalRamMb < 6144) {
    return { tier: "unsupported", componentId: null, reason: "insufficient_ram" };
  }
  if (totalRamMb >= 14336 && profile.vulkanAvailable === true) {
    return {
      tier: "standard",
      componentId: REASONING_MODEL_COMPONENT_IDS.standard,
      reason: "ram_and_vulkan_available"
    };
  }
  return {
    tier: "compact",
    componentId: REASONING_MODEL_COMPONENT_IDS.compact,
    reason: profile.vulkanAvailable === true ? "ram_below_standard_tier" : "cpu_only_or_no_vulkan"
  };
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const REVISION_PATTERN = /^[0-9a-f]{40}$/;
const INTEGRITY_PATTERN = /^sha512-[A-Za-z0-9+/]+={0,2}$/;
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RUNTIME_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const RUNTIME_VERSION_PATTERN = /^transcribe-cpp-[0-9]+\.[0-9]+\.[0-9]+$/;
const NPM_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,63}$/;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const WELL_FORMED_STRING = /^(?:[^\uD800-\uDFFF]|[\uD800-\uDBFF][\uDC00-\uDFFF])*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(): never {
  throw new Error("invalid_model_manifest");
}

function validSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

function validBytes(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function validLeafName(value: unknown, extensions: readonly string[]): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 180) return false;
  if (/[\\/:<>"|?*\u0000-\u001f]/.test(value)) return false;
  if (value.startsWith(".") || value.endsWith(".") || value.endsWith(" ")) return false;
  if (WINDOWS_RESERVED_NAME.test(value)) return false;
  const lower = value.toLowerCase();
  return extensions.some(extension => lower.endsWith(extension));
}

// Relative POSIX-separated paths only. Absolute paths, drive letters, UNC,
// traversal, alternating data streams (`:`), control characters, trailing
// dots/spaces and Windows device names (with or without an extension) are all
// rejected. Callers must still perform filesystem containment/reparse checks.
export function isSafeRelativeInstallPath(value: unknown, expectedExtension?: string): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 240) return false;
  if (!WELL_FORMED_STRING.test(value)) return false;
  if (value.includes("\\") || value.startsWith("/") || value.endsWith("/")) return false;
  if (/^[A-Za-z]:/.test(value)) return false;
  if (/[<>:"|?*\u0000-\u001f]/.test(value)) return false;
  const segments = value.split("/");
  if (segments.length < 2 || segments.length > 8) return false;
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === ".." || segment.length > 100) return false;
    if (segment.endsWith(".") || segment.endsWith(" ")) return false;
    if (WINDOWS_RESERVED_NAME.test(segment)) return false;
  }
  if (expectedExtension !== undefined && !value.toLowerCase().endsWith(expectedExtension)) return false;
  return true;
}

function validateRuntime(raw: unknown): ModelRuntimeDescriptor {
  if (!isRecord(raw)) invalid();
  if (typeof raw.id !== "string" || !RUNTIME_ID_PATTERN.test(raw.id)) invalid();
  if (typeof raw.version !== "string" || !RUNTIME_VERSION_PATTERN.test(raw.version)) invalid();
  if (typeof raw.engine !== "string" || !/^[a-z0-9_]{1,32}$/.test(raw.engine)) invalid();
  if (raw.os !== "win32" || raw.arch !== "x64") invalid();
  if (typeof raw.license !== "string" || raw.license.length === 0 || raw.license.length > 64) invalid();

  const upstream = raw.upstream;
  if (!isRecord(upstream)) invalid();
  if (upstream.repository !== PINNED_RUNTIME_UPSTREAM_REPOSITORY) invalid();
  if (typeof upstream.tag !== "string" || !/^v?[0-9]+\.[0-9]+\.[0-9]+$/.test(upstream.tag)) invalid();
  if (typeof upstream.commit !== "string" || !REVISION_PATTERN.test(upstream.commit)) invalid();
  if (typeof upstream.releasedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(upstream.releasedAt)) invalid();
  if (!validLeafName(upstream.releaseAsset, [".tar.gz", ".zip"])) invalid();
  if (!validBytes(upstream.releaseAssetBytes) || !validSha256(upstream.releaseAssetSha256)) invalid();

  if (!Array.isArray(raw.npm) || raw.npm.length === 0 || raw.npm.length > 16) invalid();
  const npmNames = new Set<string>();
  const npm = raw.npm.map(item => {
    if (!isRecord(item)) invalid();
    if (typeof item.name !== "string" || !NPM_NAME_PATTERN.test(item.name) || npmNames.has(item.name)) invalid();
    if (typeof item.version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(item.version)) invalid();
    if (typeof item.integrity !== "string" || !INTEGRITY_PATTERN.test(item.integrity)) invalid();
    npmNames.add(item.name);
    return { name: item.name, version: item.version, integrity: item.integrity };
  });
  if (!npmNames.has("transcribe-cpp") || !npmNames.has("koffi") || !npmNames.has("@transcribe-cpp/win32-x64-cpu-vulkan")) invalid();

  if (!Array.isArray(raw.files) || raw.files.length === 0 || raw.files.length > 64) invalid();
  const fileNames = new Set<string>();
  const files = raw.files.map(file => {
    if (!isRecord(file)) invalid();
    if (!validLeafName(file.name, [".dll", ".json", ".node"]) || fileNames.has(file.name)) invalid();
    if (!validBytes(file.bytes) || !validSha256(file.sha256)) invalid();
    fileNames.add(file.name);
    return { name: file.name, bytes: file.bytes, sha256: file.sha256 };
  });

  if (!Array.isArray(raw.ffi) || raw.ffi.length === 0 || raw.ffi.length > 8) invalid();
  const ffiNames = new Set<string>();
  const ffi = raw.ffi.map(file => {
    if (!isRecord(file)) invalid();
    if (!validLeafName(file.name, [".node"]) || ffiNames.has(file.name) || fileNames.has(file.name)) invalid();
    if (!validBytes(file.bytes) || !validSha256(file.sha256)) invalid();
    if (typeof file.owner !== "string" || !NPM_NAME_PATTERN.test(file.owner)) invalid();
    ffiNames.add(file.name);
    return { name: file.name, bytes: file.bytes, sha256: file.sha256, owner: file.owner };
  });

  return {
    id: raw.id,
    version: raw.version,
    engine: raw.engine,
    os: "win32",
    arch: "x64",
    license: raw.license,
    upstream: {
      repository: upstream.repository,
      tag: upstream.tag,
      commit: upstream.commit,
      releasedAt: upstream.releasedAt,
      releaseAsset: upstream.releaseAsset,
      releaseAssetBytes: upstream.releaseAssetBytes,
      releaseAssetSha256: upstream.releaseAssetSha256
    },
    npm,
    files,
    ffi
  };
}

export function validateModelManifest(input: unknown): ModelManifest {
  if (!isRecord(input) || input.manifestVersion !== 1) invalid();
  const runtime = validateRuntime(input.runtime);
  if (!Array.isArray(input.components) || input.components.length === 0 || input.components.length > 8) invalid();

  const ids = new Set<string>();
  const installPaths = new Set<string>();
  const bundledPaths = new Set<string>();
  const components = input.components.map(raw => {
    if (!isRecord(raw)) invalid();
    if (typeof raw.id !== "string" || !ID_PATTERN.test(raw.id) || raw.id.includes("..") || raw.id.endsWith(".") || ids.has(raw.id)) invalid();
    if (raw.type !== "asr-model" && raw.type !== "reasoning-model" && raw.type !== "vision-model" && raw.type !== "vision-mmproj") invalid();
    const isReasoning = raw.type === "reasoning-model";
    const isVision = raw.type === "vision-model" || raw.type === "vision-mmproj";
    const isLlamaCpp = isReasoning || isVision;
    if (isReasoning) {
      if (raw.engine !== "llama-server") invalid();
      if (raw.quantization !== "Q4_K_M") invalid();
      if (raw.tier !== "compact" && raw.tier !== "standard") invalid();
      if (raw.recommendedGpu !== undefined && typeof raw.recommendedGpu !== "boolean") invalid();
    } else if (isVision) {
      if (raw.engine !== "llama-server") invalid();
      if (raw.quantization !== "Q4_K_M" && raw.quantization !== "Q8_0") invalid();
      if (raw.recommendedGpu !== undefined && typeof raw.recommendedGpu !== "boolean") invalid();
    } else {
      if (typeof raw.engine !== "string" || raw.engine !== runtime.engine) invalid();
      if (raw.quantization !== "Q5_K_M") invalid();
    }
    if (typeof raw.version !== "string" || !VERSION_PATTERN.test(raw.version)) invalid();
    if (raw.os !== "win32" || raw.arch !== "x64") invalid();
    if (typeof raw.minRamMb !== "number" || !Number.isInteger(raw.minRamMb) || raw.minRamMb < 1 || raw.minRamMb > 65_536) invalid();
    if (typeof raw.requiresAvx2 !== "boolean") invalid();
    if (typeof raw.revision !== "string" || !REVISION_PATTERN.test(raw.revision)) invalid();
    const allowedRepos: readonly string[] = isVision
      ? PINNED_VISION_SOURCE_REPOSITORIES
      : isReasoning
        ? PINNED_REASONING_SOURCE_REPOSITORIES
        : [PINNED_MODEL_SOURCE_REPOSITORY];
    if (typeof raw.sourceRepository !== "string" || !allowedRepos.includes(raw.sourceRepository)) invalid();
    if (!validLeafName(raw.sourceFilename, [".gguf"])) invalid();
    if (!Array.isArray(raw.sources) || raw.sources.length !== 1) invalid();
    const expectedSource = `${raw.sourceRepository}/resolve/${raw.revision}/${raw.sourceFilename}`;
    if (raw.sources[0] !== expectedSource) invalid();
    let parsedSource: URL;
    let parsedRepo: URL;
    try {
      parsedSource = new URL(expectedSource);
      parsedRepo = new URL(raw.sourceRepository);
    } catch { invalid(); }
    if (parsedSource.protocol !== "https:" || parsedSource.hostname !== "huggingface.co" || parsedSource.port !== "" ||
        parsedSource.username !== "" || parsedSource.password !== "" || parsedSource.search !== "" || parsedSource.hash !== "" ||
        parsedSource.pathname !== `${parsedRepo.pathname}/resolve/${raw.revision}/${raw.sourceFilename}`) invalid();
    if (!validBytes(raw.expectedBytes) || raw.expectedBytes > 4 * 1024 * 1024 * 1024 || !validSha256(raw.sha256)) invalid();
    if (typeof raw.license !== "string" || raw.license.length === 0 || raw.license.length > 64) invalid();
    if (typeof raw.convertedFrom !== "string" || raw.convertedFrom.length === 0 || raw.convertedFrom.length > 240) invalid();
    if (isLlamaCpp) {
      if (typeof raw.requiredRuntimeVersion !== "string" || !/^llama-cpp-[A-Za-z0-9._-]{1,32}$/.test(raw.requiredRuntimeVersion)) invalid();
    } else if (raw.requiredRuntimeVersion !== runtime.version) {
      invalid();
    }
    const installPrefix = isVision ? "models/vision/" : isReasoning ? "models/reasoning/" : "models/";
    const bundledPrefix = isVision ? "bundled-models/vision/" : isReasoning ? "bundled-models/reasoning/" : "bundled-models/";
    if (!isSafeRelativeInstallPath(raw.installRelativePath, ".gguf") || !raw.installRelativePath.startsWith(installPrefix)) invalid();
    if (!isSafeRelativeInstallPath(raw.bundledRelativePath, ".gguf") || !raw.bundledRelativePath.startsWith(bundledPrefix)) invalid();
    if (raw.installRelativePath.split("/").at(-1) !== raw.sourceFilename || raw.bundledRelativePath.split("/").at(-1) !== raw.sourceFilename) invalid();
    if (installPaths.has(raw.installRelativePath) || bundledPaths.has(raw.bundledRelativePath)) invalid();
    ids.add(raw.id);
    installPaths.add(raw.installRelativePath);
    bundledPaths.add(raw.bundledRelativePath);
    const component: ModelComponent = {
      id: raw.id,
      type: raw.type,
      engine: raw.engine as string,
      quantization: raw.quantization as "Q5_K_M" | "Q4_K_M" | "Q8_0",
      ...(raw.tier === "compact" || raw.tier === "standard" ? { tier: raw.tier } : {}),
      ...(typeof raw.recommendedGpu === "boolean" ? { recommendedGpu: raw.recommendedGpu } : {}),
      version: raw.version,
      os: "win32" as const,
      arch: "x64" as const,
      minRamMb: raw.minRamMb,
      requiresAvx2: raw.requiresAvx2,
      revision: raw.revision,
      sourceRepository: raw.sourceRepository,
      sourceFilename: raw.sourceFilename,
      sources: [raw.sources[0] as string],
      expectedBytes: raw.expectedBytes,
      sha256: raw.sha256,
      license: raw.license,
      convertedFrom: raw.convertedFrom,
      requiredRuntimeVersion: raw.requiredRuntimeVersion as string,
      installRelativePath: raw.installRelativePath,
      bundledRelativePath: raw.bundledRelativePath
    };
    return component;
  });

  return { manifestVersion: 1, runtime, components };
}

export function deepFreezeModelManifest(manifest: ModelManifest): ModelManifest {
  const freeze = (value: unknown): void => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value as Record<string, unknown>)) freeze(child);
    }
  };
  freeze(manifest);
  return manifest;
}
