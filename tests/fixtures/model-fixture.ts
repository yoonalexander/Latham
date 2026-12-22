// Shared isolated fixture for WP 11.5 model tests. Builds a synthetic packaged
// resources tree, a pinned-style manifest, and an isolated storage root with
// injected network stubs. No real Hugging Face downloads or developer folders
// are touched.

import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ModelManager } from "../../apps/desktop/src/main/model-manager";
import { MANAGED_MODEL_COMPONENT_ID, type ModelManifest } from "../../packages/contracts/src/models";
import type { FetchLike } from "../../apps/desktop/src/main/model-manager";

export const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

const tempDirs: string[] = [];

export async function cleanupModelFixtures(): Promise<void> {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => {});
}

export async function tempDir(): Promise<string> {
  await mkdir(resolve(".test-artifacts"), { recursive: true });
  const dir = await mkdtemp(resolve(".test-artifacts", "mm-"));
  tempDirs.push(dir);
  return dir;
}

export const MODEL_BYTES = Buffer.from("phase-11-5 synthetic pinned model payload ".repeat(200), "utf8");

export type Fixture = {
  root: string;
  resources: string;
  storage: string;
  manifest: ModelManifest;
  modelBytes: Buffer;
};

export async function buildFixture(options: { modelBytes?: Buffer; manifestPatch?: (manifest: ModelManifest) => void } = {}): Promise<Fixture> {
  const root = await tempDir();
  const resources = join(root, "resources");
  const storage = join(root, "storage");
  const modelBytes = options.modelBytes ?? MODEL_BYTES;
  const worker = join(resources, "native/speech/worker");
  const runtime = join(resources, "native/speech/runtime/node_modules");
  await mkdir(worker, { recursive: true });
  await writeFile(join(worker, "worker.mjs"), "export {};\n");
  await writeFile(join(worker, "manager.mjs"), "export {};\n");
  const nativeDir = join(runtime, "@transcribe-cpp/win32-x64-cpu-vulkan");
  await mkdir(join(nativeDir), { recursive: true });
  await mkdir(join(runtime, "transcribe-cpp/dist"), { recursive: true });
  await writeFile(join(runtime, "transcribe-cpp/dist/index.js"), "export {};\n");
  await writeFile(join(runtime, "transcribe-cpp/package.json"), JSON.stringify({ name: "transcribe-cpp", version: "0.6.0" }));
  await writeFile(join(runtime, "@transcribe-cpp/win32-x64-cpu-vulkan/package.json"), JSON.stringify({ name: "@transcribe-cpp/win32-x64-cpu-vulkan", version: "0.6.0" }));
  await mkdir(join(runtime, "koffi"), { recursive: true });
  await mkdir(join(runtime, "@koromix/koffi-win32-x64"), { recursive: true });
  await writeFile(join(runtime, "koffi/package.json"), JSON.stringify({ name: "koffi", version: "3.5.0" }));
  await writeFile(join(runtime, "@koromix/koffi-win32-x64/package.json"), JSON.stringify({ name: "@koromix/koffi-win32-x64", version: "3.5.0" }));
  await mkdir(join(runtime, "@koromix/koffi-win32-x64/win32_x64"), { recursive: true });
  const contract = Buffer.from(JSON.stringify({ schema: 1, runtime: "cpu-vulkan" }));
  const koffi = Buffer.from("synthetic-koffi-node-addon-payload");
  await writeFile(join(nativeDir, "contract.json"), contract);
  await writeFile(join(runtime, "@koromix/koffi-win32-x64/win32_x64/koffi.node"), koffi);
  const revision = "e964315c3683c5c767418452ccce0819f455ac11";
  const filename = "cohere-transcribe-2.0-nano-Q5_K_M.gguf";
  const manifest: ModelManifest = {
    manifestVersion: 1,
    runtime: {
      id: "transcribe-cpp-0.6.0-win32-x64-cpu-vulkan",
      version: "transcribe-cpp-0.6.0",
      engine: "cohere_v2",
      os: "win32",
      arch: "x64",
      license: "MIT",
      upstream: {
        repository: "https://github.com/handy-computer/transcribe.cpp",
        tag: "v0.6.0",
        commit: "fcdf11ce393741db1bf7a84c9d3b6d74c6684866",
        releasedAt: "2026-12-07T14:45:01Z",
        releaseAsset: "transcribe-native-0.6.0-windows-x86_64-cpu-vulkan.tar.gz",
        releaseAssetBytes: 18044508,
        releaseAssetSha256: "d30604227513b5b6545544940806379b5d4e2349efd47265d4db6611cdab453f"
      },
      npm: [
        { name: "transcribe-cpp", version: "0.6.0", integrity: "sha512-AAAA" },
        { name: "@transcribe-cpp/win32-x64-cpu-vulkan", version: "0.6.0", integrity: "sha512-AAAA" },
        { name: "koffi", version: "3.5.0", integrity: "sha512-AAAA" }
      ],
      files: [{ name: "contract.json", bytes: contract.byteLength, sha256: sha256(contract) }],
      ffi: [{ name: "koffi.node", bytes: koffi.byteLength, sha256: sha256(koffi), owner: "@koromix/koffi-win32-x64" }]
    },
    components: [
      {
        id: MANAGED_MODEL_COMPONENT_ID,
        type: "asr-model",
        engine: "cohere_v2",
        quantization: "Q5_K_M",
        version: "2.0.0-q5_k_m-rev1",
        os: "win32",
        arch: "x64",
        minRamMb: 4096,
        requiresAvx2: true,
        revision,
        sourceRepository: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf",
        sourceFilename: filename,
        sources: [`https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/${revision}/${filename}`],
        expectedBytes: modelBytes.byteLength,
        sha256: sha256(modelBytes),
        license: "Apache-2.0",
        convertedFrom: "CohereLabs/cohere-transcribe-2.0-nano",
        requiredRuntimeVersion: "transcribe-cpp-0.6.0",
        installRelativePath: `models/cohere-transcribe-2-nano/${filename}`,
        bundledRelativePath: `bundled-models/cohere-transcribe-2-nano/${filename}`
      }
    ]
  };
  options.manifestPatch?.(manifest);
  return { root, resources, storage, manifest, modelBytes };
}

export function managerFor(fixture: Fixture, overrides: Partial<ConstructorParameters<typeof ModelManager>[0]> = {}) {
  const state = { beforeMutationCalls: 0, afterMutationCalls: 0, freeSpace: 10 * 1024 * 1024 };
  const manager = new ModelManager({
    packaged: true,
    platform: "win32",
    arch: "x64",
    resourcesRoot: fixture.resources,
    storageRoot: fixture.storage,
    manifest: fixture.manifest,
    fetchImpl: async () => { throw new Error("unexpected_network"); },
    freeSpace: async () => state.freeSpace,
    retryBaseDelayMs: 0,
    hooks: {
      beforeMutation: async () => { state.beforeMutationCalls += 1; },
      afterMutation: () => { state.afterMutationCalls += 1; }
    },
    ...overrides
  });
  return { manager, state };
}

export function responseFor(body: Uint8Array, init: ResponseInit & { status?: number } = {}) {
  return new Response(body as unknown as BodyInit, init);
}

export function okFetch(fixture: Fixture, onCall?: () => void): FetchLike {
  const expected = fixture.modelBytes.byteLength;
  return async () => {
    onCall?.();
    return responseFor(fixture.modelBytes, {
      status: 200,
      headers: { "content-length": String(expected), "content-encoding": "identity" }
    });
  };
}
