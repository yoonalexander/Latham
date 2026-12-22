# Repository Guidelines

## Project Structure & Module Organization

Latham is a Windows-first Electron/React/TypeScript assistant with npm workspaces.

- `apps/desktop/src/`: Electron main, preload, and renderer UI/static assets.
- `apps/chrome-extension/`: Manifest V3 permissions and scoped DOM operations.
- `packages/`: shared contracts, orchestration, observations, actions, decisions, speech, and deferred planning.
- `services/windows-helper/`: C# Chrome relay, UIA agent, and speech detectors.
- `tests/`: security/boundary tests, Electron integration tests, and controlled fixtures.
- `scripts/` builds/packages; `docs/` records architecture and evidence. Generated output belongs in ignored `dist/` and `.test-artifacts/`.

## Build, Test, and Development Commands

Use Windows and Node.js 22+. Run from the repository root:

- `npm ci`: install locked dependencies.
- `npm run setup:electron`: prepare the pinned Electron runtime.
- `npm run dev`: build desktop/native components, then launch; `npm start` runs the existing build.
- `npm run check`: typecheck, run Vitest, and build.
- `npm run setup:browser`: prepare integration browsers.
- `npm run evaluate`: typecheck, unit tests, and Playwright integration flows.
- `npm run package:preview`: create local unsigned Windows/extension ZIPs and checksums.

## Coding Style & Naming Conventions

Follow adjacent code: two-space TypeScript indentation, four-space C# indentation, double-quoted TypeScript strings, semicolons, camelCase TypeScript functions/variables, and PascalCase types/components/C# methods. Preserve strict TypeScript settings and runtime IPC validation. Use kebab-case filenames where established, such as `provider-store.ts`. No formatter or linter is configured; avoid unrelated reformatting.

## Testing Guidelines

Vitest discovers `tests/security/**/*.test.ts`; Playwright uses `tests/e2e/*.spec.ts`. Add focused behavior tests for changed policy, cancellation, provider, or adapter logic. Run one suite with `npm test -- tests/security/setup.test.ts`. No numeric coverage threshold is configured.

Native integration tests require an interactive Windows desktop and run serially. Report focus failures and skipped checks explicitly. For acceptance work, read `docs/evaluation.md` and distinguish fixture, live-provider, physical-microphone, and packaged evidence.

## Engineering workflow

- Treat the product owner and external technical lead as the sources of task authorization.
- Work only on the explicitly assigned task.
- Read `AGENTS.md` and relevant specifications before implementation.
- Use the roadmap and technical documentation as the authoritative source of requirements.
- Retrieve only relevant documentation and source files rather than loading the entire repository unnecessarily.
- Prefer small, independently testable and reversible changes.
- Avoid unrelated refactoring, scope expansion and unnecessary dependencies.
- Reuse existing architecture and functionality.
- Escalate architectural conflicts rather than silently overriding approved decisions.
- Remain within the approved $0 additional budget.

## Local code navigation

Agents and subagents should prefer Graphify before broad searches for architecture, symbols, dependencies and change impact. Skip it for localized work. From this worktree's root, run `graphify update .` before first use, after branch switches or relevant edits (including uncommitted changes), and whenever freshness is uncertain. It checks the source manifest incrementally. Reuse unchanged results across queries and agents. Never copy graphs between worktrees. If off PATH, use `& "$HOME\.local\bin\graphify.exe"`.

Prefer `graphify path A B` for traces. For discovery use `graphify query "symbol" --depth 1 --budget 500` (soft limit). Read only needed snippets and verify against source before editing. Fall back to targeted search for gaps, errors or cheaper lookups. Avoid loading graph.json or GRAPH_REPORT.md wholesale, semantic extraction, forced rebuilds and extra agents for discovery.

## Implementation lifecycle

For every assigned task:

1. Inspect relevant code and documentation.
2. Establish the current baseline.
3. Implement the assigned scope.
4. Add or update appropriate tests.
5. Run relevant regression and security checks.
6. Update affected documentation and task statuses.
7. Review the changes for defects and unintended behavior.
8. Commit and push completed changes.
9. Stop and await technical lead review.

Do not automatically proceed to subsequent roadmap tasks.

## Verification

- Never fabricate test results, benchmarks or implementation status.
- Distinguish implementation from verification.
- Mark blocked or partially verified work accurately.
- Preserve existing acceptance gates.
- Do not weaken tests or security requirements to achieve passing results.
- Require explicit authorization for major architectural changes.

## Completion report

Keep completion reports concise and include:

- Task ID and status.
- Commit SHA.
- Summary of changes.
- Changed files.
- Tests and verification results.
- Known limitations and blockers.
- Decisions made without explicit guidance.
- Recommended next task.

## Project management

- The [roadmap](roadmap.md) owns sequence, unique task IDs and task status. Detailed technical requirements live in the relevant specification (for Phase 11, [docs/phase11.md](docs/phase11.md)) and should be linked rather than duplicated across documents.
- Tasks are sized as small, independently testable and reviewable increments with unique IDs and explicit dependencies. A completed task is not permission to start the next one.
- Maintain [docs/handoff.md](docs/handoff.md) as a concise record of current development state, outstanding blockers and the next eligible task. Update it when task status changes.

## Commit & Pull Request Guidelines

Use concise imperative subjects matching history, for example `Implement Phase 4 opt-in hands-free sessions`. Keep commits focused on the assigned task. PRs should describe behavior, link relevant issues/design sections, list validation and limitations, and include screenshots for UI changes. Commit and push completed assigned work, then stop and await review; do not continue into subsequent tasks.

## Security, Cost & Consumer-Ready Architecture Boundaries

Before changing permissions, IPC, dictation, speech, packaging, or execution, read `Latham_Design_Document.md`, `docs/threat-model.md`, and the Phase 11 specifications (`docs/phase11.md`, `docs/model-management.md`, `docs/onboarding.md`, `docs/distribution.md`).

- **Authority & safety:** Preserve explicit microphone activation, field binding, independent Stop (`Ctrl+Alt+.`), and verified results. Keep credentials in DPAPI/ignored `.env.local` and raw audio/transcripts out of logs. Never silently fall back from local processing to cloud processing.
- **Independent providers:** Preserve or build toward independent speech recognition and AI reasoning selection so deterministic local commands require no reasoning model or API key.
- **Zero-cost & consumer-ready constraint:** Do not introduce paid mandatory APIs, paid hosting, paid dependencies, or subscriptions. Ordinary consumer usage must never require terminal commands, Python, PyTorch, Git, manual Ollama setup, or manual model file placement.
- **Model & binary provenance:** Never download or execute arbitrary URLs. All downloaded models must be pinned in a trusted/authenticated manifest and verified via SHA-256 and exact byte size before atomic installation; keep native ASR runtimes isolated in child processes with zero temporary audio files.
- **Evidence & provenance:** Reference-app code remains separate; record all installed and researched library/model provenance in `docs/dependencies.md`. Do not mark hardware-dependent or clean-machine features verified without actual recorded evidence in `docs/evaluation.md`. Handy/`transcribe.cpp` and Cohere Transcribe 2 Nano integration are planned (Design 6.1.1 / Phase 11), not yet implemented.
