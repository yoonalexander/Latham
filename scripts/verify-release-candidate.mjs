import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const allowUnsignedPreview = process.argv.includes("--allow-unsigned-preview");
const thumbprintArg = process.argv.find(a => a.startsWith("--thumbprint="));
const publisherThumbprint = thumbprintArg ? thumbprintArg.slice("--thumbprint=".length) : (process.env.LATHAM_SIGNING_THUMBPRINT ?? "");

const OFFLINE_MAX_BYTES = 600_000_000;

function sha256File(filePath) {
  return new Promise((res, rej) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("error", rej);
    stream.on("end", () => res(hash.digest("hex")));
  });
}

async function verifyEdition(edition) {
  const dir = resolve(".test-artifacts/releases", edition);
  const errors = [];
  const manifestPath = join(dir, "release-manifest.json");
  const signedManifestPath = join(dir, "release-manifest.signed.json");
  const sumsPath = join(dir, "SHA256SUMS.txt");
  const unpackedDir = join(dir, "win-unpacked");

  if (!existsSync(manifestPath)) return { edition, status: "FAIL", errors: [`missing ${manifestPath}`] };
  if (!existsSync(sumsPath)) return { edition, status: "FAIL", errors: [`missing ${sumsPath}`] };
  if (!existsSync(unpackedDir)) return { edition, status: "FAIL", errors: [`missing ${unpackedDir}`] };

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const sumsText = readFileSync(sumsPath, "utf8").trim();
  const entry = manifest?.files?.[0];
  if (!entry) return { edition, status: "FAIL", errors: ["missing_installer_entry"] };

  const installerPath = join(dir, entry.name);
  if (!existsSync(installerPath)) return { edition, status: "FAIL", errors: [`missing installer ${entry.name}`] };

  const actualBytes = statSync(installerPath).size;
  const actualSha256 = await sha256File(installerPath);

  if (actualBytes !== entry.bytes) errors.push(`bytes_mismatch: expected=${entry.bytes} actual=${actualBytes}`);
  if (actualSha256 !== entry.sha256) errors.push(`sha256_mismatch: expected=${entry.sha256} actual=${actualSha256}`);
  if (sumsText !== `${actualSha256} *${entry.name}`) errors.push("sha256sums_mismatch");
  if (edition === "offline" && actualBytes >= OFFLINE_MAX_BYTES) {
    errors.push(`offline_size_exceeded: ${actualBytes} >= ${OFFLINE_MAX_BYTES}`);
  }

  const noticesPath = join(unpackedDir, "resources", "THIRD-PARTY-NOTICES.txt");
  const editionMetaPath = join(unpackedDir, "resources", "edition.json");
  const licensePath = join(unpackedDir, "resources", "LICENSE");
  const fixtureExe = join(unpackedDir, "resources", "app.asar.unpacked", "native", "Latham.NativeFixture.exe");

  if (!existsSync(noticesPath)) errors.push("missing_THIRD-PARTY-NOTICES.txt");
  if (!existsSync(editionMetaPath)) errors.push("missing_edition.json");
  if (existsSync(fixtureExe)) errors.push("test_fixture_bundled_Latham.NativeFixture.exe");

  let dryRunCount = 0;
  try {
    const raw = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-File", resolve("scripts/sign-release.ps1"),
        "-PackageDirectory", unpackedDir,
        "-InstallerPath", installerPath,
        "-DryRun"
      ],
      { encoding: "utf8" }
    );
    dryRunCount = JSON.parse(raw).count ?? 0;
  } catch (err) {
    errors.push(`sign_inventory_failed: ${err.message}`);
  }

  if (!allowUnsignedPreview) {
    if (manifest.signed !== true) {
      errors.push("rc_unsigned_blocked");
    }
    if (!existsSync(signedManifestPath)) {
      errors.push("rc_signed_manifest_missing");
    }
    if (!publisherThumbprint) {
      errors.push("rc_thumbprint_missing");
    } else {
      try {
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy", "Bypass",
            "-File", resolve("scripts/check-release-signatures.ps1"),
            "-PackageDirectory", unpackedDir,
            "-PublisherThumbprint", publisherThumbprint,
            "-InstallerPath", installerPath
          ],
          { encoding: "utf8", stdio: "pipe" }
        );
      } catch {
        errors.push("rc_authenticode_invalid");
      }
    }
  }

  return {
    edition,
    status: errors.length === 0 ? "PASS" : "FAIL",
    installer: entry.name,
    bytes: actualBytes,
    sha256: actualSha256,
    signed: manifest.signed === true,
    licenseBundled: existsSync(licensePath),
    signingInventoryCount: dryRunCount,
    errors
  };
}

async function main() {
  const standard = await verifyEdition("standard");
  const offline = await verifyEdition("offline");
  const overall = standard.status === "PASS" && offline.status === "PASS" ? "PASS" : "FAIL";

  const report = {
    status: overall,
    mode: allowUnsignedPreview ? "unsigned-preview" : "strict-rc",
    timestamp: new Date().toISOString(),
    editions: { standard, offline }
  };

  const outDir = resolve(".test-artifacts/releases");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "rc-verification-report.json");
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ ...report, reportPath: outPath }, null, 2));

  if (overall !== "PASS") process.exit(1);
}

await main();
