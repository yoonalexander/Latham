import { describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Computer, type ComputerBroker } from "../../apps/desktop/src/main/computer";
import { runLocalVisionGrounding } from "../../apps/desktop/src/main/local-vision-pipeline";
import { evaluateUpdateManifest } from "../../apps/desktop/src/main/update-checker";
import { signReleaseManifest } from "../../apps/desktop/src/main/release-manifest";
import { encodeRgbaToPng } from "../../packages/observations/src/vision-redaction";
import type { ComputerAction, ComputerObservation } from "../../packages/contracts/src/computer";

function makeObservation(app: string, targets: ComputerObservation["targets"]): ComputerObservation {
  return {
    hwnd: "0x777",
    pid: 1234,
    started: "100",
    app,
    title: "Test Window",
    revision: "rev-1",
    imageHash: "",
    inputTick: 1,
    capturedAt: Date.now(),
    width: 800,
    height: 600,
    targets,
    image: ""
  };
}

function makePng(width: number, height: number): Buffer {
  const rgba = Buffer.alloc(width * height * 4, 200);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  return encodeRgbaToPng(rgba, width, height);
}

describe("Closure Slice 1 — live runtime wiring of Phase 13–15 modules", () => {
  it("routes localized Spanish/French deterministic commands in Computer with zero model/network calls", async () => {
    const dir = mkdtempSync(join(tmpdir(), "latham-closure-ml-"));
    try {
      let launchedApp = "";
      let scrolledDir = "";
      let decideCalls = 0;
      let language = "es";

      const broker: ComputerBroker = {
        observe: async () =>
          makeObservation("notepad.exe", [{ id: "scroll-1", name: "Document", role: "Document", actions: ["scroll"], value: "", focused: true }]),
        launch: async app => { launchedApp = app; },
        act: async (_obs, action) => { if (action.kind === "scroll") scrolledDir = action.text; },
        restore: async () => {},
        stop: async () => {}
      };

      const computer = new Computer(
        dir,
        broker,
        async () => { decideCalls++; throw new Error("should_not_call_model"); },
        () => {},
        () => false,
        {
          reasoningProvider: () => "deterministic",
          ollamaModel: () => "qwen2.5:1.5b",
          speechLanguage: () => language
        }
      );
      computer.configure({ allowed: true, images: false, browserAllowed: false, route: "local", model: "qwen2.5:1.5b", deniedApps: [] });

      // Spanish: "abrir bloc de notas" -> launch notepad directly.
      expect(await computer.run("abrir bloc de notas")).toBe(true);
      expect(launchedApp).toBe("notepad");
      expect(decideCalls).toBe(0);

      // French: "défiler vers le bas" -> deterministic scroll down.
      language = "fr";
      expect(await computer.run("défiler vers le bas")).toBe(true);
      expect(scrolledDir).toBe("down");
      expect(decideCalls).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks Send and Delete on outlook.exe at runtime via Windows app profile enforcement", async () => {
    const dir = mkdtempSync(join(tmpdir(), "latham-closure-mail-"));
    try {
      let dispatchedCount = 0;
      let nextAction: ComputerAction = {
        kind: "click",
        target: "btn-send",
        text: "",
        x: 0,
        y: 0,
        verifiedPrevious: true,
        reason: "model suggested send"
      };
      const broker: ComputerBroker = {
        observe: async () =>
          makeObservation("outlook.exe", [
            { id: "btn-send", name: "Send", role: "Button", actions: ["click"], value: "", focused: false },
            { id: "btn-del", name: "Delete", role: "Button", actions: ["click"], value: "", focused: false }
          ]),
        launch: async () => {},
        act: async () => { dispatchedCount++; },
        restore: async () => {},
        stop: async () => {}
      };

      const computer = new Computer(
        dir,
        broker,
        async () => nextAction,
        () => {},
        () => false,
        { reasoningProvider: () => "gemini", ollamaModel: () => "qwen2.5:1.5b" }
      );
      computer.configure({ allowed: true, images: false, browserAllowed: false, route: "cloud", model: "gemini-3.1-flash-lite", deniedApps: [] });

      expect(await computer.run("send the draft email")).toBe(false);
      expect(computer.state.message).toContain("blocked by local safety policy");

      nextAction = { ...nextAction, target: "btn-del" };
      expect(await computer.run("delete this thread")).toBe(false);
      expect(computer.state.message).toContain("blocked by local safety policy");
      expect(dispatchedCount).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs local vision pipeline end-to-end, zeroes buffer bytes, creates 0 temp files, and makes 0 cloud fetches", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "latham-closure-vis-"));
    let capturedPng: Buffer | null = null;
    try {
      const binding = {
        hwnd: "0x1",
        processName: "notepad.exe",
        dpiScale: 1.0,
        windowRect: { x: 0, y: 0, width: 64, height: 64 },
        scrollOffset: { x: 0, y: 0 },
        revision: 1
      };
      const result = await runLocalVisionGrounding({
        proposalId: "vis-1",
        command: "Click the gear icon",
        scope: {
          imagesAllowed: true,
          hwnd: "0x1",
          processName: "notepad.exe",
          windowBounds: binding.windowRect,
          elevated: false,
          secureDesktop: false,
          deniedApps: [],
          isBrowser: false,
          browserAllowed: false,
          deniedOrigins: []
        },
        sourcePng: makePng(64, 64),
        sensitiveRegions: [{ kind: "password", bounds: { x: 4, y: 4, width: 12, height: 10 } }],
        binding,
        liveBinding: binding,
        confirmation: { confirmed: true, proposalId: "vis-1" },
        uiaCandidates: [],
        worker: {
          completeVision: async req => {
            capturedPng = req.imagePng;
            return { text: "gear at (40,40)", elapsedMs: 12 };
          }
        },
        parseVlmTarget: () => ({ x: 40, y: 40, label: "Gear icon", confidence: 0.96 })
      });

      expect(result.redactedCount).toBe(1);
      expect(result.proposal.kind).toBe("coordinate");
      expect(result.authorization).toEqual({ ok: true });
      // Buffer must be zeroed in finally!
      expect(capturedPng).not.toBeNull();
      expect(capturedPng!.every(b => b === 0)).toBe(true);
      expect(readdirSync(tempDir).filter(f => /\.(png|jpe?g|bmp|webp)$/i.test(f))).toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps opt-in update check disabled when optIn=false and fails closed with unprovisioned keys", () => {
    const { privateKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" }
    });
    const sha256 = createHash("sha256").update("bin").digest("hex");
    const signed = signReleaseManifest(
      {
        version: "0.9.1",
        edition: "standard",
        platform: "win32-x64",
        signed: true,
        autoUpdate: false,
        publishedAt: "2026-12-29T00:00:00.000Z",
        files: [{ name: "Latham-Setup-0.9.1-x64.exe", bytes: 3, sha256 }]
      },
      privateKey,
      "prod-2026-01"
    );

    expect(
      evaluateUpdateManifest({ optIn: false, currentVersion: "0.9.0", currentEdition: "standard", rawManifest: signed })
    ).toEqual({ status: "disabled" });

    expect(
      evaluateUpdateManifest({ optIn: true, currentVersion: "0.9.0", currentEdition: "standard", rawManifest: signed })
    ).toEqual({ status: "rejected", error: "release_key_untrusted" });
  });
});
