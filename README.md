# Latham

Latham is an independently implemented voice-controlled computer assistant.
The intended product is a universal Windows companion that reads the current
app/screen, reasons with AI and performs verified actions across applications.
**The Phase 10 development preview now includes an extension-free Windows
computer-use engine:** foreground accessibility text, separately opt-in window
images, Gemini/local reasoning, bounded native input and fresh result checks.
Simple explicit commands run directly; longer tasks ask once beside the icon.
Image-coordinate clicks ask separately. No separate review window is opened.
Physical voice, broader native-app and display acceptance remains open; see
[universal desktop setup and limits](docs/universal-desktop.md).
It opens as a tiny, transparent three-bar companion beside your cursor. Hold
**left and right mouse buttons** together for 250 ms to speak one command and release either button to process it with the microphone off.
Quick taps, key presses, extra buttons, and scrolling discard capture; **Ctrl+Alt+Space** remains a toggle
alternative. Silent dots become input-driven bars,
then orbit while the task runs, and return to idle bars when it finishes.
Gemini key mode now streams live words and final transcription through one
recognizer; it does not wait for a second batch transcription after release.
**Ctrl+Alt+.** stops work. Use the tray's **Settings…** for setup and advanced
controls, or turn off **Follow cursor** to keep the companion at the screen edge.
See [companion controls and limits](docs/companion.md).
Version 0.9 adds explicit Windows Chrome/Edge selection with separate consent,
keyboard/display recovery and optional local task feedback. See the
[compatibility guide](docs/phase9.md). Other-platform and physical hardware
acceptance remain open. It retains an optional local managed-AI service with invitation accounts,
server-only credentials, usage budgets, explicit routing consent and account
cancellation/deletion. Billing is disabled; public hosting and trusted release
signing remain launch gates. See [managed AI setup](docs/phase8.md).
It retains bounded search/filter/result workflows with an expiring review,
per-run budgets, verified progress and explicitly saved encrypted shortcuts.
It supports eight reviewed website origins, shared semantic controls,
open-component results and explicit same-origin frame inspection.
It retains scoped YouTube thumbnail matching, opt-in hands-free commands, field-bound
push-to-talk dictation, guarded correction/undo, verified search/video/filter
navigation, Gemini or local AI, remembered permissions and physical Stop.
See [bounded workflows](docs/phase7.md), [website coverage and restrictions](docs/phase6.md), [visual setup](docs/phase5.md), [hands-free setup](docs/phase4.md), [desktop setup](docs/phase3.md) and [the Chrome support matrix](docs/phase2.md) for exact operations and limits.

Phases 0–10 and **Phase 11 consumer-ready architecture** (independent speech and reasoning providers, Cohere Transcribe 2 Nano local ASR via an isolated native runtime, `ModelManager`, guided first-launch onboarding, General vs. Advanced Settings with a live privacy summary banner, and unsigned per-user Windows x64 Standard/Offline NSIS installers) are implemented as an **unsigned Windows preview**. Public consumer distribution remains gated on **Windows Authenticode code signing / SmartScreen**, **owner source-license selection**, **clean-VM install/upgrade/uninstall & air-gapped Offline acceptance**, and **physical-microphone accuracy acceptance**. It is not a signed installer and is not a promise of arbitrary-app/site support. Hands-free is optional and starts disabled; recognition misses and false stops remain possible. The whole-project plan is in [roadmap.md](roadmap.md).

## Phase 11 consumer-ready architecture (implemented — unsigned preview)

Latham now implements the Phase 11 local-first consumer Windows architecture ([Phase 11 spec](docs/phase11.md)):
- **Independent speech & reasoning providers:** Deterministic local commands (`Open Notepad`, `Scroll down`, `Click Save`, etc.) run locally without an AI reasoning model or API key; speech recognition (`Cohere Transcribe 2 Nano`, `Whisper.cpp`, `Gemini Live`, or `Managed`) and AI reasoning (`Deterministic`, `Ollama`, `Gemini`, or `Managed`) are configured independently with zero silent local-to-cloud fallback.
- **On-device Cohere Transcribe 2 Nano ASR:** Isolated child-process native runtime (`transcribe-cpp@0.6.0` + `koffi@3.5.0`) with bounded in-memory PCM16 frames, zero temporary audio files, pre-model energy gate, and `<= 250 ms` cancellation fence.
- **Guided onboarding & simplified Settings:** First-run onboarding wizard (`Welcome` → `Voice` → `Preparing` → `Microphone` → `Ready` + optional `Intelligent Control`), General Settings with a live **Data Destination / Privacy Summary Banner**, **AI Reasoning** selector, and **Storage & Model Status** card (SHA-256 verified, zero raw paths exposed), while preserving full power-user **Advanced settings**.
- **Two single-codebase Windows x64 NSIS installers (unsigned preview, `LICENSE` bundled):**
  - **Standard edition** (`npm run package:standard`): `Latham-Setup-0.9.0-x64.exe` (**147,867,515 bytes** / ~141.0 MiB, `SHA-256: c8135c5057a7e10eaa428a8a2bef989b3e4e37c2588024f088f68652636c2245`, bundles lightweight `llama.cpp` runtime and downloads the verified 386 MB Q5_K_M ASR model on user consent during onboarding).
  - **Offline edition** (`npm run package:offline`): `Latham-Offline-Setup-0.9.0-x64.exe` (**495,468,466 bytes** / ~472.5 MiB `< 600 MB`, `SHA-256: 0eee662abde0c1c2ca61b0e8ed22c99e8a6c762ae2ca84143c3caa2be492e554`, bundles lightweight `llama.cpp` runtime + verified Q5_K_M ASR model).
- **Phases 12–15 capabilities (implemented on `main` — unsigned preview):**
  - **Phase 12 — Managed Local Reasoning:** Isolated, loopback-only bearer-authenticated `llama.cpp` (`llama-server.exe`) sidecar (`Local AI (Managed)`), hardware tiering (`compact`/`standard`), GBNF structured output + duplicate-label ambiguity gate, `<= 250 ms` turn-fenced cancellation, and active Onboarding Screen 6 card.
  - **Phase 13 — Opt-In Local Vision:** Fail-closed in-memory pixel redaction (`node:zlib`, zero temp files), Apache-2.0 `SmolVLM2-2.2B-Instruct` + `mmproj` opt-in pack, stale-geometry rejection, separate coordinate-click confirmation, default-off **"Allow window images"**, and live On-Device vs. Cloud Vision disclosures.
  - **Phase 14 — Compatibility & Accessibility:** Hardened focus/UIA scan deadlines (`ComputerAgent.cs`, `DesktopAgent.cs`), machine-checkable Windows app profiles (`packages/contracts/src/app-profiles.ts`, live Mail `read_only_draft` enforcement), Per-Monitor V2 DPI awareness, `@media (forced-colors: active)` + automated Playwright accessibility audit, 6-language deterministic command grammars (`en`, `es`, `fr`, `de`, `pt`, `it`), and bounded real-runtime soak harness (`npm run soak:phase14`).
  - **Phase 15 — License, Security & Release Operations:** **Apache-2.0** ([LICENSE](LICENSE)), [SECURITY.md](SECURITY.md), [PRIVACY.md](PRIVACY.md), [CONTRIBUTING.md](CONTRIBUTING.md), SignPath Foundation OSS signing pipeline (`scripts/sign-release.ps1` + `scripts/check-release-signatures.ps1`), Ed25519 signed release manifests & CI workflow (`.github/workflows/release.yml`), opt-in dual-signature update verifier (`update-checker.ts` + Advanced Settings **Updates** panel), and fail-closed RC gate (`npm run verify:rc`).
- **Open release blockers:** Installers remain **unsigned** (`signed: false`) pending **SignPath Foundation OSS / Windows Authenticode certificate provisioning** and offline **Ed25519 production key enrollment**. Clean Windows 10/11 VM install/upgrade/uninstall & air-gapped Offline acceptance, multi-hour clean-hardware soak, physical-microphone acceptance (including multilingual), physical 8 GB/iGPU Vulkan profiling, physical mixed-DPI multi-monitor, live Narrator/NVDA walkthroughs, and native-speaker multilingual review remain open external/hardware gates. Optional hosted managed AI (WP 15.6) is **deferred/disabled** under the `$0` budget ([release operations](docs/release-operations.md), [evaluation](docs/evaluation.md)).

The separate legacy thumbnail visual tool is off by default and copies only
approved public thumbnail assets. Universal mode has its own explicit consent
for foreground-window images and field values; neither captures a whole desktop.
For thumbnails, local OCR/layout or an
explicitly selected local/cloud visual model can propose matches. Opening a
video requires a separate confirmation and fresh DOM checks. The controlled
benchmark does not establish general photo/person matching.

## Run Latham

Moving development to another Windows PC? See the [development handoff](docs/handoff.md).

Tested on Windows with Node.js 22.13.0 and npm 10.9.2. Use a compatible Node 22+
release, then run from the repository root:

```powershell
npm ci
npm run setup:electron
npm run dev
```

The Electron setup command downloads the pinned development runtime from its
official release distribution if it is not already installed. No provider key,
model download or browser extension is needed for the fixture. The narrow
native relay uses Windows' existing .NET Framework compiler, without an SDK.

On first launch, choose **Enable Latham** and try **Open Notepad**. To use your
voice, choose **Set up voice**, enter your Gemini key, and choose **Connect
Gemini**. Hold **left and right mouse buttons** together to talk, then release either to run the command. **Ctrl+Alt+.**
stops work. In the tray's **Settings…**, use **App access** for window images,
browser access, and app blocks, or **Advanced settings** for local AI and the
browser extension. [Permissions and data use](docs/universal-desktop.md#before-you-download)

For the optional legacy Chrome adapter, configure AI, register/load/connect the extension, approve a site,
then choose **Prepare Search dictation**. Hold to talk, review, and explicitly
insert the transcript. The app starts paused; push-to-talk requires explicit dispatch.
For consecutive automatic commands, explicitly enable a session as described in
the hands-free guide. Its microphone turns off when the session ends.

For desktop editing, approve Notepad, refresh and select its window, then choose
**Prepare editor dictation**. The same microphone produces a reviewed transcript;
explicit editor insertion requires the field binding captured before recording.
Manual edits, changed tabs/controls, denied apps and third-window focus suspend it.
Windows can intermittently refuse editor activation; Latham stops and asks you
to select the editor manually. See [validation results](docs/evaluation.md).

The optional **Show fixture tools** panel retains the local regression playground.
Enable **Allow local fixture**, click **Start session**, and run a command:

```text
type Hello Latham
search orchestral music
filter on
click Apply filter
click second Apply filter
click Continue
write Password: synthetic
```

The two Apply filter controls require an explicit choice. Continue has an unknown
effect, the application button/autosave field are consequential, and password
fields are secure: the controller blocks them. Real website access is not
enabled by the fixture consent checkbox.

**Stop** is available in settings and the tray. Ctrl+Alt+. invokes the same
local cancellation fence. Closing settings hides them to the tray; choose
**Quit Latham** from the tray to exit. If the shortcut cannot register, the UI
reports that and retains the Stop button/tray control.

Use **Test dispatch delay** to stop work before dispatch or replace the fixture
document while a command is waiting. A dispatched action with an uncertain
result is labelled **Unverified** and is not retried. Use **Reset fixture** to
establish a fresh local document before starting again.

## Checks and evaluation

```powershell
npm run check
npm run setup:browser
npm run evaluate
```

- `check`: TypeScript, policy/provider/transport tests, and the desktop/host build.
- `evaluate`: those checks plus actual Electron and MV3/native-host flows.
- `test:e2e`: builds, prepares Electron, and runs the integration flows.
- `start`: runs the last build; `dev` rebuilds before starting.
- `package:standard` / `package:offline`: builds unsigned per-user Windows x64 NSIS installers (`Latham-Setup-<ver>-x64.exe` / `Latham-Offline-Setup-<ver>-x64.exe`), `SHA256SUMS.txt`, and `release-manifest.json` under ignored `.test-artifacts/releases/<edition>/`.
- `verify:phase11`: verifies Standard and Offline release hashes/manifests, isolated packaged startup (`model.state === "missing"` vs. `"bundled"`), Offline synthetic transcription with zero network calls, and zero temporary audio files.
- `package:preview`: prepares local portable Windows/extension ZIPs and a SHA-256 manifest
  under ignored `.test-artifacts/releases/`; it does not publish a release.
- `node scripts/check-preview.mjs`: checks the prepared executable and bundled
  native host/extension independently of the source checkout. Run it after other
  acceptance apps have closed; current-user native-host registration is shared.

Tests use isolated directories under ignored `.test-artifacts/`. The Electron
runner writes a JSON report and synthetic fixture screenshots there; failed
runs retain traces. These explicit test artifacts are separate from the app's
default retention policy. See [evaluation evidence](docs/evaluation.md).

## Layout

| Directory | Responsibility |
|---|---|
| apps/desktop | Electron main, narrow preload bridge, React shell |
| apps/chrome-extension | MV3 permissions, scoped root DOM agent and reviewed page operations |
| services/windows-helper | Independent Chrome relay plus desktop supervisor/disposable MTA UIA worker |
| packages/contracts | Shared types and runtime boundary validation |
| packages/core | Session, policy orchestration, queue and cancellation |
| packages/decisions | Phase 0 deterministic commands; future cloud/local selection |
| packages/observations | Scoped fixture snapshots, identity and redaction |
| packages/actions | Local fixture profiles and effect-specific verification |
| packages/speech | Gemini audio/selection, whisper.cpp and Ollama adapters |
| packages/planner | Deferred workflow adapter |
| tests | Controlled pages, policy/security cases, Electron acceptance |
| docs | Architecture, decisions, threat boundaries, evidence and dependencies |
| scripts | Deterministic build and development startup |

All npm workspaces are private to prevent accidental npm publication.
The distribution license and contribution terms remain a separate review point.

## Data and scope

Settings persist fixture consent, the test delay, and the diagnostic preference
in Electron's user-data directory. Each launch still starts paused. The pages
use an in-memory browser session. Provider settings and remembered site consent
persist separately; keys use Windows DPAPI. Audio, screenshots, credentials and
user command/page contents are not written by the diagnostic logger. Local ASR
uses stdin/stdout and creates no temporary audio or transcript files.

Diagnostic persistence is off by default. Opting in saves only a bounded,
50-event set of codes, dispatch states, timestamps and durations in
`diagnostics.jsonl`. Inspect the current metadata trail in the app and use
**Clear diagnostics** to erase it. No raw exception messages enter that trail.

`.env.local` is ignored. The development app can explicitly import its
`GEMINI_API_KEY` into the protected store; it does not import it automatically.
Never put API keys in tracked files, renderer code, or extension storage.

## Documents

- [Technical design](Latham_Design_Document.md)
- [Whole-project roadmap](roadmap.md)
- [Phase 11 consumer-ready plan](docs/phase11.md)
- [Consumer onboarding UX spec](docs/onboarding.md)
- [Model & runtime management spec](docs/model-management.md)
- [Standard & Offline distribution spec](docs/distribution.md)
- [Implemented architecture](docs/architecture.md)
- [Decision index](docs/decisions.md)
- [Threat boundaries and remaining scope](docs/threat-model.md)
- [Evaluation and evidence](docs/evaluation.md)
- [Dependency provenance](docs/dependencies.md)
- [Historical v1.0 design review](Latham_Design_Review.md)

Reference applications inform general concepts. Latham's Phase 0 code, fixture
pages, UI and icon were independently implemented; no reference repository was
forked or imported.
