import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The only existing rows indexed here are one small summary digest per archived source. Source rows remain authoritative until the worker verifies the replacement.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX IF NOT EXISTS scient_sources_summary ON scient_handoff_shared_sources(summary_hash)`;
  yield* sql`CREATE TABLE IF NOT EXISTS scient_history_frames (
    hash BLOB NOT NULL, offset INTEGER NOT NULL, frame BLOB NOT NULL, message_kind TEXT,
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

  yield* sql`CREATE TABLE IF NOT EXISTS scient_fork_blocks(block INTEGER PRIMARY KEY,digest BLOB NOT NULL UNIQUE)`;
  yield* sql`CREATE TABLE IF NOT EXISTS scient_fork_members(
   block INTEGER NOT NULL,position INTEGER NOT NULL,source_thread_id TEXT NOT NULL,
   source_item_id TEXT NOT NULL,item_type TEXT NOT NULL,message_id TEXT,
   turn_start INTEGER NOT NULL,user_turn INTEGER NOT NULL,PRIMARY KEY(block,position)
 ) WITHOUT ROWID`;
  // Recursive purge protection needs one edge per distinct source in a block.
  // Blocks are immutable. Only their last release removes the edges.
  yield* sql`CREATE TABLE IF NOT EXISTS scient_fork_block_sources(
    block INTEGER NOT NULL, source_thread_id TEXT NOT NULL,PRIMARY KEY(block,source_thread_id)
  ) WITHOUT ROWID`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS scient_fork_block_source AFTER INSERT ON scient_fork_members
    BEGIN INSERT INTO scient_fork_block_sources VALUES(NEW.block,NEW.source_thread_id) ON CONFLICT DO NOTHING; END`;
  yield* sql`CREATE INDEX IF NOT EXISTS scient_members_type ON scient_fork_members(block,item_type,position)`;
  yield* sql`CREATE INDEX IF NOT EXISTS scient_members_item ON scient_fork_members(source_item_id,source_thread_id)`;
  yield* sql`CREATE INDEX IF NOT EXISTS scient_members_message ON scient_fork_members(message_id,source_thread_id) WHERE message_id IS NOT NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS scient_members_turn ON scient_fork_members(block,position) WHERE turn_start=1`;
  yield* sql`CREATE TABLE IF NOT EXISTS scient_fork_spans(
   thread_id TEXT NOT NULL, base INTEGER NOT NULL, block INTEGER NOT NULL,
   PRIMARY KEY(thread_id,base)
 ) WITHOUT ROWID`;
  yield* sql`CREATE INDEX IF NOT EXISTS scient_spans_block ON scient_fork_spans(block)`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS scient_fork_release AFTER DELETE ON scient_fork_spans
 WHEN NOT EXISTS (SELECT 1 FROM scient_fork_spans WHERE block=OLD.block)
 BEGIN
   DELETE FROM scient_fork_block_sources WHERE block=OLD.block;
   DELETE FROM scient_fork_members WHERE block=OLD.block;
   DELETE FROM scient_fork_blocks WHERE block=OLD.block;
 END`;
  yield* sql`CREATE VIEW IF NOT EXISTS scient_read_fork_history AS
 SELECT *,position-position%32 AS block_start FROM scient_fork_history
 UNION ALL
 SELECT s.thread_id,m.position,m.source_thread_id,m.source_item_id,m.item_type,m.message_id,
 m.turn_start,m.user_turn,s.base FROM scient_fork_spans s JOIN scient_fork_members m ON m.block=s.block`;

  yield* sql`CREATE TABLE IF NOT EXISTS scient_import_receipts (
   thread_id TEXT NOT NULL, revision INTEGER NOT NULL, removed INTEGER NOT NULL,
   digest BLOB NOT NULL, PRIMARY KEY(thread_id,revision)
 ) WITHOUT ROWID`;
});
