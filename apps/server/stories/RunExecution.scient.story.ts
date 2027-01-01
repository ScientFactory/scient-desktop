import { assert, it } from "@effect/vitest";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

it.effect(
  "a Stop that a completed turn overtook keeps its reason and the turn's checkpoint",
  () => {
    const thread = Thread.ref("stop-overtaken");
    return Story.make({ name: "stop-overtaken" })(
      Story.runningTurn(thread, "first"),
      Story.when(Thread.interrupt(thread)),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      // The provider finishes before the Stop it accepted reaches it.
      Story.emit(Provider.noWait(Provider.turnCompleted(thread))),
      Story.succeed(Provider.interruptTurn),
      Story.runs(thread, ["interrupted"]),
      Story.projection(thread, ({ checkpoints, runs, turnItems }) => {
        assert.deepEqual(
          turnItems.flatMap((item) => (item.type === "run_interrupt_result" ? [item.message] : [])),
          ["Stopped by user"],
        );
        const checkpoint = checkpoints.find(({ id }) => id === runs[0]!.checkpointId);
        assert.deepInclude(checkpoint, { runId: runs[0]!.id, ordinalWithinScope: 1 });
      }),
    );
  },
);
