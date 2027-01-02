import { assert, describe, it } from "@effect/vitest";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import { limitRecoveryCommand } from "../src/orchestration-v2/usageLimitRecovery.ts";
import type { Step } from "../testkit/story/Step.ts";
import { altered, altersCommand } from "../testkit/story/ScientStory.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import { type CommandBuilder, projectionOf } from "../testkit/story/ThreadCommands.ts";

const parent = Thread.ref("parent");
const first = Thread.ref("first");
const second = Thread.ref("second");
const agent = { createdBy: "agent", creationSource: "mcp" } as const;
const fromParent = { ...agent, senderThreadId: parent } as const;

const cannotSteer = {
  codex: {
    driver: "codex",
    capabilities: {
      turns: { supportsActiveSteering: false, supportsSteeringByInterruptRestart: false },
    },
  },
} as const;

const delegates = (from: ThreadId, task: string, as: ThreadId): ReadonlyArray<Step> => [
  Story.when(Thread.delegate(from, task, { as })),
  ...Story.turnStarts(as, new RegExp(task)),
];
const ends = (thread: ThreadId) => Story.emit(Provider.turnCompleted(thread));
const answers = (thread: ThreadId, text: string): ReadonlyArray<Step> => [
  Story.emit(Provider.assistantMessage(thread, text)),
  ends(thread),
];
const steers = (thread: ThreadId, text: RegExp): ReadonlyArray<Step> => [
  Story.call(Provider.steerTurn, { threadId: thread, text }),
  Story.succeed(Provider.steerTurn),
];
/** What the parent's tasks record: how each ended, and whether its result reached the parent. */
const tasks = (...expected: ReadonlyArray<string>) =>
  Story.projection(parent, ({ subagents }) =>
    assert.equal(
      subagents
        .map((task) => `${task.status}, ${task.completionDelivery?.state ?? "open"}`)
        .join("; "),
      expected.join("; "),
    ),
  );
/** The deliveries one parent run owes, and the tasks the one on its way reports. */
const owes = (
  run: number,
  expected: {
    readonly disposition?: "stopped";
    readonly nextGeneration: number;
    readonly delivery: null | {
      readonly generation: number;
      readonly tasks: ReadonlyArray<number>;
    };
  },
) =>
  Story.projection(parent, ({ runs, subagents }) => {
    const { delivery, ...cohort } = expected;
    assert.deepEqual(runs[run]?.delegatedCompletion, {
      disposition: "open",
      ...cohort,
      delivery:
        delivery === null
          ? null
          : {
              generation: delivery.generation,
              messageId: runs[run]!.delegatedCompletion!.delivery!.messageId,
              taskIds: delivery.tasks.map((index) => subagents[index]!.id),
            },
    });
  });
/** What each task reported, recorded once: null while it is still open. */
const reported = (...expected: ReadonlyArray<string | RegExp | null>) =>
  Story.projection(parent, ({ contextTransfers, subagents }) => {
    assert.lengthOf(subagents, expected.length);
    for (const [index, result] of expected.entries()) {
      const actual = subagents[index]?.result ?? null;
      if (result instanceof RegExp) assert.match(actual ?? "", result);
      else assert.equal(actual, result);
    }
    assert.lengthOf(
      contextTransfers.filter((transfer) => transfer.type === "subagent_result"),
      expected.filter((result) => result !== null).length,
    );
  });
/** The tasks that keep an idle parent shown as working, by the child each one runs on. */
const waitsFor = (...indexes: ReadonlyArray<number>) => {
  let children: ReadonlyArray<ThreadId | null> = [];
  return [
    Story.projection(parent, ({ subagents }) => {
      children = indexes.map((index) => subagents[index]!.childThreadId);
    }),
    Story.shell(parent, (shell) => {
      assert.equal(shell.status, "completed");
      assert.deepEqual(
        (shell.pendingBackgroundTasks ?? []).map((task) =>
          task.kind === "subagent" ? (task.childThreadId ?? null) : task.kind,
        ),
        [...children],
      );
    }),
  ];
};
const usageLimit = {
  message: "Usage limit reached",
  class: "usage_limit",
  code: "usage_limit",
  resetInMs: 60 * 60_000,
} as const;
/** The recovery worker's own command: it arms the resume, then sends it after the reset. */
const recovers = (thread: ThreadId, step: "arms" | "resumes") =>
  Story.when({
    _tag: "CommandBuilder",
    label: `limit recovery ${step}`,
    threadId: thread,
    build: Effect.fn("Story.limitRecovery")(function* (ctx, threadId) {
      const command = limitRecoveryCommand(
        ProjectionStore.threadShellFromProjection(yield* projectionOf(ctx.orchestrator, threadId)),
        true,
        DateTime.toEpochMillis(yield* DateTime.now),
      );
      assert.equal(command?.type, step === "arms" ? "thread.metadata.update" : "message.dispatch");
      return command!.type === "thread.metadata.update"
        ? { ...command!, automaticLimitRecovery: true as const }
        : command!;
    }),
  });
/** A wake the server sends a thread when its background work reports. */
const wake = (
  thread: ThreadId,
  kind: "command" | "monitor",
  outcome: "completed" | "updated",
  creationSource: "provider" | "server" = "server",
) =>
  Story.when(
    Thread.queue(thread, `${kind} ${outcome}`, {
      createdBy: "agent",
      creationSource,
      notification: { source: { kind }, outcome, summary: `The ${kind} ${outcome}` },
    }),
  );

describe("Spec: a delegated result reaches the parent once", () => {
  it.effect.each([
    { when: "the provider cannot steer", turns: { supportsSteeringByInterruptRestart: false } },
    { when: "steering would restart the turn", turns: {} },
    { when: "the provider declines the steer", declines: true },
    { when: "its parent settled before it", completionWake: "settled_only" },
  ] as const)("after the turn ends, when $when", ({ when: _, ...scenario }) => {
    const declines = "declines" in scenario;
    const settledOnly = "completionWake" in scenario;
    let messageId: string | undefined;
    return Story.make({
      name: "result-waits",
      providers: {
        codex: {
          driver: "codex",
          capabilities: {
            turns: "turns" in scenario ? { supportsActiveSteering: false, ...scenario.turns } : {},
          },
        },
      },
    })(
      Story.runningTurn(parent, "delegate"),
      Story.when(
        Thread.delegate(parent, "build", {
          as: first,
          completionWake: settledOnly ? "settled_only" : "always",
        }),
      ),
      Story.turnStarts(first),
      ...(settledOnly
        ? [ends(parent), Story.when(Thread.send(parent, "next")), ...Story.turnStarts(parent)]
        : []),
      answers(first, "BUILT"),
      ...(declines
        ? [
            Story.call(Provider.steerTurn, { threadId: parent, text: /BUILT/ }),
            Story.fail(Provider.steerTurn, Provider.steerDeclined()),
          ]
        : []),
      Story.runs(parent, [...(settledOnly ? ["completed" as const] : []), "running", "queued"]),
      owes(0, { nextGeneration: 2, delivery: { generation: 1, tasks: [0] } }),
      Story.projection(parent, (p) => {
        messageId = p.runs[0]?.delegatedCompletion?.delivery?.messageId;
        assert.equal(p.runs.at(-1)?.userMessageId, messageId);
      }),
      ends(parent),
      Story.turnStarts(parent, /BUILT/),
      Story.projection(parent, ({ messages, runs, subagents, turnItems }) => {
        // The one message the server promised, naming the task by the end of its id.
        const wakes = messages.filter((message) => message.delegatedCompletion !== undefined);
        assert.deepEqual<unknown>(
          wakes.map((message) => [message.id, message.runId]),
          [[messageId, runs.at(-1)?.id]],
        );
        assert.include(wakes[0]?.text, `(…${subagents[0]!.id.slice(-4)})`);
        assert.lengthOf(
          turnItems.filter((item) => item.type === "notification"),
          1,
        );
      }),
      ends(parent),
      tasks("completed, delivered"),
    );
  });

  // Results that finish while another is on its way go together; a long one is only named.
  it.effect("as one message for tasks that finished meanwhile, within the inline limit", () => {
    const third = Thread.ref("third");
    const long = (letter: string) => letter.repeat(10_000);
    return Story.make({ name: "results-batched" })(
      Story.runningTurn(parent, "delegate"),
      delegates(parent, "one", first),
      delegates(parent, "two", second),
      delegates(parent, "three", third),
      answers(first, "ONE"),
      Story.call(Provider.steerTurn, { threadId: parent, text: /ONE/ }),
      answers(second, long("b")),
      answers(third, long("c")),
      tasks("completed, claimed", "completed, pending", "completed, pending"),
      owes(0, { nextGeneration: 2, delivery: { generation: 1, tasks: [0] } }),
      Story.succeed(Provider.steerTurn),
      Story.call(Provider.steerTurn, {
        threadId: parent,
        text: /b{10000}[^]*\[completed\] in child thread[^]*Use task_status with taskId/,
      }),
      Story.projection(parent, ({ messages }) =>
        assert.notInclude(messages.at(-1)?.text, long("c")),
      ),
      owes(0, { nextGeneration: 3, delivery: { generation: 2, tasks: [1, 2] } }),
      Story.succeed(Provider.steerTurn),
      tasks("completed, delivered", "completed, delivered", "completed, delivered"),
      owes(0, { nextGeneration: 3, delivery: null }),
      Story.projection(parent, ({ runs, subagents, turnItems }) => {
        // Joining the turn is not reading: only the agent's own read names a run.
        assert.deepEqual(
          subagents.map((task) => task.completionDelivery?.observedByRunId),
          [null, null, null],
        );
        assert.deepEqual(
          turnItems.flatMap((item) => (item.type === "notification" ? [item.runId] : [])),
          [runs[0]!.id, runs[0]!.id],
        );
      }),
      // The provider accepts the same message twice; nothing is sent or owed again.
      Story.when({
        _tag: "CommandBuilder",
        label: "notification.delivery.accept, repeated",
        threadId: parent,
        build: Effect.fn("Story.acceptAgain")(function* (ctx, threadId) {
          const { messages } = yield* projectionOf(ctx.orchestrator, threadId);
          return {
            type: "notification.delivery.accept" as const,
            commandId: ctx.nextCommandId("accept-again"),
            threadId,
            messageId: messages.at(-1)!.id,
          };
        }),
      }),
      tasks("completed, delivered", "completed, delivered", "completed, delivered"),
      owes(0, { nextGeneration: 3, delivery: null }),
      Story.when(Thread.acknowledgeDelegated(parent, third)),
      tasks("completed, delivered", "completed, delivered", "completed, acknowledged"),
    );
  });

  /** The connection closes after the provider queued these steers and before it read them. */
  const dropped = (count: number): ReadonlyArray<Step> => {
    return [
      ...Array.from({ length: count }, (_, index): Step => {
        const cancelled = Provider.steerUpdated(parent, { status: "cancelled" });
        return Story.emit(
          Provider.noWait({
            ...cancelled,
            build: Effect.fn("Story.cancelSteer")(function* (turn, ctx) {
              const { messages } = yield* projectionOf(ctx.orchestrator, turn.threadId);
              const wakes = messages.filter((message) => message.delegatedCompletion !== undefined);
              const built = yield* cancelled.build(turn, ctx);
              return {
                ...built,
                events: built.events.map((event) =>
                  event.type === "steer.updated"
                    ? { ...event, messageId: wakes[index]!.id }
                    : event,
                ),
              };
            }),
          }),
        );
      }),
      Story.emit(
        altered({ ...Provider.turnInterrupted(parent), label: "connection closed" }, (event) =>
          event.type === "turn.terminal" ? { ...event, threadDisposition: "broken" } : event,
        ),
      ),
    ];
  };

  // regression: #51965 a result acknowledged as queued was lost when the provider reconnected.
  it.effect("again when the provider queued it, then dropped it with the connection", () =>
    Story.make({ name: "result-dropped" })(
      Story.runningTurn(parent, "delegate"),
      delegates(parent, "one", first),
      delegates(parent, "two", second),
      answers(first, "RESULT_ONE"),
      steers(parent, /RESULT_ONE/),
      answers(second, "RESULT_TWO"),
      steers(parent, /RESULT_TWO/),
      tasks("completed, delivered", "completed, delivered"),
      owes(0, { nextGeneration: 3, delivery: null }),
      dropped(2),
      Story.call(Provider.startTurn, { threadId: parent, text: /RESULT_ONE[^]*RESULT_TWO/ }),
      // A new delivery carries both; neither counts as delivered while it is on its way.
      tasks("completed, claimed", "completed, claimed"),
      owes(0, { nextGeneration: 4, delivery: { generation: 3, tasks: [0, 1] } }),
      Story.projection(parent, ({ runs }) =>
        assert.equal(runs[1]?.userMessageId, runs[0]?.delegatedCompletion?.delivery?.messageId),
      ),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(parent)),
      // Nothing after it brings the dropped results back.
      Story.when(Thread.queue(parent, "follow-up")),
      Story.when(Thread.queue(parent, "last")),
      ends(parent),
      tasks("completed, delivered", "completed, delivered"),
      Story.turnStarts(parent, "follow-up"),
      ends(parent),
      Story.turnStarts(parent, "last"),
      ends(parent),
      Story.resumeQueuedRuns(),
      tasks("completed, delivered", "completed, delivered"),
      owes(0, { nextGeneration: 4, delivery: null }),
    ),
  );

  it.effect("again when the provider accepts the steer only after dropping it", () =>
    Story.make({ name: "result-accepted-late" })(
      Story.runningTurn(parent, "delegate"),
      delegates(parent, "one", first),
      answers(first, "RESULT_ONE"),
      Story.call(Provider.steerTurn, { threadId: parent, text: /RESULT_ONE/ }),
      dropped(1),
      Story.succeed(Provider.steerTurn),
      Story.turnStarts(parent, /RESULT_ONE/),
      ends(parent),
      tasks("completed, delivered"),
    ),
  );

  it.effect("but not after Stop dropped it", () =>
    Story.make({ name: "result-stopped" })(
      Story.runningTurn(parent, "delegate"),
      delegates(parent, "one", first),
      ends(parent),
      Story.when(Thread.send(parent, "meanwhile")),
      Story.turnStarts(parent, "meanwhile"),
      answers(first, "RESULT_ONE"),
      steers(parent, /RESULT_ONE/),
      tasks("completed, delivered"),
      Story.when(Thread.interrupt(parent)),
      Story.call(Provider.interruptTurn, { threadId: parent }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.noWait(Provider.steerUpdated(parent, { status: "cancelled" }))),
      Story.emit(Provider.turnInterrupted(parent)),
      tasks("completed, delivered"),
      owes(0, { nextGeneration: 2, delivery: null }),
      Story.resumeQueuedRuns(),
      Story.reconcile("startup"),
      Story.runs(parent, ["completed", "interrupted"]),
      // The user writes again; the result Stop dropped stays dropped.
      Story.when(Thread.send(parent, "next")),
      Story.turnStarts(parent, /next/),
      ends(parent),
      Story.runs(parent, ["completed", "interrupted", "completed"]),
    ),
  );

  it.effect("for a task that outlives a wake the user restarted", () =>
    Story.make({ name: "wake-restarted", providers: { codex: { driver: "codex" } } })(
      Story.runningTurn(parent, "delegate"),
      delegates(parent, "one", first),
      delegates(parent, "two", second),
      ends(parent),
      answers(first, "RESULT_ONE"),
      Story.call(Provider.startTurn, { threadId: parent, text: /RESULT_ONE/ }),
      owes(0, { nextGeneration: 2, delivery: { generation: 1, tasks: [0] } }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(parent)),
      Story.when(Thread.restart(parent, "instead")),
      Story.turnInterrupts(parent),
      Story.turnStarts(parent, /instead$/),
      Story.runs(parent, ["completed", "running"]),
      Story.projection(parent, ({ attempts }) =>
        assert.deepEqual(
          attempts.slice(1).map((attempt) => [attempt.status, attempt.reason]),
          [
            ["superseded", "initial"],
            ["running", "steering_restart"],
          ],
        ),
      ),
      Story.when(Thread.queue(parent, "follow-up")),
      ends(parent),
      Story.turnStarts(parent, "follow-up"),
      ends(parent),
      Story.runs(parent, ["completed", "completed", "completed"]),
      tasks("completed, delivered", "running, open"),
      answers(second, "RESULT_TWO"),
      Story.call(Provider.startTurn, { threadId: parent, text: /RESULT_TWO/ }),
      tasks("completed, delivered", "completed, claimed"),
      owes(0, { nextGeneration: 3, delivery: { generation: 2, tasks: [1] } }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(parent)),
    ),
  );

  it.effect.each(["before", "after"] as const)(
    "for a task that finished %s its sibling's wake was interrupted",
    (finishes) => {
      const sibling = answers(second, "RESULT_TWO");
      return Story.make({ name: "wake-interrupted", providers: cannotSteer })(
        Story.runningTurn(parent, "delegate"),
        delegates(parent, "one", first),
        delegates(parent, "two", second),
        ends(parent),
        answers(first, "RESULT_ONE"),
        Story.turnStarts(parent, /RESULT_ONE/),
        ...(finishes === "before" ? sibling : []),
        Story.when(Thread.interrupt(parent)),
        ...(finishes === "before"
          ? [tasks("completed, disposed", "completed, pending")]
          : [tasks("completed, disposed", "running, open")]),
        ...Story.turnInterrupts(parent),
        ...(finishes === "after"
          ? [owes(0, { nextGeneration: 2, delivery: null }), ...sibling]
          : []),
        Story.call(Provider.startTurn, { threadId: parent, text: /RESULT_TWO/ }),
        tasks("completed, disposed", "completed, claimed"),
        owes(0, { nextGeneration: 3, delivery: { generation: 2, tasks: [1] } }),
        // Recovery offers every open delivery again; it must not wake the parent twice.
        Story.resumeQueuedRuns(),
        Story.projection(parent, ({ messages, runs, subagents }) => {
          const wakes = messages.filter((message) => message.delegatedCompletion !== undefined);
          assert.deepEqual<unknown>(
            wakes.map((message) => message.delegatedCompletion),
            [1, 2].map((generation) => ({
              parentRunId: runs[0]!.id,
              generation,
              taskIds: [subagents[generation - 1]!.id],
            })),
          );
          assert.deepEqual(
            wakes.map((message) => message.id),
            runs.slice(1).map((run) => run.userMessageId),
          );
        }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(parent)),
        ends(parent),
        Story.reconcile("startup"),
        Story.resumeQueuedRuns(),
        tasks("completed, disposed", "completed, delivered"),
        Story.runs(parent, ["completed", "interrupted", "completed"]),
      );
    },
  );

  it.effect("never again for a wake the user interrupted, once newer work runs", () => {
    let before: OrchestrationV2ThreadProjection | undefined;
    return Story.make({ name: "wake-interrupted-for-good" })(
      Story.runningTurn(parent, "delegate"),
      delegates(parent, "one", first),
      ends(parent),
      answers(first, "RESULT_ONE"),
      Story.turnStarts(parent, /RESULT_ONE/),
      delegates(parent, "two", second),
      Story.when(Thread.interrupt(parent)),
      Story.turnInterrupts(parent),
      tasks("completed, disposed", "running, disposed"),
      reported("RESULT_ONE", null),
      owes(0, { disposition: "stopped", nextGeneration: 2, delivery: null }),
      owes(1, { disposition: "stopped", nextGeneration: 1, delivery: null }),
      Story.when(Thread.send(parent, "something else")),
      Story.turnStarts(parent, "something else"),
      Story.projection(parent, (p) => void (before = p)),
      // It ends while another turn could take its result.
      answers(second, "RESULT_TWO"),
      tasks("completed, disposed", "completed, disposed"),
      reported("RESULT_ONE", "RESULT_TWO"),
      Story.projection(parent, ({ messages, runs }) => {
        assert.deepEqual(runs, before?.runs);
        assert.deepEqual(messages, before?.messages);
      }),
    );
  });

  it.effect.each(["finished", "still runs"] as const)(
    "but not for a task that %s when Stop ends its sibling's wake",
    (sibling) =>
      Story.make({ name: "wake-stopped", providers: cannotSteer })(
        Story.runningTurn(parent, "delegate"),
        delegates(parent, "one", first),
        delegates(parent, "two", second),
        ends(parent),
        answers(first, "RESULT_ONE"),
        Story.turnStarts(parent, /RESULT_ONE/),
        ...(sibling === "finished" ? answers(second, "RESULT_TWO") : []),
        Story.when(Thread.interrupt(parent, { holdQueue: true })),
        Story.turnInterrupts(parent),
        ...(sibling === "finished" ? [] : Story.turnInterrupts(second)),
        Story.reconcile("startup"),
        Story.resumeQueuedRuns(),
        tasks(
          "completed, disposed",
          sibling === "finished" ? "completed, disposed" : "interrupted, disposed",
        ),
        owes(0, { disposition: "stopped", nextGeneration: 2, delivery: null }),
        Story.runs(parent, ["completed", "interrupted"]),
      ),
  );

  it.effect("for each task in turn while the idle parent shows what it still waits for", () =>
    Story.make({ name: "idle-parent" })(
      Story.runningTurn(parent, "delegate"),
      delegates(parent, "one", first),
      delegates(parent, "two", second),
      ends(parent),
      waitsFor(0, 1),
      answers(first, "RESULT_ONE"),
      // The wake fails before the provider took its prompt, so it is tried again later.
      Story.call(Provider.startTurn, { threadId: parent, text: /RESULT_ONE/ }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(parent)),
      Story.emit(Provider.turnFailed(parent, { message: "Overloaded", promptDropped: true })),
      Story.shell(parent, (shell) =>
        assert.deepEqual(
          (shell.pendingBackgroundTasks ?? []).map((task) => task.kind),
          ["subagent", "subagent"],
        ),
      ),
      Story.advance("1 minute"),
      Story.turnStarts(parent, /RESULT_ONE/),
      ends(parent),
      waitsFor(1),
      answers(second, "RESULT_TWO"),
      Story.turnStarts(parent, /RESULT_TWO/),
      ends(parent),
      waitsFor(),
    ),
  );
});

describe("Spec: a delegated task is done when its work is", () => {
  const story = Story.make({ name: "task-done" });
  const settledParent = (task: string) => [
    ...Story.runningTurn(parent, "delegate"),
    ...delegates(parent, task, first),
    ends(parent),
  ];
  let followUp: OrchestrationV2ThreadProjection["subagents"][number] | undefined;
  const reportedOnce = [
    ...settledParent("check"),
    ...answers(first, "CHECKED"),
    ...Story.turnStarts(parent, /CHECKED/),
    ends(parent),
  ];

  it.effect.each(["an awaited command", "a native subagent"] as const)(
    "a child whose turn ended first reports once %s settles",
    (work) => {
      const watcher = { taskId: "watcher", kind: "monitor" } as const;
      const native = (status: "running" | "completed") =>
        Story.emit(
          Provider.nativeChild(first, {
            child: Thread.ref("nested"),
            status,
            nativeTaskId: "nested",
          }),
        );
      const [working, settled] =
        work === "an awaited command"
          ? [
              Story.emit(
                Provider.backgroundTasks(first, [
                  { taskId: "sleep", kind: "command", awaited: true },
                  watcher,
                ]),
              ),
              // A monitor the child does not wait on holds nothing.
              Story.emit(Provider.backgroundTasks(first, [watcher])),
            ]
          : [native("running"), native("completed")];
      return story(
        settledParent("check"),
        working,
        Story.emit(Provider.assistantMessage(first, "CHECKED")),
        Story.emit(Provider.turnCompleted(first, { childTurnsContinue: true })),
        tasks("running, open"),
        settled,
        Story.turnStarts(parent, /CHECKED/),
        ends(parent),
        tasks("completed, delivered"),
      );
    },
  );

  it.effect("a follow-up waits for the command its child awaits, then reports its answer", () =>
    story(
      reportedOnce,
      Story.when(Thread.send(first, "check again, wait for it", fromParent)),
      Story.turnStarts(first, /check again/),
      Story.emit(
        Provider.backgroundTasks(first, [{ taskId: "sleep", kind: "command", awaited: true }]),
      ),
      answers(first, "INTERIM"),
      tasks("completed, delivered", "running, pending"),
      reported("CHECKED", null),
      wake(first, "command", "completed"),
      Story.turnStarts(first),
      Story.emit(Provider.backgroundTasks(first, [])),
      answers(first, "FINAL"),
      Story.turnStarts(parent, /FINAL/),
      ends(parent),
      tasks("completed, delivered", "completed, delivered"),
      reported("CHECKED", "FINAL"),
      Story.projection(first, ({ runs }) => {
        assert.isDefined(runs[1]?.delegatedTaskId);
        assert.equal(runs[2]?.delegatedTaskId, runs[1].delegatedTaskId);
      }),
    ),
  );

  it.effect("a follow-up cancelled while its child awaits a command ends with that command", () => {
    const awaited = { taskId: "sleep", kind: "command", awaited: true } as const;
    let run: RunId | undefined;
    return story(
      reportedOnce,
      Story.when(Thread.send(first, "check again, wait for it", fromParent)),
      Story.turnStarts(first, /check again/),
      Story.emit(Provider.backgroundTasks(first, [awaited])),
      answers(first, "INTERIM"),
      Story.projection(first, ({ runs }) => void (run = runs[1]?.id)),
      Story.when(cancelsTask(1)),
      Story.call(Provider.interruptTurn, { threadId: first }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.noWait(Provider.backgroundTasks(first, []))),
      tasks("completed, delivered", "interrupted, disposed"),
      Story.projection(parent, ({ subagents }) => assert.equal(subagents[1]?.cancelledRunId, run)),
      Story.runs(parent, ["completed", "completed"]),
    );
  });

  // regression: the second result joined the first follow-up's run, and the second follow-up
  // ended at once with "Child task completed without an assistant result."
  it.effect.each(["its result's run", "its own turn"] as const)(
    "a follow-up's result waits while another follow-up works in %s",
    (busy) => {
      const code = Thread.ref("code");
      const docs = Thread.ref("docs");
      const followsUp = (task: string, as: ThreadId): ReadonlyArray<Step> => [
        Story.when(Thread.send(first, `check the ${task}`, fromParent)),
        ...Story.turnStarts(first, new RegExp(`check the ${task}`)),
        ...delegates(first, task, as),
      ];
      const reads = (result: string) => Story.turnStarts(first, new RegExp(result));
      return story(
        reportedOnce,
        followsUp("code", code),
        ends(first),
        followsUp("docs", docs),
        busy === "its own turn"
          ? // A result of the working follow-up's own still joins its turn.
            [...answers(code, "CODE_OK"), ...answers(docs, "DOCS_OK"), ...steers(first, /DOCS_OK/)]
          : [
              ends(first),
              ...answers(code, "CODE_OK"),
              ...reads("CODE_OK"),
              ...answers(docs, "DOCS_OK"),
            ],
        tasks("completed, delivered", "running, pending", "running, pending"),
        reported("CHECKED", null, null),
        answers(first, "ONE_DONE"),
        Story.turnStarts(parent, /ONE_DONE/),
        ends(parent),
        reads(busy === "its own turn" ? "CODE_OK" : "DOCS_OK"),
        answers(first, "OTHER_DONE"),
        Story.turnStarts(parent, /OTHER_DONE/),
        ends(parent),
        tasks("completed, delivered", "completed, delivered", "completed, delivered"),
        busy === "its own turn"
          ? reported("CHECKED", "OTHER_DONE", "ONE_DONE")
          : reported("CHECKED", "ONE_DONE", "OTHER_DONE"),
      );
    },
  );

  describe("a follow-up's result that waits for another follow-up's turn", () => {
    const code = Thread.ref("code");
    const peer = Thread.ref("peer");
    const asksForCode = [
      ...reportedOnce,
      Story.when(Thread.send(first, "check the code", fromParent)),
      ...Story.turnStarts(first, /check the code/),
      ...delegates(first, "code", code),
      ...answers(first, "STARTED_CODE"),
    ];
    const waitsBehind = (sender: ThreadId) => [
      ...asksForCode,
      Story.when(Thread.send(first, "check the docs", { ...agent, senderThreadId: sender })),
      ...Story.turnStarts(first, /check the docs/),
      ...answers(code, "CODE_OK"),
    ];
    const waits = waitsBehind(parent);
    const open = [
      tasks("completed, delivered", "running, pending", "running, pending"),
      reported("CHECKED", null, null),
    ];
    const reports = (thread: ThreadId, text: string): ReadonlyArray<Step> => [
      ...answers(thread, text),
      ...Story.turnStarts(parent, new RegExp(text)),
      ends(parent),
    ];
    const readsIt = [...Story.turnStarts(first, /CODE_OK/), ...reports(first, "CODE_DONE")];

    it.effect("outlives a restart that continues that turn", () =>
      Story.make({
        name: "overlap-restarted",
        continueThreadsAfterServerUpdate: true,
        providers: cannotSteer,
      })(
        waits,
        Story.advance("1 second"),
        Story.runs(first, ["completed", "completed", "running", "queued"]),
        Story.reconcile("startup"),
        Story.turnStarts(first, /./),
        open,
        reports(first, "DOCS_DONE"),
        readsIt,
        reported("CHECKED", "CODE_DONE", "DOCS_DONE"),
      ),
    );

    it.effect("does not stay open when the user's own turn ends for good on a settled parent", () =>
      Story.make({ name: "overlap-user", providers: cannotSteer })(
        asksForCode,
        Story.when(Thread.settle(parent)),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.when(Thread.send(first, "check the docs")),
        Story.turnStarts(first, /check the docs/),
        answers(code, "CODE_OK"),
        Story.emit(Provider.turnFailed(first, usageLimit)),
        reported("CHECKED", "STARTED_CODE", /Usage limit reached/),
      ),
    );

    // Nothing may run it again, so its follow-up ends and the parent hears, whoever sent the other.
    it.effect.each([
      { cut: "a restart", sender: peer, other: "cancelled, disposed" },
      { cut: "a usage limit", sender: peer, other: "failed, disposed" },
      { cut: "a usage limit", sender: parent, other: "failed, delivered" },
    ] as const)(
      "reports what its follow-up last said when $cut ends that turn for good ($sender)",
      ({ cut, sender, other }) =>
        Story.make({ name: "overlap-cut", continueThreadsAfterServerUpdate: false })(
          Story.when(Thread.create(peer)),
          waitsBehind(sender),
          cut === "a restart"
            ? Story.reconcile("startup")
            : Story.emit(Provider.turnFailed(first, usageLimit)),
          Story.turnStarts(
            parent,
            sender === parent ? /(?=[^]*STARTED_CODE)(?=[^]*Usage limit reached)/ : /STARTED_CODE/,
          ),
          ends(parent),
          tasks("completed, delivered", "completed, delivered", other),
        ),
    );

    it.effect("joins a turn of no follow-up, whose usage limit it then reports", () =>
      story(
        asksForCode,
        wake(first, "monitor", "updated"),
        Story.turnStarts(first),
        answers(code, "CODE_OK"),
        steers(first, /CODE_OK/),
        Story.emit(Provider.turnFailed(first, usageLimit)),
        Story.turnStarts(parent, /Usage limit reached/),
        ends(parent),
        tasks("completed, delivered", "failed, delivered"),
      ),
    );

    it.effect("is still its own after that turn read it with task_status", () =>
      story(
        waits,
        Story.when({
          _tag: "CommandBuilder",
          label: "task_status (code)",
          threadId: first,
          build: Effect.fn("Story.readsTask")(function* (ctx, threadId) {
            const { subagents, runs } = yield* projectionOf(ctx.orchestrator, threadId);
            return {
              type: "delegated_task.completion-delivery.acknowledge" as const,
              commandId: ctx.nextCommandId("task-status"),
              parentThreadId: threadId,
              taskId: subagents[0]!.id,
              observedByRunId: runs.find((run) => run.status === "running")!.id,
            };
          }),
        }),
        open,
        reports(first, "DOCS_DONE"),
        readsIt,
        reported("CHECKED", "CODE_DONE", "DOCS_DONE"),
      ),
    );
  });

  it.effect("a follow-up waits for the message its child queued for itself", () =>
    story(
      reportedOnce,
      Story.when(Thread.send(first, "check again", fromParent)),
      Story.turnStarts(first, /check again/),
      // Its own thread is the sender, so this is no new task.
      Story.when(
        altersCommand(Thread.queue(first, "finish it", agent), (command) =>
          Effect.succeed(
            command.type === "message.dispatch"
              ? { ...command, senderThreadId: command.threadId }
              : command,
          ),
        ),
      ),
      answers(first, "HANDOFF"),
      Story.turnStarts(first, /finish it/),
      tasks("completed, delivered", "running, pending"),
      reported("CHECKED", null),
      Story.runs(parent, ["completed", "completed"]),
      answers(first, "FINISHED"),
      Story.call(Provider.startTurn, { threadId: parent, text: /FINISHED/ }),
      tasks("completed, delivered", "completed, claimed"),
      reported("CHECKED", "FINISHED"),
      // The run that took the first result owns the follow-up.
      owes(1, { nextGeneration: 2, delivery: { generation: 1, tasks: [1] } }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(parent)),
    ),
  );

  it.effect("a follow-up a restart cut is still the same task while it continues", () =>
    Story.make({ name: "follow-up-restarted", continueThreadsAfterServerUpdate: true })(
      reportedOnce,
      Story.when(Thread.send(first, "check again", fromParent)),
      Story.turnStarts(first, /check again/),
      Story.reconcile("startup"),
      Story.turnStarts(first, /./),
      Story.runs(first, ["completed", "cancelled", "running"]),
      Story.projection(first, ({ runs }) => {
        assert.isDefined(runs[1]?.delegatedTaskId);
        assert.equal(runs[2]?.delegatedTaskId, runs[1].delegatedTaskId);
      }),
      tasks("completed, delivered", "running, pending"),
      reported("CHECKED", null),
      answers(first, "AGAIN"),
      Story.turnStarts(parent, /AGAIN/),
      ends(parent),
      tasks("completed, delivered", "completed, delivered"),
      reported("CHECKED", "AGAIN"),
    ),
  );

  // Scient sends this one itself, so no message from the parent marks it as a follow-up.
  it.effect(
    "a child that resumes by itself after a usage limit owes its parent a second result",
    () =>
      story(
        settledParent("check"),
        Story.emit(Provider.turnFailed(first, usageLimit)),
        Story.turnStarts(parent, /Usage limit reached/),
        ends(parent),
        recovers(first, "arms"),
        Story.advance("61 minutes"),
        recovers(first, "resumes"),
        Story.turnStarts(first, /Continue where you left off/),
        tasks("failed, delivered", "running, pending"),
        reported(/Usage limit reached/, null),
        waitsFor(1),
        Story.projection(parent, ({ subagents }) => {
          followUp = subagents[1];
          assert.equal(subagents[1]?.childThreadId, subagents[0]?.childThreadId);
        }),
        Story.projection(first, ({ runs }) => assert.equal(runs[1]?.delegatedTaskId, followUp?.id)),
        answers(first, "RESUMED"),
        Story.turnStarts(parent, /RESUMED/),
        ends(parent),
        tasks("failed, delivered", "completed, delivered"),
        reported(/Usage limit reached/, "RESUMED"),
      ),
  );

  it.effect("finished background work reports to the parent; a progress update does not", () =>
    story(
      reportedOnce,
      wake(first, "monitor", "completed", "provider"),
      Story.turnStarts(first),
      answers(first, "MONITOR_DONE"),
      Story.turnStarts(parent, /MONITOR_DONE/),
      ends(parent),
      reported("CHECKED", "MONITOR_DONE"),
      wake(first, "monitor", "updated"),
      Story.turnStarts(first),
      answers(first, "JUST_PROGRESS"),
      tasks("completed, delivered", "completed, delivered"),
      reported("CHECKED", "MONITOR_DONE"),
      Story.projection(first, ({ runs }) => assert.isUndefined(runs[2]?.delegatedTaskId)),
    ),
  );

  /** A delegating agent cancels one task, as task_cancel does. */
  const cancelsTask = (index: number): CommandBuilder => ({
    _tag: "CommandBuilder",
    label: `task_cancel (${index})`,
    threadId: parent,
    build: Effect.fn("Story.cancelTask")(function* (ctx, parentThreadId) {
      const { subagents, runs } = yield* projectionOf(ctx.orchestrator, parentThreadId);
      const { id: taskId, childThreadId } = subagents[index]!;
      yield* ctx.orchestrator
        .cancelDelegatedTask({
          parentThreadId,
          taskId,
          command: {
            type: "thread.stop",
            commandId: ctx.nextCommandId("task-cancel"),
            threadId: childThreadId!,
          },
          stopDescendants: () => Effect.void,
        })
        .pipe(
          Effect.provideService(Orchestrator.DelegatedStopHandledByCaller, childThreadId!),
          Effect.orDie,
        );
      // The step needs a command; reading a task it already cancelled changes nothing.
      return {
        type: "delegated_task.completion-delivery.acknowledge" as const,
        commandId: ctx.nextCommandId("after-cancel"),
        parentThreadId,
        taskId,
        observedByRunId: runs.at(-1)!.id,
      };
    }),
  });

  it.effect.each([
    { outcome: "completed", sent: agent },
    { outcome: "failed", sent: {} },
    { outcome: "interrupted", sent: fromParent },
    { outcome: "stopped with the parent", sent: fromParent },
    { outcome: "cancelled", sent: fromParent },
  ])("a follow-up that is $outcome leaves the first task alone", ({ outcome, sent }) => {
    const closed = outcome === "stopped with the parent" || outcome === "cancelled";
    let original: unknown;
    let run: OrchestrationV2ThreadProjection["runs"][number] | undefined;
    const settle =
      outcome === "completed"
        ? [ends(first)]
        : outcome === "failed"
          ? [Story.emit(Provider.turnFailed(first, { message: "FOLLOW_UP_FAILED" }))]
          : [
              Story.when(
                outcome === "interrupted"
                  ? Thread.interrupt(first)
                  : outcome === "cancelled"
                    ? cancelsTask(1)
                    : Thread.stop(parent),
              ),
              // The parent's own turn is over; Stop still asks for anything it left running.
              ...(outcome === "stopped with the parent"
                ? [
                    Story.call(Provider.interruptTurn, { threadId: parent }),
                    Story.succeed(Provider.interruptTurn),
                  ]
                : []),
              ...Story.turnInterrupts(first),
            ];
    return story(
      reportedOnce,
      Story.projection(parent, (p) => void (original = p.subagents[0])),
      Story.when(Thread.send(first, "again", sent)),
      Story.turnStarts(first, /again/),
      Story.projection(first, ({ runs }) => void (run = runs[1])),
      waitsFor(1),
      Story.emit(Provider.userInputRequest(first, { id: "card", responseMode: "message" })),
      settle,
      ...(closed ? [] : Story.turnStarts(parent)),
      ...(closed ? [] : [ends(parent)]),
      Story.reconcile("startup"),
      Story.projection(parent, ({ subagents }) => {
        assert.deepEqual(subagents[0], original);
        assert.deepEqual<unknown>(
          subagents.slice(1).map((task) => [task.status, task.completionDelivery?.state]),
          [[closed ? "interrupted" : outcome, closed ? "disposed" : "delivered"]],
        );
        assert.equal(subagents[1]?.id, run?.delegatedTaskId);
        assert.equal(subagents[1]?.cancelledRunId, outcome === "cancelled" ? run?.id : undefined);
      }),
      reported("CHECKED", outcome === "failed" ? /FOLLOW_UP_FAILED/ : /./),
      // Only an ended follow-up takes its question with it.
      Story.projection(first, ({ runtimeRequests }) =>
        assert.equal(
          runtimeRequests[0]?.status,
          closed || outcome === "interrupted" ? "resolved" : "pending",
        ),
      ),
    );
  });

  it.effect("a follow-up runs even after the first task was cancelled, one at a time", () =>
    story(
      settledParent("check"),
      Story.when(cancelsTask(0)),
      Story.turnInterrupts(first),
      Story.when(Thread.send(first, "again", fromParent)),
      Story.turnStarts(first, /again/),
      Story.when(Thread.queue(first, "and again", fromParent)),
      Story.emit(Provider.userInputRequest(first, { id: "card", responseMode: "message" })),
      answers(first, "AGAIN"),
      Story.turnStarts(parent, /AGAIN/),
      tasks("interrupted, disposed", "running, pending", "completed, claimed"),
      Story.projection(parent, ({ subagents }) => assert.isNull(subagents[1]?.result)),
      Story.turnStarts(first, /and again/),
      // Cancelling the first task did not take the question its follow-up asked.
      Story.projection(first, ({ runtimeRequests }) =>
        assert.equal(runtimeRequests[0]?.status, "pending"),
      ),
    ),
  );

  it.effect("a failed child reports although its own queued wakes are held", () =>
    story(
      settledParent("check"),
      Story.when(Thread.queue(first, "then this", agent)),
      Story.emit(Provider.turnFailed(first, { message: "Provider failed." })),
      Story.runs(first, ["failed", "queued:held"]),
      Story.turnStarts(parent, /failed/),
      tasks("failed, claimed"),
    ),
  );

  // regression: #52344 the child's process was released under a native subagent it had resumed.
  it.effect.each([
    { runs: "nothing", roster: [], busy: false },
    { runs: "a dev server", roster: [{ taskId: "dev", kind: "command" }], busy: false },
    { runs: "a resumed native subagent", roster: [], busy: true },
  ] as const)("a finished child's process ends unless it still runs work: $runs", (row) =>
    Story.make({
      name: "child-process",
      providers: {
        codex: {
          driver: "codex",
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          backgroundTasksEndWithProcess: true,
          hasPendingBackgroundWork: Effect.succeed(row.busy),
        },
      },
    })(
      settledParent("check"),
      ...(row.roster.length === 0 ? [] : [Story.emit(Provider.backgroundTasks(first, row.roster))]),
      answers(first, "CHECKED"),
      Story.turnStarts(parent, /CHECKED/),
      Story.projection(first, ({ providerSessions }) =>
        assert.lengthOf(providerSessions, row.runs === "nothing" ? 0 : 1),
      ),
      // The result travels as a message, not as a handoff of the child's history.
      Story.projection(parent, (p) => {
        assert.isEmpty(p.contextHandoffs);
        assert.deepEqual(
          p.contextTransfers.map((transfer) => transfer.type),
          ["subagent_spawn", "subagent_result"],
        );
      }),
    ),
  );

  it.effect("a child a restart cut reports that it ended when it will not continue", () =>
    Story.make({ name: "restart-without-continuing", continueThreadsAfterServerUpdate: false })(
      settledParent("check"),
      Story.reconcile("startup"),
      Story.runs(first, ["cancelled"]),
      Story.call(Provider.startTurn, { threadId: parent }),
      tasks("cancelled, claimed"),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(parent)),
    ),
  );

  it.effect("a restart does not continue a child whose parent's Stop it cut short", () =>
    Story.make({ name: "restart-after-stop", continueThreadsAfterServerUpdate: true })(
      Story.runningTurn(parent, "delegate"),
      delegates(parent, "check", first),
      Story.when(Thread.stop(parent)),
      Story.call(Provider.interruptTurn, { threadId: parent }),
      // The server goes down before the Stop reached the child.
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.runs(first, ["cancelled"]),
      tasks("cancelled, disposed"),
    ),
  );
});
