import { describe, test, expect, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile, symlink, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  ModelManager,
  ModelManagerError,
  ModelManagerError as _ModelManagerError,
  resolveModelStorageRoot,
  listModelCacheFiles,
  MODEL_COMPONENT_ID,
  type FetchLike
} from "../../apps/desktop/src/main/model-manager";
import { LocalSpeechWorker, releaseSpeechWorkerForMutation } from "../../apps/desktop/src/main/local-speech-worker";
import {
  validateModelManifest,
  isSafeRelativeInstallPath,
  deepFreezeModelManifest,
  MANAGED_MODEL_COMPONENT_ID,
  type ModelManifest
} from "../../packages/contracts/src/models";
import { writeModelManifest, buildModelManifestObject } from "../../scripts/generate-model-manifest.mjs";

const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => {});
});

async function tempDir(): Promise<string> {
  await mkdir(resolve(".test-artifacts"), { recursive: true });
  const dir = await mkdtemp(resolve(".test-artifacts", "mm-"));
  tempDirs.push(dir);
  return dir;
}

const MODEL_BYTES = Buffer.from("phase-11-5 synthetic pinned model payload ".repeat(200), "utf8");

type Fixture = {
  root: string;
  resources: string;
  storage: string;
  manifest: ModelManifest;
  modelBytes: Buffer;
};

async function buildFixture(options: { modelBytes?: Buffer; manifestPatch?: (manifest: ModelManifest) => void } = {}): Promise<Fixture> {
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

function managerFor(fixture: Fixture, overrides: Partial<ConstructorParameters<typeof ModelManager>[0]> = {}) {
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

function responseFor(body: Uint8Array, init: ResponseInit & { status?: number } = {}) {
  return new Response(body as unknown as BodyInit, init);
}

describe("WP 11.5 model manifest and contracts", () => {
  test("embedded manifest is generated deterministically from the pinned source", async () => {
    await expect(writeModelManifest({ check: true })).resolves.toBeUndefined();
    const generated = validateModelManifest(buildModelManifestObject());
    expect(generated.components[0]!.id).toBe(MANAGED_MODEL_COMPONENT_ID);
    expect(generated.components[0]!.quantization).toBe("Q5_K_M");
    expect(generated.runtime.files.length).toBeGreaterThan(10);
    expect(generated.runtime.ffi[0]).toMatchObject({ name: "koffi.node", owner: "@koromix/koffi-win32-x64" });
    expect(deepFreezeModelManifest(generated).components[0]!.sources[0]).toContain("huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/");
  });

  test("manifest validation rejects unsafe paths, traversal, reserved names, duplicates and malformed provenance", () => {
    const base = buildModelManifestObject();
    expect(() => validateModelManifest({ ...base, manifestVersion: 2 })).toThrow(/invalid_model_manifest/);
    const withPath = (path: string) => {
      const copy = structuredClone(base) as any;
      copy.components[0].installRelativePath = path;
      return copy;
    };
    for (const bad of [
      "../escape.gguf",
      "models/../../escape.gguf",
      "/absolute/models/model.gguf",
      "C:/models/model.gguf",
      "\\\\server\\share\\model.gguf",
      "models/file.gguf:ads",
      "models/CON.gguf",
      "models/con/model.gguf",
      "models/model.txt",
      "models/trailing./model.gguf",
      "models//model.gguf",
      "models/model.gguf/"
    ]) expect(() => validateModelManifest(withPath(bad))).toThrow(/invalid_model_manifest/);
    expect(isSafeRelativeInstallPath("models/cohere/model.gguf", ".gguf")).toBe(true);
    expect(isSafeRelativeInstallPath("models\\model.gguf", ".gguf")).toBe(false);
    expect(isSafeRelativeInstallPath("models/\uD800.gguf", ".gguf")).toBe(false);
    const duplicate = structuredClone(base) as any;
    duplicate.components.push({ ...duplicate.components[0] });
    expect(() => validateModelManifest(duplicate)).toThrow(/invalid_model_manifest/);
    const badSource = structuredClone(base) as any;
    badSource.components[0].sources = ["http://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q5_K_M.gguf"];
    expect(() => validateModelManifest(badSource)).toThrow(/invalid_model_manifest/);
    const badRevision = structuredClone(base) as any;
    badRevision.components[0].revision = "main";
    expect(() => validateModelManifest(badRevision)).toThrow(/invalid_model_manifest/);
    const badHash = structuredClone(base) as any;
    badHash.components[0].sha256 = "abc";
    expect(() => validateModelManifest(badHash)).toThrow(/invalid_model_manifest/);
  });

  test("storage root uses LocalAppData\\(Latham), test-only isolated root, and rejects missing/roaming", () => {
    expect(resolveModelStorageRoot({ platform: "win32", arch: "x64", argv: ["node"], env: { LOCALAPPDATA: "C:\\Local" } }))
      .toBe(resolve("C:\\Local", "Latham"));
    expect(() => resolveModelStorageRoot({ platform: "win32", arch: "x64", argv: ["node"], env: { APPDATA: "C:\\Roaming" } })).toThrow(/model_storage_unavailable/);
    expect(() => resolveModelStorageRoot({ platform: "linux", arch: "x64", argv: [], env: { LOCALAPPDATA: "C:\\Local" } })).toThrow(/model_unsupported_platform/);
    const testRoot = resolveModelStorageRoot({ platform: "win32", arch: "x64", argv: ["electron", "--latham-test"], env: { LATHAM_TEST_DATA_DIR: "C:\\Temp\\latham-test", LOCALAPPDATA: "C:\\Local" } });
    expect(testRoot).toBe(resolve("C:\\Temp\\latham-test", "local-app-data", "Latham"));
    expect(resolveModelStorageRoot({ platform: "win32", arch: "x64", argv: ["electron"], env: { LATHAM_TEST_DATA_DIR: "C:\\Temp\\latham-test", LOCALAPPDATA: "C:\\Local" } })).toBe(resolve("C:\\Local", "Latham"));
  });
});

describe("WP 11.5 ModelManager download, verification, lifecycle and safety", () => {
  test("status is read-only, offline bundled detection works, corrupt bundled does not auto-download", async () => {
    const fixture = await buildFixture();
    const bundled = join(fixture.resources, "bundled-models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf");
    await mkdir(join(bundled, ".."), { recursive: true });
    await writeFile(bundled, fixture.modelBytes);
    let fetchCalls = 0;
    const { manager } = managerFor(fixture, { fetchImpl: async () => { fetchCalls += 1; throw new Error("no network"); } });
    const status = await manager.status();
    expect(status).toMatchObject({ id: MANAGED_MODEL_COMPONENT_ID, state: "bundled", source: "bundled", expectedBytes: fixture.modelBytes.byteLength });
    expect(fetchCalls).toBe(0);
    const paths = await manager.resolveSpeechPaths();
    expect(paths.source).toBe("bundled");
    expect(paths.modelPath).toBe(bundled);
    await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_bundled_not_removable" });
    expect(existsSync(bundled)).toBe(true);

    // Corrupt bundled file is reported as corrupt and never auto-downloaded.
    await writeFile(bundled, Buffer.alloc(fixture.modelBytes.byteLength, 0));
    const corruptStatus = await manager.status();
    expect(corruptStatus).toMatchObject({ state: "corrupt", source: "bundled", error: "model_bundled_corrupt" });
    await expect(manager.resolveSpeechPaths()).rejects.toMatchObject({ code: "model_bundled_corrupt" });
    expect(fetchCalls).toBe(0);
  });

  test("unknown/unsupported component and platform fail before filesystem or network work", async () => {
    const fixture = await buildFixture();
    let fetchCalls = 0;
    const { manager, state } = managerFor(fixture, { fetchImpl: async () => { fetchCalls += 1; throw new Error("network"); } });
    await expect(manager.install("unknown-component")).rejects.toMatchObject({ code: "model_component_unknown" });
    await expect(manager.install({})).rejects.toMatchObject({ code: "model_component_unknown" });
    expect(state.beforeMutationCalls).toBe(0);
    expect(fetchCalls).toBe(0);
    const unsupported = managerFor(fixture, { platform: "linux", arch: "arm64" });
    const status = await unsupported.manager.status();
    expect(status).toMatchObject({ state: "unsupported", error: "model_unsupported_platform" });
    await expect(unsupported.manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_unsupported_platform" });
  });

  test("installs via validated redirect and Range resume, verifies SHA-256 and commits atomically", async () => {
    const fixture = await buildFixture();
    const chunked = fixture.modelBytes.subarray(0, 1000);
    const requests: Array<{ url: string; headers: Record<string, string>; redirect: string | undefined }> = [];
    let calls = 0;
    const fetchImpl: FetchLike = async (input, init) => {
      const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      requests.push({ url: input, headers, redirect: init?.redirect });
      calls += 1;
      if (calls === 1) {
        expect(input).toBe(fixture.manifest.components[0]!.sources[0]);
        expect(init?.redirect).toBe("manual");
        return new Response(null, { status: 302, headers: { location: "https://cdn-lfs.huggingface.co/model-signed?token=secret" } });
      }
      if (calls === 2) {
        expect(input).toBe("https://cdn-lfs.huggingface.co/model-signed?token=secret");
        expect(headers["accept-encoding"]).toBe("identity");
        expect(headers.range).toBeUndefined();
        return responseFor(chunked, { status: 200, headers: { "content-length": String(chunked.byteLength), "content-encoding": "identity" } });
      }
      expect(headers.range).toBe(`bytes=${chunked.byteLength}-`);
      expect(headers["accept-encoding"]).toBe("identity");
      const rest = fixture.modelBytes.subarray(chunked.byteLength);
      const end = fixture.modelBytes.byteLength - 1;
      return responseFor(rest, {
        status: 206,
        headers: {
          "content-range": `bytes ${chunked.byteLength}-${end}/${fixture.modelBytes.byteLength}`,
          "content-length": String(rest.byteLength),
          "content-encoding": "identity"
        }
      });
    };
    const { manager, state } = managerFor(fixture, { fetchImpl });
    const result = await manager.install(MANAGED_MODEL_COMPONENT_ID);
    expect(result).toMatchObject({ state: "installed", source: "downloaded", expectedBytes: fixture.modelBytes.byteLength });
    expect(state.beforeMutationCalls).toBe(1);
    expect(state.afterMutationCalls).toBe(1);
    const installed = join(fixture.storage, "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf");
    expect(await readFile(installed)).toEqual(fixture.modelBytes);
    expect(existsSync(join(fixture.storage, "downloads/cohere-transcribe-2-nano-q5_k_m.part"))).toBe(false);
    expect(existsSync(join(fixture.storage, "downloads/cohere-transcribe-2-nano-q5_k_m.part.json"))).toBe(false);
    expect(requests.every(request => !Object.keys(request.headers).some(name => /cookie|authorization/.test(name)))).toBe(true);
    // Idempotent install does not contact the network again.
    const callsBefore = calls;
    expect(await manager.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    expect(calls).toBe(callsBefore);
  });

  test("rejects disallowed redirects, credentials, non-HTTPS, unexpected ports and loops without following them", async () => {
    for (const location of [
      "http://cdn-lfs.huggingface.co/file",
      "https://evil.example/file",
      "https://user:pass@cdn-lfs.huggingface.co/file",
      "https://cdn-lfs.huggingface.co:8443/file"
    ]) {
      const fixture = await buildFixture();
      let calls = 0;
      const { manager } = managerFor(fixture, {
        fetchImpl: async () => {
          calls += 1;
          return new Response(null, { status: 302, headers: { location } });
        }
      });
      await expect(manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_download_failed" });
      expect(calls).toBe(1);
    }
    const fixture = await buildFixture();
    let calls = 0;
    const { manager } = managerFor(fixture, {
      fetchImpl: async () => {
        calls += 1;
        return new Response(null, { status: 302, headers: { location: "https://us.aws.cdn.hf.co/loop" } });
      }
    });
    // Different allowed host cannot loop back to the initial HF URL because
    // redirect validation only allows the CDN hosts; a direct self-loop is
    // rejected on the second hop.
    const loopManager = managerFor(fixture, {
      fetchImpl: async () => {
        calls += 1;
        return new Response(null, { status: 302, headers: { location: calls === 1 ? "https://us.aws.cdn.hf.co/a" : "https://us.aws.cdn.hf.co/a" } });
      }
    });
    await expect(loopManager.manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_download_failed" });
    expect(calls).toBeLessThanOrEqual(3);
    void manager;
  });

  test("checksum mismatch and oversized response delete the partial and never install", async () => {
    for (const mode of ["checksum", "oversized"] as const) {
      const fixture = await buildFixture();
      const body = mode === "checksum"
        ? Buffer.alloc(fixture.modelBytes.byteLength, 7)
        : Buffer.concat([fixture.modelBytes, Buffer.from("extra")]);
      const { manager } = managerFor(fixture, {
        maxAttempts: 1,
        fetchImpl: async () => responseFor(body, { status: 200, headers: { "content-length": String(body.byteLength) } })
      });
      await expect(manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({
        code: mode === "checksum" ? "model_checksum_mismatch" : "model_size_mismatch"
      });
      const installed = join(fixture.storage, "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf");
      expect(existsSync(installed)).toBe(false);
      expect(existsSync(join(fixture.storage, "downloads/cohere-transcribe-2-nano-q5_k_m.part"))).toBe(false);
      expect((await manager.status()).state).toBe("missing");
    }
  });

  test("cancellation before commit preserves the valid partial and late result cannot publish installed", async () => {
    const fixture = await buildFixture();
    let releaseFetch!: () => void;
    const gate = new Promise<void>(resolveGate => { releaseFetch = resolveGate; });
    let started!: () => void;
    const fetchStarted = new Promise<void>(resolveStarted => { started = resolveStarted; });
    const { manager } = managerFor(fixture, {
      fetchImpl: async (_input, _init) => {
        started();
        await gate;
        const body = fixture.modelBytes;
        const stream = new Response(body as unknown as BodyInit, { status: 200, headers: { "content-length": String(body.byteLength) } });
        return stream;
      }
    });
    const pending = manager.install(MANAGED_MODEL_COMPONENT_ID);
    await fetchStarted;
    await manager.cancel();
    releaseFetch();
    await expect(pending).rejects.toMatchObject({ code: "model_cancelled" });
    const installed = join(fixture.storage, "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf");
    expect(existsSync(installed)).toBe(false);

    // Cancellation fenced immediately before commit must not publish installed.
    const fixture2 = await buildFixture();
    let cancelled = false;
    const { manager: manager2 } = managerFor(fixture2, {
      fetchImpl: async () => responseFor(fixture2.modelBytes, { status: 200, headers: { "content-length": String(fixture2.modelBytes.byteLength) } }),
      beforeCommitForTesting: async () => { if (!cancelled) { cancelled = true; await manager2.cancel(); } }
    });
    await expect(manager2.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_cancelled" });
    expect(existsSync(join(fixture2.storage, "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf"))).toBe(false);
    expect(existsSync(join(fixture2.storage, "downloads/cohere-transcribe-2-nano-q5_k_m.part"))).toBe(true);
    // The complete valid partial survives and a resume install succeeds without network.
    let networkCalls = 0;
    const { manager: manager3 } = managerFor(fixture2, {
      fetchImpl: async () => { networkCalls += 1; throw new Error("should_not_fetch"); }
    });
    expect(await manager3.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    expect(networkCalls).toBe(0);
  });

  test("disk preflight fails before download without marking unsupported; worker hook failure aborts mutation", async () => {
    const fixture = await buildFixture();
    let fetchCalls = 0;
    const { manager, state } = managerFor(fixture, {
      fetchImpl: async () => { fetchCalls += 1; throw new Error("network"); }
    });
    state.freeSpace = 0;
    await expect(manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_disk_space_insufficient" });
    expect(fetchCalls).toBe(0);
    expect((await manager.status()).state).not.toBe("unsupported");
    state.freeSpace = 10 * 1024 * 1024;
    const failing = managerFor(fixture, {
      hooks: { beforeMutation: async () => { throw new ModelManagerError("model_worker_unconfirmed"); } }
    });
    await expect(failing.manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(fetchCalls).toBe(0);
  });

  test("serializes mutations with a stable busy error and remove preserves unrelated files and bundled data", async () => {
    const fixture = await buildFixture();
    let release!: () => void;
    const gate = new Promise<void>(resolveGate => { release = resolveGate; });
    let started!: () => void;
    const fetchStarted = new Promise<void>(resolveStarted => { started = resolveStarted; });
    const { manager } = managerFor(fixture, {
      fetchImpl: async () => {
        started();
        await gate;
        return responseFor(fixture.modelBytes, { status: 200, headers: { "content-length": String(fixture.modelBytes.byteLength) } });
      }
    });
    const pending = manager.install(MANAGED_MODEL_COMPONENT_ID);
    await fetchStarted;
    await expect(manager.repair(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_busy" });
    await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_busy" });
    release();
    await pending;
    const unrelated = join(fixture.storage, "models/unrelated.txt");
    await writeFile(unrelated, "keep me");
    const removed = await manager.remove(MANAGED_MODEL_COMPONENT_ID);
    expect(removed.state).toBe("missing");
    expect(existsSync(unrelated)).toBe(true);
    expect(existsSync(join(fixture.storage, "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf"))).toBe(false);
    await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_missing" });
  });

  test("runtime file tampering fails verification with a stable integrity error", async () => {
    const fixture = await buildFixture();
    const { manager } = managerFor(fixture);
    const runtimeFile = join(fixture.resources, "native/speech/runtime/node_modules/@transcribe-cpp/win32-x64-cpu-vulkan/contract.json");
    await writeFile(runtimeFile, "tampered");
    await expect(manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_runtime_integrity_failed" });
  });

  test("verification cache reuses verified identity, invalidates on change and rejects a junction cache", async () => {
    const fixture = await buildFixture();
    const component = fixture.manifest.components[0]!;
    const expected = component.expectedBytes;
    const fetchOnce = managerFor(fixture, {
      fetchImpl: async () => responseFor(fixture.modelBytes, { status: 200, headers: { "content-length": String(expected) } })
    });
    await fetchOnce.manager.install(MANAGED_MODEL_COMPONENT_ID);
    expect(listModelCacheFiles(fixture.storage)).toContain("model-verification.json");
    const installed = join(fixture.storage, component.installRelativePath);

    // A fresh manager trusts the persisted identity cache for an unchanged file.
    const fresh = managerFor(fixture);
    expect(await fresh.manager.status()).toMatchObject({ state: "installed", source: "downloaded" });

    // Same-size content replacement changes identity and is rehashed as corrupt.
    const bad = Buffer.alloc(expected, 3);
    await writeFile(installed, bad);
    expect(await fresh.manager.status()).toMatchObject({ state: "corrupt", source: "downloaded", error: "model_corrupt" });

    // Restore the real bytes, then replace the cache directory with a junction
    // to a forged cache claiming the tampered file is valid. Containment must
    // reject the cache without trusting or modifying it.
    await writeFile(installed, fixture.modelBytes);
    expect(await fresh.manager.status()).toMatchObject({ state: "installed" });
    const cacheDir = join(fixture.storage, "cache");
    const outside = join(fixture.root, "forged-cache");
    await rm(cacheDir, { recursive: true, force: true });
    await mkdir(outside, { recursive: true });
    await writeFile(installed, bad);
    const badInfo = await stat(installed);
    const key = `downloaded:${MANAGED_MODEL_COMPONENT_ID}:${resolve(installed).toLowerCase()}`;
    const forged = JSON.stringify({
      version: 1,
      entries: { [key]: { size: badInfo.size, mtimeMs: badInfo.mtimeMs, ctimeMs: badInfo.ctimeMs, sha256: component.sha256 } }
    });
    const forgedPath = join(outside, "model-verification.json");
    await writeFile(forgedPath, forged);
    await symlink(outside, cacheDir, "junction");
    const junctionManager = managerFor(fixture).manager;
    expect(await junctionManager.status()).toMatchObject({ state: "corrupt", source: "downloaded", error: "model_corrupt" });
    expect(await readFile(forgedPath, "utf8")).toBe(forged);
  });

  test("download resets safely on 416 and inconsistent 206 ranges, then resumes from zero", async () => {
    const prefix = MODEL_BYTES.subarray(0, 512);
    const expected = MODEL_BYTES.byteLength;

    const fixture416 = await buildFixture();
    await writeValidPartial(fixture416, prefix);
    const ranges416: Array<string | undefined> = [];
    let calls416 = 0;
    const manager416 = managerFor(fixture416, {
      fetchImpl: async (_input, init) => {
        const headers = (init?.headers as Record<string, string>) ?? {};
        ranges416.push(headers.Range);
        calls416 += 1;
        if (calls416 === 1) return new Response(null, { status: 416, headers: { "content-range": `bytes */${expected}` } });
        return responseFor(fixture416.modelBytes, { status: 200, headers: { "content-length": String(expected), "content-encoding": "identity" } });
      }
    }).manager;
    expect(await manager416.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed", source: "downloaded" });
    expect(ranges416).toEqual([`bytes=${prefix.byteLength}-`, undefined]);
    expect(calls416).toBe(2);

    const fixture206 = await buildFixture();
    await writeValidPartial(fixture206, prefix);
    const ranges206: Array<string | undefined> = [];
    let calls206 = 0;
    const manager206 = managerFor(fixture206, {
      fetchImpl: async (_input, init) => {
        const headers = (init?.headers as Record<string, string>) ?? {};
        ranges206.push(headers.Range);
        calls206 += 1;
        if (calls206 === 1) {
          const rest = fixture206.modelBytes.subarray(prefix.byteLength);
          return responseFor(rest, {
            status: 206,
            headers: {
              // Wrong start: server claims to start at 0 while we asked for 512.
              "content-range": `bytes 0-${rest.byteLength - 1}/${expected}`,
              "content-length": String(rest.byteLength),
              "content-encoding": "identity"
            }
          });
        }
        return responseFor(fixture206.modelBytes, { status: 200, headers: { "content-length": String(expected), "content-encoding": "identity" } });
      }
    }).manager;
    expect(await manager206.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed", source: "downloaded" });
    expect(ranges206).toEqual([`bytes=${prefix.byteLength}-`, undefined]);
    expect(calls206).toBe(2);

    // A 206 whose Content-Length disagrees with Content-Range is rejected and
    // its partial is removed rather than appended.
    const fixtureBadSpan = await buildFixture();
    await writeValidPartial(fixtureBadSpan, prefix);
    let badSpanCalls = 0;
    const managerBadSpan = managerFor(fixtureBadSpan, {
      fetchImpl: async () => {
        badSpanCalls += 1;
        const rest = fixtureBadSpan.modelBytes.subarray(prefix.byteLength);
        return responseFor(rest, {
          status: 206,
          headers: {
            "content-range": `bytes ${prefix.byteLength}-${expected - 1}/${expected}`,
            "content-length": "1",
            "content-encoding": "identity"
          }
        });
      }
    }).manager;
    await expect(managerBadSpan.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_download_failed" });
    expect(badSpanCalls).toBe(1);
    const badSpanPart = join(fixtureBadSpan.storage, "downloads", `${MANAGED_MODEL_COMPONENT_ID}.part`);
    expect(existsSync(badSpanPart)).toBe(false);
  });

  test("short 200 responses preserve a resumable partial and the next install uses Range", async () => {
    const fixture = await buildFixture();
    const expected = fixture.modelBytes.byteLength;
    const prefix = fixture.modelBytes.subarray(0, 700);
    let firstCalls = 0;
    const first = managerFor(fixture, {
      maxAttempts: 1,
      fetchImpl: async () => {
        firstCalls += 1;
        return responseFor(prefix, { status: 200, headers: { "content-length": String(expected), "content-encoding": "identity" } });
      }
    });
    await expect(first.manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_network_error" });
    expect(firstCalls).toBe(1);
    const part = join(fixture.storage, "downloads", `${MANAGED_MODEL_COMPONENT_ID}.part`);
    const meta = `${part}.json`;
    expect(await readFile(part)).toEqual(prefix);
    expect(existsSync(meta)).toBe(true);
    expect(await first.manager.status()).toMatchObject({ state: "missing", progress: { receivedBytes: prefix.byteLength, totalBytes: expected } });

    const ranges: Array<string | undefined> = [];
    let secondCalls = 0;
    const second = managerFor(fixture, {
      fetchImpl: async (_input, init) => {
        const headers = (init?.headers as Record<string, string>) ?? {};
        ranges.push(headers.Range);
        secondCalls += 1;
        const rest = fixture.modelBytes.subarray(prefix.byteLength);
        return responseFor(rest, {
          status: 206,
          headers: {
            "content-range": `bytes ${prefix.byteLength}-${expected - 1}/${expected}`,
            "content-length": String(rest.byteLength),
            "content-encoding": "identity"
          }
        });
      }
    }).manager;
    expect(await second.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed", source: "downloaded" });
    expect(ranges).toEqual([`bytes=${prefix.byteLength}-`]);
    expect(secondCalls).toBe(1);
  });

  test("download edge cases: retries transient network failures and rejects timeout, encoding and declared oversize", async () => {
    // Transient network error retries and succeeds.
    const retryFixture = await buildFixture();
    let retryCalls = 0;
    const retryManager = managerFor(retryFixture, {
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      fetchImpl: async () => {
        retryCalls += 1;
        if (retryCalls === 1) throw new Error("synthetic network failure");
        return responseFor(retryFixture.modelBytes, {
          status: 200,
          headers: { "content-length": String(retryFixture.modelBytes.byteLength), "content-encoding": "identity" }
        });
      }
    }).manager;
    expect(await retryManager.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    expect(retryCalls).toBe(2);

    // Non-identity Content-Encoding is rejected without consuming the body.
    const encodingFixture = await buildFixture();
    let encodingCalls = 0;
    const encodingManager = managerFor(encodingFixture, {
      maxAttempts: 3,
      retryBaseDelayMs: 0,
      fetchImpl: async () => {
        encodingCalls += 1;
        return responseFor(encodingFixture.modelBytes, {
          status: 200,
          headers: { "content-length": String(encodingFixture.modelBytes.byteLength), "content-encoding": "gzip" }
        });
      }
    }).manager;
    await expect(encodingManager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_download_failed" });
    expect(encodingCalls).toBe(1);

    // Declared Content-Length larger than expected is rejected before streaming.
    const lengthFixture = await buildFixture();
    const expected = lengthFixture.modelBytes.byteLength;
    const lengthManager = managerFor(lengthFixture, {
      fetchImpl: async () => responseFor(lengthFixture.modelBytes, {
        status: 200,
        headers: { "content-length": String(expected + 1), "content-encoding": "identity" }
      })
    }).manager;
    await expect(lengthManager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_size_mismatch" });

    // Idle timeout bounds an unresponsive fetch and maps to a stable timeout id.
    const timeoutFixture = await buildFixture();
    let timeoutCalls = 0;
    const timeoutManager = managerFor(timeoutFixture, {
      idleTimeoutMs: 25,
      maxAttempts: 1,
      fetchImpl: async (_input, init) => {
        timeoutCalls += 1;
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
        });
      }
    }).manager;
    await expect(timeoutManager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_download_timeout" });
    expect(timeoutCalls).toBe(1);
  });

  test("lock rejects fresh live, malformed and oversized files without deleting them; stale/reused ownership recovers", async () => {
    const fixture = await buildFixture();
    const downloads = join(fixture.storage, "downloads");
    const lockPath = join(downloads, "install.lock");
    await mkdir(downloads, { recursive: true });
    let fetchCalls = 0;
    const { manager } = managerFor(fixture, {
      lockStaleMs: 1_000,
      fetchImpl: async () => {
        fetchCalls += 1;
        return responseFor(fixture.modelBytes, { status: 200, headers: { "content-length": String(fixture.modelBytes.byteLength) } });
      }
    });
    const now = Date.now();
    const live = encodeLockRecord({ pid: process.ppid, createdAt: now, heartbeatAt: now });
    await writeFile(lockPath, live);
    await expect(manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_busy" });
    expect(await readFile(lockPath, "utf8")).toBe(live);
    expect(fetchCalls).toBe(0);

    const malformed = "{broken";
    await writeFile(lockPath, malformed);
    await expect(manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_busy" });
    expect(await readFile(lockPath, "utf8")).toBe(malformed);

    const oversized = "x".repeat(2048);
    await writeFile(lockPath, oversized);
    await expect(manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_busy" });
    expect(await readFile(lockPath, "utf8")).toBe(oversized);

    // Old lock claiming this PID but a different process start time is PID
    // reuse, so the stale lock is recovered and the install proceeds.
    const old = now - 60_000;
    const reused = encodeLockRecord({ pid: process.pid, processStartedAt: 0, createdAt: old, heartbeatAt: old });
    await writeFile(lockPath, reused);
    expect(await manager.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    expect(fetchCalls).toBe(1);
    expect(existsSync(lockPath)).toBe(false);

    // A stale malformed lock is quarantined and recovered only after the
    // conservative stale age, then deleted without touching another lock.
    const staleFixture = await buildFixture();
    const staleDownloads = join(staleFixture.storage, "downloads");
    const staleLock = join(staleDownloads, "install.lock");
    await mkdir(staleDownloads, { recursive: true });
    await writeFile(staleLock, "{stale");
    const oldDate = new Date(Date.now() - 60_000);
    await utimes(staleLock, oldDate, oldDate);
    let staleFetchCalls = 0;
    const staleManager = managerFor(staleFixture, {
      lockStaleMs: 1_000,
      fetchImpl: async () => {
        staleFetchCalls += 1;
        return responseFor(staleFixture.modelBytes, { status: 200, headers: { "content-length": String(staleFixture.modelBytes.byteLength) } });
      }
    }).manager;
    expect(await staleManager.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    expect(staleFetchCalls).toBe(1);
    expect(existsSync(staleLock)).toBe(false);
    expect((await readdir(staleDownloads)).some(name => name.includes(".stale.") || name.includes(".malformed."))).toBe(false);
  });

  test("runtime package version and integrity mismatches fail with stable errors before network", async () => {
    for (const mode of ["version", "integrity"] as const) {
      const fixture = await buildFixture();
      const packagePath = join(fixture.resources, "native/speech/runtime/node_modules/transcribe-cpp/package.json");
      const pkg = JSON.parse(await readFile(packagePath, "utf8")) as Record<string, unknown>;
      if (mode === "version") pkg.version = "0.5.0";
      else pkg.integrity = "sha512-OTHER";
      await writeFile(packagePath, JSON.stringify(pkg));
      let fetchCalls = 0;
      const { manager } = managerFor(fixture, {
        fetchImpl: async () => { fetchCalls += 1; throw new Error("no network"); }
      });
      await expect(manager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({
        code: mode === "version" ? "model_runtime_incompatible" : "model_runtime_integrity_failed"
      });
      expect(fetchCalls).toBe(0);
    }
  });

  test("cancelling removal before its first deletion preserves the installed model", async () => {
    const fixture = await buildFixture();
    const expected = fixture.modelBytes.byteLength;
    const installer = managerFor(fixture, {
      fetchImpl: async () => responseFor(fixture.modelBytes, { status: 200, headers: { "content-length": String(expected) } })
    }).manager;
    await installer.install(MANAGED_MODEL_COMPONENT_ID);
    const installed = join(fixture.storage, fixture.manifest.components[0]!.installRelativePath);
    let manager!: ModelManager;
    const configured = managerFor(fixture, {
      hooks: { beforeMutation: async () => { await manager.cancel(); } }
    });
    manager = configured.manager;
    await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_cancelled" });
    expect(existsSync(installed)).toBe(true);
    expect(await manager.status()).toMatchObject({ state: "installed", source: "downloaded" });
  });

  test("corrupt downloaded artifact never overrides a verified bundled model or triggers download", async () => {
    const fixture = await buildFixture();
    const component = fixture.manifest.components[0]!;
    const bundled = join(fixture.resources, component.bundledRelativePath);
    await mkdir(join(bundled, ".."), { recursive: true });
    await writeFile(bundled, fixture.modelBytes);
    const installed = join(fixture.storage, component.installRelativePath);
    await mkdir(join(installed, ".."), { recursive: true });
    await writeFile(installed, Buffer.alloc(fixture.modelBytes.byteLength, 9));
    let fetchCalls = 0;
    const { manager } = managerFor(fixture, {
      fetchImpl: async () => { fetchCalls += 1; throw new Error("no network"); }
    });
    expect(await manager.status()).toMatchObject({ state: "bundled", source: "bundled" });
    expect((await manager.resolveSpeechPaths()).modelPath).toBe(bundled);
    expect(fetchCalls).toBe(0);
  });

  test("packaged production never uses dev fallback or dev model paths; unavailable storage is actionable read-only", async () => {
    const fixture = await buildFixture();
    const component = fixture.manifest.components[0]!;
    const devModel = join(fixture.root, ".test-artifacts/local-ai/asr/models", component.sourceFilename);
    await mkdir(join(devModel, ".."), { recursive: true });
    await writeFile(devModel, fixture.modelBytes);
    let fetchCalls = 0;
    const { manager } = managerFor(fixture, {
      packaged: true,
      appRoot: fixture.root,
      allowDevFallback: true,
      fetchImpl: async () => { fetchCalls += 1; throw new Error("no network"); }
    });
    expect(await manager.status()).toMatchObject({ state: "missing" });
    await expect(manager.resolveSpeechPaths()).rejects.toMatchObject({ code: "model_missing" });
    expect(fetchCalls).toBe(0);

    // Status is read-only and must not create the storage tree.
    expect(existsSync(fixture.storage)).toBe(false);
    const unavailable = new ModelManager({
      packaged: true,
      platform: "win32",
      arch: "x64",
      resourcesRoot: fixture.resources,
      manifest: fixture.manifest,
      argv: ["electron"],
      env: { APPDATA: "C:\\Roaming" },
      fetchImpl: async () => { fetchCalls += 1; throw new Error("no network"); }
    });
    expect(await unavailable.status()).toMatchObject({ state: "failed", error: "model_storage_unavailable" });
    await expect(unavailable.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_storage_unavailable" });
    expect(fetchCalls).toBe(0);
  });

  test("rejects junctioned storage roots, downloads/models directories and never mutates through them", async () => {
    const fixture = await buildFixture();
    const realRoot = join(fixture.root, "real-storage");
    const linkedRoot = join(fixture.root, "linked-storage");
    await mkdir(realRoot, { recursive: true });
    await symlink(realRoot, linkedRoot, "junction");
    const rootManager = managerFor(fixture, { storageRoot: linkedRoot }).manager;
    expect(await rootManager.status()).toMatchObject({ state: "failed", error: "model_storage_unavailable" });
    await expect(rootManager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_storage_unavailable" });
    expect(existsSync(join(realRoot, "downloads"))).toBe(false);

    const downloadsFixture = await buildFixture();
    const outsideDownloads = join(downloadsFixture.root, "outside-downloads");
    await mkdir(outsideDownloads, { recursive: true });
    await mkdir(downloadsFixture.storage, { recursive: true });
    await symlink(outsideDownloads, join(downloadsFixture.storage, "downloads"), "junction");
    const downloadsManager = managerFor(downloadsFixture).manager;
    await expect(downloadsManager.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_io_error" });
    expect(await readdir(outsideDownloads)).toEqual([]);

    const modelsFixture = await buildFixture();
    const expected = modelsFixture.modelBytes.byteLength;
    const installer = managerFor(modelsFixture, {
      fetchImpl: async () => responseFor(modelsFixture.modelBytes, { status: 200, headers: { "content-length": String(expected) } })
    }).manager;
    await installer.install(MANAGED_MODEL_COMPONENT_ID);
    const modelsDir = join(modelsFixture.storage, "models");
    const outsideModels = join(modelsFixture.root, "outside-models");
    await rm(modelsDir, { recursive: true, force: true });
    await mkdir(outsideModels, { recursive: true });
    await symlink(outsideModels, modelsDir, "junction");
    expect(await installer.status()).toMatchObject({ state: "missing" });
    await expect(installer.install(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_io_error" });
    expect(await readdir(outsideModels)).toEqual([]);
  });

  test("terminating worker mutation exits the resident worker before deletion and recreates it without restart", async () => {
    const fixture = await buildFixture();
    await installReloadWorker(fixture.resources);
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      idleUnloadMs: 0,
      resolveSessionPaths: () => manager.resolveSpeechPaths()
    });
    let fetchCalls = 0;
    let beforeMutations = 0;
    let afterMutations = 0;
    const expected = fixture.modelBytes.byteLength;
    const created = managerFor(fixture, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return responseFor(fixture.modelBytes, { status: 200, headers: { "content-length": String(expected), "content-encoding": "identity" } });
      },
      hooks: {
        beforeMutation: async () => {
          beforeMutations += 1;
          await releaseSpeechWorkerForMutation(wrapper);
        },
        afterMutation: () => { afterMutations += 1; }
      }
    });
    manager = created.manager;
    const pcm = new Uint8Array(new Int16Array(3200).fill(1000).buffer);
    try {
      await expect(manager.resolveSpeechPaths()).rejects.toMatchObject({ code: "model_missing" });
      expect(await manager.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
      const first = await wrapper.transcribe(pcm);
      expect(first.text).toContain("cohere-transcribe-2.0-nano-Q5_K_M.gguf");
      const pid = wrapper.pid;
      expect(pid).not.toBeNull();
      expect(wrapper.loaded).toBe(true);

      // Model mutation terminates the resident worker and confirms exit before
      // any installed file is removed: the old process is gone at return.
      expect(await manager.remove(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "missing" });
      expect(wrapper.loaded).toBe(false);
      expect(wrapper.state).toBe("stopped");
      expect(wrapper.pid).toBeNull();
      expect(await processAlive(pid!)).toBe(false);
      await expect(manager.resolveSpeechPaths()).rejects.toMatchObject({ code: "model_missing" });
      await expect(wrapper.transcribe(pcm)).rejects.toMatchObject({ message: "model_missing" });

      // Reinstall loads a fresh worker process without restarting Latham.
      expect(await manager.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
      const second = await wrapper.transcribe(pcm);
      expect(second.text).toContain("cohere-transcribe-2.0-nano-Q5_K_M.gguf");
      expect(wrapper.pid).not.toBeNull();
      expect(wrapper.pid).not.toBe(pid);
      expect(wrapper.loads).toBe(2);
      expect(beforeMutations).toBe(3);
      expect(afterMutations).toBe(3);
      expect(fetchCalls).toBe(2);
    } finally {
      await wrapper.dispose().catch(() => {});
    }
  });

  test("wrapper reloads a changed model path cooperatively without respawning the worker process", async () => {
    const fixture = await buildFixture();
    await installReloadWorker(fixture.resources);
    let currentPath = join(fixture.root, "first-model.gguf");
    const wrapper = new LocalSpeechWorker({
      idleUnloadMs: 0,
      resolveSessionPaths: async () => ({
        workerPath: join(fixture.resources, "native/speech/worker/worker.mjs"),
        managerPath: join(fixture.resources, "native/speech/worker/manager.mjs"),
        modulePath: join(fixture.root, "module.mjs"),
        modelPath: currentPath,
        source: "bundled" as const
      })
    });
    const pcm = new Uint8Array(new Int16Array(3200).fill(1000).buffer);
    try {
      expect((await wrapper.transcribe(pcm)).text).toContain("first-model.gguf");
      const pid = wrapper.pid;
      expect(pid).not.toBeNull();
      expect(wrapper.loads).toBe(1);
      currentPath = join(fixture.root, "second-model.gguf");
      await expect(wrapper.warm()).resolves.toMatchObject({ reused: false });
      expect(wrapper.pid).toBe(pid);
      expect(wrapper.loads).toBe(2);
      expect((await wrapper.transcribe(pcm)).text).toContain("second-model.gguf");
      expect(wrapper.pid).toBe(pid);
    } finally {
      await wrapper.dispose().catch(() => {});
    }
  });

  test("releaseSpeechWorkerForMutation fails closed unless cancel, terminate-unload and exit are confirmed", async () => {
    const calls: string[] = [];
    const base = () => ({
      loaded: false,
      cancel: async (reason?: string) => { calls.push(`cancel:${reason}`); return { rejected: 0, killed: false }; },
      unload: async (options?: { terminate?: boolean }) => { calls.push(`unload:${options?.terminate}`); return { terminated: false }; },
      waitForExit: async () => { calls.push("wait"); return { exited: true, ms: 1 }; }
    });
    await expect(releaseSpeechWorkerForMutation(base())).resolves.toBeUndefined();
    expect(calls).toEqual(["cancel:model_mutation", "unload:true", "wait"]);

    calls.length = 0;
    await expect(releaseSpeechWorkerForMutation({ ...base(), loaded: true })).rejects.toThrow("model_worker_unconfirmed");

    calls.length = 0;
    const killed = { ...base(), cancel: async () => { calls.push("cancel"); return { rejected: 1, killed: true }; }, waitForExit: async () => { calls.push("wait"); return { exited: false, ms: 10 }; } };
    await expect(releaseSpeechWorkerForMutation(killed)).rejects.toThrow("model_worker_unconfirmed");
    expect(calls).toEqual(["cancel", "unload:true", "wait"]);

    calls.length = 0;
    const waited = { ...base(), cancel: async () => { calls.push("cancel"); return { rejected: 1, killed: true }; }, waitForExit: async () => { calls.push("wait"); return { exited: true, ms: 5 }; } };
    await expect(releaseSpeechWorkerForMutation(waited)).resolves.toBeUndefined();
    expect(calls).toEqual(["cancel", "unload:true", "wait"]);

    // Missing waitForExit must fail closed even when unload reports no termination.
    const missingWait = { loaded: false, cancel: async () => ({ rejected: 0, killed: false }), unload: async () => ({ terminated: false }) };
    await expect(releaseSpeechWorkerForMutation(missingWait as never)).rejects.toThrow("model_worker_unconfirmed");

    const cancelThrows = { ...base(), cancel: async () => { throw new Error("cancel_failed"); } };
    await expect(releaseSpeechWorkerForMutation(cancelThrows)).rejects.toThrow("model_worker_unconfirmed");
    const unloadThrows = { ...base(), unload: async () => { throw new Error("unload_failed"); } };
    await expect(releaseSpeechWorkerForMutation(unloadThrows)).rejects.toThrow("model_worker_unconfirmed");
    const waitThrows = { ...base(), cancel: async () => ({ rejected: 1, killed: true }), waitForExit: async () => { throw new Error("wait_failed"); } };
    await expect(releaseSpeechWorkerForMutation(waitThrows)).rejects.toThrow("model_worker_unconfirmed");
    const terminatedWaitThrows = { ...base(), unload: async () => ({ terminated: true }), waitForExit: async () => { throw new Error("wait_failed"); } };
    await expect(releaseSpeechWorkerForMutation(terminatedWaitThrows)).rejects.toThrow("model_worker_unconfirmed");
  });
});

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function encodeLockRecord(overrides: Record<string, unknown> = {}): string {
  const now = Date.now();
  const record = {
    version: 1,
    token: "other-token-0001",
    pid: process.ppid,
    createdAt: now,
    heartbeatAt: now,
    processStartedAt: 0,
    componentId: MANAGED_MODEL_COMPONENT_ID,
    kind: "install",
    ...overrides
  };
  return `${JSON.stringify(record)}`.padEnd(1023, " ") + "\n";
}

async function writeValidPartial(fixture: Fixture, bytes: Buffer): Promise<void> {
  const component = fixture.manifest.components[0]!;
  const downloads = join(fixture.storage, "downloads");
  await mkdir(downloads, { recursive: true });
  await writeFile(join(downloads, `${component.id}.part`), bytes);
  await writeFile(join(downloads, `${component.id}.part.json`), JSON.stringify({
    version: 1,
    componentId: component.id,
    revision: component.revision,
    expectedBytes: component.expectedBytes,
    sha256: component.sha256
  }));
}

async function installReloadWorker(resourcesRoot: string): Promise<void> {
  const workerDir = join(resourcesRoot, "native/speech/worker");
  await mkdir(workerDir, { recursive: true });
  const actualDir = resolve("services/local-speech-worker/src");
  await writeFile(join(workerDir, "manager.mjs"), await readFile(join(actualDir, "manager.mjs")));
  await writeFile(join(workerDir, "protocol.mjs"), await readFile(join(actualDir, "protocol.mjs")));
  const source = `
import { createInterface } from "node:readline";
let loadedPath = null;
const send = message => process.stdout.write(JSON.stringify(message) + "\\n");
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message || typeof message !== "object") return;
  if (message.t === "init") {
    if (loadedPath) { send({ t: "error", id: message.id, code: "already_loaded" }); return; }
    loadedPath = message.modelPath;
    send({ t: "ready", id: message.id, loadMs: 1, device: "cpu", modelBytes: 1 });
  } else if (message.t === "transcribe") {
    send({ t: "result", id: message.id, turnId: message.turnId, text: "loaded:" + loadedPath, elapsedMs: 1, language: "en" });
  } else if (message.t === "unload") {
    loadedPath = null;
    send({ t: "unloaded", id: message.id });
  } else if (message.t === "cancel") {
    send({ t: "cancelled", id: message.id });
  } else if (message.t === "stats") {
    send({ t: "stats", id: message.id, loaded: Boolean(loadedPath), rss: 1, heapUsed: 1, device: "cpu", loadMs: 1 });
  }
});
`;
  await writeFile(join(workerDir, "worker.mjs"), source);
}

void _ModelManagerError;
void MODEL_COMPONENT_ID;
