// Validated, atomic onboarding marker persistence (WP 11.6.1) and explicit
// renderer-authorized progression/completion operations (WP 11.6.2).
//
// Only `onboarding.json` and operation-owned uniquely named exclusive temporary
// files in the same directory are ever written. Corrupt,
// malformed, oversized, or future-version markers stay byte-for-byte untouched,
// expose a stable safe error, lock writes, and are never treated as completed.
// Legacy migration writes only validated markers (completed for eligible
// absent markers, explicit progress for ineligible ones) and never modifies
// provider settings, credentials, permissions, or unrelated files.
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  onboardingSteps,
  onboardingVersion,
  parseOnboardingMarker,
  resolveOnboarding,
  type OnboardingErrorCode,
  type OnboardingInputs,
  type OnboardingMarker,
  type OnboardingState
} from "../../../../packages/contracts/src/onboarding";

const maximumMarkerBytes = 4096;
const markerReadBufferBytes = maximumMarkerBytes + 1;
const maximumTempFileAttempts = 8;
const progressSteps: readonly string[] = onboardingSteps.filter(step => step !== "complete");
let tempFileSequence = 0;

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

const freshOnboardingMarker = (): OnboardingMarker => ({
  version: onboardingVersion,
  status: "not_started",
  step: "welcome",
  outcome: null,
  consent: { agreementAcknowledged: false }
});
const voiceChoiceMarker = (): OnboardingMarker => ({
  version: onboardingVersion,
  status: "in_progress",
  step: "voice",
  outcome: null,
  consent: { agreementAcknowledged: true }
});

export class OnboardingStore {
  private marker: OnboardingMarker | null = null;
  // Initial absent-marker migration classification, retained for the lifetime
  // of the store even when the first disk write fails. An "eligible"
  // classification is still re-checked against live inputs on retry and is
  // downgraded for this store once prerequisites are no longer met. This is
  // in-memory only: after a failed write, a process restart cannot distinguish
  // an initially ineligible user from an eligible legacy user using existing
  // mutable provider/agreement state, so cross-restart guarantees do not hold.
  private pendingLegacy: "eligible" | OnboardingMarker | null = null;
  private error: OnboardingErrorCode | "" = "";
  private markerUnusable = false;
  private readonly path: string;

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true });
    this.path = join(directory, "onboarding.json");
    this.load();
  }

  private load(): void {
    try {
      const bytes = this.readMarker();
      if (!bytes) return;
      if (bytes.length === 0 || bytes.length > maximumMarkerBytes) throw new Error("invalid_onboarding");
      let value: unknown;
      try { value = JSON.parse(bytes.toString("utf8")); } catch { throw new Error("invalid_onboarding"); }
      try {
        this.marker = parseOnboardingMarker(value);
      } catch (error) {
        if (error instanceof Error && error.message === "unsupported_onboarding_version") throw error;
        throw new Error("invalid_onboarding");
      }
      this.error = "";
      this.markerUnusable = false;
    } catch (error) {
      this.marker = null;
      this.markerUnusable = true;
      this.error = error instanceof Error && error.message === "unsupported_onboarding_version"
        ? "onboarding_version_unsupported"
        : "onboarding_corrupt";
    }
  }

  private readMarker(): Buffer | null {
    let fd: number;
    try {
      fd = openSync(this.path, "r");
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return null;
      throw error;
    }
    try {
      const bytes = Buffer.allocUnsafe(markerReadBufferBytes);
      let total = 0;
      while (total < bytes.length) {
        const count = readSync(fd, bytes, total, bytes.length - total, total);
        if (count === 0) break;
        total += count;
      }
      return bytes.subarray(0, total);
    } finally {
      closeSync(fd);
    }
  }

  get persistenceError(): OnboardingErrorCode | "" {
    return this.error;
  }

  state(inputs: OnboardingInputs): OnboardingState {
    return resolveOnboarding(this.marker, inputs, { persistenceError: this.error, markerUnusable: this.markerUnusable }).state;
  }

  save(input: unknown): OnboardingMarker {
    if (this.markerUnusable) throw new Error(this.error || "onboarding_corrupt");
    const next = parseOnboardingMarker(input);
    try {
      this.write(next);
    } catch (error) {
      this.error = "onboarding_persist_failed";
      throw new Error("onboarding_persist_failed");
    }
    this.marker = next;
    this.error = "";
    return next;
  }

  // Explicit startup lifecycle operation. An absent marker is the only legacy
  // migration candidate: eligible users persist a completed marker; ineligible
  // users persist an explicit not_started/progress marker so later provider
  // readiness or agreement changes cannot silently migrate them on a restart.
  // Existing markers (including not_started, in_progress, and completed) are
  // never rewritten, and the in-memory marker changes only after persistence
  // succeeds so failures remain safely retryable. The initial classification
  // is retained in memory across failed writes so an initially ineligible user
  // cannot be upgraded to silent completion on a later retry.
  refreshLegacy(inputs: OnboardingInputs): void {
    if (this.markerUnusable || this.marker) return;
    if (!this.pendingLegacy) {
      const resolution = resolveOnboarding(null, inputs, { persistenceError: this.error, markerUnusable: false });
      this.pendingLegacy = resolution.migration
        ? "eligible"
        : inputs.agreementAccepted ? voiceChoiceMarker() : freshOnboardingMarker();
    }
    let next: OnboardingMarker;
    if (this.pendingLegacy === "eligible") {
      const resolution = resolveOnboarding(null, inputs, { persistenceError: this.error, markerUnusable: false });
      if (resolution.migration) {
        next = resolution.migration;
      } else {
        // Live agreement or speech prerequisites are no longer met. Downgrade
        // for the lifetime of this store so a later retry cannot silently
        // upgrade the user to completed.
        next = inputs.agreementAccepted ? voiceChoiceMarker() : freshOnboardingMarker();
        this.pendingLegacy = next;
      }
    } else {
      next = this.pendingLegacy;
    }
    try {
      this.write(next);
    } catch (error) {
      // Keep any previous in-memory marker and classification unchanged until
      // persistence succeeds.
      this.error = "onboarding_persist_failed";
      return;
    }
    this.marker = next;
    this.error = "";
  }

  // Explicit renderer-authorized onboarding progression. Consent is derived
  // from the live agreement authority supplied by main, never from renderer
  // input, and persistence goes through the same validated atomic save path.
  progress(inputs: OnboardingInputs, step: unknown): OnboardingMarker {
    if (typeof step !== "string" || !progressSteps.includes(step)) throw new Error("invalid_onboarding_step");
    if (this.markerUnusable) throw new Error(this.error || "onboarding_corrupt");
    if (this.marker?.status === "completed") throw new Error("onboarding_already_completed");
    if (!inputs.agreementAccepted) throw new Error("onboarding_agreement_required");
    return this.save({
      version: onboardingVersion,
      status: "in_progress",
      step: step as OnboardingMarker["step"],
      outcome: null,
      consent: { agreementAcknowledged: true }
    });
  }

  // Explicit completion. Normal completion still requires live speech
  // readiness; "voice_later" is the documented escape hatch and only needs the
  // live agreement authority. Both persist only validated markers.
  complete(inputs: OnboardingInputs, outcome: unknown): OnboardingMarker {
    if (outcome !== "completed" && outcome !== "voice_later") throw new Error("invalid_onboarding_outcome");
    if (this.markerUnusable) throw new Error(this.error || "onboarding_corrupt");
    if (this.marker?.status === "completed") throw new Error("onboarding_already_completed");
    if (!inputs.agreementAccepted) throw new Error("onboarding_agreement_required");
    if (outcome === "completed" && !inputs.speechReady) throw new Error("onboarding_speech_required");
    return this.save({
      version: onboardingVersion,
      status: "completed",
      step: "complete",
      outcome,
      consent: { agreementAcknowledged: true }
    });
  }

  completeVoiceLater(inputs: OnboardingInputs): OnboardingMarker {
    return this.complete(inputs, "voice_later");
  }

  private createTempFile(): { fd: number; path: string } {
    const directory = dirname(this.path);
    for (let attempt = 0; attempt < maximumTempFileAttempts; attempt += 1) {
      tempFileSequence += 1;
      const path = join(
        directory,
        `onboarding.json.${process.pid}.${tempFileSequence}.${randomBytes(6).toString("hex")}.tmp`
      );
      try {
        // Exclusive creation in the destination directory; never overwrite or
        // unlink a pre-existing file when a collision occurs.
        const fd = openSync(path, "wx", 0o600);
        return { fd, path };
      } catch (error) {
        if (hasErrorCode(error, "EEXIST")) continue;
        throw error;
      }
    }
    throw new Error("onboarding_temp_collision");
  }

  private write(marker: OnboardingMarker): void {
    const temp = this.createTempFile();
    let fd: number | null = temp.fd;
    let renamed = false;
    try {
      try {
        const bytes = Buffer.from(JSON.stringify(marker) + "\n", "utf8");
        let offset = 0;
        while (offset < bytes.length) {
          const count = writeSync(fd, bytes, offset, bytes.length - offset);
          if (count <= 0) throw new Error("onboarding_write_incomplete");
          offset += count;
        }
      } finally {
        if (fd !== null) {
          const openFd = fd;
          fd = null;
          closeSync(openFd);
        }
      }
      renameSync(temp.path, this.path);
      renamed = true;
    } catch (error) {
      if (!renamed) {
        try { unlinkSync(temp.path); } catch {}
      }
      throw error;
    }
  }
}
