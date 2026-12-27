import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { MessageId, NodeId, PlanId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const database = SqlitePersistence.layerMemory;
const stores = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(Layer.provide(database));
const sink = EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database)));
const git = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingestor-scient-git-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const instances = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
  getInstance: () => Effect.undefined,
});
const layerTest = Layer.mergeAll(
  database,
  stores,
  sink,
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  ProviderEventIngestor.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        instances,
        stores,
        sink,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        ThreadCommandExecutor.layer,
        git,
      ),
    ),
  ),
);
// The same executor the ingestor locks with, so a test can watch its parent lock.
const executor = ThreadCommandExecutor.layer;
const layerWithExecutor = Layer.mergeAll(
  database,
  stores,
  sink,
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  executor,
  ProviderEventIngestor.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        instances,
        stores,
        sink,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        executor,
        git,
      ),
    ),
  ),
);

const driver = ProviderDriverKind.make("opencode");
const instanceId = ProviderInstanceId.make("opencode");

it.effect.each([
  {
    name: "restores a workspace the same session's update omits",
    sameSession: true,
    adapterCwd: undefined,
    expected: "/projects/second",
  },
  {
    name: "replaces a stale workspace the same session's update carries",
    sameSession: true,
    adapterCwd: "/projects/before-move",
    expected: "/projects/second",
  },
  {
    name: "leaves another session's update alone",
    sameSession: false,
    adapterCwd: undefined,
    expected: undefined,
  },
])("ingesting a provider-thread update $name", (row) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const ids = yield* IdAllocator.IdAllocatorV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make(`recorded-workspace-${row.sameSession}`);
    const providerThreadId = ids.derive.providerThread({ driver, nativeThreadId: "ses_native" });
    const sessionId = yield* ids.allocate.providerSession({
      providerInstanceId: instanceId,
      threadId,
    });
    const otherSessionId = yield* ids.allocate.providerSession({
      providerInstanceId: instanceId,
      threadId,
    });
    const thread: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make("recorded-workspace-project"),
      title: "Recorded workspace",
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: "opencode/big-pickle" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      branchPullRequest: null,
      activeOrderKey: null,
      activeProviderThreadId: providerThreadId,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    const bound: OrchestrationV2ProviderThread = {
      id: providerThreadId,
      driver,
      providerInstanceId: instanceId,
      providerSessionId: sessionId,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver, nativeId: "ses_native", strength: "strong" },
      nativeConversationHeadRef: null,
      status: "active",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      nativeMetadata: { title: "Recorded workspace", cwd: "/projects/second" },
      createdAt: now,
      updatedAt: now,
    };
    // Turn start records the binding; OpenCode then re-emits its cached row without it.
    yield* eventSink.write({
      events: [
        {
          id: yield* ids.allocate.event({ threadId }),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: thread,
        },
        {
          id: yield* ids.allocate.event({ threadId }),
          type: "provider-thread.updated",
          threadId,
          driver,
          occurredAt: now,
          payload: bound,
        },
      ],
    });
    yield* ingestor.ingestNormalized({
      providerSessionId: sessionId,
      providerInstanceId: instanceId,
      threadId,
      event: {
        type: "provider_thread.updated",
        driver,
        providerThread: {
          ...bound,
          providerSessionId: row.sameSession ? sessionId : otherSessionId,
          nativeMetadata: {
            title: "Renamed natively",
            ...(row.adapterCwd === undefined ? {} : { cwd: row.adapterCwd }),
          },
        },
      },
    });
    const stored = (yield* projections.getThreadProjection(threadId)).providerThreads.find(
      (candidate) => candidate.id === providerThreadId,
    );
    assert.equal(stored?.nativeMetadata?.title, "Renamed natively");
    assert.equal(stored?.nativeMetadata?.cwd, row.expected);
  }).pipe(Effect.provide(layerTest)),
);

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const CODEX_DRIVER = ProviderDriverKind.make("codex");

function threadCreatedEvent(
  now: DateTime.Utc,
): Effect.Effect<
  OrchestrationV2DomainEvent,
  IdAllocator.IdAllocatorV2Error,
  IdAllocator.IdAllocatorV2
> {
  return Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const projectId = yield* idAllocator.allocate.project({
      fixtureName: "provider-event-ingestor",
    });
    const threadId = yield* idAllocator.allocate.thread({
      fixtureName: "provider-event-ingestor",
      projectId,
    });
    const providerThreadId = idAllocator.derive.providerThread({
      driver: CODEX_DRIVER,
      nativeThreadId: "native-thread",
    });
    const thread: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId,
      title: "Provider event ingestor",
      providerInstanceId: modelSelection.instanceId,
      modelSelection: modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      branchPullRequest: null,
      activeOrderKey: null,
      activeProviderThreadId: providerThreadId,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };

    return {
      id: yield* idAllocator.allocate.event({ threadId }),
      type: "thread.created",
      threadId,
      occurredAt: now,
      payload: thread,
    };
  });
}

it.effect("discards native child creation queued behind deletion of its parent", () =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const events = yield* EventStore.EventStoreV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const ids = yield* IdAllocator.IdAllocatorV2;
    const now = yield* DateTime.now;
    const root = yield* threadCreatedEvent(now);
    if (root.type !== "thread.created") throw new Error("Expected thread fixture");
    const childId = ThreadId.make("native-child-racing-parent-deletion");
    const providerSessionId = yield* ids.allocate.providerSession({
      providerInstanceId: modelSelection.instanceId,
      threadId: root.threadId,
    });
    const input = {
      providerSessionId,
      providerInstanceId: modelSelection.instanceId,
      threadId: root.threadId,
      event: {
        type: "app_thread.created",
        driver: CODEX_DRIVER,
        appThread: {
          ...root.payload,
          id: childId,
          lineage: {
            parentThreadId: root.threadId,
            rootThreadId: root.threadId,
            relationshipToParent: "subagent",
          },
        },
      },
    } satisfies ProviderEventIngestor.ProviderEventIngestInput;
    yield* eventSink.write({ events: [root] });
    const childQueued = yield* Deferred.make<void>();
    const withLock = executor.withLock;
    const observeLock: typeof withLock = (key, effect) =>
      key === root.threadId
        ? Deferred.succeed(childQueued, undefined).pipe(Effect.andThen(withLock(key, effect)))
        : withLock(key, effect);
    const lockSpy = vi.spyOn(executor, "withLock").mockImplementation(observeLock);
    yield* Effect.gen(function* () {
      const child = yield* withLock(
        root.threadId,
        Effect.gen(function* () {
          const child = yield* ingestor
            .ingestNormalized(input)
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Effect.raceFirst(
            Deferred.await(childQueued),
            Fiber.join(child).pipe(
              Effect.andThen(Effect.die("Native child creation bypassed its parent's lock.")),
            ),
          );
          yield* eventSink.write({
            events: [
              {
                ...root,
                id: yield* ids.allocate.event({ threadId: root.threadId }),
                type: "thread.deleted",
                payload: { ...root.payload, deletedAt: now },
              },
            ],
          });
          return child;
        }),
      );
      assert.deepEqual(yield* Fiber.join(child), []);
      assert.isNull(yield* projections.findThread(childId));
      const childOutput = yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: root.threadId,
        event: {
          type: "message.updated",
          driver: CODEX_DRIVER,
          message: {
            id: MessageId.make("late-native-child-message"),
            threadId: childId,
            runId: null,
            nodeId: null,
            createdBy: "agent",
            creationSource: "provider",
            role: "assistant",
            text: "Output in flight when the parent was deleted.",
            attachments: [],
            streaming: false,
            createdAt: now,
            updatedAt: now,
          },
        },
      });
      assert.deepEqual(childOutput, []);
      const childPlan = yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: root.threadId,
        event: {
          type: "plan.updated",
          driver: CODEX_DRIVER,
          plan: {
            kind: "todo_list",
            id: PlanId.make("late-native-child-plan"),
            threadId: childId,
            nodeId: NodeId.make("late-native-child-plan-node"),
            runId: null,
            status: "active",
            steps: [],
          },
        },
      });
      assert.deepEqual(childPlan, []);
      assert.equal(yield* events.latestSequence({ threadId: childId }), 0);
    }).pipe(Effect.ensuring(Effect.sync(() => lockSpy.mockRestore())));
  }).pipe(Effect.provide(layerWithExecutor)),
);
