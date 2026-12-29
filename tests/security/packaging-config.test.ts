import { describe, expect, test } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

type ExtraResource = { from: string; to: string };
type InstallerConfig = {
  asar: boolean;
  asarUnpack: string[];
  files: string[];
  extraResources: ExtraResource[];
  win: { artifactName: string };
  nsis: {
    oneClick: boolean;
    perMachine: boolean;
    allowElevation: boolean;
    allowToChangeInstallationDirectory: boolean;
    deleteAppDataOnUninstall: boolean;
  };
};
type PackageInstallerModule = {
  parseEdition(argv?: string[]): string;
  shouldIncludeAppFile(sourcePath: string): boolean;
  buildInstallerConfig(options: Record<string, string | undefined>): InstallerConfig;
  verifyBundledModel(modelPath: string, expected?: { bytes: number; sha256: string }): Promise<{ bytes: number; sha256: string }>;
  PINNED_OFFLINE_MODEL: { id: string; file: string; bytes: number; sha256: string };
};

async function loadInstallerModule(): Promise<PackageInstallerModule> {
  return await import(pathToFileURL(resolve("scripts/package-installer.mjs")).href) as PackageInstallerModule;
}

describe("WP 11.8 Standard Edition packaging configuration and security gates", () => {
  test("check-release-signatures.ps1 covers all 7 product executables and unpacked speech runtime binaries, and fails closed on unsigned files", () => {
    const scriptPath = resolve("scripts/check-release-signatures.ps1");
    const script = readFileSync(scriptPath, "utf8");

    for (const exe of [
      "Latham.exe",
      "Latham.NativeHost.exe",
      "Latham.DesktopAgent.exe",
      "Latham.ComputerAgent.exe",
      "Latham.ControlKey.exe",
      "Latham.SpeechDetector.exe",
      "Latham.ImageOcr.exe"
    ]) {
      expect(script).toContain(exe);
    }
    expect(script).toContain("resources/app.asar.unpacked/native");
    expect(script).toContain("resources/app/native");
    expect(script).toContain("resources/native/speech");
    expect(script).toContain("resources/native/reasoning");
    expect(script).toContain("llama-server.exe");
    expect(script).toContain(".dll");
    expect(script).toContain(".node");

    // Verify fail-closed behavior against a temporary directory containing unsigned dummy binaries.
    const fixture = mkdtempSync(join(tmpdir(), "latham-sig-check-"));
    try {
      mkdirSync(join(fixture, "resources/app.asar.unpacked/native"), { recursive: true });
      mkdirSync(join(fixture, "resources/native/speech/runtime"), { recursive: true });
      mkdirSync(join(fixture, "resources/native/reasoning"), { recursive: true });
      writeFileSync(join(fixture, "Latham.exe"), "unsigned");
      for (const helper of [
        "Latham.NativeHost.exe",
        "Latham.DesktopAgent.exe",
        "Latham.ComputerAgent.exe",
        "Latham.ControlKey.exe",
        "Latham.SpeechDetector.exe",
        "Latham.ImageOcr.exe"
      ]) {
        writeFileSync(join(fixture, "resources/app.asar.unpacked/native", helper), "unsigned");
      }
      writeFileSync(join(fixture, "resources/native/speech/runtime/dummy.dll"), "unsigned");
      writeFileSync(join(fixture, "resources/native/reasoning/llama-server.exe"), "unsigned");
      writeFileSync(join(fixture, "resources/native/reasoning/llama.dll"), "unsigned");

      let failed = false;
      let output = "";
      try {
        execFileSync(
          "powershell.exe",
          ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-PackageDirectory", fixture, "-PublisherThumbprint", "A".repeat(40)],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
        );
      } catch (cause) {
        failed = true;
        const err = cause as { stderr?: string; stdout?: string; message?: string };
        output = `${err.stdout ?? ""}\n${err.stderr ?? ""}\n${err.message ?? ""}`;
      }
      expect(failed).toBe(true);
      expect(output).toContain("Release blocked: missing valid timestamped expected-publisher signature");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  test("THIRD-PARTY-NOTICES.txt exists and includes required runtime and model attributions", () => {
    const notices = readFileSync(resolve("THIRD-PARTY-NOTICES.txt"), "utf8");
    for (const token of [
      "Apache-2.0",
      "MIT",
      "Electron",
      "React",
      "transcribe-cpp",
      "koffi",
      "Cohere Transcribe 2 Nano",
      "llama.cpp",
      "LLVM OpenMP",
      "Qwen2.5-1.5B-Instruct",
      "Qwen3-4B"
    ]) {
      expect(notices).toContain(token);
    }
  });

  test("installer config enforces per-user NSIS, ASAR unpacking, exclusions, and standard/offline edition parity", async () => {
    const { buildInstallerConfig, parseEdition, shouldIncludeAppFile } = await loadInstallerModule();
    expect(parseEdition([])).toBe("standard");
    expect(parseEdition(["--edition=standard"])).toBe("standard");
    expect(parseEdition(["--edition=offline"])).toBe("offline");
    expect(() => parseEdition(["--edition=enterprise"])).toThrow(/Unsupported edition/);

    expect(shouldIncludeAppFile("C:\\repo\\dist\\main.cjs")).toBe(true);
    expect(shouldIncludeAppFile("C:\\repo\\dist\\native\\Latham.ControlKey.exe")).toBe(true);
    expect(shouldIncludeAppFile("C:\\repo\\dist\\native\\Latham.NativeFixture.exe")).toBe(false);
    expect(shouldIncludeAppFile("C:\\repo\\.env")).toBe(false);
    expect(shouldIncludeAppFile("C:\\repo\\.env.local")).toBe(false);
    expect(shouldIncludeAppFile("C:\\repo\\.test-artifacts\\foo.json")).toBe(false);
    expect(shouldIncludeAppFile("C:\\repo\\managed-service\\server.cjs")).toBe(false);

    const standardConfig = buildInstallerConfig({
      edition: "standard",
      version: "0.9.0",
      electronVersion: "45.2.0",
      stageAppDir: "C:\\stage\\app",
      outputDir: "C:\\out\\standard",
      speechResourcesDir: "C:\\stage\\speech",
      reasoningResourcesDir: "C:\\stage\\reasoning",
      noticesPath: "C:\\repo\\THIRD-PARTY-NOTICES.txt",
      editionMetadataPath: "C:\\stage\\edition.json",
      nsisIncludePath: "C:\\repo\\scripts\\nsis\\installer.nsh",
      bundledModelsDir: undefined
    });

    expect(standardConfig.asar).toBe(true);
    expect(standardConfig.asarUnpack).toEqual(expect.arrayContaining(["**/*.exe", "**/*.dll", "**/*.node"]));
    expect(standardConfig.files).toEqual(expect.arrayContaining(["!**/.env*", "!**/Latham.NativeFixture.exe"]));
    expect(standardConfig.nsis.perMachine).toBe(false);
    expect(standardConfig.nsis.oneClick).toBe(false);
    expect(standardConfig.nsis.allowElevation).toBe(false);
    expect(standardConfig.nsis.allowToChangeInstallationDirectory).toBe(true);
    expect(standardConfig.nsis.deleteAppDataOnUninstall).toBe(false);
    expect(standardConfig.win.artifactName).toBe("Latham-Setup-${version}-x64.exe");
    expect(standardConfig.extraResources.some(item => item.to === "bundled-models")).toBe(false);
    expect(standardConfig.extraResources.some(item => item.to === "native/speech")).toBe(true);
    expect(standardConfig.extraResources.some(item => item.to === "native/reasoning")).toBe(true);
    expect(standardConfig.extraResources.some(item => item.to === "THIRD-PARTY-NOTICES.txt")).toBe(true);
    expect(standardConfig.extraResources.some(item => item.to === "edition.json")).toBe(true);

    const offlineConfig = buildInstallerConfig({
      edition: "offline",
      version: "0.9.0",
      electronVersion: "45.2.0",
      stageAppDir: "C:\\stage\\app",
      outputDir: "C:\\out\\offline",
      speechResourcesDir: "C:\\stage\\speech",
      reasoningResourcesDir: "C:\\stage\\reasoning",
      noticesPath: "C:\\repo\\THIRD-PARTY-NOTICES.txt",
      editionMetadataPath: "C:\\stage\\edition.json",
      nsisIncludePath: "C:\\repo\\scripts\\nsis\\installer.nsh",
      bundledModelsDir: "C:\\stage\\bundled-models"
    });
    expect(offlineConfig.win.artifactName).toBe("Latham-Offline-Setup-${version}-x64.exe");
    expect(offlineConfig.extraResources.some(item => item.to === "bundled-models")).toBe(true);

    // Offline edition fails closed when bundledModelsDir is omitted.
    expect(() => buildInstallerConfig({
      edition: "offline",
      version: "0.9.0",
      electronVersion: "45.2.0",
      stageAppDir: "C:\\stage\\app",
      outputDir: "C:\\out\\offline",
      speechResourcesDir: "C:\\stage\\speech",
      reasoningResourcesDir: "C:\\stage\\reasoning",
      noticesPath: "C:\\repo\\THIRD-PARTY-NOTICES.txt",
      editionMetadataPath: "C:\\stage\\edition.json",
      nsisIncludePath: "C:\\repo\\scripts\\nsis\\installer.nsh",
      bundledModelsDir: undefined
    })).toThrow(/Offline edition requires bundledModelsDir/);
  });

  test("Offline pre-stage model verification enforces exact byte size and SHA-256 and fails closed on mismatch", async () => {
    const { verifyBundledModel, PINNED_OFFLINE_MODEL } = await loadInstallerModule();
    expect(PINNED_OFFLINE_MODEL.bytes).toBe(385788960);
    expect(PINNED_OFFLINE_MODEL.sha256).toBe("b4777c482d026ef4f9b9df26692e41abf0a214cf4324ebbee86756e97c16286f");

    const dir = mkdtempSync(join(tmpdir(), "latham-offline-verify-"));
    try {
      const samplePath = join(dir, "sample.gguf");
      await expect(verifyBundledModel(samplePath, { bytes: 12, sha256: "0".repeat(64) })).rejects.toThrow(/offline_model_missing/);

      const payload = Buffer.from("offline-model-bytes");
      writeFileSync(samplePath, payload);
      const exactSha = createHash("sha256").update(payload).digest("hex");

      await expect(verifyBundledModel(samplePath, { bytes: payload.length + 1, sha256: exactSha })).rejects.toThrow(/offline_model_size_mismatch/);
      await expect(verifyBundledModel(samplePath, { bytes: payload.length, sha256: "f".repeat(64) })).rejects.toThrow(/offline_model_checksum_mismatch/);
      await expect(verifyBundledModel(samplePath, { bytes: payload.length, sha256: exactSha })).resolves.toEqual({ bytes: payload.length, sha256: exactSha });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("WP 11.11 provenance audit: every direct package.json dependency is recorded in docs/dependencies.md and bundled Phase 11 components appear in THIRD-PARTY-NOTICES.txt", () => {
    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const depsDoc = readFileSync(resolve("docs/dependencies.md"), "utf8");
    const notices = readFileSync(resolve("THIRD-PARTY-NOTICES.txt"), "utf8");

    const directDeps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {})
    ];
    expect(directDeps.length).toBeGreaterThan(0);
    for (const dep of directDeps) {
      expect(depsDoc, `Missing dependency "${dep}" in docs/dependencies.md`).toContain(dep);
    }

    for (const bundled of [
      "Electron",
      "React",
      "transcribe-cpp",
      "@transcribe-cpp/win32-x64-cpu-vulkan",
      "koffi",
      "@koromix/koffi-win32-x64",
      "Cohere Transcribe 2 Nano",
      "b4777c482d026ef4f9b9df26692e41abf0a214cf4324ebbee86756e97c16286f"
    ]) {
      expect(notices, `Missing bundled attribution "${bundled}" in THIRD-PARTY-NOTICES.txt`).toContain(bundled);
    }
  });
});
