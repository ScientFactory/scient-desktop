import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ScientConversationFork } from "@t3tools/contracts/scientConversationFork";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { hasForkHistory } from "./ForkHistory.ts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { ConversationForkSource } from "./ConversationForkPlan.ts";
import { contextBoundaryOrdinal } from "../contextBoundary.ts";
import { readConversationFork } from "./ConversationForkRecords.ts";

// Positions address the immutable fork list, never the mutable parent's ordinals.
// The retained prompt markers also survive a second fork cut before a later /clear.
interface Marker {
  readonly position: number;
  readonly owner: string | null;
  readonly reset: boolean;
}

type Boundary = NonNullable<ScientConversationFork["contextBoundary"]>;
type Reset = Boundary["resets"][number];
const uncut: Reset = { start: 0, excluded: [] };

function frozenResets(rows: readonly Marker[]): Reset[] {
  const first = new Map<string, number>();
  const resets: Reset[] = [];
  let active: { start: number; excluded: number[] } | undefined;
  for (const row of rows) {
    if (row.owner !== null && !first.has(row.owner)) first.set(row.owner, row.position);
    if (row.reset) {
      active = { start: row.position, excluded: [] };
      resets.push(active);
    } else if (active && row.owner !== null && first.get(row.owner)! < active.start) {
      active.excluded.push(row.position);
    }
  }
  return resets;
}

export function captureForkContext(
  retained: readonly OrchestrationV2TurnItem[],
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "visibleTurnItems">,
  source: ConversationForkSource,
  parent?: Boundary,
): Boundary {
  const resets: Reset[] = (parent?.resets ?? [])
    .filter((reset) => reset.start < retained.length)
    .map((reset) => ({
      start: reset.start,
      excluded: reset.excluded.filter((pos) => pos < retained.length),
    }));
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  const checked = new Set<string>();
  let cut = 0;
  let excluded: number[] = [];
  // Only retained runs can reset this fork. T3 rules out queued requests,
  // cancellations before start and scheduled side sessions.
  for (const [position, item] of retained.entries()) {
    const run = item.runId === null ? undefined : runs.get(item.runId);
    if (run?.freshContext && run.ordinal > cut && !checked.has(run.id)) {
      checked.add(run.id);
      if (contextBoundaryOrdinal({ runs: [run], turnItems: retained }) > 0) {
        cut = run.ordinal;
        excluded = [];
        resets.push({ start: position, excluded });
      }
    }
    if (cut > 0 && (!run || run.ordinal < cut)) excluded.push(position);
  }
  // A reset opened as a draft is absent from the prefix. Its boundary is
  // the fork marker that follows it, even when an older reset also exists.
  if (source.kind === "user-message") {
    const chosen = projection.visibleTurnItems.find(
      ({ item }) => item.type === "user_message" && item.messageId === source.messageId,
    )?.item;
    if (
      chosen?.type === "user_message" &&
      chosen.freshContext &&
      chosen.scheduledTaskId === undefined
    )
      resets.push({ start: retained.length, excluded: [] });
  }
  return { version: 1, resets };
}

const encodeOwners = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

// Run IDs can outlive their owner. Only suppress a marker on positive evidence
// that the run had not started when this thread inherited it.
const unstarted = Effect.fn("ForkContext.unstarted")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  prompts: readonly { owner: string | null }[],
) {
  const owners = prompts.flatMap(({ owner }) => (owner === null ? [] : [owner]));
  if (!owners.length) return new Set<string>();
  const rows = yield* sql<{ run_id: string }>`
    SELECT r.run_id FROM orchestration_v2_projection_runs r
    LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=${threadId}
    WHERE r.run_id IN (SELECT value FROM json_each(${encodeOwners(owners)}))
      AND (r.status='queued' OR CASE WHEN json_valid(r.payload_json) THEN
        (r.status='cancelled' AND json_extract(r.payload_json,'$.startedAt') IS NULL
          AND json_extract(r.payload_json,'$.restartContinuationOfRunId') IS NULL)
        OR julianday(json_extract(r.payload_json,'$.startedAt')) > julianday(t.created_at)
      END)`;
  return new Set(rows.map((row) => row.run_id));
});

// A fork's command and frozen membership never change. Bound the cache per
// database and only reuse results for the same immutable fork identity.
const legacy = new WeakMap<
  SqlClient.SqlClient,
  Map<ThreadId, { commandId: string; boundary: Boundary }>
>();

export const readForkBoundary = Effect.fn("ForkContext.boundary")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const record = yield* readConversationFork(sql, threadId);
  if (record?.contextBoundary !== undefined) return record.contextBoundary;
  const cached = legacy.get(sql)?.get(threadId);
  if (record && cached?.commandId === record.commandId) return cached.boundary;

  // Old prompts preserve the marker. Ignore unstarted runs when there is explicit
  // evidence. If their owner disappeared, keep the reset rather than leak history.
  const markers = yield* sql<{ position: number; owner: string | null }>`
    WITH prompts AS (
      SELECT h.position, coalesce(f.item_json,t.payload_json) AS body
      FROM scient_read_fork_history h
      LEFT JOIN scient_fork_frozen_items f ON f.thread_id=h.thread_id AND f.position=h.position
      LEFT JOIN orchestration_v2_projection_turn_items t ON t.turn_item_id=h.source_item_id
      WHERE h.thread_id=${threadId} AND h.item_type='user_message'
    )
    SELECT position, CASE WHEN json_valid(body) THEN
      coalesce(json_extract(body,'$.runId'),json_extract(body,'$.inheritedFrom.runId')) END AS owner
    FROM prompts WHERE CASE WHEN json_valid(body) THEN
      json_extract(body,'$.freshContext') IS 1 AND json_extract(body,'$.scheduledTaskId') IS NULL
      ELSE 1 END`;
  const ignored = yield* unstarted(sql, threadId, markers);
  const starts = new Set(
    markers
      .filter((row) => row.owner === null || !ignored.has(row.owner))
      .map((row) => row.position),
  );
  const rows =
    starts.size === 0
      ? []
      : yield* sql<{ position: number; owner: string | null }>`
    SELECT h.position, CASE
      WHEN f.item_json IS NULL AND t.run_id IS NOT NULL THEN t.run_id
      WHEN json_valid(coalesce(f.item_json,t.payload_json)) THEN
        coalesce(json_extract(coalesce(f.item_json,t.payload_json),'$.runId'),
          json_extract(coalesce(f.item_json,t.payload_json),'$.inheritedFrom.runId'))
      END AS owner
    FROM scient_read_fork_history h
    LEFT JOIN scient_fork_frozen_items f ON f.thread_id=h.thread_id AND f.position=h.position
    LEFT JOIN orchestration_v2_projection_turn_items t ON t.turn_item_id=h.source_item_id
    WHERE h.thread_id=${threadId} ORDER BY h.position`;
  const boundary: Boundary = {
    version: 1,
    resets: frozenResets(rows.map((row) => ({ ...row, reset: starts.has(row.position) }))),
  };
  if (record) {
    const cache = legacy.get(sql) ?? new Map<ThreadId, { commandId: string; boundary: Boundary }>();
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(threadId, { commandId: record.commandId, boundary });
    legacy.set(sql, cache);
  }
  return boundary;
});

// Live T3 forks and old copied transcripts expose inherited rows without a
// Scient membership list. Read their prompt markers from the actual projection.
export const readParentBoundary = Effect.fn("ForkContext.parent")(function* (
  sql: SqlClient.SqlClient,
  projection: OrchestrationV2ThreadProjection,
  retainedPositions: readonly number[] | undefined,
) {
  const id = projection.thread.id;
  const visible = projection.visibleTurnItems;
  if (!visible.some((row) => row.visibility === "inherited")) return undefined;
  let boundary: Boundary;
  if (yield* hasForkHistory(sql, id)) {
    boundary = yield* readForkBoundary(sql, id);
  } else {
    const rows = visible
      .filter((row) => row.visibility === "inherited")
      .map(({ position, item }) => ({
        position,
        owner: item.runId ?? item.inheritedFrom?.runId ?? null,
        reset:
          item.type === "user_message" &&
          item.freshContext === true &&
          item.scheduledTaskId === undefined,
      }));
    const ignored = yield* unstarted(
      sql,
      id,
      rows.filter((row) => row.reset),
    );
    for (const row of rows) if (row.owner !== null && ignored.has(row.owner)) row.reset = false;
    boundary = { version: 1, resets: frozenResets(rows) };
  }
  if (!retainedPositions || !boundary.resets.length) return boundary;
  // Remap both the reset and its exceptions after removing interleaved later turns.
  const index = new Map(retainedPositions.map((position, i) => [position, i]));
  const resets: Reset[] = [];
  for (const reset of boundary.resets) {
    const start = index.get(reset.start);
    if (start !== undefined)
      resets.push({ start, excluded: reset.excluded.flatMap((pos) => index.get(pos) ?? []) });
  }
  return { version: 1 as const, resets };
});

export const readForkContext = Effect.fn("ForkContext.read")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  return (yield* readForkBoundary(sql, threadId)).resets.at(-1) ?? uncut;
});

export function forkContextFilter(boundary: {
  readonly start: number;
  readonly excluded: readonly number[];
}) {
  const excluded = new Set(boundary.excluded);
  return (position: number) => position >= boundary.start && !excluded.has(position);
}
