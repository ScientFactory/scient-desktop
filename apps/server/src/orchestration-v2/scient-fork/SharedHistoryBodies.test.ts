import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../../config.ts";
import * as AllocatorCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  ContextHandoffId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2ContextHandoff,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { layerMemory } from "../../persistence/Sqlite.ts";
import * as ContextHandoffService from "../ContextHandoffService.ts";
import * as EventStore from "../EventStore.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import { historicalMessage } from "../ScientHistoricalContext.ts";
import { packSummaryPage, summaryChunkSql } from "./SummaryFrames.ts";
import { shareLegacyContextHistories } from "./ContextHistorySource.ts";

const TestLayer = Layer.mergeAll(
  Layer.mergeAll(ProjectionStore.layer, EventStore.layer).pipe(Layer.provideMerge(layerMemory)),
  ContextHandoffService.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "scient-handoff-" })),
    Layer.provide(NodeServices.layer),
    Layer.provide(IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom))),
  ),
);
const now = DateTime.makeUnsafe("2026-10-12T00:00:00Z");
const threadId = ThreadId.make("shared-bodies");
const instance = ProviderInstanceId.make("codex");

const item = (ordinal: number, text: string): OrchestrationV2TurnItem => ({
  id: TurnItemId.make(`shared:${ordinal}`),
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed",
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
  type: "assistant_message",
  messageId: MessageId.make(`shared-message:${ordinal}`),
  text,
  streaming: false,
});

const texts = [
  "Plain answer",
  'Quotes " and backslashes \\ and \n newlines',
  "Emoji 🧪 and a lone surrogate \ud800 kept as written",
  "Long ".repeat(20_000),
  "Last answer",
];

it.layer(TestLayer)("shared archived history bodies", (it) => {
  it.effect("yields to interactive writes even when a page contains no handoffs", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
        WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<512)
        SELECT 'sparse-' || n, 'sparse', n, 'assistant_message', 'completed', 'now', '{}' FROM rows`;
      let writes = 0;
      const between = Effect.gen(function* () {
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET updated_at='later'
          WHERE turn_item_id='sparse-1'`.pipe(Effect.orDie);
        writes++;
      });
      assert.equal((yield* shareLegacyContextHistories(sql, between)).items, 0);
      assert.isAtLeast(writes, 2);
    }),
  );

  it.effect(
    "returns identical reads after converting legacy sources, and shares their bodies",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const service = yield* ContextHandoffService.ContextHandoffServiceV2;
        const items = texts.map((text, ordinal) => item(ordinal, text));
        yield* store.apply({
          id: EventId.make("shared-created"),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            id: threadId,
            createdBy: "user",
            creationSource: "server",
            projectId: ProjectId.make("project"),
            title: "Shared",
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
            id: EventId.make(`shared-write:${source.id}`),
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
          toProviderThreadId: ProviderThreadId.make("target"),
          fromProviderInstanceId: instance,
          toProviderInstanceId: instance,
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "full_thread_summary",
          items,
          createdAt: now,
        });
        const { historySource: _source, ...base } = prepared;
        const messages = items.map((source, at) => ({
          ...historicalMessage(source)!,
          ...(at === 1 ? { runStatus: "completed" } : {}),
        }));
        // Crosses the 64 KiB read chunk, with multibyte text and escapes at the edges.
        // The lone surrogate sits past the inline prefix a timeline item may keep.
        const summary =
          'Summary 🧪\n\\"' +
          "retained é ".repeat(100) +
          "\ud800 " +
          "retained é ".repeat(20_000) +
          "end";
        const legacy = {
          ...base,
          summaryText: summary,
          history: { coverage: "Legacy coverage", messages, omittedItems: 0 },
        };
        // A status update repeats the same bodies under a second event ID.
        for (const [id, status] of [
          ["shared:first", "ready"],
          ["shared:second", "superseded"],
        ] as const)
          yield* store.apply({
            id: EventId.make(id),
            type: "context-handoff.updated",
            threadId,
            occurredAt: now,
            payload: { ...legacy, status },
          });
        const sources = ["legacy-event:shared:first", "legacy-event:shared:second"].map((id) =>
          ContextHandoffId.make(id),
        );
        const asHandoff = (sourceId: ContextHandoffId): OrchestrationV2ContextHandoff => ({
          ...base,
          summaryText: "",
          history: { coverage: "Legacy coverage", messages: [], omittedItems: 0 },
          historySource: { id: sourceId, itemCount: messages.length },
        });

        const snapshot = Effect.gen(function* () {
          const pages = [];
          for (const [offset, size] of [
            [0, 20],
            [1, 7],
            [65_530, 40],
            [summary.length - 10, 50],
            [0, summary.length + 5],
          ] as const)
            pages.push(
              yield* store.getContextHandoffSummaryPage(threadId, prepared.id, offset, size),
            );
          const resolved = [];
          for (const sourceId of sources)
            for (const budget of [0, 4_000, 16_000, 192_000, 1_000_000])
              resolved.push(
                yield* store.resolveContextHistory({
                  handoffs: [asHandoff(sourceId)],
                  budget,
                  coverage: "Legacy coverage",
                  alreadyDeliveredItemIds: new Set(),
                }),
              );
          return { pages, resolved, unreadable: yield* store.getUnreadableThreadIds() };
        });

        const before = yield* snapshot;
        assert.deepEqual(before.unreadable, []);
        assert.equal(before.pages[4]?.text, summary);
        assert.equal(before.pages[4]?.textBytes, Buffer.byteLength(summary));
        assert.isTrue(before.resolved.some((result) => result.messages.length === messages.length));

        const first = yield* shareLegacyContextHistories(sql, Effect.void);
        assert.deepEqual(first, { converted: 2, skipped: 0, failed: 0, items: 0 });
        assert.deepEqual(yield* snapshot, before);
        assert.throws(() => summaryChunkSql(sql, 1, 65536), /aligned frame/);
        assert.throws(() => summaryChunkSql(sql, 0, 10), /aligned frame/);
        // Even a crash followed by removal of the last owner leaves no staged fragments.
        yield* Effect.exit(packSummaryPage(sql, Effect.interrupt));
        assert.isAbove((yield* sql`SELECT hash FROM scient_history_frames`).length, 0);
        yield* sql`CREATE TEMP TABLE owners AS SELECT * FROM scient_handoff_shared_sources`;
        yield* sql`DELETE FROM scient_handoff_shared_sources`;
        yield* packSummaryPage(sql, Effect.void);
        assert.deepEqual(yield* sql`SELECT hash FROM scient_history_frames`, []);
        yield* sql`INSERT INTO scient_handoff_shared_sources SELECT * FROM owners`;
        yield* sql`UPDATE scient_storage_progress SET cursor=0 WHERE job='summaries'`;
        // The summary is now paged out of independent, checksummed frames.
        assert.isTrue(yield* packSummaryPage(sql, Effect.void));
        assert.deepStrictEqual(
          yield* sql`SELECT COUNT(*) AS n FROM scient_history_bodies WHERE typeof(body)='blob'`,
          [{ n: 1 }],
        );
        assert.deepEqual(yield* snapshot, before);

        // Archived messages use the same checked frames and preserve the history index.
        assert.isTrue(yield* packSummaryPage(sql, Effect.void));
        assert.deepEqual(
          yield* sql`SELECT count(*) AS n FROM scient_history_frames WHERE message_kind IS NOT NULL`,
          [{ n: 1 }],
        );
        assert.deepEqual(yield* snapshot, before);
        // A damaged frame must isolate the affected conversation, even if the body row survives.
        yield* sql`CREATE TEMP TABLE saved_frames AS SELECT * FROM scient_history_frames`;
        yield* sql`DELETE FROM scient_history_frames WHERE message_kind IS NOT NULL`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), [threadId]);
        yield* sql`INSERT OR REPLACE INTO scient_history_frames SELECT * FROM saved_frames`;
        yield* sql`DELETE FROM scient_history_frames WHERE offset=0 AND message_kind IS NULL`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), [threadId]);
        yield* sql`INSERT OR REPLACE INTO scient_history_frames SELECT * FROM saved_frames`;
        yield* sql`UPDATE scient_history_frames SET frame=zeroblob(44) WHERE offset=0`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), [threadId]);
        yield* sql`INSERT OR REPLACE INTO scient_history_frames SELECT * FROM saved_frames`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), []);
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET scient_packed=zeroblob(40) WHERE thread_id=${threadId}`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), [threadId]);
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET scient_packed=NULL WHERE thread_id=${threadId}`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), []);
        yield* sql`UPDATE orchestration_v2_projection_context_handoffs SET scient_packed=zeroblob(40) WHERE thread_id=${threadId}`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), [threadId]);
        yield* sql`UPDATE orchestration_v2_projection_context_handoffs SET scient_packed=NULL WHERE thread_id=${threadId}`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), []);
        const inline = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM scient_handoff_legacy_sources
        WHERE source_id IN ${sql.in(sources)} AND (payload_json IS NOT NULL OR event_id IS NOT NULL)`;
        assert.equal(inline[0]!.count, 0);
        const indexed = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM scient_handoff_legacy_messages WHERE source_id IN ${sql.in(sources)}`;
        assert.equal(indexed[0]!.count, 0);
        // Both sources share every body: one per distinct message plus one summary.
        const bodies = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM scient_history_bodies`;
        assert.equal(bodies[0]!.count, messages.length + 1);

        assert.deepEqual(yield* shareLegacyContextHistories(sql, Effect.void), {
          converted: 0,
          skipped: 0,
          failed: 0,
          items: 0,
        });

        // A handoff timeline item carries the same summary as its own archived source;
        // a fork that inherits the item reads that summary through its frozen identity.
        const handoffItemId = TurnItemId.make("shared:handoff-item");
        yield* store.apply({
          id: EventId.make("shared-write:handoff-item"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: handoffItemId,
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 10,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "handoff",
            contextHandoffId: prepared.id,
            fromProviderThreadIds: [],
            toProviderThreadId: ProviderThreadId.make("target"),
            fromProviderInstanceIds: [instance],
            toProviderInstanceId: instance,
            strategy: "full_thread_summary",
            summary,
          },
        });
        const forkThread = ThreadId.make("shared-fork");
        yield* sql`INSERT INTO scient_fork_history
        (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
        VALUES (${forkThread}, 0, ${threadId}, ${handoffItemId}, 'handoff', NULL, 0, 0)`;
        const inheritedPages = Effect.gen(function* () {
          const pages = [];
          for (const [offset, size] of [
            [0, 20],
            [959, 4],
            [65_530, 40],
            [summary.length - 10, 50],
            [0, summary.length + 5],
          ] as const)
            pages.push(
              yield* store.getContextHandoffSummaryPage(forkThread, prepared.id, offset, size),
            );
          return pages;
        });
        const inheritedBefore = yield* inheritedPages;
        assert.equal(inheritedBefore[4]?.text, summary);
        assert.equal((yield* shareLegacyContextHistories(sql, Effect.void)).items, 1);
        assert.deepEqual(yield* inheritedPages, inheritedBefore);
        const stored = yield* sql<{ readonly summary: string; readonly body: string | null }>`
        SELECT json_extract(payload_json, '$.summary') AS summary,
          json_extract(payload_json, '$.scientSummaryBody') AS body
        FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${handoffItemId}`;
        // The delta summarizer never reads past this prefix.
        assert.equal(stored[0]!.summary, summary.slice(0, 960));
        assert.isNotNull(stored[0]!.body);
        // The item reuses the source's summary body; nothing new is stored.
        const sharedBodies = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM scient_history_bodies`;
        assert.equal(sharedBodies[0]!.count, messages.length + 1);
        // The private reference never reaches clients.
        const records = yield* store.getThreadRecords(threadId, ["turnItems"]);
        assert.notInclude(JSON.stringify(records), "scientSummaryBody");

        // A concurrent rewrite between verification and cutover, with the same timestamp and
        // length, must win: the cutover rechecks the stored summary in its own statement.
        const racedItemId = TurnItemId.make("shared:raced-item");
        yield* store.apply({
          id: EventId.make("shared-write:raced-item"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: racedItemId,
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 11,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "handoff",
            contextHandoffId: prepared.id,
            fromProviderThreadIds: [],
            toProviderThreadId: ProviderThreadId.make("target"),
            fromProviderInstanceIds: [instance],
            toProviderInstanceId: instance,
            strategy: "full_thread_summary",
            summary,
          },
        });
        const rewritten = "X" + summary.slice(1);
        let injected = false;
        const raced = yield* shareLegacyContextHistories(sql, Effect.void).pipe(
          Effect.provideService(Statement.CurrentTransformer, (statement) => {
            const [text] = statement.compile();
            if (injected || !text.includes("UPDATE orchestration_v2_projection_turn_items")) {
              return Effect.succeed(statement);
            }
            injected = true;
            return sql`UPDATE orchestration_v2_projection_turn_items
            SET payload_json = json_set(payload_json, '$.summary', ${rewritten})
            WHERE turn_item_id = ${racedItemId}`.pipe(
              Effect.provideService(Statement.CurrentTransformer, undefined),
              Effect.orDie,
              Effect.as(statement),
            );
          }),
        );
        assert.isTrue(injected);
        assert.equal(raced.items, 0);
        const kept = yield* sql<{ readonly summary: string; readonly body: string | null }>`
        SELECT json_extract(payload_json, '$.summary') AS summary,
          json_extract(payload_json, '$.scientSummaryBody') AS body
        FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${racedItemId}`;
        // The concurrent text stays whole (its own lone surrogate is bound as U+FFFD by SQLite).
        assert.equal(kept[0]!.summary.slice(0, 1_000), rewritten.slice(0, 1_000));
        assert.equal(kept[0]!.summary.length, rewritten.length);
        assert.isNull(kept[0]!.body);

        // A rewrite and a rewrite back (A -> B -> A) during conversion: the summary ends equal
        // to the body, and the inline prefix must come from that body, never from B.
        const returnedItemId = TurnItemId.make("shared:returned-item");
        yield* store.apply({
          id: EventId.make("shared-write:returned-item"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: returnedItemId,
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 12,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "handoff",
            contextHandoffId: prepared.id,
            fromProviderThreadIds: [],
            toProviderThreadId: ProviderThreadId.make("target"),
            fromProviderInstanceIds: [instance],
            toProviderInstanceId: instance,
            strategy: "full_thread_summary",
            summary,
          },
        });
        const original = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = ${returnedItemId}`;
        const rewrite = (payload: import("effect/sql/Statement").Fragment) =>
          sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = ${payload}
          WHERE turn_item_id = ${returnedItemId}`.pipe(
            Effect.provideService(Statement.CurrentTransformer, undefined),
            Effect.orDie,
          );
        const steps: Array<string> = [];
        const returned = yield* shareLegacyContextHistories(sql, Effect.void).pipe(
          Effect.provideService(Statement.CurrentTransformer, (statement) => {
            const [text] = statement.compile();
            // B lands while the prefix is read, after the body was proven equal to A.
            if (
              steps.length === 0 &&
              text.includes("substr(CAST(body AS BLOB)") &&
              text.includes("FROM scient_history_bodies WHERE hash")
            ) {
              steps.push("B");
              return rewrite(
                sql`json_set(payload_json, '$.summary', ${"B".repeat(summary.length)})`,
              ).pipe(Effect.as(statement));
            }
            if (
              steps.length === 1 &&
              text.includes("UPDATE orchestration_v2_projection_turn_items")
            ) {
              steps.push("A");
              return rewrite(sql`${original[0]!.payload_json}`).pipe(Effect.as(statement));
            }
            return Effect.succeed(statement);
          }),
        );
        assert.deepEqual(steps, ["B", "A"]);
        assert.equal(returned.items, 1);
        const settled = yield* sql<{ readonly summary: string }>`
        SELECT json_extract(payload_json, '$.summary') AS summary
        FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${returnedItemId}`;
        assert.equal(settled[0]!.summary, summary.slice(0, 960));

        // A lost body is reported, never hidden behind source metadata.
        yield* sql`DELETE FROM scient_history_bodies WHERE rowid = (
        SELECT body.rowid FROM scient_handoff_shared_sources AS shared
        JOIN scient_history_bodies AS body ON body.hash = shared.summary_hash LIMIT 1)`;
        assert.deepEqual(yield* store.getUnreadableThreadIds(), [threadId]);
      }),
  );
});
