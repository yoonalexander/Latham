import { describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PINNED_RELEASE_PUBLIC_KEYS,
  signReleaseManifest,
  verifyReleaseDirectoryFiles,
  verifyReleaseManifest,
  type ReleaseManifestPayload
} from "../../apps/desktop/src/main/release-manifest";

describe("WP 15.3 Ed25519 signed release manifests & tamper detection", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  const otherKey = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  const keyId = "prod-2026-01";
  const trusted = { [keyId]: publicKey };

  const sampleBytes = Buffer.from("synthetic-installer-payload");
  const sampleSha256 = createHash("sha256").update(sampleBytes).digest("hex");

  function basePayload(): ReleaseManifestPayload {
    return {
      version: "0.9.1",
      edition: "standard",
      platform: "win32-x64",
      signed: true,
      autoUpdate: false,
      publishedAt: "2026-12-29T00:00:00.000Z",
      files: [{ name: "Latham-Setup-0.9.1-x64.exe", bytes: sampleBytes.length, sha256: sampleSha256 }]
    };
  }

  it("verifies a valid signed manifest and matching release file on disk", async () => {
    const temp = mkdtempSync(join(tmpdir(), "latham-manifest-ok-"));
    try {
      writeFileSync(join(temp, "Latham-Setup-0.9.1-x64.exe"), sampleBytes);
      const signed = signReleaseManifest(basePayload(), privateKey, keyId);
      const verified = verifyReleaseManifest(signed, trusted);
      expect(verified.ok).toBe(true);
      if (verified.ok) {
        expect(await verifyReleaseDirectoryFiles(verified.manifest, temp)).toEqual({ ok: true });
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it("fails closed under unprovisioned default PINNED_RELEASE_PUBLIC_KEYS", () => {
    expect(Object.keys(PINNED_RELEASE_PUBLIC_KEYS)).toEqual([]);
    const signed = signReleaseManifest(basePayload(), privateKey, keyId);
    expect(verifyReleaseManifest(signed)).toEqual({ ok: false, error: "release_key_untrusted" });
  });

  it("rejects tampered version, SHA-256, byte count, wrong keyId, wrong public key, non-ed25519 algorithm, and traversal filename", () => {
    const signed = signReleaseManifest(basePayload(), privateKey, keyId);

    expect(
      verifyReleaseManifest({ ...signed, payload: { ...signed.payload, version: "9.9.9" } }, trusted)
    ).toEqual({ ok: false, error: "release_signature_invalid" });

    expect(
      verifyReleaseManifest(
        {
          ...signed,
          payload: {
            ...signed.payload,
            files: [{ ...signed.payload.files[0]!, sha256: "0".repeat(64) }]
          }
        },
        trusted
      )
    ).toEqual({ ok: false, error: "release_signature_invalid" });

    expect(
      verifyReleaseManifest(
        {
          ...signed,
          payload: {
            ...signed.payload,
            files: [{ ...signed.payload.files[0]!, bytes: sampleBytes.length + 1 }]
          }
        },
        trusted
      )
    ).toEqual({ ok: false, error: "release_signature_invalid" });

    expect(verifyReleaseManifest({ ...signed, keyId: "unknown-key" }, trusted)).toEqual({
      ok: false,
      error: "release_key_untrusted"
    });

    expect(verifyReleaseManifest(signed, { [keyId]: otherKey.publicKey })).toEqual({
      ok: false,
      error: "release_signature_invalid"
    });

    expect(verifyReleaseManifest({ ...signed, algorithm: "rsa" }, trusted)).toEqual({
      ok: false,
      error: "release_algorithm_unsupported"
    });

    const traversalSigned = signReleaseManifest(
      {
        ...basePayload(),
        files: [{ name: "safe.exe", bytes: sampleBytes.length, sha256: sampleSha256 }]
      },
      privateKey,
      keyId
    );
    expect(
      verifyReleaseManifest(
        {
          ...traversalSigned,
          payload: {
            ...traversalSigned.payload,
            files: [{ name: "../evil.exe", bytes: sampleBytes.length, sha256: sampleSha256 }]
          }
        },
        trusted
      )
    ).toEqual({ ok: false, error: "release_filename_invalid" });
  });

  it("rejects missing and corrupted files on disk", async () => {
    const temp = mkdtempSync(join(tmpdir(), "latham-manifest-disk-"));
    try {
      const signed = signReleaseManifest(basePayload(), privateKey, keyId);
      expect(await verifyReleaseDirectoryFiles(signed, temp)).toEqual({
        ok: false,
        error: "release_file_missing"
      });

      writeFileSync(join(temp, "Latham-Setup-0.9.1-x64.exe"), Buffer.from("corrupted-installer-payload"));
      expect(await verifyReleaseDirectoryFiles(signed, temp)).toEqual({
        ok: false,
        error: "release_sha256_mismatch"
      });
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
