import type { ServerProvider } from "@t3tools/contracts";
import { isClearComposerCommand } from "@t3tools/shared/composerTrigger";
import { isUsageLimitsCommand } from "@t3tools/shared/usageLimits";

import { isStandaloneForkSlashCommand } from "../../composer-logic";
import {
  codexOpenAiFeedbackText,
  parseScientFeedbackCommand,
} from "../feedback/feedbackSlashCommand";
import { providerConnectionPresentation } from "./providerConnectionPresentation";
import { scientAgentAccountOperation, scientAgentAccounts } from "./scientAgentAccountList";

/**
 * Scient Agent or Oh My Pi, installed and checked, with no model yet. That is a setup step,
 * not a fault: both report it as a warning that needs no sign-in of their own.
 */
export function needsFirstModel(provider: ServerProvider): boolean {
  return (
    (provider.driver === "scient" || provider.driver === "omp") &&
    provider.enabled &&
    provider.installed &&
    provider.status === "warning" &&
    provider.auth.required === false &&
    provider.models.length === 0 &&
    provider.modelsRetained !== true &&
    provider.probePending !== true &&
    provider.connection?.operation?.status !== "failed" &&
    provider.connection?.runtime?.operation?.status !== "failed"
  );
}

/**
 * Certain to fail if sent, with setup to offer. An unknown sign-in is not certain: some agents
 * only check it as they start. A custom model may need no account.
 */
export function cannotAnswerUntilSetUp(provider: ServerProvider): boolean {
  return (
    needsFirstModel(provider) ||
    (provider.auth.status === "unauthenticated" &&
      providerConnectionPresentation(provider).kind === "not-connected" &&
      !provider.models.some((model) => model.isCustom && !model.unavailableReason))
  );
}

/** Whether the Manage card has an account to sign in to. */
export function canSignInFromManageCard(provider: ServerProvider): boolean {
  return provider.driver === "scient"
    ? (scientAgentAccounts(provider)?.length ?? 0) > 0 ||
        scientAgentAccountOperation(provider) !== null
    : (provider.connection?.methods.length ?? 0) > 0;
}

/** A command the app runs itself, so it works with no model. `/side` sends a message. */
export function runsWithoutModel(prompt: string): boolean {
  return (
    isUsageLimitsCommand(prompt) ||
    isClearComposerCommand(prompt) ||
    isStandaloneForkSlashCommand(prompt) ||
    parseScientFeedbackCommand(prompt) !== null ||
    codexOpenAiFeedbackText(prompt) !== null
  );
}
