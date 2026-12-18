// Controlled test fixture: a child process that never responds to any
// message, simulating native ASR compute that cannot even complete model
// loading. Used to exercise the manager's immediate hard-termination path
// when cancel() is called during the "loading" state.
//
// Protocol: newline-delimited JSON on stdin/stdout. Reads lines but never
// writes any response, so the parent's warm() stays in "loading" until the
// load timeout or a cancel-triggered hard kill.

import { createInterface } from "node:readline";

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on("line", () => {
  // Deliberately never respond: init, transcribe, and cancel all go unanswered.
});
