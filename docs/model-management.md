# Local Speech, Native Runtime & Model Management Specification

**Status:** Researched architecture and specification (Phase 11, Work Packages 11.1–11.5). **Not yet implemented.**  
**Access & verification date:** December 11, 2026.  
**Related documents:** [Phase 11 Roadmap](phase11.md), [Architecture](architecture.md), [Dependencies](dependencies.md), [Threat Model](threat-model.md), [Evaluation](evaluation.md).

---

## 1. Cohere Transcribe 2 Nano Feasibility Assessment

### 1.1 Verified Model Specifications

All specifications below were checked against primary sources on **2026-12-11**:

| Attribute | Verified finding | Source & certainty |
|---|---|---|
| Model ID | `CohereLabs/cohere-transcribe-2.0-nano` (sibling: `cohere-transcribe-2.0` at 2B params) | [HF Model Card](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano), [Cohere Blog](https://cohere.com/blog/transcribe-2) — **Verified** |
| Architecture | FastConformer encoder (RoPE, RMSNorm, SwiGLU) + GQA decoder + CTC/word-boundary heads | [HF / transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) — **Verified** |
| Parameters | ~456 million (~450M nominal) | [HF Model Card](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) — **Verified** |
| Model License | **Apache 2.0** (commercial use permitted with notice/attribution obligations) | [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0), [HF Model Card](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) — **Verified** |
| Supported Languages (14) | `ar`, `de`, `el`, `en`, `es`, `fr`, `it`, `ja`, `ko`, `nl`, `pl`, `pt`, `vi`, `zh` | [Cohere Docs](https://docs.cohere.com/docs/transcribe) — **Verified** |
| Native Streaming | **Not supported** (utterance/batch inference) | [Cohere Blog](https://cohere.com/blog/transcribe-2) — **Verified** |
| Word-level Timestamps | Supported natively (10 ms resolution, no external forced aligner) | [Cohere Blog](https://cohere.com/blog/transcribe-2) — **Verified** |
| Language Detection | Supported automatically or via explicit language code; explicit code recommended for clips < 4 s | [Cohere Docs](https://docs.cohere.com/docs/transcribe) — **Verified** |
| Transcript Modes | **Verbatim** (preserves fillers/disfluencies) and **Clean** (removes disfluencies) | [Cohere Docs](https://docs.cohere.com/docs/transcribe) — **Verified** |
| Custom Vocabulary / Prompts | **NOT SUPPORTED** (no free-form prompts, keyword hints, or bias lists) | [Cohere Docs](https://docs.cohere.com/docs/transcribe) — **Verified discrepancy** |
| Max Audio Duration | Hosted API caps at 25 MB; local `transformers` / `ggml` supports long audio via chunking/memory bounds; Latham caps utterances at 15 s (commands) / 30 s (dictation) | [Cohere Docs](https://docs.cohere.com/docs/transcribe) — **Verified** |
| Raw BF16 Safetensors Size | ~0.91 GB (~942 MB) | [HF Repo](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) — **Verified** |
| GGUF Q8_0 Size | ~481–528 MB depending on converter/quantizer packaging (`handy-computer`: ~528 MB; `cstr`: ~481 MB) | [HF GGUF](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf) — **Verified estimate** |
| GGUF Q4_K_M / Q5_K_M Size | Q4_K_M < 300 MB (~270–300 MB); Q5_K_M ~350–380 MB | Community GGUF repos — **Preliminary estimate** |
| RAM / VRAM Requirement | ~1 GB weights + runtime KV/activations (~2 GB free RAM headroom recommended for Q8_0) | [HF / model analysis](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) — **Preliminary estimate** |
| API Key / Recurring Fees | None for local inference ($0) | Apache 2.0 local weights — **Verified** |

### 1.2 Critical Discrepancies & Implications for Latham

1. **Custom Vocabulary Gap (`speechVocabulary`):** Unlike `whisper.cpp` (`--prompt`) and `GeminiLiveSpeech` (`customVocabulary`), **Cohere Transcribe 2 Nano does not support prompt or vocabulary biasing**. Latham's Settings UI and `ProviderSettings` validation MUST surface `"Vocabulary hints are not supported by Cohere Transcribe 2 Nano"` rather than silently ignoring user input.
2. **Language Map Expansion:** Latham's current `speechLanguages` (`en, es, fr, de, it, pt, ko, ja, zh, auto`) lacks 5 of Cohere's 14 languages: Arabic (`ar`), Greek (`el`), Dutch (`nl`), Polish (`pl`), and Vietnamese (`vi`). Expanding `speechLanguages` requires updating `packages/contracts/src/setup.ts` and ensuring `SpeechDetector.cs` preview degrades gracefully when a Windows `System.Speech` recognizer for one of those languages is absent.
3. **Short-Utterance Language Rule:** Most Latham voice commands are 1–3 seconds (`"Open Notepad"`, `"Scroll down"`). Because Cohere recommends explicit language selection for audio under 4 seconds, Latham should default to the user's configured language (`en` by default) rather than `auto` unless the user explicitly chooses multilingual auto-detection.
4. **Command vs. Dictation Modes:** Use **Verbatim** mode for command execution (predictable literal phrasing for deterministic command parsers) and offer **Clean** mode as an opt-in setting for field-bound dictation.
5. **Latency Unknowns:** Cohere's published throughput figures (>20,000x real-time) reflect high-end batched GPU runs, not single-utterance Windows laptop CPU latency. Adoption as Latham's default local engine is gated on Phase 11.2 same-machine benchmarks against `whisper.cpp` `base.en` and `GeminiLiveSpeech`.

### 1.3 Live Captions Architecture (Non-Streaming Engine)

Because Cohere Transcribe 2 Nano does not natively stream interim tokens:
- **While listening:** Keep Latham's existing `SpeechPreview` + `Latham.SpeechDetector.exe` (`System.Speech` `DictationGrammar`, adaptation off, display-only) to render live provisional words when an OS language recognizer is installed.
- **On release / utterance end:** Run final bounded 16 kHz PCM transcription in Cohere Nano, validate the final transcript, apply cancellation/generation checks, replace the provisional caption, and dispatch to command routing.
- **Invariant:** Provisional captions NEVER execute commands or enter field bindings.

---

## 2. Native Inference Runtime Evaluation & Recommendation

### 2.1 Candidate Comparison Matrix

Evaluated December 11, 2026 against primary repository sources:

| Criterion | `handy-computer/transcribe.cpp` (v0.6.0+) | `CrispStrobe/CrispASR` | `ggml-org/whisper.cpp` (v1.8.2 current) | Hugging Face `transformers` (Python) |
|---|---|---|---|---|
| **Cohere Transcribe 2 Nano** | **Yes** (`cohere_v2` backend added in v0.6.0) | **Yes** (`--backend cohere`) | **No** (Whisper architectures only) | **Yes** (Reference impl.) |
| **License** | MIT (`ggml` + vendored `miniz`, MIT) | MIT | MIT | Apache 2.0 (PyTorch BSD) |
| **Windows x64 CPU** | Yes (tinyBLAS / AVX2 / baseline) | Yes (AVX2 & `-legacy` SSE2 zips) | Yes | Yes (heavy Python env) |
| **Windows ARM64** | GGML CMake CPU builds possible; prebuilt Koffi/DLL packaging unverified | ARM64 supported in project (Linux/macOS prebuilt; Win ARM64 buildable) | Buildable | Python/PyTorch wheel dependent |
| **Optional GPU** | Vulkan, CUDA, HIP | Vulkan, CUDA | Vulkan, CUDA | CUDA |
| **Quantizations** | GGUF (`F16`, `Q8_0`, `Q5_K_M`, `Q4_K_M`, etc.) | GGUF / GGML | GGML (`Q8_0`, `Q5_0`, etc.) | Safetensors (`bf16`/`fp16`/bitsandbytes) |
| **Binary Size (CPU)** | ~2–8 MB (DLLs + Koffi addon, no Python) | ~5–15 MB standalone CLI/server | ~3.8 MB (`whisper-cli.exe` CPU ZIP) | Multi-GB (Python + PyTorch) |
| **Electron / TS Integration** | **Official TS binding** (`bindings/typescript`, ESM + Koffi N-API) | CLI or HTTP server (`crispasr-server`); no official TS binding | CLI child process (`whisper-cli.exe`) | Subprocess / local server |
| **Persistent Model Loading** | **Yes** (in-process/sidecar model handle) | Yes (via `crispasr-server`) | No (CLI reloads per utterance) | Yes (via Python server) |
| **In-Memory Audio** | **Yes** (`16 kHz float32` PCM buffer) | Via HTTP/stdin WAV/PCM | Via stdin WAV (`-f -`) | Via Python arrays |
| **Cancellation & Crash Isolation** | **Needs Latham-owned child process** (1 concurrent compute/model; native segfaults crash host process if in main) | Process boundary via CLI/HTTP | Process boundary via `child.kill()` | Process boundary |
| **Maintenance & Ecosystem** | Active; created specifically for desktop Electron/Tauri apps (Handy, Orca) | Active solo-maintainer hub (100+ models) | Very active, mature | Reference standard |

### 2.2 Selected Architecture: `transcribe.cpp` in a Latham-Owned Isolated Sidecar

**Recommendation:** Adopt **`handy-computer/transcribe.cpp` (v0.6.0+)** wrapped in a **Latham-owned isolated Node/native ASR worker child process** (`Latham.SpeechWorker` or Electron `utilityProcess` / Node child process loading the ESM/Koffi addon outside ASAR).

**Why not run Koffi/`transcribe.cpp` directly inside Electron Main?**
1. A native C++ crash or memory fault inside `ggml`/Vulkan drivers would crash the entire Electron main process, destroying the tray, companion, Stop hotkey, and executor fences.
2. `transcribe.cpp` permits only one concurrent compute operation per loaded model and cannot safely interrupt a mid-compute C++ matrix multiplication without risk if cancelled in-process; killing an isolated child worker enforces Latham's hard cancellation fence (`<= 250 ms`) cleanly.
3. Running it in a dedicated worker allows **warm persistent model residency** (avoiding the ~1–3s per-utterance reload penalty of `whisper-cli.exe`) while remaining 100% restartable and memory-reclaimable.

**Why `transcribe.cpp` over `CrispASR`?**
- `transcribe.cpp` ships official TypeScript/Koffi bindings with direct in-memory float32 PCM (`run`/`feed`/`finalize`) and zero HTTP port surface.
- `CrispASR` remains the documented **backup candidate** if Phase 11.2 benchmarking reveals accuracy, SSE2-compatibility, or Vulkan bugs in `transcribe.cpp`'s `cohere_v2` backend.

**Why retain `whisper.cpp` as fallback?**
- Preserves backward compatibility for existing users with saved Whisper `.bin` paths.
- Provides a lightweight fallback (`base.en` ~142 MiB / `tiny.en` ~78 MB) for low-RAM PCs (< 8 GB) or CPUs lacking AVX2 if Cohere Nano exceeds acceptable latency/memory thresholds.

### 2.3 Persistent ASR Sidecar Lifecycle

```text
[Unloaded] --(first utterance or prewarm)--> [Loading Model] --(ok)--> [Warm Idle (in RAM)]
    ^                                              |                        |
    |                                        (Stop/fail)          (utterance PCM16->f32)
    |                                              v                        v
    +<--(Idle timeout: 5m default / Unload)--- [Unloaded] <---(Stop/kill)-- [Inferring]
```

- **IPC transport:** Length-prefixed binary/JSON frames or Node IPC between Electron `main` and the ASR worker. Audio passes as bounded in-memory `Int16Array` -> `Float32Array` (`16 kHz`, mono, `<= 30 s` / `960,000` bytes PCM16). **Zero temporary WAV or transcript files.**
- **Generation fencing:** Every transcription request carries `turnId`. If the user presses `Ctrl+Alt+.` or closes capture during inference:
  1. Main increments `turnId`, rejects any pending promise immediately, and sends `cancel` to the worker.
  2. If the worker does not acknowledge cancellation within `250 ms` (or is mid-compute without cooperative abort), main kills the worker process (`SIGKILL` / TerminateProcess) and marks it unloaded (restarting lazily on the next command).
- **Idle memory unload:** Configurable in Advanced Settings (`Immediate`, `2 min`, `5 min` [default], `15 min`, `Never`). Unloading frees ~0.7–1.2 GB RAM when the user stops issuing voice commands.
- **No mic authority:** The ASR worker has zero microphone access, zero network access, and zero OS/UIA execution authority.

---

## 3. Hardware Compatibility Matrix

Measured minimum/recommended specs must be validated in Phase 11.2 before publishing consumer claims. Current engineering targets:

| Dimension | Baseline Target (CPU-only) | Recommended Target | Unsupported / Fallback Path |
|---|---|---|---|
| **OS** | Windows 10 (22H2+) / Windows 11 x64 | Windows 11 x64 | macOS / Linux / Windows 7/8 unsupported; Windows ARM64 deferred until native DLL/Koffi validation |
| **CPU ISA** | x64 with AVX2 (standard 2015+ Intel/AMD) | 6+ logical cores, AVX2 | Non-AVX2 CPUs (SSE2-only) require baseline build or automatic offer of lightweight Whisper / Cloud |
| **System RAM** | 8 GB (with Q8_0/Q5_K_M + idle unload; no concurrent local LLM) | 16 GB+ (allows concurrent local reasoning in Phase 12) | < 8 GB RAM: warn and recommend `Whisper tiny.en/base.en` or Cloud |
| **Free Disk Space** | 2 GB free (Standard install + Q8_0 model + atomic staging) | 4 GB+ free | Blocked cleanly with actionable disk-space error before download |
| **GPU (Optional)** | None required (CPU baseline) | Vulkan 1.2+ (NVIDIA, AMD, Intel Arc/Iris Xe) or CUDA | GPU disabled by default until Phase 11.2 proves stability across drivers; auto-fallback to CPU worker on GPU init failure |

---

## 4. Automatic Model & Runtime Manager (`ModelManager`)

### 4.1 Design Objectives

- Users never manually download, extract, locate, or edit paths for models or runtimes.
- **Bundled Runtime Principle:** To eliminate downloading executable native code during onboarding, **both Standard and Offline editions bundle the verified native speech runtime (`transcribe.cpp` DLLs + Koffi + C# helpers)**. Standard edition only downloads **model weights** (data files, never executables) during onboarding.

### 4.2 Reconciled Storage Layout

Latham currently persists settings and DPAPI secrets in Electron `app.getPath("userData")` (`%APPDATA%\Latham\` on Windows). Model weights (~500 MB+) should **not** live in Roaming `%APPDATA%` (which breaks enterprise roaming profiles and backups); they belong in `%LOCALAPPDATA%\Latham\` (or Electron `userData` override in `--latham-test` test mode):

```text
%APPDATA%\Latham\                     # Existing Electron userData (small config/DPAPI secrets)
├── providers.json                    # Settings schema v3 (speech + reasoning separated)
├── computer.json                     # Universal access agreement, blocks, uncertainty
├── desktop.json                      # Legacy Notepad consent/uncertainty
├── provider-key.bin                  # DPAPI Gemini key
└── workflow-shortcuts.bin            # DPAPI shortcuts

%LOCALAPPDATA%\Latham\                # Heavy local AI assets (excluded from Roaming profile)
├── models\
│   ├── cohere-transcribe-2-nano\
│   │   └── cohere-transcribe-2.0-nano-Q8_0.gguf
│   └── whisper\
│       └── ggml-base.en.bin          # Optional fallback model
├── downloads\                        # Partial `.part` files + staging during atomic install
├── manifests\                        # Cached verified component manifest metadata
└── cache\                            # Non-sensitive runtime preflight cache (no audio/text)

<AppInstallDir>\resources\            # Read-only, installer-owned binaries & Offline bundled weights
├── native\                           # Latham C# helpers + transcribe.cpp DLLs + Koffi
└── bundled-models\                   # (Offline Edition only) Verified Cohere Nano GGUF + notices
```

*(Note: When `LATHAM_TEST_DATA_DIR` is active in `--latham-test`, `ModelManager` redirects `%LOCALAPPDATA%\Latham\` inside the isolated test directory so tests never pollute real user storage.)*

### 4.3 Trusted Versioned Component Manifest

**Security rule:** Never trust a SHA-256 checksum fetched from the same unauthenticated URL/mirror as the model weights. The component manifest MUST be **embedded in the signed/released application binary** (or verified against a pinned Ed25519 publisher public key already shipped in the app).

```json
{
  "manifestVersion": 1,
  "components": [
    {
      "id": "cohere-transcribe-2-nano-q8_0",
      "type": "asr-model",
      "engine": "cohere_v2",
      "quantization": "Q8_0",
      "version": "2.0.0-q8_0-rev1",
      "os": "win32",
      "arch": "x64",
      "minRamMb": 4096,
      "requiresAvx2": true,
      "sources": [
        "https://github.com/yoonalexander/Latham/releases/download/models-v1/cohere-transcribe-2.0-nano-Q8_0.gguf",
        "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/<PINNED_COMMIT_SHA>/cohere-transcribe-2.0-nano-Q8_0.gguf"
      ],
      "expectedBytes": 0,
      "sha256": "<PINNED_64_HEX_SHA256>",
      "license": "Apache-2.0",
      "requiredRuntimeVersion": "transcribe-cpp-0.6.0",
      "installRelativePath": "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q8_0.gguf"
    }
  ]
}
```
*(Placeholder `<PINNED_...>` values must be populated from verified build/conversion artifacts in Phase 11.1/11.2 before enabling downloads.)*

### 4.4 Download, Verification & Lifecycle Guarantees

1. **Single-flight installation lock:** An in-process mutex + lockfile (`downloads/install.lock`) prevents concurrent conflicting downloads or partial deletes.
2. **Pre-flight checks:** Verify OS/arch/CPU flags, `expectedBytes * 1.5` free disk space (for download + staging), and explicit user approval before opening any outbound HTTPS connection.
3. **Strict URL allowlist:** Only HTTPS URLs matching the pinned manifest (`github.com`, `objects.githubusercontent.com`, `huggingface.co`, `cdn-lfs*.huggingface.co` via verified redirect rules). Arbitrary URLs from user input, websites, or AI models are unconditionally rejected.
4. **Resumable bounded download:** Stream to `downloads/<id>.part` using HTTP `Range: bytes=<offset>-` when `Accept-Ranges: bytes` is supported. Track real bytes/sec and abort cleanly on user Cancel or app quit.
5. **Cryptographic integrity check:** Compute streaming `SHA-256` over the completed `.part` file and compare constant-time against manifest `sha256` AND exact `expectedBytes`. On mismatch: **delete `.part` immediately**, log error code only, never install.
6. **Safe extraction (if archived):** If an archive format is ever used, forbid path traversal (`..`, absolute paths, symlinks/junctions) and enforce uncompressed byte limits. Prefer single-file `.gguf` downloads to eliminate archive extraction attack surface entirely.
7. **Atomic installation:** Move verified file (`fs.rename`) into `%LOCALAPPDATA%\Latham\models\...` only after checksum and runtime load preflight pass.
8. **Repair & Removal:** Users can trigger **Verify / Repair** (re-hashes installed file against manifest; re-downloads if corrupted) or **Remove model** (stops ASR worker cleanly, deletes weight file, resets speech config state without deleting DPAPI keys or app blocks).

---

## 5. Zero-Cost Model Distribution Strategy

| Aspect | Primary: GitHub Releases (Model Asset Tag) | Mirror: Hugging Face Hub (Pinned Revision) | Analysis |
|---|---|---|---|
| **Cost** | $0 (requires public repo) | $0 (public Hub repository) | Meets $0 infrastructure constraint |
| **File size limit** | 2 GB per file | > 50 GB (LFS/Xet) | Cohere Nano Q8_0 (~528 MB) fits well under 2 GB |
| **Revision pinning** | Immutable release tag URL | Immutable 40-char Git commit SHA URL | Never use mutable `/resolve/main/` URLs |
| **HTTP Range / Resume** | Supported via CDN | Supported (`Range` requests) | Supports interrupted download resume |
| **Rate limits & risks** | Subject to GitHub abuse/bandwidth terms if massive viral scale occurs | Anonymous IP limit (~3,000 `/resolve/` reqs / 5 min / IP); shared NAT/corporate IPs can hit HTTP 429 | Single-connection download avoids multi-range 429 spikes; dual-source manifest provides automatic fallback if one host throttles |
| **Provenance trust** | **Highest** if Latham converts & signs directly from `CohereLabs/cohere-transcribe-2.0-nano` | Community GGUFs (`cstr`, `handy-computer`) require conversion verification | **Rule:** Reproduce GGUF conversion from official Cohere safetensors in CI/build, verify WER parity against Python `transformers`, and pin exact SHA-256 |
