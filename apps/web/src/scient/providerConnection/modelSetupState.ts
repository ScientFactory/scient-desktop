import type { ServerProvider } from "@t3tools/contracts";
import { parseCodexFeedbackCommand } from "@t3tools/client-runtime/state/threads";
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

/**
 * A command the app runs itself, so it works with no model. These are the conditions a send
 * uses (`useComposerSend`); otherwise the command is a message. `/side` always sends one.
 */
export function runsWithoutModel(
  prompt: string,
  draft: {
    /** Nothing is attached, and it is not a reply. */
    readonly holdsOnlyText: boolean;
    readonly usageLimits: boolean;
    readonly freshSession: boolean;
    /** Codex is selected, so its own feedback command is offered. */
    readonly codexFeedback: boolean;
    /** Scient's feedback is offered, so `/feedback` is Scient's, not Codex's. */
    readonly scientFeedback: boolean;
  },
): boolean {
  // With anything attached, this asks to remove it and sends nothing.
  if (draft.scientFeedback && parseScientFeedbackCommand(prompt) !== null) return true;
  if (!draft.holdsOnlyText) return false;
  const codexFeedback = draft.scientFeedback ? codexOpenAiFeedbackText(prompt) : prompt;
  return (
    (draft.usageLimits && isUsageLimitsCommand(prompt)) ||
    (draft.freshSession && isClearComposerCommand(prompt)) ||
    isStandaloneForkSlashCommand(prompt) ||
    (draft.codexFeedback &&
      codexFeedback !== null &&
      parseCodexFeedbackCommand(codexFeedback) !== null)
  );
}
