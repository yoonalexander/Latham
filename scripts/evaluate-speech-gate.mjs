// Measures the WP 11.4.3 pre-model energy/silence gate against the actual
// WP 11.2 corpus recordings, and runs real transcription where the gate passes.
//
//   node scripts/evaluate-speech-gate.mjs --model=Q5_K_M --device=cpu
//
// Outputs a per-clip report under .test-artifacts/speech-benchmark/reports/ and
// prints a summary. No temporary audio or transcript files are created.
//
// The gate is NOT a VAD: it suppresses digital silence and near-silence below
// the benchmark-supported RMS floor of 0.002. Non-speech noise above the floor
// passes the gate but the model may return empty text.
//
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LocalSpeechWorker } from "../services/local-speech-worker/src/manager.mjs";

function rmsOfPcm16(pcm) {
  if (pcm.byteLength === 0 || pcm.byteLength % 2 !== 0) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let sum = 0, count = 0;
  for (let offset = 0; offset < pcm.byteLength; offset += 2) {
    const s = view.getInt16(offset, true) / 32768;
    sum += s * s;
    count += 1;
  }
  return count === 0 ? 0 : Math.sqrt(sum / count);
}
function requireSpeechEnergy(pcm, threshold = 0.002) {
  if (rmsOfPcm16(pcm) < threshold) throw new Error("no_usable_transcript");
}

const root = resolve(".test-artifacts");
const benchmarkDir = join(root, "speech-benchmark");
const asrDir = join(root, "local-ai", "asr");

const args = process.argv.slice(2);
function flag(name, fallback) {
  const match = args.find(arg => arg.startsWith(`--${name}=`));
  return match ? match.slice(name.length + 3) : fallback;
}
const model = flag("model", "Q5_K_M");
const device = flag("device", "cpu");
const threads = Number(flag("threads", "4")) || 4;
const corpusPath = flag("corpus", join(benchmarkDir, "corpus.json"));
const audioDir = benchmarkDir;

const workerPath = join(resolve("."), "services", "local-speech-worker", "src", "worker.mjs");
const modulePath = join(asrDir, "node_modules", "transcribe-cpp", "dist", "index.js");
const modelPath = join(asrDir, "models", `cohere-transcribe-2.0-nano-${model}.gguf`);

const corpus = JSON.parse(await readFile(corpusPath, "utf8"));
const entries = corpus.entries;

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

const worker = new LocalSpeechWorker({ workerPath, modulePath, modelPath, device, threads, idleUnloadMs: 0 });
await worker.warm();

const rows = [];
let suppressedByGate = 0;
let transcribed = 0;
let gateErrors = 0;

for (const entry of entries) {
  const { pcm } = readPcm16(await readFile(join(audioDir, entry.file)));
  const rms = Number(rmsOfPcm16(pcm).toFixed(6));
  const seconds = Number((pcm.byteLength / 2 / 16000).toFixed(3));
  const gatePasses = rms >= 0.002;

  let text = "";
  let elapsedMs = 0;
  let error = null;
  if (!gatePasses) {
    suppressedByGate += 1;
    error = "no_usable_transcript (gate)";
  } else {
    try {
      const startedAt = performance.now();
      const result = await worker.transcribe(pcm, { language: "en" });
      elapsedMs = performance.now() - startedAt;
      text = result.text;
      transcribed += 1;
    } catch (err) {
      error = err.message;
      gateErrors += 1;
    }
  }

  const isProbe = entry.kind === "silence" || entry.kind === "noise";
  const hallucinatedProbe = isProbe && text.trim().length > 0;

  rows.push({
    id: entry.id, kind: entry.kind, variant: entry.variant, reference: entry.reference,
    seconds, rms, gatePasses, error, text, elapsedMs: Math.round(elapsedMs),
    hallucinatedProbe,
  });
}

await worker.dispose();

const probeRows = rows.filter(r => r.kind === "silence" || r.kind === "noise");
const suppressedProbes = probeRows.filter(r => !r.gatePasses).length;
const probeHallucinations = probeRows.filter(r => r.text.trim().length > 0).length;

const report = {
  generatedAt: new Date().toISOString(),
  model, device, threads,
  corpus: { source: corpus.source, total: corpus.entries.length, counts: corpus.counts },
  gate: {
    threshold: 0.002,
    suppressedByGate,
    transcribed,
    gateErrors,
    totalClips: rows.length,
    note: "Gate suppresses clips below RMS 0.002 before inference; it is not a VAD and does not reject every non-speech signal.",
  },
  probes: {
    total: probeRows.length,
    suppressedByGate: suppressedProbes,
    passedGate: probeRows.length - suppressedProbes,
    hallucinated: probeHallucinations,
  },
  perClip: rows,
};

await mkdir(join(benchmarkDir, "reports"), { recursive: true });
const slug = `gate-${model}-${device}`;
const out = join(benchmarkDir, "reports", `${slug}.json`);
await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);

process.stdout.write(JSON.stringify({
  slug,
  totalClips: rows.length,
  suppressedByGate,
  transcribed,
  gateErrors,
  probeTotal: probeRows.length,
  probeSuppressed: suppressedProbes,
  probePassedGate: probeRows.length - suppressedProbes,
  probeHallucinated: probeHallucinations,
  report: out,
}, null, 2));
process.stdout.write("\n");
