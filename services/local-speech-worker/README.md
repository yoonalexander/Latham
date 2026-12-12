# Local speech worker (Phase 11.1 feasibility prototype)

An isolated, Latham-owned Node child process that runs Cohere Transcribe 2 Nano
through `transcribe-cpp`'s supported TypeScript/Koffi binding. **It is not wired
into Latham's production speech pipeline.** Production integration is WP 11.4
and is gated on the WP 11.1/11.2 review.

## Why a child process

`transcribe.cpp` is native code. A fault in `ggml`, in a CPU kernel, or in a
Vulkan driver must not be able to take down the Electron main process, the tray,
the companion window, or the Stop hotkey. The manager also needs a hard fence:
`transcribe.cpp` allows one compute per model and cannot be interrupted from
JavaScript mid–matrix-multiply, so the only reliable stop is terminating the
process.

## Authority boundary

The worker has **no computer-control authority, no microphone access, no network
use and no file writes**. It receives bounded in-memory PCM16 in a JSON frame and
returns validated text. `tests/security/local-speech-worker.test.ts` asserts that
the worker sources import no network, filesystem-write, or process-spawning
module.

## Wire protocol

Newline-delimited JSON on stdin/stdout, one bounded frame per line.

| Direction | Message | Notes |
|---|---|---|
| → worker | `{t:"init", modelPath, modulePath, device:"auto"\|"cpu", threads}` | Loads the GGUF and creates one session. |
| → worker | `{t:"transcribe", turnId, pcm16, language, style}` | `pcm16` is base64 PCM16 mono 16 kHz, 50 ms–30 s. |
| → worker | `{t:"cancel"}` | Cooperative `AbortSignal`; answered immediately, never queued behind inference. |
| → worker | `{t:"unload"}` / `{t:"exit"}` / `{t:"stats"}` | Model disposal is idempotent. |
| ← manager | `ready` / `result` / `error` / `cancelled` / `unloaded` / `stats` | Every frame carries the request `id`; results also carry `turnId`. |

`src/protocol.mjs` is imported by both sides, so a payload cannot be valid on
send and unchecked on receive.

## Manager guarantees (`src/manager.mjs`)

* **Generation fence.** `cancel()` increments a generation, rejects the pending
  promise synchronously and discards any late result by `turnId`. A cancelled
  turn cannot become actionable.
* **Bounded cooperative stop, then hard kill.** The worker gets
  `cancelFenceMs` (default 250 ms) to abort. If it does not answer, the process
  is terminated. A stuck inference hits `inferenceTimeoutMs` and is killed.
* **Crash containment.** A dead worker rejects with `worker_crashed` and stays
  dead. Nothing auto-retries; nothing falls back to cloud.
* **Configurable residency.** `idleUnloadMs` (default 5 min, `0` disables) and
  `unload({ terminate })` for both "free the weights, keep the process" and "end
  the process" behaviour.
* **No caches, no files.** The only state is in memory.

## Using it in a benchmark

```js
import { LocalSpeechWorker } from "./services/local-speech-worker/src/manager.mjs";

const worker = new LocalSpeechWorker({
  workerPath: "services/local-speech-worker/src/worker.mjs",
  modulePath: ".test-artifacts/local-ai/asr/node_modules/transcribe-cpp/dist/index.js",
  modelPath: ".test-artifacts/local-ai/asr/models/cohere-transcribe-2.0-nano-Q8_0.gguf",
  device: "cpu",
  threads: 4
});
await worker.warm();
const { text, elapsedMs } = await worker.transcribe(pcm16Bytes, { language: "en" });
await worker.dispose();
```

Set up the pinned runtime and models with `node scripts/setup-local-speech-runtime.mjs`,
then run `node scripts/evaluate-local-speech.mjs` and
`node scripts/evaluate-local-speech-safety.mjs`.
