import { analyticsRuntimeOrigin, type FailureOwner } from "@scientfactory/analytics";

import { rememberBounded } from "./BoundedMap.ts";
import {
  computeRunAttribution,
  failedExecutionFacts,
  packageInstallAttribution,
  type FailureAttribution,
  type UnstartedProgram,
} from "./FailureAttribution.ts";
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

/** Why a session could not get a runtime, or the one it chose did not start. */
export type ComputeRuntimeProblem =
  /** Nothing for the language was found on this computer. */
  | "none-found"
  /** Only the Microsoft Store shortcuts were found, which are not an installed Python. */
  | "store-alias"
  /** The runtime a person or the project chose is no longer there. */
  | "selected-missing"
  | "environment-broken"
  | "managed-unavailable"
  | "unsupported-version"
  | "missing-requirement"
  /** The check refused it for a reason of the language's own. */
  | "unusable"
  /** The program could not be started: absent, not allowed, or another reason. */
  | "spawn-missing"
  | "spawn-denied"
  | "spawn-failed"
  /** The check started the program, which was silent, ended with an error or answered nonsense. */
  | "probe-timeout"
  | "probe-exit"
  | "probe-output"
  /** Scient could not add its own kernel, or the private Python that hosts it. */
  | "kernel-install"
  | "host-install"
  /** The runtime was started and never became ready. */
  | "start-timeout"
  | "start-exited"
  | "kernel-failed"
  | "ports-taken"
  | "bridge-mismatch";

/** A runtime as discovery describes it; only closed categories of it leave this module. */
interface FailedRuntime {
  readonly source: string;
  readonly languageVersion: string;
  readonly origin?: string | undefined;
}

/** A full host: its slots, the work that ends by itself, and the slots idle work holds. */
export interface ComputeCapacityMark {
  readonly limit: number;
  readonly working: number;
  readonly idle: number;
  readonly kept: number;
  readonly roomInMs: number | null;
}

/** What the code that failed knew: the step, whose runtime it was, and the owner if certain. */
export interface ComputeFailureMark {
  readonly step?: ComputeStartStep;
  readonly managed?: boolean;
  readonly attribution?: FailureAttribution;
  readonly problem?: ComputeRuntimeProblem;
  /** How the runtime was decided, and how many were found to decide from. */
  readonly runtimeChoice?: "automatic" | "explicit" | "project";
  readonly runtimesFound?: number;
  /** The runtime that should have run. */
  readonly runtime?: FailedRuntime;
  /** What held every slot of a full host, and in how long one could free; that wait is never sent. */
  readonly capacity?: ComputeCapacityMark;
  /** The language that was to run, for what the caller is told; no event reads it from here. */
  readonly languageId?: string;
  /** Whether Scient's own runtime was among those found; for the caller too, never sent. */
  readonly managedFound?: boolean;
}

const marked = new WeakMap<object, ComputeFailureMark>();

/** Marks a Compute error where it happens; the error itself is unchanged. */
export function markComputeFailure<E extends object>(error: E, mark: ComputeFailureMark): E {
  marked.set(error, { ...marked.get(error), ...mark });
  return error;
}

/** Names the step of an error that has none yet, so a more exact mark is kept. */
export function markComputeStep<E extends object>(error: E, step: ComputeStartStep): E {
  return computeFailureMark(error)?.step === undefined
    ? markComputeFailure(error, { step })
    : error;
}

/** The runtime problem already marked on an error, its causes, or a runtime's check. */
export function computeRuntimeProblem(value: unknown): ComputeRuntimeProblem | undefined {
  return computeFailureMark(value)?.problem;
}

/** What held every slot, when a full host refused a start. */
export function computeCapacityHeld(value: unknown): ComputeCapacityMark | undefined {
  return computeFailureMark(value)?.capacity;
}

/** Why a program did not start, from the platform's own closed reason. */
export function spawnProblem(cause: unknown): ComputeRuntimeProblem {
  for (const error of causes(cause)) {
    const code = fieldOf(error, "code");
    const reason = fieldOf(error, "reason");
    const tag = typeof reason === "object" && reason !== null ? fieldOf(reason, "_tag") : reason;
    if (code === "ENOENT" || tag === "NotFound") return "spawn-missing";
    if (code === "EACCES" || code === "EPERM" || tag === "PermissionDenied") return "spawn-denied";
  }
  return "spawn-failed";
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

/** The outermost typed reason, except that a general one gives way to what it wraps. */
function computeReason(error: unknown): string | undefined {
  let general: string | undefined;
  for (const cause of causes(error)) {
    const reason = fieldOf(cause, "reason");
    if (!COMPUTE_ERROR_TAGS.has(fieldOf(cause, "_tag")) || typeof reason !== "string") continue;
    if (reason !== "operation-failed") return reason;
    general = reason;
  }
  return general;
}

/**
 * Whose failure a session start was: the one rule for sessions, their runs, notebooks and agents'
 * tool calls. Scient-managed Python is Scient's promise. A person's own Python that passed its
 * check and then would not launch or connect may be either's fault, so that stays unknown.
 */
function computeStartAttribution(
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

/** What a failed start says about its runtime, as telemetry sends it. */
export interface ComputeStartFacts {
  readonly failureStep?: ComputeStartStep;
  readonly runtimeProblem?: ComputeRuntimeProblem;
  readonly runtimeChoice?: "automatic" | "explicit" | "project";
  readonly runtimesFound?: number;
  /** A full host's slots, and those held by idle sessions that give way or that a person keeps. */
  readonly capacityLimit?: number;
  readonly capacityIdle?: number;
  readonly capacityKept?: number;
  readonly runtimeSource?: string;
  readonly runtimeOrigin?: string;
  readonly runtimeVersion?: string;
}

/** A start's failure as telemetry sends it: its owner, category, step and runtime. */
export interface ComputeStartFailure extends FailureAttribution, ComputeStartFacts {}

function startFacts(mark: ComputeFailureMark | undefined): ComputeStartFacts {
  // Without a step this is no start: a runtime that ended later was not refused.
  if (mark?.step === undefined) return {};
  const { step, problem, runtimeChoice, runtimesFound, runtime, capacity } = mark;
  return {
    failureStep: step,
    ...(problem === undefined ? {} : { runtimeProblem: problem }),
    ...(runtimeChoice === undefined ? {} : { runtimeChoice }),
    ...(runtimesFound === undefined ? {} : { runtimesFound }),
    ...(capacity === undefined
      ? {}
      : {
          capacityLimit: capacity.limit,
          capacityIdle: capacity.idle,
          capacityKept: capacity.kept,
        }),
    ...(runtime === undefined
      ? {}
      : {
          runtimeSource: runtime.source,
          runtimeOrigin: analyticsRuntimeOrigin(runtime.origin),
          runtimeVersion: runtime.languageVersion,
        }),
  };
}

export function computeStartFailure(error: unknown): ComputeStartFailure {
  const mark = computeFailureMark(error);
  return { ...computeStartAttribution(computeReason(error), mark), ...startFacts(mark) };
}

/** The attribution of an error that is a failed session start, or undefined for any other. */
export function failedComputeStart(error: unknown): FailureAttribution | undefined {
  const started = [...causes(error)].some(
    (cause) =>
      COMPUTE_ERROR_TAGS.has(fieldOf(cause, "_tag")) && fieldOf(cause, "operation") === "start",
  );
  const mark = computeFailureMark(error);
  return started || mark?.step !== undefined || mark?.attribution !== undefined
    ? computeStartAttribution(computeReason(error), mark)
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

/** The same for a program run (Run, for languages without a session). */
const PROGRAM_CLASS_OWNERS: Readonly<Record<string, FailureOwner>> = {
  compute_project_not_initialized: "input",
  compute_invalid_source: "input",
  compute_source_changed: "input",
  compute_runtime_missing: "environment",
  compute_runtime_invalid: "environment",
  compute_run_not_found: "input",
  compute_run_already_finished: "input",
  compute_run_already_active: "input",
  compute_runtime_queue_full: "scient",
  compute_invalid_cursor: "input",
  compute_run_data_unavailable: "scient",
  compute_destination_exists: "input",
  compute_persistence_failed: "scient",
  compute_process_failed: "unknown",
  compute_operation_failed: "unknown",
};

/** The same for a table a data tool reads or saves. */
const DATA_CLASS_OWNERS: Readonly<Record<string, FailureOwner>> = {
  compute_data_workspace_unavailable: "input",
  compute_data_source_unavailable: "input",
  compute_data_source_missing: "input",
  compute_data_source_untraced: "input",
  compute_data_view_changed: "input",
  compute_data_destination_exists: "input",
  compute_data_invalid_path: "input",
  compute_data_invalid_columns: "input",
  compute_data_search_not_saved: "input",
  compute_data_query_required: "input",
  compute_data_query_failed: "unknown",
  compute_data_query_timeout: "unknown",
  compute_data_runner_failed: "unknown",
  compute_data_runtime_unavailable: "environment",
  compute_data_write_failed: "unknown",
};

/** Typed errors of these tools' other services: their classes, or one class when they say no more. */
const OTHER_ERRORS: Readonly<
  Record<
    string,
    { readonly prefix: string; readonly owners: Readonly<Record<string, FailureOwner>> } | string
  >
> = {
  AnalysisOperationError: { prefix: "compute_", owners: PROGRAM_CLASS_OWNERS },
  DataViewError: { prefix: "compute_data_", owners: DATA_CLASS_OWNERS },
  NotebookError: "compute_notebook_failed",
  ComputeResultsError: "compute_results_failed",
};

function otherToolFailure(error: unknown): ComputeToolFailure | undefined {
  let general: ComputeToolFailure | undefined;
  for (const cause of causes(error)) {
    const tag = fieldOf(cause, "_tag");
    if (typeof tag !== "string" || !Object.hasOwn(OTHER_ERRORS, tag)) continue;
    const known = OTHER_ERRORS[tag]!;
    if (typeof known === "string") {
      general ??= { failureClass: known, failureOwner: "unknown" };
      continue;
    }
    const reason = fieldOf(cause, "reason");
    if (typeof reason !== "string") continue;
    const failureClass = `${known.prefix}${reason.replaceAll("-", "_")}`;
    if (Object.hasOwn(known.owners, failureClass))
      return { failureClass, failureOwner: known.owners[failureClass]! };
  }
  return general;
}

/** The class of a Compute tool failure that says nothing Scient recognizes. */
export const UNCLASSIFIED_COMPUTE_FAILURE = "compute_unclassified";

export interface ComputeToolFailure {
  readonly failureClass: string;
  readonly failureOwner: FailureOwner;
  /** What the failure says beyond its class: a session's start, a package's, or a refused run. */
  readonly facts?: Omit<ComputeStartFacts, "failureStep"> & {
    readonly failureStep?: ComputeStartStep | "submit";
  } & Partial<Pick<FailureAttribution, "failureCategory">>;
  /** The language a failed start was for, so its caller can be told what helps. Never sent. */
  readonly languageId?: string;
  /** Whether Scient's own runtime was found, so installing it again would not help. Never sent. */
  readonly managedFound?: boolean;
}

/**
 * The closed class and owner of an error an agent's Compute tool call failed with, from its typed
 * `reason` and marks; undefined for an error of no known kind. A failed start or package add has the same
 * owner here as in its own event.
 */
export function computeToolFailure(error: unknown): ComputeToolFailure | undefined {
  const reason = computeReason(error);
  if (reason === undefined) return otherToolFailure(error);
  const failureClass = `compute_${reason.replaceAll("-", "_")}`;
  if (!Object.hasOwn(COMPUTE_TOOL_CLASS_OWNERS, failureClass)) return undefined;
  const install = packageInstallFacts(error);
  const known =
    install.failure === undefined
      ? failedComputeStart(error)
      : packageInstallAttribution(install.failure, install.managed);
  const mark = computeFailureMark(error);
  return {
    failureClass,
    ...(mark?.languageId === undefined ? {} : { languageId: mark.languageId }),
    ...(mark?.managedFound === undefined ? {} : { managedFound: mark.managedFound }),
    failureOwner: known?.failureOwner ?? COMPUTE_TOOL_CLASS_OWNERS[failureClass]!,
    ...(known === undefined
      ? {}
      : {
          facts: {
            ...startFacts(mark),
            failureCategory: known.failureCategory,
          },
        }),
  };
}

/** The categories of a run Scient refused after its session was ready, as a call's class. */
const REFUSED_RUN_CLASSES: Readonly<Record<string, string>> = {
  "source-conflict": "compute_source_changed",
  dispatch: "compute_operation_failed",
};

/** Why Scient refused a run that ended in "failed"; undefined when its own code failed. */
export function refusedRun(
  result: Parameters<typeof failedExecutionFacts>[0],
): ComputeToolFailure | undefined {
  const { failureOwner, failureCategory } = computeRunAttribution(
    failedExecutionFacts(result),
    false,
  );
  const failureClass = REFUSED_RUN_CLASSES[failureCategory];
  return failureClass === undefined
    ? undefined
    : { failureClass, failureOwner, facts: { failureStep: "submit", failureCategory } };
}

const MAX_REMEMBERED_STARTS = 256;
/**
 * Why recent sessions never became ready, by session id, in local memory only. A run that starts
 * its own session is answered before that session starts, so its caller asks here afterwards.
 */
const failedStarts = new Map<string, ComputeToolFailure>();

export function rememberFailedStart(sessionId: string, error: unknown): void {
  const failure = computeToolFailure(error);
  if (failure !== undefined)
    rememberBounded(failedStarts, sessionId, failure, MAX_REMEMBERED_STARTS);
}

export const failedStartOf = (sessionId: string): ComputeToolFailure | undefined =>
  failedStarts.get(sessionId);

/** Why recent program runs never started, by run id, in local memory only: receipts keep only text. */
const unstartedPrograms = new Map<string, UnstartedProgram>();

export function rememberUnstartedProgram(runId: string, reason: UnstartedProgram): void {
  rememberBounded(unstartedPrograms, runId, reason, MAX_REMEMBERED_STARTS);
}

export const unstartedProgramOf = (runId: string): UnstartedProgram | undefined =>
  unstartedPrograms.get(runId);
