import { assert, it } from "@effect/vitest";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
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
  const send = (text: string, runtimeMode: RuntimeMode) =>
    Story.when(
      altersCommand(Thread.send(t, text), (command) =>
        Effect.succeed(
          command.type === "message.dispatch"
            ? { ...command, runtimeMode, interactionMode: "default" }
            : command,
        ),
      ),
    );
  let first: { readonly sessionId: string; readonly nativeId: string | undefined } | undefined;
  return story(
    Story.when(Thread.create(t, { runtimeMode: "full-access" })),
    send("FIRST", "full-access"),
    ...answers(t, agent, "FIRST"),
    Story.projection(t, ({ providerThreads: [thread] }) => {
      assert.isNotNull(thread?.providerSessionId ?? null);
      first = {
        sessionId: thread!.providerSessionId!,
        nativeId: thread!.nativeThreadRef?.nativeId ?? undefined,
      };
    }),
    send("SECOND", "approval-required"),
    ...answers(t, agent, "SECOND"),
    Story.projection(t, ({ providerSessions, providerThreads: [thread], runs, thread: app }) => {
      assert.notEqual(thread?.providerSessionId, first?.sessionId);
      assert.equal(thread?.nativeThreadRef?.nativeId, first?.nativeId);
      assert.isFalse(providerSessions.some(({ id }) => id === first?.sessionId));
      assert.deepEqual(closed, [first?.sessionId]);
      assert.equal(app.runtimeMode, "approval-required");
      assert.equal(runs[1]?.runtimeMode, "approval-required");
      assert.deepEqual(opened, ["full-access", "approval-required"]);
      assert.deepEqual(offered, ["full-access", "approval-required"]);
    }),
    Story.events(t, (events) => {
      const detached = events.flatMap((event) =>
        event.type === "provider-session.detached" ? [event.payload.providerSessionId] : [],
      );
      assert.deepEqual([...new Set<string>(detached)], [first?.sessionId]);
    }),
  );
});

it.effect.each(["the next message", "a switch command"] as const)(
  "an idle account switch through %s moves the same native session over",
  (through) => {
    const t = Thread.ref("idle-account-switch");
    const closed: Array<string> = [];
    const account = { ...exclusive, continuationKey: "codex:home:/shared" };
    const story = Story.make({
      name: "idle-account-switch",
      defaultModel: primaryModel,
      providers: {
        primary: { ...account, adapt: closesSessions(closed) },
        shadow: account,
      },
    });
    const { primary, shadow } = story.providers;
    let nativeId = "";
    return story(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "FIRST")),
      ...answers(t, primary, "FIRST"),
      Story.projection(t, ({ providerThreads: [thread] }) => {
        nativeId = thread?.nativeThreadRef?.nativeId ?? "";
        assert.isNotEmpty(nativeId);
      }),
      ...(through === "a switch command"
        ? [Story.when(Thread.switchProvider(t, shadowModel))]
        : []),
      Story.when(Thread.send(t, "SECOND", { modelSelection: shadowModel })),
      Story.call(shadow.resumeThread, { threadId: t, nativeThreadId: /^native:/ }),
      Story.succeed(shadow.resumeThread),
      ...answers(t, shadow, "SECOND"),
      Story.projection(t, ({ contextHandoffs, contextTransfers, providerThreads }) => {
        assert.lengthOf(closed, 1);
        assert.lengthOf(providerThreads, 1);
        assert.equal(providerThreads[0]?.nativeThreadRef?.nativeId, nativeId);
        assert.equal(providerThreads[0]?.providerInstanceId, shadowModel.instanceId);
        assert.isEmpty(contextHandoffs);
        assert.isEmpty(contextTransfers);
      }),
    );
  },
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
