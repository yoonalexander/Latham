// One-shot setup for the Phase 11 local speech feasibility environment.
//
//   node scripts/setup-local-speech-runtime.mjs            install + verify
//   node scripts/setup-local-speech-runtime.mjs --verify   verify only
//
// Everything lands in the gitignored `.test-artifacts/local-ai/` tree; nothing
// here is part of the shipped app. The point of the script is the verification
// path: pinned versions, pinned HTTPS hosts, exact byte size and SHA-256 before
// a file is allowed to exist under its final name. WP 11.5's ModelManager is
// expected to reuse this shape.

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { baselines, fleurs, models, runtime } from "./local-speech-manifest.mjs";

const root = resolve(".test-artifacts/local-ai");
const asrDir = join(root, "asr");
const modelDir = join(asrDir, "models");
const whisperDir = join(root, "whisper");
const fleursDir = join(root, "fleurs");
const allowHosts = new Set(["registry.npmjs.org", "huggingface.co", "cdn-lfs.huggingface.co", "us.aws.cdn.hf.co", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);
const verifyOnly = process.argv.includes("--verify");
const provenance = { generatedAt: new Date().toISOString(), runtime: runtime.id, host: process.env.COMPUTERNAME ?? "", checks: [] };

function log(message) {
  process.stdout.write(`${message}\n`);
}

async function sha256(path) {
  const hash = createHash("sha256");
  hash.update(await readFile(path));
  return hash.digest("hex");
}

async function fileInfo(path) {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    return { bytes: info.size, sha256: await sha256(path) };
  } catch {
    return null;
  }
}

function verifyFile(path, expected, label) {
  return fileInfo(path).then(info => {
    if (!info) throw new Error(`${label}: missing ${basename(path)}`);
    if (typeof expected.bytes === "number" && info.bytes !== expected.bytes) throw new Error(`${label}: size mismatch for ${basename(path)} (${info.bytes} != ${expected.bytes})`);
    if (info.sha256 !== expected.sha256) throw new Error(`${label}: sha256 mismatch for ${basename(path)}`);
    provenance.checks.push({ file: basename(path), bytes: info.bytes, sha256: info.sha256, pinned: true });
    return true;
  });
}

// Runs a shell command line. Windows needs `shell: true` for `.cmd` shims, and
// Node warns when args are passed alongside it, so the whole line is one string.
function run(commandLine, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(commandLine, { stdio: "inherit", shell: true, ...options });
    child.once("error", rejectRun);
    child.once("exit", code => (code === 0 ? resolveRun() : rejectRun(new Error(`${commandLine} exited ${code}`))));
  });
}

// Pinned npm install: versions come from the manifest, integrity is enforced by
// npm's own lockfile check, and each native file is then hashed against the
// manifest. No arbitrary URL is ever fetched.
async function installRuntime() {
  const pkgPath = join(asrDir, "package.json");
  await mkdir(asrDir, { recursive: true });
  const wanted = {
    name: "latham-local-speech-runtime",
    private: true,
    type: "module",
    dependencies: Object.fromEntries(runtime.npm.map(item => [item.name, item.version]))
  };
  await writeFile(pkgPath, `${JSON.stringify(wanted, null, 2)}\n`);
  if (!verifyOnly) {
    log("installing pinned speech runtime (transcribe-cpp + Koffi)...");
    await run("npm install --no-audit --fund=false --no-save", { cwd: asrDir });
  }
}

async function download(url, destination, expected) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !allowHosts.has(parsed.hostname)) throw new Error(`refusing download from ${parsed.hostname}`);
  const partial = `${destination}.part`;
  await mkdir(dirname(destination), { recursive: true });
  log(`downloading ${basename(destination)} (${expected.bytes ? `${(expected.bytes / 1e6).toFixed(1)} MB` : "unpinned size"})`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`download failed ${response.status}`);
  // A pinned host can still redirect to an unpinned CDN; check where it landed.
  const landed = new URL(response.url);
  if (landed.protocol !== "https:" || !allowHosts.has(landed.hostname)) throw new Error(`refusing redirected download from ${landed.hostname}`);
  const out = createWriteStream(partial);
  let received = 0;
  for await (const chunk of response.body) {
    received += chunk.length;
    if (expected.bytes && received > expected.bytes) { out.destroy(); await rm(partial, { force: true }); throw new Error("download larger than pinned size"); }
    if (!out.write(chunk)) await new Promise(done => out.once("drain", done));
  }
  await new Promise((done, fail) => out.end(error => (error ? fail(error) : done())));
  const info = await fileInfo(partial);
  if (!info || (expected.bytes && info.bytes !== expected.bytes)) { await rm(partial, { force: true }); throw new Error("download size mismatch"); }
  if (info.sha256 !== expected.sha256) { await rm(partial, { force: true }); throw new Error("download checksum mismatch"); }
  await rename(partial, destination);
}

async function installModels() {
  await mkdir(modelDir, { recursive: true });
  for (const model of models) {
    const target = join(modelDir, model.file);
    const existing = await fileInfo(target);
    if (existing && existing.bytes === model.bytes && existing.sha256 === model.sha256) { await verifyFile(target, model, "model"); continue; }
    if (existing) await rm(target, { force: true });
    if (verifyOnly) { await verifyFile(target, model, "model"); continue; }
    await download(`${model.source}/resolve/${model.reference}/${model.file}`, target, model);
    await verifyFile(target, model, "model");
  }
}

async function installWhisperBaseline() {
  await mkdir(whisperDir, { recursive: true });
  const binary = join(whisperDir, "Release", baselines.whisper.binary);
  const binaryInfo = await fileInfo(binary);
  if (!binaryInfo) {
    if (verifyOnly) throw new Error("whisper baseline missing");
    log("fetching whisper.cpp Windows CPU baseline for comparison...");
    const zip = join(whisperDir, "whisper-bin-x64.zip");
    await download(`https://github.com/ggml-org/whisper.cpp/releases/download/${baselines.whisper.tag}/whisper-bin-x64.zip`, zip, baselines.whisper.archive);
    await run(`powershell.exe -NoProfile -Command "Expand-Archive -Path '${zip}' -DestinationPath '${whisperDir}' -Force"`);
  }
  for (const model of baselines.whisper.models) {
    const target = join(whisperDir, model.file);
    const existing = await fileInfo(target);
    if (existing && existing.sha256 === model.sha256) { await verifyFile(target, model, "whisper"); continue; }
    if (verifyOnly) throw new Error(`whisper model missing: ${model.file}`);
    await download(`https://huggingface.co/ggerganov/whisper.cpp/resolve/${baselines.whisper.modelReference}/${model.file}`, target, model);
    await verifyFile(target, model, "whisper");
  }
}

async function installFleurs() {
  await mkdir(fleursDir, { recursive: true });
  for (const clip of fleurs.clips) {
    const target = join(fleursDir, clip.file);
    const existing = await fileInfo(target);
    if (existing && existing.sha256 === clip.sha256) { await verifyFile(target, clip, "fleurs"); continue; }
    if (verifyOnly) throw new Error(`fleurs clip missing: ${clip.file}`);
    await download(`${fleurs.repository}/resolve/${fleurs.reference}/${fleurs.path}/${clip.file}`, target, clip);
    await verifyFile(target, clip, "fleurs");
  }
}

async function main() {
  await installRuntime();
  const nativeDir = join(asrDir, "node_modules", "@transcribe-cpp", "win32-x64-cpu-vulkan");
  let runtimeBytes = 0;
  for (const file of runtime.files) {
    const path = join(nativeDir, file.name);
    await verifyFile(path, file, "runtime");
    runtimeBytes += file.bytes;
  }
  const koffi = await fileInfo(join(asrDir, "node_modules", "@koromix", "koffi-win32-x64", "win32_x64", "koffi.node"));
  if (!koffi) throw new Error("koffi native addon missing");
  provenance.checks.push({ file: "koffi.node", bytes: koffi.bytes, sha256: koffi.sha256, pinned: false });
  await installModels();
  await installWhisperBaseline();
  await installFleurs();
  provenance.runtimeBytes = runtimeBytes;
  provenance.koffiBytes = koffi.bytes;
  provenance.modelBytes = models.reduce((total, model) => total + model.bytes, 0);
  provenance.totalInstalledBytes = runtimeBytes + koffi.bytes + provenance.modelBytes;
  provenance.upstream = runtime.upstream;
  provenance.models = models;
  const out = resolve(".test-artifacts/phase11-runtime-provenance.json");
  await writeFile(out, `${JSON.stringify(provenance, null, 2)}\n`);
  log(`verified ${provenance.checks.length} artifacts; runtime ${(runtimeBytes / 1e6).toFixed(1)} MB, models ${(provenance.modelBytes / 1e6).toFixed(1)} MB`);
  log(`provenance: ${out}`);
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
