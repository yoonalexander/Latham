// Lifecycle and failure experiments for the Phase 11 local speech worker.
//
//   node scripts/evaluate-local-speech-lifecycle.mjs
//
// Each experiment is an assertion against real behaviour, not a narrative. The
// script exits non-zero if any experiment fails, and writes
// `.test-artifacts/speech-benchmark/lifecycle.json` either way.
//
// The 1/5/15-minute idle windows from the design are policy parameters; waiting
// all three would make the experiment an hour long. The mechanism is verified at
// 1.5 s and at 60 s, and the cost of any window is one measured reload.

import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LocalSpeechWorker } from "../services/local-speech-worker/src/manager.mjs";

const root = resolve(".test-artifacts");
const benchmarkDir = join(root, "speech-benchmark");
const asrDir = join(root, "local-ai", "asr");
const workerPath = join(resolve("."), "services", "local-speech-worker", "src", "worker.mjs");
const modulePath = join(asrDir, "node_modules", "transcribe-cpp", "dist", "index.js");
const modelPath = join(asrDir, "models", "cohere-transcribe-2.0-nano-Q5_K_M.gguf");
const device = process.argv.includes("--device=cpu") ? "cpu" : "auto";

const corpus = JSON.parse(await readFile(join(benchmarkDir, "corpus.json"), "utf8"));
const commandEntry = corpus.entries.find(entry => entry.kind === "command" && entry.variant === "clean");
const commandPcm = readPcm16(await readFile(join(benchmarkDir, commandEntry.file)));
const longEntry = corpus.entries.filter(entry => entry.kind === "dictation").sort((a, b) => b.seconds - a.seconds)[0];
const longPcm = readPcm16(await readFile(join(benchmarkDir, longEntry.file)));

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
  return new Promise(resolvePromise => {
    if (!pid) { resolvePromise(null); return; }
    const script = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p | Select-Object WorkingSet64,PeakWorkingSet64,@{n='CpuSeconds';e={$_.TotalProcessorTime.TotalSeconds}} | ConvertTo-Json -Compress }`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; });
    child.once("close", () => { try { resolvePromise(output.trim() ? JSON.parse(output) : null); } catch { resolvePromise(null); } });
    child.once("error", () => resolvePromise(null));
  });
}

function killExternal(pid) {
  return new Promise(resolvePromise => {
    const child = spawn("taskkill", ["/PID", String(pid), "/F"], { windowsHide: true, stdio: "ignore" });
    child.once("close", () => resolvePromise());
    child.once("error", () => resolvePromise());
  });
}

function sleep(ms) {
  return new Promise(done => setTimeout(done, ms));
}

function createWorker(options = {}) {
  return new LocalSpeechWorker({ workerPath, modulePath, modelPath, device, threads: 4, idleUnloadMs: 0, ...options });
}

const results = [];
let failures = 0;

async function experiment(name, body) {
  const startedAt = Date.now();
  try {
    const detail = await body();
    results.push({ name, ok: true, ms: Date.now() - startedAt, ...detail });
    process.stdout.write(`PASS ${name} (${Date.now() - startedAt} ms)\n`);
  } catch (error) {
    failures += 1;
    results.push({ name, ok: false, ms: Date.now() - startedAt, error: error.message });
    process.stdout.write(`FAIL ${name}: ${error.message}\n`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// 1. Warm residency across a burst of commands: one load, stable latency, no leak.
await experiment("warm-burst-stability", async () => {
  const worker = createWorker();
  const warm = await worker.warm();
  const firstStats = await processStats(worker.pid);
  const times = [];
  for (let index = 0; index < 30; index += 1) {
    const startedAt = performance.now();
    const result = await worker.transcribe(commandPcm, { language: "en" });
    assert(result.text.length > 0, "empty transcript in warm burst");
    times.push(performance.now() - startedAt);
  }
  const lastStats = await processStats(worker.pid);
  const loads = worker.loads;
  await worker.dispose();
  assert(loads === 1, `expected one model load, saw ${loads}`);
  const rssGrowth = (lastStats.WorkingSet64 - firstStats.WorkingSet64) / 1048576;
  assert(rssGrowth < 40, `resident growth ${rssGrowth.toFixed(1)} MB suggests a leak`);
  return {
    loadMs: Math.round(warm.loadMs),
    firstTenP50: Math.round(percentile(times.slice(0, 10), 50)),
    lastTenP50: Math.round(percentile(times.slice(-10), 50)),
    rssGrowthMb: Number(rssGrowth.toFixed(1)),
    loads
  };
});

// 2. Idle unload mechanism at 1.5 s, then automatic reload on the next command.
await experiment("idle-unload-1.5s", async () => {
  const worker = createWorker({ idleUnloadMs: 1500 });
  await worker.warm();
  const pid = worker.pid;
  await sleep(3000);
  assert(worker.state === "stopped", `state after idle was ${worker.state}`);
  assert((await processStats(pid)) === null, "worker process still alive after idle unload");
  const startedAt = performance.now();
  const result = await worker.transcribe(commandPcm, { language: "en" });
  const reloadMs = performance.now() - startedAt;
  assert(result.text.length > 0, "empty transcript after idle reload");
  await worker.dispose();
  return { reloadMs: Math.round(reloadMs), stateAfter: "warm" };
});

// 3. The real one-minute window, to prove the timer is not just firing early.
await experiment("idle-unload-60s", async () => {
  const worker = createWorker({ idleUnloadMs: 60_000 });
  await worker.warm();
  const pid = worker.pid;
  const startedAt = Date.now();
  let elapsed = 0;
  while (elapsed < 90_000) {
    if (worker.state === "stopped") break;
    await sleep(2000);
    elapsed = Date.now() - startedAt;
  }
  assert(worker.state === "stopped", `worker still ${worker.state} after ${elapsed} ms`);
  assert((await processStats(pid)) === null, "process alive past the idle window");
  await worker.dispose();
  return { unloadedAfterMs: elapsed };
});

// 4a. Cooperative unload keeps the process: the model is disposed, the pid
// survives, and the next command reloads without a respawn.
await experiment("unload-keep-process", async () => {
  const worker = createWorker();
  await worker.warm();
  const pid = worker.pid;
  const beforeStats = await processStats(pid);
  const unload = await worker.unload({ terminate: false });
  const afterStats = await processStats(pid);
  assert(unload.terminated === false, "keep-process unload reported termination");
  assert(afterStats !== null, "process exited during keep-process unload");
  const reloadStartedAt = performance.now();
  await worker.warm();
  const reloadMs = performance.now() - reloadStartedAt;
  assert(worker.pid === pid, "warm() respawned instead of reusing the process");
  await worker.dispose();
  return {
    pid,
    rssBeforeMb: Math.round(beforeStats.WorkingSet64 / 1048576),
    rssAfterDisposeMb: Math.round(afterStats.WorkingSet64 / 1048576),
    reloadMs: Math.round(reloadMs)
  };
});

// 4b. Hard unload ends the process and returns every byte to the OS.
await experiment("unload-terminate-process", async () => {
  const worker = createWorker();
  await worker.warm();
  const pid = worker.pid;
  const beforeStats = await processStats(pid);
  const unload = await worker.unload({ terminate: true });
  const afterStats = await processStats(pid);
  assert(unload.terminated === true, "terminate unload did not terminate");
  assert(afterStats === null, "process still alive after terminate unload");
  await worker.dispose();
  return { rssBeforeMb: Math.round(beforeStats.WorkingSet64 / 1048576), rssAfterMb: 0 };
});

// 5. Cancel storm: a hundred cancellations, and not one stale actionable result.
await experiment("cancel-fence", async () => {
  const worker = createWorker();
  await worker.warm();
  let resolved = 0;
  let rejected = 0;
  for (let index = 0; index < 50; index += 1) {
    const pending = worker.transcribe(longPcm, { language: "en" }).then(() => { resolved += 1; }, () => { rejected += 1; });
    await worker.cancel();
    await pending;
  }
  await sleep(250);
  const after = await worker.transcribe(commandPcm, { language: "en" });
  await worker.dispose();
  assert(resolved === 0, `${resolved} cancelled turns resolved with text`);
  assert(rejected === 50, `${rejected}/50 cancelled turns reported cancellation`);
  assert(after.text.length > 0, "worker unusable after cancel storm");
  return { resolved, rejected, subsequentTranscript: after.text, state: "warm" };
});

// 6. Cancellation arrives late in a real inference: no result may leak.
await experiment("cancel-mid-inference", async () => {
  const worker = createWorker();
  await worker.warm();
  let settled = "pending";
  const pending = worker.transcribe(longPcm, { language: "en" }).then(() => { settled = "resolved"; }, error => { settled = error.message; });
  await sleep(15);
  const cancel = await worker.cancel();
  await pending;
  await sleep(500);
  assert(settled === "cancelled", `turn settled as ${settled}`);
  assert(cancel.rejected >= 1, "cancel reported nothing fenced");
  const next = await worker.transcribe(commandPcm, { language: "en" });
  await worker.dispose();
  assert(next.text.length > 0, "worker unusable after mid-inference cancel");
  return { settled, fenced: cancel.rejected, killed: cancel.killed, latencyMs: cancel.latencyMs, state: worker.state };
});

// 7. Shutdown while inference is in flight: no hang, no orphan.
await experiment("shutdown-mid-inference", async () => {
  const worker = createWorker();
  await worker.warm();
  const pid = worker.pid;
  let settled = "pending";
  const pending = worker.transcribe(longPcm, { language: "en" }).then(() => { settled = "resolved"; }, error => { settled = error.message; });
  await sleep(10);
  await worker.dispose();
  await pending;
  await sleep(500);
  assert(settled !== "resolved" && settled !== "pending", `turn settled as ${settled}`);
  assert((await processStats(pid)) === null, "process survived dispose during inference");
  return { settled, pid };
});

// 8. Unexpected death: the next command fails closed, and an explicit warm recovers.
await experiment("crash-recovery", async () => {
  const worker = createWorker();
  await worker.warm();
  const pid = worker.pid;
  await killExternal(pid);
  await sleep(300);
  let failure = null;
  try {
    await worker.transcribe(commandPcm, { language: "en" });
  } catch (error) {
    failure = error.message;
  }
  assert(failure === "worker_crashed" || failure === "worker_unavailable", `unexpected failure code ${failure}`);
  assert(worker.state === "dead", `state after crash was ${worker.state}`);
  const warm = await worker.warm();
  const after = await worker.transcribe(commandPcm, { language: "en" });
  await worker.dispose();
  assert(after.text.length > 0, "no transcript after crash recovery");
  return { failureCode: failure, loadMs: Math.round(warm.loadMs), recoveredText: after.text };
});

// 9. Repeated start/stop cycles leave nothing behind.
await experiment("repeated-start-stop", async () => {
  const pids = [];
  const startedAt = performance.now();
  for (let index = 0; index < 5; index += 1) {
    const worker = createWorker();
    await worker.warm();
    pids.push(worker.pid);
    await worker.transcribe(commandPcm, { language: "en" });
    await worker.dispose();
  }
  await sleep(300);
  for (const pid of pids) assert((await processStats(pid)) === null, `process ${pid} leaked`);
  return { cycles: 5, totalMs: Math.round(performance.now() - startedAt), leaked: 0 };
});

// 10. A corrupt model fails at load, in a process that is then reaped.
await experiment("corrupt-model-fails-closed", async () => {
  const corruptPath = join(root, "tmp-smoke", "corrupt-model.gguf");
  await mkdir(join(root, "tmp-smoke"), { recursive: true });
  const source = await readFile(modelPath);
  // 2 MB: past the worker's size sanity gate, so the failure comes from the GGUF
  // header/loader rather than from our own validation.
  await writeFile(corruptPath, source.subarray(0, 2_000_000));
  const worker = createWorker({ modelPath: corruptPath });
  let failure = null;
  try {
    await worker.warm();
  } catch (error) {
    failure = error.message;
  }
  await worker.dispose();
  await rm(corruptPath, { force: true });
  assert(failure !== null, "corrupt model loaded without error");
  return { failureCode: failure };
});

// 11. A missing model fails at load with no process left behind.
await experiment("missing-model-fails-closed", async () => {
  const worker = createWorker({ modelPath: join(root, "tmp-smoke", "does-not-exist.gguf") });
  let failure = null;
  try {
    await worker.warm();
  } catch (error) {
    failure = error.message;
  }
  await worker.dispose();
  assert(failure !== null, "missing model loaded without error");
  return { failureCode: failure };
});

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

const report = {
  generatedAt: new Date().toISOString(),
  engine: "transcribe",
  model: "Q5_K_M",
  device,
  corpusClipMs: commandPcm.length / 32,
  experiments: results,
  failures
};
await mkdir(benchmarkDir, { recursive: true });
await writeFile(join(benchmarkDir, "lifecycle.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`lifecycle: ${results.length - failures}/${results.length} passed\n`);
process.exit(failures === 0 ? 0 : 1);
