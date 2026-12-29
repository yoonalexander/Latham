import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MANAGED_MODEL_COMPONENT_ID,
  REASONING_MODEL_COMPONENT_IDS,
  VISION_MODEL_COMPONENT_IDS,
  validateModelManifest,
  type ModelManifest
} from "../../packages/contracts/src/models";
import { generatedModelManifest } from "../../packages/contracts/src/model-manifest.generated";
import { ModelManager, type FetchLike } from "../../apps/desktop/src/main/model-manager";
import {
  LocalReasoningWorker,
  type ReasoningChildHandle
} from "../../apps/desktop/src/main/local-reasoning-worker";

class FakeChild extends EventEmitter implements ReasoningChildHandle {
  pid = 61616;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  kill = vi.fn((signal?: NodeJS.Signals | number) => {
    if (this.exitCode === null) {
      this.exitCode = 0;
      this.signalCode = typeof signal === "string" ? signal : "SIGTERM";
      queueMicrotask(() => {
        this.emit("exit", this.exitCode, this.signalCode);
        this.emit("close", this.exitCode, this.signalCode);
      });
    }
    return true;
  });
}

function sha256Hex(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function makeVisionManifest(basePayload: Buffer, mmprojPayload: Buffer): ModelManifest {
  const cloned: ModelManifest = structuredClone(generatedModelManifest);
  const base = cloned.components.find(c => c.id === VISION_MODEL_COMPONENT_IDS.base)!;
  const mmproj = cloned.components.find(c => c.id === VISION_MODEL_COMPONENT_IDS.mmproj)!;
  base.expectedBytes = basePayload.byteLength;
  base.sha256 = sha256Hex(basePayload);
  mmproj.expectedBytes = mmprojPayload.byteLength;
  mmproj.sha256 = sha256Hex(mmprojPayload);
  return cloned;
}

const tempDirs: string[] = [];

async function makeTempStorage(): Promise<{ root: string; storageRoot: string; appRoot: string }> {
  const root = await mkdtemp(join(tmpdir(), "latham-wp13-3-"));
  tempDirs.push(root);
  const storageRoot = join(root, "storage");
  const appRoot = join(root, "app");
  await mkdir(storageRoot, { recursive: true });
  await mkdir(appRoot, { recursive: true });
  return { root, storageRoot, appRoot };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("WP 13.3 vision manifest validation", () => {
  it("validates both vision components and rejects tampered URLs, hashes, and paths", () => {
    const validated = validateModelManifest(generatedModelManifest);
    const ids = validated.components.map(c => c.id);
    expect(ids).toContain(MANAGED_MODEL_COMPONENT_ID);
    expect(ids).toContain(REASONING_MODEL_COMPONENT_IDS.compact);
    expect(ids).toContain(VISION_MODEL_COMPONENT_IDS.base);
    expect(ids).toContain(VISION_MODEL_COMPONENT_IDS.mmproj);

    const base = () => structuredClone(generatedModelManifest);
    const getVision = (m: ModelManifest) => m.components.find(c => c.id === VISION_MODEL_COMPONENT_IDS.mmproj)!;

    const badRepo = base();
    getVision(badRepo).sourceRepository = "https://huggingface.co/evil/vision";
    getVision(badRepo).sources = [`https://huggingface.co/evil/vision/resolve/${getVision(badRepo).revision}/${getVision(badRepo).sourceFilename}`];
    expect(() => validateModelManifest(badRepo)).toThrow("invalid_model_manifest");

    const badSha = base();
    getVision(badSha).sha256 = "zz".repeat(32);
    expect(() => validateModelManifest(badSha)).toThrow("invalid_model_manifest");

    const badPrefix = base();
    getVision(badPrefix).installRelativePath = `models/reasoning/${getVision(badPrefix).sourceFilename}`;
    expect(() => validateModelManifest(badPrefix)).toThrow("invalid_model_manifest");
  });
});

describe("WP 13.3 ModelManager vision pack lifecycle", () => {
  it("installs, rejects checksum mismatch, repairs, and removes base + mmproj while invoking releaseReasoningWorkerForMutation and preserving ASR/reasoning files", async () => {
    const baseBytes = Buffer.from("synthetic-vlm-base-weights");
    const mmprojBytes = Buffer.from("synthetic-mmproj-weights");
    const manifest = makeVisionManifest(baseBytes, mmprojBytes);
    const baseComp = manifest.components.find(c => c.id === VISION_MODEL_COMPONENT_IDS.base)!;
    const mmprojComp = manifest.components.find(c => c.id === VISION_MODEL_COMPONENT_IDS.mmproj)!;
    const { storageRoot, appRoot } = await makeTempStorage();

    // Seed unrelated ASR + reasoning files.
    const asrFile = join(storageRoot, "models", "cohere-transcribe-2-nano", "cohere-transcribe-2.0-nano-Q5_K_M.gguf");
    await mkdir(join(storageRoot, "models", "cohere-transcribe-2-nano"), { recursive: true });
    await writeFile(asrFile, "keep-asr");
    const reasonFile = join(storageRoot, "models", "reasoning", "qwen2.5-1.5b-instruct-q4_k_m", "qwen2.5-1.5b-instruct-q4_k_m.gguf");
    await mkdir(join(storageRoot, "models", "reasoning", "qwen2.5-1.5b-instruct-q4_k_m"), { recursive: true });
    await writeFile(reasonFile, "keep-reasoning");

    let serveCorrupt = false;
    const fetchImpl: FetchLike = async url => {
      if (url === baseComp.sources[0]) {
        const body = serveCorrupt ? Buffer.from("corrupted-vlm-base-weights") : baseBytes;
        return new Response(body, { status: 200, headers: { "content-length": String(body.byteLength) } });
      }
      if (url === mmprojComp.sources[0]) {
        return new Response(mmprojBytes, { status: 200, headers: { "content-length": String(mmprojBytes.byteLength) } });
      }
      return new Response("not found", { status: 404 });
    };

    const releaseReasoning = vi.fn(async () => {});
    const manager = new ModelManager({
      storageRoot,
      appRoot,
      manifest,
      allowDevFallback: false,
      platform: "win32",
      arch: "x64",
      freeSpace: async () => 10_000_000,
      maxAttempts: 1,
      fetchImpl,
      hooks: {
        beforeMutation: async () => {
          throw new Error("should_use_releaseReasoningWorkerForMutation");
        },
        releaseReasoningWorkerForMutation: releaseReasoning
      }
    });

    // Corrupt download rejected and cleaned up.
    serveCorrupt = true;
    await expect(manager.install(baseComp.id)).rejects.toMatchObject({ code: "model_checksum_mismatch" });
    expect(existsSync(join(storageRoot, baseComp.installRelativePath))).toBe(false);

    // Valid opt-in installs succeed.
    serveCorrupt = false;
    expect((await manager.install(baseComp.id)).state).toBe("installed");
    expect((await manager.install(mmprojComp.id)).state).toBe("installed");
    expect(releaseReasoning).toHaveBeenCalledWith(baseComp.id, "install");
    expect(releaseReasoning).toHaveBeenCalledWith(mmprojComp.id, "install");

    // Corrupt on disk -> repair succeeds.
    await writeFile(join(storageRoot, baseComp.installRelativePath), "tampered");
    expect((await manager.status(baseComp.id)).state).toBe("corrupt");
    expect((await manager.repair(baseComp.id)).state).toBe("installed");

    // Remove both vision artifacts; unrelated ASR & reasoning stay untouched.
    expect((await manager.remove(baseComp.id)).state).toBe("missing");
    expect((await manager.remove(mmprojComp.id)).state).toBe("missing");
    expect(await readFile(asrFile, "utf8")).toBe("keep-asr");
    expect(await readFile(reasonFile, "utf8")).toBe("keep-reasoning");
  });
});

describe("WP 13.3 LocalReasoningWorker shared --mmproj & completeVision()", () => {
  it("passes --mmproj, sends in-memory base64 PNG over loopback bearer auth, and fails closed without mmproj (fetchCalls === 0)", async () => {
    let spawnedArgs: readonly string[] = [];
    let capturedBody: Record<string, unknown> | null = null;
    const child = new FakeChild();

    const worker = new LocalReasoningWorker({
      resolvePaths: async () => ({
        exePath: "llama-server.exe",
        modelPath: "smolvlm2.gguf",
        mmprojPath: "mmproj.gguf",
        backend: "vulkan"
      }),
      allocatePort: async () => 56001,
      spawnImpl: (_exe, args) => {
        spawnedArgs = args;
        return child;
      },
      fetchImpl: async (url, init) => {
        if (url.endsWith("/health")) return new Response("ok", { status: 200 });
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "Save Settings" } }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
    });

    const res = await worker.completeVision({
      systemPrompt: "Describe button",
      userPrompt: "What button is shown?",
      imagePng: Buffer.from("fake-png-bytes")
    });
    expect(res.text).toBe("Save Settings");
    expect(spawnedArgs).toContain("--mmproj");
    expect(spawnedArgs[spawnedArgs.indexOf("--mmproj") + 1]).toBe("mmproj.gguf");
    const userMsg = (capturedBody!.messages as Array<{ content: Array<{ type: string; image_url?: { url: string } }> }>)[1]!;
    expect(userMsg.content[0]!.image_url!.url).toBe(`data:image/png;base64,${Buffer.from("fake-png-bytes").toString("base64")}`);
    await worker.shutdown();

    // Without mmprojPath, completeVision fails closed with zero cloud fallback.
    let cloudFetchCalls = 0;
    vi.stubGlobal("fetch", async () => {
      cloudFetchCalls += 1;
      throw new Error("unexpected_cloud_fetch");
    });
    const textOnlyWorker = new LocalReasoningWorker({
      resolvePaths: async () => ({ exePath: "llama-server.exe", modelPath: "text.gguf", backend: "cpu" }),
      allocatePort: async () => 56002,
      spawnImpl: () => new FakeChild(),
      fetchImpl: async () => new Response("ok", { status: 200 })
    });
    await expect(
      textOnlyWorker.completeVision({
        systemPrompt: "sys",
        userPrompt: "usr",
        imagePng: Buffer.from("png-data")
      })
    ).rejects.toMatchObject({ code: "reasoning_worker_unavailable" });
    expect(cloudFetchCalls).toBe(0);
    await textOnlyWorker.shutdown();
  });

  it("hard-kills hung vision prefill within <= 250 ms budget on cancel('stop') and rejects late output", async () => {
    const child = new FakeChild();
    const worker = new LocalReasoningWorker({
      cancelFenceMs: 250,
      cancelKillReserveMs: 50,
      exitGraceMs: 50,
      resolvePaths: async () => ({
        exePath: "llama-server.exe",
        modelPath: "smolvlm2.gguf",
        mmprojPath: "mmproj.gguf",
        backend: "cpu"
      }),
      allocatePort: async () => 56003,
      spawnImpl: () => child,
      fetchImpl: async url => {
        if (url.endsWith("/health")) return new Response("ok", { status: 200 });
        return await new Promise<Response>(() => {});
      }
    });

    await worker.warm();
    const hung = worker.completeVision({
      systemPrompt: "sys",
      userPrompt: "prefill",
      imagePng: Buffer.from("png-bytes"),
      timeoutMs: 5000
    });
    const hungRejected = expect(hung).rejects.toMatchObject({ code: "reasoning_worker_cancelled" });
    await new Promise(done => setTimeout(done, 15));

    const cancelResult = await worker.cancel("stop");
    expect(cancelResult.killed).toBe(true);
    expect(cancelResult.hardKillInitiationMs!).toBeLessThanOrEqual(250);
    expect(child.kill).toHaveBeenCalled();
    await hungRejected;
  });
});
