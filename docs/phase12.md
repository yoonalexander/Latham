# Phase 12 — Automatically Managed Local Reasoning (`llama.cpp` Sidecar)

**Status:** `Complete — reviewed (WP 12.1–12.7 complete on phase-12-local-reasoning; ready for owner review/merge to main)`
**Dependencies:** Phase 11 (independent speech/reasoning providers, `LocalSpeechWorker` sidecar pattern, `ModelManager`, consumer onboarding, and Standard/Offline packaging).
**Related documents:** [Roadmap](../roadmap.md), [Phase 11 Specification](phase11.md), [Technical Design](../Latham_Design_Document.md), [Model Management](model-management.md), [Onboarding UX](onboarding.md), [Distribution](distribution.md), [Threat Model](threat-model.md), [Evaluation](evaluation.md).
**Execution model:** Work is authorized, implemented, and reviewed one work package at a time under [AGENTS.md](../AGENTS.md). Detailed technical contracts live here; [roadmap.md](../roadmap.md) owns sequence and status.

---

## 1. Objective

Eliminate manual Ollama installation and configuration by integrating an optional, automatically managed `llama.cpp` (`llama-server`) sidecar with resource-aware 1.5B–4B instruction GGUF models. Complex voice commands and target selection work 100% on-device without developer setup, API keys, or terminal commands, while deterministic commands remain zero-model, zero-key, and zero-network.

### Entry Gates
- Phase 11 software implementation and `ModelManager` provenance/mutation-fencing contracts are intact.
- Open Phase 10D hardware/native acceptance gates remain tracked independently and are not silently closed by Phase 12.
- Zero additional mandatory infrastructure or API budget (`$0`).

### Work Package Dependency Graph

```text
12.1 Upstream Runtime & Model Feasibility Spike
  |
  +---> 12.2 Hardware Tiering & Reasoning Model Manifest
  |       |
  |       +---> 12.3 Isolated LocalReasoningWorker Sidecar
  |               |
  |               +---> 12.4 Turn-Fenced Cancellation & GBNF Structured Output
  |                       |
  |                       +---> 12.5 reasoningProvider: "local_managed" Integration
  |                               |
  |                               +---> 12.6 Onboarding Screen 6 & Settings UX
  |                                       |
  |                                       +---> 12.7 Packaging & Acceptance
```

---

## 2. Work Packages

### WP 12.1 — Upstream Runtime & Model Feasibility Spike
- **Status:** `Complete — reviewed` (2026-12-29; isolated feasibility & benchmark evidence on `phase-12-local-reasoning`). Evidence: pinned `ggml-org/llama.cpp` `b13793` (`e7cf0447…5e521`, MIT) CPU/Vulkan archives + 23/24 extracted files, PE DLL import audit, and official Apache-2.0 GGUF candidates `qwen2.5-1.5b-instruct-q4_k_m` (`compact`, 1.12 GB) and `qwen3-4b-q4_k_m` (`standard`, 2.50 GB) in `scripts/local-reasoning-manifest.mjs`; verified 49/49 artifacts offline; benchmarked via `npm run reasoning:benchmark` (100% GBNF validity, Vulkan 309.9/586.5 ms median vs. CPU 5,136.7/11,049.4 ms median, 2/2 injection resistance, duplicate-label abstention 0/2 requiring deterministic controller check in WP 12.4). See [Evaluation §Phase 12.1](evaluation.md#phase-121--local-reasoning-feasibility--benchmark-evidence-2026-12-29).
- **Dependencies:** Phase 11.
- **Objective:** Validate official `llama.cpp` / `llama-server` Windows x64 CPU and Vulkan binaries (MIT license) alongside candidate 1.5B–4B Apache-2.0 or equivalent permissive GGUF instruction models.
- **Scope:**
  - Pin exact upstream `llama.cpp` release commit, SHA-256 checksums, DLL dependencies (MSVC runtime / Vulkan), and binary sizes.
  - Benchmark 1.5B–4B candidate GGUF models on named Windows hardware for cold load time, warm inference latency, prompt-eval/token throughput, peak RAM, CPU vs. Vulkan performance, and GBNF-constrained JSON reliability on representative target-selection and abstention fixtures.
  - Record findings, model licenses, and provenance in `docs/evaluation.md` and `docs/dependencies.md`.
- **Acceptance criteria:** Isolated feasibility spike reproduces verified SHA-256 checksums, loads and generates schema-valid GBNF JSON without external network access, and selects default `compact` and `standard` candidate models based on measured accuracy + latency + RAM (not file size alone).
- **Known risks:** CPU-only latency on older laptops; MSVC runtime DLL availability on clean Windows; small-model abstention errors on ambiguous UI candidate lists.

### WP 12.2 — Hardware Tiering & Reasoning Model Manifest
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-12-local-reasoning`). Extended `packages/contracts/src/models.ts` (`asr-model | reasoning-model`, `Q5_K_M | Q4_K_M`, `REASONING_MODEL_COMPONENT_IDS`, `PINNED_REASONING_SOURCE_REPOSITORIES`, `recommendReasoningTier()`), regenerated `packages/contracts/src/model-manifest.generated.ts` via `scripts/generate-model-manifest.mjs`, added read-only `detectReasoningHardware()` + reasoning-component handling + optional `releaseReasoningWorkerForMutation` hook in `apps/desktop/src/main/model-manager.ts`, and added `tests/security/reasoning-model-manifest.test.ts` (zero live downloads).
- **Dependencies:** `12.1`.
- **Objective:** Extend `ModelManager` (`apps/desktop/src/main/model-manager.ts`) and the embedded manifest schema with tiered local reasoning models and explicit user download consent.
- **Scope:**
  - Define two embedded, pinned manifest tiers:
    - `compact`: targeted at 8 GB RAM / CPU-only systems.
    - `standard`: targeted at 16 GB+ RAM / Vulkan-capable systems.
  - Pin exact upstream repository revision, byte size, SHA-256 hash, license metadata, and strict CDN redirect allowlist for every model artifact.
  - Enforce `1.5x` staging disk-space headroom prior to download, resumable download with streaming SHA-256 verification, atomic installation under `%LOCALAPPDATA%\Latham\`, and repair/removal coordination with `LocalReasoningWorker`.
  - Detect hardware RAM/GPU tier strictly locally without telemetry upload; always allow the user to review download size and explicitly consent before any download begins.
- **Acceptance criteria:** Manifest validation rejects unpinned URLs, mismatched byte sizes, mismatched SHA-256 hashes, and disallowed redirects; insufficient disk headroom fails cleanly without partial corruption; no model downloads occur without explicit user consent.
- **Known risks:** Multi-GB download interruptions on slow connections; Vulkan adapter false positives on integrated GPUs with limited shared memory.

### WP 12.3 — Isolated `LocalReasoningWorker` Sidecar
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-12-local-reasoning`). Added `apps/desktop/src/main/local-reasoning-worker.ts` (lazy loopback-only `127.0.0.1` ephemeral port + 32-byte hex per-launch bearer token, single-flight `warm()`, configurable idle unload, bounded `complete()`, crash containment with no auto-retry/cloud fallback, zero prompt/token logging, persistent pending-exit-check `releaseForMutation()` and terminal `shutdown()` with Windows `taskkill` fallback). Wired lazily into `apps/desktop/src/main/index.ts` (`ModelManager` `releaseReasoningWorkerForMutation` hook and `before-quit` shutdown). Added `tests/security/local-reasoning-worker-lifecycle.test.ts` and `tests/security/local-reasoning-worker-integration.test.ts`.
- **Dependencies:** `12.2`.
- **Objective:** Run `llama-server` inside a dedicated, isolated, non-elevated child process lifecycle mirroring `LocalSpeechWorker`.
- **Scope:**
  - Bind strictly to loopback (`127.0.0.1`) on an ephemeral OS-assigned port with a cryptographically random per-launch bearer token — or communicate over stdio JSON-RPC if supported by the pinned build. Zero external network bind (`0.0.0.0` forbidden).
  - Run non-elevated with no microphone, UIA, or file-mutation authority.
  - Support warm residency with configurable idle unload to reclaim RAM when inactive.
  - Implement crash containment, clean shutdown on app exit, parent-loss watchdog/exit, and mutation fencing coordinated with `ModelManager` before repair/remove operations.
  - Guarantee zero prompt, UI-label, or screen-content logging and zero orphaned PIDs.
- **Acceptance criteria:** Automated lifecycle tests verify loopback-only bind, auth rejection of missing/wrong bearer tokens, idle unload, crash recovery without affecting speech or deterministic commands, clean shutdown with zero orphaned PIDs, and zero sensitive prompt text in logs.
- **Known risks:** Windows Job Object / process-tree edge cases leaving `llama-server` orphaned after abrupt parent crash; antivirus false positives on newly bundled native executables.

### WP 12.4 — Turn-Fenced Cancellation & GBNF Structured Output
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-12-local-reasoning`). Added generation-fenced `cancel()` (`turnGeneration` fence, `cancelFenceMs - cancelKillReserveMs` cooperative wait defaulting to 200 ms -> hard kill within `<= 250 ms` engineering budget, zero auto-retry/cloud fallback) in `apps/desktop/src/main/local-reasoning-worker.ts`, wired into `stopExecutors()` in `apps/desktop/src/main/index.ts`. Added `packages/decisions/src/local-reasoning-grammar.ts` (exported from `packages/decisions/src/index.ts`) with per-snapshot `buildSelectionGrammar()`, strict `parseReasoningDecision()` blocking excluded/consequential/secure candidates, deterministic `detectDuplicateLabelAmbiguity()`, and `sanitizeCandidateLabelForPrompt()`. Added `tests/security/local-reasoning-cancellation.test.ts` and `tests/security/local-reasoning-grammar.test.ts`.
- **Dependencies:** `12.3`.
- **Objective:** Guarantee responsive interruption and strictly bounded, prompt-injection-resistant structured reasoning output.
- **Scope:**
  - Wire `stopExecutors()` and the independent Stop shortcut (`Ctrl+Alt+.`) to abort in-flight inference using generation-fenced turn tokens: graceful abort followed by hard kill if the process does not yield within the `<= 250 ms` engineering cancellation budget.
  - Reject any late output whose generation/turn token is stale.
  - Enforce a strict GBNF grammar constraining model output solely to schema-valid candidate IDs from the current observation snapshot, typed allowed actions, or explicit abstention (`abstain` / `clarify`).
  - Add adversarial prompt-injection tests covering untrusted UI labels, web text, and instructions embedded inside candidate descriptions.
- **Acceptance criteria:** Cancellation tests confirm Stop aborts active generation within the `<= 250 ms` budget (or initiates hard kill) with zero post-Stop actions dispatched; GBNF rejects free-form text, hallucinated IDs, and unknown action types; prompt-injection fixtures cannot authorize excluded effects or bypass local effect policy.
- **Known risks:** Hard kill during GPU/Vulkan shader execution can take longer than CPU abort on some drivers; the 250 ms target remains an engineering acceptance budget, not an unconditional hard real-time guarantee.

### WP 12.5 — `reasoningProvider: "local_managed"` Integration
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-12-local-reasoning`). Added `"local_managed"` to `reasoningProviders` in `packages/contracts/src/setup.ts`, added shared `apps/desktop/src/main/local-managed-reasoning.ts` (duplicate-label ambiguity gate -> sanitized labels + per-snapshot GBNF -> `LocalReasoningWorker` -> authoritative `parseReasoningDecision()`), wired into `browser-controller.ts`, `computer.ts`, `voice.ts`, `index.ts`, and `apps/desktop/src/renderer/disclosures.ts`. Preserved `"ollama"`, kept deterministic commands strictly zero-model/zero-network, and verified zero silent cloud fallback (`fetchCalls === 0`). Added `tests/security/local-managed-reasoning.test.ts`.
- **Dependencies:** `12.4`.
- **Objective:** Add `"local_managed"` as a first-class reasoning provider without breaking existing providers, deterministic commands, or privacy boundaries.
- **Scope:**
  - Extend `packages/contracts/src/setup.ts` (and dependent provider schemas) with `reasoningProvider: "local_managed"` using migration-safe schema handling that preserves existing consents, denials, uncertainty flags, and DPAPI credentials.
  - Route `apps/desktop/src/main/computer.ts` and `apps/desktop/src/main/browser-controller.ts` to `LocalReasoningWorker` when `reasoningProvider === "local_managed"`.
  - Preserve `"ollama"` in Advanced Settings for power users.
  - Keep deterministic direct commands strictly zero-model, zero-key, and zero-network.
  - Enforce zero silent fallback from `"local_managed"` to any cloud provider (Gemini or managed) if the model is missing, unloading, crashed, or times out.
- **Acceptance criteria:** Unit/security tests prove migration safety across prior schemas, deterministic commands bypass the reasoning worker completely, `"ollama"` remains selectable and isolated, and `"local_managed"` failure/missing-model tests assert `fetchCalls === 0` with clear user-facing errors.
- **Known risks:** Subtle regressions in existing `SetupState` serialization or Playwright selectors across Phases 0–11.

### WP 12.6 — Onboarding Screen 6 & Settings UX
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-12-local-reasoning`). Added safe, path-free `reasoningModel` and `reasoningHardware` to `SetupState` (`packages/contracts/src/setup.ts`, `apps/desktop/src/main/index.ts`), scoped `verifyRuntime()`'s runtime-version check to `asr-model` (`apps/desktop/src/main/model-manager.ts`), activated Onboarding Screen 6 "Local intelligent control" card (`apps/desktop/src/renderer/onboarding.tsx`) with tier badge, size/RAM disclosure, progress/cancel, and opt-in download/enable controls, added `"local_managed"` to General **AI Reasoning** selector and extended **Storage & Model Status** card with voice + reasoning controls and zero raw paths (`apps/desktop/src/renderer/setup.tsx`). Extended `tests/security/model-ipc.test.ts`, `tests/e2e/settings-privacy.spec.ts`, and `tests/e2e/onboarding.spec.ts`.
- **Dependencies:** `12.5`.
- **Objective:** Surface local managed reasoning cleanly in onboarding and Settings with transparent resource disclosures and zero raw filesystem paths.
- **Scope:**
  - Activate the **"Local intelligent control"** card on Onboarding Screen 6 (deferred in Phase 11).
  - Add `"local_managed"` to the General Settings AI Reasoning selector with an accurate live privacy banner showing `100% On-Device` when paired with local speech (`cohere_nano` or `whisper_cpp`).
  - Display clear download size, RAM tier, and hardware compatibility warnings before download.
  - Integrate Model Storage controls for install, cancel, repair, and remove without exposing raw filesystem paths in consumer-facing UI.
  - Keep `"ollama"` and manual tuning tucked inside collapsible Advanced Settings.
- **Acceptance criteria:** Onboarding Screen 6 and Settings Playwright/unit tests verify card activation, live privacy banner accuracy across all speech/reasoning combinations, download consent/warning copy, repair/remove states, zero raw paths in General UX, and keyboard accessibility.
- **Known risks:** Confusing users who expect full reasoning inside the base installer before downloading the optional reasoning pack.

### WP 12.7 — Packaging & Acceptance
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-12-local-reasoning`). Bundles only the lightweight pinned `llama.cpp` `b13793` Vulkan+CPU runtime under `resources/native/reasoning/` in both Standard (**147,843,430 B**) and Offline (**495,444,425 B**, `< 600 MB`) NSIS installers (`scripts/package-installer.mjs`); zero reasoning `.gguf` weights bundled. Updated `LocalReasoningWorker` packaged path resolution, `THIRD-PARTY-NOTICES.txt`, `docs/dependencies.md`, `scripts/check-release-signatures.ps1`, `tests/security/packaging-config.test.ts`, `docs/distribution.md`, `docs/release-operations.md`, and `docs/evaluation.md`. Verified `npm run verify:phase11` PASS and packaged `llama-server.exe` loopback `401`/`200` GBNF + `0` orphans in both editions.
- **Dependencies:** `12.6`.
- **Objective:** Ship the lightweight `llama.cpp` runtime binary in the installer without bloating installer size with multi-GB LLM weights, and verify release integrity.
- **Scope:**
  - Bundle only the lightweight `llama.cpp` / `llama-server` runtime binary (and required DLLs) via `electron-builder` `asarUnpack`. Never bundle multi-GB LLM GGUF weights inside the NSIS installer so the Offline edition remains `< 600 MB` and well under the 2 GB NSIS/GitHub Releases limit.
  - Update `THIRD-PARTY-NOTICES.txt` and `docs/dependencies.md` with exact `llama.cpp` and model provenance/licenses.
  - Extend `scripts/check-release-signatures.ps1` to verify the bundled `llama-server` executable and associated native libraries alongside existing helpers.
  - Record end-to-end packaging, offline, cancellation, RAM, and latency acceptance evidence in `docs/evaluation.md`.
- **Acceptance criteria:** Standard and Offline installer sizes measured with Offline `< 600 MB`; `check-release-signatures.ps1` enumerates `llama-server` and all native DLLs; end-to-end tests verify local speech + `local_managed` reasoning offline with `fetchCalls === 0`, zero orphaned PIDs, and zero temp files.
- **Known risks:** AV false positives on newly shipped `llama-server.exe` while installers remain unsigned.

---

## 3. Security & Privacy Boundaries

- Loopback-only IPC with per-launch bearer auth or stdio JSON-RPC; never expose a LAN-reachable server.
- Non-elevated process with zero direct OS/UIA/microphone/filesystem-write authority.
- Pinned manifest, exact byte size, SHA-256 verification, and CDN redirect allowlist before atomic installation.
- Zero raw prompts, UI labels, audio, or screenshots persisted in default logs.
- Zero silent fallback to cloud providers on any local runtime or model failure.
- Deterministic direct commands execute without invoking any reasoning model.
