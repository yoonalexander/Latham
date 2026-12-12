// Runs the full Phase 11 speech benchmark matrix and writes one comparable table.
//
//   node scripts/run-speech-benchmark-matrix.mjs
//   node scripts/run-speech-benchmark-matrix.mjs --cold-repeats=5
//
// Each configuration runs in its own child process so a native fault or a
// wedged GPU driver cannot take down the matrix, and so the resident worker's
// memory is released between configurations.
//
// Deliberately absent: the Gemini Live comparison. The Phase 11 constraint is
// $0 recurring and no paid dependency in the default path, so a paid provider is
// not run to produce a number that cannot be shipped. The existing cloud
// provider remains available and unchanged for users who configure it.

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(".test-artifacts");
const benchmarkDir = join(root, "speech-benchmark");
const args = process.argv.slice(2);
const coldRepeats = Number(args.find(arg => arg.startsWith("--cold-repeats="))?.slice("--cold-repeats=".length) ?? 3);

const configurations = [
  { engine: "transcribe", model: "Q8_0", device: "cpu" },
  { engine: "transcribe", model: "Q5_K_M", device: "cpu" },
  { engine: "transcribe", model: "Q4_K_M", device: "cpu" },
  { engine: "transcribe", model: "Q8_0", device: "auto" },
  { engine: "transcribe", model: "Q5_K_M", device: "auto" },
  { engine: "transcribe", model: "Q4_K_M", device: "auto" },
  { engine: "whisper", model: "base.en", device: "cpu" },
  { engine: "whisper", model: "tiny.en", device: "cpu" }
];

function runOne(configuration) {
  return new Promise((resolveRun, rejectRun) => {
    const command = ["scripts/evaluate-local-speech.mjs", `--engine=${configuration.engine}`, `--model=${configuration.model}`, `--device=${configuration.device}`, `--cold-repeats=${coldRepeats}`];
    process.stdout.write(`-> ${command.join(" ")}\n`);
    const child = spawn(process.execPath, command, { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; });
    child.once("error", rejectRun);
    child.once("close", code => {
      if (code !== 0) { rejectRun(new Error(`${configuration.engine}/${configuration.model}/${configuration.device} exited ${code}`)); return; }
      const line = output.trim().split(/\r?\n/).filter(Boolean).pop();
      try { resolveRun(JSON.parse(line)); } catch { rejectRun(new Error(`unparsable result for ${configuration.model}`)); }
    });
  });
}

const rows = [];
for (const configuration of configurations) {
  const result = await runOne(configuration);
  const report = JSON.parse(await readFile(result.report, "utf8"));
  rows.push({ configuration, result, report });
}

const table = rows.map(({ configuration, result, report }) => ({
  engine: configuration.engine,
  model: configuration.model,
  device: configuration.device,
  coldP50Ms: report.cold?.p50 ?? null,
  warmP50Ms: report.latency.all?.p50 ?? null,
  warmP95Ms: report.latency.all?.p95 ?? null,
  commandP95Ms: report.latency.commands?.p95 ?? null,
  realTimeFactor: report.throughput?.realTimeFactor ?? null,
  wordErrorRate: report.accuracy.wordErrorRate,
  commandWordErrorRate: report.accuracy.wordErrorRateByKind?.command ?? null,
  nameWordErrorRate: report.accuracy.wordErrorRateByKind?.name ?? null,
  intentAccuracy: report.accuracy.intentAccuracy,
  intentByVariant: report.accuracy.intentAccuracyByVariant ?? null,
  hallucinatedProbes: `${report.accuracy.hallucinatedProbes}/${report.accuracy.hallucinations}`,
  gatedProbes: `${report.accuracy.hallucinationsWithEnergyGate}/${report.accuracy.hallucinations}`,
  peakRssMb: report.resources?.peakRss ? Math.round(report.resources.peakRss / 1048576) : null,
  modelBytes: configuration.engine === "transcribe" ? report.load?.modelBytes ?? null : null
}));

const summary = {
  generatedAt: new Date().toISOString(),
  host: rows[0]?.report.host ?? null,
  corpus: rows[0]?.report.corpus ?? null,
  rows: table,
  reports: rows.map(({ result }) => result.report)
};
await writeFile(join(benchmarkDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);

const header = "| engine | model | device | cold p50 | warm p50 | warm p95 | commands p95 | command WER | names WER | intent | intent clean/quiet/noise | hallucinations | with 0.002 gate | peak RSS |";
const divider = "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|";
const lines = table.map(row => {
  const variants = row.intentByVariant ? ["clean", "quiet", "noise"].map(variant => row.intentByVariant[variant] === undefined ? "-" : `${(row.intentByVariant[variant] * 100).toFixed(1)}%`).join("/") : "n/a";
  return `| ${row.engine} | ${row.model} | ${row.device} | ${row.coldP50Ms ?? "n/a"} ms | ${row.warmP50Ms ?? "n/a"} ms | ${row.warmP95Ms ?? "n/a"} ms | ${row.commandP95Ms ?? "n/a"} ms | ${row.commandWordErrorRate === null ? "n/a" : `${(row.commandWordErrorRate * 100).toFixed(1)}%`} | ${row.nameWordErrorRate === null ? "n/a" : `${(row.nameWordErrorRate * 100).toFixed(1)}%`} | ${row.intentAccuracy === null ? "n/a" : `${(row.intentAccuracy * 100).toFixed(1)}%`} | ${variants} | ${row.hallucinatedProbes} | ${row.gatedProbes} | ${row.peakRssMb ?? "n/a"} MB |`;
});
const markdown = [`# Phase 11 local speech benchmark`, "", `Generated ${summary.generatedAt}`, "", `Host: ${summary.host?.cpus ?? "unknown"} (${summary.host?.cores ?? "?"} logical), ${(Number(summary.host?.totalMemory ?? 0) / 1073741824).toFixed(1)} GB, ${summary.host?.platform ?? ""}`, "", header, divider, ...lines, ""].join("\n");
await writeFile(join(benchmarkDir, "summary.md"), markdown);
process.stdout.write(`${markdown}\n`);
