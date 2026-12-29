import {
  OrchestrationV2ProviderSessionJson,
  OrchestrationV2ProviderThreadJson,
  OrchestrationV2RunJson,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

const Run = OrchestrationV2RunJson.mapFields(({ providerInstanceId, status }) => ({
  providerInstanceId,
  status,
}));
const Session = OrchestrationV2ProviderSessionJson.mapFields(({ driver, status }) => ({
  driver,
  status,
}));
const Thread = OrchestrationV2ProviderThreadJson.mapFields(
  ({ driver, status, pendingBackgroundTasks }) => ({ driver, status, pendingBackgroundTasks }),
);
const decodeRun = Schema.decodeUnknownEffect(Schema.fromJsonString(Run));
const decodeSession = Schema.decodeUnknownEffect(Schema.fromJsonString(Session));
const decodeThread = Schema.decodeUnknownEffect(Schema.fromJsonString(Thread));

export interface ProviderActivityCandidates {
  readonly runs: ReadonlyArray<typeof Run.Type>;
  readonly sessions: ReadonlyArray<typeof Session.Type>;
  readonly threads: ReadonlyArray<typeof Thread.Type>;
}

// Match getThreadRecords membership, not startup recovery: only bindings own sessions,
// and either kind of subagent can link work to a surviving thread. Archives still count.
export const readProviderActivityCandidates = Effect.fn(
  "ProjectionStore.getProviderActivityCandidates",
)(function* (
  sql: SqlClient.SqlClient,
  recoveryRuns: Statement.Fragment,
  pendingProviderThreads: Statement.Fragment,
) {
  const rows = yield* sql<{
    readonly kind: "run" | "session" | "thread";
    readonly payload_json: string;
  }>`
      SELECT 'run' AS kind, run.payload_json
      FROM (${recoveryRuns}) AS run
      CROSS JOIN orchestration_v2_projection_threads AS owner ON owner.thread_id = run.thread_id
      WHERE run.status <> 'queued' AND owner.deleted_at IS NULL
      UNION ALL
      SELECT 'session', session.payload_json
      FROM orchestration_v2_projection_provider_sessions AS session
      WHERE session.rowid IN (
        SELECT rowid FROM orchestration_v2_projection_provider_sessions
          INDEXED BY orchestration_v2_projection_provider_sessions_instance_status_idx
        WHERE status IN ('starting', 'running', 'waiting')
      ) AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_provider_session_bindings AS binding
        CROSS JOIN orchestration_v2_projection_threads AS owner ON owner.thread_id = binding.thread_id
        WHERE binding.provider_session_id = session.provider_session_id AND owner.deleted_at IS NULL
      )
      UNION ALL
      SELECT 'thread', pt.payload_json
      FROM (${pendingProviderThreads}) AS pending
      CROSS JOIN orchestration_v2_projection_provider_threads AS pt
        ON pt.provider_thread_id = pending.provider_thread_id
      WHERE EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads AS owner
        WHERE owner.thread_id = pending.thread_id AND owner.deleted_at IS NULL
        UNION ALL
        SELECT 1 FROM orchestration_v2_projection_nodes AS node
        CROSS JOIN orchestration_v2_projection_threads AS owner ON owner.thread_id = node.thread_id
        WHERE node.node_id = pending.owner_node_id AND owner.deleted_at IS NULL
        UNION ALL
        SELECT 1 FROM orchestration_v2_projection_subagents AS task
          INDEXED BY orchestration_v2_projection_subagents_provider_thread_idx
        CROSS JOIN orchestration_v2_projection_threads AS owner ON owner.thread_id = task.thread_id
        WHERE task.provider_thread_id = pending.provider_thread_id AND owner.deleted_at IS NULL
      )
  `;
  const runs: Array<typeof Run.Type> = [];
  const sessions: Array<typeof Session.Type> = [];
  const threads: Array<typeof Thread.Type> = [];
  for (const row of rows) {
    if (row.kind === "run") runs.push(yield* decodeRun(row.payload_json));
    else if (row.kind === "session") sessions.push(yield* decodeSession(row.payload_json));
    else threads.push(yield* decodeThread(row.payload_json));
  }
  return { runs, sessions, threads };
});
