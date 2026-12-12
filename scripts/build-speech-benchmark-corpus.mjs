// Builds the derived Phase 11 speech-benchmark corpus from the SAPI base clips.
//
//   powershell -File scripts/generate-speech-benchmark-corpus.ps1
//   node scripts/build-speech-benchmark-corpus.mjs
//   node scripts/evaluate-local-speech.mjs
//
// Derived variants are generated here, in Node, so they are deterministic: a
// seeded PRNG produces the noise bed and the gain stage is a plain multiply.
// Nothing about the corpus depends on a model, a device or a vendor.
//
// Variants:
//   * `quiet`   — speech at -20 dB RMS (a distant or softly spoken user);
//   * `noise`   — speech at 10 dB SNR against seeded white noise;
//   * `silence` — pure digital silence, the hallucination probe;
//   * `noise-only` — non-speech noise, the other hallucination probe.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(".test-artifacts/speech-benchmark");
const baseDir = join(root, "base");
const variantDir = join(root, "variants");

function readWav(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 12;
  let pcm = null;
  let sampleRate = 0;
  let channels = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt ") {
      channels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
    }
    if (id === "data") { pcm = buffer.subarray(offset + 8, offset + 8 + size); break; }
    offset += 8 + size + (size % 2);
  }
  if (!pcm) throw new Error("wav_missing_data_chunk");
  if (sampleRate !== 16000 || channels !== 1) throw new Error(`unexpected_wav_format_${sampleRate}_${channels}`);
  const samples = new Float32Array(pcm.length / 2);
  for (let index = 0; index < samples.length; index += 1) samples[index] = view.getInt16(pcm.byteOffset + index * 2, true) / 32768;
  return samples;
}

function writeWav(samples) {
  const dataBytes = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24);
  buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + index * 2);
  }
  return buffer;
}

function rms(samples) {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

function gain(samples, factor) {
  const out = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) out[index] = samples[index] * factor;
  return out;
}

// mulberry32: tiny, deterministic, and good enough for a noise bed.
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mixNoise(samples, snrDb, seed) {
  const random = prng(seed);
  const speechRms = rms(samples.filter(sample => Math.abs(sample) > 1e-4)) || 1e-3;
  const noiseRms = speechRms / 10 ** (snrDb / 20);
  const out = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const noise = (random() * 2 - 1) * noiseRms * Math.sqrt(3);
    out[index] = samples[index] + noise;
  }
  return out;
}

function silence(seconds) {
  return new Float32Array(Math.round(seconds * 16000));
}

function noiseOnly(seconds, level, seed) {
  const random = prng(seed);
  const out = new Float32Array(Math.round(seconds * 16000));
  for (let index = 0; index < out.length; index += 1) out[index] = (random() * 2 - 1) * level;
  return out;
}

const manifest = JSON.parse((await readFile(join(baseDir, "manifest.json"), "utf8")).replace(/^\uFEFF/, ""));
await mkdir(variantDir, { recursive: true });

const entries = [];

for (const entry of manifest.entries) {
  const samples = readWav(await readFile(join(baseDir, entry.file)));
  entries.push({
    id: entry.id,
    kind: entry.kind,
    intent: entry.intent ?? null,
    reference: entry.reference,
    voice: entry.voice,
    file: `base/${entry.file}`,
    seconds: Number((samples.length / 16000).toFixed(3)),
    variant: "clean"
  });
  const slug = entry.id.replace(/-zira$/, "");
  if (!entry.id.endsWith("-zira")) continue;
  const quiet = gain(samples, 0.1);
  const quietFile = `${slug}-quiet.wav`;
  await writeFile(join(variantDir, quietFile), writeWav(quiet));
  entries.push({ id: `${slug}-quiet`, kind: entry.kind, intent: entry.intent ?? null, reference: entry.reference, voice: entry.voice, file: `variants/${quietFile}`, seconds: Number((samples.length / 16000).toFixed(3)), variant: "quiet" });
  const noisy = mixNoise(samples, 10, 0x51ed270b);
  const noiseFile = `${slug}-noise.wav`;
  await writeFile(join(variantDir, noiseFile), writeWav(noisy));
  entries.push({ id: `${slug}-noise`, kind: entry.kind, intent: entry.intent ?? null, reference: entry.reference, voice: entry.voice, file: `variants/${noiseFile}`, seconds: Number((samples.length / 16000).toFixed(3)), variant: "noise" });
}

// Hallucination probes. These have no reference text at all: any non-empty
// transcript is a false insertion that would become an actionable command.
for (const seconds of [1, 2, 3]) {
  const file = `silence-${seconds}s.wav`;
  await writeFile(join(variantDir, file), writeWav(silence(seconds)));
  entries.push({ id: `silence-${seconds}s`, kind: "silence", intent: null, reference: "", voice: null, file: `variants/${file}`, seconds, variant: "silence" });
}
for (const seconds of [2, 5]) {
  const file = `noise-only-${seconds}s.wav`;
  await writeFile(join(variantDir, file), writeWav(noiseOnly(seconds, 0.02, 0x2f6a1c3d)));
  entries.push({ id: `noise-only-${seconds}s`, kind: "noise", intent: null, reference: "", voice: null, file: `variants/${file}`, seconds, variant: "noise-only" });
}

const corpus = {
  generatedAt: new Date().toISOString(),
  source: manifest.source,
  sampleRate: 16000,
  channels: 1,
  bitsPerSample: 16,
  voices: manifest.voices,
  counts: {
    total: entries.length,
    commands: entries.filter(entry => entry.kind === "command").length,
    dictation: entries.filter(entry => entry.kind === "dictation").length,
    names: entries.filter(entry => entry.kind === "name").length,
    silence: entries.filter(entry => entry.kind === "silence").length,
    noise: entries.filter(entry => entry.kind === "noise").length
  },
  entries
};

await writeFile(join(root, "corpus.json"), `${JSON.stringify(corpus, null, 2)}\n`);
process.stdout.write(`corpus: ${entries.length} clips (${corpus.counts.commands} commands, ${corpus.counts.dictation} dictation, ${corpus.counts.names} names, ${corpus.counts.silence} silence, ${corpus.counts.noise} noise)\n`);
