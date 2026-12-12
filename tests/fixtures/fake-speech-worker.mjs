// Deterministic stand-in for `services/local-speech-worker/src/worker.mjs`.
//
// The real worker loads native code and a 300–530 MB GGUF, so the manager's
// safety properties (fencing, hard kill, crash containment, frame validation)
// cannot be exercised in the default test run against it. This child speaks the
// same newline-delimited JSON protocol with no native dependency and can be told
// to misbehave through environment variables:
//
//   FAKE_SPEECH_DELAY_MS=200     delay every transcribe result
//   FAKE_SPEECH_IGNORE_CANCEL=1  ignore `cancel` (forces the hard-kill path)
//   FAKE_SPEECH_CRASH_ON=init|transcribe
//   FAKE_SPEECH_GARBAGE=1        emit a non-JSON line instead of a result
//   FAKE_SPEECH_HUGE=1           emit an oversized line
//   FAKE_SPEECH_WRONG_TURN=1     answer with a different turnId
//   FAKE_SPEECH_TEXT="..."       text to return
//
// It is test scaffolding only and is never imported by application code.

import { createInterface } from "node:readline";

const delayMs = Number(process.env.FAKE_SPEECH_DELAY_MS ?? 0);
const ignoreCancel = process.env.FAKE_SPEECH_IGNORE_CANCEL === "1";
const crashOn = process.env.FAKE_SPEECH_CRASH_ON ?? "";
const garbage = process.env.FAKE_SPEECH_GARBAGE === "1";
const huge = process.env.FAKE_SPEECH_HUGE === "1";
const wrongTurn = process.env.FAKE_SPEECH_WRONG_TURN === "1";
const text = process.env.FAKE_SPEECH_TEXT ?? "open notepad";

let loaded = false;
let cancelled = false;
let timer = null;

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sleep(ms) {
  return new Promise(done => { timer = setTimeout(done, ms); });
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on("line", async line => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ t: "error", id: null, code: "malformed_frame" });
    return;
  }

  if (message.t === "cancel") {
    cancelled = true;
    if (timer) clearTimeout(timer);
    if (!ignoreCancel) send({ t: "cancelled", id: message.id ?? null });
    return;
  }

  if (message.t === "stats") {
    send({ t: "stats", id: message.id, rss: 42, heapUsed: 1, loaded, device: "fake", loadMs: 1 });
    return;
  }

  if (message.t === "init") {
    if (crashOn === "init") process.exit(70);
    loaded = true;
    send({ t: "ready", id: message.id, modelBytes: 1234, loadMs: 1, device: "fake" });
    return;
  }

  if (message.t === "transcribe") {
    if (crashOn === "transcribe") process.exit(70);
    cancelled = false;
    await sleep(delayMs);
    if (huge) {
      process.stdout.write(`${"x".repeat(2 * 1024 * 1024)}\n`);
      return;
    }
    if (garbage) {
      process.stdout.write("not json\n");
      return;
    }
    if (cancelled) {
      send({ t: "error", id: message.id, code: "cancelled" });
      return;
    }
    send({ t: "result", id: message.id, turnId: wrongTurn ? "turn-other" : message.turnId, text, elapsedMs: delayMs, language: "en" });
    return;
  }

  if (message.t === "unload") {
    loaded = false;
    send({ t: "unloaded", id: message.id });
    return;
  }

  if (message.t === "exit") {
    send({ t: "exited", id: message.id });
    process.exit(0);
    return;
  }

  send({ t: "error", id: message.id ?? null, code: "unknown_message" });
});

input.on("close", () => process.exit(0));
