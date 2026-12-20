import { cp, mkdir, rename, writeFile, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
const require = createRequire(import.meta.url);
const version = JSON.parse(await readFile("package.json", "utf8")).version, root = resolve(".test-artifacts/releases"), name = `Latham-${version}-win-x64-preview`, target = join(root, name);
if (process.platform !== "win32" || process.arch !== "x64") throw new Error("Windows x64 preview packaging only");
if (!target.startsWith(root + sep)) throw new Error("invalid_release_path");
await mkdir(root, { recursive: true }); await rm(target, { recursive: true, force: true }); await mkdir(target);
const electron = require("electron"); await cp(dirname(electron), target, { recursive: true }); await rename(join(target, "electron.exe"), join(target, "Latham.exe"));
const app = join(target, "resources/app"); await mkdir(app, { recursive: true }); await cp(resolve("dist"), app, { recursive: true, filter: path => !path.endsWith("Latham.NativeFixture.exe") });
await writeFile(join(app, "package.json"), JSON.stringify({ name: "latham", productName: "Latham", version, main: "main.cjs" }, null, 2));
// Bundle the pinned native speech worker, runtime entrypoints, native runtimes
// and FFI addon under production resource paths. Packaged ModelManager resolves
// only these paths and never falls back to `.test-artifacts` or dev node_modules.
const speechResources = join(target, "resources/native/speech");
await mkdir(join(speechResources, "runtime/node_modules"), { recursive: true });
await cp(resolve("services/local-speech-worker/src"), join(speechResources, "worker"), { recursive: true });
const runtimeModules = resolve(".test-artifacts/local-ai/asr/node_modules");
for (const modulePath of ["transcribe-cpp", "@transcribe-cpp/win32-x64-cpu-vulkan", "koffi", "@koromix/koffi-win32-x64"]) {
  await cp(join(runtimeModules, ...modulePath.split("/")), join(speechResources, "runtime/node_modules", ...modulePath.split("/")), { recursive: true });
}
// Offline bundled-model packaging is opt-in and never part of the default
// unsigned preview archive; the bundled-detection path is exercised by tests
// with an isolated resources fixture.
if (process.argv.includes("--include-bundled-model")) {
  await mkdir(join(target, "resources/bundled-models/cohere-transcribe-2-nano"), { recursive: true });
  await cp(resolve(".test-artifacts/local-ai/asr/models/cohere-transcribe-2.0-nano-Q5_K_M.gguf"), join(target, "resources/bundled-models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf"));
}
await cp(resolve("docs"), join(target, "docs"), { recursive: true });
for (const file of ["Latham_Design_Document.md", "Latham_Design_Review.md", "roadmap.md"]) await cp(resolve(file), join(target, file));
await writeFile(join(target, "SETUP.md"), `# Latham ${version} Windows preview\n\nRead [permissions and data use](docs/universal-desktop.md#before-you-download), then run Latham.exe and choose **Enable Latham**. Try **Open Notepad**, or enter your key and choose **Connect Gemini** to use voice. Hold the left and right mouse buttons together while speaking, then release either button to run. Press Ctrl+Alt+. to stop. Use **Settings… → Advanced settings** from the tray for extra options.\n\nThe [companion guide](docs/companion.md) covers shortcuts and recovery. The [Windows compatibility guide](docs/phase9.md), [managed AI guide](docs/phase8.md), [workflow guide](docs/phase7.md), [website coverage](docs/phase6.md), [visual setup](docs/phase5.md), [hands-free setup](docs/phase4.md), [desktop editing guide](docs/phase3.md) and [Chrome/provider setup](docs/phase2.md) cover the other preview features.\n\nThis is an unsigned Windows x64 developer preview. Billing is disabled. Packaged managed AI needs a separately configured HTTPS service.\n`);
const archive = join(root, name + ".zip");
execFileSync("tar.exe", ["-a", "-c", "-f", archive, "-C", root, name], { windowsHide: true, stdio: "inherit" });
const extensionArchive = join(root, `Latham-extension-${version}.zip`);
execFileSync("tar.exe", ["-a", "-c", "-f", extensionArchive, "-C", resolve("dist/chrome-extension"), "."], { windowsHide: true, stdio: "inherit" });
const files = [];
for (const path of [archive, extensionArchive]) { const bytes = await readFile(path); files.push({ name: path.slice(root.length + 1), bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }); }
await writeFile(join(root, "release-manifest.json"), JSON.stringify({ version, channel: "unsigned-developer-preview", platform: "win32-x64", minimumChrome: 120, autoUpdate: false, files }, null, 2));
console.log(JSON.stringify({ directory: target, files }, null, 2));
