# Consumer Onboarding & Settings UX Specification

**Status:** Phase 11 Work Packages 11.6 and 11.7. WP 11.6 (`11.6.1`: `4020e3f`/`5212545`/`44e3bf6`/`4c9cf73`; `11.6.2a`: `9c2c3bc`; `11.6.2b`: `a292ccf`; `11.6.3a`: `d11f62c`; `11.6.3b`: `958db2d`) is **Complete — reviewed** on `wp-11-6-onboarding` (unmerged to `main`; residual limits preserved: 150% scale checked via Chromium `setZoomFactor(1.5)` rather than OS-level DPI; no live-provider, physical-microphone, packaged, or full native Electron acceptance claimed). WP 11.7 (live privacy summary banner, General AI Reasoning and Storage & Model Status cards, collapsible Advanced Settings preservation) is **Implemented — awaiting technical lead review** on `wp-11-6-onboarding`.
**Authoritative scope:** Consumer onboarding wizard, accessibility/DPI rules, and General vs. Advanced settings separation.  
**Related documents:** [Phase 11 Roadmap](phase11.md), [Model & Runtime Management](model-management.md), [Distribution Editions](distribution.md), [Architecture](architecture.md), [Companion Controls](companion.md).

---

## 1. Design Principles & Current Control Reconciliation

### 1.1 Verified Current Controls (Implemented in `0.9.0` + Phase 10 Preview)

Inspection of `apps/desktop/src/main/index.ts`, `apps/desktop/src/main/control-hold.ts`, `services/windows-helper/ControlKey.cs`, and `apps/desktop/src/renderer/setup.tsx` confirms the actual implemented controls:

| Action | Primary control | Alternative / fallback | Notes |
|---|---|---|---|
| Push-to-talk (hold) | **Hold left + right mouse buttons together** (250 ms hold threshold) | **Ctrl+Alt+Space** or tray **Talk · one command** (toggle, 0.8 s trailing silence) | Release either mouse button to finish capture and run one command. Quick taps, key presses, extra buttons, and scrolling discard capture. |
| Global Stop / Cancel | **Ctrl+Alt+.** | Tray **Stop**, Settings **Stop**, **Escape** (in Settings), or spoken `"stop assistant"` (hands-free mode only) | Independent of renderer, speech recognizer, and AI model. |
| Confirm pending task | **Ctrl+Alt+Enter** or click **Continue** on companion bubble | Spoken `"approve action"` (continuous universal hands-free mode only) | Expires after 30 seconds; coordinate clicks always require separate confirmation. |
| Open Settings | Tray **Settings…** | — | Cancels active voice/execution work and brings Settings to front. |

> **Resolved documentation inconsistency:** Earlier prose in `README.md`, `roadmap.md`, and `docs/companion.md` still mentioned holding **Ctrl** (from an earlier prototype replaced in commit `4d2ceb3`). Onboarding Screen 5 and all consumer copy MUST teach **Hold left + right mouse buttons** (with **Ctrl+Alt+Space** as the keyboard toggle alternative).

### 1.2 Visual & Accessibility Requirements

- **Theme & identity:** Light, calm surface palette aligned with existing `apps/desktop/src/renderer/style.css` (`#f3f6fb` background, `#ffffff` cards, `#20283a` primary ink, `#285693` accent, `Segoe UI` / system-ui), featuring Latham's three-bar vertical stroke emblem (`short–long–short`).
- **Contrast:** All body text, muted labels, status badges, and focus indicators must meet WCAG 2.1 AA (`>= 4.5:1` normal text, `>= 3:1` large text and UI components). Focus rings retain the existing `3px solid #285693` (`outline-offset: 3px`).
- **Keyboard navigation:** Full `Tab` / `Shift+Tab` order, `Enter` / `Space` activation, visible focus indicators, and `Escape` mapped safely (never silently enabling permissions).
- **Screen-reader compatibility:** Semantic landmarks (`<main>`, `<header>`, `<nav>`), explicit `<label>` associations, `aria-live="polite"` for download/readiness progress (throttled so screen readers are not flooded on every byte chunk), and `role="alert"` for actionable errors.
- **DPI & responsive Windows layout:** Scales cleanly from 100% to 200%+ Windows DPI scaling and down to narrow `680x520` layouts without horizontal scrolling or clipped buttons.
- **Reduced motion:** Respects `prefers-reduced-motion: reduce`; no decorative waveforms or unnecessary animations.
- **Zero technical jargon on primary screens:** Ordinary users never see "GGUF", "Q8_0", "transcribe.cpp", "Koffi", "Ollama", "UIA", or file paths unless they expand optional **Technical details** or visit **Advanced settings**.

---

## 2. First-Launch Onboarding Flow & State Machine

Onboarding runs once when `computer.agreementAccepted === false` OR when no speech provider is ready on first consumer install (note: Standard vs. Offline edition is detected via a read-only build/bundled-asset check in main).

```text
[Welcome] --> [Choose Voice Engine] --(Local: Standard)--> [Preparing Voice Engine] --> [Microphone Setup] --> [Ready & First Command] --> [Optional: Intelligent Control] --> [Done -> Companion]
                     |                                              ^                            |
                     +--(Local: Offline, bundled verified)----------+ (skips download;           |
                     |                                                 runs verify + warmup)     |
                     +--(Cloud: Gemini BYOK)-------------> [Cloud Provider Setup] ---------------+
```

### Navigation & Persistence Rules

- **No silent activation:** Closing the onboarding window before completion leaves the microphone off and `computer.allowed = false`. Reopening Latham resumes at the incomplete step (or Screen 1 if agreements were not yet accepted).
- **Back navigation:** Users can go **Back** on Screens 2, 4, and 6 without losing already-verified local downloads. Going **Back** during Screen 3 cancels an active download cleanly (retaining `.part` resume state if desired or cleaning up on user choice).
- **Skip policy:** Users cannot skip Microphone permission/test if they want voice immediately, *except* via an explicit **"Set up voice later"** escape hatch on Screen 2/4 that opens Latham in typed/launcher mode with voice unconfigured. Screen 6 (Intelligent Computer Control) is always skippable.

---

## 3. Screen-by-Screen Specification

### Screen 1: Welcome to Latham

**Header:** Latham three-bar logo.

**Title:** `Welcome to Latham`  
**Subtitle:** `Your computer, controlled by your voice.`

**Three core benefits:**
1. **Speak naturally to control your computer.** Open apps, find buttons, scroll, and dictate text without memorizing rigid commands.
2. **Keep your voice private with on-device recognition.** Your speech can stay on your Windows PC—even offline.
3. **Get started without a subscription or API key.** Basic voice control works locally at no recurring cost.

**Disclosure & consent check (reconciled with existing `computerAgreementVersion`):**
- Clear plain-language note explaining that enabling Latham lets it read visible controls in the active window when you ask, while microphone capture only starts when you activate it (window images and browser fallback remain off or configurable).
- Checkbox (unchecked by default): `I understand how Latham accesses the active window and microphone when activated.`

**Primary button:** `Get started` (disabled until disclosure checkbox is checked).  
**Secondary link:** `Privacy & data details` (opens inline expandable summary—no external browser required).

```text
+-------------------------------------------------------------------+
|  |||  Latham                                                      |
|-------------------------------------------------------------------|
|                                                                   |
|  Welcome to Latham                                                |
|  Your computer, controlled by your voice.                         |
|                                                                   |
|  * Speak naturally to control your computer.                      |
|  * Keep your voice private with on-device recognition.            |
|  * Get started without a subscription or API key.                 |
|                                                                   |
|  [ ] I understand that Latham reads visible controls in the       |
|      active window only when I ask, and never listens in the      |
|      background by default.  [Privacy & data details v]           |
|                                                                   |
|                                            [   Get started   ]    |
+-------------------------------------------------------------------+
```

**Validation & error states:**
- Attempting `Get started` via keyboard without checking the consent box focuses the checkbox and announces the requirement.

---

### Screen 2: Choose Your Voice Engine

**Title:** `Set up your voice`  
**Subtitle:** `Choose how Latham turns your speech into words.`

**Option A: On-device recognition (Recommended)** *(Selected by default)*
- Badge: `Recommended` (and `Bundled offline` when running Latham Offline edition).
- Plain-language bullets:
  - Free local speech recognition.
  - Your audio stays on this PC.
  - Works offline after setup.
  - Standard edition: `One-time download (~530 MB)` *(displays exact manifest byte size dynamically)*.
  - Offline edition: `Already included — no download needed.`
  - No account or API key required.

**Option B: Cloud recognition (Google Gemini)**
- Plain-language bullets:
  - Live streaming words while you speak.
  - Requires your own Google Gemini API key.
  - Internet connection required.
  - **Privacy & cost notice:** Audio is sent to Google when you hold to talk. Google's terms, free-tier quotas, or your API billing limits apply.

**Expandable section (collapsed by default):** `Technical details`
- Shows engine family (`Cohere Transcribe 2 Nano` / `transcribe.cpp` / `Gemini Live`), target install location, disk space needed vs. free space, and license notice link.

**Buttons:** `[ Back ]` `[ Continue ]` (plus subtle link `Set up voice later`).

```text
+-------------------------------------------------------------------+
|  |||  Latham                                          Step 2 of 5 |
|-------------------------------------------------------------------|
|  Set up your voice                                                |
|  Choose how Latham turns your speech into words.                  |
|                                                                   |
|  (o) On-device recognition  [Recommended]                         |
|      * Free local speech recognition — audio stays on your PC     |
|      * Works offline after one-time setup (~528 MB download)      |
|      * No account or API key required                             |
|                                                                   |
|  ( ) Cloud recognition (Google Gemini)                            |
|      * Live streaming captions while you speak                    |
|      * Requires an internet connection and your Gemini API key    |
|      * Audio is sent to Google; API quotas/costs may apply        |
|                                                                   |
|  > Technical details                                              |
|                                                                   |
|  [ Back ]   Set up voice later                   [ Continue ]     |
+-------------------------------------------------------------------+
```

---

### Screen 3: Preparing Your Voice Engine

#### Variant 3A: Local Recognition (Standard Edition — Download & Verify)

**Title:** `Preparing your voice engine`

**Automated step checklist (real state transitions, never simulated percentages):**
1. Checking hardware compatibility (x64 CPU features, RAM)
2. Checking available disk space (requires download size + 1.5x staging headroom)
3. Verifying local speech runtime
4. Downloading speech model (`XXX MB / XXX MB · XX MB/s · ~XX s remaining`) *(only shown when model not yet installed/bundled)*
5. Verifying cryptographic integrity (`SHA-256`)
6. Installing atomically into local app storage
7. Initializing local speech engine
8. Running quick self-test on silent/synthetic probe

**Progress UI:**
- Determinate progress bar (`aria-valuenow` updated from actual bytes received) during download; indeterminate only during checksum/initialization.
- Exact byte counter (`241.8 MB of 528.0 MB`), transfer rate, and reliable ETA (hidden if rate is unstable or stalled > 5 s).
- **Controls:** `[ Cancel ]` (cancels active HTTP stream cleanly and preserves partial download or removes temp staging per error/cancel state).

#### Variant 3B: Local Recognition (Offline Edition)

- Skips Step 4 (Download).
- Runs Steps 1, 2, 3, 5 (integrity check against bundled manifest), 7, and 8 in a few seconds with live step checkmarks, then advances automatically (or on `Continue`).

#### Variant 3C: Cloud Recognition (Gemini BYOK)

**Title:** `Connect Google Gemini`
- Password-masked input for Gemini API key (`Protected by Windows Credential Encryption (DPAPI)`).
- Explicit checkbox/notice: `I understand active speech audio will be sent to Google Gemini.`
- `[ Test & connect ]` runs a bounded connection/auth check (never silently falling back to another key or model).
- Inline actionable errors:
  - `401 / 403`: `"That API key was rejected by Google. Check for typos or permissions in Google AI Studio."`
  - `429`: `"This Gemini key hit a rate limit or quota. Wait a moment or check your Google AI Studio quota."`
  - Offline/network error: `"Cannot reach Google Gemini. Check your internet connection or switch to On-device recognition."`

#### Screen 3 Error & Recovery States (Local Path)

| Failure | User message & recovery action |
|---|---|
| Insufficient disk space | `"Latham needs 1.1 GB of free space on C: to install the voice model (620 MB free). Free up space or use Cloud recognition."` + `[ Retry ]` `[ Switch to Cloud ]` |
| Network drop / timeout | `"Download paused at 241 MB due to a connection interruption."` + `[ Resume download ]` `[ Cancel ]` |
| Rate limited (`HTTP 429`) | `"The model host is temporarily busy. Retrying or use mirror..."` + `[ Retry ]` `[ Download from backup mirror ]` |
| SHA-256 mismatch | `"The downloaded file failed security verification and was discarded. No untrusted file was installed."` + `[ Retry download ]` |
| Unsupported CPU / RAM (< 4 GB RAM or missing baseline instructions) | `"Your PC may run slowly with the standard model. Switch to the lightweight Whisper engine (~142 MB) or Cloud recognition?"` + `[ Use lightweight local model ]` `[ Switch to Cloud ]` |
| Runtime crash during self-test | `"The local speech engine stopped unexpectedly during verification."` + `[ Repair runtime ]` `[ View diagnostics code ]` |

---

### Screen 4: Microphone Setup

**Title:** `Set up your microphone`  
**Explanation:** `Latham only listens when you hold to talk or start a voice session. Nothing is recorded in the background.`

**Interactive elements:**
1. **Microphone selector:** Dropdown populated from `navigator.mediaDevices.enumerateDevices()` (`kind === "audioinput"`), defaulting to `System default`. Displays friendly device names once OS mic permission is granted.
2. **Permission prompt / status:** `[ Allow microphone access ]` triggers Windows/Electron `getUserMedia` audio-only permission inside this onboarding step. If denied in Windows Privacy settings, shows direct guidance: `"Microphone access is blocked in Windows Privacy settings (Settings -> Privacy & security -> Microphone)."` + `[ Check again ]`.
3. **Live input-level meter:** Real RMS energy meter driven by actual 16 kHz PCM samples (zero fake animation). Shows `"No audio detected — check mute switch or select another mic"` if RMS stays near `0` during a test.
4. **Test recording:**
   - Button: `[ Hold to test ]` (or toggle `[ Start 4-second test ]` for keyboard/accessibility users).
   - Prompt suggestion: `Say: "Open Notepad"`
   - After release: runs the newly configured speech engine locally (or Gemini if Cloud was chosen) and displays:
     - `Heard: "Open Notepad"` (real transcript output, with confidence/clarity guidance if empty).
     - `[ Try again ]` and `[ Continue ]` (enabled once mic works; user may also continue after any verified mic signal if they want to proceed).

**Safety invariant:** Continuous hands-free listening is **never** enabled during or after Screen 4.

---

### Screen 5: You're Ready to Go

**Title:** `You're ready to go.`  
**Subtitle:** `Latham lives quietly beside your cursor.`

**Walkthrough & Interactive First Command:**
1. Visual diagram of the three-bar cursor companion (`Idle` -> `Listening` -> `Thinking`).
2. Control instruction:
   - **Primary:** `Hold both left and right mouse buttons together, say "Open Notepad", then release either button.`
   - **Keyboard alternative:** `Press Ctrl + Alt + Space, speak, and pause.`
   - **Emergency Stop:** `Press Ctrl + Alt + . at any time to stop Latham immediately.`
3. **Live First-Command Check:**
   - User executes `"Open Notepad"` right from this screen (using Latham's existing deterministic launch path in `apps/desktop/src/main/computer.ts`—requires zero reasoning model and zero cloud API key!).
   - Upon verified Notepad foreground launch, shows green confirmation: `Notepad opened! You're ready to use Latham.`
   - Fallback button for environments where Windows focus stealing is restricted: `[ Test "Open Notepad" with a click ]` or `[ Finish setup ]`.

**Buttons:** `[ Finish & minimize to companion ]` and `[ Explore intelligent control (optional) ]`.

---

### Optional Screen 6: Enable Intelligent Computer Control

**Title:** `Add intelligent computer control (optional)`  
**Subtitle:** `Simple commands like "Open Notepad", "Scroll down", or "Click Save" already work without an AI reasoning model.`

Explains clearly: *For multi-step or ambiguous requests (such as "Find the settings button and turn off notifications"), Latham needs a reasoning engine.*

**Three clear cards:**
1. **Basic computer control (Active now)**
   - Works offline for deterministic commands, app launches, scrolling, and uniquely named buttons/fields.
   - Zero extra downloads or keys required.
2. **Local intelligent control (Active in WP 12.6 — opt-in via `llama.cpp`)**
   - Recommends `compact` (`Qwen2.5-1.5B-Instruct`, 8 GB/CPU) or `standard` (`Qwen3-4B`, 16 GB+/Vulkan) locally with transparent size/RAM disclosures and explicit opt-in download/enable controls (`reasoningProvider: "local_managed"`). Manual Ollama configuration remains available in **Advanced settings**.
   - Runs an AI reasoning model on your PC (`Ollama` currently manual in Advanced Settings; automatic local reasoning manager planned in Phase 12).
   - Shows hardware note: `Requires 8 GB+ RAM (16 GB recommended) or compatible GPU.`
   - *Current behavior:* If Ollama + a local model are not installed, explains honestly that automatic local reasoning setup is planned and links to Advanced Settings if the user already runs Ollama.
3. **Cloud intelligent control (Google Gemini)**
   - Uses your Google Gemini API key to understand complex windows and multi-step requests.
   - **Clear privacy distinction:** `"Even when your speech stays on this device, cloud reasoning sends visible window labels (and window images if you allow them) to Google Gemini."`
   - Button: `[ Connect Gemini for reasoning ]` (or `[ Enable ]` if Gemini key already stored).

**Button:** `[ Done — start using Latham ]` (skipping always preserves Basic local control).

---

## 4. Settings Architecture: General vs. Advanced

Settings must shield ordinary users from complexity while preserving full power-user and developer controls.

### 4.1 General Settings (Default Consumer Experience)

| Section | Controls | Plain-language disclosure |
|---|---|---|
| **Voice & Microphone** | Input device selector, test microphone button, Voice engine summary (`On-device` / `Cloud`), Push-to-talk preference (`Mouse hold` / `Ctrl+Alt+Space`), Hands-free toggle (off on launch, explicit opt-in) | `"Audio stays on your device"` vs. `"Active speech audio sent to Google Gemini"` |
| **Control & Safety** | Active-window access toggle, Window images toggle (off by default), Blocked apps list (friendly app chips), Stop hotkey reminder (`Ctrl+Alt+.`), Recovery banner (`I've checked — continue` when uncertain) | `"Visible window text is only read when you trigger a command"` |
| **AI Reasoning** | Simple mode selector: `Basic commands only (offline)`, `Cloud reasoning (Gemini)`, or `Local reasoning (Ollama / Advanced)` | Explicitly warns if transcripts or window labels leave the device when Cloud reasoning is paired with Local speech |
| **Storage & Model Status** | Friendly card: `"On-device voice: Ready (528 MB)"`, `[ Check health ]`, `[ Remove downloaded model ]` | No raw file paths shown unless expanded |

### 4.2 Advanced Settings (Collapsible / Secondary Tab)

Retains power-user, developer, and compatibility controls without cluttering General Settings:
- **Speech provider override:** `Cohere Transcribe 2 Nano` / `Whisper.cpp` (custom executable/model path for power users) / `Gemini Live` / `Managed preview`
- **Reasoning provider override:** `Deterministic only` / `Google Gemini` / `Local Ollama (127.0.0.1:11434)` / `Managed preview`
- **Local ASR tuning:** Model variant / quantization (`Q8_0`, `Q5_K_M`, etc.), language selector (14 Cohere languages + `auto`, plus Whisper languages), CPU threads (`1–4`), GPU acceleration toggle (CPU baseline vs. Vulkan when verified), idle memory unload timeout (`Immediately`, `2 min`, `5 min`, `15 min`, `Never`), and **Vocabulary hints** (explicitly disabled/noted as unsupported when Cohere Nano is active).
- **Storage & diagnostics:** Exact `%LOCALAPPDATA%` / `userData` storage path, SHA-256 checksums, runtime self-test, repair/re-verify, metadata-only diagnostics toggle, optional browser extension pairing (`Chrome`/`Edge`), legacy Notepad adapter, and developer `.env.local` import (dev builds only).

### 4.3 Live Privacy Summary Banner

Both General and Advanced Settings display a dynamically computed **Data Destination Indicator**:

- **Local Speech + Deterministic Commands:** `100% On-Device · Audio and window context never leave your PC.`
- **Local Speech + Local AI:** `100% On-Device · Audio and window context stay on your PC.`
- **Local Speech + Cloud Reasoning:** `Hybrid · Speech audio stays on your PC. Final text and active window labels go to Google Gemini.`
- **Cloud Speech + Cloud Reasoning:** `Cloud · Active speech audio, text, and active window labels go to Google Gemini.`
