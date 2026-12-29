# Release and service launch gates

The 0.9 channel is an unsigned Windows developer preview. Billing is disabled.
This checklist records outstanding owner/external work; local fixture tests do
not close it. Keep the name Latham and preserve local/user-key modes.

- [ ] Select distribution/contribution terms, verify ownership/notices and
  branding, and establish support/privacy contacts.
- [ ] Put the full terms and data-use notice on the download page and in the
  installer. Record any installer consent on the device so Settings can open
  ready for a command with the chosen access.
- [ ] Review managed-provider eligibility/regions/age, free/paid terms and
  retention for the actual audience; publish the resulting privacy notice.
- [ ] Provision hosting/domain/TLS, secret management/rotation and a reviewed
  production authentication/recovery policy. Keep SQLite single-instance or
  replace quota reservations with a reviewed shared transactional store.
- [ ] Review rate/abuse controls against deployment traffic. Configure enforceable
  upstream cost ceilings, alerts, external readiness and real-provider probes,
  incident shutdown, data backup/restore and revocation/deletion reconciliation.
- [ ] Acquire a trusted Windows signing identity and independent release-manifest
  public-key distribution. Sign/timestamp every product executable, rebuild
  archives/checksums, sign the final manifest and pass the signature preflight.
- [ ] Verify a real packaged HTTPS account/speech/selection/usage/cancel/delete
  flow, outages, expired credentials, request-budget exhaustion, lost replies,
  clean-machine installation and matched-version rollback.
- [ ] Run the complete regression suite and resolve or explicitly constrain
  interactive Windows focus failures. Publish exact support/evidence limits.
- [ ] Review automatic update design separately before enabling downloads or
  executable installation. Current verification tools never install updates.

No billing/payment implementation is included. Offering paid plans needs a
separate approved billing/refund/tax/support design and acceptance suite.
See [Phase 8](phase8.md) for current architecture, setup and manual rollback.
See [Phase 9](phase9.md) for protocol-3 browser consent migration, Windows
compatibility and open platform/hardware/language/accessibility acceptance.

---

## Phase 11–12 Consumer Distribution & Zero-Cost Release Blockers (Updated Dec 29, 2026)

See [docs/distribution.md](distribution.md) for the Standard (**147,843,430 B** / ~141.0 MiB measured unsigned) and Offline (**495,444,425 B** / ~472.5 MiB measured unsigned, `< 600 MB` Phase 12 gate) Windows x64 NSIS edition specification. Both installers bundle the lightweight `transcribe.cpp` speech runtime (`resources/native/speech/`) and `llama.cpp` `b13793` reasoning runtime (`resources/native/reasoning/`, verified by `scripts/check-release-signatures.ps1`) and stay well under the 2 GB NSIS and GitHub Releases per-asset limit; multi-GB reasoning `.gguf` weights remain opt-in user downloads.

- **Zero-cost constraint:** Releases use free public infrastructure (GitHub Releases `<= 2 GB/asset`, Hugging Face Hub pinned revisions with validated CDN redirects) and zero paid mandatory services.
- **Trusted Windows Authenticode signing blocker ($0 constraint):**
  - Self-signed certificates fail SmartScreen and are **rejected** for consumer distribution.
  - **SignPath Foundation** provides $0 trusted OSS signing *only* if Latham adopts an OSI-approved open-source license, remains a public repo, and passes SignPath onboarding.
  - Commercial signing (e.g., Azure Trusted Signing or OV/EV CA) requires owner-approved budget.
  - **Status:** Public consumer distribution remains **BLOCKED** until the owner selects a source/distribution license and either qualifies for SignPath Foundation or approves paid signing.
- **Signature preflight script (`scripts/check-release-signatures.ps1`) — Resolved in WP 11.8 (`c94662f`):** Now validates **all 7 product executables** (`Latham.exe`, `Latham.NativeHost.exe`, `Latham.DesktopAgent.exe`, `Latham.ComputerAgent.exe`, `Latham.ControlKey.exe`, `Latham.SpeechDetector.exe`, `Latham.ImageOcr.exe`) across `resources/app.asar.unpacked/native` or `resources/app/native` plus all unpacked `.dll`/`.node` binaries under `resources/native/speech/`, failing closed on any missing or unsigned binary (`tests/security/packaging-config.test.ts`).
- **Bundle & upgrade rules:** Standard and Offline installers both bundle verified native runtimes (`transcribe.cpp` + `koffi` + C# helpers + `THIRD-PARTY-NOTICES.txt`), install per-user without UAC (`perMachine: false`, `allowElevation: false`), clean up HKCU `com.latham.host` Chrome/Chromium/Edge native messaging keys on uninstall (`scripts/nsis/installer.nsh`), and preserve `%APPDATA%\Latham\` and `%LOCALAPPDATA%\Latham\` by default (`deleteAppDataOnUninstall: false`).

### Reproducible Release Tag & Readiness Checklist

Before tagging any public consumer release:

1. **Automated build, security, and manifest gates (passing on `wp-11-6-onboarding`):**
   - [x] `npm run check` (typecheck, 35 Vitest security/unit suites / 495 tests, production build)
   - [x] `node scripts/generate-model-manifest.mjs --check`
   - [x] `node scripts/setup-local-speech-runtime.mjs --verify` (34/34 pinned artifacts)
   - [x] `npm run package:standard` → `.test-artifacts/releases/standard/Latham-Setup-<ver>-x64.exe` + `SHA256SUMS.txt` + `release-manifest.json`
   - [x] `npm run package:offline` → `.test-artifacts/releases/offline/Latham-Offline-Setup-<ver>-x64.exe` + `SHA256SUMS.txt` + `release-manifest.json`
   - [x] `npm run verify:phase11` (hash/manifest parity, Standard `missing`/zero dev fallback, Offline `bundled` + synthetic transcription with `fetchCalls: 0`, zero temp audio files)
   - [x] `npm run speech:safety` (11/11), `npm run speech:lifecycle` (12/12), `npm run speech:cancel` (5/5)
2. **External owner & clean-hardware gates (OPEN — required before removing "unsigned preview" label):**
   - [ ] Owner selects public source/distribution license and contribution terms (`docs/decisions.md`).
   - [ ] Acquire trusted Windows Authenticode signing identity (SignPath Foundation OSS or approved commercial CA), sign/timestamp all 7 `.exe` files, unpacked `.dll`/`.node` binaries, and both NSIS installers, regenerate `SHA256SUMS.txt` + signed `release-manifest.json`, and pass `scripts/check-release-signatures.ps1`.
   - [ ] Execute clean Windows 10/11 VM install, online onboarding download, upgrade-in-place, uninstall, and air-gapped Offline installation + voice dictation (`docs/evaluation.md` WP 11.10).
   - [ ] Execute and record owner physical-microphone accuracy & noise-floor acceptance (`docs/evaluation.md` WP 11.2 / 11.10).

## SignPath Foundation OSS Signing Readiness (WP 15.2)

- **Eligibility:** Latham is licensed under **Apache-2.0** (`LICENSE`, `package.json`), an OSI-approved open-source license eligible for SignPath Foundation's `$0` OSS signing program.
- **Required artifact inventory** (enforced identically by `scripts/sign-release.ps1` and `scripts/check-release-signatures.ps1`):
  1. `Latham.exe`
  2. 6 native C# helpers under `resources/app.asar.unpacked/native/` (or `resources/app/native/`): `Latham.NativeHost.exe`, `Latham.DesktopAgent.exe`, `Latham.ComputerAgent.exe`, `Latham.ControlKey.exe`, `Latham.SpeechDetector.exe`, `Latham.ImageOcr.exe`
  3. All `.dll` and `.node` binaries under `resources/native/speech/`
  4. `resources/native/reasoning/llama-server.exe` and all `.dll` binaries under `resources/native/reasoning/`
  5. Optional `-InstallerPath` (`Latham-Setup-0.9.0-x64.exe` / `Latham-Offline-Setup-0.9.0-x64.exe`)
- **CI / operator invocation:**
  - Dry-run inventory validation: `powershell.exe -NoProfile -File scripts/sign-release.ps1 -PackageDirectory <win-unpacked> -InstallerPath <installer.exe> -DryRun`
  - Real signing (with RFC-3161 SHA-256 timestamp + mandatory fail-closed post-sign `check-release-signatures.ps1`): supply `-PublisherThumbprint <40-hex>` (and optional `-PfxPath`, reading password strictly from `env:LATHAM_SIGNING_PFX_PASSWORD`). Never self-sign or bypass SmartScreen.
- **Current status:** `signed: false` — live trusted certificate provisioning (SignPath Foundation OSS application/approval) and clean Windows 11 VM SmartScreen verification remain **open external gates**.

## Ed25519 Release Manifests & Reproducible CI Builds (WP 15.3)

- **Manifest module:** `apps/desktop/src/main/release-manifest.ts` (Node-only `node:crypto`, zero external dependencies) exports `canonicalizeReleasePayload()`, `signReleaseManifest()`, `verifyReleaseManifest()`, `verifyReleaseDirectoryFiles()`, and `PINNED_RELEASE_PUBLIC_KEYS` (intentionally empty `{}` until the owner provisions an offline Ed25519 key so unprovisioned builds fail closed with `release_key_untrusted`).
- **CLI sign/verify tools:** `scripts/sign-release-manifest.mjs` (reads `env:LATHAM_RELEASE_SIGNING_KEY_PEM` or `--key-file`) and `scripts/verify-release-manifest.mjs` (verifies Ed25519 signature + disk SHA-256 + byte size; exits non-zero on failure).
- **CI workflow:** `.github/workflows/release.yml` runs on `windows-latest` with Node 22 and `npm ci`, checks `npm run check` + `node scripts/generate-model-manifest.mjs --check`, blocks unsigned tagged (`v*`) releases, packages Standard & Offline installers, invokes `scripts/sign-release.ps1` + `scripts/check-release-signatures.ps1` when signing secrets are provisioned, and signs Ed25519 manifests when `LATHAM_RELEASE_SIGNING_KEY_PEM` + `LATHAM_RELEASE_KEY_ID` are configured.
- **Offline key custody & rotation:** Generate the production Ed25519 keypair offline (never commit private keys or test keys). Store the encrypted backup offline, scope the private key strictly to protected GitHub release-environment secrets, and pin the corresponding public key under a dated `keyId` (e.g., `prod-2026-01`) in `PINNED_RELEASE_PUBLIC_KEYS`. Rotate by shipping one release trusting both old and new `keyId`s before retiring the old `keyId`.

## Opt-In Dual-Signature Updates & Safe Rollback (WP 15.4)

- **Verifier module:** `apps/desktop/src/main/update-checker.ts` enforces strict opt-in (`optIn !== true` -> `disabled`), Ed25519 manifest signature verification, `signed === true`, edition match, anti-downgrade semver check, explicit `userApproved === true`, uncertain-recovery block (`uncertainRecoveryActive === true` -> `update_blocked_uncertain_recovery`), exact installer SHA-256 + byte size check, and timestamped Windows Authenticode verification (`update_authenticode_invalid`).
- **State preservation & manual rollback:** Updates never run silently and never clear or overwrite `uncertain: true` recovery state, user settings, permissions/denials, DPAPI credentials, or `%LOCALAPPDATA%\Latham\models`. Manual rollback reinstalls a previously verified installer of the same edition while preserving user data directories.

## Release Candidate Verification Gate & Clean-VM Runbook (WP 15.5)

- **Automated RC gate:** `npm run verify:rc` (`scripts/verify-release-candidate.mjs`) enforces `SHA256SUMS.txt` + `release-manifest.json` parity, Offline `< 600 MB`, `THIRD-PARTY-NOTICES.txt` + `edition.json`, zero `Latham.NativeFixture.exe`, `sign-release.ps1 -DryRun` inventory completeness (45 targets/edition), `signed === true`, `release-manifest.signed.json`, and `check-release-signatures.ps1`.
- **Preview check only:** `node scripts/verify-release-candidate.mjs --allow-unsigned-preview` validates non-signature invariants on unsigned local preview builds (never waives signing for tagged releases).
- **Clean-VM matrix:** See [Evaluation §Phase 15.5](evaluation.md#phase-155--release-candidate-verification--clean-vm-certification-runbook-2026-12-29).
