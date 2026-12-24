/** Interrupts a run whose provider start is still pending. Native turn identity is
 * read only from a recorded receipt; it is never invented before one arrives. */
import {
  CommandId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as EventSink from "../EventSink.ts";
import type * as ProjectionStore from "../ProjectionStore.ts";
import type { ProviderTurnControlServiceV2Shape } from "../ProviderTurnControlService.ts";
import type { PendingOrchestrationEffectV2 } from "../EffectOutbox.ts";

export const PendingStartInterruptRequest = Schema.Struct({
  type: Schema.Literal("provider-run.interrupt"),
  runId: RunId,
  expectedAttemptId: RunAttemptId,
  providerSessionId: ProviderSessionId,
  providerThreadId: ProviderThreadId,
});

type PendingStartInterruptOwner = Omit<typeof PendingStartInterruptRequest.Type, "type">;

/** Keep an accepted native start alive until its exact turn receipt can be interrupted. */
export function pendingStartInterruptEffect(
  input: PendingStartInterruptOwner & {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
  },
): PendingOrchestrationEffectV2 {
  const { commandId, threadId, ...owner } = input;
  return {
    id: `effect:${commandId}:provider-run.interrupt:${owner.expectedAttemptId}`,
    commandId,
    threadId,
    request: { type: "provider-run.interrupt", ...owner },
  };
}

/** Private pending-start control: native turn identity is not invented before its receipt. */
export class ProviderRunInterruptError extends Schema.TaggedError<ProviderRunInterruptError>()(
  "ProviderRunInterruptError",
  {
    threadId: ThreadId,
    runId: RunId,
    reason: Schema.Literals(["receipt_pending", "lookup_failed", "native_interrupt_failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isProviderRunInterruptError = Schema.is(ProviderRunInterruptError);

export type InterruptPendingStart = (
  input: PendingStartInterruptOwner & { readonly threadId: ThreadId },
) => Effect.Effect<Option.Option<ProviderTurnId>, ProviderRunInterruptError>;

/** In-memory only. Recovery and receipts ingested without a live run have no immediate interrupt. */
export class ImmediateStartInterrupts extends Context.Service<
  ImmediateStartInterrupts,
  Map<RunAttemptId, ProviderTurnId>
>()("t3/orchestration-v2/scient-fork/PendingStartInterrupt/ImmediateStartInterrupts") {
  static readonly layer = Layer.sync(
    ImmediateStartInterrupts,
    () => new Map<RunAttemptId, ProviderTurnId>(),
  );
}

export const makeInterruptPendingStart =
  (deps: {
    readonly projections: ProjectionStore.ProjectionStoreV2Shape;
    readonly interrupt: ProviderTurnControlServiceV2Shape["interrupt"];
    readonly immediate: ReadonlyMap<RunAttemptId, ProviderTurnId>;
    readonly awaitConfirmation: (
      threadId: ThreadId,
      target: ProjectionStore.ProjectionProviderControlTarget,
    ) => Effect.Effect<
      Option.Option<void>,
      EventSink.EventSinkV2Error | ProjectionStore.ProjectionStoreV2Error
    >;
  }): InterruptPendingStart =>
  (input) => {
    const { projections, interrupt } = deps;
    const runningTurnId = Effect.gen(function* () {
      const projection = yield* projections.getThreadRecords(input.threadId, [
        "runs",
        "attempts",
        "nodes",
        "providerThreads",
        "providerTurns",
      ]);
      if (projection.thread.deletedAt !== null || projection.thread.archivedAt !== null) return;
      const run = projection.runs.find((candidate) => candidate.id === input.runId);
      if (
        run === undefined ||
        run.status !== "running" ||
        run.activeAttemptId !== input.expectedAttemptId ||
        run.providerThreadId !== input.providerThreadId ||
        projection.thread.activeProviderThreadId !== input.providerThreadId
      )
        return;
      const attempt = projection.attempts.find(
        (candidate) => candidate.id === input.expectedAttemptId,
      );
      const root = projection.nodes.find((candidate) => candidate.id === run.rootNodeId);
      const thread = projection.providerThreads.find(
        (candidate) => candidate.id === input.providerThreadId,
      );
      if (
        attempt === undefined ||
        root === undefined ||
        thread === undefined ||
        attempt.runId !== run.id ||
        attempt.status !== "running" ||
        attempt.rootNodeId !== root.id ||
        attempt.providerThreadId !== thread.id ||
        attempt.providerInstanceId !== run.providerInstanceId ||
        root.runId !== run.id ||
        root.threadId !== input.threadId ||
        root.rootNodeId !== root.id ||
        root.providerThreadId !== thread.id ||
        root.status !== "running" ||
        thread.appThreadId !== input.threadId ||
        thread.providerInstanceId !== run.providerInstanceId ||
        thread.providerSessionId !== input.providerSessionId
      )
        return;
      const turn = projection.providerTurns.findLast(
        (candidate) =>
          candidate.runAttemptId === attempt.id &&
          candidate.nodeId === root.id &&
          candidate.providerThreadId === thread.id &&
          (attempt.providerTurnId === null || candidate.id === attempt.providerTurnId),
      );
      if (turn === undefined)
        return yield* new ProviderRunInterruptError({
          threadId: input.threadId,
          runId: input.runId,
          reason: "receipt_pending",
        });
      return turn.status === "running" ? turn.id : undefined;
    });
    return Effect.gen(function* () {
      // Both the first receipt and terminal cleanup can race the projection read.
      const immediate = deps.immediate.get(input.expectedAttemptId);
      const turnId = yield* runningTurnId;
      if (turnId === undefined) return Option.none();
      if (immediate === turnId || deps.immediate.get(input.expectedAttemptId) === turnId) {
        // The first receipt already prompted an interrupt. Give its terminal event time
        // to commit, then recheck the entire Stop owner before retrying a stalled turn.
        yield* deps.awaitConfirmation(input.threadId, {
          providerThreadId: input.providerThreadId,
          providerTurnId: turnId,
          attemptId: input.expectedAttemptId,
        });
        if ((yield* runningTurnId) !== turnId) return Option.none();
      }
      yield* interrupt({
        threadId: input.threadId,
        providerSessionId: input.providerSessionId,
        providerThreadId: input.providerThreadId,
        providerTurnId: turnId,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderRunInterruptError({
              threadId: input.threadId,
              runId: input.runId,
              reason: "native_interrupt_failed",
              cause,
            }),
        ),
      );
      return Option.some(turnId);
    }).pipe(
      Effect.mapError((cause) =>
        isProviderRunInterruptError(cause)
          ? cause
          : new ProviderRunInterruptError({
              threadId: input.threadId,
              runId: input.runId,
              reason: "lookup_failed",
              cause,
            }),
      ),
    );
  };
