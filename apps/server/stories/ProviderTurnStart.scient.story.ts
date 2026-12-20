import { describe, it } from "@effect/vitest";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Regressions: Provider turn startup", () => {
  it.effect("a native conversation fork's second turn reuses its loaded clone", () => {
    const parent = Thread.ref("loaded-fork-source");
    const thread = Thread.ref("loaded-fork");
    return Story.make({
      name: "loaded-fork-second-turn",
      providers: { codex: { scriptResumeThread: true } },
    })(
      Story.runningTurn(parent, "Original constraints"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, thread)),
      Story.when(Thread.send(thread, "Keep the first decision")),
      Story.call(Provider.forkThread, { threadId: thread }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(thread, "Keep the first decision"),
      Story.emit(Provider.turnCompleted(thread)),
      // A native resume here would be an unscripted Provider.resumeThread call.
      Story.when(Thread.send(thread, "Keep the second decision")),
      Story.turnStarts(thread, "Keep the second decision"),
      Story.emit(Provider.turnCompleted(thread)),
    );
  });
});
