import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderTurnId,
  type RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2RpcSchemas,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { SubagentParentLockHeld } from "./scient-fork/SubagentParentLockHeld.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
      EventStore.layer.pipe(Layer.provide(layerDatabase)),
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "thread-stop-scient" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);

/**
 * The events of a real delegation, recorded on their own database. Replayed into the
 * projection alone, they start none of the event reactions that would settle the child
 * before the parent's Stop reaches it.
 */
const recordDelegation = (name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const events = yield* EventStore.EventStoreV2;
    const parentThreadId = ThreadId.make(`thread:idle-settle-parent:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${parentThreadId}`),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:thread-stop-scient"),
      title: parentThreadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${parentThreadId}`),
      threadId: parentThreadId,
      messageId: MessageId.make(`message:${parentThreadId}`),
      text: "parent",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${name}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: `task ${name}`,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const recorded = yield* Stream.runCollect(events.read());
    return { parentThreadId, events: Array.from(recorded, (stored) => stored.event) };
  }).pipe(Effect.provide(layerTest));

/**
 * A child whose Stop committed its interrupted task row and result transfer, the state a
 * parent's Stop finds idle. With `questionPending`, the separate question dismissal that
 * follows that commit did not happen.
 */
const stoppedChild = (name: string, questionPending: boolean) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { parentThreadId, events } = yield* recordDelegation(name);
    for (const event of events) yield* projections.apply(event);
    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    const parentRun = parent.runs.at(-1)!;
    const task = parent.subagents[0]!;
    const childThreadId = task.childThreadId!;
    const child = yield* orchestrator.getThreadProjection(childThreadId);
    const childRun = child.runs[0]!;
    const taskItem = parent.turnItems.find((item) => item.type === "subagent")!;
    const taskNode = parent.nodes.find((node) => node.id === task.id)!;
    const now = yield* DateTime.now;
    let sequence = 0;
    const apply = (event: Omit<OrchestrationV2DomainEvent, "id">) =>
      projections.apply({
        ...event,
        id: EventId.make(`event:idle-settle:${name}:${sequence++}`),
      } as OrchestrationV2DomainEvent);
    yield* apply({
      type: "run.updated",
      threadId: childThreadId,
      occurredAt: now,
      payload: { ...childRun, status: "interrupted", startedAt: now, completedAt: now },
    });
    yield* apply({
      type: "subagent.updated",
      threadId: parentThreadId,
      occurredAt: now,
      payload: {
        ...task,
        status: "interrupted",
        result: "Stopped.",
        completedAt: now,
        completionDelivery: { state: "disposed", observedByRunId: null },
      },
    });
    yield* apply({
      type: "node.updated",
      threadId: parentThreadId,
      occurredAt: now,
      payload: { ...taskNode, status: "interrupted", completedAt: now },
    });
    yield* apply({
      type: "turn-item.updated",
      threadId: parentThreadId,
      occurredAt: now,
      payload: { ...taskItem, status: "interrupted", completedAt: now },
    });
    yield* apply({
      type: "context-transfer.created",
      threadId: parentThreadId,
      occurredAt: now,
      payload: {
        ...child.contextTransfers[0]!,
        id: ContextTransferId.make(`transfer:idle-settle-result:${name}`),
        type: "subagent_result",
        sourceThreadId: childThreadId,
        targetThreadId: parentThreadId,
        sourcePoint: { threadId: childThreadId, runId: childRun.id },
        targetRunId: parentRun.id,
      },
    });
    const requestId = RuntimeRequestId.make(`request:idle-settle:${name}`);
    yield* apply({
      type: "runtime-request.updated",
      threadId: childThreadId,
      occurredAt: now,
      payload: {
        id: requestId,
        nodeId: childRun.rootNodeId!,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: questionPending ? "pending" : "cancelled",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: questionPending ? null : now,
      },
    });
    yield* apply({
      type: "run.updated",
      threadId: parentThreadId,
      occurredAt: now,
      payload: { ...parentRun, status: "completed", completedAt: now },
    });
    return { parentThreadId, childThreadId, requestId };
  });

const childStopState = (childThreadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(childThreadId);
    return {
      interruptRequests: projection.turnItems.filter(
        (item) => item.type === "run_interrupt_request",
      ).length,
      stopRequested: (yield* orchestrator.getThreadShell(childThreadId))?.latestRunStopRequested,
      runs: projection.runs.map((run) => run.status),
      requests: projection.runtimeRequests.map((request) => request.status),
    };
  });

it.effect(
  "a parent's Stop dismisses a stopped idle child's pending question without stopping the child",
  () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const { parentThreadId, childThreadId } = yield* stoppedChild("partial", true);
      assert.deepEqual((yield* childStopState(childThreadId)).requests, ["pending"]);

      yield* threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("stop-idle-settle:partial"),
      });

      const after = yield* childStopState(childThreadId);
      assert.equal(after.interruptRequests, 0);
      assert.isFalse(after.stopRequested);
      assert.deepEqual(after.runs, ["interrupted"]);
      assert.notInclude(after.requests, "pending");
    }).pipe(Effect.provide(layerTest)),
);

const decodeDispatchCommand = Schema.decodeEffect(OrchestrationV2RpcSchemas.dispatchCommand.input);
const encodeEffectRequest = Schema.encodeSync(
  Schema.fromJsonString(EffectOutbox.OrchestrationEffectRequestV2),
);

const pullRequest = (number: number) => ({
  host: "github.com",
  repository: "pingdotgg/t3code",
  number,
});

const createWatchingThread = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:thread-stop-scient"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* watch(threadId, number);
  });

const watch = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${threadId}:${number}`),
      threadId,
      ...pullRequest(number),
      watching: true,
      link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
    });
  });

const send = (threadId: ThreadId, text: string, type: "start_immediately" | "queue_after_active") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type },
      createdBy: "user",
      creationSource: "web",
    });
  });

const delegate = (parentThreadId: ThreadId, task: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${task}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const projection = yield* orchestrator.getThreadProjection(parentThreadId);
    return projection.subagents.find((candidate) => candidate.prompt === task)!.childThreadId!;
  });

const threadState = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return {
      runs: projection.runs.map((run) => `${run.status}${run.queueHeld === true ? ":held" : ""}`),
      watched: (projection.thread.pullRequests ?? [])
        .filter((link) => link.watch !== undefined)
        .map((link) => link.number),
    };
  });

it.layer(layerTest)("Spec: Stop and a follow-up task no run carries", (it) => {
  it.effect.each([
    ["idle", "thread.stop"],
    ["idle", "run.interrupt"],
    ["idle", "subagent.stop"],
    ["running", "subagent.stop"],
    ["bound", "subagent.stop"],
    ["correlated", "subagent.stop"],
    ["archived", "thread.stop"],
    ["missing", "thread.stop"],
    ["running", "thread.stop"],
    ["queued", "thread.stop"],
    ["waiting", "thread.stop"],
    ["correlated", "thread.stop"],
    ["provider-active", "thread.stop"],
    ["roster", "thread.stop"],
    ["background", "thread.stop"],
    ["question", "thread.stop"],
    ["restart", "thread.stop"],
  ] as const)(
    "Stop clears an orphaned follow-up when its child is finished; its own Stop does unless a run is bound (%s via %s)",
    ([childState, type]) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const name = `${childState}:${type}`;
        const parentThreadId = ThreadId.make(`thread:orphan-parent:${name}`);
        yield* createWatchingThread(parentThreadId, 1);
        yield* send(parentThreadId, "parent", "start_immediately");
        const childThreadId = yield* delegate(parentThreadId, `original task ${name}`);
        const parent = yield* orchestrator.getThreadProjection(parentThreadId);
        const child = yield* orchestrator.getThreadProjection(childThreadId);
        const original = parent.subagents[0]!;
        const originalItem = parent.turnItems.find((item) => item.type === "subagent")!;
        const originalNode = parent.nodes.find((node) => node.id === original.id)!;
        const taskId = NodeId.make(`node:orphan-followup:${name}`);
        const itemId = TurnItemId.make(`item:orphan-followup:${name}`);
        const followupChildThreadId =
          childState === "missing" ? ThreadId.make("thread:missing-child") : childThreadId;
        const now = yield* DateTime.now;
        let sequence = 0;
        const apply = (event: Omit<OrchestrationV2DomainEvent, "id">) =>
          projections.apply({
            ...event,
            id: EventId.make(`event:orphan:${name}:${sequence++}`),
          } as OrchestrationV2DomainEvent);
        yield* apply({
          type: "subagent.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: {
            ...original,
            status: "completed",
            result: "Original result",
            completedAt: now,
            completionDelivery: { state: "acknowledged", observedByRunId: null },
          },
        });
        yield* apply({
          type: "context-transfer.created",
          threadId: parentThreadId,
          occurredAt: now,
          payload: {
            ...child.contextTransfers[0]!,
            id: ContextTransferId.make(`transfer:original-result:${name}`),
            type: "subagent_result",
            sourceThreadId: childThreadId,
            targetThreadId: parentThreadId,
            sourcePoint: { threadId: childThreadId, runId: child.runs[0]!.id },
            targetRunId: parent.runs[0]!.id,
          },
        });
        yield* apply({
          type: "node.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: { ...originalNode, status: "completed", completedAt: now },
        });
        yield* apply({
          type: "turn-item.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: { ...originalItem, status: "completed", completedAt: now },
        });
        yield* apply({
          type: "subagent.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: {
            ...original,
            id: taskId,
            childThreadId: followupChildThreadId,
            status: "running",
            result: null,
            completedAt: null,
          },
        });
        yield* apply({
          type: "node.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: { ...originalNode, id: taskId, status: "running" },
        });
        assert.equal(originalItem.type, "subagent");
        if (originalItem.type !== "subagent") return;
        yield* apply({
          type: "turn-item.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: {
            ...originalItem,
            id: itemId,
            nodeId: taskId,
            subagentId: taskId,
            childThreadId: followupChildThreadId,
            status: "running",
          },
        });
        const runAtStart = child.runs[0]!;
        const childRunStatus =
          childState === "running" || childState === "queued" || childState === "waiting"
            ? childState
            : childState === "bound"
              ? "running"
              : "completed";
        yield* apply({
          type: "run.updated",
          threadId: childThreadId,
          occurredAt: now,
          payload: { ...runAtStart, status: "running", delegatedTaskId: taskId },
        });
        assert.equal(
          (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]?.delegatedTaskId,
          taskId,
        );
        // A terminal write based on the attempt's start snapshot loses a later steer binding.
        yield* apply({
          type: "run.updated",
          threadId: childThreadId,
          occurredAt: now,
          payload: {
            ...runAtStart,
            status: childRunStatus,
            completedAt: childRunStatus === "completed" ? now : null,
            ...(childState === "correlated" || childState === "bound"
              ? { delegatedTaskId: taskId }
              : {}),
          },
        });
        assert.equal(
          (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]?.delegatedTaskId,
          childState === "correlated" || childState === "bound" ? taskId : undefined,
        );
        if (childState === "provider-active" || childState === "roster") {
          yield* apply({
            type: "provider-thread.updated",
            threadId: childThreadId,
            occurredAt: now,
            payload: {
              ...child.providerThreads[0]!,
              status: childState === "provider-active" ? "active" : "idle",
              pendingBackgroundTasks:
                childState === "roster" ? [{ taskId: "background-task", kind: "command" }] : [],
            },
          });
        }
        if (childState === "background") {
          yield* apply({
            type: "turn-item.updated",
            threadId: childThreadId,
            occurredAt: now,
            payload: {
              ...originalItem,
              id: TurnItemId.make(`item:child-background:${name}`),
              threadId: childThreadId,
              runId: runAtStart.id,
              nodeId: runAtStart.rootNodeId,
              type: "command_execution",
              status: "running",
              input: "test background work",
            },
          });
        }
        if (childState === "question") {
          yield* apply({
            type: "runtime-request.updated",
            threadId: childThreadId,
            occurredAt: now,
            payload: {
              id: RuntimeRequestId.make(`request:child-question:${name}`),
              nodeId: runAtStart.rootNodeId!,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
              createdAt: now,
              resolvedAt: null,
            },
          });
        }
        if (childState === "restart") {
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          yield* outbox.enqueue([
            {
              id: `effect:restart-continuation:${runAtStart.id}`,
              commandId: CommandId.make("command:child-restart"),
              threadId: childThreadId,
              request: { type: "provider-runtime.continue", sourceRunId: runAtStart.id },
            },
          ]);
        }
        yield* apply({
          type: "run.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: { ...parent.runs[0]!, status: "completed", completedAt: now },
        });
        if (type === "run.interrupt") {
          const run = parent.runs[0]!;
          yield* apply({
            type: "provider-turn.updated",
            threadId: parentThreadId,
            occurredAt: now,
            payload: {
              id: ProviderTurnId.make("provider-turn:orphan-parent"),
              providerThreadId: run.providerThreadId!,
              nodeId: run.rootNodeId!,
              runAttemptId: run.activeAttemptId!,
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: now,
              completedAt: now,
            },
          });
          yield* apply({
            type: "run-attempt.updated",
            threadId: parentThreadId,
            occurredAt: now,
            payload: { ...parent.attempts[0]!, status: "completed", completedAt: now },
          });
          yield* apply({
            type: "node.updated",
            threadId: parentThreadId,
            occurredAt: now,
            payload: {
              ...parent.nodes.find((node) => node.id === run.rootNodeId)!,
              status: "completed",
              completedAt: now,
            },
          });
        }
        if (childState === "archived") {
          yield* apply({
            type: "thread.archived",
            threadId: childThreadId,
            occurredAt: now,
            payload: { ...child.thread, archivedAt: now },
          });
        }
        const childBeforeStop = yield* orchestrator.getThreadProjection(childThreadId);
        assert.lengthOf(
          (
            (yield* orchestrator.getThreadShell(parentThreadId))?.pendingBackgroundTasks ?? []
          ).filter((task) => task.kind === "subagent"),
          1,
        );
        const stop = {
          commandId: CommandId.make(`stop-orphan:${name}`),
          threadId: parentThreadId,
        };
        const parentBeforeStop = yield* orchestrator.getThreadProjection(parentThreadId);
        yield* TestClock.adjust("1 day");
        yield* orchestrator.dispatch(
          type === "run.interrupt"
            ? { ...stop, type, runId: parent.runs.at(-1)!.id, holdQueue: true }
            : type === "subagent.stop"
              ? { ...stop, type, runId: original.runId!, subagentId: taskId }
              : { ...stop, type },
        );
        const after = yield* orchestrator.getThreadProjection(parentThreadId);
        // Stopping a task nothing is running is not activity on the thread.
        if (type === "subagent.stop") {
          assert.deepEqual(after.thread.updatedAt, parentBeforeStop.thread.updatedAt);
          assert.deepEqual(
            (yield* orchestrator.getThreadShell(parentThreadId))?.updatedAt,
            parentBeforeStop.thread.updatedAt,
          );
        }
        // The Lineage stop of one subagent leaves the parent's watches alone.
        assert.lengthOf(
          (after.thread.pullRequests ?? []).filter((link) => link.watch !== undefined),
          type === "subagent.stop" ? 1 : 0,
        );
        // A task with a bound run, live or ended, keeps its settlement path.
        const expected =
          childState === "bound" || childState === "correlated"
            ? "running"
            : type === "subagent.stop" || childState === "idle" || childState === "archived"
              ? "cancelled"
              : "running";
        assert.equal(after.subagents.find((task) => task.id === taskId)?.status, expected);
        assert.equal(after.nodes.find((node) => node.id === taskId)?.status, expected);
        assert.equal(after.turnItems.find((item) => item.id === itemId)?.status, expected);
        assert.equal(
          after.subagents.find((task) => task.id === taskId)?.completionDelivery?.state,
          type === "subagent.stop" && expected === "running" ? undefined : "disposed",
        );
        assert.equal(
          after.subagents.find((task) => task.id === original.id)?.result,
          "Original result",
        );
        assert.deepEqual(yield* orchestrator.getThreadProjection(childThreadId), childBeforeStop);
        if (expected === "cancelled") {
          assert.lengthOf(
            (
              (yield* orchestrator.getThreadShell(parentThreadId))?.pendingBackgroundTasks ?? []
            ).filter((task) => task.kind === "subagent"),
            0,
          );
          yield* orchestrator.recoverDelegatedTasks;
          yield* orchestrator.dispatch({
            type: "thread.stop",
            commandId: CommandId.make(`stop-orphan-again:${name}`),
            threadId: parentThreadId,
          });
          const repeated = yield* orchestrator.getThreadProjection(parentThreadId);
          assert.equal(repeated.subagents.find((task) => task.id === taskId)?.status, "cancelled");
          assert.deepEqual(repeated.messages, after.messages);
          assert.deepEqual(repeated.contextTransfers, after.contextTransfers);
          if (type === "subagent.stop") {
            // A client that missed the cancel, such as one resumed from an older cache, still
            // shows the task as running. Its Stop gets the ended task back.
            const eventStore = yield* EventStore.EventStoreV2;
            const afterSequence = yield* eventStore.latestSequence({ threadId: parentThreadId });
            yield* orchestrator.dispatch({
              ...stop,
              commandId: CommandId.make(`stop-orphan-stale-client:${name}`),
              type,
              runId: original.runId!,
              subagentId: taskId,
            });
            const resent = yield* eventStore
              .read({ threadId: parentThreadId, afterSequence })
              .pipe(Stream.runCollect);
            assert.deepEqual(
              resent.flatMap(({ event }) =>
                event.type === "subagent.updated" ? [event.payload.status] : [],
              ),
              ["cancelled"],
            );
          }
        }
        // The client follows the task's Stop with one on its child. A child that already
        // finished keeps its place in recency order and still records that Stop reached it.
        if (type === "subagent.stop" && childState === "idle") {
          yield* orchestrator.dispatch({
            type: "thread.settle",
            commandId: CommandId.make("settle-orphan-child"),
            threadId: childThreadId,
          });
          const settledChild = yield* orchestrator.getThreadProjection(childThreadId);
          assert.isNotNull(settledChild.thread.settledAt);
          const eventStore = yield* EventStore.EventStoreV2;
          const afterSequence = yield* eventStore.latestSequence({ threadId: childThreadId });
          yield* TestClock.adjust("1 day");
          yield* orchestrator.dispatch({
            type: "thread.stop",
            commandId: CommandId.make("stop-orphan-child"),
            threadId: childThreadId,
          });
          const written = yield* eventStore
            .read({ threadId: childThreadId, afterSequence })
            .pipe(Stream.runCollect);
          assert.deepEqual(
            written.map(({ event }) => [
              event.type,
              event.type === "turn-item.updated" ? event.payload.type : null,
            ]),
            [["turn-item.updated", "run_interrupt_request"]],
          );
          const stoppedChild = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(stoppedChild.thread.settledAt, settledChild.thread.settledAt);
          assert.deepEqual(stoppedChild.thread.updatedAt, settledChild.thread.updatedAt);
          assert.deepEqual(
            (yield* orchestrator.getThreadShell(childThreadId))?.updatedAt,
            settledChild.thread.updatedAt,
          );
        }
      }),
  );
});

it.effect("Stop still stops the thread when a delegated child cannot be read", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const parentThreadId = ThreadId.make("thread:unreadable-child-parent");
    yield* createWatchingThread(parentThreadId, 1);
    yield* send(parentThreadId, "parent", "start_immediately");
    const childThreadId = yield* delegate(parentThreadId, "unreadable child");
    yield* sql`
      UPDATE orchestration_v2_projection_runs
      SET payload_json = '{"obsolete":true}'
      WHERE thread_id = ${childThreadId}
    `;
    yield* orchestrator.dispatch({
      type: "run.interrupt",
      commandId: CommandId.make("stop:unreadable-child"),
      threadId: parentThreadId,
      runId: (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!.id,
      holdQueue: true,
    });
    assert.deepEqual(yield* threadState(parentThreadId), { runs: ["interrupted"], watched: [] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("thread.stop keeps a restart continuation of the stopped run from starting", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:stop-restart");
    yield* createWatchingThread(threadId, 8);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    yield* projections.apply({
      id: EventId.make("event:stop-restart:cancelled"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "cancelled", startedAt: null, completedAt: now },
    });
    const at = DateTime.formatIso(now);
    yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        attempt_count, available_at, created_at, updated_at
      ) VALUES (
        ${`effect:restart-continuation:${run.id}`}, 'command:restart', ${threadId},
        'provider-runtime.continue',
        ${encodeEffectRequest({ type: "provider-runtime.continue", sourceRunId: run.id })},
        'pending', 0, ${at}, ${at}, ${at}
      )
    `;

    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-restart"),
      threadId,
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("restart-continuation"),
      threadId,
      messageId: MessageId.make("message:restart-continuation"),
      text: "Continue.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
      restartContinuationOfRunId: run.id,
    });
    assert.deepEqual(yield* threadState(threadId), { runs: ["cancelled"], watched: [] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("thread.stop marks a turn it cannot interrupt so a late agent watch is refused", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:stop-lost-session");
    yield* createWatchingThread(threadId, 11);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    yield* projections.apply({
      id: EventId.make("event:stop-lost-session:running"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "running", startedAt: now },
    });
    yield* projections.apply({
      id: EventId.make("event:stop-lost-session:turn"),
      type: "provider-turn.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: ProviderTurnId.make("provider-turn:stop-lost-session"),
        providerThreadId: run.providerThreadId!,
        nodeId: run.rootNodeId!,
        runAttemptId: run.activeAttemptId!,
        nativeTurnRef: null,
        ordinal: 1,
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    });

    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-lost-session"),
      threadId,
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 12))));
    assert.deepEqual(yield* threadState(threadId), { runs: ["running"], watched: [] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("Stop leaves finished children alone but reaches the work they started since", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const parentThreadId = ThreadId.make("thread:finished-children");
    yield* createWatchingThread(parentThreadId, 30);
    yield* send(parentThreadId, "parent", "start_immediately");
    const idle = yield* delegate(parentThreadId, "idle");
    const middle = yield* delegate(parentThreadId, "left a task running");
    const grandchild = yield* delegate(middle, "still running");
    const followedUp = yield* delegate(parentThreadId, "followed up");
    const now = yield* DateTime.now;
    let sequence = 0;
    const apply = (event: Omit<OrchestrationV2DomainEvent, "id">) =>
      projections.apply({
        ...event,
        id: EventId.make(`event:finished-children:${sequence++}`),
      } as OrchestrationV2DomainEvent);
    const ended = { status: "completed", completedAt: now } as const;
    for (const threadId of [idle, middle, followedUp]) {
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* apply({
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...run, ...ended, startedAt: now },
      });
    }
    // Every task is done, the grandchild's too, though its own run goes on.
    for (const threadId of [parentThreadId, middle]) {
      const { subagents, turnItems } = yield* orchestrator.getThreadProjection(threadId);
      for (const task of subagents)
        yield* apply({
          type: "subagent.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...task,
            ...ended,
            result: "done",
            completionDelivery: { state: "acknowledged", observedByRunId: null },
          },
        });
      if (threadId === middle)
        for (const item of turnItems.filter((row) => row.type === "subagent"))
          yield* apply({
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: { ...item, ...ended },
          });
    }
    yield* send(followedUp, "follow-up work", "start_immediately");

    yield* threads.stopDelegatedTasks({
      threadId: parentThreadId,
      commandId: CommandId.make("stop-finished-children"),
    });
    for (const threadId of [idle, middle]) {
      const state = yield* childStopState(threadId);
      assert.deepInclude(state, { interruptRequests: 0, runs: ["completed"] });
      assert.isFalse(state.stopRequested);
    }
    assert.deepEqual((yield* threadState(grandchild)).runs, ["interrupted"]);
    assert.deepEqual((yield* threadState(followedUp)).runs, ["completed", "interrupted"]);
  }).pipe(Effect.provide(layerTest)),
);

// The sidebar's list, a single thread's row and a client's own copy must agree.
it.effect.each([true, false])(
  "every view of a finished watch tells whether Stop ended it (%s)",
  (stopped) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:finished-watch");
      yield* createWatchingThread(threadId, 7);
      yield* send(threadId, "watch", "start_immediately");
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make("event:finished-watch"),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...run, status: "completed", startedAt: now, completedAt: now },
      });
      assert.isFalse((yield* projections.getThreadShell(threadId))?.latestRunStopRequested);
      yield* orchestrator.dispatch(
        stopped
          ? { type: "thread.stop", commandId: CommandId.make("stop-watch"), threadId }
          : {
              type: "thread.pull-request.watch",
              commandId: CommandId.make("finish-watch"),
              threadId,
              ...pullRequest(7),
              watching: false,
            },
      );
      for (const view of [
        yield* projections.getThreadShell(threadId),
        (yield* projections.getShellSnapshot()).threads.find((row) => row.id === threadId),
        ProjectionStore.threadShellFromProjection(
          yield* orchestrator.getThreadProjection(threadId),
        ),
      ]) {
        assert.equal(view?.status, "completed");
        assert.isEmpty(view?.pendingBackgroundTasks ?? []);
        assert.equal(view?.latestRunStopRequested, stopped);
      }
      yield* send(threadId, "next", "start_immediately");
      assert.isFalse((yield* projections.getThreadShell(threadId))?.latestRunStopRequested);
    }).pipe(Effect.provide(layerTest)),
);

// The public command once carried a flag that kept the children running.
it.effect.each([
  ["thread.stop", "active"],
  ["thread.stop", "idle"],
  ["thread.stop", "on a later run"],
  ["run.interrupt", "on a later run"],
] as const)(
  "%s on a parent that is %s ends its tasks at every level, in one walk",
  ([type, parentState]) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const sql = yield* SqlClient.SqlClient;
      const parentThreadId = ThreadId.make("thread:public-stop");
      yield* createWatchingThread(parentThreadId, 12);
      yield* send(parentThreadId, "parent work", "start_immediately");
      const childThreadId = yield* delegate(parentThreadId, "child work");
      const grandchildThreadId = yield* delegate(childThreadId, "grandchild work");
      yield* send(childThreadId, "held follow-up", "queue_after_active");
      if (parentState !== "active") {
        const run = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
        const now = yield* DateTime.now;
        yield* projections.apply({
          id: EventId.make("event:public-stop:parent-completed"),
          type: "run.updated",
          threadId: parentThreadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "completed", completedAt: now },
        });
      }
      if (parentState === "on a later run")
        yield* send(parentThreadId, "more parent work", "start_immediately");
      const command = {
        commandId: CommandId.make("public-stop"),
        threadId: parentThreadId,
      };
      const ignored = { ...command, type: "thread.stop" as const, stopDelegatedTasks: false };
      assert.notProperty(yield* decodeDispatchCommand(ignored), "stopDelegatedTasks");
      yield* orchestrator.dispatch(
        type === "thread.stop"
          ? ignored
          : {
              ...command,
              type,
              runId: (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!.id,
              holdQueue: true,
            },
      );
      const walks = sql<{ readonly command_id: string }>`
        SELECT command_id FROM orchestration_v2_effect_outbox
        WHERE effect_type = 'delegated-tasks.stop'
      `.pipe(Effect.map((rows) => rows.map((row) => row.command_id)));
      assert.deepEqual(yield* walks, [command.commandId]);

      // A second walk of the same Stop, as after a restart, changes nothing more.
      for (let walk = 1; walk <= 2; walk += 1) {
        yield* threads.stopDelegatedTasks({
          threadId: parentThreadId,
          commandId: command.commandId,
        });
        assert.deepEqual(yield* threadState(parentThreadId), {
          runs: {
            active: ["interrupted"],
            idle: ["completed"],
            "on a later run": ["completed", "interrupted"],
          }[parentState],
          watched: [],
        });
        assert.deepEqual(yield* threadState(childThreadId), {
          runs: ["interrupted", "queued:held"],
          watched: [],
        });
        assert.deepEqual((yield* threadState(grandchildThreadId)).runs, ["interrupted"]);
      }
      assert.equal(
        (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]?.completionDelivery
          ?.state,
        "disposed",
      );
      // The walk stops each level itself, so the child stops it sends queue no walk of their own.
      assert.deepEqual(yield* walks, [command.commandId]);
    }).pipe(Effect.provide(layerTest)),
);

// The child's run ends by projection alone, and the new work runs under the parent's lock as a
// parent-locked caller's would, so no settlement reaction records the task before that work.
const afterChildRunEnds = <A, E, R>(
  name: string,
  ending: "completed" | "interrupted",
  question: boolean,
  work: (child: {
    readonly childThreadId: ThreadId;
    readonly childRunId: RunId;
    readonly originalTask: Effect.Effect<OrchestrationV2Subagent, Orchestrator.OrchestratorV2Error>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const parentThreadId = ThreadId.make(`thread:takeover-parent:${name}`);
    yield* createWatchingThread(parentThreadId, 21);
    yield* send(parentThreadId, "first", "start_immediately");
    const childThreadId = yield* delegate(parentThreadId, `takeover task ${name}`);
    const childRun = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
    const originalTask = Effect.map(
      orchestrator.getThreadProjection(parentThreadId),
      (projection) => projection.subagents.find((task) => task.childThreadId === childThreadId)!,
    );
    return yield* executor.withLock(
      parentThreadId,
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        if (question)
          yield* projections.apply({
            id: EventId.make(`event:takeover:${name}:request`),
            type: "runtime-request.updated",
            threadId: childThreadId,
            runId: childRun.id,
            occurredAt: now,
            payload: {
              id: RuntimeRequestId.make(`request:takeover:${name}`),
              nodeId: childRun.rootNodeId!,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
              createdAt: now,
              resolvedAt: null,
            },
          });
        yield* projections.apply({
          id: EventId.make(`event:takeover:${name}:${ending}`),
          type: "run.updated",
          threadId: childThreadId,
          runId: childRun.id,
          occurredAt: now,
          payload: { ...childRun, status: ending, startedAt: now, completedAt: now },
        });
        assert.equal((yield* originalTask).result, null);
        return yield* work({ childThreadId, childRunId: childRun.id, originalTask }).pipe(
          Effect.provideService(SubagentParentLockHeld, parentThreadId),
        );
      }),
    );
  });

it.effect.each(["message"] as const)(
  "a %s to a finished delegated child records its task before the new run",
  (entry) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const name = entry.replace(" ", "-");
      const messageId = MessageId.make(`message:takeover:${name}`);
      yield* afterChildRunEnds(
        name,
        "completed",
        false,
        ({ childThreadId, childRunId, originalTask }) =>
          Effect.gen(function* () {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`takeover:${name}`),
              threadId: childThreadId,
              messageId,
              text: "carry on",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            const task = yield* originalTask;
            assert.equal(task.status, "completed");
            assert.notEqual(task.result, null);
            // The finished task keeps its result; the new run owns a follow-up task.
            const newRun = (yield* orchestrator.getThreadProjection(childThreadId)).runs.find(
              (run) => run.userMessageId === messageId,
            )!;
            assert.notEqual(newRun.id, childRunId);
            assert.isDefined(newRun.delegatedTaskId);
            assert.notEqual(newRun.delegatedTaskId, task.id);
          }),
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a send to an interrupted delegated child dismisses the task's open question", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* afterChildRunEnds("question", "interrupted", true, ({ childThreadId, originalTask }) =>
      Effect.gen(function* () {
        yield* send(childThreadId, "carry on", "start_immediately");
        assert.equal((yield* originalTask).status, "interrupted");
        // Answered later, the question would otherwise steer the new run.
        const [request] = (yield* orchestrator.getThreadProjection(childThreadId)).runtimeRequests;
        assert.equal(request?.status, "resolved");
        assert.equal(request?.decision, "cancel");
      }),
    );
  }).pipe(Effect.provide(layerTest)),
);

// Marks the fork under test, so locks that background reactions take are not counted.
const ForkUnderTest = Context.Reference<boolean>("test/ThreadStop/ForkUnderTest", {
  defaultValue: () => false,
});

// A child's run-end steer replay holds its parent's lock while it waits for the child's, so a
// fork locking the child first and then waiting for the parent would deadlock with it.
it.effect.each(["delegated child", "parent", "new thread"] as const)(
  "a fork onto its source's %s takes an ancestor's lock before a descendant's",
  (destination) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const name = destination.replace(" ", "-");
      const parentThreadId = ThreadId.make(`thread:fork-lock-order:${name}`);
      yield* createWatchingThread(parentThreadId, 22);
      yield* send(parentThreadId, "first", "start_immediately");
      const childThreadId = yield* delegate(parentThreadId, `fork lock order ${name}`);
      const [sourceThreadId, targetThreadId] =
        destination === "delegated child"
          ? [parentThreadId, childThreadId]
          : destination === "parent"
            ? [childThreadId, parentThreadId]
            : // Sorts before its source, so a lexical order would lock it first.
              [parentThreadId, ThreadId.make("thread:0-fork-lock-order")];
      const withLock = executor.withLock;
      const locked: Array<ThreadId> = [];
      const observeLock: ThreadCommandExecutor.ThreadCommandExecutor["Service"]["withLock"] = (
        key,
        effect,
      ) =>
        Effect.flatMap(Effect.service(ForkUnderTest), (marked) => {
          if (marked) locked.push(key);
          return withLock(key, effect);
        });
      const lockSpy = vi.spyOn(executor, "withLock").mockImplementation(observeLock);
      const fork = yield* orchestrator
        .dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`fork-lock-order:${name}`),
          sourceThreadId,
          targetThreadId,
          sourcePoint: { type: "latest_stable" },
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(
          Effect.provideService(ForkUnderTest, true),
          Effect.exit,
          Effect.ensuring(Effect.sync(() => lockSpy.mockRestore())),
        );
      if (destination === "new thread") {
        // Its existence check releases the destination before the source and then it lock.
        assert.deepEqual(locked, [targetThreadId, sourceThreadId, targetThreadId]);
        return;
      }
      // An existing destination is refused under its own lock alone.
      assert.isTrue(Exit.isFailure(fork));
      assert.include(String(Exit.isFailure(fork) ? fork.cause : ""), "destination already exists");
      assert.deepEqual(locked, [targetThreadId]);
    }).pipe(Effect.provide(layerTest)),
);

// Forks in both directions between two missing threads would each hold one lock and wait for the
// other's if they took both, so a missing source is refused under the destination's lock alone.
it.effect("forks in both directions between missing threads each take one lock and fail", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const [first, second] = [
      ThreadId.make("thread:fork-missing:a"),
      ThreadId.make("thread:fork-missing:b"),
    ];
    const withLock = executor.withLock;
    const locked: Array<ThreadId> = [];
    const observeLock: ThreadCommandExecutor.ThreadCommandExecutor["Service"]["withLock"] = (
      key,
      effect,
    ) =>
      Effect.flatMap(Effect.service(ForkUnderTest), (marked) => {
        if (marked) locked.push(key);
        return withLock(key, effect);
      });
    const lockSpy = vi.spyOn(executor, "withLock").mockImplementation(observeLock);
    const fork = (sourceThreadId: ThreadId, targetThreadId: ThreadId) =>
      orchestrator
        .dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`fork-missing:${sourceThreadId}`),
          sourceThreadId,
          targetThreadId,
          sourcePoint: { type: "latest_stable" },
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(Effect.provideService(ForkUnderTest, true), Effect.exit);
    const results = yield* Effect.all([fork(first, second), fork(second, first)], {
      concurrency: "unbounded",
    }).pipe(Effect.ensuring(Effect.sync(() => lockSpy.mockRestore())));
    assert.isTrue(results.every(Exit.isFailure));
    assert.sameMembers(locked, [first, second]);
  }).pipe(Effect.provide(layerTest)),
);
