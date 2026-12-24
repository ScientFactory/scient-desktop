import { describe, it } from "@effect/vitest";
import { type ProviderInteractionMode, ScheduledTaskId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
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

describe("Spec: Stop between native acceptance and the first turn receipt", () => {
  const story = Story.make({ name: "stop-after-acceptance" });
  const thread = Thread.ref("stop-after-acceptance");
  const lateReceipt = [
    Story.when(Thread.create(thread)),
    Story.when(Thread.send(thread, "first")),
    Story.call(Provider.startTurn, { threadId: thread, text: "first" }),
    Story.succeed(Provider.startTurn),
    Story.when(Thread.stop(thread)),
    Story.runs(thread, ["running"]),
    Story.emit(Provider.turnRunning(thread)),
    Story.call(Provider.interruptTurn, { threadId: thread }),
  ];

  it.effect("sends one interrupt even when the outbox retries before the provider answers", () =>
    story(
      ...lateReceipt,
      Story.advance("1 second"),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.runs(thread, ["interrupted"]),
      Story.when(Thread.send(thread, "next")),
      Story.turnStarts(thread, "next"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["interrupted", "completed"]),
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
