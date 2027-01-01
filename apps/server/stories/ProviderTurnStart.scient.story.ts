import { assert, it } from "@effect/vitest";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

it.effect("a fork reads only missed prompts with files the provider still needs", () => {
  const parent = Thread.ref("parent");
  const thread = Thread.ref("retry-files");
  const reads: Array<ReadonlyArray<RunId | null> | undefined> = [];
  const story = Story.make({
    name: "fork-retry-files",
    wrapProjectionStore: (store) => ({
      ...store,
      getProviderSwitchHistory: (id, runIds) => {
        if (id === thread) reads.push(runIds);
        return store.getProviderSwitchHistory(id, runIds);
      },
    }),
  });
  const image = (id: string) => ({
    type: "image" as const,
    id,
    name: `${id}.png`,
    mimeType: "image/png",
    sizeBytes: 1,
  });
  const turn = (attachments: ReadonlyArray<string>) => [
    Story.call(Provider.startTurn, { threadId: thread, attachments }),
    Story.succeed(Provider.startTurn),
    Story.emit(Provider.turnRunning(thread)),
  ];
  return story(
    Story.runningTurn(parent, "Start"),
    Story.emit(Provider.turnCompleted(parent)),
    Story.when(Thread.fork(parent, thread, { sideChat: true })),
    Story.when(Thread.send(thread, "First", { attachments: [image("first")] })),
    Story.call(Provider.forkThread, { threadId: thread }),
    Story.succeed(Provider.forkThread),
    turn(["first.png"]),
    Story.emit(Provider.turnInterrupted(thread, { promptDropped: true })),
    Story.when(Thread.send(thread, "Retry")),
    turn(["first.png"]),
    Story.emit(Provider.turnCompleted(thread)),
    Story.when(Thread.send(thread, "Text only")),
    turn([]),
    Story.emit(Provider.turnInterrupted(thread, { promptDropped: true })),
    Story.projection(thread, ({ runs }) => {
      assert.deepEqual(reads, [[runs[0]!.id]]);
      reads.length = 0;
    }),
    Story.when(Thread.send(thread, "Second", { attachments: [image("second")] })),
    turn(["second.png"]),
    Story.projection(thread, () => assert.deepEqual(reads, [])),
    Story.emit(Provider.turnInterrupted(thread, { promptDropped: true })),
    Story.when(Thread.send(thread, "Retry again")),
    turn(["second.png"]),
    Story.projection(thread, ({ runs }) => assert.deepEqual(reads, [[runs.at(-2)!.id]])),
  );
});
