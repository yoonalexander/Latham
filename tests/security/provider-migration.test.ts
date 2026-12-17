import { describe, test, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProviderSettings, providerDefaults, providerSettingsVersion, type ProviderSettings } from "../../packages/contracts/src/setup";
import { parseStoredComputerRoute } from "../../packages/contracts/src/computer";
import { ProviderStore } from "../../apps/desktop/src/main/provider-store";

const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from([...Buffer.from(value)].map(byte => byte ^ 0x77)),
  decryptString: (value: Buffer) => Buffer.from([...value].map(byte => byte ^ 0x77)).toString()
};
const directory = () => mkdtempSync(join(tmpdir(), "latham-provider-migration-"));
const { speechProvider: _speechProvider, reasoningProvider: _reasoningProvider, ...legacyDefaults } = providerDefaults;
const stored = (path: string, name = "providers.json") => JSON.parse(readFileSync(join(path, name), "utf8"));
const readBytes = (path: string, name: string) => readFileSync(join(path, name), "utf8");
const computerStore = (overrides: Partial<{ allowed: boolean; route: "cloud" | "local"; uncertain: boolean; agreementVersion: number }> = {}) => ({
  version: 2,
  agreementVersion: overrides.agreementVersion ?? 1,
  options: { allowed: overrides.allowed ?? true, images: false, browserAllowed: false, route: overrides.route ?? "cloud", model: "gemini-3.1-flash-lite" },
  uncertain: overrides.uncertain ?? false,
  deniedApps: ["notepad"],
  deniedOrigins: ["https://www.google.com"]
});

describe("provider contracts", () => {
  test("defaults stay local and deterministic with explicit orthogonal provider IDs", () => {
    expect(providerDefaults).toMatchObject({ mode: "local", speechProvider: "cohere_nano", reasoningProvider: "deterministic" });
    expect(parseProviderSettings(providerDefaults)).toEqual(providerDefaults);
    for (const [speechProvider, reasoningProvider] of [["cohere_nano", "deterministic"], ["cohere_nano", "ollama"], ["cohere_nano", "gemini"], ["whisper_cpp", "ollama"], ["gemini_live", "gemini"], ["managed", "managed"]] as const) {
      expect(parseProviderSettings({ ...providerDefaults, speechProvider, reasoningProvider })).toMatchObject({ speechProvider, reasoningProvider });
    }
  });
  test("strict validation rejects missing, unknown and malformed provider fields", () => {
    expect(() => parseProviderSettings(legacyDefaults)).toThrow("invalid_settings");
    expect(() => parseProviderSettings({ ...providerDefaults, speechProvider: undefined })).toThrow("invalid_settings");
    expect(() => parseProviderSettings({ ...providerDefaults, reasoningProvider: undefined })).toThrow("invalid_settings");
    for (const speechProvider of ["auto", "whisper", "", "GEMINI_LIVE", 1, null]) expect(() => parseProviderSettings({ ...providerDefaults, speechProvider })).toThrow("invalid_speech_provider");
    for (const reasoningProvider of ["none", "cloud", "openai", "", "OLLAMA", 1, null]) expect(() => parseProviderSettings({ ...providerDefaults, reasoningProvider })).toThrow("invalid_reasoning_provider");
    expect(() => parseProviderSettings({ ...providerDefaults, speechProvider: "cohere_nano", reasoningProvider: "ollama", cloudDefault: true })).toThrow("invalid_settings");
  });
  test("v1/v2 migration derives explicit providers from mode, whisper paths and saved reasoning route", () => {
    const paths = { whisperExecutable: "C:\\tools\\whisper-cli.exe", whisperModel: "C:\\models\\ggml-base.en.bin" };
    expect(parseProviderSettings({ ...legacyDefaults, ...paths }, { version: 1 })).toMatchObject({ speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    expect(parseProviderSettings({ ...legacyDefaults }, { version: 1 })).toMatchObject({ speechProvider: "cohere_nano", reasoningProvider: "ollama" });
    expect(parseProviderSettings({ ...legacyDefaults, ...paths }, { version: 1, computerRoute: "cloud" })).toMatchObject({ speechProvider: "whisper_cpp", reasoningProvider: "gemini" });
    expect(parseProviderSettings({ ...legacyDefaults, mode: "cloud" }, { version: 2 })).toMatchObject({ speechProvider: "gemini_live", reasoningProvider: "gemini" });
    expect(parseProviderSettings({ ...legacyDefaults, mode: "managed" }, { version: 2 })).toMatchObject({ speechProvider: "managed", reasoningProvider: "managed" });
    expect(() => parseProviderSettings({ ...legacyDefaults, mode: "cloud" }, { version: 4 as never })).toThrow("unsupported_settings_version");
  });
  test("stored computer route requires a well-formed v2 store", () => {
    expect(parseStoredComputerRoute(computerStore({ route: "cloud" }))).toBe("cloud");
    expect(parseStoredComputerRoute(computerStore({ route: "local" }))).toBe("local");
    for (const value of [null, "cloud", { version: 1, uncertain: false, deniedApps: [], deniedOrigins: [] }, { ...computerStore(), version: 3 }, { ...computerStore(), uncertain: "unknown" }, { ...computerStore(), agreementVersion: 999 }, { ...computerStore(), options: { ...computerStore().options, route: "remote" } }, { ...computerStore({ allowed: true }), agreementVersion: 0 }, { ...computerStore(), options: undefined }]) expect(parseStoredComputerRoute(value)).toBeNull();
  });
});

describe("provider store schema v3 migration", () => {
  test("v1 local store upgrades to v3 preserving consent, uncertainty and DPAPI key", () => {
    const path = directory();
    writeFileSync(join(path, "providers.json"), JSON.stringify({ settings: { ...legacyDefaults, mode: "local", whisperExecutable: "C:\\tools\\whisper-cli.exe", whisperModel: "C:\\models\\ggml-base.en.bin" }, consent: ["https://www.google.com", "https://unreviewed.example", "https://www.google.com"], chromeUncertain: true }));
    writeFileSync(join(path, "provider-key.bin"), encryption.encryptString("EXISTING_V1_KEY_1234567890"));
    const store = new ProviderStore(path, encryption);
    expect(store.locked).toBe(false); expect(store.persistenceError).toBe(""); expect(store.chromeUncertain).toBe(true); expect(store.browser).toBe("chrome"); expect(store.consent).toEqual(["https://www.google.com"]);
    expect(store.settings).toMatchObject({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    expect(store.keyStored).toBe(true); expect(store.key()).toBe("EXISTING_V1_KEY_1234567890");
    const file = stored(path);
    expect(file).toMatchObject({ version: providerSettingsVersion, browser: "chrome", chromeUncertain: true });
    expect(file.settings).toEqual(store.settings);
    expect(file.browserConsent).toEqual({ chrome: ["https://www.google.com"], edge: [] });
    expect(file.consent).toBeUndefined();
  });
  test("v1 local store without whisper paths migrates to cohere_nano and never invents a cloud default", () => {
    const path = directory(); writeFileSync(join(path, "providers.json"), JSON.stringify({ settings: {...legacyDefaults}, consent: [], chromeUncertain: false }));
    const store = new ProviderStore(path, encryption);
    expect(store.locked).toBe(false); expect(store.settings).toMatchObject({ speechProvider: "cohere_nano", reasoningProvider: "ollama" });
    expect(stored(path)).toMatchObject({ version: 3, settings: { speechProvider: "cohere_nano", reasoningProvider: "ollama" } });
  });
  test("v1 local store reads an explicitly saved cloud computer route without rewriting computer.json", () => {
    const path = directory(), rawComputer = JSON.stringify(computerStore({ route: "cloud", uncertain: true }));
    writeFileSync(join(path, "providers.json"), JSON.stringify({ settings: { ...legacyDefaults, whisperExecutable: "C:\\tools\\whisper-cli.exe", whisperModel: "C:\\models\\ggml-base.en.bin" }, consent: ["https://www.google.com"], chromeUncertain: false }));
    writeFileSync(join(path, "computer.json"), rawComputer);
    const store = new ProviderStore(path, encryption);
    expect(store.locked).toBe(false); expect(store.settings.reasoningProvider).toBe("gemini"); expect(store.settings.speechProvider).toBe("whisper_cpp");
    expect(readBytes(path, "computer.json")).toBe(rawComputer);
    expect(stored(path, "computer.json")).toMatchObject({ uncertain: true, deniedApps: ["notepad"], deniedOrigins: ["https://www.google.com"] });
  });
  test("v1 local migration ignores a malformed computer store and leaves it untouched", () => {
    for (const raw of ["{bad", JSON.stringify({ version: 2, options: { route: "cloud" } })]) {
      const path = directory();
      writeFileSync(join(path, "providers.json"), JSON.stringify({ settings: { ...legacyDefaults }, consent: ["https://www.google.com"], chromeUncertain: false }));
      writeFileSync(join(path, "computer.json"), raw);
      const store = new ProviderStore(path, encryption);
      expect(store.locked).toBe(false); expect(store.settings.reasoningProvider).toBe("ollama");
      expect(readBytes(path, "computer.json")).toBe(raw);
      expect(stored(path).version).toBe(3);
    }
  });
  test("v2 cloud store migrates both providers and preserves the saved key", () => {
    const path = directory();
    writeFileSync(join(path, "providers.json"), JSON.stringify({ version: 2, settings: { ...legacyDefaults, mode: "cloud" }, browser: "edge", browserConsent: { chrome: ["https://www.youtube.com"], edge: ["https://www.google.com"] }, chromeUncertain: true }));
    writeFileSync(join(path, "provider-key.bin"), encryption.encryptString("EXISTING_V2_KEY_1234567890"));
    const store = new ProviderStore(path, encryption);
    expect(store.locked).toBe(false); expect(store.settings).toMatchObject({ mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "gemini" });
    expect(store.browser).toBe("edge"); expect(store.consent).toEqual(["https://www.google.com"]); expect(store.chromeUncertain).toBe(true);
    expect(store.key()).toBe("EXISTING_V2_KEY_1234567890");
    const file = stored(path);
    expect(file).toMatchObject({ version: 3, browser: "edge", chromeUncertain: true, browserConsent: { chrome: ["https://www.youtube.com"], edge: ["https://www.google.com"] } });
    expect(file.settings.speechProvider).toBe("gemini_live");
  });
  test("v2 managed store preserves managed credentials and both browser grant sets", () => {
    const path = directory(), credentials = "ENCRYPTED_MANAGED_SESSION_BYTES";
    writeFileSync(join(path, "providers.json"), JSON.stringify({ version: 2, settings: { ...legacyDefaults, mode: "managed" }, browser: "edge", browserConsent: { chrome: ["https://www.youtube.com"], edge: [] }, chromeUncertain: false }));
    writeFileSync(join(path, "managed-session.bin"), credentials);
    const store = new ProviderStore(path, encryption);
    expect(store.locked).toBe(false); expect(store.settings).toMatchObject({ speechProvider: "managed", reasoningProvider: "managed" });
    expect(store.browser).toBe("edge"); expect(store.consent).toEqual([]); expect(readBytes(path, "managed-session.bin")).toBe(credentials);
    expect(stored(path).browserConsent).toEqual({ chrome: ["https://www.youtube.com"], edge: [] });
  });
  test("v3 independent provider settings round-trip without rewrite or data loss", () => {
    const path = directory(), settings: ProviderSettings = { ...providerDefaults, mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "gemini" };
    const raw = JSON.stringify({ version: 3, settings, browser: "edge", browserConsent: { chrome: ["https://www.google.com"], edge: ["https://www.youtube.com"] }, chromeUncertain: true });
    writeFileSync(join(path, "providers.json"), raw);
    const store = new ProviderStore(path, encryption);
    expect(store.locked).toBe(false); expect(store.settings).toEqual(settings); expect(store.browser).toBe("edge"); expect(store.consent).toEqual(["https://www.youtube.com"]); expect(store.chromeUncertain).toBe(true);
    expect(readBytes(path, "providers.json")).toBe(raw);
    store.save({ ...settings, speechProvider: "cohere_nano", reasoningProvider: "ollama" });
    expect(stored(path)).toMatchObject({ version: 3, settings: { mode: "local", speechProvider: "cohere_nano", reasoningProvider: "ollama" }, browser: "edge", chromeUncertain: true });
    expect(() => store.save({ ...settings, speechProvider: "invalid" as never })).toThrow("invalid_speech_provider");
    expect(stored(path).settings.speechProvider).toBe("cohere_nano");
  });
  test("v2 legacy browser consent stays tolerant while migrating allowed origins only", () => {
    const path = directory();
    writeFileSync(join(path, "providers.json"), JSON.stringify({ version: 2, settings: { ...legacyDefaults }, browser: "edge", browserConsent: { chrome: ["https://www.google.com", "https://unreviewed.example", 42, "https://www.google.com"], edge: "not-an-array" }, chromeUncertain: false }));
    const store = new ProviderStore(path, encryption);
    expect(store.locked).toBe(false); expect(store.consent).toEqual([]);
    expect(stored(path).browserConsent).toEqual({ chrome: ["https://www.google.com"], edge: [] });
    const tolerantPath = directory();
    writeFileSync(join(tolerantPath, "providers.json"), JSON.stringify({ version: 2, settings: { ...legacyDefaults }, browser: "chrome", browserConsent: "garbage", chromeUncertain: false }));
    const tolerant = new ProviderStore(tolerantPath, encryption);
    expect(tolerant.locked).toBe(false); expect(tolerant.consent).toEqual([]);
    expect(stored(tolerantPath).browserConsent).toEqual({ chrome: [], edge: [] });
  });
  test("v3 browser consent requires exact fields, arrays and allowed origins and locks without overwrite", () => {
    const malformed = [
      { chrome: [] },
      { edge: [] },
      { chrome: ["https://www.google.com"], edge: [], extra: [] },
      { chrome: "https://www.google.com", edge: [] },
      { chrome: ["https://unreviewed.example"], edge: [] },
      { chrome: [42], edge: [] },
      { chrome: ["https://www.google.com"], edge: null }
    ];
    for (const browserConsent of [undefined, null, [], ...malformed]) {
      const path = directory(), content = JSON.stringify({ version: 3, settings: providerDefaults, browser: "chrome", ...(browserConsent === undefined ? {} : { browserConsent }), chromeUncertain: false });
      writeFileSync(join(path, "providers.json"), content);
      const store = new ProviderStore(path, encryption);
      expect(store.locked).toBe(true); expect(store.chromeUncertain).toBe(true); expect(store.consent).toEqual([]);
      expect(() => store.save()).toThrow("provider_settings_locked");
      expect(readBytes(path, "providers.json")).toBe(content);
    }
    const validPath = directory(), raw = JSON.stringify({ version: 3, settings: providerDefaults, browser: "edge", browserConsent: { chrome: ["https://www.google.com", "https://www.google.com"], edge: ["https://www.youtube.com"] }, chromeUncertain: false });
    writeFileSync(join(validPath, "providers.json"), raw);
    const valid = new ProviderStore(validPath, encryption);
    expect(valid.locked).toBe(false); expect(valid.browser).toBe("edge"); expect(valid.consent).toEqual(["https://www.youtube.com"]);
    valid.browser = "chrome"; expect(valid.consent).toEqual(["https://www.google.com"]); expect(readBytes(validPath, "providers.json")).toBe(raw);
  });
  test("migration write failure reports a recoverable persistence error without altering originals or credentials", () => {
    for (const uncertain of [false, true]) {
      const path = directory(), original = JSON.stringify({ version: 2, settings: { ...legacyDefaults, mode: "cloud" }, browser: "edge", browserConsent: { chrome: ["https://www.youtube.com"], edge: ["https://www.google.com"] }, chromeUncertain: uncertain });
      writeFileSync(join(path, "providers.json"), original);
      writeFileSync(join(path, "provider-key.bin"), encryption.encryptString("MIGRATION_FAILURE_KEY_123456"));
      const blocker = join(path, "providers.json.tmp"); mkdirSync(blocker);
      const store = new ProviderStore(path, encryption);
      expect(store.locked).toBe(false); expect(store.persistenceError).toBe("provider_settings_migration_failed");
      expect(store.settings).toMatchObject({ mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "gemini" });
      expect(store.browser).toBe("edge"); expect(store.consent).toEqual(["https://www.google.com"]); expect(store.chromeUncertain).toBe(uncertain);
      expect(store.keyStored).toBe(true); expect(store.key()).toBe("MIGRATION_FAILURE_KEY_123456");
      expect(readBytes(path, "providers.json")).toBe(original);
      rmSync(blocker, { recursive: true, force: true });
      store.save();
      expect(store.persistenceError).toBe("");
      expect(stored(path)).toMatchObject({ version: 3, settings: { mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "gemini" }, browser: "edge", browserConsent: { chrome: ["https://www.youtube.com"], edge: ["https://www.google.com"] }, chromeUncertain: uncertain });
      expect(store.key()).toBe("MIGRATION_FAILURE_KEY_123456");
      expect(store.consent).toEqual(["https://www.google.com"]);
    }
  });
  test("save write failure sets an explicit persistence error, preserves the original file, and recovers on retry", () => {
    const path = directory(), store = new ProviderStore(path, encryption);
    store.save();
    const original = readBytes(path, "providers.json"), next: ProviderSettings = { ...providerDefaults, speechProvider: "cohere_nano", reasoningProvider: "ollama" };
    const blocker = join(path, "providers.json.tmp"); mkdirSync(blocker);
    expect(() => store.save(next)).toThrow();
    expect(store.persistenceError).toBe("provider_settings_persist_failed");
    expect(store.settings).toEqual(providerDefaults);
    expect(readBytes(path, "providers.json")).toBe(original);
    rmSync(blocker, { recursive: true, force: true });
    store.save(next);
    expect(store.persistenceError).toBe("");
    expect(stored(path)).toMatchObject({ version: 3, settings: next });
  });
  test("future, corrupt, and malformed stores lock without overwrite or clearing uncertainty or keys", () => {
    const cases = [
      JSON.stringify({ version: 4, settings: providerDefaults, browser: "chrome", browserConsent: { chrome: [], edge: [] }, chromeUncertain: false }),
      "{bad",
      JSON.stringify({ version: 3, settings: providerDefaults, browser: "chrome", chromeUncertain: false }),
      JSON.stringify({ version: 3, settings: { ...providerDefaults, speechProvider: "auto" }, browser: "chrome", browserConsent: { chrome: [], edge: [] }, chromeUncertain: false }),
      JSON.stringify({ version: 3, settings: { ...providerDefaults, reasoningProvider: "cloud" }, browser: "chrome", browserConsent: { chrome: [], edge: [] }, chromeUncertain: false }),
      JSON.stringify({ version: 2, settings: { ...legacyDefaults, mode: "cloud" }, browser: "firefox", browserConsent: { chrome: [], edge: [] }, chromeUncertain: false }),
      JSON.stringify({ version: 1, settings: { ...legacyDefaults }, consent: ["https://www.google.com"], chromeUncertain: "unknown" }),
      JSON.stringify([])
    ];
    for (const content of cases) {
      const path = directory();
      writeFileSync(join(path, "providers.json"), content); writeFileSync(join(path, "provider-key.bin"), encryption.encryptString("PRESERVED_LOCKED_KEY_1234567890"));
      const store = new ProviderStore(path, encryption);
      expect(store.locked).toBe(true); expect(store.chromeUncertain).toBe(true); expect(store.consent).toEqual([]);
      expect(() => store.save()).toThrow("provider_settings_locked");
      expect(readBytes(path, "providers.json")).toBe(content);
      expect(store.key()).toBe("PRESERVED_LOCKED_KEY_1234567890");
    }
  });
  test("missing files still recover to local deterministic defaults and fresh saves write schema v3", () => {
    const path = directory(), store = new ProviderStore(path, encryption);
    expect(store.locked).toBe(false); expect(store.settings).toEqual(providerDefaults);
    store.save();
    expect(existsSync(join(path, "providers.json"))).toBe(true);
    expect(stored(path)).toMatchObject({ version: 3, settings: providerDefaults, browser: "chrome", browserConsent: { chrome: [], edge: [] }, chromeUncertain: false });
  });
});
