import { MaintenanceTiming } from "@t3tools/shared/nodeSqliteClient";
import { HistoryPacing } from "./HistoryPacing.ts";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { layerMemory } from "../../persistence/Sqlite.ts";
import { maintainHistory, type Activity } from "./HistoryMaintenance.ts";
import { packProjectionPage } from "./PackedHistory.ts";
import { retireImportPage } from "./RetireImportDuplicates.ts";

const seedImport = Effect.fn("Storage.fixture")(function* (sql: SqlClient.SqlClient) {
  yield* sql`INSERT INTO orchestration_v2_legacy_imports
  (thread_id,source_updated_at,shell_imported_at,transcript_imported_at,history_repair_version)
  VALUES ('t','now','now','now',3)`;
  yield* sql`UPDATE scient_legacy_reconciliation_state SET revision=1,source_token='[12,"source",1,"now"]'`;
  yield* sql`INSERT INTO projection_thread_activities
  (activity_id,thread_id,tone,kind,summary,payload_json,created_at)
  SELECT 'item:'||key,'t','ok','test','activity',${JSON.stringify({ body: "a".repeat(6000) })},'now'
   FROM json_each(${JSON.stringify(Array.from({ length: 320 }, (_, i) => i))})`;
  yield* sql`INSERT INTO scient_legacy_reconciliation_changes
  (change_id,revision,thread_id,table_name,row_key,after_json,resolved)
  SELECT '1:projection_thread_activities:'||json_array(activity_id),1,'t','projection_thread_activities',json_array(activity_id),
    json_object('activity_id',activity_id,'thread_id',thread_id,'turn_id',turn_id,'tone',tone,'kind',kind,'summary',summary,
    'payload_json',payload_json,'created_at',created_at,'sequence',sequence),1 FROM projection_thread_activities`;
});

const seedModern = (
  sql: SqlClient.SqlClient,
  count = 192,
) => sql`INSERT INTO orchestration_v2_projection_turn_items
 (turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
 SELECT 'tool:'||key,'modern',key,'dynamic_tool','completed','now',
 json_object('id','tool:'||key,'type','dynamic_tool','toolName','read','input','notes','output',
 ${"Example text ☃".repeat(1600)}||key),0 FROM json_each(${JSON.stringify(Array.from({ length: count }, (_, i) => i))})`;

it.effect.each(["legacy", "modern"])(
  "reduces occupied pages, reclaims space and makes the second pass a no-op (%s)",
  (kind) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const pages = sql<{ page_count: number }>`PRAGMA page_count`.pipe(
        Effect.map((r) => r[0]!.page_count),
      );
      const initial = yield* pages;
      if (kind === "modern") yield* seedModern(sql);
      else yield* seedImport(sql);
      const before = yield* pages;
      let state: Activity = "idle";
      const run = maintainHistory(sql, Effect.succeed("idle"), (next) => {
        state = next;
      }).pipe(
        Effect.provideService(Clock.Clock, {
          ...(yield* Clock.Clock),
          sleep: () => Effect.yieldNow,
        }),
      );
      yield* maintainHistory(sql, Effect.succeed("low-space"), (next) => {
        state = next;
      });
      assert.equal(state, "low-space");
      assert.deepEqual(yield* sql`SELECT * FROM scient_storage_progress`, []);
      yield* run;
      assert.equal(state, "complete");
      yield* sql`PRAGMA incremental_vacuum(8192)`;
      const after = yield* pages;
      yield* Effect.logInfo("Synthetic SQLite page comparison", { kind, initial, before, after });
      assert.isBelow(after - initial, (before - initial) * (kind === "modern" ? 0.65 : 0.8));
      const progress = yield* sql`SELECT * FROM scient_storage_progress ORDER BY job`;
      yield* run;
      assert.deepEqual(yield* sql`SELECT * FROM scient_storage_progress ORDER BY job`, progress);
      assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
      if (kind === "legacy") {
        assert.deepEqual(yield* sql`SELECT count(*) AS n FROM projection_thread_activities`, [
          { n: 320 },
        ]);
        assert.deepEqual(yield* sql`SELECT removed FROM scient_import_receipts`, [
          { removed: 320 },
        ]);
      } else {
        assert.deepEqual(
          yield* sql`SELECT count(*) AS n FROM scient_read_turn_items
     WHERE json_extract(payload_json,'$.output')=${"Example text ☃".repeat(1600)}||ordinal`,
          [{ n: 192 }],
        );
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json='{}',scient_packed=NULL WHERE ordinal=0`;
        assert.deepEqual(
          yield* sql`SELECT payload_json FROM scient_read_turn_items WHERE ordinal=0`,
          [{ payload_json: "{}" }],
        );
      }
    }).pipe(Effect.provide(layerMemory)),
);

it.effect("keeps pending threads, divergent copies and previous versions through repair", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedImport(sql);
    yield* sql`UPDATE scient_legacy_reconciliation_state SET source_token='[12,"source"]'`;
    yield* retireImportPage(sql);
    assert.deepEqual(yield* sql`SELECT count(*) AS n FROM scient_legacy_reconciliation_changes`, [
      { n: 320 },
    ]);
    yield* sql`UPDATE scient_legacy_reconciliation_state SET source_token='[12,"source",1,null]'`;
    yield* sql`UPDATE scient_storage_progress SET cursor=0`;
    yield* sql`UPDATE scient_legacy_reconciliation_changes SET resolved=0 WHERE rowid=1`;
    yield* retireImportPage(sql);
    assert.deepEqual(yield* sql`SELECT count(*) AS n FROM scient_legacy_reconciliation_changes`, [
      { n: 320 },
    ]);
    yield* sql`UPDATE scient_legacy_reconciliation_changes SET resolved=1,before_json='old' WHERE rowid=1`;
    yield* sql`UPDATE scient_legacy_reconciliation_changes SET after_json='different' WHERE rowid=2`;
    yield* sql`UPDATE scient_storage_progress SET cursor=0`;
    yield* retireImportPage(sql);
    assert.deepEqual(
      yield* sql`SELECT rowid FROM scient_legacy_reconciliation_changes WHERE rowid<=128 ORDER BY rowid`,
      [{ rowid: 1 }, { rowid: 2 }],
    );
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("a newer write wins even if it keeps the original timestamp and length", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedModern(sql);
    let changed = false;
    yield* packProjectionPage(sql, "turn_items").pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        if (changed || !statement.compile()[0].includes("SET payload_json=json_remove"))
          return Effect.succeed(statement);
        changed = true;
        return sql`UPDATE orchestration_v2_projection_turn_items SET payload_json=replace(payload_json,'Example','Altered') WHERE ordinal=0`.pipe(
          Effect.provideService(Statement.CurrentTransformer, undefined),
          Effect.orDie,
          Effect.as(statement),
        );
      }),
    );
    assert.isTrue(changed);
    assert.deepEqual(
      yield* sql`SELECT scient_packed,instr(payload_json,'Altered')>0 AS latest
 FROM orchestration_v2_projection_turn_items WHERE ordinal=0`,
      [{ scient_packed: null, latest: 1 }],
    );
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("defers a repeatedly failing page and continues with later history", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedModern(sql);
    yield* sql`CREATE TRIGGER refused BEFORE UPDATE OF scient_packed ON orchestration_v2_projection_turn_items
      WHEN OLD.ordinal=0 BEGIN SELECT RAISE(ABORT,'refused'); END`;
    const failures = new Map<string, number>();
    const run = maintainHistory(sql, Effect.succeed("idle"), () => {}, failures).pipe(
      Effect.provideService(Clock.Clock, { ...(yield* Clock.Clock), sleep: () => Effect.yieldNow }),
    );
    for (let i = 0; i < 4; i++) yield* run;
    assert.deepEqual(
      yield* sql`SELECT count(*) AS n FROM orchestration_v2_projection_turn_items WHERE scient_packed IS NOT NULL`,
      [{ n: 176 }],
    );
    assert.deepEqual(
      yield* sql`SELECT skipped FROM scient_storage_progress WHERE job='turn_items'`,
      [{ skipped: 16 }],
    );
    yield* sql`DROP TRIGGER refused`;
    yield* sql`UPDATE scient_storage_progress SET next_sweep=691200000`;
    yield* run;
    assert.deepEqual(
      yield* sql`SELECT converted,skipped FROM scient_storage_progress WHERE job='turn_items'`,
      [{ converted: 192, skipped: 0 }],
    );
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("revisits output after a run settles without waiting for the weekly sweep", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedModern(sql);
    yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
    VALUES ('active','modern',1,'codex','running','now','{}')`;
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET run_id='active' WHERE ordinal=1`;
    const pass = maintainHistory(sql, Effect.succeed("idle"), () => {}).pipe(
      Effect.provideService(Clock.Clock, { ...(yield* Clock.Clock), sleep: () => Effect.yieldNow }),
    );
    yield* pass;
    const count = sql`SELECT count(scient_packed) AS n FROM orchestration_v2_projection_turn_items`;
    assert.deepEqual(yield* count, [{ n: 191 }]);
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id='active'`;
    yield* pass;
    assert.deepEqual(yield* count, [{ n: 192 }]);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("defers the actual failed summary after a long gap and converts the next one", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<49)
    INSERT INTO scient_history_bodies SELECT randomblob(32),2,'{}' FROM seq`;
    for (const id of ["first", "second"]) {
      const body = JSON.stringify({ text: id.repeat(20000) });
      yield* sql`INSERT INTO scient_history_bodies VALUES(scient_sha256_v1(CAST(${body} AS BLOB)),${body.length},${body})`;
      yield* sql`INSERT INTO scient_handoff_shared_sources SELECT ${id},'{}',hash,bytes FROM scient_history_bodies WHERE rowid=last_insert_rowid()`;
    }
    yield* sql`CREATE TRIGGER deny_frame BEFORE INSERT ON scient_history_frames WHEN NEW.hash=
    (SELECT hash FROM scient_history_bodies WHERE rowid=50) BEGIN SELECT RAISE(ABORT,'refused'); END`;
    const run = maintainHistory(sql, Effect.succeed("idle"), () => {}, new Map()).pipe(
      Effect.provideService(Clock.Clock, { ...(yield* Clock.Clock), sleep: () => Effect.yieldNow }),
    );
    for (let i = 0; i < 4; i++) yield* run;
    assert.deepEqual(
      yield* sql`SELECT rowid,typeof(body) AS form FROM scient_history_bodies WHERE rowid>=50 ORDER BY rowid`,
      [
        { rowid: 50, form: "text" },
        { rowid: 51, form: "blob" },
      ],
    );
    assert.deepEqual(
      yield* sql`SELECT skipped FROM scient_storage_progress WHERE job='summaries'`,
      [{ skipped: 1 }],
    );
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("keeps functional tool documents visible to retention even with no inline flag", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedModern(sql);
    for (const [index, key] of [
      "htmlRender",
      "t3McpApp",
      "preview_recording_stop",
      "historical_system_message",
    ].entries()) {
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json=json_set(payload_json,'$.output',${key + "a".repeat(5000)}) WHERE ordinal=${index}`;
    }
    yield* packProjectionPage(sql, "turn_items");
    assert.deepEqual(
      yield* sql`SELECT ordinal FROM orchestration_v2_projection_turn_items WHERE ordinal<=4 AND scient_packed IS NULL ORDER BY ordinal`,
      [{ ordinal: 0 }, { ordinal: 1 }, { ordinal: 2 }, { ordinal: 3 }],
    );
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("retires an exact multi-megabyte insertion on its own and preserves its source", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedImport(sql);
    const data = JSON.stringify({ text: "x".repeat(2 * 1024 * 1024) });
    yield* sql`UPDATE projection_thread_activities SET payload_json=${data} WHERE activity_id='item:0'`;
    yield* sql`UPDATE scient_legacy_reconciliation_changes SET after_json=json_set(after_json,'$.payload_json',${data}) WHERE rowid=1`;
    yield* retireImportPage(sql);
    assert.deepEqual(
      yield* sql`SELECT min(rowid) AS first FROM scient_legacy_reconciliation_changes`,
      [{ first: 2 }],
    );
    assert.deepEqual(
      yield* sql`SELECT payload_json=${data} AS exact FROM projection_thread_activities WHERE activity_id='item:0'`,
      [{ exact: 1 }],
    );
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("revisits reused rowids even when the rebuilt projections reach the old cursor", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const run = maintainHistory(sql, Effect.succeed("idle"), () => {}).pipe(
      Effect.provideService(Clock.Clock, { ...(yield* Clock.Clock), sleep: () => Effect.yieldNow }),
    );
    yield* sql`INSERT INTO scient_storage_progress(job,cursor,next_sweep)
      VALUES ('turn_items',2,604800000),('context_handoffs',2,604800000)`;
    const output = "text".repeat(2048);
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
      SELECT value,'parent',key,'dynamic_tool','completed','now',json_object('type','dynamic_tool','output',${output}),0
      FROM json_each('["a","b","c"]')`;
    yield* sql`INSERT INTO orchestration_v2_projection_context_handoffs
      (context_handoff_id,thread_id,target_run_id,to_provider_thread_id,strategy,status,updated_at,payload_json)
      SELECT value,'parent',value,'p','test','ready','now',${JSON.stringify({ delivery: { status: "injected", omittedItemIds: [output] } })}
      FROM json_each('["a","b","c"]')`;
    yield* run;
    assert.deepEqual(
      yield* sql`SELECT job,converted FROM scient_storage_progress
      WHERE job IN ('turn_items','context_handoffs') ORDER BY job`,
      [
        { job: "context_handoffs", converted: 3 },
        { job: "turn_items", converted: 3 },
      ],
    );
  }).pipe(Effect.provide(layerMemory)),
);

it.effect(
  "visits settled tools at the tail while preserving the backlog cursor and counting each write once",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedModern(sql, 768);
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET status='running' WHERE ordinal=512`;
      let observed = false;
      const sample = Effect.gen(function* () {
        if (observed) return;
        observed = true;
        assert.deepEqual(
          yield* sql`SELECT cursor,converted,skipped FROM scient_storage_progress WHERE job='turn_items'`,
          [{ cursor: 0, converted: 16, skipped: 0 }],
        );
        assert.deepEqual(
          yield* sql`SELECT min(ordinal) AS first FROM orchestration_v2_projection_turn_items WHERE scient_packed IS NOT NULL`,
          [{ first: 513 }],
        );
      });
      yield* maintainHistory(
        sql,
        Effect.succeed("idle"),
        () => {},
        undefined,
        undefined,
        sample.pipe(Effect.orDie),
      ).pipe(
        Effect.provideService(Clock.Clock, {
          ...(yield* Clock.Clock),
          sleep: () => Effect.yieldNow,
        }),
      );
      assert.isTrue(observed);
      assert.deepEqual(
        yield* sql`SELECT converted,skipped FROM scient_storage_progress WHERE job='turn_items'`,
        [{ converted: 767, skipped: 0 }],
      );
    }).pipe(Effect.provide(layerMemory)),
);

it.effect("times progress writes but excludes between-page work inside summary packing", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const body = JSON.stringify({ text: "summary".repeat(20000) });
    yield* sql`INSERT INTO scient_history_bodies VALUES(scient_sha256_v1(CAST(${body} AS BLOB)),${body.length},${body})`;
    yield* sql`INSERT INTO scient_handoff_shared_sources SELECT 'summary','{}',hash,bytes FROM scient_history_bodies`;
    const pace = new HistoryPacing();
    let progressWrites = 0;
    let insideSummary = false;
    const after = Effect.gen(function* () {
      assert.isUndefined(yield* MaintenanceTiming);
      const [frame] =
        yield* sql`SELECT 1 FROM scient_history_frames f JOIN scient_history_bodies b ON b.hash=f.hash WHERE typeof(b.body)='text' LIMIT 1`;
      if (frame) insideSummary = true;
    });
    yield* maintainHistory(
      sql,
      Effect.succeed("idle"),
      () => {},
      undefined,
      pace,
      after.pipe(Effect.orDie),
    ).pipe(
      Effect.provideService(Clock.Clock, { ...(yield* Clock.Clock), sleep: () => Effect.yieldNow }),
      Effect.provideService(Statement.CurrentTransformer, (statement) =>
        Effect.map(MaintenanceTiming, (timing) => {
          if (statement.compile()[0].includes("SET next_sweep=")) {
            assert.strictEqual(timing, pace.timing);
            progressWrites++;
          }
          return statement;
        }),
      ),
    );
    assert.isTrue(insideSummary);
    assert.equal(progressWrites, 5);
  }).pipe(Effect.provide(layerMemory)),
);
