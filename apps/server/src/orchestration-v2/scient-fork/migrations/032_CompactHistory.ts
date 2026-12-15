import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Only empty structures. Source rows remain authoritative until the worker verifies the replacement.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS scient_history_frames (
    hash BLOB NOT NULL, offset INTEGER NOT NULL, frame BLOB NOT NULL,
    PRIMARY KEY (hash, offset)
  ) WITHOUT ROWID`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS scient_history_frames_cleanup AFTER DELETE ON scient_history_bodies
 BEGIN DELETE FROM scient_history_frames WHERE hash=OLD.hash; END`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS scient_history_frames_invalidate AFTER UPDATE ON scient_history_bodies
 WHEN typeof(NEW.body)='text' OR NEW.hash<>OLD.hash OR NEW.bytes<>OLD.bytes
 BEGIN DELETE FROM scient_history_frames WHERE hash=OLD.hash; END`;
  // Only full-value consumers (equality checks and attachment retention) reassemble a summary.
  yield* sql`CREATE VIEW IF NOT EXISTS scient_read_history_bodies AS
 SELECT hash,bytes, CASE WHEN typeof(body)='text' THEN body ELSE CAST(scient_checked_body_v1(
 (SELECT CAST(group_concat(scient_frame_v1(frame,f.hash,offset,b.bytes),'' ORDER BY offset) AS BLOB)
 FROM scient_history_frames AS f WHERE f.hash=b.hash),b.hash) AS TEXT) END AS body
 FROM scient_history_bodies AS b`;
});
