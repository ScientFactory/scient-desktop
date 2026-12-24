import { writeMembership } from "./ForkBlocks.ts";
import { shownTurnMetadataSql } from "./ContextHistorySql.ts";
/**
 * Freeze membership and order at acceptance so source rollback, deletion, or new turns cannot
 * change the fork. Point directly to item owners for one-level reads; copy in-flight items and
 * plans. Clear inherited provider/run references while preserving original identity.
 */
import { TurnItemId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { decodeTurnItemRow } from "./projectionRowJson.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export interface ForkHistoryEntry {
  /** Admission only. Identify the exact snapshot when an interleaved turn was removed. */
  readonly parentPosition?: number;
  /** The conversation that stores the item. */
  readonly sourceThreadId: ThreadId;
  readonly sourceItemId: TurnItemId;
  readonly type: OrchestrationV2TurnItem["type"];
  /** The message a user or assistant item stands for. */
  readonly messageId: string | null;
  /** A message that started a turn, and whether the user wrote it: history windows count these. */
  readonly turnStart: boolean;
  readonly userTurn: boolean;
}

/** The history entry for an item, by the projection store's turn-start rule. */
export function forkHistoryEntry(
  sourceThreadId: ThreadId,
  sourceItemId: TurnItemId,
  item: OrchestrationV2TurnItem,
): ForkHistoryEntry {
  const turnStart =
    item.type === "user_message" &&
    (item.inputIntent === "turn_start" || item.inputIntent === "queued_turn");
  return {
    sourceThreadId,
    sourceItemId,
    type: item.type,
    messageId:
      item.type === "user_message" || item.type === "assistant_message" ? item.messageId : null,
    turnStart,
    userTurn: turnStart && item.createdBy === "user",
  };
}

export class ForkHistoryReadError extends Schema.TaggedError<ForkHistoryReadError>()(
  "ForkHistoryReadError",
  { threadId: ThreadId, detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

/** Items still changing at the cut are copied, never shared. */
function isInFlightTurnItem(item: OrchestrationV2TurnItem): boolean {
  return (
    ["idle", "pending", "running", "waiting"].includes(item.status) ||
    ("streaming" in item && item.streaming === true)
  );
}

const SETTLED_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

/** Runs whose items the source may still change, even items already completed. */
export function openRunIds(runs: ReadonlyArray<OrchestrationV2Run>): ReadonlySet<string> {
  return new Set(runs.filter((run) => !SETTLED_RUN_STATUSES.has(run.status)).map((run) => run.id));
}

/**
 * Retained items a fork owns as copies: anything the source may still change
 * (in-flight work, or any item of a run that has not settled), and history the
 * fork can act on.
 */
export function isCopiedForkItem(
  item: OrchestrationV2TurnItem,
  openRuns: ReadonlySet<string>,
): boolean {
  return (
    isInFlightTurnItem(item) ||
    (item.runId !== null && openRuns.has(item.runId)) ||
    item.type === "proposed_plan" ||
    item.type === "todo_list" ||
    item.type === "handoff"
  );
}

/**
 * The frozen-history fields every inherited or copied item carries: no run,
 * node or provider authority, and the original it stands for. Matches what a
 * copied item has always looked like, so history readers treat both alike.
 */
export function frozenHistoryFields(item: OrchestrationV2TurnItem) {
  return {
    runId: null,
    nodeId: null as OrchestrationV2TurnItem["nodeId"],
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    status: ["idle", "pending", "running", "waiting"].includes(item.status)
      ? ("interrupted" as const)
      : item.status,
    inheritedFrom: item.inheritedFrom ?? {
      threadId: item.threadId,
      itemId: item.id,
      runId: item.runId,
      status: item.status,
    },
  };
}

/** An item of another conversation, as the fork shows it at `position`. */
export function presentInheritedItem(
  item: OrchestrationV2TurnItem,
  position: number,
  forkThreadId: ThreadId,
): OrchestrationV2TurnItem {
  // The fork shows it as its own: detail and image reads go through the fork,
  // which serves the version it shows.
  const frozen = {
    ...item,
    ...frozenHistoryFields(item),
    threadId: forkThreadId,
    ordinal: position,
  };
  if (frozen.type !== "fork") return frozen as OrchestrationV2TurnItem;
  const { providerThreadId: _providerThreadId, ...fork } = frozen;
  return fork as OrchestrationV2TurnItem;
}

/**
 * Records the fork's inherited history, in order, in the caller's transaction,
 * after its thread is created. Rows its parent fork shows in a kept version
 * keep that version too, so a fork of a fork shows what its parent showed.
 */
export const writeForkHistory = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  entries: ReadonlyArray<ForkHistoryEntry>,
) =>
  entries.length === 0
    ? Effect.void
    : Effect.gen(function* () {
        const [parent] = yield* sql<{ id: string; lastBase: number | null; frozen: number }>`
          WITH parent AS (
            SELECT json_extract(payload_json, '$.lineage.parentThreadId') AS id
            FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
          )
          SELECT id, (SELECT MAX(base) FROM scient_fork_spans WHERE thread_id = parent.id) AS lastBase,
            EXISTS(SELECT 1 FROM scient_fork_frozen_items WHERE thread_id = parent.id) AS frozen
          FROM parent WHERE id IS NOT NULL
        `;
        yield* writeMembership(
          sql,
          threadId,
          entries.map((entry) => [
            entry.sourceThreadId,
            entry.sourceItemId,
            entry.type,
            entry.messageId,
            entry.turnStart ? 1 : 0,
            entry.userTurn ? 1 : 0,
          ]),
          parent,
        );
        // Probe the parent by frozen slot, including both its tail and full
        // blocks. Expanding the entire parent view is expensive for short cuts.
        if (parent?.frozen === 1) {
          const moved = entries.flatMap((entry, at) =>
            entry.parentPosition === undefined ? [] : [[at, entry.parentPosition]],
          );
          yield* sql`
          INSERT OR IGNORE INTO scient_fork_frozen_items (thread_id, position, item_json, message_json)
          WITH inherited AS MATERIALIZED (
            SELECT p.source_thread_id, p.source_item_id, k.position
            FROM scient_fork_frozen_items k
            CROSS JOIN scient_fork_history p ON p.thread_id=k.thread_id AND p.position=k.position
            WHERE k.thread_id=${parent.id}
            UNION ALL
            SELECT m.source_thread_id, m.source_item_id, k.position
            FROM scient_fork_frozen_items k
            CROSS JOIN scient_fork_spans s ON s.thread_id=k.thread_id AND s.base=k.position/32*32
            CROSS JOIN scient_fork_members m ON m.block=s.block AND m.position=k.position
            WHERE k.thread_id=${parent.id}
          ), shifted AS MATERIALIZED (
            -- Integer affinity lets SQLite index the join instead of scanning
            -- every shifted position for each frozen item.
            SELECT CAST(json_extract(value,'$[0]') AS INTEGER) AS child, json_extract(value,'$[1]') AS original
            FROM json_each(${encodeJson(moved)})
          )
          SELECT fork.thread_id, fork.position, kept.item_json, kept.message_json
          FROM scient_read_fork_history AS fork
          CROSS JOIN inherited ON inherited.source_thread_id = fork.source_thread_id
            AND inherited.source_item_id = fork.source_item_id
          CROSS JOIN scient_fork_frozen_items AS kept
            ON kept.thread_id = ${parent.id} AND kept.position = inherited.position
          LEFT JOIN shifted ON shifted.child=fork.position
          WHERE fork.thread_id = ${threadId}
            -- An explicit cut always names its original slot. For older plans
            -- allow an identity match only when a different item held this slot.
            AND CASE WHEN shifted.original IS NOT NULL THEN inherited.position=shifted.original
              ELSE inherited.position=fork.position OR NOT EXISTS (
                SELECT 1 FROM scient_fork_history p
                WHERE p.thread_id=${parent.id} AND p.position=fork.position
                  AND p.source_thread_id=fork.source_thread_id AND p.source_item_id=fork.source_item_id
                UNION ALL
                SELECT 1 FROM scient_fork_spans s
                CROSS JOIN scient_fork_members m ON m.block=s.block AND m.position=fork.position
                WHERE s.thread_id=${parent.id} AND s.base=fork.block_start
                  AND m.source_thread_id=fork.source_thread_id AND m.source_item_id=fork.source_item_id
              ) END
        `;
        }
        // The shown history is frozen from here: its latest user times are fixed.
        yield* sql`
          INSERT OR REPLACE INTO scient_fork_inherited_activity
            (thread_id, user_message_at, authored_user_message_at)
          SELECT ${threadId}, MAX(at), MAX(CASE WHEN authored THEN at END)
          FROM (
            SELECT COALESCE(json_extract(frozen.message_json, '$.updatedAt'), message.updated_at) AS at,
              json_extract(COALESCE(frozen.message_json, message.payload_json), '$.createdBy') = 'user'
                AS authored
            FROM scient_read_fork_history AS history
            JOIN orchestration_v2_projection_messages AS message
              ON message.message_id = history.message_id
            LEFT JOIN scient_fork_frozen_items AS frozen
              ON frozen.thread_id = history.thread_id AND frozen.position = history.position
            WHERE history.thread_id = ${threadId}
              AND history.item_type = 'user_message'
              AND history.source_thread_id <> ${threadId}
          )
        `;
      });

export interface ForkHistoryIndexRow extends ForkHistoryEntry {
  readonly position: number;
}

/**
 * The fork's inherited history without payloads, in order; empty for any other
 * thread. Reads only the history list, so it costs the same however large the
 * shown items are.
 */
export const readForkHistoryIndex = Effect.fn("ForkHistory.readIndex")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  positions?: readonly [first: number, last: number],
  /** Only rows of these item types. */
  types?: ReadonlyArray<string>,
) {
  const rows = yield* sql<{
    readonly position: number;
    readonly source_thread_id: string;
    readonly source_item_id: string;
    readonly item_type: OrchestrationV2TurnItem["type"];
    readonly message_id: string | null;
    readonly turn_start: number;
    readonly user_turn: number;
  }>`
    SELECT position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn
    FROM scient_read_fork_history
    WHERE thread_id = ${threadId}
      ${positions === undefined ? sql`` : sql`AND block_start BETWEEN ${Math.floor(positions[0] / 32) * 32} AND ${positions[1]} AND position BETWEEN ${positions[0]} AND ${positions[1]}`}
      ${types === undefined ? sql`` : sql`AND item_type IN (SELECT value FROM json_each(${encodeJson(types)}))`}
    ORDER BY position
  `;
  return rows.map((row): ForkHistoryIndexRow => ({
    position: row.position,
    sourceThreadId: ThreadId.make(row.source_thread_id),
    sourceItemId: TurnItemId.make(row.source_item_id),
    type: row.item_type,
    messageId: row.message_id,
    turnStart: row.turn_start === 1,
    userTurn: row.user_turn === 1,
  }));
});

/** Projected rows for the given index rows, read and presented as the fork shows them. */
export const readForkHistoryRows = Effect.fn("ForkHistory.readRows")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  index: ReadonlyArray<ForkHistoryIndexRow>,
) {
  if (index.length === 0) return [];
  const first = index[0]!.position;
  const last = index.at(-1)!.position;
  // Read the rows' positions, preferring a version kept for the fork. A
  // contiguous run reads by range; scattered rows read only themselves.
  const scattered = last - first + 1 !== index.length;
  const byPosition = new Map(
    (yield* sql<{ readonly position: number; readonly payload_json: string | null }>`
      SELECT history.position, ${shownTurnMetadataSql(sql)} AS payload_json
      FROM scient_read_fork_history AS history
      LEFT JOIN scient_fork_frozen_items AS frozen
        ON frozen.thread_id = history.thread_id AND frozen.position = history.position
      LEFT JOIN scient_read_turn_items AS item
        ON item.turn_item_id = history.source_item_id
      WHERE history.thread_id = ${threadId}
        AND history.block_start BETWEEN ${Math.floor(first / 32) * 32} AND ${last} AND history.position BETWEEN ${first} AND ${last}
        ${
          scattered
            ? sql`AND history.position IN (SELECT value FROM json_each(${encodeJson(index.map((row) => row.position))}))`
            : sql``
        }
    `).map((row) => [row.position, row.payload_json] as const),
  );
  const payloads = index.map((row) => byPosition.get(row.position) ?? null);
  const missing = payloads.findIndex((payload) => payload === null);
  if (missing >= 0)
    return yield* new ForkHistoryReadError({
      threadId,
      detail: `Inherited history item ${index[missing]!.sourceItemId} is missing.`,
    });
  const items = yield* Effect.forEach(payloads, (payload) => decodeTurnItemRow(payload!));
  return index.map(
    (row, at) =>
      ({
        visibility: "inherited" as const,
        sourceThreadId: row.sourceThreadId,
        sourceItemId: row.sourceItemId,
        // The fork's own copies are already frozen; only shared items are presented.
        item:
          row.sourceThreadId === threadId
            ? items[at]!
            : presentInheritedItem(items[at]!, row.position, threadId),
      }) satisfies Omit<OrchestrationV2ProjectedTurnItem, "position">,
  );
});

/** Whether the thread is a fork with a history list. */
export const hasForkHistory = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{ readonly present: number }>`
    SELECT 1 AS present FROM scient_read_fork_history WHERE thread_id = ${threadId} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

/**
 * Count by readCanonicalProjection's rules so a window of this many rows ends at the fork boundary;
 * copied rows before the boundary do not count.
 */
export const readForkLocalExtent = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  anchorItemId?: TurnItemId,
) =>
  sql<{
    readonly boundary: number | null;
    readonly rows: number;
    readonly turn_starts: number | null;
    readonly user_turns: number | null;
  }>`
    SELECT boundary.ordinal AS boundary, COUNT(item.turn_item_id) AS rows,
      SUM(CASE WHEN item.type = 'user_message'
        AND json_extract(item.payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
        THEN 1 ELSE 0 END) AS turn_starts,
      SUM(CASE WHEN item.type = 'user_message'
        AND json_extract(item.payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
        AND json_extract(item.payload_json, '$.createdBy') = 'user'
        THEN 1 ELSE 0 END) AS user_turns
    FROM orchestration_v2_projection_turn_items AS boundary
    LEFT JOIN orchestration_v2_projection_turn_items AS item
      ON item.thread_id = boundary.thread_id
      AND item.ordinal >= boundary.ordinal
      AND item.ordinal <= COALESCE(
        (
          SELECT anchor.ordinal FROM orchestration_v2_projection_turn_items AS anchor
          WHERE anchor.thread_id = boundary.thread_id AND anchor.turn_item_id = ${anchorItemId ?? null}
        ),
        9223372036854775807
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs AS run
        WHERE run.run_id = item.run_id
          AND (
            run.status = 'rolled_back'
            OR (
              run.status = 'cancelled'
              AND item.type = 'user_message'
              AND json_extract(item.payload_json, '$.inputIntent') = 'queued_turn'
            )
          )
      )
      AND NOT (
        item.type = 'run_interrupt_result'
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_run_attempts AS attempt
          WHERE attempt.run_id = item.run_id
            AND attempt.root_node_id = item.node_id
            AND attempt.status = 'superseded'
        )
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items AS request
          WHERE request.thread_id = item.thread_id
            AND request.run_id = item.run_id
            AND request.type = 'run_interrupt_request'
        )
      )
    WHERE boundary.turn_item_id = ${`turn-item:fork:${threadId}`} AND boundary.thread_id = ${threadId}
    GROUP BY boundary.ordinal
  `.pipe(
    Effect.map(([row]) =>
      row === undefined || row.boundary === null
        ? undefined
        : { rows: row.rows, turnStarts: row.turn_starts ?? 0, userTurns: row.user_turns ?? 0 },
    ),
  );

/** The fork's own copies listed in its history (shown in place, not as local rows). */
/** Which of `itemIds` are the fork's own copies, listed in its history. */
export const readForkCopyIds = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  itemIds: ReadonlyArray<string>,
) =>
  itemIds.length === 0
    ? Effect.succeed(new Set<string>())
    : sql<{ readonly source_item_id: string }>`
        SELECT source_item_id FROM scient_read_fork_history
        WHERE thread_id = ${threadId} AND source_thread_id = ${threadId}
          AND source_item_id IN (SELECT value FROM json_each(${encodeJson(itemIds)}))
      `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.source_item_id))));

/**
 * Apply the canonical projection window rule to history plus the fork's own rows. Read only history
 * turn starts, never its items, to select the oldest retained user/turn boundary or the row-limit
 * fallback.
 */
export const readForkHistoryWindow = Effect.fn("ForkHistory.readWindow")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  window: {
    readonly rowLimit: number;
    readonly userTurnLimit?: number | undefined;
    readonly anchorItemId?: TurnItemId | undefined;
    readonly maxRawTurns: number;
  },
  following: ReadonlyArray<Pick<ForkHistoryEntry, "turnStart" | "userTurn">> = [],
) {
  if (window.rowLimit === 0) return [];
  const [size] = yield* sql<{ readonly size: number | null }>`
    -- Complete blocks are 32 entries. Seek the two endpoints without expanding the fork.
    SELECT MAX(tail) AS size FROM (
      SELECT MAX(position)+1 AS tail FROM scient_fork_history WHERE thread_id = ${threadId}
      UNION ALL
      SELECT MAX(base)+32 FROM scient_fork_spans WHERE thread_id = ${threadId}
    )
  `;
  const anchor =
    window.anchorItemId === undefined
      ? undefined
      : (yield* sql<{ readonly position: number }>`
          SELECT position FROM scient_read_fork_history
          WHERE thread_id = ${threadId} AND source_item_id = ${window.anchorItemId} ORDER BY position LIMIT 1
        `)[0]?.position;
  const shown = anchor === undefined ? (size?.size ?? 0) : anchor + 1;
  if (shown === 0) return [];
  // Turn starts of the history, then of the fork's own rows that follow it.
  // Only the last `maxRawTurns + 2` can decide the window: read no more.
  const starts = [
    ...(window.userTurnLimit === undefined
      ? []
      : yield* sql<{ readonly position: number; readonly user_turn: number }>`
          -- Bound each input before combining them. A sort over the expanded view would
          -- touch every item, even for a window of only a few turns.
          SELECT position,user_turn FROM (
            SELECT position,user_turn FROM scient_fork_history INDEXED BY scient_fork_history_turn_start
            WHERE thread_id=${threadId} AND turn_start=1 AND position<${shown}
            ORDER BY position DESC LIMIT ${window.maxRawTurns + 2}
          )
          UNION ALL
          SELECT position,user_turn FROM (
            SELECT m.position,m.user_turn FROM scient_fork_spans s
            CROSS JOIN scient_fork_members m INDEXED BY scient_members_turn
            WHERE s.thread_id=${threadId} AND s.base<${shown}
              AND m.block=s.block AND m.turn_start=1 AND m.position<${shown}
            ORDER BY s.base DESC,m.position DESC LIMIT ${window.maxRawTurns + 2}
          )
          ORDER BY position DESC LIMIT ${window.maxRawTurns + 2}
        `
    )
      .toReversed()
      .map((row) => ({ at: row.position, userTurn: row.user_turn === 1 })),
    ...(anchor !== undefined || window.userTurnLimit === undefined
      ? []
      : following.flatMap((row, at) =>
          row.turnStart ? [{ at: shown + at, userTurn: row.userTurn }] : [],
        )),
  ];
  const eligible = anchor === undefined ? shown + following.length : shown;
  const turnStarts = starts.slice(-(window.maxRawTurns + 2));
  const userTurns = turnStarts
    .filter((start) => start.userTurn)
    .slice(-((window.userTurnLimit ?? 0) + 2));
  const start =
    userTurns.length >= (window.userTurnLimit ?? 0) + 2
      ? userTurns[0]!.at
      : turnStarts.length >= window.maxRawTurns + 2
        ? turnStarts[0]!.at
        : 0;
  const first = userTurns.length > 0 ? start : Math.max(start, eligible - window.rowLimit);
  if (first >= shown) return [];
  return yield* readForkHistoryIndex(sql, threadId, [first, shown - 1]);
});

/**
 * The conversations of a thread's lineage (same root), with whether each is
 * deleted and whether it is a fork. Forks share files across a lineage, so file
 * release looks at all of them.
 */
export const readForkFamily = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{ readonly thread_id: string; readonly deleted: number; readonly fork: number }>`
    SELECT member.thread_id,
      member.deleted_at IS NOT NULL AS deleted,
      EXISTS (SELECT 1 FROM scient_conversation_forks WHERE thread_id = member.thread_id) AS fork
    FROM orchestration_v2_projection_threads AS member
    WHERE json_extract(member.payload_json, '$.lineage.rootThreadId') = (
      SELECT json_extract(payload_json, '$.lineage.rootThreadId')
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId}
    )
  `.pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        threadId: ThreadId.make(row.thread_id),
        deleted: row.deleted === 1,
        fork: row.fork === 1,
      })),
    ),
  );

/**
 * The deleted conversations of a thread's lineage that no live one shows. A fork shows its
 * sources' history without copying it, so a deleted source stays while a fork below it lives.
 */
export const readUnshownDeletedThreads = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{ readonly thread_id: string; readonly deleted: number; readonly source: string | null }>`
    SELECT member.thread_id,
      member.deleted_at IS NOT NULL AS deleted,
      CASE
        WHEN json_extract(member.payload_json, '$.forkedFrom.type') = 'run'
          THEN json_extract(member.payload_json, '$.forkedFrom.threadId')
        WHEN json_extract(member.payload_json, '$.lineage.relationshipToParent') = 'fork'
          THEN json_extract(member.payload_json, '$.lineage.parentThreadId')
      END AS source
    FROM orchestration_v2_projection_threads AS member
    WHERE json_extract(member.payload_json, '$.lineage.rootThreadId') = (
      SELECT json_extract(payload_json, '$.lineage.rootThreadId')
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId}
    )
  `.pipe(
    Effect.map((rows) => {
      const sources = new Map(rows.map((row) => [row.thread_id, row.source]));
      const shown = new Set<string>();
      for (const row of rows) {
        if (row.deleted === 1) continue;
        for (
          let id: string | null | undefined = row.thread_id;
          id != null && !shown.has(id);
          id = sources.get(id)
        ) {
          shown.add(id);
        }
      }
      return rows.flatMap((row) =>
        row.deleted === 1 && !shown.has(row.thread_id) ? [ThreadId.make(row.thread_id)] : [],
      );
    }),
  );

/**
 * The files a fork shares from its history, recorded when it was accepted.
 * Only a thread with a history list shares them.
 */
export const readForkSharedFileIds = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{ readonly id: string | null }>`
    SELECT json_extract(copy.value, '$.source.id') AS id
    FROM scient_conversation_forks AS fork,
      json_each(fork.fork_json, '$.attachmentCopies') AS copy
    WHERE fork.thread_id = ${threadId}
      AND EXISTS (SELECT 1 FROM scient_read_fork_history WHERE thread_id = ${threadId})
  `.pipe(Effect.map((rows) => rows.flatMap((row) => (row.id === null ? [] : [row.id]))));

/**
 * Which of `ids` (any case) a message or question answer of any live
 * conversation attaches, lowercased.
 */
export const readLiveMessageFileReferences = (
  sql: SqlClient.SqlClient,
  ids: ReadonlyArray<string>,
) =>
  ids.length === 0
    ? Effect.succeed(new Set<string>())
    : sql<{ readonly id: string }>`
        WITH wanted(id) AS (SELECT lower(value) FROM json_each(${encodeJson(ids)}))
        SELECT lower(json_extract(attachment.value, '$.id')) AS id
        FROM orchestration_v2_projection_messages AS message
        JOIN orchestration_v2_projection_threads AS thread
          ON thread.thread_id = message.thread_id,
          json_each(message.payload_json, '$.attachments') AS attachment
        WHERE thread.deleted_at IS NULL
          AND lower(json_extract(attachment.value, '$.id')) IN (SELECT id FROM wanted)
        UNION
        SELECT lower(json_extract(file.value, '$.id')) AS id
        FROM orchestration_v2_projection_turn_items AS item
        JOIN orchestration_v2_projection_threads AS thread
          ON thread.thread_id = item.thread_id,
          json_each(item.payload_json, '$.questionAnswer.attachmentsByQuestionId') AS answer,
          json_each(answer.value) AS file
        WHERE item.type = 'user_input_request' AND thread.deleted_at IS NULL
          AND lower(json_extract(file.value, '$.id')) IN (SELECT id FROM wanted)
      `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.id))));

/** Which of `ids` (any case) a live fork shares from its history, lowercased. */
export const readLiveForkSharedFileReferences = (
  sql: SqlClient.SqlClient,
  ids: ReadonlyArray<string>,
) =>
  ids.length === 0
    ? Effect.succeed(new Set<string>())
    : sql<{ readonly id: string }>`
        SELECT DISTINCT lower(json_extract(copy.value, '$.source.id')) AS id
        FROM orchestration_v2_projection_threads AS thread
        JOIN scient_conversation_forks AS fork ON fork.thread_id = thread.thread_id,
          json_each(fork.fork_json, '$.attachmentCopies') AS copy
        WHERE thread.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM scient_read_fork_history WHERE thread_id = thread.thread_id)
          AND lower(json_extract(copy.value, '$.source.id')) IN (
            SELECT lower(value) FROM json_each(${encodeJson(ids)})
          )
      `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.id))));

/**
 * Which of `ids` (any case) a tool page of any live conversation names,
 * lowercased: its own tool items, and those a live fork shows (kept versions
 * included). Any mention counts: a kept file costs less than a missing page.
 */
export const readLiveToolPageReferences = (sql: SqlClient.SqlClient, ids: ReadonlyArray<string>) =>
  ids.length === 0
    ? Effect.succeed(new Set<string>())
    : // One pass over the tool pages, whatever the number of files.
      sql<{ readonly id: string }>`
        WITH wanted(id) AS MATERIALIZED (
          SELECT lower(value) FROM json_each(${encodeJson(ids)})
        ),
        live(thread_id) AS MATERIALIZED (
          SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL
        ),
        pages(thread_id, turn_item_id, payload) AS (
          SELECT thread_id, turn_item_id, lower(payload_json)
          FROM scient_read_turn_items
          WHERE type = 'dynamic_tool' AND NOT packed_output
            AND (payload_json LIKE '%htmlRender%' OR payload_json LIKE '%t3McpApp%')
        ),
        named(id, thread_id, turn_item_id) AS (
          SELECT wanted.id, pages.thread_id, pages.turn_item_id
          FROM pages CROSS JOIN wanted
          WHERE instr(pages.payload, wanted.id) > 0
        )
        SELECT DISTINCT id FROM named
        WHERE thread_id IN (SELECT thread_id FROM live)
          OR EXISTS (
            SELECT 1 FROM scient_read_fork_history AS history
            WHERE history.source_thread_id = named.thread_id
              AND history.source_item_id = named.turn_item_id
              AND history.thread_id IN (SELECT thread_id FROM live)
              -- A fork with a kept version shows that, not the current item.
              AND NOT EXISTS (
                SELECT 1 FROM scient_fork_frozen_items AS kept
                WHERE kept.thread_id = history.thread_id AND kept.position = history.position
              )
          )
        UNION
        SELECT wanted.id FROM scient_fork_frozen_items AS frozen CROSS JOIN wanted
        WHERE frozen.thread_id IN (SELECT thread_id FROM live)
          AND (instr(lower(frozen.item_json), wanted.id) > 0
            -- A kept handoff whose summary moved to a shared body keeps its full text there.
            OR instr(lower((SELECT body.body FROM scient_read_history_bodies AS body WHERE body.hash =
              unhex(json_extract(frozen.item_json, '$.scientSummaryBody')))), wanted.id) > 0)
      `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.id))));

/** Files attached to the thread's own submitted question answers. */
export const readQuestionAnswerFileIds = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{ readonly id: string | null }>`
    SELECT DISTINCT json_extract(file.value, '$.id') AS id
    FROM orchestration_v2_projection_turn_items AS item,
      json_each(item.payload_json, '$.questionAnswer.attachmentsByQuestionId') AS answer,
      json_each(answer.value) AS file
    WHERE item.thread_id = ${threadId} AND item.type = 'user_input_request'
  `.pipe(Effect.map((rows) => rows.flatMap((row) => (row.id === null ? [] : [row.id]))));

/** Shown tool items that may name a stored page or app document. */
export const readForkShownToolPayloads = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  mcpAppOutputKey: string,
) =>
  sql<{ readonly payload_json: string }>`
    SELECT COALESCE(frozen.item_json, item.payload_json) AS payload_json
    FROM scient_read_fork_history AS history
    JOIN scient_read_turn_items AS item
      ON item.turn_item_id = history.source_item_id
    LEFT JOIN scient_fork_frozen_items AS frozen
      ON frozen.thread_id = history.thread_id AND frozen.position = history.position
    WHERE history.thread_id = ${threadId}
      AND history.item_type = 'dynamic_tool'
      AND (frozen.item_json IS NOT NULL OR NOT item.packed_output)
      AND (
        COALESCE(frozen.item_json, item.payload_json) LIKE '%htmlRender%'
        OR COALESCE(frozen.item_json, item.payload_json) LIKE ${`%${mcpAppOutputKey}%`}
      )
  `.pipe(Effect.map((rows) => rows.map((row) => row.payload_json)));

/** The given attachment ids that a shared item of `sourceThreadId`, shown by a live fork, names. */
export const readLiveForkSharedAttachmentIds = (
  sql: SqlClient.SqlClient,
  sourceThreadId: ThreadId,
  attachmentIds: ReadonlyArray<string>,
) =>
  Effect.filter(attachmentIds, (id) =>
    sql<{ readonly found: number }>`
      SELECT 1 AS found
      FROM scient_read_fork_history AS history
      JOIN orchestration_v2_projection_threads AS fork ON fork.thread_id = history.thread_id
      JOIN scient_read_turn_items AS item
        ON item.turn_item_id = history.source_item_id
      LEFT JOIN scient_fork_frozen_items AS frozen
        ON frozen.thread_id = history.thread_id AND frozen.position = history.position
      WHERE history.source_thread_id = ${sourceThreadId}
        AND history.thread_id <> ${sourceThreadId}
        AND fork.deleted_at IS NULL
        AND (instr(lower(COALESCE(frozen.item_json, item.payload_json)), ${id.toLowerCase()}) > 0
          -- A shared handoff summary keeps its full text in its body.
          OR instr(lower((SELECT body.body FROM scient_read_history_bodies AS body WHERE body.hash = unhex(
            json_extract(COALESCE(frozen.item_json, item.payload_json), '$.scientSummaryBody')))),
            ${id.toLowerCase()}) > 0)
      LIMIT 1
    `.pipe(Effect.map((rows) => rows.length > 0)),
  );

/**
 * Raw messages of the fork's history, in history order: the messages its user
 * and assistant rows stand for, as the fork shows them (a kept version first).
 * Shared rows only, unless `includeCopies`; narrow to a run of `positions`.
 */
export const readForkHistoryMessageRows = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  options: {
    readonly positions?: readonly [first: number, last: number];
    readonly includeCopies?: boolean;
    /** Only these messages, before any payload is read. */
    readonly messageIds?: ReadonlyArray<string>;
    /** Only messages shown by items of these types (a message's role follows its item's type). */
    readonly itemTypes?: ReadonlyArray<string>;
  } = {},
) =>
  sql<{ readonly message_id: string; readonly payload_json: string | null }>`
    SELECT history.message_id, COALESCE(frozen.message_json, message.payload_json) AS payload_json
    FROM scient_read_fork_history AS history
    LEFT JOIN scient_fork_frozen_items AS frozen
      ON frozen.thread_id = history.thread_id AND frozen.position = history.position
    LEFT JOIN orchestration_v2_projection_messages AS message
      ON message.message_id = history.message_id
    WHERE history.thread_id = ${threadId}
      AND history.message_id IS NOT NULL
      ${options.includeCopies === true ? sql`` : sql`AND history.source_thread_id <> ${threadId}`}
      ${
        options.positions === undefined
          ? sql``
          : sql`AND history.position BETWEEN ${options.positions[0]} AND ${options.positions[1]}`
      }
      ${
        options.messageIds === undefined
          ? sql``
          : sql`AND history.message_id IN (SELECT value FROM json_each(${encodeJson(options.messageIds)}))`
      }
      ${
        options.itemTypes === undefined
          ? sql``
          : sql`AND history.item_type IN (SELECT value FROM json_each(${encodeJson(options.itemTypes)}))`
      }
    ORDER BY history.position
  `.pipe(
    Effect.map((rows) => {
      const seen = new Set<string>();
      return rows.flatMap((row) =>
        row.payload_json === null || seen.has(row.message_id)
          ? []
          : (seen.add(row.message_id),
            [{ message_id: row.message_id, payload_json: row.payload_json }]),
      );
    }),
  );

/** How many distinct messages the fork's shared history shows. */
export const countForkHistoryMessages = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{ readonly count: number }>`
    SELECT COUNT(DISTINCT message_id) AS count FROM scient_read_fork_history
    WHERE thread_id = ${threadId} AND message_id IS NOT NULL AND source_thread_id <> ${threadId}
  `.pipe(Effect.map((rows) => rows[0]?.count ?? 0));

/** An inherited message as the fork's frozen history shows it. */
export function presentInheritedMessage<
  M extends {
    readonly runId: unknown;
    readonly nodeId: unknown;
    readonly streaming: boolean;
  },
>(message: M): M {
  return { ...message, runId: null, nodeId: null, streaming: false };
}
