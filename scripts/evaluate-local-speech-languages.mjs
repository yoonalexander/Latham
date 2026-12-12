// 14-language spot check for the Phase 11 local speech candidate.
//
//   node scripts/evaluate-local-speech-languages.mjs
//
// Only en-US SAPI voices are installed on the benchmark machine, so synthetic
// multilingual speech cannot be produced locally. These clips are the reference
// audio published with the Cohere model itself (FLEURS sentences, pinned by
// SHA-256 in `scripts/local-speech-manifest.mjs`), which makes them real human
// speech in all 14 supported languages.
//
// Scoring is character error rate: it is well defined for Chinese, Japanese and
// Korean, where whitespace word segmentation does not apply. Word error rate is
// reported alongside for the space-delimited languages.

import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LocalSpeechWorker } from "../services/local-speech-worker/src/manager.mjs";
import { editDistance, percentile } from "./speech-benchmark-scoring.mjs";
import { fleurs } from "./local-speech-manifest.mjs";

const root = resolve(".test-artifacts");
const asrDir = join(root, "local-ai", "asr");
const fleursDir = join(root, "local-ai", "fleurs");
const model = process.argv.find(arg => arg.startsWith("--model="))?.slice(8) ?? "Q5_K_M";
const device = process.argv.find(arg => arg.startsWith("--device="))?.slice(9) ?? "cpu";

const SPACE_DELIMITED = new Set(["en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "ar", "vi"]);

function readPcm16(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 12;
  let channels = 0;
  let sampleRate = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt ") {
      channels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
    }
    if (id === "data") return { pcm: Buffer.from(buffer.subarray(offset + 8, offset + 8 + size)), channels, sampleRate };
    offset += 8 + size + (size % 2);
  }
  throw new Error("wav_missing_data_chunk");
}

function characters(text) {
  return text
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, "")
    .replace(/\s+/gu, "")
    .split("");
}

function words(text) {
  return text.toLowerCase().replace(/[\p{P}\p{S}]/gu, " ").split(/\s+/u).filter(Boolean);
}

const worker = new LocalSpeechWorker({
  workerPath: join(resolve("."), "services", "local-speech-worker", "src", "worker.mjs"),
  modulePath: join(asrDir, "node_modules", "transcribe-cpp", "dist", "index.js"),
  modelPath: join(asrDir, "models", `cohere-transcribe-2.0-nano-${model}.gguf`),
  device,
  threads: 4,
  idleUnloadMs: 0
});
const warm = await worker.warm();

const rows = [];
for (const clip of fleurs.clips) {
  const { pcm, channels, sampleRate } = readPcm16(await readFile(join(fleursDir, clip.file)));
  if (channels !== 1 || sampleRate !== 16000) throw new Error(`${clip.file}: expected 16 kHz mono, got ${sampleRate} Hz/${channels} ch`);
  const startedAt = performance.now();
  const result = await worker.transcribe(pcm, { language: clip.language });
  const elapsedMs = performance.now() - startedAt;
  const referenceChars = characters(clip.reference);
  const hypothesisChars = characters(result.text);
  const cer = referenceChars.length ? editDistance(referenceChars, hypothesisChars) / referenceChars.length : null;
  const referenceWords = words(clip.reference);
  const wer = SPACE_DELIMITED.has(clip.language) && referenceWords.length ? editDistance(referenceWords, words(result.text)) / referenceWords.length : null;
  rows.push({
    language: clip.language,
    id: clip.id,
    seconds: clip.seconds,
    elapsedMs: Math.round(elapsedMs),
    characterErrorRate: cer === null ? null : Number(cer.toFixed(3)),
    wordErrorRate: wer === null ? null : Number(wer.toFixed(3)),
    reference: clip.reference,
    text: result.text
  });
  process.stdout.write(`${clip.language} cer=${cer === null ? "n/a" : cer.toFixed(3)} ${Math.round(elapsedMs)} ms  ${result.text.slice(0, 60)}\n`);
}
await worker.dispose();

const report = {
  generatedAt: new Date().toISOString(),
  engine: "transcribe",
  model,
  device,
  reportedDevice: warm.device,
  source: `${fleurs.repository}@${fleurs.reference}/${fleurs.path}`,
  license: fleurs.license,
  clips: rows.length,
  meanCharacterErrorRate: Number((rows.reduce((sum, row) => sum + (row.characterErrorRate ?? 0), 0) / rows.length).toFixed(3)),
  meanWordErrorRate: Number((rows.filter(row => row.wordErrorRate !== null).reduce((sum, row) => sum + row.wordErrorRate, 0) / rows.filter(row => row.wordErrorRate !== null).length).toFixed(3)),
  latencyP50Ms: Math.round(percentile(rows.map(row => row.elapsedMs), 50)),
  latencyP95Ms: Math.round(percentile(rows.map(row => row.elapsedMs), 95)),
  rows
};
const out = join(root, "speech-benchmark", `languages-${model}-${device}.json`);
await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`languages: mean CER ${(report.meanCharacterErrorRate * 100).toFixed(1)}%, mean WER ${(report.meanWordErrorRate * 100).toFixed(1)}%, p50 ${report.latencyP50Ms} ms -> ${out}\n`);
