// Failure-path evidence for the Phase 11 local speech worker.
//
//   node scripts/evaluate-local-speech-safety.mjs
//
// These are the cases that must fail closed. Every one of them is exercised
// against the real worker and the real model, because a mocked failure proves
// only that the mock works. Writes `.test-artifacts/speech-benchmark/safety.json`
// and exits non-zero on any regression.

import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { LocalSpeechWorker } from "../services/local-speech-worker/src/manager.mjs";

const root = resolve(".test-artifacts");
const benchmarkDir = join(root, "speech-benchmark");
const asrDir = join(root, "local-ai", "asr");
const workerPath = join(resolve("."), "services", "local-speech-worker", "src", "worker.mjs");
const modulePath = join(asrDir, "node_modules", "transcribe-cpp", "dist", "index.js");
const modelPath = join(asrDir, "models", "cohere-transcribe-2.0-nano-Q5_K_M.gguf");

const corpus = JSON.parse(await readFile(join(benchmarkDir, "corpus.json"), "utf8"));
const commandPcm = readPcm16(await readFile(join(benchmarkDir, corpus.entries.find(entry => entry.kind === "command").file)));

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

function createWorker(options = {}) {
  return new LocalSpeechWorker({ workerPath, modulePath, modelPath, device: "auto", threads: 4, idleUnloadMs: 0, ...options });
}

function sleep(ms) {
  return new Promise(done => setTimeout(done, ms));
}

function processAlive(pid) {
  return new Promise(resolvePromise => {
    if (!pid) { resolvePromise(false); return; }
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'alive' }`], { windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; });
    child.once("close", () => resolvePromise(output.trim() === "alive"));
    child.once("error", () => resolvePromise(false));
  });
}

const results = [];
let failures = 0;

async function check(name, body) {
  try {
    const detail = await body();
    results.push({ name, ok: true, ...detail });
    process.stdout.write(`PASS ${name}\n`);
  } catch (error) {
    failures += 1;
    results.push({ name, ok: false, error: error.message });
    process.stdout.write(`FAIL ${name}: ${error.message}\n`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectCode(promise, code) {
  try {
    await promise;
  } catch (error) {
    if (error.message !== code) throw new Error(`expected ${code}, got ${error.message}`);
    return;
  }
  throw new Error(`expected ${code}, but the call succeeded`);
}

const worker = createWorker();
await worker.warm();
const warmPid = worker.pid;

// 1. Bounded audio: too large, too short, and not whole samples.
await check("rejects-oversized-audio", async () => {
  const oversized = Buffer.alloc(16_000 * 2 * 31);
  await expectCode(worker.transcribe(oversized, { language: "en" }), "audio_too_large");
  assert(worker.state === "warm", `state after rejection was ${worker.state}`);
  return { code: "audio_too_large", bytes: oversized.length };
});

await check("rejects-too-short-audio", async () => {
  await expectCode(worker.transcribe(Buffer.alloc(640), { language: "en" }), "audio_too_short");
  return { code: "audio_too_short", bytes: 640 };
});

await check("rejects-odd-sample-count", async () => {
  await expectCode(worker.transcribe(Buffer.alloc(3201), { language: "en" }), "invalid_audio");
  return { code: "invalid_audio" };
});

await check("rejects-unsupported-language", async () => {
  await expectCode(worker.transcribe(commandPcm, { language: "en-US" }), "unsupported_language");
  return { code: "unsupported_language" };
});

await check("rejects-unsupported-style", async () => {
  await expectCode(worker.transcribe(commandPcm, { language: "en", style: "raw" }), "unsupported_style");
  return { code: "unsupported_style" };
});

await check("rejects-empty-audio", async () => {
  await expectCode(worker.transcribe(new Uint8Array(0), { language: "en" }), "invalid_audio");
  return { code: "invalid_audio" };
});

// 2. A malformed line must not corrupt the stream or wedge the worker.
await check("survives-malformed-frame", async () => {
  const child = spawn(process.execPath, [workerPath], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const frames = [];
  lines.on("line", line => { try { frames.push(JSON.parse(line)); } catch { frames.push({ t: "unparsable" }); } });
  child.stdin.write("{not json}\n");
  await sleep(400);
  child.stdin.write(`${JSON.stringify({ t: "stats", id: "after" })}\n`);
  await sleep(1200);
  child.kill();
  const error = frames.find(frame => frame.code === "malformed_frame");
  const stats = frames.find(frame => frame.t === "stats");
  assert(error, "no malformed_frame error frame");
  assert(stats, "worker did not answer after a malformed frame");
  return { frames: frames.length };
});

// 3. An oversized frame is refused and the worker exits rather than buffering it.
await check("rejects-oversized-frame", async () => {
  const child = spawn(process.execPath, [workerPath], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const frames = [];
  lines.on("line", line => { try { frames.push(JSON.parse(line)); } catch { /* ignored */ } });
  const exited = new Promise(done => child.once("close", code => done(code)));
  child.stdin.write(`${JSON.stringify({ t: "stats", id: "pad", junk: "x".repeat(1600 * 1024) })}\n`);
  const code = await Promise.race([exited, sleep(5000).then(() => "timeout")]);
  child.kill();
  assert(frames.some(frame => frame.code === "frame_too_large"), "no frame_too_large error");
  assert(code === 70, `expected exit code 70, got ${code}`);
  return { exitCode: code };
});

// 4. A stuck inference is bounded and the process is reclaimed.
await check("inference-timeout-kills-worker", async () => {
  const bounded = createWorker({ inferenceTimeoutMs: 1 });
  await bounded.warm();
  const pid = bounded.pid;
  await expectCode(bounded.transcribe(commandPcm, { language: "en" }), "timeout");
  await sleep(300);
  assert(bounded.state === "dead", `state after timeout was ${bounded.state}`);
  assert(!(await processAlive(pid)), "worker survived an inference timeout");
  await bounded.dispose();
  return { state: "dead", pid };
});

// 5. Cancelling during load cannot leave a half-loaded model resident.
await check("cancel-during-load", async () => {
  const loading = createWorker();
  const warming = loading.warm();
  await sleep(120);
  const cancel = await loading.cancel();
  const outcome = await warming.then(() => "resolved", error => error.message);
  const pid = loading.pid;
  await sleep(400);
  assert(outcome !== "resolved", "load resolved after cancellation");
  assert(cancel.killed === true, "cancel during load did not terminate the loader");
  assert(!(await processAlive(pid)), "loader process survived cancellation");
  assert(loading.state === "stopped", `state after load cancellation was ${loading.state}`);
  const recovered = await loading.warm();
  await loading.dispose();
  assert(recovered.loadMs > 0, "warm after cancelled load reported no load");
  return { outcome, killed: cancel.killed };
});

// 6. The resident worker is still healthy after every rejection above.
await check("worker-still-healthy", async () => {
  assert(worker.pid === warmPid, "resident worker was replaced during input rejections");
  const result = await worker.transcribe(commandPcm, { language: "en" });
  assert(result.text.length > 0, "empty transcript after rejection storm");
  return { text: result.text };
});

await worker.dispose();

const report = {
  generatedAt: new Date().toISOString(),
  engine: "transcribe",
  model: "Q5_K_M",
  checks: results,
  failures
};
await mkdir(benchmarkDir, { recursive: true });
await writeFile(join(benchmarkDir, "safety.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`safety: ${results.length - failures}/${results.length} passed\n`);
process.exit(failures === 0 ? 0 : 1);
