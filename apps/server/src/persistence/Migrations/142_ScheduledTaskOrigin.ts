import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The thread and request message an agent scheduled a task from, so its runs can report back
// there. Kept apart from thread_id, which the user can rebind.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN origin_thread_id TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN origin_message_id TEXT`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_origin_thread
    ON scheduled_tasks(origin_thread_id)
    WHERE origin_thread_id IS NOT NULL
  `;
});
