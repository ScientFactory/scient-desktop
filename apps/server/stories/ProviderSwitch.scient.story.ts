import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  ProviderSessionId,
  ScheduledTaskId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import { ClaudeProviderCapabilities } from "../src/orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import { CodexProviderCapabilities } from "../src/orchestration-v2/Adapters/CodexAdapterSupport.ts";
import {
  adaptSession,
  altered,
  answers,
  closesSessions,
  losesSession,
  makeLegacyRecords,
  recordsTurns,
  sentTo,
  type StoryTurn,
  unloads,
} from "../testkit/story/ScientStory.ts";
import { Provider, Story, type StoryProviderConfig, Thread } from "../testkit/story/Story.ts";

const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const claudeModel = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };
const story = Story.make({
  name: "side-chat-frozen-history",
  defaultModel: codexModel,
  providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
});
const { codex, claude } = story.providers;

it.effect(
  "a queued switch and promotion retain the frozen grandparent once, outside the timeline",
  () => {
    const root = Thread.ref("root");
    const parent = Thread.ref("frozen-parent");
    const side = Thread.ref("side");
    const promoted = Thread.ref("promoted");
    return story(
      Story.runningTurn(root, "first question"),
      Story.emit(Provider.assistantMessage(root, "FROZEN_ROOT")),
      Story.emit(Provider.turnCompleted(root)),
      Story.when(Thread.fork(root, parent)),
      Story.when(Thread.send(parent, "parent question")),
      Story.call(codex.forkThread, { threadId: parent }),
      Story.succeed(codex.forkThread),
      Story.turnStarts(parent, "parent question"),
      Story.emit(Provider.assistantMessage(parent, "PARENT_ANSWER")),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.call(codex.forkThread, { threadId: side }),
      Story.succeed(codex.forkThread),
      Story.turnStarts(side, /side question/),
      Story.when(Thread.queue(side, "queued switch", { modelSelection: claudeModel })),
      Story.emit(Provider.assistantMessage(side, "SIDE_REPLY")),
      Story.emit(Provider.turnCompleted(side)),
      Story.call(codex.unloadThread, { threadId: side }),
      Story.succeed(codex.unloadThread),
      Story.turnStarts(
        side,
        /^(?![\s\S]*FROZEN_ROOT[\s\S]*FROZEN_ROOT)[\s\S]*FROZEN_ROOT[\s\S]*PARENT_ANSWER[\s\S]*SIDE_REPLY[\s\S]*You are in a side chat[\s\S]*queued switch/,
        { provider: claude },
      ),
      Story.emit(Provider.turnCompleted(side)),
      Story.when(Thread.fork(side, promoted)),
      Story.projection(promoted, (p) => {
        assert.isFalse(
          p.visibleTurnItems.some(
            ({ item }) =>
              item.type === "assistant_message" &&
              ["FROZEN_ROOT", "PARENT_ANSWER"].includes(item.text),
          ),
        );
      }),
      Story.when(Thread.switchProvider(promoted, codexModel)),
      Story.when(Thread.send(promoted, "continue promoted")),
      Story.turnStarts(
        promoted,
        /^(?![\s\S]*You are in a side chat)(?![\s\S]*FROZEN_ROOT[\s\S]*FROZEN_ROOT)[\s\S]*FROZEN_ROOT[\s\S]*PARENT_ANSWER[\s\S]*SIDE_REPLY[\s\S]*continue promoted/,
        { provider: codex },
      ),
      Story.emit(Provider.turnCompleted(promoted)),
    );
  },
);

it.effect("a side chat promoted after /clear never restores its hidden parent or framing", () => {
  const parent = Thread.ref("before-clear");
  const side = Thread.ref("cleared");
  const promoted = Thread.ref("after-clear");
  return story(
    Story.runningTurn(parent, "HIDDEN_PARENT"),
    Story.emit(Provider.turnCompleted(parent)),
    Story.when(Thread.fork(parent, side, { sideChat: true })),
    Story.when(Thread.send(side, "OLD_SIDE")),
    Story.call(codex.forkThread, { threadId: side }),
    Story.succeed(codex.forkThread),
    Story.turnStarts(side, /OLD_SIDE/),
    Story.emit(Provider.turnCompleted(side)),
    Story.when(Thread.send(side, "NEW_CONTEXT", { freshContext: true })),
    Story.turnStarts(side, "NEW_CONTEXT"),
    Story.emit(Provider.turnCompleted(side)),
    Story.when(Thread.fork(side, promoted)),
    Story.when(Thread.switchProvider(promoted, claudeModel)),
    Story.when(Thread.send(promoted, "continue clean")),
    Story.turnStarts(
      promoted,
      /^(?![\s\S]*(HIDDEN_PARENT|OLD_SIDE|You are in a side chat))[\s\S]*NEW_CONTEXT[\s\S]*continue clean/,
      { provider: claude },
    ),
    Story.emit(Provider.turnCompleted(promoted)),
  );
});

it.effect("a promoted chat recovers the hidden prefix if the native clone fails", () => {
  const parent = Thread.ref("fallback-parent");
  const side = Thread.ref("fallback-side");
  const promoted = Thread.ref("fallback-promotion");
  return story(
    Story.runningTurn(parent, "MAIN_REQUEST"),
    Story.emit(Provider.turnCompleted(parent)),
    Story.when(Thread.fork(parent, side, { sideChat: true })),
    Story.when(Thread.send(side, "SIDE_REQUEST")),
    Story.call(codex.forkThread, { threadId: side }),
    Story.succeed(codex.forkThread),
    Story.turnStarts(side, /SIDE_REQUEST/),
    Story.emit(Provider.turnCompleted(side)),
    Story.when(Thread.fork(side, promoted)),
    Story.when(Thread.send(promoted, "continue after fallback")),
    Story.call(codex.forkThread, { threadId: promoted }),
    Story.fail(codex.forkThread, Provider.forkError("native session expired")),
    Story.turnStarts(promoted, /MAIN_REQUEST[\s\S]*SIDE_REQUEST[\s\S]*continue after fallback/),
    Story.emit(Provider.turnCompleted(promoted)),
  );
});

it.effect.each([true, false])(
  "a provider switch after consuming a merge-back carries the parent's context (queued=%s)",
  (queued) => {
    const parent = Thread.ref("merge-parent");
    const side = Thread.ref("merge-side");
    return story(
      Story.runningTurn(parent, "start investigation"),
      Story.emit(Provider.assistantMessage(parent, "ORIGINAL_CONSTRAINT")),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "check detail")),
      Story.call(codex.forkThread, { threadId: side }),
      Story.succeed(codex.forkThread),
      Story.turnStarts(side, /check detail/),
      Story.emit(Provider.assistantMessage(side, "SIDE_FINDING")),
      Story.emit(Provider.turnCompleted(side)),
      Story.when(Thread.mergeBack(side, parent)),
      Story.when(Thread.send(parent, "use finding")),
      Story.turnStarts(parent, /SIDE_FINDING[\s\S]*use finding/),
      ...(queued
        ? [Story.when(Thread.queue(parent, "switch now", { modelSelection: claudeModel }))]
        : []),
      Story.emit(Provider.assistantMessage(parent, "MERGED_DECISION")),
      Story.emit(Provider.turnCompleted(parent)),
      ...(!queued
        ? [
            Story.when(Thread.switchProvider(parent, claudeModel)),
            Story.when(Thread.send(parent, "switch now")),
          ]
        : []),
      Story.call(codex.unloadThread, { threadId: parent }),
      Story.succeed(codex.unloadThread),
      Story.turnStarts(parent, /ORIGINAL_CONSTRAINT[\s\S]*MERGED_DECISION[\s\S]*switch now/, {
        provider: claude,
      }),
      Story.emit(Provider.turnCompleted(parent)),
    );
  },
);

/** Each run's provider thread, by the prompt that started it. */
const sessionOf = ({ messages, runs }: OrchestrationV2ThreadProjection, prompt: string) => {
  const message = messages.find(({ text }) => text === prompt);
  const run = runs.find(({ userMessageId }) => userMessageId === message?.id);
  assert.isDefined(run, prompt);
  return run.providerThreadId;
};

const asBroken = (
  event: ProviderAdapter.ProviderAdapterEvent,
): ProviderAdapter.ProviderAdapterEvent =>
  event.type === "turn.terminal" ? { ...event, threadDisposition: "broken" } : event;
/** The provider reports that its conversation can no longer be used. */
const breaksThread = (t: ThreadId) =>
  altered(
    Provider.contextUsage(t, { usedTokens: 1, maxTokens: 100_000 }),
    (event) =>
      event.type === "provider_thread.updated"
        ? { ...event, providerThread: { ...event.providerThread, status: "error" } }
        : event,
    (event) => event.type === "provider-thread.updated" && event.payload.status === "error",
  );

/** Records a provider's turns, and gives each conversation it starts a native id of its own. */
const recording = (turns: Array<StoryTurn>) => {
  let started = 0;
  return adaptSession((session) => ({
    ...recordsTurns(turns, session),
    ensureThread: (input) =>
      session.ensureThread(input).pipe(
        Effect.map((thread) => {
          started += 1;
          const ref = thread.nativeThreadRef!;
          return {
            ...thread,
            nativeThreadRef: { ...ref, nativeId: `${ref.nativeId}:${started}` },
          };
        }),
      ),
  }));
};

/** A Claude-like provider: one conversation per session, which ends with its process. */
const exclusive = (options: StoryProviderConfig & { readonly busy?: () => boolean } = {}) => {
  const { busy, ...config } = options;
  const closed: Array<string> = [];
  const turns: Array<StoryTurn> = [];
  const provider = {
    driver: "claudeAgent",
    capabilities: ClaudeProviderCapabilities,
    hasPendingBackgroundWork: Effect.sync(() => busy?.() === true),
    ...config,
    adapt: closesSessions(closed, (stub) => recording(turns)(config.adapt?.(stub) ?? stub)),
  } satisfies StoryProviderConfig;
  return { provider, closed, turns };
};
/** The turn a prompt started, whatever context came before it. */
const turnFor = (turns: ReadonlyArray<StoryTurn>, prompt: string) => {
  const turn = turns.find(({ message }) => message.text.endsWith(prompt));
  assert.isString(sentTo(turn), prompt);
  return turn!;
};

describe("Spec: queued and steered switches", () => {
  it.effect("a switch steered into a turn that takes no new provider waits for that turn", () => {
    const t = Thread.ref("steered-switch");
    const story = Story.make({
      name: "steered-switch",
      defaultModel: claudeModel,
      providers: { claude: exclusive().provider, codex: { driver: "codex" } },
    });
    const { codex, claude } = story.providers;
    return story(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "CURRENT_TURN")),
      Story.turnStarts(t, "CURRENT_TURN", { provider: claude }),
      Story.when(
        Thread.send(t, "CONTINUE", { modelSelection: codexModel, deliveryIntent: "steer" }),
      ),
      Story.projection(t, ({ runs }) => {
        assert.equal(runs.at(-1)?.status, "queued");
        assert.equal(runs.at(-1)?.providerInstanceId, codexModel.instanceId);
        assert.isUndefined(runs.at(-1)?.steerWhenReadyRunId);
      }),
      Story.emit(Provider.assistantMessage(t, "CURRENT_WORK")),
      Story.emit(Provider.turnCompleted(t)),
      ...answers(t, codex, /CURRENT_TURN[\s\S]*CURRENT_WORK[\s\S]*CONTINUE$/),
      Story.projection(t, ({ contextHandoffs, runs, thread }) => {
        assert.deepEqual(
          runs.map(({ providerInstanceId, status }) => [status, providerInstanceId]),
          [
            ["completed", claudeModel.instanceId],
            ["completed", codexModel.instanceId],
          ],
        );
        assert.isDefined(contextHandoffs.find(({ id }) => id === runs[1]?.contextHandoffId));
        assert.deepEqual(thread.modelSelection, codexModel);
      }),
    );
  });

  it.effect.each([true, false])(
    "a queued account switch resumes the same session only once the old account let go (%s)",
    (released) => {
      const t = Thread.ref("queued-account-switch");
      const turns: Array<StoryTurn> = [];
      const unloaded: Array<OrchestrationV2ProviderThread["nativeThreadRef"]> = [];
      let opened = 0;
      const account = {
        driver: "codex",
        scriptResumeThread: true,
        continuationKey: "codex:shared-history",
        adapt: (stub) =>
          adaptSession((session) => ({
            ...session,
            unloadThread: (input) => {
              unloaded.push(input.providerThread.nativeThreadRef);
              return session.unloadThread!(input);
            },
          }))(recording(turns)(stub)),
        // Sharing the history needs no portable handoff.
        capabilities: {
          context: { ...CodexProviderCapabilities.context, canConsumeHandoffSummaries: false },
        },
      } satisfies StoryProviderConfig;
      const story = Story.make({
        name: "queued-account-switch",
        defaultModel: codexModel,
        providers: {
          codex: account,
          alternate: {
            ...account,
            adapt: (stub) => ({
              ...recording(turns)(stub),
              openSession: (input) => {
                opened += 1;
                return recording(turns)(stub).openSession(input);
              },
            }),
          },
        },
      });
      const { codex, alternate } = story.providers;
      const model = { ...codexModel, instanceId: ProviderInstanceId.make("alternate") };
      let native: OrchestrationV2ProviderThread["nativeThreadRef"] | undefined;
      const ends = (p: OrchestrationV2ThreadProjection) => {
        assert.deepEqual(
          p.runs.map(({ providerInstanceId, status }) => [providerInstanceId, status]),
          [
            [codexModel.instanceId, "completed"],
            [model.instanceId, released ? "completed" : "queued"],
          ],
        );
        assert.isEmpty(p.contextHandoffs);
        assert.equal(opened, released ? 1 : 0);
        // The old account lets go of the session the queued turn then names, even while held.
        assert.deepEqual(unloaded, [native]);
        assert.deepEqual(
          p.providerThreads.find(({ id }) => id === p.runs[1]?.providerThreadId)?.nativeThreadRef,
          native,
        );
        assert.deepEqual(
          turns.map(({ message }) => message.text),
          released ? ["FIRST", "SECOND"] : ["FIRST"],
        );
      };
      return story(
        Story.runningTurn(t, "FIRST"),
        Story.when(Thread.queue(t, "SECOND", { modelSelection: model })),
        Story.runs(t, ["running", "queued"]),
        Story.projection(t, ({ providerThreads, runs, thread }) => {
          assert.equal(thread.providerInstanceId, codexModel.instanceId);
          native = providerThreads.find(
            ({ id }) => id === runs[0]?.providerThreadId,
          )?.nativeThreadRef;
          assert.isString(native?.nativeId);
        }),
        Story.emit(Provider.turnCompleted(t)),
        ...(released
          ? [
              ...unloads(t, codex),
              Story.call(alternate.resumeThread, { threadId: t }),
              Story.succeed(alternate.resumeThread),
              ...answers(t, alternate, "SECOND"),
              Story.projection(t, (p) => {
                ends(p);
                assert.equal(sentTo(turns[1]), native?.nativeId);
              }),
            ]
          : [
              Story.call(codex.unloadThread, { threadId: t }),
              Story.fail(
                codex.unloadThread,
                ({ driver }) =>
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver,
                    detail: "never closed",
                  }),
              ),
              // The prompt never left, so it waits in the queue instead of failing.
              Story.runs(t, ["completed", "queued:held"]),
              Story.projection(t, (p) => {
                const { messages, turnItems } = p;
                ends(p);
                assert.equal(messages.at(-1)?.text, "SECOND");
                const errors = turnItems.flatMap((item) =>
                  item.type === "error" ? [item.failure.message] : [],
                );
                assert.match(
                  errors.join(),
                  /The previous provider did not release this conversation/,
                );
              }),
            ]),
      );
    },
  );

  it.effect("a queued switch hands over every turn that finished before it", () => {
    const t = Thread.ref("queued-switch");
    const turns: Array<StoryTurn> = [];
    const legacy = makeLegacyRecords();
    const story = Story.make({
      name: "queued-switch",
      defaultModel: codexModel,
      wrapProjectionStore: legacy.wrapProjectionStore,
      providers: {
        codex: { driver: "codex", adapt: recording(turns) },
        claude: { driver: "claudeAgent", adapt: recording(turns) },
      },
    });
    const { codex, claude } = story.providers;
    const ends = (reply: string) => [
      Story.emit(Provider.assistantMessage(t, reply)),
      Story.emit(Provider.turnCompleted(t)),
    ];
    return story(
      Story.runningTurn(t, "PROMPT_1"),
      Story.when(Thread.queue(t, "PROMPT_2")),
      Story.when(Thread.queue(t, "PROMPT_3")),
      Story.when(
        // Sessions that ended earlier must not be taken for the one to release.
        legacy.before(Thread.queue(t, "PROMPT_4", { modelSelection: claudeModel }), (p) =>
          (["stopped", "error"] as const).map((status) => ({
            id: EventId.make(`dead-session-${status}`),
            type: "provider-session.updated",
            threadId: p.thread.id,
            occurredAt: p.updatedAt,
            payload: {
              ...p.providerSessions[0]!,
              id: ProviderSessionId.make(`dead-session-${status}`),
              status,
            },
          })),
        ),
      ),
      Story.runs(t, ["running", "queued", "queued", "queued"]),
      Story.projection(t, ({ contextHandoffs, runs, thread }) => {
        assert.isString(thread.activeProviderThreadId);
        assert.equal(thread.activeProviderThreadId, runs[0]?.providerThreadId);
        assert.equal(thread.providerInstanceId, codexModel.instanceId);
        assert.isEmpty(contextHandoffs);
      }),
      ...ends("REPLY_1"),
      Story.turnStarts(t, "PROMPT_2", { provider: codex }),
      ...ends("REPLY_2"),
      Story.turnStarts(t, "PROMPT_3", { provider: codex }),
      ...ends("REPLY_3"),
      ...unloads(t, codex),
      ...answers(
        t,
        claude,
        /PROMPT_1[\s\S]*REPLY_1[\s\S]*PROMPT_2[\s\S]*REPLY_2[\s\S]*PROMPT_3[\s\S]*REPLY_3[\s\S]*PROMPT_4$/,
      ),
      Story.projection(t, ({ contextHandoffs, runs, turnItems }) => {
        assert.deepEqual(
          runs.map(({ providerInstanceId, status }) => [providerInstanceId, status]),
          [
            ...Array.from({ length: 3 }, () => [codexModel.instanceId, "completed"]),
            [claudeModel.instanceId, "completed"],
          ],
        );
        assert.deepEqual(
          turns.map(({ modelSelection }) => modelSelection.instanceId),
          runs.map(({ providerInstanceId }) => providerInstanceId),
        );
        const last = runs[3]!;
        assert.lengthOf(contextHandoffs, 1);
        assert.equal(contextHandoffs[0]?.targetRunId, last.id);
        const handoff = turnItems.find((item) => item.type === "handoff" && item.runId === last.id);
        assert(handoff?.type === "handoff");
        assert.equal(handoff.contextHandoffId, contextHandoffs[0]?.id);
        const prompt = turnItems.find(
          (item) => item.type === "user_message" && item.runId === last.id,
        );
        assert.isDefined(prompt);
        assert.isBelow(handoff.ordinal, prompt.ordinal);
      }),
      Story.events(t, (events) =>
        assert.deepEqual(
          events.flatMap((event) =>
            event.type === "provider-session.detached" ? [event.payload.providerSessionId] : [],
          ),
          [turns[0]!.providerThread.providerSessionId],
        ),
      ),
    );
  });

  // regression: #21314 a queued PR update must follow the provider that took over the thread
  it.effect.each([
    "another provider",
    "another account",
    "an account after a broken turn",
  ] as const)("a queued PR update follows the thread to %s", (destination) => {
    const t = Thread.ref("pr-wake");
    const compatible = destination !== "another provider";
    const broken = destination === "an account after a broken turn";
    const turns: Array<StoryTurn> = [];
    const account = {
      driver: "codex",
      scriptResumeThread: true,
      adapt: recording(turns),
      ...(compatible ? { continuationKey: "codex:shared-history" } : {}),
    } as const;
    const story = Story.make({
      name: "pr-wake",
      defaultModel: codexModel,
      providers: {
        codex: account,
        target: compatible ? account : { driver: "claudeAgent", adapt: recording(turns) },
      },
    });
    const { codex, target } = story.providers;
    const selection = {
      instanceId: ProviderInstanceId.make("target"),
      model: "target-model",
      options: [{ id: "reasoningEffort", value: "low" }],
    };
    const limited = Provider.turnFailed(t, {
      message: "Usage limit reached",
      class: "usage_limit",
      code: "usage_limit",
    });
    return story(
      Story.runningTurn(t, "ORIGINAL_WORK"),
      Story.when(
        Thread.queue(t, "PR_COMMENTS", {
          createdBy: "agent",
          creationSource: "server",
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: "New PR comments",
          },
        }),
      ),
      Story.runs(t, ["running", "queued"]),
      Story.emit(broken ? breaksThread(t) : limited),
      ...(broken ? [Story.emit(altered(limited, asBroken))] : []),
      // The wake follows a turn on the new provider, or the selection the queue resumes with.
      ...(compatible
        ? [Story.when(Thread.setModel(t, selection)), Story.when(Thread.resumeQueue(t))]
        : [Story.when(Thread.send(t, "TAKE_OVER", { modelSelection: selection }))]),
      ...unloads(t, codex),
      ...(compatible
        ? broken
          ? losesSession(t, target)
          : [Story.call(target.resumeThread, { threadId: t }), Story.succeed(target.resumeThread)]
        : answers(t, target, /ORIGINAL_WORK[\s\S]*TAKE_OVER$/)),
      Story.call(target.startTurn, {
        threadId: t,
        text: broken ? /ORIGINAL_WORK[\s\S]*PR_COMMENTS$/ : "PR_COMMENTS",
        model: "target-model",
      }),
      Story.succeed(target.startTurn),
      Story.emit(Provider.turnRunning(t)),
      Story.emit(Provider.turnCompleted(t)),
      Story.projection(t, (p) => {
        const wake = p.runs.find(({ userMessageId }) =>
          p.messages.some(({ id, text }) => id === userMessageId && text === "PR_COMMENTS"),
        )!;
        const { providerThreadId } = wake;
        assert.equal(wake.status, "completed");
        assert.deepEqual(wake.modelSelection, selection);
        assert.deepEqual(p.thread.modelSelection, selection);
        assert.equal(p.thread.activeProviderThreadId, providerThreadId);
        const attempt = p.attempts.find(({ id }) => id === wake.activeAttemptId);
        const root = p.nodes.find(({ id }) => id === wake.rootNodeId);
        assert.equal(attempt?.providerInstanceId, selection.instanceId);
        const owners = [
          attempt,
          root,
          p.turnItems.find((item) => item.type === "notification" && item.runId === wake.id),
          p.checkpointScopes.find(({ id }) => id === root?.checkpointScopeId),
        ].map((record) => record?.providerThreadId);
        assert.deepEqual(
          owners,
          Array.from({ length: 4 }, () => providerThreadId),
        );
        assert.equal(
          p.providerThreads.find(({ id }) => id === providerThreadId)?.providerInstanceId,
          selection.instanceId,
        );
        assert.lengthOf(turns, compatible ? 2 : 3);
        const sent = turns.at(-1)!;
        assert.deepEqual(sent.modelSelection, selection);
        assert.equal(sent.providerThread.id, providerThreadId);
        assert.isString(sentTo(turns[0]));
        if (compatible) assert.equal(sentTo(sent) === sentTo(turns[0]), !broken);
        else {
          // The update continues the conversation the takeover started there.
          assert.equal(sent.providerThread.id, turns[1]?.providerThread.id);
          assert.equal(sentTo(sent), sentTo(turns[1]));
        }
        if (broken) assert.isFalse(sent.nativeThreadHasTurns);
        if (compatible && !broken) assert.isEmpty(p.contextHandoffs);
      }),
    );
  });

  it.effect.each(["at once", "from the queue", "after a cancelled queued switch"] as const)(
    "a fork without a native copy hands its inherited conversation over %s",
    (timing) => {
      const source = Thread.ref("portable-source");
      const fork = Thread.ref("portable-fork");
      const story = Story.make({
        name: "portable-fork-switch",
        defaultModel: codexModel,
        providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
      });
      const { codex, claude } = story.providers;
      const queued = timing !== "at once";
      const cancelled = timing === "after a cancelled queued switch";
      const inherited = /INHERITED_REQUEST[\s\S]*INHERITED_ANSWER[\s\S]*ON_CLAUDE[\s\S]*ON_CODEX$/;
      return story(
        Story.runningTurn(source, "INHERITED_REQUEST"),
        Story.emit(Provider.assistantMessage(source, "INHERITED_ANSWER")),
        Story.emit(Provider.turnCompleted(source)),
        Story.when(Thread.fork(source, fork)),
        // A first turn on another provider cannot copy Codex's session.
        Story.when(Thread.send(fork, "ON_CLAUDE", { modelSelection: claudeModel })),
        Story.turnStarts(fork, /INHERITED_REQUEST[\s\S]*ON_CLAUDE$/, { provider: claude }),
        ...(queued
          ? [
              Story.when(
                Thread.queue(fork, cancelled ? "NEVER_SENT" : "ON_CODEX", {
                  modelSelection: codexModel,
                }),
              ),
            ]
          : []),
        ...(cancelled ? [Story.when(Thread.cancelQueued(fork))] : []),
        Story.emit(Provider.turnCompleted(fork)),
        ...(timing === "from the queue"
          ? []
          : [Story.when(Thread.send(fork, "ON_CODEX", { modelSelection: codexModel }))]),
        ...unloads(fork, claude),
        ...answers(fork, codex, inherited),
        // Claude already has the inherited rows, so its return only carries the Codex turn.
        Story.when(Thread.send(fork, "BACK", { modelSelection: claudeModel })),
        ...unloads(fork, codex),
        ...answers(fork, claude, /^(?![\s\S]*INHERITED_REQUEST)[\s\S]*ON_CODEX[\s\S]*BACK$/),
      );
    },
  );
});

describe("Spec: sessions a switch leaves behind", () => {
  const secondModel = { ...claudeModel, instanceId: ProviderInstanceId.make("second") };

  // regression: #20343 sending to an instance with separate history must release the old session
  it.effect.each([false, true])(
    "a switch closes the previous account's session unless it is working (busy=%s)",
    (busy) => {
      const t = Thread.ref("left-session");
      const first = exclusive({ busy: () => busy });
      const story = Story.make({
        name: "left-session",
        defaultModel: claudeModel,
        providers: { claude: first.provider, second: exclusive().provider },
      });
      const { claude, second } = story.providers;
      let session: string | undefined;
      return story(
        Story.when(Thread.create(t)),
        Story.when(Thread.send(t, "FIRST")),
        ...answers(t, claude, "FIRST"),
        Story.projection(t, ({ providerSessions }) => {
          session = providerSessions[0]?.id;
          assert.equal(providerSessions[0]?.status, "ready");
        }),
        Story.when(Thread.send(t, "SECOND", { modelSelection: secondModel })),
        ...answers(t, second, /FIRST[\s\S]*SECOND$/),
        Story.projection(t, ({ contextHandoffs, providerSessions, runs }) => {
          assert.deepEqual(
            runs.map(({ providerInstanceId, status }) => [providerInstanceId, status]),
            [
              [claudeModel.instanceId, "completed"],
              [secondModel.instanceId, "completed"],
            ],
          );
          assert.sameMembers(
            providerSessions.map(({ providerInstanceId }) => providerInstanceId),
            [...(busy ? [claudeModel.instanceId] : []), secondModel.instanceId],
          );
          assert.lengthOf(contextHandoffs, 1);
          assert.deepEqual(first.closed, busy ? [] : [session]);
          assert.equal(
            providerSessions.find(({ id }) => id === session)?.status,
            busy ? "ready" : undefined,
          );
        }),
      );
    },
  );

  // regression: #16000 thread setting changes must not end a session's background work
  it.effect("settings that need another session are refused while the idle one still works", () => {
    const t = Thread.ref("working-session");
    let session: string | undefined;
    let busy = false;
    const first = exclusive({ busy: () => busy });
    const story = Story.make({
      name: "working-session",
      defaultModel: claudeModel,
      providers: { claude: first.provider, second: exclusive().provider },
    });
    return story(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "START_WORK")),
      ...answers(t, story.providers.claude, "START_WORK"),
      Story.projection(t, ({ providerSessions }) => {
        session = providerSessions[0]?.id;
        assert.isString(session);
        busy = true;
      }),
      ...[
        Thread.setRuntimeMode(t, "auto-accept-edits"),
        Thread.updateMetadata(t, { worktreePath: "/tmp/elsewhere" }),
        Thread.setModel(t, secondModel),
      ].flatMap((change) => [
        Story.when(change),
        Story.rejected(
          "OrchestratorDispatchError",
          /still running background agents or commands, and this change would end them/,
        ),
      ]),
      Story.projection(t, ({ providerSessions, thread }) => {
        assert.deepEqual(first.closed, []);
        assert.deepEqual(
          providerSessions.map(({ id, status }) => [id, status]),
          [[session, "ready"]],
        );
        assert.equal(thread.providerInstanceId, claudeModel.instanceId);
      }),
    );
  });
});

describe("Spec: fresh sessions inside a thread", () => {
  const scheduled = { scheduledTaskId: ScheduledTaskId.make("task:daily") };
  const daily = { ...scheduled, freshContext: true };

  it.effect.each(["at once", "behind a turn", "then breaks", "then breaks and restarts"] as const)(
    "/clear starts a session %s that no earlier run reaches",
    (variant) => {
      const t = Thread.ref("fresh-session");
      const queued = variant === "behind a turn";
      const restarted = variant === "then breaks and restarts";
      const broken = restarted || variant === "then breaks";
      // A queued start has nobody to refuse, and it still ends the busy session.
      const starts: Array<string> = [];
      const { provider, closed, turns } = exclusive({
        busy: () => queued && closed.length === 0,
        scriptResumeThread: broken,
        adapt: (adapter) => ({
          ...adapter,
          openSession: (input) => {
            const opening = starts.push(input.initialNativeThreadId ?? "new");
            return adaptSession((session) => ({
              ...session,
              ensureThread: (request) => {
                if (request.forceNewNativeThread === true) starts.push("replacement");
                return session.ensureThread(request).pipe(
                  Effect.map((thread) => ({
                    ...thread,
                    nativeThreadRef: {
                      ...thread.nativeThreadRef!,
                      nativeId: `${thread.nativeThreadRef!.nativeId}:process-${opening}`,
                    },
                  })),
                );
              },
            }))(adapter).openSession(input);
          },
        }),
      });
      const story = Story.make({
        name: "fresh-session",
        defaultModel: claudeModel,
        providers: { claude: provider, codex: { driver: "codex" } },
      });
      const { codex, claude } = story.providers;
      let first: string | undefined;
      let before = 0;
      return story(
        Story.when(Thread.create(t)),
        // Codex keeps a session from before the fresh run that must not resume.
        Story.when(Thread.send(t, "ZERO", { modelSelection: codexModel })),
        ...answers(t, codex, "ZERO"),
        Story.when(Thread.send(t, "ALPHA", { modelSelection: claudeModel })),
        ...unloads(t, codex),
        Story.turnStarts(t, /ALPHA$/, { provider: claude }),
        ...(queued ? [] : [Story.emit(Provider.turnCompleted(t))]),
        Story.projection(t, ({ providerSessions }) => {
          first = providerSessions.find(
            ({ providerInstanceId }) => providerInstanceId === claudeModel.instanceId,
          )?.id;
          assert.isDefined(first);
        }),
        Story.when(Thread.send(t, "BETA", { freshContext: true, deliveryIntent: "auto" })),
        ...(queued
          ? [
              Story.when(Thread.queue(t, "GAMMA")),
              Story.runs(t, ["completed", "running", "queued", "queued"]),
              // Steering would send it into the conversation it is meant to leave.
              Story.when(Thread.promoteQueued(t)),
              Story.rejected("OrchestratorDispatchError", /fresh session/),
              Story.emit(Provider.turnCompleted(t)),
            ]
          : []),
        Story.turnStarts(t, "BETA", { provider: claude }),
        // One process holds one conversation, so the old one ends with its background work.
        Story.projection(t, () => assert.deepEqual(closed, [first])),
        ...(broken
          ? [
              Story.emit(breaksThread(t)),
              Story.emit(altered(Provider.turnFailed(t, { message: "Broken" }), asBroken)),
              ...(restarted ? [Story.emit(Provider.streamEnded(t))] : []),
              Story.projection(t, () => {
                before = starts.length;
              }),
              Story.when(Thread.send(t, "EPSILON")),
              ...losesSession(t, claude),
              ...answers(t, claude, /^(?![\s\S]*(ZERO|ALPHA))[\s\S]*BETA[\s\S]*EPSILON$/),
              Story.projection(t, (p) => {
                // A session opened without the broken one starts fresh only once.
                assert.deepEqual(starts.slice(before), restarted ? ["new"] : ["replacement"]);
                assert.equal(sessionOf(p, "EPSILON"), sessionOf(p, "BETA"));
                assert.notEqual(sentTo(turnFor(turns, "EPSILON")), sentTo(turnFor(turns, "BETA")));
                assert.equal(p.runs.at(-1)?.status, "completed");
                const run = p.runs.at(-1)!;
                const handoff = p.contextHandoffs.find(({ targetRunId }) => targetRunId === run.id);
                assert.equal(handoff?.coveredRunOrdinals.from, 3);
              }),
            ]
          : [Story.emit(Provider.turnCompleted(t))]),
        // Queued before the fresh run started, it still follows that run.
        ...(queued ? answers(t, claude, "GAMMA") : []),
        Story.when(Thread.send(t, "DELTA", { modelSelection: codexModel })),
        ...answers(t, codex, /^(?![\s\S]*(ZERO|ALPHA))[\s\S]*BETA[\s\S]*DELTA$/),
        Story.projection(t, (p) => {
          const fresh = p.runs[2]!;
          assert.isTrue(fresh.freshContext);
          assert.isNull(fresh.contextHandoffId);
          assert.isTrue(
            p.turnItems.some(
              (item) =>
                item.type === "user_message" &&
                item.runId === fresh.id &&
                item.freshContext === true,
            ),
          );
          assert.notEqual(sessionOf(p, "BETA"), sessionOf(p, "ALPHA"));
          assert.notEqual(sentTo(turnFor(turns, "BETA")), sentTo(turnFor(turns, "ALPHA")));
          assert.notEqual(sessionOf(p, "DELTA"), sessionOf(p, "ZERO"));
          if (queued) {
            assert.equal(sessionOf(p, "GAMMA"), sessionOf(p, "BETA"));
            assert.equal(sentTo(turnFor(turns, "GAMMA")), sentTo(turnFor(turns, "BETA")));
          }
          const run = p.runs.at(-1)!;
          assert.equal(
            p.contextHandoffs.find(({ targetRunId }) => targetRunId === run.id)?.coveredRunOrdinals
              .from,
            3,
          );
        }),
      );
    },
  );

  it.effect.each(["an ended", "a running"] as const)(
    "a schedule's fresh run after %s one leaves its session working",
    (last) => {
      const t = Thread.ref("schedule-beside-work");
      let busy = false;
      const { provider, closed, turns } = exclusive({ busy: () => busy });
      const story = Story.make({
        name: "schedule-beside-work",
        defaultModel: claudeModel,
        providers: { claude: provider },
      });
      const { claude } = story.providers;
      const next = Story.when(Thread.queue(t, "SECOND_CHECK", daily));
      return story(
        Story.when(Thread.create(t)),
        Story.when(Thread.queue(t, "FIRST_CHECK", daily)),
        Story.turnStarts(t, /FIRST_CHECK$/, { provider: claude }),
        // The first run starts a command that outlives its turn.
        Story.projection(t, () => {
          busy = true;
        }),
        ...(last === "a running" ? [next] : []),
        Story.emit(Provider.turnCompleted(t)),
        ...(last === "an ended" ? [next] : []),
        ...answers(t, claude, /SECOND_CHECK$/),
        Story.projection(t, ({ runs }) => {
          assert.deepEqual(
            runs.map(({ status }) => status),
            ["completed", "completed"],
          );
          assert.notEqual(runs[1]?.providerThreadId, runs[0]?.providerThreadId);
          assert.notEqual(
            sentTo(turnFor(turns, "SECOND_CHECK")),
            sentTo(turnFor(turns, "FIRST_CHECK")),
          );
          assert.deepEqual(closed, []);
        }),
      );
    },
  );

  it.effect("a conversation that breaks recovers past the scheduled runs in between", () => {
    const t = Thread.ref("recovery-past-schedules");
    const turns: Array<StoryTurn> = [];
    const story = Story.make({
      name: "recovery-past-schedules",
      defaultModel: claudeModel,
      providers: {
        claude: { driver: "claudeAgent", scriptResumeThread: true, adapt: recording(turns) },
      },
    });
    const { claude } = story.providers;
    const resumes = [
      Story.call(claude.resumeThread, { threadId: t }),
      Story.succeed(claude.resumeThread),
    ];
    return story(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "USER_ONE")),
      ...answers(t, claude, "USER_ONE"),
      Story.when(Thread.queue(t, "CHECK_ONE", daily)),
      ...answers(t, claude, /CHECK_ONE$/),
      Story.when(Thread.send(t, "USER_TWO")),
      ...resumes,
      Story.turnStarts(t, /USER_TWO$/, { provider: claude }),
      // Once compacted, later sends no longer read the first scheduled run's message.
      Story.emit(
        Provider.turnItem(t, {
          id: TurnItemId.make("compaction"),
          type: "compaction",
          driver: ProviderDriverKind.make("claudeAgent"),
          status: "completed",
        }),
      ),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.queue(t, "CHECK_TWO", daily)),
      ...answers(t, claude, /CHECK_TWO$/),
      Story.when(Thread.send(t, "USER_THREE")),
      ...resumes,
      Story.turnStarts(t, /USER_THREE$/, { provider: claude }),
      Story.emit(breaksThread(t)),
      Story.emit(altered(Provider.turnFailed(t, { message: "Broken" }), asBroken)),
      Story.when(Thread.send(t, "USER_FOUR")),
      ...losesSession(t, claude),
      ...answers(t, claude, /USER_ONE[\s\S]*USER_THREE[\s\S]*USER_FOUR$/),
      Story.projection(t, (p) => {
        const conversation = sessionOf(p, "USER_ONE");
        for (const prompt of ["USER_TWO", "USER_THREE", "USER_FOUR"])
          assert.equal(sessionOf(p, prompt), conversation, prompt);
        for (const prompt of ["CHECK_ONE", "CHECK_TWO"])
          assert.notEqual(sessionOf(p, prompt), conversation, prompt);
        // The scheduled runs used other sessions; only the broken one had to be replaced.
        const first = sentTo(turnFor(turns, "USER_ONE"));
        assert.deepEqual(
          ["CHECK_ONE", "USER_TWO", "USER_THREE", "USER_FOUR"].map(
            (prompt) => sentTo(turnFor(turns, prompt)) === first,
          ),
          [false, true, true, false],
        );
        assert.equal(p.runs.at(-1)?.status, "completed");
        const run = p.runs.at(-1)!;
        const handoff = p.contextHandoffs.find(({ targetRunId }) => targetRunId === run.id);
        assert.equal(handoff?.coveredRunOrdinals.from, 1);
      }),
    );
  });

  // regression: #50736 a follow-up in a thread a fresh-session schedule launched went to its first run's session
  it.effect.each([
    { chatted: false, continues: "LAST_CHECK" },
    { chatted: true, continues: "USER_CHAT" },
  ])("a reply in a thread its schedule launched continues $continues", ({ chatted, continues }) => {
    const t = Thread.ref("launched-by-schedule");
    const turns: Array<StoryTurn> = [];
    const story = Story.make({
      name: "launched-by-schedule",
      providers: { codex: { adapt: recording(turns) } },
    });
    const { codex } = story.providers;
    return story(
      Story.when(Thread.create(t)),
      // The launch itself carries no freshContext, as ThreadLaunchService sends it.
      Story.when(Thread.queue(t, "LAUNCH_CHECK", scheduled)),
      ...answers(t, codex, /LAUNCH_CHECK$/),
      ...(chatted
        ? [Story.when(Thread.send(t, "USER_CHAT")), ...answers(t, codex, /USER_CHAT$/)]
        : []),
      Story.when(Thread.queue(t, "LAST_CHECK", daily)),
      ...answers(t, codex, /LAST_CHECK$/),
      Story.when(Thread.send(t, "FOLLOW_UP")),
      ...answers(t, codex, /FOLLOW_UP$/),
      Story.projection(t, (p) => {
        assert.notEqual(sessionOf(p, "LAST_CHECK"), sessionOf(p, "LAUNCH_CHECK"));
        assert.equal(sessionOf(p, "FOLLOW_UP"), sessionOf(p, continues));
        const nativeFor = (prompt: string) => sentTo(turnFor(turns, prompt));
        assert.notEqual(nativeFor("LAST_CHECK"), nativeFor("LAUNCH_CHECK"));
        assert.equal(nativeFor("FOLLOW_UP"), nativeFor(continues));
      }),
    );
  });

  // regression: #44614 a delegated task's completion woke the scheduled fresh run's session
  it.effect("a delegated result wakes the session that asked, not the scheduled one", () => {
    const t = Thread.ref("delegated-beside-schedule");
    const child = Thread.ref("delegated-child");
    const turns: Array<StoryTurn> = [];
    const story = Story.make({
      name: "delegated-beside-schedule",
      providers: { codex: { adapt: recording(turns) } },
    });
    const { codex } = story.providers;
    return story(
      Story.runningTurn(t, "USER_REQUEST"),
      Story.when(Thread.delegate(t, "CHILD_TASK", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /CHILD_TASK/),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.queue(t, "CHECK", daily)),
      ...answers(t, codex, /CHECK$/),
      Story.emit(Provider.assistantMessage(child, "CHILD_RESULT")),
      Story.emit(Provider.turnCompleted(child)),
      ...answers(t, codex, /^Delegated task [\s\S]*CHILD_RESULT/),
      Story.projection(t, ({ runs, subagents }) => {
        assert.notEqual(runs[1]?.providerThreadId, runs[0]?.providerThreadId);
        assert.equal(runs[2]?.providerThreadId, runs[0]?.providerThreadId);
        const wake = turns.at(-1)!;
        assert.include(wake.message.text, `(…${subagents[0]!.id.slice(-4)})`);
        const asked = sentTo(turnFor(turns, "USER_REQUEST"));
        assert.equal(sentTo(wake), asked);
        assert.notEqual(sentTo(turnFor(turns, "CHECK")), asked);
      }),
    );
  });
});
