// Explicit startup readiness boundary for main-process boot().
//
// ModelManager status callbacks, ManagedClient notifications, speech preview
// updates and controller change callbacks can fire while boot() is still
// constructing controllers. setupSend() must never touch a controller that
// does not exist yet, and no callback may observe a half-wired SetupState.
// boot() constructs every controller referenced by setupState(), marks the
// gate ready, then runs ModelManager.initialize() and emits the final state.
import type { ModelStatus } from "../../../../packages/contracts/src/models";

export const DEFAULT_SETUP_MODEL_STATUS: ModelStatus = {
  id: "cohere-transcribe-2-nano-q5_k_m",
  state: "missing",
  expectedBytes: 385788960
};

// Single source of truth for the model field in SetupState. The live manager
// status wins (initialize() and mutations update it synchronously); the saved
// initialization result remains the fallback before/without a manager.
export function setupModelStatus(
  manager: { currentStatus(): ModelStatus } | null,
  initial: ModelStatus | null
): ModelStatus {
  return manager?.currentStatus() ?? initial ?? { ...DEFAULT_SETUP_MODEL_STATUS };
}

export class StartupGate {
  #ready = false;

  get ready(): boolean {
    return this.#ready;
  }

  markReady(): void {
    this.#ready = true;
  }

  // Runs `read` only once startup is ready; otherwise returns null so the
  // caller can skip dispatch without throwing or observing partial state.
  whenReady<T>(read: () => T): T | null {
    if (!this.#ready) return null;
    return read();
  }
}
