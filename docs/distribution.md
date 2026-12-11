# Standard & Offline Windows Distribution Specification

**Status:** Proposed packaging & distribution architecture (Phase 11, Work Packages 11.8 and 11.9). **Not yet implemented.**  
**Current implemented packaging:** Unsigned portable developer preview ZIP (`scripts/package-preview.mjs`).  
**Related documents:** [Phase 11 Roadmap](phase11.md), [Release Operations](release-operations.md), [Model & Runtime Management](model-management.md), [Threat Model](threat-model.md).

---

## 1. Single-Codebase Two-Edition Architecture

Latham will ship two official Windows x64 downloadable installers built from the **exact same codebase** (`apps/desktop/`, `packages/*`, `services/windows-helper/`). No feature forks are permitted.

| Capability / Component | Latham Standard | Latham Offline |
|---|---|---|
| Electron desktop app + React UI | Bundled | Bundled |
| Native C# helpers (`ControlKey`, `ComputerAgent`, `DesktopAgent`, `SpeechDetector`, `ImageOcr`, `NativeHost`) | Bundled | Bundled |
| Local speech inference runtime (`transcribe.cpp` native DLLs + Koffi binding) | **Bundled** | **Bundled** |
| Cohere Transcribe 2 Nano weights (`Q8_0.gguf`) | Downloaded during onboarding (with user consent) | **Bundled** inside installer resources |
| Model provenance & Apache 2.0 / MIT notices | Included (plus per-model manifest notice) | Included |
| Target installer size (preliminary estimate, unmeasured) | **~150–250 MB** | **~700–850 MB** |
| Internet required for initial local speech setup | Yes (unless user chooses Cloud) | **No** (works offline immediately after install) |
| Cohere API key required | No | No |
| Optional BYOK Cloud AI (Gemini) | Supported | Supported |
| Offline deterministic commands + local speech after install | Supported after onboarding download | Supported immediately |
| Offline *intelligent* multi-step reasoning | Not included by default (requires optional local reasoning model or Cloud) | Not included by default (must NOT be mislabeled as full offline AI reasoning unless Phase 12 reasoning pack is installed) |

### Why Both Editions Bundle the Native Speech Runtime

Bundling the ~5–15 MB `transcribe.cpp` native DLLs and Koffi binding inside **both** editions means:
1. Onboarding **never downloads executable code** from the internet—only verified, checksum-pinned `.gguf` data weights.
2. Supply-chain and Authenticode code-signing audits apply uniformly to one installer build pipeline.
3. The Offline edition differs from Standard **only** by including the verified `bundled-models/` directory and an edition metadata flag (`edition: "standard" | "offline"`).

---

## 2. Existing Packaging Assessment & Tooling Selection

### 2.1 Audit of Current `scripts/package-preview.mjs`

The existing `0.9.0` packager (`scripts/package-preview.mjs`):
- Copies `node_modules/electron/dist` into `.test-artifacts/releases/Latham-<ver>-win-x64-preview/`, renames `electron.exe` to `Latham.exe`, copies `dist/` to `resources/app/`, generates a `.zip` with `tar.exe`, and writes `release-manifest.json`.
- **Gaps for consumer distribution:**
  - Produces a portable folder ZIP, not a consumer installer (no Start Menu shortcut, Desktop shortcut, Add/Remove Programs entry, clean uninstaller, or upgrade-in-place).
  - Bundles `docs/` markdown files raw; lacks structured third-party license/attribution notices (`THIRD-PARTY-NOTICES.txt`) for bundled native libraries/models.
  - Uses `asar: false` raw folder copy (slower virus-scan/load and exposes uncompressed assets; note Koffi/native DLLs must remain unpacked via `asarUnpack` when ASAR is enabled).
  - **Code signing preflight gap discovered:** `scripts/check-release-signatures.ps1` only checks `Latham.exe`, `NativeHost.exe`, `DesktopAgent.exe`, `SpeechDetector.exe`, and `ImageOcr.exe`—it currently **omits** `Latham.ControlKey.exe` and `Latham.ComputerAgent.exe`.

### 2.2 Recommended Packaging Tooling: `electron-builder` (NSIS Target)

| Option | Compression / Size | Large Asset (> 700 MB) Handling | Native Unpack (`asarUnpack`) | Zero-Cost Fit | Verdict |
|---|---|---|---|---|---|
| **`electron-builder` (NSIS `.exe`)** | **Best** (LZMA solid compression; ~60–110 MB base Electron overhead; Offline ~700–850 MB well under 2 GB NSIS/GitHub limit) | Supports `extraResources` for Offline GGUF; stays below 2 GB `makensis` limit | Mature `asarUnpack` for `.dll`, `.node`, `.exe` | MIT, $0 | **Recommended** |
| **Electron Forge (Squirrel.Windows)** | Good, slightly larger NuGet/delta overhead | Less suited to 750 MB Offline single-file installer | Supported | MIT, $0 | Secondary |
| **MSIX / AppX** | Larger footprint, strict UWP containerization can complicate HKCU native-messaging host registration and UIA helper spawning | Supported | Complex manifest | Store / signing friction | Not recommended initially |
| **Custom ZIP (`package-preview.mjs`)** | Poor UX for ordinary consumers | Works | N/A | $0 | Retain for CI/portable smoke tests only |

**Size guardrails:**
- Standard NSIS installer (`Latham-Setup-<ver>-x64.exe`): Electron + React + C# helpers + `transcribe.cpp` CPU/Vulkan DLLs + Koffi -> preliminary estimate **150–250 MB**.
- Offline NSIS installer (`Latham-Offline-Setup-<ver>-x64.exe`): Standard + `cohere-transcribe-2.0-nano-Q8_0.gguf` (~528 MB raw; note GGUF weights are high-entropy and compress modestly, ~5–15% under LZMA) -> preliminary estimate **700–850 MB**, safely under both the **2 GB NSIS compiler limit** and the **2 GB GitHub Releases per-file limit**.

---

## 3. Clean Install, Upgrade, Repair & Uninstall Behavior

### 3.1 Clean Installation
- **Per-user install by default (`perMachine: false`):** Installs into `%LOCALAPPDATA%\Programs\Latham\` with **no UAC administrator elevation prompt**, consistent with Latham's non-elevated security model.
- Creates Start Menu shortcut (`Latham`) and optional Desktop shortcut.
- Registers Add/Remove Programs (`Uninstall Latham`).
- **Edition detection:** Offline installer places `resources/bundled-models/cohere-transcribe-2.0-nano-Q8_0.gguf` + `manifest.json`. On first launch, `ModelManager` verifies its SHA-256 and marks on-device voice ready without network access.

### 3.2 Upgrade Behavior
- Upgrading Standard -> newer Standard or Offline -> newer Offline preserves:
  - `%APPDATA%\Latham\` (`providers.json`, `computer.json`, `desktop.json`, DPAPI keys, shortcuts)
  - `%LOCALAPPDATA%\Latham\models\` (downloaded models are **not** deleted or re-downloaded if manifest version/SHA-256 still matches)
- Installer shuts down any running `Latham.exe` and native helpers cleanly before overwriting binaries (preventing Windows file-lock failures on `ControlKey.exe` / `ComputerAgent.exe` / DLLs).
- **Schema protection:** Existing `ProviderStore` / `Computer` / `EvaluationStore` newer-schema lock rules remain intact; if a downgrade occurs, newer schemas lock safely without corrupting settings or erasing `uncertain: true` recovery flags.

### 3.3 Uninstall Behavior
- Removes `%LOCALAPPDATA%\Programs\Latham\`, Start Menu/Desktop shortcuts, and HKCU `com.latham.host` Chrome/Edge native messaging registry keys (leaving user Chrome/Edge profiles intact).
- **User data prompt (optional checkbox in uninstaller):**
  - Default unchecked (safe): preserves settings and downloaded models for reinstall.
  - Checked (`"Also remove downloaded AI models and local Latham settings"`): removes `%LOCALAPPDATA%\Latham\` (~530+ MB freed) and `%APPDATA%\Latham\`.

---

## 4. Distribution Infrastructure, Signing & Zero-Cost Release Blockers

### 4.1 Zero-Cost Hosting Analysis

- **GitHub Releases (`github.com/yoonalexander/Latham`):**
  - $0 for public repositories; 2 GB maximum per release asset (both Standard and Offline installers + extension ZIP fit comfortably).
  - Provides immutable release tag URLs and release `SHA256SUMS.txt` + Ed25519-signed `release-manifest.json`.
  - *Constraint:* Requires repository to remain public for unlimited free release bandwidth; private repository release hosting incurs metered billing.

### 4.2 Windows Code Signing & SmartScreen — **CRITICAL RELEASE BLOCKER**

Windows Defender SmartScreen blocks or warns users ("Windows protected your PC") on any downloaded `.exe` installer lacking a trusted Authenticode signature with publisher reputation. **Under a strict $0 budget:**

| Signing path | Cost | Feasibility & conditions |
|---|---|---|
| **Self-signed certificate** | $0 | **NOT ACCEPTABLE** for consumer distribution; triggers SmartScreen warnings and fails untrusted-publisher checks. Never bypass SmartScreen. |
| **SignPath Foundation** | **$0** | Free HSM-backed trusted code signing **exclusively for qualified Open Source projects** (requires an OSI-approved open-source license, public repo, reproducible/CI build provenance, and SignPath Foundation approval). **Blocked right now** because Latham's source license and public/commercial terms are currently unselected. |
| **Azure Trusted Signing / Commercial OV-EV CA** | **~$120–$500+/yr** | Violates the $0 budget unless explicitly approved by the project owner. |

**Release Blocker Status:**
Trusted consumer Windows distribution is **BLOCKED** until the owner decides between:
1. Selecting an OSI-approved open-source license and applying to **SignPath Foundation** ($0), **OR**
2. Approving a paid code-signing identity (e.g., **Azure Trusted Signing**) when ready for public launch.

**Required preflight fix before any signed release:** Update `scripts/check-release-signatures.ps1` to validate **all** bundled executables (`Latham.exe`, `Latham.NativeHost.exe`, `Latham.DesktopAgent.exe`, `Latham.ComputerAgent.exe`, `Latham.ControlKey.exe`, `Latham.SpeechDetector.exe`, `Latham.ImageOcr.exe`, and any unpacked `.dll`/`.node` binaries in `resources/app.asar.unpacked/`).

---

## 5. Future Optional Local Reasoning Pack (Research Note)

- **Scope:** Deferred to **Phase 12** (not part of Standard/Offline v1 speech installers).
- **Finding:** Bundling a capable local reasoning/vision LLM (e.g., 1.5B–4B quantized GGUF + `mmproj` ~1.2–2.8 GB) inside an Offline installer would push the installer near or above the **2 GB GitHub Releases and NSIS limit**.
- **Recommendation:** Do **not** inflate the Offline edition with a multi-GB LLM. Instead, keep Standard (~150–250 MB) and Offline (~700–850 MB) focused on local speech + deterministic control, and distribute an optional **Local Reasoning Pack** in Phase 12 via in-app `ModelManager` (or a separate companion `.latham-pack` download) using `llama.cpp` (`llama-server` / `node-llama-cpp`) without requiring manual Ollama installation.
