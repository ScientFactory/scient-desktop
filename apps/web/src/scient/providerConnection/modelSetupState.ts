import type { ServerProvider } from "@t3tools/contracts/server";
import { hasUsableModel } from "@t3tools/shared/model";

import {
  isProviderRuntimeOptional,
  providerConnectionKind,
} from "./providerConnectionPresentation";
import { scientAgentAccountOperation, scientAgentAccounts } from "./scientAgentAccountList";

/**
 * Scient Agent or Oh My Pi, installed and checked, with no model that can run. That is a setup
 * step, not a fault: both report it as a warning that needs no sign-in of their own.
 */
export function needsUsableModel(provider: ServerProvider): boolean {
  return (
    (provider.driver === "scient" || provider.driver === "omp") &&
    provider.enabled &&
    provider.installed &&
    provider.status === "warning" &&
    provider.auth.required === false &&
    !hasUsableModel(provider.models) &&
    provider.modelsRetained !== true &&
    provider.probePending !== true &&
    provider.connection?.operation?.status !== "failed" &&
    provider.connection?.runtime?.operation?.status !== "failed"
  );
}

/**
 * This launch's check found the agent missing: a failed check, or managed Codex signed out. An
 * unchecked agent (a warning, sign-in unknown) or an earlier launch's result may yet find it
 * installed. Grok Build answers without its optional CLI.
 */
export function agentIsMissing(provider: ServerProvider): boolean {
  return (
    providerConnectionKind(provider) === "not-installed" &&
    provider.probePending !== true &&
    provider.statusFromCache !== true &&
    !isProviderRuntimeOptional(provider) &&
    (provider.status === "error" || provider.auth.status === "unauthenticated")
  );
}

/**
 * Certain to fail if sent, with setup to offer. An unknown sign-in is not certain: some agents
 * only check it as they start. A selected custom model may need no account, but still needs the
 * agent installed.
 */
export function cannotAnswerUntilSetUp(
  provider: ServerProvider,
  selectedModel?: string | null,
): boolean {
  if (agentIsMissing(provider) || needsUsableModel(provider)) return true;
  // Native multi-model agents have no driver-level default; when every visible model is gone
  // (e.g. hidden or unavailable), gate dispatch instead of sending a blank model slug.
  if (
    (provider.driver === "scient" || provider.driver === "omp") &&
    provider.enabled &&
    provider.installed &&
    provider.status !== "error" &&
    provider.modelsRetained !== true &&
    provider.probePending !== true &&
    selectedModel !== undefined &&
    (selectedModel === null || selectedModel.trim().length === 0)
  ) {
    return true;
  }
  if (provider.auth.status !== "unauthenticated") return false;
  const presentation = providerConnectionKind(provider);
  const awaitingSignIn =
    presentation === "not-connected" ||
    (presentation === "connecting" && canSignInFromManageCard(provider));
  if (!awaitingSignIn) return false;
  const selectedIsAvailableCustom =
    typeof selectedModel === "string" &&
    selectedModel.length > 0 &&
    provider.models.some(
      (model) => model.slug === selectedModel && model.isCustom && !model.unavailableReason,
    );
  return !selectedIsAvailableCustom;
}

/** Whether the Manage card has an account to sign in to. */
export function canSignInFromManageCard(provider: ServerProvider): boolean {
  return provider.driver === "scient"
    ? (scientAgentAccounts(provider)?.length ?? 0) > 0 ||
        scientAgentAccountOperation(provider) !== null
    : (provider.connection?.methods.length ?? 0) > 0;
}
