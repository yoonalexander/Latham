import type { ModelManifest } from "../packages/contracts/src/models";

export const modelManifestOutput: string;
export function buildModelManifestObject(): ModelManifest;
export function renderModelManifestSource(manifest?: ModelManifest): string;
export function writeModelManifest(options?: { check?: boolean }): Promise<void>;
export type { ModelManifest };
