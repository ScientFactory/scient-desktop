import type { ServerProvider } from "@t3tools/contracts/server";

import {
  hasManagedProviderUpdate,
  startReviewedProviderRuntimeAction,
} from "./providerLifecycleActions";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";

export async function startAntigravitySignIn(
  controller: ProviderLifecycleController,
  provider?: ServerProvider,
): Promise<ServerProvider> {
  return controller.startConnection(
    provider?.connection?.methods.includes("antigravity_credentials")
      ? "antigravity_credentials"
      : "antigravity_google",
  );
}

export function updateAntigravityRuntime(
  controller: ProviderLifecycleController,
  provider: ServerProvider,
): Promise<ServerProvider> {
  if (hasManagedProviderUpdate(provider)) {
    return startReviewedProviderRuntimeAction(controller, "update");
  }
  return Promise.reject(new Error("No reviewed Antigravity update is currently available."));
}
