import { createHash, verify } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

function argValue(name) {
  const prefix = `--${name}=`;
  const found = process.argv.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : "";
}

function stableSortValue(value) {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableSortValue(value[key]);
    return out;
  }
  return value;
}

function sha256File(filePath) {
  return new Promise((res, rej) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("error", rej);
    stream.on("end", () => res(hash.digest("hex")));
  });
}

function isSafeLeaf(name) {
  return typeof name === "string" && name.length > 0 && !name.includes("/") && !name.includes("\\") && !name.includes(":") && !name.includes("..");
}

const manifestPath = resolve(argValue("manifest") || "release-manifest.signed.json");
const dirPath = resolve(argValue("dir") || ".");
const pubFile = argValue("public-key-file");
const publicKeyPem = pubFile ? readFileSync(resolve(pubFile), "utf8") : (process.env.LATHAM_RELEASE_PUBLIC_KEY_PEM ?? "");

if (!publicKeyPem.trim()) {
  throw new Error("Missing Ed25519 public key (set LATHAM_RELEASE_PUBLIC_KEY_PEM or pass --public-key-file=...)");
}

const signed = JSON.parse(readFileSync(manifestPath, "utf8"));
if (signed?.algorithm !== "ed25519") {
  throw new Error(`Unsupported manifest algorithm: ${signed?.algorithm}`);
}
const canonical = JSON.stringify(stableSortValue(signed.payload));
const ok = verify(null, Buffer.from(canonical, "utf8"), publicKeyPem, Buffer.from(String(signed.signature ?? ""), "base64"));
if (!ok) {
  throw new Error("Release manifest Ed25519 signature verification failed.");
}

for (const file of signed.payload?.files ?? []) {
  if (!isSafeLeaf(file.name)) throw new Error(`Unsafe filename in manifest: ${file.name}`);
  const full = join(dirPath, file.name);
  const stats = statSync(full);
  if (!stats.isFile() || stats.size !== file.bytes) {
    throw new Error(`Byte size mismatch for ${file.name}: expected ${file.bytes}, got ${stats.size}`);
  }
  const actualHash = await sha256File(full);
  if (actualHash !== file.sha256) {
    throw new Error(`SHA-256 mismatch for ${file.name}: expected ${file.sha256}, got ${actualHash}`);
  }
}

console.log(`Verified Ed25519 signature and ${signed.payload.files.length} release file(s) in ${dirPath}`);
