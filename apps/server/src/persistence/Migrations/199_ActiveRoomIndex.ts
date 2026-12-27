import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Settings refreshes the list every 30 seconds. Only parse threads with a room.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_room_idx
    ON orchestration_v2_projection_threads(thread_id)
    WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.room.id') END IS NOT NULL
  `;
});
