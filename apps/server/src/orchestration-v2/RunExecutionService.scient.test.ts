import * as AllocatorCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ProjectionStore from "./ProjectionStore.ts";

import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  ContextHandoffId,
  EventId,
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2CheckpointScope,
  OrchestrationV2ContextHandoff,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerSettingsError } from "@t3tools/contracts/settings";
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
import * as SqlError from "effect/sql/SqlError";
import * as TestClock from "effect/testing/TestClock";

import { toPersistenceSqlError } from "../persistence/Errors.ts";
import { ProviderTurnAnalytics } from "../telemetry/ProviderUsageAnalytics.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointService from "./CheckpointService.ts";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import { deliverContextHandoffs } from "./ContextHandoffDelivery.ts";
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
      const mismatched = {
        ...frame,
        driver: mismatch === "wrong-driver" ? ProviderDriverKind.make("claudeAgent") : driver,
        providerTurn: {
          ...receipt,
          nodeId: mismatch === "wrong-node" ? NodeId.make("node:other") : ids.rootNodeId,
          status: "completed" as const,
          completedAt: now,
          promptDropped: true as const,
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
          Effect.succeed(
            request.event === frame
              ? [stored]
              : request.event === mismatched
                ? [
                    {
                      ...stored,
                      event: {
                        ...stored.event,
                        type: "provider-turn.updated",
                        driver: mismatched.driver,
                        nodeId: mismatched.providerTurn.nodeId,
                        payload: mismatched.providerTurn,
                      },
                    },
                  ]
                : [],
          ),
      });
      const updates = result.events.filter((event) => event.type === "provider-turn.updated");
      assert.lengthOf(updates, 1);
      assert.equal(updates[0]!.payload.status, "failed");
      assert.equal(updates[0]!.payload.nodeId, ids.rootNodeId);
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

// Shared shapes for the cases below. `linkedSubagentEvent` names the child's own thread.
const childThreadCreatedEvent = (ids: BackgroundScenarioIds) =>
  ({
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
  }) as ProviderAdapter.ProviderAdapterEvent;

const linkedSubagentEvent = (
  ids: BackgroundScenarioIds,
  status: "running" | "completed",
  overrides: Partial<OrchestrationV2Subagent> = {},
): ProviderAdapter.ProviderAdapterEvent => ({
  type: "subagent.updated",
  driver,
  subagent: {
    ...makeRunOwnedSubagentFixture({
      ids,
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: ids.childThreadId,
      driver,
      status: "running",
    }),
    status,
    ...overrides,
  },
});

const childTurnEvent = (ids: BackgroundScenarioIds, status: "running" | "completed") =>
  ({
    type: "provider_turn.updated",
    driver,
    threadId: ids.childThreadId,
    providerTurn: {
      id: ProviderTurnId.make(`${ids.rootProviderTurnId}:child`),
      providerThreadId: ProviderThreadId.make(`${ids.providerThreadId}:child`),
      runAttemptId: null,
      status,
    },
  }) as ProviderAdapter.ProviderAdapterEvent;

const threadSnapshotEvent = (
  ids: BackgroundScenarioIds,
  owner: "root" | "child",
  pendingBackgroundWork: boolean,
) =>
  ({
    type: "provider_thread.updated",
    driver,
    providerThread:
      owner === "root"
        ? { id: ids.providerThreadId, appThreadId: ids.threadId }
        : { id: `${ids.providerThreadId}:child`, appThreadId: ids.childThreadId },
    pendingBackgroundWork,
  }) as ProviderAdapter.ProviderAdapterEvent;

const childMessageEvent = (ids: BackgroundScenarioIds, text: string) =>
  ({
    type: "message.updated",
    driver,
    message: { threadId: ids.childThreadId, runId: null, text },
  }) as ProviderAdapter.ProviderAdapterEvent;

const commandEvent = (
  ids: BackgroundScenarioIds,
  status: "running" | "completed",
  overrides: Partial<OrchestrationV2TurnItem> = {},
) =>
  ({
    type: "turn_item.updated",
    driver,
    turnItem: {
      id: ids.itemId,
      threadId: ids.threadId,
      runId: ids.runId,
      nodeId: null,
      providerTurnId: ids.rootProviderTurnId,
      ordinal: 1,
      type: "command_execution",
      status,
      ...overrides,
    },
  }) as ProviderAdapter.ProviderAdapterEvent;

const backgroundWorkEvent = (
  providerTurnId: ProviderTurnId,
  pending: boolean,
): ProviderAdapter.ProviderAdapterEvent => ({
  type: "background_work.updated",
  driver,
  providerTurnId,
  pending,
});

const settingsReadFailure = Effect.fail(
  new ServerSettingsError({
    settingsPath: "<test>",
    operation: "read-file",
    cause: new Error("settings read failed"),
  }),
);

type StartScenario = Partial<Parameters<typeof captureRootRunTermination>[0]>;

const settlesDuringContextRead = (): StartScenario => {
  let current = true;
  return {
    shouldStartProviderTurn: () => Effect.sync(() => current),
    appContext: Effect.sync(() => {
      current = false;
      return [];
    }),
  };
};

it.effect.each<{
  readonly name: string;
  readonly options: StartScenario;
  readonly observed: ReadonlyArray<string>;
  readonly interrupted?: boolean;
  readonly finalWrites: number;
}>([
  {
    name: "a failed settings read fails the run",
    options: { getSettings: settingsReadFailure },
    observed: ["run:failed", "pull-requests-refreshed"],
    finalWrites: 1,
  },
  {
    name: "a failed settings read leaves a replaced attempt alone",
    options: { getSettings: settingsReadFailure, rejectTerminalWrite: true },
    observed: [],
    finalWrites: 1,
  },
  {
    name: "an interrupted settings read writes nothing",
    options: { getSettings: Effect.interrupt },
    observed: [],
    interrupted: true,
    finalWrites: 0,
  },
  {
    name: "a start its run no longer allows writes nothing",
    options: { shouldStartProviderTurn: () => Effect.succeed(false) },
    observed: [],
    finalWrites: 0,
  },
  {
    name: "a run that settled while its app context was read writes nothing",
    options: settlesDuringContextRead(),
    observed: [],
    finalWrites: 0,
  },
])("before the provider turn starts, $name", ({ options, observed, interrupted, finalWrites }) =>
  Effect.gen(function* () {
    let starts = 0;
    const causes: Array<Cause.Cause<unknown>> = [];
    const result = yield* captureRootRunTermination({
      key: "before-provider-start",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () => Stream.never,
      awaitSubscriptionClose: false,
      onStartFailure: (cause) => void causes.push(cause),
      startTurn: () => Effect.sync(() => void starts++),
      ...options,
    });
    assert.equal(starts, 0);
    assert.deepEqual(causes.map(Cause.hasInterruptsOnly), interrupted ? [true] : []);
    assert.deepEqual(result.observed, observed);
    assert.deepEqual(
      result.guards,
      Array.from({ length: finalWrites }, () => ({
        activeAttemptId: result.ids.attemptId,
        expectedStatus: "running" as const,
      })),
    );
    const failed = observed.length > 0;
    assert.deepEqual(
      result.events.flatMap((event) =>
        event.type === "run.updated" ||
        event.type === "run-attempt.updated" ||
        event.type === "node.updated"
          ? [event.payload.status]
          : [],
      ),
      failed ? ["failed", "failed", "failed"] : [],
    );
    assert.deepEqual(
      result.written.map((item) => (item.type === "error" ? item.failure.message : item.type)),
      failed ? ["Run preparation failed."] : [],
    );
  }),
);

it.effect.each(["while recording the handoff", "before the agent took it"] as const)(
  "a start interrupted %s leaves its history pending and the run untouched",
  (moment) =>
    Effect.gen(function* () {
      const recorded: Array<OrchestrationV2ContextHandoff> = [];
      const causes: Array<Cause.Cause<unknown>> = [];
      let prompted = false;
      const at = DateTime.makeUnsafe("2026-10-04T00:00:00Z");
      const result = yield* captureRootRunTermination({
        key: "handoff-interruption",
        shouldFinalizeRun: () => Effect.succeed(true),
        events: () => Stream.never,
        onStartFailure: (cause) => void causes.push(cause),
        startTurn: (turn) =>
          deliverContextHandoffs({
            handoffs: [
              {
                id: ContextHandoffId.make("handoff:interrupted-native-start"),
                threadId: turn.threadId,
                targetRunId: turn.runId,
                fromProviderThreadIds: [],
                toProviderThreadId: turn.providerThread.id,
                coveredRunOrdinals: { from: 1, to: 1 },
                strategy: "full_thread_summary",
                status: "ready",
                summaryMessageId: null,
                summaryText: "Preserve inherited scientific context.",
                createdByProviderInstanceId: null,
                createdAt: at,
                updatedAt: at,
              },
            ],
            providerThread: {
              ...turn.providerThread,
              nativeThreadRef: { driver, strength: "strong", nativeId: "native:interrupted" },
            },
            budget: 16_000,
            alreadyDeliveredItemIds: new Set(),
            persist: (handoff) =>
              Effect.suspend(() => {
                recorded.push(handoff);
                return moment === "while recording the handoff" ? Effect.interrupt : Effect.void;
              }),
            inject: () => Effect.interrupt,
          }).pipe(
            Effect.andThen(
              Effect.sync(() => {
                prompted = true;
              }),
            ),
            Effect.orDie,
          ),
      });
      assert.isFalse(prompted);
      assert.deepEqual(
        recorded.map(({ delivery }) => [delivery?.status, delivery?.nativeThreadId]),
        [["pending", "native:interrupted"]],
      );
      assert.deepEqual(causes.map(Cause.hasInterruptsOnly), [true]);
      assert.deepEqual(result.guards, []);
      assert.deepEqual(result.events, []);
    }),
);

it.effect("starts without a baseline it could not capture, and with the thread's app context", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<ProviderAdapter.ProviderAdapterTurnInput>();
    const result = yield* captureRootRunTermination({
      key: "baseline-failure",
      shouldFinalizeRun: () => Effect.succeed(true),
      captureBaseline: Effect.fail(
        new CheckpointService.CheckpointBaselineCaptureError({
          scopeId: CheckpointScopeId.make("checkpoint-scope:baseline-failure"),
          ordinalWithinScope: 0,
          cause: new Error("VCS process timed out"),
        }),
      ),
      appContext: Effect.succeed([
        {
          itemId: TurnItemId.make("turn-item:provider:codex:native-item:call-1"),
          server: "my tools>",
          tool: "list",
          text: "2 overdue",
          updatedAt: "2026-11-23T14:02:17.000Z",
        },
      ]),
      startTurn: (turn) => Deferred.succeed(started, turn),
      events: (ids) =>
        Stream.fromEffect(
          Deferred.await(started).pipe(Effect.as(rootTerminalEvent(ids, "completed"))),
        ),
    });
    assert.deepEqual((yield* Deferred.await(started)).appContext, [
      {
        key: "mcp_app_turn-item_provider_codex_native-item_call-1",
        text: "2 overdue",
        updatedAt: "2026-11-23T14:02:17.000Z",
      },
    ]);
    assert.deepEqual(result.observed, ["run:completed", "pull-requests-refreshed"]);
    assert.deepEqual(result.written, []);
  }),
);

it.effect("fails a running attempt when the Stop watcher cannot read ownership", () =>
  Effect.gen(function* () {
    let preparations = 0;
    let started = false;
    const { observed, ids } = yield* captureRootRunTermination({
      key: "context-watch-failure",
      initialProviderTurnId: null,
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () => Stream.never,
      startTurn: () =>
        Effect.suspend(() => {
          started = true;
          return Effect.die("must not start");
        }),
      start: {
        // The first preparation is the baseline; the second reads the app context.
        prepareBeforeProviderTurn: (read) =>
          ++preparations === 1
            ? read
            : Effect.fail(
                new ProjectionStore.ProjectionStoreReadError({
                  threadId: ThreadId.make("thread:context-watch-failure"),
                  cause: "read failed",
                }),
              ),
      },
    });
    assert.equal(preparations, 2);
    assert.equal(ids.threadId, "thread:context-watch-failure");
    assert.isFalse(started);
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
  }),
);

it.effect("keeps a stopped follow-up subscribed until the retained background turn ends", () =>
  Effect.gen(function* () {
    const key = "context-stop-retained";
    const ids = backgroundScenarioIds(key);
    const terminal = yield* Deferred.make<void>();
    let eligible = true;
    const { observed } = yield* captureRootRunTermination({
      key,
      initialProviderTurnId: null,
      shouldFinalizeRun: () => Effect.succeed(true),
      shouldStartProviderTurn: () => Effect.succeed(eligible),
      startTurn: () => Effect.die("must not start"),
      appContext: Effect.sync(() => {
        eligible = false;
        return [];
      }),
      providerThreadOverrides: { pendingBackgroundTasks: [{ taskId: "build", kind: "command" }] },
      start: {
        cancelBeforeProviderTurn: () =>
          Effect.succeed({
            threadId: ids.threadId,
            runId: ids.runId,
            runOrdinal: 1,
            rootNodeId: ids.rootNodeId,
            activeAttemptId: ids.attemptId,
            checkpointScopeId: CheckpointScopeId.make(`checkpoint-scope:${key}`),
            interruptRequestId: ids.itemId,
            interruptResultId: ids.childItemId,
            providerThread: {
              id: ids.providerThreadId,
              driver,
              providerInstanceId: ProviderInstanceId.make("codex"),
              providerSessionId: ProviderSessionId.make(`session:${key}`),
              nativeThreadRef: null,
            },
            retainedTurn: {
              id: ids.rootProviderTurnId,
              runId: RunId.make("previous"),
              runOrdinal: 0,
              attemptId: RunAttemptId.make("previous"),
            },
          }),
      },
      events: () =>
        Stream.fromEffect(
          Deferred.await(terminal).pipe(Effect.as(rootTerminalEvent(ids, "interrupted"))),
        ),
      afterStart: (closed) =>
        Effect.gen(function* () {
          assert.isFalse(yield* Deferred.isDone(closed));
          yield* Deferred.succeed(terminal, undefined);
        }),
    });
    assert.isFalse(eligible);
    assert.deepEqual(observed, ["run:interrupted", "pull-requests-refreshed"]);
  }),
);

const settledPriorRunId = RunId.make("run:settled-prior");

it.effect.each<{
  readonly name: string;
  readonly events: (
    ids: BackgroundScenarioIds,
  ) => ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>;
  readonly options?: (ids: BackgroundScenarioIds) => StartScenario;
  readonly stored: ReadonlyArray<string>;
}>([
  {
    name: "drains a child's queued continuation after the root loses its provider thread",
    events: (ids) => [
      childThreadCreatedEvent(ids),
      threadSnapshotEvent(ids, "child", true),
      linkedSubagentEvent(ids, "running"),
      rootTerminalEvent(ids, "completed"),
      // Stores nothing, as after a newer run claims the provider thread.
      threadSnapshotEvent(ids, "root", false),
      linkedSubagentEvent(ids, "completed"),
      childTurnEvent(ids, "running"),
      childMessageEvent(ids, "GRANDCHILD_OK"),
      childTurnEvent(ids, "completed"),
      threadSnapshotEvent(ids, "child", false),
      childMessageEvent(ids, "after the drain"),
    ],
    stored: [
      "subagent:running",
      "run:completed",
      "subagent:completed",
      "turn:running",
      "message:GRANDCHILD_OK",
      "turn:completed",
    ],
  },
  {
    name: "waits for a child's own turn after its subagent row completes",
    events: (ids) => [
      childThreadCreatedEvent(ids),
      threadSnapshotEvent(ids, "child", false),
      linkedSubagentEvent(ids, "running"),
      childTurnEvent(ids, "running"),
      rootTerminalEvent(ids, "completed"),
      linkedSubagentEvent(ids, "completed"),
      childMessageEvent(ids, "last words"),
      childTurnEvent(ids, "completed"),
    ],
    stored: [
      "subagent:running",
      "turn:running",
      "run:completed",
      "subagent:completed",
      "message:last words",
      "turn:completed",
    ],
  },
  {
    name: "waits for queued background work, but not for a transferred child's",
    events: (ids) => {
      const providerThreadId = ProviderThreadId.make(`${ids.providerThreadId}:child`);
      return [
        childThreadCreatedEvent(ids),
        linkedSubagentEvent(ids, "running", { providerThreadId }),
        childTurnEvent(ids, "completed"),
        backgroundWorkEvent(ProviderTurnId.make(`${ids.rootProviderTurnId}:child`), true),
        backgroundWorkEvent(ids.rootProviderTurnId, true),
        rootTerminalEvent(ids, "completed"),
        linkedSubagentEvent(ids, "running", {
          providerThreadId,
          runId: RunId.make("run:replacement"),
        }),
        commandEvent(ids, "completed"),
        backgroundWorkEvent(ids.rootProviderTurnId, false),
      ];
    },
    stored: ["subagent:running", "turn:completed", "run:completed", "item:completed"],
  },
  {
    name: "waits for a child's background command",
    events: (ids) => {
      const child = {
        id: ids.childItemId,
        threadId: ids.childThreadId,
        runId: null,
        providerTurnId: null,
      };
      return [
        childThreadCreatedEvent(ids),
        linkedSubagentEvent(ids, "running"),
        commandEvent(ids, "running", child),
        rootTerminalEvent(ids, "completed"),
        linkedSubagentEvent(ids, "completed"),
        commandEvent(ids, "completed", child),
      ];
    },
    stored: [
      "subagent:running",
      "item:running",
      "run:completed",
      "subagent:completed",
      "item:completed",
    ],
  },
  {
    name: "waits for a background command an earlier settled run left running",
    events: (ids) => [
      rootTerminalEvent(ids, "completed"),
      commandEvent(ids, "completed", { runId: settledPriorRunId }),
    ],
    options: (ids) => ({
      start: {
        loadInheritedBackgroundTurnItems: () =>
          Effect.succeed([{ id: ids.itemId, runId: settledPriorRunId, nodeId: null }]),
      },
    }),
    stored: ["run:completed", "item:completed"],
  },
  {
    name: "ends with an interrupted root, whatever still runs in the background",
    events: (ids) => [
      commandEvent(ids, "running"),
      rootTerminalEvent(ids, "interrupted"),
      commandEvent(ids, "completed"),
    ],
    options: () => ({ hasPendingBackgroundWorkForThread: () => Effect.succeed(true) }),
    stored: ["item:running", "run:interrupted"],
  },
])("ingestion $name", ({ name, events, options, stored }) =>
  Effect.gen(function* () {
    const observed: Array<string> = [];
    const drained = yield* Deferred.make<void>();
    const released = yield* Effect.raceFirst(
      captureRootRunTermination({
        key: name,
        shouldFinalizeRun: () => Effect.succeed(true),
        events: (ids) =>
          Stream.fromIterable(events(ids)).pipe(
            Stream.concat(
              Stream.fromEffect(Deferred.succeed(drained, undefined)).pipe(Stream.drain),
            ),
            Stream.concat(Stream.never),
          ),
        ingestNormalizedForEvent: ({ event }) =>
          Effect.sync(() => {
            if (event.type === "subagent.updated")
              observed.push(`subagent:${event.subagent.status}`);
            if (event.type === "provider_turn.updated")
              observed.push(`turn:${event.providerTurn.status}`);
            if (event.type === "turn_item.updated") observed.push(`item:${event.turnItem.status}`);
            if (event.type === "message.updated") observed.push(`message:${event.message.text}`);
            return [];
          }),
        observeLifecycle: (phase) => {
          if (phase.startsWith("run:")) observed.push(phase);
        },
        ...options?.(backgroundScenarioIds(name)),
      }).pipe(Effect.as(true)),
      Deferred.await(drained).pipe(Effect.as(false)),
    );
    assert.deepEqual(observed, stored);
    assert.isTrue(released, "a run with nothing left to wait for must release its subscription");
  }),
);

it.effect("an interrupted root ends only the children linked to it, before its run settles", () =>
  Effect.gen(function* () {
    const key = "subagent-interrupt-cascade";
    const ids = backgroundScenarioIds(key);
    const memberThreadId = ThreadId.make(`${ids.childThreadId}:member`);
    const relatedThreadId = ThreadId.make(`${ids.threadId}:related`);
    const foreignRunId = RunId.make("run:foreign");
    const item = makeRunOwnedSubagentTurnItemFixture({
      ids,
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: ids.childThreadId,
      driver,
      status: "running",
    });
    const memberEvent = (name: string, overrides: Partial<OrchestrationV2Subagent>) =>
      linkedSubagentEvent(ids, "running", {
        id: NodeId.make(name),
        threadId: ids.childThreadId,
        ...overrides,
      });
    const rootNodeEvent = (name: string, threadId: ThreadId, runId: RunId | null) =>
      ({
        type: "node.updated",
        driver,
        node: {
          ...makeRunOwnedSubagentNodeFixture({ ids, status: "running" }),
          id: NodeId.make(name),
          kind: "root_turn",
          threadId,
          runId,
        },
      }) as ProviderAdapter.ProviderAdapterEvent;
    const childCommand = (name: string, threadId: ThreadId, runId: RunId | null) =>
      commandEvent(ids, "running", { id: TurnItemId.make(name), threadId, runId });
    const late: Array<string> = [];
    let settled = false;
    const { events } = yield* captureRootRunTermination({
      key,
      shouldFinalizeRun: () => Effect.succeed(true),
      start: { relatedThreadIds: [relatedThreadId, memberThreadId] },
      events: () =>
        Stream.fromIterable([
          childThreadCreatedEvent(ids),
          linkedSubagentEvent(ids, "running"),
          {
            type: "node.updated",
            driver,
            node: makeRunOwnedSubagentNodeFixture({ ids, status: "running" }),
          },
          { type: "turn_item.updated", driver, turnItem: item },
          rootNodeEvent("child-root", ids.childThreadId, null),
          childCommand("child-command", ids.childThreadId, null),
          // Held back by paragraph streaming, so the cascade must not create its row.
          childAssistantSnapshot(ids),
          memberEvent("member", { runId: null, childThreadId: memberThreadId }),
          rootNodeEvent("member-root", memberThreadId, null),
          memberEvent("foreign-member", { runId: foreignRunId, childThreadId: relatedThreadId }),
          rootNodeEvent("foreign-root", ids.childThreadId, foreignRunId),
          childCommand("foreign-command", ids.childThreadId, foreignRunId),
          rootNodeEvent("unlinked-root", relatedThreadId, ids.runId),
          childCommand("unlinked-command", relatedThreadId, null),
          rootTerminalEvent(ids, "interrupted"),
          linkedSubagentEvent(ids, "completed", { result: "too late" }),
          commandEvent(ids, "completed", {
            id: TurnItemId.make("child-command"),
            threadId: ids.childThreadId,
            runId: null,
          }),
        ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>),
      ingestNormalizedForEvent: ({ event }) =>
        Effect.sync(() => {
          if (settled) late.push(event.type);
          return [];
        }),
      observeLifecycle: (phase) => {
        if (phase === "run:interrupted") settled = true;
      },
    });
    const written = events.flatMap((event) =>
      event.type === "subagent.updated" ||
      event.type === "node.updated" ||
      event.type === "run.updated" ||
      (event.type === "turn-item.updated" && event.payload.type !== "run_interrupt_result")
        ? [`${event.type}:${event.payload.id}:${event.payload.status}`]
        : [],
    );
    const runIndex = written.indexOf(`run.updated:${ids.runId}:interrupted`);
    assert.sameMembers(written.slice(0, runIndex), [
      `subagent.updated:${ids.subagentNodeId}:interrupted`,
      `turn-item.updated:${item.id}:interrupted`,
      `node.updated:${ids.subagentNodeId}:interrupted`,
      "node.updated:child-root:interrupted",
      "turn-item.updated:child-command:interrupted",
      "subagent.updated:member:interrupted",
      "node.updated:member-root:interrupted",
    ]);
    assert.deepEqual(written.slice(runIndex + 1), [`node.updated:${ids.rootNodeId}:interrupted`]);
    assert.deepEqual(late, [], "a late completion must not reopen what the interrupt ended");
    const child = events.find((event) => event.type === "subagent.updated");
    assert.isNull(child?.payload.result);
    assert.isNotNull(child?.payload.completedAt);
  }),
);

it.effect.each<{
  readonly name: string;
  readonly options: Omit<Parameters<typeof captureRootRunTermination>[0], "key">;
  readonly answers: ReadonlyArray<string>;
  readonly observed: ReadonlyArray<string>;
}>([
  {
    name: "a replaced attempt writes nothing",
    options: { shouldFinalizeRun: () => Effect.succeed(false), seedOpenSubagent: true },
    answers: [],
    observed: [],
  },
  {
    name: "a replaced attempt still answers the Stop recorded for it",
    options: {
      shouldFinalizeRun: () => Effect.succeed(false),
      hasUnpairedRunInterruptRequest: () => Effect.succeed(true),
      loadRunInterruptReason: () => Effect.succeed("Stopped by the user"),
    },
    answers: ["Stopped by the user"],
    observed: ["pull-requests-refreshed"],
  },
  {
    name: "the Stop's reason beats the provider's own",
    options: {
      shouldFinalizeRun: () => Effect.succeed(true),
      loadRunInterruptReason: () => Effect.succeed("Stopped by the user"),
      events: (ids) =>
        Stream.make({
          ...rootTerminalEvent(ids, "interrupted"),
          reason: "preCompact hook (project): Save a checkpoint.",
        } as ProviderAdapter.ProviderAdapterEvent),
    },
    answers: ["Stopped by the user"],
    observed: ["run:interrupted", "pull-requests-refreshed"],
  },
])("when a turn ends interrupted, $name", ({ options, answers, observed }) =>
  Effect.gen(function* () {
    const result = yield* captureRootRunTermination({ key: "interrupted-end", ...options });
    assert.deepEqual(
      result.written.map((item) =>
        item.type === "run_interrupt_result" ? item.message : item.type,
      ),
      answers,
    );
    for (const item of result.written) assert.include(item.parentItemId ?? "", "interrupt-request");
    assert.deepEqual(result.observed, observed);
  }),
);

it.effect.each([
  "failure",
  "defect",
  "refused interrupt",
  "interrupted interrupt",
  "lost ownership",
] as const)("stops the provider's turn before settling an ingestion failure (%s)", (mode) =>
  Effect.gen(function* () {
    const key = `ingestion:${mode}`;
    const ids = backgroundScenarioIds(key);
    const { frame } = committedRootReceipt(ids, yield* DateTime.now, "running", "accepted");
    const started = yield* Deferred.make<void>();
    const stopped = yield* Deferred.make<void>();
    const interrupts: Array<ProviderAdapter.ProviderAdapterInterruptInput> = [];
    let interruptsAtFinalWrite = 0;
    const error = new ProviderEventIngestor.ProviderEventPublishError({
      providerSessionId: ProviderSessionId.make(`session:${key}`),
      eventCount: 1,
      cause: toPersistenceSqlError("OrchestrationEventStore.appendAgentEvents:insert")(
        new SqlError.SqlError({
          reason: SqlError.classifySqliteError(
            Object.assign(new Error("unable to open database file"), { errcode: 14 }),
          ),
        }),
      ),
    });
    const { written, observed, finalEvents } = yield* captureRootRunTermination({
      key,
      initialProviderTurnId: null,
      shouldFinalizeRun: () => Effect.succeed(true),
      // The provider is still taking the prompt when the first write fails.
      startTurn: () =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(stopped))),
      events: () => Stream.fromEffect(Deferred.await(started).pipe(Effect.as(frame))),
      ingestNormalizedForEvent: () => (mode === "defect" ? Effect.die(error) : Effect.fail(error)),
      interruptTurn: (input) =>
        Effect.suspend(() => {
          interrupts.push(input);
          return Deferred.succeed(stopped, undefined);
        }).pipe(
          Effect.andThen(
            mode === "refused interrupt"
              ? Effect.fail(
                  new ProviderAdapter.ProviderAdapterInterruptError({
                    driver,
                    providerThreadId: input.providerThread.id,
                    providerTurnId: input.providerTurnId,
                    cause: "provider already exited",
                  }),
                )
              : // An ACP session whose scope is already closing interrupts the join.
                mode === "interrupted interrupt"
                ? Effect.interrupt
                : Effect.void,
          ),
        ),
      beforeTerminalWrite: () =>
        Effect.sync(() => {
          interruptsAtFinalWrite = interrupts.length;
          return mode !== "lost ownership";
        }),
    });
    assert.equal(interruptsAtFinalWrite, 1);
    assert.deepEqual(
      interrupts.map(({ providerThread, ...input }) => ({ ...input, thread: providerThread.id })),
      [
        {
          thread: ids.providerThreadId,
          providerTurnId: ids.rootProviderTurnId,
          requestRuntimeRestart: true,
          onlyIfActive: true,
        },
      ],
    );
    if (mode === "lost ownership") {
      assert.deepEqual(finalEvents, []);
      assert.deepEqual(observed, []);
      return;
    }
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
    assert.include(
      written.find((item) => item.type === "error")?.failure.message ?? "",
      "(SQLITE_CANTOPEN)",
    );
    // Stopping an observed turn does not fabricate its failed SQL acceptance receipt.
    assert.isFalse(finalEvents.some((event) => event.type === "provider-turn.updated"));
  }),
);

it.effect(
  "a turn that starts after its run settled is interrupted without closing its session",
  () =>
    Effect.gen(function* () {
      const key = "turn-after-stop";
      const ids = backgroundScenarioIds(key);
      const { frame } = committedRootReceipt(ids, yield* DateTime.now, "running", "accepted");
      const accepted = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<ProviderAdapter.ProviderAdapterInterruptInput>();
      let stopped = false;
      yield* captureRootRunTermination({
        key,
        initialProviderTurnId: null,
        shouldFinalizeRun: () => Effect.sync(() => !stopped),
        shouldStartProviderTurn: () => Effect.sync(() => !stopped),
        // A Stop signal for the run cannot authorize a hard Stop once its attempt is gone.
        hasUnpairedRunInterruptRequest: () => Effect.succeed(true),
        loadRunInterruptReason: () => Effect.succeed("Stopped by the user"),
        // Stop commits while the provider accepts the prompt.
        startTurn: () =>
          Effect.suspend(() => {
            stopped = true;
            return Deferred.succeed(accepted, undefined);
          }),
        events: () =>
          Stream.fromEffect(Deferred.await(accepted).pipe(Effect.as(frame))).pipe(
            Stream.concat(
              Stream.fromEffect(
                Deferred.await(interrupted).pipe(Effect.as(rootTerminalEvent(ids, "interrupted"))),
              ),
            ),
          ),
        interruptTurn: (input) => Deferred.succeed(interrupted, input),
      });
      const { providerThread, ...call } = yield* Deferred.await(interrupted);
      assert.equal(providerThread.id, ids.providerThreadId);
      assert.deepEqual(call, { providerTurnId: ids.rootProviderTurnId });
    }),
);

it.effect("fails the run when its event stream ends without a root terminal", () =>
  Effect.gen(function* () {
    const { observed, events } = yield* captureRootRunTermination({
      key: "stream-end-without-terminal",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () => Stream.empty,
    });
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
    assert.equal(
      events.findLast((event) => event.type === "provider-thread.updated")?.payload.status,
      "idle",
    );
  }),
);

it.effect("leaves the run to restart recovery when shutdown interrupts its event stream", () =>
  Effect.gen(function* () {
    const { events } = yield* captureRootRunTermination({
      key: "stream-end:shutdown",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () => Stream.failCause(Cause.interrupt()),
    });
    assert.deepEqual(events, []);
  }),
);

it.effect.each([
  { name: "a dead runtime fails it", raisedByT3: false, settledByStop: false, ends: true },
  { name: "a session T3 ended leaves it to Stop", raisedByT3: true, settledByStop: false },
  { name: "a Stop that settled it keeps its result", raisedByT3: false, settledByStop: true },
])("a subagent that outlived its root: $name", ({ raisedByT3, settledByStop, ends }) =>
  Effect.gen(function* () {
    const { finalEvents } = yield* captureRootRunTermination({
      key: "stream-error-outlived-subagent",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: (ids) =>
        Stream.make(
          linkedSubagentEvent(ids, "running"),
          {
            type: "turn_item.updated" as const,
            driver,
            turnItem: makeRunOwnedSubagentTurnItemFixture({
              ids,
              providerInstanceId: ProviderInstanceId.make("codex"),
              childThreadId: ids.childThreadId,
              driver,
              status: "running",
            }),
          },
          rootTerminalEvent(ids, "completed"),
        ).pipe(
          Stream.concat(
            Stream.fail(
              new ProviderAdapter.ProviderAdapterEventStreamError({
                driver,
                providerSessionId: ProviderSessionId.make("session:outlived"),
                raisedByT3,
                cause: "provider process exited",
              }),
            ),
          ),
        ),
      ...(settledByStop
        ? {
            settleStored: (work) => ({
              ...work,
              subagents: work.subagents.map((row) => ({ ...row, status: "interrupted" })),
              turnItems: work.turnItems.map((row) => ({ ...row, status: "interrupted" })),
            }),
          }
        : {}),
    });
    assert.deepEqual(
      finalEvents.flatMap((event) =>
        event.type === "run.updated" ||
        event.type === "subagent.updated" ||
        event.type === "turn-item.updated"
          ? [`${event.type}:${event.payload.status}`]
          : [],
      ),
      ends
        ? ["run.updated:completed", "subagent.updated:failed", "turn-item.updated:failed"]
        : ["run.updated:completed"],
    );
  }),
);

it.effect("counts a request from its start, and says when its children outlive it", () =>
  Effect.gen(function* () {
    const reports: Array<string> = [];
    const contexts: Array<readonly [string, unknown, unknown]> = [];
    const { ids } = yield* captureRootRunTermination({
      key: "request-analytics",
      shouldFinalizeRun: () => Effect.succeed(true),
      attemptReason: "initial",
      events: (ids) =>
        Stream.fromIterable([
          childThreadCreatedEvent(ids),
          threadSnapshotEvent(ids, "child", false),
          linkedSubagentEvent(ids, "running"),
          childTurnEvent(ids, "running"),
          rootTerminalEvent(ids, "completed"),
          childTurnEvent(ids, "completed"),
          linkedSubagentEvent(ids, "completed"),
        ]),
      ingestNormalizedForEvent: ({ event, analyticsContext }) =>
        Effect.sync(() => {
          contexts.push([event.type, analyticsContext?.origin, analyticsContext?.segment]);
          return [];
        }),
    }).pipe(
      Effect.provideService(ProviderTurnAnalytics, {
        runStarted: (input) => Effect.sync(() => void reports.push(`started:${input.runId}`)),
        turnCompleted: () => Effect.void,
        runSettled: (input) =>
          Effect.sync(
            () =>
              void reports.push(
                `settled:${input.runId}:${input.status}:children-running=${input.childrenRunning}`,
              ),
          ),
      }),
    );
    assert.deepEqual(reports, [
      `started:${ids.runId}`,
      `settled:${ids.runId}:completed:children-running=true`,
    ]);
    // The run's message started the root; the parent agent started the child's turn.
    assert.deepEqual(contexts[0]?.slice(0, 2), [
      "app_thread.created",
      { createdBy: "user", creationSource: "web", scheduled: false, subagent: false },
    ]);
    assert.deepEqual(
      contexts.find(([type]) => type === "provider_turn.updated"),
      [
        "provider_turn.updated",
        { createdBy: "agent", creationSource: "provider", scheduled: false, subagent: true },
        "native_child",
      ],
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
  readonly captureBaseline?: ReturnType<
    CheckpointService.CheckpointServiceV2["Service"]["captureBaseline"]
  >;
  readonly getSettings?: ServerSettings.ServerSettingsService["Service"]["getSettings"];
  readonly attemptReason?: OrchestrationV2RunAttempt["reason"];
  /** Start input this harness has no option of its own for. */
  readonly start?: Partial<RunExecutionService.RunExecutionServiceV2StartRootRunInput>;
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
          Layer.mock(CheckpointService.CheckpointServiceV2)({
            captureBaseline: () => input.captureBaseline ?? Effect.void,
          }),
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
          input.getSettings === undefined
            ? ServerSettings.layerTest(
                input.responseStreamingMode === undefined
                  ? undefined
                  : { responseStreamingMode: input.responseStreamingMode },
              )
            : Layer.mock(ServerSettings.ServerSettingsService)({ getSettings: input.getSettings }),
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
            ...(input.attemptReason === undefined ? {} : { reason: input.attemptReason }),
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
          ...input.start,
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
