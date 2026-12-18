import * as AllocatorCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ProjectionStore from "./ProjectionStore.ts";

import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Fiber from "effect/Fiber";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointService from "./CheckpointService.ts";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import { ChatImageKeeper } from "./scient-provider/ChatImageKeeper.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import {
  ThreadCommandExecutor,
  layer as threadCommandExecutorLayer,
} from "./ThreadCommandExecutor.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import * as DelegateLaunchesTestkit from "./DelegateLaunches.scient.testkit.ts";

const executionLayer = RunExecutionService.layer.pipe(
  Layer.provide(DelegateLaunchesTestkit.layerPassThrough),
  Layer.provide(ThreadViewers.layer),
  Layer.provide(NodeServices.layer),
);

const mockEventSink = (implementation: Partial<EventSink.EventSinkV2["Service"]>) =>
  Layer.mock(EventSink.EventSinkV2)({
    consumeProviderEvents: (source, process, after) =>
      source.pipe(
        Stream.mapEffect((event) => process(event).pipe(Effect.andThen(after))),
        Stream.takeUntil(Boolean),
        Stream.runDrain,
      ),
    ...implementation,
  });

const driver = ProviderDriverKind.make("codex");
const rootAppThread = (id: ThreadId) =>
  ({
    id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  }) as OrchestrationV2AppThread;

const layerTurnItemPositionsTest = Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({
  allocate: () => Effect.succeed(1),
});

it.effect.each([
  { name: "settles a live nested subagent", childIsLive: true },
  { name: "ignores late frames for a refused nested subagent", childIsLive: false },
])("$name when the root run is interrupted", ({ childIsLive }) =>
  Effect.gen(function* () {
    const key = "run-execution-nested-native";
    const threadId = ThreadId.make(`thread:${key}`);
    const childThreadId = ThreadId.make(`thread:${key}:child`);
    const grandchildThreadId = ThreadId.make(`thread:${key}:grandchild`);
    const runId = RunId.make(`run:${key}`);
    const attemptId = RunAttemptId.make(`attempt:${key}`);
    const providerInstanceId = ProviderInstanceId.make("codex");
    const providerThreadId = ProviderThreadId.make(`provider-thread:${key}`);
    const rootProviderTurnId = ProviderTurnId.make(`provider-turn:${key}`);
    const nestedId = NodeId.make(`node:${key}:nested`);
    const grandchildRootId = NodeId.make(`node:${key}:grandchild-root`);
    const finalized = yield* Deferred.make<ReadonlyArray<OrchestrationV2DomainEvent>>();
    const childFrames: Array<string> = [];
    const reservedThreads: Array<ThreadId> = [];
    const layerTest = executionLayer.pipe(
      Layer.provide(McpAppModelContext.layerEmpty),
      Layer.provide(PreviewAgentActivity.layer),
      Layer.provide(
        Layer.mergeAll(
          threadCommandExecutorLayer,
          Layer.mock(CheckpointService.CheckpointServiceV2)({ captureBaseline: () => Effect.void }),
          Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({
            allocate: ({ threadId }) =>
              Effect.sync(() => {
                reservedThreads.push(threadId);
                return 1;
              }),
          }),
          mockEventSink({
            write: () => Effect.succeed([]),
            writeWithEffects: (input) =>
              Effect.as(
                input.events.some((event) => event.type === "run.updated")
                  ? Deferred.succeed(finalized, input.events)
                  : Effect.void,
                [],
              ),
          }),
          IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom)),
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: ({ event }) =>
              Effect.sync(() => {
                if (event.type === "node.updated" && event.node.threadId === grandchildThreadId) {
                  childFrames.push(event.type);
                }
                return [];
              }),
          }),
          ServerSettings.layerTest(),
        ),
      ),
    );
    const subagentThread = (id: ThreadId, parentThreadId: ThreadId) =>
      ({
        type: "app_thread.created",
        driver,
        appThread: {
          id,
          lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: threadId },
        },
      }) as ProviderAdapter.ProviderAdapterEvent;
    const events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent> = [
      subagentThread(childThreadId, threadId),
      subagentThread(grandchildThreadId, childThreadId),
      {
        type: "subagent.updated",
        driver,
        subagent: {
          id: nestedId,
          threadId: childThreadId,
          runId: null,
          origin: "provider_native",
          childThreadId: grandchildThreadId,
          status: "running",
        },
      } as ProviderAdapter.ProviderAdapterEvent,
      {
        type: "node.updated",
        driver,
        node: {
          id: grandchildRootId,
          threadId: grandchildThreadId,
          runId: null,
          kind: "root_turn",
          status: "running",
        },
      } as ProviderAdapter.ProviderAdapterEvent,
      childAssistantSnapshot({
        ...backgroundScenarioIds(key),
        childThreadId: grandchildThreadId,
      }),
      {
        type: "turn.terminal",
        driver,
        providerThreadId,
        providerTurnId: rootProviderTurnId,
        runOrdinal: 1,
        status: "interrupted",
        failure: null,
        threadDisposition: "reusable",
      },
    ];

    yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      yield* runExecution.startRootRun({
        commandId: CommandId.make(`command:${key}`),
        appThread: rootAppThread(threadId),
        providerSessionId: ProviderSessionId.make(`session:${key}`),
        session: {
          events: Stream.fromIterable(events),
          startTurn: () => Effect.void,
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
        run: { id: runId, threadId, ordinal: 1, providerInstanceId } as OrchestrationV2Run,
        rootNode: { id: NodeId.make(`node:${key}`) } as OrchestrationV2ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make(`checkpoint-scope:${key}`),
        } as OrchestrationV2CheckpointScope,
        providerThread: { id: providerThreadId, driver } as OrchestrationV2ProviderThread,
        attempt: { id: attemptId, providerTurnId: rootProviderTurnId } as OrchestrationV2RunAttempt,
        attemptId,
        providerTurnOrdinal: 1,
        isLiveThread: (id) => Effect.succeed(id !== grandchildThreadId || childIsLive),
        message: {
          messageId: MessageId.make(`message:${key}:user`),
          text: "Spawn a nested subagent.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false },
        },
      });
    }).pipe(Effect.provide(layerTest));

    const ended = (yield* Deferred.await(finalized)).flatMap((event) =>
      event.type === "subagent.updated" || event.type === "node.updated"
        ? [[event.type, event.payload.id, event.payload.status]]
        : [],
    );
    assert.deepInclude(ended, ["subagent.updated", nestedId, "interrupted"]);
    const grandchildEnded = ["node.updated", grandchildRootId, "interrupted"];
    if (childIsLive) {
      assert.deepInclude(ended, grandchildEnded);
      assert.deepEqual(childFrames, ["node.updated"]);
      assert.include(reservedThreads, grandchildThreadId);
    } else {
      assert.notDeepInclude(ended, grandchildEnded);
      assert.deepEqual(childFrames, []);
      assert.notInclude(reservedThreads, grandchildThreadId);
    }
  }),
);

it.effect("keeps writing a broken run's failed end until it saves, as when the disk is full", () =>
  Effect.gen(function* () {
    const capture = yield* captureRootRunTermination({
      key: "lost-stream:final-write-retry",
      shouldFinalizeRun: () => Effect.succeed(true),
      failFinalWrites: 2,
      events: () =>
        Stream.fail(
          new ProviderAdapter.ProviderAdapterEventStreamError({
            driver,
            providerSessionId: ProviderSessionId.make("session:disk-full"),
            cause: "database or disk is full",
          }),
        ),
    }).pipe(Effect.forkChild);
    // The two failed writes back off 1 s, then 2 s, before the third saves.
    for (let step = 0; step < 4; step++) yield* TestClock.adjust("1 second");
    const { observed, written } = yield* Fiber.join(capture);
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
    assert.deepEqual(
      written.map((item) => item.type),
      ["error"],
    );
  }),
);

it.effect.each(
  [true].map((declineFinalWrite) => ({
    caseTitle: `rechecks Droid holds outside the real permit and does not retry a ${declineFinalWrite ? "declined" : "committed"} final write`,
    declineFinalWrite,
  })),
)("$caseTitle", ({ declineFinalWrite }) =>
  Effect.gen(function* () {
    const ingestionStarted = yield* Deferred.make<void>();
    const probes: string[] = [];
    let presenceChecks = 0;
    let drops = 0;
    const result = yield* captureRootRunTermination({
      key: `droid-finalization-recheck:${declineFinalWrite}`,
      shouldFinalizeRun: () => Effect.succeed(true),
      declineFinalWrite,
      events: () =>
        Stream.unwrap(Deferred.succeed(ingestionStarted, undefined).pipe(Effect.as(Stream.never))),
      startTurn: (turn) =>
        Deferred.await(ingestionStarted).pipe(
          Effect.andThen(
            Effect.fail(
              new ProviderAdapter.ProviderAdapterTurnStartError({
                driver: turn.providerThread.driver,
                threadId: turn.threadId,
                providerThreadId: turn.providerThread.id,
                runId: turn.runId,
                cause: "typed non-stream startup failure",
              }),
            ),
          ),
        ),
      droidTerminalHeld: (ids, locks) => (attemptId, status) =>
        Effect.gen(function* () {
          assert.equal(attemptId, ids.attemptId);
          probes.push(status);
          if (status === "completed") return ++presenceChecks <= 2;
          if (probes.length === 1) return false;
          // The canonical native drop follows this same nonrecursive executor.
          // A status substitution inside its permit cannot finish this callback.
          yield* locks.withLock(
            ids.threadId,
            Effect.sync(() => {
              drops++;
            }),
          );
          return false;
        }),
    });
    assert.deepEqual(probes, ["failed", "completed", "failed", "completed", "failed", "completed"]);
    assert.equal(drops, 2);
    assert.lengthOf(result.guards, 1, "A failed current-owner CAS is final, not another retry");
    assert.deepEqual(
      result.observed,
      declineFinalWrite ? [] : ["run:failed", "pull-requests-refreshed"],
    );
    assert.equal(
      result.written.filter((item) => item.type === "error").length,
      declineFinalWrite ? 0 : 1,
    );
  }),
);

function committedRootReceipt(
  ids: BackgroundScenarioIds,
  now: DateTime.Utc,
  status: OrchestrationV2ProviderTurn["status"],
  nativeAcceptance: OrchestrationV2ProviderTurn["nativeAcceptance"],
) {
  const receipt: OrchestrationV2ProviderTurn = {
    id: ids.rootProviderTurnId,
    providerThreadId: ids.providerThreadId,
    nodeId: ids.rootNodeId,
    runAttemptId: ids.attemptId,
    nativeTurnRef: null,
    ordinal: 2,
    status,
    nativeAcceptance,
    ...(nativeAcceptance === "accepted" ? { acceptedAt: now } : {}),
    startedAt: now,
    completedAt: status === "pending" || status === "running" ? null : now,
    tokenUsage: {
      inputTokens: 13,
      outputTokens: 7,
      usedTokens: 20,
      maxTokens: 32_000,
      updatedAt: DateTime.formatIso(now),
    },
  };
  const frame: ProviderAdapter.ProviderAdapterEvent = {
    type: "provider_turn.updated",
    driver,
    threadId: ids.threadId,
    providerTurn: { ...receipt, ordinal: 1 },
  };
  const stored: OrchestrationV2StoredEvent = {
    sequence: 1,
    commandId: null,
    event: {
      id: EventId.make("event:committed-root"),
      type: "provider-turn.updated",
      threadId: ids.threadId,
      runId: ids.runId,
      nodeId: ids.rootNodeId,
      driver,
      providerInstanceId: ProviderInstanceId.make("codex"),
      occurredAt: now,
      payload: receipt,
    },
  };
  return { receipt, frame, stored };
}

const exitedProviderStream = () =>
  Stream.fail(
    new ProviderAdapter.ProviderAdapterEventStreamError({
      driver,
      providerSessionId: ProviderSessionId.make("session:stream-failure"),
      cause: "owned native process exited",
    }),
  );

it.effect(
  "does not overwrite a superseded owner when failed-stream CAS declines after the precheck",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const key = "committed-root:replacement-cas";
      const ids = backgroundScenarioIds(key);
      const { frame, stored } = committedRootReceipt(ids, now, "running", "accepted");
      const result = yield* captureRootRunTermination({
        key,
        attemptProviderTurnAbsent: true,
        declineFinalWrite: true,
        shouldFinalizeRun: () => Effect.succeed(true),
        events: () => Stream.concat(Stream.succeed(frame), exitedProviderStream()),
        ingestNormalized: () => () => Effect.succeed([stored]),
      });
      assert.deepEqual(result.guards, [
        { activeAttemptId: ids.attemptId, expectedStatus: "running" },
      ]);
      assert.deepEqual(result.events, []);
      assert.deepEqual(result.written, []);
      assert.deepEqual(result.observed, []);
    }),
);

it.effect(
  "keeps the last committed root when a later differently-routed frame fails its SQL commit",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const key = "committed-root:later-sql-failure";
      const ids = backgroundScenarioIds(key);
      const { receipt, frame, stored } = committedRootReceipt(ids, now, "running", "accepted");
      const later = {
        ...frame,
        providerTurn: { ...receipt, id: ProviderTurnId.make("turn:uncommitted-replacement") },
      };
      let calls = 0;
      const result = yield* captureRootRunTermination({
        key,
        attemptProviderTurnAbsent: true,
        shouldFinalizeRun: () => Effect.succeed(true),
        events: () => Stream.fromIterable([frame, later]),
        ingestNormalized: () => () =>
          ++calls === 1
            ? Effect.succeed([stored])
            : Effect.fail(
                new ProviderEventIngestor.ProviderEventPublishError({
                  providerSessionId: ProviderSessionId.make("session:failed-later-write"),
                  eventCount: 1,
                  cause: "SQL commit failed",
                }),
              ),
      });
      const updates = result.events.filter((event) => event.type === "provider-turn.updated");
      assert.lengthOf(updates, 1);
      assert.equal(updates[0]!.payload.id, receipt.id);
      assert.equal(
        result.written.find((item) => item.type === "error")?.providerTurnId,
        receipt.id,
      );
      assert.deepEqual(updates[0]!.payload.acceptedAt, receipt.acceptedAt);
    }),
);

it.effect("a run copies the images of its own items, never another run's", () =>
  Effect.gen(function* () {
    const kept: string[] = [];
    const stored: Array<string | undefined> = [];
    const look = (ids: BackgroundScenarioIds, name: string, runId: string) =>
      ({
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: `item:${name}`,
          type: "dynamic_tool",
          threadId: ids.threadId,
          runId,
          status: "completed",
          startedAt: null,
          viewedImagePath: `/tmp/${name}.png`,
        },
      }) as unknown as ProviderAdapter.ProviderAdapterEvent;
    yield* captureRootRunTermination({
      key: "chat-image-ownership",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: (ids) =>
        Stream.make(
          look(ids, "other", "run:another"),
          look(ids, "mine", ids.runId),
          rootTerminalEvent(ids, "completed"),
        ),
      ingestNormalizedForEvent: ({ event }) =>
        Effect.sync(() => {
          if (event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool")
            stored.push(event.turnItem.chatImageId);
          return [];
        }),
    }).pipe(
      Effect.provideService(ChatImageKeeper, {
        keep: ({ path }) =>
          Effect.sync(() => {
            kept.push(path);
            return `copy of ${path}`;
          }),
      }),
    );
    assert.deepEqual(kept, ["/tmp/mine.png"]);
    assert.deepEqual(stored, ["copy of /tmp/mine.png"]);
  }),
);

it.effect("drops subagents created under a refused child and their subsequent frames", () =>
  Effect.gen(function* () {
    const key = "run-execution-refused-descendant";
    const threadId = ThreadId.make(`thread:${key}`);
    const childThreadId = ThreadId.make(`thread:${key}:child`);
    const grandchildThreadId = ThreadId.make(`thread:${key}:grandchild`);
    const greatGrandchildThreadId = ThreadId.make(`thread:${key}:great-grandchild`);
    const greatGrandchildNodeId = NodeId.make(`node:${key}:great-grandchild-root`);
    const runId = RunId.make(`run:${key}`);
    const attemptId = RunAttemptId.make(`attempt:${key}`);
    const providerInstanceId = ProviderInstanceId.make("codex");
    const providerThreadId = ProviderThreadId.make(`provider-thread:${key}`);
    const rootProviderTurnId = ProviderTurnId.make(`provider-turn:${key}`);
    const finalized = yield* Deferred.make<ReadonlyArray<OrchestrationV2DomainEvent>>();
    const ingestedThreadIds: Array<ThreadId> = [];
    const liveCheckedIds: Array<ThreadId> = [];
    const layerTest = executionLayer.pipe(
      Layer.provide(McpAppModelContext.layerEmpty),
      Layer.provide(PreviewAgentActivity.layer),
      Layer.provide(
        Layer.mergeAll(
          threadCommandExecutorLayer,
          Layer.mock(CheckpointService.CheckpointServiceV2)({ captureBaseline: () => Effect.void }),
          layerTurnItemPositionsTest,
          mockEventSink({
            write: () => Effect.succeed([]),
            writeWithEffects: (input) =>
              Effect.as(
                input.events.some((event) => event.type === "run.updated")
                  ? Deferred.succeed(finalized, input.events)
                  : Effect.void,
                [],
              ),
          }),
          IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom)),
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: ({ event }) =>
              Effect.sync(() => {
                if (event.type === "app_thread.created") ingestedThreadIds.push(event.appThread.id);
                if (event.type === "node.updated") ingestedThreadIds.push(event.node.threadId);
                return [];
              }),
          }),
          ServerSettings.layerTest(),
        ),
      ),
    );
    const subagentThread = (id: ThreadId, parentThreadId: ThreadId) =>
      ({
        type: "app_thread.created",
        driver,
        appThread: {
          id,
          lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: threadId },
        },
      }) as ProviderAdapter.ProviderAdapterEvent;
    const events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent> = [
      subagentThread(childThreadId, threadId),
      subagentThread(grandchildThreadId, childThreadId),
      subagentThread(greatGrandchildThreadId, grandchildThreadId),
      {
        type: "node.updated",
        driver,
        node: {
          id: greatGrandchildNodeId,
          threadId: greatGrandchildThreadId,
          runId: null,
          kind: "root_turn",
          status: "running",
        },
      } as ProviderAdapter.ProviderAdapterEvent,
      {
        type: "turn.terminal",
        driver,
        providerThreadId,
        providerTurnId: rootProviderTurnId,
        runOrdinal: 1,
        status: "interrupted",
        failure: null,
        threadDisposition: "reusable",
      },
    ];
    yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      yield* runExecution.startRootRun({
        commandId: CommandId.make(`command:${key}`),
        appThread: rootAppThread(threadId),
        providerSessionId: ProviderSessionId.make(`session:${key}`),
        session: {
          events: Stream.fromIterable(events),
          startTurn: () => Effect.void,
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
        run: { id: runId, threadId, ordinal: 1, providerInstanceId } as OrchestrationV2Run,
        rootNode: { id: NodeId.make(`node:${key}`) } as OrchestrationV2ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make(`checkpoint-scope:${key}`),
        } as OrchestrationV2CheckpointScope,
        providerThread: { id: providerThreadId, driver } as OrchestrationV2ProviderThread,
        attempt: { id: attemptId, providerTurnId: rootProviderTurnId } as OrchestrationV2RunAttempt,
        attemptId,
        providerTurnOrdinal: 1,
        isLiveThread: (id) =>
          Effect.sync(() => {
            liveCheckedIds.push(id);
            return id === childThreadId;
          }),
        message: {
          messageId: MessageId.make(`message:${key}:user`),
          text: "Spawn nested subagents.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false },
        },
      });
    }).pipe(Effect.provide(layerTest));
    const ended = yield* Deferred.await(finalized);
    assert.notInclude(ingestedThreadIds, greatGrandchildThreadId);
    assert.notInclude(liveCheckedIds, greatGrandchildThreadId);
    assert.isFalse(
      ended.some(
        (event) => event.type === "node.updated" && event.payload.id === greatGrandchildNodeId,
      ),
    );
  }),
);

it.effect(
  "keeps the recorded workspace on the finalized provider thread after an adapter update",
  () =>
    Effect.gen(function* () {
      const key = "recorded-workspace-finalization";
      const now = yield* DateTime.now;
      const providerSessionId = ProviderSessionId.make(`session:${key}`);
      const result = yield* captureRootRunTermination({
        key,
        shouldFinalizeRun: () => Effect.succeed(true),
        providerThreadOverrides: {
          providerSessionId,
          nativeMetadata: { cwd: "/workspace/recorded", title: "Initial" },
        },
        events: (ids) =>
          Stream.make(
            {
              type: "provider_thread.updated",
              driver,
              providerThread: {
                id: ids.providerThreadId,
                appThreadId: ids.threadId,
                providerSessionId,
                driver,
                nativeMetadata: { cwd: "/workspace/stale-adapter", title: "Renamed" },
              } as unknown as OrchestrationV2ProviderThread,
            },
            rootTerminalEvent(ids, "completed"),
          ),
        ingestNormalized: (ids) => (request) =>
          request.event.type === "provider_thread.updated"
            ? Effect.succeed([
                {
                  sequence: 1,
                  commandId: null,
                  event: {
                    id: EventId.make("event:provider-thread-updated"),
                    type: "provider-thread.updated",
                    threadId: ids.threadId,
                    providerInstanceId: ProviderInstanceId.make("codex"),
                    occurredAt: now,
                    payload: request.event.providerThread,
                  },
                },
              ])
            : Effect.succeed([]),
      });
      const finalizedProviderThread = result.events.find(
        (event) => event.type === "provider-thread.updated",
      );
      assert.isDefined(finalizedProviderThread);
      if (finalizedProviderThread?.type === "provider-thread.updated") {
        assert.equal(finalizedProviderThread.payload.nativeMetadata?.cwd, "/workspace/recorded");
        assert.equal(finalizedProviderThread.payload.nativeMetadata?.title, "Renamed");
      }
    }),
);

it.effect.each(["wrong-node", "wrong-driver"] as const)(
  "ignores a root provider_turn.updated whose %s does not match the live root",
  (mismatch) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const key = `strict-root-turn:${mismatch}`;
      const ids = backgroundScenarioIds(key);
      const { receipt, frame, stored } = committedRootReceipt(ids, now, "running", "accepted");
      const mismatched: ProviderAdapter.ProviderAdapterEvent = {
        ...frame,
        driver: mismatch === "wrong-driver" ? ProviderDriverKind.make("claudeAgent") : driver,
        providerTurn: {
          ...receipt,
          nodeId: mismatch === "wrong-node" ? NodeId.make("node:other") : ids.rootNodeId,
          status: "completed",
          completedAt: now,
          promptDropped: true,
        },
      };
      let droppedHandoffsLoaded = false;
      const result = yield* captureRootRunTermination({
        key,
        attemptProviderTurnAbsent: true,
        shouldFinalizeRun: () => Effect.succeed(true),
        loadDroppedInlineHandoffs: () =>
          Effect.sync(() => {
            droppedHandoffsLoaded = true;
            return [];
          }),
        events: () =>
          Stream.concat(Stream.fromIterable([frame, mismatched]), exitedProviderStream()),
        ingestNormalized: () => (request) =>
          request.event === frame ? Effect.succeed([stored]) : Effect.succeed([]),
      });
      const updates = result.events.filter((event) => event.type === "provider-turn.updated");
      assert.lengthOf(updates, 1);
      assert.equal(updates[0]!.payload.status, "failed");
      assert.isFalse(droppedHandoffsLoaded);
    }),
);

it.effect(
  "captures running-fork text snapshots in stream order and never rewinds live text below them",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const key = "running-fork-floor";
      const messageId = MessageId.make(`message:${key}`);
      const capturedBatches: Array<number> = [];
      const consumedSnapshots: Array<number> = [];
      const ingestedTexts: Array<string> = [];
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2InternalEvent>();
      const firstParagraph = yield* Deferred.make<void>();
      const snapshotDone = yield* Deferred.make<void>();
      const secondParagraph = yield* Deferred.make<void>();
      const ids = backgroundScenarioIds(key);
      const providerSessionId = ProviderSessionId.make(`session:${key}`);
      const streamingMessage = (
        text: string,
        streaming: boolean,
      ): ProviderAdapter.ProviderAdapterEvent =>
        ({
          type: "message.updated",
          driver,
          message: {
            id: messageId,
            threadId: ids.threadId,
            runId: ids.runId,
            nodeId: ids.rootNodeId,
            role: "assistant",
            text,
            attachments: [],
            streaming,
            createdBy: "agent",
            creationSource: "provider",
            createdAt: now,
            updatedAt: now,
          },
        }) as ProviderAdapter.ProviderAdapterEvent;

      const run = yield* captureRootRunTermination({
        key,
        shouldFinalizeRun: () => Effect.succeed(true),
        responseStreamingMode: "paragraph",
        captureRunningForkText: ({ events: batchEvents }) =>
          Effect.sync(() => {
            capturedBatches.push(batchEvents.length);
            return {
              projection: {} as never,
              sourceSequence: 1,
              workspaceRoot: process.cwd(),
            };
          }),
        normalize: ({ event }) =>
          Effect.succeed(
            event.type === "message.updated"
              ? [
                  {
                    id: EventId.make(`event:norm:${event.message.text}`),
                    type: "message.updated",
                    threadId: event.message.threadId,
                    ...(event.message.runId === null ? {} : { runId: event.message.runId }),
                    ...(event.message.nodeId === null ? {} : { nodeId: event.message.nodeId }),
                    providerInstanceId: ProviderInstanceId.make("codex"),
                    occurredAt: now,
                    payload: event.message,
                  },
                ]
              : [],
          ),
        ingestNormalizedForEvent: ({ event }) =>
          Effect.gen(function* () {
            if (event.type === "message.updated") {
              ingestedTexts.push(event.message.text);
              if (event.message.text === "Hello.\n\n")
                yield* Deferred.succeed(firstParagraph, undefined);
              if (event.message.text === "Hello.\n\nDraft extended.\n\n")
                yield* Deferred.succeed(secondParagraph, undefined);
            }
            return [];
          }),
        snapshotSubscriptionFactory: (_ids, onClose) => () =>
          Effect.succeed({
            events: Stream.empty,
            snapshotEvents: Stream.fromQueue(events),
            textSnapshotConsumer: {
              bind: () => Effect.void,
              consume: (_batch, write) =>
                write.pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      consumedSnapshots.push(1);
                    }),
                  ),
                  Effect.tap(() => Deferred.succeed(snapshotDone, undefined)),
                  Effect.ignore,
                ),
            },
            close: onClose,
          }),
      }).pipe(Effect.forkChild);

      yield* Queue.offer(events, streamingMessage("Hello.\n\nDraft", true));
      yield* Deferred.await(firstParagraph);

      const snapshotBatch: ProviderAdapter.ProviderTextSnapshotBatch = {
        type: "internal.text_snapshot",
        token: Symbol("snapshot-request:1"),
        watermark: 1,
        owner: {
          threadId: ids.threadId,
          runId: ids.runId,
          activeAttemptId: ids.attemptId,
          rootNodeId: ids.rootNodeId,
          runOrdinal: 1,
          providerThreadId: ids.providerThreadId,
          providerSessionId,
          providerInstanceId: ProviderInstanceId.make("codex"),
          driver,
          providerTurnId: ids.rootProviderTurnId,
          nativeThreadId: "native-thread:1",
          nativeTurnId: "native-turn:1",
        },
        events: [streamingMessage("Hello.\n\nDraft extended", true)],
      };
      yield* Queue.offer(events, snapshotBatch);
      yield* Deferred.await(snapshotDone);

      // Advance past paragraph streaming's 400ms throttle so the filter delivers both frames;
      // only runningForkText.floor drops the rewound paragraph below the captured snapshot.
      yield* TestClock.adjust("500 millis");
      yield* Queue.offer(events, streamingMessage("Hello.\n\nDraft.\n\nNext", true));
      yield* TestClock.adjust("500 millis");
      yield* Queue.offer(events, streamingMessage("Hello.\n\nDraft extended.\n\nNext", true));
      yield* Deferred.await(secondParagraph);
      yield* Queue.offerAll(events, [
        streamingMessage("Done.", false),
        rootTerminalEvent(ids, "completed"),
      ]);
      yield* Fiber.join(run);

      assert.deepEqual(capturedBatches, [1]);
      assert.deepEqual(consumedSnapshots, [1]);
      assert.deepEqual(ingestedTexts, ["Hello.\n\n", "Hello.\n\nDraft extended.\n\n", "Done."]);
    }),
);

it.effect(
  "releases runless workflow members and pending background work when a workflow coordinator transfers",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const key = "workflow-transfer-cleanup";
      const providerInstanceId = ProviderInstanceId.make("codex");
      const memberId = NodeId.make(`node:${key}:member`);
      const childProviderThreadId = ProviderThreadId.make(`provider-thread:${key}:child`);
      const childProviderTurnId = ProviderTurnId.make(`provider-turn:${key}:child`);
      const ingestedMemberStatuses: Array<string> = [];
      const streamDrained = yield* Deferred.make<void>();

      const closed = yield* Effect.raceFirst(
        captureRootRunTermination({
          key,
          shouldFinalizeRun: () => Effect.succeed(true),
          events: (ids) => {
            const coordinator: OrchestrationV2Subagent = {
              ...makeRunOwnedSubagentFixture({
                ids,
                providerInstanceId,
                childThreadId: ids.childThreadId,
                driver,
                status: "running",
              }),
              providerThreadId: childProviderThreadId,
              presentation: { kind: "workflow" },
            };
            const member = (status: "running" | "completed"): OrchestrationV2Subagent => ({
              id: memberId,
              threadId: ids.threadId,
              runId: null,
              parentNodeId: coordinator.id,
              origin: "provider_native",
              createdBy: "agent",
              driver,
              providerInstanceId,
              providerThreadId: null,
              childThreadId: null,
              nativeTaskRef: null,
              presentation: { kind: "workflow_agent", workflowId: coordinator.id },
              prompt: "member",
              title: "Member",
              model: null,
              status,
              result: null,
              startedAt: now,
              completedAt: status === "completed" ? now : null,
              updatedAt: now,
            });
            const memberNode: OrchestrationV2ExecutionNode = {
              id: memberId,
              threadId: ids.threadId,
              runId: null,
              parentNodeId: coordinator.id,
              rootNodeId: coordinator.id,
              kind: "subagent",
              status: "running",
              countsForRun: false,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt: now,
              completedAt: null,
            };
            return Stream.concat(
              Stream.fromIterable([
                {
                  type: "app_thread.created",
                  driver,
                  appThread: {
                    id: ids.childThreadId,
                    lineage: {
                      parentThreadId: ids.threadId,
                      relationshipToParent: "subagent",
                      rootThreadId: ids.threadId,
                    },
                  },
                } as ProviderAdapter.ProviderAdapterEvent,
                { type: "subagent.updated", driver, subagent: coordinator },
                { type: "subagent.updated", driver, subagent: member("running") },
                { type: "node.updated", driver, node: memberNode },
                {
                  type: "provider_thread.updated",
                  driver,
                  providerThread: {
                    id: childProviderThreadId,
                    appThreadId: ids.childThreadId,
                  } as OrchestrationV2ProviderThread,
                  pendingBackgroundWork: true,
                },
                {
                  type: "provider_turn.updated",
                  driver,
                  threadId: ids.childThreadId,
                  providerTurn: {
                    id: childProviderTurnId,
                    providerThreadId: childProviderThreadId,
                    nodeId: NodeId.make(`node:${key}:child-root`),
                    runAttemptId: null,
                    status: "running",
                  } as OrchestrationV2ProviderTurn,
                },
                {
                  type: "background_work.updated",
                  driver,
                  providerTurnId: childProviderTurnId,
                  pending: true,
                },
                rootTerminalEvent(ids, "completed"),
                {
                  type: "subagent.updated",
                  driver,
                  subagent: { ...coordinator, runId: RunId.make("run:replacement") },
                },
                { type: "subagent.updated", driver, subagent: member("completed") },
              ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>),
              Stream.fromEffect(Deferred.succeed(streamDrained, undefined)).pipe(
                Stream.drain,
                Stream.concat(Stream.never),
              ),
            );
          },
          ingestNormalizedForEvent: ({ event }) =>
            Effect.sync(() => {
              if (event.type === "subagent.updated" && event.subagent.id === memberId) {
                ingestedMemberStatuses.push(event.subagent.status);
              }
              return [];
            }),
        }).pipe(Effect.asSome),
        Deferred.await(streamDrained).pipe(Effect.as(Option.none())),
      );

      assert.isTrue(
        Option.isSome(closed),
        "transferring the workflow coordinator must release its settled subscription",
      );
      assert.deepEqual(ingestedMemberStatuses, ["running"]);
    }),
);

it.effect.each(["child thread", "moved node"] as const)(
  "releases a moved child's subagent item after its nested subagent settled first (%s)",
  (placement) =>
    Effect.gen(function* () {
      const key = `moved-child-settled-nested-${placement.replace(" ", "-")}`;
      const providerInstanceId = ProviderInstanceId.make("codex");
      const nestedId = NodeId.make(`node:${key}:nested`);
      const streamDrained = yield* Deferred.make<void>();

      const closed = yield* Effect.raceFirst(
        captureRootRunTermination({
          key,
          shouldFinalizeRun: () => Effect.succeed(true),
          events: (ids) => {
            const moved = makeRunOwnedSubagentFixture({
              ids,
              providerInstanceId,
              childThreadId: ids.childThreadId,
              driver,
              status: "running",
            });
            const nested = (status: "running" | "completed"): OrchestrationV2Subagent => ({
              ...moved,
              id: nestedId,
              threadId: ids.childThreadId,
              runId: null,
              parentNodeId: NodeId.make(`node:${key}:child-root`),
              childThreadId: null,
              nativeTaskRef: { driver, nativeId: `task:${nestedId}`, strength: "strong" },
              status,
            });
            // The run's own item for the nested subagent, which is still running.
            const nestedItem = {
              ...makeRunOwnedSubagentTurnItemFixture({
                ids,
                providerInstanceId,
                childThreadId: ids.childThreadId,
                driver,
                status: "running",
              }),
              id: TurnItemId.make(`turn-item:${key}:nested`),
              subagentId: nestedId,
              childThreadId: null,
              ...(placement === "child thread"
                ? { threadId: ids.childThreadId, nodeId: nestedId }
                : { threadId: ids.threadId, nodeId: moved.id }),
            };
            return Stream.concat(
              Stream.fromIterable([
                {
                  type: "app_thread.created",
                  driver,
                  appThread: {
                    id: ids.childThreadId,
                    lineage: {
                      parentThreadId: ids.threadId,
                      relationshipToParent: "subagent",
                      rootThreadId: ids.threadId,
                    },
                  },
                } as ProviderAdapter.ProviderAdapterEvent,
                { type: "subagent.updated", driver, subagent: moved },
                { type: "subagent.updated", driver, subagent: nested("running") },
                { type: "turn_item.updated", driver, turnItem: nestedItem },
                { type: "subagent.updated", driver, subagent: nested("completed") },
                rootTerminalEvent(ids, "completed"),
                {
                  type: "subagent.updated",
                  driver,
                  subagent: { ...moved, runId: RunId.make("run:replacement") },
                },
              ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>),
              Stream.fromEffect(Deferred.succeed(streamDrained, undefined)).pipe(
                Stream.drain,
                Stream.concat(Stream.never),
              ),
            );
          },
        }).pipe(Effect.asSome),
        Deferred.await(streamDrained).pipe(Effect.as(Option.none())),
      );

      assert.isTrue(
        Option.isSome(closed),
        "the moved child must take its nested subagent's item with it",
      );
    }),
);

function captureRootRunTermination(input: {
  readonly key: string;
  readonly shouldFinalizeRun: () => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
  readonly hasUnpairedRunInterruptRequest?: () => Effect.Effect<boolean, never>;
  readonly hasWorkspaceMoved?: () => Effect.Effect<boolean, never>;
  readonly loadRunInterruptReason?: () => Effect.Effect<string | undefined, never>;
  readonly loadDroppedInlineHandoffs?: RunExecutionService.RunExecutionServiceV2StartRootRunInput["loadDroppedInlineHandoffs"];
  readonly hasPendingBackgroundWorkForThread?: ProviderAdapter.ProviderAdapterSessionRuntime["hasPendingBackgroundWorkForThread"];
  readonly seedOpenSubagent?: boolean;
  readonly events?: (
    ids: BackgroundScenarioIds,
  ) => Stream.Stream<ProviderAdapter.ProviderAdapterEvent, ProviderAdapter.ProviderAdapterError>;
  readonly startTurn?: ProviderAdapter.ProviderAdapterSessionRuntime["startTurn"];
  readonly droidTerminalHeld?: (
    ids: BackgroundScenarioIds,
    locks: ThreadCommandExecutor["Service"],
  ) => NonNullable<ProviderAdapter.ProviderAdapterSessionRuntime["droidSteerTerminalHeld"]>;
  readonly interruptTurn?: ProviderAdapter.ProviderAdapterSessionRuntime["interruptTurn"];
  readonly messageText?: string;
  readonly initialProviderTurnId?: ProviderTurnId | null;
  readonly rejectTerminalWrite?: boolean;
  readonly refreshAfterTurn?: Effect.Effect<void>;
  readonly ingestNormalized?: (
    ids: BackgroundScenarioIds,
  ) => ProviderEventIngestor.ProviderEventIngestorV2Shape["ingestNormalized"];
  readonly declineFinalWrite?: boolean;
  /** The first final writes fail, as on a full disk. */
  readonly failFinalWrites?: number;
  readonly attemptProviderTurnAbsent?: boolean;
  readonly awaitSubscriptionClose?: boolean;
  readonly observeLifecycle?: (phase: string) => void;
  readonly snapshotSubscription?: ProviderAdapter.ProviderAdapterSessionRuntime["subscribeTextSnapshotEvents"];
  readonly snapshotSubscriptionFactory?: (
    ids: BackgroundScenarioIds,
    onClose: Effect.Effect<void>,
  ) => ProviderAdapter.ProviderAdapterSessionRuntime["subscribeTextSnapshotEvents"];
  readonly providerThreadOverrides?: Partial<OrchestrationV2ProviderThread>;
  readonly responseStreamingMode?: "paragraph" | "turn";
  readonly captureRunningForkText?: EventSink.EventSinkV2["Service"]["captureRunningForkText"];
  readonly normalize?: ProviderEventIngestor.ProviderEventIngestorV2Shape["normalize"];
  readonly onStartFailure?: (cause: Cause.Cause<unknown>) => void;
  readonly ingestNormalizedForEvent?: ProviderEventIngestor.ProviderEventIngestorV2Shape["ingestNormalized"];
  readonly beforeTerminalWrite?: (
    request: Parameters<EventSink.EventSinkV2["Service"]["writeIfRunCurrent"]>[0],
  ) => Effect.Effect<boolean, EventSink.EventSinkV2Error>;
  readonly afterStart?: (
    closed: Deferred.Deferred<void>,
  ) => Effect.Effect<void, never, PreviewAgentActivity.PreviewAgentActivity>;
  readonly onSubscriptionClose?: Effect.Effect<void>;
  readonly onStartError?: (
    error: RunExecutionService.RunExecutionServiceV2Error,
  ) => Effect.Effect<void>;
  readonly shouldStartProviderTurn?: RunExecutionService.RunExecutionServiceV2StartRootRunInput["shouldStartProviderTurn"];
  readonly appContext?: ReturnType<McpAppModelContext.McpAppModelContext["Service"]["forThread"]>;
  /** Changes the stored rows after the provider reported them, as a concurrent Stop does. */
  readonly settleStored?: (
    work: RunExecutionService.UnsettledWork,
  ) => RunExecutionService.UnsettledWork;
}) {
  return Effect.gen(function* () {
    const ids = backgroundScenarioIds(input.key);
    // The rows the provider's events stored, which the run reads back when its runtime is lost.
    const stored = {
      subagents: new Map<string, OrchestrationV2Subagent>(),
      nodes: new Map<string, OrchestrationV2ExecutionNode>(),
      turnItems: new Map<string, OrchestrationV2TurnItem>(),
    };
    const store = (event: ProviderAdapter.ProviderAdapterEvent) =>
      Effect.sync(() => {
        if (event.type === "subagent.updated")
          stored.subagents.set(event.subagent.id, event.subagent);
        if (event.type === "node.updated") stored.nodes.set(event.node.id, event.node);
        if (event.type === "turn_item.updated")
          stored.turnItems.set(event.turnItem.id, event.turnItem);
      });
    const loadUnsettledWork = (threadId: ThreadId) =>
      Effect.sync(() => {
        const work = {
          subagents: [...stored.subagents.values()].filter((row) => row.threadId === threadId),
          nodes: [...stored.nodes.values()].filter((row) => row.threadId === threadId),
          turnItems: [...stored.turnItems.values()].filter((row) => row.threadId === threadId),
        };
        return input.settleStored?.(work) ?? work;
      });
    const providerInstanceId = ProviderInstanceId.make("codex");
    const runningSubagent = makeRunOwnedSubagentFixture({
      ids,
      providerInstanceId,
      childThreadId: ids.childThreadId,
      driver,
      status: "running",
    });
    const submittedEffects = yield* Ref.make<ReadonlyArray<PendingOrchestrationEffectV2>>([]);
    const committedEffects = yield* Ref.make<ReadonlyArray<PendingOrchestrationEffectV2>>([]);
    const writtenItems = yield* Ref.make<ReadonlyArray<OrchestrationV2TurnItem>>([]);
    const writtenEvents = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
    const finalWriteGuards = yield* Ref.make<
      ReadonlyArray<{ activeAttemptId: RunAttemptId; expectedStatus: OrchestrationV2Run["status"] }>
    >([]);
    const observed = yield* Ref.make<ReadonlyArray<string>>([]);
    const failedFinalWrites = yield* Ref.make(0);
    const ingestionDone = yield* Deferred.make<void>();
    const captureTurnItem = (payload: OrchestrationV2TurnItem) =>
      Ref.update(writtenItems, (current) => [...current, payload]);
    const captureEvents = Effect.fnUntraced(function* (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) {
      yield* Ref.update(writtenEvents, (current) => [...current, ...events]);
      for (const event of events) {
        if (event.type === "turn-item.updated") yield* captureTurnItem(event.payload);
        if (event.type === "run.updated") {
          yield* Ref.update(observed, (current) => [...current, `run:${event.payload.status}`]);
          input.observeLifecycle?.(`run:${event.payload.status}`);
        }
      }
      return [];
    });
    const testLayer = executionLayer.pipe(
      Layer.provide(threadCommandExecutorLayer),
      Layer.provide(
        Layer.mock(McpAppModelContext.McpAppModelContext)({
          forThread: () => input.appContext ?? Effect.succeed([]),
        }),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(CheckpointService.CheckpointServiceV2)({ captureBaseline: () => Effect.void }),
          layerTurnItemPositionsTest,
          mockEventSink({
            ...(input.captureRunningForkText === undefined
              ? {}
              : { captureRunningForkText: input.captureRunningForkText }),
            write: (payload) => captureEvents(payload.events),
            writeWithEffects: (payload) => captureEvents(payload.events),
            writeIfRunCurrent: (payload) =>
              Effect.gen(function* () {
                const count = yield* Ref.getAndUpdate(failedFinalWrites, (count) => count + 1);
                if (count < (input.failFinalWrites ?? 0)) {
                  return yield* new EventSink.EventSinkWriteError({
                    eventCount: payload.events.length,
                    cause: new Error("database or disk is full"),
                  });
                }
                yield* Ref.update(finalWriteGuards, (current) => [
                  ...current,
                  {
                    activeAttemptId: payload.activeAttemptId,
                    expectedStatus: payload.expectedStatus,
                  },
                ]);
                const effects = payload.effects ?? [];
                yield* Ref.update(submittedEffects, (current) => [...current, ...effects]);
                if (
                  input.declineFinalWrite === true ||
                  input.rejectTerminalWrite === true ||
                  (input.beforeTerminalWrite !== undefined &&
                    !(yield* input.beforeTerminalWrite(payload)))
                ) {
                  return { committed: false, storedEvents: [] };
                }
                const storedEvents = yield* captureEvents(payload.events);
                yield* Ref.update(committedEffects, (current) => [...current, ...effects]);
                return { committed: true, storedEvents };
              }),
            // Committed only against the row that was read, as the real conditional writes are.
            writeIfSubagentUnchanged: (payload) =>
              stored.subagents.get(payload.expected.id) === payload.expected
                ? captureEvents(payload.events).pipe(
                    Effect.as({ committed: true, storedEvents: [] }),
                  )
                : Effect.succeed({ committed: false, storedEvents: [] }),
            writeIfTurnItemUnchanged: (payload) =>
              stored.turnItems.get(payload.expected.id) === payload.expected
                ? captureEvents(payload.events).pipe(
                    Effect.as({ committed: true, storedEvents: [] }),
                  )
                : Effect.succeed({ committed: false, storedEvents: [] }),
          }),
          IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom)),
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ...(input.normalize === undefined ? {} : { normalize: input.normalize }),
            ingestNormalized: (request) =>
              store(request.event).pipe(
                Effect.andThen(
                  (input.ingestNormalized?.(ids) ?? input.ingestNormalizedForEvent)?.(request) ??
                    Effect.succeed([]),
                ),
              ),
          }),
          ServerSettings.layerTest(
            input.responseStreamingMode === undefined
              ? undefined
              : { responseStreamingMode: input.responseStreamingMode },
          ),
          Layer.succeed(RunFinalizationService.RunFinalizationObserver, {
            refresh: () => Effect.void,
            refreshRepositories: () => Effect.void,
            refreshAfterTurn: () =>
              Ref.update(observed, (current) => [...current, "pull-requests-refreshed"]).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    input.observeLifecycle?.("refresh");
                  }),
                ),
                Effect.andThen(input.refreshAfterTurn ?? Effect.void),
              ),
          }),
        ),
      ),
      Layer.provideMerge(PreviewAgentActivity.layer),
    );

    const previewActivityEnded = yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      const initialProviderTurnId =
        input.initialProviderTurnId === undefined
          ? input.attemptProviderTurnAbsent
            ? null
            : ids.rootProviderTurnId
          : input.initialProviderTurnId;
      const closeSubscription = Effect.sync(() => {
        input.observeLifecycle?.("closed");
      }).pipe(
        Effect.andThen(Deferred.succeed(ingestionDone, undefined)),
        Effect.andThen(input.onSubscriptionClose ?? Effect.void),
      );
      const snapshotSubscription =
        input.snapshotSubscriptionFactory?.(ids, closeSubscription) ?? input.snapshotSubscription;
      yield* runExecution
        .startRootRun({
          commandId: CommandId.make(`command:${input.key}`),
          appThread: rootAppThread(ids.threadId),
          providerSessionId: ProviderSessionId.make(`session:${input.key}`),
          session: {
            driver:
              input.droidTerminalHeld === undefined ? driver : ProviderDriverKind.make("droid"),
            ...(input.droidTerminalHeld === undefined
              ? {}
              : {
                  droidSteerTerminalHeld: input.droidTerminalHeld(
                    ids,
                    yield* ThreadCommandExecutor,
                  ),
                }),
            events: Stream.empty,
            ...(snapshotSubscription === undefined
              ? {}
              : { subscribeTextSnapshotEvents: snapshotSubscription }),
            providerSession: {
              capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
            },
            subscribeEvents: () =>
              Effect.sync(() => {
                input.observeLifecycle?.("subscribed");
                return {
                  events:
                    input.events?.(ids) ??
                    Stream.fromIterable([
                      ...(input.seedOpenSubagent
                        ? [
                            {
                              type: "subagent.updated",
                              driver,
                              subagent: runningSubagent,
                            } as const,
                            {
                              type: "node.updated",
                              driver,
                              node: makeRunOwnedSubagentNodeFixture({ ids, status: "running" }),
                            } as const,
                            {
                              type: "turn_item.updated",
                              driver,
                              turnItem: makeRunOwnedSubagentTurnItemFixture({
                                ids,
                                providerInstanceId,
                                childThreadId: ids.childThreadId,
                                driver,
                                status: "running",
                              }),
                            } as const,
                          ]
                        : []),
                      rootTerminalEvent(ids, "interrupted"),
                    ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>),
                  close: closeSubscription,
                };
              }),
            hasPendingBackgroundWorkForThread: input.hasPendingBackgroundWorkForThread,
            startTurn: input.startTurn ?? (() => Effect.void),
            interruptTurn: input.interruptTurn ?? (() => Effect.void),
          } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
          run: {
            id: ids.runId,
            threadId: ids.threadId,
            ordinal: 1,
            providerInstanceId,
          } as OrchestrationV2Run,
          rootNode: {
            id: ids.rootNodeId,
            providerTurnId: initialProviderTurnId,
          } as OrchestrationV2ExecutionNode,
          checkpointScope: {
            id: CheckpointScopeId.make(`checkpoint-scope:${input.key}`),
          } as OrchestrationV2CheckpointScope,
          providerThread: {
            id: ids.providerThreadId,
            driver,
            ...input.providerThreadOverrides,
          } as OrchestrationV2ProviderThread,
          attempt: {
            id: ids.attemptId,
            providerTurnId: initialProviderTurnId,
          } as OrchestrationV2RunAttempt,
          attemptId: ids.attemptId,
          providerTurnOrdinal: 1,
          shouldFinalizeRun: input.shouldFinalizeRun,
          loadUnsettledWork,
          ...(input.loadRunInterruptReason === undefined
            ? {}
            : { loadRunInterruptReason: input.loadRunInterruptReason }),
          ...(input.shouldStartProviderTurn === undefined
            ? {}
            : { shouldStartProviderTurn: input.shouldStartProviderTurn }),
          ...(input.hasUnpairedRunInterruptRequest === undefined
            ? {}
            : {
                hasUnpairedRunInterruptRequest: input.hasUnpairedRunInterruptRequest,
              }),
          ...(input.hasWorkspaceMoved === undefined
            ? {}
            : { hasWorkspaceMoved: input.hasWorkspaceMoved }),
          ...(input.loadDroppedInlineHandoffs === undefined
            ? {}
            : { loadDroppedInlineHandoffs: input.loadDroppedInlineHandoffs }),
          message: {
            messageId: MessageId.make(`message:${input.key}`),
            text: input.messageText ?? "interrupt projection",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: process.cwd(),
            approvalPolicy: "never",
            sandboxPolicy: {
              type: "readOnly",
              access: { type: "fullAccess" },
              networkAccess: false,
            },
          },
        })
        .pipe(
          Effect.catch((error) => input.onStartError?.(error) ?? Effect.fail(error)),
          Effect.catchCause((cause) =>
            input.onStartFailure === undefined
              ? Effect.failCause(cause)
              : Effect.sync(() => input.onStartFailure!(cause)),
          ),
        );
      yield* input.afterStart?.(ingestionDone) ?? Effect.void;
      if (input.awaitSubscriptionClose !== false) yield* Deferred.await(ingestionDone);
      const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
      return !(yield* activity.active(ids.threadId));
    }).pipe(Effect.provide(testLayer.pipe(Layer.provideMerge(threadCommandExecutorLayer))));

    return {
      previewActivityEnded,
      submittedEffects: yield* Ref.get(submittedEffects),
      committedEffects: yield* Ref.get(committedEffects),
      written: yield* Ref.get(writtenItems),
      observed: yield* Ref.get(observed),
      events: yield* Ref.get(writtenEvents),
      finalEvents: yield* Ref.get(writtenEvents),
      guards: yield* Ref.get(finalWriteGuards),
      ids,
    };
  });
}

interface BackgroundScenarioIds {
  readonly threadId: ThreadId;
  readonly childThreadId: ThreadId;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly providerThreadId: ProviderThreadId;
  readonly rootProviderTurnId: ProviderTurnId;
  readonly rootNodeId: NodeId;
  readonly itemId: TurnItemId;
  readonly childItemId: TurnItemId;
  readonly subagentNodeId: NodeId;
}

function backgroundScenarioIds(key: string): BackgroundScenarioIds {
  return {
    threadId: ThreadId.make(`thread:${key}`),
    childThreadId: ThreadId.make(`thread:${key}:child`),
    runId: RunId.make(`run:${key}`),
    attemptId: RunAttemptId.make(`attempt:${key}`),
    providerThreadId: ProviderThreadId.make(`provider-thread:${key}`),
    rootProviderTurnId: ProviderTurnId.make(`provider-turn:${key}`),
    rootNodeId: NodeId.make(`node:${key}`),
    itemId: TurnItemId.make(`turn-item:${key}`),
    childItemId: TurnItemId.make(`turn-item:${key}:child`),
    subagentNodeId: NodeId.make(`node:${key}:subagent`),
  };
}

function makeRunOwnedSubagentFixture(input: {
  readonly ids: BackgroundScenarioIds;
  readonly providerInstanceId: ProviderInstanceId;
  readonly childThreadId: ThreadId;
  readonly driver: typeof driver;
  readonly status: "running" | "interrupted";
}): OrchestrationV2Subagent {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  return {
    id: input.ids.subagentNodeId,
    threadId: input.ids.threadId,
    runId: input.ids.runId,
    parentNodeId: input.ids.rootNodeId,
    origin: "provider_native",
    createdBy: "agent",
    driver: input.driver,
    providerInstanceId: input.providerInstanceId,
    providerThreadId: null,
    childThreadId: input.childThreadId,
    nativeTaskRef: {
      driver: input.driver,
      nativeId: `task:${input.ids.subagentNodeId}`,
      strength: "strong",
    },
    prompt: "hold",
    title: "Live-test subagent hold",
    model: null,
    status: input.status,
    result: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  };
}

function makeRunOwnedSubagentTurnItemFixture(input: {
  readonly ids: BackgroundScenarioIds;
  readonly providerInstanceId: ProviderInstanceId;
  readonly childThreadId: ThreadId;
  readonly driver: typeof driver;
  readonly status: "running" | "interrupted";
}): Extract<OrchestrationV2TurnItem, { type: "subagent" }> {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  return {
    id: input.ids.itemId,
    threadId: input.ids.threadId,
    runId: input.ids.runId,
    nodeId: input.ids.subagentNodeId,
    providerThreadId: input.ids.providerThreadId,
    providerTurnId: input.ids.rootProviderTurnId,
    nativeItemRef: {
      driver: input.driver,
      nativeId: `task:${input.ids.subagentNodeId}`,
      strength: "strong",
    },
    parentItemId: null,
    ordinal: 3,
    status: input.status,
    title: "Live-test subagent hold",
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "subagent",
    subagentId: input.ids.subagentNodeId,
    origin: "provider_native",
    driver: input.driver,
    providerInstanceId: input.providerInstanceId,
    childThreadId: input.childThreadId,
    prompt: "hold",
    result: null,
  };
}

function makeLinkedChildTurnItemFixture(input: {
  readonly ids: BackgroundScenarioIds;
  readonly driver: typeof driver;
  readonly type: "assistant_message" | "command_execution" | "reasoning";
}): OrchestrationV2TurnItem {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  const base = {
    id: input.ids.childItemId,
    threadId: input.ids.childThreadId,
    runId: null,
    nodeId: NodeId.make(`${input.ids.subagentNodeId}:child-root`),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running" as const,
    title: "Working",
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  };
  if (input.type === "assistant_message") {
    return {
      ...base,
      type: "assistant_message",
      messageId: MessageId.make(`${input.ids.childItemId}:message`),
      text: "partial response",
      streaming: true,
    };
  }
  if (input.type === "reasoning") {
    return {
      ...base,
      type: "reasoning",
      text: "partial progress",
      streaming: true,
    };
  }
  return {
    ...base,
    type: "command_execution",
    input: "sleep 300",
  };
}

function makeRunOwnedSubagentNodeFixture(input: {
  readonly ids: BackgroundScenarioIds;
  readonly status: "running" | "interrupted";
}): OrchestrationV2ExecutionNode {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  return {
    id: input.ids.subagentNodeId,
    threadId: input.ids.threadId,
    runId: input.ids.runId,
    parentNodeId: input.ids.rootNodeId,
    rootNodeId: input.ids.rootNodeId,
    kind: "subagent",
    status: input.status,
    countsForRun: false,
    providerThreadId: input.ids.providerThreadId,
    providerTurnId: input.ids.rootProviderTurnId,
    nativeItemRef: {
      driver,
      nativeId: `task:${input.ids.subagentNodeId}`,
      strength: "strong",
    },
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: now,
    completedAt: null,
  };
}

function rootTerminalEvent(
  ids: BackgroundScenarioIds,
  status: "completed" | "interrupted" | "cancelled" | "failed",
): ProviderAdapter.ProviderAdapterEvent {
  const common = {
    type: "turn.terminal" as const,
    driver,
    providerThreadId: ids.providerThreadId,
    providerTurnId: ids.rootProviderTurnId,
    runOrdinal: 1,
    threadDisposition: "reusable" as const,
  };
  return status === "failed"
    ? {
        ...common,
        status,
        failureItemOrdinal: 101,
        failure: {
          class: "provider_error",
          message: "Provider failed",
          code: null,
          retryable: null,
        },
      }
    : { ...common, status, failure: null };
}

const heldChildText = "partial response";

function childAssistantSnapshot(ids: BackgroundScenarioIds): ProviderAdapter.ProviderAdapterEvent {
  return {
    type: "turn_item.updated",
    driver,
    turnItem: {
      ...makeLinkedChildTurnItemFixture({ ids, driver, type: "assistant_message" }),
      text: heldChildText,
    },
  } as ProviderAdapter.ProviderAdapterEvent;
}
