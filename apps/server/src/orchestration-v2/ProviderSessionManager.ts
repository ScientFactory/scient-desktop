// SCIENT-FORK:START — prepare native key-server suppression before provider startup.
import { ConnectorRuntime } from "../scient/extensions/ExtensionsServices.ts";
import {
  orStartWithoutPluginKeys,
  preparePluginKeyStartup,
} from "../scient/extensions/PluginKeyStartup.ts";
import { preparePluginKeyHttpDelivery } from "../scient/extensions/PluginKeyHttpDelivery.ts";
import { AgentPluginRouting } from "../scient/extensions/plugins/AgentPluginRouting.ts";
import { scientAgentCodexRemotePlugins } from "../scient/extensions/ScientAgentCodexPlugins.ts";
import { ServerConfig } from "../config.ts";
import {
  makePluginKeyStdioSessions,
  preparePluginKeyStdio,
} from "../scient/extensions/PluginKeyStdioSessions.ts";
import { PluginKeyBindings } from "../scient/extensions/PluginKeyBindings.ts";
// SCIENT-FORK:END
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  disposeRetiredEventConsumer,
  interruptAndJoinRetirement,
  interruptBounded,
  isReplacementRequested,
  retireUnusableOwner,
  makeSessionRetirement,
} from "./scient-provider/SessionRetirement.ts";
// SCIENT-FORK:START — running-fork text capture lives in its owned module.
import {
  makeProviderTextSnapshots,
  plainEventSubscription,
  type ProviderTextSnapshotManagerShape,
} from "./scient-provider/ProviderTextSnapshots.ts";
// SCIENT-FORK:END
import { makePiSessionFileLeases } from "./scient-provider/PiSessionFileLeases.ts";
// SCIENT-FORK: a stalled retry keeps its provider code, or names the stall.
import { stalledRetryFailure } from "./scient-provider/StalledRetryFailure.ts";
import { makeSessionAuthority } from "./scient-provider/SessionAuthority.ts";
import {
  makeStartupSessionReservations,
  registerStartupSessionReservations,
} from "./scient-provider/StartupSessionHold.ts";
import { requireEnabledProviderInstance } from "./scient-provider/ProviderInstanceEnabled.ts";
// SCIENT-FORK: Continue on agents that cannot resume natively.
import { continuationTurnInput } from "./scient-provider/ContinuationTurn.ts";
import { expandComposerCitationsForProvider } from "@t3tools/shared/composerCitations";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  CommandId,
  ProviderSessionId,
  type RunId,
  ThreadId,
  type ProviderThreadId,
  type ProviderTurnId,
} from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderSession,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2RestartCancelledBackgroundWork as Work,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import type { ThreadPullRequestWatch } from "@t3tools/contracts/threadPullRequest";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { normalizeModelMetricLabel } from "../observability/Attributes.ts";
import {
  providerSessionsTotal,
  providerTurnDuration,
  providerTurnsTotal,
  withMetrics,
} from "../observability/Metrics.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { isUnreachableFolder } from "../workspace/WorkspacePaths.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  EMPTY_MCP_PROVIDER_SESSION_TOOLS,
  type McpProviderSessionConfig,
  type McpProviderSessionTools,
} from "@t3tools/provider-core/server/mcpSession";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath } from "@t3tools/shared/path";
import * as McpGateway from "../mcp/McpGateway.ts";
import { agentTools, resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import {
  environmentReferenceNames,
  expandEnvironmentReferences,
} from "../mcp/mcpEnvironmentReferences.ts";
import { readLoginShellVariables } from "../os-jank.ts";
import * as ServerSettings from "../serverSettings.ts";
import { threadPullRequestsOf } from "../sourceControl/threadPullRequests.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import {
  awaitingProviderThreadId,
  cancelledRosterTaskWork,
  cancelledTurnItemWork,
  latestStartedRun,
  mergeRestartCancelledBackgroundWork,
  rosterTaskOfItem,
  withRosterTask,
} from "./RestartBackgroundNote.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import {
  endOrphanedNativeSubagent,
  endRunlessRootTurns,
} from "@t3tools/provider-core/server/subagentProjection";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { pullRequestWatchWillWake } from "./pullRequestWatch.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { scientSkillDeliveryForProvider } from "../scient/skills/ScientSkillSession.ts";
// SCIENT-FORK:START Scient Extensions connector delivery
import * as ConnectorSessionDelivery from "../scient/extensions/ConnectorSessionDelivery.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — awareness names only the tools the session's list can show.
import { scientAwarenessManifest } from "../provider/ScientAwareness.ts";
import { threadWorkspaceVerified } from "../scient/operations/AgentWorkspaceScope.ts";
import { WorkspaceBindingResolver } from "../scient/projectScope/WorkspaceBindingResolver.ts";
// SCIENT-FORK:END
import * as ThreadViewers from "./ThreadViewers.ts";
import * as NodeUtil from "node:util";
// SCIENT-FORK:START — ConnectorRuntime owns routing (Decision A).
import { SCIENT_MCP_GATEWAY_ENABLED } from "../scient/ScientMcpGatewayGate.ts";
// SCIENT-FORK:END
import * as CommandRelay from "../mcp/CommandRelay.ts";

const DEFAULT_IDLE_TIMEOUT_MS = 2 * 60 * 1000;
// A runtime that cannot restore its session comes back as a summary of the thread, so it stays longer.
const NO_RESUME_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
// SCIENT-FORK:START — Scient Agent's idle compaction starts before this release (it has no native resume).
export const PROVIDER_SESSION_IDLE_TIMEOUT_MS = NO_RESUME_IDLE_TIMEOUT_MS;
// SCIENT-FORK:END
const DEFAULT_MAX_IDLE_PIN_MS = 4 * 60 * 60 * 1000;
const RELEASE_SCOPE_CLOSE_TIMEOUT_MS = 30 * 1000;
/** Leaves restart recovery room to write within the launcher's 5 s stop deadline. */
const SHUTDOWN_DRAIN_TIMEOUT_MS = 3 * 1000;
/** Past adapters' own 10 s stop fallbacks, so they settle first when the provider answers at all. */
export const PROVIDER_INTERRUPT_TIMEOUT_MS = 15 * 1000;

const busyTurnPrefix = (providerThreadId: ProviderThreadId) => `${providerThreadId}#`;
const busyTurnKey = (providerThreadId: ProviderThreadId, runOrdinal: number) =>
  `${busyTurnPrefix(providerThreadId)}${runOrdinal}`;
interface OwnBusyTurns {
  readonly providerThreadIds: ReadonlyArray<ProviderThreadId>;
  readonly throughRunOrdinal: number;
}
const isOwnBusyTurn = (turnKey: string, own: OwnBusyTurns) =>
  own.providerThreadIds.some((id) => {
    const prefix = busyTurnPrefix(id);
    return (
      turnKey.startsWith(prefix) && Number(turnKey.slice(prefix.length)) <= own.throughRunOrdinal
    );
  });
const UNLOAD_THREAD_TIMEOUT_MS = 10 * 1000;
// Providers can announce a retry and never resume. Longer than any adapter's own stall handling.
const PROVIDER_RETRY_STALL_TIMEOUT = Duration.minutes(15);
type ProviderErrorItem = Extract<OrchestrationV2TurnItem, { readonly type: "error" }>;
type ProviderRetryItem = ProviderErrorItem & {
  readonly providerTurnId: ProviderTurnId;
  readonly providerThreadId: ProviderThreadId;
  readonly retry: NonNullable<ProviderErrorItem["retry"]>;
};
/** Suggestions outlive their sessions, so keep only the most recently updated threads. */
const MAX_PROMPT_SUGGESTIONS = 256;
/** Per provider thread, counting ended tasks; tasks still listed are kept beyond it. */
const MAX_BACKGROUND_TASK_OWNERS = 256;
const EXTENSION_STATUS_PERSIST_INTERVAL_MS = 1_000;
const sameSessionExceptExtensionStatuses = (
  a: OrchestrationV2ProviderSession,
  b: OrchestrationV2ProviderSession,
) =>
  NodeUtil.isDeepStrictEqual(
    { ...a, extensionStatuses: undefined, updatedAt: b.updatedAt },
    { ...b, extensionStatuses: undefined },
  );
const WORKING_RUN_STATUSES: ReadonlyArray<OrchestrationV2Run["status"]> = [
  "preparing",
  "starting",
  "running",
  "waiting",
];

const ACTIVE_SUBAGENT_STATUSES = OrchestrationV2Subagent.fields.status.literals.filter(
  isOrchestrationV2WorkActive,
);

/** Matches planDelegatedCompletionDelivery: true while a delegated task's result still wakes the thread. */
const delegatedTaskWillWake = (records: {
  readonly thread: Pick<OrchestrationV2AppThread, "archivedAt" | "deletedAt">;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "delegatedCompletion">>;
  readonly subagents: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "origin" | "status" | "runId" | "completionDelivery">
  >;
}): boolean =>
  records.thread.archivedAt === null &&
  records.thread.deletedAt === null &&
  records.subagents.some((task) => {
    const run = records.runs.find((candidate) => candidate.id === task.runId);
    const delivery = task.completionDelivery?.state;
    return (
      task.origin === "app_owned" &&
      isOrchestrationV2WorkActive(task.status) &&
      run !== undefined &&
      (run.delegatedCompletion?.disposition ?? "open") === "open" &&
      delivery !== "acknowledged" &&
      delivery !== "delivered" &&
      delivery !== "disposed"
    );
  });

/** An older watch still wakes the thread, but the current goal is not waiting for it. */
const watchRequestedSince = (watch: ThreadPullRequestWatch, since: number) =>
  Date.parse(watch.requestedAt ?? watch.startedAt) >= since;

export const ProviderSessionReleaseReason = Schema.Literals([
  "idle_timeout",
  "runtime_error",
  "manual_shutdown",
  "server_shutdown",
]);
export type ProviderSessionReleaseReason = typeof ProviderSessionReleaseReason.Type;

// Tool calls that only a live provider process can end.
const releasedToolCallTypes: ReadonlyArray<OrchestrationV2TurnItem["type"]> = [
  "command_execution",
  "dynamic_tool",
];
const lostWorkItemTypes: ReadonlyArray<OrchestrationV2TurnItem["type"]> = [
  ...releasedToolCallTypes,
  "subagent",
];
const lostTurnItemStatuses: ReadonlyArray<OrchestrationV2TurnItem["status"]> = [
  "interrupted",
  "failed",
  "cancelled",
];
const activeTurnItemStatuses: ReadonlyArray<OrchestrationV2TurnItem["status"]> = [
  "pending",
  "running",
  "waiting",
];

export class ProviderSessionOpenError extends Schema.TaggedError<ProviderSessionOpenError>()(
  "ProviderSessionOpenError",
  {
    instanceId: ProviderInstanceId,
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
    sessionBusy: Schema.optional(Schema.Literal(true)),
  },
) {
  override get message(): string {
    return `Failed to open provider instance ${this.instanceId} session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionLookupError extends Schema.TaggedError<ProviderSessionLookupError>()(
  "ProviderSessionLookupError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to look up provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionCloseError extends Schema.TaggedError<ProviderSessionCloseError>()(
  "ProviderSessionCloseError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to close provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionReleaseError extends Schema.TaggedError<ProviderSessionReleaseError>()(
  "ProviderSessionReleaseError",
  {
    providerSessionId: ProviderSessionId,
    reason: ProviderSessionReleaseReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to release provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionActivityError extends Schema.TaggedError<ProviderSessionActivityError>()(
  "ProviderSessionActivityError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to update provider session activity for ${this.providerSessionId}.`;
  }
}

export const ProviderSessionManagerV2Error = Schema.Union([
  ProviderSessionOpenError,
  ProviderWorkspaceMissingError,
  ProviderSessionLookupError,
  ProviderSessionCloseError,
  ProviderSessionReleaseError,
  ProviderSessionActivityError,
]);
export type ProviderSessionManagerV2Error = typeof ProviderSessionManagerV2Error.Type;

// SCIENT-FORK:START — credential reuse compares only non-secret startup policy.
const samePluginKeyPolicies = (left: unknown, right: ReadonlyArray<unknown>) =>
  JSON.stringify(left ?? []) === JSON.stringify(right);
// SCIENT-FORK:END

// SCIENT-FORK: running-fork text members live in ProviderTextSnapshotManagerShape.
export interface ProviderSessionManagerV2Shape extends ProviderTextSnapshotManagerShape {
  readonly shutdown: Effect.Effect<void>;
  readonly withProviderWorkAdmission: <A, E, R>(
    identity: ProviderAdapter.ProviderAdapterV2InitiatedWorkIdentity,
    expectedRuntime: ProviderAdapter.ProviderAdapterSessionRuntime,
    commit: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E, R>;

  readonly open: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly modelSelection: ModelSelection;
    readonly runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy;
    readonly expectedDriver?: ProviderDriverKind;
    readonly initialTurnAllowsPromptSuggestions?: boolean;
    readonly resumeFromSession?: OrchestrationV2ProviderSession;
    readonly initialNativeThreadId?: string;
    readonly requireExistingSession?: boolean;
    readonly initialProviderItemIdentityVersion?: 2;
    // SCIENT-FORK:START provider-enabled-at-open
    /** A deferred turn start refuses a provider turned off since its message was admitted. */
    readonly requireEnabledInstance?: boolean;
    // SCIENT-FORK:END provider-enabled-at-open
    // SCIENT-FORK:START — the refused owner a replacement session supersedes.
    /** Retired first when still live and unusable; it can hold the native history's lease. */
    readonly supersededProviderSessionId?: ProviderSessionId;
    // SCIENT-FORK:END
  }) => Effect.Effect<
    ProviderAdapter.ProviderAdapterSessionRuntime,
    ProviderSessionManagerV2Error,
    // Until it closes, another thread's open keeps this process, even after an outside update.
    Scope.Scope
  >;
  /** Refuses, before any workspace change, a session `open` would refuse for its driver. */
  readonly checkCompatible: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly instanceId: ProviderInstanceId;
    readonly expectedDriver: ProviderDriverKind;
  }) => Effect.Effect<void, ProviderSessionOpenError>;
  readonly get: (
    providerSessionId: ProviderSessionId,
    options?: { readonly touchActivity?: boolean },
  ) => Effect.Effect<
    Option.Option<ProviderAdapter.ProviderAdapterSessionRuntime>,
    ProviderSessionManagerV2Error
  >;
  readonly isLive: (providerSessionId: ProviderSessionId) => Effect.Effect<boolean>;
  readonly close: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  /** Internal teardown truth only; never an execution or native-reader release capability. */
  readonly getCloseState?: (providerSessionId: ProviderSessionId) => Effect.Effect<
    Option.Option<{
      readonly providerSessionId: ProviderSessionId;
      readonly instanceId: ProviderInstanceId;
      readonly state: "pending" | "failed";
    }>
  >;
  // SCIENT-FORK:START retiring-session-worktree-retention
  /**
   * Released sessions whose process has not exited yet, with the folder it was opened in and the
   * threads still attached. A close that times out records its session stopped, and a deleted
   * thread's binding is gone, while that process can still write to the folder.
   */
  readonly getClosingSessionFolders?: () => Effect.Effect<
    ReadonlyArray<{
      readonly providerSessionId: ProviderSessionId;
      readonly cwd: string;
      readonly threadIds: ReadonlyArray<ThreadId>;
    }>
  >;
  // SCIENT-FORK:END retiring-session-worktree-retention
  /** Closes live and retained retiring runtimes owned by one exact provider instance. */
  readonly closeInstance: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  // SCIENT-FORK:START — a runtime switch stops only sessions it cannot interrupt.
  /**
   * Closes the instance's sessions that own no turn, as an idle release would. False when a
   * session was kept because a turn is running on it or about to start.
   */
  readonly closeIdleInstance: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<boolean, ProviderSessionManagerV2Error>;
  // SCIENT-FORK:END
  readonly release: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly detach: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly detail?: string;
    readonly revokeMcpCredential?: boolean;
    readonly handoffProviderThread?: OrchestrationV2ProviderThread;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  /**
   * Holds the session busy for the run's turn while `effect` runs, so a start still waiting on
   * its native fork or checkpoint baseline is not released as idle.
   */
  readonly holdForTurnStart: <A, E, R>(
    input: {
      readonly providerSessionId: ProviderSessionId;
      readonly providerThreadId: ProviderThreadId;
      readonly runOrdinal: number;
    },
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  /**
   * Releases the session unless, at the moment of removal, a turn is busy on it other than one
   * of `ownProviderThreadIds` from a run up to `throughRunOrdinal`. Checked atomically with turn
   * starts. Succeeds with whether it was released.
   */
  readonly releaseUnlessBusy: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly ownProviderThreadIds: ReadonlyArray<ProviderThreadId>;
    readonly throughRunOrdinal: number;
    /** Keeps the session when it succeeds with true, checked atomically with the removal. */
    readonly keepIf?: Effect.Effect<boolean>;
    /** Also ends a process the provider would keep for its next session. */
    readonly retireProcess?: boolean;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
  }) => Effect.Effect<boolean, ProviderSessionManagerV2Error>;
  /**
   * Other threads with a run or background work on this session's shared process; empty when
   * it serves one thread.
   */
  readonly otherWorkingThreads: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
  }) => Effect.Effect<ReadonlyArray<ThreadId>>;
  /**
   * Forgets that the thread has this provider thread loaded, so its next resume reaches the
   * adapter. Leaves the attachment, idle unload and MCP credential alone, unlike detach.
   */
  readonly forgetLoadedProviderThread: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly modelSelection: ModelSelection;
    readonly runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy;
  }) => Effect.Effect<void>;
  /** The thread's latest predicted next prompt, then each replacement. */
  readonly subscribePromptSuggestion: (
    threadId: ThreadId,
  ) => Stream.Stream<OrchestrationV2PromptSuggestion>;
}

export class ProviderSessionManagerV2 extends Context.Service<
  ProviderSessionManagerV2,
  ProviderSessionManagerV2Shape
>()("t3/orchestration-v2/ProviderSessionManager/ProviderSessionManagerV2") {}

interface LiveSessionEntry {
  readonly openedCwd: string | null;
  readonly attachedThreadIds: ReadonlySet<ThreadId>;
  readonly lastDetachedThreadId?: ThreadId;
  readonly loadedProviderThreadKeyByThread: ReadonlyMap<ThreadId, string>;
  /** Scope revocation to recorded credential ids so superseded sessions cannot revoke replacements opened before detach. */
  readonly mcpCredentialIdByThread: ReadonlyMap<ThreadId, string>;
  readonly supportsMultipleProviderThreads: boolean;
  readonly viewedIdlePolicy: ProviderAdapter.ViewedIdlePolicy | undefined;
  readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly exposedRuntime: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly eventSubscribers: Ref.Ref<ReadonlyMap<number, SessionSubscriber>>;
  readonly preparingCompactions: Ref.Ref<number>;
  /** Native ids of prepared copies not yet applied or discarded. */
  readonly readyCompactions: Ref.Ref<ReadonlySet<string>>;
  readonly requestEventPermit: Semaphore.Semaphore;
  readonly scope: Scope.Closeable;
  /** Increases with every open, so a late release can tell a replacement took its session id. */
  readonly openGeneration: number;
  readonly eventPump: {
    fiber: Fiber.Fiber<void, never> | undefined;
    ended: boolean;
  };
  readonly eventConsumer?: {
    readonly dispose: Effect.Effect<void>;
  };
  // SCIENT-FORK: the generation also identifies the idle check for startup holds.
  readonly idleGeneration: number;
  readonly requestIdleRelease: Deferred.Deferred<void> | undefined;
  readonly superseded: Deferred.Deferred<void> | undefined;
  readonly busyTurns: ReadonlySet<string>;
  readonly idleFiber: Fiber.Fiber<unknown, unknown> | null;
  readonly pinnedSinceMs: number | null;
  /** Keyed by native thread: a fresh session leaves the replaced one to unload on its own timer. */
  readonly idleThreadUnloads: ReadonlyMap<ProviderThreadId, IdleThreadUnload>;
  // SCIENT-FORK:START — an idle unload's native close may still be pending when a handoff detaches.
  readonly idleUnloadedProviderThreads: ReadonlyMap<
    ThreadId,
    ReadonlyArray<OrchestrationV2ProviderThread>
  >;
  // SCIENT-FORK:END
  /** The machine's address each thread's connection was opened from, to notice that it is dead. */
  readonly internetAddressByThread: Map<ThreadId, string | undefined>;
  readonly backgroundTaskRuns: ReturnType<typeof makeBackgroundTaskRuns>;
  /** Scopes of the starts and rollbacks using this session, which do not count as busy turns. */
  readonly openScopes: Set<Scope.Scope>;
}

interface IdleThreadUnload {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly generation: number;
  readonly fiber: Fiber.Fiber<void, never> | null;
}

interface ClosingSessionEntry {
  entry: LiveSessionEntry;
  readonly reason: ProviderSessionReleaseReason;
  readonly operation: Fiber.Fiber<Exit.Exit<void, unknown>, never>;
  readonly firstRecordsAttempt: Deferred.Deferred<Exit.Exit<void, unknown>>;
  state: "pending" | "failed";
}

interface ReleaseEntryInput {
  readonly retireProcess?: boolean;
  readonly providerSessionId: ProviderSessionId;
  readonly reason: ProviderSessionReleaseReason;
  readonly detail?: string;
  /** The thread whose detach released the session; it is no longer attached. */
  readonly detachedThreadId?: ThreadId;
  readonly cancelIdleFiber?: boolean;
  readonly onlyIfIdleGeneration?: number;
  readonly keepIfBusyOtherThan?: OwnBusyTurns;
  readonly keepIf?: Effect.Effect<boolean>;
  readonly gracefulSubscribers?: boolean;
  readonly eventStreamCause?: Cause.Cause<ProviderAdapter.ProviderAdapterError>;
  readonly expectedRuntime?: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly onFirstRecordsAttempt?: (exit: Exit.Exit<void, unknown>) => Effect.Effect<void>;
}

interface SessionSubscriber {
  readonly queue: Queue.Queue<ProviderSessionEventSignal, Cause.Done>;
  readonly accept: ((event: ProviderAdapter.ProviderAdapterEvent) => boolean) | undefined;
  /** Resolves when the consumer closes its subscription, after storing what it took. */
  readonly closed: Deferred.Deferred<void>;
  consuming: boolean;
}

type ProviderSessionEventSignal =
  // SCIENT-FORK:START — subscribers also receive running-fork text snapshot batches.
  | { readonly type: "event"; readonly event: ProviderAdapter.ProviderAdapterV2InternalEvent }
  // SCIENT-FORK:END
  | {
      readonly type: "failure";
      readonly cause: Cause.Cause<ProviderAdapter.ProviderAdapterError>;
    };

export interface ProviderSessionManagerV2LayerOptions {
  readonly idleTimeoutMs?: number;
  readonly maxIdlePinMs?: number;
  readonly configureMcp?: boolean;
}

function releaseStatusFor(
  reason: ProviderSessionReleaseReason,
): OrchestrationV2ProviderSession["status"] {
  return reason === "runtime_error" ? "error" : "stopped";
}

function releasedRuntimeRequestStatusFor(
  reason: ProviderSessionReleaseReason,
): OrchestrationV2RuntimeRequest["status"] {
  return reason === "manual_shutdown" || reason === "server_shutdown" ? "cancelled" : "expired";
}

function sessionKey(providerSessionId: ProviderSessionId): string {
  return String(providerSessionId);
}

function sessionScopedArtifactThreadId(
  event: ProviderAdapter.ProviderAdapterEvent,
): ThreadId | undefined {
  switch (event.type) {
    case "provider_thread.updated":
      return event.sessionScoped === true
        ? (event.providerThread.appThreadId ?? undefined)
        : undefined;
    case "runtime_request.updated":
      return event.runtimeRequest.providerTurnId === null ? event.threadId : undefined;
    case "node.updated":
      return event.node.runId === null && event.node.runtimeRequestId !== null
        ? event.node.threadId
        : undefined;
    case "subagent.updated":
      return event.sessionScoped === true ? event.subagent.threadId : undefined;
    case "turn_item.updated":
      if (event.sessionScoped === true) return event.turnItem.threadId;
      return event.turnItem.runId === null &&
        (event.turnItem.type === "approval_request" || event.turnItem.type === "user_input_request")
        ? event.turnItem.threadId
        : undefined;
    default:
      return undefined;
  }
}

/**
 * The run each background task first appeared under. Adapters report lost work without its run,
 * often after clearing the stored roster that had it.
 */
function makeBackgroundTaskRuns() {
  const ordinalsByThread = new Map<ProviderThreadId, Map<string, number>>();
  return {
    remember: (providerThread: OrchestrationV2ProviderThread) => {
      const tasks = providerThread.pendingBackgroundTasks ?? [];
      if (tasks.length === 0) return;
      const ordinals = ordinalsByThread.get(providerThread.id) ?? new Map<string, number>();
      ordinalsByThread.set(providerThread.id, ordinals);
      for (const { taskId } of tasks) {
        const ordinal = ordinals.get(taskId) ?? providerThread.lastRunOrdinal;
        if (ordinal === null) continue;
        // Reinserting keeps listed tasks newest, so the cap drops only ended ones.
        ordinals.delete(taskId);
        ordinals.set(taskId, ordinal);
      }
      const limit = Math.max(MAX_BACKGROUND_TASK_OWNERS, tasks.length);
      for (const taskId of ordinals.keys()) {
        if (ordinals.size <= limit) break;
        ordinals.delete(taskId);
      }
    },
    ordinalOf: (providerThreadId: ProviderThreadId, taskId: string) =>
      ordinalsByThread.get(providerThreadId)?.get(taskId),
  };
}

function providerThreadRuntimeKey(
  providerThread: Parameters<
    ProviderAdapter.ProviderAdapterSessionRuntime["resumeThread"]
  >[0]["providerThread"],
): string {
  const nativeThreadRef = providerThread.nativeThreadRef;
  return nativeThreadRef === null
    ? String(providerThread.id)
    : `${nativeThreadRef.driver}:${nativeThreadRef.nativeId}`;
}

// SCIENT-FORK:START — fresh sessions can release many native threads before a detach; any release
// older than the last few has long closed, so only the most recent are re-joined.
const MAX_REMEMBERED_IDLE_RELEASES = 16;
// SCIENT-FORK:END

function isLoadKeyFor(
  loadKey: string | undefined,
  providerThread: Parameters<typeof providerThreadRuntimeKey>[0],
): boolean {
  return (
    loadKey === undefined ||
    (JSON.parse(loadKey) as { providerThread: string }).providerThread ===
      providerThreadRuntimeKey(providerThread)
  );
}

function providerThreadLoadKey(input: {
  readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly providerThread: Parameters<
    ProviderAdapter.ProviderAdapterSessionRuntime["resumeThread"]
  >[0]["providerThread"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy;
}): string {
  const modelSelection =
    input.modelSelection === undefined
      ? undefined
      : (input.runtime.normalizeThreadLoadModelSelection?.(input.modelSelection) ??
        input.modelSelection);
  return JSON.stringify({
    providerThreadId: input.providerThread.id,
    providerThread: providerThreadRuntimeKey(input.providerThread),
    modelSelection: modelSelection ?? null,
    runtimePolicy: input.runtimePolicy ?? null,
    // Redacted values serialize as a placeholder, so a changed token needs its own digest.
    environment: ProviderAdapter.runtimePolicyEnvironmentKey(input.runtimePolicy),
  });
}

export const layerWithOptions = (
  options: ProviderSessionManagerV2LayerOptions = {},
): Layer.Layer<
  ProviderSessionManagerV2,
  never,
  | CommandOutputHub.CommandOutputHub
  | EventSink.EventSinkV2
  | FileSystem.FileSystem
  | Path.Path
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | McpSessionRegistry.McpSessionRegistry
  | ProjectionStore.ProjectionStoreV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
  | ProviderRegistry.ProviderRegistry
  | ProviderInstallationGate.ProviderInstallationGate
  | ThreadCommandExecutor.ThreadCommandExecutor
  | AgentPullRequestEnds.AgentPullRequestEnds
  | ThreadViewers.ThreadViewers
> =>
  Layer.effect(
    ProviderSessionManagerV2,
    Effect.gen(function* () {
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
      // SCIENT-FORK:START — optional for server fixtures without Extensions.
      const pluginKeyBindings = yield* Effect.serviceOption(PluginKeyBindings);
      const pluginConfig = yield* Effect.serviceOption(ServerConfig);
      const pluginStdioFiles =
        Option.isSome(pluginConfig) && Option.isSome(pluginKeyBindings)
          ? yield* makePluginKeyStdioSessions(pluginConfig.value.secretsDir).pipe(Effect.orDie)
          : undefined;
      // SCIENT-FORK:END
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const prepareTextCache = yield* DocumentText.makeAttachmentTextPreparer();
      const mcpSessionRegistry = yield* McpSessionRegistry.McpSessionRegistry;
      // SCIENT-FORK:START — expiry and external/global credential revocation clear plugin secrets too.
      if (Option.isSome(pluginKeyBindings) && mcpSessionRegistry.onRevoke)
        yield* mcpSessionRegistry.onRevoke((id, reason) =>
          pluginKeyBindings.value.clearSession(id, reason === "expired"),
        );
      // SCIENT-FORK:END
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const agentPullRequestEnds = yield* AgentPullRequestEnds.AgentPullRequestEnds;
      // SCIENT-FORK:START — awareness names only the tools the session's list can show.
      const workspaceResolver = yield* Effect.serviceOption(WorkspaceBindingResolver);
      const awarenessManifest = (
        config: Pick<McpProviderSessionConfig, "threadId" | "environmentId">,
        grants: ReadonlySet<string>,
      ) =>
        Option.isNone(workspaceResolver)
          ? Effect.succeed(grants)
          : threadWorkspaceVerified(config.threadId, config.environmentId).pipe(
              Effect.provideService(WorkspaceBindingResolver, workspaceResolver.value),
              Effect.map((verified) => scientAwarenessManifest(grants, verified)),
            );
      // SCIENT-FORK:END
      /** Unreadable settings must preserve explicit browser-access opt-outs. */
      const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
      const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
      // SCIENT-FORK:START Scient Extensions connector delivery (optional services)
      const connectorDelivery = yield* ConnectorSessionDelivery.make;
      // SCIENT-FORK:END
      const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
      const withEnvironmentReferences = Effect.fn(
        "ProviderSessionManagerV2.withEnvironmentReferences",
      )(function* (threadId: ThreadId, tools: McpProviderSessionTools) {
        const names = environmentReferenceNames(tools.servers);
        if (names.length === 0) return tools;
        const environment = yield* HostProcess.Environment;
        // Read each time, so a token rotated in the shell profile reaches the next session.
        const unset = names.filter((name) => environment[name] === undefined);
        const shell: Partial<Record<string, string>> =
          unset.length === 0 || Option.isNone(spawner)
            ? {}
            : yield* readLoginShellVariables(unset).pipe(
                Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner.value),
              );
        const expanded = expandEnvironmentReferences(
          tools.servers,
          (name) => environment[name] ?? shell[name],
        );
        if (expanded.missing.length > 0) {
          yield* Effect.logWarning("Left out MCP servers whose environment variables aren't set.", {
            threadId,
            missing: expanded.missing,
          });
        }
        return agentTools(expanded.servers, tools.disabledSkills, tools.disabledAgentMcpServers);
      });
      const eventSink = yield* EventSink.EventSinkV2;
      const commandOutput = yield* CommandOutputHub.CommandOutputHub;
      const promptSuggestionStore = yield* SubscriptionRef.make<
        ReadonlyMap<ThreadId, NonNullable<OrchestrationV2PromptSuggestion>>
      >(new Map());
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const threadViewers = yield* ThreadViewers.ThreadViewers;
      const agentScope = yield* AgentScope;
      const internetAddress = yield* HostProcess.InternetAddress;
      const networkInterfaces = yield* HostProcess.NetworkInterfaces;
      const portDiscovery = yield* Effect.serviceOption(PortScanner.PortDiscovery);
      const hasListeningAgentServerFor = (
        threadIds: ReadonlySet<ThreadId>,
        sessionId: ProviderSessionId,
        loadId?: string,
      ) =>
        Option.isNone(portDiscovery) || threadIds.size === 0
          ? Effect.succeed(false)
          : portDiscovery.value
              .hasAgentServerForThreads(threadIds, { sessionId, loadId })
              .pipe(Effect.catchCause(() => Effect.succeed(false)));
      const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
      // Read live: Codex per turn (its shared session outlives a toggle), Claude per query.
      // Unreadable settings keep it off.
      const promptSuggestionsEnabled = Option.isNone(serverSettings)
        ? Effect.succeed(false)
        : serverSettings.value.getSettings.pipe(
            Effect.map((settings) => settings.promptSuggestionsEnabled),
            Effect.orElseSucceed(() => false),
          );
      // Labs flag, read live: Codex picks it up when a thread loads, the others at once.
      const backgroundCompactionEnabled = Option.isNone(serverSettings)
        ? Effect.succeed(false)
        : serverSettings.value.getSettings.pipe(
            Effect.map((settings) => settings.backgroundCompactionEnabled),
            Effect.orElseSucceed(() => false),
          );
      // Read per turn, so the feedback instruction follows the setting without a restart.
      const agentFeedbackMode = Option.isNone(serverSettings)
        ? Effect.succeed("off" as const)
        : serverSettings.value.getSettings.pipe(
            Effect.map((settings) => settings.agentFeedback.mode),
            Effect.orElseSucceed(() => "off" as const),
          );
      const mcpProjectFor = (settings: ServerSettingsValue, thread: OrchestrationV2AppThread) => ({
        id: thread.projectId,
        servers: new Set(
          Object.entries(
            settings.projectSettingsOverrides[thread.projectId]?.mcpServers ?? {},
          ).flatMap(([name, config]) => (config.transport ? [name] : [])),
        ),
        toolOverrides: thread.toolOverrides,
      });
      const agentAccessSettings = Effect.fn("ProviderSessionManagerV2.agentAccessSettings")(
        function* (threadId: ThreadId) {
          if (Option.isNone(serverSettings))
            return {
              mcpProject: undefined,
              browser: true,
              device: false,
              tools: EMPTY_MCP_PROVIDER_SESSION_TOOLS,
            };
          let settingsRead: ServerSettingsValue | undefined;
          return yield* Effect.gen(function* () {
            const settings = yield* serverSettings.value.getSettings;
            settingsRead = settings;
            const thread = yield* projectionStore.getThread(threadId);
            const mcp = {
              mcpProject: mcpProjectFor(settings, thread),
              tools: resolveAgentTools(settings, thread.projectId, thread.toolOverrides),
            };
            const entries = Object.values(settings.projectSettingsOverrides);
            const browserOverridden = entries.some(
              (entry) => entry.enableAgentBrowserAccess !== undefined,
            );
            const deviceOverridden = entries.some(
              (entry) => entry.enableAgentDeviceAccess !== undefined,
            );
            if (browserOverridden || deviceOverridden) {
              const project = Option.isSome(projectService)
                ? yield* projectService.value.getById(thread.projectId)
                : Option.none();
              if (Option.isNone(project))
                return {
                  // Tool settings are keyed by id, so they apply without the project.
                  ...mcp,
                  browser: browserOverridden ? false : settings.enableAgentBrowserAccess,
                  device:
                    settings.enableDeviceSupport &&
                    !deviceOverridden &&
                    settings.enableAgentDeviceAccess,
                };
            }
            const effective = resolveProjectSettings(settings, thread.projectId).settings;
            return {
              ...mcp,
              browser: effective.enableAgentBrowserAccess,
              device: settings.enableDeviceSupport && effective.enableAgentDeviceAccess,
            };
          }).pipe(
            Effect.catch((cause) =>
              Effect.gen(function* () {
                yield* Effect.logWarning(
                  "Could not resolve agent access; withholding browser, device and user MCP servers.",
                  { threadId, cause },
                );
                // Servers can be withheld, but skills and the agent's own servers belong to the
                // provider: every one still known to be off stays off.
                const lastTools = (yield* mcpSessions.read(threadId))?.tools;
                const lastKnown = lastTools?.disabledSkills ?? [];
                // The agent's own servers turned off don't depend on the project or thread.
                const serversOff =
                  settingsRead === undefined
                    ? lastTools?.disabledAgentMcpServers
                    : resolveAgentTools(settingsRead, null).disabledAgentMcpServers;
                const threadOff = yield* projectionStore.getThread(threadId).pipe(
                  Effect.map((thread) =>
                    Object.entries(thread.toolOverrides?.skills ?? {}).flatMap(([name, on]) =>
                      on ? [] : [name],
                    ),
                  ),
                  Effect.orElseSucceed(() => []),
                );
                return {
                  browser: false,
                  device: false,
                  mcpProject: undefined,
                  tools: agentTools([], [...lastKnown, ...threadOff], serversOff),
                };
              }),
            ),
          );
        },
      );
      const layerScope = yield* Effect.scope;
      const logReleaseFailure = (providerSessionId: ProviderSessionId) =>
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.driver-session.release-failed", {
            providerSessionId,
            cause,
          }),
        );
      const observeLateScopeClose = (
        closing: Fiber.Fiber<Exit.Exit<void, never>, never>,
        context: { readonly providerSessionId?: ProviderSessionId; readonly reason: string },
      ) =>
        Fiber.join(closing).pipe(
          Effect.flatMap((exit) =>
            Exit.isFailure(exit)
              ? Effect.logWarning("orchestration-v2.provider-session-scope-close-failed", {
                  ...context,
                  cause: exit.cause,
                })
              : Effect.logInfo(
                  "orchestration-v2.provider-session-scope-close-completed-late",
                  context,
                ),
          ),
          Effect.forkDetach,
        );
      const closeScopeWithin = Effect.fn("ProviderSessionManager.closeScopeWithin")(function* (
        scope: Scope.Closeable,
        context: { readonly providerSessionId?: ProviderSessionId; readonly reason: string },
      ) {
        const closing = yield* Scope.close(scope, Exit.void).pipe(
          Effect.exit,
          Effect.forkDetach({ startImmediately: true }),
        );
        const result = yield* Fiber.join(closing).pipe(
          Effect.timeoutOption(RELEASE_SCOPE_CLOSE_TIMEOUT_MS),
        );
        if (Option.isNone(result)) {
          yield* Effect.logWarning("orchestration-v2.provider-session-scope-close-timeout", {
            ...context,
            timeoutMs: RELEASE_SCOPE_CLOSE_TIMEOUT_MS,
          });
          yield* observeLateScopeClose(closing, context);
          return;
        }
        if (Exit.isFailure(result.value)) return yield* Effect.failCause(result.value.cause);
      });

      // Group signals stop providers before restart capture; drop post-signal events so recovery owns that state.
      const shutdownSignal = { received: false };
      const onShutdownSignal = () => {
        shutdownSignal.received = true;
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          process.on("SIGINT", onShutdownSignal);
          process.on("SIGTERM", onShutdownSignal);
        }),
        () =>
          Effect.sync(() => {
            process.off("SIGINT", onShutdownSignal);
            process.off("SIGTERM", onShutdownSignal);
          }),
      );
      const sessions = yield* Ref.make(new Map<string, LiveSessionEntry>());
      const releaseCleanups = yield* FiberSet.make();
      const releasingRuntimes = new WeakSet<ProviderAdapter.ProviderAdapterSessionRuntime>();
      // SCIENT-FORK:START — running-fork text capture owners live in their owned module.
      const textSnapshotRegistry = yield* makeProviderTextSnapshots({
        sessions,
        sessionKey,
        releasingRuntimes,
      });
      // SCIENT-FORK:END

      // The same exact owner survives logical removal, timeout and failed scope
      // close. It has no execution rights; retries join its original operation.
      const closingSessions = new Map<string, ClosingSessionEntry>();
      // SCIENT-FORK:START — Pi session files admit one native writer per process scope.
      const { closeOwnedScope: closePiScope, claimPiFile } = makePiSessionFileLeases({
        fileSystem,
        path,
      });
      const ownedScopeCloses = new WeakMap<
        Scope.Closeable,
        Fiber.Fiber<Exit.Exit<void, never>, never>
      >();
      const parentScopeOwners = new WeakMap<
        Scope.Closeable,
        { readonly scope: Scope.Closeable; retiring: boolean; closed: boolean }
      >();
      // Scope.close marks a scope closed before its finalizers finish. All exact
      // owners must join the same physical close before releasing Pi file leases.
      const closeOwnedScope = (scope: Scope.Closeable) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            let closing = ownedScopeCloses.get(scope);
            if (closing === undefined) {
              closing = yield* closePiScope(scope).pipe(
                Effect.onExit((exit) =>
                  Effect.suspend(() => {
                    const owner = parentScopeOwners.get(scope);
                    if (Exit.isFailure(exit) || owner === undefined) return Effect.void;
                    owner.closed = true;
                    return Scope.close(owner.scope, Exit.void);
                  }),
                ),
                Effect.exit,
                Effect.forkDetach({ startImmediately: true }),
              );
              ownedScopeCloses.set(scope, closing);
            }
            const result = yield* restore(Fiber.join(closing));
            if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
          }),
        );
      // SCIENT-FORK:END
      const nextSubscriberId = yield* Ref.make(0);
      const sessionOpen = yield* KeyedLock.make<ProviderSessionId>();
      const openGenerations = yield* Ref.make(0);
      /** Kept until the latest open records its release, so an older release still sees it was replaced. */
      const latestOpenGeneration = new Map<string, number>();
      const threadAttachment = yield* KeyedLock.make<string>();
      const threadAttachmentKey = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) => `${input.providerSessionId}\u0000${input.threadId}`;
      const isViewed = (entry: LiveSessionEntry, providerThreadId?: ProviderThreadId) => {
        if (providerThreadId === undefined) {
          return [...entry.loadedProviderThreadKeyByThread.keys()].some(threadViewers.isViewed);
        }
        const pending = entry.idleThreadUnloads.get(providerThreadId);
        if (pending === undefined || !threadViewers.isViewed(pending.threadId)) return false;
        // A fresh start can leave several native threads attached to the same app thread.
        const loaded = entry.loadedProviderThreadKeyByThread.get(pending.threadId);
        return loaded !== undefined && isLoadKeyFor(loaded, pending.providerThread);
      };
      const checkWhenIdle = Effect.fnUntraced(function* (
        runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
        check: Effect.Effect<void | "retry">,
        providerThreadId?: ProviderThreadId,
        requestIdleRelease?: Deferred.Deferred<void>,
      ) {
        const override = options.idleTimeoutMs ?? runtime.idleTimeoutMs;
        const canResume =
          runtime.canResumeAfterRestart ??
          runtime.providerSession.capabilities.turns.supportsNativeResume === true;
        const timeout = Math.max(
          1,
          override ?? (canResume ? DEFAULT_IDLE_TIMEOUT_MS : NO_RESUME_IDLE_TIMEOUT_MS),
        );
        const startedAt =
          override === undefined && canResume ? yield* Clock.currentTimeMillis : undefined;
        const wait = Effect.gen(function* () {
          yield* Effect.sleep(Duration.millis(timeout));
          while (true) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(runtime.providerSessionId));
            if (entry?.runtime !== runtime) return false;
            const policy = entry.viewedIdlePolicy;
            if (startedAt === undefined || !policy || !isViewed(entry, providerThreadId)) break;
            // A requested update closes this process anyway, so a viewer no longer keeps it warm.
            if (requestIdleRelease && (yield* Deferred.isDone(requestIdleRelease))) break;
            const remaining = startedAt + policy.timeoutMs - (yield* Clock.currentTimeMillis);
            if (remaining <= 0) break;
            const invalidated = yield* policy.invalidated.pipe(
              Effect.timeoutOption(Math.min(timeout, remaining)),
            );
            if (Option.isSome(invalidated)) break;
          }
          return true;
        });
        let update = requestIdleRelease;
        do {
          const ready =
            update === undefined
              ? yield* wait
              : yield* Effect.raceFirst(
                  wait,
                  Deferred.await(update).pipe(Effect.as("update" as const)),
                );
          if (!ready) return;
          // Keep listening across timer retries, but consume the update only once while pinned.
          if (ready === "update") update = undefined;
        } while ((yield* check) === "retry");
      });
      const readDelegatedTaskWait = Effect.fn("ProviderSessionManager.readDelegatedTaskWait")(
        function* (threadId: ThreadId) {
          const { thread, subagents } = yield* projectionStore.getThreadRecords(
            threadId,
            ["subagents"],
            { subagentStatuses: ACTIVE_SUBAGENT_STATUSES },
          );
          const runIds = subagents.flatMap((task) =>
            task.origin === "app_owned" && task.runId !== null ? [task.runId] : [],
          );
          if (runIds.length === 0) return { thread, waiting: false };
          const { runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], { runIds });
          return { thread, waiting: delegatedTaskWillWake({ thread, runs, subagents }) };
        },
      );
      const maxIdlePinMs = Math.max(0, options.maxIdlePinMs ?? DEFAULT_MAX_IDLE_PIN_MS);
      interface PreparedMcpCredential {
        readonly mcpCredentialId: string | undefined;
        readonly issued: boolean;
      }
      /** ACP and OpenCode consume credentials during openSession; reserve them against revocation until publication. */
      const mcpCredentialReservations = new Map<
        string,
        { readonly count: number; readonly revocationPending: boolean }
      >();
      const mcpReservationKey = (threadId: ThreadId, mcpCredentialId: string) =>
        `${threadId}\0${mcpCredentialId}`;
      const reserveMcpCredential = (threadId: ThreadId, mcpCredentialId: string) => {
        const key = mcpReservationKey(threadId, mcpCredentialId);
        const existing = mcpCredentialReservations.get(key);
        mcpCredentialReservations.set(key, {
          count: (existing?.count ?? 0) + 1,
          revocationPending: existing?.revocationPending ?? false,
        });
      };
      const dropMcpCredentialReservation = (threadId: ThreadId, mcpCredentialId: string) => {
        const key = mcpReservationKey(threadId, mcpCredentialId);
        const existing = mcpCredentialReservations.get(key);
        if (existing === undefined) return;
        const count = Math.max(0, existing.count - 1);
        if (count === 0 && !existing.revocationPending) {
          mcpCredentialReservations.delete(key);
        } else {
          mcpCredentialReservations.set(key, { ...existing, count });
        }
      };
      const isMcpCredentialReserved = (threadId: ThreadId, credentialId: string) =>
        (mcpCredentialReservations.get(mcpReservationKey(threadId, credentialId))?.count ?? 0) > 0;
      const mcpGateway = yield* Effect.serviceOption(McpGateway.McpGateway);
      const commandRelay = yield* Effect.serviceOption(CommandRelay.CommandRelay);
      // SCIENT-FORK:START — one connector broker, even after the gateway left Labs.
      const mcpGatewayEnabled = SCIENT_MCP_GATEWAY_ENABLED;
      // SCIENT-FORK:END
      const routeThroughGateway = Effect.fn("ProviderSessionManagerV2.routeThroughGateway")(
        function* (credential: McpProviderSessionConfig, tools: McpProviderSessionTools) {
          if (Option.isNone(mcpGateway)) return tools;
          return yield* mcpGateway.value.route({
            enabled: mcpGatewayEnabled,
            providerInstanceId: credential.providerInstanceId,
            threadId: credential.threadId,
            credentialId: credential.providerSessionId,
            endpoint: credential.endpoint,
            authorizationHeader: credential.authorizationHeader,
            tools,
          });
        },
      );
      const mcpPrepareLock = yield* KeyedLock.make<ThreadId>();
      const gatewayHooks = (threadId: ThreadId, fingerprint: string | undefined) => {
        if (Option.isNone(mcpGateway)) return {};
        const refreshGatewayTools = Effect.fn("ProviderSessionManagerV2.refreshGatewayTools")(
          function* (
            thread: OrchestrationV2AppThread,
          ): Effect.fn.Return<McpProviderSessionConfig | undefined> {
            const session = yield* mcpSessions.read(threadId);
            if (!session || Option.isNone(serverSettings)) return session;
            const settings = yield* serverSettings.value.getSettings.pipe(
              Effect.orElseSucceed(() => undefined),
            );
            if (!mcpGatewayEnabled || settings === undefined) return session;
            const configured = resolveAgentTools(settings, thread.projectId, thread.toolOverrides);
            // Compare before shell expansion and OAuth routing so unchanged turns do neither.
            if (configured.fingerprint === fingerprint) return session;
            const tools = yield* withEnvironmentReferences(threadId, configured);
            const updated = {
              ...session,
              mcpProject: mcpProjectFor(settings, thread),
              ...gatewayHooks(threadId, configured.fingerprint),
              tools: yield* routeThroughGateway(session, tools),
            };
            yield* mcpSessions.set(updated);
            return updated;
          },
          (effect) => mcpPrepareLock.withLock(threadId, effect),
        );
        return {
          gatewaySignInRequired: (server: string) =>
            mcpGateway.value.signInRequired(threadId, server),
          refreshGatewayTools,
          ...(mcpGatewayEnabled && Option.isSome(commandRelay)
            ? { relayCommands: commandRelay.value.relay }
            : {}),
        };
      };
      /** Serialize prepares per thread so concurrent rotations cannot revoke each other's credentials. */
      const prepareMcpSession = (
        threadId: ThreadId,
        providerInstanceId: ProviderInstanceId,
        adapter: Pick<ProviderAdapter.ProviderAdapter["Service"], "driver" | "mcpSessionInjection">,
        // SCIENT-FORK:START Scient Extensions: receipts name sessions without a credential.
        providerSessionId: ProviderSessionId,
        cwd?: string | null,
        // SCIENT-FORK:END
      ): Effect.Effect<PreparedMcpCredential> =>
        mcpPrepareLock.withLock(
          threadId,
          Effect.gen(function* () {
            // SCIENT-FORK:START Scient Extensions connector delivery
            const planConnectors = (
              mcpInjection: boolean,
              settingsTools?: McpProviderSessionTools,
              pluginKeyHttp?: ConnectorSessionDelivery.PluginKeyHttpConnectors,
            ) =>
              connectorDelivery.plan({
                driver: adapter.driver,
                mcpInjection,
                cwd,
                // A failed lookup (null) cannot be treated as a projectless chat (undefined).
                // Even an all-project connector may be excluded by a project account choice.
                projectId: projectionStore.getThread(threadId).pipe(
                  Effect.map((thread) => thread.projectId),
                  Effect.catch((cause) =>
                    Effect.logWarning(
                      "Could not resolve the thread’s project. Skipping connector delivery.",
                      { threadId, cause },
                    ).pipe(Effect.as(null)),
                  ),
                ),
                provider: providerRegistry.getProviders.pipe(
                  Effect.map((providers) =>
                    providers.find((snapshot) => snapshot.instanceId === providerInstanceId),
                  ),
                ),
                providerInstanceId,
                settingsServers: settingsTools?.servers ?? [],
                ...(pluginKeyHttp === undefined ? {} : { pluginKeyHttp }),
              });
            // SCIENT-FORK:END
            if (options.configureMcp === false || adapter.mcpSessionInjection !== true) {
              const configured = yield* mcpSessions.read(threadId);
              if (configured !== undefined) {
                const reservation = mcpCredentialReservations.get(
                  mcpReservationKey(threadId, configured.providerSessionId),
                );
                const owned = [...(yield* Ref.get(sessions)).values()].some(
                  (entry) =>
                    entry.mcpCredentialIdByThread.get(threadId) === configured.providerSessionId,
                );
                // No injection channel is not authority to revoke a predecessor.
                if ((reservation?.count ?? 0) === 0 && !owned) {
                  yield* clearMcpSession(threadId, configured.providerSessionId);
                }
              }
              // SCIENT-FORK:START Scient Extensions: this session receives no connector;
              // replace any receipt left by an earlier, injected session.
              yield* connectorDelivery.record({
                threadId,
                providerInstanceId,
                providerSessionId,
                issuedAtMillis: yield* Clock.currentTimeMillis,
                plan: yield* planConnectors(false),
              });
              // SCIENT-FORK:END
              return { mcpCredentialId: undefined, issued: false };
            }
            // Live providers build MCP clients once; reuse credentials across workspace handoffs.
            const {
              mcpProject,
              browser: browserToolsAvailable,
              device: deviceToolsAvailable,
              tools: configured,
            } = yield* agentAccessSettings(threadId);
            const routedFingerprint = mcpGatewayEnabled ? configured.fingerprint : undefined;
            const tools = yield* withEnvironmentReferences(threadId, configured);
            const capabilities = new Set<import("../mcp/McpInvocationContext.ts").McpCapability>([
              "orchestration",
              "worktree",
              "pull-requests",
              "issues",
              "documents:build",
              "compute",
              "transcription",
              // SCIENT-FORK:START — project podcasts; narration may use a cloud voice the user set up.
              "podcasts:read",
              "podcasts:write",
              "podcasts:narrate",
              // SCIENT-FORK:END
              "sources:read",
              "sources:write",
              // SCIENT-FORK:START — every agent can save the user's own skills.
              "skills:write",
              // SCIENT-FORK:END
              "threads:read",
              // SCIENT-FORK:START — WhatsApp tools; each call fails until the user links WhatsApp.
              "whatsapp",
              // SCIENT-FORK:END
            ]);
            if (scientSkillDeliveryForProvider(adapter.driver) === "mcp")
              capabilities.add("skills:read");
            if (browserToolsAvailable) capabilities.add("preview");
            if (deviceToolsAvailable) capabilities.add("device");
            // SCIENT-FORK:START — Scient Accounts: all provider sessions can use user-granted accounts.
            capabilities.add("accounts");
            // SCIENT-FORK:END
            // SCIENT-FORK:START Scient Extensions connector delivery
            // Scient Agent loads the Codex plugins Codex keeps out of its config.toml from this list.
            const codexRemotePlugins =
              adapter.driver === "scient"
                ? yield* scientAgentCodexRemotePlugins(providerRegistry, providerInstanceId)
                : [];
            const routing = yield* Effect.serviceOption(AgentPluginRouting);
            const agentPluginHooks =
              adapter.driver === "scient" && Option.isSome(routing)
                ? yield* routing.value.plan(
                    providerRegistry.getProviders.pipe(
                      Effect.map((providers) =>
                        providers.find((item) => item.instanceId === providerInstanceId),
                      ),
                    ),
                  )
                : undefined;
            // Key-bearing native servers stay suppressed until Scient supplies them.
            const pluginKeyPolicies = Option.isSome(pluginKeyBindings)
              ? yield* preparePluginKeyStartup(
                  providerRegistry,
                  providerInstanceId,
                  cwd ?? undefined,
                )
              : [];
            const pluginStdio =
              Option.isSome(pluginKeyBindings) && pluginStdioFiles
                ? yield* preparePluginKeyStdio(providerRegistry, pluginKeyBindings.value, {
                    agent: providerInstanceId,
                    policies: pluginKeyPolicies,
                    projectId: yield* projectionStore.getThread(threadId).pipe(
                      Effect.map((thread) => thread.projectId),
                      Effect.orElseSucceed(() => undefined),
                    ),
                  }).pipe(
                    orStartWithoutPluginKeys("Starting without plugin keys for local servers.", []),
                  )
                : [];
            const pluginHttpRuntime = yield* Effect.serviceOption(ConnectorRuntime);
            const pluginHttp =
              Option.isSome(pluginKeyBindings) && Option.isSome(pluginHttpRuntime)
                ? yield* preparePluginKeyHttpDelivery(
                    providerRegistry,
                    pluginHttpRuntime.value,
                    pluginKeyBindings.value,
                    {
                      agent: providerInstanceId,
                      cwd: cwd ?? undefined,
                      policies: pluginKeyPolicies,
                      projectId: yield* projectionStore.getThread(threadId).pipe(
                        Effect.map((thread) => thread.projectId),
                        Effect.orElseSucceed(() => undefined),
                      ),
                    },
                  ).pipe(
                    orStartWithoutPluginKeys("Starting without plugin keys for remote servers.", {
                      connectors: [],
                      serverNames: {},
                    }),
                  )
                : { connectors: [], serverNames: {} };
            // Other Scient grants are appended above, before connector delivery is planned.
            const connectorPlan = yield* planConnectors(true, tools, pluginHttp);
            // SCIENT-FORK:END
            const subagent = yield* projectionStore.getThread(threadId).pipe(
              Effect.map((thread) => thread.lineage.relationshipToParent === "subagent"),
              Effect.orElseSucceed(() => false),
            );
            const backgroundWait = yield* registry.get(providerInstanceId).pipe(
              Effect.flatMap((registered) => registered.getCapabilities()),
              Effect.map((registered) => registered.tools.supportsBackgroundWait === true),
              Effect.option,
            );
            if (Option.getOrElse(backgroundWait, () => false)) {
              capabilities.add("background-wait");
            }
            const existing = yield* mcpSessions.read(threadId);
            if (existing !== undefined) {
              // Reserve before async validation so release cannot revoke between validation and reservation.
              reserveMcpCredential(threadId, existing.providerSessionId);
              const rawToken = existing.authorizationHeader.replace(/^Bearer\s+/, "");
              const resolved = yield* mcpSessionRegistry
                .resolve(rawToken)
                .pipe(
                  Effect.onInterrupt(() =>
                    Effect.sync(() =>
                      dropMcpCredentialReservation(threadId, existing.providerSessionId),
                    ),
                  ),
                );
              // A failed capability read cannot tell that the live credential is wrong, so a reused
              // credential keeps its grant. One issued instead never gets it from the old credential.
              const expected =
                Option.isNone(backgroundWait) && resolved?.capabilities.has("background-wait")
                  ? new Set([...capabilities, "background-wait" as const])
                  : capabilities;
              if (
                resolved !== undefined &&
                resolved.thread.threadId === threadId &&
                resolved.thread.providerInstanceId === providerInstanceId &&
                // A credential issued while the lineage read failed is replaced once it works.
                (resolved.thread.subagent === true) === subagent &&
                // Reuse binds the whole explicit policy, including owned Scient operations.
                resolved.capabilities.size === expected.size &&
                (!expected.has("skills:read") || resolved.skillScope !== undefined) &&
                // SCIENT-FORK:START — do not reuse a credential with stale plugin startup policy.
                // Reissue stdio snapshots; unavailable accounts cannot reuse old delivery.
                !existing.pluginKeyStdioServers?.length &&
                pluginStdio.length === 0 &&
                samePluginKeyPolicies(existing.pluginKeyPolicies, pluginKeyPolicies) &&
                // SCIENT-FORK:END
                // SCIENT-FORK:START Scient Extensions: a changed connector set re-issues.
                [...expected].every((capability) => resolved.capabilities.has(capability)) &&
                ConnectorSessionDelivery.sameDeliveredConnectors(
                  existing.connectors,
                  resolved.connectorIds,
                  connectorPlan.delivered,
                )
                // SCIENT-FORK:END
              ) {
                // SCIENT-FORK:START Scient Extensions delivery receipt. The
                // reservation is handed to the caller only on success.
                yield* connectorDelivery
                  .record({
                    threadId,
                    providerInstanceId,
                    providerSessionId: existing.providerSessionId,
                    issuedAtMillis: resolved.issuedAt,
                    plan: connectorPlan,
                    // The credential's latest registration outcome still holds.
                    registration: existing.beginConnectorRegistration,
                  })
                  .pipe(
                    Effect.onError(() =>
                      Effect.sync(() =>
                        dropMcpCredentialReservation(threadId, existing.providerSessionId),
                      ),
                    ),
                  );
                // SCIENT-FORK:END
                // SCIENT-FORK:START — a project verified or lost since issuance updates the text.
                const manifest = yield* awarenessManifest(existing, expected);
                // Routing reads the secret store, so an interruption before the caller gets the
                // credential releases the reservation, as during resolution.
                yield* Effect.gen(function* () {
                  yield* mcpSessions.set({
                    ...existing,
                    mcpProject,
                    ...gatewayHooks(threadId, routedFingerprint),
                    capabilities: manifest,
                    // SCIENT-FORK:START Scient Extensions: follows the settings servers sent now.
                    httpSettingsSameServiceConnectors:
                      connectorPlan.httpSettingsSameServiceConnectors ?? [],
                    // The agent process this session starts reads the list Codex has now.
                    codexRemotePlugins,
                    agentPluginHooks,
                    // SCIENT-FORK:END
                    tools: yield* routeThroughGateway(existing, tools),
                  });
                }).pipe(
                  Effect.onInterrupt(() =>
                    Effect.sync(() =>
                      dropMcpCredentialReservation(threadId, existing.providerSessionId),
                    ),
                  ),
                );
                // SCIENT-FORK:END
                return { mcpCredentialId: existing.providerSessionId, issued: false };
              }
              dropMcpCredentialReservation(threadId, existing.providerSessionId);
            }
            // SCIENT-FORK:START — release plugin keys with the exact MCP credential.
            if (existing && Option.isSome(pluginKeyBindings))
              yield* pluginKeyBindings.value.clearSession(existing.providerSessionId);
            // SCIENT-FORK:END
            if (existing && pluginStdioFiles)
              yield* pluginStdioFiles.clear(existing.providerSessionId).pipe(Effect.orDie);
            // The old bearer's gateway routes end with it, before routing the new one can be
            // interrupted, so its open relays don't outlive the revocation.
            yield* mcpSessionRegistry
              .revokeThread(threadId)
              .pipe(
                Effect.andThen(
                  Option.isSome(mcpGateway) ? mcpGateway.value.forgetThread(threadId) : Effect.void,
                ),
                Effect.uninterruptible,
              );
            const credential = yield* mcpSessionRegistry.issue({
              threadId,
              providerInstanceId,
              browserToolsAvailable,
              capabilities,
              subagent,
              ...(capabilities.has("skills:read")
                ? {
                    skillScope: {
                      catalog: { status: "pending" as const },
                      releases: new Map(),
                      skills: [],
                    },
                  }
                : {}),
              // SCIENT-FORK:START Scient Extensions connector delivery
              connectors: connectorPlan.delivered,
            });
            // Failed or interrupted issuance removes launcher files before handing off ownership.
            return yield* Effect.gen(function* () {
              const pluginKeyStdioServers = pluginStdioFiles
                ? yield* pluginStdioFiles
                    .write(threadId, credential.config.providerSessionId, pluginStdio)
                    .pipe(
                      Effect.onError(() =>
                        mcpSessionRegistry.revokeProviderSession(
                          credential.config.providerSessionId,
                        ),
                      ),
                      Effect.orDie,
                    )
                : [];
              // Adapters amend this runtime's receipts.
              yield* mcpSessions.set({
                ...credential.config,
                subagent,
                mcpProject,
                ...gatewayHooks(threadId, routedFingerprint),
                tools: yield* routeThroughGateway(credential.config, tools),
                hasPendingWake: Effect.gen(function* () {
                  // Before the watches: a command gone from here has already ended its watch.
                  const agentEnds = [
                    ...(agentPullRequestEnds.byThread.get(threadId)?.values() ?? []),
                  ];
                  const { thread, waiting } = yield* readDelegatedTaskWait(threadId);
                  if (waiting) return true;
                  if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
                  const watches = threadPullRequestsOf(thread).flatMap((link) =>
                    link.watch !== undefined &&
                    pullRequestWatchWillWake(link) &&
                    !agentEnds.some((end) => AgentPullRequestEnds.endsPullRequest(end, link.number))
                      ? [link.watch]
                      : [],
                  );
                  if (watches.length === 0) return false;
                  const { runs, providerThreads } = yield* projectionStore.getThreadRecords(
                    threadId,
                    ["runs", "providerThreads"],
                    {
                      latestStartedRunOnly: true,
                      providerThreadIds:
                        thread.activeProviderThreadId === null
                          ? []
                          : [thread.activeProviderThreadId],
                    },
                  );
                  // A goal can span several runs, so its own start decides when the provider reports it.
                  const goalStartedAt = providerThreads[0]?.goal?.startedAt;
                  const runStartedAt = runs[0]?.startedAt;
                  const since =
                    goalStartedAt !== undefined
                      ? Date.parse(goalStartedAt)
                      : runStartedAt == null
                        ? undefined
                        : DateTime.toEpochMillis(runStartedAt);
                  return (
                    since !== undefined &&
                    watches.some((watch) => watchRequestedSince(watch, since))
                  );
                }).pipe(Effect.orElseSucceed(() => false)),
                capabilities: yield* awarenessManifest(
                  credential.config,
                  credential.config.capabilities,
                ),
                ...(pluginKeyPolicies.length ? { pluginKeyPolicies } : {}),
                ...(codexRemotePlugins.length ? { codexRemotePlugins } : {}),
                agentPluginHooks,
                ...(pluginKeyStdioServers.length ? { pluginKeyStdioServers } : {}),
                ...(pluginHttp.connectors.length
                  ? { pluginKeyServerNames: pluginHttp.serverNames }
                  : {}),
                ...(connectorPlan.httpSettingsSameServiceConnectors?.length
                  ? {
                      httpSettingsSameServiceConnectors:
                        connectorPlan.httpSettingsSameServiceConnectors,
                    }
                  : {}),
                ...(credential.config.connectors.length === 0
                  ? {}
                  : {
                      beginConnectorRegistration: connectorDelivery.registrationTrackerFor({
                        threadId,
                        providerSessionId: credential.config.providerSessionId,
                      }),
                    }),
              });
              // SCIENT-FORK:END
              // SCIENT-FORK:START Scient Extensions delivery receipt, recorded before the
              // reservation: a failed or interrupted write revokes the unowned new credential.
              yield* connectorDelivery
                .record({
                  threadId,
                  providerInstanceId,
                  providerSessionId: credential.config.providerSessionId,
                  issuedAtMillis: yield* Clock.currentTimeMillis,
                  plan: connectorPlan,
                })
                .pipe(
                  Effect.onError(() =>
                    clearMcpSession(threadId, credential.config.providerSessionId),
                  ),
                );
              // SCIENT-FORK:END
              reserveMcpCredential(threadId, credential.config.providerSessionId);
              return { mcpCredentialId: credential.config.providerSessionId, issued: true };
            }).pipe(
              Effect.onError(() => clearMcpSession(threadId, credential.config.providerSessionId)),
            );
          }),
        );
      /**
       * Every caller holds mcpPrepareLock across the service read and clear.
       */
      const clearMcpSession = (threadId: ThreadId, mcpCredentialId?: string) =>
        mcpCredentialId === undefined
          ? mcpSessionRegistry.revokeThread(threadId).pipe(
              Effect.tap(() =>
                Effect.gen(function* () {
                  const session = yield* mcpSessions.read(threadId);
                  // SCIENT-FORK:START — no cached plugin key outlives its credential.
                  if (session && Option.isSome(pluginKeyBindings))
                    yield* pluginKeyBindings.value.clearSession(session.providerSessionId);
                  // SCIENT-FORK:END
                  if (session && pluginStdioFiles)
                    yield* pluginStdioFiles.clear(session.providerSessionId).pipe(Effect.orDie);
                  yield* mcpSessions.clear(threadId);
                }),
              ),
              Effect.tap(() =>
                Option.isSome(mcpGateway) ? mcpGateway.value.forgetThread(threadId) : Effect.void,
              ),
            )
          : mcpSessionRegistry.revokeProviderSession(mcpCredentialId).pipe(
              // SCIENT-FORK:START — no cached plugin key outlives its credential.
              Effect.tap(() =>
                Option.isSome(pluginKeyBindings)
                  ? pluginKeyBindings.value.clearSession(mcpCredentialId)
                  : Effect.void,
              ),
              // SCIENT-FORK:END
              Effect.tap(() =>
                pluginStdioFiles
                  ? pluginStdioFiles.clear(mcpCredentialId).pipe(Effect.orDie)
                  : Effect.void,
              ),
              Effect.tap(() =>
                Option.isSome(mcpGateway)
                  ? mcpGateway.value.revokeCredential(mcpCredentialId)
                  : Effect.void,
              ),
              Effect.tap(() =>
                Effect.gen(function* () {
                  if ((yield* mcpSessions.read(threadId))?.providerSessionId === mcpCredentialId) {
                    yield* mcpSessions.clear(threadId);
                  }
                }),
              ),
            );

      // Transfer a failed/released owner's cleanup to the remaining exact-token
      // holders. The last reservation reclaims it unless a live entry took over.
      const reclaimUnusedMcpCredential = (
        threadId: ThreadId,
        mcpCredentialId: string,
        requestRevocation: boolean,
      ) =>
        mcpPrepareLock.withLock(
          threadId,
          Effect.gen(function* () {
            const key = mcpReservationKey(threadId, mcpCredentialId);
            const reservation = mcpCredentialReservations.get(key);
            if ((reservation?.count ?? 0) > 0) {
              if (requestRevocation && reservation !== undefined)
                mcpCredentialReservations.set(key, { ...reservation, revocationPending: true });
              return;
            }
            const current = yield* Ref.get(sessions);
            const heldByLiveEntry = Array.from(current.values()).some(
              (entry) => entry.mcpCredentialIdByThread.get(threadId) === mcpCredentialId,
            );
            if (!heldByLiveEntry && (requestRevocation || reservation?.revocationPending))
              yield* clearMcpSession(threadId, mcpCredentialId);
            mcpCredentialReservations.delete(key);
          }),
        );
      const subscriberReleaseCleanup = new WeakMap<
        Queue.Queue<ProviderSessionEventSignal, Cause.Done>,
        Effect.Effect<void>
      >();

      // Queued events can persist tool calls after the release-time scan, so sweep once the last subscriber drains.
      const shareAfterDrain = (afterDrain: Effect.Effect<void>, subscriberCount: number) => {
        let remaining = subscriberCount;
        return Effect.suspend(() => (--remaining === 0 ? afterDrain : Effect.void));
      };

      // The pump sees every text chunk. Reject unrelated snapshots before waking other runs.
      const publishToSubscribers = Effect.fnUntraced(function* (
        subscribers: LiveSessionEntry["eventSubscribers"],
        event: ProviderAdapter.ProviderAdapterEvent,
      ) {
        const signal = { type: "event", event } as const;
        for (const { queue, accept } of (yield* Ref.get(subscribers)).values()) {
          if (accept === undefined || accept(event)) yield* Queue.offer(queue, signal);
        }
      });

      const failSubscribers = Effect.fn("ProviderSessionManager.failSubscribers")(function* (
        entry: LiveSessionEntry,
        detail: string,
        afterDrain: Effect.Effect<void>,
        cause?: Cause.Cause<ProviderAdapter.ProviderAdapterError>,
        detachedThreadId?: ThreadId,
      ) {
        const error = new ProviderAdapter.ProviderAdapterEventStreamError({
          driver: entry.runtime.driver,
          providerSessionId: entry.runtime.providerSessionId,
          raisedByT3: true,
          ...(detachedThreadId === undefined ? {} : { detachedThreadId }),
          cause: detail,
        });
        const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
        const cleanup = shareAfterDrain(afterDrain, subscribers.size);
        yield* Effect.forEach(
          subscribers.values(),
          ({ queue }) => {
            subscriberReleaseCleanup.set(queue, cleanup);
            return Queue.offer(queue, {
              type: "failure",
              cause: cause ?? Cause.fail(error),
            });
          },
          { discard: true },
        );
      });

      // Server shutdown interrupts subscribers rather than ending them: a
      // cleanly ended stream without a terminal fails its run, while an
      // interrupted one leaves run settlement to restart recovery. Consumers
      // store what was already queued first, since it can hold the finished answer.
      const interruptSubscribers = Effect.fn("ProviderSessionManager.interruptSubscribers")(
        function* (entry: LiveSessionEntry) {
          const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
          return yield* Effect.forEach(subscribers.values(), (subscriber) =>
            (subscriber.consuming ? Effect.void : Queue.clear(subscriber.queue)).pipe(
              Effect.andThen(Queue.interrupt(subscriber.queue)),
              Effect.as(subscriber),
            ),
          );
        },
      );

      const awaitInterruptedSubscribers = Effect.fn(
        "ProviderSessionManager.awaitInterruptedSubscribers",
      )(function* (entry: LiveSessionEntry, subscribers: ReadonlyArray<SessionSubscriber>) {
        const consuming = subscribers.filter((subscriber) => subscriber.consuming);
        const drained = yield* Effect.forEach(consuming, ({ closed }) => Deferred.await(closed), {
          discard: true,
        }).pipe(Effect.timeoutOption(SHUTDOWN_DRAIN_TIMEOUT_MS));
        if (Option.isSome(drained)) return;
        yield* Effect.logWarning("orchestration-v2.provider-session-shutdown-drain-timeout", {
          providerSessionId: entry.runtime.providerSessionId,
          timeoutMs: SHUTDOWN_DRAIN_TIMEOUT_MS,
        });
        // Restart recovery settles the run from what was stored so far.
        yield* Effect.forEach(consuming, ({ queue }) => Effect.exit(Queue.clear(queue)), {
          discard: true,
        });
      });

      // A provider-announced Stop lets consumers drain queued events before the stream completes.
      const endSubscribers = Effect.fn("ProviderSessionManager.endSubscribers")(function* (
        entry: LiveSessionEntry,
        afterDrain: Effect.Effect<void>,
      ) {
        const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
        const cleanup = shareAfterDrain(afterDrain, subscribers.size);
        yield* Effect.forEach(
          subscribers.values(),
          ({ queue }) => {
            subscriberReleaseCleanup.set(queue, cleanup);
            return Queue.end(queue);
          },
          { discard: true },
        );
      });

      const cancelIdleFiber = (fiber: LiveSessionEntry["idleFiber"]) =>
        fiber === null ? Effect.void : Fiber.interrupt(fiber).pipe(Effect.ignore);

      const writeProviderSessionEvents = Effect.fn(
        "ProviderSessionManager.writeProviderSessionEvents",
      )(function* (input: {
        readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
        readonly threadIds: Iterable<ThreadId>;
        readonly type: "provider-session.attached" | "provider-session.updated";
        readonly payload: OrchestrationV2ProviderSession;
        readonly onlyIf?: Effect.Effect<boolean>;
        readonly append?: ReadonlyArray<OrchestrationV2DomainEvent>;
        readonly replaceProviderSessionSequences?: ReadonlyArray<number>;
      }) {
        const now = yield* DateTime.now;
        const sessionEvents = yield* Effect.forEach(input.threadIds, (threadId) =>
          Effect.gen(function* () {
            return {
              id: yield* idAllocator.allocate.event({
                threadId,
                providerSessionId: input.runtime.providerSessionId,
              }),
              type: input.type,
              threadId,
              driver: input.runtime.driver,
              providerInstanceId: input.runtime.instanceId,
              occurredAt: now,
              payload: input.payload,
            } satisfies OrchestrationV2DomainEvent;
          }),
        );
        const events = [...sessionEvents, ...(input.append ?? [])];
        if (events.length === 0) return [];
        return yield* eventSink.write({
          events,
          ...(input.onlyIf === undefined ? {} : { onlyIf: input.onlyIf }),
          ...(input.replaceProviderSessionSequences?.length
            ? { replaceProviderSessionSequences: input.replaceProviderSessionSequences }
            : {}),
        });
      });

      const makeDetachEvent = Effect.fn("ProviderSessionManager.makeDetachEvent")(
        function* (input: {
          readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
          readonly threadId: ThreadId;
          readonly reason?: string;
        }) {
          const now = yield* DateTime.now;
          return {
            id: yield* idAllocator.allocate.event({
              threadId: input.threadId,
              providerSessionId: input.runtime.providerSessionId,
            }),
            type: "provider-session.detached",
            threadId: input.threadId,
            driver: input.runtime.driver,
            providerInstanceId: input.runtime.instanceId,
            occurredAt: now,
            payload: {
              providerSessionId: input.runtime.providerSessionId,
              detachedAt: now,
              ...(input.reason === undefined ? {} : { reason: input.reason }),
            },
          } satisfies OrchestrationV2DomainEvent;
        },
      );

      const writeIdleDetachEvent = Effect.fn("ProviderSessionManager.writeIdleDetachEvent")(
        function* (input: {
          readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
          readonly threadId: ThreadId;
        }) {
          yield* eventSink.write({
            events: [
              yield* makeDetachEvent({
                ...input,
                reason: "Idle thread unloaded from the shared provider session.",
              }),
            ],
          });
        },
      );

      const writeReleasedSessionEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedSessionEvents",
      )(function* (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
      }) {
        const now = yield* DateTime.now;
        const {
          startupPhase: _startupPhase,
          startupPhaseThreadId: _startupPhaseThreadId,
          ...providerSession
        } = input.entry.runtime.providerSession;
        const payload: OrchestrationV2ProviderSession = {
          ...providerSession,
          status: releaseStatusFor(input.reason),
          ...(providerSession.extensionStatuses === undefined ? {} : { extensionStatuses: [] }),
          updatedAt: now,
          lastError:
            input.reason === "runtime_error" ? (input.detail ?? "Provider runtime failed.") : null,
        };
        // The scope close runs outside the open lock, so the id may have reopened meanwhile. The
        // projection keeps one status per session id: only the latest open records its release,
        // checked in the write transaction so a replacement's status cannot commit in between.
        const key = sessionKey(input.entry.runtime.providerSessionId);
        const isLatestOpen = Effect.sync(
          () => latestOpenGeneration.get(key) === input.entry.openGeneration,
        );
        const { attachedThreadIds, lastDetachedThreadId } = input.entry;
        // With every thread detached, the status still needs a thread to persist through;
        // detaching it again in the same write keeps live clients from re-adding the session.
        const viaDetached = attachedThreadIds.size === 0 && lastDetachedThreadId !== undefined;
        yield* writeProviderSessionEvents({
          runtime: input.entry.runtime,
          threadIds: viaDetached ? [lastDetachedThreadId] : attachedThreadIds,
          type: "provider-session.updated",
          payload,
          onlyIf: isLatestOpen,
          ...(viaDetached
            ? {
                append: [
                  yield* makeDetachEvent({
                    runtime: input.entry.runtime,
                    threadId: lastDetachedThreadId,
                  }),
                ],
              }
            : {}),
        });
        // Compare and clear in one step: a replacement may publish its generation if this fiber yields.
        yield* Effect.sync(() => {
          if (latestOpenGeneration.get(key) === input.entry.openGeneration) {
            latestOpenGeneration.delete(key);
          }
        });
      });

      // A detach removes its thread before releasing, but that thread's records still need releasing.
      const releasedThreadIds = (input: {
        readonly entry: LiveSessionEntry;
        readonly detachedThreadId?: ThreadId;
      }) => {
        const threadIds = new Set(input.entry.attachedThreadIds);
        if (input.detachedThreadId !== undefined) threadIds.add(input.detachedThreadId);
        return threadIds;
      };

      const writeReleasedRuntimeRequestEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedRuntimeRequestEvents",
      )(function* (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly releasedAt: DateTime.Utc;
        readonly detachedThreadId?: ThreadId;
      }) {
        const providerSessionId = input.entry.runtime.providerSessionId;
        const now = yield* DateTime.now;
        const status = releasedRuntimeRequestStatusFor(input.reason);
        const reason =
          input.reason === "runtime_error"
            ? "Provider session failed before this runtime request was resolved."
            : "Provider session was closed before this runtime request was resolved.";

        const events: Array<OrchestrationV2DomainEvent> = [];
        for (const threadId of releasedThreadIds(input)) {
          const projection = yield* projectionStore.getThreadRecords(
            threadId,
            ["runtimeRequests"],
            { runtimeRequestStatuses: ["pending"] },
          );
          const releasedRequests = projection.runtimeRequests.filter(
            (request) =>
              request.status === "pending" &&
              request.responseCapability.type === "live" &&
              request.responseCapability.providerSessionId === providerSessionId &&
              DateTime.isLessThanOrEqualTo(request.createdAt, input.releasedAt) &&
              // Shutdown reconciliation decides which questions can survive the lost callback.
              !(input.reason === "server_shutdown" && request.kind === "user_input"),
          );

          if (releasedRequests.length === 0) continue;
          const records = yield* projectionStore.getThreadRecords(
            threadId,
            ["nodes", "turnItems"],
            {
              nodeIds: releasedRequests.map((request) => request.nodeId),
              turnItemRequestIds: releasedRequests.map((request) => request.id),
              turnItemTypes: ["approval_request", "user_input_request"],
            },
          );
          for (const request of releasedRequests) {
            events.push({
              id: yield* idAllocator.allocate.event({
                threadId,
                providerSessionId,
              }),
              type: "runtime-request.updated",
              threadId,
              nodeId: request.nodeId,
              driver: input.entry.runtime.driver,
              occurredAt: now,
              payload: {
                ...request,
                status,
                responseCapability: {
                  type: "not_resumable",
                  reason,
                },
                resolvedAt: now,
              },
            });

            const requestNode = records.nodes.find((node) => node.id === request.nodeId);
            if (requestNode !== undefined) {
              events.push({
                id: yield* idAllocator.allocate.event({
                  threadId,
                  providerSessionId,
                }),
                type: "node.updated",
                threadId,
                ...(requestNode.runId === null ? {} : { runId: requestNode.runId }),
                nodeId: requestNode.id,
                driver: input.entry.runtime.driver,
                occurredAt: now,
                payload: {
                  ...requestNode,
                  status: input.reason === "runtime_error" ? "failed" : "cancelled",
                  completedAt: now,
                },
              });
            }

            const turnItem = records.turnItems.find(
              (item) =>
                (item.type === "approval_request" || item.type === "user_input_request") &&
                item.requestId === request.id,
            );
            if (turnItem !== undefined) {
              events.push({
                id: yield* idAllocator.allocate.event({
                  threadId,
                  providerSessionId,
                }),
                type: "turn-item.updated",
                threadId,
                ...(turnItem.runId === null ? {} : { runId: turnItem.runId }),
                ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
                driver: input.entry.runtime.driver,
                occurredAt: now,
                payload: {
                  ...turnItem,
                  status: input.reason === "runtime_error" ? "failed" : "cancelled",
                  completedAt: now,
                  updatedAt: now,
                },
              });
            }
          }
        }

        if (events.length > 0) {
          yield* eventSink.write({ events });
        }
      });

      // SCIENT-FORK:START — abandonment belongs to the exact canonical consumer.
      const releaseEventConsumer = disposeRetiredEventConsumer;
      // SCIENT-FORK:END
      // Read the session's provider threads as soon as it leaves the live map, before a
      // replacement reports its own tasks. Keep OpenCode's background work: its background
      // subagents share a server and can outlive the session.
      const readReleasedProviderThreads = Effect.fn(
        "ProviderSessionManager.readReleasedProviderThreads",
      )(
        function* (input: {
          readonly entry: LiveSessionEntry;
          readonly reason: ProviderSessionReleaseReason;
          readonly detachedThreadId?: ThreadId;
        }) {
          if (
            input.reason === "server_shutdown" ||
            input.entry.runtime.backgroundTasksEndWithProcess !== true
          ) {
            return [];
          }
          const providerSessionId = input.entry.runtime.providerSessionId;
          const released = [];
          for (const threadId of releasedThreadIds(input)) {
            // Without the filter this also reads the provider thread of every subagent the thread ever had.
            const { providerThreads: sessionThreads } = yield* projectionStore.getThreadRecords(
              threadId,
              ["providerThreads"],
              { providerThreadSessionId: providerSessionId },
            );
            // Read before subscribers fail: a run's consumer may end this work first.
            const openItems =
              input.reason === "runtime_error" && sessionThreads.length > 0
                ? (yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
                    turnItemTypes: lostWorkItemTypes,
                    turnItemStatuses: activeTurnItemStatuses,
                  })).turnItems
                : [];
            for (const providerThread of sessionThreads) {
              const noteLostWork =
                input.reason === "runtime_error" && providerThread.ownerNodeId === null;
              released.push({
                threadId,
                providerSessionId,
                providerThreadId: providerThread.id,
                driver: providerThread.driver,
                taskIds: new Set(
                  (providerThread.pendingBackgroundTasks ?? []).map((task) => task.taskId),
                ),
                lostTasks: noteLostWork ? (providerThread.pendingBackgroundTasks ?? []) : [],
                lostItems: noteLostWork
                  ? openItems.filter(
                      (item) =>
                        item.providerThreadId === providerThread.id &&
                        (item.type !== "subagent" || item.origin === "provider_native"),
                    )
                  : [],
              });
            }
          }
          return released;
        },
        (effect, input) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.provider-session-release-roster-read-failed", {
                providerSessionId: input.entry.runtime.providerSessionId,
                cause,
              }).pipe(Effect.as([])),
            ),
          ),
      );
      type ReleasedProviderThread = Effect.Success<
        ReturnType<typeof readReleasedProviderThreads>
      >[number];

      // Dead processes cannot report task endings; stale rosters keep threads Waiting.
      const writeReleasedRosterEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedRosterEvents",
      )(function* ({
        threadId,
        providerSessionId,
        providerThreadId,
        taskIds,
      }: ReleasedProviderThread) {
        if (taskIds.size === 0) return;
        for (let attempt = 0; attempt < 3; attempt++) {
          const projection = yield* projectionStore.getThreadRecords(
            threadId,
            ["providerThreads"],
            { providerThreadIds: [providerThreadId] },
          );
          const providerThread = projection.providerThreads.find(
            (candidate) => candidate.id === providerThreadId,
          );
          const tasks = providerThread?.pendingBackgroundTasks ?? [];
          const remaining = tasks.filter((task) => !taskIds.has(task.taskId));
          if (providerThread === undefined || remaining.length === tasks.length) return;
          const now = yield* DateTime.now;
          const { committed } = yield* eventSink.writeIfProviderThreadUnchanged({
            expected: providerThread,
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),
                type: "provider-thread.updated",
                threadId,
                driver: providerThread.driver,
                providerInstanceId: providerThread.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...providerThread,
                  pendingBackgroundTasks: remaining,
                  updatedAt: now,
                },
              },
            ],
          });
          if (committed) return;
        }
        yield* Effect.logWarning("orchestration-v2.provider-session-release-roster-conflict", {
          providerSessionId,
          providerThreadId,
        });
      });

      // Tool calls the dead process started never report an end either, and run finalization
      // keeps them open for a late result. Items started after the release belong to a
      // replacement session.
      const writeReleasedToolCallEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedToolCallEvents",
      )(function* (released: ReleasedProviderThread, releasedAt: DateTime.Utc) {
        const { threadId, providerSessionId, providerThreadId, driver } = released;
        const readCutOff = projectionStore
          .getThreadRecords(threadId, ["turnItems"], {
            turnItemTypes: releasedToolCallTypes,
            turnItemStatuses: activeTurnItemStatuses,
          })
          .pipe(
            Effect.map((projection) =>
              projection.turnItems.filter(
                (item) =>
                  item.providerThreadId === providerThreadId &&
                  DateTime.isLessThanOrEqualTo(item.startedAt ?? item.updatedAt, releasedAt),
              ),
            ),
          );
        // One write per item: a late completion from the dead session's queued events rejects
        // only the interrupt of its own item, and that item then is no longer open. Read again
        // after each pass: queued events can also store more cut-off items.
        let pending = yield* readCutOff;
        for (let pass = 0; pass < 3 && pending.length > 0; pass++) {
          const { nodes } = yield* projectionStore.getThreadRecords(threadId, ["nodes"], {
            nodeIds: pending.flatMap((item) => (item.nodeId === null ? [] : [item.nodeId])),
          });
          for (const item of pending) {
            const now = yield* DateTime.now;
            const node = nodes.find((candidate) => candidate.id === item.nodeId);
            const events: Array<OrchestrationV2DomainEvent> = [];
            if (node !== undefined && isOrchestrationV2WorkActive(node.status)) {
              events.push({
                id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),
                type: "node.updated",
                threadId,
                ...(node.runId === null ? {} : { runId: node.runId }),
                nodeId: node.id,
                driver,
                occurredAt: now,
                payload: { ...node, status: "interrupted", completedAt: now },
              });
            }
            events.push({
              id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),
              type: "turn-item.updated",
              threadId,
              ...(item.runId === null ? {} : { runId: item.runId }),
              ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
              driver,
              occurredAt: now,
              payload: { ...item, status: "interrupted", completedAt: now, updatedAt: now },
            });
            yield* eventSink.writeIfTurnItemUnchanged({ expected: item, events });
          }
          pending = yield* readCutOff;
        }
        if (pending.length === 0) return;
        yield* Effect.logWarning("orchestration-v2.provider-session-release-tool-call-conflict", {
          providerSessionId,
          providerThreadId,
          openToolCalls: pending.length,
        });
      });

      // Background native subagents die with the process too, often after their run completed,
      // so run finalization does not end them. One started or resumed after the release belongs
      // to a replacement session.
      const writeReleasedSubagentEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedSubagentEvents",
      )(function* (
        released: Pick<
          ReleasedProviderThread,
          "threadId" | "providerSessionId" | "providerThreadId" | "driver"
        >,
        releasedAt: DateTime.Utc,
        ended?: {
          readonly subagentId: string;
          readonly outcome: ProviderAdapter.ProviderAdapterSubagentOutcome;
        },
      ) {
        const { threadId, providerSessionId, providerThreadId, driver } = released;
        const readCutOff = Effect.gen(function* () {
          const { subagents, turnItems } = yield* projectionStore.getThreadRecords(
            threadId,
            ["subagents", "turnItems"],
            {
              omitSettledSubagents: true,
              turnItemTypes: ["subagent"],
              turnItemStatuses: activeTurnItemStatuses,
            },
          );
          const cutOff = subagents.filter((subagent) => {
            if (
              (ended !== undefined && subagent.id !== ended.subagentId) ||
              subagent.origin !== "provider_native" ||
              subagent.driver !== driver ||
              (subagent.parked !== true && !isOrchestrationV2WorkActive(subagent.status)) ||
              DateTime.isGreaterThan(
                subagent.parked ? subagent.updatedAt : (subagent.startedAt ?? subagent.updatedAt),
                releasedAt,
              )
            ) {
              return false;
            }
            // Record and item are written together; a record without a live item lost its end.
            const item = turnItems.find(
              (candidate) => candidate.type === "subagent" && candidate.subagentId === subagent.id,
            );
            return item === undefined || item.providerThreadId === providerThreadId;
          });
          if (cutOff.length === 0) return { subagents: [], turnItems, nodes: [] };
          const { nodes } = yield* projectionStore.getThreadRecords(threadId, ["nodes"], {
            nodeIds: cutOff.map((subagent) => subagent.id),
          });
          // A parked worker's item is idle. Its parent-side node still identifies the owner.
          const owned = cutOff.filter(
            (subagent) =>
              !subagent.parked ||
              nodes.some(
                (node) => node.id === subagent.id && node.providerThreadId === providerThreadId,
              ),
          );
          return { subagents: owned, turnItems, nodes };
        });
        let pending = yield* readCutOff;
        for (let pass = 0; pass < 3 && pending.subagents.length > 0; pass++) {
          for (const subagent of pending.subagents) {
            const now = yield* DateTime.now;
            const allocateEventId = () =>
              idAllocator.allocate.event({ threadId, providerSessionId });
            const events = yield* endOrphanedNativeSubagent({
              projection: pending,
              subagentId: subagent.id,
              status: "interrupted",
              ...ended?.outcome,
              now,
              emitted: [],
              allocateEventId,
            });
            if (!subagent.parked && subagent.childThreadId !== null) {
              const child = yield* projectionStore
                .getThreadRecords(subagent.childThreadId, ["nodes", "providerTurns", "turnItems"], {
                  turnItemRunIds: [null],
                  turnItemStatuses: activeTurnItemStatuses,
                })
                .pipe(
                  Effect.catchTags({
                    ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
                  }),
                );
              if (child !== null) {
                events.push(
                  ...(yield* endRunlessRootTurns({
                    threadId: subagent.childThreadId,
                    providerInstanceId: subagent.providerInstanceId,
                    // A root started later belongs to the subagent's next run.
                    projection:
                      ended === undefined
                        ? child
                        : {
                            ...child,
                            nodes: child.nodes.filter(
                              ({ startedAt }) =>
                                startedAt === null ||
                                DateTime.isLessThanOrEqualTo(startedAt, ended.outcome.completedAt),
                            ),
                          },
                    status: ended?.outcome.status ?? "interrupted",
                    ...(ended === undefined ? {} : { completedAt: ended.outcome.completedAt }),
                    now,
                    emitted: events,
                    allocateEventId,
                  })),
                );
              }
            }
            // A late update from the dead session's queued events or a resume rejects only this write.
            yield* eventSink.writeIfSubagentUnchanged({ expected: subagent, events });
          }
          pending = yield* readCutOff;
        }
        if (pending.subagents.length === 0) return;
        yield* Effect.logWarning("orchestration-v2.provider-session-release-subagent-conflict", {
          providerSessionId,
          providerThreadId,
          openSubagents: pending.subagents.length,
        });
      });

      // A subagent can outlive the session that watched it. Its end is asked for once its thread
      // is loaded again.
      const settleLeftoverSubagents = Effect.fn("ProviderSessionManager.settleLeftoverSubagents")(
        function* (
          runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
          threadId: ThreadId,
          providerThread: OrchestrationV2ProviderThread,
          loadedAt: DateTime.Utc,
        ) {
          const { subagentOutcome, driver, providerSessionId } = runtime;
          if (subagentOutcome === undefined) return;
          const { subagents } = yield* projectionStore.getThreadRecords(threadId, ["subagents"], {
            subagentStatuses: ACTIVE_SUBAGENT_STATUSES,
          });
          const settle = Effect.fnUntraced(function* (subagent: OrchestrationV2Subagent) {
            const { childThreadId, providerThreadId, startedAt } = subagent;
            if (
              subagent.origin !== "provider_native" ||
              subagent.providerInstanceId !== runtime.instanceId ||
              childThreadId === null ||
              providerThreadId === null ||
              startedAt === null ||
              DateTime.isGreaterThan(startedAt, loadedAt)
            )
              return;
            const [child] = (yield* projectionStore.getThreadRecords(
              childThreadId,
              ["providerThreads"],
              { providerThreadIds: [providerThreadId] },
            )).providerThreads;
            const nativeThreadId = child?.nativeThreadRef?.nativeId;
            if (nativeThreadId == null) return;
            const outcome = yield* subagentOutcome({
              providerThread,
              subagentId: subagent.id,
              nativeThreadId,
              startedAt,
            });
            if (outcome === undefined) return;
            yield* writeReleasedSubagentEvents(
              { threadId, providerSessionId, providerThreadId: providerThread.id, driver },
              loadedAt,
              { subagentId: subagent.id, outcome },
            );
          });
          yield* Effect.forEach(
            subagents,
            (subagent) =>
              settle(subagent).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("orchestration-v2.leftover-subagent-settle-failed", {
                    threadId,
                    subagentId: subagent.id,
                    cause,
                  }),
                ),
              ),
            { concurrency: "unbounded", discard: true },
          );
        },
      );

      // Like restart recovery: an unexpected exit records the work it cancelled on the run that
      // started it and wakes that run, so the agent restarts awaited work instead of waiting on it.
      const writeReleasedWorkNote = Effect.fn("ProviderSessionManager.writeReleasedWorkNote")(
        function* (
          released: Pick<
            ReleasedProviderThread,
            "threadId" | "providerSessionId" | "providerThreadId" | "lostTasks" | "lostItems"
          >,
          runOrdinalOfTask?: (taskId: string) => number | undefined,
        ) {
          const { threadId, providerSessionId, lostItems } = released;
          if (released.lostTasks.length === 0 && lostItems.length === 0) return;
          const { runs, turnItems } = yield* projectionStore.getThreadRecords(
            threadId,
            ["runs", "turnItems"],
            { turnItemTypes: lostWorkItemTypes, turnItemStatuses: lostTurnItemStatuses },
          );
          const lostTasks = released.lostTasks.map((task) => {
            const ordinal = task.runId === undefined ? runOrdinalOfTask?.(task.taskId) : undefined;
            const owner =
              ordinal === undefined ? undefined : runs.find((run) => run.ordinal === ordinal);
            return owner === undefined ? task : { ...task, runId: owner.id };
          });
          // Either this release or the run's consumer ended it; a late completion means it finished.
          const lostItemIds = new Set(lostItems.map((item) => item.id));
          const coveredTasks = new Set<OrchestrationV2PendingBackgroundTask>();
          const lostItemWork = turnItems.flatMap((item) => {
            const work = lostItemIds.has(item.id) ? cancelledTurnItemWork(item) : undefined;
            const providerThreadId = awaitingProviderThreadId(item, runs);
            if (work === undefined || providerThreadId == null) return [];
            const task = rosterTaskOfItem(item, lostTasks);
            // A subagent's shell also stands for the subagent that waits on it.
            if (task !== undefined && task.parentTaskId === undefined) coveredTasks.add(task);
            return [{ providerThreadId, work: withRosterTask(work, task) }];
          });
          const lost = [
            ...lostTasks
              .filter((task) => !coveredTasks.has(task))
              .map((task) => ({
                providerThreadId: released.providerThreadId,
                work: cancelledRosterTaskWork(task),
              })),
            ...lostItemWork,
          ];
          const workByRun = new Map<RunId, { run: OrchestrationV2Run; work: Array<Work> }>();
          for (const { providerThreadId, work } of lost) {
            const run = latestStartedRun(runs, providerThreadId);
            if (run === undefined) continue;
            const entry = workByRun.get(run.id) ?? { run, work: [] };
            entry.work.push(work);
            workByRun.set(run.id, entry);
          }
          if (workByRun.size === 0) return;
          const now = yield* DateTime.now;
          const events: Array<OrchestrationV2DomainEvent> = [];
          const effects: Array<EffectOutbox.PendingOrchestrationEffectV2> = [];
          for (const { run, work } of workByRun.values()) {
            events.push({
              id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),
              type: "run.background-work-cancelled",
              threadId,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: {
                runId: run.id,
                restartCancelledBackgroundWork: mergeRestartCancelledBackgroundWork(
                  run.restartCancelledBackgroundWork ?? [],
                  work,
                ),
              },
            });
            effects.push({
              id: `effect:restart-continuation:${run.id}`,
              commandId: CommandId.make(`command:provider-exit-continuation:${run.id}`),
              threadId,
              request: {
                type: "provider-runtime.continue",
                sourceRunId: run.id,
                cause: "provider_exit",
              },
            });
          }
          yield* eventSink.writeWithEffects({ events, effects });
        },
      );

      const writeReleasedBackgroundWorkEvents = (
        released: ReadonlyArray<ReleasedProviderThread>,
        releasedAt: DateTime.Utc,
      ) =>
        Effect.forEach(
          released,
          (providerThread) =>
            writeReleasedRosterEvents(providerThread).pipe(
              Effect.andThen(writeReleasedToolCallEvents(providerThread, releasedAt)),
              Effect.andThen(writeReleasedSubagentEvents(providerThread, releasedAt)),
              Effect.andThen(writeReleasedWorkNote(providerThread)),
            ),
          { discard: true },
        );

      type RetiringInput = ReleaseEntryInput & { readonly releasedAt: DateTime.Utc };
      // Queued events can persist tool calls after the release-time scan.
      const afterSubscribersDrain = (
        released: ReadonlyArray<ReleasedProviderThread>,
        input: RetiringInput,
      ) =>
        Effect.forEach(
          released,
          (thread) =>
            writeReleasedToolCallEvents(thread, input.releasedAt).pipe(
              Effect.andThen(writeReleasedSubagentEvents(thread, input.releasedAt)),
            ),
          { discard: true },
        ).pipe(logReleaseFailure(input.providerSessionId));

      // SCIENT-FORK: captured data callbacks retain the existing physical/logical close order.
      const closeRetiringEntry = makeSessionRetirement({
        closeTimeoutMs: RELEASE_SCOPE_CLOSE_TIMEOUT_MS,
        reclaimCredential: (threadId, credentialId) =>
          reclaimUnusedMcpCredential(threadId, credentialId, true),
        closeScope: closeOwnedScope,
        cancelIdle: cancelIdleFiber,
        endSubscribers: (entry: LiveSessionEntry, input: RetiringInput, released) =>
          endSubscribers(entry, afterSubscribersDrain(released, input)),
        closeSubscribers: (entry: LiveSessionEntry) =>
          interruptSubscribers(entry).pipe(
            Effect.flatMap((interrupted) => awaitInterruptedSubscribers(entry, interrupted)),
          ),
        failSubscribers: (entry: LiveSessionEntry, detail, input: RetiringInput, released) =>
          failSubscribers(
            entry,
            detail,
            afterSubscribersDrain(released, input),
            input.eventStreamCause,
            input.detachedThreadId,
          ),
        releaseConsumer: releaseEventConsumer,
        writeSession: (
          entry: LiveSessionEntry,
          input: ReleaseEntryInput & { readonly releasedAt: DateTime.Utc },
        ) =>
          writeReleasedSessionEvents({
            entry,
            reason: input.reason,
            ...(input.detail === undefined ? {} : { detail: input.detail }),
          }),
        writeRequests: (
          entry: LiveSessionEntry,
          input: ReleaseEntryInput & { readonly releasedAt: DateTime.Utc },
        ) =>
          writeReleasedRuntimeRequestEvents({
            entry,
            reason: input.reason,
            releasedAt: input.releasedAt,
            ...(input.detachedThreadId === undefined
              ? {}
              : { detachedThreadId: input.detachedThreadId }),
          }),
        readReleasedWork: (entry: LiveSessionEntry, input: RetiringInput) =>
          readReleasedProviderThreads({
            entry,
            reason: input.reason,
            ...(input.detachedThreadId === undefined
              ? {}
              : { detachedThreadId: input.detachedThreadId }),
          }),
        writeReleasedWork: (released, input: RetiringInput) =>
          writeReleasedBackgroundWorkEvents(released, input.releasedAt),
      });

      const awaitClosingEntry = Effect.fnUntraced(function* (
        owner: ClosingSessionEntry,
        firstRecordsAttempt?: ClosingSessionEntry["firstRecordsAttempt"],
      ) {
        // First persistence and physical cleanup share one public waiter budget.
        const completion =
          firstRecordsAttempt === undefined
            ? Fiber.join(owner.operation)
            : Deferred.await(firstRecordsAttempt).pipe(
                Effect.filterOrElse(Exit.isFailure, () => Fiber.join(owner.operation)),
              );
        const result = yield* completion.pipe(Effect.timeoutOption(RELEASE_SCOPE_CLOSE_TIMEOUT_MS));
        if (Option.isNone(result))
          return yield* new ProviderSessionReleaseError({
            providerSessionId: owner.entry.runtime.providerSessionId,
            reason: owner.reason,
            cause:
              "The exact native close is still pending; replacement or credential changes require its completion.",
          });
        if (Exit.isFailure(result.value))
          return yield* new ProviderSessionReleaseError({
            providerSessionId: owner.entry.runtime.providerSessionId,
            reason: owner.reason,
            cause: result.value.cause,
          });
      });

      const releaseEntry = (input: ReleaseEntryInput) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const key = sessionKey(input.providerSessionId);
            const prior = closingSessions.get(key);
            if (prior !== undefined) {
              if (
                input.expectedRuntime !== undefined &&
                prior.entry.runtime !== input.expectedRuntime
              )
                return;
              return yield* restore(awaitClosingEntry(prior));
            }
            const candidate = (yield* Ref.get(sessions)).get(key);
            if (
              candidate === undefined ||
              (input.expectedRuntime !== undefined && candidate.runtime !== input.expectedRuntime)
            )
              return;
            const begin = yield* Deferred.make<void>();
            const firstRecordsAttempt = yield* Deferred.make<Exit.Exit<void, unknown>>();
            let captured = candidate;
            let releasedAt = yield* DateTime.now;
            const operation = yield* Deferred.await(begin).pipe(
              Effect.andThen(
                Effect.suspend(() =>
                  closeRetiringEntry(captured, {
                    ...input,
                    releasedAt,
                    onFirstRecordsAttempt: (exit) =>
                      Deferred.succeed(firstRecordsAttempt, exit).pipe(Effect.asVoid),
                  }).pipe(
                    withMetrics({
                      counter: providerSessionsTotal,
                      attributes: {
                        provider: captured.runtime.driver,
                        operation: "release",
                        reason: input.reason,
                      },
                    }),
                  ),
                ),
              ),
              Effect.exit,
              Effect.tap((result) =>
                Deferred.succeed(firstRecordsAttempt, result).pipe(
                  Effect.asVoid,
                  Effect.andThen(
                    Effect.sync(() => {
                      const current = closingSessions.get(key);
                      if (
                        current?.entry.runtime !== captured.runtime ||
                        current.entry.scope !== captured.scope
                      )
                        return;
                      if (Exit.isFailure(result)) current.state = "failed";
                      else closingSessions.delete(key);
                    }),
                  ),
                ),
              ),
              Effect.forkDetach({ startImmediately: true }),
            );
            const owner: ClosingSessionEntry = {
              entry: candidate,
              reason: input.reason,
              state: "pending",
              operation,
              firstRecordsAttempt,
            };
            // The caller settled its own turns; one whose end never arrives must not keep
            // the session from going idle once the turn it was kept for ends.
            const keptWithoutOwnBusyTurns = (
              current: ReadonlyMap<string, LiveSessionEntry>,
              existing: LiveSessionEntry,
              own: OwnBusyTurns,
            ) => {
              const kept = new Map(current);
              kept.set(key, {
                ...existing,
                busyTurns: new Set(
                  [...existing.busyTurns].filter((turnKey) => !isOwnBusyTurn(turnKey, own)),
                ),
              });
              return kept;
            };
            const reserveMutation = Ref.modify(sessions, (current) => {
              const existing = current.get(key);
              if (
                existing?.runtime !== candidate.runtime ||
                existing.scope !== candidate.scope ||
                releasingRuntimes.has(existing.runtime)
              )
                return [false, current] as const;
              if (
                input.onlyIfIdleGeneration !== undefined &&
                (existing.busyTurns.size > 0 ||
                  existing.idleGeneration !== input.onlyIfIdleGeneration)
              )
                return [false, current] as const;
              const own = input.keepIfBusyOtherThan;
              if (
                own !== undefined &&
                [...existing.busyTurns].some((turnKey) => !isOwnBusyTurn(turnKey, own))
              )
                return [false, keptWithoutOwnBusyTurns(current, existing, own)] as const;
              // SCIENT-FORK:START — a pending canonical start declines idle retirement.
              if (
                input.onlyIfIdleGeneration !== undefined &&
                startupReservations.declinesIdleRetirement(input.providerSessionId, existing)
              )
                return [false, current] as const;
              // SCIENT-FORK:END
              captured = existing;
              owner.entry = existing;
              // Queryable ownership is installed in the short generation handoff,
              // before logical removal and before other waiters can join.
              closingSessions.set(key, owner);
              releasingRuntimes.add(existing.runtime);
              return [true, current] as const;
            });
            // SCIENT-FORK:START — a reserved owner retires its running-fork text waiters.
            const reserve = textSnapshotRegistry.mutateAndRetire(
              candidate.runtime,
              reserveMutation,
              { retires: (reserved) => reserved },
            );
            // SCIENT-FORK:END
            const reservation =
              candidate.runtime.invalidateInitiatedWork === undefined
                ? reserve
                : candidate.runtime.invalidateInitiatedWork(reserve);
            const removeReserved = Effect.gen(function* () {
              yield* Ref.update(sessions, (current) => {
                const existing = current.get(key);
                if (existing?.runtime !== captured.runtime || existing.scope !== captured.scope)
                  return current;
                captured = existing;
                owner.entry = existing;
                const updated = new Map(current);
                updated.delete(key);
                return updated;
              });
              releasedAt = yield* DateTime.now;
            });
            // SCIENT-FORK:START — like T3, keepIf and the removal share one request permit, so a
            // request the event pump persists meanwhile is either seen or never written for this
            // runtime. The closing owner is reserved in that same hold; no adapter takes the
            // request permit while holding its own reservation fence.
            const keepIf = input.keepIf;
            const invalidation = yield* (
              keepIf === undefined
                ? reservation
                : candidate.requestEventPermit.withPermits(1)(
                    Effect.gen(function* () {
                      if (yield* keepIf) {
                        const own = input.keepIfBusyOtherThan;
                        if (own !== undefined)
                          yield* Ref.update(sessions, (current) => {
                            const existing = current.get(key);
                            return existing?.runtime === candidate.runtime &&
                              existing.scope === candidate.scope &&
                              (input.onlyIfIdleGeneration === undefined ||
                                (existing.busyTurns.size === 0 &&
                                  existing.idleGeneration === input.onlyIfIdleGeneration))
                              ? keptWithoutOwnBusyTurns(current, existing, own)
                              : current;
                          });
                        return false;
                      }
                      const reserved = yield* reservation;
                      if (reserved && closingSessions.get(key) === owner) yield* removeReserved;
                      return reserved;
                    }),
                  )
            ).pipe(Effect.exit);
            // SCIENT-FORK:END
            if (closingSessions.get(key) !== owner) {
              operation.interruptUnsafe();
              const concurrent = closingSessions.get(key);
              if (
                concurrent?.entry.runtime === candidate.runtime &&
                concurrent.entry.scope === candidate.scope
              )
                return yield* restore(awaitClosingEntry(concurrent));
              if (Exit.isFailure(invalidation))
                return yield* new ProviderSessionReleaseError({
                  providerSessionId: input.providerSessionId,
                  reason: input.reason,
                  cause: invalidation.cause,
                });
              return;
            }
            if (keepIf === undefined)
              yield* candidate.requestEventPermit.withPermits(1)(removeReserved);
            // A new session must not reuse a process that Force stop is retiring.
            if (input.retireProcess === true) yield* captured.runtime.retireProcess ?? Effect.void;
            // Physical cleanup starts only after the generation permit is released.
            yield* Deferred.succeed(begin, undefined);
            if (Exit.isFailure(invalidation))
              return yield* new ProviderSessionReleaseError({
                providerSessionId: input.providerSessionId,
                reason: input.reason,
                cause: invalidation.cause,
              });
            // As in T3, an interrupted release waits for its own bounded close.
            // Other callers can still detach from an already owned retirement.
            return yield* awaitClosingEntry(owner, owner.firstRecordsAttempt);
          }),
        );

      const releaseIfStillIdle = Effect.fn("ProviderSessionManager.releaseIfStillIdle")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly generation: number;
          readonly expectedRuntime: ProviderAdapter.ProviderAdapterSessionRuntime;
        }): Effect.fn.Return<void | "retry"> {
          const current = yield* Ref.get(sessions);
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (
            entry === undefined ||
            entry.runtime !== input.expectedRuntime ||
            entry.busyTurns.size > 0 ||
            entry.idleGeneration !== input.generation
          ) {
            return;
          }
          // Capture runtime identity before yielding; replacements can reuse the session id.
          const probedRuntime = entry.runtime;
          const hasPendingRuntimeWork =
            probedRuntime.hasPendingBackgroundWork === undefined
              ? false
              : yield* probedRuntime.hasPendingBackgroundWork.pipe(
                  Effect.catchCause(() => Effect.succeed(false)),
                );
          const runtimeProcessBound =
            hasPendingRuntimeWork && probedRuntime.backgroundTasksEndWithProcess === true;
          // Closing a session stops its agent scope and descendant tracker, which would kill a
          // dev server the agent started while its thread is still active.
          // SCIENT-FORK:START — a listening server or skill hooks must not pin replaced keys.
          const hasListeningAgentServer =
            runtimeProcessBound ||
            (!hasPendingRuntimeWork && (yield* isReplacementRequested(probedRuntime)))
              ? false
              : yield* hasListeningAgentServerFor(entry.attachedThreadIds, input.providerSessionId);
          const holdsSkillHooks =
            probedRuntime.holdsSkillHooks !== undefined &&
            (yield* probedRuntime.holdsSkillHooks) &&
            !(yield* isReplacementRequested(probedRuntime));
          // SCIENT-FORK:END
          const hasPendingWork =
            hasPendingRuntimeWork ||
            hasListeningAgentServer ||
            holdsSkillHooks ||
            // Releasing the session drops its background copies, while preparing and once ready.
            (yield* Ref.get(entry.preparingCompactions)) > 0 ||
            (yield* Ref.get(entry.readyCompactions)).size > 0 ||
            // Closing now would skip the archive of a child whose parent has not taken its result.
            Option.isSome(
              yield* Effect.findFirst(entry.idleThreadUnloads.values(), ({ threadId }) =>
                delegatedChildArchive(threadId).pipe(
                  Effect.map((child) => child === "awaiting_delivery"),
                ),
              ),
            ) ||
            // agy resumed in a new process tells the agent that a restart stopped its subagents.
            // Runtimes without their own idle time still close, so waiting parents free memory.
            (probedRuntime.idleTimeoutMs !== undefined &&
              Option.isSome(
                yield* Effect.findFirst(entry.attachedThreadIds, (threadId) =>
                  readDelegatedTaskWait(threadId).pipe(
                    Effect.map(({ waiting }) => waiting),
                    Effect.orElseSucceed(() => false),
                  ),
                ),
              ));
          if (hasPendingWork) {
            const now = yield* Clock.currentTimeMillis;
            const pinnedSinceMs = entry.pinnedSinceMs ?? now;
            // Closing the process would kill work that ends with it, so only cap pins it would survive.
            const processBound = runtimeProcessBound || hasListeningAgentServer || holdsSkillHooks;
            if (processBound || now - pinnedSinceMs < maxIdlePinMs) {
              const shouldContinuePin = yield* Ref.modify(sessions, (latest) => {
                const latestEntry = latest.get(key);
                if (
                  latestEntry === undefined ||
                  latestEntry.busyTurns.size > 0 ||
                  latestEntry.idleGeneration !== input.generation ||
                  latestEntry.runtime !== probedRuntime
                ) {
                  return [false, latest] as const;
                }
                const updated = new Map(latest);
                updated.set(key, { ...latestEntry, pinnedSinceMs });
                return [true, updated] as const;
              });
              if (!shouldContinuePin) {
                return;
              }
              yield* Effect.logInfo("orchestration-v2.driver-session.idle-release-deferred", {
                providerSessionId: input.providerSessionId,
                pinnedForMs: now - pinnedSinceMs,
                ...(hasListeningAgentServer ? { listeningAgentServer: true } : {}),
                ...(holdsSkillHooks ? { skillHooks: true } : {}),
              });
              return "retry";
            }
            yield* Effect.logWarning("orchestration-v2.driver-session.idle-release-pin-expired", {
              providerSessionId: input.providerSessionId,
              pinnedForMs: now - pinnedSinceMs,
            });
          }
          // Closing skips the threads' own idle unloads, so archive delivered children first.
          yield* Effect.forEach(
            entry.idleThreadUnloads,
            ([providerThreadId, pending]) =>
              unloadIdleThread({
                providerSessionId: input.providerSessionId,
                threadId: pending.threadId,
                providerThreadId,
                generation: pending.generation,
                expectedRuntime: input.expectedRuntime,
                archiveOnly: true,
              }),
            { discard: true },
          );
          // Adapter probes yield; the generation guard revalidates the idle decision.
          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: "idle_timeout",
            cancelIdleFiber: false,
            onlyIfIdleGeneration: input.generation,
            expectedRuntime: input.expectedRuntime,
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
                providerSessionId: input.providerSessionId,
                cause,
              }),
            ),
          );
        },
      );

      // An open connection dies when its network is gone, or when a tunnel (an interface without a
      // hardware address) takes over or ends. It usually lives on between two network cards.
      // A sandbox can forbid the list, and then no connection counts as dead.
      const areOnNetworkCards = (...addresses: ReadonlyArray<string | undefined>) =>
        Effect.sync(() => {
          const entries = Object.values(networkInterfaces()).flat();
          const cards = entries.filter((entry) => entry?.mac !== "00:00:00:00:00:00");
          return addresses.every((address) => cards.some((card) => card?.address === address));
        }).pipe(Effect.catchCause(() => Effect.succeed(true)));

      // After a network change an agent waits minutes for an answer on its dead connection. This runs
      // the idle release now, with its guards for background work and dev servers. The timer it
      // overtakes may be releasing already, so it is left to find its work done.
      const dropIdleConnection = Effect.fn("ProviderSessionManager.dropIdleConnection")(function* (
        entry: LiveSessionEntry,
        threadId: ThreadId,
      ) {
        const { providerSessionId } = entry.runtime;
        if (!entry.supportsMultipleProviderThreads && entry.idleFiber !== null) {
          // SCIENT-FORK: the idle generation and runtime identify the owner this releases.
          yield* releaseIfStillIdle({
            providerSessionId,
            generation: entry.idleGeneration,
            expectedRuntime: entry.runtime,
          });
        }
        for (const [providerThreadId, { threadId: owner, generation }] of entry.idleThreadUnloads) {
          if (owner !== threadId) continue;
          yield* unloadIdleThread({
            providerSessionId,
            threadId,
            providerThreadId,
            generation,
            expectedRuntime: entry.runtime, // SCIENT-FORK
          });
        }
      });

      const withActivityError = <A, E, R>(
        providerSessionId: ProviderSessionId,
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, ProviderSessionActivityError, R> =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.fail(
              new ProviderSessionActivityError({
                providerSessionId,
                cause,
              }),
            ),
          ),
        );

      // Provider activity restarts the pin budget, so background work that keeps
      // reporting progress is never cut off; only work that outlives the process
      // and went silent for maxIdlePinMs is released. Progress events can be
      // frequent, so keep this untraced.
      const scheduleIdleReleaseInternal = Effect.fnUntraced(function* (
        providerSessionId: ProviderSessionId,
        options?: { readonly providerActivity?: boolean },
      ) {
        const key = sessionKey(providerSessionId);
        const current = yield* Ref.get(sessions);
        const entry = current.get(key);
        if (entry === undefined || entry.busyTurns.size > 0) {
          return;
        }

        // A pending update can skip the timer. Register the checking fiber before it can release.
        yield* Effect.gen(function* () {
          const idleFiber = yield* Effect.fiber;
          const registered = yield* Ref.modify(sessions, (latest) => {
            const latestEntry = latest.get(key);
            if (latestEntry?.runtime !== entry.runtime || latestEntry.busyTurns.size > 0) {
              return [undefined, latest] as const;
            }
            // SCIENT-FORK: the generation identifies this check, as startup holds expect.
            const generation = latestEntry.idleGeneration + 1;
            const updated = new Map(latest);
            updated.set(key, {
              ...latestEntry,
              idleGeneration: generation,
              idleFiber,
              ...(options?.providerActivity === true ? { pinnedSinceMs: null } : {}),
            });
            return [{ previous: latestEntry.idleFiber, generation }, updated] as const;
          });
          if (registered === undefined) return;
          yield* cancelIdleFiber(registered.previous);
          yield* checkWhenIdle(
            entry.runtime,
            releaseIfStillIdle({
              providerSessionId,
              generation: registered.generation,
              expectedRuntime: entry.runtime,
            }),
            undefined,
            entry.requestIdleRelease,
          );
        }).pipe(Effect.forkIn(layerScope, { startImmediately: true }));
      });

      const scheduleIdleRelease = (providerSessionId: ProviderSessionId) =>
        withActivityError(providerSessionId, scheduleIdleReleaseInternal(providerSessionId));

      // SCIENT-FORK:START — a pending canonical start keeps its session out of idle release.
      const startupReservations = makeStartupSessionReservations({
        sessions,
        sessionKey,
        isReleasing: (runtime) => releasingRuntimes.has(runtime),
        cancelIdleFiber,
        // A pending installation update still skips the timer once the hold ends.
        forkIdleTimer: (input) =>
          Ref.get(sessions).pipe(
            Effect.flatMap((current) =>
              checkWhenIdle(
                input.expectedRuntime,
                releaseIfStillIdle(input),
                undefined,
                current.get(sessionKey(input.providerSessionId))?.requestIdleRelease,
              ).pipe(Effect.forkIn(layerScope)),
            ),
          ),
      });
      // SCIENT-FORK:END

      const touchActivity = (
        providerSessionId: ProviderSessionId,
        options?: { readonly providerActivity?: boolean },
      ) =>
        withActivityError(
          providerSessionId,
          scheduleIdleReleaseInternal(providerSessionId, options),
        );

      const attachThread = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) =>
        withActivityError(
          input.providerSessionId,
          Ref.modify(sessions, (current) => {
            const entry = current.get(sessionKey(input.providerSessionId));
            if (entry === undefined || entry.attachedThreadIds.has(input.threadId)) {
              return [undefined, current] as const;
            }
            const updated = new Map(current);
            // Clearing the idle fiber keeps a pending idle release from removing the session
            // while the attach yields; ensureThreadAttached schedules a fresh one when done.
            updated.set(sessionKey(input.providerSessionId), {
              ...entry,
              attachedThreadIds: new Set([...entry.attachedThreadIds, input.threadId]),
              idleFiber: null,
            });
            return [{ runtime: entry.runtime, idleFiber: entry.idleFiber }, updated] as const;
          }),
        );

      const removeThreadAttachment = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
      }) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (
            entry === undefined ||
            entry.runtime !== input.runtime ||
            !entry.attachedThreadIds.has(input.threadId)
          ) {
            return current;
          }
          const attachedThreadIds = new Set(entry.attachedThreadIds);
          attachedThreadIds.delete(input.threadId);
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.delete(input.threadId);
          const updated = new Map(current);
          updated.set(key, {
            ...entry,
            attachedThreadIds,
            loadedProviderThreadKeyByThread,
          });
          return updated;
        });

      const isProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
      }) =>
        Ref.get(sessions).pipe(
          Effect.map(
            (current) =>
              current
                .get(sessionKey(input.providerSessionId))
                ?.loadedProviderThreadKeyByThread.get(input.threadId) === input.providerThreadKey,
          ),
        );

      const forgetProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
      }) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (
            entry?.runtime !== input.runtime ||
            !entry.loadedProviderThreadKeyByThread.has(input.threadId)
          ) {
            return current;
          }
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.delete(input.threadId);
          return new Map(current).set(key, { ...entry, loadedProviderThreadKeyByThread });
        });

      const markProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
        readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
      }) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (entry?.runtime !== input.runtime || !entry.attachedThreadIds.has(input.threadId)) {
            return current;
          }
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.set(input.threadId, input.providerThreadKey);
          const updated = new Map(current);
          updated.set(key, { ...entry, loadedProviderThreadKeyByThread });
          return updated;
        });

      const ensureThreadAttached = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerInstanceId: ProviderInstanceId;
      }) =>
        Effect.suspend(() => {
          let attachedTo: ProviderAdapter.ProviderAdapterSessionRuntime | undefined;
          let preparedForCleanup: PreparedMcpCredential | undefined;
          let reservationDropped = false;
          let idleFiberCleared = false;
          const dropReservation = () => {
            if (!reservationDropped && preparedForCleanup?.mcpCredentialId !== undefined) {
              reservationDropped = true;
              dropMcpCredentialReservation(input.threadId, preparedForCleanup.mcpCredentialId);
            }
          };
          // Lock attach through rollback so concurrent attaches cannot observe an attachment about to be undone.
          const attach = Effect.gen(function* () {
            const attached = yield* attachThread(input).pipe(
              // Record without interruption so cleanup undoes only this call's attachment.
              Effect.tap((result) =>
                Effect.sync(() => {
                  attachedTo = result?.runtime;
                  idleFiberCleared = result?.idleFiber != null;
                }),
              ),
              Effect.uninterruptible,
            );
            if (attached !== undefined) {
              yield* cancelIdleFiber(attached.idleFiber);
              const attachedEntry = (yield* Ref.get(sessions)).get(
                sessionKey(input.providerSessionId),
              );
              if (attachedEntry === undefined) return;
              // SCIENT-FORK:START — a shared session may attach a thread in another workspace.
              const attachedThread = yield* projectionStore
                .getThread(input.threadId)
                .pipe(Effect.orDie);
              const attachedProject = Option.isSome(projectService)
                ? yield* projectService.value.getById(attachedThread.projectId).pipe(Effect.orDie)
                : Option.none();
              const pluginCwd =
                attachedThread.worktreePath ??
                (Option.isSome(attachedProject)
                  ? attachedProject.value.workspaceRoot
                  : attachedEntry.runtime.providerSession.cwd);
              // SCIENT-FORK:END
              const prepared = yield* prepareMcpSession(
                input.threadId,
                input.providerInstanceId,
                attachedEntry.exposedRuntime,
                // SCIENT-FORK:START Scient Extensions connector delivery
                input.providerSessionId,
                pluginCwd,
                // SCIENT-FORK:END
              );
              preparedForCleanup = prepared;
              if (prepared.mcpCredentialId !== undefined) {
                const mcpCredentialId = prepared.mcpCredentialId;
                const recorded = yield* Ref.modify(sessions, (current) => {
                  const key = sessionKey(input.providerSessionId);
                  const entry = current.get(key);
                  if (entry === undefined || !entry.attachedThreadIds.has(input.threadId)) {
                    return [false, current] as const;
                  }
                  const mcpCredentialIdByThread = new Map(entry.mcpCredentialIdByThread);
                  mcpCredentialIdByThread.set(input.threadId, mcpCredentialId);
                  const updated = new Map(current);
                  updated.set(key, { ...entry, mcpCredentialIdByThread });
                  return [true, updated] as const;
                });
                // Detached while preparing: its detach found no credential to end, so this does.
                if (!recorded && Option.isSome(mcpGateway)) {
                  yield* mcpGateway.value.revokeCredential(mcpCredentialId);
                }
              }
              const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
              if (entry !== undefined) {
                yield* withActivityError(
                  input.providerSessionId,
                  writeProviderSessionEvents({
                    runtime: entry.runtime,
                    threadIds: [input.threadId],
                    type: "provider-session.attached",
                    payload: entry.runtime.providerSession,
                  }),
                );
              }
            }
          }).pipe(
            Effect.onExit((exit) =>
              Exit.isFailure(exit)
                ? attachedTo === undefined
                  ? Effect.void
                  : removeThreadAttachment({ ...input, runtime: attachedTo }).pipe(
                      Effect.andThen(
                        Effect.suspend(() => {
                          dropReservation();
                          if (preparedForCleanup === undefined) return Effect.void;
                          const { issued, mcpCredentialId } = preparedForCleanup;
                          const attachedRuntime = attachedTo;
                          // As in release: a replacement session (or an open
                          // configuring one) may have taken the credential up.
                          return mcpPrepareLock.withLock(
                            input.threadId,
                            Ref.get(sessions).pipe(
                              Effect.flatMap((current) => {
                                const heldElsewhere =
                                  (mcpCredentialId !== undefined &&
                                    isMcpCredentialReserved(input.threadId, mcpCredentialId)) ||
                                  Array.from(current.values()).some(
                                    (other) =>
                                      other.runtime !== attachedRuntime &&
                                      (other.attachedThreadIds.has(input.threadId) ||
                                        (mcpCredentialId !== undefined &&
                                          other.mcpCredentialIdByThread.get(input.threadId) ===
                                            mcpCredentialId)),
                                  );
                                if (heldElsewhere) return Effect.void;
                                if (issued) return clearMcpSession(input.threadId, mcpCredentialId);
                                // A reused credential stays for the processes holding it, but the
                                // gateway route this attempt restored ends: the provider kept running
                                // could otherwise reach upstream servers for a thread it no longer has.
                                return mcpCredentialId !== undefined && Option.isSome(mcpGateway)
                                  ? mcpGateway.value.revokeCredential(mcpCredentialId)
                                  : Effect.void;
                              }),
                            ),
                          );
                        }),
                      ),
                    )
                : Effect.void,
            ),
            Effect.ensuring(
              Effect.suspend(() =>
                idleFiberCleared
                  ? scheduleIdleRelease(input.providerSessionId).pipe(Effect.ignore)
                  : Effect.void,
              ),
            ),
          );
          return threadAttachment
            .withLock(threadAttachmentKey(input), attach)
            .pipe(Effect.ensuring(Effect.sync(dropReservation)));
        });

      // Marks only the entry this runtime belongs to: a released or replaced session must not
      // gain a busy turn that never ends. Succeeds with whether the turn was marked.
      const markBusy = (
        providerSessionId: ProviderSessionId,
        turnKey: string,
        runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
      ) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(providerSessionId);
            const marked = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined || entry.runtime !== runtime) {
                return [undefined, current] as const;
              }
              const updated = new Map(current);
              updated.set(key, {
                ...entry,
                busyTurns: new Set(entry.busyTurns).add(turnKey),
                idleFiber: null,
                pinnedSinceMs: null,
              });
              return [{ idleFiber: entry.idleFiber }, updated] as const;
            });
            if (marked === undefined) return false;
            yield* cancelIdleFiber(marked.idleFiber);
            return true;
          }),
        );

      const markIdle = (
        providerSessionId: ProviderSessionId,
        providerThreadId: ProviderThreadId,
        runOrdinal: number,
        runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
      ) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(providerSessionId);
            const matched = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined || entry.runtime !== runtime) {
                return [false, current] as const;
              }
              const busyTurns = new Set(entry.busyTurns);
              busyTurns.delete(busyTurnKey(providerThreadId, runOrdinal));
              const updated = new Map(current);
              updated.set(key, {
                ...entry,
                busyTurns,
              });
              return [true, updated] as const;
            });
            if (!matched) return;
            yield* scheduleIdleReleaseInternal(providerSessionId);
            yield* scheduleThreadUnload(providerSessionId, providerThreadId);
          }),
        );

      const hasBusyTurn = (entry: LiveSessionEntry, providerThreadId: ProviderThreadId) => {
        const prefix = busyTurnPrefix(providerThreadId);
        for (const turnKey of entry.busyTurns) {
          if (turnKey.startsWith(prefix)) return true;
        }
        return false;
      };

      const updateIdleThreadUnload = (
        providerSessionId: ProviderSessionId,
        providerThreadId: ProviderThreadId,
        update: (current: IdleThreadUnload | undefined) => IdleThreadUnload | undefined,
      ) =>
        Ref.modify(sessions, (current) => {
          const key = sessionKey(providerSessionId);
          const entry = current.get(key);
          if (entry === undefined) return [undefined, current] as const;
          const previous = entry.idleThreadUnloads.get(providerThreadId);
          const next = update(previous);
          const idleThreadUnloads = new Map(entry.idleThreadUnloads);
          if (next === undefined) idleThreadUnloads.delete(providerThreadId);
          else idleThreadUnloads.set(providerThreadId, next);
          const updated = new Map(current);
          updated.set(key, { ...entry, idleThreadUnloads });
          return [previous, updated] as const;
        });

      // Never repeats, so a timer of an earlier load cannot unload a later one.
      let unloadGeneration = 0;

      /**
       * Called before the thread is resumed or given a turn, so an unload
       * cannot land between a resume that found the thread loaded and the turn
       * that relies on it.
       */
      const holdThreadLoaded = Effect.fn("ProviderSessionManager.holdThreadLoaded")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly threadId: ThreadId;
          readonly providerThread: OrchestrationV2ProviderThread;
        }) {
          const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
          if (
            entry === undefined ||
            !entry.supportsMultipleProviderThreads ||
            entry.exposedRuntime.unloadThread === undefined ||
            input.providerThread.nativeThreadRef === null
          ) {
            return;
          }
          const previous = yield* updateIdleThreadUnload(
            input.providerSessionId,
            input.providerThread.id,
            () => ({
              threadId: input.threadId,
              providerThread: input.providerThread,
              generation: ++unloadGeneration,
              fiber: null,
            }),
          );
          yield* cancelIdleFiber(previous?.fiber ?? null);
        },
      );

      const scheduleThreadUnload = Effect.fn("ProviderSessionManager.scheduleThreadUnload")(
        function* (providerSessionId: ProviderSessionId, providerThreadId: ProviderThreadId) {
          const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
          if (entry === undefined || hasBusyTurn(entry, providerThreadId)) return;
          const pending = entry.idleThreadUnloads.get(providerThreadId);
          if (pending === undefined) return;
          const generation = ++unloadGeneration;
          const fiber = yield* checkWhenIdle(
            entry.runtime,
            unloadIdleThread({
              providerSessionId,
              threadId: pending.threadId,
              providerThreadId,
              generation,
              expectedRuntime: entry.runtime,
            }),
            providerThreadId,
          ).pipe(Effect.forkIn(entry.scope));
          const previous = yield* updateIdleThreadUnload(
            providerSessionId,
            providerThreadId,
            (current) =>
              current?.generation === pending.generation
                ? { ...current, generation, fiber }
                : current,
          );
          yield* cancelIdleFiber(
            previous?.generation === pending.generation ? previous.fiber : fiber,
          );
        },
      );

      // Provider clients list a delegated child as an ordinary conversation, so a
      // terminal one is archived once its delivery is settled or disposed.
      const delegatedChildArchive = Effect.fn("ProviderSessionManager.delegatedChildArchive")(
        function* (threadId: ThreadId) {
          const { thread, runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
            runStatuses: [],
            includeLatestRun: true,
          });
          // The task record of a child from a linked environment is there, and its result is read
          // from the projection here, so only its own work decides.
          if (thread.delegatedFrom != null) {
            const status = runs.at(-1)?.status;
            return status === undefined ||
              (status !== "queued" && !WORKING_RUN_STATUSES.includes(status))
              ? "ready"
              : undefined;
          }
          // Follow-up tasks name their run; the initial task is the node the child forked from.
          const taskId =
            runs.at(-1)?.delegatedTaskId ??
            (thread.forkedFrom?.type === "node" ? thread.forkedFrom.nodeId : undefined);
          const parentThreadId = thread.lineage.parentThreadId;
          if (parentThreadId === null || taskId === undefined) return undefined;
          const task = (yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
            subagentIds: [taskId],
          })).subagents[0];
          if (
            task?.origin !== "app_owned" ||
            task.childThreadId !== threadId ||
            (task.status !== "completed" &&
              task.status !== "failed" &&
              task.status !== "cancelled" &&
              task.status !== "interrupted")
          ) {
            return undefined;
          }
          const delivery = task.completionDelivery?.state;
          if (delivery === "pending" || delivery === "claimed") return "awaiting_delivery";
          return delivery === "delivered" || delivery === "acknowledged" || delivery === "disposed"
            ? "ready"
            : undefined;
        },
        (effect) => effect.pipe(Effect.orElseSucceed(() => undefined)),
      );

      // The projection includes native children owned by other app threads;
      // lock each owner so an attached child stays loaded and later attaches wait.
      const unloadUnattachedProviderThreads = Effect.fn(
        "ProviderSessionManager.unloadUnattachedProviderThreads",
      )(function* (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
        readonly unloadThread: ProviderAdapter.ProviderAdapterSessionRuntime["unloadThread"];
        readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
        /** Unloading kills background terminals, so a handoff keeps a busy child loaded. */
        readonly keepWithPendingWork: boolean;
        // SCIENT-FORK: detach waits for each native unload before another runtime takes over.
        readonly awaitClosed?: boolean;
      }) {
        const unloadThread = input.unloadThread;
        if (unloadThread === undefined) return;
        const key = sessionKey(input.providerSessionId);
        for (const providerThread of input.providerThreads) {
          if (providerThread.nativeThreadRef === null) continue;
          const ownerThreadId = providerThread.appThreadId ?? input.threadId;
          yield* threadAttachment.withLock(
            threadAttachmentKey({
              providerSessionId: input.providerSessionId,
              threadId: ownerThreadId,
            }),
            Effect.gen(function* () {
              const entry = (yield* Ref.get(sessions)).get(key);
              if (entry?.runtime !== input.runtime || entry.attachedThreadIds.has(ownerThreadId)) {
                return;
              }
              if (
                input.keepWithPendingWork &&
                (providerThread.ownerNodeId !== null || ownerThreadId !== input.threadId) &&
                entry.runtime.hasPendingBackgroundWorkForThread !== undefined &&
                (yield* entry.runtime
                  .hasPendingBackgroundWorkForThread(providerThread)
                  .pipe(Effect.orElseSucceed(() => true)))
              ) {
                return;
              }
              // An archived native thread is already unloaded; checking its delivery would only
              // repeat projection reads on every parent detach.
              if (entry.runtime.isThreadArchived?.(providerThread) === true) return;
              // An unattached child has no idle unload of its own, so archive a delivered one here.
              const archive = (yield* delegatedChildArchive(ownerThreadId)) === "ready";
              const unload = (archiveThread: boolean) =>
                unloadThread({
                  providerThread,
                  // SCIENT-FORK: see awaitClosed above.
                  ...(input.awaitClosed === true ? { awaitClosed: true } : {}),
                  archive: archiveThread,
                }).pipe(Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS));
              yield* unload(archive).pipe(
                Effect.catch((cause) =>
                  archive
                    ? Effect.logWarning("orchestration-v2.driver-session.detach-archive-failed", {
                        providerSessionId: input.providerSessionId,
                        threadId: ownerThreadId,
                        providerThreadId: providerThread.id,
                        cause,
                      }).pipe(Effect.andThen(unload(false)))
                    : Effect.fail(cause),
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning("orchestration-v2.driver-session.detach-unload-failed", {
                    providerSessionId: input.providerSessionId,
                    threadId: ownerThreadId,
                    providerThreadId: providerThread.id,
                    cause,
                  }),
                ),
              );
            }),
          );
        }
      });

      const unloadIdleThread = Effect.fn("ProviderSessionManager.unloadIdleThread")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly threadId: ThreadId;
          readonly providerThreadId: ProviderThreadId;
          readonly generation: number;
          readonly expectedRuntime: ProviderAdapter.ProviderAdapterSessionRuntime;
          /** Session release unloads only the threads it would archive, and never waits. */
          readonly archiveOnly?: boolean;
        }): Effect.fn.Return<void | "retry"> {
          // SCIENT-FORK:START — a regular idle unload can hold the lock while recording its
          // detach. A closing session must reach physical cleanup even during a pending write.
          const withAttachmentLock =
            input.archiveOnly === true
              ? <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
                  threadAttachment
                    .tryWithLock(key, effect)
                    .pipe(Effect.map(Option.getOrElse(() => "skipped" as const)))
              : threadAttachment.withLock;
          // SCIENT-FORK:END
          const outcome = yield* withAttachmentLock(
            threadAttachmentKey(input),
            Effect.gen(function* () {
              const key = sessionKey(input.providerSessionId);
              const entry = (yield* Ref.get(sessions)).get(key);
              const pending = entry?.idleThreadUnloads.get(input.providerThreadId);
              const unloadThread = entry?.exposedRuntime.unloadThread;
              if (
                entry === undefined ||
                // SCIENT-FORK:START — an idle timer never unloads a replacement native owner.
                entry.runtime !== input.expectedRuntime ||
                releasingRuntimes.has(entry.runtime) ||
                // SCIENT-FORK:END
                pending === undefined ||
                pending.generation !== input.generation ||
                unloadThread === undefined ||
                !entry.attachedThreadIds.has(input.threadId) ||
                hasBusyTurn(entry, pending.providerThread.id)
              ) {
                return "skipped" as const;
              }
              // Unloading kills background terminals; keep threads with pending work or a dev server loaded.
              const hasPendingWork =
                entry.runtime.hasPendingBackgroundWorkForThread === undefined
                  ? false
                  : yield* entry.runtime
                      .hasPendingBackgroundWorkForThread(pending.providerThread)
                      .pipe(Effect.catchCause(() => Effect.succeed(false)));
              if (
                hasPendingWork ||
                (input.archiveOnly !== true &&
                  (yield* hasListeningAgentServerFor(
                    new Set([input.threadId]),
                    input.providerSessionId,
                    entry.runtime.listenerLoadId?.(pending.providerThread),
                  )))
              ) {
                return "retry" as const;
              }
              const child = yield* delegatedChildArchive(input.threadId);
              // Unloading now would miss the archive once the parent takes the result.
              if (child === "awaiting_delivery") {
                return "retry" as const;
              }
              const archive = child === "ready";
              if (input.archiveOnly === true && !archive) return "skipped" as const;
              // null when skipped, otherwise whether this native thread is the app thread's loaded one.
              const unloadsLoadedThread = yield* Ref.modify(
                sessions,
                (current): readonly [boolean | null, Map<string, LiveSessionEntry>] => {
                  const latest = current.get(key);
                  if (
                    latest?.runtime !== entry.runtime ||
                    latest.idleThreadUnloads.get(input.providerThreadId)?.generation !==
                      input.generation
                  ) {
                    return [null, current];
                  }
                  const idleThreadUnloads = new Map(latest.idleThreadUnloads);
                  idleThreadUnloads.delete(input.providerThreadId);
                  // A native thread a fresh session replaced is not what the app thread has loaded.
                  const isCurrent = isLoadKeyFor(
                    latest.loadedProviderThreadKeyByThread.get(input.threadId),
                    pending.providerThread,
                  );
                  const loadedProviderThreadKeyByThread = new Map(
                    latest.loadedProviderThreadKeyByThread,
                  );
                  if (isCurrent) loadedProviderThreadKeyByThread.delete(input.threadId);
                  // SCIENT-FORK:START — detach re-joins this release if a handoff follows.
                  const idleUnloadedProviderThreads = new Map(latest.idleUnloadedProviderThreads);
                  // Once the current thread unloads, an older timer also reads as current: keep both.
                  if (isCurrent) {
                    const released = idleUnloadedProviderThreads.get(input.threadId) ?? [];
                    idleUnloadedProviderThreads.set(input.threadId, [
                      ...released
                        .filter((thread) => thread.id !== pending.providerThread.id)
                        .slice(1 - MAX_REMEMBERED_IDLE_RELEASES),
                      pending.providerThread,
                    ]);
                  }
                  // SCIENT-FORK:END
                  const updated = new Map(current);
                  updated.set(key, {
                    ...latest,
                    loadedProviderThreadKeyByThread,
                    idleThreadUnloads,
                    idleUnloadedProviderThreads,
                  });
                  return [isCurrent, updated];
                },
              );
              if (unloadsLoadedThread === null) return "skipped" as const;
              const unload = (archiveThread: boolean) =>
                unloadThread({
                  providerThread: pending.providerThread,
                  archive: archiveThread,
                }).pipe(Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS));
              yield* unload(archive).pipe(
                // A failed or timed-out archive may have left the thread loaded.
                Effect.catch((cause) =>
                  archive
                    ? Effect.logWarning("orchestration-v2.driver-session.idle-archive-failed", {
                        providerSessionId: input.providerSessionId,
                        threadId: input.threadId,
                        providerThreadId: pending.providerThread.id,
                        cause,
                      }).pipe(Effect.andThen(unload(false)))
                    : Effect.fail(cause),
                ),
                Effect.andThen(() =>
                  Ref.modify(sessions, (current) => {
                    const latest = current.get(key);
                    if (latest?.runtime !== entry.runtime || !unloadsLoadedThread) {
                      return [false, current] as const;
                    }
                    // Session updates go to every attached thread, so a shared process that kept
                    // its finished threads attached wrote each update once per thread ever run.
                    const detach =
                      latest.supportsMultipleProviderThreads &&
                      !latest.loadedProviderThreadKeyByThread.has(input.threadId) &&
                      ![...latest.idleThreadUnloads.values()].some(
                        (other) => other.threadId === input.threadId,
                      );
                    const attachedThreadIds = new Set(latest.attachedThreadIds);
                    if (detach) attachedThreadIds.delete(input.threadId);
                    if (detach) latest.internetAddressByThread.delete(input.threadId);
                    return [
                      detach,
                      new Map(current).set(key, {
                        ...latest,
                        attachedThreadIds,
                        ...(detach ? { lastDetachedThreadId: input.threadId } : {}),
                      }),
                    ] as const;
                  }),
                ),
                Effect.flatMap((detached) =>
                  detached
                    ? writeIdleDetachEvent({
                        runtime: entry.runtime,
                        threadId: input.threadId,
                      })
                    : Effect.void,
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning("orchestration-v2.driver-session.idle-unload-failed", {
                    providerSessionId: input.providerSessionId,
                    threadId: input.threadId,
                    providerThreadId: pending.providerThread.id,
                    cause,
                  }),
                ),
              );
              return "unloaded" as const;
            }),
          );
          // Native subagent threads hold their own MCP servers until unloaded; outside the
          // lock because each child's owner lock is taken in turn.
          if (outcome === "unloaded" && input.archiveOnly !== true) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
            const projection = yield* Effect.option(
              projectionStore.getThreadRecords(input.threadId, ["providerThreads"], {
                providerThreadSessionId: input.providerSessionId,
              }),
            );
            if (entry?.supportsMultipleProviderThreads === true && Option.isSome(projection)) {
              yield* unloadUnattachedProviderThreads({
                providerSessionId: input.providerSessionId,
                threadId: input.threadId,
                runtime: entry.runtime,
                unloadThread: entry.exposedRuntime.unloadThread,
                providerThreads: projection.value.providerThreads.filter(
                  (providerThread) =>
                    (providerThread.appThreadId ?? input.threadId) !== input.threadId,
                ),
                keepWithPendingWork: true,
              });
            }
          }
          if (outcome === "retry") return "retry";
        },
      );

      const observeActivity = (
        providerSessionId: ProviderSessionId,
        activity: Effect.Effect<void, ProviderSessionActivityError>,
      ) =>
        activity.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
              providerSessionId,
              cause,
            }),
          ),
        );

      const makeEventSubscription = Effect.fn("ProviderSessionManager.makeEventSubscription")(
        function* (
          subscribers: LiveSessionEntry["eventSubscribers"],
          accept: SessionSubscriber["accept"],
          // SCIENT-FORK:START — bind the running-fork text consumer to this exact runtime.
          runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
          // SCIENT-FORK:END
        ): Effect.fn.Return<ProviderAdapter.ProviderTextSnapshotSubscription> {
          const queue = yield* Queue.unbounded<ProviderSessionEventSignal, Cause.Done>();
          const subscriberId = yield* Ref.getAndUpdate(nextSubscriberId, (value) => value + 1);
          const subscriber: SessionSubscriber = {
            queue,
            accept,
            closed: yield* Deferred.make<void>(),
            consuming: false,
          };
          yield* Ref.update(subscribers, (current) => {
            const updated = new Map(current);
            updated.set(subscriberId, subscriber);
            return updated;
          });
          // SCIENT-FORK:START — close below ends the text consumer before this removal.
          const removeSubscription = Ref.modify(subscribers, (current) => {
            // SCIENT-FORK:END
            if (!current.has(subscriberId)) {
              return [false, current] as const;
            }
            const updated = new Map(current);
            updated.delete(subscriberId);
            return [true, updated] as const;
          }).pipe(
            Effect.flatMap((removed) =>
              removed
                ? Queue.clear(queue).pipe(Effect.andThen(Queue.end(queue)), Effect.asVoid)
                : Effect.void,
            ),
            // Detached so the consumer's run failure is not ordered behind release cleanup.
            Effect.andThen(
              Effect.suspend(() => {
                const cleanup = subscriberReleaseCleanup.get(queue);
                subscriberReleaseCleanup.delete(queue);
                return cleanup === undefined ? Effect.void : FiberSet.run(releaseCleanups, cleanup);
              }),
            ),
          );
          // SCIENT-FORK:START — end this subscriber's running-fork text consumer first.
          const unsubscribe = textSnapshotRegistry.closeSubscription(
            subscriberId,
            removeSubscription,
          );
          // SCIENT-FORK:END
          const events = Stream.fromQueue(queue).pipe(
            Stream.onStart(
              Effect.sync(() => {
                subscriber.consuming = true;
              }),
            ),
            Stream.mapEffect((signal) =>
              signal.type === "event"
                ? Effect.succeed(signal.event)
                : Effect.failCause(signal.cause),
            ),
            Stream.ensuring(unsubscribe),
          );
          // The stream ends before its last events are stored, so only the consumer's own close counts.
          const close = unsubscribe.pipe(
            Effect.andThen(Deferred.succeed(subscriber.closed, undefined)),
            Effect.asVoid,
          );
          // SCIENT-FORK:START — running-fork text consumer bound to this exact subscriber.
          return textSnapshotRegistry.subscription({ subscriberId, runtime, queue, events, close });
          // SCIENT-FORK:END
        },
      );

      const decorateRuntime = (
        runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
        mcpSessionInjection: boolean,
        eventSubscribers: LiveSessionEntry["eventSubscribers"],
        sessionScope: Scope.Closeable,
        preparingCompactions: LiveSessionEntry["preparingCompactions"],
        readyCompactions: LiveSessionEntry["readyCompactions"],
      ): ProviderAdapter.ProviderAdapterSessionRuntime => {
        const providerSessionId = runtime.providerSessionId;
        const prepareCompaction = runtime.prepareCompaction;
        const applyPreparedCompaction = runtime.applyPreparedCompaction;
        const discardPreparedCompaction = runtime.discardPreparedCompaction;
        const releaseReadyCompaction = (
          prepared: ProviderAdapter.ProviderAdapterPreparedCompaction,
        ) =>
          Ref.update(readyCompactions, (ready) => {
            const next = new Set(ready);
            next.delete(prepared.nativeThreadId);
            return next;
          });
        // SCIENT-FORK:START — subscribers never see the native event consumer or text-snapshot owner.
        const subscribeEvents = (accept?: SessionSubscriber["accept"]) =>
          makeEventSubscription(eventSubscribers, accept, runtime);
        const subscriberRuntime = { ...runtime };
        delete subscriberRuntime.eventConsumer;
        delete subscriberRuntime.textSnapshots;
        // SCIENT-FORK:END
        const turnMetrics = (operation: string, model?: string) =>
          withMetrics({
            counter: providerTurnsTotal,
            ...(operation === "send" ? { timer: providerTurnDuration } : {}),
            attributes: {
              provider: runtime.driver,
              operation,
              modelFamily: normalizeModelMetricLabel(model),
            },
          });
        // A start, continuation or compaction keeps the session busy until its turn.terminal.
        const busyTurn = <E>(
          input: Pick<
            ProviderAdapter.ProviderAdapterTurnInput,
            "threadId" | "providerThread" | "runOrdinal" | "runId"
          >,
          run: () => Effect.Effect<void, E>,
        ) =>
          // SCIENT-FORK:START — cancel pending unloads before attach; in-flight unloads own the lock.
          holdThreadLoaded({
            providerSessionId,
            threadId: input.threadId,
            providerThread: input.providerThread,
          }).pipe(
            Effect.andThen(
              observeActivity(
                providerSessionId,
                ensureThreadAttached({
                  providerSessionId,
                  threadId: input.threadId,
                  providerInstanceId: runtime.instanceId,
                }),
              ),
            ),
            // SCIENT-FORK:END
            Effect.andThen(
              claimPiFile(
                sessionScope,
                runtime.driver,
                input.providerThread.nativeThreadRef?.nativeId,
              ),
            ),
            // Failed or stopped starts may omit turn.terminal; clear their turns so sessions can idle.
            Effect.andThen(
              Effect.acquireUseRelease(
                markBusy(
                  providerSessionId,
                  busyTurnKey(input.providerThread.id, input.runOrdinal),
                  runtime,
                ).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
                      providerSessionId,
                      cause,
                    }).pipe(Effect.as(true)),
                  ),
                  // A release between attach and markBusy leaves nothing to mark: fail the
                  // start instead of running it on a runtime being torn down.
                  Effect.flatMap((marked) =>
                    marked
                      ? Effect.void
                      : Effect.fail(
                          new ProviderAdapter.ProviderAdapterTurnStartError({
                            driver: runtime.driver,
                            threadId: input.threadId,
                            providerThreadId: input.providerThread.id,
                            runId: input.runId,
                            cause: "The provider session was released while the turn started.",
                          }),
                        ),
                  ),
                ),
                run,
                (_, exit) =>
                  Exit.isFailure(exit)
                    ? observeActivity(
                        providerSessionId,
                        markIdle(
                          providerSessionId,
                          input.providerThread.id,
                          input.runOrdinal,
                          runtime,
                        ),
                      ).pipe(
                        // A failed start can leave its native thread gone (Claude rejecting a
                        // resume), so the next start must ask the adapter to resume it again.
                        Effect.andThen(
                          forgetProviderThreadLoaded({
                            providerSessionId,
                            threadId: input.threadId,
                            runtime,
                          }),
                        ),
                      )
                    : Effect.void,
              ),
            ),
          );
        // SCIENT-FORK: named so the Continue fallback below can start through it.
        const exposed: ProviderAdapter.ProviderAdapterSessionRuntime = {
          // SCIENT-FORK:START — the manager alone reads the running-fork text subscription.
          ...subscriberRuntime,
          mcpSessionInjection,
          subscribeTextSnapshotEvents: subscribeEvents,
          subscribeEvents: (accept) => plainEventSubscription(subscribeEvents(accept)),
          // SCIENT-FORK:END
          // Pi replaces its session snapshot as metadata changes.
          get providerSession() {
            return runtime.providerSession;
          },
          events: Stream.unwrap(
            subscribeEvents().pipe(
              Effect.map(({ events, close }) => events.pipe(Stream.ensuring(close))),
            ),
          ),
          ensureThread: (input) =>
            observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId: input.threadId,
                providerInstanceId: runtime.instanceId,
              }),
            ).pipe(
              Effect.andThen(
                claimPiFile(
                  sessionScope,
                  runtime.driver,
                  input.existingProviderThread?.nativeThreadRef?.nativeId,
                ),
              ),
              Effect.andThen(runtime.ensureThread(input)),
              Effect.tap((thread) =>
                claimPiFile(sessionScope, runtime.driver, thread.nativeThreadRef?.nativeId),
              ),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  threadId: input.threadId,
                  runtime,
                  providerThreadKey: providerThreadLoadKey({
                    runtime,
                    providerThread,
                    modelSelection: input.modelSelection,
                    runtimePolicy: input.runtimePolicy,
                  }),
                }),
              ),
            ),
          resumeThread: (input) => {
            const threadId = input.threadId ?? input.providerThread.appThreadId;
            if (threadId === null || threadId === undefined) {
              return runtime.resumeThread(input);
            }
            const providerThreadKey = providerThreadLoadKey({
              runtime,
              providerThread: input.providerThread,
              ...(input.modelSelection === undefined
                ? {}
                : { modelSelection: input.modelSelection }),
              ...(input.runtimePolicy === undefined ? {} : { runtimePolicy: input.runtimePolicy }),
            });
            return claimPiFile(
              sessionScope,
              runtime.driver,
              input.providerThread.nativeThreadRef?.nativeId,
            ).pipe(
              // SCIENT-FORK:START — invalidate idle unloading before waiting for its attach lock.
              Effect.andThen(
                holdThreadLoaded({
                  providerSessionId,
                  threadId,
                  providerThread: input.providerThread,
                }),
              ),
              // SCIENT-FORK:END
              Effect.andThen(
                observeActivity(
                  providerSessionId,
                  ensureThreadAttached({
                    providerSessionId,
                    threadId,
                    providerInstanceId: runtime.instanceId,
                  }),
                ),
              ),
              Effect.andThen(
                isProviderThreadLoaded({ providerSessionId, threadId, providerThreadKey }),
              ),
              Effect.flatMap((loaded) =>
                loaded
                  ? Effect.succeed(input.providerThread)
                  : Effect.gen(function* () {
                      const loadedAt = yield* DateTime.now;
                      const resumed = yield* runtime.resumeThread(input);
                      const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
                      if (entry?.runtime === runtime) {
                        yield* settleLeftoverSubagents(runtime, threadId, resumed, loadedAt).pipe(
                          Effect.ignore({ log: true }),
                          Effect.forkIn(entry.scope),
                        );
                      }
                      return resumed;
                    }),
              ),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  threadId,
                  runtime,
                  providerThreadKey: providerThreadLoadKey({
                    runtime,
                    providerThread,
                    ...(input.modelSelection === undefined
                      ? {}
                      : { modelSelection: input.modelSelection }),
                    ...(input.runtimePolicy === undefined
                      ? {}
                      : { runtimePolicy: input.runtimePolicy }),
                  }),
                }),
              ),
            );
          },
          forkThread: (input) =>
            observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId: input.targetThreadId,
                providerInstanceId: runtime.instanceId,
              }),
            ).pipe(
              Effect.andThen(runtime.forkThread(input)),
              Effect.tap((thread) =>
                claimPiFile(sessionScope, runtime.driver, thread.nativeThreadRef?.nativeId),
              ),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  threadId: input.targetThreadId,
                  runtime,
                  providerThreadKey: providerThreadLoadKey({
                    runtime,
                    providerThread,
                    ...(input.modelSelection === undefined
                      ? {}
                      : { modelSelection: input.modelSelection }),
                    ...(input.runtimePolicy === undefined
                      ? {}
                      : { runtimePolicy: input.runtimePolicy }),
                  }),
                }),
              ),
            ),
          startTurn: (input) =>
            busyTurn(input, () =>
              prepareTextCache(input.message.attachments).pipe(
                Effect.andThen(agentFeedbackMode),
                Effect.flatMap((agentFeedback) =>
                  runtime.startTurn({
                    ...input,
                    message: {
                      ...input.message,
                      text: expandComposerCitationsForProvider(input.message.text),
                    },
                    agentFeedback,
                  }),
                ),
                turnMetrics("send", input.modelSelection.model),
              ),
            ),
          ...(runtime.resumeTurn === undefined
            ? {}
            : {
                resumeTurn: (input: ProviderAdapter.ProviderAdapterResumeTurnInput) =>
                  busyTurn(input, () =>
                    agentFeedbackMode.pipe(
                      Effect.flatMap((agentFeedback) =>
                        runtime.resumeTurn!({ ...input, agentFeedback }),
                      ),
                      turnMetrics("resume", input.modelSelection.model),
                    ),
                  ),
              }),
          ...(runtime.compactThread === undefined
            ? {}
            : {
                compactThread: (input: ProviderAdapter.ProviderAdapterTurnInput) =>
                  busyTurn(input, () =>
                    agentFeedbackMode.pipe(
                      Effect.flatMap((agentFeedback) =>
                        runtime.compactThread!({ ...input, agentFeedback }),
                      ),
                      turnMetrics("compact", input.modelSelection.model),
                    ),
                  ),
              }),
          ...(prepareCompaction === undefined
            ? {}
            : {
                prepareCompaction: (input) =>
                  Effect.acquireUseRelease(
                    Ref.update(preparingCompactions, (count) => count + 1),
                    () =>
                      prepareCompaction(input).pipe(
                        // Only an applied or discarded copy says it is done. Pi's extension takes its copy unseen.
                        Effect.tap((prepared) =>
                          prepared === null || applyPreparedCompaction === undefined
                            ? Effect.void
                            : Ref.update(readyCompactions, (ready) =>
                                new Set(ready).add(prepared.nativeThreadId),
                              ),
                        ),
                      ),
                    () => Ref.update(preparingCompactions, (count) => count - 1),
                  ),
              }),
          ...(applyPreparedCompaction === undefined
            ? {}
            : {
                applyPreparedCompaction: (input) =>
                  applyPreparedCompaction(input).pipe(
                    Effect.ensuring(releaseReadyCompaction(input.prepared)),
                  ),
              }),
          ...(discardPreparedCompaction === undefined
            ? {}
            : {
                discardPreparedCompaction: (prepared) =>
                  discardPreparedCompaction(prepared).pipe(
                    Effect.ensuring(releaseReadyCompaction(prepared)),
                  ),
              }),
          steerTurn: (input) =>
            observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
              Effect.andThen(prepareTextCache(input.message.attachments)),
              Effect.andThen(
                runtime
                  .steerTurn({
                    ...input,
                    message: {
                      ...input.message,
                      text: expandComposerCitationsForProvider(input.message.text),
                    },
                  })
                  .pipe(turnMetrics("steer")),
              ),
            ),
          interruptTurn: Effect.fn("ProviderSessionManager.interruptTurn")(function* (
            input: ProviderAdapter.ProviderAdapterInterruptInput,
          ) {
            const { onlyIfActive, ...request } = input;
            if (onlyIfActive) {
              const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
              if (
                entry?.runtime !== runtime ||
                entry.scope !== sessionScope ||
                releasingRuntimes.has(runtime)
              ) {
                // A shared server can still be running this exact turn. Ask it directly without
                // touching the successor session or joining the close that is draining us.
                if (runtime.backgroundTaskProbeAfterStop !== undefined)
                  return yield* interruptBounded({
                    runtime,
                    request,
                    interruptTimeoutMs: PROVIDER_INTERRUPT_TIMEOUT_MS,
                  });
                return;
              }
            }
            yield* observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
              Effect.andThen(
                // SCIENT-FORK: preserve the pump/physical-close join outside native permits.
                interruptAndJoinRetirement({
                  runtime,
                  request,
                  readEntry: Ref.get(sessions).pipe(
                    Effect.map((entries) => entries.get(sessionKey(providerSessionId))),
                  ),
                  closeTimeoutMs: RELEASE_SCOPE_CLOSE_TIMEOUT_MS,
                  // A provider starved of memory can stop answering, so no caller may wait on it unbounded.
                  interruptTimeoutMs: PROVIDER_INTERRUPT_TIMEOUT_MS,
                  joinRetainedClose: () =>
                    Effect.suspend(() => {
                      const closing = closingSessions.get(sessionKey(providerSessionId));
                      return closing?.entry.runtime === runtime
                        ? awaitClosingEntry(closing)
                        : Effect.void;
                    }),
                }).pipe(turnMetrics("interrupt")),
              ),
            );
          }),
          respondToRuntimeRequest: (input) =>
            observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
              Effect.andThen(
                runtime
                  .respondToRuntimeRequest(input)
                  .pipe(turnMetrics("runtime-request-response")),
              ),
            ),
          // SCIENT-FORK:START — Continue on agents that cannot resume natively: the prompt OMP's
          // protocol needs too, as an ordinary turn through this manager's start.
          ...(runtime.resumeTurn === undefined
            ? {
                resumeTurn: (input: ProviderAdapter.ProviderAdapterResumeTurnInput) =>
                  exposed.startTurn(continuationTurnInput(input)),
              }
            : {}),
          // SCIENT-FORK:END
        };
        // SCIENT-FORK: returns the named runtime.
        return exposed;
      };

      const persistProviderSessionUpdate = Effect.fn(
        "ProviderSessionManager.persistProviderSessionUpdate",
      )(
        function* (
          entry: LiveSessionEntry,
          event: Extract<
            ProviderAdapter.ProviderAdapterEvent,
            { readonly type: "provider_session.updated" }
          >,
          replaceByThread?: ReadonlyMap<ThreadId, number>,
        ) {
          const key = sessionKey(entry.runtime.providerSessionId);
          const current = (yield* Ref.get(sessions)).get(key);
          if (current?.runtime !== entry.runtime) return [];
          const replaceProviderSessionSequences = [...current.attachedThreadIds].flatMap((id) => {
            const seq = replaceByThread?.get(id);
            return seq === undefined ? [] : [seq];
          });
          return yield* writeProviderSessionEvents({
            runtime: entry.runtime,
            threadIds: current.attachedThreadIds,
            type: "provider-session.updated",
            payload: event.providerSession,
            onlyIf: Ref.get(sessions).pipe(
              Effect.map((m) => m.get(key)?.runtime === entry.runtime),
            ),
            replaceProviderSessionSequences,
          });
        },
        (effect, entry) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.driver-session.status-persist-failed", {
                providerSessionId: entry.runtime.providerSessionId,
                cause,
              }).pipe(Effect.as([])),
            ),
          ),
      );

      const makeRetryStallWatch = (entry: LiveSessionEntry) => {
        const runningRetries = new Map<ProviderTurnId, ProviderRetryItem>();
        const stalledRetries = new Map<ProviderTurnId, ProviderRetryItem>();
        const stallTimers = new Map<ProviderTurnId, Fiber.Fiber<void>>();
        // Claude and Pi keep the retry row running while a recovered reply streams, so any
        // event on the retry's thread counts as the provider being alive.
        const activeSinceCheck = new Set<ProviderTurnId>();
        const noteThreadActivity = (event: ProviderAdapter.ProviderAdapterEvent) => {
          if (runningRetries.size === 0) return;
          const threadId =
            event.type === "turn_item.updated"
              ? event.turnItem.threadId
              : event.type === "message.updated"
                ? event.message.threadId
                : event.type === "node.updated"
                  ? event.node.threadId
                  : event.type === "plan.updated"
                    ? event.plan.threadId
                    : undefined;
          if (threadId === undefined) return;
          for (const item of runningRetries.values()) {
            if (item.threadId === threadId) activeSinceCheck.add(item.providerTurnId);
          }
        };
        // Stops the stalled turn; its interrupted terminal is then reported as the retry's failure.
        const stopStalledRetry = Effect.fn("ProviderSessionManager.stopStalledRetry")(
          function* (item: ProviderRetryItem) {
            if (runningRetries.get(item.providerTurnId) !== item) return;
            // The terminal this stop causes must not interrupt the stop itself.
            stallTimers.delete(item.providerTurnId);
            const current = (yield* Ref.get(sessions)).get(
              sessionKey(entry.runtime.providerSessionId),
            );
            if (current?.runtime !== entry.runtime) return;
            const { providerThread } = yield* projectionStore.getProviderControlContext(
              item.threadId,
              { providerThreadId: item.providerThreadId, providerTurnId: item.providerTurnId },
            );
            if (providerThread === undefined || runningRetries.get(item.providerTurnId) !== item)
              return;
            stalledRetries.set(item.providerTurnId, item);
            yield* entry.exposedRuntime
              .interruptTurn({ providerThread, providerTurnId: item.providerTurnId })
              .pipe(
                // A slow stop can still end the turn later, so that terminal keeps the retry failure.
                Effect.catchTags({
                  ProviderAdapterInterruptTimeoutError: (cause) =>
                    Effect.logWarning("orchestration-v2.provider-retry-stall-stop-timed-out", {
                      providerSessionId: entry.runtime.providerSessionId,
                      cause,
                    }),
                }),
              );
          },
          (effect, item) =>
            effect.pipe(
              Effect.catchCause((cause) =>
                Effect.sync(() => stalledRetries.delete(item.providerTurnId)).pipe(
                  Effect.andThen(
                    Effect.logWarning("orchestration-v2.provider-retry-stall-stop-failed", {
                      providerSessionId: entry.runtime.providerSessionId,
                      cause,
                    }),
                  ),
                ),
              ),
            ),
        );
        const stopStallTimer = (providerTurnId: ProviderTurnId) => {
          const fiber = stallTimers.get(providerTurnId);
          stallTimers.delete(providerTurnId);
          activeSinceCheck.delete(providerTurnId);
          return fiber === undefined ? Effect.void : Fiber.interrupt(fiber);
        };
        const trackProviderRetry = (
          event: ProviderAdapter.ProviderAdapterEvent,
        ): {
          readonly event: ProviderAdapter.ProviderAdapterEvent;
          readonly armed?: ProviderRetryItem;
          readonly settled?: ProviderTurnId;
        } => {
          noteThreadActivity(event);
          if (event.type === "turn_item.updated") {
            const item = event.turnItem;
            if (
              item.type !== "error" ||
              item.retry === undefined ||
              item.providerTurnId === null ||
              item.providerThreadId === null
            )
              return { event };
            const retryItem = {
              ...item,
              providerTurnId: item.providerTurnId,
              providerThreadId: item.providerThreadId,
              retry: item.retry,
            };
            if (item.status === "running") {
              runningRetries.set(retryItem.providerTurnId, retryItem);
              return { event, armed: retryItem };
            }
            // A stall marker is set only once the stop is sent, so only the terminal clears it.
            runningRetries.delete(retryItem.providerTurnId);
            return { event, settled: retryItem.providerTurnId };
          }
          if (event.type === "provider_turn.updated") {
            if (event.providerTurn.status === "running") return { event };
            runningRetries.delete(event.providerTurn.id);
            const settled = event.providerTurn.id;
            return stalledRetries.has(settled) &&
              (event.providerTurn.status === "interrupted" ||
                event.providerTurn.status === "cancelled")
              ? {
                  event: { ...event, providerTurn: { ...event.providerTurn, status: "failed" } },
                  settled,
                }
              : { event, settled };
          }
          if (event.type !== "turn.terminal") return { event };
          runningRetries.delete(event.providerTurnId);
          const stalled = stalledRetries.get(event.providerTurnId);
          stalledRetries.delete(event.providerTurnId);
          const settled = event.providerTurnId;
          if (
            stalled === undefined ||
            (event.status !== "interrupted" && event.status !== "cancelled")
          )
            return { event, settled };
          return {
            settled,
            event: {
              type: "turn.terminal",
              driver: event.driver,
              providerThreadId: event.providerThreadId,
              providerTurnId: event.providerTurnId,
              runOrdinal: event.runOrdinal,
              failureItemOrdinal: stalled.ordinal,
              failureItemId: stalled.id,
              status: "failed",
              // SCIENT-FORK: a stalled retry keeps its provider code, or names the stall.
              failure: stalledRetryFailure(stalled.failure),
              retry: stalled.retry,
              ...(stalled.startedAt === null ? {} : { retryStartedAt: stalled.startedAt }),
              threadDisposition: event.threadDisposition,
              ...(event.retainedRuntimeRequestIds === undefined
                ? {}
                : { retainedRuntimeRequestIds: event.retainedRuntimeRequestIds }),
            },
          };
        };
        return {
          track: trackProviderRetry,
          // Runs for every provider event; spans would be per-event noise. Timers are children
          // of the pump fiber, so a released session takes them down.
          update: Effect.fnUntraced(function* (tracked: ReturnType<typeof trackProviderRetry>) {
            const item = tracked.armed;
            if (item === undefined) {
              if (tracked.settled !== undefined) yield* stopStallTimer(tracked.settled);
              return;
            }
            yield* stopStallTimer(item.providerTurnId);
            const window = Duration.sum(
              PROVIDER_RETRY_STALL_TIMEOUT,
              Duration.millis(item.retry.retryDelayMs ?? 0),
            );
            const timer = yield* Effect.gen(function* () {
              // Only a thread that stayed silent for a whole window has stalled.
              do {
                activeSinceCheck.delete(item.providerTurnId);
                yield* Effect.sleep(window);
              } while (activeSinceCheck.has(item.providerTurnId));
              yield* stopStalledRetry(item);
            }).pipe(Effect.forkChild({ startImmediately: true }));
            stallTimers.set(item.providerTurnId, timer);
          }),
        };
      };

      // Reuse idle rescheduling only once pinned so high-rate foreground deltas never churn timers.
      const refreshPinnedIdle = (entry: LiveSessionEntry) =>
        Ref.get(sessions).pipe(
          Effect.flatMap((current) => {
            const currentEntry = current.get(sessionKey(entry.runtime.providerSessionId));
            if (currentEntry?.runtime !== entry.runtime || currentEntry.pinnedSinceMs === null) {
              return Effect.void;
            }
            return observeActivity(
              entry.runtime.providerSessionId,
              touchActivity(entry.runtime.providerSessionId, { providerActivity: true }),
            );
          }),
        );

      const makeSessionUpdatePersister = (
        entry: LiveSessionEntry,
        initialPersisted: OrchestrationV2ProviderSession,
      ) => {
        const lock = Semaphore.makeUnsafe(1);
        let lastPersisted = initialPersisted;
        let lastExtensionAt: number | null = null;
        let pendingExtension: Extract<
          ProviderAdapter.ProviderAdapterEvent,
          { readonly type: "provider_session.updated" }
        > | null = null;
        let flushFiber: Fiber.Fiber<void> | null = null;
        const replacedSeqs = new Map<ThreadId, number>();
        const cancel = Effect.suspend(() => {
          const fiber = flushFiber;
          flushFiber = null;
          return fiber === null ? Effect.void : Fiber.interrupt(fiber).pipe(Effect.ignore);
        });
        const commit = Effect.fnUntraced(function* (
          event: NonNullable<typeof pendingExtension>,
          extensionOnly: boolean,
        ) {
          const committed = yield* persistProviderSessionUpdate(entry, event, replacedSeqs);
          if (committed.length === 0) return;
          lastPersisted = event.providerSession;
          for (const stored of committed) {
            if (extensionOnly) replacedSeqs.set(stored.event.threadId, stored.sequence);
            else replacedSeqs.delete(stored.event.threadId);
          }
          if (extensionOnly) lastExtensionAt = yield* Clock.currentTimeMillis;
        });
        const flush = lock.withPermit(
          Effect.gen(function* () {
            flushFiber = null;
            const next = pendingExtension;
            pendingExtension = null;
            if (
              next &&
              !NodeUtil.isDeepStrictEqual(
                lastPersisted.extensionStatuses ?? [],
                next.providerSession.extensionStatuses ?? [],
              )
            )
              yield* commit(next, true);
          }),
        );
        const persist = (event: NonNullable<typeof pendingExtension>) =>
          lock.withPermit(
            Effect.gen(function* () {
              const extensionOnly = sameSessionExceptExtensionStatuses(
                lastPersisted,
                event.providerSession,
              );
              if (
                extensionOnly &&
                NodeUtil.isDeepStrictEqual(
                  lastPersisted.extensionStatuses ?? [],
                  event.providerSession.extensionStatuses ?? [],
                )
              ) {
                pendingExtension = null;
                return yield* cancel;
              }
              const nowMs = extensionOnly ? yield* Clock.currentTimeMillis : 0;
              const remaining =
                !extensionOnly || lastExtensionAt === null
                  ? 0
                  : EXTENSION_STATUS_PERSIST_INTERVAL_MS - (nowMs - lastExtensionAt);
              if (remaining <= 0) {
                pendingExtension = null;
                yield* cancel;
                return yield* commit(event, extensionOnly);
              }
              pendingExtension = event;
              if (flushFiber === null) {
                flushFiber = yield* Effect.sleep(Duration.millis(remaining)).pipe(
                  Effect.andThen(flush),
                  Effect.forkIn(layerScope),
                );
              }
            }),
          );
        return { persist, cancel };
      };

      const startEventPump = (
        entry: LiveSessionEntry,
        sessionClosed: Deferred.Deferred<void>,
        initialPersisted: OrchestrationV2ProviderSession,
      ) => {
        let stoppedByProvider = false;
        let lastSessionStatus = entry.runtime.providerSession.status;
        const retryStalls = makeRetryStallWatch(entry);
        const sessionUpdates = makeSessionUpdatePersister(entry, initialPersisted);
        // SCIENT-FORK:START — the pump reads the native stream, including text batches.
        return (entry.runtime.textSnapshots?.events ?? entry.runtime.events).pipe(
          // SCIENT-FORK:END
          // Several adapters never end their event stream, and a parked pump retains the whole session.
          Stream.interruptWhen(Deferred.await(sessionClosed)),
          Stream.runForEach((nativeEvent) => {
            if (shutdownSignal.received) return Effect.void;
            // SCIENT-FORK:START — running-fork text batches go only to their exact consumer.
            if (nativeEvent.type === "internal.text_snapshot")
              return textSnapshotRegistry.route(entry.runtime, nativeEvent);
            // SCIENT-FORK:END
            if (nativeEvent.type === "authentication.invalidated") {
              // A single pump owns this observation, independently of run
              // subscribers. Never accept instance identity from the provider.
              return Effect.gen(function* () {
                const current = (yield* Ref.get(sessions)).get(
                  sessionKey(entry.runtime.providerSessionId),
                );
                if (
                  current?.runtime !== entry.runtime ||
                  nativeEvent.driver !== entry.runtime.driver
                )
                  return;
                yield* providerRegistry.setProviderAuthenticationFailure({
                  instanceId: entry.runtime.instanceId,
                  message: nativeEvent.message,
                  // SCIENT-FORK: a model account's failure leaves the provider's other accounts.
                  ...(nativeEvent.account === undefined ? {} : { account: nativeEvent.account }),
                });
              });
            }
            // SCIENT-FORK:START — a turn on a model account succeeded; its Reconnect is over.
            if (nativeEvent.type === "authentication.verified") {
              return Effect.gen(function* () {
                const current = (yield* Ref.get(sessions)).get(
                  sessionKey(entry.runtime.providerSessionId),
                );
                if (
                  current?.runtime !== entry.runtime ||
                  nativeEvent.driver !== entry.runtime.driver
                )
                  return;
                yield* providerRegistry.clearProviderAccountAuthenticationFailure({
                  instanceId: entry.runtime.instanceId,
                  account: nativeEvent.account,
                });
              });
            }
            // SCIENT-FORK:END
            // Live output bypasses persistence and subscribers so floods cannot delay domain events.
            if (nativeEvent.type === "command_output.delta") {
              return refreshPinnedIdle(entry).pipe(
                Effect.andThen(commandOutput.append(nativeEvent)),
              );
            }
            // A query process can exit under a live session, after the run's last event.
            if (nativeEvent.type === "background_work.lost") {
              return writeReleasedWorkNote(
                {
                  threadId: nativeEvent.threadId,
                  providerSessionId: entry.runtime.providerSessionId,
                  providerThreadId: nativeEvent.providerThreadId,
                  lostTasks: nativeEvent.tasks,
                  lostItems: [],
                },
                (taskId) =>
                  entry.backgroundTaskRuns.ordinalOf(nativeEvent.providerThreadId, taskId),
              ).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterEventStreamError({
                      driver: entry.runtime.driver,
                      providerSessionId: entry.runtime.providerSessionId,
                      raisedByT3: true,
                      cause,
                    }),
                ),
              );
            }
            if (nativeEvent.type === "provider_thread.updated") {
              entry.backgroundTaskRuns.remember(nativeEvent.providerThread);
            }
            if (nativeEvent.type === "prompt_suggestion.updated") {
              return SubscriptionRef.update(promptSuggestionStore, (current) => {
                const next = new Map(current);
                next.delete(nativeEvent.threadId);
                if (nativeEvent.text === "") return next;
                next.set(nativeEvent.threadId, {
                  runId: nativeEvent.runId,
                  text: nativeEvent.text,
                });
                for (const threadId of next.keys()) {
                  if (next.size <= MAX_PROMPT_SUGGESTIONS) break;
                  next.delete(threadId);
                }
                return next;
              });
            }
            const tracked = retryStalls.track(nativeEvent);
            const event = tracked.event;
            const armRetryStall = retryStalls.update(tracked);
            const releaseLiveOutput =
              event.type === "turn_item.updated" &&
              event.turnItem.type === "command_execution" &&
              !isOrchestrationV2WorkActive(event.turnItem.status)
                ? commandOutput.finish({
                    threadId: event.turnItem.threadId,
                    itemId: event.turnItem.id,
                  })
                : Effect.void;
            // Metadata can change while idle without extending the runtime's lifetime.
            const metadataOnly =
              event.type === "provider_session.updated" &&
              event.providerSession.status === lastSessionStatus;
            if (event.type === "provider_session.updated") {
              lastSessionStatus = event.providerSession.status;
              if (lastSessionStatus === "stopped") stoppedByProvider = true;
            }
            // SCIENT-FORK:START — a Pi extension can move this runtime to another session file.
            // The move takes that file's lease before it is recorded; another writer stops it.
            const claimMovedPiFile =
              event.type === "provider_thread.updated"
                ? claimPiFile(
                    entry.scope,
                    entry.runtime.driver,
                    event.providerThread.nativeThreadRef?.nativeId,
                  ).pipe(
                    Effect.mapError(
                      (cause) =>
                        new ProviderAdapter.ProviderAdapterEventStreamError({
                          driver: entry.runtime.driver,
                          providerSessionId: entry.runtime.providerSessionId,
                          raisedByT3: true,
                          cause,
                        }),
                    ),
                  )
                : Effect.void;
            // SCIENT-FORK:END
            return Effect.andThen(
              claimMovedPiFile,
              armRetryStall.pipe(
                Effect.andThen(
                  event.type === "provider_session.updated"
                    ? sessionUpdates.persist(event)
                    : Effect.void,
                ),
                Effect.andThen(
                  Effect.gen(function* () {
                    if (
                      event.type === "provider_thread.updated" &&
                      event.providerThread.status === "error"
                    ) {
                      const threadId = event.providerThread.appThreadId;
                      yield* Ref.update(sessions, (sessions) => {
                        const key = sessionKey(entry.runtime.providerSessionId);
                        const latest = sessions.get(key);
                        if (latest?.runtime !== entry.runtime || threadId === null) return sessions;
                        const loadedProviderThreadKeyByThread = new Map(
                          latest.loadedProviderThreadKeyByThread,
                        );
                        loadedProviderThreadKeyByThread.delete(threadId);
                        return new Map(sessions).set(key, {
                          ...latest,
                          loadedProviderThreadKeyByThread,
                        });
                      });
                    }
                    // Requests and recovered background commands can arrive before a run subscribes.
                    const threadId = sessionScopedArtifactThreadId(event);
                    if (threadId !== undefined) {
                      yield* Effect.gen(function* () {
                        const current = (yield* Ref.get(sessions)).get(
                          sessionKey(entry.runtime.providerSessionId),
                        );
                        if (
                          current?.runtime !== entry.runtime ||
                          ((event.type === "provider_thread.updated" ||
                            event.type === "subagent.updated" ||
                            (event.type === "turn_item.updated" && event.sessionScoped === true)) &&
                            !current.attachedThreadIds.has(threadId))
                        )
                          return;
                        yield* providerEventIngestor
                          .ingestNormalized({
                            providerSessionId: entry.runtime.providerSessionId,
                            providerInstanceId: entry.runtime.instanceId,
                            threadId,
                            event,
                          })
                          .pipe(
                            Effect.mapError(
                              (cause) =>
                                new ProviderAdapter.ProviderAdapterEventStreamError({
                                  driver: entry.runtime.driver,
                                  providerSessionId: entry.runtime.providerSessionId,
                                  raisedByT3: true,
                                  cause,
                                }),
                            ),
                          );
                      }).pipe(entry.requestEventPermit.withPermits(1));
                    } else {
                      yield* publishToSubscribers(entry.eventSubscribers, event);
                    }
                    yield* releaseLiveOutput;
                    if (nativeEvent.type === "turn_item.updated") {
                      entry.runtime.onTurnItemDelivered?.(nativeEvent.turnItem);
                    }
                  }),
                ),
                // A waiting update can release the session immediately when activity reschedules it.
                Effect.andThen(
                  observeActivity(
                    entry.runtime.providerSessionId,
                    event.type === "turn.terminal"
                      ? markIdle(
                          entry.runtime.providerSessionId,
                          event.providerThreadId,
                          event.runOrdinal,
                          entry.runtime,
                        )
                      : metadataOnly
                        ? Effect.void
                        : touchActivity(entry.runtime.providerSessionId, {
                            providerActivity: true,
                          }),
                  ),
                ),
              ),
            );
          }),
          Effect.ensuring(sessionUpdates.cancel),
          Effect.exit,
          Effect.flatMap((exit) =>
            Effect.gen(function* () {
              if (shutdownSignal.received) return;
              // SCIENT-FORK:START — an ended pump retires its text waiters and marks the pump ended.
              yield* textSnapshotRegistry.retire(entry.runtime);
              entry.eventPump.ended = true;
              // SCIENT-FORK:END
              const current = (yield* Ref.get(sessions)).get(
                sessionKey(entry.runtime.providerSessionId),
              );
              if (current?.runtime !== entry.runtime) {
                return;
              }
              if (stoppedByProvider && Exit.isSuccess(exit)) {
                yield* releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  expectedRuntime: entry.runtime,
                  reason: "manual_shutdown",
                  gracefulSubscribers: true,
                }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
                return;
              }
              // Subscribers read an interrupt as server shutdown, so keep it for that.
              const cause =
                Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                  ? exit.cause
                  : Cause.fail(
                      new ProviderAdapter.ProviderAdapterEventStreamError({
                        driver: entry.runtime.driver,
                        providerSessionId: entry.runtime.providerSessionId,
                        raisedByT3: true,
                        cause: "Provider event stream ended unexpectedly.",
                      }),
                    );
              // lastError is the thread banner, so it gets the same bounded
              // message as a failed turn; the raw cause survives only in the log.
              yield* Effect.logWarning("orchestration-v2.provider-session-runtime-failed", {
                providerSessionId: entry.runtime.providerSessionId,
                cause,
              });
              yield* releaseEntry({
                providerSessionId: entry.runtime.providerSessionId,
                expectedRuntime: entry.runtime,
                reason: "runtime_error",
                detail: makeProviderFailure({ cause }).message,
                eventStreamCause: cause,
              }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
            }),
          ),
          Effect.interruptible,
          Effect.forkIn(layerScope),
          Effect.tap((fiber) =>
            Effect.sync(() => {
              entry.eventPump.fiber = fiber;
            }),
          ),
        );
      };

      // A reconfigured instance stops its processes; a cached session on it would fail every turn.
      const releaseWhenRetired = Effect.fn("ProviderSessionManager.releaseWhenRetired")(function* (
        entry: LiveSessionEntry,
        retired: Effect.Effect<void>,
        sessionClosed: Deferred.Deferred<void>,
      ) {
        const providerSessionId = entry.runtime.providerSessionId;
        const key = sessionKey(providerSessionId);
        yield* Effect.raceFirst(
          retired.pipe(Effect.as(true)),
          Deferred.await(sessionClosed).pipe(Effect.as(false)),
        ).pipe(
          Effect.flatMap((isRetired) =>
            !isRetired || shutdownSignal.received
              ? Effect.void
              : releaseEntry({
                  providerSessionId,
                  reason: "manual_shutdown",
                  detail: `Provider instance ${entry.runtime.instanceId} was reconfigured.`,
                  // A replacement opened under the same id belongs to the new instance.
                  keepIf: Ref.get(sessions).pipe(
                    Effect.map((current) => current.get(key)?.runtime !== entry.runtime),
                  ),
                }).pipe(logReleaseFailure(providerSessionId)),
          ),
          Effect.forkIn(layerScope),
        );
      });

      // Shutdown must fit the launcher's 5 s deadline with up to 15 sessions.
      const sessionScopes = yield* Scope.make("parallel");
      const shutdown = Effect.gen(function* () {
        const activeSessions = [
          ...new Map([
            ...[...(yield* Ref.get(sessions)).values()].map(
              (entry) => [entry.runtime, entry] as const,
            ),
            ...[...closingSessions.values()].map(
              (owner) => [owner.entry.runtime, owner.entry] as const,
            ),
          ]).values(),
        ];
        yield* Effect.forEach(
          activeSessions,
          (entry) =>
            releaseEntry({
              providerSessionId: entry.runtime.providerSessionId,
              expectedRuntime: entry.runtime,
              reason: "server_shutdown",
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.driver-session.shutdown-release-failed", {
                  providerSessionId: entry.runtime.providerSessionId,
                  cause,
                }),
              ),
            ),
          { concurrency: "unbounded", discard: true },
        );
      }).pipe(Effect.withSpan("ProviderSessionManager.shutdown"));
      yield* Effect.addFinalizer(() =>
        shutdown.pipe(
          Effect.ensuring(closeScopeWithin(sessionScopes, { reason: "server_shutdown" })),
        ),
      );

      // SCIENT-FORK:START — execution authority of the exact live native owner.
      const sessionAuthority = makeSessionAuthority({
        sessions,
        sessionKey,
        releasingRuntimes,
      });
      // SCIENT-FORK:END

      const checkDriver = (
        input: {
          readonly providerSessionId: ProviderSessionId;
          readonly instanceId: ProviderInstanceId;
          readonly expectedDriver?: ProviderDriverKind | undefined;
        },
        driver: ProviderDriverKind,
      ) =>
        input.expectedDriver !== undefined && input.expectedDriver !== driver
          ? new ProviderSessionOpenError({
              instanceId: input.instanceId,
              providerSessionId: input.providerSessionId,
              cause:
                "This thread belongs to a different provider integration. Choose another provider to continue.",
            })
          : Effect.void;
      const lookupAdapter = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly instanceId: ProviderInstanceId;
      }) =>
        registry.get(input.instanceId).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderSessionOpenError({
                instanceId: input.instanceId,
                providerSessionId: input.providerSessionId,
                cause,
              }),
          ),
        );

      const service = ProviderSessionManagerV2.of({
        // SCIENT-FORK:START — running-fork text capture.
        ...textSnapshotRegistry.manager,
        // SCIENT-FORK:END
        shutdown,
        // SCIENT-FORK:START — execution authority of the exact live native owner.
        withProviderWorkAdmission: sessionAuthority.withProviderWorkAdmission,
        // SCIENT-FORK:END
        checkCompatible: Effect.fn("ProviderSessionManagerV2.checkCompatible")(function* (input) {
          const live = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
          yield* checkDriver(input, live?.runtime.driver ?? (yield* lookupAdapter(input)).driver);
        }),
        open: (input) =>
          Effect.suspend(() => {
            let cleanupOpening: Effect.Effect<void> = Effect.void;
            let openedRuntime: ProviderAdapter.ProviderAdapterSessionRuntime | undefined;
            return sessionOpen
              .withLock(
                input.providerSessionId,
                Effect.gen(function* () {
                  const openScope = yield* Effect.scope;
                  const holdOpen = ({ openScopes }: LiveSessionEntry) =>
                    Effect.acquireRelease(
                      Effect.sync(() => openScopes.add(openScope)),
                      () => Effect.sync(() => openScopes.delete(openScope)),
                    );
                  const cwd = input.runtimePolicy.cwd;
                  if (cwd !== null) {
                    const workspaceIsDirectory = yield* fileSystem.stat(cwd).pipe(
                      Effect.map((stat) => stat.type === "Directory"),
                      // The recovery's "Check again" never stats a UNC path, so an outage there must not pause sending.
                      Effect.catch((error) =>
                        Effect.succeed(
                          isNetworkPath(cwd)
                            ? error.reason._tag !== "NotFound"
                            : !isUnreachableFolder(error),
                        ),
                      ),
                    );
                    if (!workspaceIsDirectory) {
                      return yield* new ProviderWorkspaceMissingError({
                        threadId: input.threadId,
                        cwd,
                      });
                    }
                  }
                  const key = sessionKey(input.providerSessionId);
                  const target = {
                    providerSessionId: input.providerSessionId,
                    instanceId: input.modelSelection.instanceId,
                    expectedDriver: input.expectedDriver,
                  };
                  // Before the owner check below, so a close that is still pending reads as busy.
                  const connected = (yield* Ref.get(sessions)).get(key);
                  if (connected !== undefined) {
                    yield* checkDriver(target, connected.runtime.driver);
                  }
                  if (connected?.runtime.releaseOnNetworkChange) {
                    const now = yield* internetAddress;
                    const last = connected.internetAddressByThread.get(input.threadId) ?? now;
                    const dead = now && last !== now && !(yield* areOnNetworkCards(last, now));
                    if (dead && (yield* connected.runtime.releaseOnNetworkChange))
                      yield* dropIdleConnection(connected, input.threadId);
                    // A session that is kept waits this once, then has a new connection.
                    (yield* Ref.get(sessions))
                      .get(key)
                      ?.internetAddressByThread.set(input.threadId, dead ? now : last);
                  }
                  const findRetiring = () =>
                    [...closingSessions.values()].find(
                      (owner) =>
                        sessionKey(owner.entry.runtime.providerSessionId) === key ||
                        (owner.entry.runtime.instanceId === input.modelSelection.instanceId &&
                          owner.entry.attachedThreadIds.has(input.threadId)),
                    );
                  let retiring = findRetiring();
                  // SCIENT-FORK:START — a runtime switch closes idle sessions while it holds the
                  // gate. A message sent meanwhile waits for the switch, not for a retry.
                  if (retiring !== undefined && retiring.state !== "failed") {
                    yield* installationGate.execute(input.modelSelection.instanceId, Effect.void);
                    // Nor does one sent while a process on replaced model keys closes.
                    if (yield* isReplacementRequested(retiring.entry.runtime))
                      yield* awaitClosingEntry(retiring).pipe(Effect.ignore);
                    retiring = findRetiring();
                  }
                  // SCIENT-FORK:END
                  if (retiring)
                    return yield* new ProviderSessionOpenError({
                      instanceId: input.modelSelection.instanceId,
                      providerSessionId: input.providerSessionId,
                      ...(retiring.state === "failed" ? {} : { sessionBusy: true as const }),
                      cause:
                        retiring.state === "failed"
                          ? "The prior native close failed; exact-owner recovery is required."
                          : "The prior native close is still pending.",
                    });
                  // SCIENT-FORK:START — retire the exact unusable owner this replacement supersedes.
                  const supersededId = input.supersededProviderSessionId;
                  const superseded =
                    supersededId === undefined || sessionKey(supersededId) === key
                      ? undefined
                      : (yield* Ref.get(sessions)).get(sessionKey(supersededId));
                  if (
                    supersededId !== undefined &&
                    superseded !== undefined &&
                    superseded.runtime.instanceId === input.modelSelection.instanceId &&
                    superseded.attachedThreadIds.has(input.threadId)
                  )
                    yield* retireUnusableOwner(superseded.runtime, (reason) =>
                      releaseEntry({
                        providerSessionId: supersededId,
                        expectedRuntime: superseded.runtime,
                        reason,
                        detail: "A replacement session supersedes this native owner.",
                      }).pipe(
                        Effect.mapError(
                          (cause) =>
                            new ProviderSessionOpenError({
                              instanceId: input.modelSelection.instanceId,
                              providerSessionId: input.providerSessionId,
                              cause,
                            }),
                        ),
                      ),
                    );
                  // SCIENT-FORK:END
                  let existing = (yield* Ref.get(sessions)).get(key);
                  if (
                    existing?.runtime.programReplaced &&
                    (yield* existing.runtime.programReplaced)
                  ) {
                    // Read again: a turn or activity can have changed the entry during the file check.
                    const latest = (yield* Ref.get(sessions)).get(key);
                    const openedElsewhere = [...(latest?.openScopes ?? [])].some(
                      (scope) => scope !== openScope,
                    );
                    if (latest && latest.idleFiber !== null && !openedElsewhere) {
                      yield* releaseIfStillIdle({
                        providerSessionId: input.providerSessionId,
                        generation: latest.idleGeneration,
                        expectedRuntime: latest.runtime,
                      });
                    }
                    existing = (yield* Ref.get(sessions)).get(key);
                  }
                  // An exclusive runtime can capture its launch directory for later native restarts.
                  // Shared sessions may legitimately serve threads in different directories.
                  const workspaceChanged =
                    existing !== undefined &&
                    !existing.supportsMultipleProviderThreads &&
                    existing.attachedThreadIds.has(input.threadId) &&
                    existing.openedCwd !== cwd &&
                    // SCIENT-FORK:START — an omitted folder keeps the opening one, another path to
                    // the same folder is no change, and another instance's session is refused below.
                    cwd !== null &&
                    existing.runtime.instanceId === input.modelSelection.instanceId &&
                    !(yield* Effect.zipWith(
                      fileSystem.realPath(cwd),
                      fileSystem.realPath(existing.runtime.providerSession.cwd),
                      (requested, current) => requested === current,
                    ).pipe(Effect.orElseSucceed(() => false)));
                  // SCIENT-FORK:END
                  if (
                    existing &&
                    (workspaceChanged ||
                      (existing.superseded && (yield* Deferred.isDone(existing.superseded))))
                  ) {
                    // Pins such as a listening dev server must not keep a new turn on a stale catalog or directory.
                    yield* releaseEntry({
                      providerSessionId: input.providerSessionId,
                      reason: "manual_shutdown",
                      detail: workspaceChanged
                        ? "The thread's working directory changed."
                        : `Provider instance ${existing.runtime.instanceId} was reconfigured.`,
                      keepIfBusyOtherThan: { providerThreadIds: [], throughRunOrdinal: 0 },
                    });
                    existing = (yield* Ref.get(sessions)).get(key);
                    if (workspaceChanged && existing !== undefined) {
                      return yield* new ProviderSessionOpenError({
                        instanceId: target.instanceId,
                        providerSessionId: target.providerSessionId,
                        cause:
                          "The session is still busy in the previous working directory. Retry when the turn finishes.",
                      });
                    }
                  }
                  if (existing !== undefined) {
                    if (releasingRuntimes.has(existing.runtime))
                      return yield* new ProviderSessionOpenError({
                        instanceId: input.modelSelection.instanceId,
                        providerSessionId: input.providerSessionId,
                        sessionBusy: true,
                        cause: "The live provider session is logically closing.",
                      });
                    if (existing.runtime.instanceId !== input.modelSelection.instanceId) {
                      return yield* new ProviderSessionOpenError({
                        instanceId: input.modelSelection.instanceId,
                        providerSessionId: input.providerSessionId,
                        cause: "The live provider session belongs to another configured instance.",
                      });
                    }
                    // Single-workspace processes retain their opening authority. Pooled
                    // protocols may apply cwd independently to each native thread; both
                    // negotiated capabilities are required before sharing across projects.
                    // Omitted cwd retains the native default established at opening.
                    const perThreadWorkspace =
                      existing.supportsMultipleProviderThreads &&
                      existing.runtime.providerSession.capabilities.sessions
                        .supportsPerThreadWorkspace === true;
                    if (
                      !perThreadWorkspace &&
                      cwd !== null &&
                      cwd !== existing.runtime.providerSession.cwd
                    ) {
                      const sameWorkspace = yield* Effect.all([
                        fileSystem.realPath(cwd),
                        fileSystem.realPath(existing.runtime.providerSession.cwd),
                      ]).pipe(
                        Effect.map(([requested, current]) => requested === current),
                        Effect.mapError(
                          (cause) =>
                            new ProviderSessionOpenError({
                              instanceId: input.modelSelection.instanceId,
                              providerSessionId: input.providerSessionId,
                              cause,
                            }),
                        ),
                      );
                      if (!sameWorkspace) {
                        return yield* new ProviderSessionOpenError({
                          instanceId: input.modelSelection.instanceId,
                          providerSessionId: input.providerSessionId,
                          cause: "A different workspace requires a replacement provider session.",
                        });
                      }
                    }
                    if (
                      !existing.attachedThreadIds.has(input.threadId) &&
                      !existing.supportsMultipleProviderThreads
                    ) {
                      return yield* new ProviderSessionOpenError({
                        instanceId: input.modelSelection.instanceId,
                        providerSessionId: input.providerSessionId,
                        cause: `Provider ${existing.runtime.driver} does not support attaching multiple app threads to one session.`,
                      });
                    }
                    // SCIENT-FORK: close exact known-unusable live owners before replacement.
                    if (
                      !(yield* retireUnusableOwner(
                        existing.runtime,
                        (reason) =>
                          releaseEntry({
                            providerSessionId: input.providerSessionId,
                            expectedRuntime: existing.runtime,
                            reason,
                            detail: "The existing native owner is no longer reusable.",
                          }).pipe(
                            Effect.mapError(
                              (cause) =>
                                new ProviderSessionOpenError({
                                  instanceId: input.modelSelection.instanceId,
                                  providerSessionId: input.providerSessionId,
                                  cause,
                                }),
                            ),
                          ),
                        existing.busyTurns.size === 0
                          ? {
                              hasListeningAgentServer: hasListeningAgentServerFor(
                                existing.attachedThreadIds,
                                input.providerSessionId,
                              ),
                            }
                          : undefined,
                      ))
                    ) {
                      // Joining a shared session starts a new native ownership period for this thread.
                      if (!existing.attachedThreadIds.has(input.threadId))
                        yield* agentScope.clear(input.threadId);
                      yield* ensureThreadAttached({
                        providerSessionId: input.providerSessionId,
                        threadId: input.threadId,
                        providerInstanceId: existing.runtime.instanceId,
                      });
                      yield* touchActivity(input.providerSessionId);
                      const live = (yield* Ref.get(sessions)).get(key);
                      if (live?.runtime === existing.runtime) {
                        yield* holdOpen(live);
                        return existing.exposedRuntime;
                      }
                      // Released before the attach could hold it: open a fresh session instead.
                    }
                  }

                  // SCIENT-FORK:START — a runtime switch rebuilds the instance. An open that
                  // arrives during one waits here, then starts on the replacement's adapter.
                  yield* installationGate.execute(target.instanceId, Effect.void);
                  // SCIENT-FORK:END
                  const adapter = yield* lookupAdapter(target);
                  yield* checkDriver(target, adapter.driver);
                  // SCIENT-FORK:START provider-enabled-at-open
                  yield* (
                    input.requireEnabledInstance === true
                      ? requireEnabledProviderInstance(registry, input.modelSelection.instanceId)
                      : Effect.void
                  ).pipe(
                    Effect.mapError(
                      (cause) =>
                        new ProviderSessionOpenError({
                          instanceId: input.modelSelection.instanceId,
                          providerSessionId: input.providerSessionId,
                          cause,
                        }),
                    ),
                  );
                  // SCIENT-FORK:END provider-enabled-at-open
                  const prepared = yield* prepareMcpSession(
                    input.threadId,
                    input.modelSelection.instanceId,
                    adapter,
                    // SCIENT-FORK:START Scient Extensions connector delivery
                    input.providerSessionId,
                    input.runtimePolicy.cwd,
                    // SCIENT-FORK:END
                  );
                  const mcpCredentialId = prepared.mcpCredentialId;
                  // The reservation from prepare protects the credential (which
                  // eager adapters bake into the provider process during
                  // openSession) from racing releases until this session's entry
                  // is recorded below. Dropped exactly once on every path.
                  let reservationDropped = mcpCredentialId === undefined;
                  const dropReservation = Effect.sync(() => {
                    if (!reservationDropped && mcpCredentialId !== undefined) {
                      reservationDropped = true;
                      dropMcpCredentialReservation(input.threadId, mcpCredentialId);
                    }
                  });
                  return yield* Effect.uninterruptibleMask((restore) =>
                    Effect.gen(function* () {
                      const sessionScope = yield* Scope.make();
                      // Keep port discovery scanning while any provider session is open, including ACP/Muse.
                      if (Option.isSome(portDiscovery)) {
                        const releaseAgent = portDiscovery.value.trackAgent();
                        yield* Scope.addFinalizer(sessionScope, Effect.sync(releaseAgent));
                      }
                      // Added before the adapter's finalizers so it runs after them: the pump drains shutdown events first.
                      const sessionClosed = yield* Deferred.make<void>();
                      yield* Scope.addFinalizer(
                        sessionScope,
                        Deferred.done(sessionClosed, Exit.void),
                      );
                      let published = false;
                      // SCIENT-FORK:START — layer-owned opening authority and physical close.
                      cleanupOpening = dropReservation.pipe(
                        Effect.andThen(
                          mcpCredentialId === undefined
                            ? Effect.void
                            : reclaimUnusedMcpCredential(
                                input.threadId,
                                mcpCredentialId,
                                prepared.issued,
                              ),
                        ),
                        Effect.ensuring(closeOwnedScope(sessionScope)),
                        Effect.ignoreCause({ log: true }),
                      );
                      const openingOwner = {
                        scope: yield* Scope.fork(sessionScopes),
                        retiring: false,
                        closed: false,
                      };
                      parentScopeOwners.set(sessionScope, openingOwner);
                      yield* Scope.addFinalizer(
                        openingOwner.scope,
                        Effect.suspend(() => {
                          if (openingOwner.closed) return Effect.void;
                          openingOwner.retiring = true;
                          return published && openedRuntime !== undefined
                            ? releaseEntry({
                                providerSessionId: input.providerSessionId,
                                expectedRuntime: openedRuntime,
                                reason: "server_shutdown",
                              }).pipe(
                                Effect.ensuring(closeOwnedScope(sessionScope)),
                                Effect.ignoreCause({ log: true }),
                              )
                            : cleanupOpening;
                        }),
                      );
                      const openingClosed = () =>
                        new ProviderSessionOpenError({
                          instanceId: input.modelSelection.instanceId,
                          providerSessionId: input.providerSessionId,
                          cause: "The provider session owner shut down during opening.",
                        });
                      if (openingOwner.retiring || openingOwner.closed)
                        return yield* openingClosed();
                      // SCIENT-FORK:END
                      yield* restore(
                        claimPiFile(sessionScope, adapter.driver, input.initialNativeThreadId).pipe(
                          Effect.mapError(
                            (cause) =>
                              new ProviderSessionOpenError({
                                instanceId: input.modelSelection.instanceId,
                                providerSessionId: input.providerSessionId,
                                cause,
                              }),
                          ),
                        ),
                      );
                      // A previous native owner must not explain this session's failures.
                      yield* agentScope.clear(input.threadId);
                      const viewedIdlePolicy = adapter.viewedIdlePolicy?.();
                      const requestIdleRelease =
                        adapter.requiresInstallationWhileRunning || adapter.superseded !== undefined
                          ? yield* Deferred.make<void>()
                          : undefined;
                      const superseded =
                        adapter.superseded === undefined ? undefined : yield* Deferred.make<void>();
                      if (requestIdleRelease && adapter.superseded && superseded) {
                        // A model-list edit lets the running turn finish, then reopens on the new catalog.
                        yield* adapter.superseded.pipe(
                          Effect.andThen(Deferred.succeed(superseded, undefined)),
                          Effect.andThen(Deferred.succeed(requestIdleRelease, undefined)),
                          Effect.forkIn(sessionScope),
                        );
                      }
                      const runtime = yield* restore(
                        installationGate
                          .execute(
                            input.modelSelection.instanceId,
                            adapter.openSession({
                              threadId: input.threadId,
                              providerSessionId: input.providerSessionId,
                              modelSelection: input.modelSelection,
                              runtimePolicy: input.runtimePolicy,
                              initialTurnAllowsPromptSuggestions:
                                input.initialTurnAllowsPromptSuggestions === true,
                              promptSuggestions: promptSuggestionsEnabled,
                              backgroundCompaction: backgroundCompactionEnabled,
                              configureMcp:
                                options.configureMcp !== false &&
                                adapter.mcpSessionInjection === true,
                              ...(input.resumeFromSession === undefined
                                ? {}
                                : { resumeFromSession: input.resumeFromSession }),
                              ...(input.initialNativeThreadId === undefined
                                ? {}
                                : { initialNativeThreadId: input.initialNativeThreadId }),
                              ...(input.requireExistingSession === true
                                ? { requireExistingSession: true }
                                : {}),
                              ...(input.initialProviderItemIdentityVersion === undefined
                                ? {}
                                : {
                                    initialProviderItemIdentityVersion:
                                      input.initialProviderItemIdentityVersion,
                                  }),
                            }),
                            requestIdleRelease && adapter.requiresInstallationWhileRunning
                              ? { scope: sessionScope, requestIdleRelease, closed: sessionClosed }
                              : undefined,
                          )
                          .pipe(
                            withMetrics({
                              counter: providerSessionsTotal,
                              attributes: { provider: adapter.driver, operation: "open" },
                            }),
                            Effect.provideService(Scope.Scope, sessionScope),
                            Effect.onError(() => cleanupOpening),
                            Effect.mapError(
                              (cause) =>
                                new ProviderSessionOpenError({
                                  instanceId: input.modelSelection.instanceId,
                                  providerSessionId: input.providerSessionId,
                                  cause,
                                }),
                            ),
                          ),
                      );
                      openedRuntime = runtime;
                      // SCIENT-FORK: a closed parent cannot adopt a late handshake result.
                      if (openingOwner.retiring || openingOwner.closed)
                        return yield* openingClosed();
                      const consumer = runtime.eventConsumer;
                      if (consumer)
                        yield* Scope.addFinalizer(
                          sessionScope,
                          Effect.suspend(() => (published ? Effect.void : consumer.dispose)),
                        );
                      return yield* restore(
                        Effect.gen(function* () {
                          if (consumer) yield* consumer.retain;
                          const eventSubscribers = yield* Ref.make<
                            ReadonlyMap<number, SessionSubscriber>
                          >(new Map());
                          const preparingCompactions = yield* Ref.make(0);
                          const readyCompactions = yield* Ref.make<ReadonlySet<string>>(new Set());
                          const exposedRuntime = decorateRuntime(
                            runtime,
                            options.configureMcp !== false && adapter.mcpSessionInjection === true,
                            eventSubscribers,
                            sessionScope,
                            preparingCompactions,
                            readyCompactions,
                          );
                          const shared =
                            runtime.providerSession.capabilities.sessions
                              .supportsMultipleProviderThreadsPerSession;
                          // SCIENT-FORK:START — replaced model keys also release the session when a
                          // newer configuration's idle release already owns the signal.
                          if (requestIdleRelease && runtime.replacementRequested)
                            yield* Deferred.await(runtime.replacementRequested).pipe(
                              Effect.andThen(Deferred.succeed(requestIdleRelease, undefined)),
                              Effect.forkIn(sessionScope),
                            );
                          // SCIENT-FORK:END
                          const entry: LiveSessionEntry = {
                            attachedThreadIds: new Set([input.threadId]),
                            loadedProviderThreadKeyByThread: new Map(),
                            mcpCredentialIdByThread:
                              mcpCredentialId === undefined
                                ? new Map()
                                : new Map([[input.threadId, mcpCredentialId]]),
                            supportsMultipleProviderThreads: shared,
                            viewedIdlePolicy,
                            runtime,
                            openedCwd: cwd,
                            exposedRuntime,
                            eventSubscribers,
                            preparingCompactions,
                            readyCompactions,
                            requestEventPermit: yield* Semaphore.make(1),
                            scope: sessionScope,
                            openGeneration: yield* Ref.updateAndGet(
                              openGenerations,
                              (last) => last + 1,
                            ),
                            eventPump: { fiber: undefined, ended: false },
                            ...(consumer
                              ? {
                                  eventConsumer: {
                                    dispose: consumer.dispose,
                                  },
                                }
                              : {}),
                            idleGeneration: 0,
                            // SCIENT-FORK: replaced model keys close a session the way an update does.
                            requestIdleRelease: requestIdleRelease ?? runtime.replacementRequested,
                            superseded,
                            busyTurns: new Set(),
                            idleFiber: null,
                            pinnedSinceMs: null,
                            idleThreadUnloads: new Map(),
                            internetAddressByThread: new Map(),
                            backgroundTaskRuns: makeBackgroundTaskRuns(),
                            openScopes: new Set(),
                            // SCIENT-FORK: idle releases a handoff may need to wait for.
                            idleUnloadedProviderThreads: new Map(),
                          };
                          // Publish the entry and its generation in one step, so an interruption cannot leave a
                          // live replacement whose release still looks stale.
                          // SCIENT-FORK:START — publication cannot resurrect a closing layer owner.
                          yield* Effect.suspend(() =>
                            openingOwner.retiring || openingOwner.closed
                              ? openingClosed()
                              : Ref.update(sessions, (current) => {
                                  const updated = new Map(current);
                                  updated.set(key, entry);
                                  latestOpenGeneration.set(key, entry.openGeneration);
                                  published = true;
                                  return updated;
                                }),
                          );
                          // SCIENT-FORK:END
                          yield* dropReservation;
                          if (mcpCredentialId !== undefined)
                            yield* reclaimUnusedMcpCredential(
                              input.threadId,
                              mcpCredentialId,
                              false,
                            );
                          // Deletion plans and commits under this lock: it either sees this attachment and
                          // detaches it, or committed first and this open must not outlive the thread.
                          const attachedSession = yield* withActivityError(
                            input.providerSessionId,
                            threadCommands.withLock(
                              input.threadId,
                              Effect.gen(function* () {
                                const thread = yield* projectionStore.findThread(input.threadId);
                                if (thread !== null && thread.deletedAt !== null) {
                                  return yield* new ProviderSessionOpenError({
                                    instanceId: runtime.instanceId,
                                    providerSessionId: input.providerSessionId,
                                    cause: `Thread ${input.threadId} was deleted while its session opened.`,
                                  });
                                }
                                const snapshot = runtime.providerSession;
                                yield* writeProviderSessionEvents({
                                  runtime,
                                  threadIds: [input.threadId],
                                  type: "provider-session.attached",
                                  payload: snapshot,
                                });
                                return snapshot;
                              }),
                            ),
                          ).pipe(
                            Effect.tapError(() =>
                              releaseEntry({
                                providerSessionId: input.providerSessionId,
                                expectedRuntime: runtime,
                                reason: "runtime_error",
                                detail: "Failed to persist the provider-session attachment.",
                              }).pipe(Effect.ignore),
                            ),
                          );
                          yield* startEventPump(entry, sessionClosed, attachedSession);
                          if (adapter.retired !== undefined) {
                            yield* releaseWhenRetired(entry, adapter.retired, sessionClosed);
                          }
                          yield* scheduleIdleRelease(input.providerSessionId);
                          if (runtime.releaseOnNetworkChange)
                            entry.internetAddressByThread.set(
                              input.threadId,
                              yield* internetAddress,
                            );
                          yield* holdOpen(entry);
                          return exposedRuntime;
                        }),
                      );
                    }),
                  );
                }),
              )
              .pipe(
                Effect.onError(() =>
                  Effect.gen(function* () {
                    const current = (yield* Ref.get(sessions)).get(
                      sessionKey(input.providerSessionId),
                    );
                    if (openedRuntime !== undefined && current?.runtime === openedRuntime) {
                      yield* releaseEntry({
                        providerSessionId: input.providerSessionId,
                        expectedRuntime: openedRuntime,
                        reason: "manual_shutdown",
                      }).pipe(Effect.ignoreCause({ log: true }));
                    }
                    yield* cleanupOpening;
                  }),
                ),
              );
          }),
        isLive: (providerSessionId) =>
          Ref.get(sessions).pipe(
            Effect.map((current) => {
              const key = sessionKey(providerSessionId);
              // SCIENT-FORK:START — a retiring owner's runtime runs until its physical close ends.
              if (closingSessions.has(key)) return true;
              // SCIENT-FORK:END
              return current.has(key);
            }),
          ),
        get: Effect.fn("ProviderSessionManager.get")(
          function* (providerSessionId, options) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
            if (entry === undefined || releasingRuntimes.has(entry.runtime)) {
              return Option.none<ProviderAdapter.ProviderAdapterSessionRuntime>();
            }
            if (options?.touchActivity !== false) yield* touchActivity(providerSessionId);
            return Option.some(entry.exposedRuntime);
          },
          (effect, providerSessionId) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderSessionLookupError({
                    providerSessionId,
                    cause,
                  }),
              ),
            ),
        ),
        getCloseState: (providerSessionId) =>
          Effect.sync(() => {
            const owner = closingSessions.get(sessionKey(providerSessionId));
            return owner === undefined
              ? Option.none()
              : Option.some({
                  providerSessionId: owner.entry.runtime.providerSessionId,
                  instanceId: owner.entry.runtime.instanceId,
                  state: owner.state,
                });
          }),
        // SCIENT-FORK:START retiring-session-worktree-retention
        getClosingSessionFolders: () =>
          Effect.sync(() =>
            [...closingSessions.values()].map(({ entry }) => ({
              providerSessionId: entry.runtime.providerSessionId,
              cwd: entry.runtime.providerSession.cwd,
              threadIds: [...entry.attachedThreadIds],
            })),
          ),
        // SCIENT-FORK:END retiring-session-worktree-retention
        close: (providerSessionId) =>
          releaseEntry({ providerSessionId, reason: "manual_shutdown" }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSessionCloseError({
                  providerSessionId,
                  cause,
                }),
            ),
          ),
        closeInstance: Effect.fn("ProviderSessionManager.closeInstance")(
          function* (instanceId) {
            const active = [
              ...new Map([
                ...[...(yield* Ref.get(sessions)).values()].map(
                  (entry) => [entry.runtime, entry] as const,
                ),
                ...[...closingSessions.values()].map(
                  (owner) => [owner.entry.runtime, owner.entry] as const,
                ),
              ]).values(),
            ].filter((entry) => entry.runtime.instanceId === instanceId);
            const outcomes = yield* Effect.forEach(
              active,
              (entry) =>
                releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  expectedRuntime: entry.runtime,
                  reason: "manual_shutdown",
                  detail: `Provider instance ${instanceId} logged out.`,
                }).pipe(Effect.exit),
              { concurrency: "unbounded" },
            );
            const failure = outcomes.find(Exit.isFailure);
            if (failure !== undefined && Exit.isFailure(failure)) {
              return yield* Effect.failCause(failure.cause);
            }
          },
          (effect, instanceId) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderSessionCloseError({
                    providerSessionId: ProviderSessionId.make(
                      `provider-session:provider-instance:${instanceId}`,
                    ),
                    cause,
                  }),
              ),
            ),
        ),
        // SCIENT-FORK:START — see the service's `closeIdleInstance`.
        closeIdleInstance: Effect.fn("ProviderSessionManager.closeIdleInstance")(
          function* (instanceId) {
            const ownedByInstance = (entry: LiveSessionEntry) =>
              entry.runtime.instanceId === instanceId;
            // A session already closing ignores the idle condition and is waited for.
            const candidates = [
              ...new Map(
                [
                  ...(yield* Ref.get(sessions)).values(),
                  ...[...closingSessions.values()].map((owner) => owner.entry),
                ].map((entry) => [entry.runtime, entry] as const),
              ).values(),
            ].filter(ownedByInstance);
            const outcomes = yield* Effect.forEach(
              candidates,
              (entry) =>
                releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  expectedRuntime: entry.runtime,
                  reason: "manual_shutdown",
                  detail: `Provider instance ${instanceId} is changing its runtime.`,
                  onlyIfIdleGeneration: entry.idleGeneration,
                }).pipe(Effect.exit),
              { concurrency: "unbounded" },
            );
            const failure = outcomes.find(Exit.isFailure);
            if (failure !== undefined && Exit.isFailure(failure)) {
              return yield* Effect.failCause(failure.cause);
            }
            return ![...(yield* Ref.get(sessions)).values()].some(ownedByInstance);
          },
          (effect, instanceId) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderSessionCloseError({
                    providerSessionId: ProviderSessionId.make(
                      `provider-session:provider-instance:${instanceId}`,
                    ),
                    cause,
                  }),
              ),
            ),
        ),
        // SCIENT-FORK:END
        release: releaseEntry,
        holdForTurnStart: Effect.fn("ProviderSessionManager.holdForTurnStart")(function* <A, E, R>(
          input: {
            readonly providerSessionId: ProviderSessionId;
            readonly providerThreadId: ProviderThreadId;
            readonly runOrdinal: number;
          },
          effect: Effect.Effect<A, E, R>,
        ): Effect.fn.Return<A, E, R> {
          return yield* Effect.acquireUseRelease(
            Effect.gen(function* () {
              const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
              if (entry === undefined) return null;
              const marked = yield* markBusy(
                input.providerSessionId,
                busyTurnKey(input.providerThreadId, input.runOrdinal),
                entry.runtime,
              );
              return marked ? entry.runtime : null;
            }).pipe(Effect.orElseSucceed(() => null)),
            () => effect,
            (runtime) =>
              runtime !== null
                ? markIdle(
                    input.providerSessionId,
                    input.providerThreadId,
                    input.runOrdinal,
                    runtime,
                  ).pipe(Effect.ignore)
                : Effect.void,
          );
        }),
        releaseUnlessBusy: Effect.fn("ProviderSessionManager.releaseUnlessBusy")(function* (input) {
          const key = sessionKey(input.providerSessionId);
          const before = (yield* Ref.get(sessions)).get(key);
          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: input.reason,
            ...(input.detail === undefined ? {} : { detail: input.detail }),
            keepIfBusyOtherThan: {
              providerThreadIds: input.ownProviderThreadIds,
              throughRunOrdinal: input.throughRunOrdinal,
            },
            ...(input.keepIf === undefined ? {} : { keepIf: input.keepIf }),
            ...(input.retireProcess === undefined ? {} : { retireProcess: input.retireProcess }),
          });
          // Scope, not presence: open can install a replacement under the same id meanwhile, and
          // a kept entry is rewritten with the same scope.
          const released =
            before !== undefined && (yield* Ref.get(sessions)).get(key)?.scope !== before.scope;
          // The stopped turn's markBusy cancelled the idle timer and its markIdle may never come.
          if (!released) yield* scheduleIdleReleaseInternal(input.providerSessionId);
          return released;
        }),
        otherWorkingThreads: Effect.fn("ProviderSessionManager.otherWorkingThreads")(
          function* (input) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
            if (entry === undefined || !entry.supportsMultipleProviderThreads) return [];
            return yield* Effect.filter(
              [...entry.attachedThreadIds].filter((threadId) => threadId !== input.threadId),
              (threadId) =>
                // Runs, not the shell's activeRunId: the shell omits silent runs such as idle
                // compaction. Background work outlives its run and still needs the process.
                Effect.zipWith(
                  projectionStore.getThreadRecords(threadId, ["runs"], {
                    runStatuses: WORKING_RUN_STATUSES,
                  }),
                  projectionStore.getThreadShell(threadId),
                  ({ runs }, shell) =>
                    runs.length > 0 || (shell?.pendingBackgroundTasks?.length ?? 0) > 0,
                ).pipe(
                  // An unreadable thread may still be working; never kill it unseen.
                  Effect.orElseSucceed(() => true),
                ),
            );
          },
        ),
        detach: Effect.fn("ProviderSessionManager.detach")(
          function* (input) {
            const key = sessionKey(input.providerSessionId);
            const currentEntry = (yield* Ref.get(sessions)).get(key);
            let detachedProviderThreads: ReadonlyArray<OrchestrationV2ProviderThread> = [];
            if (currentEntry?.supportsMultipleProviderThreads === true) {
              const projection = yield* Effect.option(
                projectionStore.getThreadRecords(
                  input.threadId,
                  ["providerThreads", "providerTurns"],
                  {
                    runningProviderTurnsOnly: true,
                    providerThreadSessionId: input.providerSessionId,
                  },
                ),
              );
              if (Option.isSome(projection)) {
                const providerThreads = new Map(
                  projection.value.providerThreads.map((thread) => [thread.id, thread] as const),
                );
                detachedProviderThreads = [...providerThreads.values()];
                const activeTurns = projection.value.providerTurns.filter(
                  (turn) => turn.status === "running" && providerThreads.has(turn.providerThreadId),
                );
                yield* Effect.forEach(
                  activeTurns,
                  (turn) =>
                    currentEntry.exposedRuntime
                      .interruptTurn({
                        providerThread: providerThreads.get(turn.providerThreadId)!,
                        providerTurnId: turn.id,
                      })
                      .pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "orchestration-v2.driver-session.detach-interrupt-failed",
                            {
                              providerSessionId: input.providerSessionId,
                              threadId: input.threadId,
                              providerTurnId: turn.id,
                              cause,
                            },
                          ),
                        ),
                      ),
                  { concurrency: 1, discard: true },
                );
              }
            }
            const handoff = input.handoffProviderThread;
            // Keep the source attached until it confirms release so a retry can still find it.
            if (handoff?.nativeThreadRef != null) {
              yield* threadAttachment.withLock(
                threadAttachmentKey(input),
                Effect.gen(function* () {
                  const entry = (yield* Ref.get(sessions)).get(key);
                  if (!entry?.supportsMultipleProviderThreads) return;
                  const unloadThread = entry.exposedRuntime.unloadThread;
                  if (unloadThread !== undefined) {
                    yield* unloadThread({ providerThread: handoff, awaitClosed: true }).pipe(
                      Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS),
                    );
                  }
                }),
              );
            }
            // Detaching ends the gateway routes this attachment's credential holds, even when a
            // shared provider keeps it. A detach of an attachment already gone touches nothing, so
            // a replacement keeps its route. It runs with the removal, uninterruptibly, because a
            // retry finds no attachment left to revoke.
            const revokeDetached = (
              result: Option.Option<{ readonly mcpCredentialId: string | undefined }>,
            ) => {
              const credential = Option.getOrUndefined(result)?.mcpCredentialId;
              return Option.isSome(mcpGateway) && credential !== undefined
                ? mcpGateway.value.revokeCredential(credential)
                : Effect.void;
            };
            // SCIENT-FORK:START — the detach mutation runs under the text-snapshot permit below.
            const detachMutation = Ref.modify(sessions, (current) => {
              // SCIENT-FORK:END
              const entry = current.get(key);
              // SCIENT-FORK:START — an idle-detached thread can still own a native release to join.
              if (
                entry === undefined ||
                (!entry.attachedThreadIds.has(input.threadId) &&
                  !entry.idleUnloadedProviderThreads.has(input.threadId))
              ) {
                // SCIENT-FORK:END
                return [
                  Option.none<{
                    readonly entry: LiveSessionEntry;
                    readonly heldProviderThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
                    readonly idleUnloadFibers: ReadonlyArray<Fiber.Fiber<void, never>>;
                    readonly mcpCredentialId: string | undefined;
                  }>(),
                  current,
                ] as const;
              }
              const attachedThreadIds = new Set(entry.attachedThreadIds);
              attachedThreadIds.delete(input.threadId);
              entry.internetAddressByThread.delete(input.threadId);
              const loadedProviderThreadKeyByThread = new Map(
                entry.loadedProviderThreadKeyByThread,
              );
              loadedProviderThreadKeyByThread.delete(input.threadId);
              const mcpCredentialIdByThread =
                input.revokeMcpCredential === true
                  ? (() => {
                      const pruned = new Map(entry.mcpCredentialIdByThread);
                      pruned.delete(input.threadId);
                      return pruned;
                    })()
                  : entry.mcpCredentialIdByThread;
              const idleThreadUnloads = new Map(entry.idleThreadUnloads);
              const idleUnloadFibers: Array<Fiber.Fiber<void, never>> = [];
              const heldProviderThreads: Array<OrchestrationV2ProviderThread> = [];
              for (const [providerThreadId, pending] of entry.idleThreadUnloads) {
                if (pending.threadId !== input.threadId) continue;
                idleThreadUnloads.delete(providerThreadId);
                if (pending.fiber !== null) idleUnloadFibers.push(pending.fiber);
                heldProviderThreads.push(pending.providerThread);
              }
              // SCIENT-FORK:START — the handoff waits for an idle release already under way.
              for (const idleUnloaded of entry.idleUnloadedProviderThreads.get(input.threadId) ??
                []) {
                if (!heldProviderThreads.some((held) => held.id === idleUnloaded.id)) {
                  heldProviderThreads.push(idleUnloaded);
                }
              }
              const idleUnloadedProviderThreads = new Map(entry.idleUnloadedProviderThreads);
              idleUnloadedProviderThreads.delete(input.threadId);
              // SCIENT-FORK:END
              const updatedEntry = {
                ...entry,
                attachedThreadIds,
                lastDetachedThreadId: input.threadId,
                loadedProviderThreadKeyByThread,
                mcpCredentialIdByThread,
                idleThreadUnloads,
                idleUnloadedProviderThreads,
              };
              const updated = new Map(current);
              updated.set(key, updatedEntry);
              const detachedCredential = entry.mcpCredentialIdByThread.get(input.threadId);
              // A replacement sharing the credential keeps its routes, as in releaseEntry.
              const heldElsewhere =
                detachedCredential !== undefined &&
                (isMcpCredentialReserved(input.threadId, detachedCredential) ||
                  Array.from(updated.entries()).some(
                    ([otherKey, other]) =>
                      otherKey !== key &&
                      (other.attachedThreadIds.has(input.threadId) ||
                        other.mcpCredentialIdByThread.get(input.threadId) === detachedCredential),
                  ));
              return [
                Option.some({
                  entry: updatedEntry,
                  heldProviderThreads,
                  idleUnloadFibers,
                  mcpCredentialId: heldElsewhere ? undefined : detachedCredential,
                }),
                updated,
              ] as const;
            }).pipe(Effect.tap(revokeDetached), Effect.uninterruptible);
            // SCIENT-FORK:START — a detached thread retires its running-fork text waiters.
            const detachResult = yield* textSnapshotRegistry.mutateAndRetire(
              currentEntry?.runtime,
              detachMutation,
              { threadId: input.threadId, retires: () => true },
            );
            // SCIENT-FORK:END
            if (Option.isSome(detachResult)) {
              yield* Effect.forEach(detachResult.value.idleUnloadFibers, cancelIdleFiber, {
                discard: true,
              });
            }
            // Plain detaches preserve credentials held by live shared providers across workspace handoffs.
            if (input.revokeMcpCredential === true) {
              yield* mcpPrepareLock.withLock(input.threadId, clearMcpSession(input.threadId));
            }
            if (Option.isNone(detachResult)) {
              return;
            }
            const { entry: detached, heldProviderThreads } = detachResult.value;
            if (
              detached.attachedThreadIds.size === 0 &&
              !detached.supportsMultipleProviderThreads
            ) {
              yield* releaseEntry({
                providerSessionId: input.providerSessionId,
                expectedRuntime: detached.runtime,
                reason: "manual_shutdown",
                ...(input.detail === undefined ? {} : { detail: input.detail }),
                detachedThreadId: input.threadId,
              });
              return;
            }
            if (detached.supportsMultipleProviderThreads) {
              // SCIENT-FORK:START — a cross-instance switch repoints the row before this detach, so
              // the projection can miss what this session still holds for the thread.
              for (const heldProviderThread of heldProviderThreads) {
                if (
                  !detachedProviderThreads.some((thread) => thread.id === heldProviderThread.id)
                ) {
                  detachedProviderThreads = [...detachedProviderThreads, heldProviderThread];
                }
              }
              // SCIENT-FORK:END
              yield* unloadUnattachedProviderThreads({
                providerSessionId: input.providerSessionId,
                threadId: input.threadId,
                runtime: detached.runtime,
                unloadThread: detached.exposedRuntime.unloadThread,
                providerThreads: detachedProviderThreads.filter(
                  (providerThread) => providerThread.id !== handoff?.id,
                ),
                keepWithPendingWork: handoff !== undefined,
                // SCIENT-FORK: another runtime may take these threads over right after detach.
                awaitClosed: true,
              });
            }
            yield* scheduleIdleRelease(input.providerSessionId);
          },
          (effect, input) =>
            effect.pipe(
              Effect.catchCause((cause) =>
                Effect.fail(
                  new ProviderSessionReleaseError({
                    providerSessionId: input.providerSessionId,
                    reason: "manual_shutdown",
                    cause,
                  }),
                ),
              ),
            ),
        ),
        forgetLoadedProviderThread: (input) =>
          Ref.update(sessions, (current) => {
            const key = sessionKey(input.providerSessionId);
            const entry = current.get(key);
            // Only the matching load: a different key belongs to a later load of this thread.
            if (
              entry === undefined ||
              entry.loadedProviderThreadKeyByThread.get(input.threadId) !==
                providerThreadLoadKey({ ...input, runtime: entry.runtime })
            ) {
              return current;
            }
            const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
            loadedProviderThreadKeyByThread.delete(input.threadId);
            return new Map(current).set(key, { ...entry, loadedProviderThreadKeyByThread });
          }),
        // Stored suggestions can outlive a deleted thread, so check the thread before serving one.
        subscribePromptSuggestion: (threadId) =>
          SubscriptionRef.changes(promptSuggestionStore).pipe(
            Stream.map((suggestions) => suggestions.get(threadId) ?? null),
            Stream.changes,
            Stream.mapEffect((suggestion) =>
              suggestion === null
                ? Effect.succeed(null)
                : projectionStore.getThread(threadId).pipe(
                    Effect.map((thread) => (thread.deletedAt === null ? suggestion : null)),
                    Effect.orElseSucceed(() => null),
                  ),
            ),
            Stream.changes,
          ),
      } satisfies ProviderSessionManagerV2Shape);
      // SCIENT-FORK: turn starts reserve sessions through this exact manager.
      registerStartupSessionReservations(service, startupReservations);
      return service;
    }),
  );

export const layer = layerWithOptions();
