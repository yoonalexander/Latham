import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseProviderSettings, providerDefaults } from "../../packages/contracts/src/setup";
import { ProviderStore } from "../../apps/desktop/src/main/provider-store";
import {
  LocalReasoningWorker,
  ReasoningWorkerError
} from "../../apps/desktop/src/main/local-reasoning-worker";
import { selectWithLocalManagedReasoning } from "../../apps/desktop/src/main/local-managed-reasoning";
import { Computer, type ComputerBroker } from "../../apps/desktop/src/main/computer";
import {
  privacySummaryBanner,
  providerPrivacy,
  reasoningProviderLabel,
  reasoningRoute
} from "../../apps/desktop/src/renderer/disclosures";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "latham-wp12-5-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("WP 12.5 reasoningProvider: local_managed integration", () => {
  it("parses and round-trips local_managed cleanly while preserving ollama and deterministic defaults", () => {
    const parsed = parseProviderSettings({
      ...providerDefaults,
      reasoningProvider: "local_managed"
    });
    expect(parsed.reasoningProvider).toBe("local_managed");

    const dir = makeTempDir();
    const encryption = { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" };
    const store = new ProviderStore(dir, encryption);
    store.save({ ...store.settings, reasoningProvider: "local_managed" });
    const reloaded = new ProviderStore(dir, encryption);
    expect(reloaded.settings.reasoningProvider).toBe("local_managed");

    // Existing ollama setting still round-trips untouched.
    reloaded.save({ ...reloaded.settings, reasoningProvider: "ollama", ollamaModel: "qwen2.5:1.5b" });
    const reloadedOllama = new ProviderStore(dir, encryption);
    expect(reloadedOllama.settings.reasoningProvider).toBe("ollama");
    expect(reloadedOllama.settings.ollamaModel).toBe("qwen2.5:1.5b");
  });

  it("exposes accurate privacy disclosures and live privacy banner for local_managed", () => {
    expect(reasoningProviderLabel("local_managed")).toBe("Local AI (Managed)");
    expect(reasoningRoute("local_managed")).toContain("llama.cpp");

    const localBanner = privacySummaryBanner({ speechProvider: "cohere_nano", reasoningProvider: "local_managed" });
    expect(localBanner.tone).toBe("local");
    expect(localBanner.headline).toContain("100% On-Device");
    expect(localBanner.detail).toContain("without cloud fallback");

    const hybridBanner = privacySummaryBanner({ speechProvider: "gemini_live", reasoningProvider: "local_managed" });
    expect(hybridBanner.tone).toBe("hybrid");
    expect(hybridBanner.detail).toContain("managed local AI reasoning stays on your PC");

    const privacy = providerPrivacy({ speechProvider: "cohere_nano", reasoningProvider: "local_managed" });
    expect(privacy).toContain("managed AI sidecar on this PC");
    expect(privacy).toContain("No cloud fallback.");
  });

  it("enforces duplicate-label ambiguity gate before invoking LocalReasoningWorker, uses GBNF, and blocks excluded effects", async () => {
    const completeSpy = vi.fn(async (req: { grammar?: string; userPrompt: string }) => {
      expect(req.grammar).toContain("allowedId ::=");
      expect(req.userPrompt).not.toMatch(/[\r\n\t]/);
      return {
        text: JSON.stringify({ decision: "select", candidateId: "btn-settings", reason: "exact match" }),
        elapsedMs: 12
      };
    });
    const fakeWorker = { complete: completeSpy } as unknown as LocalReasoningWorker;

    // Duplicate label ambiguity must return clarify WITHOUT calling the worker.
    const ambiguous = await selectWithLocalManagedReasoning(fakeWorker, "click Apply filter", [
      { id: "apply-1", label: "Apply filter", role: "button" },
      { id: "apply-2", label: "Apply filter", role: "button" }
    ]);
    expect(ambiguous).toEqual({ kind: "clarify", candidateIds: ["apply-1", "apply-2"] });
    expect(completeSpy).not.toHaveBeenCalled();

    // Unambiguous selection calls worker with per-snapshot GBNF grammar.
    const selected = await selectWithLocalManagedReasoning(fakeWorker, "open settings", [
      { id: "btn-settings", label: "Settings\n\tmenu", role: "button" },
      { id: "btn-pay", label: "Pay now", role: "button", consequential: true }
    ]);
    expect(selected).toEqual({ kind: "select", candidateId: "btn-settings" });
    expect(completeSpy).toHaveBeenCalledTimes(1);

    // Even if compromised model returns an excluded/consequential target, local policy blocks it.
    const evilWorker = {
      complete: async () => ({
        text: JSON.stringify({ decision: "select", candidateId: "btn-pay", reason: "injected" }),
        elapsedMs: 5
      })
    } as unknown as LocalReasoningWorker;
    await expect(
      selectWithLocalManagedReasoning(evilWorker, "open help", [
        { id: "btn-help", label: "Help", role: "button" },
        { id: "btn-pay", label: "Pay now", role: "button", consequential: true }
      ])
    ).rejects.toThrow("excluded_effect_blocked");
  });

  it("fails closed with fetchCalls === 0 when local_managed worker is missing or crashes (zero silent cloud fallback)", async () => {
    let fetchCalls = 0;
    vi.stubGlobal("fetch", async () => {
      fetchCalls += 1;
      throw new Error("unexpected_cloud_fetch");
    });

    await expect(
      selectWithLocalManagedReasoning(undefined, "open settings", [
        { id: "btn-settings", label: "Settings", role: "button" }
      ])
    ).rejects.toThrow("reasoning_worker_unavailable");
    expect(fetchCalls).toBe(0);

    const crashedWorker = {
      complete: async () => {
        throw new ReasoningWorkerError("reasoning_worker_crashed");
      }
    } as unknown as LocalReasoningWorker;
    await expect(
      selectWithLocalManagedReasoning(crashedWorker, "open settings", [
        { id: "btn-settings", label: "Settings", role: "button" }
      ])
    ).rejects.toThrow("reasoning_worker_crashed");
    expect(fetchCalls).toBe(0);
  });

  it("bypasses LocalReasoningWorker completely on deterministic direct commands in Computer", async () => {
    let fetchCalls = 0;
    vi.stubGlobal("fetch", async () => {
      fetchCalls += 1;
      throw new Error("unexpected_cloud_fetch");
    });

    const dir = makeTempDir();
    const localManagedDecide = vi.fn(async () => ({
      kind: "stop",
      target: "",
      text: "",
      x: 0,
      y: 0,
      verifiedPrevious: true,
      reason: "should_not_be_called"
    }));
    const broker: ComputerBroker = {
      launch: vi.fn(async () => {}),
      observe: vi.fn(async () => ({
        hwnd: "123",
        pid: 10,
        started: "100",
        app: "notepad",
        title: "Notepad",
        revision: "first",
        imageHash: "",
        inputTick: 1,
        capturedAt: Date.now(),
        width: 800,
        height: 600,
        targets: [],
        image: ""
      })),
      act: vi.fn(async () => {}),
      restore: vi.fn(async () => {}),
      stop: vi.fn(async () => {})
    };

    const computer = new Computer(
      dir,
      broker,
      vi.fn(async () => {
        throw new Error("cloud_decide_must_not_run");
      }),
      () => {},
      () => false,
      {
        reasoningProvider: () => "local_managed",
        ollamaModel: () => "qwen2.5:1.5b",
        localManagedDecide
      }
    );
    computer.configure({
      allowed: true,
      images: false,
      browserAllowed: false,
      route: "local",
      model: "qwen2.5:1.5b",
      deniedApps: []
    });

    const ok = await computer.run("Open Notepad");
    expect(ok).toBe(true);
    expect(broker.launch).toHaveBeenCalledWith("notepad", expect.anything(), expect.anything());
    expect(localManagedDecide).not.toHaveBeenCalled();
    expect(fetchCalls).toBe(0);
  });
});
