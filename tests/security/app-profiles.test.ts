import { describe, expect, it } from "vitest";
import {
  WINDOWS_APP_PROFILES,
  findAppProfile,
  isConsequentialActionBlocked,
  isHardExcludedProcess
} from "../../packages/contracts/src";

describe("WP 14.2 Windows app profile catalog", () => {
  it("defines all 6 required profiles with non-empty process names and blocked consequential actions", () => {
    const ids = WINDOWS_APP_PROFILES.map(p => p.id);
    expect(ids).toEqual([
      "file_explorer",
      "notepad",
      "calculator",
      "windows_settings",
      "vscode_electron",
      "mail_client"
    ]);
    for (const profile of WINDOWS_APP_PROFILES) {
      expect(profile.processNames.length).toBeGreaterThan(0);
      expect(profile.blockedConsequentialOperations.length).toBeGreaterThan(0);
      expect(profile.supportedOperations.length).toBeGreaterThan(0);
    }
  });

  it("enforces read-only/draft Mail client exclusions", () => {
    const mail = findAppProfile("olk.exe");
    expect(mail?.id).toBe("mail_client");
    expect(mail?.supportLevel).toBe("read_only_draft");
    expect(findAppProfile("hxmail.exe")?.id).toBe("mail_client");
    expect(findAppProfile("OUTLOOK.EXE")?.id).toBe("mail_client");

    for (const blocked of ["Send", "Delete", "Forward", "Reply All", "Upload attachment", "Pay now"]) {
      expect(isConsequentialActionBlocked(mail!, blocked)).toBe(true);
    }
    expect(isConsequentialActionBlocked(mail!, "Search")).toBe(false);
    expect(isConsequentialActionBlocked(mail!, "Scroll down")).toBe(false);
  });

  it("blocks VS Code integrated terminal panes and secret/password fields", () => {
    const code = findAppProfile("code.exe");
    expect(code?.id).toBe("vscode_electron");
    expect(isConsequentialActionBlocked(code!, "Integrated Terminal")).toBe(true);
    expect(isConsequentialActionBlocked(code!, "PowerShell pane")).toBe(true);
    expect(isConsequentialActionBlocked(code!, "Password input")).toBe(true);
    expect(isConsequentialActionBlocked(code!, "API key field")).toBe(true);
    expect(isConsequentialActionBlocked(code!, "Scroll down")).toBe(false);
  });

  it("hard-excludes terminals, credential managers, UAC, regedit, and taskmgr with zero overlap", () => {
    const excluded = [
      "cmd.exe",
      "powershell.exe",
      "pwsh.exe",
      "wt.exe",
      "1password.exe",
      "keepass.exe",
      "consent.exe",
      "regedit.exe",
      "taskmgr.exe"
    ];
    for (const proc of excluded) {
      expect(isHardExcludedProcess(proc)).toBe(true);
      expect(findAppProfile(proc)).toBeNull();
    }

    for (const profile of WINDOWS_APP_PROFILES) {
      for (const proc of profile.processNames) {
        expect(isHardExcludedProcess(proc)).toBe(false);
      }
    }
  });
});
