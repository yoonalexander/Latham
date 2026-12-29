// Pinned provenance for the Phase 13.1 local vision (VLM + mmproj) feasibility spike.
//
// Reuses the already-pinned `llama.cpp` b13793 runtime (`llama-server.exe` + `mtmd.dll`)
// from `scripts/local-reasoning-manifest.mjs` — zero new runtime binaries needed.
// Every hash below was cross-checked against Hugging Face `paths-info` LFS metadata.
// All weights stay strictly inside gitignored `.test-artifacts/local-ai/vision/`.

import { runtime as reasoningRuntime } from "./local-reasoning-manifest.mjs";

export const visionRuntime = {
  id: reasoningRuntime.id,
  engine: reasoningRuntime.engine,
  license: reasoningRuntime.license,
  requiresProjectorLibrary: "mtmd.dll",
  upstream: reasoningRuntime.upstream
};

export const visionModels = [
  {
    id: "smolvlm2-2.2b-instruct-q4_k_m",
    role: "vlm-base",
    quantization: "Q4_K_M",
    file: "SmolVLM2-2.2B-Instruct-Q4_K_M.gguf",
    bytes: 1112602656,
    sha256: "0cf76814555b8665149075b74ab6b5c1d428ea1d3d01c1918c12012e8d7c9f58",
    source: "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF",
    reference: "1bc3c9f74ceafd4c8d4411cc9cf188bba3798f91",
    license: "Apache-2.0"
  },
  {
    id: "smolvlm2-2.2b-instruct-mmproj-q8_0",
    role: "mmproj",
    quantization: "Q8_0",
    file: "mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf",
    bytes: 592523200,
    sha256: "ae07ea1facd07dd3230c4483b63e8cda96c6944ad2481f33d531f79e892dd024",
    source: "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF",
    reference: "1bc3c9f74ceafd4c8d4411cc9cf188bba3798f91",
    license: "Apache-2.0"
  }
];
