import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Reverse lookups for a single source. Keep one entry per block/source pair,
// and index only legacy handoff positions that still need the fork view.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX IF NOT EXISTS scient_fork_blocks_by_source
    ON scient_fork_block_sources(source_thread_id)`;
  yield* sql`CREATE INDEX IF NOT EXISTS scient_handoff_fork_owner
    ON scient_handoff_history(view_thread_id) WHERE body_id IS NULL AND fork_position IS NOT NULL`;
  // Standalone Scient ledgers need not have the upstream projection yet.
  if (
    (yield* sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='orchestration_v2_projection_threads'`)
      .length
  ) {
    yield* sql`CREATE INDEX IF NOT EXISTS scient_run_forks_by_source
      ON orchestration_v2_projection_threads(json_extract(payload_json,'$.forkedFrom.threadId'))
      WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.forkedFrom.type') END='run'`;
  }
});
