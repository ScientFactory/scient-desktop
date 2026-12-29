import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { contextFailure, conversationAnalytics } from "./ConversationAnalytics.ts";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ScientConversationFork } from "@t3tools/contracts/scientConversationFork";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { AnalyticsService } from "./AnalyticsService.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";
import { analyticsRunRef, conversationDigest } from "./AnalyticsRunRef.ts";
import { createWorkObserver } from "./WorkObservations.ts";
import { rememberBounded } from "./BoundedMap.ts";
import { createProviderAccountAnalyticsMapper } from "./ProviderAccountAnalytics.ts";
import {
  createProviderExtensionAnalyticsMapper,
  type ExtensionEvent,
} from "./ExtensionAnalytics.ts";

/** How often the extension inventory checks whether it is due (a new day, or rows waiting). */
const INVENTORY_RETRY_MS = 60_000;
import { createProviderLifecycleAnalyticsMapper } from "./ProviderLifecycleAnalytics.ts";
import { classifyCommand, shellCommandOf } from "./CommandCategories.ts";
import {
  BrowserToolCalls,
  browserTurnSummary,
  type BrowserToolCallLedger,
} from "./ScientMcpAnalytics.ts";
import { ToolCalls, toolTurnSummary, type ToolCallLedger } from "./ToolTurnAnalytics.ts";
import {
  analyticsAuthFailure,
  analyticsFailureClass,
  analyticsFailureCode,
  modelKey,
} from "@scientfactory/analytics";
import { CredentialAnalytics } from "./CredentialAnalytics.ts";
import {
  createProviderCredentialMapper,
  providerCredential,
  ProviderSignOuts,
  type ProviderCredentialAction,
} from "./ProviderCredentialAnalytics.ts";

type Observation = {
  readonly name: string;
  readonly properties: Readonly<Record<string, unknown>>;
};
type EventContext = {
  readonly driver?: ProviderDriverKind;
  readonly refork?: boolean;
  readonly sourceProvider?: string;
  readonly forkAt?: number;
  /** A confirmed direct Scient fork, independent of provider session and workspace. */
  readonly forkParent?: string;
  /** SCIENT-FORK: the fork's own setup state, read when its thread event is observed. */
  readonly conversationFork?: ScientConversationFork | null;
  /** The provider runtime's own version, such as Scient Agent's. */
  readonly providerVersion?: string;
};

const CAPACITY = 1_000;
const MAX_COMMANDS_PER_RUN = 10_000;
/** Scient's own progress rows, written as commands; they are not an agent's program. */
const SYNTHETIC_COMMANDS = new Set(["Preparing workspace"]);
const SYNTHETIC_COMMAND_TITLES = new Set(["Provider signed out"]);
type CommandTally = { count: number; failed: number; stopped: number };
type ErrorTurnItem = Extract<OrchestrationV2TurnItem, { type: "error" }>;
/**
 * One retry row's attempts. A row is updated as its attempt rises and settles when the request
 * recovers or gives up; some providers reuse a settled row for the next retry cycle.
 */
type RetryRow = { settledAttempts: number; attempt: number; settled: boolean };
const MAX_ERROR_ITEMS_PER_RUN = 1_000;
function remember<K, V>(map: Map<K, V>, key: K, value: V) {
  rememberBounded(map, key, value, CAPACITY);
}

/**
 * Reported retry attempts across a row's cycles: each cycle counts its highest attempt once, and a
 * settled row that starts running again begins a new cycle.
 */
function countRetry(retries: Map<string, RetryRow>, item: ErrorTurnItem) {
  const attempt = item.retry?.attempt ?? 0;
  let row = retries.get(item.id);
  if (row === undefined) {
    if (retries.size >= MAX_ERROR_ITEMS_PER_RUN) return;
    row = { settledAttempts: 0, attempt: 0, settled: false };
    retries.set(item.id, row);
  }
  if (row.settled && item.status === "running") {
    row.settledAttempts += row.attempt;
    row.attempt = 0;
  }
  row.attempt = Math.max(row.attempt, attempt);
  row.settled = item.status !== "running";
}

/** Statuses that end a turn item or a run. */
const ENDED_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);
const ENDED_OR_ROLLED_BACK = new Set([...ENDED_STATUSES, "rolled_back"]);

/** Tallies an agent's own terminal command once, when it ends; only its category is kept. */
function countCommand(
  run: { commands: Map<string, CommandTally>; countedCommands: Set<string> },
  item: Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>["payload"],
) {
  if (!ENDED_STATUSES.has(item.status) || run.countedCommands.has(item.id)) return;
  if (run.countedCommands.size >= MAX_COMMANDS_PER_RUN) return;
  const command = shellCommandOf(item);
  if (command === undefined) return;
  if (SYNTHETIC_COMMANDS.has(command) || SYNTHETIC_COMMAND_TITLES.has(item.title ?? "")) return;
  run.countedCommands.add(item.id);
  const stopped = item.status === "cancelled" || item.status === "interrupted";
  const failed =
    !stopped &&
    (item.status === "failed" ||
      (item.type === "command_execution" &&
        ((item.exitCode !== undefined && item.exitCode !== 0) ||
          item.outputIndicatesFailure === true)));
  for (const category of classifyCommand(command)) {
    const tally = run.commands.get(category) ?? { count: 0, failed: 0, stopped: 0 };
    tally.count += 1;
    if (failed) tally.failed += 1;
    if (stopped) tally.stopped += 1;
    run.commands.set(category, tally);
  }
}

/** Correlates live V2 admissions, steering and outcomes; IDs stay in bounded local maps. */
export function createV2AnalyticsEventMapper(
  browserCalls?: BrowserToolCallLedger,
  toolCalls?: ToolCallLedger,
) {
  const conversations = conversationAnalytics();
  const failedSetups = new Map<string, true>();
  const submissions = new Map<string, true>();
  const runMetadata = new Map<
    string,
    {
      instanceId: string;
      model: string;
      runtimeMode: string | undefined;
      interactionMode: string | undefined;
    }
  >();
  const runs = new Map<
    string,
    {
      provider: string;
      instanceId: string;
      model: string;
      providerVersion: string | undefined;
      /** Null until the run starts; a run can fail while its session is still opening. */
      startedAt: number | null;
      usedTools: boolean;
      hasAttachment: boolean;
      rootNodeId: string | null;
      /** Each error row's latest state, so a recovered retry stops counting as the failure. */
      errors: Map<string, ErrorTurnItem>;
      retries: Map<string, RetryRow>;
      commands: Map<string, CommandTally>;
      countedCommands: Set<string>;
    }
  >();
  const terminals = new Map<string, true>();
  const forks = new Map<
    string,
    {
      workspaceMode: string;
      boundaryClass: string;
      refork: boolean;
      conversationRef: string;
      parentConversationRef: string;
    }
  >();
  const completedForks = new Map<string, true>();
  const rollbacks = new Map<string, string>();
  const reverted = new Map<string, true>();
  const event = (
    entry: OrchestrationV2DomainEvent,
    context: EventContext = {},
  ): ReadonlyArray<Observation> => {
    const activeId = entry.type === "turn-item.updated" ? entry.payload.runId : entry.runId;
    const active = activeId ? runs.get(activeId) : undefined;
    conversations.observe(entry, active?.rootNodeId, context.sourceProvider, context.forkAt);
    const turnRefs = (runId: string) => ({
      runRef: analyticsRunRef(runId),
      conversationRef: conversationDigest(entry.threadId),
      ...(context.forkParent === undefined
        ? {}
        : { parentConversationRef: conversationDigest(context.forkParent) }),
    });
    if (
      entry.type === "turn-item.updated" &&
      entry.payload.type === "user_message" &&
      entry.payload.inputIntent === "steer" &&
      entry.payload.inputAlreadyAdmitted === false
    ) {
      const item = entry.payload;
      const driver = entry.driver ?? context.driver;
      if (
        item.runId === null ||
        driver === undefined ||
        submissions.has(item.messageId) ||
        item.startedAt === null ||
        DateTime.toEpochMillis(item.startedAt) !== DateTime.toEpochMillis(entry.occurredAt)
      )
        return [];
      remember(submissions, item.messageId, true);
      const known = runMetadata.get(item.runId);
      const metadata = known?.instanceId === entry.providerInstanceId ? known : undefined;
      return [
        {
          name: "provider.turn.sent",
          properties: {
            provider: driver,
            ...turnRefs(item.runId),
            submissionKind: "steer",
            model: metadata?.model,
            runtimeMode: metadata?.runtimeMode,
            interactionMode: metadata?.interactionMode,
          },
        },
      ];
    }
    if (entry.type === "run.created" || entry.type === "run.updated") {
      const run = entry.payload;
      const key = run.id;
      if (terminals.has(key)) return [];
      const driver = entry.driver ?? context.driver;
      if (
        entry.type === "run.created" &&
        (run.legacyQueue !== undefined || run.restartContinuationOfRunId !== undefined)
      )
        remember(submissions, run.userMessageId, true);
      remember(runMetadata, key, {
        instanceId: run.providerInstanceId,
        model: run.modelSelection.model,
        runtimeMode: run.runtimeMode,
        interactionMode: run.interactionMode,
      });
      const live = !ENDED_OR_ROLLED_BACK.has(run.status);
      // Agent tool calls recorded from now on are this run's, not the run before it.
      if (live && run.startedAt !== null) toolCalls?.begin(entry.threadId, String(key));
      const observations: Observation[] = [];
      if (
        entry.type === "run.created" &&
        driver !== undefined &&
        live &&
        !submissions.has(run.userMessageId)
      ) {
        remember(submissions, run.userMessageId, true);
        observations.push({
          name: "provider.turn.sent",
          properties: {
            provider: driver,
            ...turnRefs(key),
            submissionKind: "initial",
            model: run.modelSelection.model,
            runtimeMode: run.runtimeMode,
            interactionMode: run.interactionMode,
          },
        });
      }
      const known = runs.get(key);
      if (known !== undefined) {
        // A steering restart can keep the run id but replace its model and provider.
        const changed = known.instanceId !== run.providerInstanceId;
        if (changed || live) {
          known.instanceId = run.providerInstanceId;
          known.model = run.modelSelection.model;
          known.provider = context.driver ?? driver ?? (changed ? "other" : known.provider);
          if (changed || context.providerVersion !== undefined)
            known.providerVersion = context.providerVersion;
        }
        known.rootNodeId = run.rootNodeId;
        if (known.startedAt === null && run.startedAt !== null)
          known.startedAt = DateTime.toEpochMillis(run.startedAt);
      } else if (
        driver !== undefined &&
        (entry.type === "run.created"
          ? live
          : (run.status === "running" || run.status === "waiting") && run.startedAt !== null)
      ) {
        // A run seen from its creation is followed even if it never starts, so a failure to open
        // its session is reported too. Older runs are followed from when they start running.
        remember(runs, key, {
          instanceId: run.providerInstanceId,
          provider: driver,
          model: run.modelSelection.model,
          providerVersion: context.providerVersion,
          startedAt: run.startedAt === null ? null : DateTime.toEpochMillis(run.startedAt),
          usedTools: false,
          hasAttachment: false,
          rootNodeId: run.rootNodeId,
          errors: new Map(),
          retries: new Map(),
          commands: new Map(),
          countedCommands: new Set<string>(),
        });
      }
      if (!ENDED_STATUSES.has(run.status)) return observations;
      runMetadata.delete(key);
      remember(terminals, key, true);
      // Only a run that started made the thread's calls: stopping a queued run must not take
      // the calls of the run still working in the same thread.
      const started = run.startedAt !== null;
      const browser = started
        ? browserCalls?.take(entry.threadId, DateTime.toEpochMillis(entry.occurredAt))
        : undefined;
      const tools = started ? toolCalls?.take(entry.threadId, String(key)) : undefined;
      const correlation = runs.get(key);
      runs.delete(key);
      // A historical terminal is not evidence of an observed provider turn.
      if (correlation === undefined) return [];
      // A run that never started only matters when it failed: stopping a queued run is not a turn.
      if (correlation.startedAt === null && run.status !== "failed") return [];
      const elapsed =
        correlation.startedAt === null
          ? undefined
          : DateTime.toEpochMillis(entry.occurredAt) - correlation.startedAt;
      const properties = {
        provider: correlation.provider,
        model: correlation.model,
        ...turnRefs(key),
        ...conversations.finish(run),
        ...(correlation.providerVersion === undefined
          ? {}
          : { providerVersion: correlation.providerVersion }),
        durationMs: elapsed !== undefined && elapsed >= 0 ? elapsed : undefined,
        ...(browser === undefined
          ? {}
          : { browserToolCalls: browser.calls, browserToolFailures: browser.failures }),
      };
      const commands: Observation[] = [...correlation.commands].map(([category, tally]) => ({
        name: "provider.commands.observed",
        properties: {
          provider: correlation.provider,
          model: correlation.model,
          commandCategory: category,
          commandCount: tally.count,
          failedCount: tally.failed,
          ...(tally.stopped > 0 ? { stoppedCount: tally.stopped } : {}),
        },
      }));
      let retryAttempts = 0;
      for (const row of correlation.retries.values())
        retryAttempts += row.settledAttempts + row.attempt;
      const failure = latestRootProviderFailure(run, [...correlation.errors.values()]);
      // The adapter's own reading of the account, else the one its code and status give.
      const authFailure =
        failure?.authFailure ??
        analyticsAuthFailure(correlation.provider, failure?.code ?? undefined, failure?.httpStatus);
      const failureCode = analyticsFailureCode(correlation.provider, failure?.code ?? null);
      const limit = contextFailure(failureCode, failure?.message);
      const outcome: Observation[] =
        run.status === "completed"
          ? [
              {
                name: "provider.turn.completed",
                properties: {
                  ...properties,
                  usedTools: correlation.usedTools,
                  hasAttachment: correlation.hasAttachment,
                  retryAttempts,
                },
              },
            ]
          : run.status === "failed"
            ? [
                {
                  name: "provider.turn.failed",
                  properties: {
                    ...properties,
                    // A run that failed before starting without a provider failure (its
                    // workspace could not be prepared, say) is not the provider's error.
                    failureClass: analyticsFailureClass(
                      correlation.provider,
                      failure?.class ??
                        (correlation.startedAt === null ? "unknown" : "provider_error"),
                      failureCode,
                    ),
                    ...(limit ? { contextLimitSignal: limit } : {}),
                    started: correlation.startedAt !== null,
                    ...(failureCode === undefined ? {} : { failureCode }),
                    ...(failure?.httpStatus === undefined
                      ? {}
                      : { httpStatus: failure.httpStatus }),
                    ...(failure?.toolServerOwner === undefined
                      ? {}
                      : { toolServerOwner: failure.toolServerOwner }),
                    ...(failure?.customEndpoint === undefined ? {} : { customEndpoint: true }),
                    ...(authFailure === undefined ? {} : { authFailure }),
                    retryAttempts,
                  },
                },
              ]
            : [
                {
                  name: "provider.turn.stopped",
                  properties: { ...properties, stopClass: run.status },
                },
              ];
      // One summary per turn that used the browser: the turn event keeps only its two counts.
      const browserSummary: Observation[] =
        browser === undefined || browser.calls === 0
          ? []
          : [
              {
                name: "browser.turn.summary",
                properties: {
                  provider: correlation.provider,
                  modelKey: modelKey(correlation.model),
                  runRef: properties.runRef,
                  turnOutcome: run.status,
                  ...browserTurnSummary(browser.entries),
                },
              },
            ];
      // One summary per turn that called other agent tools: every call, successes included.
      const toolSummary: Observation[] =
        tools === undefined || tools.calls === 0
          ? []
          : [
              {
                name: "mcp.turn.summary",
                properties: {
                  provider: correlation.provider,
                  modelKey: modelKey(correlation.model),
                  runRef: properties.runRef,
                  turnOutcome: run.status,
                  ...toolTurnSummary(tools),
                },
              },
            ];
      return [...outcome, ...commands, ...browserSummary, ...toolSummary];
    }
    if (entry.type === "turn-item.updated") {
      const item = entry.payload;
      const run = item.runId === null ? undefined : runs.get(item.runId);
      if (run !== undefined) {
        if (
          [
            "command_execution",
            "dynamic_tool",
            "file_change",
            "file_search",
            "web_search",
            "subagent",
          ].includes(item.type)
        )
          run.usedTools = true;
        if (item.type === "error") {
          // The run's failure is its root node's; retries are counted wherever the run made them,
          // since native retry rows sit on their own nodes.
          if (
            item.nodeId === run.rootNodeId &&
            (run.errors.has(item.id) || run.errors.size < MAX_ERROR_ITEMS_PER_RUN)
          )
            run.errors.set(item.id, item);
          if (item.retry !== undefined) countRetry(run.retries, item);
        }
        countCommand(run, item);
      }
    }
    if (
      entry.type === "message.updated" &&
      entry.payload.role === "assistant" &&
      entry.payload.runId !== null &&
      entry.payload.attachments.length > 0
    ) {
      const run = runs.get(entry.payload.runId);
      if (run !== undefined) run.hasAttachment = true;
    }
    if (entry.type === "thread.created") {
      const fork = context.conversationFork;
      const thread = entry.payload;
      if (!fork) {
        if (
          !isListedThreadLineage(thread.lineage) ||
          thread.historyOrigin === "scient_fork" ||
          thread.forkLineage ||
          thread.forkedFrom ||
          thread.movedFrom ||
          thread.delegatedFrom
        )
          return [];
        return [
          {
            name: "thread.created",
            properties: {
              conversationRef: conversationDigest(thread.id),
              creationSource:
                thread.historyOrigin === "conversation_import" ||
                thread.historyOrigin === "v1_import"
                  ? "import"
                  : "new",
              initiator: thread.createdBy === "user" ? "user" : "automated",
            },
          },
        ];
      }
      if (completedForks.has(entry.threadId) || fork.status === "abandoned") return [];
      const facts = {
        conversationRef: conversationDigest(entry.threadId),
        parentConversationRef: conversationDigest(fork.sourceThreadId),
        workspaceMode: fork.workspaceMode,
        boundaryClass: fork.checkpointRef === null ? "conversation" : "checkpoint",
        refork: context.refork === true,
      };
      // Local forks commit ready. A quick worktree setup can also finish before this read.
      if (fork.status === "ready") {
        forks.delete(entry.threadId);
        remember(completedForks, entry.threadId, true);
        return [{ name: "thread.fork.completed", properties: facts }];
      }
      remember(forks, entry.threadId, facts);
      if (fork.status === "failed" && !failedSetups.has(entry.threadId)) {
        remember(failedSetups, entry.threadId, true);
        return [
          { name: "thread.fork.failed", properties: { ...facts, failureClass: "provisioning" } },
        ];
      }
    }
    if (entry.type === "thread.metadata-updated") {
      const thread = entry.payload;
      const fork = forks.get(entry.threadId);
      if (fork && context.conversationFork?.status === "abandoned") forks.delete(entry.threadId);
      if (
        fork &&
        context.conversationFork?.status === "failed" &&
        !failedSetups.has(entry.threadId)
      ) {
        remember(failedSetups, entry.threadId, true);
        return [
          { name: "thread.fork.failed", properties: { ...fork, failureClass: "provisioning" } },
        ];
      }
      if (fork !== undefined && context.conversationFork?.status === "ready") {
        forks.delete(entry.threadId);
        remember(completedForks, entry.threadId, true);
        return [{ name: "thread.fork.completed", properties: fork }];
      }
      const completed = thread.rollbackCompletedRequestId;
      const failure = thread.rollbackFailure;
      if (
        thread.rollbackRequestId !== undefined &&
        completed !== thread.rollbackRequestId &&
        failure?.requestId !== thread.rollbackRequestId
      )
        remember(rollbacks, entry.threadId, thread.rollbackRequestId);
      if (
        completed != null &&
        rollbacks.get(entry.threadId) === completed &&
        !reverted.has(completed)
      ) {
        remember(reverted, completed, true);
        return [{ name: "thread.revert.completed", properties: {} }];
      }
      if (
        failure != null &&
        rollbacks.get(entry.threadId) === failure.requestId &&
        !reverted.has(failure.requestId)
      ) {
        remember(reverted, failure.requestId, true);
        return [{ name: "thread.revert.failed", properties: { failureClass: "unknown" } }];
      }
    }
    return [];
  };
  const clear = () => {
    browserCalls?.clear();
    toolCalls?.clear();
    conversations.clear();
    failedSetups.clear();
    submissions.clear();
    runMetadata.clear();
    runs.clear();
    terminals.clear();
    forks.clear();
    completedForks.clear();
    rollbacks.clear();
    reverted.clear();
  };
  /** Whether a metadata update of this thread can complete a fork, so its fork is worth reading. */
  const watchesFork = (threadId: string) => forks.has(threadId);
  return { event, clear, watchesFork };
}

/** Native event and lifecycle observers share one availability gate. */
export const makeV2AnalyticsObservers = Effect.gen(function* () {
  const analytics = yield* AnalyticsService;
  const mapper = createV2AnalyticsEventMapper(yield* BrowserToolCalls, yield* ToolCalls);
  const work = createWorkObserver();
  const lifecycle = createProviderLifecycleAnalyticsMapper();
  const accounts = createProviderAccountAnalyticsMapper();
  const extensions = createProviderExtensionAnalyticsMapper();
  const credentialAnalytics = Option.getOrUndefined(
    yield* Effect.serviceOption(CredentialAnalytics),
  );
  const credentials = createProviderCredentialMapper();
  const signOuts = yield* ProviderSignOuts;
  const availability = yield* ScientAnalyticsAvailability;
  const enabled = Effect.sync(() => {
    const { available } = availability;
    if (!available) {
      mapper.clear();
      work.clear();
      lifecycle.clear();
      accounts.clear();
      extensions.clear();
      credentials.clear();
    }
    return available;
  });
  const record = (observations: ReadonlyArray<Observation>) =>
    Effect.forEach(observations, (entry) => analytics.record(entry.name, entry.properties), {
      discard: true,
    });
  /** The inventory, keeping each row the analytics queue turns away for the next look. */
  const recordInventory = Effect.fn("V2AnalyticsObservers.recordInventory")(function* (
    events: ReadonlyArray<ExtensionEvent>,
  ) {
    const rejected: ExtensionEvent[] = [];
    for (const event of events)
      if (!(yield* analytics.record(event.name, event.properties))) rejected.push(event);
    extensions.rejected(rejected);
  });
  const apply = (action: ProviderCredentialAction | undefined) =>
    credentialAnalytics === undefined || action === undefined
      ? Effect.void
      : action.type === "signedIn"
        ? credentialAnalytics.signedIn(action.credential, action.via)
        : action.type === "working"
          ? credentialAnalytics.working(action.credential)
          : credentialAnalytics.broke(action.credential, {
              detectedBy: action.detectedBy,
              state: action.state,
            });
  const event = Effect.fn("V2AnalyticsObservers.event")(function* (
    entry: OrchestrationV2DomainEvent,
    context?: EventContext,
  ) {
    if (!(yield* enabled)) return;
    const observations = mapper.event(entry, context);
    yield* record(observations);
    yield* record(work.event(entry, context?.driver));
    if (credentialAnalytics === undefined) return;
    if (entry.type !== "run.created" && entry.type !== "run.updated") return;
    for (const observation of observations) {
      if (observation.name === "provider.turn.completed")
        yield* apply(credentials.turn(entry.payload.providerInstanceId, { completed: true }));
      else if (observation.name === "provider.turn.failed")
        yield* apply(
          credentials.turn(entry.payload.providerInstanceId, {
            authFailure: observation.properties.authFailure,
          }),
        );
    }
  });
  const providers = Effect.fn("V2AnalyticsObservers.providers")(function* (
    snapshot: ReadonlyArray<ServerProvider>,
  ) {
    if (!(yield* enabled)) return;
    const signedInBefore = new Set<string>();
    if (credentialAnalytics !== undefined)
      for (const provider of snapshot)
        if (
          yield* credentialAnalytics.known(
            providerCredential(String(provider.instanceId), String(provider.driver)),
          )
        )
          signedInBefore.add(String(provider.instanceId));
    const now = yield* Clock.currentTimeMillis;
    yield* record(lifecycle.observe(snapshot, signedInBefore, now));
    yield* record(accounts.observe(snapshot));
    yield* recordInventory(extensions.observe(snapshot, now));
    if (credentialAnalytics === undefined) return;
    yield* Effect.forEach(credentials.observe(snapshot, signOuts, now), apply, { discard: true });
  });
  /**
   * The agents' extensions again when the inventory is due: the daily look at a snapshot that hasn't
   * changed, or the rows a look held back or the queue turned away.
   */
  const extensionInventory = Effect.fn("V2AnalyticsObservers.extensionInventory")(function* (
    snapshot: Effect.Effect<ReadonlyArray<ServerProvider>>,
  ) {
    if (!(yield* enabled)) return;
    const now = yield* Clock.currentTimeMillis;
    if (!extensions.due(now)) return;
    yield* recordInventory(extensions.observe(yield* snapshot, now));
  });
  return {
    enabled,
    event,
    providers,
    extensionInventory,
    watchesFork: mapper.watchesFork,
    /** The agent sign-ins the latest snapshot lists, for the daily credential inventory. */
    credentialStates: Effect.sync(credentials.states),
  };
});

/** Disabled hosts acquire no observers; only live committed V2 events are observed. */
export const launchV2AnalyticsEventObservers = Effect.gen(function* () {
  if (!(yield* ScientAnalyticsAvailability).available) return;
  const sink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providers = yield* ProviderRegistry;
  const instances = yield* ProviderInstanceRegistry;
  const observer = yield* makeV2AnalyticsObservers;
  // Only events committed after the observers start count; earlier ones are history.
  const cutoff = yield* sink
    .latestSequence()
    .pipe(
      Effect.catch(() =>
        Effect.logWarning(
          "Analytics collection watermark unavailable; observation remains fenced",
        ).pipe(Effect.as(-1)),
      ),
    );
  // Each instance's runtime version, so an outcome says which agent build produced it.
  const versions = new Map<string, string>();
  // The fork parent is immutable. Warm once on first use after restart or cache eviction.
  // A provider child, side chat or delegated thread is not a Scient conversation fork.
  const parents = new Map<string, string | null>();
  const observeProviders = (snapshot: ReadonlyArray<ServerProvider>) => {
    versions.clear();
    for (const provider of snapshot)
      if (provider.version !== null) versions.set(provider.instanceId, provider.version);
    return observer.providers(snapshot);
  };
  yield* observeProviders(yield* providers.getProviders);
  const credentialAnalytics = yield* Effect.serviceOption(CredentialAnalytics);
  if (Option.isSome(credentialAnalytics))
    yield* credentialAnalytics.value.inventorySource(["provider"], observer.credentialStates);
  yield* providers.streamChanges.pipe(Stream.runForEach(observeProviders), Effect.forkScoped);
  // A snapshot arrives only when it changes, so the extension inventory looks again at the
  // snapshot already held: daily, and sooner while rows wait for room in the queue.
  yield* Effect.sleep(INVENTORY_RETRY_MS).pipe(
    Effect.andThen(observer.extensionInventory(providers.getProviders)),
    Effect.ignoreCause({ log: true }),
    Effect.forever,
    Effect.forkScoped,
  );
  if (!Number.isSafeInteger(cutoff) || cutoff < 0) return;
  yield* sink.stream({ afterSequence: cutoff }).pipe(
    Stream.runForEach((stored) =>
      Effect.gen(function* () {
        if (stored.sequence <= cutoff) return;
        if (!(yield* observer.enabled)) return;
        const entry = stored.event;
        const instanceId =
          entry.type === "run.updated" || entry.type === "run.created"
            ? entry.payload.providerInstanceId
            : entry.providerInstanceId;
        const instance =
          instanceId === undefined ? undefined : yield* instances.getInstance(instanceId);
        const providerVersion = instanceId === undefined ? undefined : versions.get(instanceId);
        const fork =
          entry.type === "thread.created" ||
          (entry.type === "thread.metadata-updated" && observer.watchesFork(entry.threadId))
            ? yield* projections
                .getConversationFork(entry.threadId)
                .pipe(Effect.orElseSucceed(() => null))
            : null;
        const origin =
          entry.type === "thread.created" && fork != null
            ? yield* projections
                .findThread(fork.sourceThreadId)
                .pipe(Effect.orElseSucceed(() => null))
            : null;
        if (entry.type === "thread.created") {
          remember(
            parents,
            entry.threadId,
            fork?.sourceThreadId ?? entry.payload.forkLineage?.originThreadId ?? null,
          );
        } else if (
          !parents.has(entry.threadId) &&
          (entry.type === "run.created" ||
            entry.type === "run.updated" ||
            (entry.type === "turn-item.updated" &&
              entry.payload.type === "user_message" &&
              entry.payload.inputIntent === "steer"))
        ) {
          const thread = yield* projections
            .findThread(entry.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (thread !== null)
            remember(parents, entry.threadId, thread.forkLineage?.originThreadId ?? null);
        }
        const transfer =
          entry.type === "context-transfer.updated" || entry.type === "context-transfer.created"
            ? entry.payload
            : undefined;
        const source =
          transfer?.targetRunId &&
          transfer.sourceProviderInstanceId &&
          (transfer.type === "fork" || transfer.type === "provider_handoff")
            ? yield* instances.getInstance(transfer.sourceProviderInstanceId)
            : undefined;
        const boundary =
          transfer?.targetRunId && transfer.type === "fork" && transfer.sourcePoint.runId
            ? (transfer.frozenSource?.sourceRun ??
              (yield* projections
                .getRun(transfer.sourcePoint.threadId, transfer.sourcePoint.runId)
                .pipe(Effect.orElseSucceed(() => undefined))))
            : undefined;
        const forkParent = parents.get(entry.threadId);
        yield* observer.event(entry, {
          ...(source === undefined ? {} : { sourceProvider: source.driverKind }),
          ...(boundary === undefined ? {} : { forkAt: boundary.ordinal }),
          ...(forkParent == null ? {} : { forkParent }),
          ...(instance === undefined ? {} : { driver: instance.driverKind }),
          ...(providerVersion === undefined ? {} : { providerVersion }),
          ...(origin === null ? {} : { refork: origin.forkLineage != null }),
          ...(fork === null ? {} : { conversationFork: fork }),
        });
      }).pipe(Effect.ignoreCause({ log: true })),
    ),
    Effect.catchCause((cause) => Effect.logWarning("Native analytics observer stopped", { cause })),
    Effect.forkScoped,
  );
}).pipe(Effect.catchCause(() => Effect.logWarning("Native analytics observer could not start")));
