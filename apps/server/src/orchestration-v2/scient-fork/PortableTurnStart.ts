/** Portable history a provider turn start reads before its native offer, and the start of a
 * frozen conversation fork that falls back to its portable prefix when native fork fails. */
import type { NodeId, ProviderSessionId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ContextTransfer,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Result from "effect/Result";

import type { ContextHandoffServiceV2Shape } from "../ContextHandoffService.ts";
import type { EventSinkV2Shape } from "../EventSink.ts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type {
  HandoffHistoryItem,
  ProjectionStoreV2Shape,
  ProjectionStoreV2Error,
} from "../ProjectionStore.ts";
import type {
  ProviderAdapterError,
  ProviderAdapterRuntimePolicy,
  ProviderAdapterSessionRuntime,
} from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderTurnStartError } from "../ProviderTurnStartService.ts";
import { isContextHistoryItem, type ContextHandoffItem } from "./ContextHistoryCandidates.ts";
import {
  type FrozenForkDecisionSource,
  frozenForkCutsExactly,
  frozenForkDecisionSource,
  frozenForkPortableReason,
  frozenForkRunStarted,
} from "./ConversationForkNativeSource.ts";

/** Read turn-start history without rolled-back runs. A failed read on the last start
 * attempt settles the run and yields undefined; an earlier attempt fails for retry. */
export const makeTurnStartHistory =
  <E, R>(input: {
    readonly projectionStore: ProjectionStoreV2Shape;
    readonly threadId: ThreadId;
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
    readonly willRetry: boolean | undefined;
    readonly referenceOnly?: boolean;
    readonly settleStartFailure: (failed: {
      readonly signal: string;
      readonly title: string;
      readonly error: Error;
    }) => Effect.Effect<void, E, R>;
  }) =>
  (runIds?: ReadonlyArray<RunId | null>) =>
    Effect.gen(function* () {
      // Tool rows too old to fit in a handoff stay unread, as in a provider switch.
      const readBodies = Effect.gen(function* () {
        const items = (yield* input.projectionStore.getProviderSwitchHistory(
          input.threadId,
          runIds,
        )).filter(
          (item): item is HandoffHistoryItem =>
            !("skipped" in item) &&
            ("unread" in item || item.type !== "reasoning" || isContextHistoryItem(item)),
        );
        return runIds === undefined || runIds.includes(null)
          ? yield* input.projectionStore.getForkHistoryItems(input.threadId, items)
          : items;
      });
      const read: Effect.Effect<
        ReadonlyArray<ContextHandoffItem>,
        ProjectionStoreV2Error
      > = input.referenceOnly === true
        ? input.projectionStore.getContextHistoryCandidates(input.threadId, runIds)
        : readBodies;
      const history = yield* Effect.result(read);
      if (history._tag === "Success")
        return history.success.filter(
          (item) =>
            !input.runs.some(
              (source) => source.id === item.runId && source.status === "rolled_back",
            ),
        );
      if (input.willRetry === true) return yield* history.failure;
      yield* input.settleStartFailure({
        signal: "provider-history-preparation-failure",
        title: "Provider history could not be prepared",
        error: history.failure,
      });
      return undefined;
    });

/** Start a frozen conversation fork: natively when its frozen source still allows it,
 * otherwise on a fresh native thread that receives the consumed portable prefix handoff.
 * An undefined result releases the checkout while the native copy finishes.
 * `providerThread` is undefined when the last start attempt already failed the run. */
export const startFrozenConversationFork = Effect.fn(
  "PortableTurnStart.startFrozenConversationFork",
)(function* <ELoad, RLoad, EHistory, RHistory, EStarting, RStarting>(input: {
  readonly nativeForkTransfer: OrchestrationV2ContextTransfer;
  readonly session: ProviderAdapterSessionRuntime;
  readonly originalSource: FrozenForkDecisionSource | undefined;
  readonly runNativeFork: (
    fork: ReturnType<ProviderAdapterSessionRuntime["forkThread"]>,
    source: FrozenForkDecisionSource,
  ) => Effect.Effect<
    Option.Option<Result.Result<OrchestrationV2ProviderThread, ProviderAdapterError>>
  >;
  readonly threadId: ThreadId;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly run: OrchestrationV2Run;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerSessionId: ProviderSessionId;
  readonly resolvedRuntimePolicy: ProviderAdapterRuntimePolicy;
  readonly loadFromProvider: (
    load: Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterError>,
  ) => Effect.Effect<OrchestrationV2ProviderThread | undefined, ELoad, RLoad>;
  readonly prepareHistoryBeforeStart: () => Effect.Effect<
    ReadonlyArray<ContextHandoffItem> | undefined,
    EHistory,
    RHistory
  >;
  readonly inheritedHistory: Effect.Effect<
    ReadonlyArray<ContextHandoffItem>,
    ProjectionStoreV2Error
  >;
  readonly startError: (cause: string) => ProviderTurnStartError;
  readonly stillStarting: Effect.Effect<boolean, EStarting, RStarting>;
  /** The redacted failure text the fallback notice shows. */
  readonly nativeForkFailureMessage: (failure: ProviderAdapterError) => string;
  readonly rootNodeId: NodeId;
  readonly noticeOrdinal: number;
  readonly projectionStore: ProjectionStoreV2Shape;
  readonly contextHandoffService: ContextHandoffServiceV2Shape;
  readonly eventSink: EventSinkV2Shape;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
}) {
  const {
    nativeForkTransfer,
    session,
    run,
    providerThread,
    providerSessionId,
    resolvedRuntimePolicy,
    loadFromProvider,
    prepareHistoryBeforeStart,
    contextHandoffService,
    eventSink,
    idAllocator,
  } = input;
  const frozen = nativeForkTransfer.frozenSource;
  let nativeForkFailure: string | undefined;
  // Like T3 after a failed native fork: an adapter may still serve the clone it made (ACP).
  let cloneAttempted = false;
  // The source may have moved on since dispatch: decide again from its conversation now, with
  // the fork support this session negotiated.
  const readDecisionSource =
    frozen === undefined
      ? Effect.undefined
      : Effect.suspend(() =>
          input.projectionStore.getThreadRecords(nativeForkTransfer.sourceThreadId, [
            "runs",
            "attempts",
            "providerThreads",
            "providerTurns",
          ]),
        ).pipe(
          Effect.map((live) => frozenForkDecisionSource(frozen, live)),
          Effect.orElseSucceed(() => undefined),
        );
  const decisionSource = input.originalSource ?? (yield* readDecisionSource);
  let portableReason = frozenForkPortableReason({
    frozenSource: frozen,
    sourceRunId: nativeForkTransfer.sourcePoint.runId,
    sourceThreadId: nativeForkTransfer.sourceThreadId,
    targetInstanceId: run.providerInstanceId,
    targetDriver: session.driver,
    capabilities: session.providerSession.capabilities,
    decisionSource,
  });
  if (portableReason === undefined && frozen !== undefined && decisionSource !== undefined) {
    cloneAttempted = true;
    const settledFork = yield* input.runNativeFork(
      session.forkThread({
        sourceProviderThread: frozen.sourceProviderThread,
        sourceProviderTurns: decisionSource.providerTurns,
        providerTurnId: frozen.providerTurnId,
        targetThreadId: input.threadId,
        targetProviderThreadId: providerThread.id,
        modelSelection: run.modelSelection,
        runtimePolicy: resolvedRuntimePolicy,
      }),
      decisionSource,
    );
    if (Option.isNone(settledFork)) return undefined;
    const forked = settledFork.value;
    // Other agents may copy all the session holds when they clone (Pi, Kiro), so their clone is
    // kept only when no source run started while it ran.
    const settled =
      forked._tag === "Success" &&
      !frozenForkCutsExactly(frozen, session.providerSession.capabilities)
        ? yield* readDecisionSource
        : decisionSource;
    if (
      forked._tag === "Success" &&
      settled !== undefined &&
      !frozenForkRunStarted(decisionSource, settled)
    )
      return { providerThread: forked.success, portableHandoff: undefined };
    if (!(yield* input.stillStarting))
      return { providerThread: undefined, portableHandoff: undefined };
    if (forked._tag === "Success") {
      portableReason =
        settled === undefined
          ? "The source conversation could not be read to confirm the native fork boundary."
          : "The source moved on while its conversation was being cloned.";
    } else {
      portableReason = `The native fork failed: ${forked.failure.message}`;
      nativeForkFailure = input.nativeForkFailureMessage(forked.failure);
    }
  }
  if (!session.providerSession.capabilities.context.canConsumeHandoffSummaries) {
    return yield* input.startError(
      "The selected provider cannot consume the frozen portable prefix after native fork failure.",
    );
  }
  // Only the destination's immutable prefix remains authoritative after acceptance.
  // A failed clone never grants resume authority over the source or a guessed native id.
  const replacement = yield* loadFromProvider(
    session.ensureThread({
      threadId: input.threadId,
      modelSelection: run.modelSelection,
      runtimePolicy: resolvedRuntimePolicy,
      providerSessionId,
      ...(cloneAttempted ? { forceNewNativeThread: true } : {}),
      existingProviderThread: {
        ...providerThread,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        nativeMetadata: null,
        forkedFrom: null,
        handoffIds: [],
      },
    }),
  );
  if (replacement === undefined) return { providerThread: undefined, portableHandoff: undefined };
  const createdAt = yield* DateTime.now;
  const history = yield* prepareHistoryBeforeStart();
  if (history === undefined) return { providerThread: undefined, portableHandoff: undefined };
  const prefix = history.filter(
    (item) =>
      item.runId === null ||
      input.runs.some((source) => source.id === item.runId && source.ordinal < run.ordinal),
  );
  const handoff = yield* contextHandoffService.prepareProviderHandoff({
    threadId: input.threadId,
    targetRunId: run.id,
    transferId: nativeForkTransfer.id,
    purpose: "scient_fork",
    fromProviderThreadIds: [],
    toProviderThreadId: providerThread.id,
    fromProviderInstanceId: nativeForkTransfer.sourceProviderInstanceId ?? run.providerInstanceId,
    toProviderInstanceId: run.providerInstanceId,
    coveredRunOrdinals: { from: 1, to: Math.max(1, run.ordinal - 1) },
    strategy: "full_thread_summary",
    runs: input.runs,
    items: [...(yield* input.inheritedHistory), ...prefix],
    createdAt,
  });
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId: input.threadId }),
        type: "context-handoff.updated",
        threadId: input.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: createdAt,
        payload: handoff,
      },
      {
        id: yield* idAllocator.allocate.event({ threadId: input.threadId }),
        type: "context-transfer.updated",
        threadId: input.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: createdAt,
        payload: {
          ...nativeForkTransfer,
          targetProviderInstanceId: run.providerInstanceId,
          targetRunId: run.id,
          status: "consumed",
          resolution: { strategy: "portable_context", contextHandoffId: handoff.id },
          portableReason: portableReason ?? "The native source is unavailable.",
          error: null,
          updatedAt: createdAt,
          consumedAt: createdAt,
        },
      },
      // The thread says the native fork failed and the session started fresh.
      ...(nativeForkFailure === undefined
        ? []
        : [
            {
              id: yield* idAllocator.allocate.event({ threadId: input.threadId }),
              type: "turn-item.updated" as const,
              threadId: input.threadId,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: createdAt,
              payload: {
                id: idAllocator.derive.runSignalTurnItem({
                  runId: run.id,
                  signal: "native-fork-fallback",
                }),
                threadId: input.threadId,
                runId: run.id,
                nodeId: input.rootNodeId,
                providerThreadId: providerThread.id,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: input.noticeOrdinal,
                status: "completed" as const,
                title: "Native fork failed",
                startedAt: createdAt,
                completedAt: createdAt,
                updatedAt: createdAt,
                type: "system_notice" as const,
                message: `Could not fork the source conversation natively (${nativeForkFailure}). Started a fresh session with its history.`,
              },
            },
          ]),
    ],
  });
  return {
    providerThread: { ...replacement, forkedFrom: null },
    portableHandoff: handoff,
  };
});
