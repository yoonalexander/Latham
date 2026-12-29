import { test, expect, _electron } from "@playwright/test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

function writeAgreement(directory: string, accepted: boolean): void {
  writeFileSync(
    join(directory, "computer.json"),
    JSON.stringify({
      version: 2,
      agreementVersion: accepted ? 1 : 0,
      options: {
        allowed: accepted,
        images: false,
        browserAllowed: false,
        route: "cloud",
        model: "gemini-3.1-flash-lite"
      },
      uncertain: false,
      deniedApps: [],
      deniedOrigins: []
    })
  );
}

test("first-run locks companion, validates welcome agreement, navigates Settings without unlocking, and persists voice-later across restart", async () => {
  mkdirSync(".test-artifacts", { recursive: true });
  const directory = mkdtempSync(resolve(".test-artifacts/onboarding-first-run-"));
  const launch = () =>
    _electron.launch({
      args: [resolve("dist/main.cjs"), "--latham-test", "--latham-companion"],
      env: launchEnv(directory)
    });

  let app = await launch();
  try {
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://app/index.html")).toBe(true);
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://companion/index.html")).toBe(true);
    const page = app.context().pages().find(p => p.url() === "latham://app/index.html")!;

    await expect(page.getByTestId("onboarding-gate")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Welcome to Latham", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to companion", exact: true })).toBeDisabled();
    await expect(page.getByRole("navigation", { name: "Settings categories", exact: true })).toHaveCount(0);

    const visibility = await app.evaluate(({ BrowserWindow }) => ({
      settings: BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://app/index.html")!.isVisible(),
      companion: BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://companion/index.html")!.isVisible()
    }));
    expect(visibility).toEqual({ settings: true, companion: false });

    // Clicking Get started without checking acknowledgement focuses checkbox and stays on Welcome.
    await page.getByRole("button", { name: "Get started", exact: true }).click();
    await expect(page.getByTestId("onboarding-error")).toContainText("Check the acknowledgement before continuing.");
    await expect(page.getByRole("checkbox")).toBeFocused();
    expect((await page.evaluate(() => window.setup.state())).onboarding).toMatchObject({
      gate: "onboarding",
      step: "welcome"
    });

    // Accepting agreement progresses through guarded IPC to voice step.
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Get started", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Set up your voice", exact: true })).toBeVisible();
    const afterWelcome = await page.evaluate(() => window.setup.state());
    expect(afterWelcome.computer.agreementAccepted).toBe(true);
    expect(afterWelcome.onboarding).toMatchObject({
      gate: "onboarding",
      status: "in_progress",
      step: "voice"
    });

    // Opening Settings while gated keeps the gate locked and provides a return-to-wizard banner.
    await page.getByRole("button", { name: "Open Settings", exact: true }).click();
    await expect(page.getByRole("navigation", { name: "Settings categories", exact: true })).toBeVisible();
    await expect(page.getByTestId("onboarding-gate")).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to companion", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Return to setup wizard", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Set up your voice", exact: true })).toBeVisible();

    // Explicit "Set up voice later" completes onboarding and unlocks companion.
    await page.getByRole("button", { name: "Set up voice later", exact: true }).click();
    await expect(page.getByTestId("onboarding-gate")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Back to companion", exact: true })).toBeEnabled();
    expect((await page.evaluate(() => window.setup.state())).onboarding).toMatchObject({
      gate: "companion",
      status: "completed",
      step: "complete",
      outcome: "voice_later"
    });
    const persisted = JSON.parse(readFileSync(join(directory, "onboarding.json"), "utf8"));
    expect(persisted).toMatchObject({
      version: 1,
      status: "completed",
      step: "complete",
      outcome: "voice_later",
      consent: { agreementAcknowledged: true }
    });

    // Restart preserves unlocked state: Settings stays hidden, companion is shown.
    await app.close();
    app = await launch();
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://companion/index.html")).toBe(true);
    const relaunchedPage = app.context().pages().find(p => p.url() === "latham://app/index.html")!;
    expect((await relaunchedPage.evaluate(() => window.setup.state())).onboarding).toMatchObject({
      gate: "companion",
      status: "completed",
      outcome: "voice_later"
    });
    const relaunchedVisibility = await app.evaluate(({ BrowserWindow }) => ({
      settings: BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://app/index.html")!.isVisible(),
      companion: BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://companion/index.html")!.isVisible()
    }));
    expect(relaunchedVisibility).toEqual({ settings: false, companion: true });
  } finally {
    await app.close();
  }
});

test("full cloud BYOK onboarding path completes through preparing, microphone, ready, and intelligent-control without live network calls", async () => {
  mkdirSync(".test-artifacts", { recursive: true });
  const directory = mkdtempSync(resolve(".test-artifacts/onboarding-full-cloud-"));
  const app = await _electron.launch({
    args: [resolve("dist/main.cjs"), "--latham-test", "--latham-companion", "--use-fake-device-for-media-stream"],
    env: launchEnv(directory)
  });
  try {
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://app/index.html")).toBe(true);
    const page = app.context().pages().find(p => p.url() === "latham://app/index.html")!;

    // Step 1: Welcome
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Get started", exact: true }).click();

    // Step 2: Choose Cloud recognition (Google Gemini)
    await expect(page.getByRole("heading", { name: "Set up your voice", exact: true })).toBeVisible();
    await page.getByRole("radio", { name: /Cloud recognition/i }).check();
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    // Step 3: Preparing -> Connect Google Gemini (BYOK, no external network call)
    await expect(page.getByRole("heading", { name: "Connect Google Gemini", exact: true })).toBeVisible();
    await page.getByLabel("Gemini API key", { exact: true }).fill("FAKE_ONBOARDING_GEMINI_KEY_1234567890");
    await page.getByRole("checkbox", { name: /active speech audio will be sent to Google Gemini/i }).check();
    await page.getByRole("button", { name: "Test & connect", exact: true }).click();
    await expect(page.getByText("Gemini key saved.", { exact: false })).toBeVisible();
    await expect.poll(async () => {
      const s = await page.evaluate(() => window.setup.state());
      return { keyStored: s.keyStored, speechProvider: s.settings.speechProvider };
    }).toEqual({ keyStored: true, speechProvider: "gemini_live" });
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    // Step 4: Microphone setup (fake media stream)
    await expect(page.getByRole("heading", { name: "Set up your microphone", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Allow microphone access", exact: true }).click();
    await expect(page.getByTestId("microphone-permission")).toHaveText("Microphone access allowed");
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    // Step 5: Ready -> Optional Step 6 -> Complete
    await expect(page.getByRole("heading", { name: "You're ready to go.", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Explore intelligent control (optional)", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Add intelligent computer control (optional)", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Done — start using Latham", exact: true }).click();

    await expect(page.getByTestId("onboarding-gate")).toHaveCount(0);
    expect((await page.evaluate(() => window.setup.state())).onboarding).toMatchObject({
      gate: "companion",
      status: "completed",
      step: "complete",
      outcome: "completed"
    });
    const persisted = JSON.parse(readFileSync(join(directory, "onboarding.json"), "utf8"));
    expect(persisted).toMatchObject({
      version: 1,
      status: "completed",
      step: "complete",
      outcome: "completed",
      consent: { agreementAcknowledged: true }
    });
  } finally {
    await app.close();
  }
});

test("agreement revocation re-closes the onboarding gate and returns to the welcome screen without unlocking companion", async () => {
  mkdirSync(".test-artifacts", { recursive: true });
  const directory = mkdtempSync(resolve(".test-artifacts/onboarding-revocation-"));
  writeAgreement(directory, true);
  seedCompletedOnboarding(directory, "completed");

  const launch = () =>
    _electron.launch({
      args: [resolve("dist/main.cjs"), "--latham-test", "--latham-companion"],
      env: launchEnv(directory)
    });

  // First launch is unlocked while agreement is accepted.
  let app = await launch();
  try {
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://companion/index.html")).toBe(true);
    const page = app.context().pages().find(p => p.url() === "latham://app/index.html")!;
    expect((await page.evaluate(() => window.setup.state())).onboarding.gate).toBe("companion");
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://companion/index.html")!.isVisible()
      )
    ).toBe(true);
    await app.close();

    // Revoke agreement on disk while completed onboarding.json still exists.
    writeAgreement(directory, false);
    app = await launch();
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://app/index.html")).toBe(true);
    const gatedPage = app.context().pages().find(p => p.url() === "latham://app/index.html")!;
    await expect(gatedPage.getByTestId("onboarding-gate")).toBeVisible();
    await expect(gatedPage.getByRole("heading", { name: "Welcome to Latham", exact: true })).toBeVisible();
    await expect(gatedPage.getByRole("button", { name: "Back to companion", exact: true })).toBeDisabled();
    expect((await gatedPage.evaluate(() => window.setup.state())).onboarding).toMatchObject({
      gate: "onboarding",
      step: "welcome"
    });
    const visibility = await app.evaluate(({ BrowserWindow }) => ({
      settings: BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://app/index.html")!.isVisible(),
      companion: BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://companion/index.html")!.isVisible()
    }));
    expect(visibility).toEqual({ settings: true, companion: false });
  } finally {
    await app.close();
  }
});

for (const scenario of [
  { name: "corrupt JSON", raw: "{not-valid-json", expectedCode: "onboarding_corrupt" },
  {
    name: "unsupported future version",
    raw: JSON.stringify({
      version: 99,
      status: "completed",
      step: "complete",
      outcome: "completed",
      consent: { agreementAcknowledged: true }
    }),
    expectedCode: "onboarding_version_unsupported"
  }
] as const) {
  test(`unusable onboarding marker (${scenario.name}) fails closed with recovery alert and preserves file untouched`, async () => {
    mkdirSync(".test-artifacts", { recursive: true });
    const directory = mkdtempSync(resolve(".test-artifacts/onboarding-corrupt-"));
    writeAgreement(directory, true);
    const markerPath = join(directory, "onboarding.json");
    writeFileSync(markerPath, scenario.raw);

    const app = await _electron.launch({
      args: [resolve("dist/main.cjs"), "--latham-test", "--latham-companion"],
      env: launchEnv(directory)
    });
    try {
      await expect.poll(() => app.context().pages().some(p => p.url() === "latham://app/index.html")).toBe(true);
      const page = app.context().pages().find(p => p.url() === "latham://app/index.html")!;

      await expect(page.getByTestId("onboarding-gate")).toBeVisible();
      await expect(page.getByRole("alert")).toContainText("Saved setup progress could not be read safely");
      await expect(page.getByRole("button", { name: "Get started", exact: true })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Back to companion", exact: true })).toBeDisabled();
      expect((await page.evaluate(() => window.setup.state())).onboarding).toMatchObject({
        gate: "onboarding",
        persistenceError: scenario.expectedCode,
        recoveryRequired: true
      });
      const visibility = await app.evaluate(({ BrowserWindow }) => ({
        settings: BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://app/index.html")!.isVisible(),
        companion: BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://companion/index.html")!.isVisible()
      }));
      expect(visibility).toEqual({ settings: true, companion: false });
      expect(readFileSync(markerPath, "utf8")).toBe(scenario.raw);
    } finally {
      await app.close();
    }
  });
}

test("onboarding wizard fits 680x520 viewport at 100% and 150% zoom with zero horizontal overflow and captures screenshots", async () => {
  mkdirSync(".test-artifacts", { recursive: true });
  const directory = mkdtempSync(resolve(".test-artifacts/onboarding-dpi-"));
  const app = await _electron.launch({
    args: [resolve("dist/main.cjs"), "--latham-test", "--latham-companion"],
    env: launchEnv(directory)
  });
  try {
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://app/index.html")).toBe(true);
    const page = app.context().pages().find(p => p.url() === "latham://app/index.html")!;
    await expect(page.getByRole("heading", { name: "Welcome to Latham", exact: true })).toBeVisible();

    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://app/index.html")!;
      win.setContentSize(680, 520);
      win.webContents.setZoomFactor(1);
    });
    await page.waitForTimeout(150);
    const metrics100 = await page.evaluate(() => {
      const button = document.querySelector(".onboarding-wizard .primary")!.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        buttonLeft: button.left,
        buttonRight: button.right
      };
    });
    expect(metrics100.scrollWidth).toBeLessThanOrEqual(metrics100.innerWidth);
    expect(metrics100.buttonLeft).toBeGreaterThanOrEqual(0);
    expect(metrics100.buttonRight).toBeLessThanOrEqual(metrics100.innerWidth);
    await page.screenshot({ path: ".test-artifacts/onboarding-welcome-100.png" });

    // Simulate 150% DPI scaling via Chromium webContents zoom factor on the 680x520 window.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://app/index.html")!;
      win.webContents.setZoomFactor(1.5);
    });
    await page.waitForTimeout(150);
    const metrics150 = await page.evaluate(() => {
      const button = document.querySelector(".onboarding-wizard .primary")!.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        buttonLeft: button.left,
        buttonRight: button.right
      };
    });
    expect(metrics150.scrollWidth).toBeLessThanOrEqual(metrics150.innerWidth);
    expect(metrics150.buttonLeft).toBeGreaterThanOrEqual(0);
    expect(metrics150.buttonRight).toBeLessThanOrEqual(metrics150.innerWidth);
    await page.screenshot({ path: ".test-artifacts/onboarding-welcome-150.png" });

    // Reset zoom to 100%, advance to Voice step, check zero horizontal overflow and capture screenshot.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "latham://app/index.html")!;
      win.webContents.setZoomFactor(1);
    });
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Get started", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Set up your voice", exact: true })).toBeVisible();
    await page.waitForTimeout(150);
    const voiceMetrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }));
    expect(voiceMetrics.scrollWidth).toBeLessThanOrEqual(voiceMetrics.innerWidth);
    await page.screenshot({ path: ".test-artifacts/onboarding-voice-680x520.png" });
  } finally {
    await app.close();
  }
});

test("WP 12.6 Screen 6 activates Local intelligent control card with tier/size disclosure and opt-in button", async () => {
  mkdirSync(".test-artifacts", { recursive: true });
  const directory = mkdtempSync(resolve(".test-artifacts/onboarding-screen6-"));
  writeAgreement(directory, true);
  writeFileSync(
    join(directory, "onboarding.json"),
    JSON.stringify({
      version: 1,
      status: "in_progress",
      step: "intelligent-control",
      outcome: null,
      consent: { agreementAcknowledged: true }
    })
  );

  const app = await _electron.launch({
    args: [resolve("dist/main.cjs"), "--latham-test"],
    env: launchEnv(directory)
  });

  try {
    await expect.poll(() => app.context().pages().some(p => p.url() === "latham://app/index.html")).toBe(true);
    const page = app.context().pages().find(p => p.url() === "latham://app/index.html")!;
    await page.evaluate(() => window.setup.onboardingProgress("intelligent-control"));

    await expect(page.getByRole("heading", { name: "Add intelligent computer control (optional)", exact: true })).toBeVisible();
    const card = page.getByTestId("onboarding-local-reasoning-card");
    await expect(card).toBeVisible();
    const text = await card.innerText();
    expect(text).toContain("Local intelligent control");
    expect(text).not.toContain("Future");
    expect(text).toMatch(/GB|MB/);
    expect(text).toMatch(/RAM detected/i);
    expect(text).not.toMatch(/[A-Za-z]:\\|AppData|\.gguf/i);
    await expect(card.getByRole("button", { name: /Download local reasoning model|Enable Local AI|Local AI \(Managed\) enabled|Requires at least 6 GB RAM/ })).toBeVisible();
  } finally {
    await app.close();
  }
});
