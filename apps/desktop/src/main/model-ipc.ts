// Guarded IPC surface for WP 11.5 ModelManager. The renderer supplies only a
// component ID (never URLs, hashes, paths, manifests, runtime modules, or
// executable definitions); every handler validates the sender through the
// shared application guard, maps errors to stable error IDs without exposing
// filesystem paths or raw network/error details, and delegates to the single
// authoritative ModelManager instance in Electron main.

import { ModelManagerError, modelErrorCode, type ModelManager } from "./model-manager";
import type { ModelStatus } from "../../../../packages/contracts/src/models";

export type ModelIpcEvent = unknown;
export type ModelIpcGuard = (event: ModelIpcEvent) => void;
export type ModelIpcMainLike = {
  handle(channel: string, listener: (event: ModelIpcEvent, ...args: unknown[]) => unknown): void;
};

export const MODEL_IPC_CHANNELS = Object.freeze({
  status: "setup:model-status",
  install: "setup:model-install",
  cancel: "setup:model-cancel",
  repair: "setup:model-repair",
  remove: "setup:model-remove"
} as const);

export function registerModelIpc(
  ipcMain: ModelIpcMainLike,
  guard: ModelIpcGuard,
  getManager: () => Pick<ModelManager, "status" | "install" | "cancel" | "repair" | "remove"> | null
): void {
  const modelCall = async <T>(event: ModelIpcEvent, operation: () => Promise<T>): Promise<T> => {
    guard(event);
    try {
      return await operation();
    } catch (error) {
      // Stable error ID only: never leak raw filesystem paths, signed CDN URLs,
      // or raw network/error strings to the renderer.
      throw new Error(modelErrorCode(error));
    }
  };
  const requireManager = (): Pick<ModelManager, "status" | "install" | "cancel" | "repair" | "remove"> => {
    const manager = getManager();
    if (!manager) throw new ModelManagerError("model_storage_unavailable");
    return manager;
  };
  // Model status queries are read-only and never trigger network or mutation.
  ipcMain.handle(MODEL_IPC_CHANNELS.status, (event, componentId: unknown) =>
    modelCall(event, () => requireManager().status(componentId)));
  ipcMain.handle(MODEL_IPC_CHANNELS.install, (event, componentId: unknown) =>
    modelCall(event, () => requireManager().install(componentId)));
  ipcMain.handle(MODEL_IPC_CHANNELS.cancel, (event) =>
    modelCall(event, () => getManager()?.cancel() ?? Promise.resolve({ cancelled: false })));
  ipcMain.handle(MODEL_IPC_CHANNELS.repair, (event, componentId: unknown) =>
    modelCall(event, () => requireManager().repair(componentId)));
  ipcMain.handle(MODEL_IPC_CHANNELS.remove, (event, componentId: unknown) =>
    modelCall(event, () => requireManager().remove(componentId)));
}

export type ModelIpcResult = Promise<ModelStatus | { cancelled: boolean }>;
