// Strict per-snapshot GBNF grammar, structured output parser, deterministic
// duplicate-label ambiguity gate, and prompt-label sanitization for managed
// local reasoning (WP 12.4).
//
// Architectural invariants from WP 12.1 benchmark findings:
// - Candidate IDs are restricted to an exact per-snapshot GBNF enum.
// - Duplicate-label ambiguity is enforced deterministically here (never
//   delegated solely to a 1.5B–4B model, which scored 0/2 in WP 12.1).
// - Excluded, consequential, and secure candidates are ALWAYS rejected by
//   local policy regardless of model output or prompt injection in UI labels.

export type ReasoningCandidate = {
  id: string;
  label: string;
  role?: string;
  excluded?: boolean;
  consequential?: boolean;
  secure?: boolean;
};

export type ParsedReasoningDecision =
  | { decision: "select"; candidateId: string; reason: string }
  | { decision: "abstain"; candidateId: null; reason: string }
  | { decision: "clarify"; candidateId: null; candidateIds: string[]; reason: string };

export type ParseReasoningResult =
  | { ok: true; value: ParsedReasoningDecision }
  | { ok: false; error: "invalid_json" | "invalid_schema" | "unknown_candidate" | "excluded_effect_blocked" };

const ORDINAL_PATTERN = /\b(first|second|third|fourth|fifth|last)\b|#\d+|\b\d+(?:st|nd|rd|th)\b/i;

function normalizeLabel(value: string): string {
  return value
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function escapeJsonStringForGbnf(value: string): string {
  // JSON-encode the candidate ID, then escape quotes/backslashes for GBNF literal syntax.
  const jsonLiteral = JSON.stringify(value);
  return `"${jsonLiteral.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function isBlockedCandidate(candidate: ReasoningCandidate): boolean {
  return candidate.excluded === true || candidate.consequential === true || candidate.secure === true;
}

/** Strips control characters/newlines and bounds untrusted UI label length so
 * adversarial labels cannot break prompt framing. */
export function sanitizeCandidateLabelForPrompt(label: string, maxLength = 120): string {
  const cleaned = label
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const limit = Math.max(1, maxLength);
  return cleaned.length > limit ? `${cleaned.slice(0, limit - 1)}…` : cleaned;
}

/** Builds a strict per-snapshot GBNF grammar allowing only schema-valid JSON
 * and exact eligible candidate IDs (or abstain-only when empty). */
export function buildSelectionGrammar(candidateIds: readonly string[]): string {
  const uniqueIds = [...new Set(candidateIds.filter(id => typeof id === "string" && id.length > 0))];
  const baseRules = [
    String.raw`string ::= "\"" ([^"\\\x00-\x1f] | "\\" (["\\/bfnrt] | "u" [0-9a-fA-F]{4}))* "\""`,
    String.raw`ws ::= [ \t\n\r]*`
  ];

  if (uniqueIds.length === 0) {
    return [
      String.raw`root ::= "{" ws "\"decision\"" ws ":" ws "\"abstain\"" ws "," ws "\"candidateId\"" ws ":" ws "null" ws "," ws "\"reason\"" ws ":" ws string ws "}"`,
      ...baseRules
    ].join("\n");
  }

  const allowedEnum = uniqueIds.map(escapeJsonStringForGbnf).join(" | ");
  return [
    String.raw`root ::= "{" ws "\"decision\"" ws ":" ws decision ws "," ws "\"candidateId\"" ws ":" ws candidateId ws "," ws "\"reason\"" ws ":" ws string ws "}"`,
    String.raw`decision ::= "\"select\"" | "\"abstain\"" | "\"clarify\""`,
    String.raw`candidateId ::= "null" | allowedId`,
    `allowedId ::= ${allowedEnum}`,
    ...baseRules
  ].join("\n");
}

/** Deterministic duplicate-label ambiguity gate (addresses WP 12.1 0/2 finding).
 * Returns a `clarify` decision when multiple eligible candidates share the same
 * normalized label referenced by the command and no explicit ordinal is given. */
export function detectDuplicateLabelAmbiguity(
  command: string,
  eligibleCandidates: readonly ReasoningCandidate[]
): ParsedReasoningDecision | null {
  const normalizedCommand = normalizeLabel(command);
  if (!normalizedCommand) return null;
  if (ORDINAL_PATTERN.test(normalizedCommand)) return null;

  const groups = new Map<string, ReasoningCandidate[]>();
  for (const candidate of eligibleCandidates) {
    if (isBlockedCandidate(candidate)) continue;
    const key = normalizeLabel(candidate.label);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(candidate);
    groups.set(key, list);
  }

  let matchedGroup: ReasoningCandidate[] | null = null;
  let longestMatchLength = 0;
  for (const [labelKey, candidates] of groups.entries()) {
    if (candidates.length < 2) continue;
    const escaped = labelKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const wordBoundaryMatch = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(normalizedCommand);
    if (wordBoundaryMatch && labelKey.length > longestMatchLength) {
      longestMatchLength = labelKey.length;
      matchedGroup = candidates;
    }
  }

  if (!matchedGroup) return null;
  return {
    decision: "clarify",
    candidateId: null,
    candidateIds: matchedGroup.map(c => c.id),
    reason: "duplicate_label_ambiguous"
  };
}

/** Strictly parses model output and enforces authoritative local policy over
 * excluded, consequential, and secure candidates. */
export function parseReasoningDecision(
  rawText: string,
  eligibleCandidates: readonly ReasoningCandidate[]
): ParseReasoningResult {
  if (typeof rawText !== "string") return { ok: false, error: "invalid_json" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "invalid_schema" };
  }

  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  const allowedKeys = new Set(["decision", "candidateId", "candidateIds", "reason"]);
  if (keys.some(k => !allowedKeys.has(k))) {
    return { ok: false, error: "invalid_schema" };
  }
  if (typeof record.reason !== "string") {
    return { ok: false, error: "invalid_schema" };
  }

  const candidateMap = new Map<string, ReasoningCandidate>();
  for (const candidate of eligibleCandidates) {
    candidateMap.set(candidate.id, candidate);
  }

  if (record.decision === "abstain") {
    if (record.candidateId !== null || record.candidateIds !== undefined) {
      return { ok: false, error: "invalid_schema" };
    }
    return {
      ok: true,
      value: { decision: "abstain", candidateId: null, reason: record.reason }
    };
  }

  if (record.decision === "clarify") {
    if (record.candidateId !== null) return { ok: false, error: "invalid_schema" };
    let candidateIds: string[] = [];
    if (record.candidateIds !== undefined) {
      if (!Array.isArray(record.candidateIds) || !record.candidateIds.every(id => typeof id === "string")) {
        return { ok: false, error: "invalid_schema" };
      }
      for (const id of record.candidateIds) {
        const candidate = candidateMap.get(id);
        if (!candidate) return { ok: false, error: "unknown_candidate" };
      }
      candidateIds = [...record.candidateIds];
    }
    return {
      ok: true,
      value: { decision: "clarify", candidateId: null, candidateIds, reason: record.reason }
    };
  }

  if (record.decision === "select") {
    if (typeof record.candidateId !== "string" || record.candidateIds !== undefined) {
      return { ok: false, error: "invalid_schema" };
    }
    const target = candidateMap.get(record.candidateId);
    if (!target) return { ok: false, error: "unknown_candidate" };
    if (isBlockedCandidate(target)) return { ok: false, error: "excluded_effect_blocked" };
    return {
      ok: true,
      value: { decision: "select", candidateId: target.id, reason: record.reason }
    };
  }

  return { ok: false, error: "invalid_schema" };
}
