# Phase 11 & Consumer-Ready Milestones Specification

**Status:** Proposed roadmap specification. **WP 11.1-11.2 complete (feasibility + measured benchmarks, 2026-12-12); WP 11.3.1-11.3.4 complete - reviewed (2026-12-17); WP 11.4.1-11.4.4 complete - reviewed (technical lead approval of `e9fb2b6`, merged to `main` 2026-12-19); WP 11.5 complete - reviewed (technical lead approval of `ef5f381`, merged to `main` 2026-12-23); WP 11.6.1 R1/R2/R2.1/R3/R4 complete - reviewed (R1 `4020e3f`, R2/R2.1 `5212545`, R3 `44e3bf6`, R4 `4c9cf73`; on `wp-11-6-onboarding`, unmerged to `main`); WP 11.6.2a gate/IPC/visibility slice complete - reviewed (technical lead approval of `9c2c3bc`; on `wp-11-6-onboarding`, unmerged to `main`); WP 11.6.2b companion e2e fixture alignment implemented - awaiting technical lead review; remaining onboarding wizard UI/acceptance and WP 11.7-11.12 not started.** WP 11.3 and 11.4 are subdivided into reviewable subtasks `11.3.1-11.3.4` and `11.4.1-11.4.4`.
**Authoritative scope:** Work Packages `11.1–11.12` (Phase 11: Consumer-Ready Setup and Local Speech Infrastructure) and subsequent Phases `12–15`.
**Related documents:** [Roadmap](../roadmap.md), [Technical Design](../Latham_Design_Document.md), [Onboarding UX](onboarding.md), [Model Management](model-management.md), [Distribution](distribution.md), [Evaluation](evaluation.md).
**Execution model:** Work is authorized, implemented and reviewed one subtask at a time under [AGENTS.md](../AGENTS.md). Detailed requirements are owned here; [roadmap.md](../roadmap.md) owns sequence and status. Complete only the assigned subtask and stop for technical lead review.

---

## 1. Phase 11 — Consumer-Ready Setup and Local Speech Infrastructure

**Objective:** Evolve Latham from an unsigned developer preview requiring terminal commands, manual binary/model paths, and API keys into a local-first, voice-first Windows application with zero-friction onboarding, Cohere Transcribe 2 Nano local ASR via an isolated native runtime, independent speech/reasoning providers, and Standard + Offline Windows installers—within a **$0 additional infrastructure budget**.

**Prerequisites / Entry Gates:**
- Existing Phase 0–9 foundations and Phase 10A–10C implementation remain intact (zero regressions).
- Open Phase 10D physical-device and native-focus acceptance items (`10D.2`, `10D.3`, `10D.4`, `10D.6`, `10D.7`, `10D.8`, `10D.9`) are tracked independently and must not be silently marked done by Phase 11 planning.

### Work Package Dependency Graph

```text
11.1 Upstream & Runtime Feasibility
  |
  +---> 11.2 Hardware & Speech Benchmarks
  |
  +---> 11.3 Independent Provider Architecture
  |       |
  |       +---> 11.3.1 Contracts & Schema v3 Migration
  |               |
  |               +---> 11.3.2 Speech Provider Decoupling
  |               +---> 11.3.3 Reasoning Routing & Deterministic Path
  |                       |
  |                       +---> 11.3.4 Provider IPC/UI & Combination Verification
  |
  +---> 11.4 Cohere Nano Integration (requires 11.1, 11.2, 11.3.1–11.3.4)
          |
          +---> 11.4.1 LocalSpeechWorker Sidecar Lifecycle
                  |
                  +---> 11.4.2 Turn-Fenced Cancellation & Stop
                  +---> 11.4.3 Silence Gate, Grammar & Speech Metadata
                          |
                          +---> 11.4.4 Voice, Handsfree & Settings Integration

11.1 + 11.4.1–11.4.4 ---> 11.5 Model & Runtime Management
                                  |
                                  +---> 11.6 Consumer Onboarding (also requires 11.3.1–11.3.4)
                                          |
                                          +---> 11.7 Simplified & Advanced Settings (also requires 11.3.1–11.3.4, 11.5)
                                                  |
                                                  +---> 11.8 Standard Edition Packaging (also requires 11.4.1–11.4.4, 11.5, 11.6)
                                                          |
                                                          v
                                                    11.9 Offline Edition Packaging
                                                          |
                                                          v
                                                    11.10 Clean-Machine Acceptance
                                                          |
                                                          v
                                                    11.11 Security, Privacy & Dependency Review
                                                          |
                                                          v
                                                    11.12 Documentation & Release Readiness
```

---

### WP 11.1 — Upstream Research and Runtime Feasibility
- **Objective:** Validate `CohereLabs/cohere-transcribe-2.0-nano` conversion provenance and verify a minimal `transcribe.cpp` (v0.6.0+) + Koffi TypeScript prototype in an isolated Node worker on Windows x64.
- **Scope:** Fetch/pin exact upstream `transcribe.cpp` release commit, verify reproducible GGUF conversion from official Cohere safetensors (or audited `handy-computer` GGUF), test loading `cohere-transcribe-2.0-nano-Q8_0.gguf`, in-memory PCM16->float32 transcription, and process termination cancellation.
- **Dependencies:** None (first work package).
- **Implementation requirements:** No changes to production app dependencies yet; run feasibility spike in isolated test script/branch; record exact SHA-256 hashes, DLL dependencies (MSVC runtime / Vulkan), and binary sizes.
- **Acceptance criteria:** Isolated prototype transcribes `tests/fixtures` / `.test-artifacts/speech-corpus` via `transcribe.cpp` in-memory PCM with zero temp files, handles forced termination on cancel, and reproduces verified SHA-256 GGUF weights.
- **Required evidence:** Feasibility report in `docs/evaluation.md` with exact versions, binary sizes, DLL list, and verified GGUF conversion checksums.
- **Known risks:** `transcribe.cpp` `cohere_v2` CPU-only speed on older Intel laptops; MSVC runtime DLL missing on clean Windows; community GGUF drift.
- **Status:** `Complete` (2026-12-12). Evidence: isolated worker in `services/local-speech-worker/` (JSON-line child process, no mic/network/OS authority, zero temp audio or transcript files), pinned runtime `transcribe-cpp@0.6.0` + `@transcribe-cpp/win32-x64-cpu-vulkan@0.6.0` + `koffi@3.5.0` (56.8 MB installed), verified GGUF SHA-256 for Q8_0/Q5_K_M/Q4_K_M, and real in-memory transcription of the FLEURS clips in all 14 languages (mean CER 4.1%). Runtime provenance manifest: `scripts/local-speech-manifest.mjs`; verifier: `scripts/setup-local-speech-runtime.mjs`. See [Evaluation §Phase 11.1](evaluation.md#phase-111--runtime-feasibility-evidence).

### WP 11.2 — Hardware and Speech Performance Benchmarking
- **Objective:** Measure Cohere Transcribe 2 Nano (`Q8_0`, `Q5_K_M`, `Q4_K_M`) vs. `whisper.cpp` (`base.en`, `tiny.en`) vs. `GeminiLiveSpeech` on identical audio fixtures and physical microphones.
- **Scope:** Extend `scripts/evaluate-speech.mjs` for cold start, warm inference, end-of-speech to final transcript, end-of-speech to verified deterministic action (`Open Notepad`), WER, command-intent accuracy, peak RAM, idle/active CPU%, optional Vulkan GPU, silence hallucinations, background noise, quiet speech, proper names (`"Latham"`), rapid consecutive commands, and 14-language spot checks.
- **Dependencies:** `11.1`.
- **Implementation requirements:** Separate synthetic TTS corpus results from physical-microphone results; establish measured minimum/recommended RAM and CPU requirements; determine optimal quantization (`Q8_0` default vs. lighter fallback).
- **Acceptance criteria:** Repeatable measurements collected on named hardware; default quantization selected based on WER + p95 latency + RAM trade-off (no selection by file size alone); target check against p95 < 500 ms (preferred) / < 1,000 ms (max) and >= 95% command accuracy.
- **Required evidence:** Signed-off benchmark JSON reports in `.test-artifacts/` and summary table in `docs/evaluation.md` (with hardware specs, thread count, and CPU vs. Vulkan split).
- **Known risks:** Cohere Nano may exceed 500 ms on CPU-only laptops; Q4_K_M may degrade command accuracy; short < 4 s clips require explicit language setting.
- **Status:** `Complete for synthetic + reference-audio evidence; physical microphone runs outstanding` (2026-12-12). Measured on Ryzen 7 5800X / 32 GB / RTX 5060: warm p95 198–275 ms on CPU and 40–42 ms on Vulkan; Q5_K_M and Q4_K_M reach exactly 95.0% command intent accuracy; silence probes produce hallucinated text unless a pre-model energy gate is applied (3/5 → 0/5). `whisper.cpp base.en` needs 784 ms p50/945 ms p95 per utterance and hallucinated on all 5 probes. Quantization recommendation: **Q5_K_M default, Q4_K_M for constrained machines**, conditional on the WP 11.4.3 silence gate and command-grammar tolerance. Full table and the owner microphone procedure: [Evaluation §Phase 11.2](evaluation.md#phase-112--speech-benchmark-evidence); reproducible commands in `package.json` (`speech:fixtures`, `speech:benchmark`, `speech:lifecycle`, `speech:safety`).

### WP 11.3 — Independent Provider Architecture

- **Objective:** Decouple speech recognition providers from AI reasoning providers in contracts, persistence, controllers, IPC, and UI with backward-compatible settings migration.
- **Dependencies:** None (can run in parallel with `11.1`/`11.2`).
- **Status:** `Complete` (`11.3.1` complete — reviewed; `11.3.2` complete — reviewed; `11.3.3` complete — reviewed; `11.3.4` complete — reviewed; `npm run check` passed: typecheck, Vitest security suite, production build).
- **Parent acceptance criteria:** All 5 target combinations pass unit/security boundary tests; Cohere combinations verify provider *configuration/routing only* (`cohere_nano` is explicitly `cohere_nano_unavailable` with no cloud fallback; actual Cohere transcription is deferred to WP 11.4); migration covers v1/v2/v3/corrupt schemas; local speech + deterministic commands work offline with zero network traffic. Evidence is the updated Vitest security suite (`setup.test.ts`, `computer.test.ts`, `handsfree.test.ts`) passing in `npm run check`.
- **Known risks:** Breaking existing `SetupState` IPC contracts or Electron tests that read `settings.mode`.

#### 11.3.1 — Provider contracts and settings schema v3 migration

- **Objective:** Define explicit speech and reasoning provider contracts and migrate persisted settings to schema v3 without data loss.
- **Scope:** `packages/contracts/src/setup.ts`, `packages/contracts/src/computer.ts`, `apps/desktop/src/main/provider-store.ts`, and focused migration/security tests.
- **Dependencies:** None.
- **Requirements:**
  - Introduce explicit `speechProvider` (`cohere_nano` | `whisper_cpp` | `gemini_live` | `managed`) and `reasoningProvider` (`deterministic` | `ollama` | `gemini` | `managed`).
  - Migrate existing `providers.json` v1/v2 + `computer.json` to schema v3 without altering permissions, denials, uncertainty flags, or DPAPI keys; lock future/corrupt schemas without overwrite or clearing `chromeUncertain`/`needsReview`.
  - Preserve backward-compatible `SetupState` fields for existing consumers until later subtasks migrate callers.
- **Acceptance criteria:** Migration tests cover v1, v2, v3, corrupt, and future schemas; existing permissions, denials, uncertainty state, and keys are preserved; no runtime provider behavior change is required by this subtask.
- **Required evidence:** Focused Vitest migration tests passing and a baseline `npm run check` result.
- **Status:** `Complete — reviewed` (2026-12-17; review findings addressed). Evidence: `tests/security/provider-migration.test.ts` covers schema v1/v2/v3 migration, strict v3 browser-consent validation (required fields, arrays, allowed origins) with tolerant v1/v2 filtering, explicit provider validation, corruption/future locks, preserved consent/chrome uncertainty/DPAPI and managed credentials, read-only `computer.json` route handling, and simulated migration/save write failures with recoverable `persistenceError`; `npm run check` passed (typecheck, 18 files / 189 tests, production build). Speech routing was migrated under `11.3.2`; reasoning routing was implemented under `11.3.3`.

#### 11.3.2 — Speech provider decoupling

- **Objective:** Make speech capture, preview, and managed speech depend only on `speechProvider`, independent of reasoning settings.
- **Scope:** `apps/desktop/src/main/voice.ts`, `speech-preview.ts`, `handsfree.ts`, `managed-client.ts`, `main/index.ts` (speech notices/state), `packages/contracts/src/handsfree.ts` where affected, and focused tests.
- **Dependencies:** `11.3.1`.
- **Requirements:**
  - Decouple `Voice.prepareSession()` / `finish()` (reads `speechProvider`) from `Voice.test()` (reads `reasoningProvider`).
  - Select `GeminiLiveSpeech` only when `speechProvider === "gemini_live"`; use `System.Speech` provisional captions for `cohere_nano`, `whisper_cpp`, and `managed`.
  - Ensure missing reasoning configuration does not block local speech or hands-free capture/deterministic commands.
  - Allow managed speech independently or together with managed reasoning only by explicit saved user choice.
  - Enforce zero silent fallback between local and cloud speech providers.
- **Acceptance criteria:** Tests cover speech provider selection, missing/unavailable provider errors, no cloud fallback, independent reasoning tests, and hands-free usable with `reasoningProvider: "deterministic"` or no reasoning configured.
- **Required evidence:** Focused Vitest security/unit tests passing.
- **Status:** `Complete — reviewed` (2026-12-17). Evidence: `Voice.prepareSession()`/`finish()` route strictly by `speechProvider` (`cohere_nano` fails explicitly with `cohere_nano_unavailable`; `whisper_cpp` stays local; `gemini_live` uses the saved key/live preview; `managed` requires an active managed session), while `Voice.test()` routes by `reasoningProvider` (`deterministic` refuses with `reasoning_provider_required`; Gemini, Ollama, and managed are separated). `createLiveSpeech()` selects `GeminiLiveSpeech` only for `gemini_live` and keeps `System.Speech` provisional captions for `cohere_nano`, `whisper_cpp`, and `managed`. `idleNotice()`/`talk()` and managed sign-in messages use explicit providers, and missing reasoning configuration does not block local speech or hands-free capture. A minimal temporary compatibility bridge (`legacyModeProviders`/`selectLegacyMode`/`resolveLegacyModeSettings` in `packages/contracts/src/setup.ts`, applied by `Voice.save()` and the existing renderer mode/quick-setup controls) maps legacy mode-only actions to explicit providers, including fresh local whisper setup, Gemini-to-local switching followed by valid Whisper path configuration, and persisted `providers.json` settings, without overriding independently selected providers or leaving cloud speech selected after a legacy switch to local, and without cloud fallback; renderer readiness, preview labels, setup and hands-free privacy disclosures derive from the explicit speech and reasoning providers rather than legacy mode. Focused tests in `tests/security/speech-decoupling.test.ts`, `setup-compatibility.test.ts`, `provider-disclosures.test.ts`, `setup.test.ts`, `speech-preview.test.ts`, and `managed.test.ts` cover provider selection, explicit unavailable/missing errors, zero cloud fallback, independent reasoning tests, hands-free with deterministic/no reasoning credentials, Stop cancellation, privacy boundaries and provider-derived disclosures, fresh setup, existing provider switching, persisted settings, independent-provider preservation, and Whisper activation after Gemini-to-local switching; `npm run check` passed (typecheck, 21 files / 211 tests, production build). Native Electron e2e specs were not run (interactive desktop required); full provider UI controls remain deferred to `11.3.4`, and `browser-controller.ts` reasoning routing remains `mode`-based until `11.3.3`.

#### 11.3.3 — Reasoning routing and deterministic command path

- **Objective:** Route reasoning strictly through `reasoningProvider` and execute deterministic commands with no reasoning model or API key.
- **Scope:** `apps/desktop/src/main/browser-controller.ts`, `computer.ts` (routing changes as needed), and focused `computer.test.ts` / `handsfree.test.ts` coverage.
- **Dependencies:** `11.3.1`.
- **Requirements:**
  - Route candidate/action decisions strictly via `reasoningProvider` (`ollama`, `gemini`, or `managed`); refuse AI calls when `reasoningProvider === "deterministic"`.
  - Deterministic commands (`open Notepad`, `open Calculator`, scroll, allowlisted navigation keys, exact unique single-control operations, and existing deterministic local commands) execute without a reasoning model, API key, or network request.
  - Complex or ambiguous requests under `deterministic` display a clear prompt to enable an AI reasoning provider; never silently fall back to cloud.
- **Acceptance criteria:** Tests verify deterministic commands execute offline with zero reasoning/network calls; complex requests under `deterministic` return an actionable error; explicit local/cloud reasoning routing is honored with no silent fallback.
- **Required evidence:** Focused Vitest security/unit tests passing.
- **Status:** `Complete — reviewed` (2026-12-17; review findings addressed). Evidence: `browser-controller.ts` routes candidate decisions strictly via `reasoningProvider` (`deterministic` throws `reasoning_provider_required`; `ollama` uses local `selectCandidate`; `gemini` uses cloud `selectCandidate` with saved key; `managed` requires sign-in then `managed.select`). `computer.ts` adds `directComputerAction()` for exact deterministic commands (`open Notepad`/`Calculator`, scroll, allowlisted keys, exact unique single-control focus/click/type) with zero reasoning model, API key, or network request; complex/ambiguous requests under `deterministic` return the actionable reasoning-provider prompt with no silent cloud fallback. `ComputerProviders` is now mandatory and the legacy `ComputerState.route`/`model` runtime fallback is removed; saved route fields remain migration/setup compatibility state only. `computerFailureMessage()` maps provider failures to user-facing prompts, and `index.ts` wires explicit provider callbacks. `tests/security/browser.test.ts` covers all four reasoning providers, conflicting legacy modes, missing Gemini credentials and managed sign-in, and zero unauthorized cloud fallback. `tests/security/computer.test.ts` covers deterministic offline commands, explicit provider routing over conflicting saved routes, a genuine focus-then-type multi-step task with one-use approval and fresh `first`/`focused`/`typed` observations, plus changed-observation dispatch blocking and existing recovery behavior. `npm run check` passed (typecheck, 21 files / 230 tests, production build). Native Electron e2e specs were not run (interactive desktop required).

#### 11.3.4 — Provider IPC/UI integration and combination verification

- **Objective:** Expose independent provider settings through validated IPC and minimal UI controls, and verify all target provider combinations.
- **Scope:** `apps/desktop/src/main/index.ts` and preload/IPC validation, `apps/desktop/src/renderer/setup.tsx` (minimal provider selection only), `apps/desktop/src/renderer/computer.tsx` (remove conflicting route/model controls), `apps/desktop/src/renderer/disclosures.ts`, `tests/security/setup-compatibility.test.ts`, `tests/security/provider-disclosures.test.ts`, `tests/security/speech-decoupling.test.ts`, `tests/e2e/*`, and cross-combination security tests.
- **Dependencies:** `11.3.1`, `11.3.2`, `11.3.3`.
- **Requirements:**
  - Validate new provider fields at runtime IPC boundaries and serialize them through `SetupState`.
  - Provide minimal settings controls to select speech and reasoning providers without breaking existing `data-testid` selectors, accessibility, DPAPI masking, or recovery banners.
  - Do not implement the WP 11.7 General/Advanced settings redesign or WP 11.6 onboarding in this subtask.
  - Verify all 5 target combinations and offline local speech + deterministic commands with zero network traffic.
- **Acceptance criteria:** All 5 combinations pass unit/security boundary tests; invalid provider values are rejected; migration and existing setup regressions pass.
- **Required evidence:** Updated Vitest security suite (`setup.test.ts`, `computer.test.ts`, `handsfree.test.ts`) passing in `npm run check`.
- **Status:** `Complete — reviewed` (2026-12-17). Evidence: replaced the temporary `legacyModeProviders`/`selectLegacyMode`/`resolveLegacyModeSettings` bridge and mode-based renderer radios with independent speech/reasoning provider selects in `setup.tsx`, saved `draft` directly through `Voice.save()` which parses and persists explicit providers, removed the conflicting Computer-use provider/model controls while preserving `computer.json` route/model migration/compat state, exposed persistence errors via `providerSettingsPersistenceError` in `SetupState`, added provider readiness/availability and privacy-disclosure helpers, verified all five target combinations plus credential-missing, managed-sign-in, cancellation, invalid-input rejection, and offline local speech + deterministic command execution with zero network calls; `npm run check` passed (typecheck, Vitest security suite, production build). Cohere combinations verify provider *configuration/routing only* (`cohere_nano` is explicitly `cohere_nano_unavailable` with no cloud fallback); actual Cohere transcription is deferred to WP 11.4. Native Electron e2e specs were not run (interactive desktop required); their mode-only saves were updated to explicit provider saves.

### WP 11.4 — Cohere Nano Integration (Isolated Native ASR Sidecar)

- **Objective:** Integrate `transcribe.cpp` + Cohere Transcribe 2 Nano into `packages/speech/` and `apps/desktop/src/main/` as an isolated child process with persistent warm loading and configurable idle unload.
- **Dependencies:** `11.1`, `11.2`, and `11.3.1–11.3.4` (parent gate inherited by all subtasks unless a narrower dependency is listed).
- **Parent acceptance criteria:** Warm speech-to-transcript runs through companion mouse PTT, `Ctrl+Alt+Space`, Settings test, and hands-free; Stop cancels mid-inference within the `<= 250 ms` fence target; worker crash leaves the app responsive and fails closed; `whisper.cpp` remains selectable in Advanced Settings.
- **Required evidence:** Vitest sidecar lifecycle/cancellation/crash tests + Electron synthetic-audio PTT & hands-free tests.
- **Known risks:** Native addon loading inside Electron ASAR (`asarUnpack` configuration required); Vulkan driver hangs requiring hard kill.
- **Status:** `Complete — reviewed` (technical lead approval of `e9fb2b6`; merged to `main` 2026-12-19). All subtasks `11.4.1–11.4.4` are complete and reviewed. Outstanding acceptance limits are preserved: physical-microphone acceptance remains unclaimed, full native Electron acceptance remains incomplete (the five previously documented native foreground/scan failures remain deferred), live Gemini native checks remain unverified, clean dictation remains deferred until supported by an appropriate production path and verified runtime capability, and the 250 ms cancellation deadline is an engineering acceptance budget, not an unconditional hard real-time guarantee. See [evaluation](evaluation.md#phase-1144--voice-hands-free-and-settings-test-integration-evidence-2026-12-18).

#### 11.4.1 — LocalSpeechWorker sidecar lifecycle

- **Objective:** Add a `LocalSpeechWorker` sidecar manager around the isolated worker with bounded in-memory transport, warm residency, idle unload, and crash containment.
- **Scope:** New `LocalSpeechWorker` manager in the speech/main boundary, spawn/ASAR-safe resolution of the existing `services/local-speech-worker/` process, runtime manifest/path configuration, and focused lifecycle tests.
- **Dependencies:** `11.1`, `11.2` (in addition to the WP 11.4 parent gate).
- **Requirements:**
  - Spawn the native ASR runtime only in an isolated child process, never inside Electron main.
  - Pass bounded in-memory PCM16 -> float32 input with zero temporary audio or transcript files.
  - Support warm model residency and configurable idle unload (default 5 minutes).
  - On worker crash or forced termination, mark the worker unloaded without crashing the app; never auto-retry the failed turn or fall back to cloud.
  - Do not implement model downloads/ModelManager (WP 11.5) or UI wiring (11.4.4).
- **Acceptance criteria:** Tests cover spawn/warm request/idle unload/crash containment, zero temporary audio or transcript files, and no cloud fallback.
- **Required evidence:** Focused Vitest worker lifecycle tests passing with the pinned prototype runtime.
- **Status:** `Complete — reviewed` (2026-12-17). Evidence: `apps/desktop/src/main/local-speech-worker.ts` integrates the validated `services/local-speech-worker/` prototype (manager.mjs) into the Electron main-process lifecycle — single-flight manager initialization, terminal and idempotent disposal, bounded application shutdown (`before-quit` blocks every quit request with `event.preventDefault()` until cleanup finishes, distinguishes `shutdownInProgress` from `shutdownComplete`, runs `shutdown()` — cancel within the 250 ms fence then SIGKILL if still resident — then `app.quit()`; cleanup errors are caught so shutdown always resumes to `app.quit()`), ASAR-safe dev path resolution to the pinned Q5_K_M CPU-baseline runtime, bounded in-memory PCM16 transport, warm residency with configurable 5-minute idle unload, crash containment (fails closed, no auto-retry, no cloud fallback), and no orphaned worker PID on shutdown. `tests/security/local-speech-worker-lifecycle.test.ts` adds 24 focused Vitest lifecycle/security tests (including repeated concurrent shutdown calls and cleanup failures when cancel/kill/dispose throw); `tests/security/local-speech-worker-integration.test.ts` adds 6 real-runtime integration tests (pinned model SHA-256 verification, warm + transcription, idle unload, shutdown dispose/shutdown, no orphaned PID). `npm run check` passes (typecheck, 270 Vitest tests across 23 files, production build). `scripts/evaluate-local-speech-memory.mjs` recorded RSS stabilizing across repeated warm bursts (~410–414 MB flat, growth −4 MB) with no continuous growth. Model downloads/ModelManager (WP 11.5), turn-fenced cancellation (11.4.2), silence gate (11.4.3), and voice pipeline/UI wiring (11.4.4) were deferred to their subtasks; WP 11.5 was not yet implemented when this task closed (it is now complete — reviewed; see WP 11.5 above).

#### 11.4.2 — Turn-fenced cancellation and Stop handling

- **Objective:** Enforce generation-fenced cancellation across sidecar turns and make cancellation boundedly responsive.
- **Scope:** `LocalSpeechWorker` request/cancel protocol, generation fencing, timeout/hide/Stop cancellation hooks in the sidecar manager, and focused cancellation tests.
- **Dependencies:** `11.4.1`.
- **Requirements:**
  - Fence each turn by `turnId`; ignore late worker output from cancelled or superseded turns.
  - On independent Stop (`Ctrl+Alt+.`), timeout, or hide, abort the active turn and `kill()` the worker when cooperative cancellation does not complete within the `<= 250 ms` fence target.
  - Never auto-retry a cancelled turn.
- **Acceptance criteria:** Tests verify generation fencing, late-output rejection, cooperative cancel then hard kill, null temp-file output, and no automatic retry.
- **Required evidence:** Focused Vitest cancellation tests and recorded fence timing evidence.
- **Status:** `Complete — reviewed` (2026-12-17). Evidence: `apps/desktop/src/main/local-speech-worker.ts` now fences each turn by `turnId` and increments a wrapper `generation` on every `cancel()`/`dispose()`/`shutdown()`. An in-flight `transcribe()` rejects with `cancelled` when its generation no longer matches, and `isCurrent(turnId)` lets callers reject late worker output from cancelled or superseded turns. `cancel()` clears the active `turnId` before delegating to the manager, which cooperatively aborts the turn and hard-kills (SIGKILL) the worker if it does not stand down within the `<= 250 ms` cancel fence. Cancelled turns are never auto-retried; a subsequent `transcribe()` is a fresh, explicit attempt. No cloud fallback surface exists. `tests/security/local-speech-worker-cancellation.test.ts` adds 11 focused Vitest cancellation tests and `tests/security/local-speech-worker-hard-kill.test.ts` adds 10 hard-kill tests against the actual manager with controlled unresponsive child processes (inference cancellation exhausts the 250 ms fence → SIGKILL within documented fence bounds; cancel during model loading terminates immediately; stale output never delivered; concurrent cancellation shares one single-flight operation; cancel before initialization/while idle/during load then recover; repeated cancel/recovery cycles; process-inspection failure cannot produce a passing assertion). `npm run check` passes (typecheck, 293 Vitest tests across 25 files, production build); reproducible fence-timing benchmark in `scripts/evaluate-local-speech-cancel.mjs` (`npm run speech:cancel`), evidence in `docs/evaluation.md` (#Phase-1142). Review findings addressed: cancellation upper bounds asserted with documented scheduling tolerance around 250 ms; process-liveness verification fails closed on inspection errors (including exit-code validation and exit-code/signal checking); `#cancelPromise` single-flight fence uses assign-then-check pattern with `#performCancellation` extraction so a resolved cancellation promise can never permanently block subsequent transcription; overlapping cancels share one operation; no unhandled rejections from stopExecutors. Timing follow-up (WP 11.4.4 final acceptance): the ±50 ms fence tolerance was removed; the cooperative wait now ends at an internal monotonic deadline (`cancelFenceMs - cancelKillReserveMs`, 200 ms with the measured 50 ms reserve) so SIGKILL issuance stays inside the 250 ms external deadline; `tests/security/local-speech-worker-hard-kill.test.ts` now has 12 tests and 10-iteration benchmark evidence is in `docs/evaluation.md`. Only the technical lead authorizes "reviewed" status.

#### 11.4.3 — Silence gate, command-grammar tolerance, and speech metadata

- **Objective:** Satisfy the WP 11.2 adoption conditions before production wiring: suppress silence hallucinations, tolerate known command homophones, and define speech mode/language/vocabulary metadata.
- **Scope:** Pre-model energy/silence gate, homophone-tolerant deterministic command grammar, `Verbatim` (commands) vs. opt-in `Clean` (dictation) mode semantics, `speechLanguages` 14-language expansion, `speechVocabulary` unsupported disclosure contract, and corpus tests.
- **Dependencies:** `11.4.1`.
- **Requirements:**
  - Apply a pre-model energy/VAD gate so silence probes produce no hallucinated transcript (WP 11.2 measured 3/5 -> 0/5 with the gate).
  - Tolerate documented homophone cases (for example `write`/`right`) without weakening deterministic command safety or effect boundaries.
  - Define `Verbatim` as the default for commands and `Clean` as explicit opt-in for dictation.
  - Expand `speechLanguages` to the 14 supported languages and disclose that custom `speechVocabulary` is unsupported.
- **Acceptance criteria:** Corpus tests verify zero silence hallucinations, homophone command cases, mode semantics, supported-language metadata, and vocabulary disclosure; no production UI wiring is required by this subtask.
- **Required evidence:** Corpus test results recorded in `docs/evaluation.md`/handoff as appropriate.
- **Status:** `Complete — reviewed`. Evidence: `tests/security/speech-gate-grammar-metadata.test.ts`, `LocalSpeechWorker.transcribe()` 0.002 RMS floor for Cohere Nano vs 0.003 for existing providers, and measured Q5_K_M corpus results in `docs/evaluation.md` (#Phase-1143).

#### 11.4.4 — Voice, hands-free, and settings test integration

- **Objective:** Wire Cohere Nano into companion mouse PTT, `Ctrl+Alt+Space`, Settings test, hands-free, and provisional captions while preserving the `whisper.cpp` path.
- **Scope:** `apps/desktop/src/main/voice.ts`, `speech-preview.ts`, `handsfree.ts`, `main/index.ts`, minimal Settings test wiring in `setup.tsx`, and Electron synthetic-audio tests.
- **Dependencies:** `11.3.2`, `11.4.1`, `11.4.2`, `11.4.3`.
- **Requirements:**
  - Run warm speech-to-transcript through companion mouse PTT, `Ctrl+Alt+Space`, Settings test, and hands-free.
  - Keep `System.Speech` provisional captions while Cohere runs; surface actionable local errors for missing runtime/model without cloud fallback.
  - Stop cancels mid-inference within the `<= 250 ms` fence target; worker crash leaves the app responsive and fails closed.
  - Keep `whisper.cpp` selectable in Advanced Settings/existing controls and preserve its regression behavior.
  - Do not implement the WP 11.5 ModelManager or full WP 11.7 settings redesign here; use the existing pinned/dev runtime path for tests.
- **Acceptance criteria:** Electron synthetic-audio PTT, Settings test, and hands-free tests pass; cancellation and crash tests pass; `whisper.cpp` remains selectable; no cloud fallback occurs.
- **Required evidence:** Vitest sidecar lifecycle/cancellation/crash tests + Electron synthetic-audio PTT & hands-free tests.
- **Status:** `Complete — reviewed` (approved at commit `e9fb2b6`; fast-forwarded to `main` 2026-12-19; post-merge `npm run check` passed). Physical-microphone acceptance remains unclaimed, full native Electron acceptance remains incomplete (the five documented native foreground/scan failures remain deferred), live Gemini native checks remain unverified, clean dictation remains deferred until supported by an appropriate production path and verified runtime capability, and the 250 ms cancellation deadline is an engineering acceptance budget, not an unconditional hard real-time guarantee. See `docs/evaluation.md` #Phase-1144.

### WP 11.5 — Model and Runtime Management
- **Objective:** Implement `ModelManager` in Electron main to handle hardware checks, disk space validation, trusted manifest verification, resumable downloads, SHA-256 verification, atomic installs, repair, and removal.
- **Scope:** Embedded immutable manifest generated deterministically from `scripts/local-speech-manifest.mjs` (future installer signing authenticates the application bundle; no manifest is fetched or overridden at runtime), `%LOCALAPPDATA%\Latham\` storage layout (`LATHAM_TEST_DATA_DIR` isolation only in `--latham-test`), resumable single-stream Range download client with strict pinned Hugging Face URL and CDN redirect allowlists, bundled native runtime verification, Offline edition bundled-model detection, and a validated preload/IPC bridge.
- **Dependencies:** `11.1`, `11.4.1-11.4.4`.
- **Implementation requirements:** Bundle native speech runtime DLLs in app resources (no runtime executable downloads); implement single-flight lock, cancel/resume, constant-time SHA-256 + byte-size verification, failed-download cleanup, and repair/remove controls.
- **Acceptance criteria:** Unit/integration tests verify interrupted download resume, SHA-256 mismatch rejection/deletion, insufficient disk block, concurrent install prevention, arbitrary URL rejection, and Offline bundled detection without internet.
- **Required evidence:** New `tests/security/model-manager.test.ts` + Electron isolated-dir lifecycle verification.
- **Known risks:** Hugging Face 429 rate limits on shared IPs remain; WP 11.5 uses single-stream Range requests with bounded retries and no mirrors or automatic fallback. GitHub Releases model sources and arbitrary runtime/executable downloads are rejected.
- **Status:** `Complete — reviewed` (technical lead approval of commit `ef5f381`, merged to `main` 2026-12-23; post-merge `npm run check` and manifest `--check` passed). `apps/desktop/src/main/model-manager.ts` implements the single authoritative `ModelManager` in Electron main and `apps/desktop/src/main/model-ipc.ts` exposes only guarded `modelStatus`, `modelInstall`, `modelCancel`, `modelRepair`, and `modelRemove` IPC handlers (component ID input only; stable error IDs with no paths/URLs/raw network errors). The embedded manifest is generated by `scripts/generate-model-manifest.mjs` into `packages/contracts/src/model-manifest.generated.ts` with deterministic `--check`; strict validation lives in `packages/contracts/src/models.ts`. Only pinned Q5_K_M (`cohere-transcribe-2-nano-q5_k_m`, revision `e964315c3683c5c767418452ccce0819f455ac11`, 385,788,960 bytes, SHA-256 `b4777c482d026ef4f9b9df26692e41abf0a214cf4324ebbee86756e97c16286f`; approved redirect hosts `cdn-lfs.huggingface.co`/`us.aws.cdn.hf.co`) is managed; Q4_K_M/Q8_0 remain benchmark provenance entries. Native runtime files (`transcribe-cpp@0.6.0`, `@transcribe-cpp/win32-x64-cpu-vulkan@0.6.0`, `koffi@3.5.0`), worker entrypoints, and the Koffi FFI addon are bundled under `resources/native/speech` by `scripts/package-preview.mjs`; packaged production resolves only those resources and never `.test-artifacts`/dev `node_modules`. F1 startup readiness is enforced by `apps/desktop/src/main/startup-gate.ts` (`setupState()` throws `controllers_not_ready` before readiness; callbacks during initialization are dropped safely; boot awaits `initialize()` and propagates `initialModelStatus` into `SetupState`). F2/F3 routine mutations fence pending path resolution/manager initialization/warm-up, call `cancel("model_mutation")` + `unload({ terminate: true })` + `waitForExit()`, and fail closed with `model_worker_unconfirmed` unless `exited === true` and `loaded === false`; idle cooperative unload remains `terminate: false` and terminal `shutdown()` remains terminal for quit only. Mutations are serialized by an in-process guard plus atomic exclusive lock and use generation-fenced cancellation with a final commit fence before same-volume atomic rename; cancellation before commit preserves valid partials, checksum/size failures delete partials, corrupt/incomplete downloads never override a verified bundled model or auto-download, and removal preserves provider selections, credentials/DPAPI data, settings, and unrelated files. Status is read-only and offline; the verified-file identity cache avoids rehashing unchanged files and rejects junctioned/unsafe caches. Verification evidence: `npm run check` passed (typecheck, **32 files / 431 Vitest tests**, production build); focused 10-file run passed **128/128** including `model-manager.test.ts` (25), `model-ipc.test.ts` (7), `model-mutation-fencing.test.ts` (16), `model-production-acceptance.test.ts` (7), `startup-readiness.test.ts` (5), and worker lifecycle/cancellation/hard-kill/integration suites (`local-speech-worker-hard-kill.test.ts` 13); `node scripts/setup-local-speech-runtime.mjs --verify` re-verified 34 artifacts; `node scripts/evaluate-local-speech-safety.mjs` passed 11/11 and `node scripts/evaluate-local-speech-lifecycle.mjs` passed 12/12; `npm run speech:cancel` passed 5/5 (hard-kill initiation max 204.00 ms); Q5_K_M CPU gate benchmark PASSED (117 clips, 0 inference errors, 0/5 probe hallucinations, 79/80 = 98.75% speech intent, 20/20 = 100% quiet intent); production speech activation Playwright suite passed 6/6; `npm run package:preview` built the unsigned preview (zip 178,447,835 bytes, SHA-256 `ebd7194b2beb4445c947853291b8b732d4e6a979d276497e25bc61c449973106`), headless packaged verification outside the repo proved packaged manager/worker/runtime/FFI resolution with no dev fallback, native load, synthetic PCM transcription, cancellation, cooperative unload, confirmed mutation exit, and fresh transcription after mutation termination (`fetchCalls: 0`), isolated packaged Electron startup verified missing/verified/corrupt states in `SetupState`, and `scripts/check-preview.mjs chrome` passed 26/26 after a one-line verification-script navigation fix. Five temporary negative controls (checksum comparison, redirect host allowlist, pre-commit cancellation fence, worker-unload confirmation, exit confirmation) each failed their targeted test and were restored; a sixth closure negative control temporarily restored consume-on-read stale-exit discarding, failed the repeated-removal regression test, and was restored (focused suite 128/128). Worker exit evidence persists across repeated remove/repair attempts and stale-manager records are cleared only on positive `exited === true`; manager hard-kill records survive new spawns and second kills until the exact child exits; permanently unconfirmable exits remain blocked with `model_worker_unconfirmed`. Restarting Latham resets in-memory unresolved-exit tracking but does not prove an unconfirmed child process terminated; restart is therefore not guaranteed safe recovery if a worker remains alive. Final WP 11.5 verification is distinct from previously accepted historical benchmark results; not executed/claimed: live Hugging Face download, clean-machine/offline acceptance, physical-microphone acceptance, full native Electron e2e, human-interactive visual acceptance, and same-user-process adversarial security assurance; see [Evaluation](evaluation.md#phase-115---modelmanager-evidence-2026-12-20).

### WP 11.6 — Consumer Onboarding
- **Objective:** Build the guided first-launch onboarding wizard (Screens 1–5 + optional Screen 6) per [docs/onboarding.md](onboarding.md).
- **Scope:** Welcome & active-window disclosure, Voice Engine choice (On-device vs. Cloud), Preparing Engine real-progress step (download/verify or Offline verify or Gemini connect), Microphone setup (device picker, live RMS meter, test recording + transcript check), Ready & First Command (`Open Notepad`), and optional Intelligent Control screen.
- **Dependencies:** `11.3.1–11.3.4`, `11.5`.
- **Implementation requirements:** Accessibility compliance (keyboard nav, focus management, `aria-live`, DPI scaling, reduced motion), zero technical jargon on primary screens, explicit consent checkboxes, no continuous listening by default, and skipping to companion only after completion or explicit "Set up voice later".
- **Acceptance criteria:** Playwright Electron E2E tests verify Standard download flow (mocked local HTTP server), Offline skip-download flow, Cloud flow, error recovery (disk full / hash mismatch / bad key / denied mic), and returning-user direct companion launch.
- **Required evidence:** `tests/e2e/onboarding.spec.ts` passing + inspected screenshots across 100%/150% DPI and `680x520` viewport.
- **Known risks:** First-launch Settings window show/focus race (must preserve existing `setup:ready` + `showInactive()`/`focus()` fix).
- **Status:** Complete — reviewed (R1 `4020e3f`, R2/R2.1 `5212545`, R3 `44e3bf6`, R4 `4c9cf73` approved; on `wp-11-6-onboarding`, unmerged to `main`) (onboarding contracts, validated atomic `onboarding.json` store, gating/resume/legacy migration derivation, and safe `SetupState.onboarding`; migration eligibility retains the onboarding gate until the completion marker is persisted; only an absent marker can silently migrate through the explicit startup operation, explicit in-progress markers never migrate, ineligible startup users persist explicit progress so later speech readiness cannot bypass onboarding, and failures remain retryable; R2.1 retains initial absent-marker legacy classification in memory across failed writes so ineligible retries cannot upgrade to completion while eligible retries enforce live agreement/speech; failed writes cannot guarantee classification across process restarts and no new persistence mechanism is claimed; R3 bounded `openSync`/`readSync`/`closeSync` loading reads at most 4097 bytes, handles short reads, closes descriptors in `finally`, distinguishes `ENOENT` from unreadable/invalid markers, and preserves unusable markers without migration/save writes; R4 uses exclusive uniquely named `wx` temp files in the same directory with `0o600` where supported, bounded collision retries, descriptor close in `finally`, atomic `renameSync` after full write, and cleanup only of operation-owned temp files on write/rename failure without overwriting pre-existing temp or unrelated provider/credential/permission files; no fsync/crash-durability claim; focused tests in `tests/security/onboarding.test.ts` 38/38; no live-provider, physical-microphone, packaged, or native Electron acceptance claimed). WP 11.6.2a gate/IPC/visibility slice complete - reviewed (technical lead approval of `9c2c3bc`; on `wp-11-6-onboarding`, unmerged to `main`; `apps/desktop/src/main/onboarding-gate.ts`, `onboarding-ipc.ts`, explicit validated `progress`/`complete`/`completeVoiceLater` store actions, guarded `setup:onboarding-progress`/`complete`/`voice-later` IPC, startup/state/revocation visibility sync, minimal Settings gate card; focused `tests/security/onboarding-gate.test.ts` 20/20; `npm run check` 34 files / 489 tests). WP 11.6.2b companion e2e fixture alignment implemented - awaiting technical lead review: strict schema-valid completed marker helper seeded only in existing specs/fixtures expecting unlocked companion/settings behavior while preserving live agreement, first-run/fail-closed tests remain unseeded, and stale pre-existing UI assertions in updated specs were aligned; focused companion/setup/speech-activation Playwright 21/21 passed, computer-native companion confirmation 1/1 passed, shared browser/workflow/compatibility fixture run 33 passed/3 unrelated environment-preexisting failures; no production gate/store/IPC/renderer changes; no full wizard UI, `tests/e2e/onboarding.spec.ts`, DPI screenshots, native Electron e2e, live-provider, physical-microphone, or packaged acceptance claimed. Remaining onboarding wizard UI/acceptance and WP 11.7-11.12 are not started and remain unauthorized. WP 11.5 is complete - reviewed at `ef5f381`, merged to `main` 2026-12-23.

### WP 11.7 — Simplified and Advanced Settings
- **Objective:** Reorganize Settings into clean consumer-facing **General** controls and power-user **Advanced settings**, with live data-destination privacy indicators.
- **Scope:** Refactor `apps/desktop/src/renderer/setup.tsx` and subpanels; add live privacy banner reflecting `speechProvider` x `reasoningProvider` combination; add Model Storage & Repair card; place Whisper paths, Ollama, quantization, threads, GPU, idle unload, and legacy adapters cleanly under Advanced Settings.
- **Dependencies:** `11.3.1–11.3.4`, `11.5`, `11.6`.
- **Implementation requirements:** Preserve all existing accessibility landmarks, skip links, DPAPI key masking, and recovery banners (`I've checked — continue`).
- **Acceptance criteria:** Ordinary user can switch between Basic Offline, Local Speech + Cloud Gemini, and Cloud Live without seeing file paths; power users retain full Whisper/Ollama/managed/extension controls; privacy banner accurately updates on every route combination.
- **Required evidence:** Playwright settings & accessibility checks + unit tests for `SetupState` serialization.
- **Known risks:** Breaking existing `data-testid` / Playwright selectors used by Phases 0–10 regression suites (update or preserve selectors carefully).
- **Status:** `Not started`.

### WP 11.8 — Standard Edition Packaging
- **Objective:** Replace raw ZIP-only preview packaging with a consumer-grade per-user Windows x64 **Standard NSIS installer** (`~150–250 MB` est.) via `electron-builder`.
- **Scope:** Configure `electron-builder` NSIS (`perMachine: false`), `asarUnpack` for Koffi/`transcribe.cpp` DLLs and C# helpers, third-party license notices (`THIRD-PARTY-NOTICES.txt`), uninstaller cleanup options, Start Menu shortcut, and updated `scripts/check-release-signatures.ps1` covering all 7 `.exe` helpers + native addons.
- **Dependencies:** `11.4.1–11.4.4`, `11.5`, `11.6`, `11.7`.
- **Implementation requirements:** Exclude `.env*`, test fixtures (`Latham.NativeFixture.exe`), managed-service scripts, and user data; validate installed app startup outside source checkout.
- **Acceptance criteria:** Standard installer installs cleanly without admin rights, launches onboarding, passes `check-preview`-equivalent packaged checks, upgrades over prior Standard install preserving settings/models, and uninstalls cleanly.
- **Required evidence:** Recorded installer byte size, clean-VM/sandbox install/upgrade/uninstall log, and signature-preflight verification (or documented signing blocker status).
- **Known risks:** ASAR path resolution breaking `Latham.*.exe` or Koffi DLL loading; AV false positives on unsigned binaries.
- **Status:** `Not started`.

### WP 11.9 — Offline Edition Packaging
- **Objective:** Produce the self-contained **Offline NSIS installer** (`~700–850 MB` est.) from the identical codebase by bundling the verified Cohere Transcribe 2 Nano GGUF weights and model provenance notices.
- **Scope:** Shared `electron-builder` config variant bundling `bundled-models/`, Edition detection in `ModelManager`, offline onboarding verification path, and release manifest generation (`SHA256SUMS.txt` + Ed25519 manifest).
- **Dependencies:** `11.8`.
- **Implementation requirements:** Zero code forks; verify size stays well below 2 GB NSIS and GitHub Releases limits; ensure Offline UI never falsely advertises offline LLM reasoning when only local speech + deterministic commands are bundled.
- **Acceptance criteria:** Offline installer size measured; installs and completes onboarding + voice recognition + `Open Notepad` + local Notepad dictation with **network adapter disabled / offline**.
- **Required evidence:** Clean-machine offline installation & command log, verified archive hashes.
- **Known risks:** NSIS solid compression time/memory on 750 MB installer in CI; exceeding 2 GB if future models are accidentally added.
- **Status:** `Not started`.

### WP 11.10 — Clean-Machine Acceptance
- **Objective:** Execute the full clean-machine installation, offline, failure, recovery, and physical microphone acceptance test suite defined in [docs/evaluation.md](evaluation.md).
- **Scope:** Fresh Windows 10/11 profile/VM without Node, Python, Git, Ollama, or API keys: Standard online flow, Offline air-gapped flow, interrupted download, insufficient disk, corrupted hash, runtime crash, upgrade, uninstall, provider switching, cancellation mid-inference, and physical microphone speech accuracy.
- **Dependencies:** `11.8`, `11.9`.
- **Implementation requirements:** Test both synthetic corpus and physical human microphone separately; never simulate clean-machine success from a developer checkout.
- **Acceptance criteria:** All Standard, Offline, and failure-recovery clean-machine scenarios pass; zero temporary audio files created; zero actions after cancellation; zero regressions on Phases 0–10 verified checks.
- **Required evidence:** Clean-machine acceptance report and measurements recorded in `docs/evaluation.md`.
- **Known risks:** Windows SmartScreen warning while unsigned; OS focus refusal edge cases from 10D.2.
- **Status:** `Not started`.

### WP 11.11 — Security, Privacy and Dependency Review
- **Objective:** Audit all new Phase 11 code paths, dependencies, model provenance, licenses, and threat mitigations before any public release.
- **Scope:** Verify Apache 2.0 / MIT notice compliance, manifest authentication, zero plaintext keys/audio/transcripts on disk, zero silent cloud fallback, no arbitrary URL/executable downloads, `check-release-signatures.ps1` completeness, and threat model updates.
- **Dependencies:** `11.10`.
- **Implementation requirements:** Run `npm run check`, `npm run evaluate`, `node scripts/check-preview.mjs` (updated for installers), and independent manifest verification.
- **Acceptance criteria:** All security boundary tests pass; zero unattributed third-party dependencies or unpinned model binaries.
- **Required evidence:** Signed-off audit checklist in `docs/dependencies.md` and `docs/threat-model.md`.
- **Known risks:** Unresolved owner licensing decision blocking SignPath code signing.
- **Status:** `Not started`.

### WP 11.12 — Documentation and Release Readiness
- **Objective:** Reconcile all user guides, benchmarks, hardware requirements, and release blockers before tagging a consumer preview or public release.
- **Scope:** Finalize measured minimum/recommended specs, actual installer sizes, actual benchmark tables, release notes, and explicit status of any remaining release blockers (e.g., Authenticode code signing).
- **Dependencies:** `11.11`.
- **Implementation requirements:** Remove any stale developer-only wording from consumer README/help docs; ensure zero unverified claims.
- **Acceptance criteria:** All docs accurate against measured build artifacts; release gates in `docs/release-operations.md` updated truthfully.
- **Required evidence:** Final release readiness report and reproducible GitHub Release tag checklist.
- **Known risks:** Owner decision required on public license and code signing before removing the "preview / unsigned" warning.
- **Status:** `Not started`.

---

## 2. Subsequent Consumer Milestones (Phases 12–15)

| Phase | Milestone Name | Objective & Scope | Entry Dependency | Key Risks / Notes |
|---|---|---|---|---|
| **Phase 12** | **Automatically Managed Local Reasoning** | Eliminate manual Ollama installation by integrating an optional, automatically managed `llama.cpp` (`llama-server` or `node-llama-cpp`) sidecar for local structured target selection & simple planning (`1.5B–4B` Apache/permissive instruction models, GBNF JSON schema, RAM/GPU-aware model selection, explicit download consent). | Phase 11 | ~1–2.8 GB model size; CPU inference latency; structured JSON/tool-calling reliability on small models; must remain optional (deterministic commands always work without it). |
| **Phase 13** | **Local Vision & Desktop Understanding** | Add automatically managed local multimodal vision (`mmproj` + small VLM in `llama.cpp` + Windows OCR fusion) so visual desktop understanding can work offline without Gemini or manual Ollama vision setup, preserving password/terminal masking and coordinate-click confirmation. | Phase 12 + Phase 10D | High VRAM/RAM demand on CPU-only laptops; slow vision prefill latency; must not bypass coordinate confirmation or app denials. |
| **Phase 14** | **Broader Windows App Compatibility & Accessibility** | Resolve remaining Phase 10D native focus/UIA reliability gaps (`10D.2`, `10D.8`), expand verified app profiles beyond Notepad/Calculator, add Narrator/assistive-technology verification, physical mixed-DPI/multi-monitor acceptance, and non-English command grammar exploration. | Phase 10D + Phase 11 | Windows focus-stealing restrictions (UIPI / `SetForegroundWindow`), custom-drawn Electron/Chromium UIA trees, WCAG/screen-reader testing on real AT hardware. |
| **Phase 15** | **Trusted Public Distribution & Release Operations** | Resolve public licensing/contributor terms, acquire trusted Windows Authenticode signing (SignPath OSS or paid CA), implement signed automatic delta/in-app updates (`electron-updater` + Ed25519 verification), and optionally launch hosted managed AI if owner approves infrastructure budget. | Phase 11.11 + Owner decisions | Requires owner decisions on source license, signing budget (if not OSS), and hosting budget (if managed service goes public). |
