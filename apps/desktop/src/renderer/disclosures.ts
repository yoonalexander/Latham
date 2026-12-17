import type { ProviderSettings, ReasoningProviderId, SpeechProviderId } from "../../../../packages/contracts/src/setup";

export function speechRoute(provider: SpeechProviderId): string {
  switch (provider) {
    case "gemini_live": return "Gemini cloud";
    case "whisper_cpp": return "local Whisper";
    case "cohere_nano": return "local Cohere (not yet available)";
    case "managed": return "Latham-managed";
  }
}
function speechPrivacy(provider: SpeechProviderId, managedOrigin: string): string {
  switch (provider) {
    case "gemini_live": return "Audio goes to Google Gemini.";
    case "whisper_cpp": return "Audio stays local with whisper.cpp.";
    case "cohere_nano": return "Audio stays local with Cohere Transcribe (not yet available).";
    case "managed": return `Audio goes to ${managedOrigin}, then Google Gemini.`;
  }
}
function reasoningPrivacy(provider: ReasoningProviderId, managedOrigin: string): string {
  switch (provider) {
    case "deterministic": return "Command decisions run locally without an AI reasoning model.";
    case "ollama": return "Candidate labels stay local with Ollama at 127.0.0.1:11434.";
    case "gemini": return "Candidate labels go to Google Gemini.";
    case "managed": return `Candidate labels go to ${managedOrigin}, then Google Gemini.`;
  }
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
