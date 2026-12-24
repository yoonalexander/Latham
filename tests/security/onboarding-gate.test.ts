// WP 11.6.2: fail-closed onboarding gate, explicit validated progression
// persistence, visibility enforcement, and guarded onboarding IPC.
import { afterEach, describe, expect, test, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  onboardingVersion,
  parseOnboardingMarker,
  type OnboardingInputs,
  type OnboardingMarker
} from "../../packages/contracts/src/onboarding";
import { OnboardingStore } from "../../apps/desktop/src/main/onboarding-store";
import {
  OnboardingGate,
  onboardingCompanionUnlocked,
  type OnboardingVisibilityAdapter
} from "../../apps/desktop/src/main/onboarding-gate";
import {
  ONBOARDING_IPC_CHANNELS,
  registerOnboardingIpc,
  type OnboardingIpcEvent
} from "../../apps/desktop/src/main/onboarding-ipc";

type FsModule = typeof import("node:fs");
type OpenHook = (actual: FsModule, path: string, flags: string, mode?: number) => number;
type ReadHook = (actual: FsModule, fd: number, buffer: NodeJS.ArrayBufferView, offset: number, length: number, position: number | null) => number;
type WriteHook = (actual: FsModule, fd: number, buffer: NodeJS.ArrayBufferView, offset: number, length: number, position: number | null) => number;
type RenameHook = (actual: FsModule, oldPath: string, newPath: string) => void;
type CloseHook = (actual: FsModule, fd: number) => void;
const fsHooks = vi.hoisted(() => ({
  openSync: null as OpenHook | null,
  readSync: null as ReadHook | null,
  writeSync: null as WriteHook | null,
  renameSync: null as RenameHook | null,
  closeSync: null as CloseHook | null
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<FsModule>();
  return {
    ...actual,
    openSync: (path: string, flags: string, mode?: number) => {
      if (fsHooks.openSync) return fsHooks.openSync(actual, path, flags, mode);
      return mode === undefined ? actual.openSync(path, flags) : actual.openSync(path, flags, mode);
    },
    readSync: (fd: number, buffer: NodeJS.ArrayBufferView, offset: number, length: number, position: number | null) =>
      fsHooks.readSync
        ? fsHooks.readSync(actual, fd, buffer, offset, length, position)
        : actual.readSync(fd, buffer, offset, length, position),
    writeSync: (fd: number, buffer: NodeJS.ArrayBufferView, offset: number, length: number, position: number | null) =>
      fsHooks.writeSync
        ? fsHooks.writeSync(actual, fd, buffer, offset, length, position)
        : actual.writeSync(fd, buffer, offset, length, position),
    renameSync: (oldPath: string, newPath: string) =>
      fsHooks.renameSync ? fsHooks.renameSync(actual, oldPath, newPath) : actual.renameSync(oldPath, newPath),
    closeSync: (fd: number) =>
      fsHooks.closeSync ? fsHooks.closeSync(actual, fd) : actual.closeSync(fd)
  };
});

const directories: string[] = [];
const directory = (): string => {
  const path = mkdtempSync(join(tmpdir(), "latham-onboarding-gate-"));
  directories.push(path);
  return path;
};
const markerPath = (path: string): string => join(path, "onboarding.json");
const readText = (path: string, name = "onboarding.json"): string => readFileSync(join(path, name), "utf8");
const blockTemporaryFileCreation = (): void => {
  fsHooks.openSync = (actual, path, flags, mode) => {
    if (flags === "wx") throw Object.assign(new Error("injected_persist_failure"), { code: "EIO" });
    return mode === undefined ? actual.openSync(path, flags) : actual.openSync(path, flags, mode);
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  fsHooks.openSync = null;
  fsHooks.readSync = null;
  fsHooks.writeSync = null;
  fsHooks.renameSync = null;
  fsHooks.closeSync = null;
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

const inputs = (agreementAccepted: boolean, speechReady = false): OnboardingInputs => ({ agreementAccepted, speechReady });
const freshMarker = (): OnboardingMarker => ({
  version: onboardingVersion,
  status: "not_started",
  step: "welcome",
  outcome: null,
  consent: { agreementAcknowledged: false }
});
const inProgressMarker = (step: OnboardingMarker["step"] = "voice", agreementAcknowledged = true): OnboardingMarker => ({
  version: onboardingVersion,
  status: "in_progress",
  step,
  outcome: null,
  consent: { agreementAcknowledged }
});
const completedMarker = (outcome: OnboardingMarker["outcome"] = "completed"): OnboardingMarker => ({
  version: onboardingVersion,
  status: "completed",
  step: "complete",
  outcome,
  consent: { agreementAcknowledged: true }
});

function visibilityHarness(): { adapter: OnboardingVisibilityAdapter; companion: boolean; settings: boolean; calls: string[] } {
  const state = {
    companion: false,
    settings: false,
    calls: [] as string[],
    adapter: null as unknown as OnboardingVisibilityAdapter
  };
  state.adapter = {
    showCompanion: () => { state.companion = true; state.calls.push("showCompanion"); },
    hideCompanion: () => { state.companion = false; state.calls.push("hideCompanion"); },
    showSettings: () => { state.settings = true; state.calls.push("showSettings"); },
    hideSettings: () => { state.settings = false; state.calls.push("hideSettings"); }
  };
  return state;
}

function gateHarness(path: string, initialInputs: OnboardingInputs) {
  const store = new OnboardingStore(path);
  let current = { ...initialInputs };
  const visibility = visibilityHarness();
  const gate = new OnboardingGate(store, () => current, visibility.adapter);
  return {
    store,
    gate,
    visibility,
    inputs: current,
    setInputs(next: Partial<OnboardingInputs>) {
      current = { ...current, ...next };
      return current;
    }
  };
}

describe("onboarding gate startup and visibility", () => {
  test("unlock requires a persisted completed marker plus live agreement, never an unpersisted proposal", () => {
    const unlocked = {
      status: "completed",
      step: "complete",
      outcome: "completed",
      agreementAcknowledged: true,
      gate: "companion",
      persistenceError: "",
      recoveryRequired: false
    };
    expect(onboardingCompanionUnlocked(unlocked as never)).toBe(true);
    expect(onboardingCompanionUnlocked({ ...unlocked, outcome: "voice_later" } as never)).toBe(true);
    expect(onboardingCompanionUnlocked({ ...unlocked, status: "in_progress", gate: "onboarding" } as never)).toBe(false);
    expect(onboardingCompanionUnlocked({ ...unlocked, status: "not_started", gate: "onboarding" } as never)).toBe(false);
    expect(onboardingCompanionUnlocked({ ...unlocked, outcome: null } as never)).toBe(false);
    expect(onboardingCompanionUnlocked({ ...unlocked, agreementAcknowledged: false } as never)).toBe(false);
    expect(onboardingCompanionUnlocked({ ...unlocked, gate: "onboarding" } as never)).toBe(false);
    expect(onboardingCompanionUnlocked({ ...unlocked, persistenceError: "onboarding_persist_failed" } as never)).toBe(false);
    expect(onboardingCompanionUnlocked({ ...unlocked, recoveryRequired: true } as never)).toBe(false);
  });

  test("ordinary reads and startup visibility never migrate, persist, or unlock an eligible absent marker", () => {
    const path = directory();
    const harness = gateHarness(path, inputs(true, true));
    expect(harness.gate.isUnlocked()).toBe(false);
    expect(harness.gate.state()).toMatchObject({ status: "in_progress", step: "voice", gate: "onboarding" });
    for (let attempt = 0; attempt < 3; attempt++) expect(harness.gate.state().gate).toBe("onboarding");
    expect(readdirSync(path)).toEqual([]);

    harness.gate.applyStartup();
    expect(harness.visibility.companion).toBe(false);
    expect(harness.visibility.settings).toBe(true);
    expect(harness.visibility.calls).toEqual(["hideCompanion", "showSettings"]);
    expect(readdirSync(path)).toEqual([]);

    harness.visibility.calls.length = 0;
    harness.gate.sync({ revealCompanion: true, showSettingsOnLock: true });
    expect(harness.visibility.companion).toBe(false);
    expect(harness.visibility.calls).not.toContain("showCompanion");
    expect(readdirSync(path)).toEqual([]);
    expect(existsSync(markerPath(path))).toBe(false);
  });

  test("fresh, in-progress, corrupt, oversized, unreadable, and future markers fail closed at startup", () => {
    const cases: Array<{ name: string; setup: (path: string) => string | null }> = [
      { name: "fresh", setup: path => { writeFileSync(markerPath(path), JSON.stringify(freshMarker()) + "\n"); return readText(path); } },
      { name: "in-progress", setup: path => { writeFileSync(markerPath(path), JSON.stringify(inProgressMarker("microphone")) + "\n"); return readText(path); } },
      { name: "corrupt", setup: path => { writeFileSync(markerPath(path), "{bad"); return "{bad"; } },
      { name: "oversized", setup: path => { const raw = "x".repeat(5000); writeFileSync(markerPath(path), raw); return raw; } },
      { name: "future", setup: path => { const raw = JSON.stringify({ ...completedMarker(), version: onboardingVersion + 1 }); writeFileSync(markerPath(path), raw); return raw; } },
      {
        name: "unreadable",
        setup: path => {
          const raw = JSON.stringify(completedMarker()) + "\n";
          writeFileSync(markerPath(path), raw);
          fsHooks.openSync = (actual, filePath, flags, mode) => {
            if (filePath === markerPath(path)) throw Object.assign(new Error("injected_unreadable"), { code: "EACCES" });
            return mode === undefined ? actual.openSync(filePath, flags) : actual.openSync(filePath, flags, mode);
          };
          return raw;
        }
      }
    ];
    for (const { name, setup } of cases) {
      const path = directory();
      const raw = setup(path);
      const harness = gateHarness(path, inputs(true, true));
      expect(harness.gate.isUnlocked(), name).toBe(false);
      harness.gate.applyStartup();
      expect(harness.visibility.companion, name).toBe(false);
      expect(harness.visibility.settings, name).toBe(true);
      expect(readText(path), name).toBe(raw);
      fsHooks.openSync = null;
    }
  });

  test("startup unlocks only after explicit migration persists a completed marker", () => {
    const path = directory();
    const harness = gateHarness(path, inputs(true, true));
    harness.gate.applyStartup();
    expect(harness.gate.isUnlocked()).toBe(false);
    expect(existsSync(markerPath(path))).toBe(false);

    harness.store.refreshLegacy(inputs(true, true));
    expect(JSON.parse(readText(path))).toEqual(completedMarker());
    expect(harness.gate.isUnlocked()).toBe(true);
    harness.visibility.calls.length = 0;
    harness.gate.applyStartup();
    expect(harness.visibility.companion).toBe(true);
    expect(harness.visibility.settings).toBe(false);
    expect(harness.visibility.calls).toEqual(["showCompanion", "hideSettings"]);
  });

  test("persisted completion unlocks only with live agreement; revocation re-closes visibility", () => {
    for (const outcome of ["completed", "voice_later"] as const) {
      const path = directory();
      writeFileSync(markerPath(path), JSON.stringify(completedMarker(outcome)) + "\n");
      const raw = readText(path);
      const harness = gateHarness(path, inputs(true, false));
      expect(harness.gate.isUnlocked()).toBe(true);
      harness.gate.applyStartup({ showSettingsWhenUnlocked: true });
      expect(harness.visibility.companion).toBe(true);
      expect(harness.visibility.settings).toBe(true);
      expect(readText(path)).toBe(raw);

      harness.visibility.calls.length = 0;
      harness.setInputs({ agreementAccepted: false });
      expect(harness.gate.isUnlocked()).toBe(false);
      harness.gate.sync({ showSettingsOnLock: true });
      expect(harness.visibility.companion).toBe(false);
      expect(harness.visibility.settings).toBe(true);
      expect(harness.visibility.calls).toEqual(["hideCompanion", "showSettings"]);
      expect(readText(path)).toBe(raw);

      harness.setInputs({ agreementAccepted: true });
      harness.visibility.calls.length = 0;
      harness.gate.sync();
      expect(harness.gate.isUnlocked()).toBe(true);
      expect(harness.visibility.companion).toBe(false);
      expect(harness.visibility.calls).not.toContain("showCompanion");
      harness.gate.sync({ revealCompanion: true });
      expect(harness.visibility.companion).toBe(true);
      expect(harness.visibility.settings).toBe(false);
    }
  });

  test("completed markers with missing live agreement fail closed without rewriting the file", () => {
    const path = directory();
    const raw = JSON.stringify(completedMarker()) + "\n";
    writeFileSync(markerPath(path), raw);
    const harness = gateHarness(path, inputs(false, true));
    expect(harness.gate.state()).toMatchObject({ status: "not_started", gate: "onboarding", agreementAcknowledged: false });
    harness.gate.applyStartup();
    expect(harness.visibility.companion).toBe(false);
    expect(harness.visibility.settings).toBe(true);
    expect(readText(path)).toBe(raw);
  });
});

describe("onboarding gate explicit progression and persistence failures", () => {
  test("progress requires live agreement, validates steps, persists only via store, and never unlocks", () => {
    const path = directory();
    const harness = gateHarness(path, inputs(false, false));
    expect(() => harness.gate.progress("voice")).toThrow("onboarding_agreement_required");
    expect(existsSync(markerPath(path))).toBe(false);

    harness.setInputs({ agreementAccepted: true, speechReady: true });
    for (const invalid of ["complete", "bogus", "", 42, null, undefined]) {
      expect(() => harness.gate.progress(invalid)).toThrow("invalid_onboarding_step");
    }
    expect(existsSync(markerPath(path))).toBe(false);
    harness.gate.applyStartup();
    harness.visibility.calls.length = 0;

    const state = harness.gate.progress("microphone");
    expect(state).toMatchObject({ status: "in_progress", step: "microphone", agreementAcknowledged: true, gate: "onboarding", persistenceError: "" });
    expect(parseOnboardingMarker(JSON.parse(readText(path)))).toEqual(inProgressMarker("microphone"));
    expect(readText(path)).toBe(JSON.stringify(inProgressMarker("microphone")) + "\n");
    expect(harness.gate.isUnlocked()).toBe(false);
    expect(harness.visibility.companion).toBe(false);
    expect(harness.visibility.settings).toBe(true);
    expect(harness.visibility.calls).not.toContain("showCompanion");
  });

  test("completion validates agreement, outcome, and speech readiness, and reveals companion on success", () => {
    const path = directory();
    const harness = gateHarness(path, inputs(false, true));
    expect(() => harness.gate.complete()).toThrow("onboarding_agreement_required");
    expect(() => harness.gate.complete("bogus")).toThrow("invalid_onboarding_outcome");
    expect(() => harness.gate.voiceLater()).toThrow("onboarding_agreement_required");
    expect(existsSync(markerPath(path))).toBe(false);

    harness.setInputs({ agreementAccepted: true, speechReady: false });
    expect(() => harness.gate.complete()).toThrow("onboarding_speech_required");
    expect(existsSync(markerPath(path))).toBe(false);
    harness.gate.applyStartup();
    harness.visibility.calls.length = 0;

    harness.setInputs({ speechReady: true });
    const state = harness.gate.complete();
    expect(state).toMatchObject({ status: "completed", step: "complete", outcome: "completed", agreementAcknowledged: true, gate: "companion", persistenceError: "", recoveryRequired: false });
    expect(JSON.parse(readText(path))).toEqual(completedMarker("completed"));
    expect(harness.gate.isUnlocked()).toBe(true);
    expect(harness.visibility.companion).toBe(true);
    expect(harness.visibility.settings).toBe(false);
    expect(harness.visibility.calls).toEqual(["showCompanion", "hideSettings"]);
  });

  test("voice_later completes with live agreement even when speech is not ready", () => {
    const path = directory();
    const harness = gateHarness(path, inputs(true, false));
    harness.gate.applyStartup();
    expect(harness.visibility.companion).toBe(false);
    harness.visibility.calls.length = 0;
    const state = harness.gate.voiceLater();
    expect(state).toMatchObject({ status: "completed", outcome: "voice_later", gate: "companion" });
    expect(JSON.parse(readText(path))).toEqual(completedMarker("voice_later"));
    expect(harness.gate.isUnlocked()).toBe(true);
    expect(harness.visibility.companion).toBe(true);
    expect(harness.visibility.settings).toBe(false);
  });

  test("completion outcome parameter accepts only supported outcomes", () => {
    const path = directory();
    const harness = gateHarness(path, inputs(true, false));
    const state = harness.gate.complete("voice_later");
    expect(state.outcome).toBe("voice_later");
    expect(JSON.parse(readText(path))).toEqual(completedMarker("voice_later"));
  });

  test("persistence failures during progress and voice_later keep the gate locked, surface the stable error, and remain retryable", () => {
    for (const operation of ["progress", "voice_later", "complete"] as const) {
      const path = directory();
      const harness = gateHarness(path, inputs(true, true));
      harness.gate.applyStartup();
      harness.visibility.calls.length = 0;
      blockTemporaryFileCreation();
      if (operation === "progress") {
        expect(() => harness.gate.progress("preparing")).toThrow("onboarding_persist_failed");
      } else if (operation === "voice_later") {
        expect(() => harness.gate.voiceLater()).toThrow("onboarding_persist_failed");
      } else {
        expect(() => harness.gate.complete()).toThrow("onboarding_persist_failed");
      }
      expect(harness.visibility.companion).toBe(false);
      expect(harness.visibility.calls).not.toContain("showCompanion");
      expect(harness.gate.isUnlocked()).toBe(false);
      expect(harness.gate.state()).toMatchObject({
        gate: "onboarding",
        persistenceError: "onboarding_persist_failed",
        recoveryRequired: true
      });
      expect(existsSync(markerPath(path))).toBe(false);
      expect(readdirSync(path)).toEqual([]);

      fsHooks.openSync = null;
      const retried = operation === "progress" ? harness.gate.progress("preparing") : operation === "voice_later" ? harness.gate.voiceLater() : harness.gate.complete();
      expect(retried.persistenceError).toBe("");
      expect(retried.gate).toBe(operation === "progress" ? "onboarding" : "companion");
      expect(harness.gate.isUnlocked()).toBe(operation !== "progress");
      const expected = operation === "progress" ? inProgressMarker("preparing") : operation === "voice_later" ? completedMarker("voice_later") : completedMarker("completed");
      expect(JSON.parse(readText(path))).toEqual(expected);
    }
  });

  test("unusable markers reject progression with stable errors and stay untouched", () => {
    for (const [raw, code] of [
      ["{bad", "onboarding_corrupt"],
      [JSON.stringify({ ...completedMarker(), version: onboardingVersion + 1 }), "onboarding_version_unsupported"]
    ] as const) {
      const path = directory();
      writeFileSync(markerPath(path), raw);
      const harness = gateHarness(path, inputs(true, true));
      expect(() => harness.gate.progress("voice")).toThrow(code);
      expect(() => harness.gate.complete()).toThrow(code);
      expect(() => harness.gate.voiceLater()).toThrow(code);
      expect(readText(path)).toBe(raw);
      expect(harness.gate.isUnlocked()).toBe(false);
    }
  });

  test("already completed markers reject repeated progression and completion without rewriting", () => {
    const path = directory();
    const raw = JSON.stringify(completedMarker("completed")) + "\n";
    writeFileSync(markerPath(path), raw);
    const harness = gateHarness(path, inputs(true, true));
    expect(() => harness.gate.progress("microphone")).toThrow("onboarding_already_completed");
    expect(() => harness.gate.complete()).toThrow("onboarding_already_completed");
    expect(() => harness.gate.voiceLater()).toThrow("onboarding_already_completed");
    expect(readText(path)).toBe(raw);
    expect(harness.gate.isUnlocked()).toBe(true);
  });
});

type Handler = (event: OnboardingIpcEvent, ...args: unknown[]) => unknown;
function ipcHarness(gate: ReturnType<typeof gateHarness>["gate"] | null, changed = vi.fn()) {
  const handlers = new Map<string, Handler>();
  const ipcMain = {
    handle(channel: string, listener: Handler) {
      if (handlers.has(channel)) throw new Error(`duplicate channel ${channel}`);
      handlers.set(channel, listener);
    }
  };
  const guarded: OnboardingIpcEvent[] = [];
  const guard = (event: OnboardingIpcEvent): void => {
    guarded.push(event);
    if (event !== "trusted-event") throw new Error("forbidden_sender");
  };
  registerOnboardingIpc(ipcMain, guard, () => gate, changed);
  const invoke = (channel: string, event: OnboardingIpcEvent = "trusted-event", ...args: unknown[]): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`missing channel ${channel}`);
    return handler(event, ...args);
  };
  return { handlers, guarded, changed, invoke };
}

describe("guarded onboarding IPC", () => {
  test("registers only explicit progress, complete, and voice_later channels", () => {
    const handlers = new Map<string, Handler>();
    const ipcMain = { handle(channel: string, listener: Handler) { handlers.set(channel, listener); } };
    registerOnboardingIpc(ipcMain, () => {}, () => null, () => {});
    expect([...handlers.keys()].sort()).toEqual([
      "setup:onboarding-complete",
      "setup:onboarding-progress",
      "setup:onboarding-voice-later"
    ]);
    expect(ONBOARDING_IPC_CHANNELS).toEqual({
      progress: "setup:onboarding-progress",
      complete: "setup:onboarding-complete",
      voiceLater: "setup:onboarding-voice-later"
    });
  });

  test("forbidden senders are rejected before gate access or change notification", () => {
    const path = directory();
    const harness = gateHarness(path, inputs(true, true));
    const ipc = ipcHarness(harness.gate);
    expect(() => ipc.invoke(ONBOARDING_IPC_CHANNELS.progress, "forbidden", "voice")).toThrow("forbidden_sender");
    expect(ipc.changed).not.toHaveBeenCalled();
    expect(ipc.guarded).toEqual(["forbidden"]);
    expect(existsSync(markerPath(path))).toBe(false);
  });

  test("missing gate fails safely with controllers_not_ready and notifies change", () => {
    const ipc = ipcHarness(null);
    expect(() => ipc.invoke(ONBOARDING_IPC_CHANNELS.voiceLater)).toThrow("controllers_not_ready");
    expect(ipc.changed).toHaveBeenCalledTimes(1);
  });

  test("validated progress and complete actions persist markers and notify change", () => {
    const path = directory();
    const harness = gateHarness(path, inputs(true, true));
    const ipc = ipcHarness(harness.gate);
    expect(ipc.invoke(ONBOARDING_IPC_CHANNELS.progress, "trusted-event", "preparing")).toMatchObject({ status: "in_progress", step: "preparing", gate: "onboarding" });
    expect(JSON.parse(readText(path))).toEqual(inProgressMarker("preparing"));
    expect(ipc.changed).toHaveBeenCalledTimes(1);
    expect(ipc.invoke(ONBOARDING_IPC_CHANNELS.complete)).toMatchObject({ status: "completed", outcome: "completed", gate: "companion" });
    expect(JSON.parse(readText(path))).toEqual(completedMarker("completed"));
    expect(ipc.changed).toHaveBeenCalledTimes(2);
  });

  test("complete accepts only validated outcomes and voice_later has an explicit action", () => {
    const path = directory();
    const harness = gateHarness(path, inputs(true, false));
    const ipc = ipcHarness(harness.gate);
    expect(() => ipc.invoke(ONBOARDING_IPC_CHANNELS.complete, "trusted-event", "bogus")).toThrow("invalid_onboarding_outcome");
    expect(existsSync(markerPath(path))).toBe(false);
    expect(ipc.changed).toHaveBeenCalledTimes(1);

    expect(ipc.invoke(ONBOARDING_IPC_CHANNELS.voiceLater)).toMatchObject({ status: "completed", outcome: "voice_later", gate: "companion" });
    expect(JSON.parse(readText(path))).toEqual(completedMarker("voice_later"));
    expect(ipc.changed).toHaveBeenCalledTimes(2);

    const otherPath = directory();
    const other = gateHarness(otherPath, inputs(true, false));
    const otherIpc = ipcHarness(other.gate);
    expect(otherIpc.invoke(ONBOARDING_IPC_CHANNELS.complete, "trusted-event", "voice_later")).toMatchObject({ outcome: "voice_later", gate: "companion" });
    expect(JSON.parse(readText(otherPath))).toEqual(completedMarker("voice_later"));
  });

  test("invalid steps, missing agreement, unusable markers, and persistence failures map to stable errors", () => {
    const path = directory();
    const locked = gateHarness(path, inputs(false, false));
    const lockedIpc = ipcHarness(locked.gate);
    expect(() => lockedIpc.invoke(ONBOARDING_IPC_CHANNELS.progress, "trusted-event", "bogus")).toThrow("invalid_onboarding_step");
    expect(() => lockedIpc.invoke(ONBOARDING_IPC_CHANNELS.progress, "trusted-event", "voice")).toThrow("onboarding_agreement_required");
    expect(() => lockedIpc.invoke(ONBOARDING_IPC_CHANNELS.voiceLater)).toThrow("onboarding_agreement_required");
    expect(lockedIpc.changed).toHaveBeenCalledTimes(3);
    expect(existsSync(markerPath(path))).toBe(false);

    const corruptPath = directory();
    writeFileSync(markerPath(corruptPath), "{bad");
    const corrupt = gateHarness(corruptPath, inputs(true, true));
    const corruptIpc = ipcHarness(corrupt.gate);
    expect(() => corruptIpc.invoke(ONBOARDING_IPC_CHANNELS.progress, "trusted-event", "preparing")).toThrow("onboarding_corrupt");
    expect(() => corruptIpc.invoke(ONBOARDING_IPC_CHANNELS.complete)).toThrow("onboarding_corrupt");
    expect(() => corruptIpc.invoke(ONBOARDING_IPC_CHANNELS.voiceLater)).toThrow("onboarding_corrupt");
    expect(readText(corruptPath)).toBe("{bad");

    const futurePath = directory();
    const futureRaw = JSON.stringify({ ...completedMarker(), version: onboardingVersion + 1 });
    writeFileSync(markerPath(futurePath), futureRaw);
    const future = gateHarness(futurePath, inputs(true, true));
    const futureIpc = ipcHarness(future.gate);
    expect(() => futureIpc.invoke(ONBOARDING_IPC_CHANNELS.progress, "trusted-event", "preparing")).toThrow("onboarding_version_unsupported");
    expect(readText(futurePath)).toBe(futureRaw);

    const failPath = directory();
    const failing = gateHarness(failPath, inputs(true, true));
    const failingIpc = ipcHarness(failing.gate);
    blockTemporaryFileCreation();
    expect(() => failingIpc.invoke(ONBOARDING_IPC_CHANNELS.voiceLater)).toThrow("onboarding_persist_failed");
    expect(failing.gate.state()).toMatchObject({ gate: "onboarding", persistenceError: "onboarding_persist_failed", recoveryRequired: true });
    expect(existsSync(markerPath(failPath))).toBe(false);
    expect(failingIpc.changed).toHaveBeenCalledTimes(1);
    fsHooks.openSync = null;
    expect(failingIpc.invoke(ONBOARDING_IPC_CHANNELS.voiceLater)).toMatchObject({ gate: "companion", outcome: "voice_later", persistenceError: "" });
    expect(failingIpc.changed).toHaveBeenCalledTimes(2);
  });

  test("unexpected internal errors map to a stable generic code without leaking raw details", () => {
    const raw = "C:\\Users\\Private\\secret-path";
    const fakeGate = {
      progress: () => { throw new Error(raw); },
      complete: () => { throw new Error(raw); },
      voiceLater: () => { throw new Error(raw); }
    };
    const ipc = ipcHarness(fakeGate as never);
    for (const channel of Object.values(ONBOARDING_IPC_CHANNELS)) {
      let caught: Error | undefined;
      try {
        ipc.invoke(channel, "trusted-event", "voice");
      } catch (error) {
        caught = error as Error;
      }
      expect(caught?.message).toBe("onboarding_failed");
      expect(caught?.message).not.toContain("Private");
    }
    expect(ipc.changed).toHaveBeenCalledTimes(3);
  });
});
