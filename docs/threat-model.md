# Implemented trust boundaries

Status: implementation-backed boundary notes and regression coverage, not a
complete independent security audit.

## Universal Windows development route

[Phase 10](universal-desktop.md) has a separate main-owned Computer controller and
disposable Windows worker. The explicit **Enable Latham** action precedes access.
The portable quick start leaves window images and browser access off for new
users. The download guide describes data use and App access exposes scope
changes.
The chosen foreground text/value, image and browser scopes and provider persist
in version-2 computer.json with the agreement version, including an explicit disable.
New installs and older version-1 state require explicit enablement. Known
denials and uncertainty survive migration. Malformed/future agreement state never
auto-enables access. A speech key or extension grant supplies no agreement.
No microphone, observation or task resumes on restart. No idle capture or
full-desktop fallback is used. UIA/image content is untrusted data and cannot
grant permission or dispatch provider-generated code.

Explicit single-control commands may dispatch without a question only when the
user names one unique accessible control and the action/payload matches exactly;
explicit scrolling and allowlisted navigation keys except Enter also qualify.
The direct grant covers only the first action, not extra model-selected steps.
Other input requires a 30-second one-use task confirmation in the companion.
That approval lasts only for the current bounded run. Coordinate clicks always
require a separate one-use marked-point confirmation. Approval restores
only the selected window through the normal Windows API,
then reobserves; unrelated foreground changes or stale revisions block dispatch.
The worker independently checks HWND/PID/start time, input activity, geometry and
the observation lease. Coordinate clicks additionally require the current image
hash, a hit-tested unoccluded point and exclusion from masked regions. UIA scroll
avoids sending wheel input to another window under the cursor. Held modifiers
and focused password regions block key input.

Detected password/terminal regions are omitted and masked with physical UIA
bounds mapped into the target's PrintWindow rendering DPI. A synthetic pixel
regression covers an unaware app at the current scaled display. Custom painted
secrets, misleading accessibility providers and hidden control effects cannot be
reliably classified; masking is not a guarantee for arbitrary apps. Known elevated,
secure, shell and security-tool processes are excluded, including recognized
original executable identities. Unknown custom embedded terminals remain a limit.

Notepad denial propagates from its existing adapter to observation, restoration,
and execution. Direct and planner-selected launches enforce the same app
blocks before dispatch. The native worker checks blocked executable names with
or without `.exe` and recognizes Calculator aliases through the system frame
host's app identity. Site revocation records a
separate durable universal-browser block: any such block excludes every browser
window until explicitly cleared, because UIA cannot establish embedded origin
exclusions. Broader consent never automatically retries an extension denial.

The model receives only bounded permitted window text, optional PNG, the goal
and in-memory action history, not OS handles or credentials. Native input
completion/readback and the model's fresh effect check are distinct. Model
verification is fallible; identified consequential
effects remain excluded. No general send/delete/payment/security integration is
authorized. A misleading label can conceal an effect, so this is not a formal
guarantee that arbitrary reviewed controls are low consequence.

Stop aborts model work, rejects approval and kills the bounded worker. Timeouts,
worker loss or ambiguous dispatched input persist uncertainty before another
task can start; executor fences also apply when switching back to legacy routes.
Only access/agreement choices and blocks/uncertainty persist in computer.json,
never screenshots or task text. Recovery requires the user to inspect the prior
app result and explicitly choose **I've checked — continue** in Settings; neither
restart nor accepting the agreement clears uncertainty or replays input.
Confirmation IPC is guarded by exact webContents/frame/URL and current nonce, and its sandboxed renderer
has no provider/settings/executor API. Renderer loss cancels work.

An exact standalone Notepad/Calculator launch is bound to a fixed Windows
executable and explicit app intent, rather than the current window's UIA lease.
It requires the remembered agreement and enabled access, runs without a per-launch question, rechecks app denials, and uses
the same uncertainty/Stop boundary. It reads no window content or model context;
native success requires the named same-user, non-elevated app's foreground window.
Only those fixed executables are accepted, with no arguments or shell text.
For hosted Calculator, the worker checks the system frame host and Calculator's
fixed Windows app ID. A minimized frame can be selected by its shell app ID.
Success also requires the restored foreground frame to contain a same-user,
same-session, non-elevated child with Calculator's process app ID. The broker
keeps the last verified window handle per app in memory as a selection hint.
Each launch revalidates it against current policy and window identity.
Compound/model-selected actions retain the normal observation/revalidation path.

The optional continuous-session approval recognizer receives real audio only
while a proposal exists. Start/end audio positions and proposal identity reject
late earlier speech. PTT release closes all detectors. Microphone speech is not
speaker authentication: background voices/playback can still approve or stop a
displayed proposal. Physical audio/real-app acceptance remains an open gate.

## Companion surface

Gemini key mode streams active utterance PCM to one fixed Google WebSocket
endpoint using `gemini-3.5-transcribe-live`. Its key remains in main, never the
renderer or diagnostics. Interim words are display-only. Only committed text
after the local end-of-utterance boundary can populate Voice's final transcript.
Setup/final deadlines, audio/queue/message/text bounds and generation cancellation
reject late or malformed results. Failure stops the utterance without a second
batch request or silent model fallback. There is no wake-idle audio, idle socket,
screen context, TTS or action API in this transport.

Local/managed preview still uses a separate local System.Speech worker. Its
partial text never populates final ASR or field bindings; failure is cosmetic and
does not disable local/managed final recognition or the independent Stop worker.
Caption state is ephemeral (2,000-character bound, eight-second final expiry)
and cleared on Stop/new activation.
Manual voice-preview IPC checks the Settings sender/frame/URL, microphone owner,
turn, frame sequence/size and 30-second audio bound. The worker has no network,
file output or microphone API, and disables acoustic adaptation for its instance.

Settings renderer readiness is a separate, exact-sender/frame/URL-guarded IPC
notification. It resolves presentation readiness only; it grants no microphone,
screen, provider or execution permission. A user Settings request still stops
work immediately, even when its window is waiting for the first UI commit.

The primary surface is now a transparent, click-through, non-focusable cursor
follower. Its placement uses only local cursor/display coordinates. Its separate
sandboxed preload exposes presentation state, session-bound audio frames and
capture failure, plus answering the current confirmation, fetching its masked
image once for display and toggling mouse interaction for that question. Those
operations require its exact current nonce. There is no settings, key, arbitrary
observation, permission or executor API. The companion freezes position during
a question and becomes mouse-interactive only while the pointer is over it.
Every channel checks exact webContents, main frame and local URL. Main routes
audio only from the explicit owner; settings frames cannot feed a companion turn.
Media grants require that visible owner and active capture, audio only. Idle,
hidden windows and the other renderer cannot acquire capture.

Talk from the native hotkey, tray or settings explicitly authorizes one spoken
command under the selected target's existing policy. It uses the same bounded
utterance/local stop detector, transcription and verified executor as hands-free;
success closes detectors/capture and pauses executors instead of listening again.
Stop, failure, invalidation, hiding/crashing the primary companion or changing
displays cancels work. Late replies cannot authorize another command. Nothing
grants a new website or broadens supported actions. See [companion](companion.md).

Holding both physical mouse buttons for 250 ms is an explicit push-to-talk activation.
The native helper emits only fixed gesture/health states and forwards input;
injected button events cannot activate capture or submit a recording. Key presses,
additional mouse buttons, scrolling, quick taps, missed releases, helper loss and
the 15-second capture cap discard work. Main
invalidates pending preparation on release; a late open is cancelled. Release
of either mouse button closes capture/local detectors and processes only the bounded current utterance.
The processing session retains its cancellation fence without an audio heartbeat;
it cannot acquire the microphone again. Spoken Stop ends with capture, while the
native Stop shortcut and tray remain available. No character/keycode logging,
keyboard injection, driver or action API is added.

## Phase 9 Windows compatibility boundaries

Only the explicitly selected Chrome/Edge family can pair. Browser-specific host
directories/HKCU registrations and protocol-3 greetings intersect the existing
extension origin, process token and single-connection contract. The relay checks
the actual browser ancestor, supporting direct launch or one verified Windows
System32/SysWOW64 cmd.exe intermediary. Edge registry fallback cannot silently
impersonate Chrome. This is family separation, not signed-publisher attestation
against same-user malware/renamed binaries.

Switching stops execution, requires the previous browser fence and no unresolved
result, disconnects the old socket and clears its grants/bindings. Old sockets
cannot deliver state after retirement. Chrome/Edge consent is separate; legacy
consent migrates to Chrome only. Per-profile extension consent and effective
grants remain mandatory. Multi-profile/incognito and simultaneous browsers are
not enabled. Newer/corrupt settings lock without overwrite and retain uncertainty.

Display configuration changes cancel work and re-fit only Latham's own window;
they never convert old target coordinates or resume a binding. Escape is a local
Stop alternative. Keyboard/negative-coordinate/simulated-display checks do not
certify physical mixed-DPI, assistive-technology or cross-platform automation.

Task feedback is explicit per entry, bounded to 50 fixed-category/numeric rows,
stored locally and clearable. No raw text, URLs, accounts, audio, transcripts,
screenshots or identifiers are accepted and nothing uploads automatically.
Self-reported metrics do not become action receipts or provider billing data.
Windows-only startup remains enforced. See [Phase 9](phase9.md).

## Phase 8 managed-service boundaries

The optional local service receives active audio or bounded candidate labels
only after explicit endpoint/routing consent and a saved managed route. It
cannot observe pages, approve scopes or execute actions. Local and BYOK remain
independent routes; no silent fallback or managed vision is introduced. Stop
and executor fences stay local and invalidate late provider results.

Operator-issued single-use high-entropy invitations create expiring bearer
sessions. The server stores hashes; the desktop stores DPAPI ciphertext and
never exposes sessions in renderer state. The API accepts only exact bounded
transcription/selection contracts, rejects browser Origin/cookies, redirects,
arbitrary models/URLs/tools and extra candidate data, and revalidates output.
Provider secrets are server environment only and are never in desktop bundles.

Transactional account/day and global/day/lifetime request reservations precede
provider dispatch. Failed, cancelled and uncertain attempts count, even across
restart/account deletion. Fixed concurrency, request/body/output limits,
per-account/service rate limits and deadlines bound abuse; they are not monetary
billing guarantees. No billing/payment endpoint exists. SQLite is a local
single-instance deployment contract, not multi-host quota coordination.

Cancellation disables account inference and aborts active work. Deletion removes
live account/session/identifiable usage rows with foreign-key cascades and secure
deletion; anonymous service spend totals remain. Sign-out revokes the session;
offline Forget explicitly does not. Response loss never claims confirmed server
deletion or silently clears credentials. Operator backups/provider retention
need separate deletion/revocation procedures. No raw content is logged or backed
up by default. Current Gemini unpaid-service retention and audience eligibility
need review before a hosted launch; local synthetic tests do not certify that.

Packaged clients require HTTPS. The development exception allows exact HTTP
127.0.0.1 only. The service binds loopback, has no public admin endpoint, and needs
reviewed TLS/secret management/monitoring before deployment. OS administrators,
same-user malware, compromised service operators and remote provider retention
are outside this local test assurance.

Offline Ed25519 verification binds a manifest, both archive hashes, expected
platform/channel and a newer version. It requires an independently pinned public
key and never installs anything. A separate fail-closed Authenticode preflight
requires the owner's trusted timestamped publisher signatures. The current
preview is unsigned; no production key/feed/certificate has been provisioned.
See [Phase 8](phase8.md) and [launch gates](release-operations.md).

## Phase 7 workflow boundaries

- A strict structured goal compiles locally to search, optional filter and optional
  result opening. No model, page instruction, arbitrary tool list, selector or
  script can extend the plan. Literal query text never becomes action grammar.
  Goal/site/filter/result combinations are validated before execution.
- Preparation checks the selected origin/path before injecting/reading labels,
  establishes a current tab/window/document/session lease and displays the plan.
  A main-owned, expiring, single-use Run ID starts only that plan. Both main and
  worker cap action attempts, requests and elapsed time; the worker also requires
  an explicit start before accepting a tool. No persisted plan can resume.
- Each observation/action checks the lease, consent, epochs, Chrome document ID,
  isolated token and URL. Opens require a current result receipt and reviewed
  same-site read URL. Root replacement, unexpected navigation, trusted input or
  scrolling, iframe focus, tab/window changes and revoked access invalidate work.
  New-document pre-injection events are not a certified interaction history;
  fresh URL/identity/control evidence remains mandatory.
- Stop, timeout, hidden/crashed renderer, connection loss and user intervention
  discard late replies and remaining steps. Unknown effects retain the existing
  durable reconciliation marker; no navigation is blindly replayed. Partial
  completion keeps earlier verified steps distinct from a failed current step.
  Manual, visual, dictation and hands-free execution cannot race a live plan.
- Only a completed goal can be explicitly saved. Shortcuts contain validated
  goal/name/ID only, use DPAPI and have no plaintext fallback. Corrupt stores lock
  without overwrite; deletion cancels active authority. Startup/loading/editing
  cannot run a shortcut. Names/queries persist only by explicit save, not logs.
- No consequential integration was selected for enablement. A workflow Run ID
  cannot approve sending, uploads/applications, account changes, purchases,
  destructive actions, grants or scheduled unattended work. The separate review
  requirements and disabled candidates are recorded in [Phase 7](phase7.md).

The compiled catalog still limits possible read effects; it does not sandbox a
remote website or authenticate its internals. This is bounded preview support,
not general adversarial-site assurance. See [evaluation](evaluation.md).

## Phase 6 additions

Eight exact optional origins replace the two-entry catalog; grants still
intersect remembered Latham consent and an explicit active session. One compiled
catalog owns reviewed read routes/query recipes and result shapes in both the
desktop and worker. Providers cannot extend it. New fields advertise focus
only, never edit or submit authority. Search/filter requests navigate reviewed
read URLs without executing page click/input handlers. Unknown/autosave and
consequential controls remain excluded.

Open-root discovery, labels and results are bounded. Visible-only collection
does not infer virtual rows. A recycled node's changed label/href, replacement,
occlusion or changed scope invalidates its receipt. Explicit frame inspection
reads minimal supported-control counts only from visible same-origin reviewed
documents. Child values/arbitrary text are omitted; frame opening rechecks node,
child Document and URL, then uses top-level reviewed navigation. Cross-origin,
hidden, srcdoc, sandbox-inaccessible, nested and auth documents remain excluded.
Default observation remains root-only. No broad host grant or fallback exists.

URL verification checks duplicate query values and fragments, known fixed
normalizations, loaded state, stability and reviewed page evidence. Transient
observations may repeat; navigation itself does not. Challenges, missing evidence
and unknown outcomes cannot authorize retries. Revoking a live grant can prevent
fence acknowledgement until reload; the session remains paused. Edge's separate
fixture experiment does not grant public browser compatibility. See
[coverage limits](phase6.md) and [evaluation](evaluation.md).

## Assets and entry points

Typed commands and allowed field values are transient. Stored settings contain
fixture consent, the diagnostic preference and a bounded test delay. Optional
diagnostics contain codes, dispatch states, sequence/timestamps and durations.
The Phase 0 fixture path has no provider or desktop control authority. Phase 1
adds the separate assets and boundaries below.

The entry points are the named preload operations in
`apps/desktop/src/preload/index.ts`, guarded IPC in the main process, and
the fixture's root-document observation/dispatch transport.

## Boundaries and evidence

| Threat | Implemented boundary | Evidence |
|---|---|---|
| Renderer invokes arbitrary native/IPC actions | Narrow contextBridge API; top-frame sender and payload validation | Parser tests; Electron isolation/bridge behavior |
| No consent or a paused session still observes/acts | Controller gates before observation; active session separate from UI status | Denied-read and paused-session regression |
| Page text or labels grant authority | Deterministic routing and compiled fixture effect profiles | Unknown-command, renamed control, unknown/consequential tests |
| Password/hidden/denied-frame contents leak | Secure values and hidden controls omitted; root-only read; no raw values in renderer summary | Unit redaction and actual fixture/iframe assertions |
| Captured target is replaced or changed | Document/node/revision recheck at final dispatch | Stale receipt and real document-replacement tests |
| Stop or revoke leaves work queued | Generation fence and per-turn abort; serialized path | Delayed/queued cancellation, revocation and reset tests |
| Lost response causes duplicate mutation | Unknown effect remains unverified, blocks continuation, requires reset | Unit deadlines/unknown-dispatch and real lost-response flow |
| Last success label yields false verification | A new expected fixture result is required for each click | Prior-success-marker regression |
| Diagnostics record private activity | Typed metadata-only sink, off by default, bounded to 50 events; clear control | Storage and actual app diagnostic inspection |
| Bundled page opens a privileged/external surface | Sandboxed no-preload fixture, in-memory session, fixed resource map, denied requests/popups | Electron boundary and external-fetch tests |

## Limits and next review

The fixture executor is trusted local code. Phase 2 adds the separate Chrome
document/control bindings and compiled supported-site profiles described below.
These profiles do not establish that arbitrary website effects can be inferred
safely.
Broader UIA coverage, screenshots, voice spoofing and managed service boundaries require their
own later evidence. UAC/secure desktop and arbitrary shell execution remain
excluded.

See [evaluation](evaluation.md) and [design section 8](../Latham_Design_Document.md)
for scope and future acceptance obligations.

## Phase 1 boundaries

- Keys are main-process-only DPAPI ciphertext at rest. The renderer accepts a
  user-entered key once but cannot read it back. Import reads only the selected
  development env variable; diagnostics and extension messages contain no key.
- Main owns speech turn generations, duration/payload limits, abort/deadline
  signals and final-once acceptance. Stop discards late responses. The renderer
  gets only a preview; a transcript never executes itself. Audio-only microphone
  grants are restricted to the main application frame during explicit capture.
- Cloud mode discloses Google as the audio/context destination. Local mode uses
  only a selected whisper executable/model and loopback Ollama; remote model
  metadata, redirects, oversized output and non-candidate IDs are rejected.
  A malicious same-user executable/server is outside this attestation boundary.
- The extension has no content script or broad host/tabs permission. Exact
  optional host grants intersect Latham consent. Browser removal, Latham revoke
  and reconnect reconciliation fail closed; grants do not start a session.
- Native messaging checks the stable extension origin, per-process random pipe
  and session token. Frames are capped at 64 KiB. A current-user ACL protects
  config. The relay cannot invoke arbitrary commands or UIA.
- Stop fences are acknowledged by epoch. Unknown browser effects require
  explicit inspection before resume; no mutation is replayed after reconnect.

Regression evidence covers local-only request destinations, invalid/refused
model output, bounded audio/responses/frames, bad pairing tokens, revoked scope,
late/duplicate finals, missing acknowledgements and physical cancellation.
This is implementation review, not an independent security audit. Phase 2
supersedes the original temporary-file ASR path with bounded stdin/stdout.
Installer signing, automatic model integrity management and production
extension identity remain release work. See [Phase 2 setup](phase2.md).

## Phase 2 Chrome boundaries

- Exact Google/YouTube origin and path profiles are compiled locally. Injection
  happens only during explicit active requests into the root document's
  isolated world. No general content observer or arbitrary selector/script IPC
  is exposed. Secure, hidden, framed and unreviewed controls are excluded.
- Snapshots capture Chrome document ID, tab/window, isolated document token,
  element reference/revision, URL and connection/permission epoch. Dispatch
  rechecks all scope. Retired connections and replaced nodes cannot authorize
  later actions. A matching label alone never grants an effect.
- Read-query navigation is built from reviewed URLs rather than calling unknown
  handlers. YouTube links are restricted to ordinary same-origin video results.
  Consequential controls and unsupported routes remain blocked. Page text and
  provider output can choose only among bounded already-permitted candidates.
- Dictation captures its field binding before recording. Changing the actual
  field, editing it, losing grants or changing documents suspends that binding.
  Moving between Chrome and Latham's recording window preserves the same field.
  Append/replace/correction/undo require expected values and edit history;
  verification repeats after 100 ms to catch reactive overwrites.
- A durable uncertainty marker is written before mutation dispatch. Missing
  acknowledgement, failed readback and crashes require explicit inspection and
  an acknowledged fence before resume. Stop fences previously observed scopes,
  including across worker restarts; no uncertain mutation is replayed.
- The packaged app hides development env import and requires desktop/extension
  the matching desktop/extension version plus protocol 2. The local portable package was smoke tested, but both
  executable binaries are unsigned. Checksums do not authenticate a publisher.

Evidence includes stale nodes, duplicate clarification, late provider responses,
user edits/focus, denied controls/frames, persisted unknown effects and reactive
overwrites, plus real signed-out website workflows. External sites can change;
this is narrow preview support, not adversarial-page or general-site assurance.

## Phase 3 native boundaries

- App approval and a block override are stored separately from Chrome grants.
  Notepad is the only production native profile. Exact protected executable
  locations, window class, same-user/session token and non-elevated integrity
  are checked before any UIA traversal. All other apps are denied by default.
- The renderer submits named commands and opaque controller-owned window IDs,
  never native handles, arbitrary paths, selectors, keys or window messages.
  Window titles are local transient choice labels, not model inputs or logs.
- A separate non-window-owning MTA process performs bounded UIA traversal and
  editing. The supervisor never makes provider calls and can signal/terminate
  a stalled worker. A current-user ACL protects the cancellation event.
- Process start time, window/control handles, UIA runtime identity, document
  title, GUI-thread focus, edit notifications and expected value bind each edit.
  Secure/read-only/off-screen/unknown fields are excluded. Only the reviewed
  Notepad editor value or its exact RichEdit control can receive text; no
  keyboard, clipboard or denied-browser fallback exists.
- Before dispatch, durable uncertainty is written. Stop, crash, lost response
  or reactive readback failure cannot silently clear it. Reconciliation requires
  explicit inspection and confirmed worker exit; restart does not replay edits.
  Switching adapters waits for prior fences and blocks unresolved mutations.
- Field text and undo records live only in the worker, with no default persistent
  native activity log. App Stop does not undo target-app autosave or a call
  already issued. Same-user malware/replaced trusted binaries and independently
  hostile accessibility providers are not certified safe by these tests.

Evidence includes native user edits, removed controls, wrong fields/windows,
secure/read-only controls, reactive overwrites, stalled calls, killed workers,
restart uncertainty, shared transcript binding and repeated exact effects.
Movement and scaled fixture layout were tested on one physical monitor; broad
mixed-DPI and multi-monitor hardware support is not established. See [setup](phase3.md).

## Phase 4 speech authority and failure boundaries

- Hands-free is an explicit per-session automatic-command authorization, scoped
  to an existing Chrome or native session. It cannot grant permissions, reconcile
  uncertain effects or bypass ordinary action policy. It starts off after every
  launch and cannot restart itself after failure.
- Wake/stop are independent local fixed-grammar processes without a microphone,
  network or action interface. Wake waiting never reaches command ASR, including
  cloud ASR. Only subsequent active utterances use the saved provider route.
- A main-owned ID, frame sequence, single in-flight command and cancellation
  generations prevent missing frames, queued speech or late finals from silently
  resuming a stopped session. Mic, audio-context, detector, heartbeat and backlog
  failures end capture and cancel adapters; physical Stop does not rely on them.
- Neither ASR nor VAD authenticates the speaker. Background voices and digital
  replay can trigger or suppress recognition. Near-homophones can falsely stop;
  overlapping speech can hide a real stop. No high-consequence actions or
  speech-only permission approvals are introduced. Assistant TTS stays absent.
- Detector and capture buffers are bounded and transient. Default diagnostics
  contain no audio, transcripts, window titles or vocabulary. Local model paths
  and vocabulary are user settings, not cloud selection inputs or action code.
- Speech recognition delay is independent of the executor cancellation fence.
  Stop cannot roll back already-issued effects. Published synthetic results do
  not establish physical room/speaker-loopback or broad speech reliability.

See [Phase 4 setup](phase4.md) and [evaluation](evaluation.md).

## Phase 5 visual boundaries

- Capture consent is a non-persisted main-process permission. It intersects an
  active approved YouTube document and the separate optional i.ytimg.com grant.
  An absent/denied browser adapter never enables native screenshot fallback.
- The adapter captures source assets, not composited browser/desktop pixels.
  Only bounded public JPEG URLs matching reviewed video IDs can be fetched, with
  credentials omitted and redirects denied. Unknown source/target/visibility
  proof blocks; iframe, field, overlay and other-app pixels never enter the
  canvas. No post-capture redaction is relied on.
- Decode dimensions, network bytes, normalized JPEG size, candidate count,
  relay frames, OCR output and provider output are bounded. Images and OCR remain
  transient; default diagnostics/persistence contain neither. Permission loss,
  Stop and generation changes discard late results and pending previews.
- OCR and model content are untrusted. Providers return candidate-ID sets only;
  invented/duplicate IDs, coordinates and extra action fields are rejected.
  Ambiguity asks the user to choose. A proposal cannot navigate by itself.
- Opening rechecks document/epoch/target/source/layout/occlusion and the existing
  reviewed video-navigation effect. There is no generic coordinate click, form
  submission or arbitrary-image action. In-flight navigation retains the same
  uncertainty/no-replay contract as other Chrome effects.
- Source assets may differ from the site's composed appearance or change at a
  stable URL; users review the exact captured preview. General adversarial-site,
  photo/person and real local vision-model accuracy are not certified. Tests
  distinguish controlled cloud/OCR results and unavailable-provider failures.

See [Phase 5 setup](phase5.md) and [evaluation](evaluation.md).

---

## Phase 11 Consumer Distribution, Model & Runtime Threats

WP 11.5 (`ModelManager`) is complete — reviewed (technical lead approval of commit `ef5f381`, merged to `main` 2026-12-23) in Electron main; technical lead review corrections F1-F7 and the final worker exit confirmation persistence closure are resolved; WP 11.3-11.4 provider architecture and local ASR integration are complete - reviewed. WP 11.6.1 onboarding contracts/persistence/migration is complete — reviewed: R1 (`4020e3f`), R2/R2.1 (`5212545`), R3 (`44e3bf6`), and R4 (`4c9cf73`) approved; on `wp-11-6-onboarding`, unmerged to `main` (`tests/security/onboarding.test.ts`); ordinary state reads never write or complete onboarding, explicit `not_started`/in-progress markers never migrate, ineligible startup users persist explicit progress, only absent eligible markers silently migrate through the explicit startup operation, migration eligibility retains the onboarding gate until successful marker persistence, and failed persistence remains retryable. R2.1 retains initial absent-marker classification in memory across failed writes so ineligible retries cannot upgrade to silent completion while eligible retries enforce live agreement/speech; failed writes cannot guarantee classification across process restarts, and existing mutable provider/agreement state cannot safely distinguish an initially ineligible user from a genuinely eligible legacy user, so no cross-restart guarantee is claimed and no additional persistence mechanism was added. R3 reads at most 4097 bytes via `openSync`/`readSync`/`closeSync`, handles short reads, closes descriptors in `finally`, distinguishes `ENOENT` from unreadable/invalid markers, and preserves unusable markers without migration or save writes. R4 writes through exclusive uniquely named `wx` temporary files in the marker directory with `0o600` where supported, bounded collision retries, descriptor closure in `finally`, atomic `renameSync` only after the full write, and cleanup of only operation-owned temp files on write/rename failure without overwriting pre-existing temporary or unrelated files; no fsync/crash-durability or comprehensive same-user adversarial guarantee is claimed; no live-provider, physical-microphone, packaged, or native Electron acceptance is claimed; WP 11.6.2a gate/IPC/visibility slice is complete — reviewed (`9c2c3bc`) and WP 11.6.2b companion e2e fixture alignment is complete — reviewed (`a292ccf`); WP 11.6.3 (`11.6.3a` `d11f62c` + `11.6.3b`) onboarding wizard UI, gate wiring, and `tests/e2e/onboarding.spec.ts` acceptance (6/6 passing) is implemented — awaiting technical lead review (all WP 11.6 on `wp-11-6-onboarding`, unmerged to `main`). Installer signing, distribution packaging, and clean-machine/offline/OS-DPI/live-provider/physical-microphone/full native Electron acceptance remain planned or unverified. The implemented boundaries below are exercised by `tests/security/model-manager.test.ts`, `tests/security/model-ipc.test.ts`, `tests/security/model-mutation-fencing.test.ts`, `tests/security/model-production-acceptance.test.ts`, `tests/security/startup-readiness.test.ts`, `tests/security/onboarding.test.ts`, `tests/security/onboarding-gate.test.ts`, and the real-runtime worker integration tests; planned components must meet their remaining boundaries before release.

| Threat | Implemented Boundary / Mitigation |
|---|---|
| **Untrusted or tampered component manifest** | Never fetch a manifest from the network or trust checksums from the same unauthenticated source. WP 11.5 embeds an immutable manifest generated deterministically from `scripts/local-speech-manifest.mjs` into `packages/contracts/src/model-manifest.generated.ts` (`--check` detects drift) and strictly validates/deep-freezes it at load: pinned source repository/revision/filename, Q5_K_M only, OS/arch, safe paths, sizes, SHA-256, runtime version/integrity, duplicate rejection. Future installer signing authenticates the bundle; no separate Ed25519 manifest signature is implemented yet. |
| **Arbitrary URL / SSRF / executable download** | `ModelManager` accepts only the exact pinned `https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/<40-hex-rev>/<file>.gguf` URL. Redirects are followed manually (max 5) only to exact allowed CDN hosts (`cdn-lfs.huggingface.co`, `us.aws.cdn.hf.co`); non-HTTPS, credentials, unexpected ports, malformed locations, disallowed hosts, and loops are rejected before following. Renderer input is limited to a component ID; URLs, hashes, paths, runtime modules, executable definitions, and manifest overrides are rejected. Downloads are single-file model weights (`.gguf`) only; runtime DLLs, worker entrypoints, and Koffi FFI are bundled/verified under `resources/native/speech` and never downloaded by `ModelManager`. |
| **Compromised or drifted community GGUF** | Exact pinned revision, byte size, and SHA-256 are verified before install; mismatched/oversized/corrupt partials are deleted and never installed or auto-retried into install. No arbitrary models, mirrors, GitHub release model assets, quantization UI, or automatic fallback exist. Q4_K_M/Q8_0 remain benchmark provenance only. Reproducible conversion provenance from official `CohereLabs/cohere-transcribe-2.0-nano` safetensors and WER parity remain the recorded basis. |
| **Onboarding marker tampering or corruption** | WP 11.6.1 is complete — reviewed (R1 `4020e3f`, R2/R2.1 `5212545`, R3 `44e3bf6`, R4 `4c9cf73` approved; on `wp-11-6-onboarding`, unmerged to `main`). It persists only version, status, step, outcome, and consent acknowledgement in atomically written `onboarding.json`; strict validation rejects extra fields, secrets, malformed values, inconsistent states, and future versions. Corrupt/future/malformed markers remain byte-for-byte untouched, surface stable recoverable error codes, fail closed, and are never treated as completed or trigger legacy rewrite. Legacy completion migration applies only to an absent marker through the explicit startup migration operation, persists only a validated marker, and never modifies provider settings, credentials, permissions, or unrelated files; explicit `not_started`/in-progress markers are never migrated, and ineligible startup users persist explicit progress so later agreement or speech readiness cannot silently complete onboarding. Ordinary state reads never persist markers or complete onboarding; migration eligibility alone never completes onboarding, and failed persistence retains the onboarding gate with `onboarding_persist_failed` and safe retry. Initial absent-marker legacy classification is retained in memory for the store lifetime across failed writes so an initially ineligible user cannot upgrade to completion on retry; eligible retries still require live agreement acceptance and speech readiness. A failed write leaves no durable marker, so classification cannot be guaranteed across a process restart; existing mutable provider/agreement state cannot safely distinguish an initially ineligible user from a genuinely eligible legacy user, and no additional persistence mechanism is introduced. Marker loading uses bounded open/read/close reads of at most 4097 bytes including the oversized-detection byte, handles short reads and closes descriptors in `finally`, treats `ENOENT` as missing while other open/read failures are unreadable corrupt markers, and leaves unusable marker bytes untouched while blocking migration and saves over them. Marker writes use exclusive uniquely named `wx` temporary files in the same directory with restrictive `0o600` mode where supported, a small bounded retry on collisions, descriptor closure in `finally`, and atomic `renameSync` only after the full write succeeds; failures clean up only the operation-owned temp file, never overwrite/delete pre-existing temp files, and leave the prior marker and unrelated provider/credential/permission files unchanged. No fsync/crash durability or comprehensive same-user adversarial filesystem protection is claimed. No live-provider, physical-microphone, packaged, or native Electron acceptance is claimed. Onboarding agreement acknowledgement remains separate from `computer.allowed`. WP 11.6.2a gate/IPC/visibility slice is complete - reviewed (technical lead approval of `9c2c3bc`; on `wp-11-6-onboarding`, unmerged to `main`): startup and companion visibility derive only from persisted `OnboardingStore.state()` plus live agreement acceptance and conservative speech readiness; absent/unpersisted migration proposals, `not_started`, in-progress, corrupt/oversized/unreadable/unsupported markers, and persistence failures fail closed to Settings/onboarding; `setup:companion`, `talk()`, tray/show paths, and startup respect the gate; ordinary reads/visibility syncs never write or migrate; agreement revocation re-closes visibility; only the guarded `setup:onboarding-progress`, `setup:onboarding-complete`, and `setup:onboarding-voice-later` IPC actions persist validated markers, with consent derived only from live agreement and stable errors mapped without paths/raw details; persistence failures keep the gate locked with `onboarding_persist_failed` and remain retryable. WP 11.6.2b companion e2e fixture alignment is complete — reviewed (`a292ccf`): existing companion/browser specs that expect unlocked behavior seed strict schema-valid completed markers and preserved live agreement authority through `tests/e2e/onboarding-fixture.ts`/shared fixtures, while first-run/fail-closed tests remain unseeded. WP 11.6.3 (`11.6.3a` `d11f62c` + `11.6.3b`) is implemented — awaiting technical lead review: `apps/desktop/src/renderer/onboarding.tsx` routes all onboarding transitions through the three guarded IPC channels, preserves explicit gated microphone activation (`beginTurn()` before `getUserMedia()`), keeps `"Back to companion"` disabled while gated, and is verified by `tests/e2e/onboarding.spec.ts` (6/6 passing, including corrupt/unsupported markers failing closed untouched, agreement revocation re-closing the gate, and `680x520` 100%/150% `setZoomFactor` zero-overflow checks); OS-level DPI, live-provider, physical-microphone, packaged, and full native Electron acceptance remain unclaimed. |
| **Corrupted / partial weights or disk-race** | Serialized single-flight mutations plus `downloads/install.lock` created atomically with `wx` as a fixed-size owner record (token, PID/start time, heartbeat); owner-only release, conservative stale/malformed recovery with quarantine/re-verification, PID-reuse awareness, and no deletion of another operation's lock. `.part` + `.part.json` bind component, revision, expected size, and SHA-256. Streaming SHA-256 and exact size are checked constant-time; the verified handle is synced/closed/identity-rechecked before same-volume atomic `rename` into `%LOCALAPPDATA%\Latham\models\...`. A verified installed model is never overwritten by unverified data. Range responses validate `Content-Range`, restart on 200, handle 416, and enforce streamed ceilings independent of `Content-Length`. Preflight blocks with `model_disk_space_insufficient` before network when `ceil(remainingBytes * 1.5)` headroom is unavailable. |
| **Unsafe paths / symlinks / junctions / reparse points** | Storage root is `%LOCALAPPDATA%\Latham\` (never silent Roaming fallback); isolated test storage requires both `--latham-test` and `LATHAM_TEST_DATA_DIR`. Manifest install/bundled paths are validated safe relative paths; canonical containment checks (not string prefixes) run on ancestors/destinations before mutation; symlinks/junctions/reparse points and unsafe special files are rejected. Packaged production resolves runtime/worker resources only under read-only `resources/native/speech/` and never falls back to `.test-artifacts` or developer `node_modules`; bundled resources cannot be removed via `modelRemove`. |
| **Archive traversal / Zip-Slip** | Single-file `.gguf` downloads eliminate archive extraction; no archive extraction is implemented. If extraction is ever introduced, it must reject `..`, drive-relative/absolute paths, symlinks/junctions, and enforce strict uncompressed size bounds. |
| **Renderer abuse / IPC information leak** | Onboarding adds three guarded channels (`setup:onboarding-progress|complete|voice-later`) using the same sender validation, allowlisted/validated step or outcome input only, live-agreement consent, and stable error IDs without paths or raw details; no marker, consent, or filesystem authority is accepted from the renderer. Model management exposes only five guarded channels (`setup:model-status|install|cancel|repair|remove`) through the shared sender validation; arguments are an allowlisted component ID only. Errors map to stable IDs without absolute paths, signed CDN URLs/query strings, or raw network errors. Status is read-only/offline and never downloads, repairs, or changes provider state; there are no automatic downloads. Cancel/quit abort requests, close handles, preserve valid partials, release ownership, and fence late commits. |
| **Cancellation race / stale activation / worker mutation** | Mandatory microphone activation, provider selection, and Stop independence are preserved. Cancellation uses `AbortController` plus operation generations and a final commit fence; pre-commit cancel preserves valid partials and rejects `model_cancelled`, while post-commit cancel reports actual committed state. Startup readiness is gated (`setupState()` throws `controllers_not_ready` before all controllers exist; callbacks during initialization are dropped safely; `ModelManager.initialize()` status reaches `SetupState`). Routine install/repair/remove fences pending path resolution/manager initialization/warm-up, always calls `cancel("model_mutation")`, `unload({ terminate: true })`, and `waitForExit()`, and fails closed with `model_worker_unconfirmed` unless exit (`exited === true`, `loaded === false`) is confirmed before filesystem mutation; a missing manager with pending initialization is not treated as quiescence, and missing/false/rejected exit confirmation or cancellation rejection blocks mutation. Unresolved stale-manager exit records retain the stale manager reference and are re-probed on every mutation attempt, clearing only after positive confirmation; the manager retains every hard-killed child's exit record by `ChildProcess` identity across new spawns, second kills, repeated unloads, child-null transitions, and cancellation recovery, so a newer manager or cleared current PID cannot hide an older unresolved exit. Exit checks are bounded (5 s per record) and permanently unconfirmable exits keep returning stable `model_worker_unconfirmed` without timeout bypass, automatic clearing, or unbounded retry. Restarting Latham resets in-memory unresolved-exit tracking but does not prove an unconfirmed child process terminated; restart is not guaranteed safe recovery if a worker remains alive. Idle cooperative unload (`terminate: false`) and terminal `shutdown()` (quit only) are unchanged. `resolveSpeechPaths()` re-resolves verified paths at each session boundary, rejects during mutation (`model_busy`), and prevents removed/replaced models from being revived by stale activation. Removal changes availability only and preserves provider selections, language/vocabulary, credentials/DPAPI data, blocks, and unrelated files. |
| **Native ASR sidecar crash / memory corruption / hang** | Isolate `transcribe.cpp` + Koffi in a dedicated child worker with zero mic/network/UIA privileges. Existing WP 11.4 turn-id generation fencing, cooperative stop/hard kill (`<= 250 ms` engineering budget), zero auto-retry after crash/cancellation, and bounded in-memory PCM16 audio remain unchanged. Packaged runtime files/FFI are integrity-verified; corrupt bundled/runtime models produce actionable local errors with no automatic download/provider switch. |
| **Silent local-to-cloud fallback or privacy misdisclosure** | Local speech failure never falls back to Gemini/cloud. Local speech paired with cloud reasoning must clearly disclose that final transcripts and permitted active-window labels (plus images if enabled) still go to Google Gemini. |
| **SmartScreen bypass or unsigned trust spoofing** | Never ship self-signed certificates or instruct users to bypass Windows SmartScreen warnings. Public consumer distribution stays blocked until trusted Authenticode signing is provisioned. |

**Residual limits.** Lock/cache/rename containment checks and file identity checks are best-effort against a hostile process running concurrently as the same Windows user; same-user-process isolation is out of scope. Status reporting of unsafe containment is conservative (`corrupt`/`model_corrupt` or `failed`/`model_io_error`), and a read-only status may refresh the verification cache when `cache/` already exists (without creating directories or network). Packaged Electron startup/smoke checks and headless packaged runtime verification ran on the development Windows desktop; clean-machine offline acceptance, physical-microphone acceptance, full native Electron e2e, and human-interactive packaged GUI visual acceptance are not yet verified; see [Evaluation](evaluation.md#phase-115---modelmanager-evidence-2026-12-20).

### Phase 11 Security & Privacy Audit Summary (WP 11.11 — 2026-12-28)

Verified mitigations across WP 11.1–11.10:
- **Pinned manifest & supply-chain integrity:** Embedded manifest verified via `node scripts/generate-model-manifest.mjs --check`; all 34 local speech artifacts verified via `node scripts/setup-local-speech-runtime.mjs --verify`; constant-time SHA-256 + exact byte-size verification, manual CDN redirect allowlist (`cdn-lfs.huggingface.co`, `us.aws.cdn.hf.co`), and zero arbitrary URL or executable downloads.
- **Credential, audio & transcript containment:** Credentials remain DPAPI-protected only (`safeStorage`); raw audio and transcripts never write to persistent logs or temporary files (`tempAudioFiles: 0` verified in `npm run verify:phase11` on both Standard and Offline packaged builds); in-memory PCM16 frames are strictly bounded (`npm run speech:safety` 11/11).
- **Zero silent local-to-cloud fallback:** Enforced across Speech, Reasoning, Onboarding, Settings (with live `privacySummaryBanner` disclosure), and `ModelManager`; Offline packaged transcription verified `fetchCalls === 0`.
- **Fail-closed onboarding & live-agreement authority:** Bounded 4097-byte marker reads, exclusive `wx` atomic writes, untouched corrupt/future markers, guarded onboarding IPC (`setup:onboarding-progress|complete|voice-later`), gated microphone `beginTurn()` before `getUserMedia()`, and live agreement revocation re-closing the gate.
- **Release signature preflight completeness:** `scripts/check-release-signatures.ps1` verifies all 7 product `.exe` binaries (`Latham.exe`, `Latham.NativeHost.exe`, `Latham.DesktopAgent.exe`, `Latham.ComputerAgent.exe`, `Latham.ControlKey.exe`, `Latham.SpeechDetector.exe`, `Latham.ImageOcr.exe`) across `resources/app.asar.unpacked/native` or `resources/app/native` plus all `.dll`/`.node` binaries under `resources/native/speech/`, failing closed on missing or unsigned binaries (`tests/security/packaging-config.test.ts`).
- **Remaining open threats & blockers:** Windows Authenticode code signing and SmartScreen remain **blocked** under the $0 budget pending owner source-license and signing decisions (`signed: false`); same-user-process adversarial filesystem/process isolation remains out of scope; clean-VM NSIS install/upgrade/uninstall and physical-microphone acceptance remain open WP 11.10 gates.

---

## Phase 13 Local Vision Security & Privacy Summary (WP 13.6 — 2026-12-29)

- **Privacy-by-construction in-memory pixel redaction (WP 13.2):** `packages/observations/src/vision-redaction.ts` fails closed on disabled images, unverified window identity, invalid/malformed bounds, elevated/UAC/secure-desktop windows, denied apps, and non-consented/denied browser origins. Password, credential prompt, elevated overlay, denied-app, and non-consented browser regions are overwritten to solid opaque black `(0, 0, 0, 255)` strictly in memory (`node:zlib`) with zero temporary image files and explicit `zeroImageBuffer()` clearing.
- **Managed opt-in vision pack & zero cloud fallback (WP 13.3):** Pinned Apache-2.0 `SmolVLM2-2.2B-Instruct-GGUF` (`Q4_K_M` + `mmproj-Q8_0`, 1,705.1 MB) is managed exclusively by `ModelManager` (never bundled in installers) with SHA-256 verification and `releaseReasoningWorkerForMutation` exit fencing. `LocalReasoningWorker.completeVision()` reuses the loopback-only bearer-authenticated `llama-server.exe` `--mmproj` sidecar and generation-fenced `<= 250 ms` cancellation path; missing/failed local vision fails closed (`reasoning_worker_unavailable`, `fetchCalls === 0`) with zero silent fallback to Gemini Vision.
- **Hybrid grounding, stale-geometry rejection & injection resistance (WP 13.4, WP 13.6):** `packages/decisions/src/vision-grounding.ts` prefers structured UIA over coordinate clicks, rejects any change in HWND/process/DPI/rect/scroll/revision/origin, blocks denied apps/origins, excluded/consequential/secure targets, and redacted-rect overlaps regardless of visual confidence or prompt-injection-in-image text, and requires separate unexpired confirmation bound to exact `proposalId` before coordinate dispatch.
- **Default-off consent, disclosures & instant revocation (WP 13.5):** `"Allow window images"` stays **off by default**; live `privacySummaryBanner()` and App access disclosures distinguish On-Device Vision vs. Cloud Vision (noting separate coordinate-click confirmation); disabling window images or assistant access immediately triggers `localReasoningWorker.cancel("vision_consent_revoked")`. Storage UI exposes zero raw filesystem paths.
- **Residual limits:** Custom/owner-drawn password inputs that fail to expose UIA `IsPassword` metadata, overlapping translucent windows racing with capture, physical 8 GB laptop / integrated-GPU Vulkan profiling, and same-user-process adversarial isolation remain residual risks.
