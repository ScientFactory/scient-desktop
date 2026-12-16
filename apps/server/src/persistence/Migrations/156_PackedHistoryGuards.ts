// SCIENT-OWNED. Reads prefer the packed bytes. A header-only rewrite would silently
// keep serving stale content, even when the replacement JSON is valid.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  createHistoryViews as createPrevious,
  dropHistoryViews as dropPrevious,
} from "./155_FramedHandoffs.ts";

const projections = ["turn_items", "context_handoffs"] as const;

const installGuards = Effect.fn("PackedHistoryGuards.install")(function* (
  sql: SqlClient.SqlClient,
) {
  for (const job of projections) {
    const table = sql(`orchestration_v2_projection_${job}`);
    yield* sql`CREATE TRIGGER ${sql(`scient_guard_${job}`)}
      BEFORE UPDATE OF payload_json ON ${table}
      WHEN OLD.scient_packed IS NOT NULL AND NEW.scient_packed IS OLD.scient_packed
      BEGIN SELECT RAISE(ABORT, 'Replace or clear scient_packed when rewriting packed history'); END`;

    // Rebuilds can reuse rowids and grow past the previous high-water mark before
    // the next pass. Queue the earliest affected position just as updates do.
    const eligible =
      job === "turn_items"
        ? sql`NEW.type IN ('command_execution','dynamic_tool') AND NEW.status IN ('completed','interrupted','failed','cancelled')`
        : sql`NEW.status IN ('ready','failed','superseded')`;
    yield* sql`CREATE TRIGGER ${sql(`scient_reinsert_${job}`)}
      AFTER INSERT ON ${table}
      WHEN NEW.scient_packed IS NULL AND ${eligible} AND octet_length(NEW.payload_json)>=4096
        AND NEW.rowid <= (SELECT cursor FROM scient_storage_progress WHERE job=${sql.literal(`'${job}'`)})
      BEGIN INSERT INTO scient_storage_progress(job,cursor) VALUES(${sql.literal(`'revisit_${job}'`)},NEW.rowid-1)
        ON CONFLICT(job) DO UPDATE SET cursor=min(cursor,excluded.cursor); END`;
  }
});

export const dropHistoryViews = Effect.fn("PackedHistoryGuards.dropHistoryViews")(function* (
  sql: SqlClient.SqlClient,
) {
  for (const job of projections) {
    yield* sql`DROP TRIGGER IF EXISTS ${sql(`scient_guard_${job}`)}`;
    yield* sql`DROP TRIGGER IF EXISTS ${sql(`scient_reinsert_${job}`)}`;
  }
  yield* dropPrevious(sql);
});

export const createHistoryViews = Effect.fn("PackedHistoryGuards.createHistoryViews")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* createPrevious(sql);
  yield* installGuards(sql);
});

export default Effect.gen(function* () {
  yield* installGuards(yield* SqlClient.SqlClient);
});
