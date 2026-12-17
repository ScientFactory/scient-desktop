import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { homeWidgetIdFromToolItem } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { packProjectionPage } from "../../orchestration-v2/scient-fork/PackedHistory.ts";
import { runMigrations } from "../Migrations.ts";
import { widgetBackfill } from "../scientHomeWidgetBackfill.ts";
import original from "./158_HomeWidgetInlineWorkOutput.ts";

const prepare = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 157 });
  const insert = (id: string, raw: string, inline = 0, kind = "dynamic_tool") => sql`
    INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
    VALUES (${id},'thread',1,${kind},'completed','now',${raw},${inline})
  `;
  const inline = sql<{ id: string }>`
    SELECT turn_item_id AS id FROM orchestration_v2_projection_turn_items
    WHERE inline_work_output = 1 ORDER BY turn_item_id
  `.pipe(Effect.map((rows) => rows.map((row) => row.id)));
  return { sql, insert, inline };
});
const upgrade = runMigrations({ toMigrationInclusive: 158 });
const memory = NodeSqliteClient.layer({ filename: ":memory:" });

it.effect("finds widget candidates in the covering index before reading their payloads", () =>
  Effect.gen(function* () {
    const { sql } = yield* prepare;
    const plan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN ${widgetBackfill(sql)}`;
    const details = plan.map((row) => row.detail).join("\n");
    assert.include(
      details,
      "USING COVERING INDEX orchestration_v2_projection_turn_items_fold_run_idx",
    );
    assert.include(
      details,
      "SEARCH orchestration_v2_projection_turn_items USING INTEGER PRIMARY KEY",
    );
  }).pipe(Effect.provide(memory)),
);

it.effect(
  "preserves widget cards, uncertain names, packed headers and existing flags across upgrade",
  () =>
    Effect.gen(function* () {
      const { sql, insert, inline } = yield* prepare;
      const output = { homeWidgetId: "widget", note: "t3_widget_set", data: "x".repeat(8_000) };
      for (const name of [
        "t3_widget_set",
        "mcp__t3-code__t3_widget_set",
        "scient_widget_set",
        "execute",
      ]) {
        const tool = { type: "dynamic_tool", toolName: name, output };
        assert.strictEqual(homeWidgetIdFromToolItem(tool), "widget");
        yield* insert(name, JSON.stringify(tool));
      }
      const incidental = { type: "dynamic_tool", toolName: "read", output };
      assert.isUndefined(homeWidgetIdFromToolItem(incidental));
      yield* insert("incidental", JSON.stringify(incidental));
      yield* insert("already-inline", '{"toolName":"read"}', 1);
      yield* insert("other-kind", '{"toolName":"t3_widget_set"}', 0, "command_execution");
      yield* insert("plain-execute", '{"toolName":"execute"}');
      yield* insert("unknown", '{"toolName":null,"input":{"toolName":"t3_widget_set"}}');
      yield* insert("missing", '{"input":{"toolName":"t3_widget_set"}}');
      yield* insert("malformed", '{"toolName":"t3_widget_set"');
      yield* insert("wildcard", '{"toolName":"T3-WIDGET-SET"}');
      yield* insert("nul", JSON.stringify({ toolName: "scient-x\0_t3_widget_set" }));
      yield* insert("blank", '{"toolName":"  ","input":{"toolName":"t3_widget_set"}}');
      yield* insert("invalid", '{"toolName":42,"input":{"toolName":"t3_widget_set"}}');
      yield* insert("packed", '{"toolName":"t3_widget_set"}');
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items SET scient_packed = zeroblob(50)
        WHERE turn_item_id = 'packed'
      `;

      // Compare the shipped migration on the same corpus. It also pins unrelated tools
      // whose output contains the name, even though clients cannot show them as widgets.
      yield* original;
      const old = yield* inline;
      assert.include(old, "incidental");
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items SET inline_work_output = 0
        WHERE turn_item_id <> 'already-inline'
      `;
      assert.deepStrictEqual(yield* upgrade, [[158, "HomeWidgetInlineWorkOutput"]]);
      assert.deepStrictEqual(
        yield* inline,
        old.filter((id) => id !== "incidental"),
      );
      assert.deepStrictEqual(yield* upgrade, []);
      yield* packProjectionPage(sql, "turn_items");
      assert.deepStrictEqual(
        yield* sql`
          SELECT turn_item_id, payload_json FROM scient_read_turn_items
          WHERE turn_item_id <> 'packed' AND packed_output
        `,
        [{ turn_item_id: "incidental", payload_json: JSON.stringify(incidental) }],
      );
    }).pipe(Effect.provide(memory)),
);

it.effect(
  "uses the original backfill if the fold index is absent and never revisits a recorded 158",
  () =>
    Effect.gen(function* () {
      const { sql, insert, inline } = yield* prepare;
      yield* sql`DROP INDEX orchestration_v2_projection_turn_items_fold_run_idx`;
      yield* insert("old", '{"toolName":"read","output":"t3_widget_set"}');
      yield* upgrade;
      assert.deepStrictEqual(yield* inline, ["old"]);
      yield* insert("after", '{"toolName":"t3_widget_set"}');
      assert.deepStrictEqual(yield* upgrade, []);
      assert.deepStrictEqual(yield* inline, ["old"]);
    }).pipe(Effect.provide(memory)),
);
