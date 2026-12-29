import { test, expect, _electron, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { seedCompletedOnboarding } from "./onboarding-fixture";

function launchEnv(directory: string): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (pair): pair is [string, string] => pair[1] !== undefined && pair[0] !== "ELECTRON_RUN_AS_NODE"
    )
  );
  return { ...env, LATHAM_TEST_DATA_DIR: directory };
}

async function auditAccessibleNames(page: Page, contextLabel: string): Promise<void> {
  const unlabeled = await page.evaluate(() => {
    const selectors = "button, input, select, textarea";
    const items = Array.from(document.querySelectorAll<HTMLElement>(selectors));
    const missing: string[] = [];
    for (const el of items) {
      if (el.offsetParent === null) continue; // hidden
      const style = window.getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (el.getAttribute("aria-hidden") === "true") continue;

      const ariaLabel = el.getAttribute("aria-label")?.trim();
      const ariaLabelledBy = el.getAttribute("aria-labelledby")?.trim();
      const title = el.getAttribute("title")?.trim();
      const id = el.id;
      const explicitLabel = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim() : "";
      const wrappingLabel = el.closest("label")?.textContent?.trim();
      const text = el.tagName === "BUTTON" ? el.textContent?.trim() : "";
      const hasName = Boolean(ariaLabel || ariaLabelledBy || title || explicitLabel || wrappingLabel || text);
      if (!hasName) {
        missing.push(`${el.tagName.toLowerCase()}#${id || "(no-id)"} class=${el.className}`);
      }
    }
    return missing;
  });
  expect(unlabeled, `Unlabeled controls in ${contextLabel}`).toEqual([]);
}

test("WP 14.4 automated accessibility, keyboard navigation, and forced-colors audit (Onboarding)", async () => {
  mkdirSync(".test-artifacts", { recursive: true });
  const directory = mkdtempSync(resolve(".test-artifacts/a11y-onboarding-"));

  const app = await _electron.launch({
    args: [resolve("dist/main.cjs"), "--latham-test"],
    env: launchEnv(directory)
  });

  try {
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://app/index.html")).toBe(true);
    const page = app.context().pages().find(p => p.url() === "latham://app/index.html")!;

    await expect(page.locator("header.app-header")).toBeVisible();
    await expect(page.locator("main#assistant-setup")).toBeVisible();
    await expect(page.getByRole("link", { name: "Skip to assistant setup" })).toHaveAttribute("href", "#assistant-setup");
    await expect(page.locator("button.stop")).toHaveAttribute("aria-keyshortcuts", "Control+Alt+.");

    // Welcome screen
    await auditAccessibleNames(page, "Onboarding Welcome");
    await page.keyboard.press("Tab");
    const firstFocused = await page.evaluate(() => document.activeElement?.tagName.toLowerCase() ?? "");
    expect(firstFocused).not.toBe("body");

    // Advance to Voice screen after checking agreement
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Get started", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Set up your voice", exact: true })).toBeVisible();
    await auditAccessibleNames(page, "Onboarding Voice");

    // Windows High Contrast forced-colors emulation + zero horizontal overflow
    await page.emulateMedia({ forcedColors: "active" });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
    await page.screenshot({ path: resolve(".test-artifacts/a11y-forced-colors-onboarding.png") });
  } finally {
    await app.close();
  }
});

test("WP 14.4 automated accessibility, keyboard navigation, and forced-colors audit (Settings)", async () => {
  mkdirSync(".test-artifacts", { recursive: true });
  const directory = mkdtempSync(resolve(".test-artifacts/a11y-settings-"));
  writeFileSync(
    join(directory, "computer.json"),
    JSON.stringify({
      version: 2,
      agreementVersion: 1,
      options: { allowed: true, images: false, browserAllowed: false, route: "local", model: "gemini-3.1-flash-lite" },
      uncertain: false,
      deniedApps: [],
      deniedOrigins: []
    })
  );
  seedCompletedOnboarding(directory, "completed");

  const app = await _electron.launch({
    args: [resolve("dist/main.cjs"), "--latham-test"],
    env: launchEnv(directory)
  });

  try {
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://app/index.html")).toBe(true);
    const page = app.context().pages().find(p => p.url() === "latham://app/index.html")!;

    await expect(page.locator("header.app-header")).toBeVisible();
    await expect(page.locator("main#assistant-setup")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Settings categories" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Skip to assistant setup" })).toHaveAttribute("href", "#assistant-setup");
    await expect(page.locator("button.stop")).toHaveAttribute("aria-keyshortcuts", "Control+Alt+.");

    // Audit every Settings tab
    for (const tab of ["General", "Voice", "App access", "Shortcuts", "Advanced settings"]) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      await auditAccessibleNames(page, `Settings -> ${tab}`);
    }

    // Verify keyboard Tab progression advances cleanly without trapping
    await page.getByRole("button", { name: "General", exact: true }).click();
    const visited = new Set<string>();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      const sig = await page.evaluate(() => {
        const el = document.activeElement;
        return el ? `${el.tagName}:${el.textContent?.slice(0, 24) ?? el.id}` : "none";
      });
      visited.add(sig);
    }
    expect(visited.size).toBeGreaterThanOrEqual(4);

    // Windows High Contrast forced-colors emulation + zero horizontal overflow
    await page.emulateMedia({ forcedColors: "active" });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
    await page.screenshot({ path: resolve(".test-artifacts/a11y-forced-colors-settings.png") });
  } finally {
    await app.close();
  }
});
