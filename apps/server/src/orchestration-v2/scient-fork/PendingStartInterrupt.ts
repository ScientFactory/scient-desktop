/** Resolves Stop for a run whose provider start is still pending. Native turn identity is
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
import { pendingBackgroundTurnItems } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Cache from "effect/Cache";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Exit from "effect/Exit";

import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";

import type { RunExecutionServiceV2StartRootRunInput } from "../RunExecutionService.ts";
import type * as EventSink from "../EventSink.ts";
import type * as ProjectionStore from "../ProjectionStore.ts";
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
type StopTarget = PendingStartInterruptOwner & {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
};

/** Keep an accepted native start alive until its exact turn receipt can be interrupted. */
export function pendingStartInterruptEffect(input: StopTarget): PendingOrchestrationEffectV2 {
  const { commandId, threadId, ...owner } = input;
  return {
    id: `effect:${commandId}:provider-run.interrupt:${owner.expectedAttemptId}`,
    commandId,
    threadId,
    request: { type: "provider-run.interrupt", ...owner },
  };
}

/** Only a declined start may fall back to the previous turn on this thread.
 * Plan before recording Stop, but collect other providers after the shared Stop plan. */
export const planPendingStartInterrupt = Effect.fnUntraced(function* <E>(
  owner: Omit<StopTarget, "expectedAttemptId" | "retainedTurnId">,
  activeAttemptId: RunAttemptId | null,
  attempts: ReadonlyArray<{ readonly id: RunAttemptId }>,
  latestTurn: Effect.Effect<{ readonly id: ProviderTurnId } | undefined, E>,
) {
  const attempt = attempts.find((candidate) => candidate.id === activeAttemptId);
  if (attempt === undefined) return;
  const retained = yield* latestTurn;
  const pending = pendingStartInterruptEffect({
    ...owner,
    expectedAttemptId: attempt.id,
    ...(retained === undefined ? {} : { retainedTurnId: retained.id }),
  });
  return {
    // A missing receipt must not delay another provider or interrupt this one twice.
    interrupts(additional: ReadonlyMap<ProviderThreadId, PendingOrchestrationEffectV2>) {
      const effects: PendingOrchestrationEffectV2[] = [];
      for (const [id, effect] of additional) {
        if (id !== owner.providerThreadId) effects.push(effect);
      }
      effects.push(pending);
      return effects;
    },
  };
});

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
    reason: Schema.Literals(["receipt_pending", "lookup_failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isProviderRunInterruptError = Schema.is(ProviderRunInterruptError);

export type ResolvePendingStartInterrupt = (
  input: PendingStartInterruptOwner & { readonly threadId: ThreadId },
) => Effect.Effect<
  Option.Option<{
    readonly kind: "interrupt" | "settle";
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

type StartInterruptInput = Pick<
  RunExecutionServiceV2StartRootRunInput,
  "attempt" | "shouldFinalizeRun" | "hasUnpairedRunInterruptRequest"
>;

/** Steering can also supersede a start. Only a recorded Stop on the current
 * attempt owns earlier work. Register under the command lock before publishing
 * the receipt, so the durable worker can wait for the immediate response. */
export const registerImmediateInterrupt = Effect.fnUntraced(function* (
  cache: ImmediateStartInterrupts["Service"],
  input: StartInterruptInput,
  turnId: ProviderTurnId,
  ownership: Exit.Exit<boolean, ProjectionStore.ProjectionStoreV2Error>,
) {
  if (Exit.isFailure(ownership) || ownership.value || !input.shouldFinalizeRun) return;
  if (!(yield* input.shouldFinalizeRun().pipe(Effect.orElseSucceed(() => false)))) return;
  if (!(yield* input.hasUnpairedRunInterruptRequest?.() ?? Effect.succeed(false))) return;
  const stopped = yield* Deferred.make<boolean>();
  yield* Cache.set(cache, input.attempt.id, { turnId, stopped });
  return stopped;
});

/** A failed immediate interrupt must wake waiters and leave the durable retry eligible. */
export const trackStartInterrupt =
  (
    cache: ImmediateStartInterrupts["Service"],
    attemptId: RunAttemptId,
    immediate: Deferred.Deferred<boolean> | undefined,
    retrySettled: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
  ) =>
  <A, E, R>(interrupt: Effect.Effect<A, E, R>) =>
    (immediate === undefined ? retrySettled(interrupt) : interrupt).pipe(
      Effect.onExit((exit) =>
        immediate === undefined ? Effect.void : Deferred.succeed(immediate, Exit.isSuccess(exit)),
      ),
      Effect.onError(() => Cache.invalidate(cache, attemptId)),
    );

type Terminal = Extract<ProviderAdapterEvent, { readonly type: "turn.terminal" }>;

/** A failed ownership read can leave Stop pending. Honor a confirmed interrupt
 * for that Stop without replacing a native terminal or masking a refusal. */
export const terminalAfterStartFailure = Effect.fnUntraced(function* (
  input: StartInterruptInput,
  ownershipReadFailed: boolean,
  interrupted: boolean,
  terminal: Terminal | null,
  failed: Terminal,
) {
  const stopped =
    ownershipReadFailed &&
    interrupted &&
    (yield* input.hasUnpairedRunInterruptRequest?.() ?? Effect.succeed(false));
  return (
    terminal ?? (stopped ? { ...failed, status: "interrupted" as const, failure: null } : failed)
  );
});

// Native turns can leave background work behind after any of these outcomes.
const canOwnPendingStop = Schema.is(
  Schema.Literals(["running", "interrupted", "completed", "failed"]),
);

export const makePendingStartInterruptResolver =
  (deps: {
    readonly projections: ProjectionStore.ProjectionStoreV2Shape;
    readonly immediate: ImmediateStartInterrupts["Service"];
    readonly awaitConfirmation: (
      threadId: ThreadId,
      target: ProjectionStore.ProjectionProviderControlTarget,
      response: Effect.Effect<boolean>,
    ) => Effect.Effect<
      Option.Option<boolean>,
      EventSink.EventSinkV2Error | ProjectionStore.ProjectionStoreV2Error
    >;
  }): ResolvePendingStartInterrupt =>
  (input) => {
    const { projections } = deps;
    const ownedTurn = Effect.gen(function* () {
      const projection = yield* projections.getThreadRecords(
        input.threadId,
        ["runs", "attempts", "nodes", "providerThreads", "providerTurns", "turnItems"],
        {
          turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
          turnItemStatuses: ["pending", "running", "waiting"],
        },
      );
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
      const nativeTurns = projection.providerTurns.filter(
        (candidate) => candidate.providerThreadId === thread.id,
      );
      const latest = nativeTurns.at(-1);
      const turn = nativeTurns.findLast(
        (candidate) =>
          candidate.runAttemptId === attempt.id &&
          candidate.nodeId === root.id &&
          (attempt.providerTurnId === null || candidate.id === attempt.providerTurnId),
      );
      // A declined start left its previous native turn in charge of any earlier work.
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
        return latest?.id === input.retainedTurnId ? latest : undefined;
      }
      if (turn !== undefined && turn.id !== latest?.id) return;
      if (thread.lastRunOrdinal !== null && thread.lastRunOrdinal > run.ordinal) {
        // A follow-up can claim the thread before its launch gets past this Stop.
        // Only finish cleanup for work still owned by the settled native turn.
        if (
          run.status === "running" ||
          turn === undefined ||
          !projection.runs.some(
            (next) =>
              next.ordinal === thread.lastRunOrdinal &&
              next.providerThreadId === thread.id &&
              // A plain interrupt can cancel the waiting launch without stopping earlier work.
              (next.status === "starting" || next.status === "interrupted") &&
              next.startedAt === null,
          )
        )
          return;
        if (!thread.pendingBackgroundTasks?.length) {
          // Native subagent items can name the child thread but the parent's turn.
          const owned = new Set(nativeTurns.map((candidate) => candidate.id));
          const hasWork = pendingBackgroundTurnItems(projection).some((item) => {
            if (input.keepDelegatedTasks && item.type === "subagent" && item.origin === "app_owned")
              return false;
            return item.providerTurnId === null
              ? item.providerThreadId === thread.id
              : owned.has(item.providerTurnId);
          });
          if (!hasWork) return;
        }
      }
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
      const interrupt = Option.some({ kind: "interrupt" as const, providerTurnId: turnId });
      if (turn.runAttemptId !== input.expectedAttemptId) return interrupt;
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
        if (confirmed.status !== "running" && Option.contains(stopped, true))
          return Option.some({ kind: "settle" as const, providerTurnId: turnId });
      }
      return interrupt;
    }).pipe(
      // A late immediate confirmation still matters if the durable interrupt fails.
      Effect.tap((result) =>
        result._tag === "Some" && result.value.kind === "interrupt"
          ? Effect.void
          : Cache.invalidate(deps.immediate, input.expectedAttemptId),
      ),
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
