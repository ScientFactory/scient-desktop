import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  EventId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { layerMemory as SqlitePersistenceMemory } from "../persistence/Sqlite.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";

const createThread = (threadId: ThreadId, now: DateTime.Utc) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const instanceId = ProviderInstanceId.make("fixture");
    yield* projections.apply({
      id: EventId.make(`event:workspace-binding:thread:${threadId}`),
      type: "thread.created",
      threadId,
      occurredAt: now,
      payload: {
        id: threadId,
        projectId: ProjectId.make("project:workspace-binding"),
        title: "Workspace roots",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "fixture" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
        createdBy: "user",
        creationSource: "web",
      },
    });
  });

const testLayer = () =>
  Layer.mergeAll(
    checkpointLayer,
    IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
    ProjectionStore.layer.pipe(Layer.provide(SqlitePersistenceMemory)),
  );

const checkpointLayer = CheckpointService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
      Layer.mock(CheckpointStore.CheckpointStore)({
        isGitRepository: () =>
          Effect.die("A corrupt workspace binding must fail before Git access"),
      }),
      NodeServices.layer,
      Layer.mock(WorkspaceFolders.WorkspaceFolders)({}),
    ),
  ),
  Layer.provideMerge(NodeCrypto.layer),
);

it.live(
  "rejects corrupt new workspace roots while preserving mutable historical and standalone scopes",
  () =>
    Effect.gen(function* () {
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:workspace-binding:with-colons");
      yield* createThread(threadId, now);
      const input = {
        threadId,
        runId: RunId.make("run:first"),
        rootNodeId: NodeId.make("node:first"),
        providerThreadId: ProviderThreadId.make("provider-thread:first"),
        cwd: "/captured/A",
        createdAt: now,
      };
      const first = yield* checkpoints.prepareRootRunScope(input);
      const anotherA = yield* checkpoints.prepareRootRunScope({
        ...input,
        runId: RunId.make("run:another"),
        rootNodeId: NodeId.make("node:another"),
      });
      const atB = yield* checkpoints.prepareRootRunScope({ ...input, cwd: "/captured/B" });
      const backA = yield* checkpoints.prepareRootRunScope(input);
      const legacyId = yield* ids.allocate.checkpointScope({ threadId, name: "root" });
      assert.equal(first.id, anotherA.id);
      assert.equal(first.id, backA.id);
      assert.notEqual(first.id, atB.id);
      assert.notEqual(first.id, legacyId);
      assert.isTrue(CheckpointService.isWorkspaceBoundRootScopeId(first.id));
      assert.equal(
        (yield* Effect.result(checkpoints.prepareRootRunScope({ ...input, cwd: "relative" })))._tag,
        "Failure",
      );
      let sequence = 0;
      const event = (payload: typeof first): OrchestrationV2DomainEvent => ({
        id: EventId.make(`event:workspace-binding:${++sequence}`),
        type: "checkpoint-scope.created",
        threadId,
        occurredAt: now,
        payload,
      });
      yield* projections.apply(event(first));
      yield* projections.apply(event(anotherA));
      const before = yield* projections.getThreadProjection(threadId);
      for (const corrupt of [
        { ...first, cwd: "/captured/B" },
        { ...first, cwd: "/captured/../A" },
        { ...first, kind: "manual" as const },
        { ...first, id: CheckpointScopeId.make(`${first.id}-corrupt`) },
      ]) {
        assert.equal((yield* Effect.result(projections.apply(event(corrupt))))._tag, "Failure");
        assert.deepEqual(yield* projections.getThreadProjection(threadId), before);
        assert.equal((yield* Effect.result(checkpoints.ensureScope(corrupt)))._tag, "Failure");
        assert.equal(
          (yield* Effect.result(
            checkpoints.captureBaseline({ scope: corrupt, ordinalWithinScope: 0 }),
          ))._tag,
          "Failure",
        );
        assert.equal(
          (yield* Effect.result(
            checkpoints.materializeBaselineCheckpoint({
              scope: corrupt,
              ordinalWithinScope: 0,
              nodeId: corrupt.nodeId,
              capturedAt: corrupt.createdAt,
            }),
          ))._tag,
          "Failure",
        );
        assert.equal(
          (yield* Effect.result(
            checkpoints.capture({
              scope: corrupt,
              runId: input.runId,
              nodeId: input.rootNodeId,
              ordinalWithinScope: 1,
              appRunOrdinal: 1,
              capturedAt: now,
            }),
          ))._tag,
          "Failure",
        );
      }
      // A newly encountered identifier must also agree with its own workspace digest.
      assert.equal(
        (yield* Effect.result(projections.apply(event({ ...atB, cwd: "/captured/C" }))))._tag,
        "Failure",
      );
      assert.deepEqual(yield* projections.getThreadProjection(threadId), before);
      yield* projections.apply(event(atB));
      // Old accepted generic-root events were mutable. Rebuilding their history must remain legal.
      const legacy = { ...first, id: legacyId };
      yield* projections.apply(event(legacy));
      yield* projections.apply(event({ ...legacy, cwd: "/historical/B" }));
      const standalone = {
        ...first,
        id: CheckpointScopeId.make("scope:standalone-task"),
        kind: "manual" as const,
        parentScopeId: first.id,
        advancesAppRunCount: false,
      };
      yield* projections.apply(event(standalone));
      const final = yield* projections.getThreadProjection(threadId);
      assert.equal(
        final.checkpointScopes.find((scope) => scope.id === legacyId)?.cwd,
        "/historical/B",
      );
      assert.deepEqual(
        final.checkpointScopes.find((scope) => scope.id === standalone.id),
        standalone,
      );
      assert.deepEqual(
        final.checkpointScopes.find((scope) => scope.id === first.id),
        anotherA,
      );
    }).pipe(Effect.provide(testLayer())),
);

// Sessions imported from `/repo/feature ` keep that folder; trimming it would rebind the scope.
it.live("keeps a workspace-bound root valid when the worktree ends in whitespace", () =>
  Effect.gen(function* () {
    const checkpoints = yield* CheckpointService.CheckpointServiceV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:workspace-binding:edge-whitespace");
    yield* createThread(threadId, now);
    const cwd = "/captured/feature ";
    const prepare = (run: string, folder = cwd) =>
      checkpoints.prepareRootRunScope({
        threadId,
        runId: RunId.make(`run:${run}`),
        rootNodeId: NodeId.make(`node:${run}`),
        providerThreadId: ProviderThreadId.make("provider-thread:edge"),
        cwd: folder,
        createdAt: now,
      });
    const first = yield* prepare("first");
    const second = yield* prepare("second");
    assert.equal(first.id, second.id);
    assert.notEqual(first.id, (yield* prepare("sibling", "/captured/feature")).id);

    const event = (payload: typeof first, sequence: number) =>
      ({
        id: EventId.make(`event:edge-whitespace:${sequence}`),
        type: "checkpoint-scope.created",
        threadId,
        occurredAt: now,
        payload,
      }) as const;
    yield* projections.apply(event(first, 1));
    // The second run reads the first binding back from SQLite before accepting its own.
    yield* projections.apply(event(second, 2));
    const projection = yield* projections.getThreadProjection(threadId);
    assert.equal(projection.checkpointScopes.find((scope) => scope.id === first.id)?.cwd, cwd);
    // Stored events come back through the domain-event JSON codec with the binding intact.
    const codec = Schema.toCodecJson(OrchestrationV2DomainEvent);
    const replayed = yield* Schema.decodeEffect(codec)(
      yield* Schema.encodeEffect(codec)(event(first, 1)),
    );
    assert.isTrue(
      replayed.type === "checkpoint-scope.created" &&
        CheckpointService.rootScopeWorkspaceMatches(replayed.payload),
    );
    // The workspace check still refuses to move the binding to the sibling.
    assert.equal(
      (yield* Effect.result(projections.apply(event({ ...second, cwd: "/captured/feature" }, 3))))
        ._tag,
      "Failure",
    );
  }).pipe(Effect.provide(testLayer())),
);
