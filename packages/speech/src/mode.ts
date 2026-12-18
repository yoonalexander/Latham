// Transcription mode resolver for WP 11.4.3.
//
// Pure, testable contract: given a request purpose ("command" or "dictation")
// and a user style preference ("verbatim" or "clean"), resolves the effective
// transcription mode. Commands always resolve to Verbatim regardless of user
// preference. Dictation defaults to Verbatim and resolves to Clean only with
// an explicit opt-in. No production voice pipeline wiring is introduced here;
// WP 11.4.4 consumes this resolver when wiring speech modes.
// The protocol accepts both "verbatim" and "clean" styles (see
// services/local-speech-worker/src/protocol.mjs STYLES), but native runtime
// support for Clean dictation has not been verified by actual inference.
// Commands always use Verbatim. Clean is retained as a declared preference
// for future dictation integration; it is not exposed as a functioning
// production capability in this work package.
//
export type SpeechPurpose = "command" | "dictation";
export type SpeechMode = "verbatim" | "clean";

// Resolves the effective transcription mode for a request.
//
//   purpose  — "command" for app/command utterances; "dictation" for free-form
//              text entry.
//   style    — the user's saved speechStyle preference ("verbatim" or "clean").
//
// Returns "verbatim" for all commands regardless of style, and for dictation
// when no Clean opt-in is saved. Returns "clean" only for dictation with an
// explicit Clean preference. Never weakens command safety or alters command
// text.
//
export function resolveSpeechMode(purpose: SpeechPurpose, style: SpeechMode): SpeechMode {
  if (purpose === "command") return "verbatim";
  // Dictation: Clean is an explicit opt-in; otherwise Verbatim.
  return style === "clean" ? "clean" : "verbatim";
}
