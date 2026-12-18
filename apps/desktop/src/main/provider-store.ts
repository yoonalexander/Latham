import { readFileSync, writeFileSync, renameSync, existsSync, unlinkSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { record } from "../../../../packages/contracts/src/index";
import { parseProviderSettings, providerDefaults, providerSettingsVersion, type ProviderSettings, type ProviderSettingsMigration } from "../../../../packages/contracts/src/setup";
import { parseBrowser, type BrowserId } from "../../../../packages/contracts/src/compatibility";
import { parseStoredComputerRoute } from "../../../../packages/contracts/src/computer";
import { sites } from "../../../../packages/contracts/src/sites";
export interface Encryption { isEncryptionAvailable(): boolean; encryptString(value: string): Buffer; decryptString(value: Buffer): string; }
const consent = (input: unknown): string[] => Array.isArray(input) ? [...new Set(input.filter((item): item is string => typeof item === "string" && sites.some(s => s.origin === item)))] : [];
const strictConsent = (input: unknown): Record<BrowserId, string[]> => {
  if (!record(input) || Object.keys(input).sort().join() !== "chrome,edge") throw new Error("invalid_browser_consent");
  const origins = (value: unknown): string[] => {
    if (!Array.isArray(value)) throw new Error("invalid_browser_consent");
    return [...new Set(value.map(item => { if (typeof item !== "string" || !sites.some(s => s.origin === item)) throw new Error("invalid_browser_consent"); return item; }))];
  };
  return { chrome: origins(input.chrome), edge: origins(input.edge) };
};
const legacyBrowserConsent = (input: unknown): Record<BrowserId, string[]> => ({ chrome: record(input) ? consent(input.chrome) : [], edge: record(input) ? consent(input.edge) : [] });
export class ProviderStore {
  settings = { ...providerDefaults };
  browser: BrowserId = "chrome";
  private browserConsent: Record<BrowserId, string[]> = { chrome: [], edge: [] };
  get consent(): string[] { return this.browserConsent[this.browser]; }
  set consent(value: string[]) { this.browserConsent[this.browser] = value; }
  chromeUncertain = false;
  locked = false;
  persistenceError = "";
  migrationNotice = "";
  constructor(readonly directory: string, private encryption: Encryption) {
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "providers.json");
    try {
      const value: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (!record(value)) throw new Error("invalid_settings");
      const version = value.version === undefined ? 1 : value.version;
      if (version !== 1 && version !== 2 && version !== 3) throw new Error("unsupported_settings_version");
      if (value.chromeUncertain !== undefined && typeof value.chromeUncertain !== "boolean") throw new Error("invalid_uncertainty");
      const legacy = version < 3;
      const migrations: ProviderSettingsMigration[] = [];
      const settings = parseProviderSettings(value.settings, { version, ...(legacy ? { computerRoute: this.storedComputerRoute() } : {}), isMigration: true, migrations });
      const browser: BrowserId = version === 1 ? "chrome" : parseBrowser(value.browser);
      const browserConsent: Record<BrowserId, string[]> = version === 1 ? { chrome: consent(value.consent), edge: [] } : version === 2 ? legacyBrowserConsent(value.browserConsent) : strictConsent(value.browserConsent);
      this.settings = settings; this.browser = browser; this.browserConsent = browserConsent; this.chromeUncertain = value.chromeUncertain === true;
      // Disclose a migration that changes a persisted user-visible value.
      if (migrations.includes("cohere_auto_language")) this.migrationNotice = "Saved language was set to English. Cohere Transcribe 2 Nano does not support automatic language detection.";
      // Upgrade valid v1/v2 stores in place after every field is validated; failure keeps original files and marks a recoverable error.
      if (legacy) try { this.write(settings); } catch { this.persistenceError = "provider_settings_migration_failed"; }
    } catch { this.locked = this.chromeUncertain = existsSync(path); /* Malformed or unknown recovery state cannot erase uncertainty or overwrite settings. */ }
  }
  private storedComputerRoute(): "cloud" | "local" {
    try { return parseStoredComputerRoute(JSON.parse(readFileSync(join(this.directory, "computer.json"), "utf8"))) ?? "local"; } catch { return "local"; }
  }
  private write(settings: ProviderSettings): void {
    const temp = join(this.directory, "providers.json.tmp");
    try { writeFileSync(temp, JSON.stringify({ version: providerSettingsVersion, settings, browser: this.browser, browserConsent: this.browserConsent, chromeUncertain: this.chromeUncertain }) + "\n", { mode: 0o600 }); renameSync(temp, join(this.directory, "providers.json")); }
    catch (error) { try { unlinkSync(temp); } catch {} throw error; }
    this.settings = settings;
  }
  get available(): boolean { return process.platform === "win32" && this.encryption.isEncryptionAvailable(); }
  get keyStored(): boolean { return existsSync(join(this.directory, "provider-key.bin")); }
  save(settings: ProviderSettings = this.settings): void {
    if (this.locked) throw new Error("provider_settings_locked");
    const next = parseProviderSettings(settings);
    try { this.write(next); this.persistenceError = ""; this.migrationNotice = ""; } catch (error) { this.persistenceError = "provider_settings_persist_failed"; throw error; }
  }
  key(): string {
    if (!this.available || !this.keyStored) throw new Error("key_setup_required");
    try { return this.encryption.decryptString(readFileSync(join(this.directory, "provider-key.bin"))); } catch { throw new Error("key_unavailable"); }
  }
  setKey(value: unknown): void {
    if (!this.available) throw new Error("os_vault_unavailable");
    if (typeof value !== "string" || value.length < 20 || value.length > 256 || /[^\x21-\x7e]/.test(value)) throw new Error("invalid_key");
    const temp = join(this.directory, "provider-key.bin.tmp"); writeFileSync(temp, this.encryption.encryptString(value), { mode: 0o600 }); renameSync(temp, join(this.directory, "provider-key.bin"));
  }
  removeKey(): void { if (this.keyStored) unlinkSync(join(this.directory, "provider-key.bin")); }
}
