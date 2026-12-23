// WP 11.5 F2/F3 deterministic concurrency and mutation-boundary tests.
//
// Every interleaving is driven by explicit deferred promises (no sleeps):
// model-path resolution, manager creation, model warm-up, worker disposal,
// exit confirmation and active inference are paused exactly where needed.
// ModelManager is the production implementation with isolated fixture
// storage; the worker manager is a controllable implementation of the same
// SpeechWorkerManager contract used by LocalSpeechWorker.

import { afterEach, describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LocalSpeechWorker, releaseSpeechWorkerForMutation, type SpeechWorkerManager } from "../../apps/desktop/src/main/local-speech-worker";
import { ModelManager, ModelManagerError } from "../../apps/desktop/src/main/model-manager";
import {
  buildFixture,
  cleanupModelFixtures,
  managerFor,
  responseFor,
  type Fixture
} from "../fixtures/model-fixture";
import { MANAGED_MODEL_COMPONENT_ID } from "../../packages/contracts/src/models";

afterEach(async () => {
  await cleanupModelFixtures();
});

type ExitResult = { exited: boolean; ms: number | null };
type Deferred<T = void> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class ControlledManager implements SpeechWorkerManager {
  state = "stopped";
  pid: number | null = 4321;
  loads = 0;
  lastError: string | null = null;
  loadedPath: string | null = null;
  warmCalls = 0;
  warmPaths: Array<string | undefined> = [];
  cancelReasons: string[] = [];
  unloadOptions: Array<{ terminate?: boolean }> = [];
  disposeCalls = 0;
  transcribeCalls = 0;
  killCalls = 0;
  exitCalls = 0;
  warmStarted = deferred();
  transcribeStarted = deferred();
  disposeStarted = deferred();
  warmGate: Deferred | null = null;
  transcribeGate: Deferred | null = null;
  disposeGate: Deferred | null = null;
  exitGate: Deferred | null = null;
  cancelError: Error | null = null;
  disposeError: Error | null = null;
  exitOverride: ExitResult | null = null;
  exitError: Error | null = null;
  ignoreInvalidation = false;
  waitForExit = async (): Promise<ExitResult> => {
    this.exitCalls += 1;
    if (this.exitGate) await this.exitGate.promise;
    if (this.exitError) throw this.exitError;
    if (this.exitOverride) return this.exitOverride;
    return this.#lastExit ?? { exited: this.pid === null, ms: null };
  };
  #lastExit: ExitResult | null = null;
  #warmToken = 0;
  #warmGeneration = 0;
  #pendingTranscribeReject: ((error: Error) => void) | null = null;

  #invalidateWarm(): void {
    this.#warmToken += 1;
    this.#warmGeneration += 1;
  }

  #rejectTranscribe(error: Error): void {
    const reject = this.#pendingTranscribeReject;
    this.#pendingTranscribeReject = null;
    reject?.(error);
  }

  async warm(overrides?: { modelPath?: string; modulePath?: string }) {
    this.warmCalls += 1;
    this.warmPaths.push(overrides?.modelPath);
    this.warmStarted.resolve();
    const token = ++this.#warmToken;
    const generation = this.#warmGeneration;
    if (this.warmGate) await this.warmGate.promise;
    if (!this.ignoreInvalidation && (token !== this.#warmToken || generation !== this.#warmGeneration)) {
      throw new Error("cancelled");
    }
    if (this.pid === null) this.pid = 4321;
    this.#lastExit = null;
    this.loadedPath = overrides?.modelPath ?? "<default>";
    this.state = "warm";
    this.loads += 1;
    return { loadMs: 1, reused: false };
  }

  async transcribe() {
    this.transcribeCalls += 1;
    this.transcribeStarted.resolve();
    if (this.state === "dead") throw new Error("worker_crashed");
    this.state = "inferring";
    try {
      if (this.transcribeGate) {
        await new Promise<void>((resolve, reject) => {
          this.#pendingTranscribeReject = reject;
          void this.transcribeGate!.promise.then(resolve, reject);
        });
      }
      return { text: "controlled transcript", elapsedMs: 1 };
    } finally {
      if (this.state === "inferring") this.state = this.pid !== null ? "warm" : "stopped";
    }
  }

  async cancel(reason = "cancelled") {
    this.cancelReasons.push(reason);
    if (this.cancelError) throw this.cancelError;
    this.#invalidateWarm();
    this.#rejectTranscribe(new Error("cancelled"));
    return { rejected: 1, killed: false };
  }

  async unload(options: { terminate?: boolean } = {}) {
    this.unloadOptions.push(options);
    if (options.terminate) {
      this.#invalidateWarm();
      this.#rejectTranscribe(new Error("worker_stopped"));
      const hadProcess = this.pid !== null;
      this.pid = null;
      this.#lastExit = { exited: true, ms: hadProcess ? 1 : null };
      this.loadedPath = null;
      this.state = "stopped";
      return { terminated: hadProcess };
    }
    this.loadedPath = null;
    this.state = "stopped";
    return { terminated: false };
  }

  async stats() {
    return { loaded: this.state === "warm" || this.state === "inferring" };
  }

  kill() {
    this.killCalls += 1;
    this.#invalidateWarm();
    this.#rejectTranscribe(new Error("worker_killed"));
    this.pid = null;
    this.state = "dead";
  }

  async dispose() {
    this.disposeCalls += 1;
    this.disposeStarted.resolve();
    if (this.disposeGate) await this.disposeGate.promise;
    await this.unload({ terminate: true });
    if (this.disposeError) throw this.disposeError;
  }
}

function controlledFactory(setup?: (manager: ControlledManager) => void, gate?: Deferred) {
  const managers: ControlledManager[] = [];
  let calls = 0;
  const created = deferred<ControlledManager>();
  const factory = async () => {
    calls += 1;
    const manager = new ControlledManager();
    managers.push(manager);
    created.resolve(manager);
    setup?.(manager);
    if (gate) await gate.promise;
    return manager;
  };
  return { factory, managers, calls: () => calls, created };
}

// Bounded macrotask yield: waits for a condition while letting libuv I/O and
// timers run, so a missed condition fails the test instead of hanging it.
async function until(check: () => boolean, label = "condition", detail?: () => unknown): Promise<void> {
  for (let attempt = 0; attempt < 5000; attempt += 1) {
    if (check()) return;
    await new Promise<void>(resolveNext => setTimeout(resolveNext, 1));
  }
  throw new Error(`timed out waiting for ${label}${detail ? `: ${String(detail())}` : ""}`);
}

function tracked<T>(promise: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown; promise: Promise<T> } = { settled: false, promise };
  promise.then(
    value => { state.settled = true; state.value = value; },
    error => { state.settled = true; state.error = error; }
  );
  return state;
}

async function installedFixture(): Promise<Fixture> {
  const fixture = await buildFixture();
  const installer = managerFor(fixture, {
    fetchImpl: async () => responseFor(fixture.modelBytes, {
      status: 200,
      headers: { "content-length": String(fixture.modelBytes.byteLength), "content-encoding": "identity" }
    })
  }).manager;
  await installer.install(MANAGED_MODEL_COMPONENT_ID);
  return fixture;
}

function installPath(fixture: Fixture): string {
  return join(fixture.storage, "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf");
}

function mutationHookRelease(worker: Pick<LocalSpeechWorker, "cancel" | "unload" | "waitForExit" | "loaded">, extra?: () => Promise<void>) {
  return async () => {
    try {
      await releaseSpeechWorkerForMutation(worker);
    } catch {
      throw new ModelManagerError("model_worker_unconfirmed");
    }
    if (extra) await extra();
  };
}

const pcm = () => new Uint8Array(new Int16Array(3200).fill(1000).buffer);

describe("WP 11.5 F2 stale initialization fencing", () => {
  test("pending model-path resolution cannot spawn a worker after removal", async () => {
    const fixture = await installedFixture();
    const pathGate = deferred();
    let resolverStarted = false;
    let oldPath = "";
    let manager!: ModelManager;
    const { factory, calls, managers } = controlledFactory();
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: async () => {
        const paths = await manager.resolveSpeechPaths();
        oldPath = paths.modelPath;
        resolverStarted = true;
        await pathGate.promise;
        return paths;
      }
    }, factory);
    manager = managerFor(fixture, {
      hooks: {
        beforeMutation: mutationHookRelease(wrapper),
        afterMutation: () => {}
      }
    }).manager;

    const warming = wrapper.warm();
    await until(() => resolverStarted, "path resolution start");
    expect(oldPath).toBe(installPath(fixture));

    const removed = await manager.remove(MANAGED_MODEL_COMPONENT_ID);
    expect(removed).toMatchObject({ state: "missing" });
    expect(existsSync(oldPath)).toBe(false);
    // Mutation did not wait for path resolution because no manager/process
    // existed; the stale activation is fenced by the lifecycle generation.
    pathGate.resolve();
    await expect(warming).rejects.toThrow("cancelled");
    expect(calls()).toBe(0);
    expect(managers).toHaveLength(0);
    expect(wrapper.state).toBe("stopped");
    expect(wrapper.loaded).toBe(false);
  });

  test("pending manager initialization cannot escape removal and removal waits for confirmed disposal", async () => {
    const fixture = await installedFixture();
    const initGate = deferred();
    const disposeGate = deferred();
    const { factory, calls, managers } = controlledFactory(manager => {
      manager.disposeGate = disposeGate;
    }, initGate);
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: () => manager.resolveSpeechPaths()
    }, factory);
    manager = managerFor(fixture, {
      hooks: {
        beforeMutation: mutationHookRelease(wrapper),
        afterMutation: () => {}
      }
    }).manager;

    const warming = tracked(wrapper.warm());
    await until(() => calls() > 0, "manager factory start");
    expect(managers).toHaveLength(1);
    expect(managers[0]!.warmCalls).toBe(0);

    const removal = tracked(manager.remove(MANAGED_MODEL_COMPONENT_ID));
    await until(() => warming.settled, "pending warm rejection");
    // Warming rejects promptly at the mutation cancellation boundary.
    expect(String(warming.error)).toContain("cancelled");
    // Removal must not proceed while the pending factory could still spawn.
    expect(removal.settled).toBe(false);

    initGate.resolve();
    // The stale manager is disposed, but removal still waits for confirmed
    // exit (disposeGate holds the exit confirmation pending).
    await until(() => managers[0]!.disposeCalls > 0, "stale manager disposal");
    expect(managers[0]!.warmCalls).toBe(0);
    expect(removal.settled).toBe(false);

    disposeGate.resolve();
    const result = await removal.promise;
    expect(result).toMatchObject({ state: "missing" });
    expect(managers[0]!.unloadOptions).toEqual([{ terminate: true }]);
    expect(existsSync(installPath(fixture))).toBe(false);
    expect(wrapper.loaded).toBe(false);
    expect(wrapper.pid).toBeNull();
  });

  test("pending warm-up cannot complete or load a removed model during repair", async () => {
    const fixture = await installedFixture();
    const warmGate = deferred();
    const { factory, managers } = controlledFactory(manager => { manager.warmGate = warmGate; });
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: () => manager.resolveSpeechPaths()
    }, factory);
    const repairs: FetchLikeCalls = { calls: 0 };
    manager = managerFor(fixture, {
      fetchImpl: async () => {
        repairs.calls += 1;
        return responseFor(fixture.modelBytes, {
          status: 200,
          headers: { "content-length": String(fixture.modelBytes.byteLength), "content-encoding": "identity" }
        });
      },
      hooks: {
        beforeMutation: mutationHookRelease(wrapper),
        afterMutation: () => {}
      }
    }).manager;

    const warming = tracked(wrapper.warm());
    await until(() => managers.length > 0 && managers[0]!.warmCalls > 0, "warm start", () => `${String(warming.error)} managers=${managers.length}`);
    expect(managers[0]!.warmCalls).toBe(1);

    // The model becomes corrupt while a load into the previously verified
    // path is still pending; repair must fence that pending load.
    await writeFile(installPath(fixture), Buffer.alloc(fixture.modelBytes.byteLength, 0));
    const repaired = await manager.repair(MANAGED_MODEL_COMPONENT_ID);
    expect(repaired).toMatchObject({ state: "installed" });
    expect(repairs.calls).toBe(1);
    warmGate.resolve();
    await until(() => warming.settled, "stale warm rejection");
    expect(String(warming.error)).toContain("cancelled");
    expect(managers[0]!.unloadOptions.at(0)).toEqual({ terminate: true });
    expect(managers[0]!.loadedPath).toBeNull();
    expect(wrapper.state).toBe("stopped");
    expect(wrapper.loaded).toBe(false);
  });

  test("stale warm completion cannot publish a loaded model after mutation", async () => {
    const fixture = await installedFixture();
    const warmGate = deferred();
    const { factory, managers } = controlledFactory(manager => {
      manager.warmGate = warmGate;
      manager.ignoreInvalidation = true;
    });
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: () => manager.resolveSpeechPaths()
    }, factory);
    manager = managerFor(fixture, {
      hooks: { beforeMutation: mutationHookRelease(wrapper), afterMutation: () => {} }
    }).manager;

    const warming = tracked(wrapper.warm());
    await until(() => managers.length > 0 && managers[0]!.warmCalls > 0, "warm start", () => `${String(warming.error)} managers=${managers.length}`);
    expect(wrapper.loaded).toBe(false);
    expect(await manager.remove(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "missing" });
    // The slow manager reports success after the model was removed. The
    // wrapper must still reject the stale activation and tear the load down.
    warmGate.resolve();
    await until(() => warming.settled, "stale warm settlement");
    expect(String(warming.error)).toContain("cancelled");
    expect(wrapper.loaded).toBe(false);
    expect(wrapper.state).toBe("stopped");
    expect(managers[0]!.loadedPath).toBeNull();
    expect(managers[0]!.unloadOptions.every(option => option.terminate === true)).toBe(true);
  });

  test("active inference is cancelled and terminated before removal", async () => {
    const fixture = await installedFixture();
    const transcribeGate = deferred();
    const { factory, managers } = controlledFactory(manager => { manager.transcribeGate = transcribeGate; });
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: () => manager.resolveSpeechPaths()
    }, factory);
    manager = managerFor(fixture, {
      hooks: { beforeMutation: mutationHookRelease(wrapper), afterMutation: () => {} }
    }).manager;

    await wrapper.warm();
    expect(wrapper.loaded).toBe(true);
    const inference = tracked(wrapper.transcribe(pcm()));
    await until(() => managers[0]!.transcribeCalls > 0, "inference start");
    expect(managers[0]!.state).toBe("inferring");

    const removed = await manager.remove(MANAGED_MODEL_COMPONENT_ID);
    expect(removed).toMatchObject({ state: "missing" });
    expect(inference.settled).toBe(true);
    expect(String(inference.error)).toContain("cancelled");
    expect(managers[0]!.cancelReasons).toContain("model_mutation");
    expect(managers[0]!.unloadOptions).toEqual([{ terminate: true }]);
    expect(managers[0]!.pid).toBeNull();
    expect(wrapper.loaded).toBe(false);
    expect(existsSync(installPath(fixture))).toBe(false);
    void transcribeGate;
  });

  test("activation during removal and repair is rejected as model_busy without spawning", async () => {
    for (const kind of ["remove", "repair"] as const) {
      const fixture = await installedFixture();
      if (kind === "repair") {
        await writeFile(installPath(fixture), Buffer.alloc(fixture.modelBytes.byteLength, 0));
      }
      const mutationGate = deferred();
      const mutationStarted = deferred();
      const { factory, calls } = controlledFactory();
      let manager!: ModelManager;
      const wrapper = new LocalSpeechWorker({
        resolveSessionPaths: () => manager.resolveSpeechPaths()
      }, factory);
      manager = managerFor(fixture, {
        fetchImpl: async () => responseFor(fixture.modelBytes, {
          status: 200,
          headers: { "content-length": String(fixture.modelBytes.byteLength), "content-encoding": "identity" }
        }),
        hooks: {
          beforeMutation: mutationHookRelease(wrapper, async () => {
            mutationStarted.resolve();
            await mutationGate.promise;
          }),
          afterMutation: () => {}
        }
      }).manager;

      const mutation = tracked(kind === "remove"
        ? manager.remove(MANAGED_MODEL_COMPONENT_ID)
        : manager.repair(MANAGED_MODEL_COMPONENT_ID));
      await mutationStarted.promise;
      await expect(wrapper.warm()).rejects.toMatchObject({ code: "model_busy" });
      expect(calls()).toBe(0);
      mutationGate.resolve();
      const result = await mutation.promise;
      expect(result).toMatchObject({ state: kind === "remove" ? "missing" : "installed" });
      expect(calls()).toBe(0);
    }
  });

  test("remove and reinstall while an older activation is pending never loads the old path", async () => {
    const fixture = await installedFixture();
    const oldPathsResolved = deferred();
    const pathGate = deferred();
    let invocations = 0;
    let resolvedOldPath = "";
    const { factory, calls, managers } = controlledFactory();
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: async () => {
        invocations += 1;
        if (invocations === 1) {
          const paths = await manager.resolveSpeechPaths();
          resolvedOldPath = paths.modelPath;
          oldPathsResolved.resolve();
          await pathGate.promise;
          return paths;
        }
        return await manager.resolveSpeechPaths();
      }
    }, factory);
    let fetchCalls = 0;
    manager = managerFor(fixture, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return responseFor(fixture.modelBytes, {
          status: 200,
          headers: { "content-length": String(fixture.modelBytes.byteLength), "content-encoding": "identity" }
        });
      },
      hooks: { beforeMutation: mutationHookRelease(wrapper), afterMutation: () => {} }
    }).manager;

    const oldActivation = tracked(wrapper.warm());
    await oldPathsResolved.promise;
    expect(resolvedOldPath).toBe(installPath(fixture));
    expect(await manager.remove(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "missing" });
    expect(await manager.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    expect(fetchCalls).toBe(1);
    expect(calls()).toBe(0);

    pathGate.resolve();
    await until(() => oldActivation.settled, "stale activation settlement");
    expect(String(oldActivation.error)).toContain("cancelled");
    expect(calls()).toBe(0);

    // A fresh activation after reinstall resolves the new verified path and
    // loads the reinstalled model without restarting the app.
    const warmed = await wrapper.warm();
    expect(warmed.reused).toBe(false);
    expect(calls()).toBe(1);
    expect(managers[0]!.warmPaths).toEqual([installPath(fixture)]);
    expect(wrapper.loaded).toBe(true);
    await expect(wrapper.transcribe(pcm())).resolves.toMatchObject({ text: "controlled transcript" });
  });

  test("failed mutation leaves speech usable without restart", async () => {
    const fixture = await installedFixture();
    let failHook = true;
    const { factory, calls, managers } = controlledFactory();
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: () => manager.resolveSpeechPaths()
    }, factory);
    manager = managerFor(fixture, {
      hooks: {
        beforeMutation: async () => {
          try { await releaseSpeechWorkerForMutation(wrapper); }
          catch { throw new ModelManagerError("model_worker_unconfirmed"); }
          if (failHook) throw new ModelManagerError("model_operation_failed");
        },
        afterMutation: () => {}
      }
    }).manager;

    await wrapper.warm();
    expect(wrapper.loaded).toBe(true);
    await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_operation_failed" });
    expect(existsSync(installPath(fixture))).toBe(true);
    expect(wrapper.loaded).toBe(false);
    expect(wrapper.state).toBe("stopped");
    expect(managers[0]!.unloadOptions.at(0)).toEqual({ terminate: true });

    failHook = false;
    const warmed = await wrapper.warm();
    expect(warmed.reused).toBe(false);
    expect(calls()).toBe(1);
    expect(managers[0]!.warmCalls).toBe(2);
    expect(wrapper.loaded).toBe(true);
    await expect(wrapper.transcribe(pcm())).resolves.toMatchObject({ text: "controlled transcript" });
  });
});

type FetchLikeCalls = { calls: number };

describe("WP 11.5 F3 confirmed exit before mutation", () => {
  test("unconfirmed exit, missing waitForExit and cancellation rejection block filesystem mutation", async () => {
    const cases = [
      {
        name: "unconfirmed exit",
        worker: () => ({
          loaded: false,
          cancel: async () => ({ rejected: 0, killed: false }),
          unload: async () => ({ terminated: true }),
          waitForExit: async () => ({ exited: false, ms: null })
        })
      },
      {
        name: "missing waitForExit",
        worker: () => ({
          loaded: false,
          cancel: async () => ({ rejected: 0, killed: false }),
          unload: async () => ({ terminated: false })
        })
      },
      {
        name: "cancellation rejection",
        worker: () => ({
          loaded: false,
          cancel: async () => { throw new Error("cancel_failed"); },
          unload: async () => ({ terminated: false }),
          waitForExit: async () => ({ exited: true, ms: null })
        })
      },
      {
        name: "loaded after unload",
        worker: () => ({
          loaded: true,
          cancel: async () => ({ rejected: 0, killed: false }),
          unload: async () => ({ terminated: false }),
          waitForExit: async () => ({ exited: true, ms: null })
        })
      }
    ];
    for (const entry of cases) {
      const fixture = await installedFixture();
      const { manager } = managerFor(fixture, {
        hooks: { beforeMutation: mutationHookRelease(entry.worker() as never), afterMutation: () => {} }
      });
      await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID), entry.name).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
      expect(existsSync(installPath(fixture)), entry.name).toBe(true);
      expect(await readFile(installPath(fixture)), entry.name).toEqual(fixture.modelBytes);
      expect(await manager.status(), entry.name).toMatchObject({ state: "installed" });
    }
  });

  test("pending manager initialization is terminated, disposed and confirmed before removal", async () => {
    const fixture = await installedFixture();
    const factoryGate = deferred();
    const { factory, calls, managers } = controlledFactory(undefined, factoryGate);
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: () => manager.resolveSpeechPaths()
    }, factory);
    manager = managerFor(fixture, {
      hooks: { beforeMutation: mutationHookRelease(wrapper), afterMutation: () => {} }
    }).manager;

    // A manager has been constructed by the factory but has not been returned
    // yet, so the pending activation could still spawn/warm it.
    const warming = tracked(wrapper.warm());
    await until(() => calls() > 0 && managers.length > 0, "factory construction");
    expect(managers[0]!.warmCalls).toBe(0);

    const removal = tracked(manager.remove(MANAGED_MODEL_COMPONENT_ID));
    await until(() => warming.settled, "pending activation rejection");
    expect(String(warming.error)).toContain("cancelled");
    expect(removal.settled).toBe(false);
    expect(managers[0]!.warmCalls).toBe(0);

    factoryGate.resolve();
    const result = await removal.promise;
    expect(result).toMatchObject({ state: "missing" });
    expect(managers).toHaveLength(1);
    expect(managers[0]!.warmCalls).toBe(0);
    expect(managers[0]!.unloadOptions).toEqual([{ terminate: true }]);
    expect(managers[0]!.pid).toBeNull();
    expect(await wrapper.waitForExit()).toMatchObject({ exited: true });
    expect(wrapper.loaded).toBe(false);
    expect(wrapper.pid).toBeNull();
    expect(existsSync(installPath(fixture))).toBe(false);
  });

  test("pending initialization during terminate-unload is disposed and never adopted", async () => {
    const fixture = await installedFixture();
    const initGate = deferred();
    const disposeGate = deferred();
    const { factory, calls, managers } = controlledFactory(manager => { manager.disposeGate = disposeGate; }, initGate);
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: () => manager.resolveSpeechPaths()
    }, factory);
    manager = managerFor(fixture, { hooks: { beforeMutation: async () => {}, afterMutation: () => {} } }).manager;

    const warming = tracked(wrapper.warm());
    await until(() => calls() > 0 && managers.length > 0, "factory construction");
    const unloading = tracked(wrapper.unload({ terminate: true }));
    await until(() => warming.settled, "pending activation rejection");
    expect(String(warming.error)).toContain("cancelled");
    expect(unloading.settled).toBe(false);

    initGate.resolve();
    await until(() => managers[0]!.disposeCalls > 0, "stale manager disposal");
    expect(managers[0]!.warmCalls).toBe(0);
    expect(unloading.settled).toBe(false);

    disposeGate.resolve();
    await unloading.promise;
    expect(managers[0]!.unloadOptions).toEqual([{ terminate: true }]);
    expect(await wrapper.waitForExit()).toMatchObject({ exited: true });
    expect(wrapper.state).toBe("stopped");
    expect(wrapper.loaded).toBe(false);
    expect(wrapper.pid).toBeNull();
    expect(await manager.status()).toMatchObject({ state: "installed" });
  });

  test("wrapper waitForExit fails closed for missing manager confirmation and unconfirmed exits", async () => {
    const fixture = await installedFixture();
    const { factory, managers } = controlledFactory();
    let manager!: ModelManager;
    const wrapper = new LocalSpeechWorker({
      resolveSessionPaths: () => manager.resolveSpeechPaths()
    }, factory);
    manager = managerFor(fixture, {
      hooks: { beforeMutation: mutationHookRelease(wrapper), afterMutation: () => {} }
    }).manager;

    // A never-started worker has nothing to confirm.
    expect(await wrapper.waitForExit()).toEqual({ exited: true, ms: null });

    await wrapper.warm();
    expect(await wrapper.waitForExit()).toEqual({ exited: false, ms: null });
    managers[0]!.exitOverride = { exited: false, ms: null };
    await expect(releaseSpeechWorkerForMutation(wrapper)).rejects.toThrow("model_worker_unconfirmed");
    Reflect.deleteProperty(managers[0]!, "waitForExit");
    await expect(releaseSpeechWorkerForMutation(wrapper)).rejects.toThrow("model_worker_unconfirmed");
    expect(await wrapper.waitForExit()).toEqual({ exited: false, ms: null });
  });
});

type StaleManagerScenario = {
  fixture: Fixture;
  factoryGate: Deferred;
  calls: () => number;
  managers: ControlledManager[];
  wrapper: LocalSpeechWorker;
  manager: ModelManager;
  warming: ReturnType<typeof tracked>;
  fetchCalls: () => number;
};

// Builds a real installed model fixture plus a wrapper whose pending activation
// is paused inside the manager factory. The factory-created manager has a
// process PID and can be configured to hold, reject, or later confirm exit.
async function staleManagerScenario(): Promise<StaleManagerScenario> {
  const fixture = await installedFixture();
  const factoryGate = deferred();
  const { factory, calls, managers } = controlledFactory(undefined, factoryGate);
  let manager!: ModelManager;
  let fetchCalls = 0;
  const wrapper = new LocalSpeechWorker({
    resolveSessionPaths: () => manager.resolveSpeechPaths()
  }, factory);
  manager = managerFor(fixture, {
    fetchImpl: async () => {
      fetchCalls += 1;
      return responseFor(fixture.modelBytes, {
        status: 200,
        headers: { "content-length": String(fixture.modelBytes.byteLength), "content-encoding": "identity" }
      });
    },
    hooks: {
      beforeMutation: mutationHookRelease(wrapper),
      afterMutation: () => {}
    }
  }).manager;

  const warming = tracked(wrapper.warm());
  await until(() => calls() > 0 && managers.length > 0, "stale manager factory construction");
  return { fixture, factoryGate, calls, managers, wrapper, manager, warming, fetchCalls: () => fetchCalls };
}

describe("WP 11.5 final worker exit confirmation closure", () => {
  test("unresolved stale-worker exit persists across repeated actual remove/repair attempts until positively confirmed", async () => {
    const scenario = await staleManagerScenario();
    const { fixture, manager, wrapper, managers, calls, factoryGate } = scenario;
    const stale = managers[0]!;
    const exitGate = deferred();
    stale.exitGate = exitGate;
    stale.exitOverride = { exited: false, ms: null };

    // First actual ModelManager removal starts; its beforeMutation boundary
    // cancels the pending activation and waits for the stale manager disposal.
    const firstRemove = tracked(manager.remove(MANAGED_MODEL_COMPONENT_ID));
    await until(() => scenario.warming.settled, "pending warm rejection");
    expect(String(scenario.warming.error)).toContain("cancelled");
    expect(firstRemove.settled).toBe(false);
    factoryGate.resolve();
    await until(() => stale.exitCalls > 0, "stale exit confirmation probe");
    expect(firstRemove.settled).toBe(false);
    expect(existsSync(installPath(fixture))).toBe(true);

    // Deferred confirmation resolves false: removal fails closed.
    exitGate.resolve();
    await expect(firstRemove.promise).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(existsSync(installPath(fixture))).toBe(true);
    expect(await readFile(installPath(fixture))).toEqual(fixture.modelBytes);
    expect(await manager.status()).toMatchObject({ state: "installed" });
    const exitCallsAfterFirst = stale.exitCalls;

    // Repeated removal retry must re-check the retained stale manager and fail
    // again while exit remains unconfirmed; model must remain unchanged.
    await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(stale.exitCalls).toBeGreaterThan(exitCallsAfterFirst);
    expect(existsSync(installPath(fixture))).toBe(true);
    expect(await readFile(installPath(fixture))).toEqual(fixture.modelBytes);
    expect(await manager.status()).toMatchObject({ state: "installed" });

    // Repair of a corrupt model is also blocked while the old exit remains
    // unconfirmed: no download starts and the bytes remain untouched.
    await writeFile(installPath(fixture), Buffer.alloc(fixture.modelBytes.byteLength, 0));
    const corrupt = await readFile(installPath(fixture));
    await expect(manager.repair(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(await readFile(installPath(fixture))).toEqual(corrupt);
    expect(scenario.fetchCalls()).toBe(0);

    // Only a positive exit confirmation clears the retained record and
    // unblocks repair; repair downloads the verified fixture bytes.
    stale.exitOverride = { exited: true, ms: 7 };
    expect(await manager.repair(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed", source: "downloaded" });
    expect(scenario.fetchCalls()).toBe(1);
    expect(await readFile(installPath(fixture))).toEqual(fixture.modelBytes);
    expect(await wrapper.waitForExit()).toMatchObject({ exited: true });

    // Removal now succeeds and the cleared record stays cleared.
    expect(await manager.remove(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "missing" });
    expect(existsSync(installPath(fixture))).toBe(false);
    expect(await wrapper.waitForExit()).toMatchObject({ exited: true });

    // Normal reinstall and fresh transcription work without restarting.
    expect(await manager.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    expect(scenario.fetchCalls()).toBe(2);
    expect(await wrapper.warm()).toMatchObject({ reused: false });
    expect(calls()).toBe(2);
    expect(managers).toHaveLength(2);
    expect(wrapper.loaded).toBe(true);
    await expect(wrapper.transcribe(pcm())).resolves.toMatchObject({ text: "controlled transcript" });
  });

  test("rejected stale-worker exit confirmation is retained across retries until positive", async () => {
    const scenario = await staleManagerScenario();
    const { fixture, manager, wrapper, managers, factoryGate } = scenario;
    const stale = managers[0]!;
    const exitGate = deferred();
    stale.exitGate = exitGate;

    const firstRemove = tracked(manager.remove(MANAGED_MODEL_COMPONENT_ID));
    await until(() => scenario.warming.settled, "pending warm rejection");
    factoryGate.resolve();
    await until(() => stale.exitCalls > 0, "stale exit probe start");
    expect(firstRemove.settled).toBe(false);
    exitGate.reject(new Error("exit_probe_rejected"));
    await expect(firstRemove.promise).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(existsSync(installPath(fixture))).toBe(true);

    // Direct wrapper probe and another mutation retry still observe rejection.
    expect(await wrapper.waitForExit()).toEqual({ exited: false, ms: null });
    await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(existsSync(installPath(fixture))).toBe(true);
    expect(await readFile(installPath(fixture))).toEqual(fixture.modelBytes);
    expect(stale.exitCalls).toBeGreaterThanOrEqual(3);

    stale.exitGate = null;
    stale.exitOverride = { exited: true, ms: 4 };
    expect(await manager.remove(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "missing" });
    expect(existsSync(installPath(fixture))).toBe(false);
    expect(await wrapper.waitForExit()).toMatchObject({ exited: true });
  });

  test("missing stale-worker waitForExit capability cannot be bypassed by retry", async () => {
    const scenario = await staleManagerScenario();
    const { fixture, manager, wrapper, managers, factoryGate } = scenario;
    const stale = managers[0]!;
    Reflect.deleteProperty(stale, "waitForExit");
    expect(typeof stale.waitForExit).toBe("undefined");

    const firstRemove = tracked(manager.remove(MANAGED_MODEL_COMPONENT_ID));
    await until(() => scenario.warming.settled, "pending warm rejection");
    factoryGate.resolve();
    await expect(firstRemove.promise).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(existsSync(installPath(fixture))).toBe(true);
    expect(await wrapper.waitForExit()).toEqual({ exited: false, ms: null });

    await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(existsSync(installPath(fixture))).toBe(true);
    expect(await readFile(installPath(fixture))).toEqual(fixture.modelBytes);
    expect(await manager.status()).toMatchObject({ state: "installed" });
  });

  test("a newer manager's confirmed exit cannot conceal an older unresolved stale-worker exit", async () => {
    const scenario = await staleManagerScenario();
    const { fixture, manager, wrapper, managers, calls, factoryGate } = scenario;
    const stale = managers[0]!;
    stale.exitOverride = { exited: false, ms: null };

    const firstRemove = tracked(manager.remove(MANAGED_MODEL_COMPONENT_ID));
    await until(() => scenario.warming.settled, "pending warm rejection");
    factoryGate.resolve();
    await expect(firstRemove.promise).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(existsSync(installPath(fixture))).toBe(true);
    const staleExitCalls = stale.exitCalls;

    // A new activation constructs and warms a newer manager with its own PID.
    expect(await wrapper.warm()).toMatchObject({ reused: false });
    expect(calls()).toBe(2);
    expect(managers).toHaveLength(2);
    const newer = managers[1]!;
    expect(newer.pid).not.toBeNull();
    expect(wrapper.pid).toBe(newer.pid);
    expect(wrapper.loaded).toBe(true);

    // Removal terminates and confirms the newer manager's exit, but the older
    // stale manager still reports exited:false: a disappeared current PID and a
    // newer manager's success must not overwrite earlier unresolved evidence.
    await expect(manager.remove(MANAGED_MODEL_COMPONENT_ID)).rejects.toMatchObject({ code: "model_worker_unconfirmed" });
    expect(newer.pid).toBeNull();
    expect(newer.unloadOptions).toEqual([{ terminate: true }]);
    expect(newer.exitCalls).toBeGreaterThan(0);
    expect(stale.exitCalls).toBeGreaterThan(staleExitCalls);
    expect(wrapper.pid).toBeNull();
    expect(wrapper.loaded).toBe(false);
    expect(await readFile(installPath(fixture))).toEqual(fixture.modelBytes);
    expect(await manager.status()).toMatchObject({ state: "installed" });

    // Positive confirmation of the older exit unblocks removal.
    stale.exitOverride = { exited: true, ms: 9 };
    expect(await manager.remove(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "missing" });
    expect(existsSync(installPath(fixture))).toBe(false);
  });
});
