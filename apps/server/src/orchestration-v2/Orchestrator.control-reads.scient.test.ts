import { assert, it } from "@effect/vitest";
import { CommandId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata controls"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "control-reads-scient" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

it.effect("persists rollback success once and fences superseded or late terminal receipts", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:rollback-receipt");
    const requestId = CommandId.make("rollback:accepted");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-rollback-receipt"),
      threadId,
      projectId: ProjectId.make("project:rollback-receipt"),
      title: "Authored title",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("accepted-rollback-receipt"),
      type: "thread.metadata-updated",
      threadId,
      occurredAt: yield* DateTime.now,
      payload: {
        ...(yield* projections.getThread(threadId)),
        rollbackRequestId: requestId,
        rollbackFailure: null,
        rollbackCompletedRequestId: null,
      },
    });
    const complete = {
      type: "checkpoint.rollback.complete" as const,
      commandId: CommandId.make("complete-rollback-receipt"),
      threadId,
      requestId,
    };
    yield* orchestrator.dispatch(complete);
    yield* orchestrator.dispatch(complete);
    assert.equal((yield* projections.getThread(threadId)).rollbackCompletedRequestId, requestId);
    yield* orchestrator.dispatch({
      type: "checkpoint.rollback.fail",
      commandId: CommandId.make("late-rollback-failure"),
      threadId,
      requestId,
      message: "Late failure cannot undo a success receipt",
    });
    assert.isNull((yield* projections.getThread(threadId)).rollbackFailure);
    const next = CommandId.make("rollback:newer");
    yield* projections.apply({
      id: EventId.make("newer-rollback-receipt"),
      type: "thread.metadata-updated",
      threadId,
      occurredAt: yield* DateTime.now,
      payload: {
        ...(yield* projections.getThread(threadId)),
        rollbackRequestId: next,
        rollbackCompletedRequestId: null,
      },
    });
    yield* orchestrator.dispatch({
      ...complete,
      commandId: CommandId.make("superseded-rollback-success"),
    });
    const current = yield* projections.getThread(threadId);
    assert.equal(current.rollbackRequestId, next);
    assert.isNull(current.rollbackCompletedRequestId);
    assert.equal(current.title, "Authored title");
  }).pipe(Effect.provide(layerTest)),
);
