export interface VisionRuntimeMetadata {
  id: string;
  engine: string;
  license: string;
  requiresProjectorLibrary: string;
  upstream: {
    repository: string;
    tag: string;
    commit: string;
    releasedAt: string;
  };
}

export interface VisionModelEntry {
  id: string;
  role: "vlm-base" | "mmproj";
  quantization: string;
  file: string;
  bytes: number;
  sha256: string;
  source: string;
  reference: string;
  license: string;
}

export const visionRuntime: VisionRuntimeMetadata;
export const visionModels: VisionModelEntry[];
