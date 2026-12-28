import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2GetArchivedShellSnapshotInput } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(ThreadId)));

// Seek reverse links by family root; transfers and delegated children can cross families.
// Include archived ancestors for inherited tag visibility. UNION stops cycles and deduplicates.
export const archiveShellOptions = Effect.fn("ArchivedThreadRelationships.options")(function* (
  sql: SqlClient.SqlClient,
  input: OrchestrationV2GetArchivedShellSnapshotInput,
) {
  if (input.relationships === undefined) return { location: "archive" } as const;
  const { threadId, linkedThreadIds } = input.relationships;
  const rows = yield* sql<{ readonly thread_id: string }>`
    WITH RECURSIVE related(id) AS (
      SELECT ${threadId}
      UNION
      SELECT value FROM json_each(${encodeIds(linkedThreadIds)})
      UNION
      SELECT child.thread_id FROM orchestration_v2_projection_threads child
        INDEXED BY orchestration_v2_projection_threads_root_thread_idx
      WHERE CASE WHEN json_valid(child.payload_json)
        THEN json_extract(child.payload_json, '$.lineage.rootThreadId') END = (
          SELECT json_extract(payload_json, '$.lineage.rootThreadId')
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId} AND json_valid(payload_json)
        )
        AND child.deleted_at IS NULL AND child.archived_at IS NOT NULL
        AND CASE WHEN NOT json_valid(child.payload_json) THEN NULL
          WHEN json_extract(child.payload_json, '$.forkedFrom.type') = 'run'
          THEN json_extract(child.payload_json, '$.forkedFrom.threadId')
          ELSE json_extract(child.payload_json, '$.lineage.parentThreadId') END = ${threadId}
      UNION
      SELECT CASE WHEN t.thread_id = ${threadId} AND json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
        THEN json_extract(t.payload_json, '$.forkedFrom.threadId')
        ELSE json_extract(t.payload_json, '$.lineage.parentThreadId') END
      FROM related CROSS JOIN orchestration_v2_projection_threads t ON t.thread_id = related.id
      -- Beyond the immediate parent follow only inherited visibility (isListedThreadLineage).
      WHERE t.deleted_at IS NULL AND CASE WHEN json_valid(t.payload_json) THEN
        t.thread_id = ${threadId} OR (t.archived_at IS NOT NULL AND (
          json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
          OR json_extract(t.payload_json, '$.lineage.sideChat') = 1
          OR json_extract(t.payload_json, '$.lineage.workflowStep') = 1
        ))
      END
    )
    SELECT t.thread_id FROM related
    CROSS JOIN orchestration_v2_projection_threads t ON t.thread_id = related.id
    WHERE t.deleted_at IS NULL AND t.archived_at IS NOT NULL
  `;
  return {
    location: "archive",
    threadIds: rows.map((row) => ThreadId.make(row.thread_id)),
  } as const;
});
