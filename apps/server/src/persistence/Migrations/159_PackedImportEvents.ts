// SCIENT-OWNED. The main ledger fences older servers and offline repair tools.
// Leave every existing row untouched until adaptive maintenance visits it.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE orchestration_events ADD COLUMN scient_packed BLOB`;
  yield* sql`CREATE TRIGGER scient_guard_import_events
    BEFORE UPDATE OF payload_json ON orchestration_events
    WHEN OLD.scient_packed IS NOT NULL AND NEW.scient_packed IS OLD.scient_packed
      AND NEW.event_type <> 'thread.deleted'
    BEGIN SELECT RAISE(ABORT, 'Clear scient_packed when rewriting packed events'); END`;
  // Online and offline purge can turn a surviving stream head into a tombstone.
  // Never let that tombstone retain or replay a former activity.
  yield* sql`CREATE TRIGGER scient_clear_import_tombstone
    AFTER UPDATE OF event_type, payload_json ON orchestration_events
    WHEN NEW.event_type='thread.deleted' AND NEW.scient_packed IS NOT NULL
    BEGIN UPDATE orchestration_events SET scient_packed=NULL WHERE sequence=NEW.sequence; END`;
});
