import { assert, it } from "@effect/vitest";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/adapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";

import { ClaudeProviderCapabilities } from "../src/orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import {
  adaptSession,
  altersCommand,
  answers,
  closesSessions,
  readsCommit,
  recordsTurns,
  sentTo,
  type StoryTurn,
  unloads,
} from "../testkit/story/ScientStory.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const primaryModel = { instanceId: ProviderInstanceId.make("primary"), model: "gpt-5.4" };
const shadowModel = { instanceId: ProviderInstanceId.make("shadow"), model: "gpt-5.4" };
/** One conversation per session, which a switch of accounts closes. */
const exclusive = {
  driver: "codex",
  scriptResumeThread: true,
  capabilities: {
    sessions: {
      supportsMultipleProviderThreadsPerSession: false,
      supportsModelSwitchInSession: false,
    },
  },
} as const;

// Security: the agent keeps its old access until its session is replaced.
it.effect("a send that changes the access mode of a fixed-mode agent reopens its session", () => {
  const t = Thread.ref("send-access-mode");
  const opened: Array<RuntimeMode> = [];
  const offered: Array<RuntimeMode> = [];
  const closed: Array<string> = [];
  const story = Story.make({
    name: "send-access-mode",
    providers: {
      agent: {
        driver: "acp",
        capabilities: {
          ...AcpProviderCapabilities,
          sessions: {
            ...AcpProviderCapabilities.sessions,
            supportsModelSwitchInSession: true,
            supportsRuntimeModeSwitchInSession: false,
          },
        },
        adapt: closesSessions(closed, (adapter) => ({
          ...adapter,
          openSession: (input) => {
            opened.push(input.runtimePolicy.runtimeMode);
            return adaptSession((session) => ({
              ...session,
              startTurn: (turn) => {
                offered.push(turn.runtimePolicy.runtimeMode);
                return session.startTurn(turn);
              },
            }))(adapter).openSession(input);
          },
        })),
      },
    },
  });
  const { agent } = story.providers;
  // No thread.runtime-mode.set comes first: the message itself names the mode.
  let detached: ReadonlyArray<string> = [];
  const send = (text: string, runtimeMode: RuntimeMode) =>
    Story.when(
      readsCommit(
        altersCommand(Thread.send(t, text), (command) =>
          Effect.succeed(
            command.type === "message.dispatch"
              ? { ...command, runtimeMode, interactionMode: "default" }
              : command,
          ),
        ),
        (events) => {
          detached = events.flatMap((event) =>
            event.type === "provider-session.detached" ? [event.payload.providerSessionId] : [],
          );
        },
      ),
    );
  let first:
    | {
        readonly sessionId: string;
        readonly nativeRef: OrchestrationV2ProviderThread["nativeThreadRef"];
      }
    | undefined;
  return story(
    Story.when(Thread.create(t, { runtimeMode: "full-access" })),
    send("FIRST", "full-access"),
    ...answers(t, agent, "FIRST"),
    Story.projection(t, ({ providerThreads: [thread] }) => {
      assert.isNotNull(thread?.providerSessionId ?? null);
      first = {
        sessionId: thread!.providerSessionId!,
        nativeRef: thread!.nativeThreadRef,
      };
      assert.isString(first.nativeRef?.nativeId);
    }),
    send("SECOND", "approval-required"),
    ...answers(t, agent, "SECOND"),
    Story.projection(t, ({ providerSessions, providerThreads: [thread], runs, thread: app }) => {
      assert.notEqual(thread?.providerSessionId, first?.sessionId);
      assert.deepEqual(thread?.nativeThreadRef, first?.nativeRef);
      assert.equal(runs[1]?.status, "completed");
      assert.isFalse(providerSessions.some(({ id }) => id === first?.sessionId));
      // The message's own commit lets the old session go.
      assert.deepEqual(detached, [first!.sessionId]);
      assert.deepEqual(closed, [first?.sessionId]);
      assert.equal(app.runtimeMode, "approval-required");
      assert.equal(runs[1]?.runtimeMode, "approval-required");
      assert.deepEqual(opened, ["full-access", "approval-required"]);
      assert.deepEqual(offered, ["full-access", "approval-required"]);
    }),
  );
});

it.effect.each([
  { through: "the next message", pooled: false },
  { through: "a switch command", pooled: false },
  { through: "the next message", pooled: true },
  { through: "a restart", pooled: false },
] as const)(
  "switching accounts through $through moves the same native session over and back (pooled=$pooled)",
  ({ through, pooled }) => {
    const t = Thread.ref("account-switch");
    const restarts = through === "a restart";
    const closed: Array<string> = [];
    const resumed: Array<readonly [string, string | null | undefined]> = [];
    const turns: Array<StoryTurn> = [];
    const account = {
      ...(pooled ? { driver: "codex", scriptResumeThread: true } : exclusive),
      continuationKey: "codex:home:/shared",
      adapt: closesSessions(
        closed,
        adaptSession((session) => ({
          ...recordsTurns(turns, session),
          resumeThread: (input) => {
            resumed.push([session.instanceId, input.providerThread.nativeThreadRef?.nativeId]);
            return session.resumeThread(input);
          },
        })),
      ),
    } as const;
    const story = Story.make({
      name: "account-switch",
      defaultModel: primaryModel,
      providers: { primary: account, shadow: account },
    });
    const { primary, shadow } = story.providers;
    let original: OrchestrationV2ProviderThread | undefined;
    const owner = ({ providerThreads, thread }: OrchestrationV2ThreadProjection) =>
      providerThreads.find(({ id }) => id === thread.activeProviderThreadId);
    /** The conversation now belongs to `account`, with its id and native history unchanged. */
    const moved = (p: OrchestrationV2ThreadProjection, account: string) => {
      assert.isString(original?.nativeThreadRef?.nativeId);
      assert.lengthOf(p.providerThreads, 1);
      assert.equal(owner(p)?.id, original?.id);
      assert.deepEqual(owner(p)?.nativeThreadRef, original?.nativeThreadRef);
      assert.equal(owner(p)?.providerInstanceId, account);
      assert.isEmpty(p.contextHandoffs);
      assert.isEmpty(p.contextTransfers);
      assert.equal(p.runs.at(-1)?.status, "completed");
      assert.equal(sentTo(turns.at(-1)), original?.nativeThreadRef?.nativeId);
    };
    const resumes = (provider: typeof primary) => [
      Story.call(provider.resumeThread, { threadId: t }),
      Story.succeed(provider.resumeThread),
    ];
    return story(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "FIRST")),
      Story.turnStarts(t, "FIRST", { provider: primary }),
      ...(restarts ? [] : [Story.emit(Provider.turnCompleted(t))]),
      Story.projection(t, (p) => {
        original = owner(p);
        assert.isString(original?.providerSessionId);
      }),
      ...(through === "a switch command"
        ? [Story.when(Thread.switchProvider(t, shadowModel))]
        : []),
      Story.when(
        restarts
          ? Thread.restart(t, "SECOND", { modelSelection: shadowModel })
          : Thread.send(t, "SECOND", { modelSelection: shadowModel }),
      ),
      ...(restarts ? [Story.turnInterrupts(t, { provider: primary })] : []),
      ...(pooled ? unloads(t, primary) : []),
      ...resumes(shadow),
      ...answers(t, shadow, "SECOND"),
      Story.projection(t, (p) => {
        moved(p, shadowModel.instanceId);
        assert.notEqual(owner(p)?.providerSessionId, original?.providerSessionId);
        assert.deepEqual(resumed, [[shadowModel.instanceId, original?.nativeThreadRef?.nativeId]]);
        // A shared session stays open for its other threads, but no longer belongs to this one.
        assert.deepEqual(closed, pooled ? [] : [original!.providerSessionId!]);
        assert.isFalse(p.providerSessions.some(({ id }) => id === original?.providerSessionId));
      }),
      Story.when(Thread.send(t, "THIRD", { modelSelection: primaryModel })),
      ...(pooled ? unloads(t, shadow) : []),
      ...resumes(primary),
      ...answers(t, primary, "THIRD"),
      Story.projection(t, (p) => {
        moved(p, primaryModel.instanceId);
        assert.deepEqual(
          turns.map(({ message }) => message.text),
          ["FIRST", "SECOND", "THIRD"],
        );
      }),
    );
  },
);

it.effect("a restart opens its replacement again in the same folder and closes nothing else", () =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("restart-reopen");
    const t = Thread.ref("restart-reopen");
    const closed: Array<string> = [];
    const larger = { ...primaryModel, model: "larger-model" };
    const story = Story.make({
      name: "restart-reopen",
      defaultModel: primaryModel,
      providers: {
        primary: {
          driver: "codex",
          scriptOpenSession: true,
          planSelectionTransition: ({ current, target }) =>
            Effect.succeed({
              type: current.model === target.model ? "apply_on_next_turn" : "restart_session",
            }),
          adapt: closesSessions(closed),
        },
      },
    });
    const { primary } = story.providers;
    const opens = (model: string) => Story.call(primary.openSession, { threadId: t, model, cwd });
    yield* story(
      Story.when(Thread.create(t, { worktreePath: cwd })),
      Story.when(Thread.send(t, "FIRST")),
      opens(primaryModel.model),
      Story.succeed(primary.openSession),
      Story.call(primary.startTurn, { threadId: t, model: primaryModel.model, cwd }),
      Story.succeed(primary.startTurn),
      Story.emit(Provider.turnRunning(t)),
      Story.when(Thread.restart(t, "SECOND", { modelSelection: larger })),
      Story.turnInterrupts(t),
      ...unloads(t, primary),
      opens(larger.model),
      Story.fail(primary.openSession, Provider.openSessionError("replacement failed")),
      Story.advance("10 seconds"),
      opens(larger.model),
      Story.succeed(primary.openSession),
      Story.call(primary.startTurn, { threadId: t, text: "SECOND", model: larger.model, cwd }),
      Story.succeed(primary.startTurn),
      Story.emit(Provider.turnRunning(t)),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["completed"]),
      Story.projection(t, () => assert.deepEqual(closed, [])),
    );
  }),
);

it.effect("restarting a turn on an account with its own home hands the conversation over", () => {
  const t = Thread.ref("restart-separate-home");
  const story = Story.make({
    name: "restart-separate-home",
    defaultModel: primaryModel,
    providers: {
      primary: { ...exclusive, continuationKey: "codex:home:/primary" },
      shadow: { ...exclusive, continuationKey: "codex:home:/shadow" },
    },
  });
  const { primary, shadow } = story.providers;
  return story(
    Story.when(Thread.create(t)),
    Story.when(Thread.send(t, "FIRST")),
    Story.turnStarts(t, "FIRST", { provider: primary }),
    Story.when(Thread.restart(t, "SECOND", { modelSelection: shadowModel })),
    Story.turnInterrupts(t, { provider: primary }),
    ...answers(t, shadow, /FIRST[\s\S]*SECOND$/),
    Story.projection(t, ({ contextHandoffs, contextTransfers, providerThreads, turnItems }) => {
      assert.lengthOf(providerThreads, 2);
      assert.lengthOf(contextHandoffs, 1);
      assert.lengthOf(contextTransfers, 1);
      assert.deepEqual(
        turnItems.flatMap((item) => (item.type === "handoff" ? [item.contextHandoffId] : [])),
        [contextHandoffs[0]!.id],
      );
    }),
  );
});

// regression: #15993 nothing was left to report how the handoff's own tool call ended, so the
// thread stayed Waiting.
it.effect("a worktree handoff that closes its own session completes the tool call and run", () =>
  Effect.gen(function* () {
    const worktreePath = yield* checkpointWorkspace("handoff-closes-session");
    const t = Thread.ref("handoff-closes-session");
    const closed: Array<string> = [];
    const story = Story.make({
      name: "handoff-closes-session",
      providers: {
        claude: {
          driver: "claudeAgent",
          capabilities: ClaudeProviderCapabilities,
          backgroundTasksEndWithProcess: true,
          adapt: closesSessions(closed),
        },
      },
    });
    const tool = TurnItemId.make("turn-item:handoff-closes-session");
    yield* story(
      Story.runningTurn(t, "Move to a worktree"),
      Story.emit(
        Provider.turnItem(t, {
          id: tool,
          type: "dynamic_tool",
          toolName: "mcp__scient__scient_worktree_handoff",
          input: {},
          status: "running",
        }),
      ),
      Story.when(
        Thread.updateMetadata(t, {
          branch: "scient/handoff",
          worktreePath,
          expectedWorktreePath: null,
        }),
      ),
      Story.runs(t, ["completed"]),
      Story.projection(t, (p) => {
        assert.lengthOf(closed, 1);
        const call = p.turnItems.find(({ id }) => id === tool);
        assert.equal(call?.status, "completed");
        assert.isNotNull(call?.completedAt);
        assert.isNotNull(p.runs[0]?.checkpointId ?? null);
        assert.deepEqual(
          derivePendingBackgroundWork({
            latestRun: p.runs.at(-1),
            providerThreads: p.providerThreads,
            turnItems: p.turnItems,
            activeProviderThreadId: p.thread.activeProviderThreadId,
            runs: p.runs,
          }),
          [],
        );
      }),
    );
  }),
);

// Closing the session can settle the run at once. Its follow-up must already be stored by then.
it.effect.each([true, false])(
  "a worktree handoff stores its continuation together with the move (pooled=%s)",
  (pooled) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`handoff-commit-${pooled}`);
      const worktreePath = yield* checkpointWorkspace(`handoff-commit-${pooled}-target`);
      const t = Thread.ref("handoff-commit");
      const turns: Array<StoryTurn> = [];
      const story = Story.make({
        name: "handoff-commit",
        defaultModel: primaryModel,
        providers: {
          primary: {
            ...(pooled ? { driver: "codex", scriptResumeThread: true } : exclusive),
            adapt: adaptSession((session) => recordsTurns(turns, session)),
          },
        },
      });
      const { primary } = story.providers;
      const committed: Array<string> = [];
      yield* story(
        Story.when(Thread.create(t, { worktreePath: cwd })),
        Story.when(Thread.send(t, "MOVE")),
        Story.turnStarts(t, "MOVE"),
        Story.when(
          readsCommit(
            Thread.updateMetadata(t, { worktreePath, continuation: "resume" }),
            (events) =>
              committed.push(
                ...events.flatMap((event) =>
                  event.type === "run.created" ? [event.payload.status] : [],
                ),
              ),
          ),
        ),
        Story.projection(t, () => assert.deepEqual(committed, ["queued"])),
        ...(pooled
          ? [
              Story.call(primary.interruptTurn, { threadId: t }),
              Story.succeed(primary.interruptTurn),
              Story.emit(Provider.noWait(Provider.turnInterrupted(t))),
              ...unloads(t, primary),
            ]
          : []),
        Story.call(primary.resumeThread, { threadId: t }),
        Story.succeed(primary.resumeThread),
        ...answers(t, primary, /Handoff succeeded/),
        Story.runs(t, ["completed", "completed"]),
        Story.projection(t, (p) => {
          assert.equal(p.thread.worktreePath, worktreePath);
          assert.isString(p.runs[0]?.checkpointId);
          assert.isFalse(
            p.turnItems.some(
              (item) => item.type === "run_interrupt_result" || item.type === "error",
            ),
          );
          assert.deepEqual(
            turns.map(({ runtimePolicy }) => runtimePolicy.cwd),
            [cwd, worktreePath],
          );
        }),
      );
    }),
);
