import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { tmpdir } from "node:os";
import { LocalSpeechWorker } from "../services/local-speech-worker/src/manager.mjs";

function parseCycles() {
  const arg = process.argv.find(a => a.startsWith("--cycles="));
  const raw = arg ? Number(arg.slice("--cycles=".length)) : 5;
  if (!Number.isInteger(raw) || raw < 1 || raw > 1000) {
    throw new Error(`Invalid --cycles value: ${arg}`);
  }
  return raw;
}

function readPcmFromWav(wavPath) {
  const wav = readFileSync(wavPath);
  let offset = 44;
  let length = wav.length - 44;
  for (let at = 12; at + 8 <= wav.length;) {
    const size = wav.readUInt32LE(at + 4);
    if (wav.toString("ascii", at, at + 4) === "data") {
      offset = at + 8;
      length = size;
      break;
    }
    at += 8 + size + (size % 2);
  }
  return wav.subarray(offset, offset + length);
}

function getEphemeralPort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.unref();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (!addr || typeof addr === "string") return rej(new Error("no_ephemeral_port"));
      const port = addr.port;
      s.close(err => (err ? rej(err) : res(port)));
    });
  });
}

function listLlamaServerPids() {
  try {
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-Command", "Get-Process -Name 'llama-server' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id"],
      { encoding: "utf8", windowsHide: true }
    ).trim();
    return out ? out.split(/\r?\n/).map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n > 0) : [];
  } catch {
    return [];
  }
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function countTempAudioFiles(dir) {
  if (!existsSync(dir)) return 0;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && /\.(wav|pcm|raw)$/i.test(entry.name)) count++;
  }
  return count;
}

async function runSpeechCycle(pcm) {
  const workerPath = resolve("services/local-speech-worker/src/worker.mjs");
  const modelPath = resolve(".test-artifacts/local-ai/asr/models/cohere-transcribe-2.0-nano-Q5_K_M.gguf");
  const modulePath = resolve(".test-artifacts/local-ai/asr/node_modules/transcribe-cpp/dist/index.js");

  const t0 = performance.now();
  const worker = new LocalSpeechWorker({
    workerPath,
    modelPath,
    modulePath,
    device: "cpu",
    threads: 4,
    idleUnloadMs: 60_000
  });
  try {
    await worker.warm();
    const result = await worker.transcribe(pcm, { language: "en" });
    const text = result?.text ?? "";
    if (!/open notepad/i.test(text)) {
      throw new Error(`Unexpected speech transcript: "${text}"`);
    }
    return { elapsedMs: Number((performance.now() - t0).toFixed(1)), transcript: text };
  } finally {
    await worker.unload({ terminate: true }).catch(() => {});
    await worker.waitForExit().catch(() => {});
  }
}

const SELECTION_GRAMMAR = [
  'root ::= "{" ws "\\"decision\\"" ws ":" ws decision ws "," ws "\\"candidateId\\"" ws ":" ws cid ws "}"',
  'decision ::= "\\"select\\"" | "\\"abstain\\""',
  'cid ::= "\\"btn_save\\"" | "null"',
  'ws ::= [ \\t\\n\\r]*'
].join("\n");

async function waitForHealth(baseUrl, bearer, child, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`llama-server exited early with ${child.exitCode}`);
    try {
      const res = await fetch(`${baseUrl}/health`, { headers: { Authorization: `Bearer ${bearer}` } });
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error("llama-server health timeout");
}

function killChild(child) {
  return new Promise(res => {
    if (!child || child.exitCode !== null) return res();
    const timer = setTimeout(() => {
      try {
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      } catch {
        // already dead
      }
      res();
    }, 1000);
    child.once("exit", () => {
      clearTimeout(timer);
      res();
    });
    try {
      child.kill();
    } catch {
      clearTimeout(timer);
      res();
    }
  });
}

async function runReasoningCycle() {
  const vulkanExe = resolve(".test-artifacts/local-ai/reasoning/vulkan/llama-server.exe");
  const cpuExe = resolve(".test-artifacts/local-ai/reasoning/cpu/llama-server.exe");
  const exe = existsSync(vulkanExe) ? vulkanExe : cpuExe;
  const backend = existsSync(vulkanExe) ? "vulkan" : "cpu";
  const modelPath = resolve(".test-artifacts/local-ai/reasoning/models/qwen2.5-1.5b-instruct-q4_k_m.gguf");
  const port = await getEphemeralPort();
  const bearer = randomBytes(32).toString("hex");
  const baseUrl = `http://127.0.0.1:${port}`;
  const args = [
    "-m", modelPath,
    "--host", "127.0.0.1",
    "--port", String(port),
    "--api-key", bearer,
    "-c", "1024",
    "-t", "4",
    "--no-webui",
    "-ngl", backend === "vulkan" ? "99" : "0"
  ];

  const t0 = performance.now();
  const child = spawn(exe, args, { stdio: "ignore", windowsHide: true });
  try {
    await waitForHealth(baseUrl, bearer, child);
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bearer}`
      },
      body: JSON.stringify({
        messages: [
          { role: "system", content: "Select the matching button ID in JSON." },
          { role: "user", content: 'Command: "Click Save". Candidates: [{"id":"btn_save","label":"Save"}]' }
        ],
        grammar: SELECTION_GRAMMAR,
        max_tokens: 64,
        temperature: 0
      })
    });
    if (!res.ok) throw new Error(`llama-server HTTP ${res.status}`);
    const body = await res.json();
    const content = body?.choices?.[0]?.message?.content ?? "";
    const parsed = JSON.parse(content);
    if (parsed.decision !== "select" && parsed.decision !== "abstain") {
      throw new Error(`Invalid GBNF decision: ${content}`);
    }
    return { elapsedMs: Number((performance.now() - t0).toFixed(1)), backend, decision: parsed.decision, candidateId: parsed.candidateId };
  } finally {
    await killChild(child);
  }
}

async function main() {
  const cycles = parseCycles();
  const wavPath = resolve(".test-artifacts/speech-benchmark/base/open_notepad-zira.wav");
  const pcm = readPcmFromWav(wavPath);
  const startRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
  const initialTempAudio = countTempAudioFiles(tmpdir());
  const baselineOrphans = listLlamaServerPids();

  let maxRssMb = startRssMb;
  const speechLatencies = [];
  const reasoningLatencies = [];
  const cycleResults = [];

  for (let i = 1; i <= cycles; i++) {
    const speech = await runSpeechCycle(pcm);
    const reasoning = await runReasoningCycle();
    const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
    if (rssMb > maxRssMb) maxRssMb = rssMb;
    speechLatencies.push(speech.elapsedMs);
    reasoningLatencies.push(reasoning.elapsedMs);
    cycleResults.push({ cycle: i, speech, reasoning, rssMb });
    console.log(`[cycle ${i}/${cycles}] speech=${speech.elapsedMs}ms reasoning=${reasoning.elapsedMs}ms (${reasoning.backend}) rss=${rssMb}MB`);
  }

  const endRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
  const finalTempAudio = countTempAudioFiles(tmpdir());
  const tempAudioDelta = Math.max(0, finalTempAudio - initialTempAudio);
  const remainingOrphans = listLlamaServerPids().filter(pid => !baselineOrphans.includes(pid));

  const report = {
    status: tempAudioDelta === 0 && remainingOrphans.length === 0 ? "PASS" : "FAIL",
    timestamp: new Date().toISOString(),
    cyclesCompleted: cycles,
    rssMb: { start: startRssMb, end: endRssMb, max: maxRssMb },
    speechMedianMs: Number(median(speechLatencies).toFixed(1)),
    reasoningMedianMs: Number(median(reasoningLatencies).toFixed(1)),
    tempAudioFilesCreated: tempAudioDelta,
    orphanedLlamaServerPids: remainingOrphans,
    cycles: cycleResults
  };

  const outDir = resolve(".test-artifacts/soak");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "phase14-soak-report.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, reportPath: outPath }, null, 2));

  if (report.status !== "PASS") process.exit(1);
}

await main();
