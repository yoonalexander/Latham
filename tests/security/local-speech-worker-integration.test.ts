// Real-runtime integration tests for the WP 11.4.1 LocalSpeechWorker desktop
// wrapper. These exercise the actual `apps/desktop/src/main/local-speech-worker`
// class against the pinned Q5_K_M CPU-baseline runtime installed under the
// gitignored `.test-artifacts/local-ai/` tree. They are skipped when the pinned
// runtime/model is not present, so the default Vitest run is hermetic.
//
// Covered: pinned-artifact verification (model SHA-256), warm + transcription,
// idle unload, and shutdown dispose.
//
import { describe, test, expect, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { LocalSpeechWorker } from "../../apps/desktop/src/main/local-speech-worker";
// local-speech-manifest.mjs is untyped ESM; only the pinned `models` array is read.
// @ts-ignore
import { models } from "../../scripts/local-speech-manifest.mjs";

const root = resolve(".test-artifacts");
const asrDir = join(root, "local-ai", "asr");
const modelDir = join(asrDir, "models");
const modelPath = join(modelDir, "cohere-transcribe-2.0-nano-Q5_K_M.gguf");
const modulePath = join(asrDir, "node_modules", "transcribe-cpp", "dist", "index.js");
const workerPath = join(resolve("."), "services", "local-speech-worker", "src", "worker.mjs");

const runtimeAvailable = existsSync(modelPath) && existsSync(modulePath) && existsSync(workerPath);

const sha256 = async (path: string) => createHash("sha256").update(await readFile(path)).digest("hex");

const q5kModel = models.find((m: { id: string }) => m.id === "cohere-transcribe-2-nano-q5_k_m");
const expectedModelSha256 = q5kModel ? q5kModel.sha256 : null;

const workers: LocalSpeechWorker[] = [];
afterEach(async () => {
  for (const worker of workers.splice(0)) {
    try { await worker.dispose(); } catch { /* already gone */ }
  }
});

const pcm100ms = new Uint8Array(new Int16Array(1600).fill(1000).buffer); // 100 ms of 16 kHz mono PCM16
const slowTest = { timeout: 120_000 };

function processAlive(pid: number | null) {
  return new Promise(resolvePromise => {
    if (!pid) { resolvePromise(false); return; }
    const command = `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'alive' }`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.once("close", () => resolvePromise(output.trim() === "alive"));
    child.once("error", () => resolvePromise(false));
  });
}

describe.skipIf(!runtimeAvailable)("LocalSpeechWorker desktop wrapper (pinned runtime)", () => {
  test(
    "verifies pinned model artifact SHA-256 and resolves dev layout",
    slowTest,
    async () => {
      expect(expectedModelSha256).toBeTruthy();
      const actual = await sha256(modelPath);
      expect(actual).toBe(expectedModelSha256);
      const modelStat = await stat(modelPath);
      expect(modelStat.isFile()).toBe(true);
      expect(modelStat.size).toBeGreaterThan(1_000_000);
      expect(workerPath).toMatch(/local-speech-worker[\\/]src[\\/]worker\.mjs/);
      expect(modulePath).toContain("transcribe-cpp");
    },
  );

  test(
    "warms and transcribes bounded in-memory PCM through the real wrapper",
    slowTest,
    async () => {
      const worker = new LocalSpeechWorker({
        workerPath,
        modelPath,
        modulePath,
        device: "cpu",
        threads: 4,
        idleUnloadMs: 0,
      });
      workers.push(worker);

      const warm = await worker.warm();
      expect(typeof warm.loadMs).toBe("number");
      expect(warm.loadMs).toBeGreaterThanOrEqual(0);
      expect(worker.state).toBe("warm");
      expect(worker.loaded).toBe(true);
      expect(worker.pid).not.toBeNull();

      const result = await worker.transcribe(pcm100ms, { language: "en" });
      expect(typeof result.text).toBe("string");
      expect(typeof result.elapsedMs).toBe("number");
      expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
      expect(worker.state).toBe("warm");
    },
  );

  test(
    "idle unload terminates the worker and stops the wrapper",
    slowTest,
    async () => {
      const worker = new LocalSpeechWorker({
        workerPath,
        modelPath,
        modulePath,
        device: "cpu",
        threads: 4,
        idleUnloadMs: 1500, // 1.5 s idle unload, terminate on idle
      });
      workers.push(worker);

      await worker.warm();
      expect(worker.state).toBe("warm");
      expect(worker.pid).not.toBeNull();

      // Poll until the manager's idle timer self-unloads and terminates.
      let stopped = false;
      for (let i = 0; i < 40; i += 1) {
        if (worker.state === "stopped") { stopped = true; break; }
        await new Promise((done) => setTimeout(done, 200));
      }
      expect(stopped).toBe(true);
      expect(worker.loaded).toBe(false);
      expect(worker.pid).toBeNull();

      // A subsequent transcribe re-warms through the same manager (respawns).
      const result = await worker.transcribe(pcm100ms, { language: "en" });
      expect(typeof result.text).toBe("string");
      expect(worker.state).toBe("warm");
    },
  );

  test(
    "shutdown dispose terminates the worker and is terminal and idempotent",
    slowTest,
    async () => {
      const worker = new LocalSpeechWorker({
        workerPath,
        modelPath,
        modulePath,
        device: "cpu",
        threads: 4,
        idleUnloadMs: 0,
      });
      workers.push(worker);

      await worker.warm();
      expect(worker.state).toBe("warm");

      await worker.dispose();
      expect(worker.state).toBe("stopped");
      expect(worker.loaded).toBe(false);

      // Idempotent: a second dispose is a no-op and does not throw.
      await worker.dispose();
      expect(worker.state).toBe("stopped");

      // Terminal: warm/transcribe after disposal fail closed.
      await expect(worker.warm()).rejects.toThrow("worker_disposed");
      await expect(worker.transcribe(pcm100ms)).rejects.toThrow("worker_disposed");
    },
  );

  test(
    "shutdown leaves no orphaned worker process",
    slowTest,
    async () => {
      const worker = new LocalSpeechWorker({
        workerPath,
        modelPath,
        modulePath,
        device: "cpu",
        threads: 4,
        idleUnloadMs: 0,
      });
      workers.push(worker);

      await worker.warm();
      expect(worker.state).toBe("warm");
      const pidBefore = worker.pid;
      expect(pidBefore).not.toBeNull();

      await worker.shutdown();
      expect(worker.state).toBe("stopped");
      expect(worker.loaded).toBe(false);
      expect(worker.pid).toBeNull();

      // The pid observed before shutdown must no longer be a live process.
      const alive = await processAlive(pidBefore!);
      expect(alive).toBe(false);

      // Idempotent: a second shutdown is a no-op.
      await worker.shutdown();
      expect(worker.state).toBe("stopped");
    },
  );

  test(
    "shutdown during warm residency rejects a subsequent warm and stays stopped",
    slowTest,
    async () => {
      const worker = new LocalSpeechWorker({
        workerPath,
        modelPath,
        modulePath,
        device: "cpu",
        threads: 4,
        idleUnloadMs: 0,
      });
      workers.push(worker);

      await worker.warm();
      await worker.shutdown();
      expect(worker.state).toBe("stopped");
      expect(worker.pid).toBeNull();
      await expect(worker.warm()).rejects.toThrow("worker_disposed");
      expect(worker.state).toBe("stopped");
    },
  );
});
