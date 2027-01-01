import { createContext, type ReactNode } from "react";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  isActiveProviderConnectionOperation,
  isActiveProviderRuntimeOperation,
  isProviderRuntimePresentedAsInstalled,
  isSelectedManagedRuntimeUnhealthy,
  needsManagedRuntimeRecovery,
} from "./providerConnectionPresentation";

/** Only the detail card consolidates controls. Standalone setup and onboarding keep their own layout. */
export const ProviderCardContext = createContext<{
  readonly header: HTMLDivElement | null;
  readonly assistedSignIn: boolean;
  readonly managedInstall: ReactNode;
  readonly busy: boolean;
} | null>(null);

export function needsProviderCardRepair(provider: ServerProvider): boolean {
  const runtime = provider.connection?.runtime;
  return (
    runtime?.source === "scient_managed" &&
    runtime.actions.includes("repair") &&
    (isSelectedManagedRuntimeUnhealthy(runtime) ||
      needsManagedRuntimeRecovery(provider) ||
      (!provider.installed && !provider.probePending && runtime.healthy !== true))
  );
}

export function resolveProviderSettingsHeaderAction(
  provider: ServerProvider,
): "install" | "sign-in" | "manage" {
  if (
    !provider.enabled ||
    provider.probePending === true ||
    isActiveProviderRuntimeOperation(provider.connection?.runtime?.operation ?? null) ||
    isActiveProviderConnectionOperation(provider.connection?.operation ?? null)
  )
    return "manage";
  const installed = isProviderRuntimePresentedAsInstalled(provider);
  if (!installed && provider.connection?.runtime?.actions.includes("install")) return "install";
  if (
    installed &&
    provider.auth.required !== false &&
    provider.auth.status !== "authenticated" &&
    (provider.connection?.methods.length ?? 0) > 0
  )
    return "sign-in";
  return "manage";
}
