// WP 11.5 F1: startup readiness boundary and ModelManager.initialize()
// availability reaching SetupState. Uses the real ModelManager against an
// isolated fixture (missing/verified/corrupt/unavailable storage) and the
// same StartupGate/setupModelStatus helpers boot() uses.

import { afterEach, describe, expect, test } from "vitest";
import { StartupGate, setupModelStatus } from "../../apps/desktop/src/main/startup-gate";
import { ModelManager } from "../../apps/desktop/src/main/model-manager";
import {
  buildFixture,
  cleanupModelFixtures,
  managerFor,
  responseFor,
  type Fixture
} from "../fixtures/model-fixture";
import { MANAGED_MODEL_COMPONENT_ID, type ModelStatus } from "../../packages/contracts/src/models";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

afterEach(async () => {
  await cleanupModelFixtures();
});

// Mirrors boot(): every controller referenced by setupState() is constructed
// before the gate is marked ready; setupSend drops callbacks until then.
function createBootHarness() {
  const gate = new StartupGate();
  const constructed = { voice: true, computer: true, browser: false };
  let controllersConstructed = false;
  let modelManager: ModelManager | null = null;
  let initialModelStatus: ModelStatus | null = null;
  let statusReads = 0;
  let readerCallsBeforeReady = 0;
  const sent: Array<{ model: ModelStatus; voice: string }> = [];

  const setupState = () => {
    if (!gate.ready) throw new Error("controllers_not_ready");
    if (!controllersConstructed) throw new Error("uninitialized_controller");
    if (!constructed.voice || !constructed.computer) throw new Error("uninitialized_controller");
    statusReads += 1;
    return {
      model: setupModelStatus(modelManager, initialModelStatus),
      voice: "idle"
    };
  };
  const setupSend = () => {
    const state = gate.whenReady(setupState);
    if (!state) {
      readerCallsBeforeReady += 1;
      return;
    }
    sent.push(state);
  };
  return {
    gate,
    setupSend,
    attachManager(manager: ModelManager) {
      modelManager = manager;
    },
    setInitial(status: ModelStatus | null) {
      initialModelStatus = status;
    },
    constructControllers() {
      // Simulates all controllers being created in boot() before readiness.
      controllersConstructed = true;
    },
    sent,
    statusReads: () => statusReads,
    readerCallsBeforeReady: () => readerCallsBeforeReady
  };
}

function bootManager(fixture: Fixture, harness: ReturnType<typeof createBootHarness>, overrides: Record<string, unknown> = {}) {
  const manager = new ModelManager({
    packaged: true,
    platform: "win32",
    arch: "x64",
    resourcesRoot: fixture.resources,
    storageRoot: fixture.storage,
    manifest: fixture.manifest,
    fetchImpl: async () => { throw new Error("unexpected_network"); },
    freeSpace: async () => 10 * 1024 * 1024,
    retryBaseDelayMs: 0,
    hooks: {
      beforeMutation: async () => {},
      afterMutation: () => {},
      onStatusChange: () => { harness.setupSend(); }
    },
    ...overrides
  });
  harness.attachManager(manager);
  return manager;
}

describe("WP 11.5 F1 startup readiness", () => {
  test("callbacks before readiness cannot touch controllers and are dropped safely", () => {
    const harness = createBootHarness();
    expect(harness.gate.ready).toBe(false);
    expect(() => harness.setupSend()).not.toThrow();
    expect(harness.sent).toEqual([]);
    expect(harness.statusReads()).toBe(0);
    expect(harness.readerCallsBeforeReady()).toBe(1);
    expect(() => harness.gate.whenReady(() => { throw new Error("must_not_run"); })).not.toThrow();

    harness.constructControllers();
    harness.gate.markReady();
    expect(harness.gate.ready).toBe(true);
    harness.setupSend();
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]!.model).toMatchObject({ state: "missing" });
  });

  test("missing model: initialize callback is safe and final availability reaches SetupState", async () => {
    const fixture = await buildFixture();
    const harness = createBootHarness();
    harness.constructControllers();
    let callbackErrors = 0;
    const manager = new ModelManager({
      packaged: true,
      platform: "win32",
      arch: "x64",
      resourcesRoot: fixture.resources,
      storageRoot: fixture.storage,
      manifest: fixture.manifest,
      fetchImpl: async () => { throw new Error("unexpected_network"); },
      freeSpace: async () => 10 * 1024 * 1024,
      retryBaseDelayMs: 0,
      hooks: {
        beforeMutation: async () => {},
        afterMutation: () => {},
        onStatusChange: () => {
          try { harness.setupSend(); } catch { callbackErrors += 1; }
        }
      }
    });
    harness.attachManager(manager);
    // boot(): controllers exist, gate is ready, then initialize() runs and
    // status callbacks may fire synchronously.
    harness.gate.markReady();
    const initial = await manager.initialize();
    harness.setInitial(initial);
    harness.setupSend();
    expect(callbackErrors).toBe(0);
    expect(initial).toMatchObject({ id: MANAGED_MODEL_COMPONENT_ID, state: "missing", expectedBytes: fixture.modelBytes.byteLength });
    expect(harness.sent.at(-1)!.model).toMatchObject({ state: "missing" });
    expect(harness.statusReads()).toBeGreaterThan(0);
  });

  test("verified model: installed status is reported through SetupState after initialize", async () => {
    const fixture = await buildFixture();
    const installer = managerFor(fixture, {
      fetchImpl: async () => responseFor(fixture.modelBytes, {
        status: 200,
        headers: { "content-length": String(fixture.modelBytes.byteLength), "content-encoding": "identity" }
      })
    }).manager;
    await installer.install(MANAGED_MODEL_COMPONENT_ID);

    const harness = createBootHarness();
    harness.constructControllers();
    const manager = bootManager(fixture, harness);
    harness.gate.markReady();
    const initial = await manager.initialize();
    harness.setInitial(initial);
    harness.setupSend();
    expect(initial).toMatchObject({ state: "installed", source: "downloaded" });
    expect(harness.sent.at(-1)!.model).toMatchObject({ state: "installed", source: "downloaded" });
    expect(harness.sent.some(item => item.model.state === "installed")).toBe(true);
  });

  test("corrupt model: corrupt status is reported through SetupState after initialize", async () => {
    const fixture = await buildFixture();
    const installer = managerFor(fixture, {
      fetchImpl: async () => responseFor(fixture.modelBytes, {
        status: 200,
        headers: { "content-length": String(fixture.modelBytes.byteLength), "content-encoding": "identity" }
      })
    }).manager;
    await installer.install(MANAGED_MODEL_COMPONENT_ID);
    const installed = join(fixture.storage, "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf");
    await writeFile(installed, Buffer.alloc(fixture.modelBytes.byteLength, 0));

    const harness = createBootHarness();
    harness.constructControllers();
    const manager = bootManager(fixture, harness);
    harness.gate.markReady();
    const initial = await manager.initialize();
    harness.setInitial(initial);
    harness.setupSend();
    expect(initial).toMatchObject({ state: "corrupt", error: "model_corrupt" });
    expect(harness.sent.at(-1)!.model).toMatchObject({ state: "corrupt", error: "model_corrupt" });
    expect(harness.sent.some(item => item.model.state === "corrupt")).toBe(true);
  });

  test("unavailable storage: failed status is reported through SetupState and callbacks stay safe", async () => {
    const fixture = await buildFixture();
    const harness = createBootHarness();
    harness.constructControllers();
    const manager = bootManager(fixture, harness, {
      storageRoot: undefined,
      env: { APPDATA: "C:\\Roaming" },
      resourcesRoot: fixture.resources
    });
    harness.gate.markReady();
    const initial = await manager.initialize();
    harness.setInitial(initial);
    harness.setupSend();
    expect(initial).toMatchObject({ state: "failed", error: "model_storage_unavailable" });
    expect(harness.sent.at(-1)!.model).toMatchObject({ state: "failed", error: "model_storage_unavailable" });
  });
});
