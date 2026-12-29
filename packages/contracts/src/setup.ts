import { record } from "./index";
import type { PageState } from "./browser";
import type { NativeState } from "./desktop";
import type { HandsfreeState } from "./handsfree";
import type { ComputerState } from "./computer";
import type { SpeechPreviewState } from "./speech-preview";
import type { VisualState, VisualRoute } from "./visual";
import type { WorkflowState, WorkflowGoal, WorkflowShortcut } from "./workflow";
import type { ManagedState } from "./managed";
import type { BrowserId, Trial } from "./compatibility";
import type { ModelStatus } from "./models";
import type { OnboardingOutcome, OnboardingState, OnboardingStep } from "./onboarding";

import { siteForPage } from "./sites";
export { sites } from "./sites";
// Cohere Transcribe 2 Nano supports all 14 languages above; automatic language
// detection ("auto") is NOT supported by the pinned runtime and is not
// advertised. Existing "auto" settings are migrated to "en" by
// parseProviderSettings() for backwards compatibility only.
// Whisper supports a smaller subset plus automatic detection; inspectLocalModel()
// validates against it independently for the whisper_cpp path.
export const speechLanguages = ["en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"] as const;
export const whisperLanguages = ["en", "es", "fr", "de", "it", "pt", "ko", "ja", "zh", "auto"] as const;
export type SpeechLanguage = (typeof speechLanguages)[number];
export type WhisperLanguage = (typeof whisperLanguages)[number];

// Cohere Nano advertises only explicit languages. Whisper advertises its own
// subset plus automatic detection. Gemini Live and managed speech are not
// limited to Whisper's subset: they accept every exposed language plus "auto".
// The renderer uses this same per-provider list for its language dropdown.
const autoSpeechLanguage = "auto" as const;
export function languagesForProvider(provider: SpeechProviderId): readonly string[] {
  switch (provider) {
    case "cohere_nano": return speechLanguages;
    case "whisper_cpp": return whisperLanguages;
    case "gemini_live":
    case "managed": return [...speechLanguages, autoSpeechLanguage];
  }
}
export const providerSettingsVersion = 3;
export const speechProviders = ["cohere_nano", "whisper_cpp", "gemini_live", "managed"] as const;
export type SpeechProviderId = (typeof speechProviders)[number];
export const reasoningProviders = ["deterministic", "local_managed", "ollama", "gemini", "managed"] as const;
export type ReasoningProviderId = (typeof reasoningProviders)[number];
export type ProviderSettings = { mode: "local" | "cloud" | "managed"; speechProvider: SpeechProviderId; reasoningProvider: ReasoningProviderId; microphoneId: string; whisperExecutable: string; whisperModel: string; ollamaModel: string; speechLanguage: string; speechVocabulary: string; speechThreads: number; speechStyle: "verbatim" | "clean" };
export const providerDefaults: ProviderSettings = { mode: "local", speechProvider: "cohere_nano", reasoningProvider: "deterministic", microphoneId: "", whisperExecutable: "", whisperModel: "", ollamaModel: "qwen2.5:1.5b", speechLanguage: "en", speechVocabulary: "", speechThreads: 2, speechStyle: "verbatim" };
export type Candidate = { id: string; label: string; role: string };
export type Selection = { candidateId: string | null };
export type ChromeCommand = { kind: "new_tab" | "next_tab" | "previous_tab" | "back" | "forward" } | { kind: "navigate"; url: string };
export type ReasoningHardwareState = {
  totalRamMb: number;
  vulkanAvailable: boolean;
  tier: "compact" | "standard" | "unsupported";
  componentId: string | null;
  reason: string;
};
export type SetupState = {
  speechPreview: SpeechPreviewState;
  computer: ComputerState;
  browser: BrowserId;
  browserChoices: { id: BrowserId; label: string; installed: boolean }[];
  providerSettingsLocked: boolean;
  providerSettingsPersistenceError: string;
  providerSettingsNotice: string;
  evaluation: { trials: Trial[]; locked: boolean };
  managed: ManagedState;
  canImportEnvironmentKey: boolean;
  canInsertTranscript: boolean;
  canInsertDesktopTranscript: boolean;
  desktop: NativeState;
  handsfree: HandsfreeState;
  visual: VisualState;
  workflow: WorkflowState;
  shortcuts: WorkflowShortcut[];
  shortcutStorageAvailable: boolean;
  shortcutStorageLocked: boolean;
  localModel: string;
  model: ModelStatus;
  reasoningModel: ModelStatus;
  reasoningHardware: ReasoningHardwareState;
  visionModel: { base: ModelStatus; mmproj: ModelStatus };
  onboarding: OnboardingState;
  settings: ProviderSettings; keyStored: boolean; vaultAvailable: boolean;
  voice: "idle" | "recording" | "transcribing" | "testing"; transcript: string; error: string; notice: string;
  chromeConnected: boolean; chromeActive: boolean; chromeFenceConfirmed: boolean; chromeNeedsReview: boolean; chromeResult: string; extensionId: string;
  sites: { origin: string; name: string; consent: boolean; chromeGranted: boolean; effective: boolean }[];
  page: PageState;
};
export interface SetupBridge {
  voiceFrame(id: number, sequence: number, pcm: ArrayBuffer): void;
  rendererReady(): Promise<void>;
  computerConfigure(options: unknown): Promise<void>;
  computerDisable(): Promise<void>;
  computerRun(goal: string): Promise<void>;
  computerReview(): Promise<void>;
  computerReconcile(): Promise<void>;
  computerUnblock(origin: string): Promise<void>;
  selectCompanionTarget(target: "computer" | "chrome" | "desktop"): Promise<void>;
  showCompanion(): Promise<void>;
  talkFromCompanion(): Promise<void>;
  chooseBrowser(browser: BrowserId): Promise<void>;
  addEvaluation(trial: Trial): Promise<void>;
  clearEvaluation(): Promise<void>;
  managedSignIn(input: { origin: string; invite: string; consent: string }): Promise<void>;
  managedAccount(operation: "refresh" | "sign_out" | "cancel" | "delete" | "forget"): Promise<void>;
  state(): Promise<SetupState>;
  save(settings: ProviderSettings): Promise<void>;
  key(value: string): Promise<void>;
  removeKey(): Promise<void>;
  importEnvironmentKey(): Promise<void>;
  testDecision(): Promise<Selection>;
  beginTurn(): Promise<number>;
  finishTurn(id: number, pcm: ArrayBuffer): Promise<void>;
  cancelTurn(): Promise<void>;
  clearTranscript(): Promise<void>;
  startHandsfree(config: { target: "computer" | "chrome" | "desktop"; wake: boolean }): Promise<string>;
  handsfreeFrame(id: string, sequence: number, pcm: ArrayBuffer): void;
  handsfreeFailure(id: string): Promise<void>;
  checkLocalModel(): Promise<void>;
  modelStatus(componentId?: string): Promise<ModelStatus>;
  modelInstall(componentId: string): Promise<ModelStatus>;
  modelCancel(): Promise<{ cancelled: boolean }>;
  modelRepair(componentId: string): Promise<ModelStatus>;
  modelRemove(componentId: string): Promise<ModelStatus>;
  onboardingProgress(step: OnboardingStep): Promise<OnboardingState>;
  onboardingComplete(outcome?: OnboardingOutcome): Promise<OnboardingState>;
  onboardingVoiceLater(): Promise<OnboardingState>;
  visualPermission(allowed: boolean): Promise<void>;
  visualFind(query: { text: string; route: VisualRoute; model: string }): Promise<void>;
  visualHighlight(id: string): Promise<void>;
  visualOpen(): Promise<void>;
  prepareWorkflow(goal: WorkflowGoal): Promise<void>;
  runWorkflow(previewId: string): Promise<void>;
  cancelWorkflow(): Promise<void>;
  saveWorkflowShortcut(name: string, id: string | null): Promise<void>;
  deleteWorkflowShortcut(id: string): Promise<void>;
  clearWorkflowShortcuts(): Promise<void>;
  chromeResume(): Promise<void>;
  reconcileChrome(): Promise<void>;
  chromeRun(command: string): Promise<void>;
  insertTranscript(mode: "append" | "replace"): Promise<void>;
  prepareDictation(): Promise<void>;
  desktopPermission(approved: boolean, denied: boolean): Promise<void>;
  desktopScan(): Promise<void>;
  desktopOpen(): Promise<void>;
  desktopPrepare(windowId: string): Promise<void>;
  desktopRun(command: string): Promise<void>;
  desktopInsertTranscript(mode: "append" | "replace"): Promise<void>;
  desktopReconcile(): Promise<void>;
  revoke(origin: string): Promise<void>;
  installHost(): Promise<void>;
  launchBrowser(): Promise<void>;
  checkUpdate(optIn: boolean, manifest?: unknown): Promise<{ status: string; version?: string; error?: string }>;
  subscribe(listener: (state: SetupState) => void): () => void;
}
export type ProviderSettingsMigration = "cohere_auto_language";
export type ProviderSettingsContext = { version?: 1 | 2 | 3; computerRoute?: "cloud" | "local"; isMigration?: boolean; migrations?: ProviderSettingsMigration[] };
export function parseProviderSettings(input: unknown, context: ProviderSettingsContext = {}): ProviderSettings {
  const version = context.version ?? providerSettingsVersion;
  if (version !== 1 && version !== 2 && version !== 3) throw new Error("unsupported_settings_version");
  if (!record(input) || Object.keys(input).some(key => !Object.keys(providerDefaults).includes(key)) || !["local", "cloud", "managed"].includes(String(input.mode))) throw new Error("invalid_settings");
  // Migrate the smaller Phase 1–3 settings without starting a microphone session.
  const value: Record<string, unknown> = { speechLanguage: "en", speechVocabulary: "", speechThreads: 2, speechStyle: "verbatim", ...input };
  for (const key of ["microphoneId", "whisperExecutable", "whisperModel", "ollamaModel"]) if (typeof value[key] !== "string" || (value[key] as string).length > 1024) throw new Error("invalid_settings");
  if (!/^[a-zA-Z0-9_.:/-]{1,100}$/.test(value.ollamaModel as string) || (value.ollamaModel as string).includes("cloud")) throw new Error("local_model_required");
  // Resolve the effective speech provider before language validation, including
  // legacy settings migration.
  const legacy = version < 3, mode = value.mode as ProviderSettings["mode"];
  const whisperPaths = (value.whisperExecutable as string).trim().length > 0 && (value.whisperModel as string).trim().length > 0;
  let speechProvider: unknown = value.speechProvider;
  if (speechProvider === undefined && legacy) speechProvider = mode === "cloud" ? "gemini_live" : mode === "managed" ? "managed" : whisperPaths ? "whisper_cpp" : "cohere_nano";
  if (!speechProviders.includes(speechProvider as SpeechProviderId)) throw new Error(speechProvider === undefined ? "invalid_settings" : "invalid_speech_provider");
  const effectiveSpeechProvider = speechProvider as SpeechProviderId;

  // Validate language against the resolved provider's capability list. Cohere
  // Nano does not support automatic language detection: existing persisted
  // "auto" settings are migrated to "en" for backwards compatibility only.
  // New submissions of "auto" for Cohere Nano are rejected.
  let speechLanguage = value.speechLanguage as string;
  const languageList = languagesForProvider(effectiveSpeechProvider);
  if (effectiveSpeechProvider === "cohere_nano" && speechLanguage === "auto") {
    if (context.isMigration) {
      // Migration path only: existing persisted "auto" maps to "en".
      speechLanguage = "en";
      context.migrations?.push("cohere_auto_language");
    } else {
      throw new Error("invalid_speech_options");
    }
  }
  if (!languageList.includes(speechLanguage) || typeof value.speechVocabulary !== "string" || value.speechVocabulary.length > 400 || /[\x00-\x1f]/.test(value.speechVocabulary) || !Number.isInteger(value.speechThreads) || Number(value.speechThreads) < 1 || Number(value.speechThreads) > 4 || (value.speechStyle !== "verbatim" && value.speechStyle !== "clean")) throw new Error("invalid_speech_options");
  let reasoningProvider: unknown = value.reasoningProvider;
  if (reasoningProvider === undefined && legacy) reasoningProvider = mode === "cloud" ? "gemini" : mode === "managed" ? "managed" : context.computerRoute === "cloud" ? "gemini" : (value.ollamaModel as string).length > 0 ? "ollama" : "deterministic";
  if (!reasoningProviders.includes(reasoningProvider as ReasoningProviderId)) throw new Error(reasoningProvider === undefined ? "invalid_settings" : "invalid_reasoning_provider");
  return { mode, speechProvider: speechProvider as SpeechProviderId, reasoningProvider: reasoningProvider as ReasoningProviderId, microphoneId: value.microphoneId as string, whisperExecutable: value.whisperExecutable as string, whisperModel: value.whisperModel as string, ollamaModel: value.ollamaModel as string, speechLanguage, speechVocabulary: value.speechVocabulary, speechThreads: Number(value.speechThreads), speechStyle: value.speechStyle as "verbatim" | "clean" };
}
export function parseChromeCommand(input: unknown): ChromeCommand {
  if (typeof input !== "string" || input.length > 2048) throw new Error("unsupported_chrome_command");
  const text = input.trim().replace(/[.!]$/, "").toLowerCase();
  const commands: Record<string, ChromeCommand> = { "new tab": { kind: "new_tab" }, "next tab": { kind: "next_tab" }, "previous tab": { kind: "previous_tab" }, "go back": { kind: "back" }, "go forward": { kind: "forward" } };
  if (commands[text]) return commands[text];
  if (/^open /i.test(input.trim())) {
    const url = new URL(input.trim().slice(5));
    if (siteForPage(url.href) && url.href.length <= 2000) return { kind: "navigate", url: url.href };
  }
  throw new Error("unsupported_chrome_command");
}
