export interface ReasoningFileEntry {
  name: string;
  bytes: number;
  sha256: string;
}

export interface ReasoningRuntimeMetadata {
  id: string;
  engine: string;
  license: string;
  upstream: {
    repository: string;
    tag: string;
    commit: string;
    releasedAt: string;
  };
  externalDllDependencies: {
    msvcRuntime: string[];
    universalCrt: string[];
    windowsSystem: string[];
    vulkanLoader: string[];
  };
}

export interface ReasoningRuntimeVariant {
  id: string;
  license: string;
  archive: {
    file: string;
    url: string;
    bytes: number;
    sha256: string;
  };
  files: ReasoningFileEntry[];
}

export interface ReasoningModelEntry {
  id: string;
  tier: string;
  targetProfile: string;
  quantization: string;
  file: string;
  bytes: number;
  sha256: string;
  source: string;
  reference: string;
  license: string;
}

export const runtime: ReasoningRuntimeMetadata;
export const runtimeVariants: ReasoningRuntimeVariant[];
export const models: ReasoningModelEntry[];
