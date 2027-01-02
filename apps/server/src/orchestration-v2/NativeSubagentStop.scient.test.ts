import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ProviderAdapterProtocolError,
  type ProviderAdapterSessionRuntime,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { type EventRow, eventsFor } from "../../testkit/EventRows.ts";
import {
  makeScriptedProviderAdapter,
  type ScriptedStartedTurn,
} from "../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

type Node = OrchestrationV2ThreadProjection["nodes"][number];
type StopSubagent = NonNullable<ProviderAdapterSessionRuntime["stopSubagent"]>;

const threadId = ThreadId.make("thread:native-stop");
const nativeTaskId = "native-target";

/**
 * A running coordinator whose turn started native subagents at several levels, next to rows its
 * Stop must not claim: a sibling, weakly linked work, work of a user's own run, and workflow
 * members that only look like its own.
 */
const withNativeTree = <E>(
  driverName: "claudeAgent" | "scient",
  stopSubagent: StopSubagent,
  body: (
    tree: Effect.Success<ReturnType<typeof seedNativeTree>>,
  ) => Effect.Effect<
    void,
    E,
    | Orchestrator.OrchestratorV2
    | EffectOutbox.EffectOutboxV2
    | EffectWorker.OrchestrationEffectWorkerV2
    | EventSink.EventSinkV2
    | ProviderSessionManager.ProviderSessionManagerV2
  >,
  released = false,
) =>
  Effect.gen(function* () {
    const turns: ScriptedStartedTurn[] = [];
    const driver = ProviderDriverKind.make(driverName);
    const instanceId = ProviderInstanceId.make(driverName);
    const scripted = makeScriptedProviderAdapter({
      instanceId,
      driver,
      model: "test-model",
      cwd: yield* checkpointWorkspace("native-subagent-stop"),
      capabilities: ClaudeProviderCapabilities,
      turns,
      onInterrupt: () => Effect.die("a subagent's Stop interrupted the whole turn"),
    });
    const layer = ProviderReplayHarness.layerWithRegistry(
      { name: "native-subagent-stop" },
      ProviderAdapterRegistry.layerSingle({
        ...scripted,
        openSession: (input) =>
          Effect.map(scripted.openSession(input), (session) => ({ ...session, stopSubagent })),
      }),
      { runEffectWorker: false },
    );
    yield* seedNativeTree(driver, instanceId, turns, released).pipe(
      Effect.flatMap(body),
      Effect.provide(layer),
    );
  });

const seedNativeTree = Effect.fn("seedNativeTree")(function* (
  driver: ProviderDriverKind,
  instanceId: ProviderInstanceId,
  turns: ReadonlyArray<ScriptedStartedTurn>,
  released: boolean,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const sink = yield* EventSink.EventSinkV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const modelSelection = { instanceId, model: "test-model" };
  const watch = (matches: (event: OrchestrationV2DomainEvent) => boolean) =>
    orchestrator.streamDomainEvents.pipe(
      Stream.filter(matches),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make("project:native-stop"),
    title: "Native stop",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const running = yield* watch(
    (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
  );
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("start"),
    threadId,
    messageId: MessageId.make("message:start"),
    text: "Spawn workers",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  yield* worker.drain();
  yield* Fiber.join(running);

  const now = yield* DateTime.now;
  const before = yield* orchestrator.getThreadProjection(threadId);
  const run = before.runs.find((candidate) => candidate.id === turns[0]!.turn.runId)!;
  const ownerRoot = before.nodes.find((node) => node.id === run.rootNodeId)!;
  const owner = before.providerThreads.find((thread) => thread.id === run.providerThreadId)!;
  const turn = before.providerTurns[0]!;

  const write = (rows: ReadonlyArray<EventRow>) =>
    sink.write({ events: eventsFor(rows, now, threadId) });

  const strong = (nativeId: string) => ({ driver, nativeId, strength: "strong" as const });
  const events: Array<EventRow> = [];
  /** A subagent as the adapters report it: its row, node and item, and its own thread with a tool. */
  const addNative = (
    name: string,
    options: {
      readonly parent?: {
        readonly thread: OrchestrationV2ThreadProjection["thread"];
        readonly root: Node;
      };
      readonly task?: Partial<OrchestrationV2Subagent>;
      readonly node?: Partial<Node>;
      readonly lineageNodeId?: NodeId;
      /** Shown from the workflow's own member list, which has no item or native reference. */
      readonly display?: true;
    } = {},
  ) => {
    const parent = options.parent ?? { thread: before.thread, root: ownerRoot };
    const task: OrchestrationV2Subagent = {
      id: NodeId.make(`node:${name}`),
      threadId: parent.thread.id,
      runId: parent.root.runId,
      parentNodeId: parent.root.id,
      origin: "provider_native",
      createdBy: "agent",
      driver,
      providerInstanceId: instanceId,
      providerThreadId: null,
      childThreadId: ThreadId.make(`thread:${name}`),
      nativeTaskRef: options.display ? null : strong(name),
      prompt: "Keep working",
      title: null,
      model: modelSelection.model,
      status: "running",
      result: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      presentation: { kind: "workflow" },
      ...options.task,
    };
    const providerTurnId = parent.root.runId === run.id ? turn.id : null;
    const unowned = options.display ? { runtimeRequestId: null, checkpointScopeId: null } : {};
    const node: Node = {
      ...parent.root,
      ...unowned,
      id: task.id,
      threadId: task.threadId,
      runId: task.runId,
      kind: "subagent",
      countsForRun: false,
      parentNodeId: task.parentNodeId,
      providerTurnId,
      nativeItemRef: task.nativeTaskRef,
      status: task.status,
      startedAt: now,
      completedAt: task.completedAt,
      ...options.node,
    };
    const childThread = makeSubagentChildThread({
      parentThread: parent.thread,
      childThreadId: task.childThreadId!,
      parentNodeId: options.lineageNodeId ?? task.id,
      activeProviderThreadId: null,
      providerInstanceId: instanceId,
      modelSelection,
      title: name,
      now,
      createdBy: "agent",
      creationSource: "provider",
    });
    const rootId = NodeId.make(`root:${name}`);
    const childRoot: Node = {
      ...node,
      ...unowned,
      id: rootId,
      threadId: childThread.id,
      runId: null,
      rootNodeId: rootId,
      parentNodeId: null,
      kind: "root_turn",
      providerThreadId: null,
      providerTurnId: null,
      // A member's conversation can outlive the row that shows it.
      status: options.display ? "running" : task.status,
      completedAt: options.display ? null : task.completedAt,
    };
    const item = {
      providerThreadId: node.providerThreadId,
      providerTurnId,
      nativeItemRef: task.nativeTaskRef,
      parentItemId: null,
      ordinal: events.length + 100,
      title: null,
      startedAt: now,
      completedAt: childRoot.completedAt,
      updatedAt: now,
      status: childRoot.status === "completed" ? ("completed" as const) : ("running" as const),
    };
    events.push(
      { type: "subagent.updated", payload: task },
      { type: "node.updated", payload: node },
      { type: "thread.created", payload: childThread },
      { type: "node.updated", payload: childRoot },
      {
        type: "turn-item.updated",
        payload: {
          ...item,
          id: TurnItemId.make(`tool:${name}`),
          type: "dynamic_tool",
          threadId: childThread.id,
          runId: null,
          nodeId: rootId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          toolName: "work",
          input: "Keep working",
        },
      },
    );
    if (!options.display)
      events.push({
        type: "turn-item.updated",
        payload: {
          ...item,
          id: TurnItemId.make(`item:${name}`),
          type: "subagent",
          threadId: task.threadId,
          runId: task.runId,
          nodeId: task.id,
          subagentId: task.id,
          origin: "provider_native",
          driver,
          providerInstanceId: instanceId,
          childThreadId: childThread.id,
          prompt: task.prompt,
          result: null,
        },
      });
    return { name, task, node, parent: { thread: childThread, root: childRoot } };
  };

  const member = (workflowId: NodeId, agentIndex?: number) => ({
    presentation: {
      kind: "workflow_agent" as const,
      workflowId,
      ...(agentIndex === undefined ? {} : { agentIndex }),
    },
  });
  const rosterRow = (index: number, name: string, state: "running" | "completed" = "running") => ({
    index,
    label: name,
    state,
    childThreadId: ThreadId.make(`thread:${name}`),
  });
  const target = addNative(nativeTaskId, {
    task: {
      workflow: {
        phases: [],
        agents: [
          rosterRow(1, "member"),
          rosterRow(2, "settled-member", "completed"),
          // Listed, so only their own row or lineage refuses these.
          rosterRow(3, "member-of-a-run"),
          rosterRow(4, "member-in-user-run"),
          rosterRow(5, "member-with-other-lineage"),
        ],
      },
    },
  });
  const sibling = addNative("sibling");
  const targetId = target.task.id;
  const inside = target.parent;
  const nested = addNative("nested", { parent: inside });

  const userRunId = RunId.make("run:user");
  const userRoot: Node = {
    ...inside.root,
    id: NodeId.make("root:user"),
    rootNodeId: NodeId.make("root:user"),
    runId: userRunId,
    countsForRun: true,
  };
  events.push(
    {
      type: "run.updated",
      payload: {
        ...run,
        id: userRunId,
        threadId: inside.thread.id,
        rootNodeId: userRoot.id,
        providerThreadId: null,
        activeAttemptId: null,
      },
    },
    { type: "node.updated", payload: userRoot },
  );

  const richMember = addNative("member", {
    parent: inside,
    display: true,
    task: member(targetId, 1),
  });
  const settled = addNative("settled", {
    parent: inside,
    task: { status: "completed", completedAt: now },
  });
  const ends = [
    target,
    settled,
    addNative("behind-settled", { parent: settled.parent }),
    addNative("direct", { task: { parentNodeId: targetId } }),
    nested,
    addNative("grandchild", { parent: nested.parent }),
    richMember,
    addNative("settled-member", {
      parent: inside,
      display: true,
      task: { ...member(targetId, 2), status: "completed", completedAt: now },
    }),
  ];
  const kept = [
    sibling,
    addNative("weakly-linked", {
      parent: inside,
      task: { nativeTaskRef: { ...strong("weakly-linked"), strength: "weak" } },
    }),
    addNative("in-user-run", { parent: { thread: inside.thread, root: userRoot } }),
    addNative("member-not-listed", { parent: inside, display: true, task: member(targetId, 99) }),
    addNative("member-of-a-run", {
      parent: inside,
      display: true,
      task: member(targetId, 3),
      node: { runId: run.id },
    }),
    addNative("member-in-user-run", {
      parent: inside,
      display: true,
      task: { ...member(targetId, 4), runId: run.id },
    }),
    addNative("member-with-other-lineage", {
      parent: inside,
      display: true,
      task: member(targetId, 5),
      lineageNodeId: sibling.task.id,
    }),
    // Being listed as a member grants nothing to native work below it.
    addNative("under-a-member", {
      parent: { thread: inside.thread, root: richMember.node },
      task: { runId: null },
    }),
  ];
  // Members without a thread of their own have only a row and a node.
  const addRow = (name: string, workflowId: NodeId, nodeRunId: RunId | null = null) => {
    const id = NodeId.make(`node:${name}`);
    events.push(
      {
        type: "subagent.updated",
        payload: {
          ...target.task,
          id,
          runId: null,
          parentNodeId: targetId,
          childThreadId: null,
          nativeTaskRef: null,
          ...member(workflowId, 0),
        },
      },
      {
        type: "node.updated",
        payload: {
          ...target.node,
          id,
          runId: nodeRunId,
          parentNodeId: targetId,
          rootNodeId: targetId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
        },
      },
    );
    return id;
  };
  const endedRow = addRow("row", targetId);
  const keptRows = [
    addRow("row-of-sibling", sibling.task.id),
    addRow("row-of-a-run", targetId, run.id),
  ];

  const providerSessionId = owner.providerSessionId!;
  if (released) {
    const failed = yield* watch(
      (event) => event.type === "turn-item.updated" && event.payload.type === "error",
    );
    yield* sessions.release({ providerSessionId, reason: "runtime_error" });
    assert.isTrue(Option.isNone(yield* sessions.get(providerSessionId)));
    yield* Fiber.join(failed);
    // Drain the failed run's checkpoint, then restore the rows as if its failure were missed.
    yield* worker.drain();
    events.push(
      { type: "run.updated", payload: run },
      { type: "run-attempt.updated", payload: before.attempts[0]! },
      { type: "node.updated", payload: ownerRoot },
      { type: "provider-turn.updated", payload: turn },
      { type: "provider-thread.updated", payload: owner },
    );
  }
  yield* write(events);

  const threadIds = [threadId, ...[...ends, ...kept].map(({ parent }) => parent.thread.id)];
  const snapshot = Effect.map(
    Effect.forEach(threadIds, (id) => orchestrator.getThreadProjection(id)),
    (projections) => new Map(projections.map((projection) => [projection.thread.id, projection])),
  );
  type Snapshot = Effect.Success<typeof snapshot>;
  /** Every row that shows one subagent: in the thread that started it, and in its own. */
  const rowsOf = (all: Snapshot, { task, parent }: (typeof ends)[number]) => {
    const starter = all.get(task.threadId)!;
    const own = all.get(parent.thread.id)!;
    return {
      task: starter.subagents.find((row) => row.id === task.id)!,
      node: starter.nodes.find((row) => row.id === task.id)!,
      item: starter.turnItems.find((row) => row.nodeId === task.id),
      root: own.nodes.find((row) => row.id === parent.root.id)!,
      tool: own.turnItems.find((row) => row.nodeId === parent.root.id)!,
    };
  };
  return {
    settle: {
      type: "thread.background-work.settle" as const,
      threadId,
      providerThreadId: owner.id,
      providerTurnId: turn.id,
      subagent: {
        id: targetId,
        nativeTaskId,
        providerSessionId,
      },
    },
    stop: (commandId: string) =>
      orchestrator
        .dispatch({
          type: "subagent.stop",
          commandId: CommandId.make(commandId),
          threadId,
          runId: run.id,
          subagentId: targetId,
        })
        .pipe(Effect.andThen(worker.drain())),
    orchestrator,
    worker,
    sessions,
    write,
    now,
    run,
    owner,
    ownerRoot,
    userRoot,
    snapshot,
    rowsOf,
    target,
    sibling,
    ends,
    kept,
    endedRow,
    keptRows,
  };
});

describe("Spec: stopping one native subagent", () => {
  const tracked = () => {
    const stopped: string[] = [];
    const stopSubagent: StopSubagent = (input) =>
      Effect.sync(() => void stopped.push(input.nativeTaskId));
    return { stopped, stopSubagent };
  };

  // regression: a stopped native subagent stayed "running" once its process was gone.
  it.effect.each(["claudeAgent", "scient"] as const)(
    "a %s subagent whose process is gone ends with exactly the work below it",
    (driverName) => {
      const { stopped, stopSubagent } = tracked();
      return withNativeTree(
        driverName,
        stopSubagent,
        Effect.fn("releasedStop")(function* (tree) {
          const { orchestrator, owner, rowsOf, settle, sibling, target, write } = tree;
          const original = yield* tree.snapshot;
          // A late or foreign settlement names rows this subagent does not own.
          for (const [index, subagent] of [
            { ...settle.subagent, nativeTaskId: "sibling" },
            { ...settle.subagent, id: tree.ownerRoot.id },
            { ...settle.subagent, providerSessionId: ProviderSessionId.make("session:other") },
          ].entries()) {
            yield* orchestrator.dispatch({
              ...settle,
              subagent,
              commandId: CommandId.make(`foreign:${index}`),
            });
            assert.deepEqual(yield* tree.snapshot, original);
          }
          const node = { ...target.node };
          for (const [index, invalid] of [
            { ...node, runId: null },
            { ...node, rootNodeId: sibling.task.id },
            { ...node, nativeItemRef: { ...node.nativeItemRef!, strength: "weak" as const } },
            { ...node, nativeItemRef: sibling.node.nativeItemRef },
            { ...node, providerTurnId: ProviderTurnId.make("turn:other") },
          ].entries()) {
            yield* write([{ type: "node.updated", payload: invalid }]);
            const fenced = yield* tree.snapshot;
            yield* orchestrator.dispatch({
              ...settle,
              commandId: CommandId.make(`wrong-owner:${index}`),
            });
            assert.deepEqual(yield* tree.snapshot, fenced);
          }
          yield* write([{ type: "node.updated", payload: node }]);
          // Without the native thread there is no proof the process is the one that ran it.
          yield* write([
            { type: "provider-thread.updated", payload: { ...owner, nativeThreadRef: null } },
          ]);
          yield* tree.stop("stop-without-native-thread");
          assert.equal(rowsOf(yield* tree.snapshot, target).task.status, "running");
          yield* write([{ type: "provider-thread.updated", payload: owner }]);

          const unknown = yield* Effect.exit(
            orchestrator.dispatch({
              type: "subagent.stop",
              commandId: CommandId.make("stop-unknown"),
              threadId,
              runId: tree.run.id,
              subagentId: NodeId.make("node:unknown"),
            }),
          );
          assert.isTrue(Exit.isFailure(unknown));

          yield* tree.stop("stop");
          const after = yield* tree.snapshot;
          for (const fixture of tree.ends) {
            const { item, ...rows } = rowsOf(after, fixture);
            const { status, nativeTaskRef } = fixture.task;
            const shown = status === "completed" ? "completed" : "interrupted";
            // Only a native subagent's own row says whether its conversation is over.
            const own = nativeTaskRef === null ? "interrupted" : shown;
            assert.deepEqual<unknown>(
              Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, row.status])),
              { task: shown, node: shown, root: own, tool: own },
              fixture.name,
            );
            if (nativeTaskRef !== null) assert.equal(item?.status, shown);
          }
          for (const fixture of tree.kept) {
            assert.deepEqual(rowsOf(after, fixture), rowsOf(original, fixture), fixture.name);
            const own = fixture.parent.thread.id;
            assert.deepEqual(after.get(own), original.get(own), fixture.name);
          }
          const row = (all: typeof after, id: NodeId) => {
            const { subagents, nodes } = all.get(threadId)!;
            return [subagents, nodes].map((rows) => rows.find((entry) => entry.id === id));
          };
          assert.deepEqual(
            row(after, tree.endedRow).map((entry) => entry?.status),
            ["interrupted", "interrupted"],
          );
          for (const id of tree.keptRows) assert.deepEqual(row(after, id), row(original, id));

          // The coordinator's own turn, and a run the user started in the subagent, go on.
          for (const id of [threadId, target.parent.thread.id]) {
            const [was, is] = [original.get(id)!, after.get(id)!];
            assert.deepEqual(is.runs, was.runs);
            assert.deepEqual(is.attempts, was.attempts);
            assert.deepEqual(is.providerTurns, was.providerTurns);
            assert.deepEqual(is.providerThreads, was.providerThreads);
            for (const root of [tree.ownerRoot, tree.userRoot])
              assert.deepEqual(
                is.nodes.find((entry) => entry.id === root.id),
                was.nodes.find((entry) => entry.id === root.id),
              );
          }

          // Repeating it changes nothing.
          yield* orchestrator.dispatch({ ...settle, commandId: CommandId.make("settle-again") });
          yield* tree.stop("stop-again");
          assert.deepEqual(yield* tree.snapshot, after);
          assert.deepEqual(stopped, []);
        }),
        true,
      );
    },
  );

  it.effect.each(["accepts", "refuses"] as const)(
    "while the provider runs, a Stop it %s without an outcome ends nothing here",
    (answer) => {
      const { stopped, stopSubagent } = tracked();
      const driver = ProviderDriverKind.make("claudeAgent");
      return withNativeTree(
        "claudeAgent",
        (input) =>
          answer === "accepts"
            ? stopSubagent(input)
            : Effect.fail(new ProviderAdapterProtocolError({ driver, detail: "Not active." })),
        Effect.fn("liveStop")(function* (tree) {
          const original = yield* tree.snapshot;
          yield* tree.stop("stop");
          // Nor can a settlement meant for a process that is gone.
          yield* tree.orchestrator.dispatch({
            ...tree.settle,
            commandId: CommandId.make("settle-while-live"),
          });
          const after = yield* tree.snapshot;
          for (const fixture of [...tree.ends, ...tree.kept]) {
            assert.deepEqual(tree.rowsOf(after, fixture), tree.rowsOf(original, fixture));
          }
          const [was, is] = [original.get(threadId)!, after.get(threadId)!];
          for (const key of ["runs", "attempts", "providerTurns", "providerThreads"] as const)
            assert.deepEqual<unknown>(is[key], was[key]);
          assert.deepEqual(stopped, answer === "accepts" ? [nativeTaskId] : []);
        }),
      );
    },
  );

  it.effect.each(["completed", "failed", "cancelled"] as const)(
    "the provider's %s outcome is recorded once, for that subagent alone",
    (status) =>
      Effect.suspend(() => {
        const completedAt = DateTime.makeUnsafe("1970-01-01T00:00:05.000Z");
        const outcome = { status, completedAt, result: "Actual provider outcome" };
        return withNativeTree(
          "claudeAgent",
          () => Effect.succeed(outcome),
          Effect.fn("confirmedStop")(function* (tree) {
            const { orchestrator, now, rowsOf, target, write } = tree;
            const childTurn = {
              id: ProviderTurnId.make("turn:child"),
              providerThreadId: ProviderThreadId.make("provider-thread:child"),
              nodeId: target.parent.root.id,
              runAttemptId: null,
              nativeTurnRef: null,
              ordinal: 1,
              status: "running" as const,
              startedAt: now,
              completedAt: null,
            };
            const sink = yield* EventSink.EventSinkV2;
            // A message waiting and a pull request watched on the coordinator's thread.
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("queue"),
              threadId,
              messageId: MessageId.make("message:queued"),
              text: "queued",
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              createdBy: "user",
              creationSource: "web",
            });
            yield* orchestrator.dispatch({
              type: "thread.pull-request.watch",
              commandId: CommandId.make("watch"),
              threadId,
              host: "github.com",
              repository: "pingdotgg/t3code",
              number: 20,
              watching: true,
              link: { url: "https://github.com/pingdotgg/t3code/pull/20", source: "agent" },
            });
            yield* sink.write({
              events: [
                {
                  id: EventId.make("fixture:child-turn"),
                  type: "provider-turn.updated",
                  threadId: target.parent.thread.id,
                  occurredAt: now,
                  payload: childTurn,
                },
              ],
            });
            const original = yield* tree.snapshot;
            yield* TestClock.adjust("10 seconds");
            const afterSequence = yield* sink.latestSequence();
            const commandId = CommandId.make("stop");
            yield* orchestrator.dispatch({
              type: "subagent.stop",
              commandId,
              threadId,
              runId: tree.run.id,
              subagentId: target.task.id,
            });
            // Stop asks the provider about this one subagent; until it answers, nothing ends.
            const outbox = yield* EffectOutbox.EffectOutboxV2;
            assert.deepEqual(
              (yield* outbox.listByCommandId(commandId)).map((effect) => effect.request),
              [
                {
                  type: "provider-turn.interrupt",
                  providerSessionId: tree.owner.providerSessionId!,
                  providerThreadId: tree.owner.id,
                  providerTurnId: tree.settle.providerTurnId,
                  subagent: { id: target.task.id, nativeTaskId },
                },
              ],
            );
            assert.equal(rowsOf(yield* tree.snapshot, target).task.status, "running");
            yield* tree.worker.drain();
            const after = yield* tree.snapshot;
            const rows = rowsOf(after, target);
            for (const row of [rows.task, rows.node, rows.item!, rows.root]) {
              assert.equal(row.status, status);
              assert.deepEqual(row.completedAt, completedAt);
            }
            const stored = yield* sink
              .stream({ threadId, afterSequence, throughSequence: yield* sink.latestSequence() })
              .pipe(Stream.runCollect);
            assert.deepEqual(
              stored
                .flatMap(({ event }) =>
                  "status" in event.payload && event.payload.status === status
                    ? [[event.type, event.nodeId]]
                    : [],
                )
                .toSorted(),
              (["node.updated", "subagent.updated", "turn-item.updated"] as const).map((type) => [
                type,
                target.task.id,
              ]),
            );
            assert.equal(rows.task.result, outcome.result);
            const own = after.get(target.parent.thread.id)!;
            assert.equal(own.providerTurns[0]?.status, status);
            assert.deepEqual(rowsOf(after, tree.sibling), rowsOf(original, tree.sibling));
            const [was, is] = [original.get(threadId)!, after.get(threadId)!];
            assert.deepEqual(
              is.runs.map((run) => [run.status, run.queueHeld === true]),
              [
                ["running", false],
                ["queued", false],
              ],
            );
            assert.deepEqual(is.runs, was.runs);
            assert.isDefined(is.thread.pullRequests?.[0]?.watch);
            assert.deepEqual(is.thread.pullRequests, was.thread.pullRequests);

            // The same Stop arriving after the subagent was resumed does not end it again.
            const startedAt = yield* DateTime.now;
            yield* write([
              {
                type: "subagent.updated",
                payload: { ...rows.task, status: "running", startedAt, completedAt: null },
              },
            ]);
            yield* orchestrator.dispatch({
              ...tree.settle,
              commandId: CommandId.make("old-stop"),
              subagent: { ...tree.settle.subagent, stoppedAt: now, outcome },
            });
            assert.equal(rowsOf(yield* tree.snapshot, target).task.status, "running");
          }),
        );
      }),
  );

  it.effect("an outcome from a session the thread has left is not recorded", () =>
    withNativeTree(
      "claudeAgent",
      () => Effect.void,
      Effect.fn("reboundStop")(function* (tree) {
        yield* tree.write([
          {
            type: "provider-thread.updated",
            payload: {
              ...tree.owner,
              providerSessionId: ProviderSessionId.make("session:replacement"),
            },
          },
        ]);
        const original = yield* tree.snapshot;
        yield* tree.orchestrator.dispatch({
          ...tree.settle,
          commandId: CommandId.make("rebound"),
          subagent: {
            ...tree.settle.subagent,
            stoppedAt: tree.now,
            outcome: { status: "cancelled", completedAt: tree.now, result: null },
          },
        });
        assert.deepEqual(yield* tree.snapshot, original);
      }),
    ),
  );
});
