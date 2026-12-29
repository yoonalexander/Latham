import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { MANAGED_MODEL_COMPONENT_ID } from "../../../../packages/contracts/src/models";
import type { OnboardingStep } from "../../../../packages/contracts/src/onboarding";
import type { SetupState } from "../../../../packages/contracts/src/setup";
import type { SettingsPage } from "./setup";

type Props = { state: SetupState; onOpenSettings(page?: SettingsPage): void };
type TestRecording = {
  id: number;
  context?: AudioContext;
  node?: ScriptProcessorNode;
  source?: MediaStreamAudioSourceNode;
  chunks: Int16Array[];
  samples: number;
  peak: number;
  timer?: ReturnType<typeof setTimeout>;
  finished: boolean;
};

function onboardingMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : "";
  if (message.includes("onboarding_persist_failed")) return "Setup progress could not be saved. Check Windows storage access and try again.";
  if (message.includes("onboarding_corrupt") || message.includes("onboarding_version_unsupported")) return "Saved setup progress could not be read safely. Check the Windows recovery guide.";
  if (message.includes("onboarding_agreement_required")) return "Accept the first-run agreement to continue.";
  if (message.includes("onboarding_speech_required")) return "Voice is not ready yet. Finish voice setup, or choose Set up voice later.";
  if (message.includes("onboarding_already_completed")) return "Setup is already complete.";
  if (message.includes("invalid_key")) return "That API key was rejected by Google. Check for typos or permissions in Google AI Studio.";
  return "Could not update setup progress. Try again.";
}

function modelErrorMessage(code: string | undefined): string {
  switch (code) {
    case "model_disk_space_insufficient": return "Latham needs free disk space on this drive to install the voice model. Free up space or choose Cloud recognition.";
    case "model_checksum_mismatch": return "The downloaded file failed security verification and was discarded. No untrusted file was installed.";
    case "model_network_error":
    case "model_download_timeout":
    case "model_download_failed": return "Download paused due to a connection interruption. Try again when you are online, or choose Cloud recognition.";
    case "model_unsupported_hardware":
    case "model_unsupported_platform": return "Your PC may not support the local voice model. Switch to Cloud recognition.";
    case "model_cancelled": return "Download cancelled. No partial model was installed.";
    default: return "The local voice engine could not be prepared. Try again or switch to Cloud recognition.";
  }
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function LathamMark({ className }: { className?: string }) {
  return <span className={"wizard-mark" + (className ? ` ${className}` : "")} aria-hidden="true"><i /><i /><i /></span>;
}

function StepHeader({ step, onOpenSettings, busy }: { step: OnboardingStep; onOpenSettings(page?: SettingsPage): void; busy: boolean }) {
  const labels: Partial<Record<OnboardingStep, string>> = {
    voice: "Step 2 of 5",
    preparing: "Step 3 of 5",
    microphone: "Step 4 of 5",
    ready: "Step 5 of 5",
    "intelligent-control": "Optional step"
  };
  return <header className="wizard-header">
    <span className="wizard-brand"><LathamMark /> Latham</span>
    <span className="wizard-header-actions">
      {labels[step] && <span className="wizard-step">{labels[step]}</span>}
      <button type="button" className="wizard-link wizard-open-settings" disabled={busy} onClick={() => onOpenSettings()}>Open Settings</button>
    </span>
  </header>;
}

export function OnboardingWizard({ state, onOpenSettings }: Props) {
  const { onboarding } = state;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const [voiceChoice, setVoiceChoice] = useState<"local" | "cloud">(state.settings.speechProvider === "gemini_live" ? "cloud" : "local");
  const [geminiKey, setGeminiKey] = useState("");
  const [geminiConsent, setGeminiConsent] = useState(false);
  const [geminiConnected, setGeminiConnected] = useState(state.settings.speechProvider === "gemini_live" && state.keyStored);
  const [modelBusy, setModelBusy] = useState(false);
  const [modelError, setModelError] = useState("");

  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMic, setSelectedMic] = useState(state.settings.microphoneId);
  const micStream = useRef<MediaStream | null>(null);
  const recording = useRef<TestRecording | null>(null);
  const [permission, setPermission] = useState<"idle" | "requesting" | "granted" | "denied">("idle");
  const [micMessage, setMicMessage] = useState("");
  const [micLevel, setMicLevel] = useState(0);
  const [micTesting, setMicTesting] = useState(false);
  const [heard, setHeard] = useState("");
  const [noSignal, setNoSignal] = useState(false);
  const [firstCommand, setFirstCommand] = useState("");

  const checkboxRef = useRef<HTMLInputElement>(null);
  const geminiConsentRef = useRef<HTMLInputElement>(null);
  const recoveryBlocked = onboarding.persistenceError === "onboarding_corrupt" || onboarding.persistenceError === "onboarding_version_unsupported";
  const persistFailed = onboarding.persistenceError === "onboarding_persist_failed";
  const agreementAccepted = state.computer.agreementAccepted;
  const step: OnboardingStep = !agreementAccepted ? "welcome" : onboarding.step === "complete" ? "welcome" : onboarding.step;
  const speechProvider = state.settings.speechProvider;
  const speechReady = speechProvider === "gemini_live"
    ? state.keyStored
    : speechProvider === "whisper_cpp"
      ? !!(state.settings.whisperExecutable.trim() && state.settings.whisperModel.trim())
      : speechProvider === "managed"
        ? state.managed.signedIn
        : state.model.state === "installed" || state.model.state === "bundled";
  const localModelReady = state.model.state === "installed" || state.model.state === "bundled";
  const cloudReady = speechProvider === "gemini_live" && state.keyStored;
  const onboardingDisabled = busy || recoveryBlocked;

  const previousAgreement = useRef(agreementAccepted);
  useEffect(() => {
    if (previousAgreement.current && !agreementAccepted) setChecked(false);
    previousAgreement.current = agreementAccepted;
  }, [agreementAccepted]);

  useEffect(() => {
    if (cloudReady) setGeminiConnected(true);
  }, [cloudReady]);

  const clearRecording = (): void => {
    const current = recording.current;
    recording.current = null;
    if (!current) return;
    clearTimeout(current.timer);
    current.node?.disconnect();
    current.source?.disconnect();
    void current.context?.close();
  };
  const stopStream = (): void => {
    micStream.current?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    micStream.current = null;
  };
  useEffect(() => () => {
    clearRecording();
    stopStream();
    void window.setup.cancelTurn().catch(() => {});
  }, []);

  const run = async (operation: () => Promise<unknown>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await operation(); }
    catch (cause) { setError(onboardingMessage(cause)); }
    finally { setBusy(false); }
  };
  const progress = (next: OnboardingStep): Promise<void> => run(() => window.setup.onboardingProgress(next));
  const voiceLater = (): Promise<void> => {
    clearRecording(); stopStream();
    return run(() => window.setup.onboardingVoiceLater());
  };
  const complete = (): Promise<void> => {
    clearRecording(); stopStream();
    return run(() => window.setup.onboardingComplete(speechReady ? "completed" : "voice_later"));
  };
  const start = (): void => {
    if (!checked) {
      checkboxRef.current?.focus();
      setError("Check the acknowledgement before continuing.");
      return;
    }
    void run(async () => {
      if (!state.computer.agreementAccepted) {
        await window.setup.computerConfigure({
          allowed: true,
          images: false,
          browserAllowed: false,
          route: state.computer.route,
          model: state.computer.model,
          deniedApps: state.computer.deniedApps
        });
      }
      await window.setup.onboardingProgress("voice");
    });
  };
  const installModel = (): void => {
    if (modelBusy) return;
    setModelBusy(true); setModelError("");
    void window.setup.modelInstall(MANAGED_MODEL_COMPONENT_ID)
      .then(async () => {
        if (state.settings.speechProvider !== "cohere_nano") {
          await window.setup.save({ ...state.settings, speechProvider: "cohere_nano" });
        }
      })
      .catch(() => setModelError("The local voice engine could not be installed. Check your connection and free disk space, then try again."))
      .finally(() => setModelBusy(false));
  };
  const cancelModel = (): void => {
    void window.setup.modelCancel().catch(() => setModelError("Could not cancel the model download."));
  };
  const connectGemini = (event: FormEvent): void => {
    event.preventDefault();
    if (!geminiConsent) {
      geminiConsentRef.current?.focus();
      setError("Confirm that active speech audio will be sent to Google Gemini when you connect.");
      return;
    }
    if (!geminiKey.trim() || !state.vaultAvailable || state.providerSettingsLocked) {
      setError(!state.vaultAvailable ? "Windows credential protection is unavailable." : "Enter your Gemini API key.");
      return;
    }
    void run(async () => {
      await window.setup.key(geminiKey.trim());
      await window.setup.save({ ...state.settings, speechProvider: "gemini_live" });
      setGeminiKey("");
      setGeminiConnected(true);
    });
  };
  const continueLocal = (): Promise<void> => run(async () => {
    if (state.settings.speechProvider !== "cohere_nano") await window.setup.save({ ...state.settings, speechProvider: "cohere_nano" });
    await window.setup.onboardingProgress("microphone");
  });
  const continueCloud = (): Promise<void> => progress("microphone");
  const backFromPreparing = (): void => {
    if (state.model.state === "downloading" || state.model.state === "verifying") cancelModel();
    void progress("voice");
  };

  const allowMicrophone = async (): Promise<void> => {
    setPermission("requesting"); setMicMessage("");
    let turnStarted = false;
    try {
      await window.setup.beginTurn();
      turnStarted = true;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMic ? { deviceId: { exact: selectedMic }, channelCount: 1, echoCancellation: true, noiseSuppression: true } : { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        video: false
      });
      try {
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === "audioinput");
        setMicDevices(devices);
      } finally {
        stream.getTracks().forEach(track => { track.onended = null; track.stop(); });
      }
      setPermission("granted");
      setMicMessage("Microphone access allowed. Nothing is recorded until you run a test.");
    } catch (cause) {
      stopStream();
      setPermission("denied");
      const name = (cause as Error).name;
      setMicMessage(name === "NotAllowedError"
        ? "Microphone access is blocked in Windows Privacy settings (Settings -> Privacy & security -> Microphone)."
        : name === "NotFoundError" || name === "OverconstrainedError"
          ? "Selected microphone unavailable. Choose the system default or reconnect it."
          : "Microphone access could not be started. Check Windows privacy settings and try again.");
    } finally {
      if (turnStarted) await window.setup.cancelTurn().catch(() => {});
    }
  };
  const startMicTest = async (): Promise<void> => {
    if (micTesting) return;
    setHeard(""); setNoSignal(false); setMicMessage(""); setPermission("requesting");
    try {
      const id = await window.setup.beginTurn();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMic ? { deviceId: { exact: selectedMic }, channelCount: 1, echoCancellation: true, noiseSuppression: true } : { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        video: false
      });
      stopStream();
      micStream.current = stream;
      stream.getAudioTracks().forEach(track => { track.onended = () => { stopMicrophone(); setPermission("idle"); setMicMessage("Microphone disconnected. Select it again or choose another device."); }; });
      setMicDevices((await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === "audioinput"));
      setPermission("granted");
      const context = new AudioContext({ sampleRate: 16000 });
      if (context.sampleRate !== 16000) { await context.close(); stopStream(); await window.setup.cancelTurn(); throw new Error("unsupported_sample_rate"); }
      const source = context.createMediaStreamSource(stream);
      const node = context.createScriptProcessor(2048, 1, 1);
      const current: TestRecording = { id, context, source, node, chunks: [], samples: 0, peak: 0, finished: false };
      recording.current = current;
      setMicTesting(true);
      const finish = async (): Promise<void> => {
        if (current.finished) return;
        current.finished = true;
        clearTimeout(current.timer);
        current.node?.disconnect(); current.source?.disconnect();
        if (recording.current === current) recording.current = null;
        void current.context?.close();
        stopStream();
        setMicTesting(false); setMicLevel(0);
        const pcm = new Int16Array(current.samples);
        let offset = 0;
        for (const chunk of current.chunks) { pcm.set(chunk, offset); offset += chunk.length; }
        if (current.peak < 0.002) setNoSignal(true);
        try {
          await window.setup.finishTurn(current.id, pcm.buffer);
          setHeard((await window.setup.state()).transcript);
        } catch {
          setMicMessage("The microphone captured audio, but the voice engine could not verify the test words. You can try again or check your voice setup.");
        }
      };
      node.onaudioprocess = event => {
        if (recording.current !== current || current.finished) return;
        const data = event.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let index = 0; index < data.length; index++) sum += data[index]! * data[index]!;
        const rms = Math.sqrt(sum / data.length);
        current.peak = Math.max(current.peak, rms);
        setMicLevel(rms);
        const count = Math.min(data.length, 64000 - current.samples);
        if (count > 0) {
          const chunk = new Int16Array(count);
          for (let index = 0; index < count; index++) chunk[index] = Math.round(Math.max(-1, Math.min(1, data[index]!)) * 32767);
          current.chunks.push(chunk); current.samples += count;
        }
        if (current.samples >= 64000) void finish();
      };
      source.connect(node); node.connect(context.destination);
      await context.resume();
      current.timer = setTimeout(() => void finish(), 5000);
    } catch (cause) {
      clearRecording();
      stopStream();
      setMicTesting(false); setMicLevel(0);
      const name = (cause as Error).name;
      if (name === "NotAllowedError") {
        setPermission("denied");
        setMicMessage("Microphone access is blocked in Windows Privacy settings (Settings -> Privacy & security -> Microphone).");
      } else {
        setMicMessage("Microphone test could not start. Select a device or allow microphone access, then try again.");
      }
      await window.setup.cancelTurn().catch(() => {});
    }
  };
  const stopMicrophone = (): void => {
    clearRecording(); stopStream();
    setMicTesting(false); setMicLevel(0);
    void window.setup.cancelTurn().catch(() => {});
  };
  const leaveMicrophone = (): Promise<void> => {
    stopMicrophone();
    return progress("voice");
  };
  const continueMicrophone = (): Promise<void> => {
    stopMicrophone();
    return run(async () => {
      if (selectedMic !== state.settings.microphoneId) await window.setup.save({ ...state.settings, microphoneId: selectedMic });
      await window.setup.onboardingProgress("ready");
    });
  };
  const testOpenNotepad = (): void => {
    setFirstCommand("Checking Notepad…");
    void window.setup.computerRun("Open Notepad")
      .then(() => setFirstCommand("Notepad opened! You're ready to use Latham."))
      .catch(() => setFirstCommand("Windows did not confirm Notepad opened. You can continue setup or try again."));
  };

  const alerts = <div className="wizard-alerts">
    {recoveryBlocked && <p className="error" role="alert">Saved setup progress could not be read safely. The companion stays locked. Check the Windows recovery guide.</p>}
    {persistFailed && <p className="error" role="alert">Setup progress could not be saved. Check Windows storage access and try again.</p>}
    {!agreementAccepted && step !== "welcome" && <p className="error" role="alert">The first-run agreement is not active. Accept it again to continue.</p>}
    {error && <p className="error" role="alert" data-testid="onboarding-error">{error}</p>}
  </div>;
  const voiceLaterButton = step !== "welcome" && step !== "ready" && step !== "intelligent-control"
    ? <button type="button" className="wizard-link" disabled={onboardingDisabled || !agreementAccepted} onClick={() => void voiceLater()}>Set up voice later</button>
    : null;

  let content: ReactNode;
  if (step === "welcome") {
    content = <>
      <StepHeader step="welcome" onOpenSettings={onOpenSettings} busy={busy} />
      <h2 id="onboarding-wizard-title">Welcome to Latham</h2>
      <p className="wizard-lead">Your computer, controlled by your voice.</p>
      <ul className="wizard-benefits">
        <li><strong>Speak naturally to control your computer.</strong> Open apps, find buttons, scroll, and dictate text without memorizing rigid commands.</li>
        <li><strong>Keep your voice private with on-device recognition.</strong> Your speech can stay on your Windows PC—even offline.</li>
        <li><strong>Get started without a subscription or API key.</strong> Basic voice control works locally at no recurring cost.</li>
      </ul>
      <p className="wizard-disclosure">Enabling Latham lets it read visible controls in the active window when you ask. Microphone capture starts only when you activate it; nothing listens in the background by default. Window images and browser windows stay off unless you enable them.</p>
      <label className="wizard-check">
        <input ref={checkboxRef} type="checkbox" checked={checked} onChange={event => { setChecked(event.target.checked); if (event.target.checked) setError(""); }} />
        <span>I understand how Latham accesses the active window and microphone when activated.</span>
      </label>
      <details className="wizard-details"><summary>Privacy &amp; data details</summary>
        <p>Speech audio stays on this PC with on-device recognition. If you choose Cloud recognition or Gemini reasoning, only the relevant audio or visible window labels go to Google Gemini. Window images stay off unless you explicitly allow them. You can review and change every setting later in Settings.</p>
      </details>
      {alerts}
      <div className="wizard-actions">
        <button className="primary" disabled={onboardingDisabled} onClick={start}>Get started</button>
      </div>
    </>;
  } else if (step === "voice") {
    content = <>
      <StepHeader step={step} onOpenSettings={onOpenSettings} busy={busy} />
      {alerts}
      <h2 id="onboarding-wizard-title">Set up your voice</h2>
      <p className="wizard-lead">Choose how Latham turns your speech into words.</p>
      <fieldset className="wizard-choices">
        <legend className="wizard-visually-hidden">Voice engine</legend>
        <label className={"wizard-choice" + (voiceChoice === "local" ? " selected" : "")}>
          <input type="radio" name="onboarding-voice-choice" value="local" checked={voiceChoice === "local"} onChange={() => setVoiceChoice("local")} />
          <span>
            <span className="wizard-choice-title"><strong>On-device recognition</strong> <span className="badge">Recommended</span></span>
            <ul>
              <li>Free local speech recognition.</li>
              <li>Your audio stays on this PC.</li>
              <li>Works offline after setup.</li>
              <li>{localModelReady && state.model.source === "bundled" ? "Already included — no download needed." : `One-time download (~${megabytes(state.model.expectedBytes)}).`}</li>
              <li>No account or API key required.</li>
            </ul>
          </span>
        </label>
        <label className={"wizard-choice" + (voiceChoice === "cloud" ? " selected" : "")}>
          <input type="radio" name="onboarding-voice-choice" value="cloud" checked={voiceChoice === "cloud"} onChange={() => setVoiceChoice("cloud")} />
          <span>
            <span className="wizard-choice-title"><strong>Cloud recognition (Google Gemini)</strong></span>
            <ul>
              <li>Live streaming words while you speak.</li>
              <li>Requires your own Google Gemini API key.</li>
              <li>Internet connection required.</li>
              <li>Audio is sent to Google when you hold to talk. Google's terms, free-tier quotas, or your API billing limits apply.</li>
            </ul>
          </span>
        </label>
      </fieldset>
      <details className="wizard-details"><summary>Technical details</summary>
        <p>Local engine: Cohere Transcribe 2 Nano (transcribe.cpp). Install location: local Latham application storage. Download size: {megabytes(state.model.expectedBytes)}. Model and runtime licenses: Apache-2.0 / MIT.</p>
        <p>Cloud engine: Gemini Live. Requires Windows credential protection (DPAPI) and an internet connection to Google Gemini.</p>
      </details>
      <div className="wizard-actions">
        <button disabled={onboardingDisabled} onClick={() => void progress("welcome")}>Back</button>
        <span className="wizard-actions-spacer" />
        {voiceLaterButton}
        <button className="primary" disabled={onboardingDisabled} onClick={() => void progress("preparing")}>Continue</button>
      </div>
    </>;
  } else if (step === "preparing") {
    const cloudPath = voiceChoice === "cloud";
    if (cloudPath) {
      content = <>
        <StepHeader step={step} onOpenSettings={onOpenSettings} busy={busy} />
        {alerts}
        <h2 id="onboarding-wizard-title">Connect Google Gemini</h2>
        <p className="wizard-lead">Active speech audio will be sent to Google Gemini when you hold to talk.</p>
        {cloudReady || geminiConnected ? <section className="wizard-card" aria-label="Gemini connected">
          <p role="status">Gemini key saved. Active speech audio is sent to Google Gemini when you talk.</p>
          <p className="mini">Protected by Windows Credential Encryption (DPAPI). Google's terms, free-tier quotas, or API billing limits apply.</p>
        </section> : <form className="wizard-form" onSubmit={connectGemini}>
          <label>Gemini API key<input type="password" autoComplete="off" value={geminiKey} onChange={event => setGeminiKey(event.target.value)} /></label>
          <p className="mini">Protected by Windows Credential Encryption (DPAPI).</p>
          <label className="wizard-check"><input ref={geminiConsentRef} type="checkbox" checked={geminiConsent} onChange={event => setGeminiConsent(event.target.checked)} /><span>I understand active speech audio will be sent to Google Gemini.</span></label>
          <button type="submit" className="primary" disabled={onboardingDisabled || !state.vaultAvailable || state.providerSettingsLocked}>Test &amp; connect</button>
          {!state.vaultAvailable && <p className="muted">Windows credential protection is unavailable.</p>}
        </form>}
        <div className="wizard-actions">
          <button disabled={onboardingDisabled} onClick={() => void progress("voice")}>Back</button>
          <span className="wizard-actions-spacer" />
          {voiceLaterButton}
          <button className="primary" disabled={onboardingDisabled || !(cloudReady || geminiConnected)} onClick={() => void continueCloud()}>Continue</button>
        </div>
      </>;
    } else {
      const status = state.model;
      const progressPercent = status.progress && status.expectedBytes > 0 ? Math.max(0, Math.min(100, Math.round(status.progress.receivedBytes / status.expectedBytes * 100))) : 0;
      const downloading = status.state === "downloading";
      const busyModel = downloading || status.state === "verifying" || status.state === "removing";
      content = <>
        <StepHeader step={step} onOpenSettings={onOpenSettings} busy={busy} />
        {alerts}
        <h2 id="onboarding-wizard-title">Preparing your voice engine</h2>
        <p className="wizard-lead">Latham prepares and verifies the on-device voice model before you continue.</p>
        <section className="wizard-card" aria-label="Voice engine progress">
          <ol className="wizard-steps">
            <li>{status.state === "unsupported" ? "Hardware check needs attention" : "Checking hardware compatibility and available disk space"}</li>
            <li>{status.state === "missing" ? "Waiting to download the voice model" : downloading ? "Downloading the voice model" : status.state === "failed" || status.state === "corrupt" ? "Download needs attention" : "Download complete"}</li>
            <li>{status.state === "verifying" ? "Verifying cryptographic integrity (SHA-256)" : status.state === "installed" || status.state === "bundled" ? "Verified and installed atomically" : status.state === "corrupt" || status.state === "failed" ? "Verification did not complete" : "Integrity verification waits for the download"}</li>
            <li>{localModelReady ? "Local speech engine ready" : "Waiting to initialize the local speech engine"}</li>
          </ol>
          {downloading && <div className="wizard-progress" role="progressbar" aria-label="Voice model download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent}>
            <span style={{ width: `${progressPercent}%` }} />
          </div>}
          {downloading && status.progress && <p className="mini" aria-live="polite">{megabytes(status.progress.receivedBytes)} of {megabytes(status.expectedBytes)}</p>}
          {status.state === "missing" && <p className="mini">One-time download: {megabytes(status.expectedBytes)}.</p>}
          {status.state === "bundled" && <p role="status">Already included — no download needed.</p>}
          {localModelReady && <p role="status">The local voice engine is ready.</p>}
          {(status.state === "failed" || status.state === "corrupt" || status.state === "unsupported") && <p role="alert" className="error">{modelErrorMessage(status.error)}</p>}
          {modelError && <p role="alert" className="error">{modelError}</p>}
          <div className="setup-buttons">
            {status.state === "missing" && <button className="primary" disabled={onboardingDisabled || modelBusy} onClick={installModel}>Download voice model</button>}
            {(status.state === "failed" || status.state === "corrupt") && <button className="primary" disabled={onboardingDisabled || modelBusy} onClick={installModel}>Retry download</button>}
            {busyModel && <button disabled={onboardingDisabled} onClick={cancelModel}>Cancel</button>}
          </div>
        </section>
        <div className="wizard-actions">
          <button disabled={onboardingDisabled} onClick={backFromPreparing}>Back</button>
          <span className="wizard-actions-spacer" />
          {voiceLaterButton}
          <button className="primary" disabled={onboardingDisabled || !localModelReady} onClick={() => void continueLocal()}>Continue</button>
        </div>
      </>;
    }
  } else if (step === "microphone") {
    content = <>
      <StepHeader step={step} onOpenSettings={onOpenSettings} busy={busy} />
      {alerts}
      <h2 id="onboarding-wizard-title">Set up your microphone</h2>
      <p className="wizard-lead">Latham only listens when you hold to talk or start a voice session. Nothing is recorded in the background.</p>
      <section className="wizard-card" aria-label="Microphone test">
        <label>Microphone
          <select value={selectedMic} onChange={event => { stopMicrophone(); setSelectedMic(event.target.value); setPermission("idle"); setMicMessage(""); }}>
            <option value="">System default</option>
            {micDevices.map(device => <option key={device.deviceId} value={device.deviceId}>{device.label || "Microphone"}</option>)}
            {selectedMic && !micDevices.some(device => device.deviceId === selectedMic) && <option value={selectedMic}>Saved microphone</option>}
          </select>
        </label>
        <p className="mini">Say: “Open Notepad”</p>
        <div className="setup-buttons">
          <button disabled={onboardingDisabled || permission === "requesting"} onClick={() => void allowMicrophone()}>{permission === "denied" ? "Check again" : "Allow microphone access"}</button>
          <button disabled={onboardingDisabled || permission === "requesting" || micTesting} onClick={() => void startMicTest()}>{micTesting ? "Listening…" : "Start 4-second test"}</button>
          {micTesting && <button onClick={() => { stopMicrophone(); setPermission("granted"); }}>Stop test</button>}
        </div>
        {permission === "granted" && <p role="status" data-testid="microphone-permission">Microphone access allowed</p>}
        {(micTesting || permission === "granted") && <div className="wizard-meter" role="meter" aria-label="Microphone input level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(micLevel * 300))}><span style={{ width: `${Math.min(100, Math.round(micLevel * 300))}%` }} /></div>}
        {micMessage && <p role="alert" className={permission === "denied" || micMessage.startsWith("Microphone test") ? "error" : "muted"}>{micMessage}</p>}
        {noSignal && <p role="status" className="muted">No audio detected — check mute switch or select another mic.</p>}
        {heard && <p role="status" data-testid="microphone-heard">Heard: “{heard}”</p>}
      </section>
      <div className="wizard-actions">
        <button disabled={onboardingDisabled || micTesting} onClick={() => void leaveMicrophone()}>Back</button>
        <span className="wizard-actions-spacer" />
        {voiceLaterButton}
        <button className="primary" disabled={onboardingDisabled || (permission !== "granted" && !heard)} onClick={() => void continueMicrophone()}>Continue</button>
      </div>
    </>;
  } else if (step === "ready") {
    content = <>
      <StepHeader step={step} onOpenSettings={onOpenSettings} busy={busy} />
      {alerts}
      <h2 id="onboarding-wizard-title">You're ready to go.</h2>
      <p className="wizard-lead">Latham lives quietly beside your cursor.</p>
      <div className="wizard-companion" aria-label="Companion states">
        <span><LathamMark /><strong>Idle</strong></span>
        <span><LathamMark className="listening" /><strong>Listening</strong></span>
        <span><LathamMark className="thinking" /><strong>Thinking</strong></span>
      </div>
      <section className="wizard-card" aria-label="How to talk to Latham">
        <p><strong>Hold both left and right mouse buttons together</strong>, say “Open Notepad”, then release either button.</p>
        <p>Keyboard alternative: Press <kbd>Ctrl + Alt + Space</kbd>, speak, and pause.</p>
        <p>Emergency Stop: Press <kbd>Ctrl + Alt + .</kbd> at any time to stop Latham immediately.</p>
      </section>
      <section className="wizard-card" aria-label="Try your first command">
        <p>Try saying “Open Notepad” now. Deterministic commands like this work without an AI reasoning model or API key.</p>
        <button disabled={onboardingDisabled} onClick={testOpenNotepad}>Test “Open Notepad” with a click</button>
        {firstCommand && <p role="status">{firstCommand}</p>}
      </section>
      <div className="wizard-actions">
        <button disabled={onboardingDisabled} onClick={() => void progress("intelligent-control")}>Explore intelligent control (optional)</button>
        <span className="wizard-actions-spacer" />
        <button className="primary" disabled={onboardingDisabled} onClick={() => void complete()}>Finish &amp; minimize to companion</button>
      </div>
    </>;
  } else {
    content = <>
      <StepHeader step={step} onOpenSettings={onOpenSettings} busy={busy} />
      {alerts}
      <h2 id="onboarding-wizard-title">Add intelligent computer control (optional)</h2>
      <p className="wizard-lead">Simple commands like “Open Notepad”, “Scroll down”, or “Click Save” already work without an AI reasoning model.</p>
      <p>For multi-step or ambiguous requests (such as “Find the settings button and turn off notifications”), Latham needs a reasoning engine.</p>
      <div className="wizard-cards">
        <section className="wizard-card" aria-label="Basic computer control">
          <h3>Basic computer control <span className="badge">Active now</span></h3>
          <p>Works offline for deterministic commands, app launches, scrolling, and uniquely named buttons or fields.</p>
          <p className="mini">Zero extra downloads or keys required.</p>
        </section>
        <section className="wizard-card" aria-label="Local intelligent control" data-testid="onboarding-local-reasoning-card">
          <h3>
            Local intelligent control{" "}
            <span className="badge">
              {state.reasoningHardware.tier === "unsupported"
                ? "Unavailable"
                : state.reasoningHardware.tier === "standard"
                  ? "Standard · Vulkan"
                  : "Compact · CPU"}
            </span>
          </h3>
          <p>Runs Latham&apos;s managed AI reasoning model on your PC with zero cloud fallback.</p>
          <p className="mini">
            Recommended pack: {Math.round(state.reasoningModel.expectedBytes / 1_000_000) >= 1000
              ? `${(state.reasoningModel.expectedBytes / 1_000_000_000).toFixed(1)} GB`
              : `${Math.round(state.reasoningModel.expectedBytes / 1_000_000)} MB`}{" "}
            download · {Math.round(state.reasoningHardware.totalRamMb / 1024)} GB RAM detected
            {state.reasoningHardware.vulkanAvailable ? " · Vulkan available" : " · CPU mode"}.
          </p>
          {state.reasoningModel.state === "downloading" && (
            <div className="setup-buttons">
              <progress
                aria-label="Local reasoning model download progress"
                value={state.reasoningModel.progress?.receivedBytes ?? 0}
                max={state.reasoningModel.progress?.totalBytes || state.reasoningModel.expectedBytes}
              />
              <button disabled={onboardingDisabled} onClick={() => void window.setup.modelCancel()}>Cancel</button>
            </div>
          )}
          {state.reasoningHardware.tier === "unsupported" ? (
            <button disabled>Requires at least 6 GB RAM</button>
          ) : state.reasoningModel.state === "installed" || state.reasoningModel.state === "bundled" ? (
            <button
              className={state.settings.reasoningProvider === "local_managed" ? "" : "primary"}
              disabled={onboardingDisabled || state.settings.reasoningProvider === "local_managed"}
              onClick={() => void window.setup.save({ ...state.settings, reasoningProvider: "local_managed" })}
            >
              {state.settings.reasoningProvider === "local_managed" ? "Local AI (Managed) enabled" : "Enable Local AI (Managed)"}
            </button>
          ) : state.reasoningModel.state === "corrupt" || state.reasoningModel.state === "failed" ? (
            <button
              className="primary"
              disabled={onboardingDisabled}
              onClick={() => void window.setup.modelRepair(state.reasoningModel.id)}
            >
              Repair local reasoning model
            </button>
          ) : (
            <button
              className="primary"
              disabled={onboardingDisabled || state.reasoningModel.state === "downloading"}
              onClick={() => void window.setup.modelInstall(state.reasoningModel.id)}
            >
              Download local reasoning model
            </button>
          )}
        </section>
        <section className="wizard-card" aria-label="Cloud intelligent control">
          <h3>Cloud intelligent control (Google Gemini)</h3>
          <p>Uses your Google Gemini API key to understand complex windows and multi-step requests.</p>
          <p className="mini">Even when your speech stays on this device, cloud reasoning sends visible window labels (and window images if you allow them) to Google Gemini.</p>
          <button disabled={onboardingDisabled} onClick={() => onOpenSettings("Advanced settings")}>Connect Gemini for reasoning</button>
        </section>
      </div>
      <div className="wizard-actions">
        <button disabled={onboardingDisabled} onClick={() => void progress("ready")}>Back</button>
        <span className="wizard-actions-spacer" />
        <button className="primary" disabled={onboardingDisabled} onClick={() => void complete()}>Done — start using Latham</button>
      </div>
    </>;
  }

  return <section className="onboarding-wizard" aria-labelledby="onboarding-wizard-title" data-testid="onboarding-gate">
    {content}
  </section>;
}
