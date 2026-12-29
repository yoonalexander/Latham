# Phase 13 — Local Vision and Desktop Understanding

**Status:** `Complete — reviewed` (WP 13.1–13.6 complete — reviewed on `phase-13-local-vision`; physical 8 GB/iGPU profiling and external/hardware gates remain open)
**Dependencies:** Phase 12 (`LocalReasoningWorker` / `llama.cpp` sidecar and extended `ModelManager`) and Phase 10D (native desktop focus, consent, and display acceptance baselines).
**Related documents:** [Roadmap](../roadmap.md), [Phase 12 Specification](phase12.md), [Phase 5 Visual Setup](phase5.md), [Universal Desktop](universal-desktop.md), [Model Management](model-management.md), [Threat Model](threat-model.md), [Evaluation](evaluation.md).
**Execution model:** Work is authorized, implemented, and reviewed one work package at a time under [AGENTS.md](../AGENTS.md). Detailed technical contracts live here; [roadmap.md](../roadmap.md) owns sequence and status.

---

## 1. Objective

Add an optional, automatically managed local multimodal vision pack (`mmproj` + small VLM inside `llama.cpp` fused with `Latham.ImageOcr.exe` / Windows OCR) so visual desktop understanding and grounding can operate 100% on-device without Gemini Vision or manual Ollama vision setup. Password/secure fields, elevated overlays, and denied apps are masked before inference, and coordinate clicks always require explicit user confirmation.

### Entry Gates
- Phase 12 `LocalReasoningWorker` sidecar, cancellation fencing, and `ModelManager` staging/verification are complete.
- Phase 10D native desktop focus, consent, and DPI baselines are established.
- Zero additional mandatory infrastructure or API budget (`$0`).

### Work Package Dependency Graph

```text
13.1 Local VLM (mmproj) + ImageOcr Fusion Feasibility Benchmark
  |
  +---> 13.2 Pixel Redaction & Privacy-by-Construction Capture
  |       |
  |       +---> 13.3 Managed Vision Pack (ModelManager + Shared Worker)
  |               |
  |               +---> 13.4 OCR + VLM Hybrid Grounding & Stale-Geometry Rejection
  |                       |
  |                       +---> 13.5 Settings, Consent & Privacy Disclosures
  |                               |
  |                               +---> 13.6 Visual Safety & Regression Acceptance
```

---

## 2. Work Packages

### WP 13.1 — Local VLM (`mmproj`) + `Latham.ImageOcr.exe` Fusion Feasibility Benchmark
- **Status:** `Complete — reviewed` (2026-12-29; isolated feasibility & benchmark evidence on `phase-13-local-vision`). Pinned Apache-2.0 `ggml-org/SmolVLM2-2.2B-Instruct-GGUF` (`Q4_K_M` 1.11 GB + `mmproj-Q8_0` 592.5 MB) reusing `llama.cpp` `b13793` (`mtmd.dll`) in `scripts/local-vision-manifest.mjs`. Verified offline via `scripts/setup-local-vision-runtime.mjs --verify`, benchmarked CPU vs. Vulkan and OCR-only vs. VLM-only vs. Hybrid via `npm run vision:benchmark` (Vulkan VLM 234 ms / 1.5 GB RAM / 3/3 vs. CPU 5.3 s / 2.9 GB RAM / 3/3; OCR-only 0/3; Hybrid 2/3; `ZERO_ORPHANS`). See [Evaluation §Phase 13.1](evaluation.md#phase-131--local-vision-mmproj--imageocr-fusion-feasibility-evidence-2026-12-29).
- **Dependencies:** Phase 12 + Phase 10D.
- **Objective:** Evaluate whether a small local VLM (`mmproj` projection weights + base GGUF) fused with `services/windows-helper/ImageOcr.cs` (`Latham.ImageOcr.exe`) meets practical latency, RAM, and grounding accuracy targets on consumer Windows hardware.
- **Scope:**
  - Benchmark CPU vs. Vulkan image-prefill latency, end-to-end grounding time, peak RAM/VRAM ceiling, and target-grounding accuracy against controlled fixtures and Phase 5 visual datasets.
  - Compare OCR-only, VLM-only, and hybrid OCR + VLM pipelines for text-heavy UIs, icons, and color/layout cues.
  - Record pinned model provenance, licenses, and hardware-tier feasibility limits in `docs/evaluation.md` and `docs/dependencies.md`.
- **Acceptance criteria:** Repeatable measurements recorded on named 8 GB and 16 GB+ class profiles (or explicitly documented hardware); go/no-go decision recorded for CPU-only vs. Vulkan-recommended vision mode with honest latency/memory ceilings.
- **Known risks:** Multi-second image prefill on CPU-only laptops; excessive memory pressure when running speech + reasoning + vision simultaneously.

### WP 13.2 — Pixel Redaction & Privacy-by-Construction Capture
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-13-local-vision`). Added pure in-memory `packages/observations/src/vision-redaction.ts` (kept separate from the browser-targeted `packages/observations/src/index.ts` barrel so `node:zlib` stays Node-only; zero new npm dependencies, zero temp image files) with fail-closed `validateVisionCaptureScope()`, `computeRedactionRects()`, `decodePngToRgba()` / `encodeRgbaToPng()` (`node:zlib`), `redactRgbaPixels()` / `redactPngBuffer()` / `redactVisionCapture()`, and `zeroImageBuffer()`. Added `tests/security/vision-redaction.test.ts`.
- **Dependencies:** `13.1`.
- **Objective:** Exclude sensitive, elevated, denied, and non-consented pixels before any image buffer ever reaches VLM inference.
- **Scope:**
  - Mask secure/password fields, credential prompts, UAC/elevated overlays, denied applications, and non-consented browser regions/origins using UIA/window metadata prior to cropping/encoding.
  - Keep all captured frame buffers strictly in memory; create zero temporary image files on disk and persist zero screenshots in default logs.
  - Fail closed when window identity, origin, or redaction bounds cannot be verified.
- **Acceptance criteria:** Automated tests verify masked rectangles over password fields, elevated/UAC overlays, denied apps, and non-consented browser regions before inference; filesystem checks confirm zero temporary image files created during capture or failure paths.
- **Known risks:** Custom-drawn or owner-drawn password inputs that fail to advertise standard UIA `IsPassword` semantics; overlapping translucent windows racing with capture.

### WP 13.3 — Managed Vision Pack (`ModelManager` + Shared Worker)
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-13-local-vision`). Added `vision-model` / `vision-mmproj`, `Q8_0`, `VISION_MODEL_COMPONENT_IDS`, and `PINNED_VISION_SOURCE_REPOSITORIES` to `packages/contracts/src/models.ts`; regenerated `packages/contracts/src/model-manifest.generated.ts` via `scripts/generate-model-manifest.mjs`; extended `ModelManager` (`apps/desktop/src/main/model-manager.ts`) for vision dev paths + `releaseReasoningWorkerForMutation` fencing; extended `LocalReasoningWorker` (`apps/desktop/src/main/local-reasoning-worker.ts`) with optional `--mmproj` and in-memory `completeVision()` sharing the `<= 250 ms` turn-fenced cancel path with zero Gemini Vision fallback. Added `tests/security/local-vision-pack.test.ts`.
- **Dependencies:** `13.2`.
- **Objective:** Deliver opt-in install, cancel, verify, and remove lifecycle for the local vision (`mmproj`) pack via `ModelManager` and the shared `LocalReasoningWorker`.
- **Scope:**
  - Pin exact `mmproj` artifact metadata (revision, byte size, SHA-256 hash, license, CDN redirect allowlist) in the embedded manifest.
  - Support opt-in download with disk headroom check, cancellation, streaming SHA-256 verification, atomic installation, repair, and removal coordinated with worker exit/mutation fencing.
  - Enforce `<= 250 ms` Stop cancellation budget mid-prefill (graceful abort -> hard kill).
  - Never silently fall back to cloud Gemini Vision when the local vision pack is missing, disabled, out of memory, or times out.
- **Acceptance criteria:** Tampered/mismatched hashes fail installation cleanly; Stop mid-prefill aborts/terminates within budget with zero post-Stop actions; missing/failed local vision tests assert `fetchCalls === 0` and zero silent Gemini Vision fallback.
- **Known risks:** Increased worker shutdown/restart latency when unloading large `mmproj` weights during a Stop mid-prefill.

### WP 13.4 — OCR + VLM Hybrid Grounding & Stale-Geometry Rejection
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-13-local-vision`). Added pure, browser-safe `packages/decisions/src/vision-grounding.ts` (exported from `packages/decisions/src/index.ts`) implementing `validateGeometryBinding()` (fail-closed on HWND/process/DPI/rect/scroll/revision/origin changes), `fuseVisualGrounding()` (prefers structured UIA; blocks denied apps/origins, excluded/consequential/secure targets, and redacted-rect overlaps; bounds coordinates to `windowRect`), and `assertCoordinateDispatchAuthorized()` (mandatory separate unexpired confirmation bound to exact `proposalId`). Added `tests/security/vision-grounding.test.ts`.
- **Dependencies:** `13.3`.
- **Objective:** Combine structured UIA, `Latham.ImageOcr.exe`, and local VLM outputs into strictly geometry-bound, revocable target proposals.
- **Scope:**
  - Fuse UIA tree, Windows OCR tokens/bounds, and VLM grounding output into typed proposals bound to exact `HWND`, DPI scale, window rect, and observation revision.
  - Reject proposals immediately if focus, window rect, DPI, scroll offset, or revision changes before execution.
  - Prefer structured UIA/DOM actions whenever available.
  - Require separate explicit user confirmation for any coordinate-based click via `Ctrl+Alt+Enter` or the companion Continue control. Visual grounding never bypasses local effect blocks or app/origin denials.
- **Acceptance criteria:** Stale-geometry tests reject moved, resized, DPI-changed, scrolled, or replaced windows; coordinate clicks never dispatch without separate user confirmation; denied/excluded effects remain blocked regardless of visual match confidence.
- **Known risks:** Low-contrast or scaled UI text producing drifted bounding boxes between OCR and VLM coordinate spaces.

### WP 13.5 — Settings, Consent & Privacy Disclosures
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-13-local-vision`). Added path-free `visionModel: { base, mmproj }` to `SetupState` (`packages/contracts/src/setup.ts`, `apps/desktop/src/main/index.ts`), instant `localReasoningWorker.cancel("vision_consent_revoked")` on disabling window images or assistant access in `setup:computer-configure`, pure `visionPrivacyDisclosure()` and optional `{ imagesAllowed }` support in `privacySummaryBanner()` (`apps/desktop/src/renderer/disclosures.ts`), updated `apps/desktop/src/renderer/computer.tsx`, and added the **On-device vision** row (`data-testid="vision-storage-summary"`) with health/download/remove controls and zero raw paths in `apps/desktop/src/renderer/setup.tsx`. Extended `tests/security/provider-disclosures.test.ts` and `tests/e2e/settings-privacy.spec.ts`.
- **Dependencies:** `13.4`.
- **Objective:** Give users explicit, reversible control over window image capture and clear disclosures distinguishing on-device vs. cloud vision routing.
- **Scope:**
  - Keep **"Allow window images"** strictly **off by default**.
  - Display explicit On-Device vs. Cloud Gemini Vision disclosures and update the live privacy banner whenever vision capture or provider routing changes.
  - Provide instant revocation that immediately cancels in-flight captures/prefills and clears in-memory frame buffers.
  - Surface opt-in vision pack size/memory guidance without raw filesystem paths in consumer-facing Settings.
- **Acceptance criteria:** Fresh installs default to `"Allow window images": false`; toggling between local vision and cloud Gemini Vision updates disclosures and live privacy banner accurately; revoking consent mid-capture immediately cancels work and drops buffers.
- **Known risks:** Users misunderstanding that enabling local vision still requires separate coordinate-click confirmation for non-UIA clicks.

### WP 13.6 — Visual Safety & Regression Acceptance
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-13-local-vision`). Added integrated `tests/security/vision-safety-acceptance.test.ts` (prompt-injection-in-image 0 bypasses, in-memory redaction -> loopback `completeVision()` -> grounding -> separate confirmation -> `zeroImageBuffer()`, 0 temp image files, `fetchCalls === 0`). Updated `THIRD-PARTY-NOTICES.txt`, `docs/dependencies.md`, `docs/threat-model.md`, and `docs/evaluation.md` with complete provenance, security summary, hardware profiles, and honest open limits.
- **Dependencies:** `13.5`.
- **Objective:** Validate adversarial safety boundaries, resource profiles, and honest support limits before claiming local vision support.
- **Scope:**
  - Run prompt-injection-in-image test cases (embedded text instructions attempting unauthorized actions, URL visits, or policy overrides).
  - Verify denied-app, elevated-window, password-field, and non-consented-browser boundaries.
  - Profile memory, CPU/Vulkan load, and latency on 8 GB and 16 GB class configurations.
  - Document verified results, failure cases, and honest unsupported limits in `docs/evaluation.md`.
- **Acceptance criteria:** Zero policy bypasses on prompt-injection-in-image and denied-app suites; zero temp image files on disk; measured 8 GB / 16 GB profiles and known limits published truthfully in `docs/evaluation.md`.
- **Known risks:** Small VLMs exhibiting higher false-positive grounding on cluttered multi-pane desktop layouts than cloud multimodal models.

---

## 3. Security & Privacy Boundaries

- `"Allow window images"` defaults to off and requires explicit user consent.
- Redact password/secure fields, UAC/elevated overlays, denied apps, and non-consented browser regions before inference; fail closed on uncertain identity or bounds.
- In-memory buffers only; zero temporary image files and zero screenshots in default logs.
- Zero silent fallback from local vision to cloud Gemini Vision.
- Separate user confirmation (`Ctrl+Alt+Enter` / companion Continue) is mandatory for coordinate-based clicks.
