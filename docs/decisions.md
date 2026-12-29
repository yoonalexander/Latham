# Decision index

The [technical design](../Latham_Design_Document.md) defines the product contracts;
the [roadmap](../roadmap.md) defines sequence.

| Topic | Current decision | Location |
|---|---|---|
| Project foundation | Independent Latham code/assets; reference repos remain conceptual | Design 1.2 |
| Engineering workflow | Supervised incremental task execution: one authorized task at a time, explicit verification, stop for review, roadmap/handoff owned per AGENTS.md | AGENTS.md |
| First scope | Chrome on Windows; desktop applications next | Design 1.1 and roadmap |
| Phase 0 execution | Bundled local fixture only, no live-site/OS adapter | architecture.md |
| UI | Electron/React command desk with tray and always-available Stop | apps/desktop |
| Permissions | Fixture consent persists; every launch stays paused | core and main/storage |
| AI access | Gemini user key; whisper.cpp base.en plus Ollama Qwen2.5 1.5B locally; optional local managed route; no silent fallback | phase8.md |
| Managed service | Owner chose local build/testing with billing disabled; operator-issued invitations, DPAPI sessions, explicit routing consent, transactional request caps and cancellation/deletion | phase8.md |
| Commercial launch | Owner decided (2026-12-29): source & binary distribution license is **Apache-2.0** (`LICENSE`); Windows Authenticode signing targets **SignPath Foundation OSS** (`$0`, keeping `signed: false` until certificate provisioned); optional hosted managed AI (**WP 15.6**) is **deferred / disabled** under `$0` budget | phase15.md and release-operations.md |
| Cancellation | Local controller fence; preserve in-flight uncertainty and require reset | core |
| Logs | Off-by-default bounded metadata, no command/page values | storage and evaluation |
| Website grants | Remembered exact optional grants for eight catalog origins intersect Latham consent; start paused | phase6.md |
| Native relay | Own C# .NET Framework stdio/duplex-pipe Chrome relay; separate desktop agent | NativeHost.cs |
| Final utterances | Push-to-talk uses reviewed explicit dispatch; opt-in hands-free automatically dispatches one final command at a time | phase4.md |
| Chrome page scope | Compiled public read-query profiles; explicit bounded same-origin frame inspection; current document/control/epoch required | phase6.md |
| New website effects | Shared search/result recipes; focus-only fields; never infer edit/submit authority from labels | phase6.md |
| Browser expansion | Explicit Windows Chrome/Edge choice; separate host/consent and browser ancestry; other browsers/platforms remain unaccepted | phase9.md |
| Display/keyboard | Work-area recovery, Stop on display changes, skip/focus/responsive controls and local Escape Stop; physical mixed-DPI/AT acceptance remains open | phase9.md |
| User evaluation | Explicit local fixed-category/count/time feedback, 50 entries, no automatic activity capture/upload; real-user study remains ongoing | phase9.md |
| Workflow planner | Deterministic reviewed single-site goals; no model requests; 8 action attempts, 20 requests, 60 seconds | phase7.md |
| Workflow authority | Expiring single-use Run IDs, exact context lease, verified steps, partial/unknown outcomes, no replay | phase7.md |
| Workflow shortcuts | Explicit save after success, DPAPI goals only, edit/review/run before update, deletion cancels, no startup execution | phase7.md |
| Consequential integrations | None enabled; separate operation/payload/recipient approval and recovery acceptance required | phase7.md |
| Dictation | Prepare Search, record under that binding, explicitly append/replace; guarded correction/undo | phase2.md |
| Unknown effects | Persist uncertainty before mutation; reconcile explicitly after failed verification/restart; never replay | browser-controller and native-bridge |
| Local speech retention | Bounded stdin/stdout; no temporary audio/transcript files | speech/providers.ts |
| Preview distribution | 0.9.0 unsigned portable Windows x64 ZIP plus unpacked MV3 extension; Chrome protocol 3; offline signed-manifest tooling, no automatic updater | phase8.md |
| Visual capture | Per-session consent and separate optional image grant; approved YouTube thumbnail assets only; no full-screen/desktop capture | phase5.md |
| Visual grounding | Local OCR/layout, opt-in installed Ollama vision or Gemini; candidate-ID sets, explicit clarification/highlight/open and fresh DOM navigation checks | phase5.md |
| Native scope | Same-user unelevated Notepad document text only; per-app approval and block override; browsers/other apps excluded | phase3.md |
| Native runtime | Framework 4.8 supervisor plus disposable non-window-owning MTA UIA worker; no new .NET SDK | DesktopAgent.cs |
| Native cancellation | Priority current-user event, worker exit acknowledgement, persisted uncertainty before dispatch and no replay | desktop-controller.ts |
| Hands-free | Explicit non-persisted sessions; 90-second idle/five-minute cap; existing app permissions only | phase4.md |
| Stop and wake | Separate Windows System.Speech en-US processes; local fixed grammars; no idle cloud audio; detector/mic failure cancels | phase4.md |
| Speech resources | Two CPU threads by default; preflight installed GGML model; configurable language and vocabulary; no resident ASR server or auto-download | phase4.md |
| Planned Handy speech upgrade | Superseded/extended by Phase 11 plan: use `transcribe.cpp` (v0.6.0+) + Koffi in a Latham-owned isolated ASR child process, targeting Cohere Transcribe 2 Nano as primary local candidate after Phase 11.2 benchmarks; retain Whisper fallback | Design 6.1.1, model-management.md, handy-upstream-review.md |
| Local-first consumer speech (Phase 11 implemented) | Default consumer experience targets local speech + deterministic commands at $0 recurring cost and zero mandatory API keys or developer runtimes | phase11.md and model-management.md |
| Independent speech & reasoning (Phase 11–12 implemented) | Decouple `speechProvider` (`cohere_nano`/`whisper_cpp`/`gemini_live`/`managed`) from `reasoningProvider` (`deterministic`/`local_managed`/`ollama`/`gemini`/`managed`) with schema v3 migration and zero silent cloud fallback | architecture.md |
| Cohere Nano adoption criteria (Phase 11 implemented) | Adopted `CohereLabs/cohere-transcribe-2.0-nano` Q5_K_M as default local ASR with pre-model energy gate (0.002 RMS), homophone-tolerant command grammar, `System.Speech` provisional preview, and disclosed no custom vocabulary support | model-management.md and evaluation.md |
| Native ASR runtime selection (Phase 11 implemented) | Selected `transcribe.cpp` v0.6.0+ isolated sidecar as primary runtime (`CrispASR` backup, `whisper.cpp` legacy fallback, `transformers` excluded from consumer install); verified payload 56.8 MB with Vulkan / ~14 MB CPU-only | model-management.md |
| Local speech quantisation (Phase 11 measured) | Q5_K_M default (386 MB, 95.0% intent, 448 MB CPU peak); Q4_K_M fallback for constrained machines (335 MB, 95.0%); Q8_0 not default (528 MB, 93.8% intent) | evaluation.md and distribution.md |
| Local speech worker boundary (Phase 11 implemented) | Plain Node child process with bounded JSON-line protocol, generation fence, cooperative cancel then hard kill, idle unload, crash containment; never loaded into Electron main and holds no mic/network/OS authority | services/local-speech-worker |
| Standard & Offline editions (Phase 11–12 implemented) | Single codebase packaged as per-user Windows NSIS installers via `electron-builder`; both bundle native speech & lightweight `llama.cpp` runtimes plus `LICENSE`; Standard downloads verified GGUF weights on onboarding, Offline bundles ASR weights; trusted signing remains open (`signed: false`) | distribution.md and release-operations.md |
| Automatic component management (Phase 11–13 implemented) | `ModelManager` verifies pinned manifest SHA-256 + byte size before atomic install into `%LOCALAPPDATA%/Latham/` for ASR, reasoning, and opt-in vision packs; never downloads executable code during onboarding or from arbitrary URLs | model-management.md and threat-model.md |
| Consumer onboarding (Phase 11–12 implemented) | Guided light UI wizard (Welcome, Voice Choice, Preparing Engine, Mic Test, Ready + `Open Notepad`, active Screen 6 Local Intelligent Control) with zero jargon and explicit consent | onboarding.md |
| Playback | No assistant TTS output while hands-free is active; no speaker-identity guarantee | phase4.md |

## Phase 0 provenance and release checkpoint

Direct dependency versions/licenses are recorded in [dependencies.md](dependencies.md).
The application, fixtures, UI and icon were implemented independently. No
reference-app code/assets or models are included. Dependency/runtime downloads
are explicit development setup; generated bundles and test data are not committed.

Historical Phase 0 context: at that early checkpoint, Latham's distribution
license and contributor terms had not yet been selected. **Superseded by WP 15.1 (2026-12-29):**
the owner adopted **Apache-2.0** (`LICENSE`, `package.json`), published
[CONTRIBUTING.md](../CONTRIBUTING.md), [PRIVACY.md](../PRIVACY.md), and
[SECURITY.md](../SECURITY.md), selected **SignPath Foundation OSS** (`$0`) for
future Windows Authenticode signing (`signed: false` until certificate provisioned),
and deferred optional hosted managed AI (WP 15.6) under the `$0` budget.

The Phase 2 preview's site-task set and local package/recovery mechanics are
published in [phase2.md](phase2.md). Remaining decisions include proven minimum
hardware, additional speech languages, signed distribution and update mechanics.
The small model corpus is setup evidence, not a general accuracy claim.
