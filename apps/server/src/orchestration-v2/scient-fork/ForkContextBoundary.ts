import {
  type OrchestrationV2ThreadProjection,
  type ScientConversationFork,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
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
  const markers = yield* sql<{ position: number }>`
    WITH prompts AS (
      SELECT h.position, coalesce(f.item_json,t.payload_json) AS body
      FROM scient_read_fork_history h
      LEFT JOIN scient_fork_frozen_items f ON f.thread_id=h.thread_id AND f.position=h.position
      LEFT JOIN orchestration_v2_projection_turn_items t ON t.turn_item_id=h.source_item_id
      WHERE h.thread_id=${threadId} AND h.item_type='user_message'
    )
    SELECT position FROM prompts
    WHERE json_extract(body,'$.freshContext') IS 1
      AND json_extract(body,'$.scheduledTaskId') IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs r
        WHERE r.run_id=coalesce(json_extract(body,'$.runId'),json_extract(body,'$.inheritedFrom.runId'))
          AND (r.status='queued' OR (r.status='cancelled'
            AND json_extract(r.payload_json,'$.startedAt') IS NULL
            AND json_extract(r.payload_json,'$.restartContinuationOfRunId') IS NULL))
      )`;
  const starts = new Set(markers.map((row) => row.position));
  const rows =
    starts.size === 0
      ? []
      : yield* sql<{ position: number; owner: string | null }>`
    SELECT h.position, coalesce(json_extract(coalesce(f.item_json,t.payload_json),'$.runId'),
      json_extract(coalesce(f.item_json,t.payload_json),'$.inheritedFrom.runId')) AS owner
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
