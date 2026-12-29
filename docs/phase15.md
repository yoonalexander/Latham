# Phase 15 — Trusted Public Distribution & Release Operations

**Status:** `WP 15.1, 15.3 & 15.4 complete — reviewed; WP 15.2 & 15.5 partially verified — reviewed; WP 15.6 deferred (owner decision — $0 budget)` (external cert/key/clean-VM gates open)
**Dependencies:** WP 11.11 (security, privacy, and dependency provenance review), WP 11.12 (documentation alignment), WP 11.10 clean-VM acceptance, and explicit Owner decisions on licensing, code signing, and optional hosting budget.
**Related documents:** [Roadmap](../roadmap.md), [Release Operations](release-operations.md), [Distribution](distribution.md), [Phase 8 Managed AI](phase8.md), [Threat Model](threat-model.md), [Decisions](decisions.md), [Evaluation](evaluation.md).
**Execution model:** Work is authorized, implemented, and reviewed one work package at a time under [AGENTS.md](../AGENTS.md). Detailed technical contracts live here; [roadmap.md](../roadmap.md) owns sequence and status.

---

## 1. Objective

Transition Latham from unsigned developer/consumer previews to a trusted, verifiable public Windows release channel with settled legal/licensing governance, trusted Authenticode code signing, Ed25519-signed release manifests, safe opt-in in-app updates, full signed-RC clean-machine certification, and—strictly if approved by the owner—an optional hosted managed-AI service launch.

### Entry Gates
- Phase 11 software implementation and WP 11.11 security/dependency review are complete.
- Owner decisions recorded in `docs/decisions.md` for source/distribution license, signing method/budget, and whether hosted managed AI is authorized.
- Local and BYOK modes remain 100% independent of any hosted service.

### Work Package Dependency Graph

```text
15.1 Owner Legal, Licensing & Privacy Governance
  |
  +---> 15.2 Trusted Windows Authenticode Signing Pipeline
          |
          +---> 15.3 Signed Release Manifests & Reproducible CI Builds
                  |
                  +---> 15.4 Verified Opt-In In-App Updates & Safe Rollback
                          |
                          +---> 15.5 Clean-Machine Release Candidate Certification

15.6 Optional Hosted Managed AI Launch  [strictly owner-gated on hosting budget]
```

---

## 2. Work Packages

### WP 15.1 — Owner Legal, Licensing & Privacy Governance
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-15-release-operations`). Owner decisions recorded in `docs/decisions.md`: **Apache-2.0** license (`LICENSE`, `package.json`, shipped in `scripts/package-installer.mjs` `extraResources`), **SignPath Foundation OSS** signing target (`signed: false` until cert provisioned), and **WP 15.6 deferred/disabled**. Added `SECURITY.md`, `PRIVACY.md`, `CONTRIBUTING.md`, and `tests/security/release-governance.test.ts`.
- **Dependencies:** WP 11.11.
- **Objective:** Record authoritative owner decisions required for public distribution, external contributions, and user-facing privacy disclosures.
- **Scope:**
  - Record source and binary distribution license choice in `docs/decisions.md` (and root `LICENSE` if applicable).
  - Publish contributor terms, privacy policy (accurately covering local-only, BYOK cloud, and optional managed modes), and `SECURITY.md` vulnerability disclosure guidance.
  - Complete final third-party license/notice compliance review (`THIRD-PARTY-NOTICES.txt` and `docs/dependencies.md`).
- **Acceptance criteria:** Owner sign-off recorded for license, privacy policy, and contributor terms; `SECURITY.md` and notices match shipped dependencies and model provenance.
- **Known risks:** SignPath Foundation `$0` OSS signing requires an OSI-approved open-source license decision.

### WP 15.2 — Trusted Windows Authenticode Signing Pipeline
- **Status:** `Partially verified — reviewed` (2026-12-29; branch `phase-15-release-operations`). Added fail-closed `scripts/sign-release.ps1` (`-DryRun`, `env:LATHAM_SIGNING_PFX_PASSWORD`, RFC-3161 SHA-256 timestamp, mandatory post-sign `check-release-signatures.ps1`), extended `scripts/check-release-signatures.ps1` with optional `-InstallerPath`, added `tests/security/release-signing.test.ts` (3/3), and documented SignPath Foundation OSS readiness in `docs/release-operations.md`. Keeping `signed: false`; live trusted certificate provisioning & clean-VM SmartScreen remain open external gates.
- **Dependencies:** `15.1`.
- **Objective:** Sign and timestamp every shipped Windows executable, native library, and NSIS installer with a trusted Authenticode certificate.
- **Scope:**
  - Provision signing via SignPath Foundation OSS (`$0`, if OSI-licensed) or an owner-approved commercial CA certificate.
  - Sign and RFC-3161 timestamp all 7 shipped `.exe` helpers, unpacked `.dll` / `.node` native binaries (including any Phase 12 `llama-server` artifacts if bundled), and both Standard and Offline NSIS installers.
  - Run `scripts/check-release-signatures.ps1` as a fail-closed release gate.
  - Verify SmartScreen behavior on a clean Windows 11 VM (and document expected reputation ramp if newly issued OV/OSS cert).
- **Acceptance criteria:** `scripts/check-release-signatures.ps1` exits 0 with valid trusted signatures and RFC-3161 timestamps on every artifact; clean Windows 11 VM confirms valid publisher identity with no broken signature warnings.
- **Known risks:** Private key custody and CI secret scoping; new certificates may still accrue SmartScreen reputation over initial downloads.

### WP 15.3 — Signed Release Manifests & Reproducible CI Builds
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-15-release-operations`). Added Node-only `apps/desktop/src/main/release-manifest.ts` (`PINNED_RELEASE_PUBLIC_KEYS = {}` failing closed until owner provisions offline Ed25519 key), CLI `scripts/sign-release-manifest.mjs` & `scripts/verify-release-manifest.mjs`, `.github/workflows/release.yml` (blocks unsigned `v*` tags), `tests/security/release-manifest.test.ts` (4/4), and key-custody/rotation docs in `docs/release-operations.md`.
- **Dependencies:** `15.2`.
- **Objective:** Publish cryptographically verifiable, tamper-evident release artifacts from CI.
- **Scope:**
  - Automate release builds producing Standard/Offline NSIS installers, `SHA256SUMS.txt`, and Ed25519-signed `release-manifest.json` on GitHub Releases.
  - Pin the embedded Ed25519 release-verification public key in the client build (with documented key-rotation procedure).
  - Document reproducible build inputs, pinned toolchains, and CI artifact provenance.
- **Acceptance criteria:** Independent verifier validates both `SHA256SUMS.txt` and Ed25519 signature of `release-manifest.json` against the pinned public key; tampered manifests or mismatched installer hashes fail verification closed.
- **Known risks:** Ed25519 signing key compromise or loss without an offline backup/rotation plan.

### WP 15.4 — Verified Opt-In In-App Updates & Safe Rollback
- **Status:** `Complete — reviewed` (2026-12-29; branch `phase-15-release-operations`). Added `apps/desktop/src/main/update-checker.ts` (`compareSemver`, `evaluateUpdateManifest`, `verifyUpdateBeforeLaunch`) requiring opt-in, Ed25519 signature, `signed: true`, edition match, anti-downgrade, `userApproved: true`, `!uncertainRecoveryActive`, disk SHA-256/bytes, and timestamped Authenticode signature. Added `tests/security/update-verification.test.ts` (3/3) and documented rollback/preservation invariants in `docs/release-operations.md`.
- **Dependencies:** `15.3`.
- **Objective:** Deliver safe, user-approved updates that preserve user data, DPAPI keys, models, and safety recovery state.
- **Scope:**
  - Require **both** valid Ed25519 manifest signature verification **and** valid Windows Authenticode installer signature verification before offering or launching an update.
  - Keep updates strictly opt-in; never auto-install silently without explicit user approval.
  - Never overwrite or clear `uncertain: true` / `needsReview` recovery state during update checks or installation.
  - Preserve user settings, permissions/denials, DPAPI credentials, and installed local models across upgrades and rollbacks.
- **Acceptance criteria:** Update tests reject missing/invalid Ed25519 signature, missing/invalid Authenticode signature, or downgraded version manifests; upgrades preserve settings, DPAPI keys, models, and `uncertain: true` flags; manual rollback path verified.
- **Known risks:** Interrupted installer rollback leaving mismatched helper versions between app and native-messaging host.

### WP 15.5 — Clean-Machine Release Candidate Certification
- **Status:** `Partially verified — reviewed` (2026-12-29; branch `phase-15-release-operations`). Added `scripts/verify-release-candidate.mjs` (`npm run verify:rc`). Strict mode fails closed (`exit 1`: `rc_unsigned_blocked`, `rc_signed_manifest_missing`, `rc_thumbprint_missing`); `--allow-unsigned-preview` passes both Standard (`147,843,430 B`, 45 signing targets) and Offline (`495,444,425 B`, `< 600 MB`, 45 signing targets). Clean Windows 10/11 VM signed-RC certification runbook published in `docs/evaluation.md` and `docs/release-operations.md`; live cert/key provisioning & clean-VM execution remain open external gates.
- **Dependencies:** `15.4` and WP 11.10.
- **Objective:** Certify the signed release candidate on clean Windows 10 and Windows 11 environments before public tagging.
- **Scope:**
  - Execute the full signed-RC matrix on clean Windows 10 and Windows 11 VMs:
    - Standard online install, onboarding, model download, and voice command
    - Offline air-gapped install, onboarding, and immediate local command
    - Upgrade over prior release preserving state/models
    - Clean uninstall and optional user-data cleanup
    - Physical-microphone verification and Stop cancellation
  - Record final RC hashes, signatures, test logs, and known limits in `docs/evaluation.md` and `docs/release-operations.md`.
- **Acceptance criteria:** All clean-VM Standard, Offline, upgrade, uninstall, and physical-microphone RC checks pass on signed artifacts with zero critical/high regressions.
- **Known risks:** Hardware/VM availability and last-minute antivirus false positives on freshly signed binaries.

### WP 15.6 — Optional Hosted Managed AI Launch
- **Status:** `Deferred (owner decision — $0 budget)` *(local and BYOK modes remain 100% independent)*
- **Dependencies:** `15.1` + explicit owner approval of hosting/infrastructure budget (extends [Phase 8](phase8.md)).
- **Objective:** Operate an optional Latham-hosted managed AI service without creating any dependency for local or BYOK users.
- **Scope:**
  - Provision production HTTPS/TLS backend with server-only credentials, authentication, transactional quota/budget store, secret rotation, strict cost ceilings, and abuse/rate limits.
  - Implement monitoring, incident runbooks, backup verification, and account/data deletion reconciliation.
  - Validate packaged desktop app against live HTTPS managed endpoints.
  - Guarantee local and BYOK modes remain 100% independent with zero silent fallback to managed hosting.
- **Acceptance criteria:** Live HTTPS acceptance, quota enforcement, rate limiting, secret rotation, cost ceiling alerts, and deletion reconciliation pass; disabling/unreaching the managed backend has zero impact on local or BYOK users.
- **Known risks:** Ongoing hosting/API costs, abuse/DDoS exposure, and data-retention compliance obligations. Do not begin until owner explicitly approves budget and scope.

---

## 3. Release Governance & Security Boundaries

- Fail closed on missing, expired, untrusted, or tampered signatures (both Authenticode and Ed25519 manifest).
- Never silently install updates or silently alter user privacy/provider choices.
- Never clear `uncertain: true` recovery state during upgrades or rollbacks.
- Keep local and BYOK modes completely independent of optional hosted services.
- Never remove "preview / unsigned" disclaimers until WP 15.2 and WP 15.5 evidence is recorded.
