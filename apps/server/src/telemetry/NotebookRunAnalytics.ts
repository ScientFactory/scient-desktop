import type { ComputeExecutionResultRecord } from "@scientfactory/compute";
import type { ComputeResultsRerunResult } from "@t3tools/contracts/scientComputeResults";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import type { ComputeRunStatus } from "./ComputeCallFacts.ts";
import {
  computeToolFailure,
  failedComputeStart,
  refusedRun,
  type ComputeToolFailure,
} from "./ComputeFailures.ts";
import {
  notebookRunAttribution,
  type FailureAttribution,
  type NotebookRunFailure,
} from "./FailureAttribution.ts";
import type { OperationObservation } from "./OperationAnalytics.ts";

/** Why a run ended short, kept beside its outcome or error object; never its message. */
type NotebookRunFacts = FailureAttribution | "stopped";
const marked = new WeakMap<object, NotebookRunFacts>();

/** What an agent's call says of a run it waited for: how its code ended, and what else went wrong. */
interface FreshRunCall {
  readonly runStatus?: ComputeRunStatus;
  readonly failure?: ComputeToolFailure;
}
const calls = new WeakMap<object, FreshRunCall>();

/** How the code stood when a run failed for a reason of its own; absent when none of it ran. */
const RUN_STATUS_AT: Partial<Record<NotebookRunFailure, ComputeRunStatus>> = {
  "cells-incomplete": "lost",
  "output-copy-failed": "succeeded",
  "notebook-not-saved": "succeeded",
  "no-results": "succeeded",
  "project-changed": "succeeded",
  "publication-failed": "succeeded",
};

const notebookFailure = (attribution: FailureAttribution): ComputeToolFailure => ({
  failureClass: "compute_notebook_failed",
  failureOwner: attribution.failureOwner,
  facts: { failureCategory: attribution.failureCategory },
});

/** What a call says of a run that failed for a reason of its own rather than a cell's. */
function ownFailureCall(failure: NotebookRunFailure, ran = true): FreshRunCall {
  const runStatus = ran ? RUN_STATUS_AT[failure] : undefined;
  return {
    ...(runStatus === undefined ? {} : { runStatus }),
    failure: notebookFailure(notebookRunAttribution(failure)),
  };
}

/** An outcome no one marked says only that its run ended, or nothing when it did not succeed. */
export const freshRunCall = (outcome: object): FreshRunCall =>
  calls.get(outcome) ?? (fieldOf(outcome, "_tag") === "failed" ? {} : { runStatus: "succeeded" });

/**
 * A failed outcome whose closed reason the observer reads; the outcome itself is unchanged.
 * `ran: false` is a reason that usually comes after the code, met before any of it ran.
 */
export function failedNotebookRun(
  failure: NotebookRunFailure | FailureAttribution | "stopped",
  message: string,
  { ran = true }: { readonly ran?: boolean } = {},
): { readonly _tag: "failed"; readonly message: string } {
  const outcome = { _tag: "failed" as const, message };
  marked.set(
    outcome,
    typeof failure === "string" && failure !== "stopped"
      ? notebookRunAttribution(failure)
      : failure,
  );
  // Facts given whole are a cell's own: its code ran and failed.
  if (failure === "stopped") calls.set(outcome, { runStatus: "cancelled" });
  else if (typeof failure !== "string") calls.set(outcome, { runStatus: "failed" });
  else calls.set(outcome, ownFailureCall(failure, ran));
  return outcome;
}

/** Marks a script's failed outcome with how its run ended; the outcome itself is unchanged. */
export function markFreshRunEnded<A extends object>(
  outcome: A,
  runStatus: ComputeRunStatus,
  failure?: ComputeToolFailure,
): A {
  calls.set(outcome, { runStatus, ...(failure === undefined ? {} : { failure }) });
  return outcome;
}

/** Why a script's run has no results, when its own code did not fail: refused, or not published. */
export function scriptResultsFailure(
  result: Pick<ComputeExecutionResultRecord, "status" | "startedAt" | "diagnostics">,
  unpublished: "no-results" | "publication-failed",
): ComputeToolFailure | undefined {
  if (result.status === "failed") return refusedRun(result);
  if (result.status !== "succeeded") return undefined;
  const { failureOwner, failureCategory } = notebookRunAttribution(unpublished);
  return { failureClass: "compute_results_failed", failureOwner, facts: { failureCategory } };
}

/** Gives an outcome read back from disk what the same run's outcome in memory says. */
export function markFreshRunAs<A extends object>(outcome: A, known: object): A {
  const call = calls.get(known);
  if (call !== undefined) calls.set(outcome, call);
  return outcome;
}

/** A failed outcome of a run whose session never started, so none of its code ran. */
export function unstartedFreshRun(start: ComputeToolFailure, message: string) {
  const outcome = { _tag: "failed" as const, message };
  marked.set(outcome, {
    failureOwner: start.failureOwner,
    failureCategory: start.facts?.failureCategory ?? "unknown",
  });
  calls.set(outcome, { runStatus: "cancelled", failure: start });
  return outcome;
}

/** Marks an error a run raises, or an outcome that lost its results, with its closed reason. */
export function markNotebookRunFailure<E extends object>(error: E, failure: NotebookRunFailure): E {
  marked.set(error, notebookRunAttribution(failure));
  calls.set(error, ownFailureCall(failure));
  return error;
}

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** The facts marked on an error or its first cause that has them, or its failed session start. */
function errorFacts(error: unknown): NotebookRunFacts {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth += 1) {
    const facts = marked.get(current);
    if (facts !== undefined) return facts;
    current = fieldOf(current, "cause");
  }
  return failedComputeStart(error) ?? { failureOwner: "unknown", failureCategory: "unknown" };
}

/** An error as a failed outcome, for a sweep that goes on: it keeps whose failure it was. */
export function failedNotebookRunFrom(error: {
  readonly message: string;
  readonly cause?: unknown;
}) {
  const start = computeToolFailure(error);
  if (start?.facts?.failureStep !== undefined) return unstartedFreshRun(start, error.message);
  const facts = errorFacts(error);
  const outcome = failedNotebookRun(facts, error.message);
  if (facts !== "stopped") calls.set(outcome, { failure: notebookFailure(facts) });
  return outcome;
}

export interface NotebookRunDimensions {
  readonly trigger: "user" | "agent";
  readonly mode: "fresh" | "sweep";
  readonly parameterised: boolean;
  readonly sweepSize?: number | undefined;
}

let runs = 0;

const beginNotebookRun = Effect.fn("NotebookRunAnalytics.begin")(function* (
  observe: (input: OperationObservation) => Effect.Effect<void>,
  dimensions: NotebookRunDimensions,
) {
  const observation = {
    // Local-only correlation; never serialized into the analytics payload.
    key: `notebook-run|${String((runs += 1))}`,
    operationKind: "notebook-run" as const,
    startedAt: yield* Clock.currentTimeMillis,
    trigger: dimensions.trigger,
    actor: dimensions.trigger,
  };
  const details = {
    notebookMode: dimensions.mode,
    parameterised: dimensions.parameterised,
    ...(dimensions.sweepSize === undefined ? {} : { sweepSize: dimensions.sweepSize }),
  };
  yield* observe({ ...observation, status: "active", details });
  return { observation, details };
});

const finishNotebookRun = Effect.fn("NotebookRunAnalytics.finish")(function* (
  observe: (input: OperationObservation) => Effect.Effect<void>,
  started: Effect.Success<ReturnType<typeof beginNotebookRun>>,
  exit: Exit.Exit<ComputeResultsRerunResult, unknown>,
  sweepFailures: () => number | undefined,
) {
  const { observation, details } = started;
  const finishedAt = yield* Clock.currentTimeMillis;
  const failed = sweepFailures();
  const terminalDetails = {
    ...details,
    ...(failed === undefined ? {} : { sweepFailed: failed }),
  };
  // A run whose results or notebook could not be saved is marked, though its cells finished.
  if (Exit.isSuccess(exit) && exit.value._tag !== "failed" && !marked.has(exit.value)) {
    yield* observe({
      ...observation,
      status: "completed",
      finishedAt,
      details: terminalDetails,
    });
    return;
  }
  const facts = Exit.isSuccess(exit)
    ? (marked.get(exit.value) ?? {
        failureOwner: "unknown" as const,
        failureCategory: "unknown" as const,
      })
    : Cause.hasInterruptsOnly(exit.cause)
      ? "stopped"
      : errorFacts(Option.getOrUndefined(Cause.findErrorOption(exit.cause)));
  yield* observe({
    ...observation,
    status: facts === "stopped" ? "cancelled" : "failed",
    finishedAt,
    details: terminalDetails,
    ...(facts === "stopped" ? {} : { attribution: facts }),
  });
});

/**
 * One `notebook-run` operation per fresh run or sweep: started when admitted, then completed,
 * cancelled (stopped) or failed with whose failure it was. A sweep that saved any setting
 * completes, and reports how many settings failed.
 */
export function observeNotebookRun<E, R>(
  observe: (input: OperationObservation) => Effect.Effect<void>,
  dimensions: NotebookRunDimensions,
  run: Effect.Effect<ComputeResultsRerunResult, E, R>,
  sweepFailures: () => number | undefined,
): Effect.Effect<ComputeResultsRerunResult, E, R> {
  return beginNotebookRun(observe, dimensions).pipe(
    Effect.flatMap((started) =>
      run.pipe(Effect.onExit((exit) => finishNotebookRun(observe, started, exit, sweepFailures))),
    ),
  );
}

/** A run refused before it was admitted: its start and failure at once. */
export const refuseNotebookRun = Effect.fn("NotebookRunAnalytics.refuse")(function* (
  observe: (input: OperationObservation) => Effect.Effect<void>,
  dimensions: NotebookRunDimensions,
  failure: NotebookRunFailure,
) {
  const startedAt = yield* Clock.currentTimeMillis;
  const observation = {
    key: `notebook-run|${String((runs += 1))}`,
    operationKind: "notebook-run" as const,
    startedAt,
    trigger: dimensions.trigger,
    actor: dimensions.trigger,
    details: {
      notebookMode: dimensions.mode,
      parameterised: dimensions.parameterised,
      ...(dimensions.sweepSize === undefined ? {} : { sweepSize: dimensions.sweepSize }),
    },
  };
  yield* observe({ ...observation, status: "active" });
  yield* observe({
    ...observation,
    status: "failed",
    finishedAt: startedAt,
    attribution: notebookRunAttribution(failure),
  });
});
