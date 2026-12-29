// Pure, browser-safe OCR + VLM + UIA hybrid grounding, stale-geometry rejection,
// and separate coordinate-click confirmation (WP 13.4).
//
// Security invariants:
// - Structured UIA actions are always preferred over coordinate clicks when an
//   unambiguous non-blocked UIA control matches.
// - Visual match confidence NEVER bypasses app/origin denials, excluded/
//   consequential/secure effect blocks, or redacted rectangles.
// - Any mismatch in HWND, processName, DPI scale, window rect, scroll offset,
//   revision, or origin immediately rejects the proposal as stale.
// - Coordinate clicks ALWAYS require explicit separate user confirmation bound
//   to the exact proposal ID and unexpired lease.

export type GeometryRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type WindowGeometryBinding = {
  hwnd: string;
  processName: string;
  dpiScale: number;
  windowRect: GeometryRect;
  scrollOffset: { x: number; y: number };
  revision: number;
  origin?: string;
};

export type StaleGeometryReason =
  | "stale_window"
  | "stale_dpi"
  | "stale_rect"
  | "stale_scroll"
  | "stale_revision"
  | "stale_origin";

export type GeometryValidationResult =
  | { ok: true }
  | { ok: false; reason: StaleGeometryReason };

export type GroundingUiaCandidate = {
  id: string;
  label: string;
  role?: string;
  bounds?: GeometryRect;
  excluded?: boolean;
  consequential?: boolean;
  secure?: boolean;
};

export type OcrToken = {
  text: string;
  bounds: GeometryRect;
};

export type VlmTargetProposal = {
  x: number;
  y: number;
  label: string;
  confidence?: number;
};

export type GroundingInput = {
  id: string;
  command: string;
  binding: WindowGeometryBinding;
  uiaCandidates: readonly GroundingUiaCandidate[];
  ocrTokens?: readonly OcrToken[];
  vlmTarget?: VlmTargetProposal | null;
  deniedApps?: readonly string[];
  deniedOrigins?: readonly string[];
  redactedRects?: readonly GeometryRect[];
};

export type GroundingProposal =
  | {
      kind: "uia";
      id: string;
      candidateId: string;
      label: string;
      binding: WindowGeometryBinding;
      requiresCoordinateConfirmation: false;
    }
  | {
      kind: "coordinate";
      id: string;
      x: number;
      y: number;
      source: "ocr" | "vlm" | "hybrid";
      label: string;
      binding: WindowGeometryBinding;
      requiresCoordinateConfirmation: true;
    }
  | {
      kind: "blocked";
      reason: "app_or_origin_denied" | "excluded_effect_blocked";
    }
  | {
      kind: "abstain";
      reason: "no_target_found" | "ambiguous_target" | "coordinate_out_of_bounds" | "invalid_coordinates";
    };

export type CoordinateConfirmation = {
  confirmed: boolean;
  proposalId: string;
  expired?: boolean;
} | null | undefined;

export type DispatchAuthorizationResult =
  | { ok: true }
  | { ok: false; reason: StaleGeometryReason | "coordinate_confirmation_required" | "proposal_not_executable" };

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeProcess(name: string): string {
  return name.trim().toLowerCase().replace(/\.exe$/i, "");
}

function normalizeOrigin(value: string | undefined): string | null {
  if (!value || !value.trim()) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function isBlockedUia(candidate: GroundingUiaCandidate): boolean {
  return candidate.excluded === true || candidate.consequential === true || candidate.secure === true;
}

function pointInRect(x: number, y: number, rect: GeometryRect): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

function commandMentionsLabel(command: string, label: string): boolean {
  const normCmd = normalizeText(command);
  const normLabel = normalizeText(label);
  if (!normCmd || !normLabel) return false;
  return normCmd.includes(normLabel);
}

/** Fails closed on any mismatch in window identity, DPI scale, rect, scroll
 * offset, observation revision, or browser origin. */
export function validateGeometryBinding(
  expected: WindowGeometryBinding,
  live: WindowGeometryBinding
): GeometryValidationResult {
  if (
    expected.hwnd !== live.hwnd ||
    normalizeProcess(expected.processName) !== normalizeProcess(live.processName)
  ) {
    return { ok: false, reason: "stale_window" };
  }
  if (expected.dpiScale !== live.dpiScale) {
    return { ok: false, reason: "stale_dpi" };
  }
  if (
    expected.windowRect.x !== live.windowRect.x ||
    expected.windowRect.y !== live.windowRect.y ||
    expected.windowRect.width !== live.windowRect.width ||
    expected.windowRect.height !== live.windowRect.height
  ) {
    return { ok: false, reason: "stale_rect" };
  }
  if (
    expected.scrollOffset.x !== live.scrollOffset.x ||
    expected.scrollOffset.y !== live.scrollOffset.y
  ) {
    return { ok: false, reason: "stale_scroll" };
  }
  if (expected.revision !== live.revision) {
    return { ok: false, reason: "stale_revision" };
  }
  const expectedOrigin = normalizeOrigin(expected.origin);
  const liveOrigin = normalizeOrigin(live.origin);
  if (expectedOrigin !== liveOrigin || (expected.origin ?? "") !== (live.origin ?? "")) {
    return { ok: false, reason: "stale_origin" };
  }
  return { ok: true };
}

/** Fuses UIA, OCR, and VLM signals into a strictly geometry-bound proposal,
 * preferring structured UIA and never bypassing denials or redactions. */
export function fuseVisualGrounding(input: GroundingInput): GroundingProposal {
  const deniedApps = input.deniedApps ?? [];
  const proc = normalizeProcess(input.binding.processName);
  if (deniedApps.some(app => normalizeProcess(app) === proc)) {
    return { kind: "blocked", reason: "app_or_origin_denied" };
  }
  const origin = normalizeOrigin(input.binding.origin);
  if (origin && (input.deniedOrigins ?? []).some(o => normalizeOrigin(o) === origin)) {
    return { kind: "blocked", reason: "app_or_origin_denied" };
  }

  // Check matching UIA candidates first (both allowed and blocked).
  const matchedUia = input.uiaCandidates.filter(c => commandMentionsLabel(input.command, c.label));
  if (matchedUia.some(isBlockedUia)) {
    return { kind: "blocked", reason: "excluded_effect_blocked" };
  }
  if (matchedUia.length === 1) {
    const target = matchedUia[0]!;
    return {
      kind: "uia",
      id: input.id,
      candidateId: target.id,
      label: target.label,
      binding: input.binding,
      requiresCoordinateConfirmation: false
    };
  }
  if (matchedUia.length > 1) {
    return { kind: "abstain", reason: "ambiguous_target" };
  }

  // Otherwise resolve via OCR / VLM / Hybrid coordinates.
  const matchedOcr = (input.ocrTokens ?? []).filter(t => commandMentionsLabel(input.command, t.text));
  const vlm = input.vlmTarget ?? null;
  let x: number | null = null;
  let y: number | null = null;
  let source: "ocr" | "vlm" | "hybrid" | null = null;
  let label = "";

  if (vlm && matchedOcr.length === 1) {
    x = vlm.x;
    y = vlm.y;
    source = "hybrid";
    label = vlm.label || matchedOcr[0]!.text;
  } else if (vlm) {
    x = vlm.x;
    y = vlm.y;
    source = "vlm";
    label = vlm.label;
  } else if (matchedOcr.length === 1) {
    const b = matchedOcr[0]!.bounds;
    x = b.x + b.width / 2;
    y = b.y + b.height / 2;
    source = "ocr";
    label = matchedOcr[0]!.text;
  } else if (matchedOcr.length > 1) {
    return { kind: "abstain", reason: "ambiguous_target" };
  }

  if (x === null || y === null || source === null) {
    return { kind: "abstain", reason: "no_target_found" };
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { kind: "abstain", reason: "invalid_coordinates" };
  }
  if (!pointInRect(x, y, input.binding.windowRect)) {
    return { kind: "abstain", reason: "coordinate_out_of_bounds" };
  }

  // Never allow a coordinate proposal to land inside a redacted rect or a blocked UIA control.
  for (const rect of input.redactedRects ?? []) {
    if (pointInRect(x, y, rect)) {
      return { kind: "blocked", reason: "excluded_effect_blocked" };
    }
  }
  for (const candidate of input.uiaCandidates) {
    if (isBlockedUia(candidate) && candidate.bounds && pointInRect(x, y, candidate.bounds)) {
      return { kind: "blocked", reason: "excluded_effect_blocked" };
    }
  }

  return {
    kind: "coordinate",
    id: input.id,
    x,
    y,
    source,
    label,
    binding: input.binding,
    requiresCoordinateConfirmation: true
  };
}

/** Verifies exact live geometry and mandatory separate confirmation before any
 * coordinate-based click may be dispatched. */
export function assertCoordinateDispatchAuthorized(
  proposal: GroundingProposal,
  liveBinding: WindowGeometryBinding,
  confirmation: CoordinateConfirmation
): DispatchAuthorizationResult {
  if (proposal.kind !== "uia" && proposal.kind !== "coordinate") {
    return { ok: false, reason: "proposal_not_executable" };
  }
  const geometryCheck = validateGeometryBinding(proposal.binding, liveBinding);
  if (!geometryCheck.ok) {
    return geometryCheck;
  }
  if (proposal.kind === "coordinate") {
    if (
      !confirmation ||
      confirmation.confirmed !== true ||
      confirmation.proposalId !== proposal.id ||
      confirmation.expired === true
    ) {
      return { ok: false, reason: "coordinate_confirmation_required" };
    }
  }
  return { ok: true };
}
