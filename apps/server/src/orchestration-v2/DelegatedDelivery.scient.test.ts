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
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { type EventRow, eventsFor } from "../../testkit/EventRows.ts";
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
const layerDatabase = SqlitePersistence.layerMemory;
const makeLayer = (options: { readonly runContinuationWorker?: false }) =>
  ProviderReplayHarness.layerWithRegistry(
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
    { ...options, runEffectWorker: false, databaseLayer: layerDatabase },
  ).pipe(Layer.provideMerge(layerDatabase));
// No effect worker runs, so nothing here reaches the provider.
const layerTest = makeLayer({});
/** Wakes stay offered, so a test sends their messages itself. */
const layerOffers = makeLayer({ runContinuationWorker: false });

const read = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.getThreadProjection(threadId));

const write = (rows: ReadonlyArray<EventRow>) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    yield* sink.write({
      events: eventsFor(rows, yield* DateTime.now),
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

/** A restart ended this run; an answer may still be owed on the run that continues it. */
const cutByRestart = (
  run: OrchestrationV2Run,
  { continues }: { readonly continues: boolean },
  rows: ReadonlyArray<EventRow> = [],
) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const commandId = CommandId.make(`command:runtime-reconcile:${run.id}`);
    yield* sink.writeWithEffects({
      commandId,
      events: eventsFor([...rows, { type: "run.updated", payload: run }], yield* DateTime.now),
      effects: continues
        ? [
            {
              id: `effect:restart-continuation:${run.id}`,
              commandId,
              threadId: run.threadId,
              request: { type: "provider-runtime.continue", sourceRunId: run.id },
            },
          ]
        : [],
    });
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

/** What the continuation worker sends for an offered wake. */
const sendsWake = (
  threadId: ThreadId,
  parentRunId: RunId,
  delivery: {
    readonly generation: number;
    readonly messageId: MessageId;
    readonly taskIds: ReadonlyArray<NodeId>;
  },
) =>
  Orchestrator.OrchestratorV2.use((orchestrator) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`wake:${delivery.messageId}`),
      threadId,
      messageId: delivery.messageId,
      text: "Delegated tasks completed.",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
      delegatedCompletion: {
        parentRunId,
        generation: delivery.generation,
        taskIds: delivery.taskIds,
      },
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
    const store = sink.writeWithEffects;
    let reserved = false;
    const parentWrites: Array<OrchestrationV2Run> = [];
    const spy = vi.spyOn(sink, "writeWithEffects").mockImplementation((input) =>
      Effect.suspend(() => {
        const record = store(input).pipe(
          Effect.tap((stored) =>
            Effect.sync(() => {
              const written = writtenRun(
                stored.map(({ event }) => event),
                run.id,
              );
              if (written !== undefined) parentWrites.push(written);
            }),
          ),
        );
        if (reserved || !writtenRun(input.events, run.id)?.delegatedCompletion?.delivery)
          return record;
        reserved = true;
        return landRun(sink.commitCommand, captured).pipe(Effect.andThen(record));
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
    assert.deepEqual(parentWrites, [final]);
    assert.deepInclude(final, {
      status: "completed",
      completedAt: now,
      checkpointId: captured.checkpointId,
    });
    const delivery = final.delegatedCompletion!.delivery!;
    assert.deepEqual(delivery.taskIds, [task.id]);

    const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const offer = (yield* requests.take).request.delegatedCompletion;
    assert.deepEqual([offer?.parentRunId, offer?.messageId], [run.id, delivery.messageId]);
    yield* sendsWake(threadId, run.id, delivery);
    const wake = (yield* read(threadId)).runs.find(
      (candidate) => candidate.userMessageId === delivery.messageId,
    );
    assert.equal(wake?.status, "starting");
  }).pipe(Effect.provide(layerOffers)),
);

// Long threads made every delivery slow: each step reads only the rows it names.
it.effect("accepting and recovering a delivery read none of the thread's other rows", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const { threadId, parent, task, messageId, now } = yield* finishedTask(
      "bounded",
      "running",
      "claimed",
    );
    yield* write(
      ["first", "second"].map((id) => ({
        type: "message.updated" as const,
        payload: {
          id: MessageId.make(`history:${id}`),
          threadId,
          runId: null,
          nodeId: null,
          role: "user" as const,
          text: "Unrelated historical input",
          attachments: [],
          streaming: false,
          ...fromUser,
          createdAt: now,
          updatedAt: now,
        },
      })),
    );
    // Reading one of these rows fails to decode.
    yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = '{"obsolete":true}'
      WHERE message_id LIKE 'history:%'`;
    const records = orchestrator.getThreadRecords(threadId, ["runs", "subagents"], {
      runIds: [parent.id],
    });

    const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const cohort = parent.delegatedCompletion!;
    const unsent = { ...cohort.delivery!, messageId: MessageId.make("wake:unsent") };
    const reserves = (delivery: typeof unsent) =>
      write([
        {
          type: "run.updated",
          payload: { ...parent, delegatedCompletion: { ...cohort, delivery } },
        },
      ]);
    yield* reserves(unsent);
    yield* orchestrator.recoverDelegatedTasks;
    const offer = (yield* requests.take).request.delegatedCompletion;
    assert.deepEqual([offer?.parentRunId, offer?.messageId], [parent.id, unsent.messageId]);
    assert.equal((yield* records).subagents[0]?.completionDelivery?.state, "claimed");
    yield* reserves({ ...unsent, messageId });

    const { delegatedCompletion: _cohort, ...unrelated } = parent;
    const unrelatedId = RunId.make("run:bounded-unrelated");
    yield* write([
      {
        type: "run.created",
        payload: {
          ...unrelated,
          id: unrelatedId,
          ordinal: 2,
          userMessageId: MessageId.make("message:bounded-unrelated"),
          status: "completed",
          completedAt: now,
        },
      },
    ]);
    yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{"obsolete":true}'
      WHERE run_id = ${unrelatedId}`;
    for (const table of ["nodes", "turn_items", "run_attempts"]) {
      yield* sql`UPDATE ${sql(`orchestration_v2_projection_${table}`)}
        SET payload_json = '{"obsolete":true}' WHERE thread_id = ${threadId}`;
    }
    const accepted = yield* Effect.exit(
      orchestrator.dispatch({
        type: "notification.delivery.accept",
        commandId: CommandId.make("accept"),
        threadId,
        messageId,
      }),
    );
    assert.isTrue(Exit.isSuccess(accepted), "the acceptance read a row it does not name");
    const { runs, subagents } = yield* records;
    assert.deepEqual(
      subagents.map((row) => [row.id, row.completionDelivery?.state]),
      [[task.id, "delivered"]],
    );
    assert.isNull(runs[0]?.delegatedCompletion?.delivery);
  }).pipe(Effect.provide(layerOffers)),
);

it.effect("a wake names a result past its size limit, and how to read it", () =>
  Effect.gen(function* () {
    const { threadId, parent, task } = yield* finishedTask("inline", "completed", "claimed");
    const [failed, cancelled] = [
      { ...task, status: "failed", result: "a".repeat(10_000) },
      {
        ...task,
        id: NodeId.make("node:inline-second"),
        childThreadId: ThreadId.make("thread:inline-second"),
        title: "Inspect regression",
        status: "cancelled",
        result: "b".repeat(10_000),
      },
    ] satisfies ReadonlyArray<OrchestrationV2Subagent>;
    const messageId = MessageId.make("wake:inline-both");
    const taskIds = [failed!.id, cancelled!.id];
    const delivery = { generation: 1, messageId, taskIds };
    yield* write([
      ...[failed!, cancelled!].map((payload) => ({ type: "subagent.updated" as const, payload })),
      {
        type: "run.updated",
        payload: {
          ...parent,
          delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery },
        },
      },
    ]);
    yield* sendsWake(threadId, parent.id, delivery);
    const { messages, subagents } = yield* read(threadId);
    const message = messages.find((row) => row.id === messageId)!;
    assert.include(message.text, `[failed]`);
    assert.include(message.text, failed!.result!);
    assert.notInclude(message.text, cancelled!.result!);
    assert.include(
      message.text,
      'Delegated task "Inspect regression" [cancelled] in child thread thread:inline-second (…cond)',
    );
    assert.include(message.text, `Use task_status with taskId ${cancelled!.id}`);
    assert.deepEqual(message.delegatedCompletion?.taskIds, taskIds);
    assert.equal(subagents.find((row) => row.id === cancelled!.id)?.result, cancelled!.result);
  }).pipe(Effect.provide(layerOffers)),
);

it.effect("reading a queued wake's results rewrites the wake, then cancels it", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId, parent, task, messageId } = yield* finishedTask(
      "queued-wake",
      "running",
      "claimed",
    );
    const sibling: OrchestrationV2Subagent = {
      ...task,
      id: NodeId.make("node:queued-wake-sibling"),
      childThreadId: null,
      title: null,
      result: "child finished",
    };
    const delivery = {
      generation: 1,
      messageId: MessageId.make(`${messageId}:both`),
      taskIds: [task.id, sibling.id],
    };
    yield* write([
      { type: "subagent.updated", payload: sibling },
      {
        type: "run.updated",
        payload: {
          ...parent,
          delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery },
        },
      },
    ]);
    yield* sendsWake(threadId, parent.id, delivery);
    const acknowledges = (taskId: NodeId) =>
      orchestrator.dispatch({
        type: "delegated_task.completion-delivery.acknowledge",
        commandId: CommandId.make(`acknowledge:${taskId}`),
        parentThreadId: threadId,
        taskId,
        observedByRunId: parent.id,
      });

    yield* acknowledges(task.id);
    const rewritten = yield* read(threadId);
    const wake = rewritten.runs.find((run) => run.userMessageId === delivery.messageId)!;
    const message = rewritten.messages.find((row) => row.id === delivery.messageId);
    assert.equal(wake.status, "queued");
    assert.deepEqual(message?.delegatedCompletion?.taskIds, [sibling.id]);
    assert.equal(message?.text, "Delegated task [completed] (…ling):\nchild finished");

    yield* acknowledges(sibling.id);
    const cancelled = yield* read(threadId);
    assert.deepEqual(
      [
        cancelled.runs.find((run) => run.id === wake.id)?.status,
        cancelled.nodes.find((node) => node.id === wake.rootNodeId)?.status,
        cancelled.runs[0]?.delegatedCompletion?.delivery,
      ],
      ["cancelled", "cancelled", null],
    );
  }).pipe(Effect.provide(layerOffers)),
);

// A wait on a child a restart cut must not end before the run that continues it.
it.effect.each([
  { cut: "before its turn ended", status: "cancelled", continues: true },
  { cut: "after its turn ended", status: "completed", continues: true },
  { cut: "and will not continue", status: "cancelled", continues: false },
  { cut: "twice", status: "cancelled", continues: true },
] as const)(
  "a child a restart cut $cut is unfinished only while it continues: $continues",
  ({ cut, status, continues }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, childRun } = yield* delegated("restarted");
      const now = yield* DateTime.now;
      const first = { ...childRun, status, startedAt: now, completedAt: now };
      const again = {
        ...first,
        id: RunId.make("run:continued"),
        ordinal: childRun.ordinal + 1,
        userMessageId: MessageId.make("message:continued"),
      };
      if (cut === "twice") {
        yield* cutByRestart(first, { continues: false });
        yield* cutByRestart(
          { ...again, startedAt: null, restartContinuationOfRunId: first.id },
          { continues: true },
        );
      } else yield* cutByRestart(first, { continues });
      const pending = orchestrator.delegatedTaskResultPending(childRun.threadId);
      const recorded = Effect.map(read(threadId), ({ contextTransfers, subagents }) => [
        subagents[0]?.status,
        subagents[0]?.result ?? null,
        contextTransfers.filter((transfer) => transfer.type === "subagent_result").length,
      ]);

      yield* orchestrator.recoverDelegatedTasks;
      // The notice for the run its continuation already replaced arrives again.
      if (cut === "twice")
        yield* orchestrator.recoverDelegatedTask(childRun.threadId, { sourceRunId: first.id });
      assert.equal(yield* pending, continues);
      if (!continues) {
        const { subagents } = yield* read(threadId);
        assert.equal(subagents[0]?.status, "cancelled");
        assert.equal(subagents[0]?.completionDelivery?.state, "claimed");
        // Someone resumed it all the same, so a wait on it holds again.
        yield* write([
          { type: "run.created", payload: { ...again, status: "running", completedAt: null } },
        ]);
        assert.isTrue(yield* pending);
        return;
      }
      assert.deepEqual(yield* recorded, ["running", null, 0]);

      const answer =
        cut === "twice" ? { ...again, id: RunId.make("run:third"), ordinal: 3 } : again;
      yield* write([
        {
          type: "message.updated",
          payload: {
            id: MessageId.make("message:answer"),
            threadId: childRun.threadId,
            runId: answer.id,
            nodeId: null,
            role: "assistant",
            text: "Finished after the restart.",
            attachments: [],
            streaming: false,
            createdBy: "agent",
            creationSource: "server",
            createdAt: now,
            updatedAt: now,
          },
        },
        { type: "run.created", payload: { ...answer, status: "completed" } },
      ]);
      yield* orchestrator.recoverDelegatedTasks;
      assert.deepEqual(yield* recorded, ["completed", "Finished after the restart.", 1]);
      assert.isFalse(yield* pending);
    }).pipe(Effect.provide(layerOffers)),
);

// Running does not prove Claude read its prompt, so a cut wake is offered again either way.
it.effect.each([true, false])(
  "a wake a restart cut is offered again when its turn continues: %s",
  (continues) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, parent, task, messageId, now } = yield* finishedTask(
        "cut-wake",
        "completed",
        "claimed",
      );
      const message = (yield* read(threadId)).messages.find((row) => row.id === messageId)!;
      const wake: OrchestrationV2Run = {
        ...parent,
        id: RunId.make("run:cut-wake"),
        ordinal: 2,
        status: "cancelled",
        userMessageId: messageId,
        completedAt: now,
      };
      yield* cutByRestart({ ...wake, delegatedCompletion: undefined }, { continues }, [
        { type: "message.updated", payload: { ...message, runId: wake.id } },
      ]);
      yield* orchestrator.recoverDelegatedTasks;
      const { runs, subagents } = yield* read(threadId);
      const delivery = runs[0]?.delegatedCompletion?.delivery;
      assert.deepEqual(
        [subagents[0]?.completionDelivery?.state, delivery?.generation, delivery?.taskIds],
        ["claimed", 2, [task.id]],
      );
      const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      assert.equal(
        (yield* requests.take).request.delegatedCompletion?.messageId,
        delivery?.messageId,
      );
    }).pipe(Effect.provide(layerOffers)),
);

it.effect(
  "reading a cut child's status outside a turn does not count as the parent hearing it",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, run, task, childRun } = yield* delegated("settled-only");
      const now = yield* DateTime.now;
      const ended = { status: "cancelled", startedAt: now, completedAt: now } as const;
      yield* write([
        { type: "subagent.updated", payload: { ...task, completionWake: "settled_only" } },
        {
          type: "run.updated",
          payload: {
            ...run,
            ...ended,
            delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery: null },
          },
        },
        {
          type: "run.created",
          payload: {
            ...run,
            id: RunId.make("run:settled-only-continues"),
            ordinal: 2,
            status: "running",
            startedAt: now,
          },
        },
      ]);
      yield* cutByRestart({ ...childRun, ...ended }, { continues: false });
      yield* orchestrator.dispatch({
        type: "delegated_task.completion-delivery.acknowledge",
        commandId: CommandId.make("late-read"),
        parentThreadId: threadId,
        taskId: task.id,
        observedByRunId: null,
      });
      yield* orchestrator.recoverDelegatedTasks;
      const { runs, subagents } = yield* read(threadId);
      assert.equal(subagents[0]?.completionDelivery?.state, "claimed");
      assert.deepEqual(runs[0]?.delegatedCompletion?.delivery?.taskIds, [task.id]);
    }).pipe(Effect.provide(layerOffers)),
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

// The result waits behind another follow-up's run, whose continuation may never make a run.
it.effect.each([
  { restarts: "one restart", twice: false },
  { restarts: "a second restart before it started", twice: true },
])("a waiting result's follow-up ends once the continuation of $restarts is called off", (row) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId, task, childRun } = yield* delegated("called-off");
    const now = yield* DateTime.now;
    const childThreadId = childRun.threadId;
    const ended = (run: OrchestrationV2Run) =>
      ({ ...run, status: "completed", startedAt: now, completedAt: now }) as const;
    yield* write([{ type: "run.updated", payload: ended(childRun) }]);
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
          text: name,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          ...fromAgent,
        });
        return (yield* read(childThreadId)).runs.find((run) => run.userMessageId === messageId)!;
      });
    const waiting = yield* followUp("waiting");
    const cut = yield* followUp("cut");
    const resultId = NodeId.make("node:result");
    const wakeId = MessageId.make("message:result-wake");
    const message = {
      threadId: childThreadId,
      nodeId: null,
      attachments: [],
      streaming: false,
      createdBy: "agent",
      creationSource: "server",
      createdAt: now,
      updatedAt: now,
    } as const;
    yield* write([
      { type: "run.updated", payload: ended(waiting) },
      {
        type: "message.updated",
        payload: {
          ...message,
          id: MessageId.make("message:interim"),
          runId: waiting.id,
          role: "assistant",
          text: "INTERIM",
        },
      },
      {
        type: "subagent.updated",
        payload: {
          ...task,
          id: resultId,
          threadId: childThreadId,
          runId: waiting.id,
          childThreadId: null,
          status: "completed",
          result: "RESULT",
          completedAt: now,
          completionDelivery: { state: "claimed", observedByRunId: null },
        },
      },
      {
        type: "run.created",
        payload: {
          ...waiting,
          id: RunId.make("run:result-wake"),
          ordinal: cut.ordinal + 1,
          userMessageId: wakeId,
          status: "queued",
          queueHeld: true,
          startedAt: null,
          completedAt: null,
        },
      },
      {
        type: "message.updated",
        payload: {
          ...message,
          id: wakeId,
          runId: RunId.make("run:result-wake"),
          role: "user",
          text: "Delegated task finished",
          delegatedCompletion: { parentRunId: waiting.id, generation: 1, taskIds: [resultId] },
        },
      },
    ]);
    const stopped = { ...ended(cut), status: "cancelled" } as const;
    const again = {
      ...stopped,
      id: RunId.make("run:again"),
      ordinal: cut.ordinal + 2,
      userMessageId: MessageId.make("message:again"),
      startedAt: null,
      restartContinuationOfRunId: cut.id,
    };
    yield* cutByRestart(stopped, { continues: !row.twice });
    if (row.twice) yield* cutByRestart(again, { continues: true });
    const recorded = Effect.map(read(threadId), ({ subagents }) => {
      const row = subagents.find(({ id }) => id === waiting.delegatedTaskId);
      return [row?.result ?? null, row?.completedAt === null];
    });
    yield* orchestrator.recoverDelegatedTasks;
    assert.deepEqual(yield* recorded, [null, true]);
    yield* orchestrator.recoverDelegatedTask(childThreadId, {
      sourceRunId: row.twice ? again.id : cut.id,
    });
    assert.deepEqual(yield* recorded, ["INTERIM", false]);
  }).pipe(Effect.provide(layerOffers)),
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
