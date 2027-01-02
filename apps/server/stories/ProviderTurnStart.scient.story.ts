import { assert, it } from "@effect/vitest";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { ProjectionStoreReadError } from "../src/orchestration-v2/ProjectionStore.ts";
import { adaptSession } from "../testkit/story/ScientStory.ts";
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

it.effect(
  "fails a run whose start never got past a broken read, once its retries are used up",
  () => {
    const thread = Thread.ref("start-gives-up");
    return Story.make({
      name: "start-gives-up",
      wrapProjectionStore: (store) => ({
        ...store,
        getProviderWakeUpIds: (threadId) =>
          Effect.fail(new ProjectionStoreReadError({ threadId, cause: "database unavailable" })),
      }),
    })(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "Start my work")),
      ...[100, 200, 400, 800].flatMap((delay) => [
        Story.runs(thread, ["starting"]),
        Story.advance(Duration.millis(delay)),
      ]),
      Story.projection(thread, ({ attempts, nodes, runs, turnItems }) => {
        assert.deepInclude(runs[0], { status: "failed", startedAt: null });
        assert.deepInclude(attempts[0], { status: "failed", startedAt: null });
        assert.equal(nodes.find(({ id }) => id === runs[0]?.rootNodeId)?.status, "failed");
        assert.deepEqual(
          turnItems.flatMap((item) => (item.type === "error" ? [item.failure.message] : [])),
          [
            "Scient could not start this turn. Send the message again; if it keeps failing, check the server logs.",
          ],
        );
      }),
    );
  },
);

it.effect.each([
  // A provider that cannot fork a working parent can still fork one that is done.
  { parentIs: "idle", canForkWhileSourceRunning: false, forks: true },
  // The parent takes its next message after the side chat's fork was planned.
  { parentIs: "working again", canForkWhileSourceRunning: true, forks: true },
  { parentIs: "working again", canForkWhileSourceRunning: false, forks: false },
])(
  "a parent that is $parentIs forks natively: $forks",
  ({ parentIs, canForkWhileSourceRunning, forks }) => {
    const parent = Thread.ref("side-chat-parent");
    const side = Thread.ref("side-chat");
    const question = "What is the main thread doing?";
    const forkedFor: Array<readonly [string | undefined, boolean]> = [];
    return Story.make({
      name: "side-chat-native-fork",
      providers: {
        codex: {
          capabilities: { threads: { canForkWhileSourceRunning } },
          adapt: adaptSession((session) => ({
            ...session,
            forkThread: (fork) => {
              forkedFor.push([
                fork.message?.text,
                fork.providerTurnId === fork.sourceProviderTurns?.at(-1)?.id,
              ]);
              return session.forkThread(fork);
            },
          })),
        },
      },
    })(
      Story.runningTurn(parent, "PARENT_PROMPT"),
      Story.emit(Provider.turnCompleted(parent)),
      // A rolled-back turn is gone from the parent's native conversation.
      Story.when(Thread.send(parent, "ROLLED_BACK")),
      Story.turnStarts(parent, /ROLLED_BACK/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.rollback(parent, 1, { restoreFiles: false })),
      Story.call(Provider.rollbackThread, { threadId: parent }),
      Story.succeed(Provider.rollbackThread),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(
        Thread.send(side, question),
        ...(parentIs === "idle" ? [] : [Thread.send(parent, "MORE_WORK")]),
      ),
      ...(forks
        ? [
            Story.call(Provider.forkThread, { threadId: side, sourceTurnOrdinals: [1] }),
            Story.succeed(Provider.forkThread),
          ]
        : []),
      Story.call(Provider.startTurn, {
        threadId: side,
        text: forks
          ? /^(?![\s\S]*PARENT_PROMPT)[\s\S]*What is the main thread doing\?/
          : /^(?![\s\S]*(ROLLED_BACK|MORE_WORK))[\s\S]*PARENT_PROMPT[\s\S]*What is the main thread doing\?/,
      }),
      Story.succeed(Provider.startTurn),
      ...(parentIs === "idle" ? [] : Story.turnStarts(parent, /MORE_WORK/)),
      Story.projection(side, ({ contextHandoffs, contextTransfers, providerThreads }) => {
        assert.deepEqual(forkedFor, forks ? [["PARENT_PROMPT", true]] : []);
        assert.deepEqual(
          contextTransfers.map(({ status }) => status),
          [forks ? "consumed" : "resolved_portable"],
        );
        // The side chat's own note comes first; only an unforked one also carries the history.
        assert.deepEqual(
          contextHandoffs.map(({ strategy }) => strategy),
          ["manual_context", ...(forks ? [] : ["full_thread_summary" as const])],
        );
        assert.deepEqual(
          providerThreads[0]?.handoffIds,
          contextHandoffs.map(({ id }) => id),
        );
      }),
    );
  },
);
