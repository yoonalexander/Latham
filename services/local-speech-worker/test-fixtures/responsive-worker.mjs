// Controlled test fixture: a responsive child process that answers `init`,
// `transcribe` (after a short delay), and `cancel`. Used as the
// cooperative-cancel baseline in scripts/evaluate-local-speech-cancel.mjs and
// to verify that a fresh transcribe succeeds immediately after a cooperative
// cancel completes.
//
// Protocol: newline-delimited JSON on stdin/stdout, matching the real
// worker.mjs wire contract (services/local-speech-worker/src/protocol.mjs).

import { createInterface } from "node:readline";

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on("line", line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message || typeof message !== "object") return;
  if (message.t === "init") {
    process.stdout.write(`${JSON.stringify({ t: "ready", id: message.id })}\n`);
    return;
  }
  if (message.t === "transcribe") {
    // Answer after a short delay so cancel() can race against an in-flight
    // inference request and receive a cooperative ack.
    setTimeout(() => {
      process.stdout.write(`${JSON.stringify({ t: "result", id: message.id, turnId: message.turnId, text: "open notepad", elapsedMs: 1, language: "en" })}\n`);
    }, 100);
    return;
  }
  if (message.t === "cancel") {
    // Acknowledge cancel so the parent's cooperative fence resolves immediately.
    process.stdout.write(`${JSON.stringify({ t: "cancelled", id: message.id })}\n`);
    return;
  }
});
