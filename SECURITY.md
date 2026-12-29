# Security Policy

## Supported Versions

Latham is currently distributed as an **unsigned preview (`0.9.x`)** while trusted Windows Authenticode signing is being provisioned (see [docs/release-operations.md](docs/release-operations.md)).

| Version | Supported |
|---|---|
| `0.9.x` (current preview) | Security fixes on `main` |
| `< 0.9.0` | Unsupported |

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities, credential leaks, sandbox escapes, or permission bypasses.

Report vulnerabilities privately using **GitHub Security Advisories** on the repository (`Security` -> `Advisories` -> `Report a vulnerability`).

Include, when possible:
- Affected version/commit SHA and Windows edition/build
- Minimal reproduction steps (avoid sharing real API keys, personal transcripts, or screenshots)
- Expected vs. actual security boundary behavior
- Potential impact (e.g., silent cloud transmission, unauthorized action execution, UIPI/elevation bypass, path traversal)

## Core Security Boundaries

Latham enforces the following architectural invariants:
- **Explicit activation & independent Stop:** Microphone capture requires explicit user activation; `Ctrl+Alt+.` and the Stop control operate independently of AI reasoning and renderer state.
- **Non-elevated, loopback-only local workers:** Native speech (`transcribe.cpp`), reasoning/vision (`llama-server.exe`), and desktop helpers run non-elevated. `llama-server.exe` binds strictly to `127.0.0.1` on an ephemeral port with a random 32-byte per-launch bearer token and `--no-webui`.
- **Zero silent cloud fallback:** Local speech, reasoning, and vision providers never silently fall back to Google Gemini or any cloud endpoint when unavailable, corrupt, or cancelled.
- **DPAPI-only credentials & zero raw content logs:** User API keys and tokens are stored using Windows DPAPI (`safeStorage`) or ignored `.env.local` in development. Raw audio, transcripts, prompts, and screenshots are excluded from default logs and never written to temporary audio/image files.
- **Pinned model provenance:** Downloaded GGUF models are strictly pinned in `packages/contracts/src/model-manifest.generated.ts` with exact byte size, SHA-256 verification, and CDN host allowlists. No arbitrary URLs or executable downloads are permitted.
- **Fail-closed release signatures:** `scripts/check-release-signatures.ps1` fails closed on missing or unsigned product executables and native libraries. Preview builds remain explicitly labeled `signed: false` until trusted Authenticode signing is active.

See [docs/threat-model.md](docs/threat-model.md) for the detailed threat model and residual limits.
