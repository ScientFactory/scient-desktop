import type { CommandId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Run,
  OrchestrationV2ThreadShellSnapshot,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
} from "@t3tools/contracts/providerPolicy";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import { rootScopeWorkspaceMatches } from "../src/orchestration-v2/CheckpointService.ts";
import type { RecordedCommandOutput } from "./CommandOutputRecorder.ts";
import type { ProviderReplayGate } from "@t3tools/provider-testing/replayGate";

export type OrchestratorV2ScenarioStep =
  | {
      /** Resolve the recorded root ordinal against this replay's captured workspace. */
      readonly type: "rollback_root_checkpoint";
      readonly command: Extract<OrchestrationV2Command, { readonly type: "checkpoint.rollback" }>;
      readonly ordinal: number;
      readonly cwd: string;
    }
  | {
      readonly type: "dispatch";
      readonly command: OrchestrationV2Command;
      readonly await?: boolean;
      readonly key?: string;
    }
  | {
      readonly type: "advance_clock";
      readonly duration: Duration.Input;
      /** Wait until the jump idle-releases this thread's provider session. */
      readonly awaitProviderSessionRelease?: ThreadId;
    }
  | {
      readonly type: "await";
      readonly key: string;
    }
  | {
      readonly type: "await_all";
    }
  | {
      readonly type: "await_thread_idle";
      readonly threadId: ThreadId;
    }
  | {
      readonly type: "await_no_background_work";
      readonly threadId: ThreadId;
    }
  | {
      readonly type: "await_run_steerable";
      readonly threadId: ThreadId;
      readonly runId: OrchestrationV2Run["id"];
    }
  | {
      readonly type: "await_run_status";
      readonly threadId: ThreadId;
      readonly runId: OrchestrationV2Run["id"];
      readonly status: OrchestrationV2Run["status"];
    }
  | {
      readonly type: "finish_held_run";
      readonly threadId: ThreadId;
      readonly runId: OrchestrationV2Run["id"];
      readonly status: OrchestrationV2Run["status"];
    }
  | {
      readonly type: "await_run_turn_item";
      readonly threadId: ThreadId;
      readonly runId: OrchestrationV2Run["id"];
      readonly itemType: OrchestrationV2TurnItem["type"];
      /** Wait until the item also has this status. */
      readonly itemStatus?: OrchestrationV2TurnItem["status"];
      /** Look in the threads of the run's provider subagents instead of the run itself. */
      readonly inSubagentThreads?: boolean;
    }
  | {
      readonly type: "release_replay_gate_after_waiting";
      readonly label: string;
      readonly threadId: ThreadId;
      readonly runId: OrchestrationV2Run["id"];
    }
  | {
      readonly type: "release_replay_gate";
      readonly label: string;
    }
  | {
      readonly type: "capture_shell_snapshot";
      readonly key: string;
    }
  | {
      readonly type: "respond_to_next_runtime_request";
      readonly threadId: ThreadId;
      readonly commandId: CommandId;
      readonly decision?: ProviderApprovalDecision;
      readonly answers?: ProviderUserInputAnswers;
      readonly shellSnapshotKeyWhilePending?: string;
    };

export interface OrchestratorV2Scenario {
  readonly name: string;
  readonly commands: ReadonlyArray<OrchestrationV2Command>;
  readonly steps?: ReadonlyArray<OrchestratorV2ScenarioStep>;
  readonly projectionThreadIds?: ReadonlyArray<ThreadId>;
}

export interface OrchestratorV2ScenarioResult {
  readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
  readonly domainEvents: ReadonlyArray<OrchestrationV2DomainEvent>;
  readonly projections: ReadonlyMap<ThreadId, OrchestrationV2ThreadProjection>;
  readonly shellSnapshot: OrchestrationV2ThreadShellSnapshot;
  readonly capturedShellSnapshots: ReadonlyMap<string, OrchestrationV2ThreadShellSnapshot>;
  /** Live output each command streamed (never persisted). Provider replays fill it in. */
  readonly commandOutput?: ReadonlyMap<TurnItemId, RecordedCommandOutput>;
}

export class OrchestratorV2ScenarioStepError extends Schema.TaggedError<OrchestratorV2ScenarioStepError>()(
  "OrchestratorV2ScenarioStepError",
  {
    scenario: Schema.String,
    step: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid orchestrator scenario step ${this.step} in ${this.scenario}.`;
  }
}

function commandThreadIds(command: OrchestrationV2Command): ReadonlyArray<ThreadId> {
  switch (command.type) {
    case "thread.create":
    case "thread.stop":
    case "thread.archive":
    case "thread.unarchive":
    case "thread.delete":
    case "thread.guest-share.close":
    case "thread.guest-message.dismiss":
    case "thread.room":
    case "thread.settle":
    case "thread.auto-settle":
    case "thread.unsettle":
    case "thread.snooze":
    case "thread.unsnooze":
    case "thread.auto-settle.set":
    case "thread.pin":
    case "thread.unpin":
    case "thread.pin.reorder":
    case "thread.active.reorder":
    case "thread.tag.set":
    case "thread.group.set":
    case "thread.tool-overrides.set":
    case "thread.visit":
    case "thread.mark-unread":
    case "thread.metadata.update":
    case "thread.section.set":
    case "thread.pull-request.link":
    case "thread.pull-request.unlink":
    case "thread.pull-request-link.sync":
    case "thread.issue.link":
    case "thread.issue.unlink":
    case "thread.pull-request.watch":
    case "thread.pull-request.sync":
    case "thread.title.regeneration.complete":
    case "thread.runtime-mode.set":
    case "thread.interaction-mode.set":
    case "thread.model-selection.set":
    case "provider-session.detach":
    case "message.dispatch":
    case "notification.delivery.accept":
    case "prepared-run.release":
    case "prepared-run.progress":
    case "prepared-run.fail":
    case "prepared-run.retry":
    case "subagent.stop":
    case "run.interrupt":
    case "queued-message.promote-to-steer":
    case "queued-run.start":
    case "queue.resume":
    case "queued-run.reorder":
    case "queued-run.cancel":
    case "queued-run.edit":
    case "runtime-request.respond":
    case "thread.user-input.dismiss":
    case "checkpoint.rollback":
    case "provider.switch":
      return [command.threadId];
    case "delegated_task.request":
    case "delegated_task.wake-policy":
    case "delegated_task.completion-delivery.acknowledge":
    case "delegated_task.completion-delivery.dispose":
    case "thread.created.record":
      return [command.parentThreadId];
    case "thread.fork":
    case "thread.merge_back":
      return [command.sourceThreadId, command.targetThreadId];
  }
}

function scenarioSteps(
  scenario: OrchestratorV2Scenario,
): ReadonlyArray<OrchestratorV2ScenarioStep> {
  return (
    scenario.steps ??
    scenario.commands.map((command) => ({
      type: "dispatch" as const,
      command,
      await: true,
    }))
  );
}

function scenarioCommands(scenario: OrchestratorV2Scenario): ReadonlyArray<OrchestrationV2Command> {
  return scenarioSteps(scenario).flatMap((step) =>
    step.type === "dispatch" || step.type === "rollback_root_checkpoint" ? [step.command] : [],
  );
}

/** No first-match fallback: a replay rollback requires one actual owned ready checkpoint. */
export function resolveReplayRootCheckpoint(input: {
  readonly projection: {
    readonly runs: ReadonlyArray<
      Pick<
        OrchestrationV2ThreadProjection["runs"][number],
        "id" | "threadId" | "ordinal" | "rootNodeId"
      >
    >;
    readonly nodes: ReadonlyArray<
      Pick<
        OrchestrationV2ThreadProjection["nodes"][number],
        "id" | "threadId" | "runId" | "kind" | "checkpointScopeId"
      >
    >;
    readonly checkpointScopes: OrchestrationV2ThreadProjection["checkpointScopes"];
    readonly checkpoints: ReadonlyArray<
      Pick<
        OrchestrationV2ThreadProjection["checkpoints"][number],
        | "id"
        | "threadId"
        | "runId"
        | "nodeId"
        | "scopeId"
        | "appRunOrdinal"
        | "ordinalWithinScope"
        | "status"
      >
    >;
  };
  readonly threadId: ThreadId;
  readonly ordinal: number;
  readonly cwd: string;
}) {
  const runs = input.projection.runs.filter(
    (run) => run.threadId === input.threadId && run.ordinal === input.ordinal,
  );
  if (runs.length !== 1)
    throw new Error("Replay rollback requires one owned run at its recorded ordinal.");
  const run = runs[0]!;
  const nodes = input.projection.nodes.filter(
    (node) =>
      node.id === run.rootNodeId &&
      node.threadId === input.threadId &&
      node.runId === run.id &&
      node.kind === "root_turn",
  );
  if (nodes.length !== 1) throw new Error("Replay rollback requires the run's actual root node.");
  const scopes = input.projection.checkpointScopes.filter(
    (scope) =>
      scope.id === nodes[0]!.checkpointScopeId &&
      scope.threadId === input.threadId &&
      scope.kind === "root_run" &&
      scope.parentScopeId === null &&
      scope.cwd === input.cwd &&
      rootScopeWorkspaceMatches(scope),
  );
  if (scopes.length !== 1)
    throw new Error("Replay rollback requires one root scope in its captured workspace.");
  const checkpoints = input.projection.checkpoints.filter(
    (checkpoint) =>
      checkpoint.threadId === input.threadId &&
      checkpoint.runId === run.id &&
      checkpoint.nodeId === nodes[0]!.id &&
      checkpoint.scopeId === scopes[0]!.id &&
      checkpoint.appRunOrdinal === input.ordinal &&
      checkpoint.ordinalWithinScope === input.ordinal &&
      checkpoint.status === "ready",
  );
  if (checkpoints.length !== 1)
    throw new Error("Replay rollback requires one ready root checkpoint at its recorded ordinal.");
  return checkpoints[0]!;
}

const findPendingRuntimeRequest = (projection: OrchestrationV2ThreadProjection) =>
  projection.runtimeRequests.find((request) => request.status === "pending");

// A run completes before its turn-end checkpoint capture; the scenario settles after both.
const hasActiveRun = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.some(
    (run) =>
      ["preparing", "queued", "starting", "running", "waiting"].includes(run.status) ||
      (run.status === "completed" && run.checkpointId === null),
  );

const SCENARIO_WAIT_ATTEMPTS = 10_000;
// Iteration budgets burn through idle event-loop turns during async I/O; exhaust both iterations and wall-clock deadline.
const SCENARIO_WAIT_DEADLINE_MS = 60_000;
const scenarioWaitDeadline = () => performance.now() + SCENARIO_WAIT_DEADLINE_MS;
const scenarioWaitExhausted = (attemptsRemaining: number, deadlineAt: number) =>
  attemptsRemaining <= 0 && performance.now() >= deadlineAt;

const yieldToRuntime = Effect.yieldNow.pipe(
  Effect.andThen(
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          setImmediate(resolve);
        }),
    ),
  ),
);

function collectProjectionThreadIds(scenario: OrchestratorV2Scenario): ReadonlyArray<ThreadId> {
  if (scenario.projectionThreadIds) {
    return scenario.projectionThreadIds;
  }

  const ids = new Set<ThreadId>();
  for (const command of scenarioCommands(scenario)) {
    for (const threadId of commandThreadIds(command)) {
      ids.add(threadId);
    }
  }
  return Array.from(ids);
}

export function runOrchestratorV2Scenario(
  scenario: OrchestratorV2Scenario,
  options: {
    readonly replayGate?: ProviderReplayGate;
    readonly afterSteps?: Effect.Effect<void>;
  } = {},
): Effect.Effect<
  OrchestratorV2ScenarioResult,
  Orchestrator.OrchestratorV2Error | OrchestratorV2ScenarioStepError,
  Orchestrator.OrchestratorV2
> {
  return Effect.scoped(
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const storedEventGroups: Array<ReadonlyArray<OrchestrationV2StoredEvent>> = [];
      const observedStoredEvents = yield* Ref.make<Array<OrchestrationV2StoredEvent>>([]);
      let releaseWatch:
        | { readonly threadId: ThreadId; readonly released: Deferred.Deferred<void> }
        | undefined;
      yield* orchestrator.streamStoredEvents.pipe(
        Stream.runForEach((stored) =>
          Ref.update(observedStoredEvents, (existing) => [...existing, stored]).pipe(
            Effect.andThen(
              releaseWatch !== undefined &&
                stored.event.type === "provider-session.updated" &&
                stored.event.threadId === releaseWatch.threadId &&
                stored.event.payload.status === "stopped"
                ? Deferred.succeed(releaseWatch.released, undefined)
                : Effect.void,
            ),
          ),
        ),
        Effect.forkScoped,
      );
      const backgroundDispatches = new Map<
        string,
        Fiber.Fiber<ReadonlyArray<OrchestrationV2StoredEvent>, Orchestrator.OrchestratorV2Error>
      >();
      const capturedShellSnapshots = new Map<string, OrchestrationV2ThreadShellSnapshot>();
      let anonymousBackgroundDispatchIndex = 0;

      const awaitDispatch = Effect.fn("awaitDispatch")(function* (key: string) {
        const fiber = backgroundDispatches.get(key);
        if (!fiber) {
          return yield* new OrchestratorV2ScenarioStepError({
            scenario: scenario.name,
            step: `await:${key}`,
          });
        }
        const events = yield* Fiber.join(fiber);
        backgroundDispatches.delete(key);
        storedEventGroups.push(events);
      });

      const waitForPendingRuntimeRequest = (
        threadId: ThreadId,
        attemptsRemaining = SCENARIO_WAIT_ATTEMPTS,
        deadlineAt = scenarioWaitDeadline(),
      ): Effect.Effect<
        OrchestrationV2RuntimeRequest,
        Orchestrator.OrchestratorV2Error | OrchestratorV2ScenarioStepError,
        never
      > =>
        Effect.gen(function* () {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const request = findPendingRuntimeRequest(projection);
          if (request !== undefined) {
            return request;
          }
          // A strict replay failure can settle the latest run before its
          // recorded request arrives. Retain legitimate background request
          // delivery, and preserve the replay failure during scope cleanup.
          const latestRun = projection.runs.toSorted(
            (left, right) => right.ordinal - left.ordinal,
          )[0];
          if (
            !hasActiveRun(projection) &&
            latestRun !== undefined &&
            ["failed", "cancelled", "interrupted"].includes(latestRun.status) &&
            !projection.providerThreads.some(
              (thread) => (thread.pendingBackgroundTasks?.length ?? 0) > 0,
            )
          ) {
            const runState = projection.runs.map((run) => `${run.id}:${run.status}`).join(",");
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `respond_to_next_runtime_request:${threadId}:terminal_without_request:runs=${runState}:providerTurns=${projection.providerTurns.length}`,
            });
          }
          if (scenarioWaitExhausted(attemptsRemaining, deadlineAt)) {
            const runState = projection.runs.map((run) => `${run.id}:${run.status}`).join(",");
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `respond_to_next_runtime_request:${threadId}:runs=${runState}:providerTurns=${projection.providerTurns.length}`,
            });
          }
          yield* yieldToRuntime;
          return yield* waitForPendingRuntimeRequest(threadId, attemptsRemaining - 1, deadlineAt);
        });

      const waitForThreadIdle = (
        threadId: ThreadId,
        attemptsRemaining = SCENARIO_WAIT_ATTEMPTS,
        deadlineAt = scenarioWaitDeadline(),
      ): Effect.Effect<
        void,
        Orchestrator.OrchestratorV2Error | OrchestratorV2ScenarioStepError,
        never
      > =>
        Effect.gen(function* () {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          if (!hasActiveRun(projection)) {
            return;
          }
          if (scenarioWaitExhausted(attemptsRemaining, deadlineAt)) {
            const activeRuns = projection.runs
              .filter((run) =>
                ["preparing", "queued", "starting", "running", "waiting"].includes(run.status),
              )
              .map((run) => `${run.id}:${run.status}`)
              .join(",");
            const pendingRequests = projection.runtimeRequests
              .filter((request) => request.status === "pending")
              .map((request) => `${request.id}:${request.kind}`)
              .join(",");
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `await_thread_idle:${threadId}:runs=${activeRuns}:requests=${pendingRequests}`,
            });
          }
          yield* yieldToRuntime;
          return yield* waitForThreadIdle(threadId, attemptsRemaining - 1, deadlineAt);
        });

      const waitForNoBackgroundWork = (
        threadId: ThreadId,
        attemptsRemaining = SCENARIO_WAIT_ATTEMPTS,
        deadlineAt = scenarioWaitDeadline(),
      ): Effect.Effect<
        void,
        Orchestrator.OrchestratorV2Error | OrchestratorV2ScenarioStepError,
        never
      > =>
        Effect.gen(function* () {
          const pending = (yield* orchestrator.getThreadShell(threadId))?.pendingBackgroundTasks;
          if ((pending?.length ?? 0) === 0) {
            return;
          }
          if (scenarioWaitExhausted(attemptsRemaining, deadlineAt)) {
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `await_no_background_work:${threadId}:pending=${pending?.map((task) => task.taskId).join(",")}`,
            });
          }
          yield* yieldToRuntime;
          return yield* waitForNoBackgroundWork(threadId, attemptsRemaining - 1, deadlineAt);
        });

      const waitForRunSteerable = (
        threadId: ThreadId,
        runId: OrchestrationV2Run["id"],
        attemptsRemaining = SCENARIO_WAIT_ATTEMPTS,
        deadlineAt = scenarioWaitDeadline(),
      ): Effect.Effect<
        void,
        Orchestrator.OrchestratorV2Error | OrchestratorV2ScenarioStepError,
        never
      > =>
        Effect.gen(function* () {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const run = projection.runs.find((candidate) => candidate.id === runId);
          const providerTurn = projection.providerTurns.find(
            (candidate) =>
              run?.activeAttemptId !== null &&
              candidate.runAttemptId === run?.activeAttemptId &&
              candidate.status === "running",
          );
          if (run?.status === "running" && providerTurn !== undefined) {
            return;
          }
          if (scenarioWaitExhausted(attemptsRemaining, deadlineAt)) {
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `await_run_steerable:${runId}`,
            });
          }
          yield* yieldToRuntime;
          return yield* waitForRunSteerable(threadId, runId, attemptsRemaining - 1, deadlineAt);
        });

      const waitForRunStatus = (
        threadId: ThreadId,
        runId: OrchestrationV2Run["id"],
        status: OrchestrationV2Run["status"],
        attemptsRemaining = SCENARIO_WAIT_ATTEMPTS,
        deadlineAt = scenarioWaitDeadline(),
      ): Effect.Effect<
        void,
        Orchestrator.OrchestratorV2Error | OrchestratorV2ScenarioStepError,
        never
      > =>
        Effect.gen(function* () {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const run = projection.runs.find((candidate) => candidate.id === runId);
          if (run?.status === status) {
            return;
          }
          if (scenarioWaitExhausted(attemptsRemaining, deadlineAt)) {
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `await_run_status:${runId}:${status}:actual=${run?.status ?? "missing"}`,
            });
          }
          yield* yieldToRuntime;
          return yield* waitForRunStatus(
            threadId,
            runId,
            status,
            attemptsRemaining - 1,
            deadlineAt,
          );
        });

      const waitForRunTurnItem = (
        threadId: ThreadId,
        runId: OrchestrationV2Run["id"],
        itemType: OrchestrationV2TurnItem["type"],
        itemStatus: OrchestrationV2TurnItem["status"] | undefined,
        inSubagentThreads: boolean,
        attemptsRemaining = SCENARIO_WAIT_ATTEMPTS,
        deadlineAt = scenarioWaitDeadline(),
      ): Effect.Effect<
        void,
        Orchestrator.OrchestratorV2Error | OrchestratorV2ScenarioStepError,
        never
      > =>
        Effect.gen(function* () {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const matches = (item: OrchestrationV2TurnItem) =>
            item.type === itemType && (itemStatus === undefined || item.status === itemStatus);
          if (!inSubagentThreads) {
            if (projection.turnItems.some((item) => item.runId === runId && matches(item))) return;
          } else {
            for (const subagent of projection.subagents) {
              if (subagent.runId !== runId || subagent.childThreadId === null) continue;
              const child = yield* orchestrator.getThreadProjection(subagent.childThreadId);
              if (child.turnItems.some(matches)) return;
            }
          }
          if (scenarioWaitExhausted(attemptsRemaining, deadlineAt)) {
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `await_run_turn_item:${runId}:${itemType}${itemStatus === undefined ? "" : `:${itemStatus}`}`,
            });
          }
          yield* yieldToRuntime;
          return yield* waitForRunTurnItem(
            threadId,
            runId,
            itemType,
            itemStatus,
            inSubagentThreads,
            attemptsRemaining - 1,
            deadlineAt,
          );
        });

      const releaseReplayGateAfterWaiting = (
        label: string,
        threadId: ThreadId,
        runId: OrchestrationV2Run["id"],
        attemptsRemaining = SCENARIO_WAIT_ATTEMPTS,
      ): Effect.Effect<
        void,
        Orchestrator.OrchestratorV2Error | OrchestratorV2ScenarioStepError,
        never
      > =>
        Effect.gen(function* () {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const run = projection.runs.find((candidate) => candidate.id === runId);
          const providerThread = projection.providerThreads.find(
            (candidate) => candidate.id === run?.providerThreadId,
          );
          const pendingTaskCount = providerThread?.pendingBackgroundTasks?.length ?? 0;
          const gateReached = options.replayGate?.hasReached(label) ?? false;
          if (
            gateReached &&
            run?.status === "completed" &&
            providerThread !== undefined &&
            pendingTaskCount > 0
          ) {
            options.replayGate?.release(label);
            yield* waitForProviderBackgroundTasksCleared(threadId, providerThread.id);
            return;
          }
          if (attemptsRemaining <= 0) {
            options.replayGate?.release(label);
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `release_replay_gate_after_waiting:${label}:reached=${gateReached}:run=${run?.status ?? "missing"}:providerThread=${run?.providerThreadId ?? "missing"}:pending=${pendingTaskCount}`,
            });
          }
          yield* yieldToRuntime;
          return yield* releaseReplayGateAfterWaiting(
            label,
            threadId,
            runId,
            attemptsRemaining - 1,
          );
        });

      const waitForProviderBackgroundTasksCleared = (
        threadId: ThreadId,
        providerThreadId: NonNullable<OrchestrationV2Run["providerThreadId"]>,
        attemptsRemaining = SCENARIO_WAIT_ATTEMPTS,
      ): Effect.Effect<
        void,
        Orchestrator.OrchestratorV2Error | OrchestratorV2ScenarioStepError,
        never
      > =>
        Effect.gen(function* () {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const providerThread = projection.providerThreads.find(
            (candidate) => candidate.id === providerThreadId,
          );
          const hasPendingTasks = (providerThread?.pendingBackgroundTasks?.length ?? 0) > 0;
          if (!hasPendingTasks && providerThread?.status === "idle") {
            return;
          }
          if (attemptsRemaining <= 0) {
            const providerState = projection.providerThreads
              .map(
                (candidate) =>
                  `${candidate.id}:${candidate.status}:pending=${candidate.pendingBackgroundTasks?.length ?? 0}`,
              )
              .join(",");
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `await_provider_background_tasks_cleared:${threadId}:target=${providerThreadId}:providers=${providerState}`,
            });
          }
          yield* yieldToRuntime;
          return yield* waitForProviderBackgroundTasksCleared(
            threadId,
            providerThreadId,
            attemptsRemaining - 1,
          );
        });

      let consumedFinishReceipts = 0;
      const finishHeldRun = Effect.fn("scenario.finishHeldRun")(function* (
        step: Extract<OrchestratorV2ScenarioStep, { readonly type: "finish_held_run" }>,
      ) {
        const gate = options.replayGate;
        if (gate === undefined) {
          return yield* new OrchestratorV2ScenarioStepError({
            scenario: scenario.name,
            step: `finish_held_run:${step.runId}:no_replay_gate`,
          });
        }
        while (true) {
          // Only the latest debounce receipt settles the run; late frames rearm it.
          const armed = yield* Effect.promise(() =>
            gate.waitForFinishArmed(consumedFinishReceipts),
          ).pipe(
            Effect.timeoutOption(Duration.millis(SCENARIO_WAIT_DEADLINE_MS)),
            Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
          );
          if (Option.isNone(armed)) {
            const projection = yield* orchestrator.getThreadProjection(step.threadId);
            const run = projection.runs.find((candidate) => candidate.id === step.runId);
            return yield* new OrchestratorV2ScenarioStepError({
              scenario: scenario.name,
              step: `finish_held_run:${step.runId}:${step.status}:actual=${run?.status ?? "missing"}:no_finish_armed`,
            });
          }
          consumedFinishReceipts = gate.finishArmedCount();
          yield* TestClock.adjust(armed.value);
          const settled = yield* Effect.raceFirst(
            waitForRunStatus(step.threadId, step.runId, step.status).pipe(Effect.as(true)),
            Effect.promise(() => gate.waitForFinishArmed(consumedFinishReceipts)).pipe(
              Effect.as(false),
            ),
          );
          if (settled) {
            consumedFinishReceipts = gate.finishArmedCount();
            return;
          }
        }
      });

      const releaseReplayGate = Effect.fn("scenario.releaseReplayGate")(function* (label: string) {
        const gate = options.replayGate;
        if (gate === undefined) {
          return yield* new OrchestratorV2ScenarioStepError({
            scenario: scenario.name,
            step: `release_replay_gate:${label}:not_configured`,
          });
        }
        const reached = yield* Effect.promise(() => gate.waitForReached(label)).pipe(
          Effect.timeoutOption(Duration.millis(SCENARIO_WAIT_DEADLINE_MS)),
          Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
        );
        if (Option.isNone(reached) || !reached.value) {
          return yield* new OrchestratorV2ScenarioStepError({
            scenario: scenario.name,
            step: `release_replay_gate:${label}:${Option.isNone(reached) ? "not_reached_within_deadline" : "not_configured"}`,
          });
        }
        gate.release(label);
      });

      for (const step of scenarioSteps(scenario)) {
        switch (step.type) {
          case "dispatch": {
            if (step.await ?? true) {
              const result = yield* orchestrator.dispatch(step.command);
              storedEventGroups.push(result.storedEvents);
              break;
            }

            anonymousBackgroundDispatchIndex += 1;
            const key = step.key ?? `dispatch:${anonymousBackgroundDispatchIndex}`;
            backgroundDispatches.set(
              key,
              yield* orchestrator.dispatch(step.command).pipe(
                Effect.map((result) => result.storedEvents),
                Effect.forkScoped,
              ),
            );
            break;
          }
          case "rollback_root_checkpoint": {
            const projection = yield* orchestrator.getThreadProjection(step.command.threadId);
            const checkpoint = yield* Effect.try({
              try: () =>
                resolveReplayRootCheckpoint({
                  projection,
                  threadId: step.command.threadId,
                  ordinal: step.ordinal,
                  cwd: step.cwd,
                }),
              catch: () =>
                new OrchestratorV2ScenarioStepError({
                  scenario: scenario.name,
                  step: `rollback_root_checkpoint:${step.ordinal}:${step.cwd}:identity_not_ready_or_unique`,
                }),
            });
            const result = yield* orchestrator.dispatch({
              ...step.command,
              scopeId: checkpoint.scopeId,
              checkpointId: checkpoint.id,
            });
            storedEventGroups.push(result.storedEvents);
            break;
          }
          case "advance_clock": {
            if (step.awaitProviderSessionRelease === undefined) {
              yield* TestClock.adjust(step.duration);
              break;
            }
            // The release runs on a woken fiber; a dispatch before it commits cancels it.
            const released = yield* Deferred.make<void>();
            releaseWatch = { threadId: step.awaitProviderSessionRelease, released };
            yield* TestClock.adjust(step.duration);
            const settled = yield* Deferred.await(released).pipe(
              Effect.timeoutOption(Duration.millis(SCENARIO_WAIT_DEADLINE_MS)),
              Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
            );
            releaseWatch = undefined;
            if (Option.isNone(settled)) {
              return yield* new OrchestratorV2ScenarioStepError({
                scenario: scenario.name,
                step: `advance_clock:${step.awaitProviderSessionRelease}:no_provider_session_release`,
              });
            }
            break;
          }
          case "await":
            yield* awaitDispatch(step.key);
            break;
          case "await_all":
            for (const key of Array.from(backgroundDispatches.keys())) {
              yield* awaitDispatch(key);
            }
            break;
          case "await_thread_idle":
            yield* waitForThreadIdle(step.threadId);
            break;
          case "await_no_background_work":
            yield* waitForNoBackgroundWork(step.threadId);
            break;
          case "await_run_steerable":
            yield* waitForRunSteerable(step.threadId, step.runId);
            break;
          case "await_run_status":
            yield* waitForRunStatus(step.threadId, step.runId, step.status);
            break;
          case "finish_held_run":
            yield* finishHeldRun(step);
            break;
          case "await_run_turn_item":
            yield* waitForRunTurnItem(
              step.threadId,
              step.runId,
              step.itemType,
              step.itemStatus,
              step.inSubagentThreads === true,
            );
            break;
          case "release_replay_gate_after_waiting":
            yield* releaseReplayGateAfterWaiting(step.label, step.threadId, step.runId);
            break;
          case "release_replay_gate":
            yield* releaseReplayGate(step.label);
            break;
          case "capture_shell_snapshot":
            capturedShellSnapshots.set(step.key, yield* orchestrator.getShellSnapshot());
            break;
          case "respond_to_next_runtime_request": {
            const request = yield* waitForPendingRuntimeRequest(step.threadId);
            // Fixture inputs are shared across providers, so they carry every provider's question ids.
            const questionIds = new Set(
              (yield* orchestrator.getThreadProjection(step.threadId)).turnItems.flatMap((item) =>
                item.type === "user_input_request" && item.requestId === request.id
                  ? item.questions.map((question) => question.id)
                  : [],
              ),
            );
            const answers =
              step.answers === undefined || questionIds.size === 0
                ? step.answers
                : Object.fromEntries(
                    Object.entries(step.answers).filter(([questionId]) =>
                      questionIds.has(questionId),
                    ),
                  );
            if (step.shellSnapshotKeyWhilePending !== undefined) {
              capturedShellSnapshots.set(
                step.shellSnapshotKeyWhilePending,
                yield* orchestrator.getShellSnapshot(),
              );
            }
            const result = yield* orchestrator.dispatch({
              type: "runtime-request.respond",
              commandId: step.commandId,
              threadId: step.threadId,
              requestId: request.id,
              ...(step.decision === undefined ? {} : { decision: step.decision }),
              ...(answers === undefined ? {} : { answers }),
            });
            storedEventGroups.push(result.storedEvents);
            break;
          }
        }
      }

      for (const key of Array.from(backgroundDispatches.keys())) {
        yield* awaitDispatch(key);
      }
      if (options.afterSteps !== undefined) {
        yield* options.afterSteps;
      }

      const shellSnapshot = yield* orchestrator.getShellSnapshot();
      const projectionThreadIds = new Set(collectProjectionThreadIds(scenario));
      for (const thread of shellSnapshot.threads) {
        projectionThreadIds.add(thread.id);
      }
      const projections = new Map<ThreadId, OrchestrationV2ThreadProjection>();
      for (const threadId of projectionThreadIds) {
        projections.set(threadId, yield* orchestrator.getThreadProjection(threadId));
      }

      yield* Effect.yieldNow;

      const observedEvents = yield* Ref.get(observedStoredEvents);
      const storedEvents = (
        observedEvents.length > 0 ? observedEvents : storedEventGroups.flat()
      ).toSorted((left, right) => left.sequence - right.sequence);
      return {
        storedEvents,
        domainEvents: storedEvents.map((stored) => stored.event),
        projections,
        shellSnapshot,
        capturedShellSnapshots,
      };
    }),
  ).pipe(
    // Release held provider frames before shutdown so teardown cannot block on gates.
    Effect.ensuring(Effect.sync(() => options.replayGate?.releaseAll())),
  );
}
