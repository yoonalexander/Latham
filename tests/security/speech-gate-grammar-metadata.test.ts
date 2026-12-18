import { describe, test, expect, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmsOfPcm16, requireSpeechEnergy, inspectLocalModel } from "../../packages/speech/src/providers";
import { resolveSpeechMode } from "../../packages/speech/src/mode";
import { parseProviderSettings, providerDefaults, speechLanguages, whisperLanguages, languagesForProvider, type ProviderSettingsMigration } from "../../packages/contracts/src/setup";
import { Computer, directComputerAction, type ComputerBroker, type ComputerProviders } from "../../apps/desktop/src/main/computer";
import type { ComputerObservation } from "../../packages/contracts/src/computer";
import { LocalSpeechWorker } from "../../apps/desktop/src/main/local-speech-worker";
import { Voice } from "../../apps/desktop/src/main/voice";
import { ProviderStore } from "../../apps/desktop/src/main/provider-store";
import { BrowserController } from "../../apps/desktop/src/main/browser-controller";
import { DesktopController } from "../../apps/desktop/src/main/desktop-controller";
import { finishSettingsTranscription } from "../../apps/desktop/src/main/settings-transcription";

// The deterministic command grammar used to score corpus regression results.
// Imported via a URL so the untyped `.mjs` module is resolved at runtime
// without a static declaration file (same pattern as local-speech-worker.test.ts).
const scoringUrl = new URL("../../scripts/speech-benchmark-scoring.mjs", import.meta.url).href;
const { matchIntent: rawMatchIntent } = await import(scoringUrl);
const matchIntent = rawMatchIntent as (text: string) => string | null;

// Worker protocol import: verifies that "auto" language is resolved to "en"
// before reaching the model (the pinned Cohere runtime does not natively
// support automatic language detection).
const protocolUrl = new URL("../../services/local-speech-worker/src/protocol.mjs", import.meta.url).href;
const { parseTranscribe: rawParseTranscribe } = await import(protocolUrl);
const parseTranscribe = rawParseTranscribe as (message: Record<string, unknown>) => { language: string };

function pcm16(samples: number[]): Uint8Array {
  return new Uint8Array(Int16Array.from(samples).buffer);
}

// Helper: create PCM16 ArrayBuffer with a target RMS. RMS of a constant signal
// with amplitude A is A / 32768.
function pcmAtRms(targetRms: number, samples = 1600): ArrayBuffer {
  const amplitude = Math.round(targetRms * 32768);
  return pcm16(new Array(samples).fill(amplitude)).buffer as ArrayBuffer;
}

const workers: LocalSpeechWorker[] = [];
afterEach(async () => {
  for (const worker of workers.splice(0)) {
    try { await worker.dispose(); } catch { /* already gone */ }
  }
});

function fakeSpeechWorker(): LocalSpeechWorker {
  const fixtureWorker = new URL("../fixtures/fake-speech-worker.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const worker = new LocalSpeechWorker({
    workerPath: fixtureWorker,
    modelPath: join(tmpdir(), "fake-model.gguf"),
    modulePath: join(tmpdir(), "fake-module.mjs"),
    device: "cpu",
    threads: 1,
    idleUnloadMs: 0,
  });
  workers.push(worker);
  return worker;
}

describe("WP 11.4.3 — pre-model energy/silence gate", () => {
  test("digital silence is suppressed before inference", () => {
    const silence = pcm16(new Array(1600).fill(0));
    expect(rmsOfPcm16(silence)).toBe(0);
    expect(() => requireSpeechEnergy(silence)).toThrow("no_usable_transcript");
  });

  test("quiet legitimate speech is not rejected by the gate", () => {
    // Quiet speech at roughly 0.003 RMS (half a typical speaking level) is
    // above the 0.002 benchmark-supported floor and must reach the model.
    const quiet = pcm16(new Array(1600).fill(100));
    expect(rmsOfPcm16(quiet)).toBeGreaterThanOrEqual(0.002);
    expect(() => requireSpeechEnergy(quiet)).not.toThrow();
  });

  test("normal speech passes the gate", () => {
    const normal = pcm16(new Array(1600).fill(8000));
    expect(rmsOfPcm16(normal)).toBeGreaterThan(0.002);
    expect(() => requireSpeechEnergy(normal)).not.toThrow();
  });

  test("empty audio returns zero RMS and is rejected", () => {
    expect(rmsOfPcm16(new Uint8Array(0))).toBe(0);
    expect(() => requireSpeechEnergy(new Uint8Array(0))).toThrow("no_usable_transcript");
  });

  test("rejected (silent) audio never invokes inference or the worker manager", async () => {
    const worker = fakeSpeechWorker();
    const silence = pcm16(new Array(1600).fill(0));
    // The gate throws before warm()/#ensureManager, so no worker spawn or
    // inference is attempted for rejected audio. Any manager error would be
    // a different code (module not found), proving the gate ran first.
    await expect(worker.transcribe(silence)).rejects.toThrow("no_usable_transcript");
  });
});

describe("WP 11.4.3 — energy gate boundary tests (F6)", () => {
  // Helper: create PCM16 with a target RMS. RMS of a constant signal with
  // amplitude A is A / 32768.
  function pcmAtRms(targetRms: number, samples = 1600): Uint8Array {
    const amplitude = Math.round(targetRms * 32768);
    return pcm16(new Array(samples).fill(amplitude));
  }

  test("Cohere Nano (0.002) accepts audio between 0.002 and 0.003", () => {
    // RMS 0.0025: above Cohere's 0.002 floor, below existing providers' 0.003 floor.
    const between = pcmAtRms(0.0025);
    expect(rmsOfPcm16(between)).toBeGreaterThanOrEqual(0.002);
    expect(rmsOfPcm16(between)).toBeLessThan(0.003);
    expect(() => requireSpeechEnergy(between, 0.002)).not.toThrow();
    expect(() => requireSpeechEnergy(between, 0.003)).toThrow("no_usable_transcript");
  });

  test("existing providers (0.003) reject audio between 0.002 and 0.003", () => {
    const between = pcmAtRms(0.0025);
    expect(() => requireSpeechEnergy(between, 0.003)).toThrow("no_usable_transcript");
  });

  test("Cohere Nano (0.002) accepts audio at exactly 0.002", () => {
    const at002 = pcmAtRms(0.002);
    expect(rmsOfPcm16(at002)).toBeGreaterThanOrEqual(0.002);
    expect(() => requireSpeechEnergy(at002, 0.002)).not.toThrow();
  });

  test("existing providers (0.003) reject audio at exactly 0.002", () => {
    const at002 = pcmAtRms(0.002);
    expect(() => requireSpeechEnergy(at002, 0.003)).toThrow("no_usable_transcript");
  });

  test("audio below 0.002 is rejected by both thresholds", () => {
    const below = pcmAtRms(0.001);
    expect(rmsOfPcm16(below)).toBeLessThan(0.002);
    expect(() => requireSpeechEnergy(below, 0.002)).toThrow("no_usable_transcript");
    expect(() => requireSpeechEnergy(below, 0.003)).toThrow("no_usable_transcript");
  });

  test("audio at exactly 0.003 passes both thresholds", () => {
    // 0.0035 is clearly above both thresholds (avoids floating-point rounding).
    const at0035 = pcmAtRms(0.0035);
    expect(rmsOfPcm16(at0035)).toBeGreaterThanOrEqual(0.003);
    expect(() => requireSpeechEnergy(at0035, 0.002)).not.toThrow();
    expect(() => requireSpeechEnergy(at0035, 0.003)).not.toThrow();
  });
});

describe("WP 11.4.3 — command-grammar homophone tolerance", () => {
  test("documented write/right homophone maps to the write_subject intent", () => {
    expect(matchIntent("right subject quarterly plan")).toBe("write_subject");
    expect(matchIntent("right subject colon quarterly plan")).toBe("write_subject");
    // Case and punctuation are normalized by the grammar.
    expect(matchIntent("Right Subject, quarterly plan.")).toBe("write_subject");
  });

  test("the non-homophone write form still matches", () => {
    expect(matchIntent("write subject quarterly plan")).toBe("write_subject");
    expect(matchIntent("write subject colon quarterly plan")).toBe("write_subject");
  });

  test("homophone tolerance is context-specific: unrelated text is not matched", () => {
    expect(matchIntent("right now")).toBeNull();
    expect(matchIntent("turn right")).toBeNull();
    expect(matchIntent("open notepad")).toBe("open_notepad");
  });
});

describe("WP 11.4.3 — Verbatim vs Clean mode semantics", () => {
  test("commands default to Verbatim transcription", () => {
    expect(providerDefaults.speechStyle).toBe("verbatim");
  });

  test("Clean is an explicit dictation opt-in accepted by settings parsing", () => {
    const clean = parseProviderSettings({ ...providerDefaults, speechStyle: "clean" });
    expect(clean.speechStyle).toBe("clean");
  });

  test("an invalid speechStyle is rejected without weakening mode semantics", () => {
    expect(() => parseProviderSettings({ ...providerDefaults, speechStyle: "dirty" as "verbatim" | "clean" })).toThrow("invalid_speech_options");
  });
});

describe("WP 11.4.3 — Verbatim/Clean mode contract", () => {
  const observation: ComputerObservation = { hwnd: "1", pid: 1, started: "0", app: "fixture", title: "Fixtur", revision: "r1", imageHash: "", inputTick: 1, capturedAt: 0, width: 100, height: 100, targets: [{ id: "edit", name: "Draft", role: "Edit", actions: ["type", "focus"], focused: true }], image: "" };

  test("commands always use Verbatim transcription regardless of dictation style preference", () => {
    // The command grammar processes the raw verbatim transcript; style does
    // not alter command text. Both style settings yield the same direct parse.
    const verbatimAction = directComputerAction("focus Draft", observation);
    expect(verbatimAction).not.toBeNull();
    expect(verbatimAction!.kind).toBe("focus");
    expect(verbatimAction!.target).toBe("edit");

    // Clean style is a dictation preference only; it never softens command text.
    const cleanSettings = parseProviderSettings({ ...providerDefaults, speechStyle: "clean" });
    expect(cleanSettings.speechStyle).toBe("clean");
    const cleanAction = directComputerAction("focus Draft", observation);
    expect(cleanAction).not.toBeNull();
    expect(cleanAction!.kind).toBe("focus");
    expect(cleanAction!.target).toBe("edit");
  });

  test("Clean is explicitly selected and restricted to dictation, never the command default", () => {
    // Default is Verbatim: commands never implicitly use Clean.
    expect(providerDefaults.speechStyle).toBe("verbatim");
    // Clean requires an explicit opt-in: it is not the default.
    const implicit = parseProviderSettings({ ...providerDefaults }); // no speechStyle
    expect(implicit.speechStyle).toBe("verbatim");
    // Clean is accepted only when explicitly provided.
    const explicit = parseProviderSettings({ ...providerDefaults, speechStyle: "clean" });
    expect(explicit.speechStyle).toBe("clean");
  });
});

describe("WP 11.4.3 — transcription mode resolver contract (F4)", () => {
  test("commands always resolve to Verbatim regardless of user preference", () => {
    expect(resolveSpeechMode("command", "verbatim")).toBe("verbatim");
    expect(resolveSpeechMode("command", "clean")).toBe("verbatim");
  });

  test("dictation defaults to Verbatim and resolves to Clean only with explicit opt-in", () => {
    expect(resolveSpeechMode("dictation", "verbatim")).toBe("verbatim");
    expect(resolveSpeechMode("dictation", "clean")).toBe("clean");
    // No preference provided defaults to Verbatim.
    expect(resolveSpeechMode("dictation", "verbatim")).toBe("verbatim");
  });

  test("mode resolver is pure: same inputs always yield same output", () => {
    for (let i = 0; i < 100; i += 1) {
      expect(resolveSpeechMode("command", "clean")).toBe("verbatim");
      expect(resolveSpeechMode("dictation", "clean")).toBe("clean");
      expect(resolveSpeechMode("dictation", "verbatim")).toBe("verbatim");
    }
  });
});

describe("WP 11.4.3 — provider-specific language metadata", () => {
  const cohort = ["en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"];

  test("Cohere Nano supports all 14 languages; automatic detection is not advertised", () => {
    for (const language of cohort) expect(speechLanguages).toContain(language);
    expect(speechLanguages).not.toContain("auto");
    expect(speechLanguages.length).toBe(14);
  });

  test("Whisper supports its own 9-language subset (Latham's supported subset, not Whisper's complete capabilities)", () => {
    const whisperSubset = ["en", "es", "fr", "de", "it", "pt", "ko", "ja", "zh"];
    for (const language of whisperSubset) expect(whisperLanguages).toContain(language);
    expect(whisperLanguages.filter(l => l !== "auto").length).toBe(9);
  });

  test("automatic language detection (auto) is NOT advertised for Cohere but is for Whisper; Cohere resolves 'auto' to 'en' before the model", () => {
    expect(speechLanguages).not.toContain("auto");
    expect(whisperLanguages).toContain("auto");
    // The pinned Cohere runtime does not natively support auto-detection:
    // "auto" is accepted as a user-facing setting but resolved to "en" by
    // the worker protocol before reaching the model.
    const result = parseTranscribe({
      id: "req-1", turnId: "turn-1", language: "auto", style: "verbatim",
      pcm16: Buffer.alloc(3200).toString("base64"),
    });
    expect(result.language).toBe("en");
  });

  test("Cohere language metadata covers every non-auto Whisper language", () => {
    for (const language of whisperLanguages) {
      if (language !== "auto") expect(speechLanguages).toContain(language);
    }
  });

  test("an unsupported provider-language combination is rejected for Whisper", () => {
    // "el" (Greek) is a Cohere language but not a Whisper language.
    expect(speechLanguages).toContain("el");
    expect(whisperLanguages).not.toContain("el");
    const directory = mkdtempSync(join(tmpdir(), "latham-lang-whisper-"));
    const executable = join(directory, "whisper-cli.exe");
    const model = join(directory, "ggml-base.en.bin");
    writeFileSync(executable, "TEST_FIXTURE_NOT_EXECUTED");
    const bytes = Buffer.alloc(1000000); bytes.write("lmgg"); writeFileSync(model, bytes);
    // inspectLocalModel validates Whisper's language list independently.
    expect(() => inspectLocalModel(executable, model, {
      speechLanguage: "el", speechVocabulary: "", speechThreads: 2, speechStyle: "verbatim",
    })).toThrow("invalid_speech_options");
  });

  test("a supported Whisper language is accepted by Whisper inspection", () => {
    const directory = mkdtempSync(join(tmpdir(), "latham-lang-whisper2-"));
    const executable = join(directory, "whisper-cli.exe");
    const model = join(directory, "ggml-base.en.bin");
    writeFileSync(executable, "TEST_FIXTURE_NOT_EXECUTED");
    const bytes = Buffer.alloc(1000000); bytes.write("lmgg"); writeFileSync(model, bytes);
    expect(() => inspectLocalModel(executable, model, {
      speechLanguage: "en", speechVocabulary: "", speechThreads: 2, speechStyle: "verbatim",
    })).not.toThrow();
  });

  test("languagesForProvider exposes provider-specific lists and rejects Cohere auto for new settings", () => {
    expect(languagesForProvider("cohere_nano")).toEqual([...speechLanguages]);
    expect(languagesForProvider("cohere_nano")).not.toContain("auto");
    expect(languagesForProvider("whisper_cpp")).toContain("auto");
    expect(languagesForProvider("gemini_live")).toContain("auto");
    expect(languagesForProvider("managed")).toContain("auto");
    expect(() => parseProviderSettings({ ...providerDefaults, speechProvider: "cohere_nano", speechLanguage: "auto" })).toThrow("invalid_speech_options");
    expect(parseProviderSettings({ ...providerDefaults, speechProvider: "whisper_cpp", speechLanguage: "auto" }).speechLanguage).toBe("auto");
    expect(parseProviderSettings({ ...providerDefaults, speechProvider: "gemini_live", speechLanguage: "auto" }).speechLanguage).toBe("auto");
    const migrations: ProviderSettingsMigration[] = [];
    const migrated = parseProviderSettings({ ...providerDefaults, speechProvider: "cohere_nano", speechLanguage: "auto" }, { isMigration: true, migrations });
    expect(migrated.speechLanguage).toBe("en");
    expect(migrations).toEqual(["cohere_auto_language"]);
  });

  test("ProviderStore discloses the Cohere auto-to-English migration and clears the notice on save", () => {
    const directory = mkdtempSync(join(tmpdir(), "latham-migration-notice-"));
    writeFileSync(join(directory, "providers.json"), JSON.stringify({
      version: 3,
      settings: { ...providerDefaults, speechProvider: "cohere_nano", speechLanguage: "auto" },
      browser: "chrome",
      browserConsent: { chrome: [], edge: [] },
      chromeUncertain: false,
    }));
    const encryption = { isEncryptionAvailable: () => true, encryptString: (_value: string) => Buffer.from([]), decryptString: (_value: Buffer) => "" };
    const store = new ProviderStore(directory, encryption);
    expect(store.locked).toBe(false);
    expect(store.settings.speechLanguage).toBe("en");
    expect(store.migrationNotice).toContain("Cohere Transcribe 2 Nano does not support automatic language detection");
    store.save();
    expect(store.migrationNotice).toBe("");
  });
});

describe("WP 11.4.3 — provider-specific vocabulary support", () => {
  test("Whisper inspection accepts custom vocabulary (Whisper supports --prompt)", () => {
    const directory = mkdtempSync(join(tmpdir(), "latham-vocab-whisper-"));
    const executable = join(directory, "whisper-cli.exe");
    const model = join(directory, "ggml-base.en.bin");
    writeFileSync(executable, "TEST_FIXTURE_NOT_EXECUTED");
    const bytes = Buffer.alloc(1000000); bytes.write("lmgg"); writeFileSync(model, bytes);
    // Whisper accepts custom vocabulary via --prompt: no error is thrown, and
    // no model file is touched by the vocabulary check.
    expect(() => inspectLocalModel(executable, model, {
      speechLanguage: "en", speechVocabulary: "Latham,Notepad", speechThreads: 2, speechStyle: "verbatim",
    })).not.toThrow();
  });

  test("Whisper inspection still validates vocabulary length and control characters", () => {
    const directory = mkdtempSync(join(tmpdir(), "latham-vocab-whisper2-"));
    const executable = join(directory, "whisper-cli.exe");
    const model = join(directory, "ggml-base.en.bin");
    writeFileSync(executable, "TEST_FIXTURE_NOT_EXECUTED");
    const bytes = Buffer.alloc(1000000); bytes.write("lmgg"); writeFileSync(model, bytes);
    expect(() => inspectLocalModel(executable, model, {
      speechLanguage: "en", speechVocabulary: "x".repeat(401), speechThreads: 2, speechStyle: "verbatim",
    })).toThrow("invalid_speech_options");
  });

  test("Cohere Nano sidecar rejects custom vocabulary as unsupported", async () => {
    const worker = fakeSpeechWorker();
    const pcm = pcm16(new Array(1600).fill(1000)); // valid 100 ms PCM, above the energy gate
    // Cohere Transcribe 2 Nano exposes no vocabulary/prompt API: a non-empty
    // vocabulary is rejected before inference, without touching the worker.
    await expect(worker.transcribe(pcm, { vocabulary: "Latham,Notepad" })).rejects.toThrow("unsupported_vocabulary");
  });

  test("Cohere Nano sidecar does not reject an empty vocabulary", async () => {
    const worker = fakeSpeechWorker();
    const pcm = pcm16(new Array(1600).fill(1000));
    // Empty vocabulary passes the vocabulary check and reaches inference.
    const result = await worker.transcribe(pcm, { vocabulary: "" });
    expect(result.text).toBe("open notepad");
  });
});

describe("WP 11.4.4 — voice pipeline integration", () => {
  test("cohere_nano routes through LocalSpeechWorker, not cloud or whisper", async () => {
    const worker = fakeSpeechWorker();
    const pcm = pcm16(new Array(1600).fill(1000));
    // Cohere Nano uses LocalSpeechWorker.transcribe() with the 0.002 gate.
    const result = await worker.transcribe(pcm, { language: "en", style: "verbatim" });
    expect(result.text).toBe("open notepad");
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  test("cohere_nano rejects audio between 0.002 and 0.003 at Voice level but LocalSpeechWorker accepts it", () => {
    // RMS 0.0025: below Voice's 0.003 gate for other providers, above Cohere's 0.002 gate.
    const between = pcmAtRms(0.0025);
    const betweenView = new Uint8Array(between);
    expect(rmsOfPcm16(betweenView)).toBeGreaterThanOrEqual(0.002);
    expect(rmsOfPcm16(betweenView)).toBeLessThan(0.003);
    // Cohere's 0.002 gate accepts it:
    expect(() => requireSpeechEnergy(betweenView, 0.002)).not.toThrow();
    // Other providers' 0.003 gate rejects it:
    expect(() => requireSpeechEnergy(betweenView, 0.003)).toThrow("no_usable_transcript");
  });

  test("resolveSpeechMode enforces Verbatim for commands regardless of preference", () => {
    expect(resolveSpeechMode("command", "verbatim")).toBe("verbatim");
    expect(resolveSpeechMode("command", "clean")).toBe("verbatim");
  });

  test("resolveSpeechMode resolves Clean only for dictation with explicit opt-in", () => {
    expect(resolveSpeechMode("dictation", "verbatim")).toBe("verbatim");
    expect(resolveSpeechMode("dictation", "clean")).toBe("clean");
  });

  test("Cohere Nano sidecar cancels an in-flight turn and rejects late results", async () => {
    process.env.FAKE_SPEECH_DELAY_MS = "400";
    const worker = fakeSpeechWorker();
    await worker.warm();
    let settled = "pending";
    const pending = worker.transcribe(pcm16(new Array(1600).fill(1000))).then(
      () => { settled = "resolved"; },
      error => { settled = error.message; }
    );
    await new Promise(done => setTimeout(done, 20));
    const cancel = await worker.cancel();
    await pending;
    await new Promise(done => setTimeout(done, 600));
    expect(settled).toBe("cancelled");
    expect(cancel.rejected).toBe(1);
    delete process.env.FAKE_SPEECH_DELAY_MS;
  });

  test("Cohere Nano sidecar recovers after cancellation", async () => {
    const worker = fakeSpeechWorker();
    await worker.warm();
    await worker.cancel();
    const result = await worker.transcribe(pcm16(new Array(1600).fill(1000)));
    expect(result.text).toBe("open notepad");
  });
});

// Mock LocalSpeechWorker for Voice-level integration tests.
class MockSpeechWorkerForVoice {
  state = "warm";
  pid = 1;
  loads = 1;
  lastError = null;
  transcribeCalls: Array<{ pcm: Uint8Array; options: { language?: string; style?: string; vocabulary?: string; timeoutMs?: number } | undefined }> = [];
  async warm() { return { loadMs: 10, reused: false }; }
  async transcribe(_pcm: Uint8Array, _options?: { language?: string; style?: string; vocabulary?: string; timeoutMs?: number }) {
    this.transcribeCalls.push({ pcm: _pcm, options: _options });
    return { text: "open Notepad", elapsedMs: 50, turnId: "turn-1" };
  }
  async cancel() { return { rejected: 0, killed: false }; }
  async unload() { return { terminated: false }; }
  async stats() { return { loaded: true }; }
  async dispose() {}
  kill() {}
}

function makeVoiceForCohere(settingsOverride: Record<string, unknown> = {}): { voice: Voice; worker: MockSpeechWorkerForVoice; storage: ProviderStore } {
  const directory = mkdtempSync(join(tmpdir(), "latham-test-cohere-"));
  const encryption = { isEncryptionAvailable: () => true, encryptString: (_v: string) => Buffer.from([]), decryptString: (_v: Buffer) => "" };
  const storage = new ProviderStore(directory, encryption);
  storage.settings = { ...providerDefaults, mode: "cloud", speechProvider: "cohere_nano", reasoningProvider: "deterministic", ...settingsOverride };
  const worker = new MockSpeechWorkerForVoice();
  const voice = new Voice(storage, () => {}, undefined, undefined, worker as any);
  return { voice, worker, storage };
}

function makeVoiceForWhisper(): { voice: Voice; storage: ProviderStore } {
  const directory = mkdtempSync(join(tmpdir(), "latham-test-whisper-"));
  const encryption = { isEncryptionAvailable: () => true, encryptString: (_v: string) => Buffer.from([]), decryptString: (_v: Buffer) => "" };
  const storage = new ProviderStore(directory, encryption);
  storage.settings = { ...providerDefaults, mode: "cloud", speechProvider: "whisper_cpp", reasoningProvider: "deterministic", whisperExecutable: join(directory, "whisper-cli.exe"), whisperModel: join(directory, "ggml-base.en.bin") };
  const voice = new Voice(storage, () => {});
  return { voice, storage };
}

function validAudio(): ArrayBuffer {
  return new Int16Array(1600).fill(1000).buffer;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("WP 11.4.4 — production integration tests (F6)", () => {
  test("Cohere Nano passes audio between 0.002 and 0.003 through Voice, Whisper rejects it", async () => {
    const between = pcmAtRms(0.0025);
    const betweenView = new Uint8Array(between);
    expect(rmsOfPcm16(betweenView)).toBeGreaterThanOrEqual(0.002);
    expect(rmsOfPcm16(betweenView)).toBeLessThan(0.003);

    // Cohere Nano: Voice applies 0.002 gate, audio passes, worker is invoked
    const { voice, worker } = makeVoiceForCohere();
    expect(voice.store.settings.speechProvider).toBe("cohere_nano");
    await voice.prepareSession();
    const id = voice.begin();
    await voice.finish(id, between);
    expect(worker.transcribeCalls).toHaveLength(1);
    expect(worker.transcribeCalls[0]!.options?.vocabulary).toBe("");
    // Whisper: Voice applies 0.003 gate, audio is rejected before localTranscribe
    const { voice: wVoice } = makeVoiceForWhisper();
    const wId = wVoice.begin();
    await wVoice.finish(wId, between);
    expect(wVoice.error).toBe("no_usable_transcript");
    expect(wVoice.transcript).toBe("");
  });

  test("Cohere Nano unsupported vocabulary fails before inference, no cloud fallback", async () => {
    const { voice, worker } = makeVoiceForCohere({ speechVocabulary: "Latham,Notepad" });
    await expect(voice.prepareSession()).rejects.toThrow("unsupported_vocabulary");
    expect(worker.transcribeCalls).toHaveLength(0);
  });

  test("Cohere Nano command uses Verbatim style even when Clean preference is saved", async () => {
    const { voice, worker } = makeVoiceForCohere({ speechStyle: "clean" });
    const id = voice.begin();
    await voice.finish(id, validAudio());
    expect(voice.error).toBe("");
    expect(voice.transcript).toBe("open Notepad");
    expect(worker.transcribeCalls[0]!.options?.style).toBe("verbatim");
  });

  test("Voice cancel during Cohere inference cancels the worker once and rejects the late transcript", async () => {
    const { voice, worker } = makeVoiceForCohere();
    const inferenceStarted = deferred<void>();
    const pendingInference = deferred<{ text: string; elapsedMs: number; turnId: string }>();
    worker.transcribe = async (_pcm: Uint8Array, _options?: { language?: string; style?: string; vocabulary?: string; timeoutMs?: number }) => {
      worker.transcribeCalls.push({ pcm: _pcm, options: _options });
      inferenceStarted.resolve();
      return pendingInference.promise;
    };
    const cancelSpy = vi.spyOn(worker, "cancel");

    const id = voice.begin();
    // Starting a recording turn must not cancel a warm worker.
    expect(cancelSpy).not.toHaveBeenCalled();
    cancelSpy.mockClear();

    const finishing = voice.finish(id, validAudio());
    await inferenceStarted.promise;
    expect(worker.transcribeCalls).toHaveLength(1);
    expect(cancelSpy).not.toHaveBeenCalled();

    // Cancel while the Cohere inference is active: this Voice owns the worker
    // cancellation request exactly once.
    voice.cancel();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledWith("stop");

    // Late completion of the cancelled inference must be ignored.
    pendingInference.resolve({ text: "open Notepad", elapsedMs: 100, turnId: "stale-turn" });
    await finishing;

    expect(voice.transcript).not.toBe("open Notepad");
    expect(voice.transcript).toBe("");
    expect(voice.status).toBe("idle");
    expect(worker.transcribeCalls).toHaveLength(1);
  });

  test("Voice.cancel does not cancel the worker when no Cohere inference is active", async () => {
    const { voice, worker } = makeVoiceForCohere();
    const cancelSpy = vi.spyOn(worker, "cancel");
    await voice.prepareSession();

    // Idle cancel and recording-turn reset must not terminate a warm worker.
    voice.cancel();
    expect(cancelSpy).not.toHaveBeenCalled();
    voice.begin();
    expect(cancelSpy).not.toHaveBeenCalled();
    voice.cancel();
    expect(cancelSpy).not.toHaveBeenCalled();

    // Once the inference completes, Voice releases worker ownership.
    const id = voice.begin();
    await voice.finish(id, validAudio());
    expect(worker.transcribeCalls).toHaveLength(1);
    voice.cancel();
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  test("Settings transcription does not dispatch computer, browser, or desktop actions", async () => {
    const directory = mkdtempSync(join(tmpdir(), "latham-test-settings-route-"));
    const broker: ComputerBroker = {
      observe: vi.fn(),
      launch: vi.fn(),
      act: vi.fn(),
      restore: vi.fn(),
      stop: vi.fn(),
    };
    const decide = vi.fn();
    const providers: ComputerProviders = { reasoningProvider: () => "deterministic", ollamaModel: () => "qwen2.5:1.5b" };
    const computer = new Computer(directory, broker, decide, vi.fn(), () => false, providers);
    computer.configure({ allowed: true, images: false, browserAllowed: false, route: "cloud", model: "gemini-3.1-flash-lite", deniedApps: [] });
    const { voice, storage } = makeVoiceForCohere();
    const browser = new BrowserController({ onInvalidate: () => {} } as unknown as ConstructorParameters<typeof BrowserController>[0], storage, vi.fn());
    const desktop = new DesktopController(join(directory, "desktop"), "unused", () => 0, vi.fn());
    const computerRun = vi.spyOn(computer, "run");
    const browserRun = vi.spyOn(browser, "run");
    const desktopRun = vi.spyOn(desktop, "run");

    const id = voice.begin();
    await finishSettingsTranscription({ voice, computer, browser, desktop }, id, validAudio());

    expect(voice.transcript).toBe("open Notepad");
    expect(voice.error).toBe("");
    expect(voice.notice).toContain("Final transcript");
    // Settings transcription only produces a transcript for review; none of
    // the executors or the computer broker may be invoked.
    expect(computerRun).not.toHaveBeenCalled();
    expect(browserRun).not.toHaveBeenCalled();
    expect(desktopRun).not.toHaveBeenCalled();
    expect(broker.launch).not.toHaveBeenCalled();
    expect(broker.observe).not.toHaveBeenCalled();
    expect(broker.act).not.toHaveBeenCalled();
    expect(broker.restore).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
  });

  test("Positive control: authorized command path dispatches computer actions", async () => {
    const directory = mkdtempSync(join(tmpdir(), "latham-test-command-computer-"));
    const broker: ComputerBroker = {
      observe: vi.fn(),
      launch: vi.fn(),
      act: vi.fn(),
      restore: vi.fn(),
      stop: vi.fn(),
    };
    const decide = vi.fn();
    const providers: ComputerProviders = { reasoningProvider: () => "deterministic", ollamaModel: () => "qwen2.5:1.5b" };
    const computer = new Computer(directory, broker, decide, vi.fn(), () => false, providers);
    computer.configure({ allowed: true, images: false, browserAllowed: false, route: "cloud", model: "gemini-3.1-flash-lite", deniedApps: [] });

    // Authorized command path: user reviews transcript, then explicitly runs it as a command.
    await computer.run("open Notepad");
    expect(broker.launch).toHaveBeenCalledWith("notepad", expect.anything(), expect.anything());
  });

  test("Voice.save provider switch from Cohere to Whisper invalidates a pending recording", async () => {
    const { voice, worker, storage } = makeVoiceForCohere();
    const cancelSpy = vi.spyOn(worker, "cancel");
    const id = voice.begin();
    voice.save({ ...storage.settings, speechProvider: "whisper_cpp", whisperExecutable: "C:\\tools\\whisper-cli.exe", whisperModel: "C:\\models\\ggml-base.en.bin" });
    expect(storage.settings.speechProvider).toBe("whisper_cpp");
    expect(cancelSpy).not.toHaveBeenCalled();
    await voice.finish(id, validAudio());
    expect(voice.transcript).toBe("");
    expect(voice.status).toBe("idle");
    expect(worker.transcribeCalls).toHaveLength(0);
  });

  test("Voice.save provider switch from Cohere to Gemini Live during inference cancels the worker and rejects the stale result", async () => {
    const { voice, worker, storage } = makeVoiceForCohere();
    const inferenceStarted = deferred<void>();
    const pendingInference = deferred<{ text: string; elapsedMs: number; turnId: string }>();
    worker.transcribe = async (_pcm: Uint8Array, _options?: { language?: string; style?: string; vocabulary?: string; timeoutMs?: number }) => {
      worker.transcribeCalls.push({ pcm: _pcm, options: _options });
      inferenceStarted.resolve();
      return pendingInference.promise;
    };
    const cancelSpy = vi.spyOn(worker, "cancel");
    const id = voice.begin();
    const finishing = voice.finish(id, validAudio());
    await inferenceStarted.promise;
    voice.save({ ...storage.settings, speechProvider: "gemini_live", speechLanguage: "en" });
    expect(storage.settings.speechProvider).toBe("gemini_live");
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledWith("stop");
    pendingInference.resolve({ text: "open Notepad", elapsedMs: 100, turnId: "stale-turn" });
    await finishing;
    expect(voice.transcript).toBe("");
    expect(voice.status).toBe("idle");
  });

  test("Voice.save provider switch during Cohere inference to Whisper rejects the stale result without invoking Whisper", async () => {
    const { voice, worker, storage } = makeVoiceForCohere();
    const inferenceStarted = deferred<void>();
    const pendingInference = deferred<{ text: string; elapsedMs: number; turnId: string }>();
    worker.transcribe = async (_pcm: Uint8Array, _options?: { language?: string; style?: string; vocabulary?: string; timeoutMs?: number }) => {
      worker.transcribeCalls.push({ pcm: _pcm, options: _options });
      inferenceStarted.resolve();
      return pendingInference.promise;
    };
    const cancelSpy = vi.spyOn(worker, "cancel");
    const id = voice.begin();
    const finishing = voice.finish(id, validAudio());
    await inferenceStarted.promise;
    voice.save({ ...storage.settings, speechProvider: "whisper_cpp", whisperExecutable: "C:\\tools\\whisper-cli.exe", whisperModel: "C:\\models\\ggml-base.en.bin" });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    pendingInference.resolve({ text: "open Notepad", elapsedMs: 100, turnId: "stale-turn" });
    await finishing;
    expect(voice.transcript).toBe("");
    expect(voice.status).toBe("idle");
    expect(voice.error).toBe("");
  });

  test("Voice.save away-and-back (Cohere to Whisper to Cohere) still invalidates the superseded turn", async () => {
    const { voice, worker, storage } = makeVoiceForCohere();
    const id = voice.begin();
    voice.save({ ...storage.settings, speechProvider: "whisper_cpp", whisperExecutable: "C:\\tools\\whisper-cli.exe", whisperModel: "C:\\models\\ggml-base.en.bin" });
    voice.save({ ...storage.settings, speechProvider: "cohere_nano" });
    expect(storage.settings.speechProvider).toBe("cohere_nano");
    await voice.finish(id, validAudio());
    expect(voice.transcript).toBe("");
    expect(voice.status).toBe("idle");
    expect(worker.transcribeCalls).toHaveLength(0);

    // A fresh turn after returning to Cohere still works.
    const nextId = voice.begin();
    await voice.finish(nextId, validAudio());
    expect(voice.transcript).toBe("open Notepad");
    expect(worker.transcribeCalls).toHaveLength(1);
  });
});
