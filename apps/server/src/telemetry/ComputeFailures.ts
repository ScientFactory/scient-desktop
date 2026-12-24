import type { FailureOwner } from "@scientfactory/analytics";

import { packageInstallAttribution, type FailureAttribution } from "./FailureAttribution.ts";
import { packageInstallFacts } from "./PackageInstallAnalytics.ts";

/** The step of a session start that failed. */
export type ComputeStartStep =
  | "admission"
  | "project"
  | "discovery"
  | "verification"
  /** Scient's own preparation of a run: its results folder, parameters and inputs. */
  | "setup"
  /** Preparing the launch, which can include adding Scient's private kernel. */
  | "launch"
  | "connection"
  /** The runtime opened but ended, or could not do what a session needs, before it was ready. */
  | "handshake";

/** What the code that failed knew: the step, whose runtime it was, and the owner if certain. */
export interface ComputeFailureMark {
  readonly step?: ComputeStartStep;
  readonly managed?: boolean;
  readonly attribution?: FailureAttribution;
}

const marked = new WeakMap<object, ComputeFailureMark>();

/** Marks a Compute error where it happens; the error itself is unchanged. */
export function markComputeFailure<E extends object>(error: E, mark: ComputeFailureMark): E {
  marked.set(error, { ...marked.get(error), ...mark });
  return error;
}

const fieldOf = (value: object, key: string): unknown => (value as Record<string, unknown>)[key];

/** An error and the causes it wraps, outermost first. */
function* causes(error: unknown): Generator<object> {
  let current = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth += 1) {
    yield current;
    current = fieldOf(current, "cause");
  }
}

/** The marks along an error's causes; what the outermost one says wins. */
function computeFailureMark(error: unknown): ComputeFailureMark | undefined {
  const marks = [...causes(error)].flatMap((cause) => marked.get(cause) ?? []);
  return marks.length === 0 ? undefined : Object.assign({}, ...marks.toReversed());
}

/** Compute's typed errors whose `reason` is one of their own closed literals. */
const COMPUTE_ERROR_TAGS: ReadonlySet<unknown> = new Set([
  "ComputeOperationError",
  "ComputeGatewayError",
]);

function computeReason(error: unknown): string | undefined {
  for (const cause of causes(error)) {
    const reason = fieldOf(cause, "reason");
    if (COMPUTE_ERROR_TAGS.has(fieldOf(cause, "_tag")) && typeof reason === "string") return reason;
  }
  return undefined;
}

/**
 * Whose failure a session start was: the one rule for sessions, their runs, notebooks and agents'
 * tool calls. Scient-managed Python is Scient's promise. A person's own Python that passed its
 * check and then would not launch or connect may be either's fault, so that stays unknown.
 */
export function computeStartAttribution(
  reason: string | undefined,
  { step, managed = false, attribution }: ComputeFailureMark = {},
): FailureAttribution {
  if (attribution !== undefined) return attribution;
  const theirs: FailureOwner = managed ? "scient" : "environment";
  switch (reason) {
    case "capacity-reached":
      return { failureOwner: "scient", failureCategory: "capacity-reached" };
    case "persistence-failed":
      return { failureOwner: "scient", failureCategory: "persistence-failed" };
    case "workspace-changed":
      return { failureOwner: "input", failureCategory: "workspace-changed" };
    case "runtime-missing":
    case "language-unavailable":
      return { failureOwner: "environment", failureCategory: "runtime-missing" };
    case "capability-missing":
      return { failureOwner: theirs, failureCategory: "missing-capability" };
    case "runtime-unusable":
      return {
        // Failing the check is the runtime's own; failing later says nothing about whose it was.
        failureOwner: step === "verification" || managed ? theirs : "unknown",
        failureCategory: "runtime-unusable",
      };
    case "transport-failed":
      return { failureOwner: managed ? "scient" : "unknown", failureCategory: "runtime-start" };
    default:
      return { failureOwner: "unknown", failureCategory: "unknown" };
  }
}

/** A start's failure as telemetry sends it: its owner, category and step. */
export interface ComputeStartFailure extends FailureAttribution {
  readonly failureStep?: ComputeStartStep;
}

export function computeStartFailure(error: unknown): ComputeStartFailure {
  const mark = computeFailureMark(error);
  return {
    ...computeStartAttribution(computeReason(error), mark),
    ...(mark?.step === undefined ? {} : { failureStep: mark.step }),
  };
}

/** The attribution of an error that is a failed session start, or undefined for any other. */
export function failedComputeStart(error: unknown): FailureAttribution | undefined {
  const started = [...causes(error)].some(
    (cause) =>
      COMPUTE_ERROR_TAGS.has(fieldOf(cause, "_tag")) && fieldOf(cause, "operation") === "start",
  );
  return started || computeFailureMark(error) !== undefined
    ? computeStartAttribution(computeReason(error), computeFailureMark(error))
    : undefined;
}

/**
 * Who each Compute reason belongs to when an agent's tool call fails on it and nothing more is
 * known: a session or run the call named wrongly is its input, a full host or a lost connection
 * is Scient's, and a runtime problem may be anyone's.
 */
const COMPUTE_TOOL_CLASS_OWNERS: Readonly<Record<string, FailureOwner>> = {
  compute_session_not_found: "input",
  compute_session_not_running: "input",
  compute_session_terminal: "input",
  compute_session_conflict: "input",
  compute_generation_stale: "input",
  compute_workspace_changed: "input",
  compute_source_not_runnable: "input",
  compute_execution_not_found: "input",
  compute_execution_already_finished: "input",
  compute_execution_conflict: "input",
  compute_project_not_initialized: "input",
  compute_source_invalid: "input",
  compute_runtime_missing: "environment",
  compute_runtime_not_found: "environment",
  compute_runtime_unusable: "unknown",
  compute_language_unavailable: "environment",
  compute_capability_missing: "environment",
  compute_queue_full: "scient",
  compute_capacity_reached: "scient",
  compute_transport_failed: "scient",
  compute_persistence_failed: "scient",
  compute_settings_failed: "scient",
  compute_operation_failed: "unknown",
};

export interface ComputeToolFailure {
  readonly failureClass: string;
  readonly failureOwner: FailureOwner;
}

/**
 * The closed class and owner of a Compute error an agent's tool call failed with, from its typed
 * `reason` and marks; undefined for any other error. A failed start or package add has the same
 * owner here as in its own event.
 */
export function computeToolFailure(error: unknown): ComputeToolFailure | undefined {
  const reason = computeReason(error);
  if (reason === undefined) return undefined;
  const failureClass = `compute_${reason.replaceAll("-", "_")}`;
  if (!Object.hasOwn(COMPUTE_TOOL_CLASS_OWNERS, failureClass)) return undefined;
  const install = packageInstallFacts(error);
  const known =
    install.failure === undefined
      ? failedComputeStart(error)
      : packageInstallAttribution(install.failure, install.managed);
  return {
    failureClass,
    failureOwner: known?.failureOwner ?? COMPUTE_TOOL_CLASS_OWNERS[failureClass]!,
  };
}
