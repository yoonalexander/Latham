import { describe, expect, test } from "vitest";
import { providerDefaults, type ProviderSettings } from "../../packages/contracts/src/setup";
import { providerPrivacy, speechRoute } from "../../apps/desktop/src/renderer/disclosures";

describe("provider privacy disclosures", () => {
  test("explicit speech and reasoning providers, not legacy mode, determine the disclosure", () => {
    const providers = { speechProvider: "whisper_cpp", reasoningProvider: "gemini" } as const;
    const localSettings: ProviderSettings = { ...providerDefaults, ...providers, mode: "local" };
    const cloudSettings: ProviderSettings = { ...providerDefaults, ...providers, mode: "cloud" };
    const localMode = providerPrivacy(localSettings);
    const cloudMode = providerPrivacy(cloudSettings);
    expect(localMode).toBe(cloudMode);
    expect(localMode).toContain("Audio stays local with whisper.cpp.");
    expect(localMode).toContain("Candidate labels go to Google Gemini.");
    expect(localMode).not.toContain("Audio goes to Google Gemini.");
  });

  test("Gemini speech with deterministic reasoning discloses cloud audio and local decisions", () => {
    const settings: ProviderSettings = { ...providerDefaults, mode: "local", speechProvider: "gemini_live", reasoningProvider: "deterministic" };
    const text = providerPrivacy(settings);
    expect(text).toContain("Audio goes to Google Gemini.");
    expect(text).toContain("Command decisions run locally without an AI reasoning model.");
    expect(text).not.toContain("Candidate labels go to Google Gemini.");
    expect(text).toContain("Google's account terms and free-tier quotas apply.");
  });

  test("local speech and local reasoning stay local even when legacy mode says cloud", () => {
    const settings: ProviderSettings = { ...providerDefaults, mode: "cloud", speechProvider: "whisper_cpp", reasoningProvider: "ollama" };
    const text = providerPrivacy(settings);
    expect(text).toContain("Audio stays local with whisper.cpp.");
    expect(text).toContain("Candidate labels stay local with Ollama at 127.0.0.1:11434.");
    expect(text).not.toContain("Google Gemini");
    expect(text).toContain("No cloud fallback.");
  });

  test("managed providers disclose the service, Gemini and explicit consent", () => {
    const settings: ProviderSettings = { ...providerDefaults, mode: "local", speechProvider: "managed", reasoningProvider: "managed" };
    const text = providerPrivacy(settings, "http://127.0.0.1:47831");
    expect(text).toContain("Audio goes to http://127.0.0.1:47831, then Google Gemini.");
    expect(text).toContain("Candidate labels go to http://127.0.0.1:47831, then Google Gemini.");
    expect(text).toContain("explicit service consent");
    expect(text).toContain("does not use your saved Gemini key");
    expect(text).not.toContain("whisper.cpp");
  });

  test("hands-free route labels follow the explicit speech provider", () => {
    expect(speechRoute("gemini_live")).toBe("Gemini cloud");
    expect(speechRoute("whisper_cpp")).toBe("local Whisper");
    expect(speechRoute("cohere_nano")).toContain("local Cohere");
    expect(speechRoute("managed")).toBe("Latham-managed");
  });
});
