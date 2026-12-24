import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The latest answer orders messages by run ordinal, which no message index has. Triggers keep one
 * row per finished assistant message with text, keyed that way, through every projection write.
 * The reader re-checks the live rows, so this only has to hold a superset. Text test: `trimmedMessageText`.
 */
// SQLite may evaluate an AND's operands in any order; CASE guarantees malformed JSON is never parsed.
const ANSWERS = (row: string) => `CASE
  WHEN ${row}.role = 'assistant'
    AND ${row}.streaming = 0
    AND ${row}.run_id IS NOT NULL
    AND json_valid(${row}.payload_json)
  THEN coalesce(trim(json_extract(${row}.payload_json, '$.text'),
    char(9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195,
      8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)
  ) <> '', 0)
  ELSE 0
END`;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE scient_latest_answer_candidates (
      thread_id TEXT NOT NULL,
      run_ordinal INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      message_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      PRIMARY KEY (thread_id, run_ordinal, created_at, message_id)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE UNIQUE INDEX scient_latest_answer_candidates_message_idx
    ON scient_latest_answer_candidates(message_id)
  `;
  yield* sql`
    CREATE INDEX scient_latest_answer_candidates_run_idx
    ON scient_latest_answer_candidates(run_id)
  `;

  yield* sql.unsafe(`
    INSERT INTO scient_latest_answer_candidates (
      thread_id, run_ordinal, created_at, message_id, run_id
    )
    SELECT m.thread_id, r.ordinal, m.created_at, m.message_id, m.run_id
    FROM orchestration_v2_projection_messages m
    JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
    WHERE m.role = 'assistant' AND m.streaming = 0 AND ${ANSWERS("m")}
  `);

  // INSERT OR REPLACE removes the row it replaces without firing delete triggers while
  // recursive_triggers is off, so insert triggers clear whatever that row could have indexed. A
  // message has one key, so every message insert drops its row, answer or not.
  yield* sql.unsafe(`
    CREATE TRIGGER scient_latest_answer_message_insert
    AFTER INSERT ON orchestration_v2_projection_messages
    BEGIN
      DELETE FROM scient_latest_answer_candidates WHERE message_id = new.message_id;
      INSERT INTO scient_latest_answer_candidates (
        thread_id, run_ordinal, created_at, message_id, run_id
      )
      SELECT new.thread_id, run.ordinal, new.created_at, new.message_id, new.run_id
      FROM orchestration_v2_projection_runs run
      WHERE run.run_id = new.run_id AND ${ANSWERS("new")};
    END
  `);
  // Streaming deltas fail both ANSWERS checks on the role and streaming columns, so they cost
  // two column comparisons. Upserts name every column, so compare the values that matter.
  yield* sql.unsafe(`
    CREATE TRIGGER scient_latest_answer_message_update
    AFTER UPDATE OF message_id, thread_id, run_id, role, streaming, created_at, payload_json
    ON orchestration_v2_projection_messages
    WHEN (${ANSWERS("old")} OR ${ANSWERS("new")})
      AND (
        old.message_id IS NOT new.message_id
        OR old.thread_id IS NOT new.thread_id
        OR old.run_id IS NOT new.run_id
        OR old.created_at IS NOT new.created_at
        OR ${ANSWERS("old")} IS NOT ${ANSWERS("new")}
      )
    BEGIN
      DELETE FROM scient_latest_answer_candidates
      WHERE message_id IN (old.message_id, new.message_id);
      INSERT INTO scient_latest_answer_candidates (
        thread_id, run_ordinal, created_at, message_id, run_id
      )
      SELECT new.thread_id, run.ordinal, new.created_at, new.message_id, new.run_id
      FROM orchestration_v2_projection_runs run
      WHERE run.run_id = new.run_id AND ${ANSWERS("new")};
    END
  `);
  yield* sql`
    CREATE TRIGGER scient_latest_answer_message_delete
    AFTER DELETE ON orchestration_v2_projection_messages
    WHEN old.role = 'assistant'
    BEGIN
      DELETE FROM scient_latest_answer_candidates WHERE message_id = old.message_id;
    END
  `;

  // A run's rows are rebuilt from its messages when it appears (imported history can write a
  // run's messages before the run) or changes identity or ordinal. Lifecycle updates skip this.
  // A run is also unique by (thread_id, ordinal): rows in its new slot belong to a run that a
  // REPLACE removed there, or to this one.
  const rebuildRunRows = `
      DELETE FROM scient_latest_answer_candidates WHERE run_id = new.run_id;
      DELETE FROM scient_latest_answer_candidates
      WHERE thread_id = new.thread_id AND run_ordinal = new.ordinal;
      INSERT INTO scient_latest_answer_candidates (
        thread_id, run_ordinal, created_at, message_id, run_id
      )
      SELECT m.thread_id, new.ordinal, m.created_at, m.message_id, m.run_id
      FROM orchestration_v2_projection_messages m
      WHERE m.run_id = new.run_id AND ${ANSWERS("m")};`;
  yield* sql.unsafe(`
    CREATE TRIGGER scient_latest_answer_run_insert
    AFTER INSERT ON orchestration_v2_projection_runs
    BEGIN${rebuildRunRows}
    END
  `);
  yield* sql.unsafe(`
    CREATE TRIGGER scient_latest_answer_run_update
    AFTER UPDATE OF run_id, ordinal ON orchestration_v2_projection_runs
    WHEN old.run_id IS NOT new.run_id OR old.ordinal IS NOT new.ordinal
    BEGIN
      DELETE FROM scient_latest_answer_candidates WHERE run_id = old.run_id;${rebuildRunRows}
    END
  `);
  yield* sql`
    CREATE TRIGGER scient_latest_answer_run_delete
    AFTER DELETE ON orchestration_v2_projection_runs
    BEGIN
      DELETE FROM scient_latest_answer_candidates WHERE run_id = old.run_id;
    END
  `;
});
