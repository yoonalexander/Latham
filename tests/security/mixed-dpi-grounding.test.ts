import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  assertCoordinateDispatchAuthorized,
  fuseVisualGrounding,
  validateGeometryBinding,
  type WindowGeometryBinding
} from "../../packages/decisions/src";
import {
  computeRedactionRects,
  validateVisionCaptureScope
} from "../../packages/observations/src/vision-redaction";

describe("WP 14.3 mixed-DPI & multi-monitor grounding", () => {
  const computerCs = readFileSync(resolve("services/windows-helper/ComputerAgent.cs"), "utf8");
  const controlKeyCs = readFileSync(resolve("services/windows-helper/ControlKey.cs"), "utf8");
  const mainIndexTs = readFileSync(resolve("apps/desktop/src/main/index.ts"), "utf8");

  it("enables Per-Monitor V2 DPI awareness with safe SetProcessDPIAware fallback in ComputerAgent and ControlKey", () => {
    for (const source of [computerCs, controlKeyCs]) {
      expect(source).toContain("SetProcessDpiAwarenessContext");
      expect(source).toContain("new IntPtr(-4)");
      expect(source).toContain("EnablePerMonitorDpiV2()");
      expect(source).toContain("catch (EntryPointNotFoundException)");
      expect(source).toContain("SetProcessDPIAware()");
    }
    expect(computerCs).toContain("rect.Right - rect.Left");
    expect(computerCs).toContain("rect.Bottom - rect.Top");
  });

  it("handles negative virtual-screen coordinates and mixed DPI across vision-grounding and vision-redaction", () => {
    for (const dpiScale of [1.0, 1.5, 2.0]) {
      const negBinding: WindowGeometryBinding = {
        hwnd: "0xNEG",
        processName: "notepad.exe",
        dpiScale,
        windowRect: { x: -1920, y: -200, width: 1200, height: 800 },
        scrollOffset: { x: 0, y: 0 },
        revision: 4
      };

      expect(validateGeometryBinding(negBinding, { ...negBinding })).toEqual({ ok: true });
      expect(validateGeometryBinding(negBinding, { ...negBinding, dpiScale: dpiScale + 0.25 })).toEqual({
        ok: false,
        reason: "stale_dpi"
      });
      expect(
        validateGeometryBinding(negBinding, {
          ...negBinding,
          windowRect: { x: 0, y: 0, width: 1200, height: 800 }
        })
      ).toEqual({
        ok: false,
        reason: "stale_rect"
      });

      const proposal = fuseVisualGrounding({
        id: `neg-${dpiScale}`,
        command: "Click toolbar icon",
        binding: negBinding,
        uiaCandidates: [],
        vlmTarget: { x: -1500, y: -50, label: "Toolbar icon", confidence: 0.94 }
      });
      expect(proposal.kind).toBe("coordinate");
      if (proposal.kind === "coordinate") {
        expect(
          assertCoordinateDispatchAuthorized(proposal, negBinding, {
            confirmed: true,
            proposalId: proposal.id
          })
        ).toEqual({ ok: true });
        expect(
          assertCoordinateDispatchAuthorized(
            proposal,
            { ...negBinding, dpiScale: dpiScale + 0.5 },
            { confirmed: true, proposalId: proposal.id }
          )
        ).toEqual({ ok: false, reason: "stale_dpi" });
      }

      const scope = {
        imagesAllowed: true,
        hwnd: "0xNEG",
        processName: "notepad.exe",
        windowBounds: { x: -1920, y: -200, width: 1200, height: 800 },
        elevated: false,
        secureDesktop: false,
        deniedApps: [],
        isBrowser: false,
        browserAllowed: false,
        deniedOrigins: []
      };
      expect(() => validateVisionCaptureScope(scope)).not.toThrow();
      const rects = computeRedactionRects(
        scope.windowBounds,
        [{ kind: "password", bounds: { x: -1900, y: -150, width: 200, height: 32 } }],
        4
      );
      expect(rects).toEqual([{ x: 16, y: 46, width: 208, height: 40, kind: "password" }]);
    }
  });

  it("cancels active work on display hot-plug and metrics changes", () => {
    expect(mainIndexTs).toContain('screen.on("display-added", displaysChanged)');
    expect(mainIndexTs).toContain('screen.on("display-removed", displaysChanged)');
    expect(mainIndexTs).toContain('screen.on("display-metrics-changed", displaysChanged)');
    expect(mainIndexTs).toMatch(/const displaysChanged = \(\): void => \{ stopAll\(\);/);
  });
});
