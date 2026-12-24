import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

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
