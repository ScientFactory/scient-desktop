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
} from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Cache from "effect/Cache";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as EventSink from "../EventSink.ts";
import type * as ProjectionStore from "../ProjectionStore.ts";
import type { ProviderTurnControlServiceV2Shape } from "../ProviderTurnControlService.ts";
import type { EffectOutboxV2Shape, PendingOrchestrationEffectV2 } from "../EffectOutbox.ts";

export const PendingStartInterruptRequest = Schema.Struct({
  type: Schema.Literal("provider-run.interrupt"),
  runId: RunId,
  expectedAttemptId: RunAttemptId,
  providerSessionId: ProviderSessionId,
  providerThreadId: ProviderThreadId,
  retainedTurnId: Schema.optional(ProviderTurnId),
  keepDelegatedTasks: Schema.optional(Schema.Literal(true)),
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

/** The earlier provider can settle while the newer one is still starting only if this same
 * Stop also targets the still-running attempt. A newer run may have its own Stop. */
export const pendingStartOwnerForSettlement = Effect.fnUntraced(function* (
  outbox: EffectOutboxV2Shape,
  projection: ProjectionStore.ProjectionRecords<"runs" | "providerThreads" | "providerTurns">,
  command: {
    readonly interruptedBy?: CommandId | undefined;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
  },
) {
  if (command.interruptedBy === undefined) return;
  // The selected provider is no proof of ownership: an earlier provider's own update can move it.
  const { thread, runs, providerThreads, providerTurns } = projection;
  const [parent, another] = runs.filter(
    (run) => run.status === "running" || run.status === "starting" || run.status === "preparing",
  );
  if (
    another !== undefined ||
    parent?.status !== "running" ||
    parent.providerThreadId === command.providerThreadId
  )
    return;
  const active = providerThreads.find((owner) => owner.id === parent.providerThreadId);
  const earlier = providerThreads.find((owner) => owner.id === command.providerThreadId);
  const controls = yield* outbox.listByCommandId(command.interruptedBy);
  const stopped = controls.some(
    ({ threadId, request, status }) =>
      threadId === thread.id &&
      status === "running" &&
      request.type === "provider-turn.interrupt" &&
      request.providerThreadId === earlier?.id &&
      request.providerSessionId === earlier.providerSessionId &&
      request.providerTurnId === command.providerTurnId &&
      request.subagent === undefined,
  );
  if (
    stopped &&
    controls.some(
      ({ threadId, request, status }) =>
        threadId === thread.id &&
        // Interrupts for different sessions can finish in either order.
        status !== "cancelled" &&
        (request.type === "provider-run.interrupt" || request.type === "provider-turn.interrupt") &&
        request.providerThreadId === active?.id &&
        request.providerSessionId === active.providerSessionId &&
        (request.type === "provider-run.interrupt"
          ? request.runId === parent.id && request.expectedAttemptId === parent.activeAttemptId
          : request.subagent === undefined &&
            providerTurns.some(
              (turn) =>
                turn.id === request.providerTurnId && turn.runAttemptId === parent.activeAttemptId,
            )),
    )
  )
    return active;
});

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
) => Effect.Effect<
  Option.Option<{
    readonly kind: "retained" | "interrupted";
    readonly providerTurnId: ProviderTurnId;
  }>,
  ProviderRunInterruptError
>;

interface ImmediateInterrupt {
  readonly turnId: ProviderTurnId;
  readonly stopped: Deferred.Deferred<boolean>;
}

/** A native terminal can close the subscription before the worker's next retry.
 * Keep the response across that gap, bounded even if the durable Stop is cancelled. */
export class ImmediateStartInterrupts extends Context.Service<
  ImmediateStartInterrupts,
  Cache.Cache<RunAttemptId, ImmediateInterrupt>
>()("t3/orchestration-v2/scient-fork/PendingStartInterrupt/ImmediateStartInterrupts") {
  static readonly layer = Layer.effect(
    ImmediateStartInterrupts,
    Cache.make<RunAttemptId, ImmediateInterrupt>({
      capacity: 256,
      timeToLive: "1 minute", // Twice the receipt retry backoff cap.
      lookup: () => Effect.die("Only a live receipt can register an immediate interrupt"),
    }),
  );
}

// Native turns can leave background work behind after any of these outcomes.
const canOwnPendingStop = Schema.is(
  Schema.Literals(["running", "interrupted", "completed", "failed"]),
);

export const makeInterruptPendingStart =
  (deps: {
    readonly projections: ProjectionStore.ProjectionStoreV2Shape;
    readonly interrupt: ProviderTurnControlServiceV2Shape["interrupt"];
    readonly immediate: ImmediateStartInterrupts["Service"];
    readonly awaitConfirmation: (
      threadId: ThreadId,
      target: ProjectionStore.ProjectionProviderControlTarget,
      response: Effect.Effect<boolean>,
    ) => Effect.Effect<
      Option.Option<boolean>,
      EventSink.EventSinkV2Error | ProjectionStore.ProjectionStoreV2Error
    >;
  }): InterruptPendingStart =>
  (input) => {
    const { projections, interrupt } = deps;
    const ownedTurn = Effect.gen(function* () {
      const projection = yield* projections.getThreadRecords(input.threadId, [
        "runs",
        "attempts",
        "nodes",
        "providerThreads",
        "providerTurns",
      ]);
      // Archive commits this Stop before detaching the same session.
      if (projection.thread.deletedAt !== null) return;
      const run = projection.runs.find((candidate) => candidate.id === input.runId);
      if (
        run === undefined ||
        !canOwnPendingStop(run.status) ||
        run.activeAttemptId !== input.expectedAttemptId ||
        run.providerThreadId !== input.providerThreadId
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
        // Checkpoint capture records Stop on the run and root, leaving the native
        // attempt completed if it had already finished.
        (attempt.status !== run.status &&
          !(run.status === "interrupted" && attempt.status === "completed")) ||
        attempt.rootNodeId !== root.id ||
        attempt.providerThreadId !== thread.id ||
        attempt.providerInstanceId !== run.providerInstanceId ||
        root.runId !== run.id ||
        root.threadId !== input.threadId ||
        root.rootNodeId !== root.id ||
        root.providerThreadId !== thread.id ||
        root.status !== run.status ||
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
      // A follow-up can claim the thread while its launch waits behind Stop. After
      // a declined start, only a newer native receipt displaces the retained turn.
      if (
        input.retainedTurnId !== undefined &&
        run.status === "interrupted" &&
        attempt.status === "interrupted" &&
        attempt.providerTurnId === null &&
        root.providerTurnId === null &&
        turn === undefined &&
        !projection.providerTurns.some(
          (candidate) => candidate.runAttemptId === attempt.id || candidate.nodeId === root.id,
        )
      ) {
        const retained = projection.providerTurns.findLast(
          (candidate) => candidate.providerThreadId === thread.id,
        );
        return retained?.id === input.retainedTurnId ? retained : undefined;
      }
      if (thread.lastRunOrdinal !== null && thread.lastRunOrdinal > run.ordinal) return;
      if (run.status !== "running") return turn?.status === attempt.status ? turn : undefined;
      if (turn === undefined)
        return yield* new ProviderRunInterruptError({
          threadId: input.threadId,
          runId: input.runId,
          reason: "receipt_pending",
        });
      return canOwnPendingStop(turn.status) ? turn : undefined;
    });
    return Effect.gen(function* () {
      const turn = yield* ownedTurn;
      if (turn === undefined) return Option.none();
      const turnId = turn.id;
      if (turn.runAttemptId !== input.expectedAttemptId)
        return Option.some({ kind: "retained" as const, providerTurnId: turnId });
      const interrupted = Option.some({ kind: "interrupted" as const, providerTurnId: turnId });
      const immediate = Option.getOrUndefined(
        yield* Cache.getOption(deps.immediate, input.expectedAttemptId),
      );
      if (immediate?.turnId === turnId) {
        // A terminal alone says nothing about earlier work on this provider thread.
        // Wait for the actual Stop response as well, then recheck the entire owner.
        const stopped = yield* deps.awaitConfirmation(
          input.threadId,
          {
            providerThreadId: input.providerThreadId,
            providerTurnId: turnId,
            attemptId: input.expectedAttemptId,
          },
          Deferred.await(immediate.stopped),
        );
        const confirmed = yield* ownedTurn;
        if (confirmed?.id !== turnId) return Option.none();
        if (confirmed.status !== "running" && Option.contains(stopped, true)) return interrupted;
      }
      // Like ordinary Stop, reach the adapter even for a settled turn if native
      // background cleanup failed, timed out, or has no recorded response.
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
      return interrupted;
    }).pipe(
      Effect.tap(() => Cache.invalidate(deps.immediate, input.expectedAttemptId)),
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
