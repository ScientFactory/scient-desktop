import { graphemePrefix } from "@t3tools/shared/graphemes";
import {
  ContextHandoffPolicyOverride,
  genericContextHandoffPolicy,
} from "./ScientContextHandoffPolicy.ts";
import {
  type OrchestrationV2AppThread,
  OrchestrationV2ContextHandoff,
  type OrchestrationV2TurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ElementContextDetails,
  KnownComposerContextRecord,
} from "@t3tools/contracts/composerContext";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderThreadId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

// SCIENT-FORK:START — inert Scient history extends generic provider history.
import { historicalMessage } from "./ScientHistoricalContext.ts";
import { scientAgentCopy } from "../provider/ScientAgentCopy.ts";
// SCIENT-FORK:END
import * as HistoryReads from "../diagnostics/HistoryReads.ts";

import {
  handoffByteCap,
  handoffCoverage,
  type HistoricalAttachedContext,
  limitCommandOutput,
  renderHistory,
  selectHistory,
} from "@t3tools/provider-core/server/handoffBudget";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
// SCIENT-FORK:START — immutable membership replaces transcript staging.
import {
  makeContextHistorySource,
  type ContextHandoffItem,
} from "./scient-fork/ContextHistoryCandidates.ts";
// SCIENT-FORK:END
import {
  collectComposerContextReferences,
  formatComposerContextProviderPayload,
} from "@t3tools/shared/composerContextReferences";
import { createOrchestrationV2TurnItemVisibility } from "@t3tools/shared/orchestrationV2Timeline";
import { contextBoundaryOrdinal, turnItemsSinceContextBoundary } from "./contextBoundary.ts";
import type {
  HandoffHistoryItem,
  ProjectionStoreV2Error,
  ProjectionStoreV2Shape,
} from "./ProjectionStore.ts";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";

export class ContextHandoffPrepareError extends Schema.TaggedError<ContextHandoffPrepareError>()(
  "ContextHandoffPrepareError",
  {
    threadId: ThreadId,
    targetRunId: RunId,
    fromProviderThreadIds: Schema.Array(ProviderThreadId),
    toProviderThreadId: ProviderThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to prepare context handoff for run ${this.targetRunId} in thread ${this.threadId}.`;
  }
}

export const ContextHandoffServiceV2Error = Schema.Union([ContextHandoffPrepareError]);
export type ContextHandoffServiceV2Error = typeof ContextHandoffServiceV2Error.Type;

const requireHistoryBodies = (
  items: ReadonlyArray<ContextHandoffItem>,
  owner: Pick<
    ContextHandoffPrepareError,
    "threadId" | "targetRunId" | "fromProviderThreadIds" | "toProviderThreadId"
  >,
) =>
  items.some((item) => "sourceOnly" in item)
    ? Effect.fail(
        new ContextHandoffPrepareError({
          threadId: owner.threadId,
          targetRunId: owner.targetRunId,
          fromProviderThreadIds: owner.fromProviderThreadIds,
          toProviderThreadId: owner.toProviderThreadId,
          cause: new Error("Body-based preparation requires materialized history items."),
        }),
      )
    : Effect.void;

export interface ContextHandoffServiceV2Shape {
  readonly prepareLegacyImport: (input: {
    readonly threadId: ThreadId;
    readonly targetRunId: RunId;
    readonly toProviderThreadId: ProviderThreadId;
    readonly toProviderInstanceId: ProviderInstanceId;
    readonly items: ReadonlyArray<ContextHandoffItem>;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<OrchestrationV2ContextHandoff, ContextHandoffServiceV2Error>;
  readonly prepareForkDelta: (input: {
    readonly sourceThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
    readonly targetRunId: RunId;
    readonly transferId: OrchestrationV2ContextHandoff["transferId"];
    readonly fromProviderThreadIds: ReadonlyArray<ProviderThreadId>;
    readonly toProviderThreadId: ProviderThreadId;
    readonly fromProviderInstanceId: ProviderInstanceId;
    readonly toProviderInstanceId: ProviderInstanceId;
    readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
    readonly deltaItems: ReadonlyArray<ContextHandoffItem>;
    // SCIENT-FORK:START — delivery finds usage-limit resumes through the source runs.
    readonly runs?: ReadonlyArray<OrchestrationV2Run>;
    // SCIENT-FORK:END
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<OrchestrationV2ContextHandoff, ContextHandoffServiceV2Error>;
  readonly prepareProviderHandoff: (input: {
    readonly threadId: ThreadId;
    readonly targetRunId: RunId;
    readonly transferId: OrchestrationV2ContextHandoff["transferId"];
    readonly fromProviderThreadIds: ReadonlyArray<ProviderThreadId>;
    readonly toProviderThreadId: ProviderThreadId;
    readonly fromProviderInstanceId: ProviderInstanceId;
    readonly toProviderInstanceId: ProviderInstanceId;
    readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
    readonly runs?: ReadonlyArray<OrchestrationV2Run>;
    readonly purpose?: "scient_fork" | "scient_history" | "session_recovery";
    readonly strategy: Extract<
      OrchestrationV2ContextHandoff["strategy"],
      "delta_since_target_last_seen" | "full_thread_summary"
    >;
    readonly items: ReadonlyArray<ContextHandoffItem>;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<OrchestrationV2ContextHandoff, ContextHandoffServiceV2Error>;
  /** Parent activity after the fork point, prepended to a side chat's first provider turn. */
  readonly prepareSideChatContext: (input: {
    readonly threadId: ThreadId;
    readonly parentThreadId: ThreadId;
    readonly targetRunId: RunId;
    readonly transferId: NonNullable<OrchestrationV2ContextHandoff["transferId"]>;
    readonly toProviderThreadId: ProviderThreadId;
    readonly fromProviderInstanceId: ProviderInstanceId;
    readonly toProviderInstanceId: ProviderInstanceId;
    readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
    readonly parentItems: ReadonlyArray<string | OrchestrationV2TurnItem>;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<OrchestrationV2ContextHandoff, ContextHandoffServiceV2Error>;
}

export class ContextHandoffServiceV2 extends Context.Service<
  ContextHandoffServiceV2,
  ContextHandoffServiceV2Shape
>()("t3/orchestration-v2/ContextHandoffService/ContextHandoffServiceV2") {}

function compactText(text: string, maxLength = 240): string {
  const compacted = text
    .slice(0, maxLength * 4)
    .replace(/\s+/g, " ")
    .trim();
  if (compacted.length <= maxLength) {
    return compacted;
  }
  return `${graphemePrefix(compacted, maxLength - 3)}...`;
}

export function visibleDeltaRunOrdinals(
  projection: { readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">> },
  items: ReadonlyArray<Pick<OrchestrationV2TurnItem, "runId">>,
): OrchestrationV2ContextHandoff["coveredRunOrdinals"] {
  const ordinalByRunId = new Map(projection.runs.map((run) => [run.id, run.ordinal]));
  let from = Infinity;
  let to = -Infinity;
  for (const item of items) {
    const ordinal = item.runId === null ? undefined : ordinalByRunId.get(item.runId);
    if (ordinal === undefined) continue;
    from = Math.min(from, ordinal);
    to = Math.max(to, ordinal);
  }
  return from === Infinity ? { from: 1, to: 1 } : { from, to };
}

/** Drops rolled-back runs and cancelled queued messages, which are not part of the conversation. */
export function visibleConversationItems<Item extends ContextHandoffItem>(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts">,
  items: ReadonlyArray<Item>,
): ReadonlyArray<Item> {
  // SCIENT-FORK:START — references carry the same type, run, node and intent fields.
  const asTimelineItem = (item: Item) => item as unknown as OrchestrationV2TurnItem;
  const visible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items: items.map(asTimelineItem),
  });
  return items.filter((item) => visible(asTimelineItem(item)));
  // SCIENT-FORK:END
}

type ForkHistoryStore = Pick<
  ProjectionStoreV2Shape,
  "getThreadRecords" | "getForkSourceRunIds" | "getBoundedHandoffItems"
>;
type ForkHistorySource = Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "attempts">;

// SCIENT-FORK:START — imported rows and a fork's copied frozen rows belong to no run.
/** The ids of `throughRuns`, plus null where `source` holds runless history. */
const forkHistoryRunIds = (
  source: ForkHistorySource,
  throughRuns: ReadonlyArray<Pick<OrchestrationV2Run, "id">>,
) => [
  ...throughRuns.map((run) => run.id),
  ...(source.thread.historyOrigin === "v1_import" ||
  source.thread.historyOrigin === "scient_fork" ||
  source.thread.historyOrigin === "conversation_import"
    ? [null]
    : []),
];

/**
 * `turnItemsSinceContextBoundary` for history that may be body-less candidates, which lack the
 * prompt fields the boundary reads: those prompts are read on their own.
 */
export const readHandoffItemsSinceContextBoundary = Effect.fn(
  "orchestrationV2.contextHandoff.readHandoffItemsSinceContextBoundary",
)(function* <Item extends ContextHandoffItem>(
  projectionStore: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
  threadId: ThreadId,
  throughRuns: ReadonlyArray<OrchestrationV2Run>,
  items: ReadonlyArray<Item>,
) {
  const freshRunIds = throughRuns.filter((run) => run.freshContext === true).map((run) => run.id);
  if (freshRunIds.length === 0) return { boundary: 0, items };
  const { turnItems } = yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
    turnItemRunIds: freshRunIds,
    turnItemTypes: ["user_message"],
  });
  const boundary = contextBoundaryOrdinal({ runs: throughRuns, turnItems });
  if (boundary === 0) return { boundary, items };
  const kept = new Set(throughRuns.filter((run) => run.ordinal >= boundary).map((run) => run.id));
  return {
    boundary,
    items: items.filter((item) => item.runId !== null && kept.has(item.runId)),
  };
});
// SCIENT-FORK:END

// SCIENT-FORK:START — the bounded fork read shares the runs a fork inherited.
/** `source`'s runs through `throughRun` that `fork` inherited; a null `throughRun` has none. */
const forkInheritedThroughRuns = Effect.fn(
  "orchestrationV2.contextHandoff.forkInheritedThroughRuns",
)(function* (
  projectionStore: Pick<ProjectionStoreV2Shape, "getForkSourceRunIds">,
  source: ForkHistorySource,
  throughRun: Pick<OrchestrationV2Run, "ordinal"> | null,
  fork: OrchestrationV2AppThread,
) {
  if (throughRun === null) return [];
  // Only a run fork, side chats included, records its membership; a Scient fork's frozen rows
  // are its own record.
  const inheritedRunIds =
    fork.forkedFrom?.type !== "run"
      ? null
      : new Set(yield* projectionStore.getForkSourceRunIds(fork.id));
  return source.runs
    .filter((run) => run.ordinal <= throughRun.ordinal && (inheritedRunIds?.has(run.id) ?? true))
    .map((run) =>
      run.status === "rolled_back" && inheritedRunIds !== null
        ? {
            ...run,
            status: run.startedAt === null ? ("cancelled" as const) : ("completed" as const),
          }
        : run,
    );
});

type HistoryStore = ForkHistoryStore & Pick<ProjectionStoreV2Shape, "getForkHistoryItems">;
type ReferenceStore = HistoryStore & Pick<ProjectionStoreV2Shape, "getContextHistoryCandidates">;

// SCIENT-FORK:END

/** Visible rows of `source`'s own runs through `throughRun` since its latest `/clear` boundary. */
const readOwnHistoryItems = Effect.fn("orchestrationV2.contextHandoff.readOwnHistoryItems")(
  function* (
    projectionStore: HistoryStore,
    source: ForkHistorySource,
    throughRun: Pick<OrchestrationV2Run, "ordinal"> | null,
    fork: OrchestrationV2AppThread,
  ) {
    const throughRuns = yield* forkInheritedThroughRuns(projectionStore, source, throughRun, fork);
    const read = yield* projectionStore.getBoundedHandoffItems(
      source.thread.id,
      forkHistoryRunIds(source, throughRuns),
    );
    const { boundary, turnItems } = turnItemsSinceContextBoundary({
      runs: throughRuns,
      turnItems: read.flatMap((item) => ("unread" in item ? [] : [item])),
    });
    const visible = new Set<HandoffHistoryItem>(
      visibleConversationItems({ runs: throughRuns, attempts: source.attempts }, turnItems),
    );
    // Tool rows are hidden only with their run: a cleared one, or one a Scient fork's source
    // rolled back.
    const hiddenRunIds = new Set(
      throughRuns
        .filter((run) => run.ordinal < boundary || run.status === "rolled_back")
        .map((run) => run.id),
    );
    const items = read.filter((item) =>
      "unread" in item
        ? item.runId === null
          ? boundary === 0
          : !hiddenRunIds.has(item.runId)
        : visible.has(item),
    );
    // SCIENT-FORK:START — a later import can change historyOrigin without removing frozen
    // membership. Resolve local copies and frozen rows together, even in a run-fork ancestor.
    if (boundary === 0 && source.thread.forkedFrom == null)
      return {
        items: yield* projectionStore.getForkHistoryItems(source.thread.id, items),
        cleared: false,
      };
    // SCIENT-FORK:END
    return { items, cleared: boundary > 0 };
  },
);

// SCIENT-FORK:START — both readers use the same ancestry, fork membership and reset boundaries.
const readReferenceSegment = Effect.fn("orchestrationV2.contextHandoff.readReferenceSegment")(
  function* (
    store: ReferenceStore,
    source: ForkHistorySource,
    throughRun: Pick<OrchestrationV2Run, "ordinal"> | null,
    fork: OrchestrationV2AppThread,
  ) {
    const throughRuns = yield* forkInheritedThroughRuns(store, source, throughRun, fork);
    const candidates = yield* store.getContextHistoryCandidates(
      source.thread.id,
      forkHistoryRunIds(source, throughRuns),
    );
    const own = yield* readHandoffItemsSinceContextBoundary(
      store,
      source.thread.id,
      throughRuns,
      candidates,
    );
    return {
      items: visibleConversationItems({ runs: throughRuns, attempts: source.attempts }, own.items),
      cleared: own.boundary > 0,
    };
  },
);

/** Rows of the run-fork ancestors named by `forkedFrom`, oldest first. */
const readAncestorSegments = Effect.fn("orchestrationV2.contextHandoff.readAncestorSegments")(
  function* <Store extends HistoryStore, Item extends ContextHandoffItem>(
    store: Store,
    thread: OrchestrationV2AppThread,
    readSegment: (
      store: Store,
      source: ForkHistorySource,
      throughRun: OrchestrationV2Run,
      fork: OrchestrationV2AppThread,
    ) => Effect.Effect<{ items: ReadonlyArray<Item>; cleared: boolean }, ProjectionStoreV2Error>,
  ) {
    const segments: Array<ReadonlyArray<Item>> = [];
    const seen = new Set([thread.id]);
    let current = thread;
    while (current.forkedFrom?.type === "run" && !seen.has(current.forkedFrom.threadId)) {
      const { threadId, runId } = current.forkedFrom;
      seen.add(threadId);
      const source = yield* store
        .getThreadRecords(threadId, ["runs", "attempts"], {
          throughRunId: runId,
          supersededAttemptsOnly: true,
        })
        .pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }));
      const forkRun = source?.runs.find((run) => run.id === runId);
      if (source === null || forkRun === undefined) break;
      const own = yield* readSegment(store, source, forkRun, current);
      segments.unshift(own.items);
      if (own.cleared) break;
      current = source.thread;
    }
    return segments.flat();
  },
);

/** A promotion freezes the side chat's visible rows. Its hidden prefix still belongs to the
 * side chat's original run cut, never the parent's current head or the side chat's later runs. */
export const readRunForkAncestorItems = Effect.fn(
  "orchestrationV2.contextHandoff.readRunForkAncestorItems",
)(function* (
  store: ReferenceStore & Pick<ProjectionStoreV2Shape, "getConversationFork" | "findThread">,
  thread: OrchestrationV2AppThread,
  bounded: boolean,
) {
  let current = thread;
  const seen = new Set<ThreadId>();
  while (current.forkLineage != null && !seen.has(current.id)) {
    seen.add(current.id);
    const fork = yield* store.getConversationFork(current.id);
    // The destination has the exact retained resets. Its cut may precede a later ancestor reset.
    if (fork === null || (current === thread && fork.contextBoundary?.resets.length)) return [];
    const source = yield* store.findThread(fork.sourceThreadId);
    if (source === null) return [];
    current = source;
    if (current.lineage.sideChat === true) break;
  }
  if (current !== thread && current.lineage.sideChat !== true) return [];
  return bounded
    ? yield* readAncestorSegments(store, current, readReferenceSegment)
    : yield* readAncestorSegments(store, current, readOwnHistoryItems);
});
// SCIENT-FORK:END

/** History `thread` inherited from its fork ancestors, oldest first. */
export const readInheritedHandoffItems = Effect.fn(
  "orchestrationV2.contextHandoff.readInheritedHandoffItems",
)(function* (projectionStore: HistoryStore, thread: OrchestrationV2AppThread) {
  // SCIENT-FORK:START — a Scient fork has no `forkedFrom`; its frozen rows are its whole past.
  const frozen = yield* projectionStore.getForkHistoryItems(thread.id);
  if (frozen.length > 0) return frozen;
  // SCIENT-FORK:END
  return yield* readAncestorSegments(projectionStore, thread, readOwnHistoryItems);
});

/** What a portable fork from `throughRun` carries: inherited rows, then its thread's own. */
export const readForkHistoryItems = Effect.fn(
  "orchestrationV2.contextHandoff.readForkHistoryItems",
)(function* (
  projectionStore: ReferenceStore,
  throughRun: Pick<OrchestrationV2Run, "id" | "threadId" | "ordinal">,
  fork: OrchestrationV2AppThread,
  bounded = false,
) {
  const source = yield* projectionStore.getThreadRecords(
    throughRun.threadId,
    ["runs", "attempts"],
    { throughRunId: throughRun.id, supersededAttemptsOnly: true },
  );
  // SCIENT-FORK:START — both readers include the frozen rows once.
  const items = yield* readPortableForkItems(projectionStore, source, throughRun, bounded, fork);
  return { runs: source.runs, items };
  // SCIENT-FORK:END
});

// SCIENT-FORK:START — delivery reads only the bodies it selects.
export const readPortableForkItems = Effect.fn(
  "orchestrationV2.contextHandoff.readPortableForkItems",
)(function* (
  projectionStore: ReferenceStore,
  source: ForkHistorySource,
  throughRun: Pick<OrchestrationV2Run, "ordinal"> | null,
  bounded: boolean,
  fork: OrchestrationV2AppThread,
) {
  const readSegment = bounded ? readReferenceSegment : readOwnHistoryItems;
  const own = yield* readSegment(projectionStore, source, throughRun, fork);
  if (own.cleared) return own.items;
  const inherited = yield* readAncestorSegments<ReferenceStore, ContextHandoffItem>(
    projectionStore,
    source.thread,
    readSegment,
  );
  return [...inherited, ...own.items];
});
// SCIENT-FORK:END

function summarizeDeltaItem(item: ContextHandoffItem): string | null {
  if ("sourceOnly" in item || "unread" in item) return null;
  switch (item.type) {
    case "user_message":
      return `- User: ${compactText(item.text)}`;
    case "assistant_message":
      return `- Assistant: ${compactText(item.text)}`;
    case "command_execution":
      return `- Command: ${compactText(item.input)}`;
    case "file_change":
      return `- File change: ${compactText(item.changes?.length ? item.changes.map((change) => change.path).join(", ") : item.fileName)}`;
    case "checkpoint":
      return `- Checkpoint: ${item.files.length} files`;
    case "handoff":
      return `- Handoff: ${compactText(item.summary ?? item.strategy)}`;
    default:
      return null;
  }
}

function makeForkDeltaSummary(input: {
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
  readonly deltaItems: ReadonlyArray<ContextHandoffItem>;
}): string {
  const itemLines = input.deltaItems.slice(-100).flatMap((item) => {
    const line = summarizeDeltaItem(item);
    return line === null ? [] : [line];
  });
  return [
    "Merge-back context from forked conversation.",
    `Source thread: ${input.sourceThreadId}`,
    `Target thread: ${input.targetThreadId}`,
    `Covered fork runs: ${input.coveredRunOrdinals.from}-${input.coveredRunOrdinals.to}`,
    "",
    "Fork delta:",
    ...(itemLines.length === 0 ? ["- No user-visible delta items."] : itemLines),
  ].join("\n");
}

const SIDE_CHAT_CONTEXT_MAX_CHARS = 8_000;

const SIDE_CHAT_DIGEST_PAGE_SIZE = 32;

/** The item types `summarizeDeltaItem` renders, and the wakes `readAgentReports` does. */
const SIDE_CHAT_DIGEST_TYPES = [
  "user_message",
  "assistant_message",
  "command_execution",
  "file_change",
  "checkpoint",
  "handoff",
  "notification",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;

export interface SideChatDigestLine {
  readonly runId: RunId | null;
  readonly line: string;
}

/**
 * Lines for the saved reports of the agents a wake is about that `reported` lacks, newest first.
 * Delegated tasks go by task id: one in a linked environment has no child thread here.
 */
const readAgentReports = Effect.fn("orchestrationV2.contextHandoff.readAgentReports")(function* (
  projectionStore: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
  threadId: ThreadId,
  wake: Extract<OrchestrationV2TurnItem, { readonly type: "notification" }>,
  reported: Set<string | null>,
) {
  const { source, threads = [] } = wake;
  // An update is a question or progress, not a report.
  if (wake.outcome === "updated" || source.kind === "system") return [];
  const delegated = source.kind === "delegated_task";
  const child = "childThreadId" in source && source.childThreadId ? [source.childThreadId] : [];
  const { subagents } = yield* projectionStore.getThreadRecords(
    threadId,
    ["subagents"],
    delegated
      ? { subagentIds: source.taskIds }
      : { subagentChildThreadIds: [...child, ...threads.map((thread) => thread.threadId)] },
  );
  const lines: Array<string> = [];
  for (const agent of subagents.toReversed()) {
    const key = delegated ? agent.id : agent.childThreadId;
    // A workflow saves only that it completed.
    if (agent.workflow !== undefined || !agent.result?.trim() || reported.has(key)) continue;
    reported.add(key);
    const thread = agent.remoteChild
      ? `${agent.remoteChild.threadId} (environmentId ${agent.remoteChild.environmentId})`
      : agent.childThreadId;
    lines.push(
      `- Background agent "${compactText(agent.title ?? agent.prompt, 80)}" [${agent.status}] in child thread ${thread}: ${compactText(agent.result)}`,
    );
  }
  return lines;
});

/**
 * Digest lines for the visible parent items of `runIds`, oldest first. Reads newest first and
 * stops once the lines fill the context cap, so parent history past the cap is never loaded.
 * `summarizedForkRunId` is a fork point whose history reaches the side chat without its wake.
 */
export const readSideChatDigest = Effect.fn("orchestrationV2.contextHandoff.readSideChatDigest")(
  function* (
    projectionStore: Pick<ProjectionStoreV2Shape, "getTurnItemTail" | "getThreadRecords">,
    source: ForkHistorySource,
    runIds: ReadonlyArray<RunId | null>,
    summarizedForkRunId?: RunId,
  ) {
    const lines: Array<SideChatDigestLine> = [];
    const reported = new Set<string | null>();
    let size = 0;
    const forkWake = summarizedForkRunId === undefined ? [] : [summarizedForkRunId];
    for (const selection of [
      { runIds, types: SIDE_CHAT_DIGEST_TYPES },
      { runIds: forkWake, types: ["notification"] as const },
    ]) {
      let before: Pick<OrchestrationV2TurnItem, "ordinal" | "id"> | undefined;
      while (true) {
        const page = yield* projectionStore.getTurnItemTail(source.thread.id, {
          ...selection,
          limit: SIDE_CHAT_DIGEST_PAGE_SIZE,
          before,
        });
        for (const item of visibleConversationItems(source, page)) {
          for (const line of item.type === "notification"
            ? yield* readAgentReports(projectionStore, source.thread.id, item, reported)
            : [summarizeDeltaItem(item)]) {
            if (line === null) continue;
            // A truncated line is a V8 slice that keeps the item's whole text alive. The copy lets
            // the page go, so large messages do not pile up across pages.
            lines.push({
              runId: item.runId,
              line: Buffer.from(line, "utf16le").toString("utf16le"),
            });
            size += line.length + 1;
            // The line that crosses the cap stays in, so the formatter still reports the truncation.
            if (size >= SIDE_CHAT_CONTEXT_MAX_CHARS) return lines.reverse();
          }
        }
        const oldest = page.at(-1);
        if (oldest === undefined || page.length < SIDE_CHAT_DIGEST_PAGE_SIZE) break;
        before = { ordinal: oldest.ordinal, id: oldest.id };
      }
    }
    return lines.reverse();
  },
);

/** Oldest first; raw parent items are summarized only until the context cap is reached. */
export function makeSideChatContext(input: {
  readonly parentThreadId: ThreadId;
  readonly digest: ReadonlyArray<string | OrchestrationV2TurnItem>;
}): string {
  const framing =
    "You are in a side chat beside the main thread. The main thread may still be running in the same worktree. Answer the user's questions; do not continue or redo the main thread's task.";
  const header = "Main thread activity since this side chat's starting point:";
  const truncated = "- Earlier items truncated.";
  // SCIENT-FORK:START — the prompt bypasses agent copy, so it names Scient's thread reader.
  const footer = `Use scient_thread_inspect on thread ${input.parentThreadId} to see the main thread's live state.`;
  // SCIENT-FORK:END
  const kept: Array<string> = [];
  let omitted = false;
  // The cap covers the whole block, so the fixed lines are reserved before any digest line.
  let remaining =
    SIDE_CHAT_CONTEXT_MAX_CHARS - [framing, "", header, truncated, "", footer].join("\n").length;
  for (let index = input.digest.length - 1; index >= 0; index--) {
    const item = input.digest[index]!;
    const line = typeof item === "string" ? item : summarizeDeltaItem(item);
    if (line === null) continue;
    if (line.length + 1 > remaining) {
      omitted = true;
      break;
    }
    kept.unshift(line);
    remaining -= line.length + 1;
  }
  return [
    framing,
    ...(kept.length === 0 ? [] : ["", header, ...(omitted ? [truncated] : []), ...kept]),
    "",
    footer,
  ].join("\n");
}

/** Side chat context is prepended to the provider prompt, never replayed as budgeted history. */
export const isSideChatContextHandoff = (handoff: OrchestrationV2ContextHandoff): boolean =>
  handoff.strategy === "manual_context" && handoff.transferId != null;

function makeLegacyImportSummary(items: ReadonlyArray<OrchestrationV2TurnItem>): string {
  const sections = items.flatMap((item) => {
    switch (item.type) {
      case "user_message":
        return [{ label: "User", body: item.text }];
      case "assistant_message":
        return [{ label: "Assistant", body: item.text }];
      case "user_input_request": {
        const message =
          "sourceOnly" in item || "unread" in item
            ? null
            : historicalMessage(limitCommandOutput(item));
        return message === null ? [] : [{ label: "User", body: message.text }];
      }
      default:
        return [];
    }
  });
  const header =
    "Imported conversation history from before this thread ran here. Use it as context; do not repeat it unless the user asks.";
  const maxChars = 32_000;
  const selected: Array<string> = [];
  let remaining = maxChars - header.length - 2;
  for (const section of sections.toReversed()) {
    if (remaining <= 0) break;
    const fullSection = `${section.label}:\n${section.body}`;
    if (fullSection.length <= remaining) {
      selected.unshift(fullSection);
      remaining -= fullSection.length + 2;
      continue;
    }

    const prefix = `${section.label}:\n... `;
    const bodyBudget = remaining - prefix.length;
    if (bodyBudget <= 0) break;

    const initialStart = section.body.length - bodyBudget;
    let bodyStart = Math.max(0, initialStart);
    if (
      bodyStart > 0 &&
      !/\s/.test(section.body[bodyStart - 1] ?? "") &&
      !/\s/.test(section.body[bodyStart] ?? "")
    ) {
      const nextWhitespace = section.body.slice(bodyStart).search(/\s/);
      if (nextWhitespace !== -1) {
        bodyStart += nextWhitespace;
      }
    }
    const codeUnitAtStart = section.body.charCodeAt(bodyStart);
    const codeUnitBeforeStart = section.body.charCodeAt(bodyStart - 1);
    if (
      codeUnitAtStart >= 0xdc00 &&
      codeUnitAtStart <= 0xdfff &&
      codeUnitBeforeStart >= 0xd800 &&
      codeUnitBeforeStart <= 0xdbff
    ) {
      bodyStart += 1;
    }
    const bodySuffix = section.body.slice(bodyStart).trimStart();
    if (bodySuffix.length > 0) selected.unshift(`${prefix}${bodySuffix}`);
    break;
  }
  return [header, ...selected].join("\n\n");
}

function escapeHandoffJson(value: Record<string, string>): string {
  return JSON.stringify(value)
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
}

// SCIENT-FORK:START — deferred history resolves the same context sources.
export function withContextSources(
  item: OrchestrationV2TurnItem,
  attachmentsDir?: string,
): OrchestrationV2TurnItem {
  if (item.type !== "user_message" || (!item.context && item.attachments.length === 0)) return item;
  // SCIENT-FORK:END

  const referenced = new Set(
    collectComposerContextReferences(item.text)
      .filter((ref) => ref.kind === "response" || ref.kind === "thread")
      .map((ref) => `${ref.kind}:${ref.contextId}`),
  );

  const emitted = new Set<string>();
  let text = item.text;
  for (const record of item.context?.records ?? []) {
    const key = `${record.kind}:${record.contextId}`;
    if (!referenced.has(key) || emitted.has(key)) continue;
    if (record.kind === "response" && "citation" in record) {
      const { threadId, environmentId } = record.citation;
      const source = escapeHandoffJson({ threadId, environmentId, itemId: record.itemId });
      // SCIENT-FORK:START — agents read the reply with Scient's tool name.
      text += `\n[Reply ${record.contextId}: ${scientAgentCopy("t3_thread_read")}(${source})]`;
      // SCIENT-FORK:END
      emitted.add(key);
    } else if (record.kind === "thread" && "threadId" in record) {
      const { threadId, environmentId } = record;
      const source = escapeHandoffJson({ threadId, environmentId });
      // SCIENT-FORK:START — agents read the thread with Scient's tool name.
      text += `\n[Thread ${record.contextId}: ${scientAgentCopy("t3_thread_read")}(${source})]`;
      // SCIENT-FORK:END
      emitted.add(key);
    }
  }
  if (attachmentsDir !== undefined) text += pastedTextSources(item, attachmentsDir);
  return text === item.text ? item : { ...item, text };
}

const ATTACHED_KINDS = {
  "review-comment": "Review comment",
  "preview-annotation": "Preview annotation",
  element: "Element",
  terminal: "Terminal",
} as const;

const withoutCapture = <Element extends ElementContextDetails>(element: Element): Element => ({
  ...element,
  htmlPreview: "",
  styles: "",
});

/**
 * What the user attached to a message and referenced in it: their comments and what they point at,
 * and apart from those the captured diffs, terminal text, HTML and styles, which share
 * `excerptChars` so one message cannot fill the history with them.
 */
export function attachedContext(
  item: OrchestrationV2TurnItem,
  excerptChars: number,
): HistoricalAttachedContext | undefined {
  if (item.type !== "user_message" || !item.context) return undefined;
  const referenced = new Set(
    collectComposerContextReferences(item.text).map((ref) => ref.contextId),
  );
  const comments: Array<string> = [];
  const excerpts: Array<string> = [];
  let room = excerptChars;
  for (const record of item.context.records) {
    if ("payload" in record || !(record.kind in ATTACHED_KINDS)) continue;
    if (!referenced.delete(record.contextId)) continue;
    const name = `${ATTACHED_KINDS[record.kind as keyof typeof ATTACHED_KINDS]} ${record.contextId}`;
    const comment = (stripped: KnownComposerContextRecord) =>
      comments.push(`[${name}]\n${formatComposerContextProviderPayload(stripped)}`);
    const excerpt = (label: string, text: string) => {
      if (room <= 0 || text.trim() === "") return;
      const kept =
        text.length <= room
          ? text
          : `${text.slice(0, room).replace(/[\uD800-\uDBFF]$/u, "")}\n[truncated]`;
      room -= kept.length;
      excerpts.push(`[${name} ${label}]\n${kept}`);
    };
    switch (record.kind) {
      case "review-comment":
        comment({ ...record, diff: "" });
        excerpt(record.fenceLanguage ?? "diff", record.diff);
        break;
      case "preview-annotation":
        comment({ ...record, elements: (record.elements ?? []).map(withoutCapture) });
        for (const [index, element] of (record.elements ?? []).entries()) {
          excerpt(`element ${index + 1} html`, element.htmlPreview);
          excerpt(`element ${index + 1} styles`, element.styles);
        }
        break;
      case "element":
        comment(withoutCapture(record));
        excerpt("html", record.htmlPreview);
        excerpt("styles", record.styles);
        break;
      case "terminal":
        excerpt(`${record.terminalLabel} lines ${record.lineStart}-${record.lineEnd}`, record.text);
        break;
    }
  }
  if (comments.length === 0 && excerpts.length === 0) return undefined;
  return {
    ...(comments.length === 0 ? {} : { attachedComments: comments.join("\n") }),
    ...(excerpts.length === 0 ? {} : { attachedExcerpts: excerpts.join("\n") }),
  };
}

const hasAttachedContext = (item: OrchestrationV2TurnItem) =>
  item.type === "user_message" &&
  item.context?.records.some((record) => record.kind in ATTACHED_KINDS) === true;

/** History without attached context passes nothing, so selecting it does what it always did. */
const attachedFrom = (
  commented: ReadonlyMap<string, OrchestrationV2TurnItem>,
  excerptChars: number,
): Pick<Parameters<typeof selectHistory>[0], "attached"> =>
  commented.size === 0
    ? {}
    : {
        attached: (_, message) => {
          const item = commented.get(message.itemId);
          return item === undefined ? undefined : attachedContext(item, excerptChars);
        },
      };

export function pastedTextSources(
  item: Extract<OrchestrationV2TurnItem, { type: "user_message" }>,
  attachmentsDir: string,
): string {
  let text = "";
  for (const attachment of item.attachments) {
    if (
      attachment.type !== "file" ||
      !("source" in attachment) ||
      attachment.source?._tag !== "pasted-text"
    )
      continue;
    const path = resolveAttachmentPath({ attachmentsDir, attachment });
    if (path !== null) text += `\n[Pasted text: ${escapeHandoffJson({ path })}]`;
  }
  return text;
}

const makeContextHandoffService = Effect.fn("orchestrationV2.ContextHandoffService.layer")(
  function* () {
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const observe = yield* HistoryReads.HistoryReads;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const historyBudget = handoffByteCap((yield* genericContextHandoffPolicy).tokenCap);
    const excerptChars = Math.floor(historyBudget / 8);
    const forceBytePolicy = (yield* ContextHandoffPolicyOverride) === "byte";
    // SCIENT-FORK:START — defer Scient selection by immutable source membership.
    const selectForcedHistory = (
      items: ReadonlyArray<ContextHandoffItem>,
      coverage: string,
      replySources = false,
    ) => {
      if (!forceBytePolicy)
        return { messages: [], omittedItems: 0, omittedItemIds: [], context: coverage };
      const commented = new Map<string, OrchestrationV2TurnItem>();
      return selectHistory({
        messages: items.flatMap((item) => {
          if ("sourceOnly" in item || "unread" in item) return [];
          const message = historicalMessage(
            limitCommandOutput(replySources ? withContextSources(item, attachmentsDir) : item),
          );
          if (hasAttachedContext(item)) commented.set(item.id, item);
          return message === null ? [] : [message];
        }),
        ...attachedFrom(commented, excerptChars),
        coverage,
        budget: historyBudget,
      });
    };
    // A deferred candidate's body is not read here, so history-read diagnostics count it skipped.
    const observedRows = (items: ReadonlyArray<ContextHandoffItem>) =>
      items.map((item) => ("sourceOnly" in item ? { skipped: true as const } : item));
    // SCIENT-FORK:END

    const prepareLegacyImport = Effect.fn("orchestrationV2.contextHandoff.prepareLegacyImport")(
      function* (input: {
        readonly threadId: ThreadId;
        readonly targetRunId: RunId;
        readonly toProviderThreadId: ProviderThreadId;
        readonly toProviderInstanceId: ProviderInstanceId;
        readonly items: ReadonlyArray<ContextHandoffItem>;
        readonly createdAt: DateTime.Utc;
      }) {
        const handoffId = yield* idAllocator.allocate
          .contextHandoff({
            threadId: input.threadId,
            fromProviderInstanceId: ProviderInstanceId.make("legacy"),
            toProviderInstanceId: input.toProviderInstanceId,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ContextHandoffPrepareError({
                  threadId: input.threadId,
                  targetRunId: input.targetRunId,
                  fromProviderThreadIds: [],
                  toProviderThreadId: input.toProviderThreadId,
                  cause,
                }),
            ),
          );
        const coverage = handoffCoverage({ ...input, coveredRunOrdinals: { from: 1, to: 1 } });
        if (forceBytePolicy)
          yield* requireHistoryBodies(input.items, { ...input, fromProviderThreadIds: [] });
        // SCIENT-FORK: defer Scient selection by immutable source membership.
        const selected = selectForcedHistory(input.items, coverage);
        observe?.("handoff", observedRows(input.items), selected.messages); // SCIENT-FORK
        return {
          id: handoffId,
          transferId: null,
          threadId: input.threadId,
          targetRunId: input.targetRunId,
          fromProviderThreadIds: [],
          toProviderThreadId: input.toProviderThreadId,
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          budgetPolicy: "scient",
          status: "ready",
          summaryMessageId: null,
          summaryText: input.items.some((item) => "sourceOnly" in item)
            ? coverage
            : makeLegacyImportSummary(
                input.items.filter(
                  (item): item is OrchestrationV2TurnItem =>
                    !("sourceOnly" in item || "unread" in item),
                ),
              ),
          ...(!forceBytePolicy
            ? {
                historySource: makeContextHistorySource(handoffId, input.items),
              }
            : {}),
          history: {
            messages: selected.messages,
            coverage,
            omittedItems: selected.omittedItems,
            omittedItemIds: selected.omittedItemIds,
          },
          createdByProviderInstanceId: null,
          createdAt: input.createdAt,
          updatedAt: input.createdAt,
        } satisfies OrchestrationV2ContextHandoff;
      },
    );

    const prepareForkDelta = Effect.fn("orchestrationV2.contextHandoff.prepareForkDelta")(
      function* (input: {
        readonly sourceThreadId: ThreadId;
        readonly targetThreadId: ThreadId;
        readonly targetRunId: RunId;
        readonly transferId: OrchestrationV2ContextHandoff["transferId"];
        readonly fromProviderThreadIds: ReadonlyArray<ProviderThreadId>;
        readonly toProviderThreadId: ProviderThreadId;
        readonly fromProviderInstanceId: ProviderInstanceId;
        readonly toProviderInstanceId: ProviderInstanceId;
        readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
        readonly deltaItems: ReadonlyArray<ContextHandoffItem>;
        readonly runs?: ReadonlyArray<OrchestrationV2Run>; // SCIENT-FORK
        readonly createdAt: DateTime.Utc;
      }) {
        const handoffId = yield* idAllocator.allocate
          .contextHandoff({
            threadId: input.targetThreadId,
            fromProviderInstanceId: input.fromProviderInstanceId,
            toProviderInstanceId: input.toProviderInstanceId,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ContextHandoffPrepareError({
                  threadId: input.targetThreadId,
                  targetRunId: input.targetRunId,
                  fromProviderThreadIds: Array.from(input.fromProviderThreadIds),
                  toProviderThreadId: input.toProviderThreadId,
                  cause,
                }),
            ),
          );
        const coverage = handoffCoverage({
          threadId: input.sourceThreadId,
          coveredRunOrdinals: input.coveredRunOrdinals,
          items: input.deltaItems,
        });
        if (forceBytePolicy)
          yield* requireHistoryBodies(input.deltaItems, {
            ...input,
            threadId: input.targetThreadId,
          });
        // SCIENT-FORK: defer Scient selection by immutable source membership.
        const selected = selectForcedHistory(input.deltaItems, coverage, true);
        observe?.("handoff", observedRows(input.deltaItems), selected.messages); // SCIENT-FORK
        return {
          id: handoffId,
          transferId: input.transferId,
          threadId: input.targetThreadId,
          targetRunId: input.targetRunId,
          fromProviderThreadIds: Array.from(input.fromProviderThreadIds),
          toProviderThreadId: input.toProviderThreadId,
          coveredRunOrdinals: input.coveredRunOrdinals,
          strategy: "fork_delta_summary",
          budgetPolicy: "scient",
          status: "ready",
          summaryMessageId: null,
          summaryText: input.deltaItems.some((item) => "sourceOnly" in item)
            ? coverage
            : makeForkDeltaSummary({
                ...input,
                deltaItems: input.deltaItems.filter(
                  (item): item is OrchestrationV2TurnItem =>
                    !("sourceOnly" in item || "unread" in item),
                ),
              }),
          ...(!forceBytePolicy
            ? {
                // SCIENT-FORK: delivery finds usage-limit resumes through the source runs.
                historySource: makeContextHistorySource(handoffId, input.deltaItems, input.runs),
              }
            : {}),
          history: {
            messages: selected.messages,
            coverage,
            omittedItems: selected.omittedItems,
            omittedItemIds: selected.omittedItemIds,
          },
          createdByProviderInstanceId: null,
          createdAt: input.createdAt,
          updatedAt: input.createdAt,
        } satisfies OrchestrationV2ContextHandoff;
      },
    );

    const prepareProviderHandoff = Effect.fn(
      "orchestrationV2.contextHandoff.prepareProviderHandoff",
    )(function* (input: {
      readonly threadId: ThreadId;
      readonly targetRunId: RunId;
      readonly transferId: OrchestrationV2ContextHandoff["transferId"];
      readonly fromProviderThreadIds: ReadonlyArray<ProviderThreadId>;
      readonly toProviderThreadId: ProviderThreadId;
      readonly fromProviderInstanceId: ProviderInstanceId;
      readonly toProviderInstanceId: ProviderInstanceId;
      readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
      readonly runs?: ReadonlyArray<OrchestrationV2Run>;
      readonly purpose?: "scient_fork" | "scient_history" | "session_recovery";
      readonly strategy: Extract<
        OrchestrationV2ContextHandoff["strategy"],
        "delta_since_target_last_seen" | "full_thread_summary"
      >;
      readonly items: ReadonlyArray<ContextHandoffItem>;
      readonly createdAt: DateTime.Utc;
    }) {
      const handoffId = yield* idAllocator.allocate
        .contextHandoff({
          threadId: input.threadId,
          fromProviderInstanceId: input.fromProviderInstanceId,
          toProviderInstanceId: input.toProviderInstanceId,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ContextHandoffPrepareError({
                threadId: input.threadId,
                targetRunId: input.targetRunId,
                fromProviderThreadIds: Array.from(input.fromProviderThreadIds),
                toProviderThreadId: input.toProviderThreadId,
                cause,
              }),
          ),
        );
      const runsById = new Map(input.runs?.map((run) => [run.id, run]));
      const unread = input.items.filter((item) => "unread" in item);
      // Items come oldest first, so the last one of a run sets how far its unread rows reach.
      const omittedRuns = new Map(
        unread.flatMap((item) => (item.runId === null ? [] : [[item.runId, item.ordinal]])),
      );
      const coverage = handoffCoverage(input);
      if (input.purpose === undefined || forceBytePolicy)
        yield* requireHistoryBodies(input.items, input);
      // SCIENT-FORK:START — defer Scient history bodies; retain finite generic preparation.
      const commented = new Map<string, OrchestrationV2TurnItem>();
      const selected =
        input.purpose !== undefined && !forceBytePolicy
          ? {
              messages: [],
              omittedItems: unread.length,
              omittedItemIds: [],
              context: coverage,
            }
          : selectHistory({
              messages: input.items.flatMap((item) => {
                if ("sourceOnly" in item || "unread" in item) return [];
                const message = historicalMessage(
                  limitCommandOutput(withContextSources(item, attachmentsDir)),
                );
                if (message === null) return [];
                if (hasAttachedContext(item)) commented.set(item.id, item);
                const run = item.runId === null ? undefined : runsById.get(item.runId);
                if (!run) return [message];
                const usageLimitResume =
                  run.usageLimitContinuationOfRunId !== undefined &&
                  item.type === "user_message" &&
                  item.messageId === run.userMessageId;
                return [
                  {
                    ...message,
                    runStatus: run.status,
                    ...(usageLimitResume ? { usageLimitResume: true } : {}),
                  },
                ];
              }),
              ...attachedFrom(commented, excerptChars),
              coverage,
              omittedItems: unread.length,
              budget: historyBudget,
            });
      // SCIENT-FORK:END
      observe?.("handoff", observedRows(input.items), selected.messages); // SCIENT-FORK
      return {
        id: handoffId,
        transferId: input.transferId,
        threadId: input.threadId,
        targetRunId: input.targetRunId,
        fromProviderThreadIds: Array.from(input.fromProviderThreadIds),
        toProviderThreadId: input.toProviderThreadId,
        coveredRunOrdinals: input.coveredRunOrdinals,
        strategy: input.strategy,
        ...(input.purpose === undefined ? {} : { budgetPolicy: "scient" as const }),
        status: "ready",
        summaryMessageId: null,
        summaryText:
          input.purpose !== undefined && !forceBytePolicy
            ? coverage
            : renderHistory(selected.messages, selected.context),
        ...(input.purpose !== undefined && !forceBytePolicy
          ? {
              historySource: makeContextHistorySource(handoffId, input.items, input.runs),
            }
          : {}),
        history: {
          messages: input.purpose !== undefined && !forceBytePolicy ? [] : selected.messages,
          coverage,
          omittedItems: selected.omittedItems,
          omittedItemIds: selected.omittedItemIds,
          ...(omittedRuns.size === 0
            ? {}
            : {
                omittedRuns: Array.from(omittedRuns, ([runId, throughOrdinal]) => ({
                  runId,
                  throughOrdinal,
                })),
              }),
        },
        createdByProviderInstanceId: null,
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      } satisfies OrchestrationV2ContextHandoff;
    });

    const prepareSideChatContext = Effect.fn(
      "orchestrationV2.contextHandoff.prepareSideChatContext",
    )(function* (input: Parameters<ContextHandoffServiceV2Shape["prepareSideChatContext"]>[0]) {
      const handoffId = yield* idAllocator.allocate
        .contextHandoff({
          threadId: input.threadId,
          fromProviderInstanceId: input.fromProviderInstanceId,
          toProviderInstanceId: input.toProviderInstanceId,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ContextHandoffPrepareError({
                threadId: input.threadId,
                targetRunId: input.targetRunId,
                fromProviderThreadIds: [],
                toProviderThreadId: input.toProviderThreadId,
                cause,
              }),
          ),
        );
      return {
        id: handoffId,
        transferId: input.transferId,
        threadId: input.threadId,
        targetRunId: input.targetRunId,
        fromProviderThreadIds: [],
        toProviderThreadId: input.toProviderThreadId,
        coveredRunOrdinals: input.coveredRunOrdinals,
        strategy: "manual_context",
        status: "ready",
        summaryMessageId: null,
        // SCIENT-FORK:START — a handoff with no source reads back with a blank summary.
        historySource: makeContextHistorySource(handoffId, []),
        // SCIENT-FORK:END
        summaryText: makeSideChatContext({
          parentThreadId: input.parentThreadId,
          digest: input.parentItems,
        }),
        createdByProviderInstanceId: null,
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      } satisfies OrchestrationV2ContextHandoff;
    });

    return ContextHandoffServiceV2.of({
      prepareLegacyImport,
      prepareForkDelta,
      prepareProviderHandoff,
      prepareSideChatContext,
    });
  },
);

export const layer = Layer.effect(ContextHandoffServiceV2, makeContextHandoffService());
