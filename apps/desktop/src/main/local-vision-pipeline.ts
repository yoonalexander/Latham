import {
  assertCoordinateDispatchAuthorized,
  fuseVisualGrounding,
  type CoordinateConfirmation,
  type DispatchAuthorizationResult,
  type GroundingProposal,
  type GroundingUiaCandidate,
  type OcrToken,
  type VlmTargetProposal,
  type WindowGeometryBinding
} from "../../../../packages/decisions/src";
import {
  redactVisionCapture,
  validateVisionCaptureScope,
  zeroImageBuffer,
  type SensitiveRegion,
  type VisionCaptureScope
} from "../../../../packages/observations/src/vision-redaction";
import type { LocalReasoningWorker } from "./local-reasoning-worker";

export type LocalVisionPipelineInput = {
  proposalId: string;
  command: string;
  scope: VisionCaptureScope;
  sourcePng: Buffer;
  sensitiveRegions: readonly SensitiveRegion[];
  binding: WindowGeometryBinding;
  liveBinding?: WindowGeometryBinding;
  confirmation?: CoordinateConfirmation;
  uiaCandidates: readonly GroundingUiaCandidate[];
  ocrTokens?: readonly OcrToken[];
  deniedApps?: readonly string[];
  deniedOrigins?: readonly string[];
  worker: Pick<LocalReasoningWorker, "completeVision">;
  parseVlmTarget?: (rawText: string) => VlmTargetProposal | undefined;
  paddingPx?: number;
  signal?: AbortSignal;
};

export type LocalVisionPipelineResult = {
  proposal: GroundingProposal;
  authorization?: DispatchAuthorizationResult;
  redactedCount: number;
  redactedKinds: string[];
  rawVisionText: string;
};

export async function runLocalVisionGrounding(
  input: LocalVisionPipelineInput
): Promise<LocalVisionPipelineResult> {
  // 1. Fail-closed capture scope gate before any pixel handling.
  validateVisionCaptureScope(input.scope);

  // 2. Strictly in-memory pixel redaction; zero temp image files.
  const redacted = redactVisionCapture(
    input.scope,
    input.sourcePng,
    input.sensitiveRegions,
    input.paddingPx ?? 4
  );

  try {
    // 3. Local-only multimodal inference via isolated loopback sidecar.
    // Never falls back silently to Gemini Vision.
    const vision = await input.worker.completeVision({
      systemPrompt: "Ground only the requested non-sensitive UI element.",
      userPrompt: input.command,
      imagePng: redacted.png,
      ...(input.signal ? { signal: input.signal } : {})
    });

    const vlmTarget = input.parseVlmTarget ? input.parseVlmTarget(vision.text) : undefined;
    const redactedRects = input.sensitiveRegions
      .map(r => r.bounds)
      .filter((b): b is NonNullable<typeof b> => b != null);

    // 4. Hybrid grounding preferring UIA, blocking excluded/redacted overlaps.
    const proposal = fuseVisualGrounding({
      id: input.proposalId,
      command: input.command,
      binding: input.binding,
      uiaCandidates: input.uiaCandidates,
      ...(input.ocrTokens ? { ocrTokens: input.ocrTokens } : {}),
      ...(vlmTarget ? { vlmTarget } : {}),
      ...(input.deniedApps ? { deniedApps: input.deniedApps } : {}),
      ...(input.deniedOrigins ? { deniedOrigins: input.deniedOrigins } : {}),
      redactedRects
    });

    // 5. Optional live geometry + separate coordinate confirmation check.
    const authorization =
      proposal.kind === "coordinate" && input.liveBinding
        ? assertCoordinateDispatchAuthorized(
            proposal,
            input.liveBinding,
            input.confirmation ?? { confirmed: false, proposalId: proposal.id }
          )
        : undefined;

    return {
      proposal,
      ...(authorization ? { authorization } : {}),
      redactedCount: redacted.redactedCount,
      redactedKinds: redacted.redactedKinds,
      rawVisionText: vision.text
    };
  } finally {
    // 6. Always wipe redacted PNG buffer bytes on completion, error, or cancel.
    zeroImageBuffer(redacted.png);
  }
}
