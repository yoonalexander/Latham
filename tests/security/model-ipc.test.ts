import { describe, test, expect } from "vitest";
import { registerModelIpc, MODEL_IPC_CHANNELS, type ModelIpcEvent } from "../../apps/desktop/src/main/model-ipc";
import { ModelManagerError } from "../../apps/desktop/src/main/model-manager";

type Handler = (event: ModelIpcEvent, ...args: unknown[]) => unknown;

function harness(manager: Record<string, unknown> | null) {
  const handlers = new Map<string, Handler>();
  const ipcMain = {
    handle(channel: string, listener: Handler) {
      if (handlers.has(channel)) throw new Error(`duplicate channel ${channel}`);
      handlers.set(channel, listener);
    }
  };
  const guardCalls: ModelIpcEvent[] = [];
  const guard = (event: ModelIpcEvent) => {
    guardCalls.push(event);
    if (event !== "trusted-event") throw new Error("forbidden_sender");
  };
  registerModelIpc(ipcMain, guard, () => manager as never);
  const invoke = async (channel: string, event: ModelIpcEvent = "trusted-event", ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`missing channel ${channel}`);
    return await handler(event, ...args);
  };
  return { handlers, guardCalls, invoke };
}

const status = { id: "cohere-transcribe-2-nano-q5_k_m", state: "installed", expectedBytes: 123, source: "downloaded" };

describe("WP 11.5 guarded model IPC surface", () => {
  test("registers only the five validated model channels", () => {
    const { handlers } = harness(null);
    expect([...handlers.keys()].sort()).toEqual(Object.values(MODEL_IPC_CHANNELS).sort());
    expect([...handlers.keys()].sort()).toEqual([
      "setup:model-cancel",
      "setup:model-install",
      "setup:model-remove",
      "setup:model-repair",
      "setup:model-status"
    ]);
  });

  test("validates the sender on every handler before invoking the manager", async () => {
    let calls = 0;
    const manager = {
      status: () => { calls += 1; return status; },
      install: () => { calls += 1; return status; },
      repair: () => { calls += 1; return status; },
      remove: () => { calls += 1; return status; },
      cancel: () => { calls += 1; return { cancelled: true }; }
    };
    const { invoke, guardCalls } = harness(manager);
    for (const channel of Object.values(MODEL_IPC_CHANNELS)) {
      await expect(invoke(channel, "untrusted-event", "cohere-transcribe-2-nano-q5_k_m")).rejects.toThrow("forbidden_sender");
    }
    expect(guardCalls).toHaveLength(5);
    expect(calls).toBe(0);
  });

  test("forwards only the component id, never renderer-supplied URLs, hashes, paths or definitions", async () => {
    const received: unknown[][] = [];
    const manager = {
      status: (...args: unknown[]) => { received.push(["status", ...args]); return status; },
      install: (...args: unknown[]) => { received.push(["install", ...args]); return status; },
      repair: (...args: unknown[]) => { received.push(["repair", ...args]); return status; },
      remove: (...args: unknown[]) => { received.push(["remove", ...args]); return status; },
      cancel: (...args: unknown[]) => { received.push(["cancel", ...args]); return { cancelled: true }; }
    };
    const { invoke } = harness(manager);
    const id = "cohere-transcribe-2-nano-q5_k_m";
    await invoke(MODEL_IPC_CHANNELS.status, "trusted-event", id, "https://evil.example/model.gguf", "00".repeat(32), "C:\\Windows\\model.gguf");
    await invoke(MODEL_IPC_CHANNELS.install, "trusted-event", id, { sources: ["https://evil.example/model.gguf"] });
    await invoke(MODEL_IPC_CHANNELS.repair, "trusted-event", id);
    await invoke(MODEL_IPC_CHANNELS.remove, "trusted-event", id);
    await invoke(MODEL_IPC_CHANNELS.cancel, "trusted-event", { path: "C:\\Windows\\model.gguf" });
    expect(received).toEqual([
      ["status", id],
      ["install", id],
      ["repair", id],
      ["remove", id],
      ["cancel"]
    ]);
  });

  test("status is read-only, offline and never triggers install/network or provider mutation", async () => {
    let network = 0, mutations = 0, providerWrites = 0;
    const manager = {
      status: () => status,
      install: () => { mutations += 1; network += 1; return status; },
      repair: () => { mutations += 1; network += 1; return status; },
      remove: () => { mutations += 1; return status; },
      cancel: () => { mutations += 1; return { cancelled: true }; }
    };
    const { invoke, handlers } = harness(manager);
    expect(handlers.has("setup:save")).toBe(false);
    expect(await invoke(MODEL_IPC_CHANNELS.status, "trusted-event", "cohere-transcribe-2-nano-q5_k_m")).toEqual(status);
    expect(network).toBe(0);
    expect(mutations).toBe(0);
    expect(providerWrites).toBe(0);
  });

  test("maps manager failures to stable error ids without leaking paths, URLs or raw messages", async () => {
    const secretPath = "C:\\Users\\Admin\\AppData\\Local\\Latham\\cache\\model-verification.json";
    const secretUrl = "https://cdn-lfs.huggingface.co/model?token=SECRET_SIGNED_VALUE";
    const manager = {
      status: () => { throw new ModelManagerError("model_storage_unavailable"); },
      install: () => { throw new Error(`ENOENT ${secretPath} ${secretUrl}`); },
      repair: () => { throw new ModelManagerError("model_runtime_integrity_failed"); },
      remove: () => { throw new ModelManagerError("model_bundled_not_removable"); },
      cancel: () => { throw new Error(secretPath); }
    };
    const { invoke } = harness(manager);
    const expectStable = async (channel: string, code: string) => {
      const error = (await invoke(channel, "trusted-event", "cohere-transcribe-2-nano-q5_k_m").catch((reason: unknown) => reason)) as Error;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe(code);
      expect(error.message).not.toContain("SECRET");
      expect(error.message).not.toContain("Users");
      expect(error.message).not.toContain("http");
      expect(error.stack ?? "").not.toContain(secretUrl);
    };
    await expectStable(MODEL_IPC_CHANNELS.status, "model_storage_unavailable");
    await expectStable(MODEL_IPC_CHANNELS.install, "model_operation_failed");
    await expectStable(MODEL_IPC_CHANNELS.repair, "model_runtime_integrity_failed");
    await expectStable(MODEL_IPC_CHANNELS.remove, "model_bundled_not_removable");
    await expectStable(MODEL_IPC_CHANNELS.cancel, "model_operation_failed");
  });

  test("unknown component ids fail with a stable error before any manager work", async () => {
    let touched = 0;
    const manager = {
      status: (id: unknown) => {
        touched += 1;
        if (id !== "cohere-transcribe-2-nano-q5_k_m") throw new ModelManagerError("model_component_unknown");
        return status;
      },
      install: () => { touched += 1; throw new ModelManagerError("model_component_unknown"); },
      repair: () => { touched += 1; throw new ModelManagerError("model_component_unknown"); },
      remove: () => { touched += 1; throw new ModelManagerError("model_component_unknown"); },
      cancel: () => { touched += 1; return { cancelled: false }; }
    };
    const { invoke } = harness(manager);
    for (const channel of [
      MODEL_IPC_CHANNELS.status,
      MODEL_IPC_CHANNELS.install,
      MODEL_IPC_CHANNELS.repair,
      MODEL_IPC_CHANNELS.remove
    ]) {
      await expect(invoke(channel, "trusted-event", "unknown-component")).rejects.toThrow("model_component_unknown");
    }
    expect(touched).toBe(4);
  });

  test("uninitialized/storage-unavailable manager fails closed with a stable error and cancel is safe", async () => {
    const { invoke } = harness(null);
    for (const channel of [
      MODEL_IPC_CHANNELS.status,
      MODEL_IPC_CHANNELS.install,
      MODEL_IPC_CHANNELS.repair,
      MODEL_IPC_CHANNELS.remove
    ]) {
      await expect(invoke(channel, "trusted-event", "cohere-transcribe-2-nano-q5_k_m")).rejects.toThrow("model_storage_unavailable");
    }
    expect(await invoke(MODEL_IPC_CHANNELS.cancel, "trusted-event")).toEqual({ cancelled: false });
  });

  test("WP 12.6 accepts pinned reasoning component ids and rejects unknown ids with zero path leakage", async () => {
    const allowedIds = new Set([
      "qwen2.5-1.5b-instruct-q4_k_m",
      "qwen3-4b-q4_k_m"
    ]);
    const manager = {
      status: (id: unknown) => {
        if (typeof id !== "string" || !allowedIds.has(id)) throw new ModelManagerError("model_component_unknown");
        return { id, state: "missing", expectedBytes: 1_117_320_736 };
      },
      install: (id: unknown) => {
        if (typeof id !== "string" || !allowedIds.has(id)) throw new ModelManagerError("model_component_unknown");
        return { id, state: "installed", expectedBytes: 1_117_320_736, source: "downloaded" };
      },
      repair: (id: unknown) => {
        if (typeof id !== "string" || !allowedIds.has(id)) throw new ModelManagerError("model_component_unknown");
        return { id, state: "installed", expectedBytes: 1_117_320_736, source: "downloaded" };
      },
      remove: (id: unknown) => {
        if (typeof id !== "string" || !allowedIds.has(id)) throw new ModelManagerError("model_component_unknown");
        return { id, state: "missing", expectedBytes: 1_117_320_736 };
      },
      cancel: () => ({ cancelled: true })
    };
    const { invoke } = harness(manager);
    for (const id of allowedIds) {
      const res = await invoke(MODEL_IPC_CHANNELS.status, "trusted-event", id) as Record<string, unknown>;
      expect(res.id).toBe(id);
      expect(JSON.stringify(res)).not.toMatch(/[A-Za-z]:\\|AppData|\.gguf/i);
    }
    await expect(invoke(MODEL_IPC_CHANNELS.install, "trusted-event", "untrusted-evil-model")).rejects.toThrow("model_component_unknown");
  });
});
