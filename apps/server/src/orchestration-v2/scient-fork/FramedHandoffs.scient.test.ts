// oxlint-disable effecttsgo/node-builtin-import -- repair the envelope digest to exercise inner checks.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../../persistence/Migrations.ts";
import { scientMigrationLedgerProblem } from "../../persistence/scientMigrationLedger.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { recoveryMetadataSql } from "./ContextHistorySql.ts";
import { packFrame, packProjectionPage } from "./PackedHistory.ts";
import { runScientMigrations } from "./scientMigrator.ts";
import { unpackHistory } from "./UnpackHistory.ts";

const receipt = (bytes: number) => {
  const ids = Array.from(
    { length: Math.floor((bytes - 65536) / 80) },
    (_, i) => "item:" + i.toString().padStart(6, "0") + ":0123456789abcdef".repeat(3),
  );
  const body = JSON.stringify({
    delivery: {
      status: "injected",
      runId: "accepted",
      itemIds: ["shown"],
      omittedItemIds: ["prior", "first", ...ids, "prior", "last"],
    },
  });
  // Split a UTF-8 sequence across the first pair of frames and pad to an exact byte boundary.
  const prefix = "a".repeat(65535 - body.indexOf("first")) + "📂";
  const result = body.replace("first", prefix);
  return result.replace("last", "b".repeat(bytes - Buffer.byteLength(result) + 4));
};

const save = (sql: SqlClient.SqlClient, id: string, payload: string) =>
  sql`INSERT INTO orchestration_v2_projection_context_handoffs
    (context_handoff_id,thread_id,target_run_id,to_provider_thread_id,strategy,status,updated_at,payload_json)
    VALUES (${id},'owner','r','p','test','ready','now',${payload})`;

it.effect("upgrades a copy without rewriting receipts and retries an interrupted publication", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const original = path.join(dir, "154.sqlite");
    const db = path.join(dir, "upgrade.sqlite");
    const big = receipt(4 * 1024 * 1024 + 1);
    const small = receipt(100000);
    const previous = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 154 });
      yield* runScientMigrations(sql);
      yield* save(sql, "old", small);
      const v1 = yield* packFrame(Buffer.from(small));
      yield* sql`UPDATE orchestration_v2_projection_context_handoffs SET
        payload_json=json_remove(payload_json,'$.delivery.omittedItemIds'),scient_packed=${v1}`;
      yield* save(sql, "large", big);
      yield* sql`INSERT INTO scient_storage_progress(job,cursor,converted) VALUES ('context_handoffs',2,1),('paused',1,0)`;
      const ledger = yield* sql<{
        id: number;
        name: string;
      }>`SELECT migration_id AS id,name FROM effect_sql_migrations ORDER BY migration_id`;
      return ledger.map(({ id, name }) => [id, name] as const);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: original })));
    yield* fs.copyFile(original, db);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const ledger = yield* sql<{
        id: number;
        name: string;
      }>`SELECT migration_id AS id,name FROM effect_sql_migrations ORDER BY migration_id`;
      assert.include(
        scientMigrationLedgerProblem(ledger, previous) ?? "",
        "beyond the latest known 154",
      );
      const progress = sql`SELECT job,cursor,converted FROM scient_storage_progress ORDER BY job`;
      const before = yield* progress;
      assert.deepEqual(before, [
        { job: "context_handoffs", cursor: 0, converted: 1 },
        { job: "paused", cursor: 1, converted: 0 },
      ]);
      yield* sql`DELETE FROM scient_storage_progress WHERE job='paused'`;
      // Abort after updating the receipt but before committing its cursor.
      yield* sql`CREATE TRIGGER interrupt BEFORE UPDATE ON scient_storage_progress
        WHEN OLD.job='context_handoffs' BEGIN SELECT RAISE(ABORT,'interrupted'); END`;
      assert.isTrue(yield* Effect.isFailure(packProjectionPage(sql, "context_handoffs")));
      assert.deepEqual(yield* progress, before.slice(0, 1));
      assert.deepEqual(
        yield* sql`SELECT scient_packed IS NULL AND payload_json=${big} AS intact
        FROM orchestration_v2_projection_context_handoffs WHERE context_handoff_id='large'`,
        [{ intact: 1 }],
      );
      yield* sql`DROP TRIGGER interrupt`;
    }).pipe(Effect.provide(Sqlite.layerFromPath(db)));
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.isTrue(yield* packProjectionPage(sql, "context_handoffs"));
      assert.isFalse(yield* packProjectionPage(sql, "context_handoffs"));
      assert.deepEqual(
        yield* sql`SELECT hex(substr(scient_packed,1,1)) AS version
        FROM orchestration_v2_projection_context_handoffs ORDER BY rowid`,
        [{ version: "01" }, { version: "02" }],
      );
    }).pipe(Effect.provide(Sqlite.layerFromPath(db)));
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const read = sql`SELECT payload_json=CASE context_handoff_id WHEN 'old' THEN ${small} ELSE ${big} END AS exact
        FROM scient_read_context_handoffs ORDER BY rowid`;
      assert.deepEqual(yield* read, [{ exact: 1 }, { exact: 1 }]);
      assert.deepEqual(yield* read.pipe(NodeSqliteClient.readOnly), [{ exact: 1 }, { exact: 1 }]);
      assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
    }).pipe(Effect.provide(Sqlite.layerFromPath(db)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("bounds handoffs separately and resumes unpack without publishing corrupt data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const large = receipt(8 * 1024 * 1024);
    assert.isTrue(yield* Effect.isFailure(packFrame(Buffer.from(large))));
    yield* save(sql, "first", receipt(100000));
    yield* save(sql, "large", large);
    yield* save(sql, "oversize", large + " ");
    yield* save(sql, "pending", large.replace("injected", "pending"));
    yield* packProjectionPage(sql, "context_handoffs");
    yield* packProjectionPage(sql, "context_handoffs");
    assert.deepEqual(
      yield* sql`SELECT context_handoff_id FROM orchestration_v2_projection_context_handoffs
      WHERE scient_packed IS NULL ORDER BY rowid`,
      [{ context_handoff_id: "oversize" }, { context_handoff_id: "pending" }],
    );
    const [row] = yield* sql<{
      data: Uint8Array;
    }>`SELECT scient_packed AS data FROM orchestration_v2_projection_context_handoffs
      WHERE context_handoff_id='large'`;
    const data = Buffer.from(row!.data);
    assert.isBelow(data.length, Buffer.byteLength(large) / 2);
    const second = 41 + data.readUInt32BE(37);
    const third = second + 4 + data.readUInt32BE(second);
    const swapped = Buffer.concat([
      data.subarray(0, 37),
      data.subarray(second, third),
      data.subarray(37, second),
      data.subarray(third),
    ]);
    const resign = (blob: Buffer) => {
      NodeCrypto.createHash("sha256").update(blob.subarray(37)).digest().copy(blob, 5);
      return blob;
    };
    const change = (pos: number, value: number) => {
      const blob = Buffer.from(data);
      blob.writeUInt32BE(value, pos);
      return resign(blob);
    };
    for (const broken of [
      swapped,
      change(1, 0xffffffff),
      change(37, 0xffffffff),
      change(42, 0xffffffff),
      change(46, 0),
      resign(Buffer.from(data.subarray(0, -1))),
      resign(Buffer.concat([data, Buffer.from([0])])),
    ]) {
      assert.deepEqual(yield* sql`SELECT scient_probe_handoff_v2(${broken}) IS NULL AS refused`, [
        { refused: 1 },
      ]);
    }
    const probe = sql`SELECT CASE ${recoveryMetadataSql(sql, "context_handoffs")}
        WHEN ${large} THEN 'original' WHEN 'null' THEN 'unreadable' ELSE 'unexpected' END AS result
      FROM orchestration_v2_projection_context_handoffs WHERE context_handoff_id='large'`;
    assert.deepEqual(yield* probe, [{ result: "original" }]);
    yield* sql`UPDATE orchestration_v2_projection_context_handoffs SET scient_packed=${swapped} WHERE context_handoff_id='large'`;
    assert.deepEqual(yield* probe, [{ result: "unreadable" }]);
    assert.isTrue(
      yield* Effect.isFailure(
        sql`SELECT payload_json FROM scient_read_context_handoffs WHERE context_handoff_id='large'`,
      ),
    );
    assert.isTrue(yield* Effect.isFailure(unpackHistory(Effect.void)));
    assert.deepEqual(
      yield* sql`SELECT context_handoff_id,scient_packed=${swapped} AS preserved
      FROM orchestration_v2_projection_context_handoffs WHERE scient_packed IS NOT NULL`,
      [{ context_handoff_id: "large", preserved: 1 }],
    );
    assert.deepEqual(yield* sql`SELECT cursor FROM scient_storage_progress WHERE job='paused'`, [
      { cursor: 1 },
    ]);
    yield* sql`UPDATE orchestration_v2_projection_context_handoffs SET scient_packed=${data} WHERE context_handoff_id='large'`;
    assert.equal(yield* unpackHistory(Effect.void), 1);
    assert.equal(yield* unpackHistory(Effect.void), 0);
    assert.deepEqual(
      yield* sql`SELECT payload_json=${large} AS exact,scient_packed
      FROM orchestration_v2_projection_context_handoffs WHERE context_handoff_id='large'`,
      [{ exact: 1, scient_packed: null }],
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
