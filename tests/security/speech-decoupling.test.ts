import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerDefaults, type ProviderSettings } from "../../packages/contracts/src/setup";
import type { DetectorEvent, DetectorFactory } from "../../apps/desktop/src/main/local-detector";
import type { HandsfreeTarget } from "../../packages/contracts/src/handsfree";

vi.mock("../../packages/speech/src/providers", async importOriginal => {
  const original = await importOriginal<typeof import("../../packages/speech/src/providers")>();
  return { ...original, localTranscribe: vi.fn() };
});

import { localTranscribe } from "../../packages/speech/src/providers";
import { ProviderStore } from "../../apps/desktop/src/main/provider-store";
import { Voice } from "../../apps/desktop/src/main/voice";
import { SpeechPreview, createLiveSpeech } from "../../apps/desktop/src/main/speech-preview";
import { Handsfree } from "../../apps/desktop/src/main/handsfree";
import { Computer, type ComputerBroker } from "../../apps/desktop/src/main/computer";

// Mock LocalSpeechWorker for cohere_nano tests.
class MockSpeechWorker {
  state = "warm";
  pid = 1;
  loads = 1;
  lastError = null;
  async warm() { return { loadMs: 10, reused: false }; }
  async transcribe(_pcm: Uint8Array, _options?: { language?: string; style?: string; vocabulary?: string; timeoutMs?: number }) {
    return { text: "open Notepad", elapsedMs: 50, turnId: "turn-1" };
  }
  async cancel() { return { rejected: 0, killed: false }; }
  async unload() { return { terminated: false }; }
  async stats() { return { loaded: true }; }
  async dispose() {}
  kill() {}
}

const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from([...Buffer.from(value)].map(byte => byte ^ 0x77)),
  decryptString: (value: Buffer) => Buffer.from([...value].map(byte => byte ^ 0x77)).toString()
};
const audio = (): ArrayBuffer => new Int16Array(1600).fill(1000).buffer;
function store(settings: Partial<ProviderSettings> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "latham-speech-decoupling-"));
  const providerStore = new ProviderStore(directory, encryption);
  providerStore.settings = { ...providerDefaults, ...settings };
  return providerStore;
}
function localFixture() {
  const directory = mkdtempSync(join(tmpdir(), "latham-local-whisper-"));
  const executable = join(directory, "whisper-cli.exe"), model = join(directory, "ggml-base.en.bin");
  writeFileSync(executable, "TEST_FIXTURE_NOT_EXECUTED");
  const bytes = Buffer.alloc(1000000); bytes.write("lmgg"); writeFileSync(model, bytes);
  return { executable, model };
}

beforeEach(() => vi.mocked(localTranscribe).mockReset());
afterEach(() => vi.unstubAllGlobals());

describe("speech provider routing", () => {
  test("cohere_nano routes through LocalSpeechWorker and never falls back to cloud or local providers", async () => {
    const storage = store({ mode: "cloud", speechProvider: "cohere_nano", reasoningProvider: "gemini" });
    storage.setKey("SYNTHETIC_CLOUD_KEY_1234567890");
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    const speechWorker = new MockSpeechWorker();
    const voice = new Voice(storage, () => {}, undefined, undefined, speechWorker as any);
    await expect(voice.prepareSession()).resolves.toBeUndefined();
    const id = voice.begin();
    await voice.finish(id, audio());
    expect(voice.error).toBe("");
    expect(voice.transcript).toBe("open Notepad");
    expect(voice.status).toBe("idle");
    expect(request).not.toHaveBeenCalled();
    expect(localTranscribe).not.toHaveBeenCalled();
    expect(speechWorker.state).toBe("warm");
  });

  test("whisper_cpp stays local even with mode cloud, a saved key and missing reasoning configuration", async () => {
    const fixture = localFixture();
    const storage = store({ mode: "cloud", speechProvider: "whisper_cpp", reasoningProvider: "gemini", whisperExecutable: fixture.executable, whisperModel: fixture.model });
    storage.setKey("SYNTHETIC_CLOUD_KEY_1234567890");
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    vi.mocked(localTranscribe).mockResolvedValue("open Notepad");
    const voice = new Voice(storage, () => {});
    await expect(voice.prepareSession()).resolves.toBeUndefined();
    const id = voice.begin();
    await voice.finish(id, audio());
    expect(voice.error).toBe("");
    expect(voice.transcript).toBe("open Notepad");
    expect(localTranscribe).toHaveBeenCalledOnce();
    const [bytes, executable, model, , options] = vi.mocked(localTranscribe).mock.calls[0]!;
    expect(bytes.byteLength).toBeGreaterThan(44);
    expect(executable).toBe(fixture.executable);
    expect(model).toBe(fixture.model);
    expect(options).toMatchObject({ speechLanguage: "en", speechThreads: 2 });
    expect(request).not.toHaveBeenCalled();
  });

  test("gemini_live routes by speechProvider despite mode local and reasoningProvider deterministic", async () => {
    const storage = store({ mode: "local", speechProvider: "gemini_live", reasoningProvider: "deterministic" });
    storage.setKey("SYNTHETIC_CLOUD_KEY_1234567890");
    const request = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "open Notepad" }] } }] }));
    vi.stubGlobal("fetch", request);
    const voice = new Voice(storage, () => {});
    await expect(voice.prepareSession()).resolves.toBeUndefined();
    const id = voice.begin();
    await voice.finish(id, audio());
    expect(voice.error).toBe("");
    expect(voice.transcript).toBe("open Notepad");
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0]!;
    expect(String(url)).toContain("generativelanguage.googleapis.com");
    expect((init?.headers as Record<string, string>)["x-goog-api-key"]).toBe("SYNTHETIC_CLOUD_KEY_1234567890");
    expect(localTranscribe).not.toHaveBeenCalled();
  });

  test("reasoningProvider managed or missing never blocks local speech capture", async () => {
    const fixture = localFixture();
    for (const reasoningProvider of ["deterministic", "managed", "gemini"] as const) {
      const storage = store({ speechProvider: "whisper_cpp", reasoningProvider, whisperExecutable: fixture.executable, whisperModel: fixture.model });
      const voice = new Voice(storage, () => {});
      await expect(voice.prepareSession()).resolves.toBeUndefined();
      expect(() => voice.begin()).not.toThrow();
      voice.cancel();
    }
  });

  test("managed selection requires explicit saved choice and a signed-in client for either provider", () => {
    const unsigned = store();
    const voice = new Voice(unsigned, () => {});
    expect(() => voice.save({ ...unsigned.settings, speechProvider: "managed", reasoningProvider: "deterministic" })).toThrow("managed_sign_in_required");
    expect(() => voice.save({ ...unsigned.settings, speechProvider: "cohere_nano", reasoningProvider: "managed" })).toThrow("managed_sign_in_required");
    expect(unsigned.settings).toEqual(providerDefaults);
    const managedSpeech = store({ speechProvider: "managed", reasoningProvider: "deterministic" });
    expect(() => new Voice(managedSpeech, () => {}).begin()).toThrow("managed_sign_in_required");
    const localSpeech = store({ speechProvider: "whisper_cpp", reasoningProvider: "managed" });
    const localVoice = new Voice(localSpeech, () => {});
    expect(() => localVoice.begin()).not.toThrow();
    localVoice.cancel();
  });
});

describe("reasoning decision test", () => {
  test("voice.test follows reasoningProvider independently of unavailable speechProvider and mode", async () => {
    const request = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/api/show")) return Response.json({ model_info: {} });
      if (String(url).endsWith("/api/chat")) return Response.json({ done: true, message: { content: '{"candidateId":"search"}' } });
      expect((init?.headers as Record<string, string>)["x-goog-api-key"]).toBe("SYNTHETIC_CLOUD_KEY_1234567890");
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"candidateId":"search"}' }] } }] });
    });
    vi.stubGlobal("fetch", request);

    const deterministic = store({ speechProvider: "cohere_nano", reasoningProvider: "deterministic" });
    const deterministicVoice = new Voice(deterministic, () => {});
    expect(await deterministicVoice.test()).toEqual({ candidateId: null });
    expect(deterministicVoice.error).toBe("reasoning_provider_required");
    expect(request).not.toHaveBeenCalled();
    expect(localTranscribe).not.toHaveBeenCalled();

    const gemini = store({ mode: "local", speechProvider: "cohere_nano", reasoningProvider: "gemini" });
    gemini.setKey("SYNTHETIC_CLOUD_KEY_1234567890");
    const geminiVoice = new Voice(gemini, () => {});
    expect(await geminiVoice.test()).toEqual({ candidateId: "search" });
    expect(geminiVoice.error).toBe("");
    expect(geminiVoice.notice).toContain("Decision fixture passed");
    expect(request).toHaveBeenCalledTimes(1);
    expect(String(request.mock.calls[0]![0])).toContain("generativelanguage.googleapis.com");

    request.mockClear();
    const ollama = store({ speechProvider: "gemini_live", reasoningProvider: "ollama" });
    const ollamaVoice = new Voice(ollama, () => {});
    expect(await ollamaVoice.test()).toEqual({ candidateId: "search" });
    expect(ollamaVoice.error).toBe("");
    expect(request.mock.calls.map(call => String(call[0]))).toEqual(["http://127.0.0.1:11434/api/show", "http://127.0.0.1:11434/api/chat"]);
  });
});

describe("hands-free provider decoupling", () => {
  test("local hands-free capture, transcription and deterministic execution work without reasoning credentials", async () => {
    for (const reasoningProvider of ["deterministic", "gemini"] as const) {
      vi.mocked(localTranscribe).mockReset().mockResolvedValue("open Notepad");
      const fixture = localFixture();
      const storage = store({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider, whisperExecutable: fixture.executable, whisperModel: fixture.model });
      const request = vi.fn(); vi.stubGlobal("fetch", request);
      const key = vi.spyOn(storage, "key");
      const callbacks = new Map<string, (event: DetectorEvent) => void>();
      const local = vi.fn<DetectorFactory>((role, callback) => { callbacks.set(role, callback); return { push: vi.fn(), close: vi.fn() }; });
      const preview = new SpeechPreview(local, () => {}, partial => createLiveSpeech(storage.settings, () => storage.key(), partial));
      const voice = new Voice(storage, () => {}, undefined, preview);
      const run = vi.fn(async (text: string, target: HandsfreeTarget) => text === "open Notepad" && target === "desktop");
      let sequence = 0;
      const handsfree = new Handsfree(local, {
        available: target => target === "desktop",
        transcribe: async pcm => {
          const id = voice.begin(false); await voice.finish(id, pcm);
          if (voice.error || !voice.transcript) throw new Error("handsfree_transcription_failed");
          return voice.transcript;
        },
        run,
        cancel: () => voice.cancel(),
        changed: () => {},
        preview
      });
      try {
        await expect(voice.prepareSession()).resolves.toBeUndefined();
        const id = handsfree.start({ target: "desktop", wake: false });
        callbacks.get("stop")!({ kind: "ready" });
        const frame = (voiced = false): void => handsfree.frame(id, sequence++, new Int16Array(2048).fill(voiced ? 2000 : 0).buffer);
        frame(true); frame(true); for (let index = 0; index < 7; index++) frame();
        await vi.waitFor(() => expect(run).toHaveBeenCalledWith("open Notepad", "desktop"));
        expect(localTranscribe).toHaveBeenCalledOnce();
        expect(key).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
        expect(storage.keyStored).toBe(false);
        expect(preview.state).toMatchObject({ text: "open Notepad", status: "final" });
        expect(handsfree.state.phase).toBe("listening");
      } finally { handsfree.end(); voice.cancel(); key.mockRestore(); }
    }
  });
});

describe("cancellation and privacy boundaries", () => {
  test("Stop discards a late local transcription without cloud fallback or leaking private words", async () => {
    const fixture = localFixture();
    const storage = store({ mode: "cloud", speechProvider: "whisper_cpp", reasoningProvider: "deterministic", whisperExecutable: fixture.executable, whisperModel: fixture.model });
    storage.setKey("SYNTHETIC_CLOUD_KEY_1234567890");
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    let resolveLocal!: (value: string) => void;
    vi.mocked(localTranscribe).mockReset().mockImplementationOnce(() => new Promise<string>(resolve => { resolveLocal = resolve; }));
    const preview = new SpeechPreview(vi.fn<DetectorFactory>(() => ({ push: vi.fn(), close: vi.fn() })), () => {}, partial => createLiveSpeech(storage.settings, () => storage.key(), partial));
    const voice = new Voice(storage, () => {}, undefined, preview);
    const id = voice.begin(), pending = voice.finish(id, audio());
    expect(voice.status).toBe("transcribing");
    voice.cancel();
    resolveLocal("late private words");
    await pending;
    expect(voice.transcript).toBe("");
    expect(voice.error).toBe("");
    expect(voice.notice).not.toContain("late private words");
    expect(voice.status).toBe("idle");
    expect(preview.state).toEqual({ text: "", status: "off" });
    expect(request).not.toHaveBeenCalled();
    expect(localTranscribe).toHaveBeenCalledOnce();
  });
});

const geminiEndpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent";
const ollamaEndpoints = ["http://127.0.0.1:11434/api/show", "http://127.0.0.1:11434/api/chat"];
const providerCombinations = [
  { name: "Cohere + Deterministic", speechProvider: "cohere_nano", reasoningProvider: "deterministic", urls: [] },
  { name: "Cohere + Local AI", speechProvider: "cohere_nano", reasoningProvider: "ollama", urls: ollamaEndpoints },
  { name: "Cohere + Gemini", speechProvider: "cohere_nano", reasoningProvider: "gemini", urls: [geminiEndpoint] },
  { name: "Whisper + Local AI", speechProvider: "whisper_cpp", reasoningProvider: "ollama", urls: ollamaEndpoints },
  { name: "Gemini Live + Gemini", speechProvider: "gemini_live", reasoningProvider: "gemini", urls: [geminiEndpoint, geminiEndpoint] },
] as const;

describe("WP 11.3.4 provider combinations", () => {
  test.each(providerCombinations)("$name saves, restarts and routes each provider independently", async ({ speechProvider, reasoningProvider, urls }) => {
    const fixture = speechProvider === "whisper_cpp" ? localFixture() : null;
    const storage = store({ mode: reasoningProvider === "gemini" ? "local" : "cloud", speechProvider, reasoningProvider, ...(fixture ? { whisperExecutable: fixture.executable, whisperModel: fixture.model } : {}) });
    if (speechProvider === "gemini_live" || reasoningProvider === "gemini") storage.setKey("SYNTHETIC_COMBINATION_KEY_1234567890");
    const speechWorker = speechProvider === "cohere_nano" ? new MockSpeechWorker() : undefined;
    const voice = new Voice(storage, () => {}, undefined, undefined, speechWorker as any);
    voice.save(storage.settings);
    const restarted = new ProviderStore(storage.directory, encryption);
    expect(restarted.settings).toEqual(storage.settings);
    expect(restarted.settings).toMatchObject({ speechProvider, reasoningProvider });
    expect(JSON.parse(readFileSync(join(storage.directory, "providers.json"), "utf8")).settings).toEqual(storage.settings);

    const request = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/api/show")) return Response.json({ model_info: {} });
      if (String(url).endsWith("/api/chat")) return Response.json({ done: true, message: { content: '{"candidateId":"search"}' } });
      const transcription = String(init?.body).includes("inlineData");
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: transcription ? "open Notepad" : '{"candidateId":"search"}' }] } }] });
    });
    vi.stubGlobal("fetch", request);
    if (speechProvider === "whisper_cpp") vi.mocked(localTranscribe).mockResolvedValue("open Notepad");
    await expect(voice.prepareSession()).resolves.toBeUndefined();
    const id = voice.begin(); await voice.finish(id, audio());
    expect(voice.error).toBe(""); expect(voice.transcript).toBe("open Notepad");
    expect(localTranscribe).toHaveBeenCalledTimes(speechProvider === "whisper_cpp" ? 1 : 0);

    const selection = await voice.test();
    if (reasoningProvider === "deterministic") {
      expect(selection).toEqual({ candidateId: null }); expect(voice.error).toBe("reasoning_provider_required");
    } else {
      expect(selection).toEqual({ candidateId: "search" }); expect(voice.error).toBe(""); expect(voice.notice).toContain("Decision fixture passed");
    }
    expect(request.mock.calls.map(call => String(call[0]))).toEqual([...urls]);
    expect(voice.status).toBe("idle");
  });

  test("Gemini Live + Gemini reports missing credentials without local or cloud substitution", async () => {
    const storage = store({ speechProvider: "gemini_live", reasoningProvider: "gemini" }), voice = new Voice(storage, () => {});
    voice.save(storage.settings);
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    await expect(voice.prepareSession()).rejects.toThrow("key_setup_required");
    expect(await voice.test()).toEqual({ candidateId: null });
    expect(voice.error).toBe("key_setup_required");
    expect(request).not.toHaveBeenCalled(); expect(localTranscribe).not.toHaveBeenCalled();
  });

  test("saving a new pair cancels pending reasoning, persists and rejects the late result", async () => {
    const fixture = localFixture(), storage = store({ speechProvider: "whisper_cpp", reasoningProvider: "ollama", whisperExecutable: fixture.executable, whisperModel: fixture.model }), voice = new Voice(storage, () => {});
    voice.save(storage.settings);
    let release!: (response: Response) => void;
    const request = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("/api/show")) return Response.json({ model_info: {} });
      return new Promise<Response>(resolve => { release = resolve; });
    });
    vi.stubGlobal("fetch", request);
    const pending = voice.test();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const next: ProviderSettings = { ...storage.settings, speechProvider: "cohere_nano", reasoningProvider: "deterministic" };
    voice.save(next);
    release(Response.json({ done: true, message: { content: '{"candidateId":"search"}' } }));
    expect(await pending).toEqual({ candidateId: null });
    expect(voice.notice).not.toContain("Decision fixture passed");
    expect(voice.status).toBe("idle"); expect(storage.settings).toEqual(next);
    expect(new ProviderStore(storage.directory, encryption).settings).toEqual(next);
    expect(request.mock.calls.map(call => String(call[0]))).toEqual(ollamaEndpoints);
  });

  test("local Whisper transcription drives a real deterministic Computer command with zero key or network access", async () => {
    const fixture = localFixture(), storage = store({ mode: "cloud", speechProvider: "whisper_cpp", reasoningProvider: "deterministic", whisperExecutable: fixture.executable, whisperModel: fixture.model });
    const voice = new Voice(storage, () => {}); voice.save(storage.settings);
    vi.mocked(localTranscribe).mockResolvedValue("open Notepad");
    const request = vi.fn(); vi.stubGlobal("fetch", request); const key = vi.spyOn(storage, "key");
    const broker: ComputerBroker = { observe: vi.fn(), launch: vi.fn(async () => {}), act: vi.fn(async () => {}), restore: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
    const decide = vi.fn(async () => { throw new Error("deterministic reasoning must not run"); });
    const computer = new Computer(mkdtempSync(join(tmpdir(), "latham-offline-combination-")), broker, decide, () => {}, () => false, { reasoningProvider: () => "deterministic", ollamaModel: () => "qwen2.5:1.5b" });
    computer.configure({ allowed: true, images: false, browserAllowed: false, route: "cloud", model: "gemini-3.1-flash-lite", deniedApps: [] });
    try {
      await expect(voice.prepareSession()).resolves.toBeUndefined();
      const id = voice.begin(); await voice.finish(id, audio());
      expect(voice.transcript).toBe("open Notepad");
      expect(await computer.run(voice.transcript)).toBe(true);
      expect(broker.launch).toHaveBeenCalledOnce(); expect(broker.observe).not.toHaveBeenCalled(); expect(decide).not.toHaveBeenCalled();
      expect(localTranscribe).toHaveBeenCalledOnce(); expect(key).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
    } finally { key.mockRestore(); }
  });
});
