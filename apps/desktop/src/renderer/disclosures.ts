import type { ProviderSettings, ReasoningProviderId, SpeechProviderId } from "../../../../packages/contracts/src/setup";
export { commandGrammarLanguageDisclosure } from "../../../../packages/decisions/src/multilingual-grammar";

export function speechRoute(provider: SpeechProviderId): string {
  switch (provider) {
    case "gemini_live": return "Gemini cloud";
    case "whisper_cpp": return "local Whisper";
    case "cohere_nano": return "local Cohere";
    case "managed": return "Latham-managed";
  }
}
function speechPrivacy(provider: SpeechProviderId, managedOrigin: string): string {
  switch (provider) {
    case "gemini_live": return "Audio goes to Google Gemini.";
    case "whisper_cpp": return "Audio stays local with whisper.cpp.";
    case "cohere_nano": return "Audio stays local with Cohere Transcribe.";
    case "managed": return `Audio goes to ${managedOrigin}, then Google Gemini.`;
  }
}
function reasoningPrivacy(provider: ReasoningProviderId, managedOrigin: string): string {
  switch (provider) {
    case "deterministic": return "Command decisions run locally without an AI reasoning model.";
    case "local_managed": return "Candidate labels stay local with Latham's managed AI sidecar on this PC.";
    case "ollama": return "Candidate labels stay local with Ollama at 127.0.0.1:11434.";
    case "gemini": return "Candidate labels go to Google Gemini.";
    case "managed": return `Candidate labels go to ${managedOrigin}, then Google Gemini.`;
  }
}
export function reasoningRoute(provider: ReasoningProviderId): string {
  switch (provider) {
    case "deterministic": return "deterministic commands only";
    case "local_managed": return "managed local AI (llama.cpp sidecar)";
    case "ollama": return "local Ollama at 127.0.0.1:11434";
    case "gemini": return "Google Gemini";
    case "managed": return "Latham-managed AI (speech and page-target selection only)";
  }
}
export function speechProviderLabel(provider: SpeechProviderId): string {
  switch (provider) {
    case "cohere_nano": return "Cohere Transcribe 2 Nano";
    case "whisper_cpp": return "Whisper.cpp";
    case "gemini_live": return "Gemini Live";
    case "managed": return "Managed speech preview";
  }
}
export function reasoningProviderLabel(provider: ReasoningProviderId): string {
  switch (provider) {
    case "deterministic": return "Deterministic commands";
    case "local_managed": return "Local AI (Managed)";
    case "ollama": return "Local Ollama";
    case "gemini": return "Google Gemini";
    case "managed": return "Managed reasoning preview";
  }
}
export function speechProviderStatus(provider: SpeechProviderId, status: { keyStored: boolean; managedSignedIn: boolean; whisperExecutable?: string; whisperModel?: string; localModel?: string }): string {
  switch (provider) {
    case "cohere_nano": return "Local Cohere speech uses the installed model · run a voice test to verify availability.";
    case "whisper_cpp":
      if (!status.whisperExecutable?.trim() || !status.whisperModel?.trim()) return "Setup required · choose whisper-cli.exe and a Whisper model.";
      return status.localModel?.startsWith("Model ready") ? "Verified when checked · local Whisper model and runtime are available." : "Paths saved · run Check saved local model to verify availability.";
    case "gemini_live": return status.keyStored ? "Gemini key saved · run a voice test to verify availability." : "Gemini API key required.";
    case "managed": return status.managedSignedIn ? "Managed session saved · run a voice test to verify availability." : "Managed sign-in required.";
  }
}
export function reasoningProviderStatus(provider: ReasoningProviderId, status: { keyStored: boolean; managedSignedIn: boolean; ollamaModel?: string }): string {
  switch (provider) {
    case "deterministic": return "Ready for exact commands offline · complex requests need another reasoning provider.";
    case "local_managed": return "Managed local AI · runs on-device with no cloud fallback.";
    case "ollama": return `${status.ollamaModel || "Local model"} saved · run the decision test to verify Ollama availability.`;
    case "gemini": return status.keyStored ? "Gemini key saved · run the decision test to verify availability." : "Gemini API key required.";
    case "managed": return status.managedSignedIn ? "Managed session saved · page-target selection only; universal computer tasks are unavailable." : "Managed sign-in required.";
  }
}
export function providerPersistenceMessage(code: string): string {
  if (code === "provider_settings_migration_failed") return "Settings were migrated for this session, but the migration could not be saved. Original files and permissions were preserved. Check storage access and save your settings again.";
  if (code === "provider_settings_persist_failed") return "Settings could not be saved. Previous saved settings and permissions were preserved. Check storage access and try again.";
  return "";
}
export function computerAgreementPrivacy(provider: ReasoningProviderId): string {
  switch (provider) {
    case "deterministic": return "Deterministic commands run locally without an AI reasoning model. Multi-step requests wait for Gemini or local AI to be enabled in Settings.";
    case "local_managed": return "Complex AI tasks share visible app text and field values with your managed local AI model on this PC.";
    case "ollama": return "Complex AI tasks share visible app text and field values with your local Ollama model at 127.0.0.1:11434.";
    case "gemini": return "Complex AI tasks share visible app text and field values with Google Gemini.";
    case "managed": return "Managed AI supports speech and page-target selection only; universal computer tasks wait until you enable Gemini or local AI in Settings.";
  }
}
export function computerImagePrivacy(provider: ReasoningProviderId): string {
  switch (provider) {
    case "deterministic": return "Window images stay on this device; no AI reasoning model receives them.";
    case "local_managed": return "Window images stay on this device; managed local AI uses text labels only.";
    case "ollama": return "Ollama can process an image of the active window locally.";
    case "gemini": return "Gemini can receive an image of the active window.";
    case "managed": return "Managed AI does not receive window images for universal computer tasks.";
  }
}
export function visionPrivacyDisclosure(provider: ReasoningProviderId, imagesAllowed: boolean): string {
  if (!imagesAllowed) return "Window images are off (default).";
  switch (provider) {
    case "local_managed":
    case "ollama":
      return "Window images stay on this device (On-Device Vision). Coordinate clicks still require separate confirmation.";
    case "gemini":
      return "Permitted active window images go to Google Gemini (Cloud Vision). Coordinate clicks still require separate confirmation.";
    case "deterministic":
    case "managed":
      return "Window images are not sent to a vision model with this reasoning provider.";
  }
}
export type PrivacyBannerTone = "local" | "hybrid" | "cloud";
export type PrivacyBanner = { tone: PrivacyBannerTone; headline: string; detail: string };

export function privacySummaryBanner(
  settings: Pick<ProviderSettings, "speechProvider" | "reasoningProvider">,
  managedOrigin = "the managed service",
  options?: { imagesAllowed?: boolean }
): PrivacyBanner {
  const localSpeech = settings.speechProvider === "cohere_nano" || settings.speechProvider === "whisper_cpp";
  const cloudReasoning = settings.reasoningProvider === "gemini" || settings.reasoningProvider === "managed";
  const speechDest = settings.speechProvider === "managed" ? `${managedOrigin} (Google Gemini)` : "Google Gemini";
  const reasoningDest = settings.reasoningProvider === "managed" ? `${managedOrigin} (Google Gemini)` : "Google Gemini";
  const visionSuffix = options?.imagesAllowed
    ? ` ${visionPrivacyDisclosure(settings.reasoningProvider, true)}`
    : "";

  if (localSpeech && settings.reasoningProvider === "deterministic") {
    return {
      tone: "local",
      headline: "100% On-Device · Audio and window context never leave your PC.",
      detail: `Speech recognition and exact deterministic commands run locally without cloud fallback.${visionSuffix}`
    };
  }
  if (localSpeech && settings.reasoningProvider === "local_managed") {
    return {
      tone: "local",
      headline: "100% On-Device · Audio and window context stay on your PC.",
      detail: `Speech recognition and managed local AI reasoning run on this PC without cloud fallback.${visionSuffix}`
    };
  }
  if (localSpeech && settings.reasoningProvider === "ollama") {
    return {
      tone: "local",
      headline: "100% On-Device · Audio and window context stay on your PC.",
      detail: `Speech recognition and local Ollama reasoning run on this PC without cloud fallback.${visionSuffix}`
    };
  }
  if (localSpeech && cloudReasoning) {
    return {
      tone: "hybrid",
      headline: `Hybrid · Speech audio stays on your PC. Final text and active window labels go to ${reasoningDest}.`,
      detail: `Speech audio stays on-device; only final text and permitted active window labels go to cloud reasoning.${visionSuffix}`
    };
  }
  if (!localSpeech && !cloudReasoning) {
    const baseDetail = settings.reasoningProvider === "local_managed"
      ? "Only active speech audio goes to the cloud; managed local AI reasoning stays on your PC."
      : settings.reasoningProvider === "ollama"
        ? "Only active speech audio goes to the cloud; Ollama reasoning stays on your PC."
        : "Only active speech audio goes to the cloud; deterministic commands run locally.";
    return {
      tone: "hybrid",
      headline: `Hybrid · Active speech audio goes to ${speechDest}. Window context stays on your PC.`,
      detail: `${baseDetail}${visionSuffix}`
    };
  }
  const combinedDest = settings.speechProvider === "managed" || settings.reasoningProvider === "managed"
    ? `${managedOrigin} and Google Gemini`
    : "Google Gemini";
  return {
    tone: "cloud",
    headline: `Cloud · Active speech audio, text, and active window labels go to ${combinedDest}.`,
    detail: `Active speech audio, final text, and permitted active window labels are processed in the cloud.${visionSuffix}`
  };
}

export function providerPrivacy(settings: Pick<ProviderSettings, "speechProvider" | "reasoningProvider">, managedOrigin = "the managed service"): string {
  const cloud = settings.speechProvider === "gemini_live" || settings.speechProvider === "managed" || settings.reasoningProvider === "gemini" || settings.reasoningProvider === "managed";
  const managed = settings.speechProvider === "managed" || settings.reasoningProvider === "managed";
  const usesGeminiKey = settings.speechProvider === "gemini_live" || settings.reasoningProvider === "gemini";
  return [
    speechPrivacy(settings.speechProvider, managedOrigin),
    reasoningPrivacy(settings.reasoningProvider, managedOrigin),
    cloud ? "Google's account terms and free-tier quotas apply." : "",
    managed ? `Managed routing needs explicit service consent${usesGeminiKey ? "" : " and does not use your saved Gemini key"}.` : "",
    "No cloud fallback.",
    "Field values, frames and screenshots are excluded from target selection."
  ].filter(Boolean).join(" ");
}
