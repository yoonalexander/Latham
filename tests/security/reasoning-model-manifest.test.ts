import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MANAGED_MODEL_COMPONENT_ID,
  REASONING_MODEL_COMPONENT_IDS,
  recommendReasoningTier,
  validateModelManifest,
  type ModelManifest
} from "../../packages/contracts/src/models";
import { generatedModelManifest } from "../../packages/contracts/src/model-manifest.generated";
import {
  detectReasoningHardware,
  ModelManager,
  type FetchLike
} from "../../apps/desktop/src/main/model-manager";

function sha256Hex(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function makeManifestWithSyntheticReasoning(payload: Buffer): ModelManifest {
  const cloned: ModelManifest = structuredClone(generatedModelManifest);
  const compact = cloned.components.find(c => c.id === REASONING_MODEL_COMPONENT_IDS.compact)!;
  compact.expectedBytes = payload.byteLength;
  compact.sha256 = sha256Hex(payload);
  return cloned;
}

const tempDirs: string[] = [];

async function makeTempStorage(): Promise<{ root: string; storageRoot: string; appRoot: string }> {
  const root = await mkdtemp(join(tmpdir(), "latham-wp12-2-"));
  tempDirs.push(root);
  const storageRoot = join(root, "storage");
  const appRoot = join(root, "app");
  await mkdir(storageRoot, { recursive: true });
  await mkdir(appRoot, { recursive: true });
  return { root, storageRoot, appRoot };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("WP 12.2 embedded manifest validation for reasoning models", () => {
  it("validates generatedModelManifest including ASR and both Apache-2.0 reasoning tiers", () => {
    const validated = validateModelManifest(generatedModelManifest);
    const ids = validated.components.map(c => c.id);
    expect(ids).toContain(MANAGED_MODEL_COMPONENT_ID);
    expect(ids).toContain(REASONING_MODEL_COMPONENT_IDS.compact);
    expect(ids).toContain(REASONING_MODEL_COMPONENT_IDS.standard);

    const compact = validated.components.find(c => c.id === REASONING_MODEL_COMPONENT_IDS.compact)!;
    const standard = validated.components.find(c => c.id === REASONING_MODEL_COMPONENT_IDS.standard)!;
    expect(compact.type).toBe("reasoning-model");
    expect(compact.tier).toBe("compact");
    expect(compact.quantization).toBe("Q4_K_M");
    expect(compact.license).toBe("Apache-2.0");
    expect(compact.installRelativePath).toMatch(/^models\/reasoning\//);
    expect(compact.bundledRelativePath).toMatch(/^bundled-models\/reasoning\//);

    expect(standard.type).toBe("reasoning-model");
    expect(standard.tier).toBe("standard");
    expect(standard.recommendedGpu).toBe(true);
    expect(standard.license).toBe("Apache-2.0");
  });

  it("rejects unpinned URLs, mismatched hashes/sizes, bad engine/tier, and path traversal", () => {
    const base = (): ModelManifest => structuredClone(generatedModelManifest);
    const getCompact = (m: ModelManifest) => m.components.find(c => c.id === REASONING_MODEL_COMPONENT_IDS.compact)!;

    const badRepo = base();
    getCompact(badRepo).sourceRepository = "https://huggingface.co/untrusted/evil-model";
    getCompact(badRepo).sources = [`https://huggingface.co/untrusted/evil-model/resolve/${getCompact(badRepo).revision}/${getCompact(badRepo).sourceFilename}`];
    expect(() => validateModelManifest(badRepo)).toThrow("invalid_model_manifest");

    const badSourceUrl = base();
    getCompact(badSourceUrl).sources = ["https://evil.example.com/model.gguf"];
    expect(() => validateModelManifest(badSourceUrl)).toThrow("invalid_model_manifest");

    const badSha = base();
    getCompact(badSha).sha256 = "not-a-sha256";
    expect(() => validateModelManifest(badSha)).toThrow("invalid_model_manifest");

    const badSize = base();
    getCompact(badSize).expectedBytes = 0;
    expect(() => validateModelManifest(badSize)).toThrow("invalid_model_manifest");

    const badEngine = base();
    getCompact(badEngine).engine = "ollama";
    expect(() => validateModelManifest(badEngine)).toThrow("invalid_model_manifest");

    const badTier = base();
    (getCompact(badTier) as unknown as Record<string, unknown>).tier = "ultra";
    expect(() => validateModelManifest(badTier)).toThrow("invalid_model_manifest");

    const badPath = base();
    getCompact(badPath).installRelativePath = "models/reasoning/../escape.gguf";
    expect(() => validateModelManifest(badPath)).toThrow("invalid_model_manifest");

    const wrongPrefix = base();
    getCompact(wrongPrefix).installRelativePath = `models/asr/${getCompact(wrongPrefix).sourceFilename}`;
    expect(() => validateModelManifest(wrongPrefix)).toThrow("invalid_model_manifest");
  });
});

describe("WP 12.2 hardware tier recommendation", () => {
  it("classifies < 6 GB, 8 GB CPU, 8 GB Vulkan, 16 GB CPU, and 16 GB Vulkan profiles", () => {
    expect(recommendReasoningTier({ totalRamMb: 4096, vulkanAvailable: false })).toEqual({
      tier: "unsupported",
      componentId: null,
      reason: "insufficient_ram"
    });
    expect(recommendReasoningTier({ totalRamMb: 6143, vulkanAvailable: true })).toEqual({
      tier: "unsupported",
      componentId: null,
      reason: "insufficient_ram"
    });
    expect(recommendReasoningTier({ totalRamMb: 8192, vulkanAvailable: false })).toEqual({
      tier: "compact",
      componentId: REASONING_MODEL_COMPONENT_IDS.compact,
      reason: "cpu_only_or_no_vulkan"
    });
    expect(recommendReasoningTier({ totalRamMb: 8192, vulkanAvailable: true })).toEqual({
      tier: "compact",
      componentId: REASONING_MODEL_COMPONENT_IDS.compact,
      reason: "ram_below_standard_tier"
    });
    expect(recommendReasoningTier({ totalRamMb: 16384, vulkanAvailable: false })).toEqual({
      tier: "compact",
      componentId: REASONING_MODEL_COMPONENT_IDS.compact,
      reason: "cpu_only_or_no_vulkan"
    });
    expect(recommendReasoningTier({ totalRamMb: 16384, vulkanAvailable: true })).toEqual({
      tier: "standard",
      componentId: REASONING_MODEL_COMPONENT_IDS.standard,
      reason: "ram_and_vulkan_available"
    });
  });

  it("detectReasoningHardware computes recommendation read-only via injected probes", () => {
    const hw = detectReasoningHardware({
      totalMemBytes: () => 16 * 1024 * 1024 * 1024,
      vulkanAvailable: () => true
    });
    expect(hw.totalRamMb).toBe(16384);
    expect(hw.vulkanAvailable).toBe(true);
    expect(hw.recommendation.tier).toBe("standard");
    expect(hw.recommendation.componentId).toBe(REASONING_MODEL_COMPONENT_IDS.standard);
  });
});

describe("WP 12.2 ModelManager reasoning component lifecycle", () => {
  it("initialize() and status() stay read-only with zero network or auto-download", async () => {
    const { storageRoot, appRoot } = await makeTempStorage();
    const fetchSpy = vi.fn<FetchLike>(async () => {
      throw new Error("unexpected_network");
    });
    const manager = new ModelManager({
      storageRoot,
      appRoot,
      allowDevFallback: false,
      platform: "win32",
      arch: "x64",
      fetchImpl: fetchSpy,
      hooks: { beforeMutation: async () => {} }
    });

    await manager.initialize();
    const compactStatus = await manager.status(REASONING_MODEL_COMPONENT_IDS.compact);
    const standardStatus = await manager.status(REASONING_MODEL_COMPONENT_IDS.standard);

    expect(compactStatus.state).toBe("missing");
    expect(standardStatus.state).toBe("missing");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("performs resumable Range install with CDN redirect allowlist without requiring ASR runtime", async () => {
    const payload = Buffer.from("synthetic-reasoning-gguf-payload-0123456789abcdef");
    const manifest = makeManifestWithSyntheticReasoning(payload);
    const compact = manifest.components.find(c => c.id === REASONING_MODEL_COMPONENT_IDS.compact)!;
    const { storageRoot, appRoot } = await makeTempStorage();
    const split = 16;

    // Seed partial download metadata + first 16 bytes to exercise Range resume.
    const downloadsDir = join(storageRoot, "downloads");
    await mkdir(downloadsDir, { recursive: true });
    await writeFile(join(downloadsDir, `${compact.id}.part`), payload.subarray(0, split));
    await writeFile(
      join(downloadsDir, `${compact.id}.part.json`),
      JSON.stringify({
        version: 1,
        componentId: compact.id,
        revision: compact.revision,
        expectedBytes: compact.expectedBytes,
        sha256: compact.sha256
      })
    );

    const fetchImpl: FetchLike = async (url, init) => {
      if (url === compact.sources[0]) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://cdn-lfs.huggingface.co/repos/qwen/model.gguf" }
        });
      }
      const range = new Headers(init?.headers).get("range");
      expect(range).toBe(`bytes=${split}-`);
      return new Response(payload.subarray(split), {
        status: 206,
        headers: {
          "content-range": `bytes ${split}-${payload.byteLength - 1}/${payload.byteLength}`,
          "content-length": String(payload.byteLength - split)
        }
      });
    };

    const releaseReasoning = vi.fn(async () => {});
    const manager = new ModelManager({
      storageRoot,
      appRoot,
      manifest,
      allowDevFallback: false,
      platform: "win32",
      arch: "x64",
      fetchImpl,
      freeSpace: async () => 10_000_000,
      hooks: {
        beforeMutation: async () => {
          throw new Error("should_use_releaseReasoningWorkerForMutation");
        },
        releaseReasoningWorkerForMutation: releaseReasoning
      }
    });

    const installed = await manager.install(compact.id);
    expect(installed.state).toBe("installed");
    expect(installed.source).toBe("downloaded");
    expect(releaseReasoning).toHaveBeenCalledWith(compact.id, "install");
    const installedFile = join(storageRoot, compact.installRelativePath);
    expect((await readFile(installedFile)).equals(payload)).toBe(true);
  });

  it("blocks install when free disk space is below 1.5x staging headroom", async () => {
    const payload = Buffer.alloc(1000, 7);
    const manifest = makeManifestWithSyntheticReasoning(payload);
    const compact = manifest.components.find(c => c.id === REASONING_MODEL_COMPONENT_IDS.compact)!;
    const { storageRoot, appRoot } = await makeTempStorage();
    const fetchSpy = vi.fn<FetchLike>(async () => new Response(payload, { status: 200 }));

    const manager = new ModelManager({
      storageRoot,
      appRoot,
      manifest,
      allowDevFallback: false,
      platform: "win32",
      arch: "x64",
      fetchImpl: fetchSpy,
      freeSpace: async () => 1400, // < 1500 (1.5x of 1000)
      hooks: { beforeMutation: async () => {} }
    });

    await expect(manager.install(compact.id)).rejects.toMatchObject({ code: "model_disk_space_insufficient" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects disallowed redirects and checksum mismatches cleanly", async () => {
    const payload = Buffer.from("expected-reasoning-bytes");
    const manifest = makeManifestWithSyntheticReasoning(payload);
    const compact = manifest.components.find(c => c.id === REASONING_MODEL_COMPONENT_IDS.compact)!;
    const { storageRoot, appRoot } = await makeTempStorage();

    const badRedirectManager = new ModelManager({
      storageRoot,
      appRoot,
      manifest,
      allowDevFallback: false,
      platform: "win32",
      arch: "x64",
      freeSpace: async () => 1_000_000,
      maxAttempts: 1,
      fetchImpl: async () =>
        new Response(null, { status: 302, headers: { location: "https://evil-cdn.example.com/model.gguf" } }),
      hooks: { beforeMutation: async () => {} }
    });
    await expect(badRedirectManager.install(compact.id)).rejects.toMatchObject({ code: "model_download_failed" });

    const corruptedPayload = Buffer.from("corrupted-easoning-bytes");
    const badHashManager = new ModelManager({
      storageRoot,
      appRoot,
      manifest,
      allowDevFallback: false,
      platform: "win32",
      arch: "x64",
      freeSpace: async () => 1_000_000,
      maxAttempts: 1,
      fetchImpl: async () =>
        new Response(corruptedPayload, {
          status: 200,
          headers: { "content-length": String(corruptedPayload.byteLength) }
        }),
      hooks: { beforeMutation: async () => {} }
    });
    await expect(badHashManager.install(compact.id)).rejects.toMatchObject({ code: "model_checksum_mismatch" });
    expect(existsSync(join(storageRoot, compact.installRelativePath))).toBe(false);
    expect(existsSync(join(storageRoot, "downloads", `${compact.id}.part`))).toBe(false);
  });

  it("repairs corrupt reasoning model and removes cleanly while preserving ASR and unrelated files", async () => {
    const payload = Buffer.from("valid-reasoning-weights-data");
    const manifest = makeManifestWithSyntheticReasoning(payload);
    const compact = manifest.components.find(c => c.id === REASONING_MODEL_COMPONENT_IDS.compact)!;
    const { storageRoot, appRoot } = await makeTempStorage();

    // Seed an unrelated ASR file and a corrupt reasoning file.
    const asrFile = join(storageRoot, "models", "cohere-transcribe-2-nano", "cohere-transcribe-2.0-nano-Q5_K_M.gguf");
    await mkdir(join(storageRoot, "models", "cohere-transcribe-2-nano"), { recursive: true });
    await writeFile(asrFile, "keep-me-asr");
    const targetFile = join(storageRoot, compact.installRelativePath);
    await mkdir(join(storageRoot, "models", "reasoning", compact.id), { recursive: true });
    await writeFile(targetFile, "corrupt-data");

    const releaseReasoning = vi.fn(async () => {});
    const manager = new ModelManager({
      storageRoot,
      appRoot,
      manifest,
      allowDevFallback: false,
      platform: "win32",
      arch: "x64",
      freeSpace: async () => 1_000_000,
      fetchImpl: async () =>
        new Response(payload, { status: 200, headers: { "content-length": String(payload.byteLength) } }),
      hooks: {
        beforeMutation: async () => {},
        releaseReasoningWorkerForMutation: releaseReasoning
      }
    });

    expect((await manager.status(compact.id)).state).toBe("corrupt");
    const repaired = await manager.repair(compact.id);
    expect(repaired.state).toBe("installed");
    expect((await readFile(targetFile)).equals(payload)).toBe(true);
    expect(releaseReasoning).toHaveBeenCalledWith(compact.id, "repair");

    const removed = await manager.remove(compact.id);
    expect(removed.state).toBe("missing");
    expect(existsSync(targetFile)).toBe(false);
    expect(releaseReasoning).toHaveBeenCalledWith(compact.id, "remove");
    // Unrelated ASR file must remain untouched.
    expect(await readFile(asrFile, "utf8")).toBe("keep-me-asr");
  });
});
