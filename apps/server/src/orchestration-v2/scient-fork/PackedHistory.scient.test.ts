import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../../persistence/Sqlite.ts";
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
