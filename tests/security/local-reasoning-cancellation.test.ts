import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  LocalReasoningWorker,
  type ReasoningChildHandle
} from "../../apps/desktop/src/main/local-reasoning-worker";

class FakeChild extends EventEmitter implements ReasoningChildHandle {
  pid = 51515;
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

describe("WP 12.4 LocalReasoningWorker turn-fenced cancellation", () => {
  it("cooperatively aborts active request, rejects late output, and keeps worker warm", async () => {
    const child = new FakeChild();
    let resolveLate!: (value: Response) => void;
    const worker = new LocalReasoningWorker({
      cancelFenceMs: 250,
      cancelKillReserveMs: 50,
      resolvePaths: async () => ({ exePath: "llama-server.exe", modelPath: "model.gguf", backend: "cpu" }),
      allocatePort: async () => 55001,
      spawnImpl: () => child,
      fetchImpl: async (url, init) => {
        if (url.endsWith("/health")) return new Response("ok", { status: 200 });
        return await new Promise<Response>((resolveResponse, rejectResponse) => {
          resolveLate = resolveResponse;
          init?.signal?.addEventListener("abort", () => {
            rejectResponse(new DOMException("Aborted", "AbortError"));
          }, { once: true });
        });
      }
    });

    await worker.warm();
    const completion = worker.complete({ systemPrompt: "sys", userPrompt: "usr" });
    const completionRejected = expect(completion).rejects.toMatchObject({ code: "reasoning_worker_cancelled" });
    await new Promise(done => setTimeout(done, 15));

    const cancelResult = await worker.cancel("stop");
    expect(cancelResult.killed).toBe(false);
    expect(cancelResult.rejected).toBe(1);
    expect(cancelResult.hardKillInitiationMs).toBeNull();
    expect(cancelResult.cooperativeCancellationMs).toBeLessThan(200);
    expect(child.kill).not.toHaveBeenCalled();

    // Late resolution cannot leak through after cancellation.
    resolveLate?.(new Response(JSON.stringify({ choices: [{ message: { content: "{\"decision\":\"select\"}" } }] }), { status: 200 }));
    await completionRejected;
    expect(worker.isLoaded).toBe(true);
    await worker.shutdown();
  });

  it("hard-kills unresponsive server within <= 250 ms budget, rejects late output, never auto-retries, and recovers cleanly", async () => {
    const children: FakeChild[] = [];
    let callIndex = 0;

    const worker = new LocalReasoningWorker({
      cancelFenceMs: 250,
      cancelKillReserveMs: 50,
      exitGraceMs: 50,
      resolvePaths: async () => ({ exePath: "llama-server.exe", modelPath: "model.gguf", backend: "cpu" }),
      allocatePort: async () => 55002 + children.length,
      spawnImpl: () => {
        const c = new FakeChild();
        c.pid = 52000 + children.length;
        children.push(c);
        return c;
      },
      fetchImpl: async url => {
        if (url.endsWith("/health")) return new Response("ok", { status: 200 });
        callIndex += 1;
        if (callIndex === 1) {
          // Simulate hung server ignoring AbortSignal completely.
          return await new Promise<Response>(() => {});
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: "{\"decision\":\"abstain\",\"candidateId\":null,\"reason\":\"ok\"}" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });

    await worker.warm();
    const hung = worker.complete({ systemPrompt: "sys", userPrompt: "hung", timeoutMs: 5000 });
    const hungRejected = expect(hung).rejects.toMatchObject({ code: "reasoning_worker_cancelled" });
    await new Promise(done => setTimeout(done, 15));

    const cancelResult = await worker.cancel("stop");
    expect(cancelResult.killed).toBe(true);
    expect(cancelResult.rejected).toBe(1);
    expect(cancelResult.hardKillInitiationMs).not.toBeNull();
    // Engineering acceptance budget: hard-kill initiated within <= 250 ms (200 ms timer + scheduling headroom).
    expect(cancelResult.hardKillInitiationMs!).toBeLessThanOrEqual(250);
    expect(children[0]!.kill).toHaveBeenCalled();
    expect(children.length).toBe(1); // No silent auto-retry.

    await hungRejected;

    // Fresh request after cancellation recovers on a new worker generation.
    const recovered = await worker.complete({ systemPrompt: "sys", userPrompt: "recover" });
    expect(recovered.text).toContain("\"abstain\"");
    expect(children.length).toBe(2);
    await worker.shutdown();
  });
});
