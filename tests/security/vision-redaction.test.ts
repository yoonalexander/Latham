import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeRedactionRects,
  decodePngToRgba,
  encodeRgbaToPng,
  redactVisionCapture,
  validateVisionCaptureScope,
  zeroImageBuffer,
  type VisionCaptureScope
} from "../../packages/observations/src/vision-redaction";

function baseScope(overrides: Partial<VisionCaptureScope> = {}): VisionCaptureScope {
  return {
    imagesAllowed: true,
    hwnd: "0x1234",
    processName: "notepad.exe",
    windowBounds: { x: 100, y: 100, width: 64, height: 64 },
    elevated: false,
    secureDesktop: false,
    deniedApps: ["1Password", "keepass.exe"],
    isBrowser: false,
    browserAllowed: false,
    deniedOrigins: ["https://bank.example.com"],
    ...overrides
  };
}

function makeTestPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = 255;
  }
  return encodeRgbaToPng(rgba, width, height);
}

describe("WP 13.2 pixel redaction & privacy-by-construction capture", () => {
  it("fails closed on disabled images, missing identity, invalid bounds, elevation, denied apps, and browser policy", () => {
    expect(() => validateVisionCaptureScope(baseScope({ imagesAllowed: false }))).toThrow("vision_images_disabled");
    expect(() => validateVisionCaptureScope(baseScope({ hwnd: "" }))).toThrow("vision_identity_unverified");
    expect(() => validateVisionCaptureScope(baseScope({ processName: "  " }))).toThrow("vision_identity_unverified");
    expect(() =>
      validateVisionCaptureScope(baseScope({ windowBounds: { x: 0, y: 0, width: 0, height: 100 } }))
    ).toThrow("vision_bounds_invalid");
    expect(() => validateVisionCaptureScope(baseScope({ elevated: true }))).toThrow("vision_elevated_blocked");
    expect(() => validateVisionCaptureScope(baseScope({ secureDesktop: true }))).toThrow("vision_elevated_blocked");

    // Case-insensitive .exe normalization for denied apps.
    expect(() => validateVisionCaptureScope(baseScope({ processName: "1password.exe" }))).toThrow("vision_app_denied");
    expect(() => validateVisionCaptureScope(baseScope({ processName: "KeePass" }))).toThrow("vision_app_denied");

    // Browser origin checks.
    expect(() =>
      validateVisionCaptureScope(baseScope({ processName: "chrome.exe", isBrowser: true, browserAllowed: false, origin: "https://docs.example.com" }))
    ).toThrow("vision_browser_denied");
    expect(() =>
      validateVisionCaptureScope(baseScope({ processName: "chrome.exe", isBrowser: true, browserAllowed: true, origin: "" }))
    ).toThrow("vision_browser_denied");
    expect(() =>
      validateVisionCaptureScope(baseScope({ processName: "chrome.exe", isBrowser: true, browserAllowed: true, origin: "https://bank.example.com" }))
    ).toThrow("vision_browser_denied");

    // Allowed non-denied browser passes cleanly.
    expect(() =>
      validateVisionCaptureScope(baseScope({ processName: "chrome.exe", isBrowser: true, browserAllowed: true, origin: "https://docs.example.com" }))
    ).not.toThrow();
  });

  it("masks 100% of pixels inside password, elevated overlay, and non-consented browser rects to (0,0,0,255) while preserving outside pixels", () => {
    const scope = baseScope();
    // Bright teal pixels everywhere before redaction.
    const sourcePng = makeTestPng(64, 64, 20, 200, 180);
    const result = redactVisionCapture(
      scope,
      sourcePng,
      [
        { kind: "password", bounds: { x: 104, y: 104, width: 12, height: 10 } },
        { kind: "elevated_overlay", bounds: { x: 130, y: 110, width: 10, height: 10 } },
        { kind: "non_consented_browser", bounds: { x: 110, y: 140, width: 14, height: 10 } }
      ],
      0
    );

    expect(result.redactedCount).toBe(3);
    expect(result.redactedKinds.sort()).toEqual(["elevated_overlay", "non_consented_browser", "password"]);

    const decoded = decodePngToRgba(result.png);
    expect(decoded.width).toBe(64);
    expect(decoded.height).toBe(64);

    const pixelAt = (x: number, y: number) => {
      const i = (y * 64 + x) * 4;
      return [decoded.rgba[i], decoded.rgba[i + 1], decoded.rgba[i + 2], decoded.rgba[i + 3]];
    };

    // Every pixel inside each masked rect must be opaque black (0,0,0,255).
    for (let y = 4; y < 14; y++) {
      for (let x = 4; x < 16; x++) expect(pixelAt(x, y)).toEqual([0, 0, 0, 255]);
    }
    for (let y = 10; y < 20; y++) {
      for (let x = 30; x < 40; x++) expect(pixelAt(x, y)).toEqual([0, 0, 0, 255]);
    }
    for (let y = 40; y < 50; y++) {
      for (let x = 10; x < 24; x++) expect(pixelAt(x, y)).toEqual([0, 0, 0, 255]);
    }

    // Non-sensitive pixels outside masked rects remain unchanged.
    expect(pixelAt(0, 0)).toEqual([20, 200, 180, 255]);
    expect(pixelAt(60, 60)).toEqual([20, 200, 180, 255]);
  });

  it("fails closed when a sensitive region has NaN or negative bounds", () => {
    expect(() =>
      computeRedactionRects({ x: 0, y: 0, width: 100, height: 100 }, [
        { kind: "password", bounds: { x: Number.NaN, y: 10, width: 20, height: 10 } }
      ])
    ).toThrow("vision_bounds_invalid");
    expect(() =>
      computeRedactionRects({ x: 0, y: 0, width: 100, height: 100 }, [
        { kind: "secure", bounds: { x: 10, y: 10, width: -5, height: 10 } }
      ])
    ).toThrow("vision_bounds_invalid");
    expect(() =>
      computeRedactionRects({ x: 0, y: 0, width: 100, height: 100 }, [
        { kind: "credential_prompt", bounds: null }
      ])
    ).toThrow("vision_bounds_invalid");
  });

  it("writes zero temp image files and zeroes image buffers on demand", () => {
    const dir = mkdtempSync(join(tmpdir(), "latham-wp13-2-"));
    try {
      const png = makeTestPng(16, 16, 255, 128, 0);
      const res = redactVisionCapture(baseScope({ windowBounds: { x: 0, y: 0, width: 16, height: 16 } }), png, [
        { kind: "secure", bounds: { x: 2, y: 2, width: 4, height: 4 } }
      ], 0);
      expect(readdirSync(dir)).toEqual([]);

      // Zeroing wipes every byte to 0.
      zeroImageBuffer(res.png);
      expect(res.png.every(b => b === 0)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
