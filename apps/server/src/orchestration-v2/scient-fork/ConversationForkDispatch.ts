/**
 * A conversation fork on T3's `thread.fork`: Scient freezes the boundary, T3's builder makes the
 * thread and transfer, and Scient's frozen facts replace the live source link. Side chats keep
 * T3's own path.
 */
import { OrchestrationDispatchCommandError } from "@t3tools/contracts/orchestrationDispatch";
import type {
  OrchestrationV2ContextTransfer,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { ScientConversationFork } from "@t3tools/contracts/scientConversationFork";
import {
  ProviderTextSnapshotError,
  type CapturedProviderText,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import type { PendingOrchestrationEffectV2 } from "../EffectOutbox.ts";
import type {
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
} from "../Orchestrator.ts";
import type { ProjectionStoreV2Shape } from "../ProjectionStore.ts";
import { isForkableSourceRunStatus, type ThreadForkServiceV2Shape } from "../ThreadForkService.ts";
import { conversationForkBoundaryItem } from "./ConversationForkBoundaryItem.ts";
import {
  conversationForkHistoryEvents,
  conversationForkProvisionEffect,
} from "./ConversationForkPlan.ts";
import type {
  ConversationForkAdmission,
  ConversationForkBoundary,
  ConversationForkCommitInput,
  ConversationForkService,
  ThreadForkV2Command,
} from "./ConversationForkService.ts";
import type { EmitEvent, MapDispatchError } from "./DispatchDeps.ts";
import type { ForkHistoryEntry } from "./ForkHistory.ts";

/** A running turn's unsaved text, captured before the fork took its thread locks. */
export const RunningForkCapture = Context.Reference<CapturedProviderText | null>(
  "scient/orchestration-v2/RunningForkCapture",
  { defaultValue: () => null },
);

/** The fork attempt's scope: its checkpoint reservation lasts until the fork commits or fails. */
export const ForkAttemptScope = Context.Reference<Scope.Scope | undefined>(
  "scient/orchestration-v2/ForkAttemptScope",
  { defaultValue: () => undefined },
);

/** How the dispatched fork commits: its history and the fence around the commit. */
export interface ConversationForkCommitPlan {
  readonly forkHistory: ReadonlyArray<ForkHistoryEntry>;
  readonly commit: <A, E, R>(
    commit: (input: ConversationForkCommitInput) => Effect.Effect<A, E, R>,
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) => Effect.Effect<A, E | OrchestratorCommandRejectedError, R>;
}

const isForkRefusal = Schema.is(
  Schema.Union([OrchestrationDispatchCommandError, ProviderTextSnapshotError]),
);

/** The fork's T3 thread with Scient's frozen facts in place of the live source link. */
export function withFrozenFacts(input: {
  readonly command: ThreadForkV2Command;
  readonly admission: ConversationForkAdmission;
  readonly targetThread: Effect.Success<
    ReturnType<ThreadForkServiceV2Shape["plan"]>
  >["targetThread"];
  readonly transfer: OrchestrationV2ContextTransfer;
  readonly sourceTokenUsage: OrchestrationV2ProviderTurn["tokenUsage"] | undefined;
}) {
  const { command, admission } = input;
  const source = admission.projection.thread;
  const native = admission.nativeSource;
  const targetThread = {
    ...input.targetThread,
    ...(admission.inProjectFolder ? { worktreePath: null, branch: null } : {}),
    // Frozen history replaces T3's live read of the source.
    forkedFrom: null,
    historyOrigin: "scient_fork" as const,
    conversationImport: null,
    forkLineage: {
      originThreadId: source.id,
      baselineAssistantMessageId: admission.plan.baselineAssistantMessageId,
      ...(source.conversationImport != null
        ? { sourceImport: source.conversationImport }
        : source.forkLineage?.sourceImport === undefined
          ? {}
          : { sourceImport: source.forkLineage.sourceImport }),
    },
  };
  const conversationFork: ScientConversationFork = {
    commandId: command.commandId,
    contextBoundary: admission.contextBoundary,
    sourceThreadId: source.id,
    workspaceMode: admission.workspaceMode,
    // History is shared, so only a new worktree still needs setting up.
    status: admission.workspaceMode === "new-worktree" ? ("pending" as const) : ("ready" as const),
    cwd: admission.cwd,
    checkpointRef: admission.checkpointRef,
    checkpointOid: admission.checkpointOid,
    // Shared files, recorded so the client keeps their open previews.
    attachmentCopies: admission.plan.attachmentCopies,
    error: null,
  };
  const transfer: OrchestrationV2ContextTransfer = {
    ...input.transfer,
    sourcePoint: {
      threadId: source.id,
      ...(admission.plan.boundaryRunId === null ? {} : { runId: admission.plan.boundaryRunId }),
    },
    sourceProviderInstanceId:
      native.strategy === "native_fork"
        ? native.frozenSource.sourceRun.providerInstanceId
        : source.providerInstanceId,
    // Only an exact native fork keeps the source's context window.
    sourceTokenUsage: native.strategy === "native_fork" ? input.sourceTokenUsage : undefined,
    ...(native.strategy === "native_fork"
      ? { frozenSource: native.frozenSource }
      : { portableReason: native.reason }),
  };
  const start = admission.contextBoundary.resets.at(-1)?.start ?? 0;
  return {
    targetThread,
    transfer,
    conversationFork,
    hasContext: start < admission.plan.history.length,
  };
}

export const readConversationForkSource = Effect.fn("ConversationForkDispatch.source")(function* (
  projectionStore: Pick<ProjectionStoreV2Shape, "findThread" | "getThreadProjection">,
  command: ThreadForkV2Command,
  mapDispatchError: MapDispatchError,
  reject: (cause: unknown) => OrchestratorCommandRejectedError,
) {
  // Accepted retries replay their receipt before dispatch; a fresh fork never
  // resurrects a tombstone or replaces another conversation.
  const destinationExists =
    (yield* projectionStore.findThread(command.targetThreadId).pipe(mapDispatchError(command))) !==
    null;
  if (destinationExists)
    return yield* reject("The destination already exists. Choose a new fork identity.");
  const capture = yield* RunningForkCapture;
  // A running fork plans from its source as the capture read it, at the captured frame.
  const projection =
    capture?.projection ??
    (yield* projectionStore
      .getThreadProjection(command.sourceThreadId)
      .pipe(mapDispatchError(command)));
  return { projection, capture };
});

export const admitConversationFork = Effect.fn("ConversationForkDispatch.admit")(function* (
  deps: {
    readonly conversationForks: ConversationForkService["Service"];
    readonly projection: OrchestrationV2ThreadProjection;
    readonly capture: CapturedProviderText | null;
    readonly reject: (cause: unknown) => OrchestratorCommandRejectedError;
    /** Upstream's failure for a T3 source point, so callers see what a T3 fork returns. */
    readonly fail: (cause: string) => OrchestratorDispatchError;
    /** The folder T3 gives a fork of this run; a mobile or MCP fork falls back to it. */
    readonly runtimeCwd: (
      projection: OrchestrationV2ThreadProjection,
      run: OrchestrationV2Run,
    ) => Effect.Effect<string, OrchestratorDispatchError>;
    readonly namedSourceRun: OrchestrationV2Run | null;
  },
  command: ThreadForkV2Command,
  effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
) {
  const { conversationForks, projection, capture } = deps;
  let boundary: ConversationForkBoundary;
  let fallbackCwd: string | undefined;
  if (command.scient !== undefined) boundary = command.scient.boundary;
  else {
    // Mobile and MCP name T3's source point: the fork stops after that settled run.
    const run = deps.namedSourceRun;
    if (run === null)
      return yield* deps.fail(
        `No stable source run was found for fork source ${command.sourcePoint.type}.`,
      );
    boundary = { kind: "settled-run", runId: run.id };
    fallbackCwd = yield* deps.runtimeCwd(projection, run);
  }
  const attemptScope = yield* ForkAttemptScope;
  if (attemptScope === undefined)
    return yield* Effect.die(
      new Error("A conversation fork dispatched outside its attempt scope."),
    );
  const admission = yield* conversationForks
    .admit({
      command,
      boundary,
      sourceProjection: projection,
      ...(fallbackCwd === undefined ? {} : { fallbackCwd }),
    })
    .pipe(Scope.provide(attemptScope), Effect.mapError(deps.reject));
  const boundaryRun =
    admission.projection.runs.find((run) => run.id === admission.plan.boundaryRunId) ?? null;
  // T3's builder takes only a settled run; Scient's frozen facts own every other boundary.
  const sourceRun =
    boundaryRun !== null && isForkableSourceRunStatus(boundaryRun.status) ? boundaryRun : null;
  const finish = Effect.fn("ConversationForkDispatch.finish")(function* (
    conversationFork: ScientConversationFork,
    now: DateTime.Utc,
    emitEvent: EmitEvent,
  ) {
    for (const event of conversationForkHistoryEvents({
      targetThreadId: command.targetThreadId,
      history: admission.plan,
      boundaryItem: conversationForkBoundaryItem({
        targetThreadId: command.targetThreadId,
        source: admission.markerSource,
        ordinal: admission.plan.history.length,
        createdAt: now,
      }),
      occurredAt: now,
    }))
      yield* emitEvent(event);
    const provision = conversationForkProvisionEffect(
      command.commandId,
      command.targetThreadId,
      conversationFork,
    );
    if (provision !== undefined) yield* Ref.update(effects, (existing) => [...existing, provision]);
    return {
      forkHistory: admission.plan.history,
      commit: (commit, plannedEvents) =>
        conversationForks
          .commit({ command, admission, capture, events: plannedEvents, conversationFork, commit })
          .pipe(Effect.catchIf(isForkRefusal, (cause) => Effect.fail(deps.reject(cause)))),
    } satisfies ConversationForkCommitPlan;
  });
  return { admission, boundaryRun, sourceRun, finish };
});
