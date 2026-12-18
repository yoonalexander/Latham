import { describe, test, expect } from "vitest";
import { rmsOfPcm16, requireSpeechEnergy, inspectLocalModel } from "../../packages/speech/src/providers";
import { parseProviderSettings, providerDefaults, speechLanguages } from "../../packages/contracts/src/setup";

// The deterministic command grammar used to score corpus regression results.
// Imported via a URL so the untyped `.mjs` module is resolved at runtime
// without a static declaration file (same pattern as local-speech-worker.test.ts).
const scoringUrl = new URL("../../scripts/speech-benchmark-scoring.mjs", import.meta.url).href;
const { matchIntent: rawMatchIntent } = await import(scoringUrl);
const matchIntent = rawMatchIntent as (text: string) => string | null;

function pcm16(samples: number[]): Uint8Array {
  return new Uint8Array(Int16Array.from(samples).buffer);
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

describe("WP 11.4.3 — supported-language metadata (14 Cohere languages)", () => {
  const cohort = ["en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"];

  test("speechLanguages includes every Cohere-supported language", () => {
    for (const language of cohort) expect(speechLanguages).toContain(language);
    expect(speechLanguages.filter(l => l !== "auto").length).toBeGreaterThanOrEqual(14);
  });
});

describe("WP 11.4.3 — unsupported custom vocabulary disclosure", () => {
  test("a non-empty speechVocabulary is disclosed as unsupported, never silently applied", () => {
    // Absolute paths pass the executable/model name checks; the vocabulary
    // disclosure throws before the model file is touched.
    expect(() => inspectLocalModel(
      "C:\\fake\\whisper-cli.exe",
      "C:\\fake\\model.bin",
      { speechLanguage: "en", speechVocabulary: "Latham,Notepad", speechThreads: 2, speechStyle: "verbatim" },
    )).toThrow("unsupported_vocabulary");
  });

  test("an empty vocabulary is accepted (no disclosure triggered)", () => {
    expect(() => inspectLocalModel(
      "C:\\fake\\whisper-cli.exe",
      "C:\\fake\\model.bin",
      { speechLanguage: "en", speechVocabulary: "", speechThreads: 2, speechStyle: "verbatim" },
    )).not.toThrow("unsupported_vocabulary");
  });
});
