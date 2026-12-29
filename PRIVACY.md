# Privacy Policy

**Effective date:** December 29, 2026  
**Applies to:** Latham Windows desktop application (`0.9.x` preview)

Latham is built to run **locally by default** with **no telemetry, no analytics, and no automatic uploads**. What leaves your computer depends solely on the providers you explicitly choose in Settings.

## 1. 100% On-Device Mode (Default)

When you use local speech (`Cohere Transcribe 2 Nano` or `whisper.cpp`), deterministic commands or local managed AI (`llama.cpp`), and optional opt-in local vision (`SmolVLM2-2.2B` + `mmproj`):
- **Audio:** Processed strictly in memory inside an isolated local worker. Zero audio is sent to any cloud server, and zero temporary audio files are written to disk.
- **Text & Window Context:** Processed locally on your PC. Zero transcripts, window titles, or control labels leave your device.
- **Window Images (off by default):** When explicitly enabled under local vision, password fields, elevated/UAC overlays, denied apps, and non-consented browser regions are masked strictly in memory before local inference. Zero screenshots are saved to disk or sent to the cloud.
- **Zero silent cloud fallback:** If a local model is missing, corrupt, out of memory, or cancelled, Latham stops with a local error. It never silently switches to a cloud provider.

## 2. Bring-Your-Own-Key (BYOK) Cloud Mode (Opt-In)

If you explicitly supply your own Google Gemini API key and select a cloud provider:
- **Gemini Live speech:** Active microphone audio during a turn is sent directly to Google Gemini under your API key and Google's terms.
- **Gemini reasoning:** Final transcripts and permitted active-window control labels are sent directly to Google Gemini.
- **Gemini Vision (optional, off by default):** Only when **"Allow window images"** is explicitly enabled are permitted active-window images (with detected password fields masked) sent directly to Google Gemini.
- Your Gemini API key is stored locally using **Windows DPAPI** (`safeStorage`) and is never shared with Latham maintainers or any third-party backend.

## 3. Optional Managed AI Mode (Deferred / Disabled)

Latham's optional hosted managed-AI service (WP 15.6) is **deferred and disabled** under the `$0` budget. Local and BYOK modes have zero dependency on any Latham-hosted service.

## 4. Model Downloads

Opt-in local models (`Cohere Transcribe 2 Nano`, `Qwen2.5-1.5B-Instruct`, `Qwen3-4B`, `SmolVLM2-2.2B-Instruct` + `mmproj`) are downloaded directly from pinned Hugging Face repositories over HTTPS only when you explicitly consent, and verified by exact byte size and SHA-256 hash before installation.

## 5. Local Storage, Diagnostics & Deletion

- **Settings & permissions:** `%APPDATA%\Latham` and `%LOCALAPPDATA%\Latham`.
- **Downloaded local models:** `%LOCALAPPDATA%\Latham\models`.
- **Diagnostics:** Off by default. When enabled, Latham retains at most 50 local metadata-only events (codes and timings; never audio, transcripts, commands, or screenshots). You can clear diagnostics at any time in Settings.
- **Deleting data:** Remove downloaded models in Settings -> General -> **Storage & Model Status**, remove saved API keys in Settings -> Voice, or uninstall Latham and remove `%APPDATA%\Latham` and `%LOCALAPPDATA%\Latham`.

## 6. No Telemetry or Tracking

Latham includes **no** telemetry SDKs, crash-uploaders, advertising identifiers, or usage-tracking beacons.
