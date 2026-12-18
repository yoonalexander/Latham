// Production activation fencing for microphone ownership.
//
// Every speech activation (companion push-to-talk and the Settings
// "start hands-free" path) reserves a monotonic activation identity together
// with the speech provider selected at reservation time, before its first
// asynchronous operation. Any Stop, hide, reset, executor takeover or provider
// change invalidates that identity, so a superseded activation can never begin
// recording or overwrite a newer activation's state.
//
// `useComputer`/`useChrome`/`useDesktop` accept the activation generation so
// their own focus fences share the caller's identity instead of incrementing a
// second, unrelated generation that would invalidate the caller.

import type { HandsfreeTarget } from "../../../../packages/contracts/src/handsfree";
import type { SpeechProviderId } from "../../../../packages/contracts/src/setup";

export type ActivationToken = {
  readonly generation: number;
  readonly provider: SpeechProviderId;
};

export class SpeechActivation {
  #value = 0;
  constructor(private readonly provider: () => SpeechProviderId) {}

  current(): number { return this.#value; }
  next(): number { return ++this.#value; }
  invalidate(): void { this.#value++; }

  /** Reserve a new activation identity and capture the selected speech provider. */
  reserve(): ActivationToken {
    return { generation: ++this.#value, provider: this.provider() };
  }

  /** True while the token is still the latest activation and the provider is unchanged. */
  isCurrent(token: ActivationToken): boolean {
    return token.generation === this.#value && token.provider === this.provider();
  }
}

export type ActivationHooks = {
  prepareSession(): Promise<void>;
  useComputer(token: number): Promise<void>;
  useChrome(token: number): Promise<void>;
  useDesktop(token: number): Promise<void>;
  /** Companion Chrome path: confirm the extension focus fence, then resume. */
  prepareChrome(token: number, isCurrent: () => boolean, stillHeld: () => boolean): Promise<void>;
  assertDesktopReady(): void;
};

export type ActivationPlan =
  | { readonly kind: "companion"; readonly target: HandsfreeTarget; readonly stillHeld: () => boolean }
  | { readonly kind: "settings"; readonly target: HandsfreeTarget };

export type ActivationOutcome =
  | { readonly status: "ready"; readonly token: ActivationToken }
  | { readonly status: "stale" }
  | { readonly status: "failed"; readonly error: unknown };

export async function activateSpeech(
  activation: SpeechActivation,
  hooks: ActivationHooks,
  plan: ActivationPlan,
): Promise<ActivationOutcome> {
  const token = activation.reserve();
  const isCurrent = (): boolean => activation.isCurrent(token);
  try {
    if (plan.kind === "settings") {
      // Preserve the approved Settings ordering: prepare the target first,
      // then warm/validate speech before handing the microphone to Settings.
      if (plan.target === "computer") {
        await hooks.useComputer(token.generation);
        if (!isCurrent()) return { status: "stale" };
      }
      await hooks.prepareSession();
      if (!isCurrent()) return { status: "stale" };
      return { status: "ready", token };
    }

    // Preserve the approved companion ordering: speech preflight first, then
    // prepare the selected target.
    await hooks.prepareSession();
    if (!isCurrent()) return { status: "stale" };

    if (plan.target === "computer") {
      await hooks.useComputer(token.generation);
      if (!isCurrent()) return { status: "stale" };
    } else if (plan.target === "chrome") {
      await hooks.useChrome(token.generation);
      if (!isCurrent()) return { status: "stale" };
      await hooks.prepareChrome(token.generation, isCurrent, plan.stillHeld);
      if (!isCurrent()) return { status: "stale" };
    } else {
      await hooks.useDesktop(token.generation);
      if (!isCurrent()) return { status: "stale" };
      hooks.assertDesktopReady();
    }

    if (!plan.stillHeld()) throw new Error("cancelled");
    if (!isCurrent()) return { status: "stale" };
    return { status: "ready", token };
  } catch (error) {
    // A superseded activation must never surface an error or overwrite a newer
    // activation's state. Only the still-current activation reports failure.
    return isCurrent() ? { status: "failed", error } : { status: "stale" };
  }
}
