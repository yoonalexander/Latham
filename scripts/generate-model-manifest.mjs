// Deterministically generates the embedded ModelManager component manifest
// from `local-speech-manifest.mjs`, the single source of truth for pinned
// runtime/model provenance. The generated TypeScript module is immutable at
// runtime and is verified by a consistency test; it must never be edited by
// hand or fetched/updated from the network at runtime.

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runtime, models } from "./local-speech-manifest.mjs";
import { runtime as reasoningRuntime, models as reasoningModels } from "./local-reasoning-manifest.mjs";
import { visionModels, visionRuntime } from "./local-vision-manifest.mjs";

export const modelManifestOutput = resolve("packages/contracts/src/model-manifest.generated.ts");

const q5 = models.find(model => model.id === "cohere-transcribe-2-nano-q5_k_m");
if (!q5) throw new Error("pinned Q5_K_M model missing from local-speech-manifest.mjs");
const transcribeCpp = runtime.npm.find(item => item.name === "transcribe-cpp");
if (!transcribeCpp) throw new Error("pinned transcribe-cpp entry missing from local-speech-manifest.mjs");
const koffi = runtime.npm.find(item => item.name === "koffi");
if (!koffi) throw new Error("pinned koffi entry missing from local-speech-manifest.mjs");
const compactReasoning = reasoningModels.find(model => model.tier === "compact");
const standardReasoning = reasoningModels.find(model => model.tier === "standard");
if (!compactReasoning || !standardReasoning) {
  throw new Error("pinned compact/standard reasoning models missing from local-reasoning-manifest.mjs");
}

function buildReasoningComponent(model) {
  return {
    id: model.id,
    type: "reasoning-model",
    engine: reasoningRuntime.engine,
    quantization: model.quantization,
    tier: model.tier,
    recommendedGpu: model.tier === "standard",
    version: `${model.id}-rev1`,
    os: "win32",
    arch: "x64",
    minRamMb: model.tier === "compact" ? 6144 : 14336,
    requiresAvx2: false,
    revision: model.reference,
    sourceRepository: model.source,
    sourceFilename: model.file,
    sources: [`${model.source}/resolve/${model.reference}/${model.file}`],
    expectedBytes: model.bytes,
    sha256: model.sha256,
    license: model.license,
    convertedFrom: model.source,
    requiredRuntimeVersion: `llama-cpp-${reasoningRuntime.upstream.tag}`,
    installRelativePath: `models/reasoning/${model.id}/${model.file}`,
    bundledRelativePath: `bundled-models/reasoning/${model.id}/${model.file}`
  };
}

function buildVisionComponent(model) {
  return {
    id: model.id,
    type: model.role === "mmproj" ? "vision-mmproj" : "vision-model",
    engine: visionRuntime.engine,
    quantization: model.quantization,
    recommendedGpu: true,
    version: `${model.id}-rev1`,
    os: "win32",
    arch: "x64",
    minRamMb: 6144,
    requiresAvx2: false,
    revision: model.reference,
    sourceRepository: model.source,
    sourceFilename: model.file,
    sources: [`${model.source}/resolve/${model.reference}/${model.file}`],
    expectedBytes: model.bytes,
    sha256: model.sha256,
    license: model.license,
    convertedFrom: model.source,
    requiredRuntimeVersion: `llama-cpp-${visionRuntime.upstream.tag}`,
    installRelativePath: `models/vision/${model.id}/${model.file}`,
    bundledRelativePath: `bundled-models/vision/${model.id}/${model.file}`
  };
}

export function buildModelManifestObject() {
  return {
    manifestVersion: 1,
    runtime: {
      id: runtime.id,
      version: `transcribe-cpp-${transcribeCpp.version}`,
      engine: runtime.engine,
      os: "win32",
      arch: "x64",
      license: runtime.license,
      upstream: { ...runtime.upstream },
      npm: runtime.npm.map(item => ({ name: item.name, version: item.version, integrity: item.integrity })),
      files: runtime.files.map(file => ({ name: file.name, bytes: file.bytes, sha256: file.sha256 })),
      ffi: runtime.ffi.map(file => ({ name: file.name, bytes: file.bytes, sha256: file.sha256, owner: file.owner }))
    },
    components: [
      {
        id: q5.id,
        type: "asr-model",
        engine: runtime.engine,
        quantization: q5.quantization,
        version: "2.0.0-q5_k_m-rev1",
        os: "win32",
        arch: "x64",
        minRamMb: 4096,
        requiresAvx2: true,
        revision: q5.reference,
        sourceRepository: q5.source,
        sourceFilename: q5.file,
        sources: [`${q5.source}/resolve/${q5.reference}/${q5.file}`],
        expectedBytes: q5.bytes,
        sha256: q5.sha256,
        license: q5.license,
        convertedFrom: q5.convertedFrom,
        requiredRuntimeVersion: `transcribe-cpp-${transcribeCpp.version}`,
        installRelativePath: `models/cohere-transcribe-2-nano/${q5.file}`,
        bundledRelativePath: `bundled-models/cohere-transcribe-2-nano/${q5.file}`
      },
      buildReasoningComponent(compactReasoning),
      buildReasoningComponent(standardReasoning),
      ...visionModels.map(buildVisionComponent)
    ]
  };
}

export function renderModelManifestSource(manifest = buildModelManifestObject()) {
  return `// AUTO-GENERATED by scripts/generate-model-manifest.mjs from scripts/local-speech-manifest.mjs, scripts/local-reasoning-manifest.mjs, and scripts/local-vision-manifest.mjs.
// Do not edit by hand. The manifest is embedded in the application build and is
// never downloaded or updated from the network at runtime.
import type { ModelManifest } from "./models";

export const generatedModelManifest: ModelManifest = ${JSON.stringify(manifest, null, 2)} as const;
`;
}

export async function writeModelManifest({ check = false } = {}) {
  const source = renderModelManifestSource();
  if (check) {
    const existing = (await readFile(modelManifestOutput, "utf8")).replace(/\r\n/g, "\n");
    if (existing !== source) throw new Error("model_manifest_out_of_date");
    return;
  }
  let existing = null;
  try { existing = (await readFile(modelManifestOutput, "utf8")).replace(/\r\n/g, "\n"); } catch { /* first generation */ }
  if (existing !== source) await writeFile(modelManifestOutput, source);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await writeModelManifest({ check: process.argv.includes("--check") });
}
