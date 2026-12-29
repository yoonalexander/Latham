// One-shot setup for the Phase 12.1 local reasoning feasibility environment.
//
//   node scripts/setup-local-reasoning-runtime.mjs            install + verify
//   node scripts/setup-local-reasoning-runtime.mjs --verify   verify only
//
// Everything lands in the gitignored `.test-artifacts/local-ai/reasoning/` tree;
// nothing here is part of the shipped app or committed to git. Every archive,
// extracted binary/DLL, and GGUF model is verified against pinned HTTPS hosts,
// exact byte sizes, and SHA-256 checksums before use.

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { models, runtime, runtimeVariants } from "./local-reasoning-manifest.mjs";

const root = resolve(".test-artifacts/local-ai/reasoning");
const archivesDir = join(root, "archives");
const modelsDir = join(root, "models");
const allowHosts = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "huggingface.co",
  "cdn-lfs.huggingface.co",
  "us.aws.cdn.hf.co"
]);
const verifyOnly = process.argv.includes("--verify");
const provenance = {
  generatedAt: new Date().toISOString(),
  runtime: runtime.id,
  host: process.env.COMPUTERNAME ?? "",
  checks: []
};

function log(message) {
  process.stdout.write(`${message}\n`);
}

async function sha256Stream(path) {
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  for await (const chunk of stream) {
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

async function verifyFile(path, expected, label) {
  const info = await fileInfo(path);
  if (!info) throw new Error(`${label}: missing ${basename(path)}`);
  if (typeof expected.bytes === "number" && info.bytes !== expected.bytes) {
    throw new Error(`${label}: size mismatch for ${basename(path)} (${info.bytes} != ${expected.bytes})`);
  }
  if (info.sha256 !== expected.sha256) {
    throw new Error(`${label}: sha256 mismatch for ${basename(path)} (${info.sha256} != ${expected.sha256})`);
  }
  provenance.checks.push({ label, file: basename(path), bytes: info.bytes, sha256: info.sha256, pinned: true });
  return true;
}

function runCommand(commandLine, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(commandLine, { stdio: "inherit", shell: true, ...options });
    child.once("error", rejectRun);
    child.once("exit", code => (code === 0 ? resolveRun() : rejectRun(new Error(`${commandLine} exited ${code}`))));
  });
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
    if (expected.bytes && received > expected.bytes) {
      out.destroy();
      await rm(partial, { force: true });
      throw new Error(`download larger than pinned size for ${basename(destination)}`);
    }
    hash.update(chunk);
    if (!out.write(chunk)) await new Promise(done => out.once("drain", done));
  }
  await new Promise((done, fail) => out.end(error => (error ? fail(error) : done())));
  const digest = hash.digest("hex");
  if (expected.bytes && received !== expected.bytes) {
    await rm(partial, { force: true });
    throw new Error(`download size mismatch for ${basename(destination)} (${received} != ${expected.bytes})`);
  }
  if (digest !== expected.sha256) {
    await rm(partial, { force: true });
    throw new Error(`download checksum mismatch for ${basename(destination)}`);
  }
  await rename(partial, destination);
}

async function installRuntimeVariant(variant) {
  const targetDir = join(root, variant.id);
  const archivePath = join(archivesDir, variant.archive.file);
  const hasAllFiles = await Promise.all(
    variant.files.map(file => fileInfo(join(targetDir, file.name)).then(info => info && info.bytes === file.bytes && info.sha256 === file.sha256))
  ).then(results => results.every(Boolean));

  if (!hasAllFiles) {
    if (verifyOnly) {
      for (const file of variant.files) {
        await verifyFile(join(targetDir, file.name), file, `runtime:${variant.id}`);
      }
      return;
    }
    const existingArchive = await fileInfo(archivePath);
    if (!existingArchive || existingArchive.bytes !== variant.archive.bytes || existingArchive.sha256 !== variant.archive.sha256) {
      if (existingArchive) await rm(archivePath, { force: true });
      await download(variant.archive.url, archivePath, variant.archive);
    }
    await verifyFile(archivePath, variant.archive, `archive:${variant.id}`);
    await mkdir(targetDir, { recursive: true });
    await runCommand(`powershell.exe -NoProfile -Command "Expand-Archive -Path '${archivePath}' -DestinationPath '${targetDir}' -Force"`);
  }

  for (const file of variant.files) {
    await verifyFile(join(targetDir, file.name), file, `runtime:${variant.id}`);
  }
}

async function installModels() {
  await mkdir(modelsDir, { recursive: true });
  for (const model of models) {
    const target = join(modelsDir, model.file);
    const existing = await fileInfo(target);
    if (existing && existing.bytes === model.bytes && existing.sha256 === model.sha256) {
      await verifyFile(target, model, `model:${model.tier}`);
      continue;
    }
    if (existing) await rm(target, { force: true });
    if (verifyOnly) {
      await verifyFile(target, model, `model:${model.tier}`);
      continue;
    }
    await download(`${model.source}/resolve/${model.reference}/${model.file}`, target, model);
    await verifyFile(target, model, `model:${model.tier}`);
  }
}

async function main() {
  let totalRuntimeBytes = 0;
  for (const variant of runtimeVariants) {
    await installRuntimeVariant(variant);
    totalRuntimeBytes += variant.files.reduce((sum, file) => sum + file.bytes, 0);
  }
  await installModels();
  const totalModelBytes = models.reduce((sum, model) => sum + model.bytes, 0);
  provenance.upstream = runtime.upstream;
  provenance.runtimeVariants = runtimeVariants.map(variant => ({
    id: variant.id,
    bytes: variant.files.reduce((sum, file) => sum + file.bytes, 0),
    fileCount: variant.files.length
  }));
  provenance.modelBytes = totalModelBytes;
  provenance.totalRuntimeBytes = totalRuntimeBytes;
  provenance.models = models;
  const outPath = resolve(".test-artifacts/phase12-runtime-provenance.json");
  await writeFile(outPath, `${JSON.stringify(provenance, null, 2)}\n`);
  log(`verified ${provenance.checks.length} artifacts; runtime ${(totalRuntimeBytes / 1e6).toFixed(1)} MB, models ${(totalModelBytes / 1e6).toFixed(1)} MB`);
  log(`provenance: ${outPath}`);
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
