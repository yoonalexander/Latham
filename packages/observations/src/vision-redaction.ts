// Fail-closed, strictly in-memory pixel redaction and capture-scope gating for
// local vision (WP 13.2).
//
// Security boundaries:
// - Never writes temporary image files to disk (pure node:zlib in-memory PNG).
// - Fails closed on disabled images, unverified window identity, invalid/missing
//   bounds on sensitive regions, elevated/UAC/secure-desktop surfaces, denied
//   apps, and non-consented/denied browser origins.
// - Explicit zeroImageBuffer() helper clears frame buffers on cancel/revocation.

import { deflateSync, inflateSync } from "node:zlib";

export type VisionRedactionErrorCode =
  | "vision_images_disabled"
  | "vision_identity_unverified"
  | "vision_bounds_invalid"
  | "vision_elevated_blocked"
  | "vision_app_denied"
  | "vision_browser_denied"
  | "vision_image_invalid";

export class VisionRedactionError extends Error {
  constructor(readonly code: VisionRedactionErrorCode) {
    super(code);
    this.name = "VisionRedactionError";
  }
}

export type ScreenRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SensitiveRegionKind =
  | "secure"
  | "password"
  | "credential_prompt"
  | "elevated_overlay"
  | "denied_app_overlay"
  | "non_consented_browser";

export type SensitiveRegion = {
  kind: SensitiveRegionKind;
  bounds: ScreenRect | null | undefined;
};

export type VisionCaptureScope = {
  imagesAllowed: boolean;
  hwnd: string;
  processName: string;
  windowBounds: ScreenRect;
  elevated?: boolean;
  secureDesktop?: boolean;
  deniedApps: readonly string[];
  isBrowser?: boolean;
  browserAllowed?: boolean;
  origin?: string;
  deniedOrigins?: readonly string[];
};

export type RedactedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: SensitiveRegionKind;
};

export type RedactedCaptureResult = {
  png: Buffer;
  redactedCount: number;
  redactedKinds: SensitiveRegionKind[];
};

const SENSITIVE_KINDS = new Set<SensitiveRegionKind>([
  "secure",
  "password",
  "credential_prompt",
  "elevated_overlay",
  "denied_app_overlay",
  "non_consented_browser"
]);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function normalizeProcessName(name: string): string {
  return name.trim().toLowerCase().replace(/\.exe$/i, "");
}

function isValidRect(rect: unknown, requirePositiveSize: boolean): rect is ScreenRect {
  if (!rect || typeof rect !== "object") return false;
  const r = rect as Record<string, unknown>;
  if (
    typeof r.x !== "number" || !Number.isFinite(r.x) ||
    typeof r.y !== "number" || !Number.isFinite(r.y) ||
    typeof r.width !== "number" || !Number.isFinite(r.width) ||
    typeof r.height !== "number" || !Number.isFinite(r.height)
  ) {
    return false;
  }
  return requirePositiveSize ? r.width > 0 && r.height > 0 : r.width >= 0 && r.height >= 0;
}

function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}

/** Fail-closed gate verifying capture consent, identity, elevation, app denial,
 * and browser origin policy before any pixel buffer is captured or redacted. */
export function validateVisionCaptureScope(scope: VisionCaptureScope): void {
  if (scope.imagesAllowed !== true) {
    throw new VisionRedactionError("vision_images_disabled");
  }
  if (typeof scope.hwnd !== "string" || !scope.hwnd.trim() || typeof scope.processName !== "string" || !scope.processName.trim()) {
    throw new VisionRedactionError("vision_identity_unverified");
  }
  if (!isValidRect(scope.windowBounds, true)) {
    throw new VisionRedactionError("vision_bounds_invalid");
  }
  if (scope.elevated === true || scope.secureDesktop === true) {
    throw new VisionRedactionError("vision_elevated_blocked");
  }
  const targetProcess = normalizeProcessName(scope.processName);
  if (scope.deniedApps.some(app => normalizeProcessName(app) === targetProcess)) {
    throw new VisionRedactionError("vision_app_denied");
  }
  if (scope.isBrowser === true) {
    if (scope.browserAllowed !== true) {
      throw new VisionRedactionError("vision_browser_denied");
    }
    const origin = typeof scope.origin === "string" ? normalizeOrigin(scope.origin) : null;
    if (!origin) {
      throw new VisionRedactionError("vision_browser_denied");
    }
    const denied = (scope.deniedOrigins ?? []).map(o => normalizeOrigin(o)).filter((o): o is string => o !== null);
    if (denied.includes(origin)) {
      throw new VisionRedactionError("vision_browser_denied");
    }
  }
}

/** Computes clamped capture-relative redaction rectangles. Fails closed with
 * `vision_bounds_invalid` if any sensitive region has missing or malformed bounds. */
export function computeRedactionRects(
  windowBounds: ScreenRect,
  regions: readonly SensitiveRegion[],
  paddingPx = 4
): RedactedRect[] {
  if (!isValidRect(windowBounds, true)) {
    throw new VisionRedactionError("vision_bounds_invalid");
  }
  const pad = Number.isFinite(paddingPx) && paddingPx >= 0 ? Math.floor(paddingPx) : 0;
  const maxW = Math.floor(windowBounds.width);
  const maxH = Math.floor(windowBounds.height);
  const result: RedactedRect[] = [];

  for (const region of regions) {
    const isSensitive = SENSITIVE_KINDS.has(region.kind);
    if (!isValidRect(region.bounds, false)) {
      if (isSensitive) throw new VisionRedactionError("vision_bounds_invalid");
      continue;
    }
    if (region.bounds.width === 0 || region.bounds.height === 0) continue;

    const relX0 = Math.floor(region.bounds.x - windowBounds.x) - pad;
    const relY0 = Math.floor(region.bounds.y - windowBounds.y) - pad;
    const relX1 = Math.ceil(region.bounds.x - windowBounds.x + region.bounds.width) + pad;
    const relY1 = Math.ceil(region.bounds.y - windowBounds.y + region.bounds.height) + pad;

    const x = Math.max(0, Math.min(maxW, relX0));
    const y = Math.max(0, Math.min(maxH, relY0));
    const x1 = Math.max(0, Math.min(maxW, relX1));
    const y1 = Math.max(0, Math.min(maxH, relY1));
    if (x1 > x && y1 > y) {
      result.push({ x, y, width: x1 - x, height: y1 - y, kind: region.kind });
    }
  }
  return result;
}

/** Overwrites pixels inside each redaction rectangle with solid opaque black (0, 0, 0, 255). */
export function redactRgbaPixels(
  rgba: Uint8Array,
  width: number,
  height: number,
  rects: readonly RedactedRect[]
): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new VisionRedactionError("vision_bounds_invalid");
  }
  if (rgba.length !== width * height * 4) {
    throw new VisionRedactionError("vision_image_invalid");
  }
  for (const rect of rects) {
    const x0 = Math.max(0, Math.min(width, Math.floor(rect.x)));
    const y0 = Math.max(0, Math.min(height, Math.floor(rect.y)));
    const x1 = Math.max(0, Math.min(width, Math.ceil(rect.x + rect.width)));
    const y1 = Math.max(0, Math.min(height, Math.ceil(rect.y + rect.height)));
    for (let y = y0; y < y1; y++) {
      const rowOffset = y * width * 4;
      for (let x = x0; x < x1; x++) {
        const idx = rowOffset + x * 4;
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 255;
      }
    }
  }
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decodes a standard 8-bit RGB or RGBA non-interlaced PNG buffer into RGBA bytes. */
export function decodePngToRgba(png: Buffer): { width: number; height: number; rgba: Buffer } {
  if (!Buffer.isBuffer(png) || png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new VisionRedactionError("vision_image_invalid");
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let sawIhdr = false;
  let sawIend = false;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const crcEnd = dataEnd + 4;
    if (crcEnd > png.length) throw new VisionRedactionError("vision_image_invalid");
    const data = png.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      if (length !== 13) throw new VisionRedactionError("vision_image_invalid");
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
      sawIhdr = true;
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }
    offset = crcEnd;
  }

  if (!sawIhdr || !sawIend || width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new VisionRedactionError("vision_image_invalid");
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idatChunks));
  } catch {
    throw new VisionRedactionError("vision_image_invalid");
  }
  if (raw.length !== height * (stride + 1)) {
    throw new VisionRedactionError("vision_image_invalid");
  }

  const decoded = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[srcRow + x]!;
      const left = x >= bpp ? decoded[dstRow + x - bpp]! : 0;
      const up = y > 0 ? decoded[prevRow + x]! : 0;
      const upLeft = y > 0 && x >= bpp ? decoded[prevRow + x - bpp]! : 0;
      let recon: number;
      if (filter === 0) recon = value;
      else if (filter === 1) recon = value + left;
      else if (filter === 2) recon = value + up;
      else if (filter === 3) recon = value + Math.floor((left + up) / 2);
      else if (filter === 4) recon = value + paethPredictor(left, up, upLeft);
      else throw new VisionRedactionError("vision_image_invalid");
      decoded[dstRow + x] = recon & 0xff;
    }
  }

  if (bpp === 4) return { width, height, rgba: decoded };
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < decoded.length; i += 3, j += 4) {
    rgba[j] = decoded[i]!;
    rgba[j + 1] = decoded[i + 1]!;
    rgba[j + 2] = decoded[i + 2]!;
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

/** Encodes raw RGBA bytes into a standard 8-bit RGBA PNG buffer strictly in memory. */
export function encodeRgbaToPng(rgba: Uint8Array, width: number, height: number): Buffer {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || rgba.length !== width * height * 4) {
    throw new VisionRedactionError("vision_image_invalid");
  }
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw);
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0))
  ]);
}

/** Redacts sensitive rectangles inside an in-memory PNG buffer and returns a fresh PNG. */
export function redactPngBuffer(png: Buffer, rects: readonly RedactedRect[]): Buffer {
  const decoded = decodePngToRgba(png);
  try {
    redactRgbaPixels(decoded.rgba, decoded.width, decoded.height, rects);
    return encodeRgbaToPng(decoded.rgba, decoded.width, decoded.height);
  } finally {
    zeroImageBuffer(decoded.rgba);
  }
}

/** Full privacy-by-construction pipeline: validates scope, computes fail-closed
 * redaction rects, masks all sensitive pixels in memory, and returns the
 * redacted PNG buffer + counts. Zero disk writes. */
export function redactVisionCapture(
  scope: VisionCaptureScope,
  png: Buffer,
  regions: readonly SensitiveRegion[],
  paddingPx = 4
): RedactedCaptureResult {
  validateVisionCaptureScope(scope);
  const rects = computeRedactionRects(scope.windowBounds, regions, paddingPx);
  const redactedPng = redactPngBuffer(png, rects);
  const redactedKinds = [...new Set(rects.map(r => r.kind))];
  return {
    png: redactedPng,
    redactedCount: rects.length,
    redactedKinds
  };
}

/** Zeroes an in-memory image buffer on cancel, revocation, or completion. */
export function zeroImageBuffer(buffer: Buffer | Uint8Array | null | undefined): void {
  if (!buffer) return;
  buffer.fill(0);
}
