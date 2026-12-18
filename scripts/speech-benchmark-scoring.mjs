// Deterministic scoring used by the Phase 11 speech benchmark.
//
// The point of a closed-vocabulary intent matcher is to make "command intent
// accuracy" a hard number rather than a judgment call: a transcript either maps
// to exactly one benchmark intent or it does not. Anything unrecognized is
// `null`, which never counts as a success — silence, a hallucinated sentence, or
// the wrong member of a confusable pair all fail.

export function normalizeText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Spoken forms that must map to the same intent. Keep these as full normalized
// utterances, not prefixes: `scroll down` must never absorb `scroll down twice`.
const PHRASES = new Map([
  ["search piano music", "search_piano"],
  ["search for piano music", "search_piano"],
  ["search ludwig", "search_ludwig"],
  ["search for ludwig", "search_ludwig"],
  ["search latham", "search_latham"],
  ["search for latham", "search_latham"],
  ["focus search", "focus_search"],
  ["focus the search", "focus_search"],
  ["scroll down", "scroll_down"],
  ["scroll up", "scroll_up"],
  ["scroll down twice", "scroll_down_twice"],
  ["stop", "stop"],
  ["stop listening", "stop"],
  ["cancel that", "cancel_that"],
  ["open notepad", "open_notepad"],
  ["open note pad", "open_notepad"],
  ["open calculator", "open_calculator"],
  ["open the calculator", "open_calculator"],
  ["open calendar", "open_calendar"],
  ["open the calendar", "open_calendar"],
  ["start dictation", "start_dictation"],
  ["stop dictation", "stop_dictation"],
  ["click recent", "click_recent"],
  ["filter on", "filter_on"],
  ["filter off", "filter_off"],
  ["type meeting notes", "type_draft"],
  ["correct that to piano music", "correct_to_piano"],
  ["write subject quarterly plan", "write_subject"],
  ["write subject colon quarterly plan", "write_subject"],
  // Documented command homophone tolerance (context-specific, command grammar
  // only). `write`/`right` is a known confusable pair: the grammar tolerates
  // the spoken homophone in the write-subject command without globally
  // replacing transcript words or weakening command safety.
  ["right subject quarterly plan", "write_subject"],
  ["right subject colon quarterly plan", "write_subject"]
]);

export function matchIntent(transcript) {
  return PHRASES.get(normalizeText(transcript)) ?? null;
}

export function words(text) {
  const normalized = normalizeText(text);
  return normalized ? normalized.split(" ") : [];
}

export function editDistance(reference, hypothesis) {
  const a = reference;
  const b = hypothesis;
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

export function wordErrorRate(reference, hypothesis) {
  const referenceWords = words(reference);
  const hypothesisWords = words(hypothesis);
  if (referenceWords.length === 0) return hypothesisWords.length === 0 ? 0 : 1;
  return editDistance(referenceWords, hypothesisWords) / referenceWords.length;
}

// Aggregate edits/words rather than averaging per-utterance rates, which is the
// standard corpus WER and does not let one short utterance dominate.
export function corpusWordErrorRate(pairs) {
  let edits = 0;
  let total = 0;
  for (const { reference, hypothesis } of pairs) {
    edits += editDistance(words(reference), words(hypothesis));
    total += words(reference).length;
  }
  return total === 0 ? 0 : edits / total;
}

// Simple RMS energy gate. Measured here only to show what a pre-model gate
// would do to the digital-silence probes; it is not a VAD.
export function rms(samples) {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}
