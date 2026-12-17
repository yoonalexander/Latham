# Architecture

Status (implemented `0.9.0` + Phase 10 preview): fixture, voice/providers, eight-site Chrome/Edge catalog, scoped Notepad, hands-free, thumbnails, reviewed workflows, optional local managed accounts, and the universal Windows computer-use engine.
See [coverage](phase6.md), [workflows](phase7.md), [managed AI](phase8.md), and [universal desktop](universal-desktop.md).

**Proposed Phase 11 consumer-ready architecture (not yet implemented):** see [Section: Proposed Independent Provider, ASR Sidecar & Model Manager Architecture](#proposed-phase-11-architecture-not-yet-implemented) below, [Model Management](model-management.md), and [Onboarding](onboarding.md).

## Phase 9 browser and display scope

The selected Windows browser owns a distinct registration directory and consent
map. Native protocol 3 intersects the actual browser ancestor, selected family,
extension origin and pipe token; old sockets are retired before another browser
can pair. Switching requires a fence and no unknown effect. Schema 2 migrates
legacy consent to Chrome only and locks newer/corrupt stores without overwrite.

Display configuration changes Stop all adapters before fitting Latham's window
to current work areas. No old target coordinates are transformed or resumed.
Keyboard controls and explicit local bounded evaluation metadata add no model,
permission or execution authority. [Phase 9](phase9.md) records physical hardware,
language, accessibility and other-platform gates that remain open.

## Phase 8 managed route

Named guarded preload operations configure invitation-account sessions and
account management. Main owns the DPAPI session, explicit saved route and Stop
generations; the renderer never receives the bearer session. Managed audio and
bounded candidate labels go through the separate loopback HTTP service to the
existing Gemini adapter using server-only credentials. No provider route is
substituted after a failure. Local/BYOK need no managed account.

The service owns hashed invitations/sessions, transactional SQLite request
reservations, rate/concurrency limits and account cancellation/deletion. It has
no browser/native/execution interface. Returned candidate IDs still pass local
policy, scope and effect verification. Offline release tooling verifies pinned
manifest signatures and archive hashes without installing anything. The service
and release tools build outside the desktop bundle. Billing is disabled;
[hosting/signing/commercial gates](release-operations.md) remain open.

## Phase 5 image ownership

Main owns non-persisted capture consent, cancellation generations, OCR/provider
selection and pending proposals. The extension gates current YouTube identity,
both site/asset grants and active epochs before reading assets. Root-only reviewed
video candidates bind DOM targets to matching public JPEG URLs. Only those
assets enter an isolated OffscreenCanvas; denied frame, overlay, field and
desktop pixels are never captured. Normalized images and minimal candidate scope
stay within the existing 64 KiB relay frame limit.

The disposable Windows OCR helper has bounded image stdin/text stdout and a
deadline, with no screen/network/path-selection interface. Visual providers see
only candidates and can return validated candidate-ID sets. One match proposes;
several clarify; none abstain. User-confirmed opening repeats target/layout/epoch
checks and uses the existing reviewed navigation/verification gateway. No model
coordinates, arbitrary click effect or silent provider fallback is introduced.
Stop, lost grants, expiry and late-result guards clear pending authority/images.
The [technical design](../Latham_Design_Document.md) defines broader contracts;
the [roadmap](../roadmap.md) defines delivery order.

```mermaid
flowchart LR
  UI[React command desk] --> Bridge[Named preload operations]
  Bridge --> Main[Main-process controller]
  Main --> Scope[Session and scope gate]
  Scope --> Observe[Validate root-document snapshot]
  Observe --> Route[Deterministic command and target]
  Route --> Policy[Local effect profile]
  Policy --> Fence[Cancellation and binding checks]
  Fence --> Fixture[Sandboxed local fixture]
  Fixture --> Verify[Observe expected effect]
  Verify --> Main
  Stop[Button / tray / global shortcut] --> Main
```

## Process ownership

- The main process owns settings, controller state, local authorization, the
  executor, tray, and stop shortcut. Storage is isolated from the renderer.
- The sandboxed, context-isolated preload exposes named commands, settings and
  state subscription. IPC validates top-frame sender identity and payloads.
  It does not expose generic channels, file access or code execution.
- The React shell shows state, the last result, target summaries and a bounded
  metadata trail. It sends command strings, never authorized action objects.
- A separate WebContentsView displays the bundled fixture without a preload or
  Node integration. A fixed custom protocol map serves bundled resources;
  navigation, popup, network and permission requests are denied.
- The browser partition is in-memory. Explicit settings and opted-in diagnostic
  metadata are the application's persistent records.

## Module boundaries

| Module | Implemented responsibility |
|---|---|
| contracts | Typed states, requests/results and runtime boundary parsers |
| core | Serial queue, session scope, epochs, deadlines and cancellation fence |
| observations | Observation validation, redaction, identity/revisions |
| decisions | Bounded deterministic fixture grammar and target selection |
| actions | Reviewed fixture profiles and expected-effect assertions |
| desktop main | Concrete fixture transport, storage and guarded IPC |
| desktop renderer/preload | Command desk, settings, status and narrow bridge |

Broad native-app coverage and general model planning remain later work. Scoped
visual matching and deterministic workflows have their own guides. The diagram
above describes the fixture path only; website actions are below.

## Phase 2 page path

`BrowserController` owns page intents, provider selection, literal dictation,
clarification and cancellation. It never accepts renderer-provided selectors,
scripts or authorized actions. Known commands bypass models. Candidate proposals
must pass the profile/ID parser before reaching Chrome.

The MV3 worker checks current active tab/window, effective grants, epoch and
connection incarnation before invoking the isolated root-frame agent. The agent
enumerates only compiled Google/YouTube profiles, stores exact node references
and private field revisions locally, and returns bounded labels/IDs. No frame
contents or field values enter selection payloads. Dynamic root Chrome document
IDs prevent stale injection into a replacement page. Retired connection sessions
cannot revive an older action; acknowledged Stop clears transient scopes.

Search/filter/video commands compile reviewed read-navigation URLs, avoiding
unreviewed site handlers. Navigation verifies origin/path/query and reviewed
search structure; field edits verify value/focus/revision again after 100 ms.
Dictation binds before capture, requires explicit preview insertion and preserves
that binding while the user moves to Latham's microphone window. Real field
changes/user edits suspend it. Undo/correction require the unchanged owned edit.

Potential mutations persist an uncertainty marker before dispatch. A missing
reply, failed verification or crash cannot reset that marker; explicit inspection
and a confirmed fence are required before resuming. There is no mutation replay.
The main UI opens on voice/Chrome, with fixture tools explicitly optional.

See [Phase 2 setup](phase2.md) for exact supported operations and release limits.

## Phase 3 native path

`DesktopController` owns app approval/block choices, transient window choices,
binding IDs, durable mutation uncertainty and the single pending desktop request.
The renderer receives named operations and bounded local title/ID summaries;
it cannot submit executable paths, native handles, arbitrary keys or UIA queries.
The existing voice turn captures either its Chrome or native binding ID before
recording, and explicit insertion must match that binding afterward.

`Latham.DesktopAgent.exe` contains a supervisor with no UIA calls or windows.
It delegates UIA to a disposable non-window-owning MTA worker over inherited
stdio. A current-user-only event provides the priority cancellation fence.
The supervisor reads Stop independently of provider calls, signals the fence,
terminates the worker and acknowledges its exit. Node deadlines use the same
path; the worker exits if its supervisor dies. No action is replayed on restart.

Compiled profiles accept standard non-elevated same-user Notepad windows only.
Window/process-instance metadata is checked before UIA traversal. Traversal is
bounded to 180 nodes/15 levels; only the visible ordinary editor is bound.
Before effects the worker validates root/control identity, UIA runtime ID,
window/document title, GUI-thread focus, edit revision and expected value.
Targeted ValuePattern editing or the reviewed exact Notepad RichEdit handle
gets a second readback after 150 ms. WinEvent focus/value/destroy notifications
invalidate bindings without inspecting other apps' contents.

App permission, a block override and uncertainty persist in `desktop.json`.
Field values/undo state live only in worker memory. Switching adapters waits
for the prior executor's fence and refuses unresolved mutations. All physical
Stop paths now cover fixture, speech, Chrome and desktop. The native fixture is
test-only and excluded from portable packages. See [Phase 3 setup](phase3.md).

## Phase 4 audio ownership

The command desk exposes an explicit microphone/session opt-in. Its bounded
PCM frames carry a main-owned session ID and monotonic sequence. Main performs
simple energy VAD, serializes final commands and routes them through the existing
permission/verification adapters. Ordinary audio is discarded while busy. Wake
waiting never calls cloud or command ASR; wake pre-roll is discarded.

Separate Framework 4.8 System.Speech processes recognize only “stop assistant”
and optional “hey Latham” using the installed offline en-US recognizer. The stop
process receives frames during command ASR, execution and verification. Neither
detector can authorize actions. Ready/health/progress messages, bounded pipes,
audio deadlines, track failure and idle/total limits fail closed and end capture.
Main generations reject late finals/results after Stop. No assistant TTS path
is enabled. Model preflight and language/vocabulary/thread controls retain
memory-only local Whisper subprocesses without a resident model service.
See [Phase 4 setup](phase4.md) for exact states, timeouts and measured limits.

## Phase 1 ownership

The renderer owns bounded audio capture and physical press/release. It sends
PCM16 through named preload operations. Main owns turn IDs, abort/deadline
signals, final transcripts, provider routing and Windows DPAPI key storage.
Gemini requests originate only in main; local mode uses a trusted whisper.cpp
child and fixed loopback Ollama endpoint, with no cloud fallback. Provider
output is a validated candidate ID/abstention, never an authorized action.

The Chrome MV3 worker owns optional host grants and actual tab API calls.
Explicit popup gestures request access; main consent and Chrome grants are
reconciled on connection/removal. The independently implemented C# host only
frames stdio/duplex-pipe messages. Pairing checks the extension origin and a
session token in a current-user-only config directory.

Chrome execution has its own epoch and single outstanding request. Stop
invalidates it locally, then the extension acknowledges the paused epoch.
UI reports an unconfirmed fence until that acknowledgement arrives. Unknown
in-flight effects block resume until the user inspects Chrome and clears the
uncertain result. Disconnects never replay commands. All physical Stop entry
points cancel fixture, speech, Chrome and desktop work together.

See [protocol and data destinations](phase1.md) and [evaluation](evaluation.md).

## Execution and cancellation

A command is scope-gated before observation. A capture receives unique target
IDs, document identity and current permission/executor epochs. The local profile
checks the target's known role/name and permitted effect. After the configured
test delay, the controller rechecks cancellation immediately before adapter
invocation; the fixture rechecks document, node identity and control revision
inside the same browser call that mutates the target.

Stop invalidates queued/delayed work and aborts waiting operations. Its local
fixture fence is immediate because that path has no separate native executor. Calls
already begun may still have effects; deadlines, lost replies and cancellation
preserve dispatched/unknown states and do not trigger automatic retries.
Unknown effects require reset to a freshly loaded fixture before another session.

The two-step search reacquires state between filling the field and submitting
the fixture query. Click verification requires a fresh expected result, not
merely a pre-existing success label.

---

## Proposed Phase 11 Architecture (Not Yet Implemented)

This section specifies how Latham evolves from `0.9.0` into a zero-configuration consumer architecture without breaking existing contracts.

### 1. Independent Speech & Reasoning Provider Separation

**Provider separation implemented through WP 11.3.3 (`0.9.0`):**
- `packages/contracts/src/setup.ts` stores explicit `speechProvider` and `reasoningProvider` in `ProviderSettings` alongside the backward-compatible `mode`; persisted `providers.json` schema v3 migration is implemented in `apps/desktop/src/main/provider-store.ts` (using only a well-formed saved v2 `computer.json` route, read-only).
- `apps/desktop/src/main/voice.ts` routes capture preflight/finalization strictly by `speechProvider` and the decision test strictly by `reasoningProvider`; `speech-preview.ts` and `main/index.ts` (`idleNotice()`, `talk()`) follow explicit speech providers, and `managed-client.ts` allows managed speech/reasoning by explicit choice.
- `apps/desktop/src/main/browser-controller.ts` and `computer.ts` route reasoning strictly by `reasoningProvider`; `Computer` requires explicit `ComputerProviders` callbacks and never falls back to legacy `ComputerState.route`/`model` for runtime reasoning. The renderer quick-setup/provider controls in `apps/desktop/src/renderer/setup.tsx` remain mode-based until `11.3.4`, bridged to explicit providers by `legacyModeProviders()`/`selectLegacyMode()`/`resolveLegacyModeSettings()` in `packages/contracts/src/setup.ts` (used by `Voice.save()` and the renderer mode/quick-setup actions; legacy mode-only changes move derived providers while preserving independently selected providers, and saving valid Whisper paths after a Gemini-to-local switch activates `whisper_cpp`); setup/hands-free privacy disclosures in `apps/desktop/src/renderer/disclosures.ts` derive from explicit `speechProvider`/`reasoningProvider` values rather than legacy mode. `computer.json` retains `ComputerState.route: "cloud" | "local"` and `model` only for migration and backward-compatible setup state.

**Target orthogonal contract (`providers.json` schema v3):**

```ts
export type SpeechProviderId = "cohere_nano" | "whisper_cpp" | "gemini_live" | "managed";
export type ReasoningProviderId = "deterministic" | "ollama" | "gemini" | "managed";
```

- **Capability-aware routing:**
  - Deterministic commands (`open Notepad`, `open Calculator`, `scroll up/down`, allowlisted navigation keys, exact unique single-control operations, fixture/legacy exact commands) execute through `reasoningProvider: "deterministic"` with **zero reasoning model or API key**.
  - Complex/ambiguous commands require `reasoningProvider` to be `ollama` (local) or `gemini` (cloud) or `managed`; if `reasoningProvider === "deterministic"`, Latham prompts the user clearly (`"This multi-step request needs an AI reasoning engine. Enable Gemini or local AI in Settings."`) and never silently falls back to cloud.
- **Zero silent fallback:** If `cohere_nano` fails or is missing, Latham surfaces an actionable local error/repair prompt; it never routes audio to `gemini_live` or `managed` without explicit user reconfiguration.
- **Explicit settings migration (`v1/v2` -> `v3`):**
  - Existing `mode: "local"` -> `speechProvider: "whisper_cpp"` (if `whisperExecutable`/`whisperModel` non-empty, else `"cohere_nano"` for fresh installs) + `reasoningProvider: computer.json.route === "cloud" ? "gemini" : "ollama"` (only a well-formed saved v2 `computer.json` route is trusted; legacy/corrupt stores stay local) or `"deterministic"`.
  - Existing `mode: "cloud"` -> `speechProvider: "gemini_live"` + `reasoningProvider: "gemini"` (preserving DPAPI key).
  - Existing `mode: "managed"` -> `speechProvider: "managed"` + `reasoningProvider: "managed"` (preserving `managed-session.bin`).
  - Schema v3 strictly validates `browserConsent` (`chrome`/`edge` required arrays of allowed origins); v1/v2 migration keeps tolerant consent filtering.
  - Valid v1/v2 stores upgrade atomically to v3 on load. If that write fails, the original file, credentials, consent and uncertainty stay untouched, the migrated settings remain usable in memory with explicit `persistenceError = "provider_settings_migration_failed"`, and a later successful `save()` retries persistence and clears the error.
  - Corrupt, malformed, or `version > 3` files lock safely (`providerSettingsLocked = true`) without overwrite or clearing `chromeUncertain` / `needsReview`.

**Affected code paths to update in WP 11.3–11.6:**
- `packages/contracts/src/setup.ts` & `packages/contracts/src/computer.ts`: schema v3 parser (`11.3.1` implemented), 14 Cohere `speechLanguages` (planned with `11.4.3`), `speechProvider` / `reasoningProvider` fields, backward-compatible `SetupState`.
- `apps/desktop/src/main/provider-store.ts`: v1/v2 -> v3 migration and lock preservation (`11.3.1` implemented).
- `apps/desktop/src/main/voice.ts`: decouple `prepareSession()` / `finish()` (reads `speechProvider`) from `test()` (reads `reasoningProvider`) (`11.3.2` implemented).
- `apps/desktop/src/main/speech-preview.ts`: select `GeminiLiveSpeech` only when `speechProvider === "gemini_live"`; use `System.Speech` provisional captions for `cohere_nano`, `whisper_cpp`, and `managed` (`11.3.2` implemented).
- `apps/desktop/src/main/handsfree.ts` & `apps/desktop/src/main/index.ts`: update `idleNotice()`, `talk()`, and `companionState()` so missing reasoning does not block local speech + deterministic commands (`11.3.2` implemented for speech notices/preflight).
- `apps/desktop/src/main/browser-controller.ts` & `apps/desktop/src/main/computer.ts`: route candidate/action decisions strictly via `reasoningProvider` (`managed` client, `ollama`, or `gemini`), refusing AI calls when `reasoningProvider === "deterministic"`; `ComputerProviders` is mandatory and no legacy route fallback remains (`11.3.3` implemented — awaiting review).
- `apps/desktop/src/main/managed-client.ts`: allow managed speech independently or together with managed selection per explicit user choice (`11.3.2` implemented).
- `apps/desktop/src/renderer/setup.tsx` & `computer.tsx`: General vs. Advanced UI and Onboarding screens (`11.3.4` pending for explicit provider controls).

### 2. Isolated ASR Sidecar & Model Manager Flow

```mermaid
flowchart LR
  Mic[Renderer 16kHz PCM16] --> Main[Electron Main: Voice / Handsfree]
  Main -->|Provisional display| Preview[Latham.SpeechDetector.exe]
  Main -->|Release / EOU PCM16| Worker[Isolated ASR Sidecar: transcribe.cpp + Koffi]
  ModelMgr[ModelManager: %LOCALAPPDATA%/Latham] -->|Verified GGUF path| Worker
  Worker -->|Final transcript| Router[Capability-Aware Intent Router]
  Router -->|Simple command| Direct[Deterministic Policy & Executor]
  Router -->|Complex goal| Reason[Reasoning Provider: Local / Gemini / None]
  Reason --> Direct
```

- **Sidecar isolation (`WP 11.4`):** `LocalSpeechWorker` spawns an isolated child process loading `transcribe.cpp` + Koffi outside ASAR, converts PCM16 to float32 in memory (zero temp WAV files), supports warm residency with configurable idle unload (5 min default), and enforces generation-fenced Stop via `child.kill()` within `<= 250 ms`.
- **Model Manager (`WP 11.5`):** Runs in Electron main only, verifies pinned manifest checksums (`SHA-256`) and exact byte sizes, validates disk space, prevents concurrent installs, and atomically moves weights into `%LOCALAPPDATA%\Latham\models\`. See [docs/model-management.md](model-management.md).
- **Onboarding state (`WP 11.6`):** Gated inside Electron main (`onboardingComplete` + `computer.agreementAccepted` + `ModelManager` state). No microphone capture or desktop observation occurs until explicit step consent. See [docs/onboarding.md](onboarding.md).
