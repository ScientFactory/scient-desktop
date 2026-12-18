import { htmlRenderFromToolItem, sentMessageFromToolItem } from "./toolOutput.ts";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2PendingRuntimeRequestSummary,
  ProviderInstanceId,
  RunId,
  ThreadId,
  ScientCompletedAnswer,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
  RuntimeRequestId,
  TurnId,
  idleCompactionOf,
  isProviderNativeSubagentThread,
  orchestrationV2RunWorkStartedAt,
  pendingGuestMessageCount,
  // SCIENT-FORK: thread rooms.
  roomPeople,
  roomWaitingCount,
} from "@t3tools/contracts";

import {
  deriveBlockedOnThreadWait,
  derivePendingBackgroundWork,
  deriveRunningSubagentCount,
} from "./orchestrationV2PendingBackgroundWork.ts";
import { isOrchestrationV2TurnItemVisible } from "./orchestrationV2Timeline.ts";
import {
  latestRootProviderFailure,
  latestUnheldRun,
  threadErrorSummary,
  usageLimitRunPresentedAsLatest,
} from "./orchestrationV2ThreadError.ts";

/**
 * A provider-native subagent thread never gets runs; its work is a runless root turn whose status
 * follows the subagent, so the shell presents that turn as its activity.
 */
export const runlessWorkActivityStatus = (
  status: string | null,
): NonNullable<OrchestrationV2ThreadShell["activityRunStatus"]> | null =>
  status === "pending" ? "starting" : status === "running" || status === "waiting" ? status : null;

/**
 * `pullRequestsOf` is the caller's forge-aware reader (server or client
 * `threadPullRequestsOf`): older payloads stored one linked pull request,
 * keyed by its forge, and this package cannot depend on the forge definitions.
 */
export function threadShellFromProjection(
  projection: OrchestrationV2ThreadProjection,
  pullRequestsOf: (
    thread: OrchestrationV2ThreadProjection["thread"],
  ) => ReadonlyArray<ThreadPullRequestLink>,
): OrchestrationV2ThreadShell {
  const providerSession =
    projection.providerSessions
      .filter((session) => session.providerInstanceId === projection.thread.providerInstanceId)
      .sort(
        (left, right) =>
          DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
      )[0] ?? null;
  const runs = projection.runs.filter((run) => !isSilentRunForShell(run, projection));
  const latestRun =
    usageLimitRunPresentedAsLatest(
      runs,
      projection.turnItems,
      providerSession?.lastError ?? null,
    ) ?? latestUnheldRun(runs);
  const activeRun =
    runs
      .filter(isInterruptibleRunForShell)
      .sort((left, right) => right.ordinal - left.ordinal)[0] ?? null;
  const activityRun =
    runs.filter(isActivityRunForShell).sort((left, right) => right.ordinal - left.ordinal)[0] ??
    null;
  const liveRunIds = new Set(runs.filter(isActivityRunForShell).map((run) => run.id));
  const runlessWork =
    activityRun === null && isProviderNativeSubagentThread(projection.thread)
      ? (projection.nodes.findLast((node) => node.kind === "root_turn" && node.runId === null) ??
        null)
      : null;
  const runlessWorkStatus = runlessWorkActivityStatus(runlessWork?.status ?? null);
  const userMessages = projection.messages
    .filter((message) => message.role === "user" && idleCompactionOf(message) === undefined)
    .sort(
      (left, right) =>
        DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
    );
  const latestUserAuthoredMessageAt =
    userMessages.find(
      (message) => message.createdBy === "user" && message.scheduledTaskId === undefined,
    )?.updatedAt ?? null;
  const latestCompletedRunRequestedAt = runs.reduce<DateTime.Utc | null>(
    (latest, run) =>
      run.status === "completed" &&
      (latest === null || DateTime.isGreaterThan(run.requestedAt, latest))
        ? run.requestedAt
        : latest,
    null,
  );
  const pendingRuntimeRequest =
    projection.runtimeRequests
      .filter((request) => request.status === "pending")
      .sort(
        (left, right) =>
          Number(left.kind === "user_input") - Number(right.kind === "user_input") ||
          DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt),
      )[0] ?? null;
  const waitingCard =
    pendingRuntimeRequest === null || pendingRuntimeRequest.kind === "user_input"
      ? secretRequestAsPendingInput(
          projection.turnItems
            .filter(
              (item) =>
                item.status === "waiting" &&
                waitsOnUser(
                  item,
                  liveRunIds,
                  latestUserAuthoredMessageAt,
                  latestCompletedRunRequestedAt,
                ),
            )
            .sort(
              (left, right) =>
                DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
            )[0] ?? null,
        )
      : null;
  // A waiting card shows over an older question, never over an approval.
  const pendingSecretRequest =
    waitingCard !== null &&
    (pendingRuntimeRequest === null ||
      DateTime.toEpochMillis(waitingCard.createdAt) >=
        DateTime.toEpochMillis(pendingRuntimeRequest.createdAt))
      ? waitingCard
      : null;
  const latestUserMessage = userMessages[0] ?? null;
  const pendingBackgroundTasks = derivePendingBackgroundWork({
    latestRun,
    providerThreads: projection.providerThreads,
    turnItems: projection.turnItems,
    activeProviderThreadId: projection.thread.activeProviderThreadId,
    runs: runs,
    pullRequests: projection.thread.pullRequests,
  });
  const runningSubagentCount = deriveRunningSubagentCount({
    latestRun,
    providerThreads: projection.providerThreads,
    turnItems: projection.turnItems,
    activeProviderThreadId: projection.thread.activeProviderThreadId,
    runs,
  });
  return {
    createdBy: projection.thread.createdBy,
    creationSource: projection.thread.creationSource,
    id: projection.thread.id,
    projectId: projection.thread.projectId,
    title: projection.thread.title,
    providerInstanceId: projection.thread.providerInstanceId,
    modelSelection: projection.thread.modelSelection,
    runtimeMode: projection.thread.runtimeMode,
    interactionMode: projection.thread.interactionMode,
    branch: projection.thread.branch,
    worktreePath: projection.thread.worktreePath,
    pullRequests: pullRequestsOf(projection.thread),
    ...(projection.thread.linkedPullRequest === undefined
      ? {}
      : { linkedPullRequest: projection.thread.linkedPullRequest }),
    ...(projection.thread.branchPullRequest === undefined
      ? {}
      : { branchPullRequest: projection.thread.branchPullRequest }),
    ...(projection.thread.issues === undefined ? {} : { issues: projection.thread.issues }),
    ...(projection.thread.activeOrderKey === undefined
      ? {}
      : { activeOrderKey: projection.thread.activeOrderKey }),
    ...(projection.thread.activeOrderKey == null
      ? {}
      : { activeOrderAt: projection.thread.activeOrderAt ?? null }),
    lineage: projection.thread.lineage,
    forkedFrom: projection.thread.forkedFrom,
    activeProviderThreadId: projection.thread.activeProviderThreadId,
    ...(projection.thread.historyOrigin === undefined
      ? {}
      : { historyOrigin: projection.thread.historyOrigin }),
    ...(projection.thread.linkOrigin === undefined
      ? {}
      : { linkOrigin: projection.thread.linkOrigin }),
    ...(projection.thread.delegatedFrom === undefined
      ? {}
      : { delegatedFrom: projection.thread.delegatedFrom }),
    ...(projection.thread.workflowRun === undefined
      ? {}
      : { workflowRun: projection.thread.workflowRun }),
    ...(projection.thread.handoff === undefined ? {} : { handoff: projection.thread.handoff }),
    ...(projection.thread.toolOverrides === undefined
      ? {}
      : { toolOverrides: projection.thread.toolOverrides }),
    latestRunId: latestRun?.id ?? null,
    latestRunRequestedAt: latestRun?.requestedAt ?? null,
    latestRunStartedAt: latestRun?.startedAt ?? null,
    latestRunCompletedAt: latestRun?.completedAt ?? null,
    latestRunStopRequested:
      latestRun != null &&
      projection.turnItems.some(
        (item) =>
          item.runId === latestRun.id &&
          item.type === "run_interrupt_request" &&
          item.status !== "cancelled",
      ),
    latestRunBackgroundWake:
      latestRun != null && isBackgroundWakeRunForShell(latestRun, projection),
    latestRunQuiet: latestRun != null && isQuietRunForShell(latestRun, projection),
    activeRunId: activeRun?.id ?? null,
    blockedOnThreadWait: deriveBlockedOnThreadWait({
      activeRun,
      turnItems: projection.turnItems,
    }),
    // Every run, silent and held ones too, as ThreadHandoff.start checks them.
    ...(projection.runs.some((run) =>
      ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES.some((status) => status === run.status),
    )
      ? { handoffBlocked: true as const }
      : {}),
    activityRunStatus: activityRun?.status ?? runlessWorkStatus,
    activityRunStartedAt:
      activityRun !== null
        ? orchestrationV2RunWorkStartedAt(activityRun)
        : runlessWorkStatus === null
          ? null
          : (runlessWork?.startedAt ?? null),
    status: latestRun?.status ?? "idle",
    ...threadErrorSummary(
      latestRootProviderFailure(latestRun, projection.turnItems),
      providerSession?.lastError ?? null,
    ),
    pendingRuntimeRequest:
      pendingSecretRequest ??
      (pendingRuntimeRequest === null
        ? null
        : {
            id: pendingRuntimeRequest.id,
            kind: pendingRuntimeRequest.kind,
            createdAt: pendingRuntimeRequest.createdAt,
            blocking: pendingRuntimeRequest.responseCapability.type !== "message",
          }),
    pendingGuestMessageCount:
      pendingGuestMessageCount(projection.thread.guestShare) +
      // SCIENT-FORK: guests' room messages the owner has not seen yet.
      roomWaitingCount(projection.thread.room),
    // SCIENT-FORK: who has joined the thread's room, for its sidebar card.
    roomPeople: roomPeople(projection.thread.room),
    // Thread detail owns message bodies. Keeping them out of shell rows makes
    // initial hydration and streaming updates independent of transcript size.
    latestVisibleMessage: null,
    latestUserMessageAt: latestUserMessage?.updatedAt ?? null,
    latestUserAuthoredMessageAt,
    hasActionableProposedPlan: projection.plans.some(
      (plan) => plan.kind === "proposed_plan" && plan.status === "active",
    ),
    pendingBackgroundTasks,
    ...(runningSubagentCount > 0 || pendingBackgroundTasks.some((task) => task.kind === "subagent")
      ? { runningSubagentCount }
      : {}),
    providerInstanceHistory: providerInstanceHistoryForShell({
      threadId: projection.thread.id,
      providerThreads: projection.providerThreads,
    }),
    goal: activeProviderGoalForShell(
      projection.providerThreads,
      projection.thread.activeProviderThreadId,
    ),
    itemCount: projection.turnItems.reduce(
      (count, item) =>
        count +
        Number(
          isOrchestrationV2TurnItemVisible({
            item,
            runs: projection.runs,
            attempts: projection.attempts,
            items: projection.turnItems,
          }),
        ),
      0,
    ),
    visibleItemCount: projection.visibleTurnItems.length,
    createdAt: projection.thread.createdAt,
    updatedAt: projection.updatedAt,
    archivedAt: projection.thread.archivedAt,
    settledOverride: projection.thread.settledOverride,
    settledAt: projection.thread.settledAt,
    unsettledAt: projection.thread.unsettledAt ?? null,
    snoozedUntil: projection.thread.snoozedUntil ?? null,
    snoozedAt: projection.thread.snoozedAt ?? null,
    pinnedAt: projection.thread.pinnedAt ?? null,

    autoSettleDisabledAt: projection.thread.autoSettleDisabledAt ?? null,
    pinOrderKey: projection.thread.pinOrderKey ?? null,
    ...(projection.thread.group ? { group: projection.thread.group } : {}),
    ...(projection.thread.tags?.length ? { tags: projection.thread.tags } : {}),
    lastVisitedAt: projection.thread.lastVisitedAt,
    opens: projection.thread.opens ?? null,
    titleRegeneration: projection.thread.titleRegeneration ?? null,
    lastTitleRegeneration: projection.thread.lastTitleRegeneration ?? null,
    limitRecovery: projection.thread.limitRecovery ?? null,
    deletedAt: projection.thread.deletedAt,
    // SCIENT-FORK: thread filing must survive detail-only archived routes.
    sectionId: projection.thread.sectionId ?? null,
    conversationImport: projection.thread.conversationImport ?? null,
    forkLineage: projection.thread.forkLineage ?? null,
    latestCompletedAnswer: latestCompletedAnswerFromProjection({ ...projection, runs }),
  };
}

/** ECMAScript String.trim whitespace, supplied explicitly to SQLite trim. */
export const COMPLETED_ANSWER_TRIM_CHARACTERS =
  "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

// SQLite's binary UTF-8 ordering is scalar ordering, independent of locale.
function compareAnswerMessageIds(left: string, right: string): number {
  const leftPoints = Array.from(left, (character) => character.codePointAt(0) ?? 0);
  const rightPoints = Array.from(right, (character) => character.codePointAt(0) ?? 0);
  for (let index = 0; index < Math.min(leftPoints.length, rightPoints.length); index += 1) {
    const leftPoint = leftPoints[index];
    const rightPoint = rightPoints[index];
    if (leftPoint === undefined || rightPoint === undefined) break;
    const difference = leftPoint - rightPoint;
    if (difference !== 0) return difference;
  }
  return leftPoints.length - rightPoints.length;
}

export interface CompletedAnswerSource {
  readonly latestCompletedAnswer?: ScientCompletedAnswer | null | undefined;
  readonly latestRun?:
    | {
        readonly status: string;
        readonly completedAt: string | null;
      }
    | null
    | undefined;
}

/** Explicit null is authoritative; only older servers use run-time fallback. */
export function completedAnswerTimestamp(
  source: CompletedAnswerSource | null | undefined,
): string | null {
  if (!source) return null;
  if (source.latestCompletedAnswer !== undefined)
    return source.latestCompletedAnswer?.completedAt ?? null;
  return source.latestRun?.status === "completed" ? source.latestRun.completedAt : null;
}

export function hasUnreadCompletedAnswer(
  source: CompletedAnswerSource,
  visitedAt: string | null | undefined,
): boolean {
  const completedAt = completedAnswerTimestamp(source);
  if (!completedAt || !visitedAt) return false;
  const completed = Date.parse(completedAt);
  const visited = Date.parse(visitedAt);
  return Number.isFinite(completed) && (!Number.isFinite(visited) || completed > visited);
}

/** A newer unfinished run does not replace the last successful root answer. */
export function latestCompletedAnswerFromProjection(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages" | "nodes">,
) {
  const nodes = new Map(projection.nodes.map((node) => [node.id, node]));
  const completedRuns = projection.runs
    .filter((run) => run.status === "completed" && run.completedAt !== null)
    .sort((left, right) => right.ordinal - left.ordinal);
  for (const run of completedRuns) {
    const answer = projection.messages
      .filter(
        (message) =>
          message.runId === run.id &&
          message.role === "assistant" &&
          (message.nodeId === run.rootNodeId ||
            (message.nodeId !== null &&
              nodes.get(message.nodeId)?.kind === "assistant_message" &&
              nodes.get(message.nodeId)?.parentNodeId === run.rootNodeId)) &&
          !message.streaming &&
          message.text.trim().length > 0,
      )
      .sort(
        (left, right) =>
          DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt) ||
          compareAnswerMessageIds(right.id, left.id),
      )[0];
    if (answer && run.completedAt !== null) {
      return {
        turnId: TurnId.make(run.id),
        messageId: answer.id,
        completedAt: DateTime.formatIso(run.completedAt),
      };
    }
  }
  return null;
}

/**
 * Provider instances that have owned this thread's root conversation, oldest
 * first. Subagent provider threads carry an owner node and are excluded so a
 * delegated Codex child does not make a Claude thread look handed off.
 */
export function providerInstanceHistoryForShell(input: {
  readonly threadId: ThreadId;
  readonly providerThreads: ReadonlyArray<
    OrchestrationV2ThreadProjection["providerThreads"][number]
  >;
}): ReadonlyArray<ProviderInstanceId> {
  const history: Array<ProviderInstanceId> = [];
  for (const providerThread of input.providerThreads
    .filter((thread) => thread.appThreadId === input.threadId && thread.ownerNodeId === null)
    .sort(
      (left, right) =>
        DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt) ||
        left.id.localeCompare(right.id),
    )) {
    if (!history.includes(providerThread.providerInstanceId)) {
      history.push(providerThread.providerInstanceId);
    }
  }
  return history;
}

function isSilentRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">,
): boolean {
  return (
    run.status !== "failed" &&
    projection.messages.some(
      (message) => message.id === run.userMessageId && idleCompactionOf(message) !== undefined,
    ) &&
    !projection.turnItems.some(
      (item) => item.runId === run.id && item.type === "compaction" && item.status === "failed",
    )
  );
}

const BACKGROUND_WAKE_SOURCE_KINDS = new Set(["background_task", "command", "monitor"]);

function isBackgroundWakeRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
  projection: Pick<OrchestrationV2ThreadProjection, "messages">,
): boolean {
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  return (
    message?.delegatedCompletion === undefined &&
    // Only progress wakes; a terminal one ("Command … finished") is the work reporting its end.
    message?.notification?.outcome === "updated" &&
    BACKGROUND_WAKE_SOURCE_KINDS.has(message.notification.source.kind) &&
    // A follow-up the user steered into the wake makes the run theirs.
    !projection.messages.some(
      (candidate) => candidate.runId === run.id && candidate.createdBy === "user",
    )
  );
}

function isInterruptibleRunForShell(run: OrchestrationV2ThreadProjection["runs"][number]): boolean {
  return run.status === "preparing" || run.status === "starting" || run.status === "running";
}

type ShellActivityRunStatus = "preparing" | "running" | "starting" | "waiting";

function isActivityRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
): run is OrchestrationV2ThreadProjection["runs"][number] & {
  readonly status: ShellActivityRunStatus;
} {
  return isInterruptibleRunForShell(run) || run.status === "waiting";
}

/** A waiting secret or link card uses the shell's pending-input summary without runtime authority. */
export function secretRequestAsPendingInput(
  item: OrchestrationV2ThreadProjection["turnItems"][number] | null,
): OrchestrationV2PendingRuntimeRequestSummary | null {
  if ((item?.type !== "secret_request" && item?.type !== "link_request") || item.nodeId === null)
    return null;
  return {
    id: RuntimeRequestId.make(item.id),
    kind: "user_input",
    createdAt: item.startedAt ?? item.updatedAt,
    blocking: true,
    userOnly: true,
  };
}

/**
 * A secret card is answered while its agent waits in the run. A link card's
 * agent asked without waiting, so the card waits on the user after its run,
 * until the user writes in the thread again and so has moved past it.
 */
const waitsOnUser = (
  item: OrchestrationV2ThreadProjection["turnItems"][number],
  liveRunIds: ReadonlySet<RunId>,
  latestUserAuthoredMessageAt: DateTime.Utc | null,
  latestCompletedRunRequestedAt: DateTime.Utc | null,
) =>
  (item.type === "link_request" &&
    linkCardStillAsks(item, latestUserAuthoredMessageAt) &&
    linkCardStillAsks(item, latestCompletedRunRequestedAt)) ||
  (item.type === "secret_request" && item.runId !== null && liveRunIds.has(item.runId));

export const linkCardStillAsks = (
  item: OrchestrationV2ThreadProjection["turnItems"][number],
  latestUserAuthoredMessageAt: DateTime.Utc | null,
) =>
  latestUserAuthoredMessageAt === null ||
  !DateTime.isGreaterThan(latestUserAuthoredMessageAt, item.startedAt ?? item.updatedAt);

/** The goal belongs to the provider thread that currently owns the conversation. */
export function activeProviderGoalForShell(
  providerThreads: ReadonlyArray<OrchestrationV2ThreadProjection["providerThreads"][number]>,
  activeProviderThreadId: OrchestrationV2ThreadProjection["thread"]["activeProviderThreadId"],
): OrchestrationV2ThreadShell["goal"] {
  return providerThreads.find((thread) => thread.id === activeProviderThreadId)?.goal ?? null;
}

/**
 * A scheduled task run that completed and said nothing: no text, attachment, steer, output,
 * sent message or rendered page.
 */
function isQuietRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">,
): boolean {
  return (
    run.status === "completed" &&
    run.output === undefined &&
    projection.messages.some(
      (message) => message.id === run.userMessageId && message.scheduledTaskId !== undefined,
    ) &&
    !projection.messages.some(
      (message) =>
        message.runId === run.id &&
        message.id !== run.userMessageId &&
        (message.text.trim() !== "" || message.attachments.length > 0),
    ) &&
    !projection.turnItems.some(
      (item) =>
        item.runId === run.id &&
        item.type === "dynamic_tool" &&
        item.status === "completed" &&
        isToolReply(item),
    )
  );
}

/** A tool call that showed the user a message or page, which counts as the run's reply. */
export function isToolReply(item: { readonly toolName: string | null; readonly output?: unknown }) {
  return sentMessageFromToolItem(item) !== undefined || htmlRenderFromToolItem(item) !== undefined;
}
