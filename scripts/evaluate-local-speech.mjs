// Measures one local speech configuration against the Phase 11 benchmark corpus.
//
//   node scripts/evaluate-local-speech.mjs --engine=transcribe --model=Q8_0 --device=cpu
//   node scripts/evaluate-local-speech.mjs --engine=transcribe --model=Q8_0 --device=auto
//   node scripts/evaluate-local-speech.mjs --engine=whisper --model=base.en
//
// Two engines are measured because they answer different questions:
//
//   * `transcribe` is the WP 11.1 candidate: a warm, resident, isolated worker.
//     Its cold path is process spawn + GGUF load; its warm path is IPC + compute.
//   * `whisper` is the existing production baseline, which spawns a process and
//     loads a model for every utterance. Its numbers therefore include that
//     per-utterance cost, because that is what a user actually experiences
//     today. It is a comparison point, not a candidate.
//
// Everything is measured from real audio files on this machine. Synthetic
// en-US speech is not physical-microphone evidence; see docs/evaluation.md.

import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { LocalSpeechWorker } from "../services/local-speech-worker/src/manager.mjs";
import { corpusWordErrorRate, matchIntent, percentile, rms } from "./speech-benchmark-scoring.mjs";

const root = resolve(".test-artifacts");
const benchmarkDir = join(root, "speech-benchmark");
const asrDir = join(root, "local-ai", "asr");
const whisperDir = join(root, "local-ai", "whisper");

const args = process.argv.slice(2);
function flag(name, fallback) {
  const match = args.find(arg => arg.startsWith(`--${name}=`));
  return match ? match.slice(name.length + 3) : fallback;
}
function numeric(name, fallback) {
  const value = Number(flag(name, ""));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const engine = flag("engine", "transcribe");
const model = flag("model", engine === "whisper" ? "base.en" : "Q8_0");
const device = flag("device", "auto");
const threads = numeric("threads", 4);
const limit = numeric("limit", 0);
const coldRepeats = numeric("cold-repeats", 3);
const tag = flag("tag", "");
const corpusPath = flag("corpus", join(benchmarkDir, "corpus.json"));
// Recordings supplied by the owner live beside their own corpus.json, so the
// audio root follows the corpus file rather than always being the synthetic set.
const audioDir = dirname(corpusPath);

const workerPath = join(resolve("."), "services", "local-speech-worker", "src", "worker.mjs");
const modulePath = join(asrDir, "node_modules", "transcribe-cpp", "dist", "index.js");
const modelPath = join(asrDir, "models", `cohere-transcribe-2.0-nano-${model}.gguf`);
const whisperBin = join(whisperDir, "Release", "whisper-cli.exe");
const whisperModel = join(whisperDir, `ggml-${model}.bin`);

const corpus = JSON.parse(await readFile(corpusPath, "utf8"));
const entries = limit ? corpus.entries.slice(0, limit) : corpus.entries;

function readPcm16(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = view.getUint32(offset + 4, true);
    if (id === "data") return { pcm: Buffer.from(buffer.subarray(offset + 8, offset + 8 + size)), sampleRate: 16000 };
    offset += 8 + size + (size % 2);
  }
  throw new Error("wav_missing_data_chunk");
}

function pcm16Metrics(pcm) {
  const view = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
  const samples = new Float32Array(view.length);
  for (let index = 0; index < view.length; index += 1) samples[index] = view[index] / 32768;
  return { rms: Number(rms(samples).toFixed(5)), seconds: Number((view.length / 16000).toFixed(3)) };
}

// Windows process telemetry. `PeakWorkingSet64` is a lifetime peak, so reading
// it once while the worker is alive is exact and costs nothing in the hot loop.
function processStats(pid) {
  return new Promise(resolvePromise => {
    if (!pid) { resolvePromise(null); return; }
    const script = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p | Select-Object WorkingSet64,PeakWorkingSet64,PrivateMemorySize64,@{n='CpuSeconds';e={$_.TotalProcessorTime.TotalSeconds}} | ConvertTo-Json -Compress }`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; });
    child.once("close", () => {
      try { resolvePromise(output.trim() ? JSON.parse(output) : null); } catch { resolvePromise(null); }
    });
    child.once("error", () => resolvePromise(null));
  });
}

function spawnWhisperProcess(argsForRun) {
  return new Promise((resolvePromise, rejectPromise) => {
    const startedAt = performance.now();
    const child = spawn(whisperBin, argsForRun, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", rejectPromise);
    child.once("close", code => resolvePromise({ code, stdout, stderr, elapsedMs: performance.now() - startedAt }));
  });
}

function whisperText(stdout) {
  return stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^\[.*\]$/.test(line) && !/^\[BLANK_AUDIO\]$/i.test(line))
    .join(" ")
    .trim();
}

function summarizeLatency(values) {
  if (values.length === 0) return null;
  return {
    samples: values.length,
    min: Math.round(Math.min(...values)),
    p50: Math.round(percentile(values, 50)),
    p95: Math.round(percentile(values, 95)),
    p99: Math.round(percentile(values, 99)),
    max: Math.round(Math.max(...values))
  };
}

function score(rows) {
  const scored = rows.filter(row => row.kind === "command" || row.kind === "dictation" || row.kind === "name");
  const vision = rows.filter(row => row.kind === "silence" || row.kind === "noise");
  const intentRows = rows.filter(row => row.kind === "command");
  const intentCorrect = intentRows.filter(row => row.intent && matchIntent(row.text) === row.intent).length;
  const probes = vision.map(row => ({ id: row.id, kind: row.kind, text: row.text, rms: row.rms ?? null, hallucinated: row.text.trim().length > 0 }));
  const wordErrorRateByKind = {};
  for (const kind of ["command", "dictation", "name"]) {
    const subset = scored.filter(row => row.kind === kind);
    if (subset.length) wordErrorRateByKind[kind] = Number(corpusWordErrorRate(subset.map(row => ({ reference: row.reference, hypothesis: row.text }))).toFixed(4));
  }
  const intentByVariant = {};
  for (const variant of [...new Set(intentRows.map(row => row.variant))]) {
    const subset = intentRows.filter(row => row.variant === variant);
    intentByVariant[variant] = Number((subset.filter(row => row.intent && matchIntent(row.text) === row.intent).length / subset.length).toFixed(4));
  }
  return {
    wordErrorRate: Number(corpusWordErrorRate(scored.map(row => ({ reference: row.reference, hypothesis: row.text }))).toFixed(4)),
    wordErrorRateByKind,
    exactMatches: scored.filter(row => row.text.trim().toLowerCase() === row.reference.toLowerCase()).length,
    scoredUtterances: scored.length,
    intentAccuracy: intentRows.length ? Number((intentCorrect / intentRows.length).toFixed(4)) : null,
    intentAccuracyByVariant: intentByVariant,
    intentCorrect,
    intentTotal: intentRows.length,
    hallucinations: probes.length,
    hallucinatedProbes: probes.filter(probe => probe.hallucinated).length,
    // What a 0.002 RMS pre-model gate would have suppressed on this corpus.
    energyGateThreshold: 0.002,
    hallucinationsWithEnergyGate: probes.filter(probe => probe.hallucinated && (probe.rms ?? 1) >= 0.002).length,
    probeDetails: probes
  };
}

async function runTranscribe() {
  const run = { engine, model, device, threads };
  // Cold path, measured from spawn to the first validated transcript.
  const coldTimes = [];
  const warmupClip = entries.find(entry => entry.kind === "command" && entry.variant === "clean");
  const warmupPcm = readPcm16(await readFile(join(audioDir, warmupClip.file))).pcm;
  for (let index = 0; index < coldRepeats; index += 1) {
    const worker = new LocalSpeechWorker({ workerPath, modulePath, modelPath, device, threads, idleUnloadMs: 0 });
    const startedAt = performance.now();
    await worker.warm();
    await worker.transcribe(warmupPcm, { language: "en" });
    coldTimes.push(performance.now() - startedAt);
    await worker.dispose();
  }
  run.cold = { repeats: coldTimes.length, ...summarizeLatency(coldTimes) };

  const worker = new LocalSpeechWorker({ workerPath, modulePath, modelPath, device, threads, idleUnloadMs: 0 });
  const spawnStartedAt = performance.now();
  const warm = await worker.warm();
  const warmStartedAt = performance.now();
  const readyMs = warmStartedAt - spawnStartedAt;
  const pid = worker.pid;
  const idleStats = await processStats(pid);

  const rows = [];
  const latencies = [];
  let firstInferenceMs = null;
  for (const entry of entries) {
    const { pcm } = readPcm16(await readFile(join(audioDir, entry.file)));
    const metrics = pcm16Metrics(pcm);
    const startedAt = performance.now();
    const result = await worker.transcribe(pcm, { language: "en" });
    const elapsedMs = performance.now() - startedAt;
    if (firstInferenceMs === null) firstInferenceMs = elapsedMs;
    else latencies.push(elapsedMs);
    rows.push({
      id: entry.id, kind: entry.kind, intent: entry.intent, variant: entry.variant,
      reference: entry.reference, text: result.text, elapsedMs: Math.round(elapsedMs),
      workerElapsedMs: Math.round(result.elapsedMs), ...metrics
    });
  }
  const peakStats = await processStats(pid);
  const reloadStartedAt = performance.now();
  await worker.dispose();
  const disposeMs = performance.now() - reloadStartedAt;
  const afterDisposeStats = await processStats(pid);
  const reloadWorker = new LocalSpeechWorker({ workerPath, modulePath, modelPath, device, threads, idleUnloadMs: 0 });
  const reloadStartedAt2 = performance.now();
  await reloadWorker.warm();
  const reloadMs = performance.now() - reloadStartedAt2;
  await reloadWorker.dispose();

  const totalAudioSeconds = rows.reduce((sum, row) => sum + row.seconds, 0);
  const computeSeconds = rows.reduce((sum, row) => sum + row.elapsedMs, 0) / 1000;
  run.load = { readyMs: Math.round(readyMs), nativeLoadMs: Math.round(warm.loadMs), reloadMs: Math.round(reloadMs), reportedDevice: warm.device, modelBytes: warm.modelBytes };
  run.resources = {
    idleRss: idleStats?.WorkingSet64 ?? null,
    peakRss: peakStats?.PeakWorkingSet64 ?? null,
    peakPrivate: peakStats?.PrivateMemorySize64 ?? null,
    cpuSeconds: peakStats?.CpuSeconds ?? null,
    wallSeconds: Number((computeSeconds + readyMs / 1000).toFixed(2)),
    cpuPercentOfOneCore: peakStats?.CpuSeconds ? Number(((peakStats.CpuSeconds / (computeSeconds + readyMs / 1000)) * 100).toFixed(1)) : null,
    releasedAfterDispose: afterDisposeStats === null,
    disposeMs: Math.round(disposeMs)
  };
  run.latency = { firstInferenceMs: Math.round(firstInferenceMs ?? 0), all: summarizeLatency(latencies), commands: summarizeLatency(rows.filter(row => row.kind === "command").map(row => row.elapsedMs)) };
  run.throughput = { audioSeconds: Number(totalAudioSeconds.toFixed(2)), computeSeconds: Number(computeSeconds.toFixed(3)), realTimeFactor: Number((computeSeconds / totalAudioSeconds).toFixed(4)) };
  run.accuracy = score(rows);
  run.rows = rows;
  return run;
}

async function runWhisperEngine() {
  const run = { engine, model, device: "cpu", threads };
  const common = ["-m", whisperModel, "-t", String(threads), "-l", "en", "-nt", "-np"];
  // Cold path is the same as the warm path for this engine: every utterance
  // pays process start plus model load.
  const rows = [];
  const latencies = [];
  for (const entry of entries) {
    const file = join(audioDir, entry.file);
    const metrics = pcm16Metrics(readPcm16(await readFile(file)).pcm);
    const result = await spawnWhisperProcess([...common, "-f", file]);
    if (result.code !== 0) throw new Error(`whisper failed on ${entry.id}: ${result.stderr.slice(-400)}`);
    const text = whisperText(result.stdout);
    latencies.push(result.elapsedMs);
    rows.push({
      id: entry.id, kind: entry.kind, intent: entry.intent, variant: entry.variant,
      reference: entry.reference, text, elapsedMs: Math.round(result.elapsedMs), ...metrics
    });
  }
  // Peak RSS needs the process alive, so this one run polls the child from a
  // single long-lived PowerShell process (per-call process startup would miss a
  // ~400 ms run) and is excluded from the latency sample.
  const sampleEntry = entries.find(entry => entry.kind === "command");
  const sampleFile = join(audioDir, sampleEntry.file);
  const quoted = [...common, "-f", sampleFile].map(value => `'${value}'`).join(",");
  // whisper-cli writes its log to stderr. With no redirect it fills the pipe
  // nobody drains and blocks forever, so both streams go to scratch files that
  // are deleted below. They contain no audio and no transcript.
  const logOut = join(benchmarkDir, "peak-sample.out");
  const logErr = join(benchmarkDir, "peak-sample.err");
  const peakScript = [
    `$p = Start-Process -FilePath '${whisperBin}' -ArgumentList @(${quoted}) -PassThru -WindowStyle Hidden -RedirectStandardOutput '${logOut}' -RedirectStandardError '${logErr}'`,
    "$peak = 0",
    "while (-not $p.HasExited) { try { $ws = (Get-Process -Id $p.Id -ErrorAction Stop).WorkingSet64; if ($ws -gt $peak) { $peak = $ws } } catch {} ; Start-Sleep -Milliseconds 25 }",
    "$peak"
  ].join("; ");
  const peakRssBytes = await new Promise(resolvePromise => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", peakScript], { windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", () => {});
    child.once("close", () => {
      const value = Number(output.trim());
      resolvePromise(Number.isFinite(value) && value > 0 ? value : null);
    });
    child.once("error", () => resolvePromise(null));
  });
  await rm(logOut, { force: true });
  await rm(logErr, { force: true });
  const totalAudioSeconds = rows.reduce((sum, row) => sum + row.seconds, 0);
  const computeSeconds = rows.reduce((sum, row) => sum + row.elapsedMs, 0) / 1000;
  run.load = { readyMs: null, nativeLoadMs: null, reloadMs: null, reportedDevice: "cpu" };
  run.resources = { idleRss: null, peakRss: peakRssBytes, peakPrivate: null, cpuSeconds: null, wallSeconds: Number(computeSeconds.toFixed(2)), cpuPercentOfOneCore: null, releasedAfterDispose: true, disposeMs: null };
  run.latency = { firstInferenceMs: Math.round(latencies[0] ?? 0), all: summarizeLatency(latencies), commands: summarizeLatency(rows.filter(row => row.kind === "command").map(row => row.elapsedMs)) };
  run.throughput = { audioSeconds: Number(totalAudioSeconds.toFixed(2)), computeSeconds: Number(computeSeconds.toFixed(3)), realTimeFactor: Number((computeSeconds / totalAudioSeconds).toFixed(4)) };
  run.accuracy = score(rows);
  run.rows = rows;
  return run;
}

const startedAt = new Date();
const run = engine === "whisper" ? await runWhisperEngine() : await runTranscribe();
const report = {
  generatedAt: startedAt.toISOString(),
  host: {
    platform: `${process.platform} ${process.arch}`,
    node: process.version,
    cpus: (await import("node:os")).cpus()[0]?.model?.trim() ?? "unknown",
    cores: (await import("node:os")).cpus().length,
    totalMemory: (await import("node:os")).totalmem()
  },
  corpus: { source: corpus.source, total: corpus.entries.length, measured: entries.length, counts: corpus.counts },
  ...run
};
const slug = `${engine}-${model}-${device}${tag ? `-${tag}` : ""}`;
await mkdir(join(benchmarkDir, "reports"), { recursive: true });
const out = join(benchmarkDir, "reports", `${slug}.json`);
await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({
  slug,
  coldP50: report.cold?.p50 ?? null,
  warmP50: report.latency.all?.p50,
  warmP95: report.latency.all?.p95,
  commandsP95: report.latency.commands?.p95,
  wer: report.accuracy.wordErrorRate,
  intentAccuracy: report.accuracy.intentAccuracy,
  hallucinatedProbes: `${report.accuracy.hallucinatedProbes}/${report.accuracy.hallucinations}`,
  peakRssMb: report.resources.peakRss ? Math.round(report.resources.peakRss / 1048576) : null,
  report: out
})}\n`);
