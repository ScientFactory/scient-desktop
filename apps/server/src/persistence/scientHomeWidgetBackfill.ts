// SCIENT-OWNED. Only for pending 158. Keep its shipped SQL as a fallback for profiles
// without the fold index. Applied ledgers never revisit the inline flags.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import original from "./Migrations/158_HomeWidgetInlineWorkOutput.ts";

// homeWidgetIdFromToolItem accepts only widget tools and Code Mode's execute.
// Keep T3's check for those and uncertain names. Incidental matches in unrelated
// tools stay foldable. Migration 145 indexes this exact expression for every
// supported inline flag (writers store 0 or 1).
export const widgetBackfill = (sql: SqlClient.SqlClient) => sql`
  UPDATE orchestration_v2_projection_turn_items
  SET inline_work_output = 1
  WHERE rowid IN (
    SELECT candidate_id FROM (
      SELECT rowid AS candidate_id, CASE WHEN type = 'dynamic_tool' AND json_valid(payload_json)
        THEN json_extract(payload_json, '$.toolName') END AS tool_name
      FROM orchestration_v2_projection_turn_items
        INDEXED BY orchestration_v2_projection_turn_items_fold_run_idx
      WHERE inline_work_output >= 0 AND inline_work_output <> 1 AND type = 'dynamic_tool'
    )
    WHERE typeof(tool_name) <> 'text' OR trim(tool_name) = '' OR instr(tool_name, char(0)) > 0
      OR tool_name LIKE '%widget%' OR tool_name LIKE '%execute%'
  ) AND payload_json LIKE '%"toolName":"%t3_widget_set"%'
`;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [index] = yield* sql`
    SELECT 1 FROM sqlite_schema WHERE type = 'index'
      AND name = 'orchestration_v2_projection_turn_items_fold_run_idx'
  `;
  if (!index) return yield* original;
  yield* widgetBackfill(sql);
});
