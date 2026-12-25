import { test, expect, _electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { seedCompletedOnboarding } from "./onboarding-fixture";

// Production-path tests for SpeechActivation wiring in apps/desktop/src/main/index.ts.
// A controlled speech-worker child process lets each test hold the real
// voice.prepareSession() preflight pending while exercising the real IPC
// handlers (setup:save, setup:cancel, setup:clear-transcript,
// setup:companion-target, setup:begin, setup:handsfree-start,
// setup:companion-talk).
const bootstrapSource = (mainPath: string): string => `
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const originalSpawn = childProcess.spawn;
const control = { spawns: 0, inits: 0, children: [] };
function send(child, value) {
  if (!child || child.exitCode !== null) return;
  child.stdout.write(JSON.stringify(value) + "\\n");
}
function createFakeWorker() {
  const child = new EventEmitter();
  child.spawnIndex = control.spawns;
  child.pid = 60000 + control.spawns;
  child.exitCode = null;
  child.signalCode = null;
  child.pendingInits = [];
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdin.on("error", () => {});
  child.stderr.on("error", () => {});
  let buffered = "";
  child.stdin.on("data", chunk => {
    buffered += chunk.toString("utf8");
    let newline;
    while ((newline = buffered.indexOf("\\n")) >= 0) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (!message || typeof message !== "object") continue;
      if (message.t === "init") {
        control.inits += 1;
        child.pendingInits.push(message.id);
      } else if (message.t === "transcribe") {
        send(child, { t: "result", id: message.id, turnId: message.turnId, text: "open notepad", elapsedMs: 1, language: "en" });
      } else if (message.t === "cancel") {
        send(child, { t: "cancelled", id: message.id });
      } else if (message.t === "unload") {
        send(child, { t: "ok", id: message.id });
      } else if (message.t === "stats") {
        send(child, { t: "stats", id: message.id, loaded: true, rss: 1, heapUsed: 1, device: "cpu", loadMs: 1 });
      }
    }
  });
  child.kill = () => {
    if (child.exitCode !== null) return true;
    child.exitCode = 1;
    child.signalCode = "SIGKILL";
    child.pendingInits.length = 0;
    queueMicrotask(() => child.emit("exit", 1, "SIGKILL"));
    return true;
  };
  return child;
}
childProcess.spawn = function patchedSpawn(file, args, options) {
  if (Array.isArray(args) && typeof args[0] === "string" && args[0].includes("local-speech-worker") && args[0].endsWith("worker.mjs")) {
    control.spawns += 1;
    const child = createFakeWorker();
    control.children.push(child);
    return child;
  }
  return originalSpawn.apply(this, arguments);
};
globalThis.__speechActivationTest = {
  initRequests() { return control.inits; },
  releaseInit() {
    for (const child of control.children) {
      const ids = child.pendingInits.splice(0);
      for (const id of ids) send(child, { t: "ready", id, loadMs: 1, device: "cpu", modelBytes: 1 });
    }
  },
};
require(${JSON.stringify(mainPath)});
`;

type Harness = {
  app: ElectronApplication;
  settings: Page;
  companion: Page;
  directory: string;
};

async function launch(directory?: string): Promise<Harness> {
  mkdirSync(".test-artifacts", { recursive: true });
  const dataDirectory = directory ?? mkdtempSync(resolve(".test-artifacts/speech-activation-"));
  // Pre-existing agreement so the universal target is ready for settings hands-free preflight.
  writeFileSync(join(dataDirectory, "computer.json"), JSON.stringify({
    version: 2,
    agreementVersion: 1,
    options: { allowed: true, images: false, browserAllowed: false, route: "cloud", model: "gemini-3.1-flash-lite" },
    uncertain: false,
    deniedApps: [],
    deniedOrigins: [],
  }));
  seedCompletedOnboarding(dataDirectory);
  const bootstrap = join(dataDirectory, "bootstrap.cjs");
  writeFileSync(bootstrap, bootstrapSource(resolve("dist/main.cjs")));
  const env = Object.fromEntries(Object.entries(process.env).filter((pair): pair is [string, string] =>
    pair[1] !== undefined && pair[0] !== "ELECTRON_RUN_AS_NODE"));
  const app = await _electron.launch({ args: [bootstrap, "--latham-test"], env: { ...env, LATHAM_TEST_DATA_DIR: dataDirectory } });
  await expect.poll(() => app.context().pages().some(page => page.url() === "latham://companion/index.html")).toBe(true);
  await expect.poll(() => app.context().pages().some(page => page.url() === "latham://app/index.html")).toBe(true);
  const settings = app.context().pages().find(page => page.url() === "latham://app/index.html")!;
  const companion = app.context().pages().find(page => page.url() === "latham://companion/index.html")!;
  await expect.poll(() => settings.evaluate(async () => (await window.setup.state()).settings.speechProvider)).toBe("cohere_nano");
  return { app, settings, companion, directory: dataDirectory };
}

async function initRequests(app: ElectronApplication): Promise<number> {
  return app.evaluate(() => {
    const control = Reflect.get(globalThis, "__speechActivationTest") as { initRequests(): number } | undefined;
    return control?.initRequests() ?? -1;
  });
}

async function releaseInit(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const control = Reflect.get(globalThis, "__speechActivationTest") as { releaseInit(): void } | undefined;
    control?.releaseInit();
  });
}

async function saveSpeechProvider(settings: Page, speechProvider: "cohere_nano" | "gemini_live"): Promise<void> {
  await settings.evaluate(async provider => {
    const state = await window.setup.state();
    await window.setup.save({ ...state.settings, speechProvider: provider, speechLanguage: "en" });
  }, speechProvider);
}

for (const channel of ["cancelTurn", "clearTranscript"] as const) test(`Settings ${channel} invalidates a pending hands-free preflight`, async () => {
  const h = await launch();
  try {
    const before = await initRequests(h.app);
    const pending = h.settings.evaluate(() => window.setup.startHandsfree({ target: "computer", wake: false }));
    await expect.poll(() => initRequests(h.app)).toBeGreaterThan(before);
    // Preflight is pending: no microphone ownership or hands-free session exists yet.
    expect((await h.settings.evaluate(() => window.setup.state())).handsfree.phase).toBe("off");
    await h.settings.evaluate(method => window.setup[method](), channel);
    await releaseInit(h.app);
    await expect(pending).resolves.toBeUndefined();
    const state = await h.settings.evaluate(() => window.setup.state());
    expect(state.handsfree).toMatchObject({ phase: "off", id: null });
    expect(state.voice).toBe("idle");
  } finally {
    await h.app.close();
  }
});

test("Settings save invalidates pending hands-free preflight including away-and-back provider switch", async () => {
  const h = await launch();
  try {
    const before = await initRequests(h.app);
    const pending = h.settings.evaluate(() => window.setup.startHandsfree({ target: "computer", wake: false }));
    await expect.poll(() => initRequests(h.app)).toBeGreaterThan(before);
    // Save away to another provider and back to the original provider while the
    // original preflight is still pending. Provider equality alone would accept
    // the old token; the save path must invalidate its generation.
    await saveSpeechProvider(h.settings, "gemini_live");
    await saveSpeechProvider(h.settings, "cohere_nano");
    await releaseInit(h.app);
    await expect(pending).resolves.toBeUndefined();
    const state = await h.settings.evaluate(() => window.setup.state());
    expect(state.settings.speechProvider).toBe("cohere_nano");
    expect(state.handsfree).toMatchObject({ phase: "off", id: null });
    expect(state.voice).toBe("idle");
  } finally {
    await h.app.close();
  }
});

test("companion target change invalidates a pending companion preflight", async () => {
  const h = await launch();
  try {
    const before = await initRequests(h.app);
    const talk = h.settings.evaluate(() => window.setup.talkFromCompanion());
    await expect.poll(() => initRequests(h.app)).toBeGreaterThan(before);
    expect((await h.settings.evaluate(() => window.setup.state())).handsfree.phase).toBe("off");
    await h.settings.evaluate(() => window.setup.selectCompanionTarget("desktop"));
    await releaseInit(h.app);
    await talk;
    expect((await h.companion.evaluate(() => window.companion.state())).target).toBe("desktop");
    const state = await h.settings.evaluate(() => window.setup.state());
    expect(state.handsfree).toMatchObject({ phase: "off", id: null });
  } finally {
    await h.app.close();
  }
});

test("Settings hold-to-talk takes ownership of a pending companion preflight without concurrent capture", async () => {
  const h = await launch();
  try {
    const before = await initRequests(h.app);
    const talk = h.settings.evaluate(() => window.setup.talkFromCompanion());
    await expect.poll(() => initRequests(h.app)).toBeGreaterThan(before);
    const turn = await h.settings.evaluate(() => window.setup.beginTurn());
    expect(typeof turn).toBe("number");
    await releaseInit(h.app);
    await talk;
    const state = await h.settings.evaluate(() => window.setup.state());
    // Settings owns the microphone; the superseded companion activation never starts capture.
    expect(state.voice).toBe("recording");
    expect(state.handsfree).toMatchObject({ phase: "off", id: null });
    await h.settings.evaluate(() => window.setup.cancelTurn());
  } finally {
    await h.app.close();
  }
});

test("companion talk supersedes a pending Settings preflight with a single microphone owner", async () => {
  const h = await launch();
  try {
    const before = await initRequests(h.app);
    const pending = h.settings.evaluate(() => window.setup.startHandsfree({ target: "computer", wake: false }));
    await expect.poll(() => initRequests(h.app)).toBeGreaterThan(before);
    // Queue companion talk before releasing the pending warm-up. A follow-up
    // state invoke from the same renderer runs after the talk handler reserved
    // its activation token, removing any ordering race with the test harness.
    await h.settings.evaluate(async () => {
      void window.setup.talkFromCompanion();
      await window.setup.state();
    });
    await releaseInit(h.app);
    await expect(pending).resolves.toBeUndefined();
    await expect.poll(async () => (await h.settings.evaluate(() => window.setup.state())).handsfree.phase).not.toBe("off");
    const state = await h.settings.evaluate(() => window.setup.state());
    expect(state.voice).toBe("idle");
    expect(state.handsfree.id).toBeTruthy();
    // Companion owns the single active session; settings never created a second one.
    await expect.poll(async () => (await h.companion.evaluate(() => window.companion.state())).sessionId).toBe(state.handsfree.id ?? "");
    // A settings start request while the companion owns the microphone is rejected
    // without replacing or adding a second microphone owner.
    const rejected = await h.settings.evaluate(async () => {
      try { await window.setup.startHandsfree({ target: "computer", wake: false }); return false; }
      catch { return true; }
    });
    expect(rejected).toBe(true);
    const afterRejected = await h.settings.evaluate(() => window.setup.state());
    expect(afterRejected.handsfree.id).toBe(state.handsfree.id);
    expect(afterRejected.voice).toBe("idle");
    await h.settings.evaluate(() => window.latham.stop());
  } finally {
    await h.app.close();
  }
});
