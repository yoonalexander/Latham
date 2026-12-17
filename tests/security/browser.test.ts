import { test, expect, vi, afterEach } from "vitest";
import { parsePageIntent, parsePageScope, type PageScope } from "../../packages/contracts/src/browser";
import { ChromeBridge } from "../../apps/desktop/src/main/native-bridge";
import { ProviderStore } from "../../apps/desktop/src/main/provider-store";
import { BrowserController } from "../../apps/desktop/src/main/browser-controller";
import type { ManagedClient } from "../../apps/desktop/src/main/managed-client";
import type { ProviderSettings, ReasoningProviderId } from "../../packages/contracts/src/setup";
import { mkdirSync, mkdtempSync } from "node:fs";
import { resolve, join } from "node:path";

function routingFixture(reasoningProvider: ReasoningProviderId, mode: ProviderSettings["mode"], withManaged = true) {
  mkdirSync(".test-artifacts", { recursive: true });
  const directory = mkdtempSync(join(resolve(".test-artifacts"), "browser-routing-"));
  const encryption = { isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(value), decryptString: (value: Buffer) => value.toString() };
  const store = new ProviderStore(directory, encryption);
  store.settings = { ...store.settings, reasoningProvider, mode, ollamaModel: "qwen2.5:1.5b" };
  const scope: PageScope = { tabId: 1, windowId: 2, documentId: "chrome-document", snapshot: { document: "isolated-document", url: "https://www.google.com/", profile: "google", searchAvailable: true, deniedFrames: 0, targets: [
    { id: "piano", revision: "r1", name: "Piano tutorials", role: "link", profile: "result", actions: ["navigate"] },
    { id: "violin", revision: "r2", name: "Violin tutorials", role: "link", profile: "result", actions: ["navigate"] },
  ] } };
  const chromeRequest = vi.fn(async (value: object, _mutation = false): Promise<Record<string, unknown>> => {
    const kind = (value as { kind?: string }).kind;
    if (kind === "snapshot") return { outcome: "verified", scope };
    if (kind === "action") return { outcome: "verified" };
    throw new Error("unexpected_chrome_request");
  });
  const chrome = { active: true, connected: true, needsReview: false, result: "", siteState: [{ origin: "https://www.google.com", effective: true }], request: chromeRequest, run: vi.fn(), onInvalidate: () => {} } as unknown as ChromeBridge;
  const managed = { select: vi.fn(async () => ({ candidateId: "piano" })) };
  const controller = new BrowserController(chrome, store, vi.fn(), withManaged ? managed as unknown as ManagedClient : undefined);
  return { controller, store, chromeRequest, managed };
}

function stubSelectionFetch() {
  const request = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/show")) return Response.json({ model_info: {} });
    if (url.endsWith("/api/chat")) return Response.json({ done: true, message: { content: '{"candidateId":"piano"}' } });
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"candidateId":"piano"}' }] } }] });
  });
  vi.stubGlobal("fetch", request);
  return request;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
test("page grammar preserves literal dictation, bounds payloads and makes replacement explicit", () => {
  expect(parsePageIntent("dictate send a message and delete account")).toEqual({ kind: "edit", text: "send a message and delete account", mode: "append" });
  expect(parsePageIntent("replace dictation with hello")).toMatchObject({ mode: "replace", text: "hello" });
  expect(parsePageIntent("correct that to hello")).toMatchObject({ mode: "correct" });
  expect(parsePageIntent("open first result")).toEqual({ kind: "click", label: "@result", ordinal: 0 });
  expect(parsePageIntent("choose 24")).toEqual({ kind: "choose", index: 23 });
  expect(() => parsePageIntent("dictate " + "a".repeat(1001))).toThrow("text_too_long"); expect(parsePageIntent("run arbitrary script")).toBeNull();
});
test("a page scope rejects alien origins, oversized snapshots and fabricated action privileges", () => {
  const scope = { tabId: 1, windowId: 2, documentId: "chrome-document", snapshot: { document: "isolated-document", url: "https://www.google.com/", profile: "google", searchAvailable: true, deniedFrames: 1, targets: [{ id: "field", revision: "r1", name: "Search", role: "textbox", profile: "search_field", actions: ["focus", "edit"] }] } };
  expect(parsePageScope(scope).snapshot.targets).toHaveLength(1);
  expect(() => parsePageScope({ ...scope, snapshot: { ...scope.snapshot, url: "https://attacker.example/" } })).toThrow("scope_denied");
  expect(() => parsePageScope({ ...scope, snapshot: { ...scope.snapshot, targets: [{ ...scope.snapshot.targets[0], actions: ["navigate"] }] } })).toThrow("invalid_profile");
  expect(() => parsePageScope({ ...scope, snapshot: { ...scope.snapshot, targets: Array(25).fill(scope.snapshot.targets[0]) } })).toThrow("invalid_snapshot");
});
test("uncertain browser mutations survive application restart until explicit inspection", () => {
  mkdirSync(".test-artifacts", { recursive: true }); const directory = mkdtempSync(join(resolve(".test-artifacts"), "recovery-"));
  const encryption = { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" };
  const first = new ProviderStore(directory, encryption); first.chromeUncertain = true; first.save();
  const second = new ProviderStore(directory, encryption), chrome = new ChromeBridge(second, () => {});
  expect(chrome.needsReview).toBe(true); expect(() => chrome.resume()).toThrow(); expect(() => chrome.reconcile()).toThrow("chrome_fence_unconfirmed");
  chrome.fenceConfirmed = true; chrome.reconcile(); expect(new ProviderStore(directory, encryption).chromeUncertain).toBe(false);
});

test("deterministic browser reasoning refuses model selection despite legacy cloud mode and a saved key", async () => {
  const f = routingFixture("deterministic", "cloud"); f.store.setKey("SAVED_GEMINI_KEY_123456");
  const request = stubSelectionFetch();
  await f.controller.run("click music");
  expect(f.controller.state.last).toMatchObject({ outcome: "blocked", reason: "This multi-step request needs an AI reasoning engine. Enable Gemini or local AI in Settings." });
  expect(request).not.toHaveBeenCalled(); expect(f.managed.select).not.toHaveBeenCalled(); expect(f.chromeRequest).toHaveBeenCalledTimes(1);
});

test("Ollama browser reasoning overrides conflicting legacy cloud mode without a Gemini request", async () => {
  const f = routingFixture("ollama", "cloud"); f.store.setKey("SAVED_GEMINI_KEY_123456");
  const key = vi.spyOn(f.store, "key"), request = stubSelectionFetch();
  await f.controller.run("click music");
  expect(f.controller.state.last?.outcome).toBe("verified");
  expect(request.mock.calls.map(call => String(call[0]))).toEqual(["http://127.0.0.1:11434/api/show", "http://127.0.0.1:11434/api/chat"]);
  expect(key).not.toHaveBeenCalled(); expect(f.managed.select).not.toHaveBeenCalled();
  expect(f.chromeRequest).toHaveBeenCalledWith(expect.objectContaining({ kind: "action", action: { kind: "click", targetId: "piano", revision: "r1" } }), true);
});

test("Gemini browser reasoning overrides conflicting legacy local mode and uses only the saved credential", async () => {
  const f = routingFixture("gemini", "local"); f.store.setKey("SAVED_GEMINI_KEY_123456");
  const request = stubSelectionFetch();
  await f.controller.run("click music");
  expect(f.controller.state.last?.outcome).toBe("verified"); expect(request).toHaveBeenCalledOnce();
  expect(String(request.mock.calls[0]![0])).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent");
  expect(new Headers(request.mock.calls[0]![1]?.headers).get("x-goog-api-key")).toBe("SAVED_GEMINI_KEY_123456");
  expect(f.managed.select).not.toHaveBeenCalled();
  expect(f.chromeRequest).toHaveBeenCalledWith(expect.objectContaining({ kind: "action", action: { kind: "click", targetId: "piano", revision: "r1" } }), true);
});

test("managed browser reasoning uses managed selection despite conflicting legacy local mode", async () => {
  const f = routingFixture("managed", "local"), request = stubSelectionFetch();
  await f.controller.run("click music");
  expect(f.controller.state.last?.outcome).toBe("verified"); expect(request).not.toHaveBeenCalled();
  expect(f.managed.select).toHaveBeenCalledWith("click music", [{ id: "piano", label: "Piano tutorials", role: "link" }, { id: "violin", label: "Violin tutorials", role: "link" }], expect.any(AbortSignal));
  expect(f.chromeRequest).toHaveBeenCalledWith(expect.objectContaining({ kind: "action", action: { kind: "click", targetId: "piano", revision: "r1" } }), true);
});

test("missing Gemini credentials or managed sign-in block selection without unauthorized cloud fallback", async () => {
  const request = stubSelectionFetch(), gemini = routingFixture("gemini", "cloud");
  await gemini.controller.run("click music");
  expect(gemini.controller.state.last?.outcome).toBe("blocked"); expect(gemini.managed.select).not.toHaveBeenCalled(); expect(gemini.chromeRequest).toHaveBeenCalledTimes(1);
  const managed = routingFixture("managed", "managed", false);
  await managed.controller.run("click music");
  expect(managed.controller.state.last).toMatchObject({ outcome: "blocked", reason: "Sign in to the managed service or explicitly select a different AI route." });
  expect(managed.chromeRequest).toHaveBeenCalledTimes(1); expect(request).not.toHaveBeenCalled();
});
