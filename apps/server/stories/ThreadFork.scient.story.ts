import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  RunId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexProviderCapabilities } from "../src/orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Effect from "effect/Effect";

import { makeRun, makeTurnItem, runEvent } from "../testkit/PersistenceFixtures.ts";
import type { CommandBuilder } from "../testkit/story/ThreadCommands.ts";
import { altersCommand, answers, makeLegacyRecords } from "../testkit/story/ScientStory.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

/** Forks or merges back at one run instead of the source's latest. */
const atRun = (command: CommandBuilder, ordinal: number): CommandBuilder =>
  altersCommand(command, (built, projectionOf, source) =>
    Effect.map(projectionOf(source!), ({ runs }) => {
      const run = runs.find((candidate) => candidate.ordinal === ordinal);
      assert.isDefined(run);
      return built.type === "thread.fork"
        ? { ...built, sourcePoint: { type: "run", runId: run.id } }
        : built;
    }),
  );

const rewinds = (t: ThreadId, ordinal: number) => [
  Story.when(Thread.rollback(t, ordinal, { restoreFiles: false })),
  Story.call(Provider.rollbackThread, { threadId: t }),
  Story.succeed(Provider.rollbackThread),
];

const forksNatively = (t: ThreadId, sourceTurnOrdinal?: number) => [
  Story.call(Provider.forkThread, {
    threadId: t,
    ...(sourceTurnOrdinal === undefined ? {} : { sourceTurnOrdinal }),
  }),
  Story.succeed(Provider.forkThread),
];

describe("Spec: where a fork starts", () => {
  const story = Story.make({ name: "fork-boundary" });
  const { codex } = story.providers;

  it.effect("a fork at an earlier turn keeps its own boundary and its own rewinds", () => {
    const source = Thread.ref("boundary-source");
    const fork = Thread.ref("boundary-fork");
    let sourceRunId: RunId | undefined;
    let visibleItems = 0;
    return story(
      Story.runningTurn(source, "ALPHA"),
      Story.emit(Provider.assistantMessage(source, "ALPHA_ANSWER")),
      Story.emit(Provider.turnCompleted(source)),
      Story.when(Thread.send(source, "BETA")),
      ...answers(source, codex, "BETA"),
      Story.when(atRun(Thread.fork(source, fork), 1)),
      Story.when(Thread.send(fork, "FORK_FIRST")),
      ...forksNatively(fork, 1),
      ...answers(fork, codex, "FORK_FIRST"),
      Story.projection(source, ({ runs }) => {
        sourceRunId = runs[0]?.id;
      }),
      Story.projection(fork, ({ contextTransfers, providerThreads, thread, visibleTurnItems }) => {
        visibleItems = visibleTurnItems.length;
        assert.deepEqual(
          visibleTurnItems.slice(0, 2).map(({ item, visibility }) => [item.type, visibility]),
          [
            ["user_message", "inherited"],
            ["assistant_message", "inherited"],
          ],
        );
        const first = visibleTurnItems[0]?.item;
        assert.equal(first?.type === "user_message" && first.inputIntent, "turn_start");
        assert.notInclude(JSON.stringify(visibleTurnItems), "BETA");
        // The boundary is the fork's own fact, so it outlives its source.
        const marker = visibleTurnItems.find(({ item }) => item.type === "fork");
        assert(marker?.item.type === "fork");
        assert.equal(marker.visibility, "local");
        assert.equal(marker.item.threadId, fork);
        assert.deepEqual(
          [
            marker.item.runId,
            marker.item.nodeId,
            marker.item.providerTurnId,
            marker.item.nativeItemRef,
          ],
          [null, null, null, null],
        );
        assert.deepEqual(marker.item.source, {
          type: "run",
          threadId: source,
          runId: sourceRunId!,
        });
        assert.equal(thread.forkLineage?.originThreadId, source);
        const [transfer] = contextTransfers;
        assert.equal(transfer?.status, "consumed");
        assert.equal(transfer?.resolution?.strategy, "native_fork");
        assert.equal(transfer?.sourcePoint.threadId, source);
        assert.equal(transfer?.sourcePoint.runId, sourceRunId);
        assert.isNotNull(providerThreads[0]?.forkedFrom);
      }),
      Story.events(fork, (events) => {
        assert.lengthOf(
          events.filter(
            (event) => event.type === "turn-item.updated" && event.payload.type === "fork",
          ),
          1,
        );
      }),
      Story.shell(fork, (shell) => {
        assert.equal(shell.lineage.relationshipToParent, "fork");
        assert.equal(shell.lineage.parentThreadId, source);
        assert.isNull(shell.forkedFrom);
        assert.equal(shell.visibleItemCount, visibleItems);
      }),

      // Rewinding inside the fork leaves what it inherited alone.
      Story.when(Thread.send(fork, "FORK_SECOND")),
      ...answers(fork, codex, "FORK_SECOND"),
      ...rewinds(fork, 1),
      Story.when(Thread.send(fork, "FORK_THIRD")),
      ...answers(fork, codex, "FORK_THIRD"),
      Story.projection(fork, ({ visibleTurnItems }) => {
        assert.deepEqual(
          visibleTurnItems.flatMap(({ item }) => (item.type === "user_message" ? [item.text] : [])),
          ["ALPHA", "FORK_FIRST", "FORK_THIRD"],
        );
      }),
    );
  });
  it.effect.each(["interrupted", "failed"] as const)(
    "a fork of an %s turn carries its ancestors, not rewound or later turns",
    (status) => {
      const grandparent = Thread.ref("bounded-grandparent");
      const parent = Thread.ref("bounded-parent");
      const fork = Thread.ref("bounded-fork");
      return story(
        Story.runningTurn(grandparent, "GRANDPARENT_REWOUND"),
        Story.emit(Provider.turnCompleted(grandparent)),
        ...rewinds(grandparent, 0),
        Story.when(Thread.send(grandparent, "GRANDPARENT_KEPT")),
        ...answers(grandparent, codex, "GRANDPARENT_KEPT"),
        Story.when(Thread.fork(grandparent, parent)),
        Story.when(Thread.send(parent, "PARENT_REWOUND")),
        ...answers(parent, codex, /PARENT_REWOUND$/),
        ...rewinds(parent, 0),
        Story.when(Thread.send(parent, "PARENT_BOUNDARY")),
        Story.turnStarts(parent, /PARENT_BOUNDARY$/),
        Story.emit(
          status === "failed"
            ? Provider.turnFailed(parent, { message: "Provider failed" })
            : Provider.turnInterrupted(parent),
        ),
        Story.when(Thread.send(parent, "PARENT_LATER")),
        ...answers(parent, codex, /PARENT_LATER$/),
        Story.when(atRun(Thread.fork(parent, fork), 2)),
        Story.when(Thread.send(fork, "CONTINUE")),
        ...answers(
          fork,
          codex,
          /^(?![\s\S]*(REWOUND|PARENT_LATER))[\s\S]*GRANDPARENT_KEPT[\s\S]*PARENT_BOUNDARY[\s\S]*CONTINUE$/,
        ),
        Story.projection(fork, ({ contextHandoffs, contextTransfers, providerThreads }) => {
          assert.equal(contextTransfers[0]?.resolution?.strategy, "portable_context");
          assert.lengthOf(contextHandoffs, 1);
          assert.isNull(providerThreads[0]?.forkedFrom);
        }),
      );
    },
  );

  it.effect("a fork whose native source is gone says so once, without leaking its error", () => {
    const source = Thread.ref("gone-source");
    const fork = Thread.ref("gone-fork");
    return story(
      Story.runningTurn(source, "SOURCE_REQUEST"),
      Story.emit(Provider.turnCompleted(source)),
      Story.when(Thread.fork(source, fork)),
      Story.when(Thread.send(fork, "CONTINUE")),
      Story.call(Provider.forkThread, { threadId: fork }),
      Story.fail(
        Provider.forkThread,
        Provider.forkError("Session not found: gone; authorization=BearerSyntheticSecret"),
      ),
      ...answers(fork, codex, /SOURCE_REQUEST[\s\S]*CONTINUE$/),
      Story.projection(fork, ({ contextTransfers, providerThreads, turnItems }) => {
        // Consuming the transfer stops later sends from trying the native fork again.
        assert.equal(contextTransfers[0]?.status, "consumed");
        assert.equal(contextTransfers[0]?.resolution?.strategy, "portable_context");
        assert.isNull(providerThreads[0]?.forkedFrom);
        const notices = turnItems.flatMap((item) =>
          item.type === "system_notice" ? [item.message] : [],
        );
        assert.lengthOf(notices, 1);
        assert.include(notices[0], "Session not found: gone");
        assert.notInclude(notices[0], "BearerSyntheticSecret");
        assert.isFalse(turnItems.some((item) => item.type === "error"));
      }),
    );
  });

  it.effect("a fork uses what the source session negotiated, not what the agent promises", () => {
    const source = Thread.ref("negotiated-source");
    const fork = Thread.ref("negotiated-fork");
    return Story.make({
      name: "negotiated-fork",
      providers: {
        codex: {
          driver: "antigravity",
          // Before a session negotiates, an ACP adapter cannot know the agent forks.
          adapt: (adapter) => ({
            ...adapter,
            getCapabilities: () =>
              Effect.succeed({
                ...CodexProviderCapabilities,
                threads: {
                  ...CodexProviderCapabilities.threads,
                  canForkThread: false,
                  canForkFromTurn: false,
                },
              }),
          }),
        },
      },
    })(
      Story.runningTurn(source, "SOURCE_REQUEST"),
      Story.emit(Provider.turnCompleted(source)),
      Story.when(Thread.fork(source, fork)),
      Story.when(Thread.send(fork, "CONTINUE")),
      ...forksNatively(fork),
      ...answers(fork, codex, "CONTINUE"),
      Story.projection(fork, ({ contextHandoffs }) => assert.isEmpty(contextHandoffs)),
    );
  });

  it.effect("the first fork of an ungrouped thread groups both; side chats stay out", () => {
    const source = Thread.ref("group-source");
    const side = Thread.ref("group-side");
    const first = Thread.ref("group-first");
    const second = Thread.ref("group-second");
    let group: unknown;
    const grouped = (t: ThreadId) =>
      Story.projection(t, ({ thread }) => assert.deepEqual(thread.group, group as never));
    const ungrouped = (t: ThreadId) =>
      Story.projection(t, ({ thread }) => assert.isNull(thread.group ?? null));
    return Story.make({ name: "fork-groups", threadGroupsEnabled: true })(
      Story.when(Thread.create(source, { title: "Experiments" })),
      Story.when(Thread.send(source, "SOURCE_REQUEST")),
      ...answers(source, codex, "SOURCE_REQUEST"),
      Story.when(Thread.fork(source, side, { sideChat: true })),
      ungrouped(side),
      ungrouped(source),
      Story.when(Thread.fork(source, first)),
      Story.projection(source, ({ thread }) => {
        group = thread.group;
        assert.equal(thread.group?.name, "Experiments");
      }),
      grouped(first),
      Story.when(Thread.fork(source, second)),
      grouped(second),
      grouped(source),
      ungrouped(side),
    );
  });

  it.effect("a fork links its parent's pull request and watches it only when asked", () => {
    const parent = Thread.ref("watch-parent");
    const fork = Thread.ref("watch-fork");
    let before: unknown;
    const parentUnchanged = Story.shell(parent, (shell) =>
      assert.deepEqual(shell, before as never),
    );
    const watching = (count: number) =>
      Story.shell(fork, (shell) => {
        assert.lengthOf(shell.pullRequests ?? [], 1);
        assert.lengthOf(
          (shell.pullRequests ?? []).filter(({ watch }) => watch !== undefined),
          count,
        );
        assert.lengthOf(shell.pendingBackgroundTasks ?? [], count);
      });
    return story(
      Story.when(Thread.create(parent)),
      Story.when(Thread.send(parent, "Open a PR")),
      ...answers(parent, codex, "Open a PR"),
      Story.when(Thread.watchPr(parent, 99)),
      Story.when(Thread.fork(parent, fork)),
      Story.shell(parent, (shell) => {
        before = shell;
        assert.lengthOf(shell.pendingBackgroundTasks ?? [], 1);
      }),
      watching(0),
      // A check meant for the parent's watch must not wake the fork.
      Story.when(
        altersCommand(Thread.unwatchPr(fork, 99), (built, projectionOf) =>
          Effect.map(projectionOf(parent), ({ thread }) => {
            const [link] = thread.pullRequests ?? [];
            assert.isDefined(link?.watch);
            return {
              type: "thread.pull-request-watch.sync",
              commandId: built.commandId,
              threadId: fork,
              host: link.host,
              repository: link.repository,
              number: link.number,
              startedAt: link.watch.startedAt,
              watch: link.watch,
              wake: {
                messageId: MessageId.make("unwanted-wake"),
                text: "A check failed",
                notification: {
                  source: { kind: "monitor" },
                  outcome: "updated",
                  summary: "A check failed",
                },
              },
            };
          }),
        ),
      ),
      Story.rejected("OrchestratorDispatchError", /./),
      Story.runs(fork, []),
      Story.advance("1 second"),
      Story.when(Thread.watchPr(fork, 99)),
      watching(1),
      parentUnchanged,
      Story.when(Thread.unwatchPr(fork, 99)),
      watching(0),
      parentUnchanged,
    );
  });
});

describe("Spec: side chats", () => {
  const story = Story.make({ name: "scient-side-chats" });
  const { codex } = story.providers;

  it.effect(
    "a side chat of an idle thread keeps its own access mode and adds only its framing",
    () => {
      const parent = Thread.ref("idle-parent");
      const side = Thread.ref("idle-side");
      return story(
        Story.runningTurn(parent, "PARENT_WORK"),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.setRuntimeMode(parent, "approval-required")),
        Story.projection(side, ({ thread }) => assert.equal(thread.runtimeMode, "full-access")),
        Story.when(Thread.setRuntimeMode(side, "auto")),
        Story.projection(parent, ({ thread }) =>
          assert.equal(thread.runtimeMode, "approval-required"),
        ),
        Story.when(
          Thread.send(side, "QUESTION", {
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "side-model" },
          }),
        ),
        ...forksNatively(side),
        ...answers(
          side,
          codex,
          /^(?![\s\S]*(Main thread activity|PARENT_WORK))[\s\S]*You are in a side chat beside the main thread\.[\s\S]*QUESTION$/,
        ),
        Story.projection(side, ({ contextHandoffs, thread, turnItems }) => {
          assert.equal(thread.runtimeMode, "auto");
          assert.lengthOf(contextHandoffs, 1);
          // The side chat does not show the parent's run, so its model is no baseline.
          assert.isFalse(
            turnItems.some(
              (item) => item.type === "user_message" && item.modelSwitch !== undefined,
            ),
          );
        }),
      );
    },
  );

  it.effect("a side chat waits for its parent's new worktree, also after its setup ended", () => {
    const legacy = makeLegacyRecords();
    return Story.make({
      name: "side-chat-worktree",
      wrapProjectionStore: legacy.wrapProjectionStore,
    })(
      ...(["preparing", "failed", "interrupted"] as const).flatMap((status) => {
        const parent = Thread.ref(`worktree-parent-${status}`);
        return [
          Story.when(Thread.create(parent)),
          Story.when(
            legacy.before(Thread.updateMetadata(parent, { title: status }), ({ thread }) => {
              const at = thread.createdAt;
              return [
                runEvent(
                  `worktree-run-${status}`,
                  "run.created",
                  makeRun(parent, RunId.make(`worktree-run-${status}`), at, {
                    status,
                    startedAt: null,
                    completedAt: status === "preparing" ? null : at,
                    workspacePreparation: { type: "worktree", baseRef: "main" },
                  }),
                ),
              ];
            }),
          ),
          Story.when(
            Thread.fork(parent, Thread.ref(`worktree-side-${status}`), { sideChat: true }),
          ),
          Story.rejected("OrchestratorDispatchError", /has no worktree yet/),
        ];
      }),
    );
  });

  it.effect("archiving one side chat leaves its parent; one still delegating outlives it", () => {
    const parent = Thread.ref("archive-parent");
    const quiet = Thread.ref("archive-quiet");
    const delegating = Thread.ref("archive-delegating");
    const child = Thread.ref("archive-child");
    const archived = (t: ThreadId, expected: boolean) =>
      Story.projection(t, ({ thread }) => assert.equal(thread.archivedAt !== null, expected));
    return story(
      Story.runningTurn(parent, "PARENT_WORK"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, quiet, { sideChat: true })),
      Story.when(Thread.fork(parent, delegating, { sideChat: true })),
      Story.when(Thread.send(delegating, "Delegate a review")),
      ...forksNatively(delegating),
      Story.turnStarts(delegating, /Delegate a review$/),
      Story.when(Thread.delegate(delegating, "Review", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /Review/),
      Story.emit(Provider.turnCompleted(delegating)),
      Story.when(Thread.archive(quiet)),
      archived(parent, false),
      Story.when(Thread.archive(parent)),
      Story.call(Provider.unloadThread, { threadId: parent }),
      Story.succeed(Provider.unloadThread),
      archived(parent, true),
      archived(delegating, false),
    );
  });

  it.effect("a side chat of a working thread reads its ancestors and live turn in order", () => {
    const grandparent = Thread.ref("busy-grandparent");
    const parent = Thread.ref("busy-parent");
    const side = Thread.ref("busy-side");
    const legacy = makeLegacyRecords();
    const taken = (source: ThreadId, target: ThreadId, sideChat: boolean) =>
      Story.when(Thread.fork(source, target, sideChat ? { sideChat } : {}));
    return Story.make({
      name: "side-chat-busy",
      wrapProjectionStore: legacy.wrapProjectionStore,
    })(
      Story.runningTurn(grandparent, "GRANDPARENT_REQUEST"),
      Story.emit(Provider.turnCompleted(grandparent)),
      Story.when(Thread.fork(grandparent, parent)),
      Story.when(Thread.send(parent, "PARENT_REWOUND")),
      ...forksNatively(parent),
      ...answers(parent, codex, "PARENT_REWOUND"),
      ...rewinds(parent, 0),
      Story.when(
        legacy.before(Thread.send(parent, "PARENT_RUNNING"), ({ thread }) => [
          {
            id: EventId.make("imported-thread"),
            type: "thread.metadata-updated",
            threadId: parent,
            occurredAt: thread.createdAt,
            payload: { ...thread, historyOrigin: "v1_import" },
          },
          {
            id: EventId.make("imported-item"),
            type: "turn-item.updated",
            threadId: parent,
            occurredAt: thread.createdAt,
            payload: makeTurnItem(parent, TurnItemId.make("imported-item"), thread.createdAt, {
              type: "user_message",
              createdBy: "user",
              creationSource: "web",
              inputIntent: "turn_start",
              messageId: MessageId.make("imported-message"),
              text: "PARENT_IMPORTED",
              attachments: [],
            }),
          },
        ]),
      ),
      Story.turnStarts(parent, /PARENT_RUNNING$/),
      Story.when(Thread.queue(parent, "PARENT_QUEUED")),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.projection(side, ({ contextTransfers, thread }) => {
        assert.isTrue(thread.lineage.sideChat);
        assert.isNull(thread.forkedFrom);
        assert.deepEqual(contextTransfers[0]?.sourcePoint, { threadId: parent });
      }),
      taken(side, Thread.ref("busy-nested"), true),
      Story.rejected("OrchestratorDispatchError", /./),
      // Either would lock the side chat before its parent, against the delete cascade.
      taken(side, parent, true),
      Story.rejected("OrchestratorThreadAlreadyExistsError"),
      taken(parent, side, true),
      Story.rejected("OrchestratorThreadAlreadyExistsError"),
      taken(parent, side, false),
      Story.rejected("OrchestratorCommandRejectedError"),
      Story.when(Thread.mergeBack(side, parent)),
      Story.rejected("OrchestratorDispatchError", /active work/),
      Story.when(Thread.send(side, "QUESTION")),
      ...answers(
        side,
        codex,
        new RegExp(
          `^(?![\\s\\S]*(PARENT_REWOUND|PARENT_QUEUED))[\\s\\S]*You are in a side chat beside the main thread\\.(?=[\\s\\S]*scient_thread_inspect on thread ${parent})[\\s\\S]*- User: GRANDPARENT_REQUEST[\\s\\S]*- User: PARENT_RUNNING[\\s\\S]*QUESTION$`,
        ),
      ),
      Story.projection(side, ({ contextHandoffs, contextTransfers, messages }) => {
        assert.lengthOf(contextHandoffs, 1);
        const summary = contextHandoffs[0]?.summaryText ?? "";
        assert.include(summary, "- User: PARENT_IMPORTED");
        assert.isBelow(
          summary.indexOf("- User: PARENT_IMPORTED"),
          summary.indexOf("- User: PARENT_RUNNING"),
        );
        assert.deepEqual(contextTransfers[0]?.resolution, {
          strategy: "portable_context",
          contextHandoffId: contextHandoffs[0]!.id,
        });
        assert.equal(messages.find(({ role }) => role === "user")?.text, "QUESTION");
      }),
    );
  });
});

describe("Spec: merging back", () => {
  const story = Story.make({ name: "scient-merge-back" });
  const { codex } = story.providers;

  it.effect("two sibling forks each add their own work to the parent, once", () => {
    const parent = Thread.ref("siblings-parent");
    const forks = ["FIRST", "SECOND"].map((name) => ({
      name,
      t: Thread.ref(`siblings-${name.toLowerCase()}`),
    }));
    const nativeIds: Array<string | undefined> = [];
    return story(
      Story.runningTurn(parent, "PARENT_WORK"),
      Story.emit(Provider.turnCompleted(parent)),
      ...forks.flatMap(({ name, t }) => [
        Story.when(Thread.fork(parent, t)),
        Story.when(Thread.send(t, `${name}_REQUEST`)),
        ...forksNatively(t),
        ...answers(t, codex, `${name}_REQUEST`, { reply: `${name}_FINDING` }),
        Story.projection(t, ({ providerThreads }) => {
          nativeIds.push(providerThreads[0]?.nativeThreadRef?.nativeId ?? undefined);
        }),
      ]),
      ...forks.flatMap(({ name, t }) => [
        Story.when(Thread.mergeBack(t, parent)),
        Story.when(Thread.send(parent, `USE_${name}`)),
        ...answers(
          parent,
          codex,
          new RegExp(
            `^(?![\\s\\S]*(PARENT_WORK|${name === "FIRST" ? "SECOND" : "FIRST"}_))[\\s\\S]*${name}_REQUEST[\\s\\S]*${name}_FINDING[\\s\\S]*USE_${name}$`,
          ),
        ),
      ]),
      Story.when(Thread.send(parent, "RECALL")),
      ...answers(parent, codex, "RECALL"),
      Story.projection(
        parent,
        ({ contextHandoffs, contextTransfers, providerThreads, visibleTurnItems }) => {
          const merges = contextTransfers.filter(({ type }) => type === "merge_back");
          assert.deepEqual(
            merges.map(({ status }) => status),
            ["consumed", "consumed"],
          );
          assert.sameMembers(
            merges.map(({ sourceThreadId }) => sourceThreadId),
            forks.map(({ t }) => t),
          );
          assert.lengthOf(contextHandoffs, 2);
          for (const handoff of contextHandoffs) {
            assert.isAbove(handoff.historySource?.itemCount ?? 0, 0);
            assert.isBelow(handoff.summaryText.length, 4_000);
            assert.isNotEmpty(handoff.delivery?.itemIds);
          }
          assert.notInclude(JSON.stringify(visibleTurnItems), "Context handoff (");
          nativeIds.push(providerThreads[0]?.nativeThreadRef?.nativeId ?? undefined);
          assert.lengthOf(new Set(nativeIds), 3);
        },
      ),
    );
  });

  it.effect("a pending merge-back blocks /clear and other forks, not its own retry", () => {
    const parent = Thread.ref("guard-parent");
    const first = Thread.ref("guard-first");
    const second = Thread.ref("guard-second");
    const nested = Thread.ref("guard-nested");
    const works = (source: ThreadId, t: ThreadId, sideChat: boolean) => [
      Story.when(Thread.fork(source, t, sideChat ? { sideChat } : {})),
      Story.when(Thread.send(t, "FORK_WORK")),
      ...forksNatively(t),
      ...answers(t, codex, /FORK_WORK$/),
    ];
    return story(
      Story.runningTurn(parent, "PARENT_WORK"),
      Story.emit(Provider.turnCompleted(parent)),
      ...works(parent, first, true),
      ...works(parent, second, true),
      Story.when(Thread.mergeBack(first, parent)),
      Story.when(Thread.send(parent, "Start over", { freshContext: true })),
      Story.rejected(
        "OrchestratorDispatchError",
        /Send a message without \/clear to apply the merged context first\./,
      ),
      Story.when(Thread.mergeBack(second, parent)),
      Story.rejected("OrchestratorDispatchError", /pending context from another side chat or fork/),
      Story.when(Thread.mergeBack(first, parent)),
      Story.projection(parent, ({ contextTransfers }) => {
        const merges = contextTransfers.filter(({ type }) => type === "merge_back");
        assert.sameMembers(
          merges.map(({ status }) => status),
          ["superseded", "pending"],
        );
        assert.isTrue(merges.every(({ sourceThreadId }) => sourceThreadId === first));
      }),
      // That one targets the parent, so it does not block a merge into the fork itself.
      ...works(first, nested, false),
      Story.when(Thread.mergeBack(nested, first)),
      // Archiving or deleting a thread leaves its full forks, which then have nowhere to merge.
      Story.when(Thread.archive(first)),
      Story.call(Provider.unloadThread, { threadId: first }),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.mergeBack(nested, first)),
      Story.rejected("OrchestratorDispatchError", /./),
      Story.when(Thread.delete(first)),
      Story.when(Thread.mergeBack(nested, first)),
      Story.rejected("OrchestratorDispatchError", /./),
    );
  });
});
