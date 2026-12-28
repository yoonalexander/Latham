import { createReadStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { _electron } = require("@playwright/test");

function cleanEnv(dataDir) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => v !== undefined && k !== "ELECTRON_RUN_AS_NODE")
  );
  return { ...env, LATHAM_TEST_DATA_DIR: dataDir };
}

function sha256File(filePath) {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("error", rejectHash);
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

function findTempAudioFiles(rootDir) {
  const found = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(wav|pcm|raw)$/i.test(entry.name)) found.push(full);
    }
  };
  if (existsSync(rootDir)) walk(rootDir);
  return found;
}

async function verifyReleaseArtifacts(edition) {
  const dir = resolve(".test-artifacts/releases", edition);
  const manifestPath = join(dir, "release-manifest.json");
  const sumsPath = join(dir, "SHA256SUMS.txt");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const sumsText = readFileSync(sumsPath, "utf8").trim();

  if (manifest.edition !== edition) {
    throw new Error(`Manifest edition mismatch in ${manifestPath}: expected ${edition}, got ${manifest.edition}`);
  }
  if (!Array.isArray(manifest.files) || manifest.files.length !== 1) {
    throw new Error(`Expected exactly 1 installer entry in ${manifestPath}`);
  }
  const entry = manifest.files[0];
  const installerPath = join(dir, entry.name);
  const actualBytes = statSync(installerPath).size;
  const actualSha256 = await sha256File(installerPath);

  if (actualBytes !== entry.bytes) {
    throw new Error(`Installer byte mismatch for ${entry.name}: manifest=${entry.bytes}, actual=${actualBytes}`);
  }
  if (actualSha256 !== entry.sha256) {
    throw new Error(`Installer SHA-256 mismatch for ${entry.name}: manifest=${entry.sha256}, actual=${actualSha256}`);
  }
  const expectedSumLine = `${actualSha256} *${entry.name}`;
  if (sumsText !== expectedSumLine) {
    throw new Error(`SHA256SUMS.txt mismatch in ${sumsPath}: expected "${expectedSumLine}", got "${sumsText}"`);
  }
  if (actualBytes >= 2_000_000_000) {
    throw new Error(`Installer ${entry.name} exceeds 2 GB ceiling (${actualBytes} bytes)`);
  }
  return { edition, name: entry.name, bytes: actualBytes, sha256: actualSha256, signed: manifest.signed };
}

async function waitForSettingsPage(app, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const page = app.context().pages().find(p => p.url() === "latham://app/index.html");
    if (page) return page;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error("Packaged Settings page did not load within timeout");
}

async function verifyPackagedStandard() {
  const unpacked = resolve(".test-artifacts/releases/standard/win-unpacked");
  const exe = join(unpacked, "Latham.exe");
  const edition = JSON.parse(readFileSync(join(unpacked, "resources/edition.json"), "utf8"));
  if (edition.edition !== "standard") throw new Error(`Expected edition=standard, got ${edition.edition}`);

  const dataDir = mkdtempSync(resolve(".test-artifacts/accept-standard-"));
  const app = await _electron.launch({ executablePath: exe, args: ["--latham-test"], env: cleanEnv(dataDir) });
  try {
    const page = await waitForSettingsPage(app);
    const state = await page.evaluate(() => window.setup.state());
    if (state.model.state !== "missing") {
      throw new Error(`Expected Standard model.state=missing (zero dev fallback), got ${state.model.state}`);
    }
    if (state.onboarding.gate !== "onboarding") {
      throw new Error(`Expected Standard onboarding.gate=onboarding, got ${state.onboarding.gate}`);
    }
    const tempAudioFiles = findTempAudioFiles(dataDir);
    if (tempAudioFiles.length > 0) {
      throw new Error(`Unexpected temp audio files in Standard dataDir: ${tempAudioFiles.join(", ")}`);
    }
    return {
      edition: edition.edition,
      modelState: state.model.state,
      onboardingGate: state.onboarding.gate,
      speechProvider: state.settings.speechProvider,
      reasoningProvider: state.settings.reasoningProvider,
      tempAudioFiles: tempAudioFiles.length
    };
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

async function verifyPackagedOffline() {
  const unpacked = resolve(".test-artifacts/releases/offline/win-unpacked");
  const exe = join(unpacked, "Latham.exe");
  const edition = JSON.parse(readFileSync(join(unpacked, "resources/edition.json"), "utf8"));
  if (edition.edition !== "offline") throw new Error(`Expected edition=offline, got ${edition.edition}`);

  const dataDir = mkdtempSync(resolve(".test-artifacts/accept-offline-"));
  const app = await _electron.launch({ executablePath: exe, args: ["--latham-test"], env: cleanEnv(dataDir) });
  try {
    await app.evaluate(() => {
      globalThis.__phase11FetchCalls = 0;
      const orig = globalThis.fetch;
      globalThis.fetch = (...args) => { globalThis.__phase11FetchCalls++; return orig(...args); };
    });

    const page = await waitForSettingsPage(app);
    const state = await page.evaluate(() => window.setup.state());
    if (state.model.state !== "bundled" || state.model.source !== "bundled") {
      throw new Error(`Expected Offline bundled model, got ${JSON.stringify(state.model)}`);
    }
    if (state.settings.reasoningProvider !== "deterministic") {
      throw new Error(`Expected Offline reasoningProvider=deterministic, got ${state.settings.reasoningProvider}`);
    }

    const wavPath = resolve(".test-artifacts/speech-benchmark/base/open_notepad-zira.wav");
    if (!existsSync(wavPath)) throw new Error(`Missing synthetic WAV fixture: ${wavPath}`);
    const wavBytes = readFileSync(wavPath);
    let pcmOffset = 44;
    let pcmLength = wavBytes.length - 44;
    for (let at = 12; at + 8 <= wavBytes.length;) {
      const size = wavBytes.readUInt32LE(at + 4);
      if (wavBytes.toString("ascii", at, at + 4) === "data") {
        pcmOffset = at + 8;
        pcmLength = size;
        break;
      }
      at += 8 + size + (size % 2);
    }
    const pcmArray = Array.from(wavBytes.subarray(pcmOffset, pcmOffset + pcmLength));
    const transcript = await page.evaluate(async bytes => {
      const id = await window.setup.beginTurn();
      await window.setup.finishTurn(id, new Uint8Array(bytes).buffer);
      return (await window.setup.state()).transcript;
    }, pcmArray);

    const fetchCalls = await app.evaluate(() => globalThis.__phase11FetchCalls);
    const tempAudioFiles = findTempAudioFiles(dataDir);

    if (!transcript || !/open notepad/i.test(transcript)) {
      throw new Error(`Expected Offline transcript to match "Open Notepad", got "${transcript}"`);
    }
    if (fetchCalls !== 0) {
      throw new Error(`Expected 0 network calls during Offline transcription, got ${fetchCalls}`);
    }
    if (tempAudioFiles.length > 0) {
      throw new Error(`Unexpected temp audio files in Offline dataDir: ${tempAudioFiles.join(", ")}`);
    }

    return {
      edition: edition.edition,
      modelState: state.model.state,
      modelSource: state.model.source,
      speechProvider: state.settings.speechProvider,
      reasoningProvider: state.settings.reasoningProvider,
      transcript,
      fetchCalls,
      tempAudioFiles: tempAudioFiles.length
    };
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

async function main() {
  const standardRelease = await verifyReleaseArtifacts("standard");
  const offlineRelease = await verifyReleaseArtifacts("offline");
  const standardPackaged = await verifyPackagedStandard();
  const offlinePackaged = await verifyPackagedOffline();
  console.log(JSON.stringify({
    status: "PASS",
    releases: { standard: standardRelease, offline: offlineRelease },
    packaged: { standard: standardPackaged, offline: offlinePackaged }
  }, null, 2));
}

await main();
