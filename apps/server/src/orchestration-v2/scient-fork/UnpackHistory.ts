import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Schema from "effect/Schema";
import { validateLedger } from "./scientMigrator.ts";
import { unpackForkSpan } from "./ForkBlocks.ts";

class UnsupportedHistory extends Schema.TaggedError<UnsupportedHistory>()(
  "UnsupportedHistory",
  {},
) {
  override get message() {
    return "Use the Scient build matching this history format.";
  }
}

// Only run under Doctor's exclusive lock. Each step decodes and verifies before
// clearing the packed representation in the very same transaction. On failure,
// keep the pause and mixed reader so the next attempt can continue.
export const unpackHistory = Effect.fn("Storage.unpackHistory")(function* <E, R>(
  checkSpace: Effect.Effect<void, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* validateLedger(sql);
  const [format] = yield* sql`SELECT 1 FROM scient_schema_migrations WHERE migration_id=32
    AND name='compact-history'
    AND EXISTS (SELECT 1 FROM effect_sql_migrations WHERE migration_id=154 AND name='PackedHistory')`;
  if (!format) return yield* new UnsupportedHistory();
  yield* checkSpace;
  yield* sql`INSERT INTO scient_storage_progress(job,cursor) VALUES ('paused',1)
    ON CONFLICT(job) DO UPDATE SET cursor=1`;
  // Doctor also operates on pre-159 files without running pending migrations.
  const [events] =
    yield* sql`SELECT 1 FROM effect_sql_migrations WHERE migration_id=159 AND name='PackedImportEvents'`;
  let count = 0;
  for (const name of [
    "orchestration_v2_projection_turn_items",
    "orchestration_v2_projection_context_handoffs",
    "scient_history_bodies",
    ...(events ? ["orchestration_events"] : []),
  ]) {
    const summaries = name === "scient_history_bodies";
    const handoffs = name === "orchestration_v2_projection_context_handoffs";
    const eligible = summaries ? sql`typeof(body)='blob'` : sql`scient_packed IS NOT NULL`;
    const restore = summaries
      ? sql`body=(SELECT r.body FROM scient_read_history_bodies r WHERE r.hash=scient_history_bodies.hash)`
      : handoffs
        ? sql`payload_json=CAST(scient_unpack_handoff_v2(scient_packed) AS TEXT),scient_packed=NULL`
        : sql`payload_json=CAST(scient_unpack_v1(scient_packed) AS TEXT),scient_packed=NULL`;
    let last: number | undefined;
    for (;;) {
      yield* checkSpace;
      const after = last === undefined ? sql`1` : sql`rowid>${last}`;
      const rows: readonly { pos: number }[] = yield* sql<{
        pos: number;
      }>`UPDATE ${sql(name)} SET ${restore}
        WHERE rowid IN (SELECT rowid FROM ${sql(name)} WHERE ${after} AND ${eligible}
          ORDER BY rowid LIMIT ${summaries || handoffs ? 1 : 8}) RETURNING rowid AS pos`;
      if (!rows.length) break;
      count += rows.length;
      last = Math.max(...rows.map((r) => r.pos));
    }
  }
  for (;;) {
    yield* checkSpace;
    if (!(yield* unpackForkSpan(sql))) break;
    count++;
  }
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM scient_history_frames WHERE NOT EXISTS(
       SELECT 1 FROM scient_history_bodies b WHERE b.hash=scient_history_frames.hash AND typeof(b.body)='blob')`;
      yield* sql`DELETE FROM scient_storage_progress WHERE job IN ('activities','turn_items','context_handoffs','summaries','summary-stage','forks','revisit_turn_items','revisit_context_handoffs','rescan')`;
    }),
  );
  yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
  return count;
});
