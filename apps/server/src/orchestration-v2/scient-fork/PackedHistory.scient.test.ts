import { EventId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as ProjectionStore from "../ProjectionStore.ts";
import { freezeShownHistory } from "./ForkHistoryFreeze.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../../persistence/Sqlite.ts";
import {
  createHistoryViews,
  dropHistoryViews,
} from "../../persistence/Migrations/156_PackedHistoryGuards.ts";
import { packProjectionPage } from "./PackedHistory.ts";

const command = JSON.stringify({
  type: "command_execution",
  input: "Preparing workspace",
  output: "a☃א\n".repeat(4000),
});
const save = (sql: SqlClient.SqlClient, id: string, body: string, status = "completed") =>
  sql`INSERT INTO orchestration_v2_projection_turn_items
 (turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
 VALUES (${id},'parent',1,'command_execution',${status},'now',${body},0)`;

it.effect("upgrades existing rows and reopens exact bytes on the reader and writer workers", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const db = path.join(yield* fs.makeTempDirectoryScoped(), "history.sqlite");
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* save(sql, "a", command);
      yield* save(sql, "b", command, "running");
      yield* save(sql, "c", "!".repeat(6000));
      assert.isTrue(yield* packProjectionPage(sql, "turn_items"));
      assert.isFalse(yield* packProjectionPage(sql, "turn_items"));
      assert.deepStrictEqual(
        yield* sql`SELECT turn_item_id, json_extract(payload_json,'$.input') AS input
    FROM orchestration_v2_projection_turn_items WHERE scient_packed IS NOT NULL AND octet_length(scient_packed)<1000`,
        [{ turn_item_id: "a", input: "Preparing workspace" }],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
    }).pipe(Effect.provide(Sqlite.layerFromPath(db)));
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const read = sql<{
        payload_json: string;
      }>`SELECT payload_json FROM scient_read_turn_items WHERE turn_item_id='a'`;
      assert.strictEqual((yield* read)[0]?.payload_json, command);
      assert.strictEqual((yield* read.pipe(readOnly))[0]?.payload_json, command);
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET scient_packed=zeroblob(44) WHERE turn_item_id='a'`;
      assert.isTrue(yield* Effect.isFailure(read.pipe(readOnly)));
    }).pipe(Effect.provide(Sqlite.layerFromPath(db)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("preserves the order and duplicates of delivered omission lists", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const payload = JSON.stringify({
      delivery: {
        status: "injected",
        omittedItemIds: ["a", "b", "a", ...Array.from({ length: 2000 }, (_, i) => String(i))],
      },
    });
    yield* sql`INSERT INTO orchestration_v2_projection_context_handoffs (context_handoff_id,thread_id,target_run_id,to_provider_thread_id,strategy,status,updated_at,payload_json)
 VALUES ('h','t','r','p','test','ready','now',${payload})`;
    yield* packProjectionPage(sql, "context_handoffs");
    assert.isTrue(
      yield* Effect.isFailure(
        sql`UPDATE orchestration_v2_projection_context_handoffs SET payload_json='{}' WHERE context_handoff_id='h'`,
      ),
    );
    assert.deepStrictEqual(
      yield* sql`SELECT json_type(payload_json,'$.delivery.omittedItemIds') AS ids FROM orchestration_v2_projection_context_handoffs`,
      [{ ids: null }],
    );
    assert.strictEqual(
      (yield* sql<{
        payload_json: string;
      }>`SELECT payload_json FROM scient_read_context_handoffs`)[0]?.payload_json,
      payload,
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
it.effect(
  "retains the original export budget and freezes the full version before the first rewrite",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("parent");
      const id = TurnItemId.make("old");
      const now = DateTime.makeUnsafe("2026-12-15T00:00:00Z");
      const item: OrchestrationV2TurnItem = {
        id,
        threadId,
        runId: null,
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
        type: "command_execution",
        input: "ls",
        output: "📂 abc".repeat(4000),
      };
      const event = {
        id: EventId.make("write-1"),
        type: "turn-item.updated" as const,
        threadId,
        occurredAt: now,
        payload: item,
      };
      yield* store.apply(event);
      yield* sql`INSERT INTO scient_fork_history VALUES ('child',0,'parent','old','command_execution',NULL,0,0)`;
      const snapshot = Effect.gen(function* () {
        return {
          own: yield* store.getTurnItem({ threadId, itemId: id }),
          inherited: yield* store.getTurnItem({ threadId: ThreadId.make("child"), itemId: id }),
          bytes: yield* store.getTranscriptByteFloor(threadId, 1),
          unreadable: yield* store.getUnreadableThreadIds(),
        };
      });
      const original = yield* snapshot;
      assert.equal(original.inherited?.type, "command_execution");
      const before = yield* store.getTranscriptByteFloor(threadId, 1);
      assert.equal(before, Buffer.byteLength(item.output!));
      yield* packProjectionPage(sql, "turn_items");
      assert.deepEqual(
        yield* sql`SELECT scient_packed IS NOT NULL AS packed FROM orchestration_v2_projection_turn_items`,
        [{ packed: 1 }],
      );
      assert.isTrue(
        yield* Effect.isFailure(
          sql`UPDATE orchestration_v2_projection_turn_items SET payload_json='{}' WHERE turn_item_id='old'`,
        ),
      );
      assert.deepEqual(yield* snapshot, original);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* dropHistoryViews(sql);
          yield* sql`ALTER TABLE orchestration_v2_projection_turn_items ADD COLUMN later TEXT`;
          yield* createHistoryViews(sql);
        }),
      );
      assert.isTrue(
        yield* Effect.isFailure(
          sql`UPDATE orchestration_v2_projection_turn_items SET payload_json='{}' WHERE turn_item_id='old'`,
        ),
      );
      assert.deepEqual(yield* snapshot, original);
      assert.equal(yield* store.getTranscriptByteFloor(threadId, 1), before);
      assert.deepEqual(yield* store.getTurnItem({ threadId, itemId: id }), item);
      const changed = {
        ...event,
        id: EventId.make("write-2"),
        payload: { ...item, output: "after" },
      };
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* freezeShownHistory(sql, changed);
          yield* store.apply(changed);
        }),
      );
      assert.deepEqual(
        yield* sql`SELECT scient_packed,json_extract(payload_json,'$.output') AS output FROM orchestration_v2_projection_turn_items`,
        [{ scient_packed: null, output: "after" }],
      );
      assert.deepEqual(
        yield* sql`SELECT json_extract(item_json,'$.output') AS output FROM scient_fork_frozen_items`,
        [{ output: item.output }],
      );
    }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory)))),
);
