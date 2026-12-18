// Production Settings microphone-test boundary.
//
// A Settings recording is transcribed only into Voice's reviewable transcript.
// It never dispatches a computer, browser, or desktop action; those paths stay
// behind their separate explicit IPC handlers and user review. The executor
// handles are passed through so this boundary can be exercised with real
// controllers and tested against accidental dispatch.

export type SettingsTranscriptionRoute = {
  voice: { finish(id: unknown, pcm: unknown): Promise<void> };
  computer: { run(goal: unknown): Promise<unknown> | unknown };
  browser: { run(instruction: unknown): Promise<unknown> | unknown };
  desktop: { run(instruction: unknown, app?: string): Promise<unknown> | unknown };
};

export async function finishSettingsTranscription(
  route: SettingsTranscriptionRoute,
  id: unknown,
  pcm: unknown,
): Promise<void> {
  // Only finalize the Voice turn. `computer`, `browser`, and `desktop` are
  // intentionally never invoked from Settings transcription.
  await route.voice.finish(id, pcm);
}
