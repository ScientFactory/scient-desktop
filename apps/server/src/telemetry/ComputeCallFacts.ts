import { analyticsRuntimeOrigin, type FailureCategory } from "@scientfactory/analytics";
import type { ComputeRuntimeProfile } from "@scientfactory/compute";
import type { ComputeSessionRecord } from "@t3tools/contracts/scient-compute";
import * as Effect from "effect/Effect";

import type { ComputeStartFacts, ComputeStartStep } from "./ComputeFailures.ts";
import { computeSessionKind, type ComputeSessionKind } from "./ComputeSessionAnalytics.ts";
import { freshRunCall } from "./NotebookRunAnalytics.ts";
import { noteToolFailureClass, ToolFailureNote } from "./ScientMcpAnalytics.ts";

/**
 * How far an agent's Compute call got. A failed session start names its own step instead
 * (`ComputeStartStep`), so `start` is only a start whose step is not known.
 */
export type ComputeCallStep =
  /** Finding the chat's own project workspace. */
  | "workspace"
  /** Reading the arguments and the file they name, before any runtime. */
  | "request"
  /** Finding the session or run the call named. */
  | "session"
  | "start"
  /** Handing the code to the session. */
  | "submit"
  /** Waiting for the run. */
  | "execution"
  /** Reading the run and its outputs back, or saving them. */
  | "output"
  /** The tool's own work, for tools that run no code. */
  | "operation";

/** How a finished or waited-for run stands, told apart from whether the tool itself worked. */
export type ComputeRunStatus = "succeeded" | "failed" | "cancelled" | "lost" | "queued" | "running";

/** What an agent's Compute call reports beside its outcome: closed values and counts only. */
// A type, not an interface, so a tool outcome that carries it stays a plain property record.
export type ComputeCallFacts = Omit<ComputeStartFacts, "failureStep"> & {
  readonly failureStep?: ComputeStartStep | ComputeCallStep;
  readonly failureCategory?: FailureCategory;
  readonly language?: string;
  readonly sessionKind?: ComputeSessionKind;
  /** Whether the call used a session that was open, started one, named one or ran from scratch. */
  readonly sessionUse?: "reused" | "started" | "named" | "fresh";
  readonly entry?: "console" | "file" | "cell" | "run-file";
  readonly runStatus?: ComputeRunStatus;
  /** Scient itself asked again after the session closed under the call. */
  readonly sessionRetried?: true;
  /** Earlier calls of this tool that failed in this turn since it last answered. */
  readonly priorFailures?: number;
};

/** The step a Compute call has reached; a failure without a step of its own happened there. */
export const atComputeStep = Effect.fnUntraced(function* (step: ComputeCallStep) {
  const note = yield* ToolFailureNote;
  if (note !== undefined) note.computeStep = step;
});

/** Adds what a Compute call learned; later facts replace earlier ones of the same name. */
export const noteComputeCall = Effect.fnUntraced(function* (facts: ComputeCallFacts) {
  const note = yield* ToolFailureNote;
  if (note !== undefined) note.compute = { ...note.compute, ...facts };
});

/** Drops what a call noted of a session it no longer uses, so the next one starts from nothing. */
export const forgetComputeSession = Effect.fnUntraced(function* () {
  const note = yield* ToolFailureNote;
  if (note?.compute === undefined) return;
  const {
    runtimeSource: _source,
    runtimeOrigin: _origin,
    runtimeVersion: _version,
    sessionUse: _use,
    ...kept
  } = note.compute;
  note.compute = kept;
});

/** Notes how a notebook or script run ended for the call that waited for it. */
export const noteFreshRun = Effect.fnUntraced(function* (outcome: object | undefined) {
  if (outcome === undefined) return yield* noteComputeCall({ runStatus: "running" });
  const { runStatus, failure } = freshRunCall(outcome);
  yield* noteComputeCall({ ...(runStatus === undefined ? {} : { runStatus }), ...failure?.facts });
  if (failure !== undefined)
    yield* noteToolFailureClass(failure.failureClass, failure.failureOwner);
});

/** The runtime's closed categories; its path, name and environment never leave this function. */
const runtimeFacts = (runtime: ComputeRuntimeProfile, version: string | undefined) => ({
  runtimeSource: runtime.source,
  runtimeOrigin: analyticsRuntimeOrigin(runtime.origin),
  runtimeVersion: version ?? runtime.languageVersion,
});

/** What a call's session is, with the runtime it launched with once that is chosen. */
export const computeSessionFacts = (
  session: ComputeSessionRecord,
  runtime: ComputeRuntimeProfile | null,
): ComputeCallFacts => ({
  language: session.languageId,
  sessionKind: computeSessionKind(session),
  ...(runtime === null ? {} : runtimeFacts(runtime, session.identity?.languageVersion)),
});

const RUN_STATUSES: ReadonlySet<string> = new Set<ComputeRunStatus>([
  "succeeded",
  "failed",
  "cancelled",
  "lost",
  "queued",
  "running",
]);

/** A run's status, where every state of one that is still going reads as `running`. */
export const computeRunStatus = (status: string | undefined): ComputeRunStatus =>
  status === undefined
    ? "queued"
    : RUN_STATUSES.has(status)
      ? (status as ComputeRunStatus)
      : "running";

/** Several runs as one: the worst that ended, else running while any still goes. */
export function worstRunStatus(statuses: ReadonlyArray<ComputeRunStatus>): ComputeRunStatus {
  const order = ["failed", "lost", "cancelled", "running", "queued"] as const;
  return order.find((status) => statuses.includes(status)) ?? "succeeded";
}
