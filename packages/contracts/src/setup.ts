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

import { siteForPage } from "./sites";
export { sites } from "./sites";
export const speechLanguages = ["en", "es", "fr", "de", "it", "pt", "ko", "ja", "zh", "auto"] as const;
export const providerSettingsVersion = 3;
export const speechProviders = ["cohere_nano", "whisper_cpp", "gemini_live", "managed"] as const;
export type SpeechProviderId = (typeof speechProviders)[number];
export const reasoningProviders = ["deterministic", "ollama", "gemini", "managed"] as const;
export type ReasoningProviderId = (typeof reasoningProviders)[number];
export type ProviderSettings = { mode: "local" | "cloud" | "managed"; speechProvider: SpeechProviderId; reasoningProvider: ReasoningProviderId; microphoneId: string; whisperExecutable: string; whisperModel: string; ollamaModel: string; speechLanguage: string; speechVocabulary: string; speechThreads: number };
export const providerDefaults: ProviderSettings = { mode: "local", speechProvider: "cohere_nano", reasoningProvider: "deterministic", microphoneId: "", whisperExecutable: "", whisperModel: "", ollamaModel: "qwen2.5:1.5b", speechLanguage: "en", speechVocabulary: "", speechThreads: 2 };
export type Candidate = { id: string; label: string; role: string };
export type Selection = { candidateId: string | null };
export type ChromeCommand = { kind: "new_tab" | "next_tab" | "previous_tab" | "back" | "forward" } | { kind: "navigate"; url: string };
export type SetupState = {
  speechPreview: SpeechPreviewState;
  computer: ComputerState;
  browser: BrowserId;
  browserChoices: { id: BrowserId; label: string; installed: boolean }[];
  providerSettingsLocked: boolean;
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
  subscribe(listener: (state: SetupState) => void): () => void;
}
export type ProviderSettingsContext = { version?: 1 | 2 | 3; computerRoute?: "cloud" | "local" };
export function parseProviderSettings(input: unknown, context: ProviderSettingsContext = {}): ProviderSettings {
  const version = context.version ?? providerSettingsVersion;
  if (version !== 1 && version !== 2 && version !== 3) throw new Error("unsupported_settings_version");
  if (!record(input) || Object.keys(input).some(key => !Object.keys(providerDefaults).includes(key)) || !["local", "cloud", "managed"].includes(String(input.mode))) throw new Error("invalid_settings");
  // Migrate the smaller Phase 1–3 settings without starting a microphone session.
  const value: Record<string, unknown> = { speechLanguage: "en", speechVocabulary: "", speechThreads: 2, ...input };
  for (const key of ["microphoneId", "whisperExecutable", "whisperModel", "ollamaModel"]) if (typeof value[key] !== "string" || (value[key] as string).length > 1024) throw new Error("invalid_settings");
  if (!/^[a-zA-Z0-9_.:/-]{1,100}$/.test(value.ollamaModel as string) || (value.ollamaModel as string).includes("cloud")) throw new Error("local_model_required");
  if (!speechLanguages.includes(value.speechLanguage as typeof speechLanguages[number]) || typeof value.speechVocabulary !== "string" || value.speechVocabulary.length > 400 || /[\x00-\x1f]/.test(value.speechVocabulary) || !Number.isInteger(value.speechThreads) || Number(value.speechThreads) < 1 || Number(value.speechThreads) > 4) throw new Error("invalid_speech_options");
  const legacy = version < 3, mode = value.mode as ProviderSettings["mode"];
  const whisperPaths = (value.whisperExecutable as string).trim().length > 0 && (value.whisperModel as string).trim().length > 0;
  let speechProvider: unknown = value.speechProvider;
  if (speechProvider === undefined && legacy) speechProvider = mode === "cloud" ? "gemini_live" : mode === "managed" ? "managed" : whisperPaths ? "whisper_cpp" : "cohere_nano";
  if (!speechProviders.includes(speechProvider as SpeechProviderId)) throw new Error(speechProvider === undefined ? "invalid_settings" : "invalid_speech_provider");
  let reasoningProvider: unknown = value.reasoningProvider;
  if (reasoningProvider === undefined && legacy) reasoningProvider = mode === "cloud" ? "gemini" : mode === "managed" ? "managed" : context.computerRoute === "cloud" ? "gemini" : (value.ollamaModel as string).length > 0 ? "ollama" : "deterministic";
  if (!reasoningProviders.includes(reasoningProvider as ReasoningProviderId)) throw new Error(reasoningProvider === undefined ? "invalid_settings" : "invalid_reasoning_provider");
  return { mode, speechProvider: speechProvider as SpeechProviderId, reasoningProvider: reasoningProvider as ReasoningProviderId, microphoneId: value.microphoneId as string, whisperExecutable: value.whisperExecutable as string, whisperModel: value.whisperModel as string, ollamaModel: value.ollamaModel as string, speechLanguage: value.speechLanguage as string, speechVocabulary: value.speechVocabulary, speechThreads: Number(value.speechThreads) };
}
// Compatibility bridge for existing mode-based Settings and quick-connect actions until WP 11.3.4 exposes independent provider controls.
// Only provider fields still derived from the legacy mode/default pair move with a mode action; explicitly selected providers stay intact.
type ProviderSelection = Pick<ProviderSettings, "speechProvider" | "reasoningProvider">;
const hasWhisperPaths = (settings: Pick<ProviderSettings, "whisperExecutable" | "whisperModel">): boolean => settings.whisperExecutable.trim().length > 0 && settings.whisperModel.trim().length > 0;
export function legacyModeProviders(settings: Pick<ProviderSettings, "mode" | "whisperExecutable" | "whisperModel">): ProviderSelection {
  if (settings.mode === "cloud") return { speechProvider: "gemini_live", reasoningProvider: "gemini" };
  if (settings.mode === "managed") return { speechProvider: "managed", reasoningProvider: "managed" };
  return { speechProvider: hasWhisperPaths(settings) ? "whisper_cpp" : "cohere_nano", reasoningProvider: "ollama" };
}
function legacyModeControls(settings: ProviderSettings, field: keyof ProviderSelection): boolean {
  if (settings.speechProvider === providerDefaults.speechProvider && settings.reasoningProvider === providerDefaults.reasoningProvider) return true;
  const mapped = legacyModeProviders(settings);
  if (settings.mode === "local") return field === "speechProvider" ? settings.speechProvider === "whisper_cpp" || settings.speechProvider === "cohere_nano" : settings.reasoningProvider === "ollama";
  return settings[field] === mapped[field];
}
export function selectLegacyMode(settings: ProviderSettings, mode: ProviderSettings["mode"]): ProviderSettings {
  const next = { ...settings, mode }, mapped = legacyModeProviders(next);
  if (legacyModeControls(settings, "speechProvider")) next.speechProvider = mapped.speechProvider;
  if (legacyModeControls(settings, "reasoningProvider")) next.reasoningProvider = mapped.reasoningProvider;
  return next;
}
export function resolveLegacyModeSettings(input: ProviderSettings, previous: ProviderSettings): ProviderSettings {
  const whisperSetupChanged = input.mode === "local" && input.speechProvider === "cohere_nano" && hasWhisperPaths(input) && (previous.mode !== "local" || !hasWhisperPaths(previous) || input.whisperExecutable !== previous.whisperExecutable || input.whisperModel !== previous.whisperModel);
  if (input.mode !== previous.mode) {
    const next = { ...input }, mapped = legacyModeProviders(input);
    if (input.speechProvider === previous.speechProvider && legacyModeControls(previous, "speechProvider")) next.speechProvider = mapped.speechProvider;
    if (input.reasoningProvider === previous.reasoningProvider && legacyModeControls(previous, "reasoningProvider")) next.reasoningProvider = mapped.reasoningProvider;
    if (whisperSetupChanged) next.speechProvider = "whisper_cpp";
    return next;
  }
  // Fresh local setup saves previously empty whisper paths while the mode stays "local".
  if (input.mode === "local" && previous.mode === "local" && !hasWhisperPaths(previous) && hasWhisperPaths(input) && input.speechProvider === previous.speechProvider && input.reasoningProvider === previous.reasoningProvider && previous.speechProvider === providerDefaults.speechProvider && previous.reasoningProvider === providerDefaults.reasoningProvider) return selectLegacyMode(input, "local");
  // Gemini-to-local switching can save cohere_nano before the user enters valid whisper paths; activating those paths must select whisper.cpp.
  if (whisperSetupChanged) return { ...input, speechProvider: "whisper_cpp" };
  return input;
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
