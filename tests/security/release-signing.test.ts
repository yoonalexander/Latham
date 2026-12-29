import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function createSyntheticPackage(root: string): { pkgDir: string; installerPath: string } {
  const pkgDir = join(root, "win-unpacked");
  const nativeDir = join(pkgDir, "resources", "app.asar.unpacked", "native");
  const speechDir = join(pkgDir, "resources", "native", "speech");
  const reasoningDir = join(pkgDir, "resources", "native", "reasoning");
  mkdirSync(nativeDir, { recursive: true });
  mkdirSync(speechDir, { recursive: true });
  mkdirSync(reasoningDir, { recursive: true });

  writeFileSync(join(pkgDir, "Latham.exe"), "stub-exe");
  for (const exe of [
    "Latham.NativeHost.exe",
    "Latham.DesktopAgent.exe",
    "Latham.ComputerAgent.exe",
    "Latham.ControlKey.exe",
    "Latham.SpeechDetector.exe",
    "Latham.ImageOcr.exe"
  ]) {
    writeFileSync(join(nativeDir, exe), "stub-helper");
  }
  writeFileSync(join(speechDir, "transcribe.dll"), "stub-dll");
  writeFileSync(join(speechDir, "koffi.node"), "stub-node");
  writeFileSync(join(reasoningDir, "llama-server.exe"), "stub-llama");
  writeFileSync(join(reasoningDir, "ggml.dll"), "stub-ggml");

  const installerPath = join(root, "Latham-Setup-0.9.0-x64.exe");
  writeFileSync(installerPath, "stub-installer");
  return { pkgDir, installerPath };
}

describe("WP 15.2 Windows Authenticode signing pipeline", () => {
  it("sign-release.ps1 -DryRun enumerates all 7 product exes, speech dll/node, llama-server, reasoning dlls, and installer", () => {
    const temp = mkdtempSync(join(tmpdir(), "latham-sign-test-"));
    try {
      const { pkgDir, installerPath } = createSyntheticPackage(temp);
      const output = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy", "Bypass",
          "-File", resolve("scripts/sign-release.ps1"),
          "-PackageDirectory", pkgDir,
          "-InstallerPath", installerPath,
          "-DryRun"
        ],
        { encoding: "utf8" }
      );
      const parsed = JSON.parse(output) as { dryRun: boolean; count: number; targets: string[] };
      expect(parsed.dryRun).toBe(true);
      expect(parsed.count).toBe(12); // 7 product exes + 2 speech + llama-server + 1 reasoning dll + 1 installer
      const normalized = parsed.targets.map(t => t.replace(/\\/g, "/"));
      expect(normalized.some(t => t.endsWith("/Latham.exe"))).toBe(true);
      expect(normalized.some(t => t.endsWith("/Latham.ImageOcr.exe"))).toBe(true);
      expect(normalized.some(t => t.endsWith("/resources/native/speech/transcribe.dll"))).toBe(true);
      expect(normalized.some(t => t.endsWith("/resources/native/speech/koffi.node"))).toBe(true);
      expect(normalized.some(t => t.endsWith("/resources/native/reasoning/llama-server.exe"))).toBe(true);
      expect(normalized.some(t => t.endsWith("/resources/native/reasoning/ggml.dll"))).toBe(true);
      expect(normalized.some(t => t.endsWith("/Latham-Setup-0.9.0-x64.exe"))).toBe(true);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it("sign-release.ps1 fails closed when a required binary is missing", () => {
    const temp = mkdtempSync(join(tmpdir(), "latham-sign-miss-"));
    try {
      const { pkgDir } = createSyntheticPackage(temp);
      rmSync(join(pkgDir, "resources", "native", "reasoning", "llama-server.exe"));
      expect(() =>
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy", "Bypass",
            "-File", resolve("scripts/sign-release.ps1"),
            "-PackageDirectory", pkgDir,
            "-DryRun"
          ],
          { encoding: "utf8", stdio: "pipe" }
        )
      ).toThrow();
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it("check-release-signatures.ps1 fails closed on unsigned binaries and unsigned installer", () => {
    const temp = mkdtempSync(join(tmpdir(), "latham-check-sig-"));
    try {
      const { pkgDir, installerPath } = createSyntheticPackage(temp);
      expect(() =>
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy", "Bypass",
            "-File", resolve("scripts/check-release-signatures.ps1"),
            "-PackageDirectory", pkgDir,
            "-PublisherThumbprint", "0123456789ABCDEF0123456789ABCDEF01234567",
            "-InstallerPath", installerPath
          ],
          { encoding: "utf8", stdio: "pipe" }
        )
      ).toThrow();
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
