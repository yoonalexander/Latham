// Fail-closed onboarding gate and visibility enforcement (WP 11.6.2).
//
// Visibility is derived only from the persisted OnboardingStore state and live
// agreement/provider inputs. Ordinary reads and visibility syncs never write,
// migrate, or complete onboarding on their own; only explicit validated actions
// persist through OnboardingStore methods, and persistence failures keep the
// gate closed and surface a stable error.
import type { OnboardingInputs, OnboardingState } from "../../../../packages/contracts/src/onboarding";
import type { OnboardingStore } from "./onboarding-store";

// Unlock the companion only for a persisted completed marker whose stored
// acknowledgement and live agreement are both present, with no recovery or
// persistence failure. An unpersisted migration proposal is never sufficient.
export function onboardingCompanionUnlocked(state: OnboardingState): boolean {
  return state.status === "completed" &&
    state.gate === "companion" &&
    state.outcome !== null &&
    state.agreementAcknowledged &&
    state.persistenceError === "" &&
    !state.recoveryRequired;
}

export type OnboardingVisibilityAdapter = {
  showCompanion(): void;
  hideCompanion(): void;
  showSettings(): void;
  hideSettings(): void;
};

export type OnboardingStartupOptions = { showSettingsWhenUnlocked?: boolean };
export type OnboardingSyncOptions = { revealCompanion?: boolean; showSettingsOnLock?: boolean };

export class OnboardingGate {
  private wasUnlocked = false;
  private syncing = false;

  constructor(
    private readonly store: OnboardingStore,
    private readonly inputs: () => OnboardingInputs,
    private readonly visibility: OnboardingVisibilityAdapter
  ) {}

  // Read-only projection; never triggers migration or persistence.
  state(): OnboardingState {
    return this.store.state(this.inputs());
  }

  isUnlocked(): boolean {
    return onboardingCompanionUnlocked(this.state());
  }

  applyStartup(options: OnboardingStartupOptions = {}): OnboardingState {
    const state = this.state();
    if (onboardingCompanionUnlocked(state)) {
      this.wasUnlocked = true;
      this.visibility.showCompanion();
      if (options.showSettingsWhenUnlocked) this.visibility.showSettings();
      else this.visibility.hideSettings();
    } else {
      this.wasUnlocked = false;
      this.visibility.hideCompanion();
      this.visibility.showSettings();
    }
    return state;
  }

  // Re-evaluate from persisted state. Locking always hides the companion
  // immediately; revocation also surfaces Settings when the companion had been
  // unlocked. Unlocking only reveals the companion for an explicit completion,
  // never from an ordinary read or an unpersisted migration proposal.
  sync(options: OnboardingSyncOptions = {}): OnboardingState {
    if (this.syncing) return this.state();
    this.syncing = true;
    try {
      const state = this.state();
      if (!onboardingCompanionUnlocked(state)) {
        const wasUnlocked = this.wasUnlocked;
        this.wasUnlocked = false;
        this.visibility.hideCompanion();
        if (options.showSettingsOnLock && wasUnlocked) this.visibility.showSettings();
      } else {
        if (options.revealCompanion) {
          this.wasUnlocked = true;
          this.visibility.showCompanion();
          this.visibility.hideSettings();
        } else {
          this.wasUnlocked = true;
        }
      }
      return state;
    } finally {
      this.syncing = false;
    }
  }

  // Explicit renderer-authorized actions persist only validated markers.
  progress(step: unknown): OnboardingState {
    try {
      this.store.progress(this.inputs(), step);
    } catch (error) {
      this.sync({ showSettingsOnLock: true });
      throw error;
    }
    this.sync({ showSettingsOnLock: true });
    return this.state();
  }

  complete(outcome: unknown = "completed"): OnboardingState {
    try {
      this.store.complete(this.inputs(), outcome);
    } catch (error) {
      this.sync({ showSettingsOnLock: true });
      throw error;
    }
    this.sync({ revealCompanion: true });
    return this.state();
  }

  voiceLater(): OnboardingState {
    try {
      this.store.completeVoiceLater(this.inputs());
    } catch (error) {
      this.sync({ showSettingsOnLock: true });
      throw error;
    }
    this.sync({ revealCompanion: true });
    return this.state();
  }
}
