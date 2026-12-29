export type AppSupportLevel = "verified_live" | "profile_bounded" | "read_only_draft";

export type WindowsAppProfile = {
  readonly id: "file_explorer" | "notepad" | "calculator" | "windows_settings" | "vscode_electron" | "mail_client";
  readonly displayName: string;
  readonly processNames: readonly string[];
  readonly supportLevel: AppSupportLevel;
  readonly supportedOperations: readonly string[];
  readonly blockedConsequentialOperations: readonly string[];
  readonly excludedControlPatterns: readonly string[];
  readonly notes: string;
};

const HARD_EXCLUDED_PROCESS_PATTERN =
  /^(cmd|powershell|pwsh|conhost|windowsterminal|wt|logonui|lockapp|credentialuibroker|consent|keepass.*|1password.*|bitwarden.*|sechealthui|securityhealth.*|taskmgr|regedit|mmc|msiexec)$/;

function normalizeProcessName(processName: string): string {
  const base = processName.trim().toLowerCase().split(/[\\/]/).pop() ?? "";
  return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

export const WINDOWS_APP_PROFILES: readonly WindowsAppProfile[] = Object.freeze([
  Object.freeze({
    id: "file_explorer",
    displayName: "File Explorer",
    processNames: Object.freeze(["explorer.exe"]),
    supportLevel: "profile_bounded",
    supportedOperations: Object.freeze(["focus", "navigate", "open_folder", "scroll", "search"]),
    blockedConsequentialOperations: Object.freeze([
      "shift+delete",
      "permanent delete",
      "format",
      "empty recycle bin",
      "delete system file",
      "modify system file"
    ]),
    excludedControlPatterns: Object.freeze(["password", "uac", "administrator"]),
    notes: "Bounded navigation, scroll, and search via UIA; destructive file operations remain blocked."
  }),
  Object.freeze({
    id: "notepad",
    displayName: "Notepad / WordPad",
    processNames: Object.freeze(["notepad.exe", "wordpad.exe"]),
    supportLevel: "verified_live",
    supportedOperations: Object.freeze(["open", "focus", "read", "edit", "append", "replace", "undo"]),
    blockedConsequentialOperations: Object.freeze(["elevated prompt", "unverified rich-text binding", "delete"]),
    excludedControlPatterns: Object.freeze(["password"]),
    notes: "Live-verified for plain-text Notepad bindings with exact HWND and revision checks."
  }),
  Object.freeze({
    id: "calculator",
    displayName: "Calculator",
    processNames: Object.freeze(["calculatorapp.exe"]),
    supportLevel: "verified_live",
    supportedOperations: Object.freeze(["open", "focus", "invoke_button", "read_display"]),
    blockedConsequentialOperations: Object.freeze(["elevated window", "non-calculator applicationframehost"]),
    excludedControlPatterns: Object.freeze([]),
    notes: "Live-verified identity check including minimized/detached ApplicationFrameHost guards."
  }),
  Object.freeze({
    id: "windows_settings",
    displayName: "Windows Settings",
    processNames: Object.freeze(["systemsettings.exe"]),
    supportLevel: "profile_bounded",
    supportedOperations: Object.freeze(["open", "focus", "search", "navigate_section", "scroll"]),
    blockedConsequentialOperations: Object.freeze([
      "windows defender",
      "defender",
      "security toggle",
      "reset pc",
      "factory reset",
      "remove account",
      "delete account",
      "credential",
      "bitlocker",
      "firewall"
    ]),
    excludedControlPatterns: Object.freeze(["password", "pin", "biometric", "recovery key"]),
    notes: "Read/navigate/search profile; security, credential, reset, and account toggles remain blocked."
  }),
  Object.freeze({
    id: "vscode_electron",
    displayName: "VS Code / Chromium Electron",
    processNames: Object.freeze(["code.exe"]),
    supportLevel: "profile_bounded",
    supportedOperations: Object.freeze(["focus", "scroll", "invoke_labeled_uia"]),
    blockedConsequentialOperations: Object.freeze([
      "delete",
      "publish",
      "push",
      "deploy",
      "run terminal command",
      "uninstall"
    ]),
    excludedControlPatterns: Object.freeze(["terminal", "powershell", "cmd", "password", "token", "secret", "api key"]),
    notes: "Requires Chromium UIA accessibility tree; integrated terminal panes and secret/token fields are excluded."
  }),
  Object.freeze({
    id: "mail_client",
    displayName: "Mail Client (Read-Only / Draft)",
    processNames: Object.freeze(["olk.exe", "hxmail.exe", "outlook.exe"]),
    supportLevel: "read_only_draft",
    supportedOperations: Object.freeze(["focus", "scroll", "search", "draft_focus", "draft_dictation"]),
    blockedConsequentialOperations: Object.freeze([
      "send",
      "delete",
      "forward",
      "reply all",
      "attach",
      "upload",
      "pay",
      "purchase"
    ]),
    excludedControlPatterns: Object.freeze(["password", "sign in", "security code"]),
    notes: "Strictly read-only and draft focus/dictation only; sending, deleting, forwarding, attachments, and payments are blocked."
  })
]);

export function isHardExcludedProcess(processName: string): boolean {
  const normalized = normalizeProcessName(processName);
  if (!normalized) return true;
  return HARD_EXCLUDED_PROCESS_PATTERN.test(normalized);
}

export function findAppProfile(processName: string): WindowsAppProfile | null {
  if (isHardExcludedProcess(processName)) return null;
  const normalized = normalizeProcessName(processName);
  const exe = `${normalized}.exe`;
  return WINDOWS_APP_PROFILES.find(profile => profile.processNames.includes(exe)) ?? null;
}

export function isConsequentialActionBlocked(profile: WindowsAppProfile, actionLabel: string): boolean {
  const normalized = actionLabel.trim().toLowerCase();
  if (!normalized) return true;
  for (const blocked of profile.blockedConsequentialOperations) {
    const escaped = blocked.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`, "i").test(normalized)) return true;
  }
  for (const excluded of profile.excludedControlPatterns) {
    const escaped = excluded.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`, "i").test(normalized)) return true;
  }
  return false;
}
