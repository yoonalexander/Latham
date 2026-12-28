# Local Speech, Native Runtime & Model Management Specification

**Status:** Feasibility, runtime and model selection evidenced (WP 11.1-11.2, 2026-12-12). WP 11.4 Cohere Nano speech integration complete - reviewed (`e9fb2b6`, merged 2026-12-19). **WP 11.5 `ModelManager` complete - reviewed (technical lead approval of `ef5f381`, merged to `main` 2026-12-23): embedded pinned manifest, pinned Hugging Face Q5_K_M downloads with CDN redirect validation, resumable partials, streaming SHA-256/byte-size verification, atomic install, repair/removal, bundled-model detection, persistent confirmed-exit worker coordination, startup readiness gating, and guarded IPC. Q4_K_M/Q8_0 remain benchmark provenance entries, not user-selectable managed models. WP 11.6 Consumer Onboarding: WP 11.6.1 complete - reviewed (`4020e3f`, `5212545`, `44e3bf6`, `4c9cf73`); WP 11.6.2a complete - reviewed (`9c2c3bc`); WP 11.6.2b complete - reviewed (`a292ccf`); WP 11.6.3 (`11.6.3a` `d11f62c` + `11.6.3b`) onboarding wizard UI, gate wiring, e2e acceptance (`tests/e2e/onboarding.spec.ts` 6/6), and `680x520`/zoom checks implemented - awaiting technical lead review (all WP 11.6 on `wp-11-6-onboarding`, unmerged to `main`; residual limits documented: no fsync/crash-durability claim, R2.1 cross-restart classification limitation after a failed initial write, 150% scale checked via Chromium `setZoomFactor(1.5)` rather than OS-level DPI, no live-provider/physical-microphone/packaged/full native Electron acceptance); WP 11.7-11.12 not started/awaiting authorization.**
**Access & verification date:** December 11–12, 2026.
**Related documents:** [Phase 11 Roadmap](phase11.md), [Architecture](architecture.md), [Dependencies](dependencies.md), [Threat Model](threat-model.md), [Evaluation](evaluation.md).

Pinned machine-readable provenance for everything below lives in [`scripts/local-speech-manifest.mjs`](../scripts/local-speech-manifest.mjs); `node scripts/setup-local-speech-runtime.mjs --verify` re-checks all 34 artifacts.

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
| GGUF Q8_0 Size | **527,797,280 B (503.4 MiB)**, SHA-256 `2afb16bc…8bcd89` | `handy-computer/cohere-transcribe-2.0-nano-gguf@e964315c…` — **Verified, downloaded and hashed** |
| GGUF Q5_K_M Size | **385,788,960 B (367.9 MiB)**, SHA-256 `b4777c48…c286f` | same repository — **Verified, downloaded and hashed** |
| GGUF Q4_K_M Size | **334,728,224 B (319.2 MiB)**, SHA-256 `96685bb5…bcf81` | same repository — **Verified, downloaded and hashed** |
| RAM / VRAM Requirement | **Measured** peak working set for the whole worker process: Q8_0 582 MB (CPU) / 295 MB (Vulkan-resident); Q5_K_M 448 MB / 163 MB; Q4_K_M 400 MB / 163 MB. Vulkan keeps the weights in device memory and drops host RSS. | 117-clip matrix, `scripts/evaluate-local-speech.mjs` — **Measured** |
| Model conversion revision | GGUF metadata names conversion commit `f99c59783033a47d6258fc658ed64b6e5be9c2de`; the model repo HEAD at audit time was `bb5db01cc62986c11ea68c7e141ca95a262cc35b`. Both are pinned in the manifest; the discrepancy is recorded rather than papered over. | HF `paths-info` / GGUF header — **Verified discrepancy** |
| API Key / Recurring Fees | None for local inference ($0) | Apache 2.0 local weights — **Verified** |

### 1.2 Critical Discrepancies & Implications for Latham

1. **Custom Vocabulary Gap (`speechVocabulary`):** Unlike `whisper.cpp` (`--prompt`) and `GeminiLiveSpeech` (`customVocabulary`), **Cohere Transcribe 2 Nano does not support prompt or vocabulary biasing**. Latham's Settings UI and `ProviderSettings` validation MUST surface `"Vocabulary hints are not supported by Cohere Transcribe 2 Nano"` rather than silently ignoring user input.
2. **Language Map Expansion:** Latham's current `speechLanguages` (`en, es, fr, de, it, pt, ko, ja, zh, auto`) lacks 5 of Cohere's 14 languages: Arabic (`ar`), Greek (`el`), Dutch (`nl`), Polish (`pl`), and Vietnamese (`vi`). Expanding `speechLanguages` requires updating `packages/contracts/src/setup.ts` and ensuring `SpeechDetector.cs` preview degrades gracefully when a Windows `System.Speech` recognizer for one of those languages is absent.
3. **Short-Utterance Language Rule:** Most Latham voice commands are 1–3 seconds (`"Open Notepad"`, `"Scroll down"`). Because Cohere recommends explicit language selection for audio under 4 seconds, Latham should default to the user's configured language (`en` by default) rather than `auto` unless the user explicitly chooses multilingual auto-detection.
4. **Command vs. Dictation Modes:** Use **Verbatim** mode for command execution (predictable literal phrasing for deterministic command parsers) and offer **Clean** mode as an opt-in setting for field-bound dictation.
5. **Measured Latency (Resolved):** On the benchmark machine (Ryzen 7 5800X, 32 GB, RTX 5060) Q5_K_M finishes a warm short command in **25 ms p50 / 40 ms p95 on Vulkan** and **119 ms p50 / 213 ms p95 on CPU**, against whisper.cpp `base.en` at 784 ms p50 / 945 ms p95. The p95 < 500 ms target is met on both paths with a wide margin; cold model load is 0.44 s (CPU) / 0.77 s (Vulkan). See [Evaluation §Phase 11.2](evaluation.md#phase-112--speech-benchmark-evidence).
6. **Silence Is Out of Distribution:** Digital silence and noise-only probes produce plausible sentences (`"I'm not sure."`, `"And then we have the, the, the, the, the"`) in 3 of 5 probes. Any production wiring MUST gate on measured energy (the harness shows a 0.002 RMS floor suppresses all silence hallucinations without touching quiet speech) or a real VAD before inference. This is a correctness requirement, not a tuning preference.
7. **Homophones & Proper Nouns:** Command intent accuracy reaches exactly the 95.0% target, and the remaining misses are homophones (`write` → `"Right subject, quarterly plan."`) and proper nouns (`Latham` → `"Later."`, `Canmore` → `"Ken Moore"`). Vocabulary biasing cannot fix these — there is no prompt/word-list API — so the deterministic command grammar must tolerate known homophones instead.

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
| **Binary Size (CPU)** | **Measured 56,750,723 B (54.1 MiB) installed with Vulkan** (13 DLLs + `koffi.node`); CPU-only dispatch drops `ggml-vulkan.dll` (43,355,648 B) to ~14 MB; Koffi addon adds 1,357,312 B. The earlier ~2–8 MB estimate was wrong. | ~5–15 MB standalone CLI/server | ~3.8 MB (`whisper-cli.exe` CPU ZIP) | Multi-GB (Python + PyTorch) |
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

### 2.4 Verified Runtime Artifacts and Install Path

The prototype was built against the official npm distribution rather than a hand-compiled tree:

| Component | Pinned version | License | Size / integrity |
|---|---|---|---|
| `transcribe-cpp` (ESM + Koffi binding) | `0.6.0` | MIT | npm integrity `sha512-tWm0W3i+…` |
| `@transcribe-cpp/win32-x64-cpu-vulkan` (native payload) | `0.6.0` | MIT | npm integrity `sha512-G9em/adZ…` |
| `koffi` FFI runtime | `3.5.0` | MIT | npm integrity `sha512-1csUJlk/…` |
| `transcribe.cpp` release tarball | tag `v0.6.0`, commit `fcdf11ce393741db1bf7a84c9d3b6d74c6684866` | MIT | `transcribe-native-0.6.0-windows-x86_64-cpu-vulkan.tar.gz`, 18,044,508 B, SHA-256 `d3060422…ab453f` |
| CrispASR (documented backup, not installed) | latest `v0.8.59` | MIT | — |

Runtime contract as actually used: `TranscribeModel.load(path, { device | backend: "auto" })`, `model.createSession({ nThreads })`, `session.run(Float32Array, { language, timestamps: "none", transcriptStyle, signal })`. The binding reports `supportsVocabulary: false`, `maxAudioMs: 0` (host-enforced bound required), 14 languages, and `maxTimestampKind: "word"`.

**Clean-machine prerequisite:** the prebuilt DLLs link the Microsoft Visual C++ 2015–2022 x64 runtime (`vcruntime140.dll` ≥ 14.40 and `msvcp140.dll`). The installer must check for it and either bundle the redistributable or fail with actionable guidance; this is not optional on a fresh Windows image.

**Setup and verification:** `node scripts/setup-local-speech-runtime.mjs` installs the pinned packages and models under `.test-artifacts/local-ai/` (gitignored) and writes `.test-artifacts/phase11-runtime-provenance.json`; adding `--verify` re-hashes all 34 artifacts without downloading. Packaged WP 11.5 production layouts resolve the bundled runtime, worker entrypoints, and FFI addon only under `resources/native/speech/`, and never fall back to `.test-artifacts/` or developer `node_modules`; downloaded Q5_K_M weights live under the `%LOCALAPPDATA%\Latham\` layout in section 4.2. Development/test mode retains explicit `.test-artifacts/local-ai/asr` resolution.

### 2.3 Persistent ASR Sidecar Lifecycle

```text
[Unloaded] --(first utterance or prewarm)--> [Loading Model] --(ok)--> [Warm Idle (in RAM)]
    ^                                              |                        |
    |                                        (Stop/fail)          (utterance PCM16->f32)
    |                                              v                        v
    +<--(Idle timeout: 5m default / Unload)--- [Unloaded] <---(Stop/kill)-- [Inferring]
```

- **IPC transport:** Length-prefixed binary/JSON frames or Node IPC between Electron `main` and the ASR worker. Audio passes as bounded in-memory `Int16Array` -> `Float32Array` (`16 kHz`, mono, `<= 30 s` / `960,000` bytes PCM16). **Zero temporary WAV or transcript files.** The prototype uses newline-delimited JSON with a 540,544-byte frame ceiling derived from the 30 s PCM bound, so a valid maximum-length utterance is never mistaken for a framing fault.
- **Generation fencing:** Every transcription request carries `turnId`. If the user presses `Ctrl+Alt+.` or closes capture during inference:
  1. Main increments the generation, rejects the pending promise synchronously, and sends `cancel` to the worker. A late result is then discarded by turn id and can never resolve a cancelled turn.
  2. If the worker does not acknowledge cancellation within `250 ms`, main terminates the process (`TerminateProcess`) and marks it unloaded, restarting lazily on the next command.
  3. **Measured behaviour:** on CPU the cooperative abort lands inside the fence (50/50 cancelled turns rejected, zero resolutions, no stale text); mid-inference cancellation on Vulkan can miss the fence because native compute is not interruptible, so the hard-kill path is the reliable stop there. Cancelling during model load terminates the loader rather than leaving a half-loaded model resident.
- **Idle memory unload:** Configurable in Advanced Settings (`Immediate`, `2 min`, `5 min` [default], `15 min`, `Never`). Measured: a 1.5 s window unloads within ~1.5 s and a 60 s window at 60.2 s, both reclaiming the process (Q5_K_M warm worker ≈120 MB; the benchmark's 448 MB peak includes load-time pages). The next command reloads in 0.48–0.76 s.
- **Two unload modes (both measured):** `terminate: true` returns every byte to the OS; `terminate: false` disposes the model inside the same process (RSS 120 → 116 MB) and reloads faster than a respawn. The production default is a policy decision for WP 11.4, not a prototype assumption. WP 11.5 model mutation uses `terminate: true` with confirmed process exit; idle unload remains `terminate: false`.
- **No mic authority:** The ASR worker has zero microphone access, zero network access, and zero OS/UIA execution authority. The manager is a plain Node child process, not an Electron `utilityProcess`, so the experimental runtime never loads into the Electron main process.

---

## 3. Hardware Compatibility Matrix

Measured on the WP 11.2 benchmark machine (Ryzen 7 5800X, 8C/16T, 32 GB, RTX 5060, Windows 11 26300). Rows marked **measured** reflect that machine; the remaining targets still need clean-machine confirmation in WP 11.10.

| Dimension | Baseline Target (CPU-only) | Recommended Target | Unsupported / Fallback Path |
|---|---|---|---|
| **OS** | Windows 10 (22H2+) / Windows 11 x64 | Windows 11 x64 | macOS / Linux / Windows 7/8 unsupported; Windows ARM64 deferred until native DLL/Koffi validation |
| **CPU ISA** | x64 with AVX2 (standard 2015+ Intel/AMD) | 6+ logical cores, AVX2 | Non-AVX2 CPUs (SSE2-only) require baseline build or automatic offer of lightweight Whisper / Cloud. The runtime ships per-microarchitecture `ggml-cpu-*.dll` variants down to `sse42`, but only the AVX2-class paths were benchmarked. |
| **System RAM** | 8 GB (Q5_K_M peak 448 MB worker RSS; no concurrent local LLM) | 16 GB+ (allows concurrent local reasoning in Phase 12) | < 8 GB RAM: warn and recommend `Whisper tiny.en/base.en` or Cloud |
| **Free Disk Space** | 2 GB free (Standard install + Q5_K_M 386 MB + runtime 57 MB + atomic staging) | 4 GB+ free | Blocked cleanly with actionable disk-space error before download |
| **GPU (Optional)** | None required (CPU baseline, measured 213 ms p95 warm) | Vulkan 1.2+ — measured 40 ms p95 warm with Q5_K_M on RTX 5060 | GPU stays off by default until WP 11.2/11.3 driver coverage is wider; auto-fallback to the CPU path on GPU init failure |
| **Native runtime prerequisite** | Microsoft Visual C++ 2015–2022 x64 runtime (`vcruntime140.dll` ≥ 14.40) | same, bundled or preflighted | Missing redistributable must block with guidance, never crash on load |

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
│   └── cohere-transcribe-2-nano\
│       └── cohere-transcribe-2.0-nano-Q5_K_M.gguf   # only managed model; Q4_K_M/Q8_0 are benchmark-only
├── downloads\                        # `.part` files + `.part.json` identity metadata + `install.lock`
├── manifests\                        # Reserved metadata directory (embedded manifest is authoritative)
└── cache\                            # Verified-file identity cache (`model-verification.json`; no audio/text)

<AppInstallDir>\resources\            # Read-only packaged resources
├── native\speech\worker\             # worker.mjs + manager.mjs (bundled entrypoints)
├── native\speech\runtime\node_modules\  # transcribe-cpp, win32-x64-cpu-vulkan DLLs, koffi + koffi.node
└── bundled-models\cohere-transcribe-2-nano\  # Offline Edition bundled Q5_K_M GGUF + notices (read-only)
```

*(Note: When `LATHAM_TEST_DATA_DIR` is active in `--latham-test`, `ModelManager` redirects `%LOCALAPPDATA%\Latham\` inside the isolated test directory so tests never pollute real user storage. It never falls back to Roaming `%APPDATA%`; unavailable storage reports `model_storage_unavailable`.)*

### 4.3 Trusted Versioned Component Manifest

**Security rule:** Never trust a SHA-256 checksum fetched from the same unauthenticated URL/mirror as the model weights. The component manifest is **embedded in the application at build time** and is never fetched, overridden, or edited at runtime. `scripts/generate-model-manifest.mjs` deterministically generates `packages/contracts/src/model-manifest.generated.ts` from the single source of truth `scripts/local-speech-manifest.mjs`; `--check` detects drift. `packages/contracts/src/models.ts` validates and deeply freezes the manifest at load, rejecting wrong OS/arch, pinned-source drift, non-Q5_K_M quantization, invalid/duplicate IDs or paths, unsafe relative paths (traversal, absolute/drive/UNC, ADS, control characters, Windows reserved names, trailing dots/spaces), invalid sizes (must be positive safe integers) or hashes (32-byte lowercase hex), and version/integrity mismatches. Future installer/application signing authenticates the bundle; no separate Ed25519 manifest-signature format is implemented.

The generated manifest also pins the `runtime` (npm SRI entries for `transcribe-cpp@0.6.0`, `@transcribe-cpp/win32-x64-cpu-vulkan@0.6.0`, `koffi@3.5.0`; 14 per-file runtime entries including `contract.json` and all DLLs; FFI `koffi.node`, 1,357,312 bytes, SHA-256 `b38e460328c9aa72a59efab312cde5cc39c16fa012b62f2e52376050d52a3ff1`, owned by `@koromix/koffi-win32-x64`) and one managed `asr-model` component, `cohere-transcribe-2-nano-q5_k_m`. Component entries additionally include `revision`, `sourceRepository`, `sourceFilename`, `convertedFrom`, `requiredRuntimeVersion` matching the manifest runtime, and `bundledRelativePath`. Only `Q5_K_M` is valid and managed; Q4_K_M and Q8_0 remain benchmark provenance entries, not user-selectable models.

```json
{
  "manifestVersion": 1,
  "components": [
    {
      "id": "cohere-transcribe-2-nano-q5_k_m",
      "type": "asr-model",
      "engine": "cohere_v2",
      "quantization": "Q5_K_M",
      "version": "2.0.0-q5_k_m-rev1",
      "os": "win32",
      "arch": "x64",
      "minRamMb": 4096,
      "requiresAvx2": true,
      "revision": "e964315c3683c5c767418452ccce0819f455ac11",
      "sourceRepository": "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf",
      "sourceFilename": "cohere-transcribe-2.0-nano-Q5_K_M.gguf",
      "sources": [
        "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q5_K_M.gguf"
      ],
      "expectedBytes": 385788960,
      "sha256": "b4777c482d026ef4f9b9df26692e41abf0a214cf4324ebbee86756e97c16286f",
      "license": "Apache-2.0",
      "convertedFrom": "CohereLabs/cohere-transcribe-2.0-nano@f99c59783033a47d6258fc658ed64b6e5be9c2de",
      "requiredRuntimeVersion": "transcribe-cpp-0.6.0",
      "installRelativePath": "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf",
      "bundledRelativePath": "bundled-models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf"
    }
  ]
}
```
*(Component excerpt; the real generated entry lives in `packages/contracts/src/model-manifest.generated.ts` alongside the `runtime` provenance.)* These are the real, verified values — `sha256`, `expectedBytes`, and the pinned revision match `scripts/setup-local-speech-runtime.mjs --verify` on disk. Q4_K_M (`334,728,224 B`, SHA-256 `96685bb5…`) is the benchmarked constrained-machine candidate; Q8_0 (`527,797,280 B`, SHA-256 `2afb16bc…`) shipped no measurable accuracy gain over Q5_K_M in WP 11.2. No user-facing quantization choice or automatic fallback is implemented.

### 4.4 Download, Verification & Lifecycle Guarantees

1. **Authoritative manager and guarded IPC:** `apps/desktop/src/main/model-manager.ts` implements the single `ModelManager` owned by Electron main; `apps/desktop/src/main/model-ipc.ts` exposes only `setup:model-status`, `setup:model-install`, `setup:model-cancel`, `setup:model-repair`, and `setup:model-remove` through the existing sender guard. The renderer supplies only a component ID (never URLs, hashes, paths, runtime modules, executable definitions, or manifest overrides); unknown or unsupported IDs are rejected before filesystem/network work. Responses expose `ModelStatus`/cancel results and stable error IDs only — no absolute paths, signed CDN URLs, or raw network errors. `modelStatus` is read-only and offline (no download, repair, provider change, or directory creation); `SetupState.model` carries the current status, while onboarding/Settings UI redesign is out of scope for WP 11.5. A null manager reports `model_storage_unavailable` (cancel safely returns `{ cancelled: false }`).
2. **Storage and preflight:** Heavy assets live under `%LOCALAPPDATA%\Latham\{models,downloads,manifests,cache}`. The isolated test root is used only when both `--latham-test` and `LATHAM_TEST_DATA_DIR` are present; otherwise storage requires an absolute `LOCALAPPDATA` and rejects when `APPDATA` resolves to the same path. There is no silent Roaming fallback; unavailable/invalid storage reports `failed` with `model_storage_unavailable`. Platform/arch must be Windows x64. Mutations verify runtime files/integrity/version compatibility and worker entrypoints, check canonical containment without string-prefix matching, and reject symlinks/junctions/reparse points along ancestors and destinations before mutation. Disk preflight runs before any network request on the destination volume and requires `ceil(remainingBytes * 1.5)` free space using validated partial progress; shortfall reports `model_disk_space_insufficient` transiently and never marks hardware/disk permanently unsupported. RAM/AVX2 remain advisory unless verified as hard requirements.
3. **Pinned source and manual redirect validation:** Only the exact manifest URL (`https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/<40-hex-rev>/<file>.gguf`, HTTPS, no credentials/query/fragment/unexpected port) is requested. Redirects are handled manually (maximum 5) with exact CDN allowlist `cdn-lfs.huggingface.co` and `us.aws.cdn.hf.co`; loop detection, malformed locations, non-HTTPS targets, credentials, and unexpected ports are rejected before following. There are no GitHub release model assets, mirrors, or automatic fallback; signed/query-bearing CDN URLs are never logged or returned.
4. **Resumable bounded download:** The client streams to `downloads/<componentId>.part` with `.part.json` binding component ID, revision, `expectedBytes`, and `sha256`. Resume sends HTTP `Range: bytes=<offset>-` with `Accept-Encoding: identity`; `206 Content-Range` start/total/end, declared length, and encoding are validated, a `200` restarts from zero, and `416`/inconsistent ranges are handled safely (restart once where appropriate). Streamed byte ceilings are enforced independently of `Content-Length` so oversized responses cannot pass. Bounded timeouts and classified retries apply; response bodies are cancelled and handles closed on abort. Explicit cancel, quit, or recoverable interruption preserves valid partial + metadata; invalid/oversized or metadata-mismatched partials are deleted.
5. **Verification and atomic commit:** Streaming SHA-256 (bounded 1 MiB chunks) and exact final byte size are checked against the embedded manifest using constant-time digest comparison. Checksum/size mismatches delete the partial and never install; corrupt/oversized partials are removed. The verified file is reopened, identity-checked (size/mtime/ctime), `sync()`ed, closed, rechecked, and committed by same-volume atomic `rename` into `%LOCALAPPDATA%\Latham\models\...`; failures delete the partial rather than publishing unverified data. A verified installed model is never overwritten by an unverified file. Single-file `.gguf` only: no archive extraction surface exists.
6. **Cancellation fencing:** Active work uses `AbortController`, an operation generation, and active-operation ownership. A final fence immediately before the atomic rename rejects stale superseded work. Cancel before commit rejects `model_cancelled` and preserves a valid complete/partial download for later resume; cancel after the commit point reports actual committed state (recomputing actual installed/missing state on fallback failures). Late completions cannot publish installed state or overwrite newer state. Quit cancels and waits, aborts in-flight requests, closes handles, preserves valid partials, releases ownership, and prevents late installation.
7. **Single-flight lock:** Concurrent mutations share the single in-process slot or reject with `model_busy`; different attempts cannot run conflicting mutations. `downloads/install.lock` is created with atomic exclusive `wx` as a fixed 1024-byte padded JSON record containing owner token, PID/process start time, component/kind, and heartbeat. Release is owner-only. Live locks are respected; malformed, oversized, symlink, or non-file locks are rejected/handled conservatively. Stale recovery requires full stale age, checks PID-reuse/start-time evidence, quarantines and re-verifies before deletion, and cleanup cannot delete another operation's lock.
8. **Worker coordination, confirmed exit and runtime resolution:** `beforeMutation` invalidates pending speech activation, stops executors without racing speech cancellation, and calls `releaseSpeechWorkerForMutation`. Routine mutation is a lifecycle boundary: the wrapper bumps its lifecycle generation and fences pending model-path resolution, manager initialization and warm-up; always calls `cancel("model_mutation")`, then `unload({ terminate: true })` on an existing manager (never creating one merely to unload), then `waitForExit()`, and requires `exited === true` with `loaded === false`. Missing/false exit confirmation, missing `waitForExit`, or a rejected cancel fails closed with `model_worker_unconfirmed` before any filesystem mutation. A manager absent while initialization is still outstanding is not quiescence: stale managers are disposed and exit-confirmed before mutation proceeds. Wrapper `waitForExit()` retains each stale manager as a persistent pending-exit record, re-probes every record on every mutation attempt, and removes it only after a positive `exited === true`; false, rejected, missing-`waitForExit`, or failed-disposal records keep failing closed with `model_worker_unconfirmed` across repeated remove/repair attempts, and a newer manager cannot conceal an older unresolved record. The real manager keeps every hard-killed child in `#pendingExitChecks` keyed by its `ChildProcess` identity until that exact child positively exits; `#spawn()`, later kills, repeated unloads, child-null transitions, and recovery after cancellation never discard an earlier unresolved record, and `waitForExit()` stays false while any record is unconfirmed or a current child remains. The per-record wait is bounded (5 s default), and permanently unconfirmable exits remain blocked with `model_worker_unconfirmed` (no timeout bypass, automatic clearing, or unbounded retry). Restarting Latham resets in-memory unresolved-exit tracking but does not prove an unconfirmed child process terminated; restart is not guaranteed safe recovery if a worker remains alive. `unload({ terminate: true })` still clears loaded paths/generation/warm token even without a child. Idle cooperative unload (`terminate: false`) still keeps the resident process for a later warm; terminal `shutdown()` remains terminal and is reserved for application quit, never routine model mutation. `resolveSpeechPaths()` runs at each speech-session boundary, rejects while a mutation is active (`model_busy`), and resolves only verified installed/bundled/dev paths plus pinned runtime paths, so a pending activation cannot revive a removed model and install→transcribe→remove→reinstall→transcribe works without restarting Latham. Packaged production uses only read-only `resources/native/speech/` resources and never `.test-artifacts` or developer `node_modules`; development/tests retain explicit `.test-artifacts/local-ai/asr` resolution.
9. **Repair and removal semantics:** Repair verifies/reuses valid state and can resume a verified partial or re-download after corruption; corrupt installed files are replaced only by a verified file. Corrupt bundled models report an actionable local error (`model_bundled_corrupt`) without auto-download, fallback, or provider switching; bundled/missing removal rejects with `model_bundled_not_removable`/`model_missing` and never deletes bundled resources. Removing a downloaded model deletes only its installed file and associated partial/metadata while preserving selected speech provider, language, vocabulary, API credentials/DPAPI data, app blocks, and unrelated files; availability changes only. Post-commit local failures recompute actual state before rejecting.
10. **Startup readiness and status semantics:** `StartupGate` in `apps/desktop/src/main/startup-gate.ts` separates controller construction from readiness. `setupState()` throws `controllers_not_ready` before every controller it reads exists; `setupSend()` drops callbacks safely until the gate is marked ready and never touches uninitialized controllers. Electron main constructs all controllers, marks the gate ready, awaits `ModelManager.initialize()` (including safe status callbacks), saves the initialize result as `initialModelStatus`, emits the final state explicitly, and only then starts the remaining startup work. `setupModelStatus()` combines the live manager status with the initialize result so missing, verified/installed, corrupt and unavailable-storage outcomes reach `SetupState.model`. `ModelState` covers `missing`, `verifying`, `installed`, `bundled`, `downloading`, `corrupt`, `failed`, `removing`, and `unsupported`; `ModelStatus` includes ID, state, expected bytes, optional source/progress, and stable error code (including `model_checksum_mismatch`, `model_size_mismatch`, `model_corrupt`, runtime, worker, disk, network, busy, cancelled, and IO classes). Status is read-only/offline and never reports unverified models ready. A verified-file identity cache (`cache/model-verification.json`, keyed by source/component/normalized path with size/mtime/ctime/SHA-256) avoids rehashing unchanged files, invalidates on file/identity/containment changes, rejects symlinked/out-of-root/invalid cache files, and writes via unique `wx` temp + sync/close + rename (latching off on failure). Status does not create storage/cache directories; when the cache directory already exists, a status read may refresh cached identities. Unsafe containment is reported conservatively as `corrupt`/`model_corrupt` or `failed`/`model_io_error`. Same-user-process limits: lock/cache/rename containment is best-effort against a hostile process running concurrently as the same Windows user; OS-level isolation between same-user processes is out of scope (see [Threat Model](threat-model.md)). No automatic downloads, cloud fallback, or provider rewrites occur.

---

## 5. Zero-Cost Model Distribution Strategy

| Aspect | Current policy: Hugging Face Hub (Pinned Revision) | Analysis |
|---|---|---|
| **Primary source** | `handy-computer/cohere-transcribe-2.0-nano-gguf` at pinned commit `e964315c3683c5c767418452ccce0819f455ac11`, file `cohere-transcribe-2.0-nano-Q5_K_M.gguf` via `/resolve/<revision>/<file>` | Single managed Q5_K_M model (~386 MB); GitHub release model assets, mirrors, arbitrary repositories, mutable refs, and automatic fallback are rejected |
| **Cost** | $0 (public Hub repository) | Meets $0 infrastructure constraint |
| **Revision pinning** | Immutable 40-char Git commit URL enforced by manifest validation | Never use mutable `/resolve/main/` URLs |
| **Redirect handling** | Manual, validated redirects to `cdn-lfs.huggingface.co` / `us.aws.cdn.hf.co` only (max 5, loop detection) | Host/credentials/port/scheme/location violations are rejected before following |
| **HTTP Range / Resume** | Supported (`Range` requests, `Accept-Encoding: identity`) | Single-stream resume; 200 restarts from zero; 416/inconsistent ranges handled safely |
| **Rate limits & risks** | Anonymous IP limit (~3,000 `/resolve/` reqs / 5 min / IP); shared NAT/corporate IPs can hit HTTP 429 | Single-stream download with bounded retries/backoff; no mirror or automatic fallback. 429/resource limits remain a residual risk. |
| **Provenance trust** | Manifest pins repository, revision, filename, exact byte size, and SHA-256; conversion provenance recorded (`CohereLabs/cohere-transcribe-2.0-nano@f99c5978…`) | Reproduce GGUF conversion from official safetensors, verify WER parity, and pin exact size + SHA-256; manifest is generated deterministically and embedded at build time |
