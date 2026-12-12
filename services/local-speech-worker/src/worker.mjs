// Isolated local speech inference worker (Phase 11.1 prototype).
//
// Runs as a plain Node child process owned by the Latham main process. It has
// no microphone access, no network use, no file writes and no computer-control
// authority. Audio arrives as bounded in-memory PCM16 in a JSON frame; text
// leaves the same way. No temporary audio or transcript file is ever created.
//
// Protocol: newline-delimited JSON on stdin/stdout. Mutating requests are
// serialized; `cancel` and `stats` are answered immediately, so a Stop fence
// never queues behind the inference it is meant to stop. The parent still
// enforces the hard fence by killing this process, so nothing here is trusted
// to unblock a cancelled turn.

import { createInterface } from "node:readline";
import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { MAX_LINE_BYTES, parseInit, parseTranscribe, pcm16ToFloat32, validateTranscript } from "./protocol.mjs";

let model = null;
let session = null;
let loadMs = 0;
let deviceLabel = "";
let controller = null;

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function codeOf(error) {
  if (error?.name === "Aborted") return "cancelled";
  const message = error?.message;
  return typeof message === "string" && /^[a-z_]+$/.test(message) ? message : "worker_error";
}

function fail(id, code) {
  send({ t: "error", id, code: typeof code === "string" ? code : "worker_error" });
}

async function init(message) {
  if (model) throw new Error("already_loaded");
  const spec = parseInit(message);
  const stats = statSync(spec.modelPath);
  if (!stats.isFile() || stats.size < 1_000_000) throw new Error("invalid_model");
  const binding = await import(pathToFileURL(spec.modulePath).href);
  const t0 = performance.now();
  let options = { backend: "auto" };
  if (spec.device === "cpu") {
    const devices = await binding.getAvailableBackendsAsync();
    const cpu = devices.find(device => device.deviceType === "cpu");
    if (!cpu) throw new Error("cpu_backend_unavailable");
    // Exact device selection never falls back to another backend.
    options = { device: cpu };
    deviceLabel = `cpu:${String(cpu.description).trim()}`;
  }
  try {
    model = await binding.TranscribeModel.load(spec.modelPath, options);
  } catch (error) {
    if (error?.name === "BackendError") throw new Error("backend_unavailable");
    throw error;
  }
  if (spec.device !== "cpu") {
    const device = model.device;
    deviceLabel = device ? `${device.deviceType}:${device.name}` : "auto";
  }
  session = model.createSession({ nThreads: spec.threads });
  loadMs = performance.now() - t0;
  return { modelBytes: stats.size, loadMs, device: deviceLabel };
}

async function transcribe(message) {
  if (!model || !session) throw new Error("model_not_loaded");
  if (controller) throw new Error("busy");
  const spec = parseTranscribe(message);
  const pcm = pcm16ToFloat32(spec.pcm);
  const run = new AbortController();
  controller = run;
  const t0 = performance.now();
  try {
    const result = await session.run(pcm, {
      language: spec.language,
      timestamps: "none",
      transcriptStyle: spec.style,
      signal: run.signal
    });
    const elapsedMs = performance.now() - t0;
    return { text: validateTranscript(result.text), elapsedMs, language: String(result.language ?? "").slice(0, 8) };
  } finally {
    controller = null;
  }
}

async function unload() {
  controller?.abort();
  if (session) { session.dispose(); session = null; }
  if (model) { model.dispose(); model = null; }
}

async function handle(message) {
  if (!message || typeof message !== "object") throw new Error("invalid_request");
  switch (message.t) {
    case "init": {
      const value = await init(message);
      send({ t: "ready", id: message.id, ...value });
      return;
    }
    case "transcribe": {
      const value = await transcribe(message);
      send({ t: "result", id: message.id, turnId: message.turnId, ...value });
      return;
    }
    case "unload": {
      await unload();
      send({ t: "unloaded", id: message.id });
      return;
    }
    case "exit": {
      await unload();
      send({ t: "exited", id: message.id });
      process.exit(0);
      return;
    }
    default:
      throw new Error("unknown_message");
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();

input.on("line", line => {
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
    fail(null, "frame_too_large");
    process.exit(70);
    return;
  }
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    fail(null, "malformed_frame");
    return;
  }
  // Immediate, unserialized control paths.
  if (message?.t === "cancel") {
    controller?.abort();
    send({ t: "cancelled", id: message.id ?? null });
    return;
  }
  if (message?.t === "stats") {
    const usage = process.memoryUsage();
    send({ t: "stats", id: message.id ?? null, rss: usage.rss, heapUsed: usage.heapUsed, loaded: Boolean(model), device: deviceLabel, loadMs });
    return;
  }
  queue = queue.then(async () => {
    try {
      await handle(message);
    } catch (error) {
      fail(message?.id ?? null, codeOf(error));
    }
  });
});

input.on("close", () => { process.exit(0); });

process.on("uncaughtException", error => {
  fail(null, codeOf(error));
  process.exit(70);
});

process.on("unhandledRejection", () => {
  fail(null, "worker_crashed");
  process.exit(70);
});
