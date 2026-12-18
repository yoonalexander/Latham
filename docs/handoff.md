# Latham development handoff

**Updated:** December 17, 2026

This file is the concise record of current development state, outstanding blockers and the next eligible task. Work follows the supervised incremental workflow in [AGENTS.md](../AGENTS.md): complete only the assigned task, commit and push, then stop for technical lead review. Detailed requirements live in [roadmap.md](../roadmap.md) and the linked specifications.

## Current state

- Phases 0–9 remain at their published implementation scope and acceptance limits; other-platform and hardware gates stay open ([roadmap](../roadmap.md)).
- Phase 10A–10C have a working implementation preview. Phase 10D acceptance is incomplete: `10D.1` and `10D.5` passed; `10D.2`, `10D.3`, `10D.4`, `10D.6`, `10D.7`, `10D.8` and `10D.9` remain open ([checklist](../roadmap.md#phase-10d-acceptance-checklist)).
- Phase 11.1–11.2 are complete as isolated feasibility and benchmark evidence. Phase 11.2 physical-microphone runs and the Gemini Live comparison remain outstanding; the silence gate and command-grammar adoption conditions are carried into task `11.4.3` ([evaluation](evaluation.md#phase-112--speech-benchmark-evidence)).
- Phase 11.3.1 is complete and reviewed: provider contracts (`speechProvider`, `reasoningProvider`), strict v3 settings/browser-consent validation, recoverable persistence-error handling, and `providers.json`/`computer.json`-aware schema v3 migration in `packages/contracts/src/setup.ts`, `packages/contracts/src/computer.ts`, and `apps/desktop/src/main/provider-store.ts`, with focused coverage in `tests/security/provider-migration.test.ts`.
- Phase 11.3.2 is complete — reviewed: `Voice.prepareSession()`/`finish()` route strictly by `speechProvider`, `Voice.test()` routes by `reasoningProvider`, `createLiveSpeech()` selects `GeminiLiveSpeech` only for `gemini_live` (keeping `System.Speech` preview captions for `cohere_nano`, `whisper_cpp`, and `managed`), and `idleNotice()`/`talk()`/managed messages use explicit providers without silent local/cloud fallback. A minimal temporary setup compatibility bridge in `packages/contracts/src/setup.ts`, `Voice.save()`, and the existing renderer mode/quick-setup controls updates explicit providers for legacy mode-only actions (including fresh local whisper paths, Gemini-to-local switching followed by valid Whisper path configuration, and persisted settings), preserves independently selected providers, and avoids cloud routing after a legacy switch to local; renderer readiness/display, preview labels, and setup/hands-free privacy disclosures derive from explicit speech and reasoning providers rather than legacy mode. Focused coverage is in `tests/security/speech-decoupling.test.ts`, `setup-compatibility.test.ts`, `provider-disclosures.test.ts`, `setup.test.ts`, `speech-preview.test.ts`, and `managed.test.ts`; `npm run check` passed (typecheck, 21 files / 211 tests, production build). Native Electron e2e specs were not run (interactive Windows desktop required). Full provider UI controls remain deferred to `11.3.4`, and `browser-controller.ts` reasoning routing was completed under `11.3.3`.
- Phase 11.3.3 is complete — reviewed: `browser-controller.ts` routes candidate decisions strictly via `reasoningProvider` (`deterministic`, `ollama`, `gemini`, or `managed`) and `computer.ts` executes exact deterministic commands without a reasoning model, API key, or network request while refusing complex/ambiguous deterministic requests without cloud fallback. `ComputerProviders` is mandatory; the legacy `ComputerState.route`/`model` reasoning fallback is removed, while saved route fields remain migration/setup compatibility state. `tests/security/browser.test.ts` covers all four providers, conflicting legacy modes, missing Gemini credentials/managed sign-in, and zero unauthorized cloud fallback. `tests/security/computer.test.ts` restores genuine multi-step approval and fresh-observation regressions (focus then type with `first`/`focused`/`typed` observations), retains changed-observation and recovery coverage, and checks explicit routing over conflicting saved routes. `npm run check` passed (typecheck, 21 files / 230 tests, production build). Native Electron e2e specs were not run (interactive desktop required); their `Computer` construction was updated for the mandatory provider contract.
- Phase 11.3.4 is complete — reviewed: all five provider combinations pass unit/security boundary tests, `cohere_nano` is explicitly `cohere_nano_unavailable` with no cloud fallback, and `npm run check` passed (typecheck, Vitest security suite, production build). WP 11.3 (independent provider architecture) is now complete.
- Phase 11.4.1 is implemented — awaiting review: `apps/desktop/src/main/local-speech-worker.ts` integrates the validated `services/local-speech-worker/` prototype into the Electron main-process lifecycle (ASAR-safe dev path resolution to the pinned Q5_K_M CPU-baseline runtime, bounded in-memory PCM16 transport, warm residency with 5-minute idle unload, crash containment with no auto-retry and no cloud fallback, disposal on `app.before-quit`). `tests/security/local-speech-worker-lifecycle.test.ts` adds 11 focused Vitest lifecycle/security tests; `npm run check` passes (typecheck, 253 Vitest tests across 22 files, production build). WP 11.4.2 (turn-fenced cancellation), 11.4.3 (silence gate/grammar), and 11.4.4 (voice pipeline/UI wiring) remain deferred.

## Next eligible task

**Awaiting review: `11.4.1` — LocalSpeechWorker sidecar lifecycle** ([requirements](phase11.md#1141--localspeechworker-sidecar-lifecycle)). Implemented and verified (`npm run check` passes); ready for technical lead review. `11.4.2` (turn-fenced cancellation) is dependency-eligible after `11.4.1` review.

Obtain explicit authorization before starting any task. Commit and push only the authorized task, report the result, and stop for review.

## Outstanding blockers and limits

- **Phase 10D acceptance:** native window discovery/focus, physical-microphone voice, hands-free recovery, multi-step/cross-app tasks, display scaling, and packaged acceptance require an interactive Windows desktop/hardware and recorded evidence.
- **Phase 11.2:** physical microphone measurements and the Gemini Live comparison are outstanding. Production Cohere adoption remains conditional on `11.4.3` (energy/silence gate and homophone-tolerant command grammar). Q5_K_M is the measured default candidate; Q4_K_M is the constrained-machine fallback.
- **Release gates:** Windows Authenticode signing is blocked under the $0 budget; public source license, distribution/contributor terms, provider/privacy eligibility, and managed hosting remain owner/external decisions ([release operations](release-operations.md)). Billing is disabled; no public launch or other platforms are accepted.
- **Task dependencies:** `11.4.x` requires `11.3.x`; automatic model/runtime management is WP 11.5 (not implemented), so `11.4.x` uses the existing pinned/prototype runtime path. Handy integration remains planned, not implemented.

## Environment, checks and code map

- Setup and standard commands: [README](../README.md) and [AGENTS.md](../AGENTS.md). New PCs need Windows 11, Node.js 22+, a clone, `npm ci`, `npm run setup:electron`, and a local `.env.local`; re-enter credentials and permissions because DPAPI keys are profile-bound. Recreate `dist/`, `node_modules/`, and `.test-artifacts/` locally.
- Verification rules: [AGENTS.md](../AGENTS.md) and [evaluation.md](evaluation.md). Distinguish fixture, live-provider, physical-microphone, and packaged evidence; never fabricate results.
- Manual smoke path: hold both mouse buttons, say “open Notepad”, release; open Settings from the tray; try `Ctrl+Alt+.` during work. Resolve any uncertain action with **I've checked — continue** (the previous command is never replayed).

| Area | Entry points |
| --- | --- |
| Companion and mouse push-to-talk | `apps/desktop/src/main/companion.ts`, `control-hold.ts`, `services/windows-helper/ControlKey.cs` |
| Speech capture and streaming | `apps/desktop/src/main/voice.ts`, `speech-preview.ts`, `packages/speech/src/live-transcribe.ts` |
| Providers and settings migration | `packages/contracts/src/setup.ts`, `computer.ts`, `apps/desktop/src/main/provider-store.ts` |
| Local ASR prototype | `services/local-speech-worker/`, `scripts/local-speech-manifest.mjs` |
| Universal task policy and Windows actions | `apps/desktop/src/main/computer.ts`, `services/windows-helper/ComputerAgent.cs` |
| Design and safety | [Design](../Latham_Design_Document.md), [threat model](threat-model.md), [repository guidelines](../AGENTS.md) |
