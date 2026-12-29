import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("WP 14.1 native focus & UIA scan reliability policy", () => {
  const desktopCs = readFileSync(resolve("services/windows-helper/DesktopAgent.cs"), "utf8");
  const computerCs = readFileSync(resolve("services/windows-helper/ComputerAgent.cs"), "utf8");

  it("preserves UIPI, elevation, and secure-desktop checks in both native helpers", () => {
    expect(desktopCs).toContain("Native.SafeToken(");
    expect(desktopCs).toContain("OpenInputDesktop(");
    expect(desktopCs).toContain("elevated_helper_denied");
    expect(desktopCs).toContain("secure_desktop");

    expect(computerCs).toContain("Safe(Process.GetCurrentProcess())");
    expect(computerCs).toContain("OpenInputDesktop(");
    expect(computerCs).toContain("elevated_helper_denied");
    expect(computerCs).toContain("secure_desktop");
  });

  it("enforces bounded foreground waits with Fence() checks and zero blind clipboard fallback", () => {
    expect(desktopCs).toContain("TryActivateForeground(");
    expect(desktopCs).toContain("WaitForForeground(");
    expect(desktopCs).toContain("BringWindowToTop(");
    expect(desktopCs).toContain("GetAncestor(fg, 2) == hwnd");
    expect(desktopCs).toMatch(/static bool WaitForForeground[\s\S]*?Fence\(\);/);

    expect(computerCs).toContain("WaitForForeground(");
    expect(computerCs).toContain("BringWindowToTop(");
    expect(computerCs).toContain("GetAncestor(fg, 2) == hwnd");
    expect(computerCs).toContain("computer_focus_denied");

    for (const source of [desktopCs, computerCs]) {
      expect(source).not.toMatch(/\bClipboard\./);
      expect(source).not.toMatch(/\bWM_PASTE\b/i);
    }
  });

  it("enforces bounded 4000 ms UIA scan deadlines and handles transient ElementNotAvailableException/COMException", () => {
    expect(desktopCs).toContain("scan_timeout");
    expect(desktopCs).toContain("4000");
    expect(desktopCs).toContain("catch (ElementNotAvailableException)");
    expect(desktopCs).toContain("catch (COMException)");

    expect(computerCs).toContain("computer_scan_timeout");
    expect(computerCs).toContain("WalkDeadlineMs = 4000");
    expect(computerCs).toContain("catch (ElementNotAvailableException)");
    expect(computerCs).toContain("catch (COMException)");
  });
});
