// Guarded IPC surface for WP 11.6.2 onboarding progression. The renderer
// supplies at most a validated step id; consent comes only from the live
// agreement authority and persistence only through OnboardingStore methods.
// Every handler validates the sender through the shared application guard and
// maps failures to stable error IDs without exposing paths or raw details.
import type { OnboardingState } from "../../../../packages/contracts/src/onboarding";
import type { OnboardingGate } from "./onboarding-gate";

export type OnboardingIpcEvent = unknown;
export type OnboardingIpcGuard = (event: OnboardingIpcEvent) => void;
export type OnboardingIpcMainLike = {
  handle(channel: string, listener: (event: OnboardingIpcEvent, ...args: unknown[]) => unknown): void;
};

export const ONBOARDING_IPC_CHANNELS = Object.freeze({
  progress: "setup:onboarding-progress",
  complete: "setup:onboarding-complete",
  voiceLater: "setup:onboarding-voice-later"
} as const);

const stableErrorCodes = new Set([
  "controllers_not_ready",
  "invalid_onboarding_step",
  "invalid_onboarding_outcome",
  "onboarding_agreement_required",
  "onboarding_speech_required",
  "onboarding_already_completed",
  "onboarding_corrupt",
  "onboarding_version_unsupported",
  "onboarding_persist_failed"
]);

function stableErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return stableErrorCodes.has(message) ? message : "onboarding_failed";
}

export function registerOnboardingIpc(
  ipcMain: OnboardingIpcMainLike,
  guard: OnboardingIpcGuard,
  getGate: () => Pick<OnboardingGate, "progress" | "complete" | "voiceLater"> | null,
  changed: () => void
): void {
  const handle = (event: OnboardingIpcEvent, operation: (gate: Pick<OnboardingGate, "progress" | "complete" | "voiceLater">) => OnboardingState): OnboardingState => {
    guard(event);
    try {
      const gate = getGate();
      if (!gate) throw new Error("controllers_not_ready");
      return operation(gate);
    } catch (error) {
      throw new Error(stableErrorCode(error));
    } finally {
      changed();
    }
  };
  ipcMain.handle(ONBOARDING_IPC_CHANNELS.progress, (event, step: unknown) =>
    handle(event, gate => gate.progress(step)));
  ipcMain.handle(ONBOARDING_IPC_CHANNELS.complete, (event, outcome: unknown) =>
    handle(event, gate => gate.complete(outcome)));
  ipcMain.handle(ONBOARDING_IPC_CHANNELS.voiceLater, event =>
    handle(event, gate => gate.voiceLater()));
}
