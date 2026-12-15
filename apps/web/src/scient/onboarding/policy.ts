export type ScientOnboardingPresentationStatus =
  | "unseen"
  | "in-progress"
  | "dismissed"
  | "completed";

export type ScientOnboardingEntryDecision = "wait" | "present" | "bypass" | "complete-silently";

/**
 * Resolve whether the automatic first-run surface belongs on the empty chat
 * route. The host route remains responsible for environment connection; this
 * decision starts only after the environment and its entity shell are ready.
 */
export function resolveScientOnboardingEntry(input: {
  readonly status: ScientOnboardingPresentationStatus;
  readonly shellBootstrapped: boolean;
  readonly primaryEnvironmentReady: boolean;
  readonly operateAccess: "granted" | "denied" | "pending";
  readonly hasExistingActivity: boolean;
  readonly providerReady: boolean;
  /** A connection finishing on this screen should leave Continue available. */
  readonly presentationActive?: boolean;
}): ScientOnboardingEntryDecision {
  if (input.status === "dismissed" || input.status === "completed") return "bypass";
  if (!input.shellBootstrapped || !input.primaryEnvironmentReady) return "wait";
  if (input.operateAccess === "pending") return "wait";
  if (input.operateAccess === "denied") return "bypass";
  if ((input.hasExistingActivity || input.providerReady) && !input.presentationActive)
    return "complete-silently";
  return "present";
}

export function shouldDismissScientOnboardingOnManualExit(
  status: ScientOnboardingPresentationStatus,
): boolean {
  return status === "unseen" || status === "in-progress";
}
