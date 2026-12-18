// Controlled test fixture: an unresponsive child process that simulates
// native ASR compute wedged in place.
//
// It acknowledges `init` so the parent's warm() reaches "warm", but it never
// responds to `transcribe` results or `cancel` acknowledgements. This forces
// the parent manager's cooperative cancel fence (cancelFenceMs) to expire,
// exercising the hard-termination (SIGKILL) path rather than a cooperative
// abort. Used by tests/security/local-speech-worker-hard-kill.test.ts.
//
// Protocol: newline-delimited JSON on stdin/stdout, matching the real
// worker.mjs wire contract (services/local-speech-worker/src/protocol.mjs).

import { createInterface } from "node:readline";

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on("line", line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message || typeof message !== "object") return;
  // Acknowledge init so warm() completes and the child reaches "warm".
  if (message.t === "init") {
    process.stdout.write(`${JSON.stringify({ t: "ready", id: message.id })}\n`);
    return;
  }
  // Deliberately never respond to transcribe or cancel. Native compute is
  // wedged and cannot be interrupted cooperatively, so the parent must
  // hard-terminate after the cancel fence expires.
});
