import { createHash, sign, verify } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { join, resolve } from "node:path";

export type ReleaseManifestFile = {
  name: string;
  bytes: number;
  sha256: string;
};

export type ReleaseManifestPayload = {
  version: string;
  edition: "standard" | "offline";
  platform: "win32-x64";
  signed: boolean;
  autoUpdate: boolean;
  publishedAt: string;
  files: ReleaseManifestFile[];
};

export type SignedReleaseManifest = {
  algorithm: "ed25519";
  keyId: string;
  payload: ReleaseManifestPayload;
  signature: string;
};

// Intentionally empty until the owner provisions an offline Ed25519 production key.
// Unprovisioned builds MUST fail closed with "release_key_untrusted".
export const PINNED_RELEASE_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({});

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

function isSafeLeafFilename(name: string): boolean {
  if (!name || name.length > 200) return false;
  if (name === "." || name === ".." || name.includes("..")) return false;
  if (name.includes("/") || name.includes("\\") || name.includes(":")) return false;
  if (/[\x00-\x1f]/.test(name)) return false;
  return true;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = stableSortValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalizeReleasePayload(payload: ReleaseManifestPayload): string {
  return JSON.stringify(stableSortValue(payload));
}

function validatePayload(payload: unknown): { ok: true; payload: ReleaseManifestPayload } | { ok: false; error: string } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "release_manifest_invalid" };
  }
  const p = payload as Record<string, unknown>;
  if (typeof p.version !== "string" || !SEMVER_PATTERN.test(p.version)) {
    return { ok: false, error: "release_version_invalid" };
  }
  if (p.edition !== "standard" && p.edition !== "offline") {
    return { ok: false, error: "release_edition_invalid" };
  }
  if (p.platform !== "win32-x64") {
    return { ok: false, error: "release_platform_invalid" };
  }
  if (typeof p.signed !== "boolean" || typeof p.autoUpdate !== "boolean") {
    return { ok: false, error: "release_manifest_invalid" };
  }
  if (typeof p.publishedAt !== "string" || !Number.isFinite(Date.parse(p.publishedAt))) {
    return { ok: false, error: "release_manifest_invalid" };
  }
  if (!Array.isArray(p.files) || p.files.length === 0) {
    return { ok: false, error: "release_manifest_invalid" };
  }
  const files: ReleaseManifestFile[] = [];
  const seen = new Set<string>();
  for (const item of p.files) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "release_file_invalid" };
    }
    const f = item as Record<string, unknown>;
    if (typeof f.name !== "string" || !isSafeLeafFilename(f.name) || seen.has(f.name)) {
      return { ok: false, error: "release_filename_invalid" };
    }
    if (typeof f.bytes !== "number" || !Number.isSafeInteger(f.bytes) || f.bytes <= 0) {
      return { ok: false, error: "release_bytes_invalid" };
    }
    if (typeof f.sha256 !== "string" || !SHA256_PATTERN.test(f.sha256)) {
      return { ok: false, error: "release_sha256_invalid" };
    }
    seen.add(f.name);
    files.push({ name: f.name, bytes: f.bytes, sha256: f.sha256 });
  }

  return {
    ok: true,
    payload: {
      version: p.version,
      edition: p.edition,
      platform: p.platform,
      signed: p.signed,
      autoUpdate: p.autoUpdate,
      publishedAt: p.publishedAt,
      files
    }
  };
}

export function signReleaseManifest(
  payload: ReleaseManifestPayload,
  privateKeyPem: string,
  keyId: string
): SignedReleaseManifest {
  if (!KEY_ID_PATTERN.test(keyId)) throw new Error("release_key_id_invalid");
  const checked = validatePayload(payload);
  if (!checked.ok) throw new Error(checked.error);
  const canonical = canonicalizeReleasePayload(checked.payload);
  const sig = sign(null, Buffer.from(canonical, "utf8"), privateKeyPem);
  return {
    algorithm: "ed25519",
    keyId,
    payload: checked.payload,
    signature: sig.toString("base64")
  };
}

export function verifyReleaseManifest(
  input: unknown,
  trustedPublicKeys: Readonly<Record<string, string>> = PINNED_RELEASE_PUBLIC_KEYS
): { ok: true; manifest: SignedReleaseManifest } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "release_manifest_invalid" };
  }
  const m = input as Record<string, unknown>;
  if (m.algorithm !== "ed25519") {
    return { ok: false, error: "release_algorithm_unsupported" };
  }
  if (typeof m.keyId !== "string" || !KEY_ID_PATTERN.test(m.keyId)) {
    return { ok: false, error: "release_key_id_invalid" };
  }
  const publicKeyPem = Object.prototype.hasOwnProperty.call(trustedPublicKeys, m.keyId)
    ? trustedPublicKeys[m.keyId]
    : undefined;
  if (!publicKeyPem) {
    return { ok: false, error: "release_key_untrusted" };
  }
  if (typeof m.signature !== "string" || m.signature.length === 0) {
    return { ok: false, error: "release_signature_invalid" };
  }
  const checked = validatePayload(m.payload);
  if (!checked.ok) return checked;

  try {
    const canonical = canonicalizeReleasePayload(checked.payload);
    const sigBytes = Buffer.from(m.signature, "base64");
    const valid = verify(null, Buffer.from(canonical, "utf8"), publicKeyPem, sigBytes);
    if (!valid) return { ok: false, error: "release_signature_invalid" };
  } catch {
    return { ok: false, error: "release_signature_invalid" };
  }

  return {
    ok: true,
    manifest: {
      algorithm: "ed25519",
      keyId: m.keyId,
      payload: checked.payload,
      signature: m.signature
    }
  };
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((res, rej) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("error", rej);
    stream.on("end", () => res(hash.digest("hex")));
  });
}

export async function verifyReleaseDirectoryFiles(
  manifest: SignedReleaseManifest,
  directory: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const root = resolve(directory);
  for (const file of manifest.payload.files) {
    if (!isSafeLeafFilename(file.name)) return { ok: false, error: "release_filename_invalid" };
    const fullPath = join(root, file.name);
    let stats;
    try {
      stats = statSync(fullPath);
    } catch {
      return { ok: false, error: "release_file_missing" };
    }
    if (!stats.isFile() || stats.size !== file.bytes) {
      return { ok: false, error: "release_bytes_mismatch" };
    }
    const actualHash = await sha256File(fullPath);
    if (actualHash !== file.sha256) {
      return { ok: false, error: "release_sha256_mismatch" };
    }
  }
  return { ok: true };
}
