// Wire contract between the Latham main process and the isolated speech worker.
//
// The worker side and the manager side both import this module so a message can
// never be "valid on send, unchecked on receive". Every field is bounded before
// it reaches native code.

export const MAX_PCM16_BYTES = 16_000 * 2 * 30; // 30 s of 16 kHz mono PCM16
export const MIN_PCM16_BYTES = 16_000 * 2 * 0.05; // 50 ms — below this nothing can be said
export const MAX_TEXT_CHARS = 2000;
// Base64 of a maximum-length utterance plus room for the JSON envelope. This
// must exceed the largest legal payload, or a valid 30 s utterance would be
// rejected as a framing fault instead of transcoded.
export const MAX_LINE_BYTES = Math.ceil(MAX_PCM16_BYTES / 3) * 4 + 64 * 1024;

export const LANGUAGES = ["en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"];
export const STYLES = ["verbatim", "clean"];
export const DEVICE_POLICIES = ["auto", "cpu"];

const idPattern = /^[a-z0-9-]{1,64}$/;

export function isValidId(value) {
  return typeof value === "string" && idPattern.test(value);
}

// Decodes a base64 PCM16 payload with hard bounds. Returns a Uint8Array whose
// byteOffset is 0 so it can be viewed as Int16Array without copying.
export function decodePcm16Base64(value) {
  if (typeof value !== "string" || value.length === 0) throw new Error("invalid_audio");
  if (value.length > Math.ceil(MAX_PCM16_BYTES / 3) * 4) throw new Error("audio_too_large");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length % 2 !== 0) throw new Error("invalid_audio");
  if (bytes.length < MIN_PCM16_BYTES) throw new Error("audio_too_short");
  if (bytes.length > MAX_PCM16_BYTES) throw new Error("audio_too_large");
  return bytes;
}

export function pcm16ToFloat32(bytes) {
  const view = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
  const out = new Float32Array(view.length);
  for (let index = 0; index < view.length; index++) {
    const sample = view[index] / 32768;
    if (!Number.isFinite(sample)) throw new Error("invalid_audio");
    out[index] = sample;
  }
  return out;
}

export function validateTranscript(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Error("invalid_transcript");
  // Control characters never belong in a transcript heading for a command
  // parser or a bound text field.
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (text.length > MAX_TEXT_CHARS) throw new Error("transcript_too_long");
  return text;
}

export function parseInit(message) {
  if (!isValidId(message.id)) throw new Error("invalid_request");
  if (typeof message.modelPath !== "string" || !message.modelPath) throw new Error("invalid_request");
  if (typeof message.modulePath !== "string" || !message.modulePath) throw new Error("invalid_request");
  const device = message.device ?? "auto";
  if (!DEVICE_POLICIES.includes(device)) throw new Error("invalid_device");
  const threads = message.threads ?? 0;
  if (!Number.isInteger(threads) || threads < 0 || threads > 32) throw new Error("invalid_threads");
  return { id: message.id, modelPath: message.modelPath, modulePath: message.modulePath, device, threads };
}

export function parseTranscribe(message) {
  if (!isValidId(message.id)) throw new Error("invalid_request");
  if (!isValidId(message.turnId)) throw new Error("invalid_turn");
  const language = message.language ?? "en";
  // The pinned Cohere Transcribe 2 Nano runtime does not natively support
  // automatic language detection: "auto" is accepted as a user-facing setting
  // but is resolved to "en" before reaching the model. This limitation is
  // disclosed in docs/evaluation.md (WP 11.4.3, F5).
  const resolvedLanguage = language === "auto" ? "en" : language;
  if (!LANGUAGES.includes(resolvedLanguage)) throw new Error("unsupported_language");
  const style = message.style ?? "verbatim";
  if (!STYLES.includes(style)) throw new Error("unsupported_style");
  return { id: message.id, turnId: message.turnId, language: resolvedLanguage, style, pcm: decodePcm16Base64(message.pcm16) };
}

// Manager-side result validation. A native library returning a hostile or
// corrupt string must not become an actionable transcript.
export function parseResult(message, expected) {
  if (message.turnId !== expected.turnId) throw new Error("stale_result");
  const text = validateTranscript(message.text);
  const elapsedMs = message.elapsedMs;
  if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > 600_000) throw new Error("invalid_result");
  return { text, elapsedMs, language: typeof message.language === "string" ? message.language.slice(0, 8) : "" };
}
