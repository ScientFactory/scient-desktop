import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  NodeId,
  type RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Notification,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { reportsGoal, waitingMessages } from "../testkit/story/ScientStory.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import { type CommandBuilder, projectionOf } from "../testkit/story/ThreadCommands.ts";

const thread = Thread.ref("queue");
const agent = { createdBy: "agent", creationSource: "mcp" } as const;

const queue = (expected: Parameters<typeof waitingMessages>[1]) =>
  waitingMessages(thread, expected);

/** Whether the transcript records a request to stop each run, in run order. */
const stopsRequested = (...expected: ReadonlyArray<boolean>) =>
  Story.projection(thread, ({ runs, turnItems }) =>
    assert.deepEqual(
      runs
        .filter((run) => run.status !== "queued")
        .map((run) =>
          turnItems.some((item) => item.type === "run_interrupt_request" && item.runId === run.id),
        ),
      expected,
    ),
  );

describe("Spec: what Stop holds and who releases it", () => {
  const story = Story.make({ name: "stop-holds-sends" });

  it.effect("a send during Stop joins the held queue until Resume", () =>
    story(
      Story.runningTurn(thread, "first"),
      Story.when(Thread.queue(thread, "queued")),
      Story.when(Thread.interrupt(thread, { holdQueue: true })),
      Story.call(Provider.interruptTurn, { threadId: thread }),

      // The provider has not stopped yet, so none of these starts a run of its own.
      Story.when(Thread.send(thread, "sent", { deliveryIntent: "auto" })),
      Story.when(Thread.send(thread, "from an agent", { ...agent, deliveryIntent: "auto" })),
      Story.when(Thread.queue(thread, "wake", { createdBy: "agent", creationSource: "provider" })),
      queue([
        ["queued", true],
        ["sent", true],
        ["from an agent", true],
        ["wake", true],
      ]),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.resumeQueuedRuns(),
      queue([
        ["queued", true],
        ["sent", true],
        ["from an agent", true],
        ["wake", true],
      ]),

      Story.when(Thread.resumeQueue(thread)),
      ...[/^queued$/, /^sent$/, /from an agent$/, /wake$/].flatMap((text) => [
        ...Story.turnStarts(thread, text),
        Story.emit(Provider.turnCompleted(thread)),
      ]),
      Story.runs(thread, ["interrupted", "completed", "completed", "completed", "completed"]),
    ),
  );

  it.effect("only the user's own message releases the queue they stopped", () =>
    story(
      Story.runningTurn(thread, "first"),
      Story.when(Thread.queue(thread, "queued")),
      Story.when(Thread.stop(thread)),
      Story.turnInterrupts(thread),
      // An agent's message starts on the idle thread, but the hold is the user's.
      Story.when(Thread.send(thread, "nudge", agent)),
      Story.turnStarts(thread, /nudge/),
      Story.runs(thread, ["interrupted", "queued:held", "running"]),
      Story.emit(Provider.turnCompleted(thread)),
      // The user made the task, but its run is not the user coming back.
      Story.when(
        Thread.send(thread, "nightly", { scheduledTaskId: ScheduledTaskId.make("task:nightly") }),
      ),
      Story.turnStarts(thread, /nightly/),
      Story.runs(thread, ["interrupted", "queued:held", "completed", "running"]),
      Story.emit(Provider.turnCompleted(thread)),
      // A wake that queues behind the user's own message is not held by the old Stop.
      Story.when(Thread.send(thread, "back")),
      Story.turnStarts(thread, "back"),
      Story.when(Thread.queue(thread, "task finished", agent)),
      Story.runs(thread, ["interrupted", "queued", "completed", "completed", "running", "queued"]),
    ),
  );

  it.effect.each(["thread.stop", "run.interrupt"] as const)(
    "%s cancels a buffered provider wake and holds what must still be delivered",
    (type) => {
      const notice = (creationSource: "provider" | "server") =>
        Thread.queue(thread, `${creationSource} notice`, {
          createdBy: "agent",
          creationSource,
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: "Background activity updated",
          },
        });
      return story(
        Story.runningTurn(thread, "first"),
        Story.when(Thread.queue(thread, "follow-up"), notice("provider"), notice("server")),
        Story.when(
          type === "thread.stop"
            ? Thread.stop(thread)
            : Thread.interrupt(thread, { holdQueue: true }),
        ),
        Story.turnInterrupts(thread),
        Story.projection(thread, ({ runs, messages, attempts, nodes }) => {
          const rows = runs.map((run) => [
            messages.find((message) => message.id === run.userMessageId)?.text,
            run.status,
            run.queueHeld === true,
          ]);
          assert.sameDeepMembers(rows, [
            ["first", "interrupted", false],
            ["follow-up", "queued", true],
            ["provider notice", "cancelled", false],
            ["server notice", "queued", true],
          ]);
          const cancelled = runs.find((run) => run.status === "cancelled")!;
          assert.deepEqual(
            [
              attempts.find((attempt) => attempt.runId === cancelled.id)?.status,
              nodes.find((node) => node.id === cancelled.rootNodeId)?.status,
            ],
            ["cancelled", "cancelled"],
          );
        }),
      );
    },
  );

  it.effect("Send now on a waiting message is refused while a turn runs", () => {
    let before: OrchestrationV2ThreadProjection["runs"] | undefined;
    return story(
      Story.runningTurn(thread, "first"),
      Story.when(Thread.queue(thread, "queued")),
      Story.projection(thread, ({ runs }) => void (before = runs)),
      Story.when(Thread.startQueued(thread)),
      Story.rejected("OrchestratorDispatchError", /only be sent now while the thread is stopped/),
      Story.projection(thread, ({ runs }) => assert.deepEqual(runs, before)),
      queue([["queued", false]]),
      Story.runs(thread, ["running", "queued"]),
    );
  });

  it.effect.each([
    { text: "/context", again: /Commands can't be sent into a running turn; it will run next/ },
    { text: "list it using $own", again: /will run when the turn ends/ },
  ])("sending $text into a running turn moves it first, then says it runs next", (row) =>
    Story.make({
      name: "own-turn-promoted",
      providers: {
        codex: {
          driver: "codex",
          needsOwnTurn: ({ text }) => Effect.succeed(text.includes("$own")),
        },
      },
    })(
      Story.runningTurn(thread, "first"),
      Story.when(Thread.queue(thread, "queued"), Thread.queue(thread, row.text)),
      Story.when(Thread.promoteQueued(thread, 1)),
      queue([
        [row.text, false],
        ["queued", false],
      ]),
      Story.when(Thread.promoteQueued(thread, 0)),
      Story.rejected("OrchestratorDispatchError", row.again),
      queue([
        [row.text, false],
        ["queued", false],
      ]),
      stopsRequested(false),
      Story.runs(thread, ["running", "queued", "queued"]),
    ),
  );

  // A stale button must not release or start its neighbors once its own message has gone.
  it.effect("Send now starts its held message once; pressed again, it changes nothing", () => {
    let selected: RunId | undefined;
    let queued: OrchestrationV2ThreadProjection["runs"] = [];
    let before: OrchestrationV2ThreadProjection | undefined;
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "selected-model",
      options: [{ id: "effort", value: "high" }],
    };
    const sendNow = (commandId: string): CommandBuilder => ({
      _tag: "CommandBuilder",
      label: `queued-run.start (${commandId})`,
      threadId: thread,
      build: (_, threadId) =>
        Effect.sync(() => ({
          type: "queued-run.start" as const,
          commandId: CommandId.make(commandId),
          threadId,
          runId: selected!,
        })),
    });
    const unchanged = Story.projection(thread, (p) => assert.deepEqual(p, before));
    return story(
      Story.runningTurn(thread, "first"),
      Story.when(
        Thread.queue(thread, "earlier"),
        Thread.queue(thread, "selected", { modelSelection }),
      ),
      Story.when(Thread.queue(thread, "later")),
      Story.when(Thread.stop(thread)),
      Story.turnInterrupts(thread),
      queue([
        ["earlier", true],
        ["selected", true],
        ["later", true],
      ]),
      Story.projection(thread, ({ runs }) => {
        queued = runs.slice(1);
        selected = queued[1]?.id;
      }),
      Story.when(sendNow("send")),
      Story.call(Provider.startTurn, { threadId: thread, text: "selected" }),
      {
        _tag: "Answer",
        op: Provider.startTurn,
        summary: "ok, for the selected run and message, on its own model",
        answer: (calls) =>
          calls.answer(Provider.startTurn, (call) => {
            assert.deepEqual<unknown>(
              [call.runId, call.messageId, call.raw.modelSelection],
              [selected, queued[1]?.userMessageId, modelSelection],
            );
            return Exit.succeed(undefined);
          }),
      },
      Story.emit(Provider.turnRunning(thread)),
      Story.projection(thread, (p) => {
        before = p;
        assert.deepEqual(
          p.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
          [queued[0]?.userMessageId, queued[2]?.userMessageId],
        );
        assert.equal(p.runs.find((run) => run.status === "running")?.id, selected);
        assert.equal(p.messages.find(({ text }) => text === "selected")?.runId, selected);
        assert.lengthOf(p.messages, 4);
      }),
      queue([
        ["earlier", false],
        ["later", false],
      ]),
      Story.when(sendNow("send")),
      unchanged,
      Story.when(sendNow("send again")),
      Story.rejected("OrchestratorDispatchError", /only be sent now while the thread is stopped/),
      unchanged,
      // The same once nothing runs, with the neighbors held again.
      Story.when(Thread.stop(thread)),
      Story.turnInterrupts(thread),
      Story.projection(thread, (p) => void (before = p)),
      Story.when(sendNow("send")),
      unchanged,
      Story.when(sendNow("send once more")),
      Story.rejected("OrchestratorDispatchError", /only be sent now while the thread is stopped/),
      unchanged,
      queue([
        ["earlier", true],
        ["later", true],
      ]),
    );
  });
});

describe("Spec: a turn stopped to run a command leaves the rest of the queue going", () => {
  const goals = (nativeGoals: boolean | undefined) =>
    Story.make({
      name: "goal-stops-turn",
      providers: {
        agent: {
          driver: nativeGoals === undefined ? "codex" : "opencode",
          ...(nativeGoals === undefined
            ? {}
            : { capabilities: { turns: { supportsNativeGoals: nativeGoals } } }),
        },
      },
    });

  it.effect.each([undefined, true, false])(
    "/goal stops the running turn only with native goals (%s)",
    (nativeGoals) =>
      goals(nativeGoals)(
        Story.runningTurn(thread, "first"),
        Story.when(Thread.queue(thread, "queued")),
        Story.when(Thread.send(thread, "/goal all tests pass", { deliveryIntent: "auto" })),
        ...(nativeGoals === false
          ? [
              queue([
                ["queued", false],
                ["/goal all tests pass", false],
              ]),
              Story.runs(thread, ["running", "queued", "queued"]),
              stopsRequested(false),
            ]
          : [
              ...Story.turnInterrupts(thread),
              ...Story.turnStarts(thread, "/goal all tests pass"),
              queue([["queued", false]]),
              stopsRequested(true, false),
              Story.emit(Provider.turnCompleted(thread)),
              ...Story.turnStarts(thread, "queued"),
            ]),
      ),
  );

  it.effect("/goal clear stops the turn its goal is driving", () =>
    goals(undefined)(
      Story.runningTurn(thread, "first"),
      Story.emit(reportsGoal(thread, "active")),
      Story.when(Thread.send(thread, "/goal clear", { deliveryIntent: "auto" })),
      Story.turnInterrupts(thread),
      Story.turnStarts(thread, "/goal clear"),
      Story.runs(thread, ["interrupted", "running"]),
      stopsRequested(true, false),
    ),
  );

  it.effect("a restart on a provider that can only stop runs next, then the queue", () =>
    Story.make({
      name: "restart-by-stopping",
      providers: {
        codex: { capabilities: { turns: { supportsSteeringByInterruptRestart: false } } },
      },
    })(
      Story.runningTurn(thread, "first"),
      Story.when(Thread.queue(thread, "queued")),
      Story.when(
        Thread.restart(thread, "instead", { createdBy: "agent", creationSource: "server" }),
      ),
      Story.turnInterrupts(thread),
      Story.turnStarts(thread, "instead"),
      queue([["queued", false]]),
      stopsRequested(true, false),
      Story.emit(Provider.turnCompleted(thread)),
      Story.turnStarts(thread, "queued"),
      Story.runs(thread, ["interrupted", "completed", "running"]),
    ),
  );

  const compacting = [
    ...Story.runningTurn(thread, "first"),
    Story.emit(Provider.turnCompleted(thread)),
    Story.when(Thread.send(thread, "/compact")),
    Story.call(Provider.compactThread, { threadId: thread }),
    Story.succeed(Provider.compactThread),
    Story.emit(Provider.turnRunning(thread)),
  ];

  it.effect("Send now into a compaction skips it, then the queue goes on", () =>
    Story.make({ name: "skip-compaction" })(
      ...compacting,
      Story.when(Thread.queue(thread, "queued"), Thread.queue(thread, "next")),
      Story.when(Thread.promoteQueued(thread, 1)),
      Story.turnInterrupts(thread),
      Story.turnStarts(thread, "next"),
      queue([["queued", false]]),
      stopsRequested(false, true, false),
      Story.emit(Provider.turnCompleted(thread)),
      Story.turnStarts(thread, "queued"),
    ),
  );

  // regression: #39404 a later agent message steered ahead of one queued behind /compact.
  it.effect("an agent's messages queued behind /compact arrive in the order it sent them", () => {
    const from = { ...agent, deliveryIntent: "auto", senderThreadId: Thread.ref("lead") } as const;
    return Story.make({ name: "agent-order-after-compact" })(
      ...compacting,
      Story.when(Thread.steer(thread, "ALPHA", from)),
      Story.when(Thread.steer(thread, "BRAVO", from)),
      Story.runs(thread, ["completed", "running", "queued", "queued"]),
      Story.emit(Provider.turnCompleted(thread)),
      Story.turnStarts(thread, /ALPHA$/),
      // No steer call: CHARLIE waits behind BRAVO.
      Story.when(Thread.steer(thread, "CHARLIE", from)),
      Story.emit(Provider.turnCompleted(thread)),
      Story.turnStarts(thread, /BRAVO$/),
      Story.emit(Provider.turnCompleted(thread)),
      Story.turnStarts(thread, /CHARLIE$/),
    );
  });
});

describe("Spec: which notices join a running turn", () => {
  const codex = ProviderInstanceId.make("codex");
  const picked = {
    instanceId: codex,
    model: "picked-model",
    options: [{ id: "effort", value: "xhigh" }],
  };
  const pick = [
    Story.when(Thread.setModel(thread, picked)),
    Story.call(Provider.applyModelSelection, { threadId: thread, model: picked.model }),
    Story.succeed(Provider.applyModelSelection),
  ];
  const pullRequest = {
    host: "github.com",
    repository: "pingdotgg/t3code",
    number: 1,
  } as const;
  const notice = (text: string, source: OrchestrationV2Notification["source"]) =>
    Thread.queue(thread, `${text}\nexit 0: built 12 files`, {
      createdBy: "agent",
      creationSource: "server",
      notification: { source, outcome: "updated", summary: text },
    });
  const asked = {
    kind: "delegated_task",
    taskIds: [NodeId.make("task:question")],
    childThreadId: ThreadId.make("thread:question-child"),
  } as const;
  const question = (text: string) => notice(text, asked);
  const watched = [
    Story.when(Thread.watchPr(thread, 1)),
    Story.when({
      _tag: "CommandBuilder",
      label: "pull request checks passed",
      threadId: thread,
      build: Effect.fn("Story.syncWatch")(function* (ctx, threadId) {
        const { thread: row } = yield* projectionOf(ctx.orchestrator, threadId);
        const link = row.pullRequests?.[0];
        assert.isDefined(link?.watch);
        return {
          type: "thread.pull-request-watch.sync" as const,
          commandId: ctx.nextCommandId("watch-sync"),
          threadId,
          ...pullRequest,
          startedAt: link.watch.startedAt,
          watch: link.watch,
          wake: {
            messageId: ctx.nextMessageId("watch-wake"),
            text: "Checks passed",
            notification: {
              source: { kind: "monitor" as const },
              outcome: "updated" as const,
              summary: "Checks passed",
            },
          },
        };
      }),
    }),
  ];
  const rows = [
    { notice: "a task's question", working: false, joins: true, text: "Question" },
    { notice: "a question naming a command", working: false, joins: false, text: "/review ready" },
    { notice: "a finished command", working: true, joins: true, text: "Command finished" },
    { notice: "a finished command", working: false, joins: false, text: "Command finished" },
    { notice: "a watched pull request", working: true, joins: true, text: "Checks passed" },
    { notice: "a watched pull request", working: false, joins: false, text: "Checks passed" },
  ] as const;

  it.effect.each(rows)("$notice joins the turn: $joins (working toward a goal: $working)", (row) =>
    Story.make({ name: "notice-joins-turn" })(
      Story.runningTurn(thread, "first"),
      // The model picked for later turns neither keeps a notice out nor is changed by it.
      pick,
      ...(row.working ? [Story.emit(reportsGoal(thread, "active"))] : []),
      ...(row.notice === "a watched pull request"
        ? watched
        : [
            Story.when(
              row.notice === "a finished command"
                ? notice(row.text, { kind: "command" })
                : question(row.text),
            ),
          ]),
      ...(row.joins
        ? [
            Story.call(Provider.steerTurn, {
              threadId: thread,
              text:
                row.notice === "a watched pull request"
                  ? row.text
                  : `${row.text}\nexit 0: built 12 files`,
            }),
            Story.succeed(Provider.steerTurn),
            Story.runs(thread, ["running"]),
          ]
        : [Story.runs(thread, ["running", "queued"])]),
      Story.projection(thread, ({ thread: kept, messages, runs }) => {
        const message = messages.at(-1);
        const watch = kept.pullRequests?.[0]?.watch;
        const source =
          row.notice === "a watched pull request"
            ? {
                kind: "monitor",
                pullRequest: {
                  ...pullRequest,
                  watchStartedAt: watch?.startedAt,
                  headSha: watch?.headSha,
                },
              }
            : row.notice === "a finished command"
              ? { kind: "command" }
              : asked;
        assert.deepEqual<unknown>(message?.notification, {
          source,
          outcome: "updated",
          summary: row.text,
        });
        if (row.joins) assert.equal(message?.runId, runs[0]?.id);
        assert.deepEqual(kept.modelSelection, picked);
      }),
    ),
  );

  it.effect("a question that misses the turn starts the next one on the model picked since", () =>
    Story.make({ name: "question-misses-turn" })(
      Story.runningTurn(thread, "first"),
      pick,
      Story.when(question("Question")),
      Story.call(Provider.steerTurn, { threadId: thread }),
      Story.emit(Provider.turnCompleted(thread)),
      Story.fail(Provider.steerTurn, Provider.steerError("turn already completed")),
      Story.turnStarts(thread, /^Question/, { model: picked.model }),
      Story.projection(thread, ({ thread: row, runs, messages, turnItems }) => {
        assert.deepEqual(row.modelSelection, picked);
        assert.deepEqual(runs[1]?.modelSelection, picked);
        assert.lengthOf(messages, 2);
        assert.equal(messages[1]?.runId, runs[1]?.id);
        assert.lengthOf(
          turnItems.filter((item) => item.type === "notification"),
          1,
        );
      }),
    ),
  );
});
