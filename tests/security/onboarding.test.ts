// WP 11.6.1: onboarding contracts, strict marker validation, atomic
// persistence, gating/resume derivation, and legacy-user migration.
import { afterEach, describe, expect, test, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  onboardingVersion,
  parseOnboardingMarker,
  resolveOnboarding,
  type OnboardingMarker
} from "../../packages/contracts/src/onboarding";
import type { SetupState } from "../../packages/contracts/src/setup";
import { OnboardingStore } from "../../apps/desktop/src/main/onboarding-store";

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
  const path = mkdtempSync(join(tmpdir(), "latham-onboarding-"));
  directories.push(path);
  return path;
};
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
const inputs = (agreementAccepted: boolean, speechReady: boolean) => ({ agreementAccepted, speechReady });

describe("onboarding marker contracts", () => {
  test("valid fresh, in-progress, completed, and voice-later markers round-trip with only contract fields", () => {
    const valid = [
      freshMarker(),
      inProgressMarker("welcome", false),
      inProgressMarker("voice"),
      inProgressMarker("preparing"),
      inProgressMarker("microphone"),
      inProgressMarker("ready"),
      inProgressMarker("intelligent-control"),
      completedMarker("completed"),
      completedMarker("voice_later")
    ];
    for (const marker of valid) {
      const parsed = parseOnboardingMarker(marker);
      expect(parsed).toEqual(marker);
      expect(parsed).not.toBe(marker);
      expect(parsed.consent).not.toBe(marker.consent);
      expect(Object.keys(parsed).sort()).toEqual(["consent", "outcome", "status", "step", "version"]);
      expect(Object.keys(parsed.consent)).toEqual(["agreementAcknowledged"]);
    }
  });

  test("future versions are rejected distinctly from malformed markers", () => {
    expect(() => parseOnboardingMarker({ ...completedMarker(), version: 2 })).toThrow("unsupported_onboarding_version");
    expect(() => parseOnboardingMarker({ ...completedMarker(), version: 0 })).toThrow("unsupported_onboarding_version");
    for (const version of ["1", 1.5, null, undefined]) {
      expect(() => parseOnboardingMarker({ ...completedMarker(), version })).toThrow("invalid_onboarding");
    }
  });

  test("strict validation rejects extra fields, secrets, malformed values, and inconsistent states", () => {
    const invalid: unknown[] = [
      null,
      [],
      "onboarding",
      {},
      { ...freshMarker(), extra: true },
      { ...completedMarker(), secret: "sk-never-store" },
      { ...completedMarker(), consent: { agreementAcknowledged: true, readiness: true } },
      { ...completedMarker(), consent: null },
      { ...completedMarker(), consent: [] },
      { ...completedMarker(), consent: { agreementAcknowledged: "true" } },
      { ...freshMarker(), status: "paused" },
      { ...freshMarker(), step: "unknown" },
      { ...freshMarker(), outcome: "completed" },
      { ...inProgressMarker("voice"), outcome: "completed" },
      { ...inProgressMarker("voice"), outcome: "voice_later" },
      { ...inProgressMarker("voice"), step: "complete" },
      { ...inProgressMarker("voice"), consent: { agreementAcknowledged: false } },
      { ...inProgressMarker("preparing"), consent: { agreementAcknowledged: false } },
      { ...completedMarker(), step: "ready" },
      { ...completedMarker(), outcome: null },
      { ...completedMarker("completed"), consent: { agreementAcknowledged: false } },
      { ...freshMarker(), step: "voice" },
      { ...freshMarker(), consent: { agreementAcknowledged: true } }
    ];
    for (const candidate of invalid) expect(() => parseOnboardingMarker(candidate)).toThrow("invalid_onboarding");
  });
});

describe("onboarding gating, resume, and legacy derivation", () => {
  test("fresh installs start at Welcome and never complete from speech readiness alone", () => {
    const fresh = resolveOnboarding(null, inputs(false, false));
    expect(fresh).toEqual({
      state: {
        status: "not_started",
        step: "welcome",
        outcome: null,
        agreementAcknowledged: false,
        gate: "onboarding",
        persistenceError: "",
        recoveryRequired: false
      },
      migration: null
    });
    expect(resolveOnboarding(null, inputs(false, true)).state).toEqual(fresh.state);
    expect(resolveOnboarding(null, inputs(false, true)).migration).toBeNull();
  });

  test("eligible legacy migration retains the onboarding gate until the marker is persisted", () => {
    const resolved = resolveOnboarding(null, inputs(true, true));
    expect(resolved.state).toEqual({
      status: "in_progress",
      step: "voice",
      outcome: null,
      agreementAcknowledged: true,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
    expect(resolved.state.status).not.toBe("completed");
    expect(resolved.migration).toEqual(completedMarker("completed"));
    expect(parseOnboardingMarker(resolved.migration)).toEqual(resolved.migration);
  });

  test("legacy accepted users without ready speech resume at voice provider choice", () => {
    expect(resolveOnboarding(null, inputs(true, false))).toEqual({
      state: {
        status: "in_progress",
        step: "voice",
        outcome: null,
        agreementAcknowledged: true,
        gate: "onboarding",
        persistenceError: "",
        recoveryRequired: false
      },
      migration: null
    });
  });

  test("completed markers require the accepted agreement and support voice-later", () => {
    for (const outcome of ["completed", "voice_later"] as const) {
      const resolved = resolveOnboarding(completedMarker(outcome), inputs(true, false));
      expect(resolved.state).toMatchObject({
        status: "completed",
        step: "complete",
        outcome,
        agreementAcknowledged: true,
        gate: "companion"
      });
      expect(resolved.migration).toBeNull();
    }
    const missingAgreement = resolveOnboarding(completedMarker("completed"), inputs(false, true));
    expect(missingAgreement.state).toEqual({
      status: "not_started",
      step: "welcome",
      outcome: null,
      agreementAcknowledged: false,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
    expect(missingAgreement.migration).toBeNull();
  });

  test("explicit in-progress markers resume only with accepted agreement and speech prerequisites", () => {
    for (const step of ["welcome", "voice"] as const) {
      const marker = inProgressMarker(step, true);
      expect(resolveOnboarding(marker, inputs(true, false)).state).toMatchObject({
        status: "in_progress",
        step,
        outcome: null,
        gate: "onboarding"
      });
    }
    expect(resolveOnboarding(inProgressMarker("welcome", false), inputs(true, false)).state).toMatchObject({
      status: "not_started",
      step: "welcome",
      agreementAcknowledged: false,
      gate: "onboarding"
    });
    for (const step of ["preparing", "microphone", "ready", "intelligent-control"] as const) {
      const marker = inProgressMarker(step);
      expect(resolveOnboarding(marker, inputs(true, true)).state).toMatchObject({
        status: "in_progress",
        step,
        outcome: null,
        agreementAcknowledged: true,
        gate: "onboarding"
      });
      expect(resolveOnboarding(marker, inputs(true, false)).state).toMatchObject({
        status: "in_progress",
        step: "voice",
        outcome: null,
        agreementAcknowledged: true,
        gate: "onboarding"
      });
      expect(resolveOnboarding(marker, inputs(false, true)).state).toMatchObject({
        status: "not_started",
        step: "welcome",
        agreementAcknowledged: false,
        gate: "onboarding"
      });
    }
    const explicitNotStarted = resolveOnboarding(freshMarker(), inputs(true, true));
    expect(explicitNotStarted.state).toEqual({
      status: "not_started",
      step: "welcome",
      outcome: null,
      agreementAcknowledged: false,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
    expect(explicitNotStarted.migration).toBeNull();
    expect(resolveOnboarding(freshMarker(), inputs(true, false)).state.step).toBe("welcome");
  });

  test("explicit in-progress markers with ready speech are never migrated to completion", () => {
    for (const step of ["welcome", "voice", "preparing", "microphone", "ready", "intelligent-control"] as const) {
      const marker = inProgressMarker(step);
      const resolved = resolveOnboarding(marker, inputs(true, true));
      expect(resolved.migration).toBeNull();
      expect(resolved.state).toMatchObject({ status: "in_progress", step, outcome: null, gate: "onboarding" });
    }
  });

  test("corrupt or future markers are never treated as completed even with legacy agreement", () => {
    for (const persistenceError of ["onboarding_corrupt", "onboarding_version_unsupported"] as const) {
      const resolved = resolveOnboarding(completedMarker(), inputs(true, true), { persistenceError, markerUnusable: true });
      expect(resolved).toEqual({
        state: {
          status: "not_started",
          step: "welcome",
          outcome: null,
          agreementAcknowledged: false,
          gate: "onboarding",
          persistenceError,
          recoveryRequired: true
        },
        migration: null
      });
    }
  });

  test("eligible migration with a persistence error retains the onboarding gate", () => {
    const resolved = resolveOnboarding(null, inputs(true, true), { persistenceError: "onboarding_persist_failed" });
    expect(resolved.migration).toEqual(completedMarker("completed"));
    expect(resolved.state).toEqual({
      status: "in_progress",
      step: "voice",
      outcome: null,
      agreementAcknowledged: true,
      gate: "onboarding",
      persistenceError: "onboarding_persist_failed",
      recoveryRequired: true
    });
  });
});

describe("onboarding store persistence and migration", () => {
  test("fresh store exposes only the safe SetupState projection and repeated reads create no files", () => {
    const path = directory();
    const store = new OnboardingStore(path);
    const state: SetupState["onboarding"] = store.state(inputs(false, false));
    expect(state).toEqual({
      status: "not_started",
      step: "welcome",
      outcome: null,
      agreementAcknowledged: false,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
    expect(Object.keys(state).sort()).toEqual([
      "agreementAcknowledged",
      "gate",
      "outcome",
      "persistenceError",
      "recoveryRequired",
      "status",
      "step"
    ]);
    // Repeated reads, even with legacy-eligible inputs, must remain side-effect
    // free: migration requires the explicit refreshLegacy operation.
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(store.state(inputs(true, true))).toMatchObject({
        status: "in_progress",
        step: "voice",
        outcome: null,
        agreementAcknowledged: true,
        gate: "onboarding"
      });
    }
    expect(store.persistenceError).toBe("");
    expect(existsSync(join(path, "onboarding.json"))).toBe(false);
    expect(readdirSync(path)).toEqual([]);
  });

  test("save writes only the validated minimal marker atomically and preserves unrelated files", () => {
    const path = directory();
    writeFileSync(join(path, "providers.json"), "{\"version\":3}");
    writeFileSync(join(path, "computer.json"), "{\"version\":2}");
    writeFileSync(join(path, "provider-key.bin"), Buffer.from([1, 2, 3]));
    writeFileSync(join(path, "unrelated.txt"), "keep-me");
    const store = new OnboardingStore(path);
    const marker = inProgressMarker("microphone");
    expect(store.save(marker)).toEqual(marker);
    expect(JSON.parse(readText(path))).toEqual(marker);
    expect(readText(path)).toBe(JSON.stringify(marker) + "\n");
    expect(existsSync(join(path, "onboarding.json.tmp"))).toBe(false);
    expect(readText(path, "providers.json")).toBe("{\"version\":3}");
    expect(readText(path, "computer.json")).toBe("{\"version\":2}");
    expect(readFileSync(join(path, "provider-key.bin"))).toEqual(Buffer.from([1, 2, 3]));
    expect(readText(path, "unrelated.txt")).toBe("keep-me");
    expect(store.state(inputs(true, true)).step).toBe("microphone");
  });

  test("valid stored markers are read without rewriting formatting or touching unrelated files", () => {
    const path = directory();
    const raw = "{\n  \"version\": 1,\n  \"status\": \"in_progress\",\n  \"step\": \"voice\",\n  \"outcome\": null,\n  \"consent\": { \"agreementAcknowledged\": true }\n}\n";
    writeFileSync(join(path, "onboarding.json"), raw);
    writeFileSync(join(path, "providers.json"), "{\"untouched\":true}");
    const store = new OnboardingStore(path);
    expect(store.state(inputs(true, false)).step).toBe("voice");
    expect(readText(path)).toBe(raw);
    expect(readText(path, "providers.json")).toBe("{\"untouched\":true}");
  });

  test("corrupt, malformed, oversized, secret-bearing, and future markers stay untouched and fail closed", () => {
    const future = JSON.stringify({ ...completedMarker(), version: onboardingVersion + 1 });
    const cases: Array<{ content: string; error: string }> = [
      { content: "{bad", error: "onboarding_corrupt" },
      { content: "", error: "onboarding_corrupt" },
      { content: "[]", error: "onboarding_corrupt" },
      { content: JSON.stringify({ ...completedMarker(), extra: "secret" }), error: "onboarding_corrupt" },
      { content: JSON.stringify({ ...completedMarker(), consent: { agreementAcknowledged: false } }), error: "onboarding_corrupt" },
      { content: JSON.stringify({ ...completedMarker(), transcript: "private speech" }), error: "onboarding_corrupt" },
      { content: "x".repeat(5000), error: "onboarding_corrupt" },
      { content: future, error: "onboarding_version_unsupported" }
    ];
    for (const { content, error } of cases) {
      const path = directory();
      writeFileSync(join(path, "onboarding.json"), content);
      writeFileSync(join(path, "note.txt"), "unrelated");
      const store = new OnboardingStore(path);
      expect(store.persistenceError).toBe(error);
      expect(store.state(inputs(true, true))).toEqual({
        status: "not_started",
        step: "welcome",
        outcome: null,
        agreementAcknowledged: false,
        gate: "onboarding",
        persistenceError: error,
        recoveryRequired: true
      });
      expect(() => store.save(completedMarker("voice_later"))).toThrow(error);
      expect(() => store.refreshLegacy(inputs(true, true))).not.toThrow();
      expect(readText(path)).toBe(content);
      expect(readText(path, "note.txt")).toBe("unrelated");
      expect(existsSync(join(path, "onboarding.json.tmp"))).toBe(false);
    }
  });

  test("write failures preserve the previous file, expose a stable error, and recover on retry", () => {
    const path = directory();
    writeFileSync(join(path, "unrelated.txt"), "keep-me");
    const store = new OnboardingStore(path);
    const first = inProgressMarker("voice");
    store.save(first);
    const original = readText(path);
    blockTemporaryFileCreation();
    expect(() => store.save(inProgressMarker("microphone"))).toThrow("onboarding_persist_failed");
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    expect(readText(path)).toBe(original);
    expect(readText(path, "unrelated.txt")).toBe("keep-me");
    expect(store.state(inputs(true, false))).toMatchObject({
      step: "voice",
      persistenceError: "onboarding_persist_failed",
      recoveryRequired: true
    });
    fsHooks.openSync = null;
    const next = inProgressMarker("microphone");
    expect(store.save(next)).toEqual(next);
    expect(store.persistenceError).toBe("");
    expect(JSON.parse(readText(path))).toEqual(next);
    expect(readText(path, "unrelated.txt")).toBe("keep-me");
    expect(existsSync(join(path, "onboarding.json.tmp"))).toBe(false);
  });

  test("legacy migration persists only a completed marker and never mutates providers, credentials, or permissions", () => {
    const path = directory();
    const providers = JSON.stringify({ version: 3, settings: { speechProvider: "gemini_live", reasoningProvider: "deterministic" }, browser: "chrome", browserConsent: { chrome: ["https://www.google.com"], edge: [] }, chromeUncertain: false });
    const computer = JSON.stringify({ version: 2, agreementVersion: 1, options: { allowed: false, images: false, browserAllowed: false, route: "local", model: "qwen2.5:1.5b" }, uncertain: false, deniedApps: [], deniedOrigins: [] });
    writeFileSync(join(path, "providers.json"), providers);
    writeFileSync(join(path, "computer.json"), computer);
    writeFileSync(join(path, "provider-key.bin"), Buffer.from([9, 8, 7]));
    const store = new OnboardingStore(path);
    expect(store.state(inputs(true, true))).toMatchObject({ status: "in_progress", gate: "onboarding" });
    store.refreshLegacy(inputs(true, true));
    expect(store.state(inputs(true, true))).toEqual({
      status: "completed",
      step: "complete",
      outcome: "completed",
      agreementAcknowledged: true,
      gate: "companion",
      persistenceError: "",
      recoveryRequired: false
    });
    expect(JSON.parse(readText(path))).toEqual(completedMarker("completed"));
    expect(readText(path, "providers.json")).toBe(providers);
    expect(readText(path, "computer.json")).toBe(computer);
    expect(readFileSync(join(path, "provider-key.bin"))).toEqual(Buffer.from([9, 8, 7]));
    expect(readdirSync(path).sort()).toEqual(["computer.json", "onboarding.json", "provider-key.bin", "providers.json"]);
  });

  test("initially ineligible legacy users persist progress and cannot silently complete when speech becomes ready", () => {
    const path = directory();
    writeFileSync(join(path, "providers.json"), "{\"version\":3}");
    const store = new OnboardingStore(path);
    store.refreshLegacy(inputs(true, false));
    expect(JSON.parse(readText(path))).toEqual(inProgressMarker("voice"));
    expect(readText(path, "providers.json")).toBe("{\"version\":3}");
    expect(store.state(inputs(true, false))).toEqual({
      status: "in_progress",
      step: "voice",
      outcome: null,
      agreementAcknowledged: true,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
    // Provider configuration arrives later and the app restarts with speech
    // ready. The explicit progress marker must keep onboarding active.
    const restarted = new OnboardingStore(path);
    restarted.refreshLegacy(inputs(true, true));
    expect(restarted.state(inputs(true, true))).toEqual({
      status: "in_progress",
      step: "voice",
      outcome: null,
      agreementAcknowledged: true,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
    expect(JSON.parse(readText(path))).toEqual(inProgressMarker("voice"));
    expect(readText(path, "providers.json")).toBe("{\"version\":3}");
  });

  test("fresh installs persist not_started on startup so later acceptance and speech readiness never auto-complete", () => {
    const path = directory();
    const store = new OnboardingStore(path);
    store.refreshLegacy(inputs(false, false));
    expect(JSON.parse(readText(path))).toEqual(freshMarker());
    const restarted = new OnboardingStore(path);
    restarted.refreshLegacy(inputs(true, true));
    expect(restarted.state(inputs(true, true))).toEqual({
      status: "not_started",
      step: "welcome",
      outcome: null,
      agreementAcknowledged: false,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
    expect(JSON.parse(readText(path))).toEqual(freshMarker());
  });

  test("explicit in-progress markers with ready speech stay byte-for-byte unchanged on reads and startup", () => {
    for (const step of ["welcome", "voice", "preparing", "microphone", "ready", "intelligent-control"] as const) {
      const path = directory();
      const marker = inProgressMarker(step);
      const raw = "{\n  " + JSON.stringify(marker).slice(1, -1).replaceAll(",", ",\n  ") + "\n}\n";
      writeFileSync(join(path, "onboarding.json"), raw);
      const store = new OnboardingStore(path);
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(store.state(inputs(true, true))).toMatchObject({
          status: "in_progress",
          step,
          outcome: null,
          agreementAcknowledged: true,
          gate: "onboarding",
          persistenceError: "",
          recoveryRequired: false
        });
      }
      store.refreshLegacy(inputs(true, true));
      expect(readText(path)).toBe(raw);
      expect(existsSync(join(path, "onboarding.json.tmp"))).toBe(false);
    }
  });

  test("previously persisted completion markers remain valid and unlock the companion gate", () => {
    for (const outcome of ["completed", "voice_later"] as const) {
      const path = directory();
      const raw = JSON.stringify(completedMarker(outcome)) + "\n";
      writeFileSync(join(path, "onboarding.json"), raw);
      const store = new OnboardingStore(path);
      expect(store.state(inputs(true, false))).toEqual({
        status: "completed",
        step: "complete",
        outcome,
        agreementAcknowledged: true,
        gate: "companion",
        persistenceError: "",
        recoveryRequired: false
      });
      expect(store.state(inputs(false, false))).toMatchObject({ status: "not_started", step: "welcome", gate: "onboarding" });
      store.refreshLegacy(inputs(true, true));
      expect(readText(path)).toBe(raw);
      expect(store.state(inputs(true, true))).toEqual({
        status: "completed",
        step: "complete",
        outcome,
        agreementAcknowledged: true,
        gate: "companion",
        persistenceError: "",
        recoveryRequired: false
      });
    }
  });

  test("completion markers missing live agreement resume setup without rewriting the marker", () => {
    const path = directory();
    const raw = JSON.stringify(completedMarker("voice_later")) + "\n";
    writeFileSync(join(path, "onboarding.json"), raw);
    const store = new OnboardingStore(path);
    store.refreshLegacy(inputs(false, true));
    expect(store.state(inputs(false, true))).toMatchObject({
      status: "not_started",
      step: "welcome",
      outcome: null,
      agreementAcknowledged: false,
      gate: "onboarding"
    });
    expect(readText(path)).toBe(raw);
  });

  test("legacy migration persistence failure is recoverable without touching legacy files", () => {
    const path = directory();
    writeFileSync(join(path, "providers.json"), "{\"legacy\":true}");
    const store = new OnboardingStore(path);
    blockTemporaryFileCreation();
    expect(() => store.refreshLegacy(inputs(true, true))).not.toThrow();
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    expect(existsSync(join(path, "onboarding.json"))).toBe(false);
    expect(readText(path, "providers.json")).toBe("{\"legacy\":true}");
    expect(store.state(inputs(true, true))).toMatchObject({
      status: "in_progress",
      step: "voice",
      outcome: null,
      agreementAcknowledged: true,
      gate: "onboarding",
      persistenceError: "onboarding_persist_failed",
      recoveryRequired: true
    });
    fsHooks.openSync = null;
    store.refreshLegacy(inputs(true, true));
    expect(store.persistenceError).toBe("");
    expect(JSON.parse(readText(path))).toEqual(completedMarker("completed"));
    expect(readText(path, "providers.json")).toBe("{\"legacy\":true}");
    expect(store.state(inputs(true, true))).toEqual({
      status: "completed",
      step: "complete",
      outcome: "completed",
      agreementAcknowledged: true,
      gate: "companion",
      persistenceError: "",
      recoveryRequired: false
    });
  });

  test("failed initial fresh marker persistence cannot upgrade to completion after agreement and speech become ready", () => {
    const path = directory();
    const store = new OnboardingStore(path);
    blockTemporaryFileCreation();
    store.refreshLegacy(inputs(false, false));
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    expect(existsSync(join(path, "onboarding.json"))).toBe(false);
    // Ordinary state reads stay side-effect free even while prerequisites change.
    expect(store.state(inputs(true, true))).toMatchObject({
      status: "in_progress",
      step: "voice",
      gate: "onboarding",
      persistenceError: "onboarding_persist_failed",
      recoveryRequired: true
    });
    expect(existsSync(join(path, "onboarding.json"))).toBe(false);
    fsHooks.openSync = null;
    store.refreshLegacy(inputs(true, true));
    expect(store.persistenceError).toBe("");
    expect(JSON.parse(readText(path))).toEqual(freshMarker());
    expect(store.state(inputs(true, true))).toEqual({
      status: "not_started",
      step: "welcome",
      outcome: null,
      agreementAcknowledged: false,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
  });

  test("failed initial voice-choice marker persistence cannot upgrade to completion when speech becomes ready", () => {
    const path = directory();
    const store = new OnboardingStore(path);
    blockTemporaryFileCreation();
    store.refreshLegacy(inputs(true, false));
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    expect(existsSync(join(path, "onboarding.json"))).toBe(false);
    expect(store.state(inputs(true, false))).toMatchObject({
      status: "in_progress",
      step: "voice",
      agreementAcknowledged: true,
      gate: "onboarding",
      persistenceError: "onboarding_persist_failed",
      recoveryRequired: true
    });
    fsHooks.openSync = null;
    store.refreshLegacy(inputs(true, true));
    expect(store.persistenceError).toBe("");
    expect(JSON.parse(readText(path))).toEqual(inProgressMarker("voice"));
    expect(store.state(inputs(true, true))).toEqual({
      status: "in_progress",
      step: "voice",
      outcome: null,
      agreementAcknowledged: true,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
  });

  test("live agreement revocation before retry prevents silent legacy completion", () => {
    const path = directory();
    const store = new OnboardingStore(path);
    blockTemporaryFileCreation();
    store.refreshLegacy(inputs(true, true));
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    // Revocation while persistence is still blocked downgrades the retained
    // classification for the lifetime of this store.
    store.refreshLegacy(inputs(false, true));
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    fsHooks.openSync = null;
    // Re-accepting agreement later cannot upgrade the retry to completion.
    store.refreshLegacy(inputs(true, true));
    expect(store.persistenceError).toBe("");
    expect(JSON.parse(readText(path))).toEqual(freshMarker());
    expect(store.state(inputs(true, true))).toEqual({
      status: "not_started",
      step: "welcome",
      outcome: null,
      agreementAcknowledged: false,
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
  });

  test("lost speech readiness before retry downgrades eligible legacy migration to voice choice", () => {
    const path = directory();
    const store = new OnboardingStore(path);
    blockTemporaryFileCreation();
    store.refreshLegacy(inputs(true, true));
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    fsHooks.openSync = null;
    store.refreshLegacy(inputs(true, false));
    expect(store.persistenceError).toBe("");
    expect(JSON.parse(readText(path))).toEqual(inProgressMarker("voice"));
    expect(store.state(inputs(true, false))).toMatchObject({
      status: "in_progress",
      step: "voice",
      gate: "onboarding",
      persistenceError: "",
      recoveryRequired: false
    });
  });

  test("valid markers at the exact size limit load correctly through short reads", () => {
    const path = directory();
    const marker = inProgressMarker("microphone");
    const compact = JSON.stringify(marker);
    const raw = compact + " ".repeat(4096 - Buffer.byteLength(compact));
    expect(Buffer.byteLength(raw)).toBe(4096);
    writeFileSync(join(path, "onboarding.json"), raw);
    fsHooks.readSync = (actual, fd, buffer, offset, length, position) =>
      actual.readSync(fd, buffer, offset, Math.min(length, 3), position);
    const store = new OnboardingStore(path);
    expect(store.persistenceError).toBe("");
    expect(store.state(inputs(true, true))).toMatchObject({
      status: "in_progress",
      step: "microphone",
      outcome: null,
      gate: "onboarding"
    });
    expect(readText(path)).toBe(raw);
  });

  test("markers one byte over the limit are rejected as corrupt and left unchanged", () => {
    const path = directory();
    const compact = JSON.stringify(completedMarker());
    const raw = compact + " ".repeat(4097 - Buffer.byteLength(compact));
    expect(Buffer.byteLength(raw)).toBe(4097);
    writeFileSync(join(path, "onboarding.json"), raw);
    const store = new OnboardingStore(path);
    expect(store.persistenceError).toBe("onboarding_corrupt");
    expect(store.state(inputs(true, true))).toEqual({
      status: "not_started",
      step: "welcome",
      outcome: null,
      agreementAcknowledged: false,
      gate: "onboarding",
      persistenceError: "onboarding_corrupt",
      recoveryRequired: true
    });
    expect(readText(path)).toBe(raw);
    expect(() => store.save(completedMarker())).toThrow("onboarding_corrupt");
    expect(() => store.refreshLegacy(inputs(true, true))).not.toThrow();
    expect(readText(path)).toBe(raw);
    expect(existsSync(join(path, "onboarding.json.tmp"))).toBe(false);
  });

  test("marker loading enforces the 4097-byte bounded read instead of reading the whole file", () => {
    const path = directory();
    const raw = "x".repeat(20000);
    writeFileSync(join(path, "onboarding.json"), raw);
    const requested: number[] = [];
    let bytesRead = 0;
    fsHooks.readSync = (actual, fd, buffer, offset, length, position) => {
      requested.push(length);
      const count = actual.readSync(fd, buffer, offset, length, position);
      bytesRead += count;
      return count;
    };
    const store = new OnboardingStore(path);
    expect(store.persistenceError).toBe("onboarding_corrupt");
    expect(requested).toEqual([4097]);
    expect(bytesRead).toBe(4097);
    expect(readText(path)).toBe(raw);
  });

  test("missing markers are distinct from unreadable markers", () => {
    const missingPath = directory();
    const missing = new OnboardingStore(missingPath);
    expect(missing.persistenceError).toBe("");
    expect(missing.state(inputs(false, false))).toMatchObject({
      status: "not_started",
      step: "welcome",
      persistenceError: "",
      recoveryRequired: false
    });
    expect(existsSync(join(missingPath, "onboarding.json"))).toBe(false);

    const unreadablePath = directory();
    const markerPath = join(unreadablePath, "onboarding.json");
    const raw = JSON.stringify(completedMarker("voice_later")) + "\n";
    writeFileSync(markerPath, raw);
    fsHooks.openSync = (_actual, path) => {
      if (path === markerPath) throw Object.assign(new Error("injected_unreadable"), { code: "EACCES" });
      throw Object.assign(new Error("unexpected_open"), { code: "EIO" });
    };
    const unreadable = new OnboardingStore(unreadablePath);
    expect(unreadable.persistenceError).toBe("onboarding_corrupt");
    expect(unreadable.state(inputs(true, true))).toEqual({
      status: "not_started",
      step: "welcome",
      outcome: null,
      agreementAcknowledged: false,
      gate: "onboarding",
      persistenceError: "onboarding_corrupt",
      recoveryRequired: true
    });
    expect(readText(unreadablePath)).toBe(raw);
    expect(() => unreadable.save(completedMarker())).toThrow("onboarding_corrupt");
    expect(() => unreadable.refreshLegacy(inputs(true, true))).not.toThrow();
    expect(readText(unreadablePath)).toBe(raw);
    expect(existsSync(join(unreadablePath, "onboarding.json.tmp"))).toBe(false);
  });

  test("read failures always close the opened descriptor and preserve marker contents", () => {
    const path = directory();
    const markerPath = join(path, "onboarding.json");
    const raw = JSON.stringify(completedMarker()) + "\n";
    writeFileSync(markerPath, raw);
    let opened = 0;
    let closed = 0;
    let openedFd: number | null = null;
    let closedFd: number | null = null;
    fsHooks.openSync = (actual, filePath, flags) => {
      const fd = actual.openSync(filePath, flags);
      if (filePath === markerPath) {
        opened += 1;
        openedFd = fd;
      }
      return fd;
    };
    fsHooks.readSync = () => {
      throw Object.assign(new Error("injected_read_failure"), { code: "EIO" });
    };
    fsHooks.closeSync = (actual, fd) => {
      if (fd === openedFd) {
        closed += 1;
        closedFd = fd;
      }
      actual.closeSync(fd);
    };
    const store = new OnboardingStore(path);
    expect(opened).toBe(1);
    expect(closed).toBe(1);
    expect(closedFd).toBe(openedFd);
    expect(store.persistenceError).toBe("onboarding_corrupt");
    expect(readText(path)).toBe(raw);
    expect(store.state(inputs(true, true))).toMatchObject({
      status: "not_started",
      step: "welcome",
      gate: "onboarding",
      persistenceError: "onboarding_corrupt",
      recoveryRequired: true
    });
  });

  test("pre-existing temporary file is never overwritten or deleted", () => {
    const path = directory();
    writeFileSync(join(path, "onboarding.json.tmp"), "pre-existing temp data");
    const store = new OnboardingStore(path);
    const marker = inProgressMarker("microphone");
    expect(store.save(marker)).toEqual(marker);
    expect(readText(path, "onboarding.json.tmp")).toBe("pre-existing temp data");
    expect(JSON.parse(readText(path))).toEqual(marker);
    expect(readdirSync(path).sort()).toEqual(["onboarding.json", "onboarding.json.tmp"]);
  });

  test("exclusive temp creation retries with a unique name on collision and applies restrictive mode", () => {
    const path = directory();
    const attempted: string[] = [];
    const modes: Array<number | undefined> = [];
    fsHooks.openSync = (actual, filePath, flags, mode) => {
      if (flags === "wx") {
        attempted.push(filePath);
        modes.push(mode);
        if (attempted.length === 1) {
          writeFileSync(filePath, "collision-owner");
          throw Object.assign(new Error("injected_collision"), { code: "EEXIST" });
        }
      }
      return mode === undefined ? actual.openSync(filePath, flags) : actual.openSync(filePath, flags, mode);
    };
    const store = new OnboardingStore(path);
    const marker = inProgressMarker("voice");
    expect(store.save(marker)).toEqual(marker);
    expect(attempted).toHaveLength(2);
    expect(attempted[0]).not.toBe(attempted[1]);
    expect(attempted.every(candidate => candidate.startsWith(path))).toBe(true);
    expect(modes).toEqual([0o600, 0o600]);
    expect(readText(path)).toBe(JSON.stringify(marker) + "\n");
    const collisionName = basename(attempted[0]!);
    expect(readText(path, collisionName)).toBe("collision-owner");
    expect(readdirSync(path).sort()).toEqual(["onboarding.json", collisionName].sort());
  });

  test("repeated temp collisions fail safely within the bounded retry limit", () => {
    const path = directory();
    writeFileSync(join(path, "onboarding.json.tmp"), "existing temp");
    const attempted: string[] = [];
    fsHooks.openSync = (actual, filePath, flags, mode) => {
      if (flags === "wx") {
        attempted.push(filePath);
        throw Object.assign(new Error("injected_collision"), { code: "EEXIST" });
      }
      return mode === undefined ? actual.openSync(filePath, flags) : actual.openSync(filePath, flags, mode);
    };
    const store = new OnboardingStore(path);
    expect(() => store.save(inProgressMarker("voice"))).toThrow("onboarding_persist_failed");
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    expect(attempted.length).toBeGreaterThan(1);
    expect(attempted.length).toBeLessThanOrEqual(8);
    expect(new Set(attempted).size).toBe(attempted.length);
    expect(readText(path, "onboarding.json.tmp")).toBe("existing temp");
    expect(readdirSync(path)).toEqual(["onboarding.json.tmp"]);
  });

  test("write failure cleans only the owned temp file, preserves the marker, and closes the descriptor", () => {
    const path = directory();
    const store = new OnboardingStore(path);
    store.save(inProgressMarker("voice"));
    const originalRaw = readText(path);
    writeFileSync(join(path, "onboarding.json.tmp"), "keep temp");
    const tempPaths: string[] = [];
    let ownedFd: number | null = null;
    let closeCount = 0;
    fsHooks.openSync = (actual, filePath, flags, mode) => {
      const fd = mode === undefined ? actual.openSync(filePath, flags) : actual.openSync(filePath, flags, mode);
      if (flags === "wx") {
        tempPaths.push(filePath);
        ownedFd = fd;
      }
      return fd;
    };
    fsHooks.writeSync = () => {
      throw Object.assign(new Error("injected_write_failure"), { code: "ENOSPC" });
    };
    fsHooks.closeSync = (actual, fd) => {
      if (fd === ownedFd) closeCount += 1;
      actual.closeSync(fd);
    };
    expect(() => store.save(inProgressMarker("microphone"))).toThrow("onboarding_persist_failed");
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    expect(tempPaths).toHaveLength(1);
    expect(closeCount).toBe(1);
    expect(existsSync(tempPaths[0]!)).toBe(false);
    expect(readText(path)).toBe(originalRaw);
    expect(readText(path, "onboarding.json.tmp")).toBe("keep temp");
    expect(readdirSync(path).sort()).toEqual(["onboarding.json", "onboarding.json.tmp"]);
  });

  test("rename failure cleans only the owned temp file and preserves markers and unrelated files", () => {
    const path = directory();
    writeFileSync(join(path, "providers.json"), "{\"provider\":true}");
    writeFileSync(join(path, "computer.json"), "{\"permissions\":true}");
    writeFileSync(join(path, "provider-key.bin"), Buffer.from([4, 5, 6]));
    const store = new OnboardingStore(path);
    store.save(inProgressMarker("voice"));
    const originalRaw = readText(path);
    writeFileSync(join(path, "onboarding.json.tmp"), "preexisting temp");
    const tempPaths: string[] = [];
    let ownedFd: number | null = null;
    let closeCount = 0;
    fsHooks.openSync = (actual, filePath, flags, mode) => {
      const fd = mode === undefined ? actual.openSync(filePath, flags) : actual.openSync(filePath, flags, mode);
      if (flags === "wx") {
        tempPaths.push(filePath);
        ownedFd = fd;
      }
      return fd;
    };
    fsHooks.closeSync = (actual, fd) => {
      if (fd === ownedFd) closeCount += 1;
      actual.closeSync(fd);
    };
    fsHooks.renameSync = () => {
      throw Object.assign(new Error("injected_rename_failure"), { code: "EIO" });
    };
    expect(() => store.save(inProgressMarker("microphone"))).toThrow("onboarding_persist_failed");
    expect(store.persistenceError).toBe("onboarding_persist_failed");
    expect(tempPaths).toHaveLength(1);
    expect(closeCount).toBe(1);
    expect(existsSync(tempPaths[0]!)).toBe(false);
    expect(readText(path)).toBe(originalRaw);
    expect(readText(path, "onboarding.json.tmp")).toBe("preexisting temp");
    expect(readText(path, "providers.json")).toBe("{\"provider\":true}");
    expect(readText(path, "computer.json")).toBe("{\"permissions\":true}");
    expect(readFileSync(join(path, "provider-key.bin"))).toEqual(Buffer.from([4, 5, 6]));
    expect(readdirSync(path).sort()).toEqual([
      "computer.json",
      "onboarding.json",
      "onboarding.json.tmp",
      "provider-key.bin",
      "providers.json"
    ]);
  });

  test("persistence, migration, and state derivation make no network calls", () => {
    const path = directory();
    const fetchSpy = vi.fn(async () => { throw new Error("unexpected_network"); });
    vi.stubGlobal("fetch", fetchSpy);
    const store = new OnboardingStore(path);
    store.state(inputs(false, false));
    store.save(inProgressMarker("ready"));
    store.refreshLegacy(inputs(true, true));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(readText(path, "onboarding.json")).toBeTruthy();
  });
});
