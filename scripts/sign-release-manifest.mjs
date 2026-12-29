import { sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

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

const manifestPath = resolve(argValue("manifest") || "release-manifest.json");
const outPath = resolve(argValue("out") || "release-manifest.signed.json");
const keyId = argValue("key-id");
const keyFile = argValue("key-file");
const privateKeyPem = keyFile ? readFileSync(resolve(keyFile), "utf8") : (process.env.LATHAM_RELEASE_SIGNING_KEY_PEM ?? "");

if (!keyId) throw new Error("Missing required --key-id=<id>");
if (!privateKeyPem.trim()) throw new Error("Missing Ed25519 private key (set LATHAM_RELEASE_SIGNING_KEY_PEM or pass --key-file=...)");

const payload = JSON.parse(readFileSync(manifestPath, "utf8"));
const canonical = JSON.stringify(stableSortValue(payload));
const signature = sign(null, Buffer.from(canonical, "utf8"), privateKeyPem).toString("base64");

const signed = {
  algorithm: "ed25519",
  keyId,
  payload,
  signature
};

writeFileSync(outPath, `${JSON.stringify(signed, null, 2)}\n`);
console.log(`Signed release manifest written to ${outPath} (keyId=${keyId})`);
