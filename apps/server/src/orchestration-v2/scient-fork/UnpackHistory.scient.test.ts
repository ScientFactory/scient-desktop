// @effect-diagnostics nodeBuiltinImport:off -- generate an exact shared summary digest.
import * as NodeCrypto from "node:crypto";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations } from "../../persistence/Migrations.ts";
import { runScientMigrations } from "./scientMigrator.ts";
import { layerMemory } from "../../persistence/Sqlite.ts";
import { writeMembership, type Member } from "./ForkBlocks.ts";
import { packProjectionPage } from "./PackedHistory.ts";
import { packSummaryPage } from "./SummaryFrames.ts";
import { unpackHistory } from "./UnpackHistory.ts";

it.effect("unpacks verified history and resumes safely after a damaged span refuses recovery", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const summary = JSON.stringify({ text: "abc 🧪".repeat(40000) });
    const hash = NodeCrypto.createHash("sha256").update(summary).digest();
    yield* sql`INSERT INTO scient_history_bodies VALUES (${hash},${Buffer.byteLength(summary)},${summary})`;
    yield* sql`INSERT INTO scient_handoff_shared_sources VALUES ('s','{}',${hash},1)`;
    yield* packSummaryPage(sql, Effect.void);
    const payload = JSON.stringify({ type: "command_execution", output: "abcdef".repeat(2000) });
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
      VALUES ('item','parent',1,'command_execution','completed','now',${payload},0)`;
    yield* packProjectionPage(sql, "turn_items");
    const delivery = JSON.stringify({
      delivery: { status: "inline", omittedItemIds: Array(1500).fill("same") },
    });
    yield* sql`INSERT INTO orchestration_v2_projection_context_handoffs (context_handoff_id,thread_id,target_run_id,to_provider_thread_id,strategy,status,updated_at,payload_json)
      VALUES ('h','parent','r','p','test','ready','now',${delivery})`;
    yield* packProjectionPage(sql, "context_handoffs");
    const members = Array.from({ length: 33 }, (_, i): Member => [
      "parent",
      "item:" + i,
      "command_execution",
      null,
      1,
      0,
    ]);
    for (const fork of ["child", "other"])
      yield* sql.withTransaction(writeMembership(sql, fork, members));
    const history = sql`SELECT * FROM scient_read_fork_history ORDER BY thread_id,position`;
    const before = yield* history;
    const ledger = yield* sql`SELECT * FROM effect_sql_migrations`;
    yield* sql`UPDATE scient_fork_members SET source_item_id='broken' WHERE position=0`;
    const recover = unpackHistory(Effect.void);
    assert.isTrue(yield* Effect.isFailure(recover));
    assert.deepEqual(yield* sql`SELECT count(*) AS n FROM scient_fork_spans`, [{ n: 2 }]);
    assert.deepEqual(yield* sql`SELECT count(*) AS n FROM scient_fork_history`, [{ n: 2 }]);
    assert.deepEqual(yield* sql`SELECT cursor FROM scient_storage_progress WHERE job='paused'`, [
      { cursor: 1 },
    ]);
    yield* sql`UPDATE scient_fork_members SET source_item_id='item:0' WHERE position=0`;
    assert.equal(yield* recover, 2);
    assert.equal(yield* recover, 0);
    assert.deepEqual(
      yield* sql`SELECT payload_json,scient_packed FROM orchestration_v2_projection_turn_items`,
      [{ payload_json: payload, scient_packed: null }],
    );
    assert.deepEqual(
      yield* sql`SELECT payload_json,scient_packed FROM orchestration_v2_projection_context_handoffs`,
      [{ payload_json: delivery, scient_packed: null }],
    );
    assert.deepEqual(yield* sql`SELECT body FROM scient_history_bodies`, [{ body: summary }]);
    assert.deepEqual(yield* sql`SELECT hash FROM scient_history_frames`, []);
    assert.deepEqual(yield* history, before);
    assert.deepEqual(yield* sql`SELECT * FROM effect_sql_migrations`, ledger);
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("refuses an unknown Scient ledger before making any recovery writes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO scient_schema_migrations(migration_id,name) SELECT max(migration_id)+1,'unknown' FROM scient_schema_migrations`;
    assert.isTrue(yield* Effect.isFailure(unpackHistory(Effect.void)));
    assert.deepEqual(yield* sql`SELECT * FROM scient_storage_progress`, []);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("unpacks turn items before migration 159 without upgrading the database", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 158 });
    yield* runScientMigrations(sql);
    const payload = JSON.stringify({ type: "command_execution", output: "result".repeat(2000) });
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
      VALUES ('item','parent',1,'command_execution','completed','now',${payload},0)`;
    yield* packProjectionPage(sql, "turn_items");
    assert.equal(yield* unpackHistory(Effect.void), 1);
    assert.deepEqual(
      yield* sql`SELECT payload_json,scient_packed FROM orchestration_v2_projection_turn_items`,
      [{ payload_json: payload, scient_packed: null }],
    );
    assert.deepEqual(yield* sql`SELECT max(migration_id) AS head FROM effect_sql_migrations`, [
      { head: 158 },
    ]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
