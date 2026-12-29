import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import {
  PINNED_RELEASE_PUBLIC_KEYS,
  verifyReleaseDirectoryFiles,
  verifyReleaseManifest,
  type SignedReleaseManifest
} from "./release-manifest";

const execFileAsync = promisify(execFile);

export type UpdateEvaluationResult =
  | { status: "disabled" }
  | { status: "up_to_date" }
  | { status: "available"; manifest: SignedReleaseManifest }
  | { status: "rejected"; error: string };

export type UpdateLaunchVerificationResult =
  | { ok: true; installerPath: string; version: string }
  | { ok: false; error: string };

const SEMVER_NUMERIC = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;
const THUMBPRINT_PATTERN = /^[A-Fa-f0-9]{40}$/;

export function compareSemver(a: string, b: string): number {
  const ma = SEMVER_NUMERIC.exec(a);
  const mb = SEMVER_NUMERIC.exec(b);
  if (!ma || !mb) throw new Error("release_version_invalid");
  for (let i = 1; i <= 3; i++) {
    const na = Number(ma[i]);
    const nb = Number(mb[i]);
    if (na !== nb) return na < nb ? -1 : 1;
  }
  return 0;
}

export function evaluateUpdateManifest(input: {
  optIn: boolean;
  currentVersion: string;
  currentEdition: "standard" | "offline";
  rawManifest: unknown;
  trustedPublicKeys?: Readonly<Record<string, string>>;
}): UpdateEvaluationResult {
  if (input.optIn !== true) return { status: "disabled" };

  const verified = verifyReleaseManifest(
    input.rawManifest,
    input.trustedPublicKeys ?? PINNED_RELEASE_PUBLIC_KEYS
  );
  if (!verified.ok) {
    return { status: "rejected", error: verified.error };
  }

  const { manifest } = verified;
  if (manifest.payload.signed !== true) {
    return { status: "rejected", error: "update_unsigned_manifest" };
  }
  if (manifest.payload.edition !== input.currentEdition) {
    return { status: "rejected", error: "update_edition_mismatch" };
  }

  let cmp: number;
  try {
    cmp = compareSemver(manifest.payload.version, input.currentVersion);
  } catch {
    return { status: "rejected", error: "release_version_invalid" };
  }

  if (cmp < 0) return { status: "rejected", error: "update_downgrade_rejected" };
  if (cmp === 0) return { status: "up_to_date" };
  return { status: "available", manifest };
}

export async function defaultVerifyAuthenticode(
  installerPath: string,
  publisherThumbprint: string
): Promise<boolean> {
  if (!THUMBPRINT_PATTERN.test(publisherThumbprint)) return false;
  const escapedPath = installerPath.replace(/'/g, "''");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$sig = Get-AuthenticodeSignature -LiteralPath '${escapedPath}'`,
    `if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne '${publisherThumbprint}' -or $null -eq $sig.TimeStamperCertificate) { exit 1 }`,
    "exit 0"
  ].join("; ");
  try {
    await execFileAsync("powershell.exe", ["-NoProfile", "-Command", script], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export async function verifyUpdateBeforeLaunch(input: {
  manifest: SignedReleaseManifest;
  installerDirectory: string;
  userApproved: boolean;
  uncertainRecoveryActive: boolean;
  publisherThumbprint: string;
  verifyAuthenticode?: (installerPath: string, publisherThumbprint: string) => Promise<boolean>;
}): Promise<UpdateLaunchVerificationResult> {
  if (input.userApproved !== true) {
    return { ok: false, error: "update_approval_required" };
  }
  if (input.uncertainRecoveryActive === true) {
    return { ok: false, error: "update_blocked_uncertain_recovery" };
  }

  const hashCheck = await verifyReleaseDirectoryFiles(input.manifest, input.installerDirectory);
  if (!hashCheck.ok) {
    return { ok: false, error: "update_hash_mismatch" };
  }

  const firstFile = input.manifest.payload.files[0];
  if (!firstFile) {
    return { ok: false, error: "update_hash_mismatch" };
  }
  const installerPath = join(resolve(input.installerDirectory), firstFile.name);
  const verifier = input.verifyAuthenticode ?? defaultVerifyAuthenticode;
  let authenticodeValid = false;
  try {
    authenticodeValid = await verifier(installerPath, input.publisherThumbprint);
  } catch {
    authenticodeValid = false;
  }
  if (!authenticodeValid) {
    return { ok: false, error: "update_authenticode_invalid" };
  }

  return {
    ok: true,
    installerPath,
    version: input.manifest.payload.version
  };
}
