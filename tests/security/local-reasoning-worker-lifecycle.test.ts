import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  LocalReasoningWorker,
  type ReasoningChildHandle
} from "../../apps/desktop/src/main/local-reasoning-worker";

class FakeChild extends EventEmitter implements ReasoningChildHandle {
  pid = 42424;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  autoExitOnKill = true;

  kill = vi.fn((signal?: NodeJS.Signals | number) => {
    if (this.autoExitOnKill && this.exitCode === null) {
      this.exitCode = 0;
      this.signalCode = typeof signal === "string" ? signal : "SIGTERM";
      queueMicrotask(() => {
        this.emit("exit", this.exitCode, this.signalCode);
        this.emit("close", this.exitCode, this.signalCode);
      });
    }
    return true;
  });

  forceExit(code = 1): void {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.emit("exit", code, null);
    this.emit("close", code, null);
  }
}

describe("WP 12.3 LocalReasoningWorker lifecycle & security", () => {
  it("stays strictly lazy, binds 127.0.0.1 only, generates 32-byte hex bearer token, and shares single-flight warm()", async () => {
    let spawnedArgs: readonly string[] = [];
    let spawnCount = 0;
    const child = new FakeChild();
    const receivedAuthHeaders: string[] = [];

    const worker = new LocalReasoningWorker({
      resolvePaths: async () => ({ exePath: "llama-server.exe", modelPath: "model.gguf", backend: "cpu" }),
      allocatePort: async () => 54321,
      spawnImpl: (_exe, args) => {
        spawnCount += 1;
        spawnedArgs = args;
        return child;
      },
      fetchImpl: async (url, init) => {
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        receivedAuthHeaders.push(auth);
        const tokenIndex = spawnedArgs.indexOf("--api-key");
        const expected = spawnedArgs[tokenIndex + 1];
        if (auth !== `Bearer ${expected}`) {
          return new Response("unauthorized", { status: 401 });
        }
        if (url.endsWith("/health")) {
          return new Response("ok", { status: 200 });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: "{\"decision\":\"abstain\"}" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });

    expect(spawnCount).toBe(0);
    expect(worker.currentState).toBe("stopped");
    expect(worker.endpointInfo()).toBeNull();

    // Concurrent warm() calls share one spawn.
    await Promise.all([worker.warm(), worker.warm()]);
    expect(spawnCount).toBe(1);
    expect(worker.isLoaded).toBe(true);

    const hostIdx = spawnedArgs.indexOf("--host");
    expect(spawnedArgs[hostIdx + 1]).toBe("127.0.0.1");
    expect(spawnedArgs).not.toContain("0.0.0.0");

    const keyIdx = spawnedArgs.indexOf("--api-key");
    const token = spawnedArgs[keyIdx + 1];
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(worker.endpointInfo()).toEqual({ host: "127.0.0.1", port: 54321 });

    // Token is never leaked on endpointInfo().
    expect(JSON.stringify(worker.endpointInfo())).not.toContain(token);

    const result = await worker.complete({
      systemPrompt: "SECRET_SYSTEM_PROMPT",
      userPrompt: "SECRET_USER_PROMPT"
    });
    expect(result.text).toBe("{\"decision\":\"abstain\"}");
    expect(receivedAuthHeaders.every(h => h === `Bearer ${token}`)).toBe(true);

    await worker.shutdown();
    expect(worker.currentState).toBe("disposed");
    await expect(worker.warm()).rejects.toMatchObject({ code: "reasoning_worker_disposed" });
  });

  it("unloads and terminates child after idleUnloadMs timeout", async () => {
    const child = new FakeChild();
    const worker = new LocalReasoningWorker({
      idleUnloadMs: 60,
      resolvePaths: async () => ({ exePath: "llama-server.exe", modelPath: "model.gguf", backend: "cpu" }),
      allocatePort: async () => 54322,
      spawnImpl: () => child,
      fetchImpl: async () => new Response("ok", { status: 200 })
    });

    await worker.warm();
    expect(worker.isLoaded).toBe(true);

    await new Promise(done => setTimeout(done, 150));
    expect(child.kill).toHaveBeenCalled();
    expect(worker.isLoaded).toBe(false);
    expect(worker.currentState).toBe("stopped");
  });

  it("contains crashes without auto-retry or leaking prompts/tokens in errors", async () => {
    const child = new FakeChild();
    let spawnCount = 0;
    const worker = new LocalReasoningWorker({
      resolvePaths: async () => ({ exePath: "llama-server.exe", modelPath: "model.gguf", backend: "cpu" }),
      allocatePort: async () => 54323,
      spawnImpl: () => {
        spawnCount += 1;
        return child;
      },
      fetchImpl: async (url) => {
        if (url.endsWith("/health")) return new Response("ok", { status: 200 });
        child.forceExit(137);
        throw new Error("socket closed SECRET_TOKEN_12345 SECRET_PROMPT_67890");
      }
    });

    await worker.warm();
    let caughtError: Error | null = null;
    try {
      await worker.complete({
        systemPrompt: "SECRET_PROMPT_67890",
        userPrompt: "TOP_SECRET_UI_LABEL"
      });
    } catch (error) {
      caughtError = error as Error;
    }

    expect(caughtError).not.toBeNull();
    expect(caughtError?.message).toBe("reasoning_worker_crashed");
    expect(caughtError?.message).not.toContain("SECRET_TOKEN");
    expect(caughtError?.message).not.toContain("SECRET_PROMPT");
    expect(caughtError?.message).not.toContain("TOP_SECRET_UI_LABEL");
    expect(worker.currentState).toBe("dead");
    // No silent auto-retry spawned.
    expect(spawnCount).toBe(1);
  });

  it("fences mutation with persistent pending exit checks until exit is confirmed", async () => {
    const child = new FakeChild();
    child.autoExitOnKill = false;
    const killTree = vi.fn(async () => false);

    const worker = new LocalReasoningWorker({
      exitGraceMs: 25,
      killTimeoutMs: 25,
      resolvePaths: async () => ({ exePath: "llama-server.exe", modelPath: "model.gguf", backend: "cpu" }),
      allocatePort: async () => 54324,
      spawnImpl: () => child,
      killTree,
      fetchImpl: async () => new Response("ok", { status: 200 })
    });

    await worker.warm();

    // Unconfirmed exit fails closed across repeated attempts.
    await expect(worker.releaseForMutation(25)).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(killTree).toHaveBeenCalledWith(child.pid);
    await expect(worker.releaseForMutation(25)).rejects.toMatchObject({ code: "model_worker_unconfirmed" });

    // Once the child positively exits, releaseForMutation succeeds.
    child.forceExit(0);
    await expect(worker.releaseForMutation(50)).resolves.toBeUndefined();
  });

  it("fails closed with reasoning_worker_invalid_response when server rejects auth", async () => {
    const child = new FakeChild();
    const worker = new LocalReasoningWorker({
      resolvePaths: async () => ({ exePath: "llama-server.exe", modelPath: "model.gguf", backend: "cpu" }),
      allocatePort: async () => 54325,
      spawnImpl: () => child,
      fetchImpl: async url => {
        if (url.endsWith("/health")) return new Response("ok", { status: 200 });
        return new Response("unauthorized", { status: 401 });
      }
    });

    await worker.warm();
    await expect(
      worker.complete({ systemPrompt: "sys", userPrompt: "usr" })
    ).rejects.toMatchObject({ code: "reasoning_worker_invalid_response" });
    await worker.shutdown();
  });
});
