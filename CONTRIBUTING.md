# Contributing to Latham

Thank you for your interest in contributing to Latham!

## License & Inbound Contributions

Latham is licensed under the **Apache License, Version 2.0** ([LICENSE](LICENSE)).

Under **Section 5 (Submission of Contributions)** of the Apache License 2.0, unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in Latham shall be under the terms and conditions of the Apache License 2.0, without any additional terms or conditions.

## Core Engineering & Security Boundaries

All contributions must preserve Latham's core constraints (see [AGENTS.md](AGENTS.md)):
- **Independent implementation:** Do not copy source code, prompts, assets, or binaries from reference applications. Document any new library or model provenance in [docs/dependencies.md](docs/dependencies.md) and [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
- **Zero-cost constraint:** Do not introduce mandatory paid APIs, paid hosting, paid dependencies, or subscriptions.
- **Consumer-ready UX:** Ordinary user workflows must never require terminal commands, Python, PyTorch, Git, manual Ollama setup, or manual model file placement.
- **Privacy & safety:** Preserve explicit microphone activation, independent Stop (`Ctrl+Alt+.`), DPAPI-only credential storage, zero raw audio/transcript/screenshot logging, zero temporary audio/image files, and zero silent local-to-cloud fallback.
- **Model & binary provenance:** Never download or execute arbitrary URLs. All downloaded models must be pinned in the embedded manifest and verified via exact byte size and SHA-256 hash.

## Coding Style

- TypeScript: 2-space indentation, double-quoted strings, semicolons, strict TypeScript types, runtime IPC validation.
- C#: 4-space indentation, PascalCase methods/types.
- Keep pull requests small, focused, and independently testable. Avoid unrelated refactoring.

## Verification

Before submitting a pull request, run from the repository root on Windows (Node.js 22+):

```powershell
npm run check
node scripts/generate-model-manifest.mjs --check
git diff --check
```

Report exact test outcomes honestly and distinguish fixture, live-provider, physical-microphone, and packaged evidence. Never commit binaries, `.gguf` weights, `.env.local`, or `.test-artifacts/`.
