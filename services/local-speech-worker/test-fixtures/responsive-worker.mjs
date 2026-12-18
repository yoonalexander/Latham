// Controlled test fixture: a responsive child process that answers `init` and
// `cancel` but deliberately does NOT answer `transcribe`. This lets cancel()
// race against an active inference request and receive a cooperative ack,
// exercising the cooperative-cancel path (killed: false, no fence wait) as a
// baseline contrast to the hard-kill path.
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
  // Deliberately never answer transcribe: the inference stays "in flight" so
  // cancel() has an active request to fence.
  if (message.t === "cancel") {
    // Acknowledge cancel so the parent's cooperative fence resolves immediately.
    process.stdout.write(`${JSON.stringify({ t: "cancelled", id: message.id })}\n`);
    return;
  }
});
