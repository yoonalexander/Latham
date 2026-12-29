import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { speechProviders, reasoningProviders, languagesForProvider, type ProviderSettings, type SpeechProviderId, type ReasoningProviderId, type SetupBridge, type SetupState } from "../../../../packages/contracts/src/setup";
import { MANAGED_MODEL_COMPONENT_ID, VISION_MODEL_COMPONENT_IDS, type ModelStatus } from "../../../../packages/contracts/src/models";
import type { OnboardingStep } from "../../../../packages/contracts/src/onboarding";
import { DesktopPanel } from "./desktop";
import { HandsfreePanel } from "./handsfree";
import { VisualPanel } from "./visual";
import { WorkflowPanel } from "./workflow";
import { ManagedPanel } from "./managed";
import { CompatibilityPanel } from "./compatibility";
import { ComputerPanel, ComputerStart } from "./computer";
import { OnboardingWizard } from "./onboarding";
import { providerPrivacy, privacySummaryBanner, commandGrammarLanguageDisclosure, speechProviderLabel, reasoningProviderLabel, speechProviderStatus, reasoningProviderStatus, providerPersistenceMessage } from "./disclosures";
import { browsers, type BrowserId } from "../../../../packages/contracts/src/compatibility";
import { workflowActive } from "../../../../packages/contracts/src/workflow";
declare global { interface Window { setup: SetupBridge } }
type Recording = { id: number; sequence: number; stream?: MediaStream; context?: AudioContext; node?: ScriptProcessorNode; chunks: Int16Array[]; samples: number; timer?: ReturnType<typeof setTimeout> };
const settingsPages = ["General", "Voice", "App access", "Shortcuts", "Advanced settings"] as const;
export type SettingsPage = typeof settingsPages[number];
const onboardingStepLabels: Record<OnboardingStep, string> = {
  welcome: "Welcome",
  voice: "Choose voice engine",
  preparing: "Prepare voice engine",
  microphone: "Microphone setup",
  ready: "Ready and first command",
  "intelligent-control": "Intelligent control",
  complete: "Complete"
};
function onboardingErrorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : "";
  if (message.includes("onboarding_agreement_required")) return "Enable Latham in General to accept the first-run agreement.";
  if (message.includes("onboarding_speech_required")) return "Voice is not ready yet. Finish voice setup, or choose Set up voice later.";
  if (message.includes("onboarding_persist_failed")) return "Setup progress could not be saved. Check Windows storage access and try again.";
  if (message.includes("onboarding_corrupt") || message.includes("onboarding_version_unsupported")) return "Saved setup progress could not be read safely. Check the Windows recovery guide.";
  return "Could not update setup progress. Try again.";
}

function modelStorageSummary(status: ModelStatus): string {
  const size = `${(status.expectedBytes / 1_000_000).toFixed(1)} MB`;
  switch (status.state) {
    case "installed": return `On-device voice: Ready (${size})`;
    case "bundled": return `On-device voice: Ready · Included offline (${size})`;
    case "missing": return `On-device voice: Not downloaded (${size} one-time download)`;
    case "downloading": {
      const percent = status.progress && status.expectedBytes > 0 ? Math.max(0, Math.min(100, Math.round(status.progress.receivedBytes / status.expectedBytes * 100))) : 0;
      return `On-device voice: Downloading (${percent}%)`;
    }
    case "verifying": return "On-device voice: Verifying cryptographic integrity…";
    case "removing": return "On-device voice: Removing downloaded model…";
    case "corrupt": return `On-device voice: Needs repair (${status.error || "model_corrupt"})`;
    case "failed": return `On-device voice: Unavailable (${status.error || "model_io_error"})`;
    case "unsupported": return `On-device voice: Unsupported on this PC (${status.error || "model_unsupported_hardware"})`;
  }
}
function modelActionError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : "";
  const match = raw.match(/\bmodel_[a-z_]+\b/);
  return match ? `Could not update voice model (${match[0]}).` : "Could not update voice model. Try again.";
}

export function SetupPanel({ fixtureControls, onOnboardingGateChange }: { fixtureControls: ReactNode; onOnboardingGateChange?: (gated: boolean) => void }) {
  const [page, setPage] = useState<SettingsPage>("General");
  const [showSettingsWhileGated, setShowSettingsWhileGated] = useState(false);
  const pageContent = useRef<HTMLDivElement>(null);
  const focusPage = useRef(false);
  const gateChangeRef = useRef(onOnboardingGateChange);
  gateChangeRef.current = onOnboardingGateChange;
  const [state, setState] = useState<SetupState>();
  const [draft, setDraft] = useState<ProviderSettings>();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [key, setKey] = useState("");
  const [editingKey, setEditingKey] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);
  const [savingReasoning, setSavingReasoning] = useState(false);
  const [modelActionBusy, setModelActionBusy] = useState(false);
  const [updateStatus, setUpdateStatus] = useState("");
  const [modelActionNotice, setModelActionNotice] = useState("");
  const [modelActionFailure, setModelActionFailure] = useState("");
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [onboardingError, setOnboardingError] = useState("");
  const [microphone, setMicrophone] = useState<string>();
  const [error, setError] = useState("");
  const [command, setCommand] = useState("new tab");
  const savedSettings = useRef<ProviderSettings | null>(null);
  const dirty = !!state && !!draft && Object.keys(state.settings).some(key => state.settings[key as keyof ProviderSettings] !== draft[key as keyof ProviderSettings]);
  const recording = useRef<Recording | null>(null);
  const clean = (): Recording | null => { const current = recording.current; recording.current = null; if (current) { clearTimeout(current.timer); current.node?.disconnect(); current.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); }); void current.context?.close(); } return current; };
  const act = async (operation: () => Promise<unknown>): Promise<void> => {
    setError(""); try { await operation(); } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setError(code.includes("invalid_key") ? "Enter a valid Gemini API key." : code.includes("inspect_previous_result_first") ? "Inspect the last browser or editor result before switching browsers." : code.includes("executor_fence_unconfirmed") ? "The browser has not confirmed Stop. Reconnect it and try again." : "Could not complete that step. Check your settings and try again.");
    }
  };
  const showPage = (next: SettingsPage, focusContent = false): void => {
    if (next === page) return;
    if (recording.current) { clean(); void act(() => window.setup.cancelTurn()); }
    focusPage.current = focusContent;
    setPage(next);
    window.scrollTo(0, 0);
  };
  useEffect(() => {
    if (focusPage.current) pageContent.current?.focus({ preventScroll: true });
    focusPage.current = false;
  }, [page]);
  useEffect(() => {
    const receive = (next: SetupState): void => {
      const previous = savedSettings.current; savedSettings.current = next.settings;
      setDraft(current => {
        const merged = { ...next.settings };
        if (current && previous) {
          for (const key of Object.keys(previous) as (keyof ProviderSettings)[]) {
            if (current[key] !== previous[key]) Object.assign(merged, { [key]: current[key] });
          }
        }
        return merged;
      });
      setState(next);
      gateChangeRef.current?.(next.onboarding.gate === "onboarding");
      if (next.onboarding.gate !== "onboarding") setShowSettingsWhileGated(false);
      if (next.voice === "idle") clean();
    };
    const unsubscribe = window.setup.subscribe(receive);
    void window.setup.state().then(receive);
    const blur = (): void => { if (recording.current) { clean(); void window.setup.cancelTurn(); } };
    window.addEventListener("blur", blur);
    return () => { unsubscribe(); clean(); void window.setup.cancelTurn(); window.removeEventListener("blur", blur); };
  }, []);
  const finish = async (): Promise<void> => {
    const current = clean(); if (!current) return;
    const pcm = new Int16Array(current.samples); let offset = 0; for (const chunk of current.chunks) { pcm.set(chunk, offset); offset += chunk.length; }
    await act(() => window.setup.finishTurn(current.id, pcm.buffer));
  };
  const begin = async (): Promise<void> => {
    if (recording.current || !state || state.voice !== "idle" || dirty) return;
    setError("");
    const current: Recording = { id: -1, sequence: 0, chunks: [], samples: 0 }; recording.current = current;
    try {
      current.id = await window.setup.beginTurn(); if (recording.current !== current) { await window.setup.cancelTurn(); return; }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(state.settings.microphoneId ? { deviceId: { exact: state.settings.microphoneId } } : {}), channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false });
      if (recording.current !== current) { stream.getTracks().forEach(track => track.stop()); return; }
      current.stream = stream;
      stream.getAudioTracks().forEach(track => { track.onended = () => { clean(); setError("Microphone disconnected. This turn was cancelled."); void window.setup.cancelTurn(); }; });
      setDevices((await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === "audioinput"));
      const context = new AudioContext({ sampleRate: 16000 }); current.context = context;
      if (context.sampleRate !== 16000) throw new Error("unsupported_sample_rate");
      const source = context.createMediaStreamSource(stream), node = context.createScriptProcessor(2048, 1, 1); current.node = node;
      node.onaudioprocess = event => {
        if (recording.current !== current) return;
        const data = event.inputBuffer.getChannelData(0), count = Math.min(data.length, 16000 * 30 - current.samples), chunk = new Int16Array(count);
        for (let index = 0; index < count; index++) chunk[index] = Math.round(Math.max(-1, Math.min(1, data[index]!)) * 32767);
        current.chunks.push(chunk); current.samples += count;
        window.setup.voiceFrame(current.id, current.sequence++, chunk.buffer);
        if (current.samples >= 16000 * 30) void finish();
      };
      source.connect(node); node.connect(context.destination); await context.resume(); current.timer = setTimeout(() => void finish(), 30000);
    } catch (cause) {
      if (recording.current === current) { clean(); await window.setup.cancelTurn(); const name = (cause as Error).name; setError(name === "NotAllowedError" ? "Microphone permission denied. Enable it in Windows settings, then hold to talk again." : name === "NotFoundError" || name === "OverconstrainedError" ? "Selected microphone unavailable. Choose the system default or reconnect it." : "Microphone capture failed. No audio was transcribed."); }
    }
  };
  if (!state || !draft) return <main id="assistant-setup" tabIndex={-1} className="settings-loading">Loading settings…</main>;
  const patch = (value: Partial<ProviderSettings>): void => setDraft({ ...draft, ...value });
  const manualBusy = workflowActive(state.workflow.phase) || state.handsfree.phase !== "off" || state.visual.busy;
  const { whisperExecutable, whisperModel, microphoneId, speechProvider } = state.settings;
  const voiceReady = speechProvider === "gemini_live"
    ? state.keyStored
    : speechProvider === "whisper_cpp"
      ? !!(whisperExecutable && whisperModel)
      : speechProvider === "managed"
        ? state.managed.signedIn
        : state.model.state === "installed" || state.model.state === "bundled";
  const privacyBanner = privacySummaryBanner(state.settings, state.managed.origin || "the managed service", {
    imagesAllowed: state.computer.allowed && state.computer.images
  });
  const localSpeechActive = speechProvider === "cohere_nano" || speechProvider === "whisper_cpp";
  const saveReasoning = (next: ReasoningProviderId): void => {
    if (savingReasoning || next === state.settings.reasoningProvider) return;
    setSavingReasoning(true);
    void act(() => window.setup.save({ ...state.settings, reasoningProvider: next })).finally(() => setSavingReasoning(false));
  };
  const runModelAction = (operation: () => Promise<unknown>, successNotice: string): void => {
    if (modelActionBusy) return;
    setModelActionBusy(true);
    setModelActionNotice("");
    setModelActionFailure("");
    void operation()
      .then(() => setModelActionNotice(successNotice))
      .catch(cause => setModelActionFailure(modelActionError(cause)))
      .finally(() => setModelActionBusy(false));
  };
  const voiceProvider = speechProviderLabel(speechProvider), geminiConfigured = speechProvider === "gemini_live" && state.keyStored;
  const availability = { keyStored: state.keyStored, managedSignedIn: state.managed.signedIn };
  const speechStatus = speechProviderStatus(speechProvider, { ...availability, whisperExecutable, whisperModel, localModel: state.localModel });
  const reasoningStatus = reasoningProviderStatus(state.settings.reasoningProvider, { ...availability, ollamaModel: state.settings.ollamaModel });
  const draftSpeechStatus = speechProviderStatus(draft.speechProvider, { ...availability, whisperExecutable: draft.whisperExecutable, whisperModel: draft.whisperModel, localModel: dirty ? "" : state.localModel });
  const draftReasoningStatus = reasoningProviderStatus(draft.reasoningProvider, { ...availability, ollamaModel: draft.ollamaModel });
  const selectedMicrophone = microphone ?? microphoneId;
  const saveVoice = (operation: () => Promise<unknown>): void => {
    if (savingVoice) return;
    setSavingVoice(true);
    void act(operation).finally(() => setSavingVoice(false));
  };
  const onboardingOperation = (operation: () => Promise<unknown>): void => {
    if (onboardingBusy) return;
    setOnboardingBusy(true);
    setOnboardingError("");
    void operation().catch(cause => setOnboardingError(onboardingErrorMessage(cause))).finally(() => setOnboardingBusy(false));
  };
  const onboarding = state.onboarding;
  const onboardingRecoveryBlocked = onboarding.persistenceError === "onboarding_corrupt" || onboarding.persistenceError === "onboarding_version_unsupported";
  const onboardingDisabled = onboardingBusy || onboardingRecoveryBlocked || !state.computer.agreementAccepted;
  const openSettingsFromWizard = (targetPage?: SettingsPage): void => {
    if (targetPage) setPage(targetPage);
    setShowSettingsWhileGated(true);
    window.scrollTo(0, 0);
  };
  if (onboarding.gate === "onboarding" && !showSettingsWhileGated) {
    return <main id="assistant-setup" ref={pageContent} tabIndex={-1} className="onboarding-shell" aria-label="Latham setup">
      <OnboardingWizard state={state} onOpenSettings={openSettingsFromWizard} />
    </main>;
  }
  const connectGemini = (event: FormEvent): void => {
    event.preventDefault();
    if (!key.trim() || !state.vaultAvailable || state.providerSettingsLocked || manualBusy) return;
    saveVoice(async () => {
      await window.setup.key(key.trim());
      setKey("");
      await window.setup.save({ ...state.settings, speechProvider: "gemini_live" });
      setEditingKey(false);
    });
  };

  return <div className="settings-layout">
    <div className="settings-sidebar">
      <nav className="settings-rail" aria-label="Settings categories">
        {settingsPages.map(item => <button key={item} aria-current={page === item ? "page" : undefined} onClick={() => showPage(item)}>{item}</button>)}
      </nav>
    </div>
    <main id="assistant-setup" ref={pageContent} tabIndex={-1} className="settings-content" aria-label={`${page} settings`}>
    {onboarding.gate === "onboarding" && <section className="settings-card onboarding-gate onboarding-gate-banner" aria-label="Onboarding" data-testid="onboarding-gate">
      <div className="onboarding-gate-banner-head">
        <h2>Finish setting up Latham</h2>
        <p role="status">Current step: {onboardingStepLabels[onboarding.step]}.</p>
      </div>
      {onboarding.persistenceError === "onboarding_persist_failed" && <p className="error" role="alert">Setup progress could not be saved.{onboarding.recoveryRequired ? " Retry when storage access is available." : ""}</p>}
      {onboardingRecoveryBlocked && <p className="error" role="alert">Saved setup progress could not be read safely. Check the Windows recovery guide.</p>}
      {!state.computer.agreementAccepted && <p className="muted">Accept the first-run agreement by enabling Latham in General to continue.</p>}
      {onboardingError && <p className="error" role="alert">{onboardingError}</p>}
      <div className="setup-buttons">
        <button className="primary" onClick={() => { setShowSettingsWhileGated(false); window.scrollTo(0, 0); }}>Return to setup wizard</button>
        <button disabled={onboardingDisabled} onClick={() => onboardingOperation(() => window.setup.onboardingComplete())}>Finish setup</button>
        <button disabled={onboardingDisabled} onClick={() => onboardingOperation(() => window.setup.onboardingVoiceLater())}>Set up voice later</button>
      </div>
    </section>}
    {state.providerSettingsLocked && <p className="error" role="alert">Saved AI settings could not be read. See the Windows recovery guide.</p>}
      {state.providerSettingsNotice && <p className="mini" role="status" data-testid="provider-settings-notice">{state.providerSettingsNotice}</p>}
  {state.providerSettingsPersistenceError && <p className="error" role="alert" data-testid="provider-persistence-error">{providerPersistenceMessage(state.providerSettingsPersistenceError)}</p>}
    {(error || state.error) && <p className="error" role="alert">{error || state.error.replaceAll("_", " ")}</p>}
    <div className={`privacy-banner privacy-banner-${privacyBanner.tone}`} role="status" data-testid="privacy-summary-banner">
      <strong>{privacyBanner.headline}</strong>
      <span className="mini">{privacyBanner.detail}</span>
    </div>
    {page !== "General" && state.computer.needsReview && <div className="settings-recovery" role="status">
      Check the previous app result before starting another command. <button onClick={() => showPage("General", true)}>Review in General</button>
    </div>}

    <div hidden={page !== "General"}>
      <ComputerStart state={state} act={act} voiceReady={voiceReady} showVoice={() => showPage("Voice", true)} />
      <section className="settings-card" aria-labelledby="current-setup">
        <h3 id="current-setup">Current setup</h3>
        <dl className="settings-rows">
          <div><dt>Voice</dt><dd>{voiceProvider} · {speechStatus}</dd></div>
          <div><dt>Reasoning</dt><dd>{reasoningProviderLabel(state.settings.reasoningProvider)} · {reasoningStatus}</dd></div>
          <div><dt>Window images</dt><dd>{state.computer.allowed && state.computer.images ? "On" : "Off"}</dd></div>
        </dl>
        <p className="mini">{providerPrivacy(state.settings, state.managed.origin || "the managed service")}</p>
      </section>
      <section className="settings-card general-card" aria-label="AI Reasoning" data-testid="general-reasoning-card">
        <h3>AI Reasoning</h3>
        <label htmlFor="general-reasoning-mode">AI reasoning mode</label>
        <select
          id="general-reasoning-mode"
          aria-label="AI reasoning mode"
          value={state.settings.reasoningProvider}
          disabled={manualBusy || savingReasoning || state.providerSettingsLocked || state.voice !== "idle"}
          onChange={event => saveReasoning(event.target.value as ReasoningProviderId)}
        >
          <option value="deterministic">Basic commands only (offline)</option>
          <option value="local_managed">Local AI (Managed · on-device)</option>
          <option value="gemini">Cloud reasoning (Gemini)</option>
          <option value="ollama">Local reasoning (Ollama / Advanced)</option>
          {state.settings.reasoningProvider === "managed" && <option value="managed">Managed reasoning preview</option>}
        </select>
        {state.settings.reasoningProvider === "local_managed" && state.reasoningModel.state !== "installed" && state.reasoningModel.state !== "bundled" && (
          <>
            <p className="mini" role="status">
              Local AI reasoning model is not yet installed ({state.reasoningHardware.tier === "standard" ? "Standard" : "Compact"} tier,{" "}
              {Math.round(state.reasoningModel.expectedBytes / 1_000_000) >= 1000
                ? `${(state.reasoningModel.expectedBytes / 1_000_000_000).toFixed(1)} GB`
                : `${Math.round(state.reasoningModel.expectedBytes / 1_000_000)} MB`}). Nothing falls back to the cloud.
            </p>
            {state.reasoningHardware.tier !== "unsupported" && (
              <button
                className="settings-fit"
                disabled={modelActionBusy || manualBusy || state.reasoningModel.state === "downloading"}
                onClick={() => runModelAction(() => window.setup.modelInstall(state.reasoningModel.id), "Reasoning model downloaded and verified.")}
              >
                Download local reasoning model
              </button>
            )}
          </>
        )}
        {localSpeechActive && state.settings.reasoningProvider === "gemini" && (
          <p className="mini" role="status">Speech audio stays on your PC, while final transcripts and permitted active window labels are sent to Google Gemini for reasoning.</p>
        )}
        {state.settings.reasoningProvider === "gemini" && !state.keyStored && (
          <button className="settings-fit" onClick={() => showPage("Voice", true)}>Connect Gemini key</button>
        )}
        {state.settings.reasoningProvider === "ollama" && (
          <button className="settings-fit" onClick={() => showPage("Advanced settings", true)}>Configure Ollama in Advanced settings</button>
        )}
      </section>
      <section className="settings-card general-card" aria-label="Storage and model status" data-testid="model-storage-card">
        <h3>Storage &amp; Model Status</h3>
        <p role="status" data-testid="model-storage-summary">{modelStorageSummary(state.model)}</p>
        <p role="status" data-testid="reasoning-storage-summary">
          On-device reasoning ({state.reasoningHardware.tier === "unsupported" ? "Unavailable" : state.reasoningHardware.tier === "standard" ? "Standard · Vulkan" : "Compact · CPU"}):{" "}
          {state.reasoningModel.state === "installed" || state.reasoningModel.state === "bundled"
            ? "Ready"
            : state.reasoningModel.state === "downloading"
              ? "Downloading…"
              : state.reasoningModel.state === "unsupported"
                ? "Requires 6 GB+ RAM"
                : state.reasoningModel.state === "corrupt" || state.reasoningModel.state === "failed"
                  ? "Needs repair"
                  : "Not downloaded"}{" "}
          ·{" "}
          {Math.round(state.reasoningModel.expectedBytes / 1_000_000) >= 1000
            ? `${(state.reasoningModel.expectedBytes / 1_000_000_000).toFixed(1)} GB`
            : `${Math.round(state.reasoningModel.expectedBytes / 1_000_000)} MB`}
        </p>
        {(() => {
          const base = state.visionModel.base;
          const mmproj = state.visionModel.mmproj;
          const visionReady = (base.state === "installed" || base.state === "bundled") && (mmproj.state === "installed" || mmproj.state === "bundled");
          const visionDownloading = base.state === "downloading" || mmproj.state === "downloading";
          const visionNeedsRepair = base.state === "corrupt" || base.state === "failed" || mmproj.state === "corrupt" || mmproj.state === "failed";
          const visionSizeGb = ((base.expectedBytes + mmproj.expectedBytes) / 1_000_000_000).toFixed(2);
          return (
            <>
              <p role="status" data-testid="vision-storage-summary">
                On-device vision (opt-in · Vulkan recommended; CPU slower):{" "}
                {visionReady
                  ? "Ready"
                  : visionDownloading
                    ? "Downloading…"
                    : visionNeedsRepair
                      ? "Needs repair"
                      : "Not downloaded"}{" "}
                · ~{visionSizeGb} GB
              </p>
              <div className="setup-buttons">
                <button
                  disabled={modelActionBusy || manualBusy}
                  onClick={() => runModelAction(async () => {
                    await window.setup.modelStatus(VISION_MODEL_COMPONENT_IDS.base);
                    await window.setup.modelStatus(VISION_MODEL_COMPONENT_IDS.mmproj);
                  }, "Vision pack health checked.")}
                >
                  Check vision health
                </button>
                {!visionReady && !visionDownloading && (
                  <button
                    disabled={modelActionBusy || manualBusy}
                    onClick={() => runModelAction(async () => {
                      await window.setup.modelInstall(VISION_MODEL_COMPONENT_IDS.base);
                      await window.setup.modelInstall(VISION_MODEL_COMPONENT_IDS.mmproj);
                    }, "Vision pack downloaded and verified.")}
                  >
                    Download vision pack
                  </button>
                )}
                {(base.state === "installed" || mmproj.state === "installed") && (
                  <button
                    disabled={modelActionBusy || manualBusy}
                    onClick={() => runModelAction(async () => {
                      await window.setup.modelRemove(VISION_MODEL_COMPONENT_IDS.base);
                      await window.setup.modelRemove(VISION_MODEL_COMPONENT_IDS.mmproj);
                    }, "Downloaded vision pack removed.")}
                  >
                    Remove vision pack
                  </button>
                )}
              </div>
            </>
          );
        })()}
        <p className="mini">On-device voice, reasoning, and vision models are verified by SHA-256 and stored locally on this PC.</p>
        {modelActionNotice && <p className="mini" role="status" data-testid="model-storage-notice">{modelActionNotice}</p>}
        {modelActionFailure && <p className="error" role="alert" data-testid="model-storage-error">{modelActionFailure}</p>}
        <div className="setup-buttons">
          <button disabled={modelActionBusy || manualBusy} onClick={() => runModelAction(() => window.setup.modelStatus(MANAGED_MODEL_COMPONENT_ID), "Model health checked.")}>Check health</button>
          {state.model.state === "missing" && (
            <button className="primary" disabled={modelActionBusy || manualBusy} onClick={() => runModelAction(() => window.setup.modelInstall(MANAGED_MODEL_COMPONENT_ID), "Voice model downloaded and verified.")}>Download model</button>
          )}
          {(state.model.state === "failed" || state.model.state === "corrupt") && (
            <button className="primary" disabled={modelActionBusy || manualBusy} onClick={() => runModelAction(() => window.setup.modelRepair(MANAGED_MODEL_COMPONENT_ID), "Voice model repaired and verified.")}>Repair model</button>
          )}
          {state.model.state === "installed" && (
            <button disabled={modelActionBusy || manualBusy} onClick={() => runModelAction(() => window.setup.modelRemove(MANAGED_MODEL_COMPONENT_ID), "Downloaded voice model removed.")}>Remove downloaded model</button>
          )}
        </div>
        {state.reasoningHardware.tier !== "unsupported" && (
          <div className="setup-buttons">
            <button disabled={modelActionBusy || manualBusy} onClick={() => runModelAction(() => window.setup.modelStatus(state.reasoningModel.id), "Reasoning model health checked.")}>Check reasoning health</button>
            {state.reasoningModel.state === "missing" && (
              <button disabled={modelActionBusy || manualBusy} onClick={() => runModelAction(() => window.setup.modelInstall(state.reasoningModel.id), "Reasoning model downloaded and verified.")}>Download reasoning model</button>
            )}
            {state.reasoningModel.state === "downloading" && (
              <button disabled={manualBusy} onClick={() => void window.setup.modelCancel()}>Cancel reasoning download</button>
            )}
            {(state.reasoningModel.state === "failed" || state.reasoningModel.state === "corrupt") && (
              <button disabled={modelActionBusy || manualBusy} onClick={() => runModelAction(() => window.setup.modelRepair(state.reasoningModel.id), "Reasoning model repaired and verified.")}>Repair reasoning model</button>
            )}
            {state.reasoningModel.state === "installed" && (
              <button disabled={modelActionBusy || manualBusy} onClick={() => runModelAction(() => window.setup.modelRemove(state.reasoningModel.id), "Downloaded reasoning model removed.")}>Remove reasoning model</button>
            )}
          </div>
        )}
      </section>
    </div>

    <div hidden={page !== "Voice"}>
      <h2>Voice</h2>
      <fieldset className="manual-controls voice-settings" disabled={manualBusy || savingVoice}>
        <section className="settings-card setup-group" aria-label="Voice provider">
          <h3>Voice provider</h3>
          <p role="status" data-testid="speech-provider-status">{voiceProvider} · {speechStatus}</p>
          <button className="settings-fit" onClick={() => showPage("Advanced settings", true)}>Choose speech provider</button>
          {geminiConfigured && !editingKey ? <div className="setup-buttons">
            <button disabled={state.providerSettingsLocked} onClick={() => setEditingKey(true)}>Change key</button>
            <button onClick={() => saveVoice(() => window.setup.removeKey())}>Disconnect Gemini</button>
          </div> : <>
            <form className="quick-voice" onSubmit={connectGemini}>
              <label>Gemini API key<input type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} /></label>
              <p className="muted">Google Gemini processes your voice. Windows protects your saved key.</p>
              <div className="setup-buttons">
                <button type="submit" className="primary" disabled={!state.vaultAvailable || state.providerSettingsLocked || !key.trim()}>{geminiConfigured ? "Save key" : "Connect Gemini"}</button>
                {editingKey && <button type="button" onClick={() => { setEditingKey(false); setKey(""); }}>Cancel</button>}
              </div>
            </form>
            {state.keyStored && !geminiConfigured && <button className="settings-fit" disabled={state.providerSettingsLocked} onClick={() => saveVoice(() => window.setup.save({ ...state.settings, speechProvider: "gemini_live" }))}>Use saved Gemini key</button>}
          </>}
          {!state.vaultAvailable && <p className="muted">Windows credential protection is unavailable.</p>}
          {state.canImportEnvironmentKey && <details className="access-options">
            <summary>Development setup</summary>
            <button disabled={!state.vaultAvailable || state.providerSettingsLocked} onClick={() => saveVoice(async () => {
              await window.setup.importEnvironmentKey();
              await window.setup.save({ ...state.settings, speechProvider: "gemini_live" });
            })}>Import GEMINI_API_KEY from .env.local</button>
          </details>}
        </section>
        <section className="settings-card setup-group" aria-label="Microphone settings">
          <h3>Microphone</h3>
          <select aria-label="Microphone" value={selectedMicrophone} onChange={event => setMicrophone(event.target.value)}>
            <option value="">System default</option>
            {devices.map(device => <option key={device.deviceId} value={device.deviceId}>{device.label || "Microphone"}</option>)}
            {selectedMicrophone && !devices.some(device => device.deviceId === selectedMicrophone) && <option value={selectedMicrophone}>Saved microphone</option>}
          </select>
          <p className="muted">Microphone names appear after a voice test in Advanced settings.</p>
          {selectedMicrophone !== microphoneId && <button className="primary settings-fit" disabled={state.providerSettingsLocked || state.voice !== "idle"} onClick={() => saveVoice(async () => {
            await window.setup.save({ ...state.settings, microphoneId: selectedMicrophone });
            setMicrophone(undefined);
          })}>Save microphone</button>}
        </section>
      </fieldset>
    </div>

    <div hidden={page !== "App access"}>
      <h2>App access</h2>
      <fieldset className="manual-controls" disabled={manualBusy}>
        <ComputerPanel state={state} act={act} />
      </fieldset>
    </div>

    <div hidden={page !== "Shortcuts"}>
      <h2>Shortcuts</h2>
      <div className="settings-card">
        <dl className="settings-rows">
          <div><dt>Talk while pressed</dt><dd><kbd>Hold left + right mouse buttons</kbd></dd></div>
          <div><dt>Talk for one command</dt><dd><kbd>Ctrl + Alt + Space</kbd></dd></div>
          <div><dt>Stop</dt><dd><kbd>Ctrl + Alt + .</kbd></dd></div>
          <div><dt>Confirm a pending action</dt><dd><kbd>Ctrl + Alt + Enter</kbd></dd></div>
        </dl>
      </div>
    </div>

    <div hidden={page !== "Advanced settings"} className="advanced-settings-content">
      <h2>Advanced settings</h2>
    <fieldset className="manual-controls" disabled={manualBusy}>
    <div className="setup-grid">
      <div className="setup-group"><h3>1. Choose speech and reasoning providers</h3>
        <label htmlFor="speech-provider">Speech recognition provider</label>
        <select id="speech-provider" data-testid="speech-provider" value={draft.speechProvider} onChange={event => patch({ speechProvider: event.target.value as SpeechProviderId })}>{speechProviders.map(provider => <option key={provider} value={provider}>{speechProviderLabel(provider)}</option>)}</select>
        <p className="mini" role="status" data-testid="speech-provider-readiness">{draftSpeechStatus}</p>
        <label htmlFor="reasoning-provider">AI reasoning provider</label>
        <select id="reasoning-provider" data-testid="reasoning-provider" value={draft.reasoningProvider} onChange={event => patch({ reasoningProvider: event.target.value as ReasoningProviderId })}>{reasoningProviders.map(provider => <option key={provider} value={provider}>{reasoningProviderLabel(provider)}</option>)}</select>
        <p className="mini" role="status" data-testid="reasoning-provider-status">{draftReasoningStatus}</p>
        <p className="mini">{providerPrivacy(draft, state.managed.origin || "sign in below")}</p>
        {draft.speechProvider === "whisper_cpp" && <><label>whisper-cli.exe path<input value={draft.whisperExecutable} onChange={event => patch({ whisperExecutable: event.target.value })} spellCheck={false} /></label><label>Whisper English model path (base.en recommended)<input value={draft.whisperModel} onChange={event => patch({ whisperModel: event.target.value })} spellCheck={false} /></label></>}
        {draft.reasoningProvider === "ollama" && <label>Installed Ollama model<input value={draft.ollamaModel} onChange={event => patch({ ollamaModel: event.target.value })} /></label>}
        {(draft.speechProvider === "gemini_live" || draft.reasoningProvider === "gemini") && <button className="settings-fit" onClick={() => showPage("Voice", true)}>Manage Gemini key</button>}
        <details><summary>Speech recognition options</summary>
          <label>Speech language<select value={draft.speechLanguage} onChange={event => patch({ speechLanguage: event.target.value })}>{languagesForProvider(draft.speechProvider).map(language => <option key={language} value={language}>{language === "auto" ? "Detect language" : language}</option>)}</select></label>
          <p className="mini" role="status" data-testid="speech-grammar-disclosure">{commandGrammarLanguageDisclosure(draft.speechLanguage)}</p>
          <label>Vocabulary hints<input value={draft.speechVocabulary} disabled={draft.speechProvider === "cohere_nano"} maxLength={400} onChange={event => patch({ speechVocabulary: event.target.value })} /></label>
          {draft.speechProvider === "cohere_nano" && draft.speechVocabulary.trim() !== "" && (
            <div role="status">
              Cohere does not support vocabulary hints.
              <button type="button" onClick={() => patch({ speechVocabulary: "" })}>Clear incompatible vocabulary</button>
            </div>
          )}
          {draft.speechProvider === "whisper_cpp" && <label>Speech CPU threads<select value={draft.speechThreads} onChange={event => patch({ speechThreads: Number(event.target.value) })}>{[1, 2, 3, 4].map(threads => <option key={threads} value={threads}>{threads}</option>)}</select></label>}
          <p className="mini">{draft.speechProvider === "cohere_nano" ? "Cohere Transcribe 2 Nano performs speech recognition locally using an installed model. Select an explicit supported language. Automatic language detection and vocabulary hints are unavailable. The model can remain warm between transcription requests and unload when idle. Speech recognition never silently falls back to a cloud provider." : "English .en models require en. Other languages need separately installed multilingual weights. Hints can bias recognition; they never authorize an action. Two threads leave CPU room for the local stop detector. Whisper reloads its CLI per turn and releases it on cancellation."}</p>
          {draft.speechProvider === "whisper_cpp" && <><button disabled={dirty || state.voice !== "idle"} onClick={() => void act(() => window.setup.checkLocalModel())}>Check saved local model</button><p role="status">{state.localModel}</p></>}
        </details>
        <div className="setup-buttons"><button onClick={() => void act(() => window.setup.save(draft))}>Save AI setup</button><button disabled={state.voice !== "idle" || dirty} onClick={() => void act(() => window.setup.testDecision())}>Test saved decision setup</button></div>
        {dirty && <p className="mini" role="status">Unsaved AI setup changes. Save before recording; saving pauses current work.</p>}
      </div>
      <div className="setup-group"><h3>2. Test your voice</h3><p className="mini">{draft.speechProvider === "gemini_live" ? "Gemini streams words while you speak and finalizes on release." : "A provisional Windows caption appears while you speak and your chosen final transcription provider finalizes on release."} Interim words may change; only final words can run a command.</p>
        <button className="primary talk" disabled={dirty || state.voice === "testing" || state.voice === "transcribing"} onPointerDown={event => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); void begin(); }} onPointerUp={() => void finish()} onPointerCancel={() => { clean(); void window.setup.cancelTurn(); }} onKeyDown={event => { if ((event.key === " " || event.key === "Enter") && !event.repeat) { event.preventDefault(); void begin(); } }} onKeyUp={event => { if (event.key === " " || event.key === "Enter") { event.preventDefault(); void finish(); } }}>Hold to talk</button>
        <p role="status" data-testid="voice-status">Voice: {state.voice}</p><p className="mini" data-testid="speech-preview" aria-live="polite">{state.speechPreview.status === "final" ? "Final words" : draft.speechProvider === "gemini_live" ? "Gemini live transcript (may change)" : "Local live preview (may change)"}: {state.speechPreview.text || (state.speechPreview.status === "unavailable" ? draft.speechProvider === "gemini_live" ? "Live transcription unavailable. Check your key, quota and connection." : "Preview unavailable for the installed speech language; final transcription still works." : state.voice === "recording" ? "Listening…" : "Microphone off")}</p><label htmlFor="transcript-preview">Final transcript</label><textarea id="transcript-preview" readOnly value={state.transcript} rows={3} />
        <div className="setup-buttons"><button disabled={!state.transcript} onClick={() => setCommand(state.transcript)}>Use transcript as browser command</button><button onClick={() => { clean(); void act(() => window.setup.cancelTurn()); }}>Cancel / clear speech</button></div>
        <p className="mini">Dictation: {state.desktop.bound ? "ready for the selected Notepad editor" : state.page.dictation ? `ready for ${state.page.dictation}` : "not bound"}. Prepare Search or editor dictation first, then record and review your words.</p>
        <button disabled={dirty || !state.chromeConnected || state.chromeNeedsReview || state.page.busy || (!state.chromeActive && !state.chromeFenceConfirmed)} onClick={() => void act(() => window.setup.prepareDictation())}>Prepare Search dictation</button>
        {!!state.transcript && !state.canInsertTranscript && !state.canInsertDesktopTranscript && <p className="mini" role="status">This transcript has no current field binding. Prepare Search or editor dictation, then record again to insert it safely.</p>}
        <div className="setup-buttons"><button disabled={dirty || !state.canInsertTranscript || state.page.busy} onClick={() => void act(() => window.setup.insertTranscript("append"))}>Append transcript</button><button disabled={dirty || !state.canInsertTranscript || state.page.busy} onClick={() => void act(() => window.setup.insertTranscript("replace"))}>Replace field with transcript</button></div>
        <p className="mini" role="status">{state.notice}</p>
      </div>
      <div className="setup-group"><h3>3. Connect a browser</h3><label>Controlled browser<select value={state.browser} onChange={event => void act(() => window.setup.chooseBrowser(event.target.value as BrowserId))}>{state.browserChoices.map(browser => <option key={browser.id} value={browser.id}>{browser.label}{browser.installed ? "" : " (not found in standard locations)"}</option>)}</select></label><p className="mini">Register this build's host for {browsers[state.browser]}, load the supplied extension from that browser's developer extension screen, then choose Connect. Switching pauses and disconnects; approve sites separately in each browser. Use one browser profile at a time. No administrator access is needed.</p>
        <div className="setup-buttons"><button onClick={() => void act(() => window.setup.installHost())}>Register {browsers[state.browser]} host</button><button onClick={() => void act(() => window.setup.launchBrowser())}>Launch {browsers[state.browser]}</button><button disabled={!state.chromeConnected || state.chromeActive || !state.chromeFenceConfirmed || state.chromeNeedsReview} onClick={() => void act(() => window.setup.chromeResume())}>Start {browsers[state.browser]} session</button>{state.chromeNeedsReview && <button disabled={!state.chromeFenceConfirmed} onClick={() => void act(() => window.setup.reconcileChrome())}>I inspected Chrome · clear uncertain result</button>}</div>
        <p role="status">{browsers[state.browser]}: {state.chromeConnected ? state.chromeActive ? "Connected · Active" : state.chromeFenceConfirmed ? "Connected · Paused (fence confirmed)" : "Connected · Pause requested (fence unconfirmed)" : "Disconnected"}</p>
        <ul>{state.sites.map(site => <li key={site.origin}>{site.name}: {site.effective ? "Approved" : site.consent ? "Chrome grant missing / disconnected" : "Not approved"} <button disabled={!site.consent && !site.chromeGranted} onClick={() => void act(() => window.setup.revoke(site.origin))}>Revoke {site.name}</button></li>)}</ul>
        <p className="mini">Approve websites in the extension popup. Consent and Chrome's host grant are both required. Returning to a site retains approval; every restart starts paused.</p>
        <div className="setup-buttons">{["inspect page", "inspect frames", "focus Search", "start dictation", "undo dictation", "stop dictation"].map(action => <button key={action} disabled={!state.chromeActive || state.page.busy} onClick={() => void act(() => window.setup.chromeRun(action))}>{action}</button>)}</div>
        <form onSubmit={event => { event.preventDefault(); if (!dirty) void act(() => window.setup.chromeRun(command)); }}><label>Browser command<input value={command} onChange={event => setCommand(event.target.value)} maxLength={2000} /></label><button disabled={dirty || !state.chromeActive || state.page.busy} type="submit">Run browser command</button></form><p className="mini">inspect page · focus Search · start dictation · dictate music · correct that to piano · undo dictation · stop dictation · click Search · search music · scroll down · open first result (reviewed same-site links) · filter images (Google) · filter remote (USAJOBS) · inspect frames · open frame 1</p><p role="status" data-testid="chrome-result">{state.chromeResult}</p>
        <p role="status" data-testid="page-status">{state.page.status}{state.page.busy ? " · Working" : ""}</p>
        {state.page.last && <p className="mini" data-testid="page-result">{state.page.last.outcome}: {state.page.last.reason} ({state.page.last.elapsedMs} ms)</p>}
        {state.page.clarification.length > 0 && <div aria-label="Choose a matching target">{state.page.clarification.map((label, index) => <button key={index} onClick={() => void act(() => window.setup.chromeRun(`choose ${index + 1}`))}>{label}</button>)}</div>}
        <p className="mini">New catalog sites support public search and reviewed result navigation. Search fields there are focus-only; dictation remains limited to Google/YouTube. Inspect frames reads eligible same-origin frames only; open frame 1 opens one in the main tab. Closed components, account actions and applications remain unsupported.</p><details><summary>Supported controls on the last observed page</summary><ul>{state.page.targets.map((target, index) => <li key={index}>{target.name} · {target.role}</li>)}</ul></details>
      </div>
    </div>
    <ManagedPanel state={state} act={act} />
    <DesktopPanel state={state} dirty={dirty} act={act} />
    </fieldset>
    <HandsfreePanel state={state} dirty={dirty} />
    <VisualPanel state={state} act={act} />
    <WorkflowPanel state={state} dirty={dirty} />
    <CompatibilityPanel state={state} act={act} />
    <section className="setup-group settings-card" aria-label="Updates" data-testid="updates-panel">
      <h3>Updates</h3>
      <p className="mini">Updates are strictly opt-in and require both an Ed25519 manifest signature and a trusted Windows Authenticode signature. Nothing installs automatically.</p>
      <div className="setup-buttons">
        <button onClick={() => {
          setUpdateStatus("Checking…");
          void window.setup.checkUpdate(true).then(res => {
            if (res.status === "disabled") setUpdateStatus("Automatic update checks are disabled.");
            else if (res.status === "up_to_date") setUpdateStatus("You are on the latest verified release.");
            else if (res.status === "available") setUpdateStatus(`Signed update available: ${res.version}.`);
            else if (res.error === "release_key_untrusted") setUpdateStatus("Signed release updates are not enabled for this unsigned preview.");
            else setUpdateStatus(`Update check blocked: ${res.error ?? "unavailable"}.`);
          }).catch(() => setUpdateStatus("Update check unavailable."));
        }}>Check for signed updates</button>
      </div>
      {updateStatus && <p className="mini" role="status" data-testid="update-status">{updateStatus}</p>}
    </section>
      {fixtureControls}
    </div>
    </main>
  </div>;
}
