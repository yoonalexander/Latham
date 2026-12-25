import { writeFileSync } from "node:fs";
import { join } from "node:path";

export type FixtureOnboardingOutcome = "completed" | "voice_later";

export function seedCompletedOnboarding(directory: string, outcome: FixtureOnboardingOutcome = "voice_later"): void {
  writeFileSync(join(directory, "onboarding.json"), JSON.stringify({
    version: 1,
    status: "completed",
    step: "complete",
    outcome,
    consent: { agreementAcknowledged: true }
  }));
}
