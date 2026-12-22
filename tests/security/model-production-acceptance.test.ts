// WP 11.5 F6 production ModelManager acceptance coverage.
//
// Wires the actual production classes and boundaries used by Electron main:
// ModelManager, guarded registerModelIpc handlers, ProviderStore, Voice,
// LocalSpeechWorker (with the real worker manager.mjs and the deterministic
// fake speech worker child from tests/fixtures), StartupGate/setupModelStatus,
// and releaseSpeechWorkerForMutation. Everything is isolated to temporary
// fixture storage with injected network responses; no real Hugging Face
// downloads and no developer data directories are touched.

import { afterEach, describe, expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ModelManager, ModelManagerError, type FetchLike } from "../../apps/desktop/src/main/model-manager";
import { registerModelIpc, MODEL_IPC_CHANNELS } from "../../apps/desktop/src/main/model-ipc";
import { LocalSpeechWorker, releaseSpeechWorkerForMutation } from "../../apps/desktop/src/main/local-speech-worker";
import { Voice } from "../../apps/desktop/src/main/voice";
import { ProviderStore, type Encryption } from "../../apps/desktop/src/main/provider-store";
import { StartupGate, setupModelStatus } from "../../apps/desktop/src/main/startup-gate";
import { MANAGED_MODEL_COMPONENT_ID, type ModelStatus } from "../../packages/contracts/src/models";
import type { SetupState } from "../../packages/contracts/src/setup";
import { buildFixture, cleanupModelFixtures, responseFor, type Fixture } from "../fixtures/model-fixture";

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const encryption: Encryption = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from([...Buffer.from(value)].map(byte => byte ^ 0x5a)),
  decryptString: (value: Buffer) => Buffer.from([...value].map(byte => byte ^ 0x5a)).toString()
};

const TRUSTED_EVENT = "trusted-sender";
const KEY_VALUE = "SYNTHETIC_CLOUD_KEY_1234567890";
const PINNED_MODEL_URL = "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q5_K_M.gguf";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function until(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 5000; attempt += 1) {
    if (check()) return;
    await new Promise<void>(resolveNext => setTimeout(resolveNext, 2));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function tracked<T>(promise: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown; promise: Promise<T> } = { settled: false, promise };
  promise.then(
    value => { state.settled = true; state.value = value; },
    error => { state.settled = true; state.error = error; }
  );
  return state;
}

function installPath(fixture: Fixture): string {
  return join(fixture.storage, "models/cohere-transcribe-2-nano/cohere-transcribe-2.0-nano-Q5_K_M.gguf");
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

const audio = () => new Int16Array(3200).fill(1000).buffer;

async function installRealWorkerManager(resourcesRoot: string): Promise<void> {
  const workerDir = join(resourcesRoot, "native/speech/worker");
  const sourceDir = resolve("services/local-speech-worker/src");
  await mkdir(workerDir, { recursive: true });
  await writeFile(join(workerDir, "manager.mjs"), await readFile(join(sourceDir, "manager.mjs")));
  await writeFile(join(workerDir, "protocol.mjs"), await readFile(join(sourceDir, "protocol.mjs")));
  await writeFile(join(workerDir, "worker.mjs"), await readFile(resolve("tests/fixtures/fake-speech-worker.mjs")));
}

const activeHarnesses: Array<{ dispose(): Promise<void> }> = [];

afterEach(async () => {
  for (const harness of activeHarnesses.splice(0)) await harness.dispose().catch(() => {});
  await cleanupModelFixtures();
});

type HarnessOptions = {
  realWorker?: boolean;
  fetchImpl?: FetchLike;
  resolveGate?: Promise<void>;
  resolveStarted?: () => void;
};

async function createHarness(options: HarnessOptions = {}) {
  const fixture = await buildFixture();
  if (options.realWorker) await installRealWorkerManager(fixture.resources);
  const userData = join(fixture.root, "userdata");
  await mkdir(userData, { recursive: true });
  const store = new ProviderStore(userData, encryption);
  const gate = new StartupGate();
  const sent: SetupState[] = [];
  const networkRequests: Array<{ url: string; headers: Record<string, string> }> = [];
  let fetchCalls = 0;
  let initialModelStatus: ModelStatus | null = null;
  let modelClock = Date.now();
  let manager!: ModelManager;
  let wrapper!: LocalSpeechWorker;
  let voice!: Voice;
  let cloudCalls = 0;

  const managed = {
    state: { signedIn: true },
    transcribe: async () => { cloudCalls += 1; return "cloud transcript"; },
    select: async () => { cloudCalls += 1; return { candidateId: null }; },
    ready: () => {}
  };

  const setupState = (): SetupState => {
    if (!gate.ready) throw new Error("controllers_not_ready");
    return {
      model: setupModelStatus(manager, initialModelStatus),
      settings: { ...store.settings },
      keyStored: store.keyStored,
      voice: voice.status,
      transcript: voice.transcript,
      error: voice.error,
      notice: voice.notice
    } as SetupState;
  };
  const setupSend = (): void => {
    const state = gate.whenReady(setupState);
    if (state) sent.push(state);
  };

  wrapper = new LocalSpeechWorker({
    idleUnloadMs: 0,
    resolveSessionPaths: async () => {
      const paths = await manager.resolveSpeechPaths();
      options.resolveStarted?.();
      if (options.resolveGate) await options.resolveGate;
      return paths;
    }
  });

  const fetchImpl: FetchLike = options.fetchImpl ?? (async (url, init) => {
    fetchCalls += 1;
    networkRequests.push({ url, headers: { ...(init?.headers as Record<string, string> | undefined) } });
    throw new Error("unexpected_network");
  });

  manager = new ModelManager({
    packaged: true,
    platform: "win32",
    arch: "x64",
    resourcesRoot: fixture.resources,
    storageRoot: fixture.storage,
    manifest: fixture.manifest,
    fetchImpl,
    freeSpace: async () => 10 * 1024 * 1024,
    retryBaseDelayMs: 0,
    now: () => modelClock,
    hooks: {
      beforeMutation: async () => {
        // Mirrors index.ts during model mutation: invalidate Voice state
        // without firing a competing worker cancel, then release the worker
        // through the serialized confirmed-exit boundary.
        voice.cancel(false, true, false);
        try {
          await releaseSpeechWorkerForMutation(wrapper);
        } catch (error) {
          if (error instanceof ModelManagerError) throw error;
          throw new ModelManagerError("model_worker_unconfirmed");
        }
      },
      afterMutation: () => { setupSend(); },
      onStatusChange: () => { setupSend(); }
    }
  });

  voice = new Voice(store, setupSend, managed as never, undefined, wrapper);

  const handlers = new Map<string, Handler>();
  const guardCalls: unknown[] = [];
  registerModelIpc(
    {
      handle(channel: string, listener: Handler) {
        handlers.set(channel, listener);
      }
    },
    event => {
      guardCalls.push(event);
      if (event !== TRUSTED_EVENT) throw new Error("forbidden_sender");
    },
    () => manager
  );

  gate.markReady();
  initialModelStatus = await manager.initialize();
  setupSend();

  const invoke = async (channel: string, event: unknown = TRUSTED_EVENT, ...args: unknown[]): Promise<unknown> => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`missing channel ${channel}`);
    return await handler(event, ...args);
  };

  const harness = {
    fixture,
    store,
    gate,
    sent,
    wrapper,
    voice,
    manager,
    invoke,
    guardCalls,
    networkRequests,
    cloudCalls: () => cloudCalls,
    fetchCalls: () => fetchCalls,
    advanceStatusClock(ms = 1000) { modelClock += ms; },
    setFetch(fetch: FetchLike) { Reflect.set(manager, "fetchImpl", fetch); },
    async dispose() {
      await wrapper.shutdown().catch(() => {});
    }
  };
  activeHarnesses.push(harness);
  return harness;
}

function okFetchFor(fixture: Fixture, requests: Array<{ url: string; headers: Record<string, string> }>) {
  const expected = fixture.modelBytes.byteLength;
  return async (url: string, init?: RequestInit): Promise<Response> => {
    requests.push({ url, headers: { ...(init?.headers as Record<string, string> | undefined) } });
    return responseFor(fixture.modelBytes, {
      status: 200,
      headers: { "content-length": String(expected), "content-encoding": "identity" }
    });
  };
}

describe("WP 11.5 F6 production ModelManager acceptance", () => {
  test("guarded IPC status reflects SetupState availability and install updates it without cloud or settings changes", async () => {
    const harness = await createHarness({ realWorker: true });
    const { invoke, store, sent, fixture } = harness;
    const seen: string[] = [];
    const fetchRequests: Array<{ url: string; headers: Record<string, string> }> = [];
    harness.setFetch(async (url, init) => {
      seen.push(url);
      fetchRequests.push({ url, headers: { ...(init?.headers as Record<string, string> | undefined) } });
      return responseFor(fixture.modelBytes, {
        status: 200,
        headers: { "content-length": String(fixture.modelBytes.byteLength), "content-encoding": "identity" }
      });
    });

    await expect(invoke(MODEL_IPC_CHANNELS.status, "untrusted", MANAGED_MODEL_COMPONENT_ID)).rejects.toThrow("forbidden_sender");
    await expect(invoke(MODEL_IPC_CHANNELS.install, "untrusted", MANAGED_MODEL_COMPONENT_ID)).rejects.toThrow("forbidden_sender");
    await expect(invoke(MODEL_IPC_CHANNELS.cancel, "untrusted")).rejects.toThrow("forbidden_sender");
    await expect(invoke(MODEL_IPC_CHANNELS.repair, "untrusted", MANAGED_MODEL_COMPONENT_ID)).rejects.toThrow("forbidden_sender");
    await expect(invoke(MODEL_IPC_CHANNELS.remove, "untrusted", MANAGED_MODEL_COMPONENT_ID)).rejects.toThrow("forbidden_sender");
    expect(seen).toEqual([]);

    const status = await invoke(MODEL_IPC_CHANNELS.status, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID, "https://evil.example/x", "00".repeat(32));
    expect(status).toMatchObject({ id: MANAGED_MODEL_COMPONENT_ID, state: "missing", expectedBytes: fixture.modelBytes.byteLength });
    expect(sent.at(-1)!.model).toMatchObject({ state: "missing" });
    expect(seen).toEqual([]);

    const installed = await invoke(
      MODEL_IPC_CHANNELS.install,
      TRUSTED_EVENT,
      MANAGED_MODEL_COMPONENT_ID,
      "https://evil.example/model.gguf",
      { sources: ["https://evil.example/model.gguf"] }
    );
    expect(installed).toMatchObject({ state: "installed", source: "downloaded" });
    expect(seen).toEqual([PINNED_MODEL_URL]);
    expect(fetchRequests).toHaveLength(1);
    expect(Object.keys(fetchRequests[0]!.headers).some(name => /cookie|authorization/i.test(name))).toBe(false);
    expect(existsSync(installPath(fixture))).toBe(true);
    expect(sent.at(-1)!.model).toMatchObject({ state: "installed", source: "downloaded" });
    const statusAfter = await invoke(MODEL_IPC_CHANNELS.status, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID);
    expect(statusAfter).toMatchObject({ state: "installed", source: "downloaded" });
    expect(seen).toHaveLength(1);
    expect(harness.cloudCalls()).toBe(0);
    expect(store.settings.speechProvider).toBe("cohere_nano");
  });

  test("missing model fails Voice.prepareSession and finish without cloud fallback or network", async () => {
    let fetchCalls = 0;
    const harness = await createHarness({
      fetchImpl: async () => { fetchCalls += 1; throw new Error("unexpected_model_network"); }
    });
    const { store, voice, manager } = harness;
    store.settings = { ...store.settings, mode: "cloud", speechProvider: "cohere_nano", reasoningProvider: "gemini" };
    store.setKey(KEY_VALUE);
    const cloudFetch: unknown[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (...args: unknown[]) => {
      cloudFetch.push(args);
      throw new Error("unexpected_cloud_fetch");
    }) as typeof fetch;
    try {
      await expect(voice.prepareSession()).rejects.toThrow("model_missing");
      const id = voice.begin();
      await voice.finish(id, audio());
      expect(voice.error).toBe("model_missing");
      expect(voice.transcript).toBe("");
      expect(voice.status).toBe("idle");
      expect(harness.cloudCalls()).toBe(0);
      expect(cloudFetch).toEqual([]);
      expect(fetchCalls).toBe(0);
      expect(harness.fetchCalls()).toBe(0);
      expect(store.settings.speechProvider).toBe("cohere_nano");
      expect(store.settings.mode).toBe("cloud");
      expect(store.key()).toBe(KEY_VALUE);
      expect(await manager.status()).toMatchObject({ state: "missing" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("install and repair via validated IPC use only pinned network fixtures and leave settings/credentials untouched", async () => {
    const requests: Array<{ url: string; headers: Record<string, string> }> = [];
    const harness = await createHarness({ realWorker: true });
    const { invoke, store, fixture } = harness;
    const fetchImpl = okFetchFor(fixture, requests);
    harness.setFetch(fetchImpl);

    store.save({ ...store.settings, microphoneId: "unrelated-mic", speechLanguage: "fr" });
    store.setKey(KEY_VALUE);
    const settingsBefore = JSON.stringify(store.settings);
    const providersFileBefore = readFileSync(join(store.directory, "providers.json"));
    const keyFileBefore = readFileSync(join(store.directory, "provider-key.bin"));

    const installed = await invoke(
      MODEL_IPC_CHANNELS.install,
      TRUSTED_EVENT,
      MANAGED_MODEL_COMPONENT_ID,
      "https://evil.example/model.gguf",
      "00".repeat(32),
      "C:\\Windows\\model.gguf"
    );
    expect(installed).toMatchObject({ state: "installed" });
    expect(harness.sent.at(-1)!.model).toMatchObject({ state: "installed" });
    expect(existsSync(installPath(fixture))).toBe(true);
    expect(await readFile(installPath(fixture))).toEqual(fixture.modelBytes);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(PINNED_MODEL_URL);

    // Same-size corrupt artifact: status reports corrupt and repair restores it.
    await writeFile(installPath(fixture), Buffer.alloc(fixture.modelBytes.byteLength, 0));
    harness.advanceStatusClock();
    const corrupt = await invoke(MODEL_IPC_CHANNELS.status, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID);
    expect(corrupt).toMatchObject({ state: "corrupt", error: "model_corrupt" });
    expect(harness.sent.at(-1)!.model).toMatchObject({ state: "corrupt" });

    const repaired = await invoke(MODEL_IPC_CHANNELS.repair, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID, "https://evil.example/other.gguf");
    expect(repaired).toMatchObject({ state: "installed" });
    expect(await readFile(installPath(fixture))).toEqual(fixture.modelBytes);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.url).toBe(PINNED_MODEL_URL);
    expect(harness.sent.at(-1)!.model).toMatchObject({ state: "installed" });

    expect(JSON.stringify(store.settings)).toBe(settingsBefore);
    expect(store.settings.microphoneId).toBe("unrelated-mic");
    expect(store.settings.speechLanguage).toBe("fr");
    expect(readFileSync(join(store.directory, "providers.json")).equals(providersFileBefore)).toBe(true);
    expect(readFileSync(join(store.directory, "provider-key.bin")).equals(keyFileBefore)).toBe(true);
    expect(store.key()).toBe(KEY_VALUE);
    expect(harness.cloudCalls()).toBe(0);
  });

  test("cancellation during a streaming download via IPC aborts without installing and a later install succeeds", async () => {
    const harness = await createHarness();
    const { invoke, fixture } = harness;
    const fetchStarted = deferred();
    const fullBody = fixture.modelBytes;
    let mode: "stream" | "complete" = "stream";
    const fetchImpl: FetchLike = async () => {
      if (mode === "stream") {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(fullBody.subarray(0, 64));
          }
        });
        fetchStarted.resolve();
        return new Response(body, {
          status: 200,
          headers: { "content-length": String(fullBody.byteLength), "content-encoding": "identity" }
        });
      }
      return responseFor(fullBody, {
        status: 200,
        headers: { "content-length": String(fullBody.byteLength), "content-encoding": "identity" }
      });
    };
    harness.setFetch(fetchImpl);

    const install = tracked(invoke(MODEL_IPC_CHANNELS.install, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID));
    await fetchStarted.promise;
    // Wait until the first chunk has been observed as download progress.
    await until(() => harness.manager.currentStatus().state === "downloading", "download progress");

    expect(await invoke(MODEL_IPC_CHANNELS.cancel, TRUSTED_EVENT)).toEqual({ cancelled: true });
    await until(() => install.settled, "cancelled install settlement");
    expect(String(install.error)).toContain("model_cancelled");
    expect(existsSync(installPath(fixture))).toBe(false);
    expect(await invoke(MODEL_IPC_CHANNELS.status, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "missing" });

    // The single authoritative manager is not wedged: a subsequent install
    // succeeds without restarting anything.
    mode = "complete";
    const installed = await invoke(MODEL_IPC_CHANNELS.install, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID);
    expect(installed).toMatchObject({ state: "installed" });
    expect(await readFile(installPath(fixture))).toEqual(fixture.modelBytes);
  });

  test("quit during download cancels and waits for cleanup; the worker shutdown remains terminal", async () => {
    const harness = await createHarness();
    const { invoke, fixture, manager, wrapper } = harness;
    const fetchStarted = deferred();
    const fetchImpl: FetchLike = async (_url, init) => {
      fetchStarted.resolve();
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          const abort = () => reject(new DOMException("Aborted", "AbortError"));
          if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
        }
      });
    };
    harness.setFetch(fetchImpl);

    const install = tracked(invoke(MODEL_IPC_CHANNELS.install, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID));
    await fetchStarted.promise;
    // Mirrors Electron before-quit: abort the active mutation, wait for its
    // cleanup, then dispose the speech worker terminally.
    await manager.cancelAndWait(2000);
    await wrapper.shutdown();
    await until(() => install.settled, "quit-cancelled install settlement");
    expect(String(install.error)).toContain("model_cancelled");
    expect(existsSync(installPath(fixture))).toBe(false);
    expect(wrapper.state).toBe("stopped");
    await expect(wrapper.warm()).rejects.toThrow("worker_disposed");

    // No stale lock remains: a fresh manager (next app run) installs cleanly.
    const restarted = new ModelManager({
      packaged: true,
      platform: "win32",
      arch: "x64",
      resourcesRoot: fixture.resources,
      storageRoot: fixture.storage,
      manifest: fixture.manifest,
      fetchImpl: okFetchFor(fixture, []),
      freeSpace: async () => 10 * 1024 * 1024,
      retryBaseDelayMs: 0,
      hooks: { beforeMutation: async () => {}, afterMutation: () => {} }
    });
    expect(await restarted.install(MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    expect(await restarted.status()).toMatchObject({ state: "installed" });
  });

  test("removal invalidates a pending activation without spawning a worker, and reinstall recovers", async () => {
    const resolveGate = deferred();
    const resolveStarted = deferred();
    const requests: Array<{ url: string; headers: Record<string, string> }> = [];
    const harness = await createHarness({
      realWorker: true,
      resolveGate: resolveGate.promise,
      resolveStarted: () => resolveStarted.resolve()
    });
    const { invoke, voice, wrapper, fixture } = harness;
    const fetchImpl = okFetchFor(fixture, requests);
    harness.setFetch(fetchImpl);

    expect(await invoke(MODEL_IPC_CHANNELS.install, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    const activation = tracked(voice.prepareSession());
    await resolveStarted.promise;
    expect(wrapper.pid).toBeNull();

    const removed = await invoke(MODEL_IPC_CHANNELS.remove, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID);
    expect(removed).toMatchObject({ state: "missing" });
    expect(existsSync(installPath(fixture))).toBe(false);
    expect(harness.sent.at(-1)!.model).toMatchObject({ state: "missing" });

    resolveGate.resolve();
    await until(() => activation.settled, "stale activation settlement");
    expect(String(activation.error)).toContain("cancelled");
    expect(wrapper.pid).toBeNull();
    expect(wrapper.loaded).toBe(false);
    expect(wrapper.state).toBe("stopped");

    // Reinstall and activate again without restarting: fresh worker loads and
    // transcribes the reinstalled verified model.
    expect(await invoke(MODEL_IPC_CHANNELS.install, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    // The earlier resolver gate is already resolved, so this activation
    // proceeds directly to spawning the deterministic fake worker.
    await expect(voice.prepareSession()).resolves.toBeUndefined();
    expect(wrapper.loaded).toBe(true);
    const id = voice.begin();
    await voice.finish(id, audio());
    expect(voice.error).toBe("");
    expect(voice.transcript).toBe("open notepad");
  });

  test("removal during active inference kills and confirms the worker, discards the stale transcript, and reinstall works without restart", async () => {
    const requests: Array<{ url: string; headers: Record<string, string> }> = [];
    const harness = await createHarness({ realWorker: true });
    const { invoke, voice, wrapper, fixture } = harness;
    harness.setFetch(okFetchFor(fixture, requests));
    expect(await invoke(MODEL_IPC_CHANNELS.install, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });

    const previousDelay = process.env.FAKE_SPEECH_DELAY_MS;
    process.env.FAKE_SPEECH_DELAY_MS = "5000";
    try {
      await voice.prepareSession();
      expect(wrapper.loaded).toBe(true);
      const pid = wrapper.pid!;
      expect(pid).not.toBeNull();
      const id = voice.begin();
      const finishing = tracked(voice.finish(id, audio()));
      await until(() => wrapper.state === "inferring", "active inference");
      expect(voice.status).toBe("transcribing");

      const removed = await invoke(MODEL_IPC_CHANNELS.remove, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID);
      expect(removed).toMatchObject({ state: "missing" });
      await until(() => finishing.settled, "interrupted inference settlement");
      expect(voice.transcript).toBe("");
      expect(voice.error).toBe("");
      expect(voice.status).toBe("idle");
      expect(wrapper.loaded).toBe(false);
      expect(wrapper.pid).toBeNull();
      expect(processAlive(pid)).toBe(false);
      expect(existsSync(installPath(fixture))).toBe(false);
      expect(harness.sent.at(-1)!.model).toMatchObject({ state: "missing" });
    } finally {
      if (previousDelay === undefined) delete process.env.FAKE_SPEECH_DELAY_MS;
      else process.env.FAKE_SPEECH_DELAY_MS = previousDelay;
    }

    // Reinstall and transcribe again without restarting the app.
    expect(await invoke(MODEL_IPC_CHANNELS.install, TRUSTED_EVENT, MANAGED_MODEL_COMPONENT_ID)).toMatchObject({ state: "installed" });
    await voice.prepareSession();
    expect(wrapper.loaded).toBe(true);
    expect(wrapper.loads).toBe(2);
    expect(wrapper.pid).not.toBeNull();
    const secondId = voice.begin();
    await voice.finish(secondId, audio());
    expect(voice.error).toBe("");
    expect(voice.transcript).toBe("open notepad");
    expect(harness.sent.at(-1)!.model).toMatchObject({ state: "installed" });
  });
});
