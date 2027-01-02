import * as NodeAssert from "node:assert/strict";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, it } from "@effect/vitest";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  ScheduledTaskId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import {
  expandAssistantCitationsForProvider,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";
import { Quiescence } from "@t3tools/shared/Quiescence";
import {
  ProviderAdapterInterruptTimeoutError,
  ProviderAdapterProtocolError,
  type ProviderAdapterEvent,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { DispatchModeLimit } from "../src/orchestration-v2/DispatchModeLimit.ts";
import type { ProviderEventBuilder } from "../testkit/story/ProviderEvents.ts";
import type { CallView, ProviderOp } from "../testkit/story/ProviderOps.ts";
import type { Step, Steps } from "../testkit/story/Step.ts";
import {
  adaptSession,
  altered,
  altersCommand,
  reportsGoal,
  waitingMessages as waiting,
} from "../testkit/story/ScientStory.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import { type CommandBuilder, projectionOf } from "../testkit/story/ThreadCommands.ts";

/** Accepts a turn or steer after checking what the provider was given. */
const acceptsWith = <Name extends "startTurn" | "steerTurn">(
  op: ProviderOp<Name>,
  check: (call: CallView<Name>) => void,
): Step => ({
  _tag: "Answer",
  op,
  summary: "ok, with the input checked",
  answer: (calls) =>
    calls.answer(op, (call) => {
      check(call);
      return Exit.succeed(undefined);
    }),
});

/** The interrupts providers were sent, in order: one sent too early would match its later step. */
const interruptLog = (threadId: ThreadId) => {
  let calls: Array<string> = [];
  const record = adaptSession((session) => ({
    ...session,
    interruptTurn: (input) =>
      Effect.suspend(() => {
        calls.push(input.providerThread.providerInstanceId);
        return session.interruptTurn(input);
      }),
  }));
  return {
    adapt: (adapter: Parameters<typeof record>[0]) => {
      calls = [];
      return record(adapter);
    },
    sent: (...instances: ReadonlyArray<string>) =>
      Story.projection(threadId, () => NodeAssert.deepStrictEqual(calls, instances)),
  };
};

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
  const launching = Thread.ref("launching-confirmed");
  const interrupts = interruptLog(launching);
  const otherModel = { ...claudeModel, instanceId: ProviderInstanceId.make("other") };
  const options = {
    name: "stop-during-launch",
    defaultModel: claudeModel,
    providers: {
      claude: {
        driver: "claudeAgent",
        capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
        // Only the switch asks, while the earlier command still runs.
        hasPendingBackgroundWork: Effect.succeed(true),
        adapt: interrupts.adapt,
      },
      codex: { driver: "codex", adapt: interrupts.adapt },
      // Codex can decline a start that Stop overtook; this one has to be interrupted.
      other: { driver: "claudeAgent", adapt: interrupts.adapt },
    },
  } as const;
  const story = Story.make(options);
  const { claude, codex, other } = story.providers;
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

  it.effect("reaches only the earlier provider while a launch that confirmed its turn runs", () => {
    const returned = Deferred.makeUnsafe<void>();
    // The provider reports the turn from its event stream; its start call answers later.
    const answersLate = adaptSession((session) => ({
      ...session,
      startTurn: (turn) =>
        session
          .startTurn(turn)
          .pipe(
            Effect.andThen(
              Effect.flatMap(Quiescence, (quiescence) =>
                quiescence.waiting(Deferred.await(returned)),
              ),
            ),
          ),
    }));
    return Story.make({
      ...options,
      providers: {
        ...options.providers,
        other: {
          ...options.providers.other,
          adapt: (adapter) => answersLate(interrupts.adapt(adapter)),
        },
      },
    })(
      ...startCommand(launching, claudeModel, claude),
      Story.emit(Provider.turnCompleted(launching)),
      Story.when(Thread.send(launching, "second", { modelSelection: otherModel })),
      Story.call(other.startTurn, { threadId: launching, text: /second/ }),
      Story.succeed(other.startTurn),
      Story.emit(Provider.turnRunning(launching)),
      Story.projection(launching, (p) =>
        NodeAssert.deepStrictEqual(
          [p.providerTurns.at(-1)?.runAttemptId, p.providerTurns.at(-1)?.status],
          [p.runs[1]?.activeAttemptId, "running"],
        ),
      ),
      Story.when(Thread.stop(launching)),
      interrupts.sent("claude"),
      Story.call(claude.interruptTurn, { threadId: launching }),
      Story.succeed(claude.interruptTurn),
      earlierCommand(launching, "interrupted"),
      Story.runs(launching, ["completed", "running"]),
      interrupts.sent("claude"),
      {
        _tag: "Answer",
        op: other.startTurn,
        summary: "the launch returns",
        answer: () => Deferred.succeed(returned, undefined),
      },
      interrupts.sent("claude", "other"),
      Story.turnInterrupts(launching, { provider: other }),
      Story.runs(launching, ["completed", "interrupted"]),
    );
  });

  it.effect("reaches the earlier provider while the new one is still launching", () =>
    story(
      ...startCommand(launching, claudeModel, claude),
      Story.emit(Provider.turnCompleted(launching)),
      Story.when(Thread.send(launching, "second", { modelSelection: otherModel })),
      Story.call(other.startTurn, { threadId: launching, text: /second/ }),
      Story.when(Thread.stop(launching)),
      Story.call(claude.interruptTurn, { threadId: launching }),
      Story.succeed(claude.interruptTurn),
      earlierCommand(launching, "interrupted"),
      Story.runs(launching, ["completed", "running"]),
      interrupts.sent("claude"),
      Story.succeed(other.startTurn),
      Story.emit(Provider.turnRunning(launching)),
      Story.turnInterrupts(launching, { provider: other }),
      interrupts.sent("claude", "other"),
      Story.runs(launching, ["completed", "interrupted"]),
    ),
  );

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
      Story.emit(
        altered(command, (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "command_execution"
            ? { ...event, turnItem: { ...event.turnItem, providerThreadId: null } }
            : event,
        ),
      ),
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
  const force = altersCommand(Thread.interrupt(parent), (command) =>
    Effect.succeed(
      command.type === "run.interrupt" ? { ...command, allowAlreadySettled: true } : command,
    ),
  );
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

/** The provider ends its turn before the run settles. */
const turnEnded = (thread: ThreadId, status: "completed" | "interrupted" | "failed") =>
  altered(
    { ...Provider.turnCompletedSnapshot(thread), label: `turn ${status} snapshot` },
    (event) =>
      event.type === "provider_turn.updated"
        ? { ...event, providerTurn: { ...event.providerTurn, status } }
        : event,
    (event) => event.type === "provider-turn.updated" && event.payload.status === status,
  );

describe("Spec: a steer that does not join the turn is not lost", () => {
  const story = Story.make({ name: "steer-not-joined" });
  const thread = Thread.ref("steer-not-joined");
  const steerModel = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "steer-model",
    options: [{ id: "effort", value: "low" }],
  };
  const steer = Thread.steer(thread, "steer", { modelSelection: steerModel });
  const call = Story.call(Provider.steerTurn, { threadId: thread, text: "steer" });
  const missed = Story.fail(Provider.steerTurn, Provider.steerError("turn already completed"));
  const declined = Story.fail(Provider.steerTurn, Provider.steerDeclined());
  const ended = Story.emit(Provider.turnCompleted(thread));
  // Steers go out one at a time, so one behind a slow steer can outlive its turn unsent.
  const slowSteer = [
    Story.when(Thread.steer(thread, "slow")),
    Story.call(Provider.steerTurn, { threadId: thread, text: "slow" }),
  ];
  const slowSteerAccepted = Story.succeed(Provider.steerTurn);
  const steerItem = (p: OrchestrationV2ThreadProjection) => {
    const message = p.messages.find((candidate) => candidate.text === "steer");
    return p.turnItems.find(
      (item) => item.type === "user_message" && item.messageId === message?.id,
    );
  };

  const startsSteer = [
    Story.call(Provider.startTurn, { threadId: thread, text: "steer" }),
    acceptsWith(Provider.startTurn, ({ raw }) =>
      NodeAssert.deepStrictEqual(raw.modelSelection, steerModel),
    ),
    Story.emit(Provider.turnRunning(thread)),
  ];

  it.effect.each(["declined", "late for the turn", "not sent before the turn ended"] as const)(
    "a steer that was $0 waits in its place, shown as undelivered, on its own model",
    (outcome) => {
      const unsent = outcome === "not sent before the turn ended";
      let waitingRun: string | undefined;
      return story(
        Story.runningTurn(thread, "first"),
        ...(unsent ? slowSteer : []),
        Story.when(Thread.queue(thread, "before")),
        Story.when(steer),
        ...(unsent ? [] : [call]),
        Story.when(Thread.queue(thread, "after")),
        ...(outcome === "declined"
          ? [declined, ended]
          : [ended, unsent ? slowSteerAccepted : missed]),
        Story.turnStarts(thread, "before"),
        waiting(thread, [
          ["steer", false],
          ["after", false],
        ]),
        Story.projection(thread, (p) => {
          const item = steerItem(p);
          NodeAssert.strictEqual(item?.status, "pending");
          NodeAssert.strictEqual(item.startedAt, null);
          NodeAssert.strictEqual(item.completedAt, null);
          NodeAssert.ok(!p.visibleTurnItems.some((row) => row.item.id === item.id));
          const run = p.runs.find((candidate) => candidate.id === item.runId);
          NodeAssert.strictEqual(run?.status, "queued");
          NodeAssert.deepStrictEqual(run.modelSelection, steerModel);
          waitingRun = run.id;
        }),
        ended,
        startsSteer,
        Story.projection(thread, (p) => {
          const item = steerItem(p)!;
          NodeAssert.strictEqual(item.status, "completed");
          NodeAssert.strictEqual(item.runId, waitingRun);
          NodeAssert.strictEqual(
            p.runs.find((candidate) => candidate.status === "running")?.id,
            waitingRun,
          );
          NodeAssert.deepStrictEqual(p.thread.modelSelection, steerModel);
          // Delivered once: one message, shown once, after everything the earlier turns said.
          NodeAssert.deepStrictEqual(
            p.messages.filter(({ text }) => text === "steer").map(({ runId }) => runId),
            [waitingRun],
          );
          const shown = [p.turnItems, p.visibleTurnItems.map((row) => row.item)];
          for (const items of shown)
            NodeAssert.strictEqual(
              items.filter(
                (row) =>
                  row.type === "user_message" &&
                  row.messageId === p.messages.find(({ text }) => text === "steer")?.id,
              ).length,
              1,
            );
          for (const row of p.turnItems)
            if (row.runId === p.runs[0]?.id) NodeAssert.ok(row.ordinal < item.ordinal);
        }),
        ended,
        Story.turnStarts(thread, "after"),
      );
    },
  );

  // Scient's Stop means stop: T3 drops or runs some of these.
  it.effect.each([
    { outcome: "missed the turn", alone: false },
    { outcome: "missed the turn", alone: true },
    { outcome: "was not sent before the turn ended", alone: false },
    { outcome: "was declined after Stop", alone: false },
    { outcome: "was declined after Stop", alone: true },
    { outcome: "was declined before Stop", alone: false },
  ] as const)(
    "Stop holds a steer that $outcome, in its place (nothing else waits: $alone)",
    ({ outcome, alone }) =>
      story(
        Story.runningTurn(thread, "first"),
        ...(outcome === "was not sent before the turn ended" ? slowSteer : []),
        ...(alone ? [] : [Story.when(Thread.queue(thread, "before"))]),
        Story.when(steer),
        ...(outcome === "was not sent before the turn ended" ? [] : [call]),
        ...(alone ? [] : [Story.when(Thread.queue(thread, "after"))]),
        ...(outcome === "was declined before Stop" ? [declined] : []),
        Story.when(Thread.interrupt(thread, { holdQueue: true })),
        Story.call(Provider.interruptTurn, { threadId: thread }),
        Story.succeed(Provider.interruptTurn),
        ...(outcome === "was declined after Stop" ? [declined] : []),
        ...(outcome === "missed the turn"
          ? [ended, missed]
          : outcome === "was not sent before the turn ended"
            ? [ended, slowSteerAccepted]
            : [Story.emit(Provider.turnInterrupted(thread))]),
        Story.resumeQueuedRuns(),
        Story.projection(thread, ({ runs }) =>
          NodeAssert.deepStrictEqual(
            runs.filter((run) => run.status !== "queued").map((run) => run.status),
            ["interrupted"],
          ),
        ),
        waiting(
          thread,
          alone
            ? [["steer", true]]
            : [
                ["before", true],
                ["steer", true],
                ["after", true],
              ],
        ),
      ),
  );

  it.effect("two steers the provider declines keep the places they were sent in", () =>
    story(
      Story.runningTurn(thread, "first"),
      Story.when(Thread.queue(thread, "already queued")),
      Story.when(steer),
      call,
      Story.when(Thread.queue(thread, "queued later")),
      Story.when(Thread.steer(thread, "second")),
      Story.when(Thread.queue(thread, "queued last")),
      declined,
      Story.call(Provider.steerTurn, { threadId: thread, text: "second" }),
      declined,
      waiting(thread, [
        ["already queued", false],
        ["steer", false],
        ["queued later", false],
        ["second", false],
        ["queued last", false],
      ]),
      ended,
      Story.turnStarts(thread, "already queued"),
      ended,
      startsSteer,
    ),
  );

  it.effect("a steer the provider read is not sent again when its turn fails midway", () =>
    story(
      Story.runningTurn(thread, "first"),
      Story.when(steer),
      call,
      Story.succeed(Provider.steerTurn),
      Story.emit(turnEnded(thread, "failed")),
      Story.runs(thread, ["running"]),
      Story.projection(thread, (p) => {
        NodeAssert.strictEqual(steerItem(p)?.runId, p.runs[0]?.id);
        NodeAssert.deepStrictEqual(
          p.messages.map(({ text, runId }) => [text, runId]),
          [
            ["first", p.runs[0]?.id],
            ["steer", p.runs[0]?.id],
          ],
        );
      }),
    ),
  );

  // regression: #32891 a restart that arrived after the turn ended was lost.
  it.effect.each([
    { sent: "steer", turn: "completed", runEnded: true },
    { sent: "restart", turn: "completed", runEnded: true },
    { sent: "restart", turn: "completed", runEnded: false },
    { sent: "restart", turn: "interrupted", runEnded: true },
    { sent: "restart", turn: "interrupted", runEnded: false },
  ] as const)(
    "a $sent that finds its turn $turn (run ended: $runEnded) starts a new one",
    ({ sent, turn, runEnded }) => {
      const settle = Story.emit(
        turn === "completed" ? Provider.turnCompleted(thread) : Provider.turnInterrupted(thread),
      );
      return story(
        Story.runningTurn(thread, "first"),
        runEnded ? settle : Story.emit(turnEnded(thread, turn)),
        Story.when(Thread[sent](thread, "late")),
        ...(runEnded ? [] : [waiting(thread, [["late", false]]), settle]),
        // Scient holds the queue behind an interrupted run, and a restart does not release it.
        ...(turn === "interrupted" && !runEnded
          ? [waiting(thread, [["late", true]]), Story.when(Thread.resumeQueue(thread))]
          : []),
        Story.turnStarts(thread, "late"),
        Story.runs(thread, [turn, "running"]),
      );
    },
  );

  it.effect.each(["run.interrupt", "thread.stop"] as const)(
    "a %s the provider's own completion overtakes still ends the run as the user stopped it",
    (type) =>
      story(
        Story.runningTurn(thread, "first"),
        Story.when(type === "thread.stop" ? Thread.stop(thread) : Thread.interrupt(thread)),
        Story.call(Provider.interruptTurn, { threadId: thread }),
        Story.emit(Provider.noWait(Provider.turnCompleted(thread))),
        Story.succeed(Provider.interruptTurn),
        Story.runs(thread, ["interrupted"]),
        Story.projection(thread, ({ runs, checkpoints, turnItems }) => {
          const checkpoint = checkpoints.find((row) => row.id === runs[0]?.checkpointId);
          NodeAssert.strictEqual(checkpoint?.runId, runs[0]?.id);
          NodeAssert.deepStrictEqual(
            turnItems.flatMap((item) =>
              item.type === "run_interrupt_result" ? [item.message] : [],
            ),
            ["Stopped by user"],
          );
        }),
      ),
  );

  it.effect("Stop refuses a restart it reached; sent again afterwards, it starts a turn", () =>
    story(
      Story.runningTurn(thread, "first"),
      Story.when(Thread.interrupt(thread)),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.when(Thread.restart(thread, "instead")),
      Story.rejected("OrchestratorDispatchError", /is stopping and cannot be steered/),
      Story.runs(thread, ["running"]),
      Story.projection(thread, (p) => NodeAssert.strictEqual(p.messages.length, 1)),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.when(Thread.restart(thread, "instead")),
      Story.turnStarts(thread, "instead"),
      Story.runs(thread, ["interrupted", "running"]),
    ),
  );
});

describe("Spec: a steer sent before the turn can take it", () => {
  const thread = Thread.ref("steer-early");
  const capabilities = (restarts: boolean) => ({
    turns: { supportsActiveSteering: !restarts, supportsSteeringByInterruptRestart: restarts },
  });

  it.effect.each([
    { status: "starting", restarts: false },
    { status: "running", restarts: false },
    // Each steer restarts the turn, so the second waits for the first one's new turn.
    { status: "running", restarts: true },
  ] as const)(
    "waits for a $status turn, in order, unless edited into a command (restarts: $restarts)",
    ({ status, restarts }) => {
      const codex = ProviderInstanceId.make("codex");
      const firstModel = { instanceId: codex, model: "first-model" };
      const waitsModel = { instanceId: codex, model: "waits-model" };
      const compactModel = { instanceId: codex, model: "compact-model" };
      let edited: OrchestrationV2ThreadProjection["runs"][number] | undefined;
      const opened = [
        Story.call(Provider.openSession, { threadId: thread }),
        Story.succeed(Provider.openSession),
      ];
      const started = Story.turnStarts(thread, "first");
      const deliver = (text: string) =>
        restarts
          ? [...Story.turnInterrupts(thread), ...Story.turnStarts(thread, text)]
          : [
              Story.call(Provider.steerTurn, { threadId: thread, text }),
              Story.succeed(Provider.steerTurn),
            ];
      return Story.make({
        name: "steer-early",
        defaultModel: firstModel,
        providers: {
          codex: { driver: "codex", scriptOpenSession: true, capabilities: capabilities(restarts) },
        },
      })(
        Story.when(Thread.create(thread)),
        Story.when(Thread.send(thread, "first")),
        ...(status === "starting" ? opened.slice(0, 1) : [...opened, started[0]!]),
        Story.runs(thread, [status]),
        Story.when(
          Thread.queue(thread, "waits its turn", { modelSelection: waitsModel }),
          Thread.send(thread, "sent as a steer", { deliveryIntent: "steer" }),
          Thread.queue(thread, "promoted"),
          Thread.send(thread, "edited", { deliveryIntent: "steer" }),
        ),
        Story.projection(thread, ({ runs }) => {
          edited = runs[4];
          NodeAssert.deepStrictEqual(
            runs.map((run) => run.steerWhenReadyRunId),
            [undefined, undefined, runs[0]?.id, undefined, runs[0]?.id],
          );
          // A later queued message follows the last pick; a steer stays on its turn's model.
          NodeAssert.deepStrictEqual(
            runs.map((run) => run.modelSelection),
            [firstModel, waitsModel, firstModel, waitsModel, firstModel],
          );
        }),
        Story.when(Thread.promoteQueued(thread, 2)),
        Story.when(
          Thread.editQueued(thread, 3, { text: "/compact", modelSelection: compactModel }),
        ),
        Story.projection(thread, ({ runs }) => {
          NodeAssert.strictEqual(runs[4]?.steerWhenReadyRunId, undefined);
          NodeAssert.deepStrictEqual(runs[4]?.modelSelection, compactModel);
          NodeAssert.strictEqual(runs[4].queuePosition, edited?.queuePosition);
        }),
        // A command never joins the turn; sent now, it only moves first.
        Story.when(Thread.queue(thread, "/logout")),
        Story.when(Thread.promoteQueued(thread, 4)),
        Story.projection(thread, ({ runs }) => {
          const [, ...queued] = runs;
          NodeAssert.ok(queued.every((run) => run.status === "queued"));
          NodeAssert.strictEqual(
            Math.min(...queued.map((run) => run.queuePosition!)),
            runs[5]?.queuePosition,
          );
          // The edit's model is the one later messages are sent with.
          NodeAssert.deepStrictEqual(runs[5]?.modelSelection, compactModel);
        }),
        ...(status === "starting"
          ? // The prompt has not gone out yet, so it takes them along.
            [opened[1]!, ...Story.turnStarts(thread, "first\n\nsent as a steer\n\npromoted")]
          : [...started.slice(1), ...deliver("sent as a steer"), ...deliver("promoted")]),
        waiting(thread, [
          ["/logout", false],
          ["waits its turn", false],
          ["/compact", false],
        ]),
        Story.projection(thread, ({ runs, messages }) => {
          NodeAssert.strictEqual(runs[0]?.status, "running");
          for (const text of ["sent as a steer", "promoted"])
            NodeAssert.strictEqual(
              messages.find((message) => message.text === text)?.runId,
              runs[0].id,
            );
        }),
      );
    },
  );
});

describe("Spec: what a steer may change", () => {
  const thread = Thread.ref("steer-limits");
  const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
  const supervised = { runtimeMode: "approval-required", interactionMode: "default" } as const;
  const fullAccess = { runtimeMode: "full-access", interactionMode: "default" } as const;

  // regression: #19210 restarting the turn to change an option ended its native subagents.
  it.effect("steers changed options into a turn the provider could restart", () => {
    const withEffort = (effort: string) => ({
      ...codexModel,
      options: [{ id: "effort", value: effort }],
    });
    const steer = (effort: string) => [
      Story.when(Thread.steer(thread, effort, { modelSelection: withEffort(effort) })),
      Story.call(Provider.steerTurn, { threadId: thread, text: effort }),
      // The adapter gets the selection, so it can change the live turn.
      acceptsWith(Provider.steerTurn, ({ raw }) =>
        NodeAssert.deepStrictEqual(raw.modelSelection, withEffort(effort)),
      ),
      Story.projection(thread, (p) => {
        NodeAssert.strictEqual(p.attempts.length, 1);
        NodeAssert.strictEqual(p.runs[0]?.status, "running");
        NodeAssert.deepStrictEqual(p.runs[0].modelSelection, withEffort("high"));
        NodeAssert.deepStrictEqual(p.thread.modelSelection, withEffort(effort));
        NodeAssert.strictEqual(p.thread.providerInstanceId, codexModel.instanceId);
      }),
    ];
    return Story.make({
      name: "steer-options",
      defaultModel: withEffort("high"),
      providers: {
        codex: {
          driver: "codex",
          capabilities: {
            turns: { supportsActiveSteering: true, supportsSteeringByInterruptRestart: true },
          },
        },
      },
    })(Story.runningTurn(thread, "first"), ...steer("low"), ...steer("high"));
  });

  it.effect("restarts the turn for an image a text-only steer would lose", () => {
    let before: OrchestrationV2ThreadProjection | undefined;
    /** A feedback card the run showed before the restart. */
    const feedback = (feedbackStatus: "pending" | "sent"): CommandBuilder => ({
      _tag: "CommandBuilder",
      label: `feedback_request.record (${feedbackStatus})`,
      threadId: thread,
      build: (ctx, threadId) =>
        Effect.map(projectionOf(ctx.orchestrator, threadId), ({ runs }) => ({
          type: "feedback_request.record",
          commandId: ctx.nextCommandId("feedback"),
          threadId,
          runId: runs[0]!.id,
          nodeId: (before?.runs ?? runs)[0]!.rootNodeId!,
          turnItemId: TurnItemId.make("turn-item:feedback-request:steer"),
          feedbackStatus,
          preview: {
            kind: "bug",
            subject: "general",
            expected: "a",
            actual: "b",
            workaround: "",
            trace: null,
          },
        })),
    });
    return Story.make({
      name: "steer-image",
      providers: {
        codex: {
          driver: "codex",
          capabilities: {
            turns: {
              supportsSteeringByInterruptRestart: true,
              activeSteeringAcceptsAttachments: false,
            },
          },
        },
      },
    })(
      Story.runningTurn(thread, "first"),
      Story.when(feedback("pending")),
      Story.projection(thread, (p) => {
        before = p;
        NodeAssert.ok(p.runs[0]?.startedAt);
      }),
      Story.advance("10 seconds"),
      Story.when(
        Thread.steer(thread, "look at this", {
          attachments: [
            {
              type: "image",
              id: ChatAttachmentId.make("screenshot"),
              name: "screenshot.png",
              mimeType: "image/png",
              sizeBytes: 4,
            },
          ],
        }),
      ),
      Story.turnInterrupts(thread),
      Story.call(Provider.startTurn, {
        threadId: thread,
        text: "look at this",
        attachments: ["screenshot.png"],
      }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(thread)),
      Story.runs(thread, ["running"]),
      Story.projection(thread, ({ runs, attempts, nodes }) => {
        NodeAssert.deepStrictEqual(
          attempts.map((attempt) => attempt.status),
          ["superseded", "running"],
        );
        // The run keeps its start; the new attempt and its root start at the restart.
        const [first] = before!.runs;
        NodeAssert.deepStrictEqual(
          [runs[0]?.id, runs[0]?.startedAt],
          [first?.id, first?.startedAt],
        );
        NodeAssert.notStrictEqual(runs[0]?.rootNodeId, first?.rootNodeId);
        const restartedAt = DateTime.add(first!.startedAt!, { seconds: 10 });
        NodeAssert.deepStrictEqual(attempts[1]?.startedAt, restartedAt);
        NodeAssert.deepStrictEqual(
          nodes.find((node) => node.id === runs[0]?.rootNodeId)?.startedAt,
          restartedAt,
        );
      }),
      // The user's answer still closes the card of the root the restart replaced.
      Story.when(feedback("sent")),
      Story.projection(thread, ({ turnItems }) => {
        const card = turnItems.find((item) => item.type === "feedback_request");
        NodeAssert.deepStrictEqual(
          [card?.status, card?.feedbackStatus, card?.nodeId],
          ["completed", "sent", before?.runs[0]?.rootNodeId],
        );
      }),
    );
  });

  // regression: an agent relayed the user's answer as a steer and the turn stayed blocked.
  it.effect("an agent's steer waits for a live question; the user's own steer does not", () => {
    const relay = Thread.steer(thread, "Use Postgres.", {
      createdBy: "agent",
      creationSource: "mcp",
      deliveryIntent: "auto",
    });
    const delivered = [
      Story.call(Provider.steerTurn, { threadId: thread, text: /Use Postgres\.$/ }),
      Story.succeed(Provider.steerTurn),
    ];
    return Story.make({ name: "steer-question" })(
      Story.runningTurn(thread, "first"),
      Story.emit(Provider.userInputRequest(thread, { id: "database" })),
      Story.when(relay),
      Story.rejected("OrchestratorSteerBlockedByQuestionError", /t3_pending_request.*database/),
      Story.projection(thread, ({ messages }) => NodeAssert.strictEqual(messages.length, 1)),
      Story.when(Thread.steer(thread, "Use Postgres.")),
      ...delivered,
      Story.when(Thread.respond(thread, "database", { answers: { database: "Postgres" } })),
      Story.call(Provider.respondToRuntimeRequest, { threadId: thread }),
      Story.succeed(Provider.respondToRuntimeRequest),
      Story.when(relay),
      ...delivered,
    );
  });

  /** Every command until the next `as` step comes from a caller limited to these modes. */
  const callers = (name: string, thread: ThreadId) => {
    const limit: { -readonly [Key in keyof typeof fullAccess]: string } = { ...fullAccess };
    return {
      as: (modes: typeof fullAccess | typeof supervised) =>
        Story.projection(thread, () => void Object.assign(limit, modes)),
      run: (...steps: ReadonlyArray<Steps>) =>
        Story.make({ name })(...steps).pipe(
          Effect.provideService(DispatchModeLimit, limit as typeof fullAccess),
        ),
    };
  };
  const fromAgent = { createdBy: "agent", creationSource: "mcp" } as const;

  it.effect("a limited caller cannot park a steer for a turn above its modes", () => {
    const { as, run } = callers("limited-steer", thread);
    const parked = (expected: ReadonlyArray<boolean>) =>
      Story.projection(thread, ({ runs }) =>
        NodeAssert.deepStrictEqual(
          runs.slice(1).map((row) => row.steerWhenReadyRunId === runs[0]?.id),
          expected,
        ),
      );
    return run(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "first")),
      Story.call(Provider.startTurn, { threadId: thread }),
      Story.when(Thread.steer(thread, "parked", fromAgent)),
      parked([true]),
      Story.when(Thread.setRuntimeMode(thread, "approval-required")),
      as(supervised),
      // The server delivers a parked steer itself, with no limit, so the edit must unpark it.
      Story.when(Thread.editQueued(thread, 0, { text: "rewritten" })),
      parked([false]),
      Story.when(Thread.steer(thread, "steer", fromAgent)),
      parked([false, false]),
      Story.when(Thread.promoteQueued(thread, 1)),
      Story.rejected("OrchestratorDispatchError", /not running yet/),
      parked([false, false]),
      Story.runs(thread, ["running", "queued", "queued"]),
      Story.succeed(Provider.startTurn),
    );
  });

  it.effect("a limited caller cannot answer a turn that runs above its modes", () => {
    const { as, run } = callers("limited-answer", thread);
    const answer = Story.when(Thread.respond(thread, "command", { decision: "accept" }));
    return run(
      Story.runningTurn(thread, "first"),
      Story.emit(Provider.approvalRequest(thread, { id: "command" })),
      Story.when(Thread.setRuntimeMode(thread, "approval-required")),
      as(supervised),
      answer,
      Story.rejected(
        "OrchestratorThreadAboveModeLimitError",
        /now runs in full-access\/default mode/,
      ),
      as(fullAccess),
      answer,
      Story.call(Provider.respondToRuntimeRequest, { threadId: thread, decision: "accept" }),
      Story.succeed(Provider.respondToRuntimeRequest),
      Story.projection(thread, ({ runtimeRequests }) =>
        NodeAssert.strictEqual(runtimeRequests[0]?.status, "resolved"),
      ),
    );
  });

  it.effect.each(["sent", "sent early", "queued, then edited"] as const)(
    "refuses a steer whose quotes expand past the input limit, storing nothing ($0)",
    (how) => {
      const quote = serializeAssistantCitation({
        version: 1,
        environmentId: EnvironmentId.make("env"),
        threadId: thread,
        messageId: MessageId.make("assistant"),
        text: "\u0001".repeat(8_000),
        start: 0,
        end: 8_000,
        prefix: "",
        suffix: "",
      });
      const text = `${"x".repeat(80_000)}${quote}`;
      NodeAssert.ok(text.length < PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
      const size = expandAssistantCitationsForProvider(text).length.toLocaleString("en-US");
      let stored = 0;
      return Story.make({ name: "steer-too-long" })(
        Story.when(Thread.create(thread)),
        Story.when(Thread.send(thread, "first")),
        Story.call(Provider.startTurn, { threadId: thread }),
        ...(how === "sent early"
          ? []
          : [Story.succeed(Provider.startTurn), Story.emit(Provider.turnRunning(thread))]),
        ...(how === "queued, then edited"
          ? [
              Story.when(Thread.queue(thread, "short enough")),
              Story.when(Thread.editQueued(thread, 0, { text })),
            ]
          : []),
        Story.events(thread, (events) => void (stored = events.length)),
        Story.when(
          how === "queued, then edited"
            ? Thread.promoteQueued(thread)
            : Thread.send(thread, text, {
                deliveryIntent: how === "sent early" ? "steer" : "auto",
              }),
        ),
        Story.rejected(
          "OrchestratorCommandRejectedError",
          new RegExp(`exceeds 120,000 characters after expanding quotes \\(it has ${size}\\)`),
        ),
        Story.events(thread, (events) => NodeAssert.strictEqual(events.length, stored)),
        ...(how === "sent early" ? [Story.succeed(Provider.startTurn)] : []),
      );
    },
  );
});

describe("Spec: Stop reaches the work earlier turns left running", () => {
  const thread = Thread.ref("earlier-work");
  const reviewer = Thread.ref("earlier-work-reviewer");
  const newerModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
  const interrupts = interruptLog(thread);
  const options = {
    name: "earlier-work",
    defaultModel: { instanceId: ProviderInstanceId.make("claude"), model: "claude-opus" },
    providers: {
      claude: {
        driver: "claudeAgent",
        capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
        // A switch keeps a session that still reports work.
        hasPendingBackgroundWork: Effect.succeed(true),
        adapt: interrupts.adapt,
      },
      codex: { driver: "codex", adapt: interrupts.adapt },
    },
  } as const;
  const story = Story.make(options);
  const { claude: earlier, codex: newer } = story.providers;

  /** A subagent the reviewer started on its own thread; a workflow member has no item there. */
  const nested = (child: ThreadId, member = false): ProviderEventBuilder => {
    const native = Provider.nativeChild(thread, { child, status: "running", nativeTaskId: child });
    const parentNodeId = NodeId.make(`node:native:${reviewer}:root`);
    return {
      ...native,
      build: (turn, ctx) =>
        Effect.map(native.build(turn, ctx), (built) => ({
          ...built,
          events: built.events.flatMap((event): typeof built.events => {
            const own = { threadId: reviewer, runId: null };
            switch (event.type) {
              case "app_thread.created":
                return [
                  {
                    ...event,
                    appThread: {
                      ...event.appThread,
                      lineage: { ...event.appThread.lineage, parentThreadId: reviewer },
                    },
                  },
                ];
              case "subagent.updated":
                return [{ ...event, subagent: { ...event.subagent, ...own, parentNodeId } }];
              case "turn_item.updated":
                return member || event.turnItem.type !== "subagent"
                  ? []
                  : [
                      {
                        ...event,
                        turnItem: {
                          ...event.turnItem,
                          ...own,
                          providerThreadId: null,
                          providerTurnId: null,
                        },
                      },
                    ];
              case "node.updated":
                return event.node.kind === "subagent"
                  ? [
                      {
                        ...event,
                        node: { ...event.node, ...own, parentNodeId, rootNodeId: parentNodeId },
                      },
                    ]
                  : [event];
              default:
                return [event];
            }
          }),
        })),
    };
  };
  const statusOf = (p: OrchestrationV2ThreadProjection, id: string) =>
    p.turnItems.find((item) => item.id === id)?.status;
  /** The selected provider's session reports its goal after its turn ended. */
  const goal = reportsGoal(thread, "paused", { sessionScoped: true });
  const roster = Story.emit(
    Provider.backgroundTasks(thread, [{ taskId: "dev", kind: "command", description: "vp dev" }]),
  );
  let latestEarlierTurn: string | undefined;
  const rememberEarlierTurn = Story.projection(thread, ({ providerTurns }) => {
    latestEarlierTurn = providerTurns.at(-1)?.id;
  });
  /** Claude accepts Stop only for its latest turn, whichever turn started the work. */
  const earlierStop = (error?: "refused") =>
    ({
      _tag: "Answer" as const,
      op: earlier.interruptTurn,
      summary: error ?? "ok",
      answer: (calls) =>
        calls.answer(earlier.interruptTurn, (view) => {
          NodeAssert.strictEqual(view.providerTurnId, latestEarlierTurn);
          return error === undefined
            ? Exit.succeed(undefined)
            : Exit.fail(
                new ProviderAdapterProtocolError({ driver: view.driver, detail: "Not active." }),
              );
        }),
    }) satisfies Step;
  const twoEarlierTurns = [
    ...Story.runningTurn(thread, "first"),
    Story.emit(Provider.commandItem(thread, { id: "dev", command: "vp dev" })),
    roster,
    Story.emit(Provider.turnCompleted(thread)),
    Story.when(Thread.send(thread, "second")),
    ...Story.turnStarts(thread, "second"),
    rememberEarlierTurn,
    Story.emit(Provider.turnCompleted(thread)),
  ];

  it.effect.each(["thread.stop", "run.interrupt", "a plain run.interrupt"] as const)(
    "%s on a finished thread ends it all, down to nested subagents, and keeps the provider",
    (type) => {
      const tester = Thread.ref("earlier-work-tester");
      const member = Thread.ref("earlier-work-member");
      let old: OrchestrationV2ThreadProjection["providerThreads"][number] | undefined;
      let reports: Queue.Queue<ProviderAdapterEvent> | undefined;
      let probe = Effect.succeed(false);
      /** Claude's session also reports on its own, and is asked what still runs after a Stop. */
      const reporting: typeof interrupts.adapt = (stub) => {
        const adapter = interrupts.adapt(stub);
        return {
          ...adapter,
          openSession: Effect.fn("Story.reportingSession")(function* (input) {
            const session = yield* adapter.openSession(input);
            const own = yield* Queue.unbounded<ProviderAdapterEvent>();
            reports = own;
            return {
              ...session,
              events: Stream.merge(session.events, Stream.fromQueue(own), {
                haltStrategy: "left",
              }),
              hasPendingBackgroundWorkForThread: () => Effect.suspend(() => probe),
            };
          }),
        };
      };
      const stopsEarlier = {
        // The goal arrives while the cleanup waits to hear what still runs, after it read the row.
        "thread.stop": [
          Story.projection(thread, () => {
            probe = Effect.flatMap(Quiescence, (quiescence) =>
              quiescence.waiting(Effect.sleep("1 second")).pipe(Effect.as(false)),
            );
          }),
          earlierStop(),
          Story.emit(goal),
          Story.advance("1 second"),
        ],
        // The earlier session clears its own list first, as Cursor and Claude do.
        "run.interrupt": [
          Story.projection(thread, (p) => void (old = p.providerThreads[0])),
          {
            _tag: "Answer",
            op: earlier.interruptTurn,
            summary: "first reports an empty task list",
            answer: () =>
              Effect.suspend(() =>
                Queue.offer(reports!, {
                  type: "provider_thread.updated",
                  driver: old!.driver,
                  sessionScoped: true,
                  providerThread: { ...old!, status: "idle", pendingBackgroundTasks: [] },
                }),
              ),
          } satisfies Step,
          Story.projection(thread, (p) => {
            NodeAssert.deepStrictEqual(p.providerThreads[0]?.pendingBackgroundTasks, []);
            NodeAssert.strictEqual(statusOf(p, "dev"), "running");
          }),
          Story.emit(goal),
          earlierStop(),
        ],
        "a plain run.interrupt": [Story.emit(goal), earlierStop()],
      }[type];
      return Story.make({
        ...options,
        providers: {
          ...options.providers,
          claude: { ...options.providers.claude, adapt: reporting },
        },
      })(
        Story.runningTurn(thread, "first"),
        Story.emit(Provider.commandItem(thread, { id: "dev", command: "vp dev" })),
        Story.emit(
          Provider.nativeChild(thread, {
            child: reviewer,
            status: "running",
            nativeTaskId: "review",
          }),
        ),
        Story.emit(nested(tester)),
        Story.emit(nested(member, true)),
        roster,
        Story.emit(Provider.turnCompleted(thread, { childTurnsContinue: true })),
        Story.when(Thread.send(thread, "second")),
        Story.turnStarts(thread, "second"),
        rememberEarlierTurn,
        Story.emit(Provider.commandItem(thread, { id: "watch", command: "vp test --watch" })),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(Thread.send(thread, "third", { modelSelection: newerModel })),
        Story.turnStarts(thread, /third/, { provider: newer }),
        ...(type === "thread.stop"
          ? [Story.when(Thread.queue(thread, "follow-up", { modelSelection: newerModel }))]
          : []),
        Story.emit(Provider.turnFailed(thread, { message: "HTTP 502" })),
        Story.when(
          type === "thread.stop"
            ? Thread.stop(thread)
            : Thread.interrupt(thread, type === "run.interrupt" ? { holdQueue: true } : {}),
        ),
        Story.call(newer.interruptTurn, { threadId: thread }),
        Story.succeed(newer.interruptTurn),
        Story.call(earlier.interruptTurn, { threadId: thread }),
        stopsEarlier,
        Story.runs(thread, [
          "completed",
          "completed",
          "failed",
          ...(type === "thread.stop" ? ["queued:held" as const] : []),
        ]),
        Story.projection(thread, (p) => {
          NodeAssert.deepStrictEqual(
            [statusOf(p, "dev"), statusOf(p, "watch"), p.subagents[0]?.status],
            ["interrupted", "interrupted", "interrupted"],
          );
          const [old, current] = p.providerThreads;
          NodeAssert.strictEqual(p.thread.activeProviderThreadId, current?.id);
          NodeAssert.strictEqual(current?.driver, "codex");
          NodeAssert.strictEqual(current.goal?.objective, "all tests pass");
          NodeAssert.deepStrictEqual(old?.pendingBackgroundTasks, []);
        }),
        Story.projection(reviewer, (p) => {
          NodeAssert.deepStrictEqual(
            [p.nodes, p.subagents, p.turnItems].map((rows) => rows.map((row) => row.status)),
            [
              ["interrupted", "interrupted", "interrupted"],
              ["interrupted", "interrupted"],
              ["interrupted"],
            ],
          );
        }),
        ...[tester, member].map((child) =>
          Story.projection(child, (p) =>
            NodeAssert.deepStrictEqual(
              p.nodes.map((node) => node.status),
              ["interrupted"],
            ),
          ),
        ),
      );
    },
  );

  it.effect.each([
    { stop: "Stop", answer: "ends it", reached: true, ended: true },
    { stop: "Stop", answer: "refuses", reached: true, ended: false },
    { stop: "a plain interrupt", answer: "is not asked", reached: false, ended: false },
  ])(
    "before the new provider's first receipt, $stop: the earlier one $answer",
    ({ stop, reached, ended }) => {
      const settled = (status: string, tasks: number) =>
        Story.projection(thread, (p) => {
          NodeAssert.strictEqual(statusOf(p, "dev"), status);
          NodeAssert.strictEqual(p.providerThreads[0]?.pendingBackgroundTasks?.length, tasks);
          NodeAssert.strictEqual(p.thread.activeProviderThreadId, p.providerThreads[1]?.id);
        });
      let before: OrchestrationV2ThreadProjection | undefined;
      // A refused interrupt is retried.
      const expectedFailedEffects = reached && !ended ? ["provider-turn.interrupt"] : [];
      return Story.make({ ...options, expectedFailedEffects })(
        ...twoEarlierTurns,
        Story.when(Thread.send(thread, "third", { modelSelection: newerModel })),
        Story.call(newer.startTurn, { threadId: thread }),
        Story.succeed(newer.startTurn),
        Story.when(Thread.queue(thread, "follow-up", { modelSelection: newerModel })),
        Story.when(stop === "Stop" ? Thread.stop(thread) : Thread.interrupt(thread)),
        ...(reached ? [Story.call(earlier.interruptTurn, { threadId: thread })] : []),
        interrupts.sent(...(reached ? ["claude"] : [])),

        // Another Stop's late cleanup cannot end this work in this Stop's name.
        Story.projection(thread, (p) => void (before = p)),
        Story.when({
          _tag: "CommandBuilder",
          label: "an unrelated Stop settles",
          threadId: thread,
          build: Effect.fn("Story.unrelatedSettle")(function* (ctx, threadId) {
            const { providerTurns } = yield* projectionOf(ctx.orchestrator, threadId);
            return {
              type: "thread.background-work.settle" as const,
              commandId: ctx.nextCommandId("unrelated-settle"),
              threadId,
              providerThreadId: providerTurns[1]!.providerThreadId,
              providerTurnId: providerTurns[1]!.id,
              interruptedBy: CommandId.make("unrelated-stop"),
            };
          }),
        }),
        Story.projection(thread, (p) => NodeAssert.deepStrictEqual(p, before)),
        ...(reached ? [earlierStop(ended ? undefined : "refused")] : []),
        settled(ended ? "interrupted" : "running", ended ? 0 : 1),
        Story.runs(thread, ["completed", "completed", "running", "queued:held"]),
        interrupts.sent(...(reached ? ["claude"] : [])),

        // The new provider confirms its turn; the same Stop then reaches it.
        Story.emit(Provider.turnRunning(thread)),
        Story.call(newer.interruptTurn, { threadId: thread }),
        Story.emit(Provider.commandItem(thread, { id: "new", command: "vp build" })),
        Story.succeed(newer.interruptTurn),
        Story.emit(Provider.turnInterrupted(thread)),
        interrupts.sent(...(reached ? ["claude"] : []), "codex"),
        Story.runs(thread, ["completed", "completed", "interrupted", "queued:held"]),
        // Stop's own cleanup runs once it reads the confirmed turn. It ends that turn's work only.
        Story.advance("1 second"),
        ...(reached && !ended
          ? [Story.call(earlier.interruptTurn, { threadId: thread }), earlierStop("refused")]
          : []),
        Story.projection(thread, (p) => NodeAssert.strictEqual(statusOf(p, "new"), "interrupted")),
        settled(ended ? "interrupted" : "running", ended ? 0 : 1),
      );
    },
  );

  /** The approval card of the turn itself, as Codex reports it. */
  const approval = Provider.approvalRequest(thread, { id: "approval", background: true });
  const turnApproval: ProviderEventBuilder = {
    ...approval,
    build: (turn, ctx) =>
      Effect.map(approval.build(turn, ctx), (built) => ({
        ...built,
        events: built.events.map((event) => {
          const { runId, providerTurnId } = turn;
          switch (event.type) {
            case "node.updated":
              return { ...event, node: { ...event.node, runId, providerTurnId } };
            case "runtime_request.updated":
              return { ...event, runtimeRequest: { ...event.runtimeRequest, providerTurnId } };
            case "turn_item.updated":
              return { ...event, turnItem: { ...event.turnItem, runId, providerTurnId } };
            default:
              return event;
          }
        }),
      })),
  };

  it.effect("Stop reaches two conversations of one session, each through its own turn", () => {
    const single = Story.make({
      name: "earlier-conversation",
      providers: {
        codex: {
          driver: "codex",
          hasPendingBackgroundWork: Effect.succeed(true),
          adapt: interrupts.adapt,
        },
      },
    });
    const ended: Array<string> = [];
    const interrupted = [
      Story.call(Provider.interruptTurn, { threadId: thread }),
      {
        _tag: "Answer",
        op: Provider.interruptTurn,
        summary: "ok",
        answer: (calls) =>
          calls.answer(Provider.interruptTurn, (call) => {
            ended.push(call.providerTurnId);
            return Exit.succeed(undefined);
          }),
      } satisfies Step,
    ];
    return single(
      Story.runningTurn(thread, "first"),
      Story.emit(Provider.commandItem(thread, { id: "dev", command: "vp dev" })),
      roster,
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.send(thread, "second", { freshContext: true })),
      Story.turnStarts(thread, /second/),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.interrupt(thread)),
      interrupted,
      interrupted,
      Story.runs(thread, ["completed", "completed"]),
      Story.projection(thread, (p) => {
        NodeAssert.strictEqual(p.providerThreads.length, 2);
        NodeAssert.strictEqual(
          new Set(p.providerThreads.map((row) => row.providerSessionId)).size,
          1,
        );
        NodeAssert.deepStrictEqual(
          ended.toSorted(),
          p.providerTurns.map(({ id }) => id).toSorted(),
        );
        NodeAssert.strictEqual(statusOf(p, "dev"), "interrupted");
        NodeAssert.deepStrictEqual(p.providerThreads[0]?.pendingBackgroundTasks, []);
      }),
    );
  });

  it.effect("an unconfirmed Stop closes the turn's reply, command and open approval", () =>
    Story.make({ name: "stalled-run", responseStreamingMode: "paragraph" })(
      Story.runningTurn(thread, "first"),
      Story.emit(Provider.commandItem(thread, { id: "dev", command: "vp dev" })),
      Story.emit(
        Provider.assistantSnapshot(thread, { id: "reply", text: "Partial\n\n", streaming: true }),
      ),
      Story.emit(turnApproval),
      Story.when(Thread.stop(thread)),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      // The provider returns without ever ending the turn.
      Story.succeed(Provider.interruptTurn),
      Story.advance("2 seconds"),
      Story.runs(thread, ["interrupted"]),
      Story.projection(thread, (p) => {
        const reply = p.messages.find((message) => message.role === "assistant");
        NodeAssert.deepStrictEqual([reply?.text, reply?.streaming], ["Partial\n\n", false]);
        NodeAssert.deepStrictEqual(
          ["dev", "item:reply", "item:approval"].map((id) => statusOf(p, id)),
          ["interrupted", "interrupted", "interrupted"],
        );
        NodeAssert.deepStrictEqual(
          [p.attempts, p.providerTurns, p.nodes].map((rows) => rows.map((row) => row.status)),
          [["interrupted"], ["interrupted"], ["interrupted", "interrupted"]],
        );
        NodeAssert.strictEqual(p.runtimeRequests[0]?.status, "cancelled");
        NodeAssert.strictEqual(
          p.turnItems.filter((item) => item.type === "run_interrupt_result").length,
          1,
        );
      }),
    ),
  );
});

// regression: a turn listed an edit the user made before it as its own change.
describe("Spec: a turn owns only the changes made during it", () => {
  const thread = Thread.ref("manual-edit");

  it.effect.each(["steered into the last turn", "removed from the queue"] as const)(
    "a manual edit after a queued message was $0 is not the next turn's",
    (outcome) => {
      let cwd = "";
      let ends: ReadonlyArray<OrchestrationV2ThreadProjection["checkpoints"][number]> = [];
      let skippedOrdinal: number | undefined;
      const started = (text: string) => [
        Story.call(Provider.startTurn, { threadId: thread, text }),
        {
          _tag: "Answer",
          op: Provider.startTurn,
          summary: "ok",
          answer: (calls) =>
            calls.answer(Provider.startTurn, ({ raw }) => {
              cwd = raw.runtimePolicy.cwd ?? "";
              return Exit.succeed(undefined);
            }),
        } satisfies Step,
        Story.emit(Provider.turnRunning(thread)),
      ];
      const inWorkspace = (
        summary: string,
        run: Effect.Effect<void, PlatformError.PlatformError, NodeServices.NodeServices>,
      ): Step => ({
        _tag: "Answer",
        op: Provider.startTurn,
        summary,
        answer: () => run.pipe(Effect.orDie, Effect.provide(NodeServices.layer)),
      });
      const edit = (file: string) =>
        inWorkspace(
          `someone edits ${file}`,
          FileSystem.FileSystem.pipe(
            Effect.flatMap((fs) => fs.writeFileString(`${cwd}/${file}`, "Edited.\n")),
          ),
        );
      const git = (...args: ReadonlyArray<string>) =>
        ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
          spawner.string(ChildProcess.make("git", args, { cwd })),
        );
      // A restore reads these snapshots, so the edit has to be in the right one.
      const snapshots = inWorkspace(
        "the stored snapshots hold the edit where it was made",
        Effect.gen(function* () {
          const [first, next] = ends;
          // The skipped message's place in the thread names the next turn's starting snapshot.
          const baseline = `${next!.ref.slice(0, next!.ref.lastIndexOf("/"))}/${skippedOrdinal}`;
          NodeAssert.doesNotMatch(yield* git("show", `${first!.ref}:README.md`), /Edited/);
          NodeAssert.strictEqual(yield* git("show", `${baseline}:README.md`), "Edited.\n");
          NodeAssert.strictEqual(yield* git("show", `${next!.ref}:README.md`), "Edited.\n");
          NodeAssert.strictEqual(
            yield* git("diff", "--name-only", baseline, next!.ref),
            "agent.md\n",
          );
        }),
      );
      const changed = (expected: ReadonlyArray<ReadonlyArray<string>>) =>
        Story.projection(thread, ({ checkpoints }) =>
          NodeAssert.deepStrictEqual(
            checkpoints
              .filter((checkpoint) => checkpoint.runId !== null)
              .map((checkpoint) => [checkpoint.status, ...checkpoint.files.map((f) => f.path)]),
            expected,
          ),
        );
      return Story.make({ name: "manual-edit" })(
        Story.when(Thread.create(thread)),
        Story.when(Thread.send(thread, "first")),
        ...started("first"),
        Story.when(Thread.queue(thread, "queued")),
        Story.projection(thread, ({ runs }) => void (skippedOrdinal = runs[1]?.ordinal)),
        ...(outcome === "removed from the queue"
          ? [Story.when(Thread.cancelQueued(thread))]
          : [
              Story.when(Thread.promoteQueued(thread)),
              Story.call(Provider.steerTurn, { threadId: thread, text: "queued" }),
              Story.succeed(Provider.steerTurn),
            ]),
        Story.emit(Provider.turnCompleted(thread)),
        changed([["ready"]]),
        edit("README.md"),
        Story.when(Thread.send(thread, "next")),
        ...started("next"),
        edit("agent.md"),
        Story.emit(Provider.turnCompleted(thread)),
        changed([["ready"], ["ready", "agent.md"]]),
        Story.projection(thread, ({ checkpoints }) => {
          ends = checkpoints.filter((checkpoint) => checkpoint.runId !== null);
        }),
        snapshots,
      );
    },
  );
});

describe("Spec: Stop ends what the thread started", () => {
  const parent = Thread.ref("stop-tree-parent");
  const child = Thread.ref("stop-tree-child");
  const stopping = (type: "thread.stop" | "run.interrupt") =>
    Story.when(
      type === "thread.stop" ? Thread.stop(parent) : Thread.interrupt(parent, { holdQueue: true }),
    );
  const delegates = (from: ThreadId, task: string, as: ThreadId) => [
    Story.when(Thread.delegate(from, task, { as })),
    ...Story.turnStarts(as, new RegExp(task)),
  ];
  const watched = (thread: ThreadId, expected: ReadonlyArray<number>) =>
    Story.projection(thread, (p) =>
      NodeAssert.deepStrictEqual(
        (p.thread.pullRequests ?? []).flatMap((link) => (link.watch ? [link.number] : [])),
        expected,
      ),
    );

  it.effect.each(["thread.stop", "run.interrupt"] as const)(
    "%s ends delegated work at every level and leaves finished tasks alone",
    (type) => {
      const grandchild = Thread.ref("stop-tree-grandchild");
      const idle = Thread.ref("stop-tree-idle");
      const middle = Thread.ref("stop-tree-middle");
      const deep = Thread.ref("stop-tree-deep");
      return Story.make({ name: "stop-tree" })(
        Story.runningTurn(parent, "first"),
        Story.when(Thread.watchPr(parent, 1)),
        delegates(parent, "child", child),
        Story.when(Thread.watchPr(child, 2)),
        Story.rejected("OrchestratorDispatchError", /its parent thread watches/),
        delegates(child, "grandchild", grandchild),
        Story.when(Thread.queue(child, "child follow-up")),
        // Two tasks already finished; one of them left a task of its own running.
        delegates(parent, "idle", idle),
        Story.emit(Provider.turnCompleted(idle)),
        Story.call(Provider.steerTurn, { threadId: parent }),
        Story.succeed(Provider.steerTurn),
        delegates(parent, "middle", middle),
        delegates(middle, "deep", deep),
        // The parent hears of this one once it has read the first.
        Story.emit(Provider.turnCompleted(middle)),

        stopping(type),
        ...[parent, child, grandchild, deep].flatMap((thread) => Story.turnInterrupts(thread)),
        Story.runs(parent, ["interrupted"]),
        watched(parent, []),
        Story.runs(child, ["interrupted", "queued:held"]),
        Story.runs(grandchild, ["interrupted"]),
        Story.runs(deep, ["interrupted"]),
        // Its turn is over, but it still has a task open, so Stop reaches it as well.
        Story.call(Provider.interruptTurn, { threadId: middle }),
        Story.succeed(Provider.interruptTurn),
        Story.runs(middle, ["completed"]),
        Story.runs(idle, ["completed"]),
        Story.projection(idle, (p) =>
          NodeAssert.ok(!p.turnItems.some((item) => item.type === "run_interrupt_request")),
        ),
        Story.projection(parent, ({ subagents }) =>
          NodeAssert.deepStrictEqual(
            subagents.map((task) => task.completionDelivery?.state),
            ["disposed", "delivered", "disposed"],
          ),
        ),
      );
    },
  );

  // Scient: a launch that never reports its turn must not keep its children running.
  it.effect.each(["thread.stop", "run.interrupt"] as const)(
    "%s stops a delegated task while the parent's own turn is still unreported",
    (type) => {
      const interrupts = interruptLog(parent);
      return Story.make({
        name: "stop-before-receipt",
        providers: { codex: { driver: "codex", adapt: interrupts.adapt } },
      })(
        Story.when(Thread.create(parent)),
        Story.when(Thread.send(parent, "first")),
        Story.call(Provider.startTurn, { threadId: parent }),
        Story.succeed(Provider.startTurn),
        delegates(parent, "child", child),
        Story.when(Thread.queue(child, "child follow-up")),
        Story.when(Thread.queue(parent, "parent follow-up")),
        stopping(type),
        Story.turnInterrupts(child),
        Story.runs(child, ["interrupted", "queued:held"]),
        Story.runs(parent, ["running", "queued:held"]),
        interrupts.sent("codex"),
        Story.emit(Provider.turnRunning(parent)),
        Story.turnInterrupts(parent),
        interrupts.sent("codex", "codex"),
        Story.runs(parent, ["interrupted", "queued:held"]),
      );
    },
  );

  // Cursor can hold a steer for minutes while the agent's own subagents run.
  it.effect.each(["thread.stop", "run.interrupt"] as const)(
    "%s stops a delegated task while the provider still holds a steer",
    (type) =>
      Story.make({ name: "stop-during-steer" })(
        Story.runningTurn(parent, "first"),
        delegates(parent, "child", child),
        Story.when(Thread.steer(parent, "one more thing")),
        Story.call(Provider.steerTurn, { threadId: parent, text: /one more thing/ }),
        stopping(type),
        Story.turnInterrupts(parent),
        Story.turnInterrupts(child),
        Story.runs(child, ["interrupted"]),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
      ),
  );

  it.effect("a stopped task the user resumes reports to the parent again", () =>
    Story.make({ name: "resumed-child" })(
      Story.runningTurn(parent, "first"),
      delegates(parent, "child", child),
      stopping("run.interrupt"),
      Story.turnInterrupts(parent),
      Story.turnInterrupts(child),
      Story.when(Thread.continue(child)),
      Story.call(Provider.startTurn, { threadId: child }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(child)),
      Story.emit(Provider.assistantMessage(child, "CHILD_DONE")),
      Story.emit(Provider.turnCompleted(child)),
      // The result arrives with the note that the first try was stopped.
      Story.turnStarts(parent, /stopped[^]*CHILD_DONE|CHILD_DONE[^]*stopped/i),
      Story.projection(parent, ({ subagents }) =>
        NodeAssert.deepStrictEqual(subagents.map((task) => task.status).toSorted(), [
          "completed",
          "interrupted",
        ]),
      ),
    ),
  );

  it.effect.each([true, false])("a finished watch tells whether Stop ended it (%s)", (stopped) =>
    Story.make({ name: "finished-watch" })(
      Story.runningTurn(parent, "first"),
      Story.when(Thread.watchPr(parent, 7)),
      Story.emit(Provider.turnCompleted(parent)),
      Story.shell(parent, (shell) => NodeAssert.ok(!shell.latestRunStopRequested)),
      Story.when(stopped ? Thread.stop(parent) : Thread.unwatchPr(parent, 7)),
      Story.shell(parent, (shell) => {
        NodeAssert.strictEqual(shell.status, "completed");
        NodeAssert.deepStrictEqual(shell.pendingBackgroundTasks ?? [], []);
        NodeAssert.strictEqual(shell.latestRunStopRequested, stopped);
      }),
      Story.when(Thread.send(parent, "next")),
      Story.turnStarts(parent, /next/),
      Story.shell(parent, (shell) => NodeAssert.ok(!shell.latestRunStopRequested)),
    ),
  );

  it.effect("a stopped turn's agent cannot watch or delegate; the user still can watch", () => {
    /** The pull request page's own switch, which names no agent. */
    const userWatches = (watching: boolean): CommandBuilder => ({
      _tag: "CommandBuilder",
      label: `the user ${watching ? "watches" : "unwatches"} #4`,
      threadId: parent,
      build: (ctx, threadId) =>
        Effect.succeed({
          type: "thread.pull-request.watch",
          commandId: ctx.nextCommandId("user-watch"),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 4,
          watching,
        }),
    });
    const watchRefused = [
      Story.when(Thread.watchPr(parent, 5)),
      Story.rejected("OrchestratorDispatchError", /was stopped/),
    ];
    return Story.make({ name: "stop-barrier" })(
      Story.runningTurn(parent, "first"),
      Story.when(Thread.watchPr(parent, 4)),
      Story.when(Thread.stop(parent)),
      Story.call(Provider.interruptTurn, { threadId: parent }),
      Story.when(Thread.delegate(parent, "late task")),
      Story.rejected("OrchestratorDispatchError", /is stopping/),
      // A later run that never started does not hide that the turn was stopped.
      Story.when(Thread.queue(parent, "queued")),
      Story.when(Thread.cancelQueued(parent)),
      watchRefused,
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(parent)),
      watchRefused,
      Story.runs(parent, ["interrupted", "cancelled"]),
      watched(parent, []),
      Story.when(userWatches(true)),
      Story.when(userWatches(false)),
      Story.when(userWatches(true)),
      watched(parent, [4]),
    );
  });

  it.effect.each(["interrupted", "completed"] as const)(
    "a delegated task that was $0 closes its async question only if it was interrupted",
    (ending) =>
      Story.make({ name: "delegated-question" })(
        Story.runningTurn(parent, "first"),
        delegates(parent, "child", child),
        Story.emit(Provider.userInputRequest(child, { id: "question", responseMode: "message" })),
        // Its parent catches up on it while it still works, as after a restart.
        Story.when({
          _tag: "CommandBuilder",
          label: "reconciled while it works",
          threadId: child,
          build: Effect.fn("Story.reconciledChild")(function* (ctx, threadId) {
            const { runs } = yield* projectionOf(ctx.orchestrator, threadId);
            yield* ctx.orchestrator
              .recoverDelegatedTask(threadId, { sourceRunId: runs[0]!.id })
              .pipe(Effect.orDie);
            // A step has to send something; looking at the thread changes nothing in it.
            return {
              type: "thread.visit" as const,
              commandId: ctx.nextCommandId("visit"),
              threadId,
              visitedAt: DateTime.formatIso(yield* DateTime.now),
            };
          }),
        }),
        Story.runs(child, ["running"]),
        Story.projection(child, ({ runtimeRequests: [request] }) =>
          NodeAssert.strictEqual(request?.status, "pending"),
        ),
        ...(ending === "completed"
          ? [Story.emit(Provider.turnCompleted(child))]
          : [Story.when(Thread.stop(child)), ...Story.turnInterrupts(child)]),
        Story.call(Provider.steerTurn, { threadId: parent }),
        Story.succeed(Provider.steerTurn),
        Story.runs(child, [ending]),
        Story.projection(child, ({ runtimeRequests: [request] }) =>
          NodeAssert.deepStrictEqual(
            [request?.status, request?.decision],
            ending === "interrupted" ? ["resolved", "cancel"] : ["pending", undefined],
          ),
        ),
      ),
  );

  it.effect("Stop ends a run whose turn already finished", () =>
    Story.make({ name: "stop-finished-turn" })(
      Story.runningTurn(parent, "first"),
      Story.emit(turnEnded(parent, "completed")),
      Story.when(Thread.queue(parent, "follow-up")),
      Story.runs(parent, ["running", "queued"]),
      Story.when(Thread.stop(parent)),
      Story.call(Provider.interruptTurn, { threadId: parent }),
      Story.succeed(Provider.interruptTurn),
      Story.advance("2 seconds"),
      Story.runs(parent, ["interrupted", "queued:held"]),
      Story.projection(parent, (p) => {
        NodeAssert.ok(p.turnItems.some((item) => item.type === "run_interrupt_result"));
        NodeAssert.strictEqual(p.providerTurns[0]?.status, "completed");
      }),
    ),
  );
});
