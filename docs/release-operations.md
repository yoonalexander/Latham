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

## Phase 11 Consumer Distribution & Zero-Cost Release Blockers (Added Dec 11, 2026)

See [docs/distribution.md](distribution.md) for the full Standard (~150–250 MB est.) and Offline (~700–850 MB est.) Windows NSIS edition specification.

- **Zero-cost constraint:** Releases must use free public infrastructure (GitHub Releases `<= 2 GB/asset`, Hugging Face Hub pinned revisions with mirror fallback) and zero paid mandatory services.
- **Trusted Windows Authenticode signing blocker ($0 constraint):**
  - Self-signed certificates fail SmartScreen and are **rejected** for consumer distribution.
  - **SignPath Foundation** provides $0 trusted OSS signing *only* if Latham adopts an OSI-approved open-source license, remains a public repo, and passes SignPath onboarding.
  - Commercial signing (e.g., Azure Trusted Signing or OV/EV CA) requires owner-approved budget.
  - **Status:** Public consumer distribution remains **BLOCKED** until the owner selects a source/distribution license and either qualifies for SignPath Foundation or approves paid signing.
- **Signature preflight script bug discovered (`2026-12-11`):** `scripts/check-release-signatures.ps1` currently verifies only 5 executables (`Latham.exe`, `Latham.NativeHost.exe`, `Latham.DesktopAgent.exe`, `Latham.SpeechDetector.exe`, `Latham.ImageOcr.exe`) and omits `Latham.ControlKey.exe` and `Latham.ComputerAgent.exe`. Update it before any signed release (WP 11.8).
- **Bundle & upgrade rules:** Standard and Offline installers must both bundle verified native runtimes (`transcribe.cpp` + C# helpers), support per-user non-elevated install/upgrade while preserving `%APPDATA%\Latham\` and verified `%LOCALAPPDATA%\Latham\models\`, and offer clean optional model cleanup on uninstall.
