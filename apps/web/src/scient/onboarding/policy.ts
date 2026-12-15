export type ScientOnboardingPresentationStatus =
  | "unseen"
  | "in-progress"
  | "dismissed"
  | "completed";

export type ScientOnboardingEntryDecision = "wait" | "present" | "bypass" | "complete-silently";

export type ScientOnboardingStep = "agent" | "start";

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
  /** Keep an open flow alive while its import creates the first project. */
  readonly presentationActive?: boolean;
}): ScientOnboardingEntryDecision {
  if (input.status === "dismissed" || input.status === "completed") return "bypass";
  if (!input.shellBootstrapped || !input.primaryEnvironmentReady) return "wait";
  if (input.operateAccess === "pending") return "wait";
  if (input.operateAccess === "denied") return "bypass";
  if (input.hasExistingActivity && !input.presentationActive) return "complete-silently";
  return "present";
}

/**
 * Keep the automatic journey short by omitting setup that is already true.
 * Manual replay intentionally includes every step so users can review or
 * change their setup from Settings without resetting anything first.
 */
export function resolveScientOnboardingJourney(input: {
  readonly mode: "automatic" | "manual";
  readonly providerReady: boolean;
}): ReadonlyArray<ScientOnboardingStep> {
  return input.mode === "automatic" && input.providerReady ? ["start"] : ["agent", "start"];
}

export function resolveResumableScientOnboardingStep(input: {
  readonly journey: ReadonlyArray<ScientOnboardingStep>;
  readonly lastStep: ScientOnboardingStep | "preferences" | null;
}): ScientOnboardingStep {
  // Old installations may have stopped on the retired "preferences" step.
  return input.journey.find((step) => step === input.lastStep) ?? input.journey[0] ?? "start";
}

export function shouldDismissScientOnboardingOnManualExit(
  status: ScientOnboardingPresentationStatus,
): boolean {
  return status === "unseen" || status === "in-progress";
}
