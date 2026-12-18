import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerDefaults, providerSettingsVersion, type ProviderSettings } from "../../packages/contracts/src/setup";
import { ProviderStore } from "../../apps/desktop/src/main/provider-store";
import { Voice } from "../../apps/desktop/src/main/voice";

const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from([...Buffer.from(value)].map(byte => byte ^ 0x77)),
  decryptString: (value: Buffer) => Buffer.from([...value].map(byte => byte ^ 0x77)).toString()
};
const directory = () => mkdtempSync(join(tmpdir(), "latham-setup-compatibility-"));
const stored = (path: string) => JSON.parse(readFileSync(join(path, "providers.json"), "utf8"));
const audio = (): ArrayBuffer => new Int16Array(1600).fill(1000).buffer;
function localFixture() {
  const path = directory();
  const executable = join(path, "whisper-cli.exe"), model = join(path, "ggml-base.en.bin");
  writeFileSync(executable, "TEST_FIXTURE_NOT_EXECUTED");
  const bytes = Buffer.alloc(1000000); bytes.write("lmgg"); writeFileSync(model, bytes);
  return { executable, model };
}
const managedClient = { ready: vi.fn() };
const managed = managedClient as unknown as ConstructorParameters<typeof Voice>[2];

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("independent provider setup compatibility", () => {
  test("Gemini voice selection preserves independent reasoning and persists through restart", async () => {
    const path = directory(), storage = new ProviderStore(path, encryption), voice = new Voice(storage, () => {});
    voice.save({ ...storage.settings, speechProvider: "gemini_live" });
    expect(storage.settings).toMatchObject({ mode: "local", speechProvider: "gemini_live", reasoningProvider: "deterministic" });
    const file = stored(path);
    expect(file).toMatchObject({ version: providerSettingsVersion, settings: storage.settings });

    const restarted = new ProviderStore(path, encryption);
    expect(restarted.settings).toEqual(storage.settings);
    restarted.setKey("SYNTHETIC_SETUP_COMPATIBILITY_KEY_1234567890");
    const request = vi.fn(async () => Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "open Notepad" }] } }] }));
    vi.stubGlobal("fetch", request);
    const restartedVoice = new Voice(restarted, () => {});
    expect(() => restartedVoice.prepareSession()).not.toThrow();
    const id = restartedVoice.begin();
    await restartedVoice.finish(id, audio());
    expect(restartedVoice.error).toBe("");
    expect(restartedVoice.transcript).toBe("open Notepad");
    expect(request).toHaveBeenCalledOnce();
  });

  test("mode-only saves and Whisper path edits never rewrite the selected providers", () => {
    const path = directory(), fixture = localFixture(), storage = new ProviderStore(path, encryption), voice = new Voice(storage, () => {});
    voice.save({ ...storage.settings, mode: "cloud" });
    expect(storage.settings).toMatchObject({ mode: "cloud", speechProvider: "cohere_nano", reasoningProvider: "deterministic" });

    voice.save({ ...storage.settings, whisperExecutable: fixture.executable, whisperModel: fixture.model });
    expect(storage.settings).toMatchObject({ mode: "cloud", speechProvider: "cohere_nano", reasoningProvider: "deterministic" });
    expect(new ProviderStore(path, encryption).settings).toEqual(storage.settings);

    voice.save({ ...storage.settings, speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    expect(storage.settings).toMatchObject({ mode: "cloud", speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    expect(() => voice.prepareSession()).not.toThrow();
    expect(new ProviderStore(path, encryption).settings).toEqual(storage.settings);
  });

  test("independent providers survive unrelated legacy mode changes and managed readiness remains mandatory", () => {
    const path = directory(), fixture = localFixture(), storage = new ProviderStore(path, encryption), voice = new Voice(storage, () => {}, managed);
    const independent: ProviderSettings = { ...providerDefaults, speechProvider: "whisper_cpp", reasoningProvider: "deterministic", whisperExecutable: fixture.executable, whisperModel: fixture.model };
    voice.save(independent);
    voice.save({ ...storage.settings, mode: "cloud" });
    expect(storage.settings).toMatchObject({ mode: "cloud", speechProvider: "whisper_cpp", reasoningProvider: "deterministic" });
    expect(new ProviderStore(path, encryption).settings).toEqual(storage.settings);

    voice.save({ ...storage.settings, mode: "managed", speechProvider: "managed", reasoningProvider: "managed" });
    expect(storage.settings).toMatchObject({ mode: "managed", speechProvider: "managed", reasoningProvider: "managed" });
    expect(managedClient.ready).toHaveBeenCalled();

    const unsigned = new ProviderStore(directory(), encryption), unsignedVoice = new Voice(unsigned, () => {});
    expect(() => unsignedVoice.save({ ...unsigned.settings, speechProvider: "managed" })).toThrow("managed_sign_in_required");
    expect(unsigned.settings).toEqual(providerDefaults);
  });

  test("invalid provider IPC values reject without changing saved settings or serialized state", () => {
    const path = directory(), storage = new ProviderStore(path, encryption), voice = new Voice(storage, () => {});
    const initial: ProviderSettings = { ...providerDefaults, speechProvider: "cohere_nano", reasoningProvider: "gemini" };
    voice.save(initial);
    const before = readFileSync(join(path, "providers.json"), "utf8");
    for (const value of [
      { ...initial, speechProvider: "cloud" },
      { ...initial, reasoningProvider: "gemini_live" },
      { ...initial, speechProvider: undefined },
      { ...initial, reasoningProvider: undefined },
      { ...initial, reasoningProvider: "managed", extra: true },
    ]) expect(() => voice.save(value)).toThrow();
    expect(storage.settings).toEqual(initial);
    expect(readFileSync(join(path, "providers.json"), "utf8")).toBe(before);
    expect(stored(path).settings).toEqual(initial);
  });
});
