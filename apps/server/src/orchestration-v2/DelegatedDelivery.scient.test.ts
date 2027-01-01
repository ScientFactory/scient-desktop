import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import { makeScriptedProviderAdapter } from "../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const modes = { runtimeMode: "full-access", interactionMode: "default" } as const;
const fromUser = { createdBy: "user", creationSource: "web" } as const;
const fromAgent = { createdBy: "agent", creationSource: "mcp" } as const;
// No effect worker runs, so nothing here reaches the provider.
const layerTest = ProviderReplayHarness.layerWithRegistry(
  { name: "delegated-delivery" },
  ProviderAdapterRegistry.layerSingle(
    makeScriptedProviderAdapter({
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      model: modelSelection.model,
      cwd: "/unused",
      capabilities: CodexProviderCapabilities,
      turns: [],
    }),
  ),
  { runEffectWorker: false },
);

const read = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.getThreadProjection(threadId));

const write = (events: ReadonlyArray<Pick<OrchestrationV2DomainEvent, "type" | "payload">>) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const sequence = yield* sink.latestSequence();
    const occurredAt = yield* DateTime.now;
    yield* sink.write({
      events: events.map(
        (event, index) =>
          ({
            ...event,
            id: EventId.make(`fixture:${sequence}:${index}`),
            threadId: "threadId" in event.payload ? event.payload.threadId : undefined,
            occurredAt,
          }) as OrchestrationV2DomainEvent,
      ),
    });
  });

/** A parent whose one delegated task is running on its own thread. */
const delegated = (name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId: ProjectId.make("project:delegated-delivery"),
      title: name,
      modelSelection,
      branch: null,
      worktreePath: null,
      ...modes,
      ...fromUser,
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${name}`),
      threadId,
      messageId: MessageId.make(`message:${name}`),
      text: "Delegate this",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      ...fromUser,
    });
    const started = (yield* read(threadId)).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${name}`),
      parentThreadId: threadId,
      parentRunId: started.id,
      parentNodeId: started.rootNodeId!,
      task: name,
      modelSelection,
      completionWake: "always",
      ...modes,
      ...fromAgent,
    });
    const parent = yield* read(threadId);
    const task = parent.subagents[0]!;
    const child = yield* read(task.childThreadId!);
    return { threadId, run: parent.runs[0]!, task, child, childRun: child.runs[0]! };
  });

/** The task's result waits for its parent, on a wake message that may already be on its way. */
const finishedTask = (
  name: string,
  parentStatus: OrchestrationV2Run["status"],
  delivery: "claimed" | "pending",
) =>
  Effect.gen(function* () {
    const { threadId, run, task } = yield* delegated(name);
    const now = yield* DateTime.now;
    const messageId = MessageId.make(`wake:${name}`);
    const parent: OrchestrationV2Run = {
      ...run,
      status: parentStatus,
      startedAt: now,
      completedAt: ["running", "waiting"].includes(parentStatus) ? null : now,
      delegatedCompletion: {
        disposition: "open",
        nextGeneration: 2,
        delivery: delivery === "claimed" ? { generation: 1, messageId, taskIds: [task.id] } : null,
      },
    };
    const finished: OrchestrationV2Subagent = {
      ...task,
      status: "completed",
      result: "done",
      completedAt: now,
      completionWake: delivery === "claimed" ? "always" : "settled_only",
      completionDelivery: { state: delivery, observedByRunId: null },
    };
    yield* write([
      { type: "run.updated", payload: parent },
      { type: "subagent.updated", payload: finished },
      {
        type: "message.updated",
        payload: {
          id: messageId,
          threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          role: "user",
          text: "Background task finished",
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "server",
          createdAt: now,
          updatedAt: now,
          delegatedCompletion: { parentRunId: run.id, generation: 1, taskIds: [task.id] },
        },
      },
    ]);
    return { threadId, parent, task: finished, messageId, now };
  });

/** The provider turn ends, or its checkpoint lands. */
const landRun = (
  commit: EventSink.EventSinkV2["Service"]["commitCommand"],
  run: OrchestrationV2Run,
) =>
  Effect.flatMap(DateTime.now, (occurredAt) =>
    commit({
      commandId: CommandId.make("land-run"),
      threadId: run.threadId,
      commandType: run.checkpointId === null ? "provider.event" : "checkpoint.capture",
      acceptedAt: occurredAt,
      effects: [],
      events: [
        {
          id: EventId.make("event:land-run"),
          type: "run.updated",
          threadId: run.threadId,
          runId: run.id,
          occurredAt,
          payload: run,
        },
      ],
    }),
  );

const writtenRun = (events: ReadonlyArray<OrchestrationV2DomainEvent>, runId: RunId) =>
  events
    .flatMap((event) =>
      event.type === "run.updated" && event.payload.id === runId ? [event.payload] : [],
    )
    .at(-1);

// regression: a delivery written from a stale read put a finished parent back to running.
it.effect.each([
  { command: "acknowledge", before: "running", after: "failed", captured: false },
  { command: "acknowledge", before: "waiting", after: "completed", captured: true },
  { command: "accept", before: "waiting", after: "completed", captured: true },
  { command: "wake-policy", before: "running", after: "completed", captured: true },
] as const)(
  "a parent that $after between $command's read and its commit stays that way",
  ({ command, before, after, captured }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const { threadId, parent, task, messageId, now } = yield* finishedTask(
        "race",
        before,
        command === "wake-policy" ? "pending" : "claimed",
      );
      const target = { commandId: CommandId.make("command"), parentThreadId: threadId };
      const request = {
        acknowledge: {
          ...target,
          type: "delegated_task.completion-delivery.acknowledge",
          taskId: task.id,
          observedByRunId: parent.id,
        },
        accept: {
          commandId: target.commandId,
          type: "notification.delivery.accept",
          threadId,
          messageId,
        },
        "wake-policy": {
          ...target,
          type: "delegated_task.wake-policy",
          taskId: task.id,
          completionWake: "always",
        },
      } as const;
      const { delegatedCompletion: _cohort, ...ended } = parent;
      const settled = {
        ...ended,
        status: after,
        completedAt: now,
        checkpointId: captured ? CheckpointId.make("checkpoint:race") : null,
      };
      const commit = sink.commitCommand;
      let planned: OrchestrationV2Run | undefined;
      const spy = vi.spyOn(sink, "commitCommand").mockImplementation((input) =>
        Effect.suspend(() => {
          if (input.commandType !== request[command].type) return commit(input);
          planned = writtenRun(input.events, parent.id);
          return landRun(commit, settled).pipe(Effect.andThen(commit(input)));
        }),
      );
      yield* orchestrator
        .dispatch(request[command])
        .pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())));
      assert.isDefined(planned, "the command wrote no parent run");
      const final = yield* read(threadId);
      assert.equal(
        final.subagents[0]?.completionDelivery?.state,
        { acknowledge: "acknowledged", accept: "delivered", "wake-policy": "claimed" }[command],
      );
      assert.deepEqual(final.runs[0], {
        ...settled,
        delegatedCompletion: planned?.delegatedCompletion,
      });
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a checkpoint that lands while a child's result is recorded is kept", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const { threadId, run, task, childRun } = yield* delegated("capture-race");
    const now = yield* DateTime.now;
    const waiting: OrchestrationV2Run = { ...run, status: "waiting", startedAt: now };
    yield* write([{ type: "run.updated", payload: waiting }]);
    const captured: OrchestrationV2Run = {
      ...waiting,
      status: "completed",
      completedAt: now,
      checkpointId: CheckpointId.make("checkpoint:capture-race"),
    };
    const record = sink.writeWithEffects;
    let reserved = false;
    const spy = vi.spyOn(sink, "writeWithEffects").mockImplementation((input) =>
      Effect.suspend(() => {
        if (reserved || !writtenRun(input.events, run.id)?.delegatedCompletion?.delivery)
          return record(input);
        reserved = true;
        return landRun(sink.commitCommand, captured).pipe(Effect.andThen(record(input)));
      }),
    );
    yield* write([
      { type: "run.updated", payload: { ...childRun, status: "completed", completedAt: now } },
    ]);
    yield* orchestrator.recoverDelegatedTasks.pipe(
      Effect.ensuring(Effect.sync(() => spy.mockRestore())),
    );
    assert.isTrue(reserved, "no completion was reserved");
    const final = (yield* read(threadId)).runs.find((candidate) => candidate.id === run.id)!;
    assert.deepInclude(final, {
      status: "completed",
      completedAt: now,
      checkpointId: captured.checkpointId,
    });
    assert.deepEqual(final.delegatedCompletion?.delivery?.taskIds, [task.id]);
  }).pipe(Effect.provide(layerTest)),
);

// regression: #51965 a wake the ended turn never read was recorded as delivered.
it.effect("a wake accepted only after its turn ended unread stays undelivered", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId, parent, messageId, now } = yield* finishedTask(
      "late-accept",
      "interrupted",
      "claimed",
    );
    yield* write([
      {
        type: "turn-item.updated",
        payload: {
          id: IdAllocator.derive.userTurnItem({ messageId }),
          threadId,
          runId: parent.id,
          nodeId: parent.rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 50,
          status: "cancelled",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "notification",
          source: { kind: "delegated_task", taskIds: [] },
          outcome: "completed",
          summary: "Background task finished",
        },
      },
    ]);
    yield* orchestrator.dispatch({
      type: "notification.delivery.accept",
      commandId: CommandId.make("late-accept"),
      threadId,
      messageId,
    });
    const after = yield* read(threadId);
    assert.equal(after.subagents[0]?.completionDelivery?.state, "claimed");
    assert.equal(after.runs[0]?.delegatedCompletion?.delivery?.messageId, messageId);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("follow-ups whose own tasks' wakes merge into one run both get its answer", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId, child, childRun } = yield* delegated("merged");
    const now = yield* DateTime.now;
    const childThreadId = child.thread.id;
    const ended = (run: OrchestrationV2Run) =>
      ({
        type: "run.updated",
        payload: { ...run, status: "completed", startedAt: now, completedAt: now },
      }) as const;
    yield* write([ended(childRun)]);
    yield* orchestrator.recoverDelegatedTasks;
    const followUp = (name: string) =>
      Effect.gen(function* () {
        const messageId = MessageId.make(`message:${name}`);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`send:${name}`),
          threadId: childThreadId,
          senderThreadId: threadId,
          messageId,
          text: "Delegate the check again.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          ...fromAgent,
        });
        return (yield* read(childThreadId)).runs.find((run) => run.userMessageId === messageId)!;
      });
    const runs = [yield* followUp("one"), yield* followUp("two")] as const;
    assert.notEqual(runs[0].delegatedTaskId, runs[1].delegatedTaskId);

    const { delegatedTaskId: _owner, ...untagged } = runs[1];
    const wakeRunId = RunId.make("run:merged-wake");
    const message = (id: string, role: "user" | "assistant", text: string) => ({
      id: MessageId.make(id),
      threadId: childThreadId,
      runId: wakeRunId,
      nodeId: null,
      role,
      text,
      attachments: [],
      streaming: false,
      createdBy: "agent" as const,
      creationSource: "server" as const,
      createdAt: now,
      updatedAt: now,
    });
    yield* write([
      ...runs.map(ended),
      // The second wake joined the run the first one started.
      ended({
        ...untagged,
        id: wakeRunId,
        ordinal: runs[1].ordinal + 1,
        userMessageId: MessageId.make("wake-two"),
      }),
      ...(["two", "one"] as const).map((name, index) => ({
        type: "message.updated" as const,
        payload: {
          ...message(`wake-${name}`, "user", "Delegated task finished"),
          delegatedCompletion: { parentRunId: runs[1 - index]!.id, generation: 1, taskIds: [] },
        },
      })),
      { type: "message.updated", payload: message("final", "assistant", "FINAL") },
    ]);
    yield* orchestrator.recoverDelegatedTasks;
    const { subagents } = yield* read(threadId);
    assert.deepEqual(
      runs.map((run) => {
        const task = subagents.find((candidate) => candidate.id === run.delegatedTaskId);
        return [task?.status, task?.result];
      }),
      [
        ["completed", "FINAL"],
        ["completed", "FINAL"],
      ],
    );
  }).pipe(Effect.provide(layerTest)),
);

// An idle parent shows as working while a finished task's wake is about to start, and only then.
it.effect.each([
  { state: "reserved", holds: true },
  { state: "not reserved", holds: false },
  { state: "reserved by a run that was rolled back", holds: false },
])("a finished task whose wake is $state holds its idle parent: $holds", ({ state, holds }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const rolledBack = state.endsWith("rolled back");
    const { threadId, parent, task } = yield* finishedTask(
      "idle",
      rolledBack ? "rolled_back" : "completed",
      "pending",
    );
    const item = (yield* read(threadId)).turnItems.find((row) => row.type === "subagent")!;
    const cohort = parent.delegatedCompletion!;
    yield* write([
      { type: "turn-item.updated", payload: { ...item, status: "completed" } },
      {
        type: "subagent.updated",
        payload: { ...task, childThreadId: null, completionWake: "always" },
      },
      {
        type: "run.updated",
        payload: {
          ...parent,
          delegatedCompletion: {
            ...cohort,
            delivery:
              state === "not reserved"
                ? null
                : {
                    generation: 1,
                    messageId: MessageId.make("wake:earlier"),
                    taskIds: [NodeId.make("node:earlier")],
                  },
          },
        },
      },
      ...(rolledBack
        ? [
            {
              type: "run.updated" as const,
              payload: {
                ...parent,
                id: RunId.make("run:later"),
                ordinal: 2,
                status: "completed" as const,
                delegatedCompletion: undefined,
              },
            },
          ]
        : []),
    ]);
    const shell = yield* orchestrator.getThreadShell(threadId);
    assert.equal(shell?.status, "completed");
    assert.deepEqual(
      shell?.pendingBackgroundTasks?.map((pending) => pending.kind) ?? [],
      holds ? ["subagent"] : [],
    );
  }).pipe(Effect.provide(layerTest)),
);
