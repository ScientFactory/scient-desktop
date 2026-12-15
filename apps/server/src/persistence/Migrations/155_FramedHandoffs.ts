// SCIENT-OWNED. The main ledger gates older servers and Doctor before any v2 writes.
// Only change the reader here. Existing receipts are packed by background maintenance.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { createHistoryViews as createV1Views } from "./154_PackedHistory.ts";

const replaceHandoffView = Effect.fn("FramedHandoffs.replaceHandoffView")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`DROP VIEW scient_read_context_handoffs`;
  yield* sql`CREATE VIEW scient_read_context_handoffs AS
    SELECT rowid AS rowid, context_handoff_id, thread_id, target_run_id, to_provider_thread_id,
      strategy, status, updated_at, payload_json AS header_json, CASE WHEN scient_packed IS NULL THEN payload_json
        ELSE CAST(scient_unpack_handoff_v2(scient_packed) AS TEXT) END AS payload_json
    FROM orchestration_v2_projection_context_handoffs`;
});

// Rebuild both views and their triggers after a future projection schema change.
export { dropHistoryViews } from "./154_PackedHistory.ts";
export const createHistoryViews = Effect.fn("FramedHandoffs.createHistoryViews")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* createV1Views(sql);
  yield* replaceHandoffView(sql);
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* replaceHandoffView(sql);
  yield* sql`UPDATE scient_storage_progress SET cursor=0, next_sweep=0 WHERE job='context_handoffs'`;
});
