import { classifyTaskAgentKind } from "@t3tools/contracts/providerRuntime";
import { OrchestrationThreadActivity } from "@t3tools/contracts/scientConversationView";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { foldSubagentActivities, type RuntimeSubagent } from "./subagentRuntime.ts";
import type { ThreadStructureTurnItem, ThreadStructureVisibleTurnItem } from "./models.ts";

const ImportedActivity = Schema.Struct({
  activityId: Schema.String,
  turnId: Schema.NullOr(Schema.String),
  tone: Schema.String,
  kind: Schema.String,
  summary: Schema.String,
  sequence: Schema.NullOr(Schema.Number),
  payload: Schema.Record(Schema.String, Schema.Unknown),
});
const decodeImportedActivity = Schema.decodeUnknownOption(ImportedActivity);
const decodeActivity = Schema.decodeUnknownOption(OrchestrationThreadActivity);

interface HistoricalActivity {
  readonly identity: string;
  readonly activity: OrchestrationThreadActivity | null;
}

// Turn items are immutable and keep their identity across projection updates, so each one is
// decoded once instead of on every render of a streaming thread.
const decodedHistory = new WeakMap<
  ThreadStructureTurnItem,
  { readonly sourceThreadId: string; readonly decoded: HistoricalActivity | null }
>();

function decodeHistoricalActivity(
  item: Extract<ThreadStructureTurnItem, { readonly type: "dynamic_tool" }>,
  sourceThreadId: string,
): HistoricalActivity | null {
  const decoded = decodeImportedActivity(item.input);
  if (Option.isNone(decoded)) return null;
  const record = decoded.value;
  if (
    (item.inheritedFrom?.itemId ?? item.id) !==
      `migration:v1:history:activity:${record.activityId}` ||
    !record.kind.startsWith("task.")
  )
    return null;
  const originThreadId = item.inheritedFrom?.threadId ?? sourceThreadId;
  const identity = `${originThreadId}:${record.activityId}`;
  const prefix = `historical:${originThreadId}:`;
  const payload: Record<string, unknown> = {
    ...record.payload,
    agentKind:
      record.payload.agentKind ??
      classifyTaskAgentKind({
        taskType: typeof record.payload.taskType === "string" ? record.payload.taskType : undefined,
        agentId: typeof record.payload.agentId === "string" ? record.payload.agentId : undefined,
      }),
  };
  for (const key of ["taskId", "agentId", "parentAgentId"]) {
    if (typeof payload[key] === "string") payload[key] = `${prefix}${payload[key]}`;
  }
  const activity = decodeActivity({
    id: identity,
    turnId: record.turnId,
    tone: record.tone,
    kind: record.kind,
    summary: record.summary,
    payload,
    ...(record.sequence === null ? {} : { sequence: record.sequence }),
    createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
  });
  return { identity, activity: Option.getOrNull(activity) };
}

/** Recover display history from retained migration records, never provider execution state. */
export function historicalSubagentsToRuntime(
  items: ReadonlyArray<ThreadStructureTurnItem>,
  inherited: ReadonlyArray<ThreadStructureVisibleTurnItem> = [],
): ReadonlyArray<RuntimeSubagent> {
  const activities: OrchestrationThreadActivity[] = [];
  const seen = new Set<string>();
  const collect = (item: ThreadStructureTurnItem, sourceThreadId: string) => {
    if (
      item.type !== "dynamic_tool" ||
      item.runId !== null ||
      item.nodeId !== null ||
      item.nativeItemRef !== null
    )
      return;
    const cached = decodedHistory.get(item);
    let decoded: HistoricalActivity | null;
    if (cached?.sourceThreadId === sourceThreadId) {
      decoded = cached.decoded;
    } else {
      decoded = decodeHistoricalActivity(item, sourceThreadId);
      decodedHistory.set(item, { sourceThreadId, decoded });
    }
    if (decoded === null || seen.has(decoded.identity)) return;
    seen.add(decoded.identity);
    if (decoded.activity !== null) activities.push(decoded.activity);
  };
  items.forEach((item) => collect(item, item.threadId));
  inherited.forEach((row) => collect(row.item, row.sourceThreadId));
  // Native runtime requests and completion wakes are intentionally absent.
  return foldSubagentActivities(activities, { sessionLive: false }).map((agent) => ({
    ...agent,
    historical: true,
  }));
}
