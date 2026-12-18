import { describe, test, expect, vi } from "vitest";
import { SpeechActivation, activateSpeech, type ActivationHooks } from "../../apps/desktop/src/main/speech-activation";
import type { SpeechProviderId } from "../../packages/contracts/src/setup";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function hooks(overrides: Partial<ActivationHooks> = {}): ActivationHooks {
  return {
    prepareSession: vi.fn(async () => {}),
    useComputer: vi.fn(async () => {}),
    useChrome: vi.fn(async () => {}),
    useDesktop: vi.fn(async () => {}),
    prepareChrome: vi.fn(async () => {}),
    assertDesktopReady: vi.fn(),
    ...overrides,
  };
}

describe("WP 11.4.4 — speech activation fencing", () => {
  test("companion activation reserves a generation and provider before async preflight and shares the token with target setup", async () => {
    const provider: SpeechProviderId = "cohere_nano";
    const activation = new SpeechActivation(() => provider);
    const preflight = deferred<void>();
    const h = hooks({ prepareSession: vi.fn(() => preflight.promise) });

    const pending = activateSpeech(activation, h, { kind: "companion", target: "computer", stillHeld: () => true });
    // Generation and provider are reserved before the first await.
    expect(activation.current()).toBe(1);
    expect(h.prepareSession).toHaveBeenCalledTimes(1);
    expect(h.useComputer).not.toHaveBeenCalled();

    preflight.resolve();
    const outcome = await pending;
    expect(outcome).toEqual({ status: "ready", token: { generation: 1, provider: "cohere_nano" } });
    expect(h.useComputer).toHaveBeenCalledWith(1);
  });

  test("provider change during async preflight invalidates the activation before target setup", async () => {
    let provider: SpeechProviderId = "cohere_nano";
    const activation = new SpeechActivation(() => provider);
    const preflight = deferred<void>();
    const h = hooks({ prepareSession: vi.fn(() => preflight.promise) });

    const pending = activateSpeech(activation, h, { kind: "companion", target: "computer", stillHeld: () => true });
    provider = "whisper_cpp";
    preflight.resolve();

    expect(await pending).toEqual({ status: "stale" });
    expect(h.useComputer).not.toHaveBeenCalled();
  });

  test("Stop/invalidate during preflight or target fence yields stale without later side effects", async () => {
    const activation = new SpeechActivation(() => "cohere_nano");
    const preflight = deferred<void>();
    const firstHooks = hooks({ prepareSession: vi.fn(() => preflight.promise) });
    const first = activateSpeech(activation, firstHooks, { kind: "companion", target: "computer", stillHeld: () => true });
    activation.invalidate();
    preflight.resolve();
    expect(await first).toEqual({ status: "stale" });
    expect(firstHooks.useComputer).not.toHaveBeenCalled();

    const computerStarted = deferred<void>();
    const computerFence = deferred<void>();
    const secondHooks = hooks({ useComputer: vi.fn(async () => { computerStarted.resolve(); await computerFence.promise; }) });
    const second = activateSpeech(activation, secondHooks, { kind: "companion", target: "computer", stillHeld: () => true });
    await computerStarted.promise;
    expect(secondHooks.useComputer).toHaveBeenCalledTimes(1);
    activation.invalidate();
    computerFence.resolve();
    expect(await second).toEqual({ status: "stale" });
    expect(secondHooks.prepareChrome).not.toHaveBeenCalled();
  });

  test("hooks that invalidate the activation synchronously are detected after their await", async () => {
    const activation = new SpeechActivation(() => "cohere_nano");
    const h = hooks({
      prepareSession: vi.fn(async () => { activation.invalidate(); }),
    });
    expect(await activateSpeech(activation, h, { kind: "companion", target: "computer", stillHeld: () => true })).toEqual({ status: "stale" });
    expect(h.useComputer).not.toHaveBeenCalled();
  });

  test("Settings activation preserves ordering: prepare computer target before speech session", async () => {
    const activation = new SpeechActivation(() => "cohere_nano");
    const order: string[] = [];
    const h = hooks({
      prepareSession: vi.fn(async () => { order.push("session"); }),
      useComputer: vi.fn(async token => { order.push(`computer:${token}`); }),
    });

    const outcome = await activateSpeech(activation, h, { kind: "settings", target: "computer" });
    expect(outcome).toMatchObject({ status: "ready", token: { generation: 1, provider: "cohere_nano" } });
    expect(order).toEqual(["computer:1", "session"]);
    expect(h.useChrome).not.toHaveBeenCalled();
    expect(h.useDesktop).not.toHaveBeenCalled();
  });

  test("Settings hands-free activation uses its validated target, not another target's setup path", async () => {
    const activation = new SpeechActivation(() => "cohere_nano");
    const h = hooks();
    const outcome = await activateSpeech(activation, h, { kind: "settings", target: "desktop" });
    expect(outcome.status).toBe("ready");
    expect(h.prepareSession).toHaveBeenCalledTimes(1);
    expect(h.useComputer).not.toHaveBeenCalled();
    expect(h.useChrome).not.toHaveBeenCalled();
    expect(h.useDesktop).not.toHaveBeenCalled();
  });

  test("Settings activation invalidated while preparing the computer target never starts hands-free", async () => {
    const activation = new SpeechActivation(() => "cohere_nano");
    const started = deferred<void>();
    const fence = deferred<void>();
    const h = hooks({ useComputer: vi.fn(async () => { started.resolve(); await fence.promise; }) });
    const pending = activateSpeech(activation, h, { kind: "settings", target: "computer" });
    await started.promise;
    activation.invalidate();
    fence.resolve();
    expect(await pending).toEqual({ status: "stale" });
    expect(h.prepareSession).not.toHaveBeenCalled();
  });

  test("companion Chrome path shares the token with the focus fence and surfaces cancellation", async () => {
    const activation = new SpeechActivation(() => "cohere_nano");
    const prepareStarted = deferred<void>();
    const chromeFence = deferred<void>();
    const prepareChrome = vi.fn(async (token: number, isCurrent: () => boolean, stillHeld: () => boolean) => {
      expect(token).toBe(1);
      expect(isCurrent()).toBe(true);
      expect(stillHeld()).toBe(true);
      prepareStarted.resolve();
      await chromeFence.promise;
    });
    const h = hooks({ useChrome: vi.fn(async () => {}), prepareChrome });
    const pending = activateSpeech(activation, h, { kind: "companion", target: "chrome", stillHeld: () => true });
    await prepareStarted.promise;
    expect(h.useChrome).toHaveBeenCalledWith(1);
    expect(prepareChrome).toHaveBeenCalledTimes(1);
    chromeFence.resolve();
    expect((await pending).status).toBe("ready");

    const cancelledActivation = new SpeechActivation(() => "cohere_nano");
    const cancelledHooks = hooks({
      prepareChrome: vi.fn(async () => { throw new Error("cancelled"); }),
    });
    const cancelled = await activateSpeech(cancelledActivation, cancelledHooks, { kind: "companion", target: "chrome", stillHeld: () => false });
    expect(cancelled.status).toBe("failed");
    expect((cancelled as { error: Error }).error.message).toBe("cancelled");
  });

  test("a superseded activation never surfaces its hook failure", async () => {
    const activation = new SpeechActivation(() => "cohere_nano");
    const preflight = deferred<void>();
    const h = hooks({ prepareSession: vi.fn(() => preflight.promise) });
    const pending = activateSpeech(activation, h, { kind: "companion", target: "computer", stillHeld: () => true });
    activation.invalidate();
    preflight.reject(new Error("prepare_failed"));
    expect(await pending).toEqual({ status: "stale" });
  });

  test("companion activation requires the hold to remain held before starting", async () => {
    const activation = new SpeechActivation(() => "cohere_nano");
    const h = hooks();
    const outcome = await activateSpeech(activation, h, { kind: "companion", target: "desktop", stillHeld: () => false });
    expect(outcome.status).toBe("failed");
    expect((outcome as { error: Error }).error.message).toBe("cancelled");
    expect(h.assertDesktopReady).toHaveBeenCalledTimes(1);
  });
});
