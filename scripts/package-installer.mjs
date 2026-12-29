import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { models } from "./local-speech-manifest.mjs";
import { runtimeVariants as reasoningRuntimeVariants } from "./local-reasoning-manifest.mjs";

export const VALID_EDITIONS = Object.freeze(["standard", "offline"]);
export const PINNED_OFFLINE_MODEL = models.find(model => model.id === "cohere-transcribe-2-nano-q5_k_m");
if (!PINNED_OFFLINE_MODEL) throw new Error("Pinned Q5_K_M model entry missing from local-speech-manifest.mjs");
export const PINNED_REASONING_RUNTIME = reasoningRuntimeVariants.find(variant => variant.id === "vulkan");
if (!PINNED_REASONING_RUNTIME) throw new Error("Pinned Vulkan reasoning runtime missing from local-reasoning-manifest.mjs");

export async function verifyAndStageReasoningRuntime(sourceDir, targetDir, variant = PINNED_REASONING_RUNTIME) {
  await mkdir(targetDir, { recursive: true });
  for (const file of variant.files) {
    const src = join(sourceDir, file.name);
    let info;
    try {
      info = await stat(src);
    } catch {
      throw new Error(`reasoning_runtime_missing: ${file.name}`);
    }
    if (!info.isFile() || info.size !== file.bytes) {
      throw new Error(`reasoning_runtime_size_mismatch: ${file.name} (${info.size} != ${file.bytes})`);
    }
    const sha256 = await new Promise((resolveHash, rejectHash) => {
      const hash = createHash("sha256");
      const stream = createReadStream(src);
      stream.on("data", chunk => hash.update(chunk));
      stream.on("error", rejectHash);
      stream.on("end", () => resolveHash(hash.digest("hex")));
    });
    if (sha256 !== file.sha256) {
      throw new Error(`reasoning_runtime_checksum_mismatch: ${file.name}`);
    }
    await cp(src, join(targetDir, file.name));
  }
}

export async function verifyBundledModel(modelPath, expected = PINNED_OFFLINE_MODEL) {
  let info;
  try {
    info = await stat(modelPath);
  } catch {
    throw new Error(`offline_model_missing: ${modelPath}`);
  }
  if (!info.isFile() || info.size !== expected.bytes) {
    throw new Error(`offline_model_size_mismatch: expected ${expected.bytes} bytes, got ${info.size}`);
  }
  const sha256 = await new Promise((resolveHash, rejectHash) => {
    const hash = createHash("sha256");
    const stream = createReadStream(modelPath);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("error", rejectHash);
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
  if (sha256 !== expected.sha256) {
    throw new Error(`offline_model_checksum_mismatch: expected ${expected.sha256}, got ${sha256}`);
  }
  return { bytes: info.size, sha256 };
}

export function parseEdition(argv = process.argv.slice(2)) {
  const flag = argv.find(arg => arg.startsWith("--edition="));
  const edition = flag ? flag.slice("--edition=".length) : "standard";
  if (!VALID_EDITIONS.includes(edition)) {
    throw new Error(`Unsupported edition "${edition}". Expected one of: ${VALID_EDITIONS.join(", ")}`);
  }
  return edition;
}

export function shouldIncludeAppFile(sourcePath) {
  const normalized = sourcePath.replace(/\\/g, "/");
  const name = basename(normalized);
  if (name === "Latham.NativeFixture.exe") return false;
  if (name === ".env" || name.startsWith(".env.")) return false;
  if (normalized.includes("/.test-artifacts/") || normalized.includes("/managed-service/")) return false;
  return true;
}

export function buildInstallerConfig({
  edition,
  version,
  electronVersion,
  stageAppDir,
  outputDir,
  speechResourcesDir,
  reasoningResourcesDir,
  noticesPath,
  editionMetadataPath,
  nsisIncludePath,
  bundledModelsDir
}) {
  if (!VALID_EDITIONS.includes(edition)) {
    throw new Error(`Unsupported edition "${edition}"`);
  }
  const artifactName = edition === "offline"
    ? "Latham-Offline-Setup-${version}-x64.exe"
    : "Latham-Setup-${version}-x64.exe";

  const extraResources = [
    { from: speechResourcesDir, to: "native/speech" },
    { from: noticesPath, to: "THIRD-PARTY-NOTICES.txt" },
    { from: resolve("LICENSE"), to: "LICENSE" },
    { from: editionMetadataPath, to: "edition.json" }
  ];
  if (reasoningResourcesDir) {
    extraResources.push({ from: reasoningResourcesDir, to: "native/reasoning" });
  }

  if (edition === "offline") {
    if (!bundledModelsDir) throw new Error("Offline edition requires bundledModelsDir");
    extraResources.push({ from: bundledModelsDir, to: "bundled-models" });
  }

  return {
    appId: "com.latham.desktop",
    productName: "Latham",
    electronVersion,
    asar: true,
    asarUnpack: ["**/*.exe", "**/*.dll", "**/*.node"],
    npmRebuild: false,
    buildDependenciesFromSource: false,
    directories: {
      app: stageAppDir,
      output: outputDir
    },
    files: [
      "**/*",
      "!**/.env*",
      "!**/*.env*",
      "!**/Latham.NativeFixture.exe",
      "!**/.test-artifacts/**",
      "!**/managed-service/**"
    ],
    extraResources,
    win: {
      target: [{ target: "nsis", arch: ["x64"] }],
      artifactName,
      signAndEditExecutable: false
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: "Latham",
      include: nsisIncludePath,
      deleteAppDataOnUninstall: false
    }
  };
}

export async function packageInstaller(edition = parseEdition()) {
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error("Windows x64 installer packaging only");
  }
  const rootPkg = JSON.parse(await readFile(resolve("package.json"), "utf8"));
  const version = rootPkg.version;
  const electronVersion = rootPkg.devDependencies.electron;

  const releasesRoot = resolve(".test-artifacts/releases");
  const editionRoot = join(releasesRoot, edition);
  if (!editionRoot.startsWith(releasesRoot + sep)) throw new Error("invalid_release_path");

  const stageRoot = join(editionRoot, "_stage");
  const stageAppDir = join(stageRoot, "app");
  const stageSpeechDir = join(stageRoot, "speech");
  const stageReasoningDir = join(stageRoot, "reasoning");
  const stageBundledModelsDir = join(stageRoot, "bundled-models");
  const editionMetadataPath = join(stageRoot, "edition.json");

  await mkdir(releasesRoot, { recursive: true });
  await rm(editionRoot, { recursive: true, force: true });
  await mkdir(stageAppDir, { recursive: true });

  // Stage built app payload (excluding native test fixture, .env*, and managed-service).
  await cp(resolve("dist"), stageAppDir, {
    recursive: true,
    filter: shouldIncludeAppFile
  });
  await writeFile(
    join(stageAppDir, "package.json"),
    JSON.stringify({ name: "latham", productName: "Latham", version, main: "main.cjs" }, null, 2) + "\n"
  );

  // Stage pinned native speech worker and runtime modules (same layout as ModelManager production expectation).
  await mkdir(join(stageSpeechDir, "runtime/node_modules"), { recursive: true });
  await cp(resolve("services/local-speech-worker/src"), join(stageSpeechDir, "worker"), { recursive: true });
  const runtimeModules = resolve(".test-artifacts/local-ai/asr/node_modules");
  for (const modulePath of [
    "transcribe-cpp",
    "@transcribe-cpp/win32-x64-cpu-vulkan",
    "koffi",
    "@koromix/koffi-win32-x64"
  ]) {
    await cp(
      join(runtimeModules, ...modulePath.split("/")),
      join(stageSpeechDir, "runtime/node_modules", ...modulePath.split("/")),
      { recursive: true }
    );
  }

  // Verify and stage lightweight pinned llama.cpp Vulkan+CPU runtime (never multi-GB GGUF weights).
  const sourceReasoningDir = resolve(".test-artifacts/local-ai/reasoning/vulkan");
  await verifyAndStageReasoningRuntime(sourceReasoningDir, stageReasoningDir, PINNED_REASONING_RUNTIME);

  // Write edition metadata.
  await writeFile(editionMetadataPath, JSON.stringify({ edition, version }, null, 2) + "\n");

  // For Offline edition, verify and stage the pinned Q5_K_M model (fail closed on missing/size/hash mismatch).
  if (edition === "offline") {
    const sourceModelPath = resolve(".test-artifacts/local-ai/asr/models", PINNED_OFFLINE_MODEL.file);
    await verifyBundledModel(sourceModelPath, PINNED_OFFLINE_MODEL);
    const modelTargetDir = join(stageBundledModelsDir, "cohere-transcribe-2-nano");
    await mkdir(modelTargetDir, { recursive: true });
    await cp(sourceModelPath, join(modelTargetDir, PINNED_OFFLINE_MODEL.file));
  }

  const config = buildInstallerConfig({
    edition,
    version,
    electronVersion,
    stageAppDir,
    outputDir: editionRoot,
    speechResourcesDir: stageSpeechDir,
    reasoningResourcesDir: stageReasoningDir,
    noticesPath: resolve("THIRD-PARTY-NOTICES.txt"),
    editionMetadataPath,
    nsisIncludePath: resolve("scripts/nsis/installer.nsh"),
    bundledModelsDir: edition === "offline" ? stageBundledModelsDir : undefined
  });

  const { build, Platform, Arch } = await import("electron-builder");
  await build({
    targets: Platform.WINDOWS.createTarget("nsis", Arch.x64),
    config
  });

  // Remove temporary staging directory after build completes.
  await rm(stageRoot, { recursive: true, force: true });

  const installerName = edition === "offline"
    ? `Latham-Offline-Setup-${version}-x64.exe`
    : `Latham-Setup-${version}-x64.exe`;
  const installerPath = join(editionRoot, installerName);
  const bytes = await readFile(installerPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  await writeFile(join(editionRoot, "SHA256SUMS.txt"), `${sha256} *${installerName}\n`);
  const manifest = {
    version,
    edition,
    platform: "win32-x64",
    signed: false,
    autoUpdate: false,
    files: [{ name: installerName, bytes: bytes.length, sha256 }]
  };
  await writeFile(join(editionRoot, "release-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(JSON.stringify({ directory: editionRoot, installerPath, ...manifest }, null, 2));
  return manifest;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await packageInstaller(parseEdition());
}
