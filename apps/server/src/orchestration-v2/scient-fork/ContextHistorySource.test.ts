import * as ServerConfig from "../../config.ts";
import * as AllocatorCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  ProviderSessionId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  ContextHandoffId,
} from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ProviderThread,
  OrchestrationV2ContextHandoffJson,
  OrchestrationV2TurnItemJson,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { historyCost, selectHistory } from "@t3tools/provider-core/server/handoffBudget";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Statement from "effect/sql/Statement";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { layerMemory } from "../../persistence/Sqlite.ts";
import { layerFromMigratedPath } from "../../testUtils/migratedDatabaseFile.ts";
import * as ContextHandoffService from "../ContextHandoffService.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as EventStore from "../EventStore.ts";
import * as ProjectionMaintenance from "../ProjectionMaintenance.ts";
import * as ProjectionReplay from "../../../testkit/ProjectionReplay.ts";
import { historicalMessage } from "../ScientHistoricalContext.ts";
import { deliverContextHandoffs } from "../ContextHandoffDelivery.ts";
import {
  isLegacyContextHistoryReadable,
  selectContextHistory,
  shareLegacyContextHistories,
} from "./ContextHistorySource.ts";
import { forkHistoryEntry, writeForkHistory } from "./ForkHistory.ts";
import { readForkBoundary } from "./ForkContextBoundary.ts";
import { packFrame, packProjectionPage } from "./PackedHistory.ts";
import { packSummaryPage } from "./SummaryFrames.ts";
import CopyLegacyHandoffSources from "./migrations/028_CopyLegacyHandoffSources.ts";

const StoreLayer = Layer.mergeAll(ProjectionStore.layer, EventStore.layer).pipe(
  Layer.provideMerge(layerMemory),
);
const TestLayer = Layer.mergeAll(
  ProjectionReplay.layer.pipe(Layer.provideMerge(StoreLayer)),
  ContextHandoffService.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "scient-handoff-" })),
    Layer.provide(NodeServices.layer),
    Layer.provide(IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom))),
  ),
);
const now = DateTime.makeUnsafe("2026-10-12T00:00:00Z");
const threadId = ThreadId.make("bounded-source");
const instance = ProviderInstanceId.make("codex");
const target = ProviderThreadId.make("target");
const encodeHandoff = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2ContextHandoffJson));
const encodeItem = Schema.encodeEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));

const itemBase = (ordinal: number) => ({
  id: TurnItemId.make(`source:${ordinal}`),
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
});

const item = (ordinal: number, text: string): OrchestrationV2TurnItem => ({
  ...itemBase(ordinal),
  ...(ordinal % 3 === 0
    ? {
        type: "user_message" as const,
        messageId: MessageId.make(`message:${ordinal}`),
        text,
        inputIntent: "turn_start" as const,
        attachments: [],
        createdBy: "user" as const,
        creationSource: "server" as const,
      }
    : {
        type: "assistant_message" as const,
        messageId: MessageId.make(`message:${ordinal}`),
        text,
        streaming: false,
      }),
});

const providerThread = (id: ContextHandoffId): OrchestrationV2ProviderThread => ({
  id: target,
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: instance,
  providerSessionId: null,
  appThreadId: threadId,
  ownerNodeId: null,
  nativeThreadRef: {
    driver: ProviderDriverKind.make("codex"),
    nativeId: "native",
    strength: "strong",
  },
  nativeConversationHeadRef: null,
  status: "active",
  firstRunOrdinal: 1,
  lastRunOrdinal: 1,
  handoffIds: [id],
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
});

const fixture = Effect.fn("ContextHistory.fixture")(function* (
  items: ReadonlyArray<OrchestrationV2TurnItem>,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const service = yield* ContextHandoffService.ContextHandoffServiceV2;
  yield* store.apply({
    id: EventId.make("created"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      id: threadId,
      createdBy: "user",
      creationSource: "server",
      projectId: ProjectId.make("project"),
      title: "Source",
      providerInstanceId: instance,
      modelSelection: { instanceId: instance, model: "test" },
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
    },
  });
  for (const source of items)
    yield* store.apply({
      id: EventId.make(`write:${source.id}`),
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload: source,
    });
  const prepared = yield* service.prepareProviderHandoff({
    threadId,
    targetRunId: RunId.make("next"),
    transferId: null,
    purpose: "scient_fork",
    fromProviderThreadIds: [],
    toProviderThreadId: target,
    fromProviderInstanceId: instance,
    toProviderInstanceId: instance,
    coveredRunOrdinals: { from: 1, to: 1 },
    strategy: "full_thread_summary",
    items,
    createdAt: now,
  });
  yield* store.apply({
    id: EventId.make("handoff"),
    type: "context-handoff.updated",
    threadId,
    occurredAt: now,
    payload: prepared,
  });
  const records = yield* store.getThreadRecords(threadId, ["contextHandoffs"]);
  return { store, handoff: records.contextHandoffs.find((handoff) => handoff.id === prepared.id)! };
});

it.effect(
  "distinguishes a scheduled prompt and a late parent start without parsing deep tool results",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const owner = RunId.make("after-fork");
      const start = item(90, "Reset");
      assert.ok(start.type === "user_message");
      const reset = { ...start, freshContext: true };
      yield* fixture([reset, item(93, "Schedule"), item(96, "Late")]);
      yield* sql`INSERT INTO scient_fork_history
        SELECT thread_id, (ordinal-90)/3, thread_id, turn_item_id, type, NULL,1,1
        FROM orchestration_v2_projection_turn_items WHERE thread_id=${threadId}`;
      yield* sql`UPDATE orchestration_v2_projection_turn_items
        SET payload_json=json_set(payload_json,'$.freshContext',json('true'),'$.scheduledTaskId','task')
        WHERE ordinal=93`;
      yield* sql`UPDATE orchestration_v2_projection_turn_items
        SET payload_json=json_set(payload_json,'$.freshContext',json('true'),'$.runId',${owner}) WHERE ordinal=96`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
        VALUES (${owner},'origin',1,'codex','queued','now','{}')`;
      const deep = '{"output":' + "[".repeat(1100) + "0" + "]".repeat(1100) + "}";
      yield* sql`INSERT INTO scient_fork_history VALUES (${threadId},3,'parent','tool','dynamic_tool',NULL,0,0)`;
      yield* sql`INSERT INTO scient_fork_frozen_items VALUES (${threadId},3,${deep},NULL)`;
      const expected = { version: 1 as const, resets: [{ start: 0, excluded: [] }] };
      assert.deepEqual(yield* readForkBoundary(sql, threadId), expected);
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed',
        payload_json='{"startedAt":"2099-01-01T00:00:00.000Z"}' WHERE run_id=${owner}`;
      assert.deepEqual(yield* readForkBoundary(sql, threadId), expected);
    }).pipe(Effect.provide(TestLayer)),
);

it.effect("reads a framed accepted receipt through rollback, projections and summary paging", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { store, handoff } = yield* fixture([item(0, "A saved summary")]);
    const delivery = {
      nativeThreadId: "native",
      status: "inline" as const,
      runId: RunId.make("next"),
      itemIds: [],
      omittedItemIds: Array.from({ length: 4200 }, (_, i) =>
        TurnItemId.make("omitted:" + i + ":" + "a".repeat(1024)),
      ),
    };
    yield* store.apply({
      id: EventId.make("delivered"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: now,
      payload: { ...handoff, delivery },
    });
    const scopeId = CheckpointScopeId.make("root");
    const checkpointId = CheckpointId.make("baseline");
    const nodeId = NodeId.make("node");
    const event = { threadId, occurredAt: now };
    yield* store.apply({
      ...event,
      id: EventId.make("scope"),
      type: "checkpoint-scope.created",
      payload: {
        id: scopeId,
        threadId,
        nodeId,
        parentScopeId: null,
        providerThreadId: target,
        runId: null,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/project",
        createdAt: now,
      },
    });
    yield* store.apply({
      ...event,
      id: EventId.make("checkpoint"),
      type: "checkpoint.captured",
      payload: {
        id: checkpointId,
        threadId,
        scopeId,
        nodeId,
        parentCheckpointId: null,
        runId: null,
        ordinalWithinScope: 0,
        appRunOrdinal: null,
        ref: CheckpointRef.make("refs/t3/test/0"),
        status: "ready",
        files: [],
        capturedAt: now,
      },
    });
    yield* store.apply({
      ...event,
      id: EventId.make("provider"),
      type: "provider-thread.updated",
      payload: {
        ...providerThread(handoff.id),
        providerSessionId: ProviderSessionId.make("session"),
      },
    });
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.activeProviderThreadId',${target}) WHERE thread_id=${threadId}`;
    yield* store.apply({
      ...event,
      id: EventId.make("run"),
      type: "run.created",
      payload: {
        id: delivery.runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instance,
        modelSelection: { instanceId: instance, model: "test" },
        providerThreadId: target,
        userMessageId: MessageId.make("message:0"),
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: null,
        contextHandoffId: handoff.id,
      },
    });
    const read = Effect.gen(function* () {
      const rollback = yield* store.getCheckpointRollbackContext(threadId, {
        scopeId,
        checkpointId,
        providerThreadId: target,
      });
      const records = yield* store.getThreadRecords(threadId, ["contextHandoffs"]);
      const projection = yield* store.getThreadProjection(threadId);
      const page = yield* store.getContextHandoffSummaryPage(threadId, handoff.id, 0, 50);
      return {
        rollback: rollback.discardedInlineHandoffs?.[0]?.delivery,
        records: records.contextHandoffs[0]?.delivery,
        projection: projection.contextHandoffs[0]?.delivery,
        page,
      };
    });
    const before = yield* read;
    assert.deepEqual(before.rollback, delivery);
    assert.deepEqual(before.records, delivery);
    assert.deepEqual(before.projection, delivery);
    assert.isNotNull(before.page);
    yield* packProjectionPage(sql, "context_handoffs");
    assert.deepEqual(
      yield* sql`SELECT hex(substr(scient_packed,1,1)) version FROM orchestration_v2_projection_context_handoffs`,
      [{ version: "02" }],
    );
    assert.deepEqual(yield* read, before);
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("shares a nested block across a reset and quotes a packed command's context once", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const prompt = item(30, "/goal continue");
    assert.ok(prompt.type === "user_message");
    const items = [
      ...Array.from({ length: 30 }, (_, i) => item(i, "before")),
      { ...prompt, freshContext: true },
      {
        ...itemBase(31),
        type: "command_execution" as const,
        input: "test",
        output: "b".repeat(8000) + "done",
      },
    ];
    const { store, handoff } = yield* fixture(items);
    yield* packProjectionPage(sql, "turn_items");
    assert.deepEqual(
      yield* sql`SELECT count(*) n FROM orchestration_v2_projection_turn_items WHERE scient_packed IS NOT NULL`,
      [{ n: 1 }],
    );
    const child = ThreadId.make("child");
    const grand = ThreadId.make("grand");
    const entries = items.map((row) => forkHistoryEntry(threadId, row.id, row));
    for (const [id, parent] of [
      [child, threadId],
      [grand, child],
    ] as const) {
      yield* sql`INSERT INTO orchestration_v2_projection_threads
          (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
          VALUES (${id},'p','Fork','codex','full-access','default','now','now',
            json_object('lineage',json_object('parentThreadId',${parent})))`;
      yield* writeForkHistory(sql, id, entries).pipe(sql.withTransaction);
    }
    assert.deepEqual(
      yield* sql`SELECT count(*) n,count(distinct block) blocks FROM scient_fork_spans`,
      [{ n: 2, blocks: 1 }],
    );
    const candidates = yield* store.getContextHistoryCandidates(grand);
    assert.deepEqual(
      candidates.map((c) => c.forkPosition),
      [30, 31],
    );
    const id = ContextHandoffId.make("nested");
    yield* store.apply({
      id: EventId.make("handoff-nested"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: now,
      payload: {
        ...handoff,
        id,
        historySource: {
          id,
          itemCount: 2,
          entries: candidates.map((c) => ({
            threadId: grand,
            itemId: c.id,
            forkPosition: c.forkPosition!,
          })),
        },
      },
    });
    const saved = (yield* store.getThreadRecords(threadId, [
      "contextHandoffs",
    ])).contextHandoffs.find((c) => c.id === id)!;
    const selected = yield* store.resolveContextHistory({
      handoffs: [saved],
      coverage: "Nested",
      budget: 40_000,
      alreadyDeliveredItemIds: new Set(),
    });
    assert.lengthOf(selected.messages, 2);
    assert.equal(selected.messages[0]!.text, "/\u2060goal continue");
    assert.include(selected.messages[1]!.text, "done");
  }).pipe(Effect.provide(TestLayer)),
);

it.layer(TestLayer)("bounded immutable context sources", (it) => {
  it.effect("keeps tool and web references alongside imported activity in a deferred handoff", () =>
    Effect.gen(function* () {
      const items: OrchestrationV2TurnItem[] = [
        {
          ...itemBase(1),
          type: "dynamic_tool",
          runId: RunId.make("run"),
          toolName: "Read",
          input: { path: "file" },
          output: "contents".repeat(20_000),
        },
        {
          ...itemBase(2),
          type: "web_search",
          results: [{ url: "https://example.com/docs", snippet: "full result".repeat(20_000) }],
        },
        {
          ...itemBase(3),
          type: "dynamic_tool",
          id: TurnItemId.make("server:conversation-import:1:item:3"),
          toolName: "inspect",
          input: {
            kind: "activity",
            summary: "Imported result",
            tone: "info",
            payload: "retained",
          },
        },
      ];
      const { store, handoff } = yield* fixture(items);
      assert.deepEqual(
        (yield* store.getContextHistoryCandidates(threadId)).map((item) => item.id),
        items.map((item) => item.id),
      );
      const sql = yield* SqlClient.SqlClient;
      const expected = [
        "Tool call: Read (arguments and result not included)",
        "Web search: https://example.com/docs (results not included)",
        'Imported result\n"retained"',
      ];
      const check = Effect.gen(function* () {
        const chosen = yield* selectContextHistory(sql, {
          handoffs: [handoff],
          budget: 8000,
          coverage: handoff.history!.coverage,
          alreadyDeliveredItemIds: new Set(),
        });
        assert.deepEqual(
          chosen.messages.map((m) => m.text),
          expected,
        );
        const estimates = new Map<TurnItemId, number>();
        yield* store.sumNativeHistoryEstimates(threadId, (item) => {
          estimates.set(item.id, item.textBytes);
          return item.textBytes;
        });
        assert.deepEqual(
          items.map(({ id }) => estimates.get(id)),
          expected.map((text) => Buffer.byteLength(text)),
        );
        let visited = 0;
        yield* store.sumNativeHistoryEstimates(threadId, () => ++visited, 1);
        assert.equal(visited, 1);
      });
      yield* check;
      const tool = items[0]!;
      const packed = yield* packFrame(Buffer.from(yield* encodeItem(tool)));
      yield* sql`UPDATE orchestration_v2_projection_turn_items
        SET payload_json=json_remove(payload_json, '$.output'), scient_packed=${packed}
        WHERE turn_item_id=${tool.id}`;
      yield* check;
    }),
  );

  it.effect(
    "matches whole-item selection while the source greatly exceeds the receiving allowance",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const items = Array.from({ length: 80 }, (_, ordinal) =>
          item(
            ordinal,
            ordinal === 40 ? "oversized ".repeat(200_000) : `${ordinal}: ${'界\\"'.repeat(400)}`,
          ),
        );
        const { handoff } = yield* fixture(items);
        assert.isUndefined(handoff.historySource?.entries);
        assert.isBelow(encodeHandoff(handoff).length, 16_000);
        const coverage = handoff.history!.coverage;
        for (const budget of [8_000, 64_000, 384_000]) {
          const actual = yield* selectContextHistory(sql, {
            handoffs: [handoff],
            budget,
            coverage,
            alreadyDeliveredItemIds: new Set(),
          });
          const expected = selectHistory({
            messages: items.map((source) => historicalMessage(source)!),
            coverage,
            budget,
          });
          assert.deepEqual(actual.messages, expected.messages);
          assert.equal(actual.context, expected.context);
          assert.equal(actual.omittedItems, expected.omittedItems);
          assert.deepEqual(actual.omittedItemIds, expected.omittedItemIds);
          assert.isAtMost(historyCost(actual.messages, actual.context), budget);
        }
      }),
  );

  it.effect(
    "verifies packed candidates even when they cannot fit and prefers both frozen versions",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const command = {
          ...itemBase(900),
          type: "command_execution" as const,
          input: "test",
          output: "界".repeat(44_000) + "passed",
        };
        const { handoff } = yield* fixture([command]);
        const read = (budget: number) =>
          selectContextHistory(sql, {
            handoffs: [handoff],
            budget,
            coverage: "Packed history",
            alreadyDeliveredItemIds: new Set(),
          });
        const raw = yield* encodeItem(command);
        const packed = yield* packFrame(Buffer.from(raw));
        yield* sql`UPDATE orchestration_v2_projection_turn_items
          SET payload_json=json_remove(payload_json, '$.output'), scient_packed=${packed}
          WHERE turn_item_id=${command.id}`;
        // The read limit applies to the full UTF-8 length, before command tail formatting.
        assert.deepEqual((yield* read(4_000)).omittedItemIds, [command.id]);
        assert.include((yield* read(80_000)).messages[0]!.text, "passed");

        // A direct rewrite must fail. Simulate pre-guard corruption by restoring the
        // stale bytes separately so the reader still has to catch the type mismatch.
        const rewrite = sql`UPDATE orchestration_v2_projection_turn_items
          SET type='dynamic_tool', payload_json=json_set(payload_json,'$.type','dynamic_tool')
          WHERE turn_item_id=${command.id}`;
        assert.isTrue(yield* Effect.isFailure(rewrite));
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET scient_packed=NULL
          WHERE turn_item_id=${command.id}`;
        yield* rewrite;
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET scient_packed=${packed}
          WHERE turn_item_id=${command.id}`;
        assert.isTrue(yield* Effect.isFailure(read(4_000)));
        const malformed = yield* packFrame(Buffer.from('{"type":"dynamic_tool",}'));
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET scient_packed=${malformed}
          WHERE turn_item_id=${command.id}`;
        assert.isTrue(yield* Effect.isFailure(read(4_000)));
        const damaged = Uint8Array.from(packed);
        damaged[5] = damaged[5]! ^ 1;
        yield* sql`UPDATE orchestration_v2_projection_turn_items
          SET type='command_execution', payload_json=json_set(payload_json,'$.type','command_execution'),
            scient_packed=${damaged} WHERE turn_item_id=${command.id}`;
        assert.isTrue(yield* Effect.isFailure(read(4_000)));

        yield* sql`INSERT INTO scient_handoff_frozen_items VALUES
          ('kept-command', ${yield* encodeItem(item(900, "handoff copy"))})`;
        yield* sql`UPDATE scient_handoff_history SET body_id='kept-command', fork_position=0,
          view_thread_id='packed-view' WHERE source_id=${handoff.historySource!.id}`;
        assert.equal((yield* read(4_000)).messages[0]?.text, "handoff copy");
        yield* sql`INSERT INTO scient_fork_frozen_items (thread_id, position, item_json)
          VALUES ('packed-view', 0, ${yield* encodeItem(item(900, "fork copy"))})`;
        assert.equal((yield* read(4_000)).messages[0]?.text, "fork copy");
      }),
  );

  it.effect("preserves summary-only text in bounded detail pages and whole delivery", () =>
    Effect.gen(function* () {
      const { store, handoff } = yield* fixture([item(0, "Summary owner")]);
      const { history: _history, historySource: _source, ...base } = handoff;
      const text = 'Unique original summary 🧪\n\\"\ud800 ' + "retained ".repeat(8_000);
      yield* store.apply({
        id: EventId.make("legacy:manual-summary"),
        type: "context-handoff.updated",
        threadId,
        occurredAt: now,
        payload: { ...base, summaryText: text },
      });
      const recorded = (yield* store.getThreadRecords(threadId, [
        "contextHandoffs",
      ])).contextHandoffs.find((candidate) => candidate.id === handoff.id)!;
      assert.equal(recorded.summaryText, "");
      assert.equal(recorded.historySource?.summaryOnly, true);
      const first = yield* store.getContextHandoffSummaryPage(threadId, handoff.id, 0, 20);
      assert.equal(first?.text, text.slice(0, 20));
      assert.equal(first?.nextTextOffset, 20);
      const next = yield* store.getContextHandoffSummaryPage(threadId, handoff.id, 20, 30);
      assert.equal(next?.text, text.slice(20, 50));
      assert.equal(
        yield* store.getContextHandoffSummaryPage(ThreadId.make("unrelated"), handoff.id, 0, 20),
        null,
      );
      const large = yield* store.resolveContextHistory({
        handoffs: [recorded],
        coverage: "Original summary",
        budget: 192_000,
        alreadyDeliveredItemIds: new Set(),
      });
      assert.isTrue(large.context.includes(text));
      const small = yield* store.resolveContextHistory({
        handoffs: [recorded],
        coverage: "Original summary",
        budget: 4_000,
        alreadyDeliveredItemIds: new Set(),
      });
      assert.notInclude(small.context, "Unique original summary");
      assert.include(
        small.context,
        `scient_handoff_summary_read({threadId:"${threadId}",contextHandoffId:"${handoff.id}"})`,
      );
    }),
  );

  it.effect("does not hide corrupt legacy message bodies behind valid source metadata", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { store, handoff } = yield* fixture([item(0, "Retained original")]);
      const { historySource: _source, ...legacy } = handoff;
      const message = historicalMessage(item(0, "Retained original"))!;
      for (const broken of [
        { ...message, text: 42 },
        { ...message, role: "system" },
        { ...message, itemId: null },
      ]) {
        yield* sql`UPDATE orchestration_v2_projection_context_handoffs SET payload_json =
          json_set(${encodeHandoff(legacy)}, '$.history.messages', json(${JSON.stringify([broken])}))
          WHERE context_handoff_id = ${handoff.id}`;
        yield* sql`INSERT OR REPLACE INTO scient_handoff_legacy_sources (source_id, payload_json)
          SELECT 'legacy-projection:' || context_handoff_id, payload_json
          FROM orchestration_v2_projection_context_handoffs WHERE context_handoff_id = ${handoff.id}`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), [threadId]);
        const compact = (yield* store.getThreadRecords(threadId, [
          "contextHandoffs",
        ])).contextHandoffs.find((candidate) => candidate.id === handoff.id)!;
        assert.equal(
          (yield* Effect.exit(
            store.resolveContextHistory({
              handoffs: [compact],
              budget: 64_000,
              coverage: "Recovery",
              alreadyDeliveredItemIds: new Set(),
            }),
          ))._tag,
          "Failure",
        );
      }
    }),
  );

  it.effect("records a legacy body's shape once and still detects a changed body", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { handoff } = yield* fixture([item(0, "Retained original")]);
      const { historySource: _source, ...legacy } = handoff;
      const message = historicalMessage(item(0, "Retained original"))!;
      yield* sql`UPDATE orchestration_v2_projection_context_handoffs SET payload_json =
        json_set(${encodeHandoff(legacy)}, '$.history.messages', json(${JSON.stringify([message])}))
        WHERE context_handoff_id = ${handoff.id}`;
      yield* sql`INSERT OR REPLACE INTO scient_handoff_legacy_sources (source_id, payload_json)
        SELECT 'legacy-projection:' || context_handoff_id, payload_json
        FROM orchestration_v2_projection_context_handoffs WHERE context_handoff_id = ${handoff.id}`;
      const recorded = () =>
        sql<{
          readonly shape_json: string | null;
        }>`SELECT shape_json FROM scient_handoff_legacy_sources
          WHERE source_id = ${`legacy-projection:${handoff.id}`}`.pipe(
          Effect.map((rows) => rows[0]?.shape_json ?? null),
        );

      const sourceId = ContextHandoffId.make(`legacy-projection:${handoff.id}`);
      const readable = () => isLegacyContextHistoryReadable(sql, sourceId, 1, false);
      assert.isTrue(yield* readable());
      const first = yield* recorded();
      assert.isNotNull(first);
      assert.isTrue(yield* readable());
      assert.strictEqual(yield* recorded(), first);

      for (const changed of ['{"summaryText":"Replaced body"}', '{"summaryText":']) {
        yield* sql`UPDATE scient_handoff_legacy_sources SET payload_json = ${changed}
          WHERE source_id = ${`legacy-projection:${handoff.id}`}`;
        assert.isFalse(yield* readable());
      }
      // Invalid JSON is never recorded; the last recorded shape belongs to the replaced body.
      assert.notStrictEqual(yield* recorded(), first);
      assert.include((yield* recorded())!, '"messagesArray":0');
    }),
  );

  it.effect("rejects a summary-only source whose JSON is corrupt after its summary field", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { store, handoff } = yield* fixture([item(0, "Original")]);
      const { history: _history, historySource: _source, ...manual } = handoff;
      const id = ContextHandoffId.make("corrupt-summary-only");
      yield* store.apply({
        id: EventId.make("corrupt-summary-created"),
        type: "context-handoff.updated",
        threadId,
        occurredAt: now,
        payload: { ...manual, id, summaryText: "Authored retained summary" },
      });
      const retained = (yield* store.getThreadRecords(threadId, [
        "contextHandoffs",
      ])).contextHandoffs.find((candidate) => candidate.id === id)!;
      yield* sql`UPDATE scient_handoff_legacy_sources
        SET payload_json = ${'{"summaryText":"Text from an incomplete source"'}
        WHERE source_id = ${retained.historySource!.id}`;
      const outcome = yield* Effect.exit(
        store.resolveContextHistory({
          handoffs: [retained],
          budget: 4_000,
          coverage: "Summary recovery",
          alreadyDeliveredItemIds: new Set(),
        }),
      );
      assert.equal(outcome._tag, "Failure");
    }),
  );

  it.effect(
    "shares one frozen body across pending sources and spends one deduplicated allowance",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const original = item(90, "Original shared constraint");
        assert.ok(original.type === "user_message");
        const { store, handoff } = yield* fixture([original]);
        const secondId = ContextHandoffId.make(`${handoff.id}:second`);
        yield* store.apply({
          id: EventId.make("second-source"),
          type: "context-handoff.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...handoff,
            id: secondId,
            historySource: {
              id: secondId,
              itemCount: 1,
              entries: [{ threadId, itemId: original.id }],
            },
          },
        });
        yield* store.apply({
          id: EventId.make("shared-source-edit"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: { ...original, text: "Later edited constraint" },
        });
        const handoffs = (yield* store.getThreadRecords(threadId, [
          "contextHandoffs",
        ])).contextHandoffs.filter(
          (candidate) => candidate.id === handoff.id || candidate.id === secondId,
        );
        const selected = yield* store.resolveContextHistory({
          handoffs,
          coverage: "Shared history",
          budget: 4_000,
          alreadyDeliveredItemIds: new Set(),
        });
        assert.deepEqual(
          selected.messages.map((message) => message.text),
          ["Original shared constraint"],
        );
        assert.isAtMost(historyCost(selected.messages, selected.context), 4_000);
        assert.deepEqual([...selected.itemIdsByHandoff.get(handoff.id)!], [original.id]);
        assert.deepEqual([...selected.itemIdsByHandoff.get(secondId)!], [original.id]);
        const frozen = yield* sql<{ readonly count: number; readonly bodies: number }>`
        SELECT COUNT(*) AS count, COUNT(DISTINCT body_id) AS bodies FROM scient_handoff_history
        WHERE source_id IN (${handoff.historySource!.id}, ${secondId})`;
        assert.deepEqual(frozen[0], { count: 2, bodies: 1 });
        const repeated = yield* store.resolveContextHistory({
          handoffs,
          coverage: "Shared history",
          budget: 4_000,
          alreadyDeliveredItemIds: new Set([original.id]),
        });
        assert.deepEqual(repeated.messages, []);
        assert.equal(repeated.omittedItems, 0);
      }),
  );

  it.effect(
    "ignores queued and never-started legacy resets but honors a started cancellation",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const prompts = [0, 3, 6, 9].map((ordinal, index) => {
          const row = item(ordinal, "prompt " + index);
          assert.ok(row.type === "user_message");
          return { ...row, runId: RunId.make("legacy-" + index), freshContext: true as const };
        });
        const { store } = yield* fixture(prompts);
        const view = ThreadId.make("cancelled-view");
        for (const [position, row] of prompts.entries()) {
          const status = position === 0 ? "completed" : position === 1 ? "cancelled" : "queued";
          yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
          VALUES (${row.runId},${threadId},${position + 1},'codex',${status},'now','{"startedAt":null}')`;
          yield* sql`INSERT INTO scient_fork_history
          (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
          VALUES (${view}, ${position}, ${threadId}, ${row.id}, 'user_message', NULL, 1, 1)`;
        }
        const visibleIds = store
          .getForkHistoryItems(view)
          .pipe(Effect.map((rows) => rows.map((row) => row.id)));
        assert.deepEqual(
          yield* visibleIds,
          prompts.map((row) => row.id),
        );
        yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json='{"startedAt":"2026-10-10T10:10:10Z"}' WHERE run_id='legacy-1'`;
        assert.deepEqual(
          yield* visibleIds,
          prompts.slice(1).map((row) => row.id),
        );
      }),
  );

  it.effect("restricts already captured fork positions and their local copies after a clear", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const old = item(90, "Cleared local copy");
      const prompt = item(93, "After reset");
      assert.ok(prompt.type === "user_message");
      const reset = { ...prompt, freshContext: true };
      const { store, handoff } = yield* fixture([old, reset]);
      for (const [position, row] of [old, reset].entries()) {
        yield* sql`INSERT INTO scient_fork_history
          (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
          VALUES (${threadId}, ${position}, ${threadId}, ${row.id}, 'user_message', NULL, 1, 1)`;
      }
      const extra = item(96, "Other local item");
      const history = yield* store.getForkHistoryItems(threadId, [old, reset, extra]);
      assert.deepEqual(
        history.map((row) => row.id),
        [reset.id, extra.id],
      );
      const id = ContextHandoffId.make(`${handoff.id}:pending`);
      yield* store.apply({
        id: EventId.make("pending-before-clear"),
        type: "context-handoff.updated",
        threadId,
        occurredAt: now,
        payload: {
          ...handoff,
          id,
          historySource: {
            id,
            itemCount: 2,
            entries: [old, reset].map((row, forkPosition) => ({
              threadId,
              itemId: row.id,
              forkPosition,
            })),
          },
        },
      });
      const saved = (yield* store.getThreadRecords(threadId, [
        "contextHandoffs",
      ])).contextHandoffs.find((candidate) => candidate.id === id)!;
      const selected = yield* store.resolveContextHistory({
        handoffs: [saved],
        coverage: "Existing fork",
        budget: 4000,
        alreadyDeliveredItemIds: new Set(),
      });
      assert.deepEqual(
        selected.messages.map((row) => row.text),
        ["After reset"],
      );
      const { historySource: _source, history: _history, ...base } = handoff;
      const messages = [old, reset, extra].map((row) => historicalMessage(row)!);
      const legacy = {
        ...base,
        id: ContextHandoffId.make("legacy-pending"),
        history: { messages, coverage: "Legacy", omittedItemIds: [], omittedItems: 0 },
      };
      const summary = {
        ...base,
        id: ContextHandoffId.make("legacy-summary"),
        summaryText: "Cleared local copy",
      };
      for (const payload of [legacy, summary])
        yield* store.apply({
          id: EventId.make(`saved:${payload.id}`),
          type: "context-handoff.updated",
          threadId,
          occurredAt: now,
          payload,
        });
      const archived = (yield* store.getThreadRecords(threadId, [
        "contextHandoffs",
      ])).contextHandoffs.filter((row) => row.id === legacy.id || row.id === summary.id);
      assert.lengthOf(archived, 2);
      const verify = Effect.fn(function* (handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>) {
        const result = yield* store.resolveContextHistory({
          handoffs,
          coverage: "Existing fork",
          budget: 4000,
          alreadyDeliveredItemIds: new Set(),
        });
        assert.deepEqual(
          result.messages.map((row) => row.text),
          ["After reset", "Other local item"],
        );
        assert.notInclude(result.context, "Cleared local copy");
      });
      yield* verify([legacy]);
      yield* verify(archived);
      yield* shareLegacyContextHistories(sql, Effect.void);
      for (const row of archived)
        assert.deepEqual(
          yield* sql`SELECT 1 AS shared FROM scient_handoff_shared_sources
          WHERE source_id=${row.historySource!.id}`,
          [{ shared: 1 }],
        );
      yield* verify(archived);
      assert.equal(
        (yield* store.getContextHandoffSummaryPage(threadId, summary.id, 0, 100))?.text,
        summary.summaryText,
      );
    }),
  );

  it.effect(
    "captures the exact frozen fork position when one item has more than one saved version",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const original = item(93, "Canonical current text");
        assert.ok(original.type === "user_message");
        const { store, handoff } = yield* fixture([original]);
        const view = ThreadId.make("saved-view");
        for (const position of [0, 1]) {
          yield* sql`INSERT INTO scient_fork_history
          (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
          VALUES (${view}, ${position}, ${threadId}, ${original.id}, 'user_message', NULL, 1, 1)`;
          yield* sql`INSERT INTO scient_fork_frozen_items (thread_id, position, item_json, message_json)
          VALUES (${view}, ${position}, ${yield* encodeItem({ ...original, text: `Frozen version ${position}` })}, NULL)`;
        }
        const candidates = yield* store.getContextHistoryCandidates(view);
        assert.deepEqual(
          candidates.map((candidate) => candidate.forkPosition),
          [0, 1],
        );
        const sourceId = ContextHandoffId.make(`${handoff.id}:position`);
        yield* store.apply({
          id: EventId.make("exact-position-source"),
          type: "context-handoff.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...handoff,
            id: sourceId,
            historySource: {
              id: sourceId,
              itemCount: 1,
              entries: [{ threadId: view, itemId: original.id, forkPosition: 1 }],
            },
          },
        });
        const saved = (yield* store.getThreadRecords(threadId, [
          "contextHandoffs",
        ])).contextHandoffs.find((candidate) => candidate.id === sourceId)!;
        const selected = yield* store.resolveContextHistory({
          handoffs: [saved],
          coverage: "Exact frozen position",
          budget: 4_000,
          alreadyDeliveredItemIds: new Set(),
        });
        assert.deepEqual(
          selected.messages.map((message) => message.text),
          ["Frozen version 1"],
        );
        assert.equal(selected.messages[0]?.threadId, view);
      }),
  );

  it.effect(
    "reads an inherited summary from its frozen version after the parent's summary changes",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const base = item(96, "Summary version fixture");
        assert.ok(base.type === "user_message");
        const { store, handoff } = yield* fixture([base]);
        const view = ThreadId.make("summary-version-view");
        const saved = {
          ...base,
          type: "handoff" as const,
          contextHandoffId: handoff.id,
          fromProviderThreadIds: [],
          toProviderThreadId: target,
          fromProviderInstanceIds: [],
          toProviderInstanceId: instance,
          strategy: "manual_context" as const,
          summary: "Frozen original summary 🧪",
        };
        yield* sql`INSERT INTO scient_fork_history
        (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
        VALUES (${view}, 0, ${threadId}, ${base.id}, 'handoff', NULL, 0, 0)`;
        yield* sql`INSERT INTO scient_fork_frozen_items (thread_id, position, item_json, message_json)
        VALUES (${view}, 0, ${yield* encodeItem(saved)}, NULL)`;
        const { history: _history, historySource: _source, ...manual } = handoff;
        yield* store.apply({
          id: EventId.make("parent-summary-changed"),
          type: "context-handoff.updated",
          threadId,
          occurredAt: now,
          payload: { ...manual, summaryText: "Later parent summary" },
        });
        const inherited = yield* store.getContextHandoffSummaryPage(view, handoff.id, 0, 64);
        assert.equal(inherited?.text, saved.summary);
        assert.equal(inherited?.textBytes, Buffer.byteLength(saved.summary));
        assert.equal(
          (yield* store.getContextHandoffSummaryPage(threadId, handoff.id, 0, 64))?.text,
          "Later parent summary",
        );
      }),
  );

  it.effect(
    "keeps a handoff's history and summary through a delivery update without its body",
    () =>
      Effect.gen(function* () {
        const { store, handoff } = yield* fixture([item(97, "Use dataset A.")]);
        const stored = Effect.map(
          store.getThreadRecords(threadId, ["contextHandoffs"]),
          ({ contextHandoffs }) =>
            contextHandoffs.find((candidate) => candidate.id === handoff.id)!,
        );
        yield* store.apply({
          id: EventId.make("saved-with-summary"),
          type: "context-handoff.updated",
          threadId,
          occurredAt: now,
          payload: { ...handoff, summaryText: "Saved summary" },
        });
        const before = yield* stored;
        assert.isDefined(before.historySource);
        const { history: _history, historySource: _source, ...record } = before;
        yield* store.apply({
          id: EventId.make("delivered-without-body"),
          type: "context-handoff.updated",
          threadId,
          occurredAt: now,
          payload: { ...record, status: "superseded", summaryText: "", bodyOmitted: true },
        });
        assert.deepEqual(yield* stored, { ...before, status: "superseded" });
      }),
  );

  it.effect("matches eager prompts and receipts through a refused send and retry", () =>
    Effect.gen(function* () {
      const items: OrchestrationV2TurnItem[] = [
        item(600, "Use dataset A."),
        item(601, "Already delivered"),
        {
          ...itemBase(602),
          type: "command_execution",
          input: "check",
          output: "failed".repeat(300),
          exitCode: 1,
        },
        { ...itemBase(603), type: "file_change", fileName: "analysis.ts" },
        {
          ...itemBase(604),
          type: "dynamic_tool",
          id: TurnItemId.make("server:conversation-import:1:item:604"),
          toolName: "inspect",
          input: { kind: "activity", summary: "Imported result", tone: "info", payload: "🧪" },
        },
        {
          ...itemBase(605),
          type: "user_input_request",
          requestId: RuntimeRequestId.make("dataset"),
          questions: [{ id: "q", header: "Data", question: "Which dataset?", options: [] }],
          questionAnswer: {
            requestId: "dataset",
            answers: { q: "B" },
            attachmentsByQuestionId: {},
          },
        },
        item(606, "Correction /goal use dataset B."),
        {
          ...itemBase(607),
          type: "command_execution",
          input: "check",
          output: "passed",
          exitCode: 0,
        },
        item(608, "Which chart should I keep?"),
      ];
      const { store, handoff } = yield* fixture(items);
      const { historySource: _source, ...base } = handoff;
      const prior = TurnItemId.make("prior-omission");
      const history = { ...handoff.history!, omittedItems: 1, omittedItemIds: [prior] };
      const eager = {
        ...base,
        history: { ...history, messages: items.map((source) => historicalMessage(source)!) },
      };
      const deferred = { ...handoff, history };
      const run = (budget: number, lazy: boolean) =>
        Effect.gen(function* () {
          const receipts: Array<OrchestrationV2ContextHandoff["delivery"]> = [];
          const offers: Array<ProviderAdapter.ProviderAdapterHistoricalContext> = [];
          const send = () =>
            deliverContextHandoffs({
              handoffs: [lazy ? deferred : eager],
              providerThread: providerThread(handoff.id),
              budget,
              alreadyDeliveredItemIds: new Set([items[1]!.id]),
              ...(lazy ? { resolveHistory: store.resolveContextHistory } : {}),
              inject: (offer) =>
                Effect.sync(() => {
                  offers.push(offer);
                  return false;
                }),
              persist: (updated) =>
                Effect.sync(() => {
                  receipts.push(updated.delivery);
                }),
            });
          const refused = yield* send();
          yield* refused.unsent;
          const retried = yield* send();
          yield* retried.delivered;
          assert.equal(refused.context, retried.context);
          assert.deepEqual(offers[0], offers[1]);
          assert.deepEqual(
            receipts.map((entry) => entry?.status),
            ["pending", undefined, "pending", "inline"],
          );
          return { context: retried.context, receipts, offer: offers[0]! };
        });
      for (const budget of [3_000, 16_000]) {
        const expected = yield* run(budget, false);
        const actual = yield* run(budget, true);
        assert.deepEqual(actual, expected);
        assert.isAtMost(historyCost(actual.offer.messages, actual.offer.context), budget);
        assert.include(actual.context, "Correction /\u2060goal use dataset B.");
        assert.include(actual.context, "Which chart should I keep?");
        assert.include(actual.context, "passed");
        assert.include(actual.context, "analysis.ts");
        assert.notInclude(actual.context, "Already delivered");
        assert.deepEqual(
          actual.receipts.at(-1)?.itemIds,
          actual.offer.messages.map((m) => m.itemId),
        );
        assert.deepEqual(
          actual.receipts.at(-1)?.omittedItemIds,
          items
            .filter(
              (source) =>
                source !== items[1] && !actual.offer.messages.some((m) => m.itemId === source.id),
            )
            .map((source) => source.id),
        );
        if (budget === 16_000) {
          assert.include(actual.context, "Answer: B");
          assert.include(actual.context, "Imported result");
          assert.include(actual.context, "failed");
        } else assert.notInclude(actual.context, "failed");
      }
    }),
  );

  it.effect(
    "freezes the captured body before an ancestor rewrite and keeps delivery updates small",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const original = item(0, `Keep the original ${"🧪".repeat(40_000)}`);
        const { store, handoff } = yield* fixture([original]);
        yield* store.apply({
          id: EventId.make("rewrite"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: item(0, "Edited later"),
        });
        const delivered: Array<string> = [];
        const result = yield* deliverContextHandoffs({
          handoffs: [handoff],
          providerThread: providerThread(handoff.id),
          budget: 384_000,
          alreadyDeliveredItemIds: new Set(),
          resolveHistory: (input) => selectContextHistory(sql, input),
          persist: (updated) =>
            Effect.gen(function* () {
              assert.isBelow(encodeHandoff(updated).length, 16_000);
              delivered.push(updated.delivery?.status ?? "ready");
              yield* store.apply({
                id: EventId.make(`status:${delivered.length}`),
                type: "context-handoff.updated",
                threadId,
                occurredAt: now,
                payload: updated,
              });
            }),
        });
        assert.include(result.context, original.type === "user_message" ? original.text : "");
        assert.notInclude(result.context, "Edited later");
        assert.deepEqual(delivered, []);
        yield* result.offered;
        yield* result.delivered;
        assert.deepEqual(delivered, ["pending", "inline"]);
        const kept = yield* sql<{
          readonly count: number;
        }>`SELECT COUNT(*) AS count FROM scient_handoff_history WHERE source_id = ${handoff.historySource!.id} AND body_id IS NOT NULL`;
        assert.equal(kept[0]!.count, 1);
      }),
  );

  it.effect("rebuilds the captured later version without freezing earlier streamed updates", () =>
    Effect.gen(function* () {
      const earlier = item(99, "Earlier streamed version");
      assert.ok(earlier.type === "user_message");
      const captured = { ...earlier, text: "Captured later version" };
      const { store, handoff } = yield* fixture([captured]);
      const events = yield* EventStore.EventStoreV2;
      yield* events.append({
        events: [
          {
            id: EventId.make("rebuild:thread"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: yield* store.getThread(threadId),
          },
          {
            id: EventId.make("rebuild:earlier"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: earlier,
          },
          {
            id: EventId.make("rebuild:later"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: captured,
          },
          {
            id: EventId.make("rebuild:captured"),
            type: "context-handoff.updated",
            threadId,
            occurredAt: now,
            payload: {
              ...handoff,
              historySource: {
                ...handoff.historySource!,
                entries: [{ threadId, itemId: captured.id }],
              },
            },
          },
        ],
      });
      const read = () =>
        store.resolveContextHistory({
          handoffs: [handoff],
          coverage: "Captured version",
          budget: 4_000,
          alreadyDeliveredItemIds: new Set(),
        });
      assert.equal((yield* read()).messages[0]?.text, captured.text);
      assert.isTrue((yield* (yield* ProjectionReplay.ProjectionReplay).rebuild).valid);
      assert.equal((yield* read()).messages[0]?.text, captured.text);
      const later = {
        id: EventId.make("rebuild:changed-after-capture"),
        type: "turn-item.updated" as const,
        threadId,
        occurredAt: now,
        payload: { ...captured, text: "Changed after capture" },
      };
      yield* events.append({ events: [later] });
      yield* store.apply(later);
      for (const _repeat of [0, 1]) {
        assert.isTrue((yield* (yield* ProjectionReplay.ProjectionReplay).rebuild).valid);
        assert.equal((yield* read()).messages[0]?.text, captured.text);
      }
      const sql = yield* SqlClient.SqlClient;
      const bodies = yield* sql<{
        readonly count: number;
      }>`SELECT COUNT(*) AS count FROM scient_handoff_frozen_items
        WHERE body_id = 'before:rebuild:changed-after-capture'`;
      assert.equal(bodies[0]!.count, 1);
    }),
  );

  it.effect(
    "resolves pasted text against the receiving server when it selects deferred history",
    () =>
      Effect.gen(function* () {
        const message = item(201, "Read this.");
        assert.ok(message.type === "user_message");
        const { store, handoff } = yield* fixture([
          {
            ...message,
            attachments: [
              {
                type: "file",
                id: ChatAttachmentId.make("paste"),
                name: "pasted-text.txt",
                mimeType: "text/plain",
                sizeBytes: 16,
                source: { _tag: "pasted-text" },
              },
            ],
          },
        ]);
        const read = yield* store.resolveContextHistory({
          handoffs: [handoff],
          coverage: "Pasted text",
          budget: 8_000,
          alreadyDeliveredItemIds: new Set(),
          attachmentsDir: process.cwd(),
        });
        assert.include(read.messages[0]!.text, '[Pasted text: {"path":');
        assert.include(read.messages[0]!.text, 'paste.txt"}]');
      }),
  );

  it.effect("names where the agent reads a cited reply in deferred history", () =>
    Effect.gen(function* () {
      const answer = item(200, "Detailed plan.");
      const asked = item(
        201,
        "[Plan](t3-context://v1/response/plan) Use that. [Shell](t3-context://v1/terminal/log)",
      );
      assert.ok(answer.type === "assistant_message" && asked.type === "user_message");
      const record = {
        version: 1,
        kind: "response",
        contextId: ComposerContextId.make("plan"),
        label: "Plan",
        itemId: answer.id,
        citation: {
          version: 1,
          environmentId: EnvironmentId.make("local"),
          threadId,
          messageId: MessageId.make("message:200"),
          text: "Detailed plan.",
          start: 0,
          end: 14,
          prefix: "",
          suffix: "",
        },
      } as const;
      const terminal = {
        version: 1,
        kind: "terminal",
        contextId: ComposerContextId.make("log"),
        label: "Shell",
        terminalId: "shell",
        terminalLabel: "Shell",
        lineStart: 1,
        lineEnd: 1,
        text: "/goal keep this inert",
      } as const;
      const reply = { ...asked, context: { version: 1, records: [record, terminal] } as const };
      const { store, handoff } = yield* fixture([answer, reply]);
      assert.deepEqual(handoff.history?.messages, []);
      const read = yield* store.resolveContextHistory({
        handoffs: [handoff],
        coverage: "Reply sources",
        budget: 8_000,
        alreadyDeliveredItemIds: new Set(),
      });
      assert.equal(
        read.messages[1]?.attachedExcerpts,
        "[Terminal log Shell lines 1-1]\n/\u2060goal keep this inert",
      );
      assert.deepEqual(
        read.messages.map((message) => message.text),
        [
          answer.text,
          `${reply.text}\n[Reply plan: scient_thread_inspect({"threadId":"${threadId}","environmentId":"local","itemId":"${answer.id}"})]`,
        ],
      );
    }),
  );
});

const fileHandoffLayer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "scient-handoff-" });
    return handoffDatabase(path.join(directory, "statev2.sqlite"));
  }),
);

const handoffDatabase = (filename: string) =>
  Layer.mergeAll(
    ProjectionStore.layer.pipe(Layer.provideMerge(layerFromMigratedPath(filename))),
    ContextHandoffService.layer.pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "scient-handoff-" })),
      Layer.provide(NodeServices.layer),
      Layer.provide(IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom))),
    ),
  );

it.effect("reopens overlapping full and delta handoffs and records delivery once per owner", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "scient-retry-" });
    const open = () => handoffDatabase(path.join(directory, "retry.sqlite"));
    const items = [
      item(0, "/clear Earlier question"),
      item(1, "Shared answer"),
      item(2, "Last detail"),
    ];
    const delta = ContextHandoffId.make("retry-delta");
    const full = yield* Effect.gen(function* () {
      const { store, handoff } = yield* fixture(items);
      yield* store.apply({
        id: EventId.make("delta"),
        type: "context-handoff.updated",
        threadId,
        occurredAt: now,
        payload: {
          ...handoff,
          id: delta,
          strategy: "delta_since_target_last_seen",
          historySource: {
            id: delta,
            itemCount: 2,
            entries: items.slice(1).map(({ id }) => ({ threadId, itemId: id })),
          },
        },
      });
      return handoff.id;
    }).pipe(Effect.provide(open()));
    // Simulate a restart before delivery, then a refused prompt and a successful retry.
    yield* Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const read = () =>
        store
          .getThreadRecords(threadId, ["contextHandoffs"])
          .pipe(Effect.map((r) => r.contextHandoffs));
      let sequence = 0;
      const send = () =>
        Effect.gen(function* () {
          const handoffs = yield* read();
          return yield* deliverContextHandoffs({
            handoffs,
            providerThread: providerThread(full),
            budget: 16_000,
            alreadyDeliveredItemIds: new Set(),
            resolveHistory: store.resolveContextHistory,
            persist: (payload) =>
              store.apply({
                id: EventId.make(`delivery:${sequence++}`),
                type: "context-handoff.updated",
                threadId,
                occurredAt: now,
                payload,
              }),
          });
        });
      const refused = yield* send();
      yield* refused.unsent;
      const retry = yield* send();
      assert.equal(retry.context, refused.context);
      assert.include(retry.context, "/\u2060clear Earlier question");
      assert.match(retry.context, /Earlier question[\s\S]*Shared answer[\s\S]*Last detail/);
      assert.equal(retry.context.split("Shared answer").length, 2);
      yield* retry.delivered;
      const saved = yield* read();
      for (const id of [full, delta]) {
        const receipt = saved.find((h) => h.id === id)?.delivery;
        assert.equal(receipt?.status, "inline");
        assert.deepEqual(
          receipt?.itemIds,
          items.slice(id === full ? 0 : 1).map((i) => i.id),
        );
      }
      assert.equal((yield* send()).context, "");
    }).pipe(Effect.provide(open()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const observePages =
  (pages: number[][]): Statement.Transformer =>
  (statement) => {
    const [query, params] = statement.compile();
    if (query.includes("scient_read_turn_items") && query.includes("AS requested")) {
      const rows = JSON.parse(String(params[0])) as Array<{ bytes: number }>;
      pages.push(rows.map((r) => r.bytes));
    }
    return Effect.succeed(statement);
  };

it.effect("bounds body reads across budgets without dropping earlier messages that still fit", () =>
  Effect.gen(function* () {
    const items = Array.from({ length: 540 }, (_, i) => ({
      ...item(i, i === 4 ? "a" : "A moderately sized message with a newline.\n".repeat(2)),
      id: TurnItemId.make(`item:01K7W6MFWZ9NBMX6JSF09RD${String(i).padStart(3, "0")}`),
      runId: RunId.make("e797e69c-7a72-4f1b-a644-5e045b637418"),
      providerThreadId: ProviderThreadId.make("9c252173-97b0-4311-b75c-13c67390909c"),
    }));
    const { store, handoff } = yield* fixture(items);
    const coverage = "Earlier history";
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE scient_handoff_history SET run_status = 'completed' WHERE source_id = ${handoff.id}`;
    const messages = items.map((i) => ({ ...historicalMessage(i)!, runStatus: "completed" }));
    let includedShort = false;
    for (let budget = 3000; budget <= 3500; budget += 25) {
      const pages: number[][] = [];
      const result = yield* store
        .resolveContextHistory({
          handoffs: [handoff],
          budget,
          coverage,
          alreadyDeliveredItemIds: new Set(),
        })
        .pipe(Effect.provideService(Statement.CurrentTransformer, observePages(pages)));
      const expected = selectHistory({ messages, budget, coverage });
      assert.deepEqual(result.messages, expected.messages);
      assert.deepEqual(result.omittedItemIds, expected.omittedItemIds);
      assert.equal(result.context, expected.context);
      includedShort ||= result.messages.some((m) => m.itemId === items[4]!.id);
      assert.isAtLeast(pages.length, 1);
      assert.isAtMost(pages.length, 2, `read too many pages at budget ${budget}`);
    }
    assert.isTrue(includedShort);
  }).pipe(Effect.provide(TestLayer)),
);

it.effect(
  "reads eligible oversized bodies alone and limits ordinary pages by bytes and count",
  () =>
    Effect.gen(function* () {
      const items = Array.from({ length: 190 }, (_, i) =>
        item(
          i,
          i === 187 ? "x".repeat(600 * 1024) : i % 9 === 0 ? "x".repeat(100_000) : "item " + i,
        ),
      );
      const { store, handoff } = yield* fixture(items);
      const pages: number[][] = [];
      const coverage = "Earlier history";
      const budget = 3_000_000;
      const result = yield* store
        .resolveContextHistory({
          handoffs: [handoff],
          budget,
          coverage,
          alreadyDeliveredItemIds: new Set(),
        })
        .pipe(Effect.provideService(Statement.CurrentTransformer, observePages(pages)));
      const expected = selectHistory({
        messages: items.map((i) => historicalMessage(i)!),
        budget,
        coverage,
      });
      assert.deepEqual(result.messages, expected.messages);
      assert.lengthOf(result.messages, items.length);
      assert.isTrue(pages.some((page) => page.some((size) => size > 512 * 1024)));
      assert.isTrue(
        pages.some((page) => page.reduce((a, b) => a + b, 0) > 490_000 && page.length > 1),
      );
      for (const page of pages) {
        assert.isAtMost(page.length, 64);
        if (page.length > 1)
          assert.isAtMost(
            page.reduce((a, b) => a + b, 0),
            512 * 1024,
          );
      }
    }).pipe(Effect.provide(TestLayer)),
);

it.effect("keeps the user's instruction ahead of a usage-limit resume in captured history", () =>
  Effect.gen(function* () {
    const first = RunId.make("limited");
    const resumed = RunId.make("resumed");
    const items = [
      { ...item(0, "Rename the parser module"), runId: first },
      { ...item(1, "Working on it. ".repeat(20)), runId: first },
      { ...item(3, "Continue"), runId: resumed },
      { ...item(4, "Renamed. ".repeat(20)), runId: resumed },
    ];
    const { store, handoff } = yield* fixture(items);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE scient_handoff_history SET run_status = 'completed' WHERE source_id = ${handoff.id}`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) VALUES
      (${first}, ${threadId}, 1, 'codex', 'completed', 'now', ${JSON.stringify({ userMessageId: "message:0" })}),
      (${resumed}, ${threadId}, 2, 'codex', 'completed', 'now',
        ${JSON.stringify({ userMessageId: "message:3", usageLimitContinuationOfRunId: first })})`;
    const coverage = "Earlier history";
    const messages = items.map((source) => ({
      ...historicalMessage(source)!,
      runStatus: "completed",
      ...(source.id === items[2]!.id ? { usageLimitResume: true } : {}),
    }));
    // Room for one short user message after the history's reservations: the instruction.
    const budget = historyCost(messages.slice(0, 1), coverage) + 400;
    const result = yield* store.resolveContextHistory({
      handoffs: [handoff],
      budget,
      coverage,
      alreadyDeliveredItemIds: new Set(),
    });
    const expected = selectHistory({ messages, budget, coverage });
    assert.deepEqual(result.messages, expected.messages);
    const kept = result.messages.map((message) => message.itemId);
    assert.include(kept, items[0]!.id);
    assert.notInclude(kept, items[2]!.id);
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("keeps the user's instruction ahead of a bare /compact in captured history", () =>
  Effect.gen(function* () {
    const items = [
      item(0, "Rename the parser module"),
      item(1, "Working on it. ".repeat(20)),
      item(3, "/compact"),
      item(4, "Compacted. ".repeat(20)),
    ];
    const { store, handoff } = yield* fixture(items);
    const coverage = "Earlier history";
    const messages = items.map((source) => historicalMessage(source)!);
    // Room for one short user message after the history's reservations: the instruction.
    const budget = historyCost(messages.slice(0, 1), coverage) + 400;
    const result = yield* store.resolveContextHistory({
      handoffs: [handoff],
      budget,
      coverage,
      alreadyDeliveredItemIds: new Set(),
    });
    assert.deepEqual(result.messages, selectHistory({ messages, budget, coverage }).messages);
    const kept = result.messages.map((message) => message.itemId);
    assert.include(kept, items[0]!.id);
    assert.notInclude(kept, items[2]!.id);
  }).pipe(Effect.provide(TestLayer)),
);

it.effect(
  "keeps the usage-limit resume mark in a stored inline handoff, before and after sharing",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { store, handoff } = yield* fixture([item(0, "Summary owner")]);
      const { history: _history, historySource: _source, ...base } = handoff;
      const coverage = "Earlier history";
      const resume = {
        ...historicalMessage(item(3, "Continue where you left off."))!,
        usageLimitResume: true,
      };
      const messages = [
        historicalMessage(item(0, "Rename the parser module"))!,
        historicalMessage(item(1, "Working on it. ".repeat(20)))!,
        resume,
        historicalMessage(item(4, "Renamed. ".repeat(20)))!,
      ];
      const inlineId = ContextHandoffId.make("inline-resume");
      yield* store.apply({
        id: EventId.make("inline-resume"),
        type: "context-handoff.updated",
        threadId,
        occurredAt: now,
        payload: { ...base, id: inlineId, history: { coverage, messages, omittedItems: 0 } },
      });
      // Room for one short user message after the history's reservations.
      const budget = historyCost(messages.slice(0, 1), coverage) + 400;
      const expected = selectHistory({ messages, budget, coverage });
      assert.deepEqual(
        expected.messages.map((message) => message.itemId),
        [messages[0]!.itemId],
      );
      const select = Effect.gen(function* () {
        const reloaded = (yield* store.getThreadRecords(threadId, [
          "contextHandoffs",
        ])).contextHandoffs.find((candidate) => candidate.id === inlineId)!;
        assert.isDefined(reloaded.historySource);
        return yield* store.resolveContextHistory({
          handoffs: [reloaded],
          budget,
          coverage,
          alreadyDeliveredItemIds: new Set(),
        });
      });

      // Stored inline: the legacy message index carries the mark.
      const stored = yield* select;
      assert.deepEqual(stored.messages, expected.messages);
      assert.deepEqual(stored.omittedItemIds, expected.omittedItemIds);
      assert.notInclude(
        stored.messages.map((message) => message.itemId),
        resume.itemId,
      );

      // Shared bodies: the index reads the mark from each stored body.
      assert.equal((yield* shareLegacyContextHistories(sql, Effect.void)).converted, 1);
      const shared = yield* select;
      assert.deepEqual(shared.messages, expected.messages);
      assert.deepEqual(shared.omittedItemIds, expected.omittedItemIds);
    }).pipe(Effect.provide(TestLayer)),
);

it.effect("never packs a usage-limit resume body, so its mark stays readable", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { store, handoff } = yield* fixture([item(0, "Summary owner")]);
    const { history: _history, historySource: _source, ...base } = handoff;
    const coverage = "Earlier history";
    const long = "Continue where you left off. ".repeat(300);
    const resume = { ...historicalMessage(item(3, long))!, usageLimitResume: true };
    const answer = historicalMessage(item(4, "Renamed. ".repeat(600)))!;
    const inlineId = ContextHandoffId.make("inline-large-resume");
    yield* store.apply({
      id: EventId.make("inline-large-resume"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: now,
      payload: {
        ...base,
        id: inlineId,
        history: { coverage, messages: [resume, answer], omittedItems: 0 },
      },
    });
    assert.equal((yield* shareLegacyContextHistories(sql, Effect.void)).converted, 1);
    while (yield* packSummaryPage(sql, Effect.void)) {}
    const bodies = yield* sql<{ readonly item_id: string; readonly stored: string }>`
      SELECT message.item_id, typeof(body.body) AS stored
      FROM scient_handoff_shared_messages AS message
      JOIN scient_history_bodies AS body ON body.hash = message.body_hash
      WHERE message.source_id = (SELECT source_id FROM scient_handoff_shared_sources
        WHERE source_id LIKE 'legacy-event:inline-large-resume')
      ORDER BY message.position`;
    // The ordinary long answer is packed; the resume stays text.
    assert.deepEqual(bodies, [
      { item_id: resume.itemId, stored: "text" },
      { item_id: answer.itemId, stored: "blob" },
    ]);
    const reloaded = (yield* store.getThreadRecords(threadId, [
      "contextHandoffs",
    ])).contextHandoffs.find((candidate) => candidate.id === inlineId)!;
    const result = yield* store.resolveContextHistory({
      handoffs: [reloaded],
      budget: 64_000,
      coverage,
      alreadyDeliveredItemIds: new Set(),
    });
    assert.deepEqual(
      result.messages,
      selectHistory({ messages: [resume, answer], budget: 64_000, coverage }).messages,
    );
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("never packs a bare /compact body, so it cannot displace the latest instruction", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { store, handoff } = yield* fixture([item(0, "Summary owner")]);
    const { history: _history, historySource: _source, ...base } = handoff;
    const coverage = "Earlier history";
    const older = historicalMessage(item(9, "Draft the release notes. ".repeat(30)))!;
    const latest = historicalMessage(item(3, "Rename the parser module. ".repeat(30)))!;
    // Padding keeps it a bare /compact while its body crosses the packing threshold.
    const compact = historicalMessage(item(6, `/compact${" ".repeat(6000)}`))!;
    assert.isTrue(compact.compactionCommand);
    const answer = historicalMessage(item(7, "Renamed. ".repeat(600)))!;
    const messages = [older, latest, compact, answer];
    const inlineId = ContextHandoffId.make("inline-large-compact");
    yield* store.apply({
      id: EventId.make("inline-large-compact"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: now,
      payload: { ...base, id: inlineId, history: { coverage, messages, omittedItems: 0 } },
    });
    assert.equal((yield* shareLegacyContextHistories(sql, Effect.void)).converted, 1);
    while (yield* packSummaryPage(sql, Effect.void)) {}
    const bodies = yield* sql<{ readonly item_id: string; readonly stored: string }>`
      SELECT message.item_id, typeof(body.body) AS stored
      FROM scient_handoff_shared_messages AS message
      JOIN scient_history_bodies AS body ON body.hash = message.body_hash
      WHERE message.source_id = (SELECT source_id FROM scient_handoff_shared_sources
        WHERE source_id LIKE 'legacy-event:inline-large-compact')
        AND message.item_id IN (${compact.itemId}, ${answer.itemId})
      ORDER BY message.position`;
    // The ordinary long answer is packed; the bare /compact stays text.
    assert.deepEqual(bodies, [
      { item_id: compact.itemId, stored: "text" },
      { item_id: answer.itemId, stored: "blob" },
    ]);
    const reloaded = (yield* store.getThreadRecords(threadId, [
      "contextHandoffs",
    ])).contextHandoffs.find((candidate) => candidate.id === inlineId)!;
    // Room for one instruction: the latest one, not the older one a lost mark would promote.
    const budget = historyCost([latest], coverage) + 400;
    const result = yield* store.resolveContextHistory({
      handoffs: [reloaded],
      budget,
      coverage,
      alreadyDeliveredItemIds: new Set(),
    });
    assert.deepEqual(result.messages, selectHistory({ messages, budget, coverage }).messages);
    const kept = result.messages.map((message) => message.itemId);
    assert.include(kept, latest.itemId);
    assert.notInclude(kept, older.itemId);
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("recovers the usage-limit resume mark of a handoff stored before the mark", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const first = RunId.make("stored-limited");
    const resumed = RunId.make("stored-resumed");
    // Long enough that packing compresses the resume body once it is shared.
    const items = [
      { ...item(0, "Rename the parser module"), runId: first },
      { ...item(1, "Working on it. ".repeat(20)), runId: first },
      { ...item(3, "Continue where you left off. ".repeat(300)), runId: resumed },
      { ...item(4, "Renamed. ".repeat(20)), runId: resumed },
    ];
    const { store, handoff } = yield* fixture(items);
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) VALUES
      (${first}, ${threadId}, 1, 'codex', 'completed', 'now', ${JSON.stringify({ userMessageId: "message:0" })}),
      (${resumed}, ${threadId}, 2, 'codex', 'completed', 'now',
        ${JSON.stringify({ userMessageId: "message:3", usageLimitContinuationOfRunId: first })})`;
    const { history: _history, historySource: _source, ...base } = handoff;
    const coverage = "Earlier history";
    // Stored the old way: no message carries the mark.
    const stored = items.map((source) => historicalMessage(source)!);
    const marked = stored.map((message) =>
      message.itemId === items[2]!.id ? { ...message, usageLimitResume: true } : message,
    );
    // Room for the resume alone: unmarked, it would take the instruction's place.
    const budget = historyCost(stored.slice(2, 3), coverage) + 400;
    const expected = selectHistory({ messages: marked, budget, coverage });
    const kept = expected.messages.map((message) => message.itemId);
    assert.include(kept, items[0]!.id);
    assert.notInclude(kept, items[2]!.id);
    assert.deepEqual(
      selectHistory({ messages: stored, budget, coverage }).messages.map(
        (message) => message.itemId,
      ),
      [items[2]!.id],
    );
    const inlineId = ContextHandoffId.make("inline-stored-resume");
    yield* store.apply({
      id: EventId.make("inline-stored-resume"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: now,
      payload: { ...base, id: inlineId, history: { coverage, messages: stored, omittedItems: 0 } },
    });
    const select = Effect.gen(function* () {
      const reloaded = (yield* store.getThreadRecords(threadId, [
        "contextHandoffs",
      ])).contextHandoffs.find((candidate) => candidate.id === inlineId)!;
      const result = yield* store.resolveContextHistory({
        handoffs: [reloaded],
        budget,
        coverage,
        alreadyDeliveredItemIds: new Set(),
      });
      assert.deepEqual(
        result.messages.map((message) => message.itemId),
        expected.messages.map((message) => message.itemId),
      );
      assert.deepEqual(result.omittedItemIds, expected.omittedItemIds);
    });

    yield* select;
    assert.equal((yield* shareLegacyContextHistories(sql, Effect.void)).converted, 1);
    yield* select;
    while (yield* packSummaryPage(sql, Effect.void)) {}
    const [packed] = yield* sql<{ readonly stored: string }>`
      SELECT typeof(body.body) AS stored FROM scient_handoff_shared_messages AS message
      JOIN scient_history_bodies AS body ON body.hash = message.body_hash
      WHERE message.item_id = ${items[2]!.id}`;
    assert.equal(packed?.stored, "blob");
    yield* select;
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("recovers the usage-limit resume mark of a merge-back captured without its runs", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const service = yield* ContextHandoffService.ContextHandoffServiceV2;
    const limited = RunId.make("merge-limited");
    const resumed = RunId.make("merge-resumed");
    const items = [
      { ...item(0, "Rename the parser module"), runId: limited },
      { ...item(3, "Continue where you left off."), runId: resumed },
    ];
    const { store } = yield* fixture(items);
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) VALUES
      (${limited}, ${threadId}, 1, 'codex', 'completed', 'now', ${JSON.stringify({ userMessageId: "message:0" })}),
      (${resumed}, ${threadId}, 2, 'codex', 'completed', 'now',
        ${JSON.stringify({ userMessageId: "message:3", usageLimitContinuationOfRunId: limited })})`;
    // Captured the old way: a merge-back once prepared its delta without the source runs.
    const prepared = yield* service.prepareForkDelta({
      sourceThreadId: threadId,
      targetThreadId: threadId,
      targetRunId: RunId.make("merge-target"),
      transferId: null,
      fromProviderThreadIds: [],
      toProviderThreadId: target,
      fromProviderInstanceId: instance,
      toProviderInstanceId: instance,
      coveredRunOrdinals: { from: 1, to: 2 },
      deltaItems: items,
      createdAt: now,
    });
    yield* store.apply({
      id: EventId.make("old-merge-back"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: now,
      payload: prepared,
    });
    const captured = yield* sql<{ readonly run_status: string | null }>`
      SELECT run_status FROM scient_handoff_history WHERE source_id = ${prepared.id}`;
    assert.deepEqual(captured, [{ run_status: null }, { run_status: null }]);
    const handoff = (yield* store.getThreadRecords(threadId, [
      "contextHandoffs",
    ])).contextHandoffs.find((candidate) => candidate.id === prepared.id)!;
    const coverage = "Merged history";
    // Room for one short user message after the history's reservations: the instruction.
    const budget = historyCost([historicalMessage(items[0]!)!], coverage) + 400;
    const result = yield* store.resolveContextHistory({
      handoffs: [handoff],
      budget,
      coverage,
      alreadyDeliveredItemIds: new Set(),
    });
    assert.deepEqual(
      result.messages.map((message) => message.itemId),
      [items[0]!.id],
    );
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("keeps admission order when an inline handoff falls between captured messages", () =>
  Effect.gen(function* () {
    const items = [item(0, "First"), item(1, "Answer".repeat(50)), item(3, "Latest".repeat(50))];
    const { store, handoff } = yield* fixture(items);
    const { historySource: _source, ...base } = handoff;
    const inline = historicalMessage(item(4, "Inline".repeat(50)))!;
    const coverage = "Earlier history";
    const messages = [...items.map((i) => historicalMessage(i)!), inline];
    for (const budget of [1200, 1800, 2400]) {
      const result = yield* store.resolveContextHistory({
        handoffs: [
          handoff,
          {
            ...base,
            id: ContextHandoffId.make("inline"),
            history: { coverage, messages: [inline], omittedItems: 0 },
          },
        ],
        budget,
        coverage,
        alreadyDeliveredItemIds: new Set(),
      });
      const expected = selectHistory({ messages, budget, coverage });
      assert.deepEqual(result.messages, expected.messages);
      assert.deepEqual(result.omittedItemIds, expected.omittedItemIds);
      assert.equal(result.context, expected.context);
    }
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("lets unrelated writes commit while selecting captured handoff bodies", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { store, handoff } = yield* fixture([item(0, "Original")]);
    // Converted legacy sources keep their marker, but no longer need lazy indexing.
    const { history: _history, historySource: _source, ...base } = handoff;
    yield* store.apply({
      id: EventId.make("legacy:converted"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: now,
      payload: { ...base, id: ContextHandoffId.make("earlier"), summaryText: "Shared summary" },
    });
    assert.equal((yield* shareLegacyContextHistories(sql, Effect.void)).converted, 1);
    const { contextHandoffs } = yield* store.getThreadRecords(threadId, ["contextHandoffs"]);
    yield* sql`CREATE TABLE unrelated (value INTEGER)`;
    const reading = yield* Deferred.make<void>();
    const writer = yield* Effect.forkChild(
      Deferred.await(reading).pipe(
        Effect.andThen(sql`INSERT INTO unrelated VALUES (1)`),
        Effect.andThen(
          store.apply({
            id: EventId.make("freeze-during-read"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: item(0, "Changed while selecting"),
          }),
        ),
      ),
    );
    const observe: Statement.Transformer = (statement) =>
      Effect.gen(function* () {
        if (statement.compile()[0].includes("scient_read_turn_items")) {
          yield* Deferred.succeed(reading, undefined);
          const committed = yield* Fiber.await(writer).pipe(
            Effect.timeoutOption("3 seconds"),
            TestClock.withLive,
          );
          assert.equal(committed._tag, "Some", "The handoff held the writer while reading a body");
        }
        return statement;
      });
    const result = yield* store
      .resolveContextHistory({
        handoffs: contextHandoffs,
        budget: 16_000,
        coverage: "Earlier",
        alreadyDeliveredItemIds: new Set(),
      })
      .pipe(Effect.provideService(Statement.CurrentTransformer, observe));
    assert.isTrue(yield* Deferred.isDone(reading));
    yield* Fiber.join(writer);
    const [updated] = yield* sql<{
      text: string;
    }>`SELECT json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_turn_items WHERE thread_id=${threadId} AND turn_item_id=${itemBase(0).id}`;
    assert.equal(updated?.text, "Changed while selecting");
    assert.include(result.context, "Shared summary");
    assert.deepEqual(
      result.messages.map((m) => m.text),
      ["Original"],
    );
  }).pipe(Effect.provide(fileHandoffLayer), Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("rolls back provisional history after a file-backed handoff fit check", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const original = item(0, "Provisional");
    const { store, handoff } = yield* fixture([original]);
    const id = ContextHandoffId.make("not-yet-committed");
    const result = yield* store.resolveContextHistory({
      handoffs: [
        {
          ...handoff,
          id,
          historySource: {
            ...handoff.historySource!,
            id,
            entries: [{ threadId, itemId: original.id }],
          },
        },
      ],
      budget: 16_000,
      coverage: "Earlier",
      alreadyDeliveredItemIds: new Set(),
    });
    assert.deepEqual(
      result.messages.map((m) => m.text),
      ["Provisional"],
    );
    assert.deepEqual(yield* sql`SELECT 1 FROM scient_handoff_history WHERE source_id=${id}`, []);
  }).pipe(Effect.provide(fileHandoffLayer), Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("validates cold legacy history on the writer of a file-backed database", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const text = "Original cold legacy constraints 🧪";
    const original = item(0, text);
    const { store, handoff } = yield* fixture([original]);
    const { historySource: _source, ...legacy } = handoff;
    const body = encodeHandoff({
      ...legacy,
      history: { ...legacy.history!, messages: [historicalMessage(original)!] },
    });
    const sourceId = `legacy-projection:${handoff.id}`;
    yield* sql`UPDATE orchestration_v2_projection_context_handoffs
        SET payload_json = ${body} WHERE context_handoff_id = ${handoff.id}`;
    yield* sql`INSERT INTO scient_handoff_legacy_sources (source_id, payload_json)
        VALUES (${sourceId}, ${body})`;
    const cold = yield* sql`SELECT messages_indexed, shape_json
        FROM scient_handoff_legacy_sources WHERE source_id = ${sourceId}`;
    assert.deepEqual(cold, [{ messages_indexed: 0, shape_json: null }]);

    assert.deepEqual(yield* store.getUnreadableThreadIds(), []);
    const indexed = yield* sql<{
      readonly messages_indexed: number;
      readonly shape_json: string | null;
      readonly payload_json: string;
    }>`
        SELECT messages_indexed, shape_json, payload_json FROM scient_handoff_legacy_sources
        WHERE source_id = ${sourceId}`;
    assert.equal(indexed[0]!.messages_indexed, 1);
    assert.isNotNull(indexed[0]!.shape_json);
    assert.equal(indexed[0]!.payload_json, body);
    const records = yield* store.getThreadRecords(threadId, ["contextHandoffs"]);
    const compact = records.contextHandoffs.find((candidate) => candidate.id === handoff.id)!;
    // Exercise delivery before the startup scan has indexed the source, too.
    yield* sql`DELETE FROM scient_handoff_legacy_messages WHERE source_id = ${sourceId}`;
    yield* sql`UPDATE scient_handoff_legacy_sources SET messages_indexed = 0, shape_json = NULL
      WHERE source_id = ${sourceId}`;
    const recovered = yield* store.resolveContextHistory({
      handoffs: [compact],
      budget: 16_000,
      coverage: "Cold recovery",
      alreadyDeliveredItemIds: new Set(),
    });
    assert.deepEqual(
      recovered.messages.map((message) => message.text),
      [text],
    );
    yield* sql`UPDATE scient_handoff_legacy_messages SET metadata_json = 'null'
        WHERE source_id = ${sourceId}`;
    assert.deepEqual(yield* store.getUnreadableThreadIds(), [threadId]);
  }).pipe(Effect.provide(fileHandoffLayer), Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("serves a legacy handoff summary and history after pruning deletes its event", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { store, handoff } = yield* fixture([item(0, "Summary owner")]);
    const { history: _history, historySource: _source, ...base } = handoff;
    const summary = "Legacy summary kept after pruning";
    const message = historicalMessage(item(1, "Legacy body kept after pruning"))!;
    const stored = yield* (yield* EventStore.EventStoreV2).append({
      events: [
        {
          id: EventId.make("legacy:pruned-handoff"),
          type: "context-handoff.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...base,
            summaryText: summary,
            history: { coverage: "Legacy coverage", messages: [message], omittedItems: 0 },
          },
        },
        // A later event keeps the handoff event from being the stream's retained head.
        {
          id: EventId.make("legacy:after-handoff"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: item(2, "Later item"),
        },
      ],
    });
    for (const entry of stored) yield* store.apply(entry.event);
    yield* sql`INSERT INTO orchestration_v2_projection_metadata
      (projection_name, schema_version, last_sequence, updated_at)
      VALUES ('thread-projections', ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
        ${stored.at(-1)!.sequence}, '1970-01-01T00:00:00.000Z')
      ON CONFLICT(projection_name) DO UPDATE SET last_sequence = excluded.last_sequence`;
    const sourceId = "legacy-event:legacy:pruned-handoff";
    const copied = yield* sql<{ readonly payload_json: string | null }>`
      SELECT payload_json FROM scient_handoff_legacy_sources WHERE source_id = ${sourceId}`;
    assert.include(copied[0]?.payload_json ?? "", summary);
    // Earlier builds stored only the event reference; the migration copies the body.
    yield* sql`UPDATE scient_handoff_legacy_sources SET payload_json = NULL WHERE source_id = ${sourceId}`;
    yield* CopyLegacyHandoffSources;
    assert.deepEqual(
      yield* sql`SELECT payload_json FROM scient_handoff_legacy_sources WHERE source_id = ${sourceId}`,
      copied,
    );

    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    yield* maintenance.pruneEventStore();
    yield* TestClock.adjust("1 day");
    yield* maintenance.pruneEventStore();
    assert.lengthOf(
      yield* sql`SELECT 1 FROM orchestration_events WHERE event_id = 'legacy:pruned-handoff'`,
      0,
    );

    assert.deepEqual(yield* store.getUnreadableThreadIds(), []);
    const page = yield* store.getContextHandoffSummaryPage(threadId, handoff.id, 0, 1_000);
    assert.equal(page?.text, summary);
    const recorded = (yield* store.getThreadRecords(threadId, [
      "contextHandoffs",
    ])).contextHandoffs.find((candidate) => candidate.id === handoff.id)!;
    const resolved = yield* store.resolveContextHistory({
      handoffs: [recorded],
      coverage: "Legacy coverage",
      budget: 16_000,
      alreadyDeliveredItemIds: new Set(),
    });
    assert.deepEqual(
      resolved.messages.map((entry) => entry.text),
      ["Legacy body kept after pruning"],
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        ProjectionMaintenance.layer.pipe(Layer.provideMerge(StoreLayer)),
        ContextHandoffService.layer.pipe(
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "scient-handoff-" })),
          Layer.provide(NodeServices.layer),
          Layer.provide(IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom))),
        ),
      ),
    ),
  ),
);
