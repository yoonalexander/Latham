// One-shot setup for the Phase 13.1 local vision feasibility spike.
//
//   node scripts/setup-local-vision-runtime.mjs            download + verify
//   node scripts/setup-local-vision-runtime.mjs --verify   verify only
//
// Everything lands in gitignored `.test-artifacts/local-ai/vision/models/`.
// Reuses pinned `llama.cpp` b13793 (`llama-server.exe` + `mtmd.dll`) from
// `.test-artifacts/local-ai/reasoning/` — zero new runtime binaries.

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { visionModels, visionRuntime } from "./local-vision-manifest.mjs";

const modelsDir = resolve(".test-artifacts/local-ai/vision/models");
const allowHosts = new Set([
  "huggingface.co",
  "cdn-lfs.huggingface.co",
  "us.aws.cdn.hf.co"
]);
const verifyOnly = process.argv.includes("--verify");
const provenance = {
  generatedAt: new Date().toISOString(),
  runtime: visionRuntime.id,
  host: process.env.COMPUTERNAME ?? "",
  checks: []
};

function log(message) {
  process.stdout.write(`${message}\n`);
}

async function sha256Stream(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

async function fileInfo(path) {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    return { bytes: info.size, sha256: await sha256Stream(path) };
  } catch {
    return null;
  }
}

async function verifyFile(path, expected) {
  const info = await fileInfo(path);
  if (!info) throw new Error(`missing ${basename(path)}`);
  if (info.bytes !== expected.bytes) {
    throw new Error(`size mismatch for ${basename(path)} (${info.bytes} != ${expected.bytes})`);
  }
  if (info.sha256 !== expected.sha256) {
    throw new Error(`sha256 mismatch for ${basename(path)}`);
  }
  provenance.checks.push({ id: expected.id, role: expected.role, file: basename(path), bytes: info.bytes, sha256: info.sha256, pinned: true });
}

async function download(url, destination, expected) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !allowHosts.has(parsed.hostname)) {
    throw new Error(`refusing download from ${parsed.hostname}`);
  }
  const partial = `${destination}.part`;
  await mkdir(dirname(destination), { recursive: true });
  log(`downloading ${basename(destination)} (${(expected.bytes / 1e6).toFixed(1)} MB)...`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`download failed (${response.status}) for ${basename(destination)}`);
  const landed = new URL(response.url);
  if (landed.protocol !== "https:" || !allowHosts.has(landed.hostname)) {
    throw new Error(`refusing redirected download from ${landed.hostname}`);
  }
  const out = createWriteStream(partial);
  const hash = createHash("sha256");
  let received = 0;
  for await (const chunk of response.body) {
    received += chunk.length;
    if (received > expected.bytes) {
      out.destroy();
      await rm(partial, { force: true });
      throw new Error(`download larger than pinned size for ${basename(destination)}`);
    }
    hash.update(chunk);
    if (!out.write(chunk)) await new Promise(done => out.once("drain", done));
  }
  await new Promise((done, fail) => out.end(error => (error ? fail(error) : done())));
  const digest = hash.digest("hex");
  if (received !== expected.bytes) {
    await rm(partial, { force: true });
    throw new Error(`download size mismatch for ${basename(destination)}`);
  }
  if (digest !== expected.sha256) {
    await rm(partial, { force: true });
    throw new Error(`download checksum mismatch for ${basename(destination)}`);
  }
  await rename(partial, destination);
}

async function main() {
  await mkdir(modelsDir, { recursive: true });
  for (const model of visionModels) {
    const target = join(modelsDir, model.file);
    const existing = await fileInfo(target);
    if (existing && existing.bytes === model.bytes && existing.sha256 === model.sha256) {
      await verifyFile(target, model);
      continue;
    }
    if (existing) await rm(target, { force: true });
    if (verifyOnly) {
      await verifyFile(target, model);
      continue;
    }
    await download(`${model.source}/resolve/${model.reference}/${model.file}`, target, model);
    await verifyFile(target, model);
  }
  const totalBytes = visionModels.reduce((sum, m) => sum + m.bytes, 0);
  provenance.totalModelBytes = totalBytes;
  provenance.models = visionModels;
  const outPath = resolve(".test-artifacts/phase13-vision-provenance.json");
  await writeFile(outPath, `${JSON.stringify(provenance, null, 2)}\n`);
  log(`verified ${provenance.checks.length} vision artifacts; total ${(totalBytes / 1e6).toFixed(1)} MB`);
  log(`provenance: ${outPath}`);
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
