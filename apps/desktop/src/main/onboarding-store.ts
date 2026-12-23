// Validated, atomic onboarding marker persistence (WP 11.6.1).
//
// Only `onboarding.json` and its `.tmp` sibling are ever written. Corrupt,
// malformed, oversized, or future-version markers stay byte-for-byte untouched,
// expose a stable safe error, lock writes, and are never treated as completed.
// Legacy migration writes only a validated completed marker and never modifies
// provider settings, credentials, permissions, or unrelated files.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseOnboardingMarker,
  resolveOnboarding,
  type OnboardingErrorCode,
  type OnboardingInputs,
  type OnboardingMarker,
  type OnboardingState
} from "../../../../packages/contracts/src/onboarding";

const maximumMarkerBytes = 4096;

export class OnboardingStore {
  private marker: OnboardingMarker | null = null;
  private error: OnboardingErrorCode | "" = "";
  private markerUnusable = false;
  private readonly path: string;

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true });
    this.path = join(directory, "onboarding.json");
    this.load();
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const bytes = readFileSync(this.path);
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

  // Persist the silent legacy completion marker when both the accepted
  // agreement and usable speech are already present. All other transitions
  // remain derived-only until later onboarding UI actions explicitly save them.
  refreshLegacy(inputs: OnboardingInputs): void {
    if (this.markerUnusable) return;
    const resolution = resolveOnboarding(this.marker, inputs, { persistenceError: this.error, markerUnusable: false });
    if (!resolution.migration) return;
    const next = resolution.migration;
    try {
      this.write(next);
    } catch (error) {
      // Keep any previous in-memory marker unchanged until persistence succeeds.
      this.error = "onboarding_persist_failed";
      return;
    }
    this.marker = next;
    this.error = "";
  }

  private write(marker: OnboardingMarker): void {
    const temp = this.path + ".tmp";
    try {
      writeFileSync(temp, JSON.stringify(marker) + "\n", { mode: 0o600 });
      renameSync(temp, this.path);
    } catch (error) {
      try { unlinkSync(temp); } catch {}
      throw error;
    }
  }
}
