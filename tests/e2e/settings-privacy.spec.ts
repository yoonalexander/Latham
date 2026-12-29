import { test, expect, _electron } from "@playwright/test";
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

test("live privacy banner, General AI Reasoning, Storage card, and Advanced controls work together without exposing paths", async () => {
  mkdirSync(".test-artifacts", { recursive: true });
  const directory = mkdtempSync(resolve(".test-artifacts/settings-privacy-"));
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

    // Default: cohere_nano + deterministic -> 100% On-Device banner on General; window images off by default.
    const banner = page.getByTestId("privacy-summary-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("100% On-Device · Audio and window context never leave your PC.");
    expect(await page.evaluate(() => window.setup.state().then(s => s.computer.images))).toBe(false);

    // Switch AI Reasoning to Cloud Gemini from General without opening Advanced settings.
    const reasoningCard = page.getByTestId("general-reasoning-card");
    await expect(reasoningCard).toBeVisible();
    await reasoningCard.getByLabel("AI reasoning mode", { exact: true }).selectOption("gemini");
    await expect(banner).toContainText("Hybrid · Speech audio stays on your PC. Final text and active window labels go to Google Gemini.");
    await expect(reasoningCard).toContainText("Speech audio stays on your PC, while final transcripts and permitted active window labels are sent to Google Gemini");

    // Switch AI Reasoning to Local AI (Managed) from General.
    await reasoningCard.getByLabel("AI reasoning mode", { exact: true }).selectOption("local_managed");
    await expect(banner).toContainText("100% On-Device · Audio and window context stay on your PC.");
    const reasoningState = await page.evaluate(() => window.setup.state().then(s => s.reasoningModel.state));
    if (reasoningState !== "installed" && reasoningState !== "bundled") {
      await expect(reasoningCard).toContainText("Nothing falls back to the cloud.");
    }

    // Switch AI Reasoning to Local Ollama from General.
    await reasoningCard.getByLabel("AI reasoning mode", { exact: true }).selectOption("ollama");
    await expect(banner).toContainText("100% On-Device · Audio and window context stay on your PC.");

    // Switch back to Cloud Gemini reasoning, then connect Gemini Live voice in Voice tab -> Cloud banner.
    await reasoningCard.getByLabel("AI reasoning mode", { exact: true }).selectOption("gemini");
    await page.getByRole("button", { name: "Voice", exact: true }).click();
    await page.getByLabel("Gemini API key", { exact: true }).fill("FAKE_PRIVACY_TEST_KEY_123456789012345");
    await page.getByRole("button", { name: "Connect Gemini", exact: true }).click();
    await expect(banner).toContainText("Cloud · Active speech audio, text, and active window labels go to Google Gemini.");

    // Return to General and inspect Storage & Model Status card: zero raw file paths, Check health works.
    await page.getByRole("button", { name: "General", exact: true }).click();
    const storageCard = page.getByTestId("model-storage-card");
    await expect(storageCard).toBeVisible();
    const storageText = await storageCard.innerText();
    expect(storageText).toContain("On-device voice:");
    expect(storageText).toContain("On-device reasoning (");
    await expect(storageCard.getByTestId("vision-storage-summary")).toContainText("On-device vision (");
    expect(storageText).not.toMatch(/[A-Za-z]:\\|AppData|\.gguf/i);

    await storageCard.getByRole("button", { name: "Check health", exact: true }).click();
    await expect(page.getByTestId("model-storage-notice")).toHaveText("Model health checked.");
    await expect(page.getByTestId("model-storage-error")).toHaveCount(0);

    await storageCard.getByRole("button", { name: "Check reasoning health", exact: true }).click();
    await expect(page.getByTestId("model-storage-notice")).toHaveText("Reasoning model health checked.");
    await expect(page.getByTestId("model-storage-error")).toHaveCount(0);

    await storageCard.getByRole("button", { name: "Check vision health", exact: true }).click();
    await expect(page.getByTestId("model-storage-notice")).toHaveText("Vision pack health checked.");
    await expect(page.getByTestId("model-storage-error")).toHaveCount(0);

    // Enable window images in App access: verify On-Device vs. Cloud Vision disclosure & revocation.
    await page.getByRole("button", { name: "App access", exact: true }).click();
    const allowImages = page.getByLabel("Allow window images", { exact: true });
    await expect(allowImages).not.toBeChecked();
    await allowImages.check();
    await page.getByRole("button", { name: "Save universal access settings", exact: true }).click();
    await expect(banner).toContainText("Cloud Vision");

    await page.getByRole("button", { name: "General", exact: true }).click();
    await reasoningCard.getByLabel("AI reasoning mode", { exact: true }).selectOption("local_managed");
    await expect(banner).toContainText("On-Device Vision");

    await page.getByRole("button", { name: "App access", exact: true }).click();
    await allowImages.uncheck();
    await page.getByRole("button", { name: "Save universal access settings", exact: true }).click();
    await expect(banner).not.toContainText("On-Device Vision");
    await expect(banner).not.toContainText("Cloud Vision");
    expect(await page.evaluate(() => window.setup.state().then(s => s.computer.images))).toBe(false);

    // Restore Gemini reasoning before Advanced settings check.
    await page.getByRole("button", { name: "General", exact: true }).click();
    await reasoningCard.getByLabel("AI reasoning mode", { exact: true }).selectOption("gemini");

    // Switch to Advanced settings: live privacy banner stays visible and power-user Whisper/Ollama controls remain intact.
    await page.getByRole("button", { name: "Advanced settings", exact: true }).click();
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Cloud · Active speech audio, text, and active window labels go to Google Gemini.");
    await page.getByTestId("speech-provider").selectOption("whisper_cpp");
    await expect(page.getByLabel("whisper-cli.exe path", { exact: true })).toBeVisible();
    await page.getByTestId("reasoning-provider").selectOption("ollama");
    await expect(page.getByLabel("Installed Ollama model", { exact: true })).toBeVisible();
  } finally {
    await app.close();
  }
});
