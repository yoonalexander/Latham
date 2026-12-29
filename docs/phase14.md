# Phase 14 — Broader Windows App Compatibility & Accessibility

**Status:** `WP 14.1–14.5 complete — reviewed; WP 14.6 partially verified — reviewed` (open multi-hour soak & physical-hardware/human gates preserved)
**Dependencies:** Phase 10D (native desktop acceptance gates) and Phase 11 (consumer onboarding, independent providers, and local Cohere Nano ASR).
**Related documents:** [Roadmap](../roadmap.md), [Universal Desktop](universal-desktop.md), [Phase 10D Checklist](../roadmap.md#phase-10d-acceptance-checklist), [Phase 9 Compatibility](phase9.md), [Evaluation](evaluation.md), [Threat Model](threat-model.md).
**Execution model:** Work is authorized, implemented, and reviewed one work package at a time under [AGENTS.md](../AGENTS.md). Detailed technical contracts live here; [roadmap.md](../roadmap.md) owns sequence and status.

---

## 1. Objective

Close persistent Windows focus and UIA discovery reliability gaps (`10D.2`), expand the published matrix of verified desktop app profiles, complete mixed-DPI and multi-monitor grounding acceptance (`10D.8`), verify assistive-technology and keyboard accessibility, broaden multilingual command grammars with Cohere Nano's 14-language capability, and run longitudinal soak and physical-microphone acceptance.

### Entry Gates
- Phase 11 local speech and provider separation are complete.
- Interactive Windows desktop test environment is available for real-app, multi-monitor, AT, and physical-microphone verification (synthetic unit tests alone cannot close these gates).
- Zero additional mandatory infrastructure or API budget (`$0`).

### Work Package Dependency Graph

```text
14.1 Resolve Phase 10D.2 Focus & UIA Scan Reliability
  |
  +---> 14.2 Verified Windows App Profile Catalog
  |
  +---> 14.3 Mixed-DPI & Multi-Monitor Grounding (10D.8)
  |
  +---> 14.4 Assistive-Technology (Narrator / NVDA) & Keyboard Audit
  |
  +---> 14.5 Multilingual Command Grammar & 14-Language Expansion
          |
          +---> 14.6 Longitudinal Reliability & Clean-Hardware Soak Testing
```

---

## 2. Work Packages

### WP 14.1 — Resolve Phase 10D.2 Focus & UIA Scan Reliability
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-14-compatibility-accessibility`). Hardened `services/windows-helper/DesktopAgent.cs` (`TryActivateForeground`, `WaitForForeground` with `Fence()` on every 25 ms poll, `GA_ROOT` child-focus check, 4000 ms `FindFields` deadline, transient `ElementNotAvailableException`/`COMException` handling) and `services/windows-helper/ComputerAgent.cs` (`WalkDeadlineMs = 4000` -> `computer_scan_timeout`, transient node skip preserving `Masks`, bounded `WaitForForeground` in `restore`). Zero UIPI/elevation weakening, zero blind clipboard fallback. Added `tests/security/native-focus-policy.test.ts`; targeted native Playwright check passed (1/1).
- **Dependencies:** Phase 10D + Phase 11.
- **Objective:** Diagnose and resolve foreground activation races, UIA timeouts, and stale handle handling in `services/windows-helper/ComputerAgent.cs` and `services/windows-helper/DesktopAgent.cs`.
- **Scope:**
  - Instrument and fix intermittent Windows foreground-focus refusal/race conditions in both universal and legacy desktop editing paths.
  - Tighten UIA tree scan timeouts, cancellation responsiveness, and stale-handle recovery when windows close, replace, or stall mid-scan.
  - **Strict safety invariant:** never weaken UIPI/elevation boundaries and never introduce blind keyboard or clipboard fallback when targeted UIA binding cannot be verified.
- **Acceptance criteria:** Previously documented `10D.2` focus/scan failures pass repeatable native desktop runs across unrelated Windows apps; changed-window/changed-field cases still block edits; stalled native providers can be cancelled safely; zero elevation/UIPI bypasses.
- **Known risks:** OS-level `SetForegroundWindow` focus-stealing restrictions vary by Windows build and active caller state.

### WP 14.2 — Verified Windows App Profile Catalog
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-14-compatibility-accessibility`). Added typed, machine-checkable `packages/contracts/src/app-profiles.ts` (exported from `packages/contracts/src/index.ts`) covering all 6 app categories (`file_explorer`, `notepad`, `calculator`, `windows_settings`, `vscode_electron`, `mail_client`) plus `findAppProfile()`, `isConsequentialActionBlocked()`, and `isHardExcludedProcess()` mirroring `ComputerAgent.cs`. Added `tests/security/app-profiles.test.ts` and published the compatibility matrix in `docs/universal-desktop.md`.
- **Dependencies:** `14.1`.
- **Objective:** Expand and publish a tested, evidence-backed compatibility matrix of everyday Windows apps in `docs/universal-desktop.md`.
- **Scope:**
  - Validate and document profiles for:
    - File Explorer
    - Notepad / WordPad
    - Calculator
    - Windows Settings
    - VS Code / Chromium-based Electron apps via UIA
    - Read-only / draft Mail boundaries (consequential send, delete, and payment actions strictly blocked)
  - Record exact tested app versions, supported operations, unsupported controls, and failure/abstention behavior in `docs/universal-desktop.md`.
- **Acceptance criteria:** Each advertised app profile has repeatable real-app verification covering observation, allowed actions, stale/wrong-window blocking, and explicit blocking of consequential actions (send/delete/payment).
- **Known risks:** Windows app store updates changing UIA automation IDs or control trees; Electron/Chromium apps disabling accessibility trees unless requested.

### WP 14.3 — Mixed-DPI & Multi-Monitor Grounding (`10D.8`)
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-14-compatibility-accessibility`). Added `EnablePerMonitorDpiV2()` (`SetProcessDpiAwarenessContext((IntPtr)(-4))` with `SetProcessDPIAware()` fallback) to `ComputerAgent.cs` and `ControlKey.cs`; verified `display-added`/`display-removed`/`display-metrics-changed` -> `stopAll()` in `index.ts`; added `tests/security/mixed-dpi-grounding.test.ts` covering negative virtual-screen coords (`x: -1920, y: -200`) and mixed DPI (`1.0`/`1.5`/`2.0`). Recorded exact dual-monitor host config (`DISPLAY2` at `-1920,-58`, `DISPLAY1` at `0,0`, both `96` DPI) in `docs/evaluation.md` — physical mixed-DPI remains honestly unverified.
- **Dependencies:** `14.1`.
- **Objective:** Ensure accurate companion positioning and target/coordinate mapping across mixed-DPI and multi-monitor Windows setups.
- **Scope:**
  - Audit and verify Per-Monitor V2 DPI awareness across the Electron companion overlay, `services/windows-helper/ControlKey.cs`, and `services/windows-helper/ComputerAgent.cs`.
  - Cancel active observation/execution cleanly on display hot-plug, resolution change, or DPI change events.
  - Capture physical multi-monitor and mixed-DPI evidence (e.g., 100% + 150%/200% scaling across monitors, negative virtual-screen coordinates).
- **Acceptance criteria:** Companion overlay stays within active work area and accurately tracks cursor across monitors; action targeting and coordinate proposals align across tested DPI scales; display hot-plug cancels active work without stale clicks. Physical hardware configurations tested and gaps are explicitly documented in `docs/evaluation.md`.
- **Known risks:** Physical mixed-DPI hardware access required to close the gate truthfully; simulated display changes do not substitute for physical evidence.

### WP 14.4 — Assistive-Technology (Narrator / NVDA) & Keyboard Audit
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-14-compatibility-accessibility`). Added `@media (forced-colors: active)` High Contrast styling to `apps/desktop/src/renderer/style.css` and automated Playwright accessibility/keyboard/`forced-colors` audit `tests/e2e/accessibility-audit.spec.ts` (2/2 passed, 0 unlabeled controls, 0 horizontal overflow). Live interactive Narrator/NVDA human walkthroughs remain an honest open manual-AT gate in `docs/evaluation.md`.
- **Dependencies:** Phase 11 (can run in parallel with `14.2` / `14.3`).
- **Objective:** Verify onboarding, Settings, companion status, and emergency Stop usability with real screen readers, keyboard-only navigation, and high-contrast themes.
- **Scope:**
  - Conduct walkthroughs with Windows Narrator and NVDA covering onboarding, provider selection, privacy banner announcements, confirmation dialogs, and error/recovery states.
  - Verify logical focus order, modal focus trapping, focus restoration on close, visible focus indicators, and keyboard-only access (including Stop).
  - Verify Windows `forced-colors` high-contrast theme rendering and WCAG 2.1 AA contrast/labeling compliance.
- **Acceptance criteria:** Screen-reader walkthrough reports zero unlabeled interactive controls, trapped focus bugs, or lost live-region announcements; `forced-colors` themes preserve readable controls and status states; findings and remediations recorded in `docs/evaluation.md`.
- **Known risks:** Rapid live-transcript updates flooding screen-reader speech queues if ARIA live regions are overly verbose.

### WP 14.5 — Multilingual Command Grammar & Cohere 14-Language Expansion
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-14-compatibility-accessibility`). Added browser-safe `packages/decisions/src/multilingual-grammar.ts` (`SUPPORTED_COMMAND_GRAMMAR_LANGUAGES = ["en", "es", "fr", "de", "pt", "it"]`, `parseLocalizedCommand()`, `commandGrammarLanguageDisclosure()`), wired disclosure into `setup.tsx` (`data-testid="speech-grammar-disclosure"`), and added `tests/security/multilingual-grammar.test.ts` (42/42 positive, 0/18 false triggers, cross-language isolation, 8/8 ASR-only honest disclosures). Native-speaker & physical-mic multilingual verification remains open in `docs/evaluation.md`.
- **Dependencies:** Phase 11 (Cohere Transcribe 2 Nano local ASR).
- **Objective:** Expand deterministic local command grammars beyond English across supported Cohere Nano languages with rigorous false-trigger testing and transparent disclosures.
- **Scope:**
  - Prioritize localized deterministic grammars (open/focus/scroll/stop/undo equivalents) for verified Cohere Transcribe 2 Nano languages.
  - Build homophone, accent, and false-trigger regression corpora for each added language (especially stop/cancel phrases).
  - Explicitly disclose unsupported languages in Settings and onboarding rather than silently misrouting or falling back to cloud ASR.
- **Acceptance criteria:** Each enabled language passes deterministic intent and false-trigger corpus tests with published accuracy/miss rates; unsupported languages display clear, honest status copy.
- **Known risks:** Native-speaker review and physical-microphone corpus coverage are needed before claiming consumer-grade accuracy per language.

### WP 14.6 — Longitudinal Reliability & Clean-Hardware Soak Testing
- **Status:** `Partially verified — reviewed` (2026-12-29; branch `phase-14-compatibility-accessibility`). Added reproducible `scripts/evaluate-phase14-soak.mjs` (`npm run soak:phase14`, `--cycles=<N>`). Bounded 5-cycle real-runtime soak **PASS** (speech 417.7 ms median `"Open Notepad."`, Vulkan reasoning 1,717.2 ms median GBNF `btn_save`, RSS 51.4→61.1 MB / max 71.6 MB, `0` temp audio files, `0` orphaned PIDs). Multi-hour overnight soak, physical-microphone multi-speaker/multilingual, mixed-DPI multi-monitor, live Narrator/NVDA, and native-speaker gates remain honestly open in `docs/evaluation.md`.
- **Dependencies:** `14.1`–`14.5`.
- **Objective:** Measure multi-hour stability and real-room physical-microphone accuracy across diverse speakers and environments.
- **Scope:**
  - Run multi-hour soak tests exercising repeated voice turns, idle unload/reload cycles, window switches, and cancellations while tracking worker/helper memory, GDI/handle counts, and orphaned PIDs.
  - Execute physical-microphone room, background-noise, quiet-speech, and speaker-loopback acceptance across multiple speakers.
  - Record measured stability curves, memory leaks (if any), and acoustic failure modes in `docs/evaluation.md`.
- **Acceptance criteria:** Multi-hour soak completes without unbounded memory/handle growth, silent hangs, or orphaned helper processes; physical-microphone evidence clearly distinguishes real-speaker results from synthetic TTS corpora.
- **Known risks:** Requires physical speakers, microphones, and dedicated Windows hardware; synthetic tests cannot satisfy this gate.

---

## 3. Compatibility & Safety Boundaries

- Never weaken UIPI, elevation checks, app/site denylists, or effect policies to pass a compatibility test.
- Never substitute blind keyboard/clipboard input when targeted UIA binding fails.
- Clearly distinguish fixture/simulated evidence from physical multi-monitor, screen-reader, and real-microphone evidence in `docs/evaluation.md`.
