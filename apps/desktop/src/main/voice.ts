import { cloudTranscribe, localTranscribe, selectCandidate, wav, inspectLocalModel, requireSpeechEnergy } from "../../../../packages/speech/src/providers";
import { resolveSpeechMode } from "../../../../packages/speech/src/mode";
import { parseProviderSettings, type SetupState, type Candidate } from "../../../../packages/contracts/src/setup";
import { ProviderStore } from "./provider-store";
import type { ManagedClient } from "./managed-client";
import type { SpeechPreview } from "./speech-preview";
import type { LocalSpeechWorker } from "./local-speech-worker";
import type { LocalReasoningWorker } from "./local-reasoning-worker";
import { selectWithLocalManagedReasoning } from "./local-managed-reasoning";
import type { SpeechProviderId } from "../../../../packages/contracts/src/setup";

type TurnSpeechConfig = {
  speechProvider: SpeechProviderId;
  speechLanguage: string;
  speechVocabulary: string;
  speechStyle: "verbatim" | "clean";
  whisperExecutable: string;
  whisperModel: string;
  whisperThreads: number;
};

function speechConfigOf(settings: {
  speechProvider: SpeechProviderId;
  speechLanguage: string;
  speechVocabulary: string;
  speechStyle: "verbatim" | "clean";
  whisperExecutable: string;
  whisperModel: string;
  speechThreads: number;
}): TurnSpeechConfig {
  return {
    speechProvider: settings.speechProvider,
    speechLanguage: settings.speechLanguage,
    speechVocabulary: settings.speechVocabulary,
    speechStyle: settings.speechStyle,
    whisperExecutable: settings.whisperExecutable,
    whisperModel: settings.whisperModel,
    whisperThreads: settings.speechThreads,
  };
}

function sameSpeechConfig(a: TurnSpeechConfig | null, b: TurnSpeechConfig): boolean {
  return !!a && a.speechProvider === b.speechProvider && a.speechLanguage === b.speechLanguage &&
    a.speechVocabulary === b.speechVocabulary && a.speechStyle === b.speechStyle &&
    a.whisperExecutable === b.whisperExecutable && a.whisperModel === b.whisperModel && a.whisperThreads === b.whisperThreads;
}

const managedErrors = ["managed_sign_in_required", "service_cancelled", "service_busy"];

const errors = new Set([...managedErrors, "authentication_failed", "quota_or_rate_limit", "provider_unavailable", "model_unavailable", "no_usable_transcript", "cohere_nano_unavailable", "reasoning_provider_required", "reasoning_worker_unavailable", "reasoning_worker_crashed", "reasoning_worker_timeout", "reasoning_worker_cancelled", "reasoning_worker_disposed", "reasoning_worker_invalid_response", "excluded_effect_blocked", "local_asr_setup_required", "local_asr_unavailable", "local_asr_failed", "local_model_required", "local_model_unavailable_or_invalid", "english_model_language_mismatch", "invalid_speech_options", "key_setup_required", "key_unavailable", "invalid_selection", "provider_abstained", "invalid_provider_response", "model_missing", "model_corrupt", "model_bundled_corrupt", "model_checksum_mismatch", "model_size_mismatch", "model_download_failed", "model_download_timeout", "model_network_error", "model_disk_space_insufficient", "model_runtime_missing", "model_runtime_incompatible", "model_runtime_integrity_failed", "model_storage_unavailable", "model_busy", "model_cancelled", "model_unsupported_platform", "model_worker_unconfirmed"]);
export class Voice {
  status: SetupState["voice"] = "idle";
  transcript = ""; error = ""; notice = "";
  localModel = "Local model not checked. No automatic download or model replacement.";
  private turn = 0;
  private controller = new AbortController();
  private recordingTimer: ReturnType<typeof setTimeout> | undefined;
  private previewOwned = false; private sequence = 0; private previewSamples = 0;
  // Speech configuration captured at begin() time; used to reject stale
  // audio if settings changed during capture or inference (provider switching
  // must never reroute an in-progress utterance to a different provider).
  private activeTurnConfig: TurnSpeechConfig | null = null;
  // The single worker inference this Voice currently owns (if any). Worker
  // cancellation is only requested when an active inference is being
  // invalidated; resetting Voice for a new recording must not cancel a warm worker.
  private activeInference: { turn: number; provider: SpeechProviderId } | undefined;
  constructor(readonly store: ProviderStore, private changed: () => void, private managed?: ManagedClient, private preview?: SpeechPreview, private speechWorker?: LocalSpeechWorker, private reasoningWorker?: LocalReasoningWorker) {}
  async prepareSession(): Promise<void> {
    const settings = this.store.settings;
    switch (settings.speechProvider) {
      case "cohere_nano": {
        if (!this.speechWorker) throw new Error("cohere_nano_unavailable");
        // Cohere Transcribe 2 Nano exposes no vocabulary/prompt API: disclose
        // unsupported vocabulary before inference rather than silently ignoring it.
        if (settings.speechVocabulary.trim().length > 0) throw new Error("unsupported_vocabulary");
        await this.speechWorker.warm();
        break;
      }
      case "whisper_cpp": inspectLocalModel(settings.whisperExecutable, settings.whisperModel, settings); break;
      case "gemini_live": this.store.key(); break;
      case "managed": if (!this.managed) throw new Error("managed_sign_in_required"); this.managed.ready(); break;
    }
  }
  checkLocalModel(): void {
    try { const s = this.store.settings, model = inspectLocalModel(s.whisperExecutable, s.whisperModel, s); this.localModel = `Model ready · ${Math.round(model.bytes / 1048576)} MiB · ${model.englishOnly ? "English only" : "multilingual weights"} · ${model.language} · ${model.threads} CPU threads. Loaded only during a turn.`; }
    catch (error) { this.localModel = `Model unavailable: ${(error as Error).message}. Check the saved model/runtime and language.`; }
    this.changed();
  }
  cancel(notify = true, clearPreview = true, cancelInferenceWorker = true): void {
    clearTimeout(this.recordingTimer);
    const inference = this.activeInference;
    this.activeInference = undefined;
    // Invalidate Voice state synchronously before any asynchronous cancellation.
    this.turn++;
    this.controller.abort();
    this.controller = new AbortController();
    this.status = "idle";
    this.transcript = "";
    this.previewOwned = false;
    if (clearPreview) this.preview?.clear();
    if (notify) this.changed();
    this.activeTurnConfig = null;
    // Only an in-flight Cohere inference owns a worker cancellation request.
    // A plain idle recording reset (begin() calls cancel() to reinitialize
    // state) must not cancel a warm worker. Model mutation suppresses this
    // fire-and-forget cancel because releaseSpeechWorkerForMutation owns the
    // serialized cancel/unload/exit-confirmation boundary.
    if (cancelInferenceWorker && inference?.provider === "cohere_nano") this.cancelWorker();
  }
  private cancelWorker(): void {
    const worker = this.speechWorker;
    if (!worker) return;
    // Fire-and-forget within the worker's single-flight 250 ms fence; a
    // cancellation failure must never become an unhandled rejection or
    // overwrite newer Voice turn state.
    void worker.cancel("stop").catch(() => {});
  }
  save(value: unknown): void {
    const settings = parseProviderSettings(value);
    if (settings.speechProvider === "managed" || settings.reasoningProvider === "managed") {
      if (!this.managed) throw new Error("managed_sign_in_required");
      this.managed.ready();
    }
    // cancel() invalidates the active turn, clears the captured config, and
    // cancels an in-flight Cohere inference before the new settings commit.
    this.cancel();
    this.store.save(settings);
    this.error = "";
    this.localModel = "Settings changed · check the saved local model.";
    this.notice = "Settings saved. Run the decision test and record a short speech test.";
    this.changed();
  }
  begin(withPreview = true): number {
    if (this.store.settings.speechProvider === "managed") { if (!this.managed) throw new Error("managed_sign_in_required"); this.managed.ready(); }
    this.cancel(false, withPreview); this.status = "recording"; this.error = ""; this.notice = "Release to transcribe. Nothing runs automatically."; this.previewOwned = withPreview; this.sequence = this.previewSamples = 0; if (withPreview) this.preview?.start();
    this.recordingTimer = setTimeout(() => { this.cancel(); this.error = "recording_timeout"; this.changed(); }, 31000);
    this.changed();
    // Capture the speech configuration at the start of this turn so that a
    // provider or language change during capture cannot reroute the audio.
    this.activeTurnConfig = speechConfigOf(this.store.settings);
    return this.turn;
  }
  frame(id: unknown, sequence: unknown, pcm: unknown): void {
    if (id !== this.turn || this.status !== "recording" || !this.previewOwned) return;
    if (sequence !== this.sequence++ || !(pcm instanceof ArrayBuffer) || pcm.byteLength < 320 || pcm.byteLength > 8192 || pcm.byteLength % 2) { this.cancel(); return; }
    this.previewSamples += pcm.byteLength / 2; if (this.previewSamples > 16000 * 30) { this.cancel(); return; }
    this.preview?.push(Buffer.from(pcm));
  }
  async finish(id: unknown, pcm: unknown): Promise<void> {
    if (id !== this.turn || this.status !== "recording") return;
    clearTimeout(this.recordingTimer);
    const generation = this.turn, signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(60000)]);
    this.status = "transcribing"; this.changed();
    try {
      if (!(pcm instanceof ArrayBuffer)) throw new Error("invalid_audio");
      const bytes = new Uint8Array(pcm), audio = wav(bytes);
      const settings = this.store.settings;
      // Defense in depth: if the speech config changed since this turn began
      // (or was never captured), reject the audio - it must never be processed
      // by a different provider than the one that recorded it.
      if (!sameSpeechConfig(this.activeTurnConfig, speechConfigOf(settings))) {
        this.error = "invalid_speech_options";
        return;
      }
      // Provider-aware pre-model energy/silence gate. Existing providers
      // (whisper_cpp, gemini_live, managed) retain the 0.003 RMS floor;
      // Cohere Nano uses the more permissive 0.002 floor enforced inside
      // LocalSpeechWorker.transcribe() before inference, so Voice must not
      // apply a stricter 0.003 gate that would reject Cohere audio first.
      // This is an energy floor, not a full VAD: it does not reject every
      // non-speech signal.
      requireSpeechEnergy(bytes, settings.speechProvider === "cohere_nano" ? 0.002 : 0.003);
      const liveResult = this.preview?.complete(bytes);
      let text: string;
      switch (settings.speechProvider) {
        case "cohere_nano": {
          if (!this.speechWorker) throw new Error("cohere_nano_unavailable");
          // Commands always use Verbatim; Clean is an explicit dictation opt-in.
          // The settings test and hands-free paths are command transcription,
          // so resolveSpeechMode("command", ...) always returns "verbatim".
          const style = resolveSpeechMode("command", settings.speechStyle);
          const inference = { turn: generation, provider: "cohere_nano" as const };
          this.activeInference = inference;
          try {
            const result = await this.speechWorker.transcribe(bytes, { language: settings.speechLanguage, style, vocabulary: settings.speechVocabulary });
            // A cancelled or superseded turn never publishes a late inference result.
            if (signal.aborted || inference.turn !== this.turn) return;
            text = result.text;
          } finally {
            if (this.activeInference === inference) this.activeInference = undefined;
          }
          break;
        }
        case "whisper_cpp": text = await localTranscribe(audio, settings.whisperExecutable, settings.whisperModel, signal, settings); break;
        case "gemini_live": text = await (liveResult ?? cloudTranscribe(audio, this.store.key(), signal)); break;
        case "managed": text = await this.managedTranscribe(audio, signal); break;
      }
      if (generation === this.turn && !signal.aborted) { this.transcript = text; this.preview?.final(text); this.notice = "Final transcript. Review it, then insert into the prepared field or use it as an app command."; }
    } catch (error) { if (generation === this.turn) { this.preview?.clear(); this.error = signal.aborted ? "transcription_cancelled_or_timed_out" : errors.has((error as Error).message) ? (error as Error).message : "speech_failed"; } }
    finally { if (generation === this.turn) { this.status = "idle"; this.changed(); } }
  }
  async test(): Promise<{ candidateId: string | null }> {
    this.cancel(); const generation = this.turn, signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(60000)]); this.status = "testing"; this.error = ""; this.changed();
    try {
      const candidates = [{ id: "search", label: "Search", role: "button" }, { id: "cancel", label: "Cancel", role: "button" }];
      const provider = this.store.settings.reasoningProvider;
      let result: { candidateId: string | null };
      switch (provider) {
        case "deterministic": throw new Error("reasoning_provider_required");
        case "local_managed": {
          const outcome = await selectWithLocalManagedReasoning(this.reasoningWorker, "Choose the Search button", candidates, signal);
          result = { candidateId: outcome.kind === "select" ? outcome.candidateId : null };
          break;
        }
        case "managed": result = await this.managedSelect("Choose the Search button", candidates, signal); break;
        case "ollama": result = await selectCandidate({ mode: "local", model: this.store.settings.ollamaModel }, "Choose the Search button", candidates, signal); break;
        case "gemini": result = await selectCandidate({ mode: "cloud", key: this.store.key() }, "Choose the Search button", candidates, signal); break;
      }
      if (generation !== this.turn || signal.aborted) throw new Error("cancelled");
      if (result.candidateId !== "search") throw new Error("invalid_selection");
      this.notice = "Decision fixture passed: Search. No website content was sent and no action was executed."; return result;
    } catch (error) { if (generation === this.turn) this.error = signal.aborted ? "test_cancelled_or_timed_out" : errors.has((error as Error).message) ? (error as Error).message : "decision_test_failed"; return { candidateId: null }; }
    finally { if (generation === this.turn) { this.status = "idle"; this.changed(); } }
  }
  private managedTranscribe(audio: Uint8Array, signal: AbortSignal): Promise<string> {
    if (!this.managed) throw new Error("managed_sign_in_required"); return this.managed.transcribe(audio, signal);
  }
  private managedSelect(instruction: string, candidates: Candidate[], signal: AbortSignal): Promise<{ candidateId: string | null }> {
    if (!this.managed) throw new Error("managed_sign_in_required"); return this.managed.select(instruction, candidates, signal);
  }
}
