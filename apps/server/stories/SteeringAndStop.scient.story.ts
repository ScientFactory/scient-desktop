import * as NodeAssert from "node:assert/strict";
import { describe, it } from "@effect/vitest";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import { ScheduledTaskId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import { Quiescence } from "@t3tools/shared/Quiescence";
import { ProviderAdapterInterruptTimeoutError } from "@t3tools/provider-core/server/ProviderAdapter";
import type { BuiltProviderEvents } from "../testkit/story/ProviderEvents.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { CommandBuilder } from "../testkit/story/ThreadCommands.ts";

/** The composer's mode switch: later sends run under it unless they name their own. */
const setInteractionMode = (
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode,
): CommandBuilder => ({
  _tag: "CommandBuilder",
  label: `thread.interaction-mode.set (${interactionMode})`,
  threadId,
  build: (ctx, tid) =>
    Effect.succeed({
      type: "thread.interaction-mode.set",
      commandId: ctx.nextCommandId("interaction-mode"),
      threadId: tid,
      interactionMode,
    }),
});

const rename = (threadId: ThreadId, title: string): CommandBuilder => ({
  _tag: "CommandBuilder",
  label: `thread.metadata.update (${title})`,
  threadId,
  build: (ctx, tid) =>
    Effect.succeed({
      type: "thread.metadata.update",
      commandId: ctx.nextCommandId("rename"),
      threadId: tid,
      title,
    }),
});

const scheduled = {
  scheduledTaskId: ScheduledTaskId.make("task:watchdog"),
  deliveryIntent: "auto",
  creationSource: "mcp",
} as const;

describe("Spec: scheduled steer-or-start sends under Scient's run modes", () => {
  const story = Story.make({ name: "scheduled-steer-modes" });

  it.effect("a scheduled steer that would restart the turn under other modes stays queued", () => {
    const t1 = Thread.ref("scheduled-steer-mode-change");
    return story(
      Story.runningTurn(t1, "coordinate"),
      // The person switched the composer to Plan while the default-mode turn runs.
      Story.when(setInteractionMode(t1, "plan")),

      // regression: the steer ran under Plan, so Scient restarted the turn it was to join.
      Story.when(Thread.steer(t1, "check on the subagents", scheduled)),
      Story.runs(t1, ["running", "queued"]),

      // The next occurrence's retry leaves the copy queued: it captured Plan too.
      Story.when(Thread.promoteQueued(t1, 0, { unattended: true })),
      Story.rejected("OrchestratorDispatchError", /stays queued/),
      Story.runs(t1, ["running", "queued"]),

      // Back on the turn's modes, a scheduled steer joins the running turn as is.
      Story.when(setInteractionMode(t1, "default")),
      Story.when(Thread.steer(t1, "check again", scheduled)),
      Story.call(Provider.steerTurn, { threadId: t1 }),
      Story.succeed(Provider.steerTurn),
      Story.runs(t1, ["running", "queued"]),
    );
  });

  it.effect("a scheduled task's promotion never cancels a copy queued under other modes", () => {
    const t1 = Thread.ref("scheduled-promotion-mode-change");
    return story(
      Story.runningTurn(t1, "coordinate"),
      Story.when(setInteractionMode(t1, "plan")),
      Story.when(
        Thread.queue(t1, "check on the subagents", {
          scheduledTaskId: scheduled.scheduledTaskId,
          creationSource: "mcp",
        }),
      ),
      Story.runs(t1, ["running", "queued"]),

      // regression: the promotion cancelled the queued run, then restarted the turn under Plan.
      Story.when(Thread.promoteQueued(t1, 0, { unattended: true })),
      Story.rejected("OrchestratorDispatchError", /stays queued/),
      Story.runs(t1, ["running", "queued"]),
    );
  });
});

const failStop = (outcome: "already stopped" | "unresponsive") =>
  Story.fail(
    Provider.interruptTurn,
    outcome === "already stopped"
      ? Provider.interruptError("Turn is not active.")
      : (call) =>
          new ProviderAdapterInterruptTimeoutError({
            driver: call.driver,
            providerThreadId: call.providerThreadId,
            providerTurnId: call.providerTurnId,
            timeoutMs: 10_000,
          }),
  );

describe("Spec: Stop between native acceptance and the first turn receipt", () => {
  const story = Story.make({ name: "stop-after-acceptance" });
  const thread = Thread.ref("stop-after-acceptance");
  const stopCall = Story.call(Provider.interruptTurn, {
    threadId: thread,
    requestRuntimeRestart: true,
  });
  const acceptedStop = (turn: "first" | "second") => [
    Story.when(Thread.send(thread, turn)),
    Story.call(Provider.startTurn, { threadId: thread, text: turn }),
    Story.succeed(Provider.startTurn),
    Story.when(Thread.stop(thread)),
    Story.runs(thread, turn === "first" ? ["running"] : ["completed", "running"]),
    Story.emit(Provider.turnRunning(thread)),
    stopCall,
  ];
  const lateReceipt = [Story.when(Thread.create(thread)), ...acceptedStop("first")];

  it.effect.each(["success", "failure", "timeout", "late", "uncached"] as const)(
    "settles an earlier command only after adapter confirmation (%s)",
    (response) => {
      const retry = Story.tag("retry", Provider.interruptTurn);
      const stillRunning = Story.projection(thread, (p) => {
        NodeAssert.strictEqual(
          p.turnItems.find((item) => item.id === "cmd:previous")?.status,
          "running",
        );
      });
      const failed = Story.fail(
        Provider.interruptTurn,
        Provider.interruptError("immediate Stop failed"),
      );
      const retryCall = Story.call(retry, { threadId: thread, requestRuntimeRestart: true });
      const successfulRetry = [retryCall, stillRunning, Story.succeed(retry)];
      const responses = {
        success: [Story.succeed(Provider.interruptTurn)],
        failure: [
          failed,
          retryCall,
          stillRunning,
          Story.fail(retry, Provider.interruptError("durable Stop failed")),
          stillRunning,
          Story.advance("1 second"),
          ...successfulRetry,
        ],
        timeout: [
          Story.advance("2 seconds"),
          ...successfulRetry,
          Story.succeed(Provider.interruptTurn),
        ],
        late: [
          Story.advance("2 seconds"),
          retryCall,
          Story.fail(retry, Provider.interruptError("durable Stop failed")),
          stillRunning,
          Story.succeed(Provider.interruptTurn),
          Story.advance("1 second"),
        ],
        uncached: successfulRetry,
      };
      return story(
        Story.runningTurn(thread, "first"),
        Story.emit(Provider.commandItem(thread, { id: "cmd:previous", command: "vp dev" })),
        Story.emit(Provider.turnCompleted(thread)),
        ...acceptedStop("second"),
        ...(response === "uncached" ? [failed] : []),
        Story.emit(Provider.turnInterrupted(thread)),
        Story.advance("1 second"),
        stillRunning,
        ...responses[response],
        Story.runs(thread, ["completed", "interrupted"]),
        Story.projection(thread, (p) => {
          NodeAssert.strictEqual(p.runs[0]?.providerThreadId, p.runs[1]?.providerThreadId);
          NodeAssert.strictEqual(
            p.turnItems.find((item) => item.id === "cmd:previous")?.status,
            "interrupted",
          );
        }),
      );
    },
  );

  it.effect.each(["already stopped", "unresponsive"] as const)(
    "uses ordinary Stop handling when the accepted turn is %s",
    (outcome) =>
      story(
        ...lateReceipt,
        Story.fail(Provider.interruptTurn, Provider.interruptError("temporary failure")),
        Story.advance("1 second"),
        stopCall,
        failStop(outcome),
        Story.advance("1 second"),
        Story.runs(thread, [outcome === "already stopped" ? "interrupted" : "running"]),
        Story.projection(thread, ({ turnItems }) =>
          NodeAssert.strictEqual(
            turnItems.some(
              (item) => item.type === "run_interrupt_request" && item.unresponsiveAt !== undefined,
            ),
            outcome === "unresponsive",
          ),
        ),
      ),
  );

  it.effect.each(["success", "failure", "retry", "roster"] as const)(
    "a queued follow-up waits for earlier work after the accepted turn ends (%s)",
    (response) => {
      const failed = Story.fail(
        Provider.interruptTurn,
        Provider.interruptError("temporary failure"),
      );
      return story(
        Story.runningTurn(thread, "build"),
        ...(response === "roster"
          ? [
              Story.emit(
                Provider.backgroundTasks(thread, [{ taskId: "review", kind: "subagent" }]),
              ),
              Story.emit(Provider.turnCompleted(thread, { childTurnsContinue: true })),
            ]
          : [
              Story.emit(Provider.commandItem(thread, { id: "build", command: "vp build" })),
              Story.emit(Provider.turnCompleted(thread)),
            ]),
        ...acceptedStop("second"),
        Story.emit(Provider.turnInterrupted(thread)),
        Story.advance("1 second"),
        ...(response === "retry" ? [failed, stopCall, failed] : []),
        Story.when(Thread.send(thread, "next")),
        Story.runs(thread, ["completed", "interrupted", "starting"]),
        ...(response === "roster"
          ? [
              Story.projection(thread, ({ providerThreads }) =>
                NodeAssert.strictEqual(providerThreads[0]?.pendingBackgroundTasks?.length, 1),
              ),
            ]
          : []),
        ...(response === "failure" || response === "roster" ? [failed, stopCall] : []),
        ...(response === "retry" ? [Story.advance("1 second"), stopCall] : []),
        Story.succeed(Provider.interruptTurn),
        Story.turnStarts(thread, /next$/),
        response === "roster"
          ? Story.projection(thread, ({ providerThreads }) =>
              NodeAssert.deepStrictEqual(providerThreads[0]?.pendingBackgroundTasks, []),
            )
          : Story.projection(thread, ({ turnItems }) =>
              NodeAssert.strictEqual(
                turnItems.find((item) => item.id === "build")?.status,
                "interrupted",
              ),
            ),
        Story.emit(Provider.turnCompleted(thread)),
      );
    },
  );

  it.effect("cancelling an unstarted follow-up preserves the earlier Stop retry", () =>
    story(
      Story.runningTurn(thread, "build"),
      Story.emit(Provider.commandItem(thread, { id: "build", command: "vp build" })),
      Story.emit(Provider.turnCompleted(thread)),
      ...acceptedStop("second"),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.advance("1 second"),
      Story.when(Thread.send(thread, "follow-up")),
      Story.runs(thread, ["completed", "interrupted", "starting"]),
      Story.when(Thread.interrupt(thread)),
      Story.runs(thread, ["completed", "interrupted", "interrupted"]),
      Story.projection(thread, ({ runs, turnItems }) => {
        NodeAssert.strictEqual(runs[2]?.startedAt, null);
        NodeAssert.strictEqual(turnItems.find((item) => item.id === "build")?.status, "running");
      }),
      Story.fail(Provider.interruptTurn, Provider.interruptError("immediate Stop failed")),
      stopCall,
      Story.succeed(Provider.interruptTurn),
      Story.projection(thread, ({ turnItems }) =>
        NodeAssert.strictEqual(
          turnItems.find((item) => item.id === "build")?.status,
          "interrupted",
        ),
      ),
    ),
  );

  it.effect("does not retry a late Stop against a replacement run", () =>
    story(
      ...lateReceipt,
      Story.emit(Provider.turnInterrupted(thread)),
      Story.advance("1 second"),
      Story.when(Thread.send(thread, "replacement")),
      Story.runs(thread, ["interrupted", "starting"]),
      Story.fail(Provider.interruptTurn, Provider.interruptError("immediate Stop failed")),
      Story.turnStarts(thread, "replacement"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["interrupted", "completed"]),
    ),
  );

  it.effect("sends one interrupt even when the outbox retries before the provider answers", () =>
    story(
      ...lateReceipt,
      Story.emit(Provider.commandItem(thread, { id: "cmd:late", command: "vp dev" })),
      Story.advance("1 second"),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.runs(thread, ["interrupted"]),
      Story.projection(thread, (p) => {
        NodeAssert.strictEqual(
          p.turnItems.find((item) => item.id === "cmd:late")?.status,
          "interrupted",
        );
      }),
      Story.when(Thread.send(thread, "next")),
      Story.turnStarts(thread, "next"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["interrupted", "completed"]),
    ),
  );

  it.effect.each(["interrupted", "completed", "failed"] as const)(
    "reconciles background work after a native %s receipt before retry",
    (status) =>
      story(
        ...lateReceipt,
        Story.emit(Provider.commandItem(thread, { id: "cmd:late", command: "vp dev" })),
        Story.succeed(Provider.interruptTurn),
        Story.emit(
          status === "interrupted"
            ? Provider.turnInterrupted(thread)
            : status === "completed"
              ? Provider.turnCompleted(thread)
              : Provider.turnFailed(thread, { message: "provider disconnected" }),
        ),
        Story.advance("1 second"),
        // Checkpoint capture records Stop on completed runs and preserves native failures.
        Story.runs(thread, [status === "failed" ? "failed" : "interrupted"]),
        Story.projection(thread, (p) => {
          NodeAssert.strictEqual(p.providerTurns[0]?.status, status);
          NodeAssert.strictEqual(
            p.turnItems.find((item) => item.id === "cmd:late")?.status,
            "interrupted",
          );
        }),
      ),
  );

  it.effect("retries when the immediate interrupt is accepted without a terminal event", () =>
    story(
      ...lateReceipt,
      Story.succeed(Provider.interruptTurn),
      Story.advance("1 second"),
      Story.advance("2 seconds"),
      Story.call(Provider.interruptTurn, { threadId: thread, requestRuntimeRestart: true }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.runs(thread, ["interrupted"]),
    ),
  );

  it.effect("retries after one confirmation window when both the call and terminal stall", () => {
    const retry = Story.tag("retry", Provider.interruptTurn);
    return story(
      ...lateReceipt,
      Story.advance("1 second"),
      Story.advance("2 seconds"),
      Story.call(retry, { threadId: thread, requestRuntimeRestart: true }),
      Story.succeed(retry),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.succeed(Provider.interruptTurn),
      Story.runs(thread, ["interrupted"]),
    );
  });

  it.effect("a second Stop never interrupts a turn the first one is still interrupting", () => {
    return story(
      ...lateReceipt.slice(0, -2),
      // The first Stop's next check is far off, and the Stop button is available again.
      ...Array.from({ length: 6 }, () => Story.advance("2 seconds")),
      Story.emit(Provider.turnRunning(thread)),
      Story.call(Provider.interruptTurn, { threadId: thread, requestRuntimeRestart: true }),
      Story.when(Thread.stop(thread)),
      // A second call made before this answer would be left unanswered and fail the story.
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.runs(thread, ["interrupted"]),
    );
  });

  it.effect("a long wait for the receipt leaves every retry for a refused interrupt", () => {
    const refuse = Story.fail(Provider.interruptTurn, Provider.interruptError("refused"));
    const again = Story.call(Provider.interruptTurn, {
      threadId: thread,
      requestRuntimeRestart: true,
    });
    return story(
      ...lateReceipt.slice(0, -2),
      // Each step lets one retry find no receipt.
      ...Array.from({ length: 8 }, () => Story.advance("30 seconds")),
      Story.emit(Provider.turnRunning(thread)),
      again,
      refuse,
      Story.advance("30 seconds"),
      again,
      // regression: waiting had used up the attempts, so Stop gave up here.
      refuse,
      Story.advance("1 second"),
      again,
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.runs(thread, ["interrupted"]),
    );
  });

  it.effect("retries a failed immediate interrupt through the durable Stop", () =>
    story(
      ...lateReceipt,
      Story.fail(Provider.interruptTurn, Provider.interruptError("temporary failure")),
      Story.advance("1 second"),
      Story.turnInterrupts(thread),
      Story.runs(thread, ["interrupted"]),
    ),
  );
});

describe("Spec: Stop while a provider is still launching", () => {
  const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
  const claudeModel = {
    instanceId: ProviderInstanceId.make("claude"),
    model: "claude-sonnet-4-6",
  };
  const story = Story.make({
    name: "stop-during-launch",
    defaultModel: claudeModel,
    providers: {
      claude: {
        driver: "claudeAgent",
        capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
        // Only the switch asks, while the earlier command still runs.
        hasPendingBackgroundWork: Effect.succeed(true),
      },
      codex: { driver: "codex" },
    },
  });
  const { claude, codex } = story.providers;
  const plain = Story.make({
    name: "stop-restarted-run",
    defaultModel: codexModel,
    providers: { claude: { driver: "claudeAgent" }, codex: { driver: "codex" } },
  });

  // regression: every Stop effect waited for the launch to return.
  it.effect("stops a delegated task before the launch returns", () => {
    const parent = Thread.ref("launching-parent");
    const child = Thread.ref("running-child");
    return story(
      Story.runningTurn(parent, "delegate"),
      Story.when(Thread.delegate(parent, "long job", { as: child })),
      Story.turnStarts(child, /long job/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(parent, "second")),
      Story.call(claude.startTurn, { threadId: parent, text: /second/ }),
      Story.when(Thread.stop(parent)),
      Story.turnInterrupts(child),
      Story.runs(child, ["interrupted"]),
      Story.succeed(claude.startTurn),
      Story.emit(Provider.turnRunning(parent)),
      Story.turnInterrupts(parent),
      Story.runs(parent, ["completed", "interrupted"]),
    );
  });

  // regression: only a first launch was recognized, not the one inside a restart.
  it.effect("stops a delegated task while a restarted turn launches", () => {
    const parent = Thread.ref("restarting-parent");
    const child = Thread.ref("restart-child");
    return story(
      Story.runningTurn(parent, "delegate"),
      Story.when(Thread.delegate(parent, "long job", { as: child })),
      Story.turnStarts(child, /long job/),
      Story.when(Thread.restart(parent, "again")),
      Story.turnInterrupts(parent),
      Story.call(claude.startTurn, { threadId: parent, text: /again/ }),
      Story.when(Thread.stop(parent)),
      Story.turnInterrupts(child),
      Story.runs(child, ["interrupted"]),
      Story.succeed(claude.startTurn),
    );
  });

  const earlierCommand = (thread: ThreadId, status: string) =>
    Story.projection(thread, (p) => {
      NodeAssert.strictEqual(p.turnItems.find((item) => item.id === "cmd:earlier")?.status, status);
    });
  const startCommand = (
    thread: ThreadId,
    modelSelection: typeof codexModel,
    provider: typeof claude,
  ) => [
    Story.when(Thread.create(thread)),
    Story.when(Thread.send(thread, "first", { modelSelection })),
    Story.turnStarts(thread, "first", { provider }),
    Story.emit(Provider.commandItem(thread, { id: "cmd:earlier", command: "vp dev" })),
    Story.emit(Provider.backgroundTasks(thread, [{ taskId: "cmd:earlier", kind: "command" }])),
  ];

  it.effect.each([
    { answer: "confirms", refused: false },
    { answer: "has nothing left to stop", refused: true },
  ])("ends an earlier provider's work when it $answer", ({ refused }) => {
    const thread = Thread.ref("both-providers");
    return story(
      ...startCommand(thread, claudeModel, claude),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.send(thread, "second", { modelSelection: codexModel })),
      Story.turnStarts(thread, /second/, { provider: codex }),
      Story.when(Thread.stop(thread)),
      Story.turnInterrupts(thread, { provider: codex }),
      Story.call(claude.interruptTurn, { threadId: thread }),
      refused
        ? Story.fail(claude.interruptTurn, Provider.interruptError("Turn is not active."))
        : Story.succeed(claude.interruptTurn),
      earlierCommand(thread, "interrupted"),
      Story.runs(thread, ["completed", "interrupted"]),
    );
  });

  // regression: an earlier provider that hung while stopping held up the running one.
  it.effect("interrupts the new provider while an earlier one hangs", () => {
    const thread = Thread.ref("earlier-hangs");
    return story(
      ...startCommand(thread, claudeModel, claude),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.send(thread, "second", { modelSelection: codexModel })),
      Story.call(codex.startTurn, { threadId: thread, text: /second/ }),
      Story.succeed(codex.startTurn),
      Story.when(Thread.stop(thread)),
      Story.call(claude.interruptTurn, { threadId: thread }),
      Story.emit(Provider.turnRunning(thread)),
      Story.turnInterrupts(thread, { provider: codex }),
      Story.runs(thread, ["completed", "interrupted"]),
      Story.succeed(claude.interruptTurn),
      earlierCommand(thread, "interrupted"),
    );
  });

  // regression: a restart keeps the run, so its earlier attempt's answer was ignored.
  it.effect.each([{ confirmed: true }, { confirmed: false }])(
    "ends the work a restarted run left on another provider (new turn confirmed: $confirmed)",
    ({ confirmed }) => {
      const thread = Thread.ref("restarted-run");
      const { codex: from, claude: to } = plain.providers;
      const stopEarlier = [
        Story.call(from.interruptTurn, { threadId: thread }),
        Story.succeed(from.interruptTurn),
        earlierCommand(thread, "interrupted"),
      ];
      const stopRunning = Story.turnInterrupts(thread, { provider: to });
      return plain(
        ...startCommand(thread, codexModel, from),
        Story.when(Thread.restart(thread, "second", { modelSelection: claudeModel })),
        Story.turnInterrupts(thread, { provider: from }),
        Story.call(from.unloadThread, { threadId: thread }),
        Story.succeed(from.unloadThread),
        Story.call(to.startTurn, { threadId: thread, text: /second/ }),
        Story.succeed(to.startTurn),
        ...(confirmed ? [Story.emit(Provider.turnRunning(thread))] : []),
        earlierCommand(thread, "running"),
        Story.when(Thread.stop(thread)),
        ...(confirmed
          ? [stopRunning, ...stopEarlier]
          : [
              ...stopEarlier,
              Story.runs(thread, ["running"]),
              Story.emit(Provider.turnRunning(thread)),
              stopRunning,
            ]),
        Story.runs(thread, ["interrupted"]),
      );
    },
  );

  // regression: the earlier provider's answer ended everything the run had going.
  it.effect("an earlier provider's answer ends only its own work in a restarted run", () => {
    const thread = Thread.ref("restarted-owner");
    const child = Thread.ref("restarted-child");
    const { codex: from, claude: to } = plain.providers;
    const stopParent = Story.tag("parent", from.interruptTurn);
    const stopChild = Story.tag("child", from.interruptTurn);
    const command = Provider.commandItem(thread, { id: "cmd:new", command: "vp dev" });
    const statuses = (expected: Record<"earlier" | "current" | "delegated", string>) =>
      Story.projection(thread, (p) => {
        const status = (id: string) => p.turnItems.find((item) => item.id === id)?.status;
        NodeAssert.deepStrictEqual(
          {
            earlier: status("cmd:earlier"),
            current: status("cmd:new"),
            delegated: p.turnItems.find((item) => item.type === "subagent")?.status,
          },
          expected,
        );
      });
    return plain(
      ...startCommand(thread, codexModel, from),
      Story.when(Thread.delegate(thread, "long job", { as: child })),
      Story.turnStarts(child, /long job/),
      Story.when(Thread.restart(thread, "second", { modelSelection: claudeModel })),
      Story.turnInterrupts(thread, { provider: from }),
      Story.call(from.unloadThread, { threadId: thread }),
      Story.succeed(from.unloadThread),
      Story.call(to.startTurn, { threadId: thread, text: /second/ }),
      Story.succeed(to.startTurn),
      Story.when(Thread.stop(thread)),
      Story.call(stopParent, { threadId: thread }),
      Story.call(stopChild, { threadId: child }),
      Story.emit(Provider.turnRunning(thread)),
      // An item can name only its turn.
      Story.emit({
        ...command,
        build: (turn, ctx) =>
          Effect.map(command.build(turn, ctx), (built): BuiltProviderEvents => ({
            ...built,
            events: built.events.map((event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "command_execution"
                ? { ...event, turnItem: { ...event.turnItem, providerThreadId: null } }
                : event,
            ),
          })),
      }),
      Story.succeed(stopParent),
      statuses({ earlier: "interrupted", current: "running", delegated: "running" }),
      Story.succeed(stopChild),
      Story.emit(Provider.turnInterrupted(child)),
      Story.turnInterrupts(thread, { provider: to }),
      Story.advance("1 second"),
      Story.runs(thread, ["interrupted"]),
      statuses({ earlier: "interrupted", current: "interrupted", delegated: "interrupted" }),
    );
  });

  it.effect.each([
    { shown: "in the conversation", listedOnly: false },
    // regression: Stop looked only at conversation items, so it never reached this work.
    { shown: "only on the provider's task list", listedOnly: true },
  ])("stops another provider's earlier work before the launch returns, shown $shown", (work) => {
    const thread = Thread.ref("launching-switch");
    return story(
      Story.runningTurn(thread, "first"),
      ...(work.listedOnly
        ? []
        : [Story.emit(Provider.commandItem(thread, { id: "cmd:earlier", command: "vp dev" }))]),
      // A switch keeps a session that still reports work.
      Story.emit(Provider.backgroundTasks(thread, [{ taskId: "cmd:earlier", kind: "command" }])),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.send(thread, "second", { modelSelection: codexModel })),
      Story.call(codex.startTurn, { threadId: thread, text: /second/ }),
      // regression: the rename waits for the launch, and Stop waited for the rename.
      Story.when(rename(thread, "Renamed while launching")),
      Story.when(Thread.stop(thread)),
      Story.call(claude.interruptTurn, { threadId: thread, requestRuntimeRestart: true }),
      Story.succeed(claude.interruptTurn),
      Story.projection(thread, (p) => {
        NodeAssert.strictEqual(
          p.turnItems.find((item) => item.id === "cmd:earlier")?.status,
          work.listedOnly ? undefined : "interrupted",
        );
        NodeAssert.deepStrictEqual(p.providerThreads[0]?.pendingBackgroundTasks, []);
        NodeAssert.strictEqual(p.runs[1]?.status, "running");
      }),
      // A launch that returns without confirming its turn was declined by Stop.
      Story.succeed(codex.startTurn),
      Story.call(codex.applyThreadTitle, { threadId: thread }),
      Story.succeed(codex.applyThreadTitle),
      Story.runs(thread, ["completed", "interrupted"]),
    );
  });
});

describe("Spec: interruption before the first turn receipt", () => {
  const story = Story.make({ name: "pending-start-stop" });
  const parent = Thread.ref("pending-start-parent");
  const child = Thread.ref("pending-start-child");
  const start = [
    Story.when(Thread.send(parent, "new turn")),
    Story.call(Provider.startTurn, { threadId: parent }),
  ];
  const stopCall = Story.call(Provider.interruptTurn, {
    threadId: parent,
    requestRuntimeRestart: true,
  });

  it.effect("archive during local preparation leaves no active run after unarchive", () => {
    let delayed = false;
    return Story.make({
      name: "archive-during-preparation",
      wrapProjectionStore: (store) => ({
        ...store,
        // Hold the admission check after the run is marked running, before the adapter sees it.
        hasUnpairedRunInterruptRequest: Effect.fnUntraced(function* (...args) {
          if (!delayed) {
            delayed = true;
            yield* (yield* Quiescence).waiting(Effect.sleep("1 second"));
          }
          return yield* store.hasUnpairedRunInterruptRequest(...args);
        }),
      }),
    })(
      Story.when(Thread.create(parent), Thread.send(parent, "before admission")),
      Story.runs(parent, ["running"]),
      Story.when(Thread.archive(parent)),
      Story.advance("1 second"),
      Story.runs(parent, ["interrupted"]),
      Story.call(Provider.unloadThread, { threadId: parent }),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.unarchive(parent)),
      Story.shell(parent, (shell) => NodeAssert.strictEqual(shell.activeRunId, null)),
    );
  });

  it.effect.each(["declined", "accepted"] as const)(
    "archive leaves the thread ready after unarchive when the start is %s",
    (state) =>
      story(
        Story.when(Thread.create(parent)),
        ...start,
        ...(state === "accepted" ? [Story.succeed(Provider.startTurn)] : []),
        Story.when(Thread.archive(parent)),
        ...(state === "declined"
          ? [Story.succeed(Provider.startTurn)]
          : [
              Story.emit(Provider.turnRunning(parent)),
              stopCall,
              Story.fail(Provider.interruptTurn, Provider.interruptError("immediate Stop failed")),
              Story.advance("1 second"),
              stopCall,
              Story.succeed(Provider.interruptTurn),
              Story.emit(Provider.turnInterrupted(parent)),
            ]),
        Story.runs(parent, ["interrupted"]),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.when(Thread.unarchive(parent)),
        Story.shell(parent, (shell) => NodeAssert.strictEqual(shell.activeRunId, null)),
      ),
  );

  const declinedWithBuild = (command: CommandBuilder) => [
    Story.runningTurn(parent, "run build"),
    Story.emit(Provider.commandItem(parent, { id: "build", command: "vp build" })),
    Story.emit(Provider.turnCompleted(parent)),
    ...start,
    Story.when(command),
    Story.succeed(Provider.startTurn),
    stopCall,
  ];
  const buildStatus = (expected: string) =>
    Story.projection(parent, ({ turnItems }) =>
      NodeAssert.strictEqual(turnItems.find((item) => item.id === "build")?.status, expected),
    );

  it.effect("archive stops the previous turn before unloading a declined follow-up", () =>
    story(
      ...declinedWithBuild(Thread.archive(parent)),
      Story.succeed(Provider.interruptTurn),
      Story.call(Provider.unloadThread, { threadId: parent }),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.unarchive(parent)),
      Story.runs(parent, ["completed", "interrupted"]),
      buildStatus("interrupted"),
    ),
  );

  it.effect("a queued follow-up cannot strand the previous turn's work between Stop attempts", () =>
    story(
      ...declinedWithBuild(Thread.stop(parent)),
      Story.fail(Provider.interruptTurn, Provider.interruptError("temporary failure")),
      Story.when(Thread.send(parent, "next")),
      Story.runs(parent, ["completed", "interrupted", "starting"]),
      buildStatus("running"),
      Story.advance("1 second"),
      stopCall,
      Story.succeed(Provider.interruptTurn),
      Story.turnStarts(parent, /next$/),
      buildStatus("interrupted"),
      Story.emit(Provider.turnCompleted(parent)),
    ),
  );

  it.effect.each(["already stopped", "unresponsive"] as const)(
    "uses ordinary Stop handling when the retained turn is %s",
    (outcome) =>
      story(
        ...declinedWithBuild(Thread.stop(parent)),
        failStop(outcome),
        Story.advance("1 second"),
        buildStatus(outcome === "already stopped" ? "interrupted" : "running"),
        Story.when(Thread.send(parent, "next")),
        Story.turnStarts(parent, /next$/),
        Story.emit(Provider.turnCompleted(parent)),
      ),
  );

  // Force stop dispatches run.interrupt with allowAlreadySettled when the turn has no receipt.
  const interrupt = Thread.interrupt(parent);
  if (interrupt.peerId !== undefined) throw new Error("Unexpected interrupt peer");
  const force: CommandBuilder = {
    ...interrupt,
    build: (ctx, tid) =>
      Effect.map(interrupt.build(ctx, tid), (command) => ({
        ...command,
        allowAlreadySettled: true,
      })),
  };
  for (const state of ["accepted", "accepted on retry", "declined"] as const) {
    it.effect.each(["plain", "hard", "force"] as const)(
      `%s interrupt when the start is ${state} respects the earlier delegated task's scope`,
      (scope) =>
        story(
          Story.runningTurn(parent, "delegate"),
          Story.when(Thread.delegate(parent, "long job", { as: child, completionWake: "always" })),
          Story.turnStarts(child),
          Story.emit(Provider.turnCompleted(parent)),
          ...start,
          ...(state !== "declined" ? [Story.succeed(Provider.startTurn)] : []),
          Story.when(
            scope === "force" ? force : Thread.interrupt(parent, { holdQueue: scope === "hard" }),
          ),
          ...(state !== "declined"
            ? [Story.emit(Provider.turnRunning(parent))]
            : [Story.succeed(Provider.startTurn)]),
          stopCall,
          ...(state === "accepted on retry"
            ? [
                Story.fail(Provider.interruptTurn, Provider.interruptError("temporary failure")),
                Story.advance("1 second"),
                stopCall,
              ]
            : []),
          Story.succeed(Provider.interruptTurn),
          ...(state !== "declined"
            ? [Story.emit(Provider.turnInterrupted(parent)), Story.advance("1 second")]
            : []),
          Story.runs(parent, ["completed", "interrupted"]),
          Story.projection(parent, ({ turnItems }) => {
            NodeAssert.deepStrictEqual(
              turnItems.flatMap((item) => (item.type === "subagent" ? [item.status] : [])),
              [scope === "plain" ? "running" : "interrupted"],
            );
          }),
          ...(scope === "plain" ? [Story.runs(child, ["running"])] : []),
          ...(scope === "hard" ? [Story.turnInterrupts(child)] : []),
        ),
    );
  }
});
