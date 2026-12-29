# Dependency provenance

[Graphify](https://github.com/Graphify-Labs/graphify) (`graphifyy` 0.9.132,
existing user-level uv tool) provides optional local AST navigation for coding
agents. Its Codex skill and ignored graph stay outside application packages.

Direct npm dependencies, resolved in package-lock.json. Versions and license
labels below were read from the installed package manifests.

| Dependency | Version | Purpose | Declared license | Source |
|---|---|---|---|---|
| @playwright/test | 1.64.1 | Development/build/test | Apache-2.0 | https://registry.npmjs.org/@playwright/test/1.64.1 |
| @types/node | 26.6.6 | Development/build/test | MIT | https://registry.npmjs.org/@types/node/26.6.6 |
| @types/react | 19.3.0 | Development/build/test | MIT | https://registry.npmjs.org/@types/react/19.3.0 |
| @types/react-dom | 19.3.0 | Development/build/test | MIT | https://registry.npmjs.org/@types/react-dom/19.3.0 |
| electron | 45.2.0 | Development/build/test | MIT | https://registry.npmjs.org/electron/45.2.0 |
| electron-builder | 26.18.0 | Development/build/packaging (NSIS) | MIT | https://registry.npmjs.org/electron-builder/26.18.0 |
| esbuild | 0.28.2 | Development/build/test | MIT | https://registry.npmjs.org/esbuild/0.28.2 |
| typescript | 7.0.2 | Development/build/test | Apache-2.0 | https://registry.npmjs.org/typescript/7.0.2 |
| vitest | 5.0.5 | Development/build/test | MIT | https://registry.npmjs.org/vitest/5.0.5 |
| react | 19.3.1 | Desktop renderer | MIT | https://registry.npmjs.org/react/19.3.1 |
| react-dom | 19.3.1 | Desktop renderer | MIT | https://registry.npmjs.org/react-dom/19.3.1 |

The ordinary SDK/library dependencies above are distinct from reference-app code.
No reference application, reference prompts or reference assets are imported.
Model weights are external local setup, not tracked repository files. The pinned
Electron development binary is downloaded through its
official package installer; generated app bundles and node_modules are ignored.

Latham's own distribution license and contribution terms remain a separate
review point in decisions.md. Before distributing installers or additional
models/assets, review their actual license/notices and distribution obligations;
this list records provenance and is not a legal compliance determination.

## Phase 1 external components

| Component | Tested version | Declared terms | Delivery |
|---|---|---|---|
| whisper.cpp Windows CPU | v1.8.2 | MIT | Explicit official runtime download |
| Whisper tiny.en GGML weights | Model SHA-256 in phase1.md | MIT model card | Explicit model download, 77.7 MB |
| Whisper base.en GGML weights | SHA-256 in phase2.md | MIT model card | Phase 2 recommended English model; explicit download, about 142 MiB |
| Ollama Windows | v0.40.13 | MIT | Explicit portable runtime/installation |
| Qwen2.5 1.5B Q4_K_M | `qwen2.5:1.5b` | Apache-2.0 | Explicit Ollama pull, about 986 MB |
| Google Gemini | `gemini-3.1-flash-lite` | Google API/account terms | User-key hosted service, not bundled weights |
| .NET Framework | Windows-provided compiler/runtime, tested 4.8 | Microsoft Windows/runtime terms | No runtime copied into the repository |
| Playwright Chromium | Bundled test browser revision 1248 | Chromium and bundled component notices | Development acceptance only |

Download sources, exact speech hashes, destinations and tested setup are in
[phase1.md](phase1.md). The optional runtime/model files live in ignored test
artifacts during evaluation and are not committed. The C# relay, desktop
supervisor/MTA worker, native fixture and extension are Latham's own code. Phase
3 uses the existing Windows .NET Framework 4.8 UIAutomationClient/Types and
WindowsBase assemblies; no new runtime/dependency download is required. The
WinForms fixture is excluded from portable packages. No reference repository
was forked or copied.

Phase 4 adds no package or model download. Its own `SpeechDetector.cs` uses the
Windows Framework 4.8 `System.Speech` assembly and an installed en-US desktop
recognizer (`MS-1033-80-DESK` on the test machine). Windows components remain
subject to Windows terms; they are not copied into the repository/package.
The compiled Latham helper is bundled; missing installed recognizers fail closed.

Phase 5 adds an independently authored `ImageOcr.cs` helper using Windows-provided
WinRT `Windows.Media.Ocr` and imaging components, with Framework 4.8 compilation.
The build references installed System32 WinMetadata and Framework GAC facade
assemblies; no Windows SDK/runtime is downloaded or redistributed. The en-US OCR
language was available on the tested machine. Missing OCR components fail closed.
No npm package or local vision model is added. Optional visual inference uses the
existing Gemini service or an explicitly installed, local Ollama vision model;
model installation, provenance and terms remain the user's explicit setup step.

Phase 6 adds no library, model, reference-app code or runtime download. The
catalog, semantic/frame handling and compatibility tools are independently
authored Latham code. Website routes/markup were checked against public primary
pages; reference links and restrictions are in [coverage setup](phase6.md).
The installed Microsoft Edge 156.0.4314.50 is used only for an isolated adapter
experiment and is not bundled. Chrome remains the supported browser.

Phase 7 adds no package, model or third-party runtime. Its goal compiler,
workflow controller/lease, UI, tests and shortcut store are independently
authored. Shortcut encryption reuses Electron's existing Windows DPAPI-backed
safeStorage; no credential or model is required by the deterministic planner.

Phase 8 adds independently authored service/account/release code and no npm or
model dependency. The separately installed Node.js runtime (tested 22.13.0)
provides experimental `node:sqlite`, crypto and HTTP; Node and its bundled SQLite
retain their upstream notices/terms. The service is built outside the desktop
distribution, never bundles provider secrets and reuses the existing fixed
Gemini adapter. No hosted identity/payment SDK, paid service subscription or
reference-app assets are added. [Phase 8](phase8.md) records primary-source
references and the outstanding commercial/provider/licensing review gates.

Phase 9 adds no npm dependency, model, reference-app implementation or runtime
download. The Windows relay uses the existing .NET runtime plus Windows Toolhelp
process metadata to separate browser ancestry; it does not launch shell commands.
Window recovery uses Electron's existing screen APIs. Evaluation storage and
reports use Node/TypeScript and the existing Playwright runner. The installed
Edge and isolated Chrome test runtime are measured separately; neither supplies
cross-platform native support. Primary API references and open acceptance gates
are recorded in [Phase 9](phase9.md).

The cursor companion adds no dependency, model or runtime download. Its glyph,
animation, window, preload and capture integration are independently authored.
Clicky and Capri were read as interaction references; no reference implementation
or assets are included. [Companion controls and references](companion.md) records
the inspiration and Electron APIs used.

Mouse push-to-talk uses independently authored C# Win32 hooks and a bounded
TypeScript gesture controller. It reuses the existing .NET Framework compiler
and Windows Forms message loop, without a new npm package, driver or reference-app
code. Only fixed gesture/health states leave the helper. Microsoft API
references and acceptance limits are recorded in [companion controls](companion.md).

Phase 10 adds no npm package, model download or reference implementation. Its
independently authored ComputerAgent uses existing Windows/.NET Framework UI
Automation, System.Drawing, Win32 PrintWindow/DPI/input APIs and disposable-process
termination. Gemini structured output/image input uses the existing supplied-key
model; Ollama uses explicit loopback endpoints. jev-use informs the conceptual
accessibility observe/act/check loop; no source, prompts or assets were copied.
Provider/API references and unresolved hardware/local-model acceptance are in
[universal desktop](universal-desktop.md). The English approval grammar reuses
the installed System.Speech recognizer and synthetic Windows voices only for tests.

Local/managed live captions reuse Windows System.Speech in a separate, independently authored
dictation role and the existing bounded PCM bridge. No package, model, reference
source or runtime download is added. Its provisional hypotheses are display-only;
Whisper/managed final routing is unchanged. Per-instance
acoustic adaptation is disabled without changing persistent Windows settings.
API references, language availability and evidence are in
[companion controls](companion.md#live-words).

Gemini key mode now uses Google's `gemini-3.5-transcribe-live` hosted model and
the runtime's built-in WebSocket implementation, with an independently authored
bounded protocol adapter. No SDK/package/model download or reference-app source
was added. [Official protocol](https://ai.google.dev/gemini-api/docs/live-api/live-transcribe)
and [pricing](https://ai.google.dev/gemini-api/docs/pricing) were checked November
2, 2026; a free-tier key passed synthetic streamed speech checks. This does not
guarantee future availability, free access or physical-microphone accuracy.

---

## Phase 11 Local Speech Runtime & Bundled Packaging Provenance

WP 11.1–11.2 installed and exercised the runtime on **2026-12-12** into gitignored `.test-artifacts/local-ai/` via `scripts/setup-local-speech-runtime.mjs` (not workspace dependencies in `package.json` or `package-lock.json`; no model weights, runtime binaries, or benchmark media are committed). Starting in WP 11.5 and packaged in WP 11.8–11.9 (`scripts/package-installer.mjs`, `scripts/package-preview.mjs`), `transcribe-cpp@0.6.0`, `@transcribe-cpp/win32-x64-cpu-vulkan@0.6.0`, `koffi@3.5.0`, and `@koromix/koffi-win32-x64@3.5.0` are bundled under `resources/native/speech/` in **both** the Standard and Offline Windows installers, and the pinned Cohere Transcribe 2 Nano Q5_K_M model (`cohere-transcribe-2.0-nano-Q5_K_M.gguf`, 385,788,960 bytes) is bundled under `resources/bundled-models/` in the **Offline** installer (never in Standard), with full upstream attributions and license summaries in [`THIRD-PARTY-NOTICES.txt`](../THIRD-PARTY-NOTICES.txt).

| Installed component | Pinned version / revision | License | Measured footprint | Verified SHA-256 / integrity |
|---|---|---|---|---|
| `transcribe-cpp` (ESM + Koffi binding) | `0.6.0` | MIT | binding code | `sha512-tWm0W3i+…` |
| `@transcribe-cpp/win32-x64-cpu-vulkan` | `0.6.0` | MIT | 13 DLLs, 56,750,723 B total | per-file hashes in `scripts/local-speech-manifest.mjs` |
| `koffi` | `3.5.0` | MIT | `koffi.node` 1,357,312 B | `sha512-1csUJlk/…` |
| `transcribe.cpp` release tarball | tag `v0.6.0`, commit `fcdf11ce393741db1bf7a84c9d3b6d74c6684866` | MIT | 18,044,508 B archive | `d30604227513b5b6545544940806379b5d4e2349efd47265d4db6611cdab453f` |
| Cohere Nano Q8_0 GGUF | `handy-computer/cohere-transcribe-2.0-nano-gguf@e964315c…` | Apache-2.0 | 527,797,280 B | `2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89` |
| Cohere Nano Q5_K_M GGUF | same repository | Apache-2.0 | 385,788,960 B | `b4777c482d026ef4f9b9df26692e41abf0a214cf4324ebbee86756e97c16286f` |
| Cohere Nano Q4_K_M GGUF | same repository | Apache-2.0 | 334,728,224 B | `96685bb54510d43e6cd7c729d02931a232466721cc4de3cec5d5d4f3438bcf81` |
| whisper.cpp baseline | tag `b5907` | MIT | `whisper-cli.exe` 500,736 B; `base.en` 147,964,211 B; `tiny.en` 77,704,715 B | in the manifest |
| FLEURS reference clips (14) | `CohereLabs/cohere-transcribe-2.0-nano@bb5db01c…`, `tests/audio` | CC-BY-4.0 | 14 × ~10 s WAV | SHA-256 per clip in the manifest |

Native runtime requirement discovered during install: the prebuilt DLLs link the **Microsoft Visual C++ 2015–2022 x64 runtime** (`vcruntime140.dll` ≥ 14.40). That is a packaging prerequisite (bundle or preflight), not a developer-only concern.

`scripts/setup-local-speech-runtime.mjs --verify` re-checks every artifact without network access. The worker prototype lives in `services/local-speech-worker/`; its tests are `tests/security/local-speech-worker.test.ts`.

**WP 11.5 ModelManager note (complete - reviewed, technical lead approval of `ef5f381` merged to `main` 2026-12-23).** No new package/model dependency was added to `package.json` or `package-lock.json`. `scripts/generate-model-manifest.mjs` embeds the pinned provenance above into `packages/contracts/src/model-manifest.generated.ts`; `ModelManager` downloads only the pinned Q5_K_M `.gguf` (exact `expectedBytes` and SHA-256, pinned Hugging Face revision + validated CDN redirects), never executables, DLLs, FFI addons, or JS packages. `scripts/package-preview.mjs` copies worker entrypoints plus the installed `transcribe-cpp`, `@transcribe-cpp/win32-x64-cpu-vulkan`, `koffi`, and `@koromix/koffi-win32-x64` files under `resources/native/speech/`; the FFI `koffi.node` SHA-256 is `b38e460328c9aa72a59efab312cde5cc39c16fa012b62f2e52376050d52a3ff1` (1,357,312 bytes). Offline bundled-model packaging is opt-in (`--include-bundled-model`) and absent from the default preview. Q5_K_M is the only managed model; Q4_K_M and Q8_0 remain benchmark provenance. Packaged runtime files are verified against their pinned sizes/hashes and npm metadata at runtime; the existing `.test-artifacts/` verification remains independent of production resolution.

## Researched Candidate Dependencies (Phase 11–12 Planned — NOT YET INSTALLED)

The components below were researched against primary sources on **December 11, 2026** for planned Phase 11–12 work. Except for the pinned local runtime/model artifacts recorded above (installed only under gitignored `.test-artifacts/` and copied into the unsigned preview's `resources/native/speech/`), **none of these packages, native binaries, or model weights are workspace dependencies in `package.json` or `package-lock.json`.** Offline bundled model weights are not included in the default preview archive.

| Candidate Component | Inspected Version / Source | Declared License | Role & Distribution Obligations | Verification Required Before Adoption |
|---|---|---|---|---|
| **Cohere Transcribe 2 Nano** (`CohereLabs/cohere-transcribe-2.0-nano`) | Model card checked `2026-12-11` ([HF](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano), [Cohere Docs](https://docs.cohere.com/docs/transcribe)) | **Apache-2.0** | Primary local ASR candidate (~456M params, 14 languages, no native streaming, no custom vocabulary hints). Redistributing weights (e.g., Offline edition or GitHub Release GGUF) requires preserving Apache 2.0 license text and attribution notices. | Verify reproducible GGUF conversion from official safetensors; benchmark WER/latency on target Windows CPU; pin exact SHA-256. |
| **transcribe.cpp** (`handy-computer/transcribe.cpp`) | v0.6.0+ (`cohere_v2` backend, `bindings/typescript`) ([GitHub](https://github.com/handy-computer/transcribe.cpp)) | **MIT** (vendored `ggml`, `miniz` MIT) | Primary native ASR runtime candidate via official ESM + Koffi bindings in an isolated Latham child process. | Audit Windows x64 DLL + MSVC runtime dependencies, ASAR unpack layout, and `cohere_v2` CPU/Vulkan stability. |
| **Koffi** (FFI addon used by `transcribe.cpp` TS binding) | Transitive via `transcribe.cpp` TS binding | **MIT** | Loads native `transcribe.cpp` DLLs in Node 22+ without per-Electron ABI recompilation. | Verify prebuilt `.node` binary provenance, ASAR unpacking, and crash-isolation boundary. |
| **CrispASR** (`CrispStrobe/CrispASR`) | Checked `2026-12-11` ([GitHub](https://github.com/CrispStrobe/CrispASR)) | **MIT** | Secondary backup native C++ GGML ASR runtime (`--backend cohere`, Windows x64 AVX2 & legacy SSE2 zips). | Evaluate only if `transcribe.cpp` encounters accuracy, CPU baseline, or Vulkan stability blockers. |
| **electron-builder** | Installed `26.18.0` in `devDependencies` (WP 11.8) ([electron.build](https://www.electron.build/)) | **MIT** | Windows x64 per-user NSIS packager (`perMachine: false`, `asar: true`, `asarUnpack`) for Standard and Offline editions (`scripts/package-installer.mjs`). | Verified pinned version, LZMA builds well under 2 GB limit (130.8 MB Standard, 478.4 MB Offline), and `asarUnpack` native helper execution. |
| **llama.cpp / node-llama-cpp** (Phase 12 candidate) | Checked `2026-12-11` ([GitHub](https://github.com/ggml-org/llama.cpp)) | **MIT** | Deferred Phase 12 candidate for automatically managed local reasoning (replacing manual Ollama setup). | Benchmark small Apache-2.0/permissive instruction models for JSON schema reliability and RAM impact in Phase 12. |
| **Hugging Face `transformers`** | Checked `2026-12-11` ([GitHub](https://github.com/huggingface/transformers)) | **Apache-2.0** | Developer-only reference implementation for GGUF conversion parity checks; **excluded from consumer installations**. | Use only in offline/CI conversion & parity scripts. |

---

## Phase 11 Security & Dependency Provenance Audit Checklist (WP 11.11)

Audited **2026-12-28** across `package.json`, `scripts/local-speech-manifest.mjs`, `packages/contracts/src/model-manifest.generated.ts`, `THIRD-PARTY-NOTICES.txt`, and `tests/security/packaging-config.test.ts`:

- [x] **Direct npm dependencies:** All 9 root `devDependencies` (`@playwright/test@1.64.1`, `@types/node@26.6.6`, `@types/react@19.3.0`, `@types/react-dom@19.3.0`, `electron@45.2.0`, `electron-builder@26.18.0`, `esbuild@0.28.2`, `typescript@7.0.2`, `vitest@5.0.5`) and workspace renderer dependencies (`react@19.3.1`, `react-dom@19.3.1`) are pinned, MIT or Apache-2.0, $0 cost, and recorded above (enforced by `tests/security/packaging-config.test.ts`).
- [x] **Pinned speech runtime & model provenance:** All 34 local speech artifacts in `scripts/local-speech-manifest.mjs` pass `node scripts/setup-local-speech-runtime.mjs --verify` and embedded manifest drift check `node scripts/generate-model-manifest.mjs --check`.
- [x] **Bundled runtime & model notices:** `THIRD-PARTY-NOTICES.txt` is shipped in `resources/THIRD-PARTY-NOTICES.txt` in both Standard and Offline installers and covers Electron, React, `transcribe-cpp`, `@transcribe-cpp/win32-x64-cpu-vulkan`, `koffi`, `@koromix/koffi-win32-x64`, and Cohere Transcribe 2 Nano (Apache-2.0, pinned revision & SHA-256).
- [x] **Zero unattributed or paid dependencies:** Zero paid APIs, paid SDKs, subscriptions, or reference-app code imports; zero `.env*` or test fixtures (`Latham.NativeFixture.exe`) in packaged outputs.
- [ ] **Open owner legal/release gate:** Latham's own public source license and Windows Authenticode signing path (SignPath Foundation OSS vs. paid CA) remain pending owner decision in [decisions.md](decisions.md) and [release-operations.md](release-operations.md).

---

## Phase 12 Local Reasoning Runtime & Opt-In Model Provenance

Starting in WP 12.7 (`scripts/package-installer.mjs`), the lightweight pinned `ggml-org/llama.cpp` `b13793` Vulkan+CPU runtime (`llama-server.exe` + required DLLs + `LICENSE-LLVM-OpenMP`, verified per-file against `scripts/local-reasoning-manifest.mjs`) is **bundled under `resources/native/reasoning/` in both Standard and Offline installers** (adding ~17.0 MB compressed). **Multi-GB reasoning `.gguf` weights are NEVER bundled in either installer** — they remain opt-in user downloads managed by `ModelManager` with explicit consent and SHA-256 verification. Full attributions are shipped in [`THIRD-PARTY-NOTICES.txt`](../THIRD-PARTY-NOTICES.txt).

| Component | Pinned version / revision | Declared license | Measured footprint | Verified SHA-256 | Delivery |
|---|---|---|---|---|---|
| `ggml-org/llama.cpp` Windows x64 Vulkan+CPU runtime | tag `b13793`, commit `e7cf044795a45a80a7882f2399a462ab7135e521` | **MIT** | 24 runtime files (60.4 MB extracted; ~17.0 MB compressed delta) | per-file hashes in `scripts/local-reasoning-manifest.mjs` | **Bundled** (`resources/native/reasoning/`) |
| LLVM OpenMP runtime (`libomp.dll`, `LICENSE-LLVM-OpenMP`) | bundled with `llama.cpp` `b13793` | **Apache-2.0 WITH LLVM-exception** | 856,064 B (`libomp.dll`) | `1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40` | **Bundled** (`resources/native/reasoning/`) |
| `Qwen/Qwen2.5-1.5B-Instruct-GGUF` (`compact` tier) | rev `91cad51170dc346986eccefdc2dd33a9da36ead9` / `qwen2.5-1.5b-instruct-q4_k_m.gguf` | **Apache-2.0** | 1,117,320,736 B | `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e` | Opt-in download only (**NOT bundled**) |
| `Qwen/Qwen3-4B-GGUF` (`standard` tier) | rev `bc640142c66e1fdd12af0bd68f40445458f3869b` / `Qwen3-4B-Q4_K_M.gguf` | **Apache-2.0** | 2,497,280,256 B | `7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5` | Opt-in download only (**NOT bundled**) |

---

## Phase 13 Local Vision Opt-In Model Provenance (NOT Bundled)

Pinned in `scripts/local-vision-manifest.mjs`, emitted into `packages/contracts/src/model-manifest.generated.ts` (WP 13.3), and attributed in [`THIRD-PARTY-NOTICES.txt`](../THIRD-PARTY-NOTICES.txt). Reuses the already-bundled `llama.cpp` `b13793` runtime (`llama-server.exe` + `mtmd.dll`). **Neither vision GGUF file is committed to git or bundled in any installer** — they remain opt-in `ModelManager` downloads with explicit user consent and SHA-256 verification, keeping the Offline installer under 600 MB (`495.4 MB`).

| Component | Pinned version / revision | Declared license | Measured footprint | Verified SHA-256 | Delivery |
|---|---|---|---|---|---|
| `ggml-org/SmolVLM2-2.2B-Instruct-GGUF` (base VLM) | rev `1bc3c9f74ceafd4c8d4411cc9cf188bba3798f91` / `SmolVLM2-2.2B-Instruct-Q4_K_M.gguf` | **Apache-2.0** | 1,112,602,656 B | `0cf76814555b8665149075b74ab6b5c1d428ea1d3d01c1918c12012e8d7c9f58` | Opt-in download only (**NOT bundled**) |
| `ggml-org/SmolVLM2-2.2B-Instruct-GGUF` (`mmproj` projector) | rev `1bc3c9f74ceafd4c8d4411cc9cf188bba3798f91` / `mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf` | **Apache-2.0** | 592,523,200 B | `ae07ea1facd07dd3230c4483b63e8cda96c6944ad2481f33d531f79e892dd024` | Opt-in download only (**NOT bundled**) |

Note: `Qwen/Qwen2.5-3B-Instruct-GGUF` was explicitly evaluated and **excluded** because Hugging Face metadata declares `license:other` (Qwen Research License) rather than Apache-2.0. Per-file runtime hashes and PE-audited MSVC/Vulkan DLL dependencies are recorded in [`scripts/local-reasoning-manifest.mjs`](../scripts/local-reasoning-manifest.mjs) and tested by `tests/security/local-reasoning-manifest.test.ts`.
