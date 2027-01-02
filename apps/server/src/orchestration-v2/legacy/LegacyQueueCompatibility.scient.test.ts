import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  layerFromPath,
  layerMemoryMigratedHere as SqlitePersistenceMemory,
} from "../../persistence/Sqlite.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { CodexProviderCapabilities } from "../Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../CommandReceiptStore.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { OrchestratorV2 } from "../Orchestrator.ts";
import { ProjectionStoreV2 } from "../ProjectionStore.ts";
import { layerFromAdapters as makeLayer } from "../ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../ThreadManagementService.ts";
import { conversationForkOf } from "../../../testkit/ConversationForkCommand.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../../../testkit/ProviderReplayHarness.ts";
import { makeLegacyQueueCompatibility } from "./LegacyQueueCompatibility.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };

type ReplayOptions = NonNullable<Parameters<typeof makeOrchestratorV2ReplayLayerWithRegistry>[2]>;

const makeTestLayer = (
  name: string,
  {
    databaseLayer = SqlitePersistenceMemory,
    ...options
  }: Pick<ReplayOptions, "databaseLayer" | "wrapProjectionStore"> = {},
) => {
  const replay = makeOrchestratorV2ReplayLayerWithRegistry(
    { name },
    makeLayer([
      {
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("Legacy queue compatibility reads never open a provider"),
      },
    ]),
    { ...options, databaseLayer, runEffectWorker: false },
  );
  const services = Layer.mergeAll(replay, CommandReceiptStore.layer).pipe(
    Layer.provideMerge(databaseLayer),
    Layer.provideMerge(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  );
  return ThreadManagement.layer.pipe(Layer.provideMerge(services));
};

const seedCompletedHistory = Effect.fn("LegacyQueueCompatibility.test.seedCompletedHistory")(
  function* (threadId: ThreadId) {
    const orchestrator = yield* OrchestratorV2;
    const sink = yield* EventSinkV2;
    const now = yield* DateTime.now;
    const runId = RunId.make(`${threadId}:run:1`);
    const userMessageId = MessageId.make(`${threadId}:message:user:1`);
    const assistantMessageId = MessageId.make(`${threadId}:message:assistant:1`);
    const toolItemId = TurnItemId.make(`${threadId}:item:tool:1`);

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: ProjectId.make("legacy-queue-narrow-reads"),
      title: "History thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });

    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:ev:user-message`),
          type: "message.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: userMessageId,
            threadId,
            runId,
            nodeId: null,
            role: "user",
            text: "Original prompt",
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make(`${threadId}:ev:assistant-message`),
          type: "message.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: assistantMessageId,
            threadId,
            runId,
            nodeId: null,
            role: "assistant",
            text: "Original answer",
            attachments: [],
            streaming: false,
            createdBy: "agent",
            creationSource: "provider",
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make(`${threadId}:ev:run`),
          type: "run.created",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
        {
          id: EventId.make(`${threadId}:ev:item-user`),
          type: "turn-item.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${threadId}:item:user:1`),
            threadId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId: userMessageId,
            text: "Original prompt",
            attachments: [],
          },
        },
        {
          id: EventId.make(`${threadId}:ev:item-tool`),
          type: "turn-item.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: toolItemId,
            threadId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "dynamic_tool",
            toolName: "computer_use.screenshot",
            input: { step: 1 },
            output: { image: "payload" },
          },
        },
        {
          id: EventId.make(`${threadId}:ev:item-assistant`),
          type: "turn-item.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${threadId}:item:assistant:1`),
            threadId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 3,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "assistant_message",
            messageId: assistantMessageId,
            text: "Original answer",
            streaming: false,
          },
        },
      ],
    });

    return { runId, userMessageId, assistantMessageId, toolItemId };
  },
);

it.effect("list never reads old turn items or unrelated messages in a chat or its fork", () =>
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    const store = yield* ProjectionStoreV2;
    const sink = yield* EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const compatibility = yield* makeLegacyQueueCompatibility;

    const sourceThreadId = ThreadId.make("legacy-narrow-source");
    const forkThreadId = ThreadId.make("legacy-narrow-fork");
    const { runId, assistantMessageId, toolItemId } = yield* seedCompletedHistory(sourceThreadId);

    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("legacy-narrow-fork-create"),
      sourceThreadId,
      targetThreadId: forkThreadId,
      sourcePoint: { type: "run", runId },
      createdBy: "user",
      creationSource: "mobile",
    });

    const forkThread = yield* store.getThread(forkThreadId);
    assert.equal(forkThread.historyOrigin, "scient_fork");
    assert.equal((yield* conversationForkOf(forkThreadId))?.status, "ready");
    const sharedToolRows = yield* sql<{
      readonly source_thread_id: string;
      readonly item_type: string;
    }>`
      SELECT source_thread_id, item_type
      FROM scient_fork_history
      WHERE thread_id = ${forkThreadId} AND source_item_id = ${toolItemId}
    `;
    assert.deepEqual(sharedToolRows, [
      { source_thread_id: sourceThreadId, item_type: "dynamic_tool" },
    ]);

    const heldMessageId = MessageId.make("legacy-narrow-held-message");
    const heldCreatedAt = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    yield* orchestrator.dispatch({
      type: "legacy-queue.import",
      commandId: CommandId.make("legacy-narrow-held-import"),
      threadId: sourceThreadId,
      queueItemId: "qitem_narrow-held",
      messageId: heldMessageId,
      text: "Held imported follow-up",
      attachments: [],
      modelSelection,
      selectedScientSkillNames: ["analysis"],
      createdAt: heldCreatedAt,
    });

    // A held run that did not come from the old queue awaits completion but is never listed.
    const nativeRunId = RunId.make("legacy-narrow-fork:native-held");
    const nativeMessageId = MessageId.make("legacy-narrow-fork:native-message");
    yield* sink.write({
      events: [
        {
          id: EventId.make("legacy-narrow-fork:ev:native-message"),
          type: "message.updated",
          threadId: forkThreadId,
          runId: nativeRunId,
          occurredAt: heldCreatedAt,
          payload: {
            id: nativeMessageId,
            threadId: forkThreadId,
            runId: nativeRunId,
            nodeId: null,
            role: "user",
            text: "Held native follow-up",
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: heldCreatedAt,
            updatedAt: heldCreatedAt,
          },
        },
        {
          id: EventId.make("legacy-narrow-fork:ev:native-held"),
          type: "run.created",
          threadId: forkThreadId,
          runId: nativeRunId,
          occurredAt: heldCreatedAt,
          payload: {
            id: nativeRunId,
            threadId: forkThreadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: nativeMessageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "queued",
            queueHeld: true,
            requestedAt: heldCreatedAt,
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });

    // Valid JSON that each schema rejects, keeping SQLite json_valid() and indexes intact.
    const invalidTurnItemJson = JSON.stringify({ type: "dynamic_tool", invalid: true });
    const invalidMessageJson = JSON.stringify({
      id: assistantMessageId,
      role: "assistant",
      invalid: true,
    });
    yield* sql`
      UPDATE orchestration_v2_projection_turn_items
      SET payload_json = ${invalidTurnItemJson}
      WHERE thread_id = ${sourceThreadId} AND turn_item_id = ${toolItemId}
    `;
    yield* sql`
      UPDATE orchestration_v2_projection_messages
      SET payload_json = ${invalidMessageJson}
      WHERE thread_id = ${sourceThreadId} AND message_id = ${assistantMessageId}
    `;

    const sourceFullReadError = yield* orchestrator
      .getThreadProjection(sourceThreadId)
      .pipe(Effect.flip);
    assert.equal(sourceFullReadError._tag, "OrchestratorProjectionError");
    const forkFullReadError = yield* orchestrator
      .getThreadProjection(forkThreadId)
      .pipe(Effect.flip);
    assert.equal(forkFullReadError._tag, "OrchestratorProjectionError");
    assert.equal(
      (yield* orchestrator.getThreadRecords(sourceThreadId, ["messages"]).pipe(Effect.flip))._tag,
      "OrchestratorProjectionError",
    );
    assert.equal(
      (yield* orchestrator.getThreadRecords(forkThreadId, ["messages"]).pipe(Effect.flip))._tag,
      "OrchestratorProjectionError",
    );

    const sourceSnapshot = yield* compatibility.execute({
      method: "list",
      payload: { threadId: sourceThreadId },
    });
    assert.deepEqual(sourceSnapshot, {
      threadId: sourceThreadId,
      revision: yield* sink.latestSequence({ threadId: sourceThreadId }),
      nativeQueue: true,
      awaitingCompletion: true,
      paused: null,
      items: [
        {
          queueItemId: "qitem_narrow-held",
          threadId: sourceThreadId,
          messageId: heldMessageId,
          text: "Held imported follow-up",
          attachments: [],
          modelSelection,
          selectedScientSkillNames: ["analysis"],
          state: "waiting",
          createdAt: DateTime.formatIso(heldCreatedAt),
          updatedAt: DateTime.formatIso(heldCreatedAt),
        },
      ],
    });

    const forkSnapshot = yield* compatibility.execute({
      method: "list",
      payload: { threadId: forkThreadId },
    });
    assert.deepEqual(forkSnapshot, {
      threadId: forkThreadId,
      revision: yield* sink.latestSequence({ threadId: forkThreadId }),
      nativeQueue: true,
      awaitingCompletion: true,
      paused: null,
      items: [],
    });
  }).pipe(Effect.provide(makeTestLayer("legacy-queue-narrow-list"))),
);

it.effect("control extract succeeds without reading old tool output and rereads the queue", () =>
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    const sink = yield* EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const compatibility = yield* makeLegacyQueueCompatibility;

    const threadId = ThreadId.make("legacy-narrow-control");
    const { toolItemId } = yield* seedCompletedHistory(threadId);
    const createdAt = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

    yield* orchestrator.dispatch({
      type: "legacy-queue.import",
      commandId: CommandId.make("legacy-narrow-control-import-1"),
      threadId,
      queueItemId: "qitem_first",
      messageId: MessageId.make("legacy-narrow-control-msg-1"),
      text: "First queued item",
      attachments: [],
      modelSelection,
      createdAt,
    });
    yield* orchestrator.dispatch({
      type: "legacy-queue.import",
      commandId: CommandId.make("legacy-narrow-control-import-2"),
      threadId,
      queueItemId: "qitem_second",
      messageId: MessageId.make("legacy-narrow-control-msg-2"),
      text: "Second queued item",
      attachments: [],
      modelSelection,
      createdAt,
    });

    yield* sql`
      UPDATE orchestration_v2_projection_turn_items
      SET payload_json = ${JSON.stringify({ type: "dynamic_tool", invalid: true })}
      WHERE thread_id = ${threadId} AND turn_item_id = ${toolItemId}
    `;

    const fullReadError = yield* orchestrator.getThreadProjection(threadId).pipe(Effect.flip);
    assert.equal(fullReadError._tag, "OrchestratorProjectionError");

    const revisionBefore = yield* sink.latestSequence({ threadId });
    const afterExtract = yield* compatibility.execute({
      method: "control",
      payload: {
        threadId,
        action: "extract",
        queueItemId: "qitem_first",
        editToken: "extract-token-1",
      },
    });
    const revisionAfter = yield* sink.latestSequence({ threadId });

    assert.isAbove(revisionAfter, revisionBefore);
    assert.equal(afterExtract.revision, revisionAfter);
    assert.equal(afterExtract.nativeQueue, true);
    assert.equal(afterExtract.awaitingCompletion, true);
    assert.isNull(afterExtract.paused);
    assert.deepEqual(
      afterExtract.items.map((item) => item.queueItemId),
      ["qitem_second"],
    );
    const { runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"]);
    assert.equal(
      runs.find((run) => run.legacyQueue?.queueItemId === "qitem_first")?.status,
      "cancelled",
    );
    assert.equal(
      runs.find((run) => run.legacyQueue?.queueItemId === "qitem_second")?.status,
      "queued",
    );
  }).pipe(Effect.provide(makeTestLayer("legacy-queue-narrow-control"))),
);

it.effect("list never pairs a queued message's new text with its old model", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "legacy-queue-snapshot-" });
    const runsRead = yield* Deferred.make<void>();
    const editSettled = yield* Deferred.make<void>();
    let pauseNextQueuedRead = false;
    // A file database, so the edit can commit while the list holds its read snapshot.
    const layer = makeTestLayer("legacy-queue-snapshot", {
      databaseLayer: layerFromPath(path.join(directory, "state.sqlite")).pipe(
        Layer.provide(NodeServices.layer),
      ),
      wrapProjectionStore: (store) => ({
        ...store,
        getThreadRecords: (threadId, fields, filter) =>
          store.getThreadRecords(threadId, fields, filter).pipe(
            Effect.tap(() => {
              if (!pauseNextQueuedRead || filter?.runStatuses === undefined) return Effect.void;
              pauseNextQueuedRead = false;
              return Deferred.succeed(runsRead, undefined).pipe(
                Effect.andThen(Deferred.await(editSettled)),
              );
            }),
          ),
      }),
    });

    yield* Effect.gen(function* () {
      const orchestrator = yield* OrchestratorV2;
      const compatibility = yield* makeLegacyQueueCompatibility;
      const threadId = ThreadId.make("legacy-queue-snapshot");
      yield* seedCompletedHistory(threadId);
      yield* orchestrator.dispatch({
        type: "legacy-queue.import",
        commandId: CommandId.make("legacy-queue-snapshot-import"),
        threadId,
        queueItemId: "qitem_snapshot",
        messageId: MessageId.make("legacy-queue-snapshot-message"),
        text: "Text A",
        attachments: [],
        modelSelection,
        createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      });
      const { runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["queued"],
      });
      const list = compatibility.execute({ method: "list", payload: { threadId } });
      const before = yield* list;
      assert.deepEqual(
        before.items.map((item) => [item.text, item.modelSelection]),
        [["Text A", modelSelection]],
      );

      const editedSelection = { instanceId, model: "edited-model" };
      const edit = yield* Deferred.await(runsRead).pipe(
        Effect.andThen(
          orchestrator.dispatch({
            type: "queued-run.edit",
            commandId: CommandId.make("legacy-queue-snapshot-edit"),
            threadId,
            runId: runs[0]!.id,
            text: "Text B",
            modelSelection: editedSelection,
          }),
        ),
        Effect.ensuring(Deferred.succeed(editSettled, undefined)),
        Effect.forkChild,
      );
      pauseNextQueuedRead = true;
      const during = yield* list;
      assert.isFalse(pauseNextQueuedRead, "the edit never ran between the two reads");
      yield* Fiber.join(edit);

      assert.deepEqual(during.items, before.items);
      const after = yield* list;
      assert.equal(after.items[0]?.text, "Text B");
      assert.deepEqual(after.items[0]?.modelSelection, editedSelection);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
