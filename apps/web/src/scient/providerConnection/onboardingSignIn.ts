import type { ProviderConnectionOperation } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createContext } from "react";
import type { ProviderSignInKey } from "./providerSignInRequests";

export interface OnboardingSignIn {
  readonly beginLaunch?: (
    provider: ServerProvider,
    field: "operation" | "accountOperation",
  ) => (operation: ProviderConnectionOperation | null | undefined) => void;
  readonly hasOtherLogin?: (instanceId: ProviderSignInKey["instanceId"]) => boolean;
  readonly usesSystemBrowser?: boolean;
  readonly chromeProfile: string | null | undefined;
  readonly requested: (key: ProviderSignInKey, id: string, hasDesktopReturn?: boolean) => void;
  readonly installed: (key: ProviderSignInKey) => void;
}

// Scoped to a single open provider dialog, across its runtime and account views.
export const ManagedInstallContext = createContext<((operationId: string) => void) | null>(null);

export const OnboardingSignInContext = createContext<OnboardingSignIn | null>(null);

// Reminder dialogs and toast actions live outside the onboarding tree. Only the
// initiating request can borrow this step's current selection, while it is mounted.
const requests = new Map<string, OnboardingSignIn>();

export function bindOnboardingSignIn(id: string, context: OnboardingSignIn) {
  requests.set(id, context);
  return () => {
    if (requests.get(id) === context) requests.delete(id);
  };
}

export function onboardingForRequest(id: string | undefined) {
  return id ? (requests.get(id) ?? null) : null;
}
