// SCIENT-OWNED. The main ledger gates older servers before they can write a packed database.
// Only allocate empty structures here. Existing history is converted after server activation.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Wrap future projection rebuilds in the migration transaction with drop, ALTER and create.
// Preserve this version of the column lists when replaying this migration.
export const dropHistoryViews = Effect.fn("PackedHistory.dropHistoryViews")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`DROP VIEW IF EXISTS scient_read_turn_items`;
  yield* sql`DROP VIEW IF EXISTS scient_read_context_handoffs`;
});
export const createHistoryViews = Effect.fn("PackedHistory.createHistoryViews")(function* (
  sql: SqlClient.SqlClient,
) {
  // Keep the metadata used by partial and covering indexes in payload_json. The views expose
  // the original byte-for-byte JSON for readers that need content, including fork freezes.
  yield* sql`CREATE VIEW scient_read_turn_items AS
    SELECT rowid AS rowid, turn_item_id, thread_id, run_id, node_id, provider_thread_id,
      provider_turn_id, parent_item_id, ordinal, type, status, updated_at, inline_work_output, scient_packed IS NOT NULL AS packed_output,
      CASE WHEN scient_packed IS NULL THEN payload_json
        ELSE CAST(scient_unpack_v1(scient_packed) AS TEXT) END AS payload_json
    FROM orchestration_v2_projection_turn_items`;
  yield* sql`CREATE VIEW scient_read_context_handoffs AS
    SELECT rowid AS rowid, context_handoff_id, thread_id, target_run_id, to_provider_thread_id,
      strategy, status, updated_at, payload_json AS header_json, CASE WHEN scient_packed IS NULL THEN payload_json
        ELSE CAST(scient_unpack_v1(scient_packed) AS TEXT) END AS payload_json
    FROM orchestration_v2_projection_context_handoffs`;
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE orchestration_v2_projection_turn_items ADD COLUMN scient_packed BLOB`;
  yield* sql`ALTER TABLE orchestration_v2_projection_context_handoffs ADD COLUMN scient_packed BLOB`;
  yield* createHistoryViews(sql);
  yield* sql`CREATE TABLE scient_storage_progress (
    job TEXT PRIMARY KEY, owner TEXT NOT NULL DEFAULT '', cursor INTEGER NOT NULL, converted INTEGER NOT NULL DEFAULT 0,
    saved_bytes INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, next_sweep INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID`;
});
