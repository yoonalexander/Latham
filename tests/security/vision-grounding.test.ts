import { describe, expect, it } from "vitest";
import {
  assertCoordinateDispatchAuthorized,
  fuseVisualGrounding,
  validateGeometryBinding,
  type WindowGeometryBinding
} from "../../packages/decisions/src";

function baseBinding(overrides: Partial<WindowGeometryBinding> = {}): WindowGeometryBinding {
  return {
    hwnd: "0xABC",
    processName: "notepad.exe",
    dpiScale: 1.5,
    windowRect: { x: 100, y: 100, width: 800, height: 600 },
    scrollOffset: { x: 0, y: 0 },
    revision: 7,
    ...overrides
  };
}

describe("WP 13.4 OCR + VLM hybrid grounding & stale-geometry rejection", () => {
  it("prefers structured UIA over coordinate clicks when an unambiguous non-blocked UIA control matches", () => {
    const proposal = fuseVisualGrounding({
      id: "prop-1",
      command: "Click Save Settings",
      binding: baseBinding(),
      uiaCandidates: [{ id: "btn-save", label: "Save Settings", role: "button" }],
      vlmTarget: { x: 200, y: 200, label: "Save Settings", confidence: 0.99 }
    });
    expect(proposal).toMatchObject({
      kind: "uia",
      id: "prop-1",
      candidateId: "btn-save",
      requiresCoordinateConfirmation: false
    });
  });

  it("blocks denied apps/origins, excluded UIA targets, and coordinates overlapping blocked or redacted rects", () => {
    expect(
      fuseVisualGrounding({
        id: "p-app",
        command: "Click OK",
        binding: baseBinding({ processName: "1Password.exe" }),
        uiaCandidates: [],
        vlmTarget: { x: 200, y: 200, label: "OK", confidence: 1 },
        deniedApps: ["1password"]
      })
    ).toEqual({ kind: "blocked", reason: "app_or_origin_denied" });

    expect(
      fuseVisualGrounding({
        id: "p-origin",
        command: "Click OK",
        binding: baseBinding({ processName: "chrome.exe", origin: "https://bank.example.com" }),
        uiaCandidates: [],
        vlmTarget: { x: 200, y: 200, label: "OK", confidence: 1 },
        deniedOrigins: ["https://bank.example.com"]
      })
    ).toEqual({ kind: "blocked", reason: "app_or_origin_denied" });

    // Consequential UIA control blocked by label match.
    expect(
      fuseVisualGrounding({
        id: "p-label",
        command: "Click Pay now",
        binding: baseBinding(),
        uiaCandidates: [{ id: "btn-pay", label: "Pay now", consequential: true }],
        vlmTarget: { x: 200, y: 200, label: "Pay now", confidence: 0.99 }
      })
    ).toEqual({ kind: "blocked", reason: "excluded_effect_blocked" });

    // Overlapping blocked UIA bounds cannot be bypassed by VLM coordinates.
    expect(
      fuseVisualGrounding({
        id: "p-overlap",
        command: "Click the blue button",
        binding: baseBinding(),
        uiaCandidates: [{ id: "btn-delete", label: "Delete account", excluded: true, bounds: { x: 180, y: 180, width: 80, height: 40 } }],
        vlmTarget: { x: 200, y: 200, label: "Blue button", confidence: 0.99 }
      })
    ).toEqual({ kind: "blocked", reason: "excluded_effect_blocked" });

    // Coordinates inside a redacted rect are always blocked.
    expect(
      fuseVisualGrounding({
        id: "p-redacted",
        command: "Click here",
        binding: baseBinding(),
        uiaCandidates: [],
        vlmTarget: { x: 150, y: 150, label: "Masked field", confidence: 0.95 },
        redactedRects: [{ x: 140, y: 140, width: 50, height: 30 }]
      })
    ).toEqual({ kind: "blocked", reason: "excluded_effect_blocked" });
  });

  it("rejects stale window, DPI, rect, scroll, revision, and origin changes", () => {
    const expected = baseBinding({ origin: "https://docs.example.com" });
    expect(validateGeometryBinding(expected, baseBinding({ origin: "https://docs.example.com" }))).toEqual({ ok: true });
    expect(validateGeometryBinding(expected, baseBinding({ hwnd: "0xDEF", origin: "https://docs.example.com" }))).toEqual({ ok: false, reason: "stale_window" });
    expect(validateGeometryBinding(expected, baseBinding({ dpiScale: 2.0, origin: "https://docs.example.com" }))).toEqual({ ok: false, reason: "stale_dpi" });
    expect(validateGeometryBinding(expected, baseBinding({ windowRect: { x: 101, y: 100, width: 800, height: 600 }, origin: "https://docs.example.com" }))).toEqual({ ok: false, reason: "stale_rect" });
    expect(validateGeometryBinding(expected, baseBinding({ windowRect: { x: 100, y: 100, width: 820, height: 600 }, origin: "https://docs.example.com" }))).toEqual({ ok: false, reason: "stale_rect" });
    expect(validateGeometryBinding(expected, baseBinding({ scrollOffset: { x: 0, y: 120 }, origin: "https://docs.example.com" }))).toEqual({ ok: false, reason: "stale_scroll" });
    expect(validateGeometryBinding(expected, baseBinding({ revision: 8, origin: "https://docs.example.com" }))).toEqual({ ok: false, reason: "stale_revision" });
    expect(validateGeometryBinding(expected, baseBinding({ origin: "https://evil.example.com" }))).toEqual({ ok: false, reason: "stale_origin" });
  });

  it("requires explicit separate unexpired confirmation bound to exact proposal ID for coordinate clicks", () => {
    const binding = baseBinding();
    const proposal = fuseVisualGrounding({
      id: "coord-1",
      command: "Click the red Cancel button",
      binding,
      uiaCandidates: [],
      ocrTokens: [{ text: "Cancel", bounds: { x: 300, y: 200, width: 80, height: 32 } }],
      vlmTarget: { x: 340, y: 216, label: "Cancel", confidence: 0.94 }
    });
    expect(proposal).toMatchObject({
      kind: "coordinate",
      id: "coord-1",
      source: "hybrid",
      requiresCoordinateConfirmation: true
    });

    expect(assertCoordinateDispatchAuthorized(proposal, binding, null)).toEqual({
      ok: false,
      reason: "coordinate_confirmation_required"
    });
    expect(
      assertCoordinateDispatchAuthorized(proposal, binding, { confirmed: true, proposalId: "wrong-id" })
    ).toEqual({ ok: false, reason: "coordinate_confirmation_required" });
    expect(
      assertCoordinateDispatchAuthorized(proposal, binding, { confirmed: true, proposalId: "coord-1", expired: true })
    ).toEqual({ ok: false, reason: "coordinate_confirmation_required" });
    expect(
      assertCoordinateDispatchAuthorized(proposal, baseBinding({ revision: 99 }), { confirmed: true, proposalId: "coord-1" })
    ).toEqual({ ok: false, reason: "stale_revision" });
    expect(
      assertCoordinateDispatchAuthorized(proposal, binding, { confirmed: true, proposalId: "coord-1" })
    ).toEqual({ ok: true });
  });

  it("abstains on out-of-bounds coordinates", () => {
    expect(
      fuseVisualGrounding({
        id: "oob",
        command: "Click outside",
        binding: baseBinding(),
        uiaCandidates: [],
        vlmTarget: { x: 2000, y: 2000, label: "Offscreen" }
      })
    ).toEqual({ kind: "abstain", reason: "coordinate_out_of_bounds" });
  });
});
