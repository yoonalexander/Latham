// Memory investigation for WP 11.4.1 review: repeated warm-burst measurements
// against the pinned Q5_K_M runtime to determine whether RSS stabilizes or
// grows continuously across warm / transcribe / idle-unload cycles.
//
//   node scripts/evaluate-local-speech-memory.mjs
//
// Writes .test-artifacts/speech-benchmark/memory.json.

import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LocalSpeechWorker } from "../services/local-speech-worker/src/manager.mjs";

const root = resolve(".test-artifacts");
const benchmarkDir = join(root, "speech-benchmark");
const asrDir = join(root, "local-ai", "asr");
const workerPath = join(resolve("."), "services", "local-speech-worker", "src", "worker.mjs");
const modulePath = join(asrDir, "node_modules", "transcribe-cpp", "dist", "index.js");
const modelFile = "cohere-transcribe-2.0-nano-Q5_K_M.gguf";
const modelPath = join(asrDir, "models", modelFile);

const corpus = JSON.parse(await readFile(join(benchmarkDir, "corpus.json"), "utf8"));
const commandEntry = corpus.entries.find((entry) => entry.kind === "command");
const commandPcm = readPcm16(await readFile(join(benchmarkDir, commandEntry.file)));

function readPcm16(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = view.getUint32(offset + 4, true);
    if (id === "data") return Buffer.from(buffer.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size + (size % 2);
  }
  throw new Error("wav_missing_data_chunk");
}

function processStats(pid) {
  return new Promise((resolvePromise) => {
    if (!pid) { resolvePromise(null); return; }
    const command = `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { Get-Process -Id ${pid} | Select-Object WorkingSet64,PeakWorkingSet64 | ConvertTo-Json -Compress }`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.once("close", () => { try { resolvePromise(output.trim() ? JSON.parse(output) : null); } catch { resolvePromise(null); } });
    child.once("error", () => resolvePromise(null));
  });
}

function sleep(ms) { return new Promise((done) => setTimeout(done, ms)); }

const samples = [];
const bursts = 6;
const perBurst = 8;

const worker = new LocalSpeechWorker({ workerPath, modulePath, modelPath, device: "cpu", threads: 4, idleUnloadMs: 0 });
await worker.warm();
const baseStats = await processStats(worker.pid);
const baseRss = baseStats?.WorkingSet64 ?? 0;
process.stdout.write(`base RSS after warm: ${Math.round(baseRss / 1048576)} MB\n`);

for (let b = 0; b < bursts; b += 1) {
  for (let i = 0; i < perBurst; i += 1) {
    await worker.transcribe(commandPcm, { language: "en" });
  }
  const stats = await processStats(worker.pid);
  const rss = stats?.WorkingSet64 ?? 0;
  samples.push({ burst: b + 1, rssMb: Math.round(rss / 1048576), peakMb: Math.round((stats?.PeakWorkingSet64 ?? 0) / 1048576) });
  process.stdout.write(`burst ${b + 1}: RSS ${samples[b].rssMb} MB (peak ${samples[b].peakMb} MB)\n`);
  await sleep(100);
}

await worker.unload({ terminate: false });
process.stdout.write(`after keep-process unload: state ${worker.state}\n`);

await worker.warm();
const afterReloadStats = await processStats(worker.pid);
samples.push({ burst: "reload", rssMb: Math.round((afterReloadStats?.WorkingSet64 ?? 0) / 1048576) });
process.stdout.write(`after warm reload: RSS ${samples[samples.length - 1].rssMb} MB\n`);

await worker.dispose();

const first = samples[0].rssMb;
const last = samples[samples.length - 2].rssMb;
const growth = last - first;
const stable = growth <= 40;

const report = {
  generatedAt: new Date().toISOString(),
  model: "Q5_K_M",
  device: "cpu",
  baseRssMb: Math.round(baseRss / 1048576),
  bursts,
  perBurst,
  samples,
  growthMb: growth,
  stable,
  conclusion: stable
    ? "RSS stabilizes across repeated warm bursts (no continuous growth)"
    : "RSS grows across repeated warm bursts (investigate root cause)",
};
await mkdir(benchmarkDir, { recursive: true });
await writeFile(join(benchmarkDir, "memory.json"), JSON.stringify(report, null, 2) + "\n");
process.stdout.write(`\n${report.conclusion} (growth ${growth} MB)\n`);
process.exit(stable ? 0 : 1);
