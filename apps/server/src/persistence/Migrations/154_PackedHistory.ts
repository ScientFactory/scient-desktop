// SCIENT-OWNED. The main ledger gates older servers before they can write a packed database.
// Only allocate empty structures here. Existing history is converted after server activation.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Wrap future projection rebuilds in the migration transaction with drop, ALTER and create.
// Preserve this version of the column lists when replaying this migration.
export const dropHistoryViews = Effect.fn("PackedHistory.dropHistoryViews")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`DROP TRIGGER IF EXISTS scient_revisit_turn_items`;
  yield* sql`DROP TRIGGER IF EXISTS scient_revisit_context_handoffs`;
  yield* sql`DROP TRIGGER IF EXISTS scient_revisit_runs`;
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
  // Keep one low-water mark per projection even when a run finishes while a page is in flight.
  yield* sql`CREATE TRIGGER scient_revisit_turn_items AFTER UPDATE OF status,payload_json ON orchestration_v2_projection_turn_items
    WHEN NEW.scient_packed IS NULL AND NEW.type IN ('command_execution','dynamic_tool')
      AND NEW.status IN ('completed','interrupted','failed','cancelled') AND octet_length(NEW.payload_json)>=4096
    BEGIN INSERT INTO scient_storage_progress(job,cursor) VALUES('revisit_turn_items',NEW.rowid-1)
      ON CONFLICT(job) DO UPDATE SET cursor=min(cursor,excluded.cursor); END`;
  yield* sql`CREATE TRIGGER scient_revisit_context_handoffs AFTER UPDATE OF status,payload_json ON orchestration_v2_projection_context_handoffs
    WHEN NEW.scient_packed IS NULL AND NEW.status IN ('ready','failed','superseded') AND octet_length(NEW.payload_json)>=4096
    BEGIN INSERT INTO scient_storage_progress(job,cursor) VALUES('revisit_context_handoffs',NEW.rowid-1)
      ON CONFLICT(job) DO UPDATE SET cursor=min(cursor,excluded.cursor); END`;
  yield* sql`CREATE TRIGGER scient_revisit_runs AFTER UPDATE OF status ON orchestration_v2_projection_runs
    WHEN OLD.status<>NEW.status AND NEW.status IN ('completed','interrupted','failed','cancelled','rolled_back')
    BEGIN INSERT INTO scient_storage_progress(job,cursor)
      SELECT 'revisit_turn_items',min(rowid)-1 FROM orchestration_v2_projection_turn_items
      WHERE run_id=NEW.run_id AND scient_packed IS NULL AND type IN ('command_execution','dynamic_tool')
        AND octet_length(payload_json)>=4096 HAVING min(rowid) IS NOT NULL
      ON CONFLICT(job) DO UPDATE SET cursor=min(cursor,excluded.cursor); END`;
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE orchestration_v2_projection_turn_items ADD COLUMN scient_packed BLOB`;
  yield* sql`ALTER TABLE orchestration_v2_projection_context_handoffs ADD COLUMN scient_packed BLOB`;
  yield* sql`CREATE TABLE scient_storage_progress (
    job TEXT PRIMARY KEY, owner TEXT NOT NULL DEFAULT '', cursor INTEGER NOT NULL, converted INTEGER NOT NULL DEFAULT 0,
    saved_bytes INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, next_sweep INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID`;
  yield* createHistoryViews(sql);
});
