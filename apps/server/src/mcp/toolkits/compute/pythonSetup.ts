import { freshRunCall } from "../../../telemetry/NotebookRunAnalytics.ts";
import type { ComputeToolFailure } from "../../../telemetry/ComputeFailures.ts";

/**
 * What to do when no Python on this computer can run the agent's code: the one call that adds
 * Scient's own, then the same run again. Null when that would not help: another language, a Python
 * the user or the project chose, which stays chosen, or Scient's own that needs a repair.
 */
export function pythonSetupAdvice(failure: ComputeToolFailure | undefined): string | null {
  const start = failure?.facts;
  if (
    failure?.languageId !== "python" ||
    start?.runtimeChoice !== "automatic" ||
    (start.failureStep !== "discovery" && start.failureStep !== "verification") ||
    // Setup installs nothing over Scient's own Python, even when another one was tried first.
    failure.managedFound === true
  )
    return null;
  return "Scient can add its own Python (with NumPy, pandas, SciPy and Matplotlib) and leaves the user's software as it is. Tell the user, call scient_compute_setup without a package, and call it again while it is busy: a first install takes minutes. Then run the same code again.";
}

/** A failure's message with that advice, when it applies. */
export function withPythonSetupAdvice(
  message: string,
  failure: ComputeToolFailure | undefined,
): string {
  const advice = pythonSetupAdvice(failure);
  return advice === null ? message : `${message} ${advice}`;
}

/** A fresh run's outcome with that advice, when its session had no Python to start. */
export const adviseFreshRun = <
  Outcome extends { readonly _tag: string; readonly message?: string | undefined },
>(
  outcome: Outcome,
): Outcome => {
  const advice =
    outcome._tag === "failed" ? pythonSetupAdvice(freshRunCall(outcome).failure) : null;
  return advice === null
    ? outcome
    : { ...outcome, message: [outcome.message, advice].filter(Boolean).join(" ") };
};
