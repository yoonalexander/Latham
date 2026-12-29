import { describe, expect, test } from "vitest";
import { providerDefaults, speechProviders, reasoningProviders, type ProviderSettings } from "../../packages/contracts/src/setup";
import { providerPrivacy, privacySummaryBanner, visionPrivacyDisclosure, speechRoute, reasoningRoute, computerAgreementPrivacy, computerImagePrivacy, speechProviderLabel, reasoningProviderLabel, speechProviderStatus, reasoningProviderStatus, providerPersistenceMessage } from "../../apps/desktop/src/renderer/disclosures";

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

  test("reasoningRoute labels follow the explicit reasoning provider", () => {
    expect(reasoningRoute("deterministic")).toBe("deterministic commands only");
    expect(reasoningRoute("ollama")).toBe("local Ollama at 127.0.0.1:11434");
    expect(reasoningRoute("gemini")).toBe("Google Gemini");
    expect(reasoningRoute("managed")).toBe("Latham-managed AI (speech and page-target selection only)");
  });

  test("computerAgreementPrivacy reflects each reasoning provider", () => {
    expect(computerAgreementPrivacy("deterministic")).toContain("Deterministic commands run locally without an AI reasoning model.");
    expect(computerAgreementPrivacy("deterministic")).toContain("Multi-step requests wait for Gemini or local AI to be enabled in Settings.");
    expect(computerAgreementPrivacy("ollama")).toContain("local Ollama model at 127.0.0.1:11434.");
    expect(computerAgreementPrivacy("gemini")).toContain("Google Gemini.");
    expect(computerAgreementPrivacy("managed")).toContain("speech and page-target selection only");
    expect(computerAgreementPrivacy("managed")).toContain("universal computer tasks wait");
  });

  test("computerImagePrivacy reflects each reasoning provider", () => {
    expect(computerImagePrivacy("deterministic")).toContain("no AI reasoning model receives them.");
    expect(computerImagePrivacy("ollama")).toContain("Ollama can process an image of the active window locally.");
    expect(computerImagePrivacy("gemini")).toContain("Gemini can receive an image of the active window.");
    expect(computerImagePrivacy("managed")).toContain("Managed AI does not receive window images");
  });

  test("speech readiness distinguishes unavailable, unverified and credential-required providers", () => {
    expect(speechProviderLabel("cohere_nano")).toBe("Cohere Transcribe 2 Nano");
    expect(speechProviderStatus("cohere_nano", { keyStored: true, managedSignedIn: true })).toContain("run a voice test");
    expect(speechProviderStatus("whisper_cpp", { keyStored: false, managedSignedIn: false })).toContain("Setup required");
    expect(speechProviderStatus("whisper_cpp", { keyStored: false, managedSignedIn: false, whisperExecutable: "C:\\whisper-cli.exe", whisperModel: "C:\\model.bin" })).toContain("verify availability");
    expect(speechProviderStatus("whisper_cpp", { keyStored: false, managedSignedIn: false, whisperExecutable: "C:\\whisper-cli.exe", whisperModel: "C:\\model.bin", localModel: "Model ready · synthetic" })).toContain("Verified when checked");
    expect(speechProviderStatus("gemini_live", { keyStored: false, managedSignedIn: false })).toContain("key required");
    expect(speechProviderStatus("gemini_live", { keyStored: true, managedSignedIn: false })).toContain("run a voice test");
    expect(speechProviderStatus("managed", { keyStored: false, managedSignedIn: false })).toContain("sign-in required");
  });

  test("reasoning readiness is provider-specific and does not claim untested availability", () => {
    expect(reasoningProviderLabel("deterministic")).toBe("Deterministic commands");
    expect(reasoningProviderStatus("deterministic", { keyStored: false, managedSignedIn: false })).toContain("Ready for exact commands offline");
    expect(reasoningProviderStatus("ollama", { keyStored: false, managedSignedIn: false, ollamaModel: "qwen2.5:1.5b" })).toContain("run the decision test");
    expect(reasoningProviderStatus("gemini", { keyStored: false, managedSignedIn: false })).toContain("key required");
    expect(reasoningProviderStatus("gemini", { keyStored: true, managedSignedIn: false })).toContain("run the decision test");
    expect(reasoningProviderStatus("managed", { keyStored: false, managedSignedIn: true })).toContain("universal computer tasks are unavailable");
  });

  test("recoverable persistence errors explain preserved state and the retry action", () => {
    expect(providerPersistenceMessage("provider_settings_migration_failed")).toContain("Original files and permissions were preserved");
    expect(providerPersistenceMessage("provider_settings_persist_failed")).toContain("Previous saved settings and permissions were preserved");
    expect(providerPersistenceMessage("provider_settings_persist_failed")).toContain("try again");
    expect(providerPersistenceMessage("")).toBe("");
    expect(providerPersistenceMessage("unknown")).toBe("");
  });

  test("privacySummaryBanner classifies all speechProvider x reasoningProvider combinations accurately", () => {
    // 1. Local speech + deterministic
    for (const speechProvider of ["cohere_nano", "whisper_cpp"] as const) {
      const banner = privacySummaryBanner({ speechProvider, reasoningProvider: "deterministic" });
      expect(banner.tone).toBe("local");
      expect(banner.headline).toBe("100% On-Device · Audio and window context never leave your PC.");
    }

    // 2. Local speech + ollama
    for (const speechProvider of ["cohere_nano", "whisper_cpp"] as const) {
      const banner = privacySummaryBanner({ speechProvider, reasoningProvider: "ollama" });
      expect(banner.tone).toBe("local");
      expect(banner.headline).toBe("100% On-Device · Audio and window context stay on your PC.");
    }

    // 3. Local speech + cloud reasoning (gemini / managed)
    for (const speechProvider of ["cohere_nano", "whisper_cpp"] as const) {
      const geminiBanner = privacySummaryBanner({ speechProvider, reasoningProvider: "gemini" });
      expect(geminiBanner.tone).toBe("hybrid");
      expect(geminiBanner.headline).toBe("Hybrid · Speech audio stays on your PC. Final text and active window labels go to Google Gemini.");

      const managedBanner = privacySummaryBanner({ speechProvider, reasoningProvider: "managed" }, "https://managed.example");
      expect(managedBanner.tone).toBe("hybrid");
      expect(managedBanner.headline).toContain("Speech audio stays on your PC.");
      expect(managedBanner.headline).toContain("https://managed.example (Google Gemini)");
    }

    // 4. Cloud speech (gemini_live / managed) + local/deterministic reasoning
    for (const reasoningProvider of ["deterministic", "ollama"] as const) {
      const geminiSpeech = privacySummaryBanner({ speechProvider: "gemini_live", reasoningProvider });
      expect(geminiSpeech.tone).toBe("hybrid");
      expect(geminiSpeech.headline).toBe("Hybrid · Active speech audio goes to Google Gemini. Window context stays on your PC.");

      const managedSpeech = privacySummaryBanner({ speechProvider: "managed", reasoningProvider }, "https://managed.example");
      expect(managedSpeech.tone).toBe("hybrid");
      expect(managedSpeech.headline).toContain("https://managed.example (Google Gemini)");
      expect(managedSpeech.headline).toContain("Window context stays on your PC.");
    }

    // 5. Cloud speech + cloud reasoning
    const fullGemini = privacySummaryBanner({ speechProvider: "gemini_live", reasoningProvider: "gemini" });
    expect(fullGemini.tone).toBe("cloud");
    expect(fullGemini.headline).toBe("Cloud · Active speech audio, text, and active window labels go to Google Gemini.");

    for (const pair of [
      { speechProvider: "gemini_live", reasoningProvider: "managed" },
      { speechProvider: "managed", reasoningProvider: "gemini" },
      { speechProvider: "managed", reasoningProvider: "managed" }
    ] as const) {
      const managedCloud = privacySummaryBanner(pair, "https://managed.example");
      expect(managedCloud.tone).toBe("cloud");
      expect(managedCloud.headline).toContain("Cloud · Active speech audio, text, and active window labels go to");
      expect(managedCloud.headline).toContain("https://managed.example");
    }

    // Exhaustive sanity check across the entire 4x4 matrix
    for (const speechProvider of speechProviders) {
      for (const reasoningProvider of reasoningProviders) {
        const result = privacySummaryBanner({ speechProvider, reasoningProvider });
        expect(["local", "hybrid", "cloud"]).toContain(result.tone);
        expect(result.headline.length).toBeGreaterThan(10);
        expect(result.detail.length).toBeGreaterThan(10);
      }
    }
  });

  test("visionPrivacyDisclosure and privacySummaryBanner distinguish On-Device vs. Cloud Vision", () => {
    for (const provider of reasoningProviders) {
      expect(visionPrivacyDisclosure(provider, false)).toBe("Window images are off (default).");
    }

    expect(visionPrivacyDisclosure("local_managed", true)).toContain("On-Device Vision");
    expect(visionPrivacyDisclosure("local_managed", true)).toContain("separate confirmation");
    expect(visionPrivacyDisclosure("ollama", true)).toContain("On-Device Vision");
    expect(visionPrivacyDisclosure("gemini", true)).toContain("Google Gemini (Cloud Vision)");
    expect(visionPrivacyDisclosure("gemini", true)).toContain("separate confirmation");
    expect(visionPrivacyDisclosure("deterministic", true)).toContain("not sent to a vision model");
    expect(visionPrivacyDisclosure("managed", true)).toContain("not sent to a vision model");

    const localVisionBanner = privacySummaryBanner(
      { speechProvider: "cohere_nano", reasoningProvider: "local_managed" },
      "https://managed.example",
      { imagesAllowed: true }
    );
    expect(localVisionBanner.tone).toBe("local");
    expect(localVisionBanner.detail).toContain("On-Device Vision");

    const cloudVisionBanner = privacySummaryBanner(
      { speechProvider: "cohere_nano", reasoningProvider: "gemini" },
      "https://managed.example",
      { imagesAllowed: true }
    );
    expect(cloudVisionBanner.tone).toBe("hybrid");
    expect(cloudVisionBanner.detail).toContain("Cloud Vision");
  });
});
