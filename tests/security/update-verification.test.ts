import { describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signReleaseManifest, type ReleaseManifestPayload } from "../../apps/desktop/src/main/release-manifest";
import {
  compareSemver,
  evaluateUpdateManifest,
  verifyUpdateBeforeLaunch
} from "../../apps/desktop/src/main/update-checker";

describe("WP 15.4 opt-in dual-signature update verification & safe rollback", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  const keyId = "prod-2026-01";
  const trusted = { [keyId]: publicKey };
  const thumbprint = "0123456789ABCDEF0123456789ABCDEF01234567";
  const installerBytes = Buffer.from("signed-installer-payload");
  const installerSha256 = createHash("sha256").update(installerBytes).digest("hex");

  function payload(overrides: Partial<ReleaseManifestPayload> = {}): ReleaseManifestPayload {
    return {
      version: "0.9.1",
      edition: "standard",
      platform: "win32-x64",
      signed: true,
      autoUpdate: false,
      publishedAt: "2026-12-29T00:00:00.000Z",
      files: [{ name: "Latham-Setup-0.9.1-x64.exe", bytes: installerBytes.length, sha256: installerSha256 }],
      ...overrides
    };
  }

  it("compares semver strictly by numeric major.minor.patch", () => {
    expect(compareSemver("0.9.0", "0.9.0")).toBe(0);
    expect(compareSemver("0.9.1", "0.9.0")).toBe(1);
    expect(compareSemver("0.10.0", "0.9.9")).toBe(1);
    expect(compareSemver("0.8.9", "0.9.0")).toBe(-1);
  });

  it("returns disabled when opt-in is false and enforces signature/signed/edition/downgrade checks", () => {
    const valid = signReleaseManifest(payload(), privateKey, keyId);
    expect(
      evaluateUpdateManifest({
        optIn: false,
        currentVersion: "0.9.0",
        currentEdition: "standard",
        rawManifest: valid,
        trustedPublicKeys: trusted
      })
    ).toEqual({ status: "disabled" });

    expect(
      evaluateUpdateManifest({
        optIn: true,
        currentVersion: "0.9.0",
        currentEdition: "standard",
        rawManifest: { ...valid, signature: Buffer.from("bad").toString("base64") },
        trustedPublicKeys: trusted
      })
    ).toEqual({ status: "rejected", error: "release_signature_invalid" });

    const unsigned = signReleaseManifest(payload({ signed: false }), privateKey, keyId);
    expect(
      evaluateUpdateManifest({
        optIn: true,
        currentVersion: "0.9.0",
        currentEdition: "standard",
        rawManifest: unsigned,
        trustedPublicKeys: trusted
      })
    ).toEqual({ status: "rejected", error: "update_unsigned_manifest" });

    expect(
      evaluateUpdateManifest({
        optIn: true,
        currentVersion: "0.9.0",
        currentEdition: "offline",
        rawManifest: valid,
        trustedPublicKeys: trusted
      })
    ).toEqual({ status: "rejected", error: "update_edition_mismatch" });

    expect(
      evaluateUpdateManifest({
        optIn: true,
        currentVersion: "0.9.1",
        currentEdition: "standard",
        rawManifest: valid,
        trustedPublicKeys: trusted
      })
    ).toEqual({ status: "up_to_date" });

    const older = signReleaseManifest(payload({ version: "0.8.9" }), privateKey, keyId);
    expect(
      evaluateUpdateManifest({
        optIn: true,
        currentVersion: "0.9.0",
        currentEdition: "standard",
        rawManifest: older,
        trustedPublicKeys: trusted
      })
    ).toEqual({ status: "rejected", error: "update_downgrade_rejected" });

    expect(
      evaluateUpdateManifest({
        optIn: true,
        currentVersion: "0.9.0",
        currentEdition: "standard",
        rawManifest: valid,
        trustedPublicKeys: trusted
      })
    ).toEqual({ status: "available", manifest: valid });
  });

  it("enforces user approval, blocks uncertain recovery, verifies hash + Authenticode, and preserves user state untouched", async () => {
    const temp = mkdtempSync(join(tmpdir(), "latham-update-verify-"));
    try {
      const computerJsonPath = join(temp, "computer.json");
      const originalComputerState = JSON.stringify({ uncertain: true, deniedApps: ["1password.exe"] });
      writeFileSync(computerJsonPath, originalComputerState);
      writeFileSync(join(temp, "Latham-Setup-0.9.1-x64.exe"), installerBytes);

      const manifest = signReleaseManifest(payload(), privateKey, keyId);

      // No silent install without explicit approval.
      expect(
        await verifyUpdateBeforeLaunch({
          manifest,
          installerDirectory: temp,
          userApproved: false,
          uncertainRecoveryActive: false,
          publisherThumbprint: thumbprint,
          verifyAuthenticode: async () => true
        })
      ).toEqual({ ok: false, error: "update_approval_required" });

      // Never overwrite or proceed during uncertain: true recovery state.
      expect(
        await verifyUpdateBeforeLaunch({
          manifest,
          installerDirectory: temp,
          userApproved: true,
          uncertainRecoveryActive: true,
          publisherThumbprint: thumbprint,
          verifyAuthenticode: async () => true
        })
      ).toEqual({ ok: false, error: "update_blocked_uncertain_recovery" });
      expect(readFileSync(computerJsonPath, "utf8")).toBe(originalComputerState);

      // Rejects invalid Authenticode signature even when Ed25519 + hash pass.
      expect(
        await verifyUpdateBeforeLaunch({
          manifest,
          installerDirectory: temp,
          userApproved: true,
          uncertainRecoveryActive: false,
          publisherThumbprint: thumbprint,
          verifyAuthenticode: async () => false
        })
      ).toEqual({ ok: false, error: "update_authenticode_invalid" });

      // Succeeds only when every check passes; user state stays byte-for-byte untouched.
      expect(
        await verifyUpdateBeforeLaunch({
          manifest,
          installerDirectory: temp,
          userApproved: true,
          uncertainRecoveryActive: false,
          publisherThumbprint: thumbprint,
          verifyAuthenticode: async () => true
        })
      ).toEqual({
        ok: true,
        installerPath: join(temp, "Latham-Setup-0.9.1-x64.exe"),
        version: "0.9.1"
      });
      expect(readFileSync(computerJsonPath, "utf8")).toBe(originalComputerState);

      // Rejects corrupted installer on disk.
      writeFileSync(join(temp, "Latham-Setup-0.9.1-x64.exe"), Buffer.from("tampered-installer-payload!"));
      expect(
        await verifyUpdateBeforeLaunch({
          manifest,
          installerDirectory: temp,
          userApproved: true,
          uncertainRecoveryActive: false,
          publisherThumbprint: thumbprint,
          verifyAuthenticode: async () => true
        })
      ).toEqual({ ok: false, error: "update_hash_mismatch" });
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
