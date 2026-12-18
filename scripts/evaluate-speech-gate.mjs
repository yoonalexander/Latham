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
// Acceptance criteria (exits non-zero if violated):
//   * All speech clips (command/dictation/name) must reach inference
//     successfully (gate passes, no inference error).
//   * Silence/noise probes must produce 0 hallucinations.
//   * Quiet speech clips must be transcribed with at least 80% intent accuracy.
//
// Categories tracked:
//   * gate_rejected — RMS below 0.002, inference never attempted.
//   * inference_empty — inference ran, returned empty text.
//   * inference_nonempty — inference ran, returned non-empty text.
//   * inference_error — inference ran but threw an unexpected error.
//
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LocalSpeechWorker } from "../services/local-speech-worker/src/manager.mjs";
import { matchIntent } from "./speech-benchmark-scoring.mjs";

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
let gateRejected = 0;
let inferenceEmpty = 0;
let inferenceNonempty = 0;
let inferenceError = 0;
let probeHallucinations = 0;
let speechClips = 0;
let speechClipsReachedInference = 0;
let speechIntentCorrect = 0;
let speechIntentTotal = 0;
let quietClips = 0;
let quietIntentCorrect = 0;
let quietIntentTotal = 0;

for (const entry of entries) {
  const { pcm } = readPcm16(await readFile(join(audioDir, entry.file)));
  const rms = Number(rmsOfPcm16(pcm).toFixed(6));
  const seconds = Number((pcm.byteLength / 2 / 16000).toFixed(3));
  const gatePasses = rms >= 0.002;

  let text = "";
  let elapsedMs = 0;
  let error = null;
  let category = null;

  if (!gatePasses) {
    category = "gate_rejected";
    gateRejected += 1;
  } else {
    try {
      const startedAt = performance.now();
      const result = await worker.transcribe(pcm, { language: "en" });
      elapsedMs = performance.now() - startedAt;
      text = result.text;
      if (text.trim().length > 0) {
        category = "inference_nonempty";
        inferenceNonempty += 1;
      } else {
        category = "inference_empty";
        inferenceEmpty += 1;
      }
    } catch (err) {
      category = "inference_error";
      error = err.message;
      inferenceError += 1;
    }
  }

  const isProbe = entry.kind === "silence" || entry.kind === "noise";
  const isSpeech = entry.kind === "command" || entry.kind === "dictation" || entry.kind === "name";
  const isQuiet = entry.variant === "quiet";
  const hallucinatedProbe = isProbe && text.trim().length > 0;

  if (isSpeech) {
    speechClips += 1;
    if (category === "inference_nonempty" || category === "inference_empty") {
      speechClipsReachedInference += 1;
    }
    const intent = matchIntent(text);
    if (entry.intent) {
      speechIntentTotal += 1;
      if (intent === entry.intent) speechIntentCorrect += 1;
    }
    if (isQuiet && entry.intent) {
      quietClips += 1;
      quietIntentTotal += 1;
      if (intent === entry.intent) quietIntentCorrect += 1;
    }
  }

  if (isProbe && hallucinatedProbe) probeHallucinations += 1;

  rows.push({
    id: entry.id, kind: entry.kind, variant: entry.variant, reference: entry.reference,
    seconds, rms, gatePasses, category, error, text, elapsedMs: Math.round(elapsedMs),
    intent: matchIntent(text), referenceIntent: entry.intent,
  });
}

await worker.dispose();

// Acceptance checks.
const failures = [];
if (speechClips > 0 && speechClipsReachedInference !== speechClips) {
  failures.push(`speech clips reaching inference: ${speechClipsReachedInference}/${speechClips} (expected ${speechClips})`);
}
if (probeHallucinations !== 0) {
  failures.push(`probe hallucinations: ${probeHallucinations} (expected 0)`);
}
const speechIntentAccuracy = speechIntentTotal > 0 ? speechIntentCorrect / speechIntentTotal : null;
if (speechIntentAccuracy !== null && speechIntentAccuracy < 0.80) {
  failures.push(`speech intent accuracy: ${(speechIntentAccuracy * 100).toFixed(1)}% (expected >= 80%)`);
}
const quietIntentAccuracy = quietIntentTotal > 0 ? quietIntentCorrect / quietIntentTotal : null;
if (quietIntentAccuracy !== null && quietIntentAccuracy < 0.80) {
  failures.push(`quiet speech intent accuracy: ${(quietIntentAccuracy * 100).toFixed(1)}% (expected >= 80%)`);
}
if (inferenceError > 0) {
  failures.push(`unexpected inference errors: ${inferenceError} (expected 0)`);
}

if (failures.length > 0) {
  process.stderr.write("ACCEPTANCE CRITERIA VIOLATED:\n  - " + failures.join("\n  - ") + "\n");
  process.exit(1);
}

const report = {
  generatedAt: new Date().toISOString(),
  model, device, threads,
  corpus: { source: corpus.source, total: corpus.entries.length, counts: corpus.counts },
  gate: {
    threshold: 0.002,
    note: "Gate suppresses clips below RMS 0.002 before inference; it is not a VAD and does not reject every non-speech signal.",
  },
  categories: {
    gate_rejected: gateRejected,
    inference_empty: inferenceEmpty,
    inference_nonempty: inferenceNonempty,
    inference_error: inferenceError,
    total: rows.length,
  },
  probes: {
    total: entries.filter(e => e.kind === "silence" || e.kind === "noise").length,
    suppressed_by_gate: rows.filter(r => (r.kind === "silence" || r.kind === "noise") && r.category === "gate_rejected").length,
    passed_gate: rows.filter(r => (r.kind === "silence" || r.kind === "noise") && r.category !== "gate_rejected").length,
    hallucinated: probeHallucinations,
  },
  speech: {
    total: speechClips,
    reached_inference: speechClipsReachedInference,
    intent_correct: speechIntentCorrect,
    intent_total: speechIntentTotal,
    intent_accuracy: speechIntentAccuracy !== null ? Number(speechIntentAccuracy.toFixed(4)) : null,
  },
  quiet_speech: {
    total: quietClips,
    intent_correct: quietIntentCorrect,
    intent_total: quietIntentTotal,
    intent_accuracy: quietIntentAccuracy !== null ? Number(quietIntentAccuracy.toFixed(4)) : null,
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
  gate_rejected: gateRejected,
  inference_empty: inferenceEmpty,
  inference_nonempty: inferenceNonempty,
  inference_error: inferenceError,
  probeHallucinations,
  speechIntentAccuracy: speechIntentAccuracy !== null ? Number(speechIntentAccuracy.toFixed(4)) : null,
  quietIntentAccuracy: quietIntentAccuracy !== null ? Number(quietIntentAccuracy.toFixed(4)) : null,
  acceptance: "PASSED",
  report: out,
}, null, 2));
process.stdout.write("\n");
