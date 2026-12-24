// WP 11.6.1 onboarding contracts and fail-closed state derivation (shared with
// the WP 11.6.2 gate/visibility slice).
//
// The durable marker stores only version/status/step/outcome and a consent
// acknowledgement. It never stores audio, transcripts, credentials, provider
// fields, raw errors, filesystem paths, or arbitrary renderer data. The
// onboarding agreement acknowledgement is intentionally separate from
// `computer.allowed`; startup/companion visibility is derived from the safe
// OnboardingState projection plus live main-process agreement/readiness inputs.
import { record } from "./index";

export const onboardingVersion = 1;

export const onboardingSteps = [
  "welcome",
  "voice",
  "preparing",
  "microphone",
  "ready",
  "intelligent-control",
  "complete"
] as const;
export type OnboardingStep = (typeof onboardingSteps)[number];

export const onboardingStatuses = ["not_started", "in_progress", "completed"] as const;
export type OnboardingStatus = (typeof onboardingStatuses)[number];

export const onboardingOutcomes = ["completed", "voice_later"] as const;
export type OnboardingOutcome = (typeof onboardingOutcomes)[number];

export const onboardingErrorCodes = [
  "onboarding_corrupt",
  "onboarding_version_unsupported",
  "onboarding_persist_failed"
] as const;
export type OnboardingErrorCode = (typeof onboardingErrorCodes)[number];

export type OnboardingConsent = { agreementAcknowledged: boolean };

export type OnboardingMarker = {
  version: typeof onboardingVersion;
  status: OnboardingStatus;
  step: OnboardingStep;
  outcome: OnboardingOutcome | null;
  consent: OnboardingConsent;
};

export type OnboardingGate = "onboarding" | "companion";

// Safe projection exposed through SetupState. It contains no paths, secrets,
// raw errors, or renderer-provided values.
export type OnboardingState = {
  status: OnboardingStatus;
  step: OnboardingStep;
  outcome: OnboardingOutcome | null;
  agreementAcknowledged: boolean;
  gate: OnboardingGate;
  persistenceError: OnboardingErrorCode | "";
  recoveryRequired: boolean;
};

export type OnboardingInputs = {
  agreementAccepted: boolean;
  speechReady: boolean;
};

export type OnboardingDerivationOptions = {
  persistenceError?: OnboardingErrorCode | "";
  markerUnusable?: boolean;
};

export type OnboardingResolution = {
  state: OnboardingState;
  migration: OnboardingMarker | null;
};

const markerKeys = ["consent", "outcome", "status", "step", "version"];

export function parseOnboardingMarker(input: unknown): OnboardingMarker {
  if (!record(input) || Object.keys(input).sort().join() !== markerKeys.join()) throw new Error("invalid_onboarding");
  if (typeof input.version !== "number" || !Number.isInteger(input.version)) throw new Error("invalid_onboarding");
  if (input.version !== onboardingVersion) throw new Error("unsupported_onboarding_version");
  const status = input.status as OnboardingStatus;
  const step = input.step as OnboardingStep;
  const outcome = input.outcome as OnboardingOutcome | null;
  if (!onboardingStatuses.includes(status) || !onboardingSteps.includes(step)) throw new Error("invalid_onboarding");
  if (outcome !== null && !onboardingOutcomes.includes(outcome)) throw new Error("invalid_onboarding");
  if (!record(input.consent) || Object.keys(input.consent).length !== 1 || typeof input.consent.agreementAcknowledged !== "boolean") throw new Error("invalid_onboarding");
  const agreementAcknowledged = input.consent.agreementAcknowledged;
  if (status === "completed") {
    if (step !== "complete" || outcome === null || !agreementAcknowledged) throw new Error("invalid_onboarding");
  } else if (status === "not_started") {
    if (step !== "welcome" || outcome !== null || agreementAcknowledged) throw new Error("invalid_onboarding");
  } else if (step === "complete" || outcome !== null || (step !== "welcome" && !agreementAcknowledged)) {
    throw new Error("invalid_onboarding");
  }
  return { version: onboardingVersion, status, step, outcome, consent: { agreementAcknowledged } };
}

function safeState(persistenceError: OnboardingErrorCode | "", recoveryRequired: boolean): OnboardingState {
  return {
    status: "not_started",
    step: "welcome",
    outcome: null,
    agreementAcknowledged: false,
    gate: "onboarding",
    persistenceError,
    recoveryRequired
  };
}

function stateFromMarker(marker: OnboardingMarker, persistenceError: OnboardingErrorCode | ""): OnboardingState {
  return {
    status: marker.status,
    step: marker.step,
    outcome: marker.outcome,
    agreementAcknowledged: marker.consent.agreementAcknowledged,
    gate: marker.status === "completed" ? "companion" : "onboarding",
    persistenceError,
    recoveryRequired: persistenceError.length > 0
  };
}

function inProgress(step: OnboardingStep, agreementAcknowledged: boolean, persistenceError: OnboardingErrorCode | ""): OnboardingState {
  return {
    status: "in_progress",
    step,
    outcome: null,
    agreementAcknowledged,
    gate: "onboarding",
    persistenceError,
    recoveryRequired: persistenceError.length > 0
  };
}

const completedMigration = (): OnboardingMarker => ({
  version: onboardingVersion,
  status: "completed",
  step: "complete",
  outcome: "completed",
  consent: { agreementAcknowledged: true }
});

export function resolveOnboarding(
  marker: OnboardingMarker | null,
  inputs: OnboardingInputs,
  options: OnboardingDerivationOptions = {}
): OnboardingResolution {
  const persistenceError = options.persistenceError ?? "";
  // Corrupt, malformed, or future markers are never treated as completed and
  // never trigger a silent legacy rewrite. The caller leaves the file intact.
  if (options.markerUnusable) return { state: safeState(persistenceError || "onboarding_corrupt", true), migration: null };
  // Only an absent marker can qualify for silent legacy migration. Explicit
  // not_started or in_progress markers represent onboarding that already began
  // and are never silently migrated to completion.
  if (!marker) {
    if (!inputs.agreementAccepted) return { state: safeState(persistenceError, persistenceError.length > 0), migration: null };
    if (inputs.speechReady) {
      // A proposed migration is eligibility, not persisted completion. Keep
      // the onboarding gate active until OnboardingStore successfully writes
      // the completion marker; failures remain retryable.
      return { state: inProgress("voice", true, persistenceError), migration: completedMigration() };
    }
    return { state: inProgress("voice", true, persistenceError), migration: null };
  }
  if (marker.status === "not_started") return { state: stateFromMarker(marker, persistenceError), migration: null };
  // A completion marker is only honored while both the stored acknowledgement
  // and the live accepted agreement still exist. Missing agreement resumes
  // setup safely without trusting the marker.
  if (marker.status === "completed") {
    if (!marker.consent.agreementAcknowledged || !inputs.agreementAccepted) return { state: safeState(persistenceError, persistenceError.length > 0), migration: null };
    return { state: stateFromMarker(marker, persistenceError), migration: null };
  }
  // Explicit in-progress markers resume only after prerequisite revalidation.
  if (!marker.consent.agreementAcknowledged || !inputs.agreementAccepted) return { state: safeState(persistenceError, persistenceError.length > 0), migration: null };
  if (marker.step === "welcome" || marker.step === "voice") return { state: stateFromMarker(marker, persistenceError), migration: null };
  if (!inputs.speechReady) return { state: inProgress("voice", true, persistenceError), migration: null };
  return { state: stateFromMarker(marker, persistenceError), migration: null };
}
