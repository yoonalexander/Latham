import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerDefaults, providerSettingsVersion, resolveLegacyModeSettings, selectLegacyMode, type ProviderSettings } from "../../packages/contracts/src/setup";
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

afterEach(() => vi.unstubAllGlobals());

describe("mode-based setup compatibility bridge", () => {
  test("fresh quick setup with Gemini updates and persists explicit providers", async () => {
    const path = directory(), storage = new ProviderStore(path, encryption), voice = new Voice(storage, () => {});
    expect(storage.settings).toEqual(providerDefaults);
    voice.save(selectLegacyMode(storage.settings, "cloud"));
    expect(storage.settings).toMatchObject({ mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "gemini" });
    const file = stored(path);
    expect(file).toMatchObject({ version: providerSettingsVersion, settings: storage.settings });
    expect(file.settings).toMatchObject({ mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "gemini" });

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

  test("direct legacy mode-only save maps providers, while explicit provider changes are preserved", () => {
    const path = directory(), storage = new ProviderStore(path, encryption), voice = new Voice(storage, () => {});
    voice.save({ ...storage.settings, mode: "cloud" });
    expect(storage.settings).toMatchObject({ mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "gemini" });

    const explicitPath = directory(), explicitStore = new ProviderStore(explicitPath, encryption), explicitVoice = new Voice(explicitStore, () => {});
    const explicit: ProviderSettings = { ...providerDefaults, mode: "cloud", speechProvider: "whisper_cpp", reasoningProvider: "gemini" };
    explicitVoice.save(explicit);
    expect(explicitStore.settings).toMatchObject(explicit);
    expect(new ProviderStore(explicitPath, encryption).settings).toEqual(explicit);
  });

  test("fresh local setup with whisper paths and existing mode switching update both explicit providers", async () => {
    const path = directory(), fixture = localFixture(), storage = new ProviderStore(path, encryption), voice = new Voice(storage, () => {}, managed);
    voice.save({ ...storage.settings, whisperExecutable: fixture.executable, whisperModel: fixture.model });
    expect(storage.settings).toMatchObject({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    expect(new ProviderStore(path, encryption).settings).toEqual(storage.settings);

    voice.save({ ...storage.settings, mode: "cloud" });
    expect(storage.settings).toMatchObject({ mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "gemini" });
    voice.save({ ...storage.settings, mode: "managed" });
    expect(storage.settings).toMatchObject({ mode: "managed", speechProvider: "managed", reasoningProvider: "managed" });
    expect(managedClient.ready).toHaveBeenCalled();

    voice.save({ ...storage.settings, mode: "local" });
    expect(storage.settings).toMatchObject({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    expect(() => voice.prepareSession()).not.toThrow();
    expect(stored(path).settings.speechProvider).toBe("whisper_cpp");
  });

  test("Gemini-to-local switching followed by valid Whisper paths activates local Whisper", () => {
    const path = directory(), fixture = localFixture(), storage = new ProviderStore(path, encryption), voice = new Voice(storage, () => {});
    voice.save({ ...storage.settings, mode: "cloud" });
    expect(storage.settings).toMatchObject({ mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "gemini" });
    voice.save({ ...storage.settings, mode: "local" });
    expect(storage.settings).toMatchObject({ mode: "local", speechProvider: "cohere_nano", reasoningProvider: "ollama" });

    const configured = resolveLegacyModeSettings({ ...storage.settings, whisperExecutable: fixture.executable, whisperModel: fixture.model }, storage.settings);
    expect(configured).toMatchObject({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    voice.save(configured);
    expect(storage.settings).toMatchObject({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    expect(new ProviderStore(path, encryption).settings).toEqual(storage.settings);
    expect(() => voice.prepareSession()).not.toThrow();

    const unsavedPath = directory(), unsaved = new ProviderStore(unsavedPath, encryption), unsavedVoice = new Voice(unsaved, () => {});
    unsavedVoice.save({ ...unsaved.settings, mode: "cloud" });
    const localDraft = selectLegacyMode(unsaved.settings, "local");
    const withPaths = resolveLegacyModeSettings({ ...localDraft, whisperExecutable: fixture.executable, whisperModel: fixture.model }, unsaved.settings);
    expect(withPaths).toMatchObject({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    unsavedVoice.save(withPaths);
    expect(unsaved.settings).toMatchObject({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    expect(() => unsavedVoice.prepareSession()).not.toThrow();
  });

  test("independently selected providers are preserved across saves and unrelated mode switches", () => {
    const path = directory(), fixture = localFixture(), storage = new ProviderStore(path, encryption), voice = new Voice(storage, () => {});
    const independent: ProviderSettings = { ...providerDefaults, speechProvider: "whisper_cpp", reasoningProvider: "deterministic", whisperExecutable: fixture.executable, whisperModel: fixture.model };
    voice.save(independent);
    expect(storage.settings).toMatchObject({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "deterministic" });
    expect(new ProviderStore(path, encryption).settings).toEqual(storage.settings);

    const switched = resolveLegacyModeSettings({ ...storage.settings, mode: "cloud" }, storage.settings);
    expect(switched).toMatchObject({ mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "deterministic" });
    voice.save({ ...storage.settings, mode: "cloud" });
    expect(storage.settings).toMatchObject({ mode: "cloud", speechProvider: "gemini_live", reasoningProvider: "deterministic" });

    const cloud = new ProviderStore(directory(), encryption), cloudVoice = new Voice(cloud, () => {});
    cloudVoice.save({ ...cloud.settings, mode: "cloud", speechProvider: "whisper_cpp", reasoningProvider: "gemini", whisperExecutable: fixture.executable, whisperModel: fixture.model });
    expect(cloud.settings).toMatchObject({ speechProvider: "whisper_cpp", reasoningProvider: "gemini" });
    cloudVoice.save({ ...cloud.settings, mode: "local" });
    expect(cloud.settings).toMatchObject({ mode: "local", speechProvider: "whisper_cpp", reasoningProvider: "ollama" });
    expect(cloud.settings.speechProvider).not.toBe("gemini_live");
  });

  test("switching away from cloud never leaves cloud speech selected unless explicitly saved", () => {
    const storage = new ProviderStore(directory(), encryption), voice = new Voice(storage, () => {});
    voice.save({ ...storage.settings, mode: "cloud" });
    expect(storage.settings.speechProvider).toBe("gemini_live");
    voice.save({ ...storage.settings, mode: "local" });
    expect(storage.settings).toMatchObject({ mode: "local", speechProvider: "cohere_nano", reasoningProvider: "ollama" });
    const selected = selectLegacyMode(storage.settings, "local");
    expect(selected).toMatchObject({ mode: "local", speechProvider: "cohere_nano", reasoningProvider: "ollama" });
  });
});
