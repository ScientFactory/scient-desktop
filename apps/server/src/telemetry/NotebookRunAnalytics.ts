import type { ComputeResultsRerunResult } from "@t3tools/contracts/scientComputeResults";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import { failedComputeStart } from "./ComputeFailures.ts";
import {
  notebookRunAttribution,
  type FailureAttribution,
  type NotebookRunFailure,
} from "./FailureAttribution.ts";
import type { OperationObservation } from "./OperationAnalytics.ts";

/** Why a run ended short, kept beside its outcome or error object; never its message. */
type NotebookRunFacts = FailureAttribution | "stopped";
const marked = new WeakMap<object, NotebookRunFacts>();

/** A failed outcome whose closed reason the observer reads; the outcome itself is unchanged. */
export function failedNotebookRun(
  failure: NotebookRunFailure | FailureAttribution | "stopped",
  message: string,
): { readonly _tag: "failed"; readonly message: string } {
  const outcome = { _tag: "failed" as const, message };
  marked.set(
    outcome,
    typeof failure === "string" && failure !== "stopped"
      ? notebookRunAttribution(failure)
      : failure,
  );
  return outcome;
}

/** Marks an error a run raises, or an outcome that lost its results, with its closed reason. */
export function markNotebookRunFailure<E extends object>(error: E, failure: NotebookRunFailure): E {
  marked.set(error, notebookRunAttribution(failure));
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
export const failedNotebookRunFrom = (error: { readonly message: string }) =>
  failedNotebookRun(errorFacts(error), error.message);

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
