/** SCIENT-OWNED. What T3's deleted-thread purge must also know about Scient's history owners. */
import type * as Statement from "effect/sql/Statement";
import type * as SqlClient from "effect/sql/SqlClient";

/** Whether a deleted thread still holds a Scient fork's frozen copies of what it showed. */
export const scientHoldsDeletedThreadContent = (sql: SqlClient.SqlClient) => sql`
  (EXISTS (SELECT 1 FROM scient_fork_frozen_items WHERE thread_id = thread.thread_id)
 OR EXISTS (SELECT 1 FROM scient_read_fork_history WHERE thread_id = thread.thread_id)
 OR EXISTS (SELECT 1 FROM scient_fork_inherited_activity WHERE thread_id=thread.thread_id))
`;

const forkTables = [
  "scient_fork_frozen_items",
  "scient_fork_history",
  "scient_fork_spans",
] as const;
const activityTable = "scient_fork_inherited_activity";
// Offline compaction has exclusive access and can remove all rows for each eligible thread.
export const scientThreadContentTables = [...forkTables, activityTable] as const;

/** The graph can change while an earlier batch yields. Recheck it in each delete.
 * A span drops its immutable block only after the last owner releases it. */
export const purgeScientThreadBatches = (
  sql: SqlClient.SqlClient,
  threadId: string,
  batchSize: number,
  eligible: Statement.Fragment,
) => [
  ...forkTables.map((name) => {
    const key = sql(name === "scient_fork_spans" ? "base" : "position");
    return sql`DELETE FROM ${sql(name)} WHERE thread_id=${threadId}
      AND ${key} IN (SELECT ${key} FROM ${sql(name)} WHERE thread_id=${threadId} LIMIT ${batchSize})
      AND ${threadId} IN (${eligible}) RETURNING 1 AS purged`;
  }),
  sql`DELETE FROM ${sql(activityTable)} WHERE thread_id=${threadId}
      AND ${threadId} IN (${eligible}) RETURNING 1 AS purged`,
];

/**
 * Recursive `shown` branches: a Scient fork shows its sources' items by reference
 * (`scient_read_fork_history`), so a deleted source stays while a fork that shows it does.
 */
export const scientShownSources = (sql: SqlClient.SqlClient) => sql`
  UNION
  SELECT history.source_thread_id
  FROM shown
  JOIN scient_fork_history AS history ON history.thread_id = shown.thread_id
  UNION
  SELECT member.source_thread_id FROM shown
  JOIN scient_fork_spans AS span ON span.thread_id=shown.thread_id
  JOIN scient_fork_block_sources AS member ON member.block=span.block
`;

/**
 * Non-recursive `shown` seeds. T3 seeds only what live run forks show; a live Scient fork shows its
 * sources through `scient_fork_history` and compact spans instead. Like T3's seed, it starts from
 * deleted threads only, since only they are candidates; the recursion adds their own sources.
 */
export const scientLiveForkShownThreads = (sql: SqlClient.SqlClient) => sql`
  UNION
  SELECT dead.thread_id FROM orchestration_v2_projection_threads AS dead
  WHERE dead.deleted_at IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM scient_fork_history AS history
      JOIN orchestration_v2_projection_threads AS live ON live.thread_id = history.thread_id
      WHERE history.source_thread_id = dead.thread_id AND live.deleted_at IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM scient_fork_block_sources AS member
      JOIN scient_fork_spans AS span ON span.block = member.block
      JOIN orchestration_v2_projection_threads AS live ON live.thread_id = span.thread_id
      WHERE member.source_thread_id = dead.thread_id AND live.deleted_at IS NULL
    )
  )
`;

/** Recursive `candidate` branches: deleting a Scient fork can release the sources it showed. */
export const scientCandidateSources = (sql: SqlClient.SqlClient) => sql`
  UNION
  SELECT history.source_thread_id
  FROM candidate
  JOIN scient_fork_history AS history ON history.thread_id = candidate.thread_id
  UNION
  SELECT member.source_thread_id FROM candidate
  JOIN scient_fork_spans AS span ON span.thread_id=candidate.thread_id
  JOIN scient_fork_block_sources AS member ON member.block=span.block
`;

/**
 * Non-recursive `shown` seeds. A saved handoff reads an item without a frozen body from its source
 * thread, or from a fork view's frozen copy (`view_thread_id`, `fork_position`); a range reads its
 * view's fork membership, frozen copies and inherited sources. Nothing records when a handoff's
 * reader is done, so these threads stay, and the recursion keeps what a view shows.
 */
export const scientHandoffShownThreads = (sql: SqlClient.SqlClient) => sql`
  UNION
  SELECT source_thread_id FROM scient_handoff_history WHERE body_id IS NULL
  UNION
  SELECT view_thread_id FROM scient_handoff_history
  WHERE body_id IS NULL AND fork_position IS NOT NULL
  UNION
  SELECT view_thread_id FROM scient_handoff_history_ranges
`;

/**
 * Discovery walks from every live owner to its sources once on a reader.
 * On the writer, invert the same edges for just the candidate. UNION breaks
 * cycles, and a deleted intermediate owner can itself still have a live viewer.
 * Handoffs and pending merge-backs are roots, not recursive edges.
 */
export const scientBatchGraph = (sql: SqlClient.SqlClient, threadId: string) => sql`
  WITH RECURSIVE candidate(thread_id) AS (SELECT ${threadId}),
  owners(thread_id) AS (
    SELECT thread_id FROM candidate
    UNION
    SELECT fork.thread_id FROM owners o
    JOIN orchestration_v2_projection_threads fork
      ON json_extract(fork.payload_json,'$.forkedFrom.threadId') = o.thread_id
    WHERE CASE WHEN json_valid(fork.payload_json) THEN json_extract(fork.payload_json,'$.forkedFrom.type') END='run'
    UNION
    -- Invert shownThreads' fallback for a damaged run fork.
    SELECT fork.thread_id FROM owners o
    JOIN orchestration_v2_projection_context_transfers transfer
      ON transfer.source_thread_id=o.thread_id AND transfer.type='fork'
    JOIN orchestration_v2_projection_threads fork ON fork.thread_id=transfer.target_thread_id
    WHERE NOT json_valid(fork.payload_json)
    UNION
    SELECT history.thread_id FROM owners o
    JOIN scient_fork_history history ON history.source_thread_id=o.thread_id
    UNION
    SELECT span.thread_id FROM owners o
    JOIN scient_fork_block_sources member ON member.source_thread_id=o.thread_id
    JOIN scient_fork_spans span ON span.block=member.block
  ),
  shown(thread_id) AS (
    SELECT thread_id FROM candidate WHERE EXISTS (
      SELECT 1 FROM owners o WHERE
        EXISTS (SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id=o.thread_id AND deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_context_transfers transfer
          JOIN orchestration_v2_projection_threads target ON target.thread_id=transfer.target_thread_id
          WHERE transfer.source_thread_id=o.thread_id AND transfer.type='merge_back'
            AND transfer.status='pending' AND target.deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM scient_handoff_history
          WHERE source_thread_id=o.thread_id AND body_id IS NULL)
        OR EXISTS (SELECT 1 FROM scient_handoff_history
          WHERE view_thread_id=o.thread_id AND body_id IS NULL AND fork_position IS NOT NULL)
        OR EXISTS (SELECT 1 FROM scient_handoff_history_ranges WHERE view_thread_id=o.thread_id)
    )
  )
`;

/** Every thread, live or deleted, whose steps a Scient fork or a saved handoff reads by reference. */
export const scientReferencedThreads = (sql: SqlClient.SqlClient) => sql`
  SELECT source_thread_id FROM scient_fork_history WHERE source_thread_id IS NOT NULL
  UNION
  SELECT source_thread_id FROM scient_fork_block_sources
  UNION
  SELECT source_thread_id FROM scient_handoff_history
  WHERE body_id IS NULL AND source_thread_id IS NOT NULL
  UNION
  SELECT view_thread_id FROM scient_handoff_history
  WHERE body_id IS NULL AND view_thread_id IS NOT NULL
  UNION
  SELECT view_thread_id FROM scient_handoff_history_ranges WHERE view_thread_id IS NOT NULL
`;
