import { makeForegroundWorkTracker } from "../orchestration-v2/foregroundWork.ts";
import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { ClientActivityLease } from "@t3tools/contracts/background";
import type { Project } from "@t3tools/contracts/project";
import {
  RelayApi,
  RelayAgentActivityPublishRateLimitedError,
  RelayAuthInvalidError,
  type RelayAgentActivityPublishProofPayload,
  type RelayAgentActivityState,
} from "@t3tools/contracts/relay";
import {
  type SubagentRequestAwareness,
  projectThreadAwarenessV2,
  subagentUserWait,
  turnItemCanChangeUserWait,
} from "@t3tools/shared/agentAwareness";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import { withRelayClientTracing } from "@t3tools/shared/relayTracing";
import { normalizeRelayIssuer, RELAY_ACTIVITY_PUBLISH_TYP } from "@t3tools/shared/relayJwt";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import {
  AGENT_ACTIVITY_PENDING_REMOVALS_SECRET,
  isAgentActivityPublishingEnabledValue,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import { EnvironmentSigningKey } from "../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
// SCIENT-FORK:START — Scient Accounts: a sign-in waiting for the user reaches their phone.
import type { AccountCodeNotice, AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
import {
  accountRequestsByThread,
  isScientBackgroundThread,
} from "@t3tools/shared/scientSignInPage";
import type { AccountsError } from "@t3tools/contracts/scient/accounts";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import { isCodeNotice } from "../scient/accounts/signInCodes.ts";
// SCIENT-FORK:END
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";

export class AgentAwarenessRelay extends Context.Service<
  AgentAwarenessRelay,
  {
    readonly publishThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
    readonly requestCatchUp: () => Effect.Effect<void>;
    /** Call once the link's credential is gone, before another link is stored. */
    readonly forgetLink: Effect.Effect<void>;
    // SCIENT-FORK:START — Scient Accounts: a link change waits for a notice acknowledgement's commit.
    /** Runs a change of the relay link in the acknowledgements' turn, then ends the old connection. */
    readonly replacingLink: <A, E, R>(change: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    // SCIENT-FORK:END
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/relay/AgentAwarenessRelay") {}

function eventThreadId(event: OrchestrationV2DomainEvent): ThreadId {
  return event.threadId;
}

function shouldPublishAgentAwarenessEvent(
  event: OrchestrationV2DomainEvent,
  foreground: boolean,
): boolean {
  if (event.type === "thread.created" && event.payload.historyOrigin === "v1_import") {
    return false;
  }
  switch (event.type) {
    case "thread.created":
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
    case "thread.metadata-updated":
    case "thread.pull-request-link-updated":
    case "thread.pull-request-synced":
    case "thread.issue-synced":
    case "thread.settled":
    case "thread.model-selection-updated":
    case "thread.provider-switched":
    case "run.created":
    case "run.updated":
    case "runtime-request.updated":
    case "subagent.updated":
    case "provider-thread.updated":
      return true;
    // Unsettling must not re-alert a dismissed result.
    case "thread.unsettled":
    case "thread.guest-share-updated":
    case "thread.snoozed":
    case "thread.unsnoozed":
    case "thread.auto-settle-set":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.pin-reordered":
    case "thread.active-reordered":
    case "thread.tags-updated":
    case "thread.tool-overrides-updated":
    case "thread.visited":
    case "thread.visit-recorded":
    case "thread.marked-unread":
    case "thread.runtime-mode-updated":
    case "thread.interaction-mode-updated":
    case "run.background-work-cancelled":
    case "run.output-submitted":
    case "run-attempt.created":
    case "run-attempt.updated":
    case "node.updated":
    case "provider-session.attached":
    case "provider-session.updated":
    case "provider-session.detached":
    case "provider-turn.updated":
      return false;
    case "turn-item.updated":
      return (
        turnItemCanChangeUserWait(event.payload) ||
        (!foreground && turnItemUpdateCanEndBackgroundWork(event.payload))
      );
    case "message.updated":
    case "plan.updated":
    case "checkpoint-scope.created":
    case "checkpoint.captured":
    case "checkpoint.rollback-requested":
    case "context-handoff.updated":
    case "context-transfer.created":
    case "context-transfer.updated":
      return false;
  }
}

export const makeAgentAwarenessPublishWorker = Effect.fnUntraced(function* <R>(
  publish: (threadId: ThreadId) => Effect.Effect<void, never, R>,
) {
  const queued = new Set<ThreadId>();
  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    Effect.sync(() => queued.delete(threadId)).pipe(Effect.andThen(publish(threadId))),
  );
  const enqueue = (threadId: ThreadId) =>
    Effect.suspend(() => {
      if (queued.has(threadId)) return Effect.void;
      // Remove queued IDs when processing starts so publication can queue one later update.
      queued.add(threadId);
      return worker.enqueue(threadId);
    }).pipe(Effect.uninterruptible);
  return { enqueue, drain: worker.drain };
});

function agentAwarenessPublishIdentity(
  state: RelayAgentActivityState | null,
  waitRequestId: string | null = null,
  latestRunId: AgentAwarenessThread["latestRunId"] = null,
): string {
  if (state === null) {
    return "null";
  }
  const { updatedAt: _updatedAt, modelTitle, ...rest } = state;
  // The relay alerts on every result or wait it receives, and picking another model is not a new one.
  const meaningfulState = isHeartbeatPhase(state.phase) ? { ...rest, modelTitle } : rest;
  // A publish pause can hide the running phase between two results, just as
  // a next request reads the same as the last one but is a new wait.
  const id = state.phase === "completed" || state.phase === "failed" ? latestRunId : waitRequestId;
  return JSON.stringify(id === null ? meaningfulState : [meaningfulState, id]);
}

const CLEARED_PUBLISH_IDENTITY = agentAwarenessPublishIdentity(null);
const UNCONFIRMED_PUBLISH_IDENTITY = "unconfirmed";

// A published tombstone stays recorded so repeats are skipped, but it is not live state.
function hasLivePublishedState(
  publishedStateByThread: ReadonlyMap<ThreadId, string>,
  threadId: ThreadId,
): boolean {
  const identity = publishedStateByThread.get(threadId);
  return identity !== undefined && identity !== CLEARED_PUBLISH_IDENTITY;
}

function resolveAgentActivityPublishingStartupState(input: {
  readonly relayConfigured: boolean;
  readonly publishEnabled: boolean;
}): "waiting-for-link" | "disabled" | "enabled" {
  if (!input.relayConfigured) {
    return "waiting-for-link";
  }
  return input.publishEnabled ? "enabled" : "disabled";
}

// The relay marks a Live Activity stale 10 minutes after each push, so a long run with no phase
// change must be re-published sooner or iOS shows "Out of date".
const RELAY_AGENT_ACTIVITY_HEARTBEAT_INTERVAL_MS = 4 * 60 * 1000;

// Waiting phases are left out: Android keys alerts by phase and time, so a fresh time would re-alert.
function isHeartbeatPhase(phase: RelayAgentActivityState["phase"] | undefined): boolean {
  return phase === "starting" || phase === "running";
}

function isWaitingPhase(phase: RelayAgentActivityState["phase"] | undefined): boolean {
  return phase === "waiting_for_approval" || phase === "waiting_for_input";
}

// The same wait reads the same apart from the project and thread titles, which a rename changes.
function waitIdentity(state: RelayAgentActivityState, waitRequestId: string | null): string {
  return agentAwarenessPublishIdentity(
    { ...state, projectTitle: "", threadTitle: "" },
    waitRequestId,
  );
}

/** How long a finished turn waits to be read before phones alert, while someone is at a computer. */
export const PHONE_ALERT_HOLD_MS = 2 * 60 * 1000;
// A result left unsent by a restart still alerts when it is at most this old.
const RESTARTED_ALERT_MAX_AGE_MS = 5 * 60 * 1000;

/** A finished turn whose alert has not gone out. */
interface HeldCompletion {
  readonly runId: AgentAwarenessThread["latestRunId"];
  readonly projectId: string | null;
  readonly state: RelayAgentActivityState;
  /** A visit from this time on has seen the result. */
  readonly resultAtMs: number;
  /** Left unsent by the process before this one, so it has waited already. */
  readonly restarted: boolean;
  /** When an earlier unread result of this thread was due, so back-to-back turns still alert. */
  readonly dueMs: number | null;
  /** Set while the alert waits to be read. */
  holdUntilMs?: number;
  /** The relay drops alerts stamped over two minutes ago, so a late one is stamped when it goes out. */
  releasedAt?: string;
}

const RELAY_AGENT_ACTIVITY_DETAIL_MAX_LENGTH = 160;
const REDACTED_RELAY_AGENT_FAILURE_DETAIL = "The agent run failed.";
const RELAY_AGENT_ACTIVITY_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
const isRelayAuthInvalidError = Schema.is(RelayAuthInvalidError);
const isRelayPublishRateLimitedError = Schema.is(RelayAgentActivityPublishRateLimitedError);
const PendingRemovalsJson = Schema.fromJsonString(Schema.Array(ThreadId));
const decodePendingRemovals = Schema.decodeUnknownOption(PendingRemovalsJson);
const encodePendingRemovals = Schema.encodeEffect(PendingRemovalsJson);
// Nothing else re-queues a thread when the network returns, so a lost terminal state is retried until it lands.
const RELAY_AGENT_ACTIVITY_STEADY_RETRY_DELAY_MS = 60_000;

function sanitizeRelayAgentActivityState(
  state: RelayAgentActivityState | null,
): RelayAgentActivityState | null {
  if (state === null) {
    return null;
  }
  const { detail: _detail, ...rest } = state;
  const detail = (state.phase === "failed" ? REDACTED_RELAY_AGENT_FAILURE_DETAIL : state.detail)
    ?.trim()
    .slice(0, RELAY_AGENT_ACTIVITY_DETAIL_MAX_LENGTH)
    .trim();
  return detail ? { ...rest, detail } : rest;
}

function relayEnvironmentClient(token: string) {
  return HttpClient.mapRequest(HttpClientRequest.setHeader("authorization", `Bearer ${token}`));
}

function deliveryStats(
  deliveries: ReadonlyArray<{
    readonly ok: boolean;
    readonly queued?: boolean | undefined;
    readonly kind: string;
    readonly apnsStatus?: number | null;
    readonly apnsReason?: string | null;
  }>,
) {
  let queued = 0;
  let successful = 0;
  let failed = 0;
  const failedReasons: string[] = [];
  const kinds = new Set<string>();

  for (const delivery of deliveries) {
    kinds.add(delivery.kind);
    if (delivery.queued) {
      queued += 1;
      continue;
    }
    if (delivery.ok) {
      successful += 1;
      continue;
    }
    failed += 1;
    failedReasons.push(`${delivery.apnsStatus ?? "transport"}:${delivery.apnsReason ?? "unknown"}`);
  }

  return {
    total: deliveries.length,
    queued,
    successful,
    failed,
    kinds: [...kinds],
    failedReasons,
  };
}

const makePublishProof = Effect.fn("makePublishProof")(function* (input: {
  readonly relayIssuer: string;
  readonly environmentId: string;
  readonly threadId: ThreadId;
  readonly state: RelayAgentActivityState | null;
  readonly jti: string;
}) {
  const now = yield* DateTime.now;
  const expiresAt = DateTime.add(now, { minutes: 5 });
  const payload = {
    iss: `t3-env:${input.environmentId}`,
    aud: normalizeRelayIssuer(input.relayIssuer),
    sub: input.environmentId,
    jti: input.jti,
    iat: Math.floor(now.epochMilliseconds / 1_000),
    exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
    environmentId: input.environmentId as RelayAgentActivityPublishProofPayload["environmentId"],
    threadId: input.threadId,
    state: input.state,
  } satisfies RelayAgentActivityPublishProofPayload;
  const signingKey = yield* EnvironmentSigningKey;
  return yield* signingKey.sign({ typ: RELAY_ACTIVITY_PUBLISH_TYP, payload });
});

function describeThreadShellForAwareness(
  thread: Option.Option<AgentAwarenessThread>,
): Record<string, unknown> {
  if (Option.isNone(thread)) {
    return { found: false };
  }
  const shell = thread.value;
  return {
    found: true,
    status: shell.status,
    activityRunStatus: shell.activityRunStatus ?? null,
    activeRunId: shell.activeRunId ?? null,
    latestRunId: shell.latestRunId ?? null,
    pendingRuntimeRequestKind: shell.pendingRuntimeRequest?.kind ?? null,
    hasActionableProposedPlan: shell.hasActionableProposedPlan,
  };
}

// SCIENT-FORK:START — the link one publish attempt used and whether a relink has replaced it.
interface PublishAttempt {
  credential: string | undefined;
  stale: () => boolean;
}
// SCIENT-FORK:END

interface WaitingChild {
  readonly topLevelThreadId: ThreadId;
  alert?: { readonly requestId: string; readonly updatedAt: string };
}

interface SubagentWait extends SubagentRequestAwareness {
  readonly child: WaitingChild;
}

const waitingUser = (thread: AgentAwarenessThread | null) =>
  thread !== null && thread.archivedAt === null ? subagentUserWait(thread) : null;

const hasSideChatResult = (environmentId: EnvironmentId, thread: AgentAwarenessThread) =>
  thread.lineage.sideChat === true &&
  thread.archivedAt === null &&
  projectThreadAwarenessV2({ environmentId, project: { title: "" }, thread }) !== null;

function resolveAgentAwarenessRelayPublishSnapshot(input: {
  readonly environmentId: EnvironmentId;
  readonly thread: Option.Option<AgentAwarenessThread>;
  readonly project: Option.Option<Project>;
  readonly pendingSubagentRequest: SubagentWait | null;
}): {
  readonly projectId: string | null;
  readonly state: RelayAgentActivityState | null;
  /** The child request behind the state's wait, when the parent isn't waiting itself. */
  readonly subagentWait: SubagentWait | null;
  /** The request the state waits on, the thread's own or its child's. */
  readonly waitRequestId: string | null;
  readonly reason: "snapshot" | "thread-not-found" | "project-not-found";
} {
  if (Option.isNone(input.thread)) {
    return {
      projectId: null,
      state: null,
      subagentWait: null,
      waitRequestId: null,
      reason: "thread-not-found",
    };
  }
  if (Option.isNone(input.project)) {
    return {
      projectId: input.thread.value.projectId,
      state: null,
      subagentWait: null,
      waitRequestId: null,
      reason: "project-not-found",
    };
  }
  const awarenessInput = {
    environmentId: input.environmentId,
    project: input.project.value,
    thread: input.thread.value,
  };
  const state = projectThreadAwarenessV2({
    ...awarenessInput,
    pendingSubagentRequest: input.pendingSubagentRequest,
  });
  const childDrivesWait =
    input.pendingSubagentRequest !== null &&
    state?.phase !== projectThreadAwarenessV2(awarenessInput)?.phase;
  const ownRequest = input.thread.value.pendingRuntimeRequest;
  const subagentWait = childDrivesWait ? input.pendingSubagentRequest : null;
  return {
    projectId: input.thread.value.projectId,
    state: snoozedCompletion(input.thread.value, state)
      ? null
      : sanitizeRelayAgentActivityState(state),
    subagentWait,
    waitRequestId:
      subagentWait?.requestId ??
      (ownRequest !== null && ownRequest.kind !== "auth_refresh" ? ownRequest.id : null),
    reason: "snapshot",
  };
}

// SCIENT-FORK:START — Scient Accounts: a sign-in waiting for the user reaches their phone.
function withAccountRequest<S extends { readonly state: RelayAgentActivityState | null }>(
  snapshot: S,
  request: string | undefined,
  /** Scient's own background thread, which has no shell: its waiting sign-in still reaches the phone. */
  background?: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly updatedAt: string;
  },
): S {
  if (request !== undefined && snapshot.state === null && background !== undefined)
    return {
      ...snapshot,
      state: {
        environmentId: background.environmentId,
        threadId: background.threadId,
        projectTitle: "Scient",
        threadTitle: "Accounts",
        phase: "waiting_for_approval",
        headline: "An account needs you",
        detail: request,
        modelTitle: "Scient",
        updatedAt: background.updatedAt,
        deepLink: `/threads/${encodeURIComponent(background.environmentId)}/${encodeURIComponent(background.threadId)}`,
      },
    };
  if (request === undefined || snapshot.state === null) return snapshot;
  return {
    ...snapshot,
    state: {
      ...snapshot.state,
      phase: "waiting_for_approval",
      headline: "An account needs you",
      detail: request,
    },
  };
}
/**
 * A phone notice is two rows. The notice itself never changes while it stands, so a push the relay
 * queued for it stays the one to deliver; "Signed in" or "Not signed in" is a second row. Both go
 * once the notice's time is up (`NOTICE_ROW_MS`).
 */
const noticeThread = (noticeId: string) => ThreadId.make(`scient-accounts-notice-${noticeId}`);
const settledThread = (noticeId: string) =>
  ThreadId.make(`scient-accounts-notice-${noticeId}-done`);
/** Link reads and acknowledgements share the link turn; a link change takes all of it. */
const LINK_TURN_PERMITS = 1024;
/** A link change waits this long, at most, for the acknowledgements under way. */
const LINK_CHANGE_WAIT_MS = 15_000;
/** Each acknowledgement try is bounded; a busy Accounts is tried again after these waits. */
const ACK_TRY_MS = 10_000;
const ACK_RETRY_MS = [1_000, 5_000, 30_000, 120_000, 600_000];
/** How long a notice and its outcome stand on the phone; a code is long expired by then. */
const NOTICE_ROW_MS = 30 * 60 * 1000;

interface NoticeRow {
  readonly notice: AccountCodeNotice;
  readonly role: "notice" | "settled";
}

/** The row as the phone shows it now, or null once its time is up or before there is anything. */
function noticeState(
  environmentId: EnvironmentId,
  { notice, role }: NoticeRow,
  nowMs: number,
): RelayAgentActivityState | null {
  if (nowMs - Date.parse(notice.at) >= NOTICE_ROW_MS) return null;
  const threadId =
    role === "notice" ? noticeThread(notice.noticeId) : settledThread(notice.noticeId);
  const deepLink = `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  const common = {
    environmentId,
    threadId,
    projectTitle: "Accounts",
    modelTitle: "Scient",
    deepLink,
  };
  if (role === "notice")
    return {
      ...common,
      threadTitle: notice.text,
      phase: "waiting_for_approval",
      headline: notice.text,
      updatedAt: notice.at,
    };
  if (notice.settled === undefined || notice.settledAt === undefined) return null;
  const outcome = notice.settled === "signed-in" ? "Signed in" : "Not signed in";
  return {
    ...common,
    threadTitle: `${notice.text} · ${outcome}`,
    phase: "completed",
    headline: outcome,
    // Shown, not pushed: a silent row adds no second alert to the notice's, dated as it settled.
    updatedAt: notice.settledAt,
    silent: true,
  };
}
// SCIENT-FORK:END
// Checked at completion time, so a completion processed after the wake stays silent too.
function snoozedCompletion(
  thread: AgentAwarenessThread,
  state: { readonly phase: string } | null,
): boolean {
  if (state?.phase !== "completed" || thread.latestRunCompletedAt == null) return false;
  const completedAt = DateTime.toEpochMillis(thread.latestRunCompletedAt);
  if (thread.snoozedAt != null && completedAt < DateTime.toEpochMillis(thread.snoozedAt)) {
    return false;
  }
  return isSnoozed(thread, completedAt);
}

function terminalWorkSinceStart(thread: AgentAwarenessThread, startedAt: number): boolean {
  return (
    thread.latestRunCompletedAt != null &&
    DateTime.toEpochMillis(thread.latestRunCompletedAt) > startedAt
  );
}

/** The run has ended, but its result is still to come from background work. */
function backgroundOwesResult(thread: AgentAwarenessThread): boolean {
  return (
    (thread.activityRunStatus ?? thread.status) === "completed" &&
    (backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []) ||
      monitorHoldsWakeCompletion(thread))
  );
}

function resultReadSince(thread: AgentAwarenessThread, resultAtMs: number): boolean {
  return thread.lastVisitedAt != null && DateTime.toEpochMillis(thread.lastVisitedAt) >= resultAtMs;
}

export function resolveAgentAwarenessRelayActiveThreadIds(input: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: number;
  readonly projects: ReadonlyArray<Pick<Project, "id" | "title">>;
  readonly threads: ReadonlyArray<AgentAwarenessThread>;
}): ReadonlyArray<ThreadId> {
  const projectById = new Map(input.projects.map((project) => [project.id, project]));
  return input.threads
    .filter((thread) => {
      // Publishing a waiting subagent republishes its top-level thread.
      if (subagentUserWait(thread) !== null) return true;
      const project = thread.projectId === null ? undefined : projectById.get(thread.projectId);
      if (!project) {
        return false;
      }
      const state = projectThreadAwarenessV2({
        environmentId: input.environmentId,
        project,
        thread,
      });
      return (
        state !== null &&
        (state.phase !== "completed" && state.phase !== "failed"
          ? true
          : terminalWorkSinceStart(thread, input.startedAt))
      );
    })
    .map((thread) => thread.id);
}

export interface AgentAwarenessSource {
  readonly threads: Pick<
    ThreadManagement.ThreadManagementService["Service"],
    "getAgentAwarenessSnapshot" | "streamReactorEvents"
  >;
  readonly projects: Pick<ProjectService.ProjectService["Service"], "getById" | "snapshot">;
  readonly clientLeases: Effect.Effect<ReadonlyArray<ClientActivityLease>>;
  readonly holdPhoneAlerts: Effect.Effect<boolean>;
}

/** @public */
export const makeWithSource = Effect.fn("AgentAwarenessRelay.makeWithSource")(function* ({
  threads,
  projects,
  clientLeases,
  holdPhoneAlerts,
}: AgentAwarenessSource) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const random = yield* SecureRandom.SecureRandom;
  const signingKey = yield* EnvironmentSigningKey;
  const scope = yield* Effect.scope;
  // SCIENT-FORK:START — Scient Accounts: a sign-in waiting for the user reaches their phone.
  const accounts = yield* Effect.serviceOption(AccountsService);
  let accountRequests: ReadonlyMap<string, string> = new Map();
  let codeNotices: ReadonlyMap<string, NoticeRow> = new Map();
  /** Notices whose retirement is already scheduled. */
  const retiring = new Set<string>();
  // SCIENT-FORK:END
  const startedAt = (yield* DateTime.now).epochMilliseconds;
  const catchUpRequests = yield* Queue.dropping<void>(1);
  const catchUpIdle = yield* Latch.make(true);
  const publishedStateByThreadRef = yield* Ref.make(new Map<ThreadId, string>());
  // Threads last published as starting or running, the only ones the heartbeat renews. True once
  // the sweep owes one a re-publish, and until that publish succeeds, so a failed one is retried.
  const heartbeatDueByWorkingThread = new Map<ThreadId, boolean>();
  // A project rename emits no thread event, so the sweep re-reads waiting threads. The thread's time
  // can move without a new wait, so each open wait keeps the time it was first sent with, even if
  // the answer was lost, and Android does not re-alert.
  const publishedWaitsByThread = new Map<ThreadId, Map<string, string>>();
  // Android keys alerts by phase and time. Keep each child's first alert time
  // even when a sibling's newer request temporarily takes over the parent row.
  const subagentRequests = new Map<ThreadId, WaitingChild>();
  // Removals and terminal updates the relay has not confirmed. Persisted because a restart loses
  // the hold and retry timers, and nothing else re-sends them; the relay would show a live row
  // as running until its TTL.
  const pendingRemovals = new Set<ThreadId>(
    yield* secrets.get(AGENT_ACTIVITY_PENDING_REMOVALS_SECRET).pipe(
      Effect.map((bytes) =>
        Option.isSome(bytes)
          ? Option.getOrElse(decodePendingRemovals(new TextDecoder().decode(bytes.value)), () => [])
          : [],
      ),
      Effect.orElseSucceed((): ReadonlyArray<ThreadId> => []),
    ),
  );
  const savePendingRemovals = Effect.suspend(() =>
    encodePendingRemovals([...pendingRemovals]),
  ).pipe(
    Effect.flatMap((json) =>
      secrets.set(AGENT_ACTIVITY_PENDING_REMOVALS_SECRET, new TextEncoder().encode(json)),
    ),
    Effect.catch((error) =>
      Effect.logWarning("failed to save pending agent activity removals", { error }),
    ),
  );
  const setPendingRemoval = (threadId: ThreadId, pending: boolean) =>
    Effect.suspend(() => {
      if (pendingRemovals.has(threadId) === pending) return Effect.void;
      if (pending) pendingRemovals.add(threadId);
      else pendingRemovals.delete(threadId);
      return savePendingRemovals;
    });

  const readSecretString = (name: string) =>
    secrets
      .get(name)
      .pipe(
        Effect.map((bytes) =>
          Option.isSome(bytes) ? new TextDecoder().decode(bytes.value) : null,
        ),
      );

  const readRelayConfig = Effect.gen(function* () {
    const [url, issuer, environmentCredential] = yield* Effect.all(
      [
        readSecretString(RELAY_URL_SECRET),
        readSecretString(RELAY_ISSUER_SECRET),
        readSecretString(RELAY_ENVIRONMENT_CREDENTIAL_SECRET),
      ],
      { concurrency: "unbounded" },
    );
    return url && environmentCredential
      ? { url, issuer: issuer ?? url, environmentCredential }
      : null;
  });

  const readPublishAgentActivityEnabled = readSecretString(PUBLISH_AGENT_ACTIVITY_SECRET).pipe(
    Effect.map(isAgentActivityPublishingEnabledValue),
  );

  const makeRelayClient = (relayConfig: {
    readonly url: string;
    readonly environmentCredential: string;
  }) =>
    HttpApiClient.make(RelayApi, {
      baseUrl: relayConfig.url,
      transformClient: relayEnvironmentClient(relayConfig.environmentCredential),
    });

  let cachedRelayClient: Effect.Success<ReturnType<typeof makeRelayClient>> | undefined;
  // SCIENT-FORK:START — Scient Accounts: a publish begun on an older connection doesn't stand for the new one.
  /**
   * Bumped on every reset. A publish that finishes on an older connection caches no client,
   * records nothing as published and acknowledges no notice: it goes again on the new one.
   */
  let connection = 0;
  /**
   * Runs a notice acknowledgement in the link turn, a bounded try at a time, retried while Accounts
   * is busy; it stops once its link is replaced (and the row goes again on the new one).
   */
  const acknowledgeTries = Effect.fn("AgentAwarenessRelay.acknowledgeNotice")(function* (
    ack: () => Effect.Effect<void, AccountsError>,
    stale: () => boolean,
    threadId: ThreadId,
  ) {
    // Until it lands or its link is replaced, whatever the publish dedup holds.
    for (let attempt = 0; ; attempt++) {
      if (stale()) return yield* publishAgain(threadId);
      const done = yield* linkShare(Effect.suspend(ack)).pipe(
        Effect.timeoutOption(ACK_TRY_MS),
        Effect.result,
      );
      if (Result.isSuccess(done) && Option.isSome(done.success))
        return stale() ? yield* publishAgain(threadId) : undefined;
      yield* Effect.logWarning("Accounts didn't keep the notice acknowledgement; it is retried", {
        threadId,
        reason: Result.isFailure(done) ? done.failure.message : "Accounts was busy",
      });
      yield* Effect.sleep(ACK_RETRY_MS[Math.min(attempt, ACK_RETRY_MS.length - 1)]!);
    }
  });
  const acknowledge = (
    ack: () => Effect.Effect<void, AccountsError>,
    stale: () => boolean,
    threadId: ThreadId,
  ) => acknowledgeTries(ack, stale, threadId).pipe(Effect.forkIn(scope), Effect.asVoid);
  /** Queues a thread's publish again, on its own queue; set once the queues exist. */
  let publishAgain: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;
  /**
   * Shared by link reads and notice acknowledgements (one permit each, side by side), whole for a
   * link change: no acknowledgement commits, and no link is read, while the link changes.
   */
  const linkTurn = yield* Semaphore.make(LINK_TURN_PERMITS);
  /** Taken by a link change for its whole wait: a reader arriving meanwhile goes after it. */
  const linkGate = yield* Semaphore.make(1);
  const linkShare = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    linkGate
      .withPermits(1)(Effect.void)
      .pipe(Effect.andThen(linkTurn.withPermits(1)(effect)));
  /**
   * A link change waits for the acknowledgements under way, a bounded time: one stuck in
   * Accounts' write can't hold the link. Its generation ends with the change either way.
   */
  const linkChange = <A, E, R>(change: Effect.Effect<A, E, R>) =>
    linkGate.withPermits(1)(
      Effect.gen(function* () {
        const turn = yield* linkTurn
          .take(LINK_TURN_PERMITS)
          .pipe(Effect.timeoutOption(LINK_CHANGE_WAIT_MS));
        if (Option.isNone(turn))
          yield* Effect.logWarning(
            "A notice acknowledgement held the relay link too long; the link changes anyway",
          );
        return yield* change.pipe(
          Effect.ensuring(Option.isSome(turn) ? linkTurn.release(LINK_TURN_PERMITS) : Effect.void),
        );
      }),
    );
  // SCIENT-FORK:END
  let publishedRelayConfig: NonNullable<Effect.Success<typeof readRelayConfig>> | undefined;

  // Confirm through the same worker so tombstones cannot race live updates; recovery clears the deadline.
  const publishConfirmDeadlines = new Map<ThreadId, number>();
  // Completions waiting to be confirmed or read, so a thread that settles meanwhile still alerts.
  const heldCompletions = new Map<ThreadId, HeldCompletion>();
  // Runs read before they alerted. Later updates to the thread must not alert for them. Kept across
  // links, like the read itself.
  const readRuns = new Map<ThreadId, AgentAwarenessThread["latestRunId"]>();
  // Runs seen ended with background work still going. Their result lands when that work ends.
  const backgroundRuns = new Map<ThreadId, AgentAwarenessThread["latestRunId"]>();
  let lastUserMessage: { readonly atMs: number; readonly fromPhone: boolean } | null = null;
  const atComputer = Effect.map(clientLeases, (leases) =>
    BackgroundPolicy.isComputerInUse(
      leases,
      lastUserMessage?.fromPhone === true ? lastUserMessage.atMs : null,
    ),
  );
  let schedulePublishConfirm: (threadId: ThreadId, delayMs?: number) => Effect.Effect<void> = () =>
    Effect.void;
  // Bumped when the link is forgotten, so nothing armed or in flight under it reaches the next.
  let linkGeneration = 0;
  const publishRetries = new Map<
    ThreadId,
    { readonly attempts: number; timer: Fiber.Fiber<void> | undefined }
  >();
  const cancelPublishRetry = Effect.fnUntraced(function* (threadId: ThreadId) {
    const retry = publishRetries.get(threadId);
    publishRetries.delete(threadId);
    if (retry?.timer !== undefined) yield* Fiber.interrupt(retry.timer);
  });
  const cancelPublishRetries = Effect.suspend(() =>
    Effect.forEach([...publishRetries.keys()], cancelPublishRetry, { discard: true }),
  );
  let schedulePublishRetry: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;
  // A not_authorized rejection is permanent for this credential; relinking stores a new one.
  let rejectedEnvironmentCredential: string | undefined;
  let enqueueTopLevelPublish: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;
  // The relay limits publishes per environment, so a 429 pauses every thread. Threads that change
  // during the pause publish their latest state once when it ends.
  let publishPausedUntilMs = 0;
  const pausedThreads = new Set<ThreadId>();
  const pausePublishing = Effect.fnUntraced(function* (
    threadId: ThreadId,
    retryAfterSeconds: number,
  ) {
    pausedThreads.add(threadId);
    yield* cancelPublishRetry(threadId);
    const now = yield* Clock.currentTimeMillis;
    if (now < publishPausedUntilMs) return;
    publishPausedUntilMs = now + retryAfterSeconds * 1_000;
    yield* Effect.logWarning("Scient Connect is rate limiting agent activity; pausing publishes", {
      retryAfterSeconds,
    });
    yield* Effect.sleep(retryAfterSeconds * 1_000).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          const threads = [...pausedThreads];
          pausedThreads.clear();
          return Effect.forEach(threads, (id) => enqueueTopLevelPublish(id), { discard: true });
        }),
      ),
      Effect.forkIn(scope),
    );
  });
  const resetPublishedConnection = Effect.gen(function* () {
    // SCIENT-FORK:START — Scient Accounts: a publish begun on an older connection doesn't stand for the new one.
    connection += 1;
    // SCIENT-FORK:END
    publishedRelayConfig = undefined;
    cachedRelayClient = undefined;
    publishConfirmDeadlines.clear();
    heldCompletions.clear();
    heartbeatDueByWorkingThread.clear();
    publishedWaitsByThread.clear();
    yield* Ref.set(publishedStateByThreadRef, new Map());
  });

  // Everything published or owed belongs to the link, so the next link must not replay it. This
  // never waits on a publish: unlink has to answer within the CLI's deadline. The rate limit is
  // the environment's, so its deadline stays.
  const forgetLink = Effect.suspend(() => {
    linkGeneration += 1;
    pendingRemovals.clear();
    pausedThreads.clear();
    return Effect.all(
      [
        cancelPublishRetries,
        resetPublishedConnection,
        secrets
          .remove(AGENT_ACTIVITY_PENDING_REMOVALS_SECRET)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("failed to clear pending agent activity removals", { error }),
            ),
          ),
      ],
      { discard: true },
    );
  }).pipe(Effect.uninterruptible, Effect.withSpan("AgentAwarenessRelay.forgetLink"));

  const publishThreadUnsafe = Effect.fn("publishThreadUnsafe")(function* (
    threadId: ThreadId,
    // SCIENT-FORK: the link this attempt used, so a late rejection is charged to it alone.
    attempt: PublishAttempt,
  ) {
    const publishAgentActivity = yield* readPublishAgentActivityEnabled;
    if (!publishAgentActivity) {
      yield* cancelPublishRetries;
      yield* resetPublishedConnection;
      yield* Effect.logDebug("agent activity publish skipped; publication disabled", {
        threadId,
      });
      return;
    }
    // SCIENT-FORK:START — Scient Accounts: the link and its generation are read together, in the
    // acknowledgement turn, so a relink can't pair the old link with the new generation.
    const captured = yield* linkShare(
      Effect.gen(function* () {
        // SCIENT-FORK:END
        const relayConfig = yield* readRelayConfig;
        if (!relayConfig) {
          yield* cancelPublishRetries;
          yield* resetPublishedConnection;
          return undefined;
        }
        if (relayConfig.environmentCredential === rejectedEnvironmentCredential) {
          yield* cancelPublishRetries;
          return "rejected" as const;
        }
        if (
          publishedRelayConfig?.url !== relayConfig.url ||
          publishedRelayConfig.issuer !== relayConfig.issuer ||
          publishedRelayConfig.environmentCredential !== relayConfig.environmentCredential
        ) {
          yield* resetPublishedConnection;
          publishedRelayConfig = relayConfig;
        }
        // SCIENT-FORK:START — Scient Accounts: the link and its generation, read together.
        return { relayConfig, generation: connection };
      }),
    );
    if (captured === undefined) {
      yield* Effect.logDebug("agent activity publish skipped; relay link credentials unavailable", {
        threadId,
      });
      return;
    }
    if (captured === "rejected") {
      yield* Effect.logDebug("agent activity publish skipped; relay rejected this link", {
        threadId,
      });
      return;
    }
    const { relayConfig, generation } = captured;
    const stale = () => connection !== generation;
    attempt.credential = relayConfig.environmentCredential;
    attempt.stale = stale;
    // SCIENT-FORK:END
    const environmentId = yield* serverEnvironment.getEnvironmentId;

    const publishState = Effect.fn("relay.agent_activity.publish")(function* (input: {
      readonly projectId: string | null;
      readonly state: RelayAgentActivityState | null;
      readonly reason: string;
    }) {
      // SCIENT-FORK:START — Scient Accounts: only the current connection keeps its client.
      const relayClient =
        cachedRelayClient !== undefined && !stale()
          ? cachedRelayClient
          : yield* makeRelayClient(relayConfig);
      if (!stale()) cachedRelayClient = relayClient;
      // SCIENT-FORK:END
      const proof = yield* makePublishProof({
        relayIssuer: relayConfig.issuer,
        environmentId,
        threadId,
        state: input.state,
        jti: yield* random.uuidV4(),
      }).pipe(Effect.provideService(EnvironmentSigningKey, signingKey));

      yield* Effect.logInfo("publishing agent activity for thread", {
        environmentId,
        threadId,
        projectId: input.projectId,
        statePhase: input.state?.phase ?? null,
        hasState: input.state !== null,
        reason: input.reason,
      });

      const response = yield* relayClient.server
        .publishAgentActivity({
          params: {
            environmentId,
            threadId,
          },
          payload: {
            state: input.state,
            proof,
          },
        })
        .pipe(
          Effect.timeout("10 seconds"),
          Effect.tapErrorTag("TimeoutError", () => {
            // The relay may have stored this update, so going back to work or ending has to be
            // published again.
            if (
              heartbeatDue ||
              (hasLivePublishedState(publishedStateByThread, threadId) &&
                !heartbeatDueByWorkingThread.has(threadId))
            ) {
              return Effect.void;
            }
            return Ref.update(publishedStateByThreadRef, (publishedStates) =>
              new Map(publishedStates).set(threadId, UNCONFIRMED_PUBLISH_IDENTITY),
            );
          }),
        );

      yield* Effect.logInfo("agent activity publish completed", {
        environmentId,
        threadId,
        ok: response.ok,
        deliveries: deliveryStats(response.deliveries),
      });
    });

    // Read only this thread; full shell reads would make each activity event scale with all threads.
    const threadShell = yield* readAwarenessThread(threadId);
    yield* trackSubagentRequest(threadId, threadShell);
    if (threadShell !== null && backgroundOwesResult(threadShell)) {
      backgroundRuns.set(threadId, threadShell.latestRunId);
    }
    const publishedStateByThread = yield* Ref.get(publishedStateByThreadRef);
    const relayMayHoldRow =
      hasLivePublishedState(publishedStateByThread, threadId) || pendingRemovals.has(threadId);
    if (
      threadShell !== null &&
      !isListedThreadLineage(threadShell.lineage) &&
      !relayMayHoldRow &&
      (!heldCompletions.has(threadId) || threadShell.activeRunId !== null) &&
      !hasSideChatResult(environmentId, threadShell)
    ) {
      // Subagents and unfinished side chats have no relay rows to clear; per-event tombstones would needlessly redeliver user aggregates.
      // A side chat that resumes during the hold drops the result the relay never saw.
      publishConfirmDeadlines.delete(threadId);
      heldCompletions.delete(threadId);
      return;
    }
    const thread =
      threadShell === null || threadShell.archivedAt !== null
        ? Option.none<AgentAwarenessThread>()
        : Option.some(threadShell);
    const project = Option.isSome(thread)
      ? yield* projects.getById(thread.value.projectId)
      : Option.none<Project>();
    // SCIENT-FORK:START — Scient Accounts: a code notice is its own row, from Accounts alone.
    const notice = codeNotices.get(threadId);
    const nowMs = (yield* DateTime.now).epochMilliseconds;
    // SCIENT-FORK:END
    let snapshot =
      notice !== undefined
        ? {
            projectId: null,
            state: noticeState(environmentId, notice, nowMs),
            subagentWait: null,
            waitRequestId: null,
            reason: "snapshot" as const,
          }
        : withAccountRequest(
            resolveAgentAwarenessRelayPublishSnapshot({
              environmentId,
              thread,
              project,
              pendingSubagentRequest: yield* currentSubagentRequestFor(threadId),
            }),
            accountRequests.get(threadId),
            // SCIENT-FORK:START — Scient Accounts: a background sign-in's notice reaches the phone too.
            Option.isNone(thread) && isScientBackgroundThread(threadId)
              ? {
                  environmentId,
                  threadId,
                  updatedAt: DateTime.formatIso(yield* DateTime.now),
                }
              : undefined,
            // SCIENT-FORK:END
          );
    const latestRunId = threadShell?.latestRunId ?? null;
    if (readRuns.has(threadId)) {
      if (readRuns.get(threadId) !== latestRunId) readRuns.delete(threadId);
      else if (snapshot.state?.phase === "completed") snapshot = { ...snapshot, state: null };
    }
    const publishIdentity = agentAwarenessPublishIdentity(
      snapshot.state,
      snapshot.waitRequestId,
      threadShell?.latestRunId,
    );
    if (
      (snapshot.state?.phase === "completed" || snapshot.state?.phase === "failed") &&
      // SCIENT-FORK:START — Scient Accounts: a notice's outcome row is new, never a replay.
      notice === undefined &&
      // SCIENT-FORK:END
      !relayMayHoldRow
    ) {
      if (Option.isNone(thread) || !terminalWorkSinceStart(thread.value, startedAt)) {
        publishedWaitsByThread.delete(threadId);
        return;
      }
    }
    const heartbeatDue =
      heartbeatDueByWorkingThread.get(threadId) === true &&
      isHeartbeatPhase(snapshot.state?.phase) &&
      publishedStateByThread.get(threadId) === publishIdentity;
    const endConfirmation = () => {
      publishConfirmDeadlines.delete(threadId);
      // The next run can end without a word, so a result nobody has read outlives its start.
      const held = heldCompletions.get(threadId);
      const nextRunWorks = held?.runId !== latestRunId && isHeartbeatPhase(snapshot.state?.phase);
      if (held?.holdUntilMs === undefined || !nextRunWorks) heldCompletions.delete(threadId);
    };
    if (
      publishedStateByThread.get(threadId) === publishIdentity &&
      !heartbeatDue &&
      // After an earlier clear, a held completion still has to alert and a result the relay may
      // hold still has to clear.
      !(snapshot.state === null && (heldCompletions.has(threadId) || pendingRemovals.has(threadId)))
    ) {
      // Clear moot deadlines so later transient nulls cannot skip their deferral window.
      endConfirmation();
      if (!isWaitingPhase(snapshot.state?.phase)) publishedWaitsByThread.delete(threadId);
      yield* setPendingRemoval(threadId, false);
      yield* Effect.logDebug("agent activity publish skipped; projected state unchanged", {
        environmentId,
        threadId,
        reason: snapshot.reason,
      });
      return;
    }

    // Confirm tombstones over live state to avoid removing active cards.
    // Confirm completion: a run can end moments before its continuation starts, and the relay
    // alerts on every move into completed.
    const isTerminalOrRemoved =
      snapshot.state === null ||
      snapshot.state.phase === "completed" ||
      snapshot.state.phase === "failed";
    // A running side chat publishes nothing, so its old result clears at once: the relay alerts
    // only on a move into a result, and a quick next run would otherwise stay silent.
    const sideChatResumed =
      Option.isSome(thread) &&
      thread.value.lineage.sideChat === true &&
      thread.value.activeRunId !== null;
    const requiresConfirmation =
      snapshot.state === null ? !sideChatResumed : snapshot.state.phase === "completed";
    if (isTerminalOrRemoved && relayMayHoldRow) yield* setPendingRemoval(threadId, true);
    if (requiresConfirmation) {
      const nowMs = (yield* DateTime.now).epochMilliseconds;
      let held = heldCompletions.get(threadId);
      if (
        snapshot.state?.phase === "completed" &&
        Option.isSome(thread) &&
        held?.runId !== latestRunId
      ) {
        held = holdCompletion(thread.value, snapshot.projectId, snapshot.state, held, nowMs);
        heldCompletions.set(threadId, held);
      }
      // What to alert, which the thread can hide: its next run said nothing, or it was settled. A
      // quiet run usually settles the thread too, so it is checked first.
      // Other queued or silent runs also project to null, and those replace the result.
      const hidden =
        snapshot.state !== null || held === undefined || Option.isNone(thread)
          ? null
          : held.holdUntilMs !== undefined &&
              held.runId !== latestRunId &&
              thread.value.latestRunQuiet === true
            ? held.state
            : thread.value.settledOverride === "settled"
              ? resolveAgentAwarenessRelayPublishSnapshot({
                  environmentId,
                  thread: Option.some({ ...thread.value, settledOverride: null }),
                  project,
                  pendingSubagentRequest: null,
                }).state
              : null;
      const completion =
        snapshot.state?.phase === "completed"
          ? snapshot.state
          : hidden?.phase === "completed"
            ? hidden
            : null;

      if (completion === null || held?.holdUntilMs === undefined) {
        const deadline = publishConfirmDeadlines.get(threadId);
        if (deadline === undefined) {
          publishConfirmDeadlines.set(threadId, nowMs + 5_000);
          yield* Effect.logInfo("agent activity publish deferred pending confirmation", {
            environmentId,
            threadId,
            reason: snapshot.reason,
            statePhase: snapshot.state?.phase ?? null,
            shell: describeThreadShellForAwareness(thread),
          });
          yield* schedulePublishConfirm(threadId);
          return;
        }
        if (nowMs < deadline) {
          return;
        }
        yield* Effect.logInfo("agent activity deferred publish confirmed", {
          environmentId,
          threadId,
          reason: snapshot.reason,
          statePhase: snapshot.state?.phase ?? null,
          shell: describeThreadShellForAwareness(thread),
        });
      }

      if (completion !== null && held !== undefined && Option.isSome(thread)) {
        const wait = yield* phoneAlertWait(thread.value, held, nowMs);
        if (wait === "read") {
          // Clear the card through a fresh pass, which sees the run as read.
          readRuns.set(threadId, latestRunId);
          heldCompletions.delete(threadId);
          publishConfirmDeadlines.set(threadId, nowMs);
          yield* setPendingRemoval(threadId, true);
          yield* enqueueTopLevelPublish(threadId);
          return;
        }
        if (wait === "hold") {
          publishConfirmDeadlines.delete(threadId);
          // A restart loses the hold, and the removal list then sends the result.
          yield* setPendingRemoval(threadId, true);
          return;
        }
        const alert =
          held.releasedAt === undefined
            ? completion
            : { ...completion, updatedAt: held.releasedAt };
        if (snapshot.state === null) {
          // Alert the hidden completion, then clear the card on a new window.
          yield* setPendingRemoval(threadId, true);
          yield* publishState({
            projectId: held.projectId,
            state: alert,
            reason: snapshot.reason,
          }).pipe(withRelayClientTracing);
          // SCIENT-FORK: an older connection must publish again after reconnect.
          if (stale()) return yield* publishAgain(threadId);
          heldCompletions.delete(threadId);
          heartbeatDueByWorkingThread.delete(threadId);
          publishedWaitsByThread.delete(threadId);
          publishConfirmDeadlines.set(threadId, nowMs + 5_000);
          yield* Ref.update(publishedStateByThreadRef, (publishedStates) =>
            new Map(publishedStates).set(
              threadId,
              agentAwarenessPublishIdentity(alert, null, held.runId),
            ),
          );
          yield* schedulePublishConfirm(threadId);
          return;
        }
        snapshot = { ...snapshot, state: alert };
      }
    } else {
      endConfirmation();
    }

    if (snapshot.reason === "thread-not-found") {
      yield* Effect.logDebug("publishing agent activity tombstone; thread not found", {
        environmentId,
        threadId,
      });
    } else if (snapshot.reason === "project-not-found") {
      yield* Effect.logDebug("publishing agent activity tombstone; project not found", {
        environmentId,
        threadId,
        projectId: snapshot.projectId,
      });
    }

    const childWait = snapshot.subagentWait;
    const childAlert = childWait?.child.alert;
    const waitKey =
      snapshot.state !== null && isWaitingPhase(snapshot.state.phase)
        ? waitIdentity(snapshot.state, snapshot.waitRequestId)
        : null;
    const waits = publishedWaitsByThread.get(threadId) ?? new Map<string, string>();
    const waitTime = waitKey === null ? undefined : waits.get(waitKey);
    const projectedState =
      snapshot.state !== null &&
      childAlert !== undefined &&
      childAlert.requestId === childWait?.requestId
        ? { ...snapshot.state, updatedAt: childAlert.updatedAt }
        : snapshot.state !== null && waitTime !== undefined
          ? { ...snapshot.state, updatedAt: waitTime }
          : snapshot.state;
    // A fresh time makes the relay push again, which renews the activity's stale date.
    const state =
      heartbeatDue && projectedState !== null
        ? { ...projectedState, updatedAt: DateTime.formatIso(yield* DateTime.now) }
        : projectedState;
    if (state !== null && waitKey !== null) {
      publishedWaitsByThread.set(threadId, waits.set(waitKey, state.updatedAt));
    } else {
      publishedWaitsByThread.delete(threadId);
    }
    // The relay may keep a result even if its answer is lost, so the next run still clears it.
    if (isTerminalOrRemoved && state !== null) yield* setPendingRemoval(threadId, true);
    yield* publishState({
      projectId: snapshot.projectId,
      state,
      reason: snapshot.reason,
    }).pipe(withRelayClientTracing);
    // SCIENT-FORK:START — Scient Accounts: the notice reached the relay, which takes it to the phone;
    // once its time is up and it is off the phone, Accounts lets it go. Reached an older
    // connection only, it goes again on the new one, with nothing recorded or acknowledged.
    if (stale()) return yield* publishAgain(threadId);
    // Acknowledged off the queue, so a busy Accounts holds no publish: each try is bounded and
    // retried, and none outlives the link it is for.
    if (notice !== undefined && Option.isSome(accounts)) {
      const account = accounts.value;
      const ack =
        notice.role === "notice" && state?.phase === "waiting_for_approval"
          ? () => account.codeNoticeDelivered(notice.notice.noticeId, () => !stale())
          : state === null && nowMs - Date.parse(notice.notice.at) >= NOTICE_ROW_MS
            ? () => account.codeNoticeCleared(notice.notice.noticeId, notice.role, () => !stale())
            : undefined;
      if (ack !== undefined) yield* acknowledge(ack, stale, threadId);
    }
    // SCIENT-FORK:END
    if (state !== null && childWait !== null) {
      childWait.child.alert = { requestId: childWait.requestId, updatedAt: state.updatedAt };
    }
    endConfirmation();
    if (isHeartbeatPhase(state?.phase)) {
      heartbeatDueByWorkingThread.set(threadId, false);
    } else {
      heartbeatDueByWorkingThread.delete(threadId);
    }
    // SCIENT-FORK:START — Scient Accounts: recorded only while its connection is still the current one.
    yield* Ref.update(publishedStateByThreadRef, (publishedStates) =>
      stale() ? publishedStates : new Map(publishedStates).set(threadId, publishIdentity),
    );
    if (!stale()) yield* setPendingRemoval(threadId, false);
    // SCIENT-FORK:END
  });

  const holdCompletion = (
    thread: AgentAwarenessThread,
    projectId: string | null,
    state: RelayAgentActivityState,
    previous: HeldCompletion | undefined,
    nowMs: number,
  ): HeldCompletion => {
    const completedAtMs =
      thread.latestRunCompletedAt == null
        ? nowMs
        : DateTime.toEpochMillis(thread.latestRunCompletedAt);
    const fromBackground = backgroundRuns.get(thread.id) === thread.latestRunId;
    const restarted = !fromBackground && completedAtMs <= startedAt;
    return {
      runId: thread.latestRunId,
      projectId,
      state,
      // Other updates can follow a turn, and clients hold back the visit for those. After a restart
      // the result may have come from background work, so a repeat alert beats a lost one.
      resultAtMs:
        fromBackground || restarted ? DateTime.toEpochMillis(thread.updatedAt) : completedAtMs,
      restarted,
      dueMs:
        previous?.holdUntilMs === undefined || resultReadSince(thread, previous.resultAtMs)
          ? null
          : previous.holdUntilMs,
    };
  };

  /** Whether a confirmed completion waits for a computer user to read it, was read, or alerts now. */
  const phoneAlertWait = Effect.fnUntraced(function* (
    thread: AgentAwarenessThread,
    held: HeldCompletion,
    nowMs: number,
  ) {
    const resultAgeMs = nowMs - held.resultAtMs;
    if (held.holdUntilMs === undefined) {
      const restarted = held.restarted && resultAgeMs < RESTARTED_ALERT_MAX_AGE_MS;
      // The relay stays silent for an older result, such as one replayed to a new link.
      if (!restarted && resultAgeMs >= PHONE_ALERT_HOLD_MS) return "alert";
      if (!(yield* holdPhoneAlerts)) return "alert";
      if (!restarted && !(yield* atComputer)) return "alert";
      held.holdUntilMs = restarted
        ? nowMs
        : Math.min(held.dueMs ?? Infinity, held.resultAtMs + PHONE_ALERT_HOLD_MS);
      if (nowMs < held.holdUntilMs && !resultReadSince(thread, held.resultAtMs)) {
        yield* Effect.logInfo("phone alert held while the user is at a computer", {
          threadId: thread.id,
        });
        yield* schedulePublishConfirm(thread.id, held.holdUntilMs - nowMs);
        return "hold";
      }
    }
    const read = resultReadSince(thread, held.resultAtMs);
    if (!read && nowMs < held.holdUntilMs) return "hold";
    if (held.releasedAt === undefined) {
      yield* Effect.logInfo("phone alert hold ended", {
        threadId: thread.id,
        outcome: read ? "read" : "sent",
        atComputer: yield* atComputer,
      });
    }
    if (read) return "read";
    held.releasedAt ??= DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    return "alert";
  });

  const readAwarenessThread = (threadId: ThreadId) =>
    threads
      .getAgentAwarenessSnapshot(threadId)
      .pipe(Effect.map((snapshot) => snapshot.threads[0] ?? null));

  // The subagent helpers below are untraced: they run per event inside
  // publishThreadUnsafe, whose span already covers them.
  const findTopLevelThreadId = Effect.fnUntraced(function* (child: AgentAwarenessThread) {
    const seen = new Set<ThreadId>([child.id]);
    let current: AgentAwarenessThread | null = child;
    while (
      current?.lineage.relationshipToParent === "subagent" ||
      current?.lineage.sideChat === true
    ) {
      const parentId: ThreadId | null = current.lineage.parentThreadId;
      if (parentId === null || seen.has(parentId)) return null;
      seen.add(parentId);
      current = yield* readAwarenessThread(parentId);
    }
    return current?.id ?? null;
  });

  const trackSubagentRequest = Effect.fnUntraced(function* (
    threadId: ThreadId,
    threadShell: AgentAwarenessThread | null,
  ) {
    const requestId = waitingUser(threadShell)?.id;
    const previous = subagentRequests.get(threadId);
    // An unchanged wait still republishes its parent: a relink catch-up reaches it only here.
    if (threadShell === null || requestId === undefined) {
      if (previous === undefined) return;
      subagentRequests.delete(threadId);
      yield* enqueueTopLevelPublish(previous.topLevelThreadId);
      return;
    }
    const topLevelThreadId =
      previous?.topLevelThreadId ?? (yield* findTopLevelThreadId(threadShell));
    if (topLevelThreadId === null) return;
    if (previous === undefined) subagentRequests.set(threadId, { topLevelThreadId });
    yield* enqueueTopLevelPublish(topLevelThreadId);
  });

  // The map can miss a child's update while publishing is off or the relay is
  // unlinked, so each waiting child is re-read before its parent is published.
  const currentSubagentRequestFor = Effect.fnUntraced(function* (topLevelThreadId: ThreadId) {
    let pending: SubagentWait | null = null;
    for (const [childId, entry] of subagentRequests) {
      if (entry.topLevelThreadId !== topLevelThreadId) continue;
      const child = yield* readAwarenessThread(childId);
      const wait = waitingUser(child);
      if (child === null || wait === null) {
        subagentRequests.delete(childId);
        continue;
      }
      // The newest wait is the one to announce.
      if (pending === null || DateTime.isGreaterThan(child.updatedAt, pending.updatedAt)) {
        pending = {
          child: entry,
          requestId: wait.id,
          updatedAt: child.updatedAt,
          waitsForInput: wait.waitsForInput,
        };
      }
    }
    return pending;
  });

  const processThreadPublish = Effect.fnUntraced(function* (threadId: ThreadId) {
    const generation = linkGeneration;
    const retry = publishRetries.get(threadId);
    if (retry?.timer !== undefined) {
      const timer = retry.timer;
      retry.timer = undefined;
      yield* Fiber.interrupt(timer);
    }
    if ((yield* Clock.currentTimeMillis) < publishPausedUntilMs) {
      pausedThreads.add(threadId);
      return yield* cancelPublishRetry(threadId);
    }
    // SCIENT-FORK: Scient's notice worker publishes alongside the thread worker, so a relink can
    // land while this attempt is in flight.
    const attempt: PublishAttempt = { credential: undefined, stale: () => false };
    yield* publishThreadUnsafe(threadId, attempt).pipe(
      Effect.tap(() => cancelPublishRetry(threadId)),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause) || generation !== linkGeneration) return Effect.void;
        const error = Cause.findErrorOption(cause);
        // SCIENT-FORK: only the link this attempt used, and only while it is still current.
        const rejectedCredential = attempt.stale() ? undefined : attempt.credential;
        if (
          rejectedCredential !== undefined &&
          Option.isSome(error) &&
          isRelayAuthInvalidError(error.value) &&
          error.value.reason === "not_authorized"
        ) {
          rejectedEnvironmentCredential = rejectedCredential;
          return Effect.logWarning(
            "Scient Connect rejected this environment's link; agent activity publishing stops until it is linked again",
          ).pipe(Effect.andThen(cancelPublishRetries));
        }
        if (Option.isSome(error) && isRelayPublishRateLimitedError(error.value)) {
          return pausePublishing(threadId, error.value.retryAfterSeconds);
        }
        return Effect.logWarning("agent activity publish failed", {
          threadId,
          cause: Cause.pretty(cause),
        }).pipe(Effect.andThen(schedulePublishRetry(threadId)));
      }),
      Effect.withSpan("AgentAwarenessRelay.publishThread"),
    );
    // The link was forgotten while this publish ran, so what it recorded belongs to no link.
    if (generation !== linkGeneration) yield* forgetLink;
  });

  const worker = yield* makeAgentAwarenessPublishWorker(processThreadPublish);
  const enqueueThreadPublish = (threadId: ThreadId) =>
    cancelPublishRetry(threadId).pipe(Effect.andThen(worker.enqueue(threadId)));
  enqueueTopLevelPublish = enqueueThreadPublish;
  // SCIENT-FORK:START — Scient Accounts: a sign-in waiting for the user reaches their phone.
  /** Notice rows have a queue of their own: other threads' backlog never delays them. */
  const noticeWorker = yield* makeAgentAwarenessPublishWorker(processThreadPublish);
  const publishNoticeRow = (threadId: ThreadId) => noticeWorker.enqueue(threadId);
  /** A notice row's retries and confirmations stay on its queue. */
  const queueFor = (threadId: ThreadId) => (codeNotices.has(threadId) ? noticeWorker : worker);
  publishAgain = (threadId) => queueFor(threadId).enqueue(threadId);
  const onAccounts = Effect.fnUntraced(function* (snapshot: AccountsSnapshot) {
    const previous = accountRequests;
    // A background thread's code notice reaches the phone as its own row, once.
    accountRequests = accountRequestsByThread({
      ...snapshot,
      needsYou: (snapshot.needsYou ?? []).filter(
        (need) => !(isScientBackgroundThread(need.threadId ?? "") && isCodeNotice(need.detail)),
      ),
    });
    const previousNotices = codeNotices;
    codeNotices = new Map(
      (snapshot.codeNotices ?? []).flatMap((notice): Array<readonly [string, NoticeRow]> => [
        [noticeThread(notice.noticeId), { notice, role: "notice" }],
        [settledThread(notice.noticeId), { notice, role: "settled" }],
      ]),
    );
    const changedRequests = [...new Set([...previous.keys(), ...accountRequests.keys()])].filter(
      (threadId) => previous.get(threadId) !== accountRequests.get(threadId),
    );
    const changedNotices = [...new Set([...previousNotices.keys(), ...codeNotices.keys()])].filter(
      (threadId) =>
        JSON.stringify(previousNotices.get(threadId)?.notice) !==
        JSON.stringify(codeNotices.get(threadId)?.notice),
    );
    yield* Effect.forEach(
      changedRequests,
      (threadId) => enqueueThreadPublish(ThreadId.make(threadId)),
      {
        discard: true,
      },
    );
    yield* Effect.forEach(changedNotices, (threadId) => publishNoticeRow(ThreadId.make(threadId)), {
      discard: true,
    });
    // Each notice's time runs out once, here or after a restart: both rows go, then Accounts
    // lets the notice go.
    const nowMs = (yield* DateTime.now).epochMilliseconds;
    for (const notice of snapshot.codeNotices ?? []) {
      if (retiring.has(notice.noticeId)) continue;
      retiring.add(notice.noticeId);
      const left = Math.max(0, Date.parse(notice.at) + NOTICE_ROW_MS - nowMs);
      yield* Effect.sleep(left).pipe(
        Effect.andThen(publishNoticeRow(settledThread(notice.noticeId))),
        Effect.andThen(publishNoticeRow(noticeThread(notice.noticeId))),
        Effect.forkIn(scope),
      );
    }
  });
  if (Option.isSome(accounts))
    // What stands now first, so a restart settles rows it last published, then each change.
    yield* Stream.concat(
      Stream.fromEffect(accounts.value.snapshot).pipe(Stream.catch(() => Stream.empty)),
      accounts.value.changes,
    ).pipe(Stream.runForEach(onAccounts), Effect.forkIn(scope));
  // SCIENT-FORK:END
  const publishThread: AgentAwarenessRelay["Service"]["publishThread"] = (threadId) =>
    enqueueThreadPublish(threadId).pipe(Effect.andThen(worker.drain));

  schedulePublishRetry = Effect.fnUntraced(function* (threadId: ThreadId) {
    const attempts = publishRetries.get(threadId)?.attempts ?? 0;
    const delayMs =
      RELAY_AGENT_ACTIVITY_RETRY_DELAYS_MS[attempts] ?? RELAY_AGENT_ACTIVITY_STEADY_RETRY_DELAY_MS;
    if (attempts === RELAY_AGENT_ACTIVITY_RETRY_DELAYS_MS.length) {
      yield* Effect.logWarning(
        "agent activity publish retry budget exhausted; retrying every minute",
        {
          threadId,
        },
      );
    }
    const retry = {
      attempts: attempts + 1,
      timer: undefined as Fiber.Fiber<void> | undefined,
    };
    publishRetries.set(threadId, retry);
    const timer = yield* Effect.sleep(delayMs).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          if (publishRetries.get(threadId) !== retry) return Effect.void;
          retry.timer = undefined;
          // SCIENT-FORK:START — Scient Accounts: a notice row retries on its own queue.
          return queueFor(threadId).enqueue(threadId);
          // SCIENT-FORK:END
        }),
      ),
      Effect.forkIn(scope),
    );
    if (publishRetries.get(threadId) !== retry) {
      yield* Fiber.interrupt(timer);
    } else {
      retry.timer = timer;
    }
  });

  const publishActiveThreadsUnsafe = Effect.gen(function* () {
    const relayUrl = yield* readSecretString(RELAY_URL_SECRET).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (!relayUrl) {
      yield* Effect.logDebug("agent activity snapshot skipped; relay link credentials unavailable");
      return "unlinked" as const;
    }
    const publishAgentActivity = yield* readPublishAgentActivityEnabled.pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!publishAgentActivity) {
      yield* Effect.logDebug("agent activity snapshot skipped; publication disabled");
      return "disabled" as const;
    }
    const relayConfig = yield* readRelayConfig.pipe(Effect.orElseSucceed(() => null));
    if (!relayConfig) {
      yield* Effect.logDebug("agent activity snapshot skipped; relay link credentials unavailable");
      return "unlinked" as const;
    }
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const projectSnapshot = yield* projects.snapshot;
    const activitySnapshot = yield* threads.getAgentAwarenessSnapshot(undefined, {
      completedAfter: DateTime.formatIso(DateTime.makeUnsafe(startedAt)),
    });
    const activeThreadIds = new Set([
      ...resolveAgentAwarenessRelayActiveThreadIds({
        environmentId,
        startedAt,
        projects: projectSnapshot.projects,
        threads: activitySnapshot.threads,
      }),
      ...pendingRemovals,
    ]);
    // SCIENT-FORK:START — Scient Accounts: a link or relink republishes every notice row standing.
    yield* Effect.forEach(
      [...codeNotices.keys()],
      (threadId) => publishNoticeRow(ThreadId.make(threadId)),
      { discard: true },
    );
    // SCIENT-FORK:END
    if (activeThreadIds.size === 0) {
      yield* Effect.logDebug("agent activity snapshot has no publishable threads");
      return "published" as const;
    }
    yield* Effect.logInfo("publishing active agent activity snapshot", {
      count: activeThreadIds.size,
    });
    yield* Effect.forEach(activeThreadIds, enqueueThreadPublish, { discard: true });
    yield* worker.drain;
    return "published" as const;
  });

  // Many environments never link, so while unlinked the retry backs off from 5
  // s to 60 s. A linked environment keeps the 5 s retry, because `t3 connect
  // publish` can turn publishing on from another process. Keep this untraced:
  // an unlinked environment can retry for the lifetime of the process.
  const publishActiveThreadsWhenConfigured = Effect.fnUntraced(function* (
    logEnabledWhenReady: boolean,
  ) {
    let unlinkedRetryDelayMs = 5_000;
    while (true) {
      const result = yield* catchUpIdle.close.pipe(
        Effect.andThen(publishActiveThreadsUnsafe),
        Effect.orElseSucceed(() => "failed" as const),
        Effect.tap((outcome) => {
          if (outcome !== "published" || !logEnabledWhenReady) return Effect.void;
          return readRelayConfig.pipe(
            Effect.orElseSucceed(() => null),
            Effect.flatMap((relayConfig) =>
              Effect.logInfo("agent activity publishing enabled after link reconciliation", {
                relayUrl: relayConfig?.url,
              }),
            ),
          );
        }),
        Effect.ensuring(catchUpIdle.open),
      );
      if (result === "published") {
        logEnabledWhenReady = false;
        unlinkedRetryDelayMs = 5_000;
        yield* Queue.take(catchUpRequests);
        continue;
      }
      const retryDelayMs = result === "unlinked" ? unlinkedRetryDelayMs : 5_000;
      yield* Effect.race(Effect.sleep(retryDelayMs), Queue.take(catchUpRequests));
      if (result === "unlinked") {
        unlinkedRetryDelayMs = Math.min(unlinkedRetryDelayMs * 2, 60_000);
      }
    }
  });

  schedulePublishConfirm = (threadId, delayMs = 5_000) => {
    const generation = linkGeneration;
    return Effect.forkIn(
      Effect.sleep(delayMs).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            generation === linkGeneration ? queueFor(threadId).enqueue(threadId) : Effect.void,
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("deferred agent activity confirmation failed", {
            threadId,
            cause: Cause.pretty(cause),
          }),
        ),
      ),
      scope,
    ).pipe(Effect.asVoid);
  };

  const start: AgentAwarenessRelay["Service"]["start"] = Effect.fn("AgentAwarenessRelay.start")(
    function* () {
      const [relayConfig, publishEnabled] = yield* Effect.all([
        readRelayConfig.pipe(Effect.orElseSucceed(() => null)),
        readPublishAgentActivityEnabled.pipe(Effect.orElseSucceed(() => false)),
      ]);
      const startupState = resolveAgentActivityPublishingStartupState({
        relayConfigured: relayConfig !== null,
        publishEnabled,
      });
      switch (startupState) {
        case "waiting-for-link":
          yield* Effect.logInfo(
            "agent activity publishing standby; waiting for Scient Connect link reconciliation",
          );
          break;
        case "disabled":
          yield* Effect.logInfo(
            "agent activity publishing disabled by Scient Connect configuration",
          );
          break;
        case "enabled":
          yield* Effect.logInfo("agent activity publishing enabled", {
            relayUrl: relayConfig?.url,
          });
          break;
      }
      yield* forkParked(
        Effect.sleep("1 second").pipe(
          Effect.andThen(publishActiveThreadsWhenConfigured(startupState !== "enabled")),
        ),
      );
      yield* forkParked(
        Effect.forever(
          Effect.sleep(RELAY_AGENT_ACTIVITY_HEARTBEAT_INTERVAL_MS).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                // Marked before any enqueue yields, so a thread that finishes meanwhile stays gone.
                const threadIds = [...heartbeatDueByWorkingThread.keys()];
                for (const threadId of threadIds) heartbeatDueByWorkingThread.set(threadId, true);
                return Effect.forEach(
                  [...threadIds, ...publishedWaitsByThread.keys()],
                  enqueueThreadPublish,
                  {
                    discard: true,
                  },
                );
              }),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning("agent activity heartbeat sweep failed", {
                cause: Cause.pretty(cause),
              }),
            ),
          ),
        ),
      );
      const isForegroundItem = makeForegroundWorkTracker();
      yield* forkParked(
        Stream.runForEach(threads.streamReactorEvents("withTurnItems"), (event) => {
          const threadId = eventThreadId(event);
          if (
            event.type === "turn-item.updated" &&
            event.payload.type === "user_message" &&
            event.payload.createdBy === "user"
          ) {
            const atMs = DateTime.toEpochMillis(event.payload.startedAt ?? event.occurredAt);
            if (lastUserMessage === null || atMs >= lastUserMessage.atMs) {
              lastUserMessage = { atMs, fromPhone: event.payload.creationSource === "mobile" };
            }
          }
          const mayReadHeld =
            (event.type === "thread.visit-recorded" || event.type === "thread.visited") &&
            heldCompletions.get(threadId)?.holdUntilMs !== undefined;
          if (!mayReadHeld && !shouldPublishAgentAwarenessEvent(event, isForegroundItem(event))) {
            return Effect.void;
          }
          return Effect.logDebug("agent activity publishing queued thread publish", {
            eventType: event.type,
            threadId,
          }).pipe(Effect.andThen(enqueueThreadPublish(threadId)));
        }),
      );
    },
  );

  return AgentAwarenessRelay.of({
    publishThread,
    drain: catchUpIdle.await.pipe(
      Effect.andThen(worker.drain),
      Effect.andThen(noticeWorker.drain), // SCIENT-FORK
    ),
    // SCIENT-FORK:START — Scient Accounts: a link change waits for a notice acknowledgement's commit.
    replacingLink: Effect.fn("AgentAwarenessRelay.replacingLink")(function* <A, E, R>(
      change: Effect.Effect<A, E, R>,
    ) {
      return yield* linkChange(change.pipe(Effect.ensuring(resetPublishedConnection)));
    }),
    // SCIENT-FORK:END
    requestCatchUp: Effect.fn("AgentAwarenessRelay.requestCatchUp")(function () {
      // SCIENT-FORK:START — Scient Accounts: a new link's commit ends the old connection at once,
      // so an answer from it that comes later stands for nothing.
      return readRelayConfig.pipe(
        Effect.orElseSucceed(() => null),
        Effect.flatMap((link) =>
          publishedRelayConfig !== undefined &&
          (link?.url !== publishedRelayConfig.url ||
            link.issuer !== publishedRelayConfig.issuer ||
            link.environmentCredential !== publishedRelayConfig.environmentCredential)
            ? resetPublishedConnection
            : Effect.void,
        ),
        linkChange,
        Effect.andThen(Queue.offer(catchUpRequests, undefined)),
        // SCIENT-FORK:END
        // SCIENT-FORK:START — Scient Accounts: notice rows reconcile on their own queue, whatever
        // holds the chats' catch-up.
        Effect.andThen(
          Effect.suspend(() =>
            Effect.forEach([...codeNotices.keys()], (id) => publishNoticeRow(ThreadId.make(id)), {
              discard: true,
            }),
          ),
        ),
        // SCIENT-FORK:END
        Effect.asVoid,
      );
    }),
    forgetLink,
    start,
  });
});

/** @public */
export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const background = yield* BackgroundPolicy.BackgroundPolicy;
  const settings = yield* ServerSettings.ServerSettingsService;
  return yield* makeWithSource({
    threads,
    projects,
    clientLeases: Effect.map(background.snapshot, (snapshot) => snapshot.leases),
    holdPhoneAlerts: settings.getSettings.pipe(
      Effect.map((current) => current.holdPhoneAlertsAtComputer),
      Effect.orElseSucceed(() => true),
    ),
  });
});

export const layer = Layer.effect(AgentAwarenessRelay, make);
