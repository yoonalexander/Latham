import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalReasoningWorker } from "../../apps/desktop/src/main/local-reasoning-worker";

const reasoningRoot = resolve(".test-artifacts/local-ai/reasoning");
const exePath = join(reasoningRoot, "cpu", "llama-server.exe");
const modelPath = join(reasoningRoot, "models", "qwen2.5-1.5b-instruct-q4_k_m.gguf");
const hasArtifacts = existsSync(exePath) && existsSync(modelPath);

function countLlamaServerProcesses(): Promise<number> {
  return new Promise(resolveCount => {
    const ps = spawn(
      "powershell.exe",
      ["-NoProfile", "-Command", "@(Get-Process -Name 'llama-server' -ErrorAction SilentlyContinue).Count"],
      { stdio: ["ignore", "pipe", "ignore"] }
    );
    let out = "";
    ps.stdout.on("data", chunk => {
      out += chunk.toString();
    });
    ps.once("exit", () => {
      const count = Number.parseInt(out.trim(), 10);
      resolveCount(Number.isFinite(count) ? count : 0);
    });
    ps.once("error", () => resolveCount(0));
  });
}

describe.skipIf(!hasArtifacts)("WP 12.3 LocalReasoningWorker real llama-server integration", () => {
  it("enforces loopback + bearer auth, serves authenticated completion, and leaves zero orphaned PIDs", async () => {
    const worker = new LocalReasoningWorker({
      backend: "cpu",
      modelFilename: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
      healthTimeoutMs: 60_000
    });

    try {
      await worker.warm();
      const info = worker.endpointInfo();
      expect(info).not.toBeNull();
      expect(info!.host).toBe("127.0.0.1");

      // Direct unauthenticated request must be rejected with 401.
      const unauth = await fetch(`http://127.0.0.1:${info!.port}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 4
        })
      });
      expect(unauth.status).toBe(401);

      // Direct request with wrong bearer token must also be rejected with 401.
      const wrongAuth = await fetch(`http://127.0.0.1:${info!.port}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer 0000000000000000000000000000000000000000000000000000000000000000"
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 4
        })
      });
      expect(wrongAuth.status).toBe(401);

      // Authenticated completion through LocalReasoningWorker succeeds.
      const result = await worker.complete({
        systemPrompt: "Reply with the single word OK.",
        userPrompt: "Say OK",
        maxTokens: 8,
        timeoutMs: 60_000
      });
      expect(result.text.trim().length).toBeGreaterThan(0);
      expect(result.elapsedMs).toBeGreaterThan(0);
    } finally {
      await worker.shutdown();
    }

    expect(worker.currentState).toBe("disposed");
    expect(await countLlamaServerProcesses()).toBe(0);
  }, 90_000);
});
