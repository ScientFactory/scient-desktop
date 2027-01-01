import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import type { Step } from "../testkit/story/Step.ts";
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
/** What keeps an idle parent shown as working. */
const waitsFor = (kinds: ReadonlyArray<string>) =>
  Story.shell(parent, (shell) =>
    assert.deepEqual(
      (shell.pendingBackgroundTasks ?? []).map((task) => task.kind),
      kinds,
    ),
  );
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
      ends(parent),
      Story.turnStarts(parent, /BUILT/),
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
      Story.succeed(Provider.steerTurn),
      Story.call(Provider.steerTurn, {
        threadId: parent,
        text: /b{10000}[^]*\[completed\] in child thread[^]*Use task_status with taskId/,
      }),
      Story.projection(parent, ({ messages }) =>
        assert.notInclude(messages.at(-1)?.text, long("c")),
      ),
      Story.succeed(Provider.steerTurn),
      tasks("completed, delivered", "completed, delivered", "completed, delivered"),
      Story.when(Thread.acknowledgeDelegated(parent, third)),
      tasks("completed, delivered", "completed, delivered", "completed, acknowledged"),
    );
  });

  /** The connection closes after the provider queued these steers and before it read them. */
  const dropped = (count: number): ReadonlyArray<Step> => {
    const interrupted = Provider.turnInterrupted(parent);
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
      Story.emit({
        ...interrupted,
        label: "connection closed",
        build: (turn, ctx) =>
          Effect.map(interrupted.build(turn, ctx), (built) => ({
            ...built,
            events: built.events.map((event) =>
              event.type === "turn.terminal"
                ? { ...event, threadDisposition: "broken" as const }
                : event,
            ),
          })),
      }),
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
      dropped(2),
      Story.turnStarts(parent, /RESULT_ONE[^]*RESULT_TWO/),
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
      Story.projection(parent, (p) =>
        assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null),
      ),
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
      Story.when(Thread.stop(parent)),
      Story.call(Provider.interruptTurn, { threadId: parent }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.noWait(Provider.steerUpdated(parent, { status: "cancelled" }))),
      Story.emit(Provider.turnInterrupted(parent)),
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
      Story.turnStarts(parent, /RESULT_ONE/),
      Story.when(Thread.restart(parent, "instead")),
      Story.turnInterrupts(parent),
      Story.turnStarts(parent, /instead$/),
      Story.when(Thread.queue(parent, "follow-up")),
      ends(parent),
      Story.turnStarts(parent, "follow-up"),
      ends(parent),
      tasks("completed, delivered", "running, open"),
      answers(second, "RESULT_TWO"),
      Story.turnStarts(parent, /RESULT_TWO/),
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
        Story.turnInterrupts(parent),
        ...(finishes === "after" ? sibling : []),
        Story.turnStarts(parent, /RESULT_TWO/),
        ends(parent),
        // Recovery offers every open delivery again; it must not wake the parent twice.
        Story.reconcile("startup"),
        Story.resumeQueuedRuns(),
        tasks("completed, disposed", "completed, delivered"),
        Story.runs(parent, ["completed", "interrupted", "completed"]),
      );
    },
  );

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
        Story.runs(parent, ["completed", "interrupted"]),
      ),
  );

  it.effect("for each task in turn while the idle parent shows what it still waits for", () =>
    Story.make({ name: "idle-parent" })(
      Story.runningTurn(parent, "delegate"),
      delegates(parent, "one", first),
      delegates(parent, "two", second),
      ends(parent),
      waitsFor(["subagent", "subagent"]),
      answers(first, "RESULT_ONE"),
      // The wake fails before the provider took its prompt, so it is tried again later.
      Story.call(Provider.startTurn, { threadId: parent, text: /RESULT_ONE/ }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(parent)),
      Story.emit(Provider.turnFailed(parent, { message: "Overloaded", promptDropped: true })),
      waitsFor(["subagent", "subagent"]),
      Story.advance("1 minute"),
      Story.turnStarts(parent, /RESULT_ONE/),
      ends(parent),
      waitsFor(["subagent"]),
      answers(second, "RESULT_TWO"),
      Story.turnStarts(parent, /RESULT_TWO/),
      ends(parent),
      waitsFor([]),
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
      wake(first, "command", "completed"),
      Story.turnStarts(first),
      Story.emit(Provider.backgroundTasks(first, [])),
      answers(first, "FINAL"),
      Story.turnStarts(parent, /FINAL/),
      ends(parent),
      tasks("completed, delivered", "completed, delivered"),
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
      wake(first, "monitor", "updated"),
      Story.turnStarts(first),
      answers(first, "JUST_PROGRESS"),
      tasks("completed, delivered", "completed, delivered"),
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
      waitsFor(["subagent"]),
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
        assert.equal(subagents[1]?.cancelledRunId !== undefined, outcome === "cancelled");
      }),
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
      answers(first, "AGAIN"),
      Story.turnStarts(parent, /AGAIN/),
      tasks("interrupted, disposed", "running, pending", "completed, claimed"),
      Story.turnStarts(first, /and again/),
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
        assert.lengthOf(
          p.contextTransfers.filter((transfer) => transfer.type === "subagent_result"),
          1,
        );
      }),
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
