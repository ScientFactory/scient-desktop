import { assert, describe, it } from "@effect/vitest";
import {
  type ContextHandoffId,
  EventId,
  MessageId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  type ChatImageAttachment,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  SNAP_SHOT_ACCESSIBLE_TEXT_MAX_CHARS,
} from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/adapter";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as EffectAcpErrors from "effect-acp/errors";

import {
  ClaudeAgentSdkQueryRunnerError,
  ClaudeAppendSystemPromptFileError,
  ClaudeBackgroundWorkBlocksQueryReplacementError,
} from "../src/orchestration-v2/Adapters/ClaudeAdapter.ts";
import { projectThreadProjectionForWire } from "../src/orchestration-v2/WireProjection.ts";
import { AntigravityProviderCapabilities } from "../src/provider/acp/AntigravityConfig.ts";
import { inputLimitAdvice } from "../src/provider/acp/AntigravityInputLimit.ts";
import { makeProviderThread, makeTurnItem } from "../testkit/PersistenceFixtures.ts";
import {
  adaptSession,
  altered,
  answers,
  losesSession,
  makeLegacyRecords,
  offersBeforeAcceptance,
  recordsTurns,
  sentTo,
  type StorySession,
  type StoryTurn,
  unloads,
} from "../testkit/story/ScientStory.ts";
import { Provider, Story, type StoryOptions, Thread } from "../testkit/story/Story.ts";

const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const claudeModel = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };

const screenshot = (id: string): ChatImageAttachment => ({
  type: "image",
  id,
  name: `${id}.png`,
  mimeType: "image/png",
  sizeBytes: 100_000,
});
const screenshots = (count: number, prefix = "screenshot") =>
  Array.from({ length: count }, (_, index) => screenshot(`${prefix}-${index}`));

/** A start that may succeed later is retried over these delays before its run fails. */
const startRetries = [100, 200, 400, 800].map((delay) => Story.advance(Duration.millis(delay)));

/** The handoff prepared for a run; several can share a creation time, so their order says nothing. */
const handoffTo = (
  { contextHandoffs, runs }: OrchestrationV2ThreadProjection,
  ordinal = runs.length,
) => contextHandoffs.find(({ targetRunId }) => targetRunId === runs[ordinal - 1]?.id);

const nativeIdOf = (thread: OrchestrationV2ProviderThread | undefined) =>
  thread?.nativeThreadRef?.nativeId;

/** Attempts from older versions do not name the native session they ran on. */
const unnamedAttempts = ({
  attempts,
  thread,
}: OrchestrationV2ThreadProjection): ReadonlyArray<OrchestrationV2DomainEvent> =>
  attempts.map(({ nativeThreadId: _nativeThreadId, ...payload }, index) => ({
    id: EventId.make(`legacy-attempt-${index}`),
    type: "run-attempt.updated",
    threadId: thread.id,
    occurredAt: thread.createdAt,
    payload,
  }));

/** Codex hands over to Claude, whose session reports `window`. Either can record injected history. */
const handoffStory = (
  name: string,
  options: Pick<StoryOptions, "wrapProjectionStore"> & {
    readonly window?: number | ((selection: ModelSelection) => number);
    readonly injects?: boolean;
    readonly codexInjects?: boolean;
    readonly losesSession?: boolean;
    readonly adapt?: (session: StorySession) => StorySession;
  } = {},
) => {
  const {
    adapt,
    codexInjects,
    injects,
    losesSession: scriptResumeThread = false,
    window,
  } = options;
  const injected: Array<ProviderAdapter.ProviderAdapterHistoricalContext> = [];
  const replacements = { count: 0 };
  const turns: Array<StoryTurn> = [];
  const counted = (session: StorySession, takesHistory?: boolean): StorySession => ({
    ...recordsTurns(turns, session),
    ...(takesHistory === true
      ? {
          injectHistory: (history) =>
            Effect.sync(() => {
              injected.push(history);
              return true;
            }),
        }
      : {}),
    ensureThread: (input) => {
      if (input.forceNewNativeThread === true) replacements.count += 1;
      return session.ensureThread(input);
    },
  });
  const story = Story.make({
    name,
    defaultModel: codexModel,
    ...(options.wrapProjectionStore === undefined
      ? {}
      : { wrapProjectionStore: options.wrapProjectionStore }),
    providers: {
      codex: {
        driver: "codex",
        adapt: adaptSession((session) => counted(session, codexInjects)),
      },
      claude: {
        driver: "claudeAgent",
        scriptResumeThread,
        adapt: adaptSession((session) => {
          const reported: StorySession = {
            ...counted(session, injects),
            ...(window === undefined
              ? {}
              : {
                  getModelContextWindow: (selection) =>
                    typeof window === "number" ? window : window(selection),
                }),
          };
          return adapt?.(reported) ?? reported;
        }),
      },
    },
  });
  return { story, injected, replacements, turns, ...story.providers };
};

describe("Spec: rewinding to a switched prompt", () => {
  type Rollback = "truncates" | "replaces native" | "replaces provider";
  /** A provider that cannot open never leaves a file checkpoint before the switched prompt. */
  const rewinds = (name: string, rollback: Rollback, scriptResume = false) => {
    const t = Thread.ref(`edit-first-handoff-${name}`);
    const turns: Array<StoryTurn> = [];
    const targets: Array<unknown> = [];
    /** What the first switch stored: its handoff, and where a rewind to before it goes. */
    const first: { handoff?: ContextHandoffId; target?: unknown } = {};
    const model = { instanceId: ProviderInstanceId.make("target"), model: "target-model" };
    const story = Story.make({
      name: `edit-first-handoff-${name}`,
      defaultModel: codexModel,
      providers: {
        codex: { driver: "codex", scriptOpenSession: true },
        target: {
          driver: rollback === "replaces native" ? "acp" : "claudeAgent",
          scriptResumeThread: scriptResume,
          ...(rollback === "replaces native" ? { capabilities: AcpProviderCapabilities } : {}),
          adapt: adaptSession((session) => ({
            ...recordsTurns(turns, offersBeforeAcceptance(session)),
            rollbackThread: (input) =>
              Effect.sync(() => targets.push(input.target)).pipe(
                Effect.andThen(session.rollbackThread(input)),
                Effect.map((snapshot) => {
                  const { providerThread } = snapshot;
                  if (rollback === "truncates" || providerThread.nativeThreadRef === null)
                    return snapshot;
                  return {
                    ...snapshot,
                    providerThread: {
                      ...providerThread,
                      ...(rollback === "replaces provider"
                        ? {
                            id: ProviderThreadId.make(`${providerThread.id}:rewound`),
                            firstRunOrdinal: null,
                            lastRunOrdinal: null,
                          }
                        : {}),
                      nativeThreadRef: {
                        ...providerThread.nativeThreadRef,
                        nativeId: `${providerThread.nativeThreadRef.nativeId}:rewound`,
                      },
                    },
                  };
                }),
              ),
          })),
        },
      },
    });
    const { codex: failing, target } = story.providers;
    const rewound = [
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "ORIGINAL_REQUEST")),
      Story.call(failing.openSession, { threadId: t }),
      Story.fail(
        failing.openSession,
        ({ driver, providerSessionId }) =>
          new ProviderAdapter.ProviderAdapterOpenSessionError({
            driver,
            providerSessionId,
            cause: "Provider unavailable",
            requiresSignIn: true,
          }),
      ),
      Story.when(Thread.send(t, "FIRST_EDIT", { modelSelection: model })),
      ...answers(t, target, /ORIGINAL_REQUEST[\s\S]*FIRST_EDIT$/),
      Story.when(Thread.send(t, "LATER_PROMPT")),
      ...answers(t, target, "LATER_PROMPT"),
      Story.runs(t, ["failed", "completed", "completed"]),
      Story.projection(t, (p) => {
        assert.isNull(p.runs[0]?.checkpointId);
        const handoff = handoffTo(p, 2);
        assert.equal(handoff?.delivery?.status, "inline");
        first.handoff = handoff!.id;
        const start = p.checkpoints.find(
          ({ appRunOrdinal, ordinalWithinScope }) =>
            appRunOrdinal === null && ordinalWithinScope === 1,
        );
        assert.isDefined(start);
        first.target = { type: "thread_start", checkpointId: start.id, appRunOrdinal: 0 };
        // Clients offer only the conversation here, since there are no files to go back to.
        assert.isTrue(
          projectThreadProjectionForWire(p).checkpoints.find(({ id }) => id === start.id)
            ?.conversationOnly,
        );
      }),
      // The failed run left no files to restore; the conversation can still rewind.
      Story.when(Thread.rollback(t, 1, { restoreFiles: true })),
      Story.rejected("OrchestratorDispatchError", /no file checkpoint/),
      Story.when(Thread.rollback(t, 1, { restoreFiles: false })),
      Story.call(target.rollbackThread, { threadId: t, target: { type: "thread_start" } }),
      Story.succeed(target.rollbackThread),
      Story.runs(t, ["failed", "rolled_back", "rolled_back"]),
      Story.projection(t, ({ providerThreads, thread }) => {
        assert.deepEqual(targets, [first.target]);
        assert.equal(
          providerThreads.find(({ id }) => id === thread.activeProviderThreadId)?.lastRunOrdinal,
          1,
        );
      }),
    ];
    return { t, story, target, rewound, turns, first };
  };

  it.effect.each(["truncates", "replaces provider", "replaces native"] as const)(
    "an edited prompt carries the failed request once when a rollback %s",
    (rollback) => {
      const { t, story, target, rewound, first } = rewinds(rollback, rollback);
      return story(
        ...rewound,
        Story.when(Thread.send(t, "SECOND_EDIT")),
        ...answers(
          t,
          target,
          /^(?![\s\S]*(FIRST_EDIT|LATER_PROMPT|ORIGINAL_REQUEST[\s\S]*ORIGINAL_REQUEST))[\s\S]*ORIGINAL_REQUEST[\s\S]*SECOND_EDIT$/,
        ),
        Story.when(Thread.send(t, "CONTINUE")),
        ...answers(t, target, "CONTINUE"),
        Story.projection(t, ({ contextHandoffs, runs, turnItems, visibleTurnItems }) => {
          const edit = runs[3]!;
          const shown = turnItems.filter((item) => item.type === "handoff");
          assert.equal(edit.status, "completed");
          assert.equal(runs[4]?.status, "completed");
          assert.deepEqual(
            contextHandoffs.map(({ id }) => id),
            [first.handoff!],
          );
          assert.deepEqual(
            shown.map((item) => [item.contextHandoffId, item.runId]),
            [[first.handoff!, edit.id]],
          );
          const types = visibleTurnItems.flatMap(({ item }) =>
            item.runId === edit.id ? [item.type] : [],
          );
          assert.isBelow(types.indexOf("handoff"), types.indexOf("user_message"));
          const prompt = turnItems.find(
            (item) => item.runId === edit.id && item.type === "user_message",
          );
          assert(prompt?.type === "user_message");
          assert.isUndefined(prompt.modelSwitch);
        }),
      );
    },
  );

  it.effect(
    "a slash command before the edit leaves the failed request to the edit, each time",
    () => {
      const { t, story, target, rewound, turns, first } = rewinds("slash", "truncates");
      const edited = (edit: string) => [
        Story.when(Thread.send(t, edit)),
        ...answers(
          t,
          target,
          new RegExp(
            `^(?![\\s\\S]*(FIRST_EDIT|LATER_PROMPT|ORIGINAL_REQUEST[\\s\\S]*ORIGINAL_REQUEST))[\\s\\S]*ORIGINAL_REQUEST[\\s\\S]*${edit}$`,
          ),
        ),
        Story.when(Thread.send(t, `AFTER_${edit}`)),
        ...answers(t, target, `AFTER_${edit}`),
      ];
      const undelivered = Story.projection(t, ({ contextHandoffs, runs }) => {
        assert.equal(runs[3]?.status, "completed");
        assert.deepEqual(
          contextHandoffs.map(({ delivery, id }) => [id, delivery === undefined]),
          [[first.handoff!, true]],
        );
      });
      /** From the command on, every prompt goes to the session the command ran in. */
      const sameSession = (count: number) => {
        const sessions = turns.slice(2).map(sentTo);
        assert.isString(sessions[0]);
        assert.deepEqual(sessions, Array(count).fill(sessions[0]));
      };
      return story(
        ...rewound,
        Story.when(Thread.send(t, "/goal")),
        ...answers(t, target, "/goal"),
        undelivered,
        ...edited("SECOND_EDIT"),
        Story.projection(t, ({ contextHandoffs, runs, turnItems }) => {
          assert.deepEqual(
            contextHandoffs.map(({ delivery, id }) => [id as string, delivery?.status]),
            [[first.handoff!, "inline"]],
          );
          assert.deepEqual(
            turnItems.flatMap((item) =>
              item.type === "handoff" ? [[item.contextHandoffId, item.runId]] : [],
            ),
            [[first.handoff!, runs[3]!.id]],
          );
          assert.equal(runs[4]?.providerThreadId, runs[3]?.providerThreadId);
          sameSession(3);
        }),
        // Editing again rewinds to the command's own checkpoint and takes the delivery back.
        Story.when(Thread.rollback(t, 4, { restoreFiles: false })),
        Story.call(target.rollbackThread, { threadId: t }),
        Story.succeed(target.rollbackThread),
        undelivered,
        ...edited("THIRD_EDIT"),
        Story.runs(t, [
          ...(["failed", "rolled_back", "rolled_back", "completed"] as const),
          ...(["rolled_back", "rolled_back", "completed", "completed"] as const),
        ]),
        Story.projection(t, () => sameSession(5)),
      );
    },
  );

  it.effect("a refused edit reaches the fresh session that replaces a lost one", () => {
    const { t, story, target, rewound } = rewinds("refused", "replaces native", true);
    return story(
      ...rewound,
      Story.when(Thread.send(t, "SECOND_EDIT")),
      Story.call(target.resumeThread, { threadId: t }),
      Story.succeed(target.resumeThread),
      Story.call(target.startTurn, { threadId: t, text: /SECOND_EDIT$/ }),
      Story.fail(
        target.startTurn,
        Provider.startError("background work", { refusedBeforePrompt: true }),
      ),
      Story.runs(t, ["failed", "rolled_back", "rolled_back", "failed"]),
      Story.emit(Provider.streamEnded(t)),
      Story.when(Thread.send(t, "CONTINUE")),
      ...losesSession(t, target),
      ...answers(
        t,
        target,
        /^(?![\s\S]*(FIRST_EDIT|LATER_PROMPT))[\s\S]*ORIGINAL_REQUEST[\s\S]*SECOND_EDIT[\s\S]*CONTINUE$/,
      ),
      Story.runs(t, ["failed", "rolled_back", "rolled_back", "failed", "completed"]),
    );
  });

  it.effect("an edit whose delivery was never recorded moves to a fresh session, once", () => {
    const { t, story, target, rewound, turns, first } = rewinds("unrecorded", "truncates");
    let unrecorded: string | undefined;
    return story(
      ...rewound,
      Story.when(Thread.send(t, "SECOND_EDIT")),
      Story.call(target.startTurn, { threadId: t, text: /SECOND_EDIT$/ }),
      Story.failWrites("refused"),
      Story.succeed(target.startTurn),
      Story.failWrites(false),
      Story.emit(Provider.turnRunning(t)),
      Story.emit(Provider.assistantMessage(t, "EDIT_REPLY")),
      Story.emit(Provider.turnCompleted(t)),
      Story.projection(t, ({ contextHandoffs, runs }) => {
        assert.equal(runs.at(-1)?.status, "completed");
        assert.equal(contextHandoffs[0]?.delivery?.status, "pending");
        unrecorded = contextHandoffs[0]?.delivery?.nativeThreadId;
      }),
      Story.when(Thread.send(t, "RECOVER")),
      ...answers(
        t,
        target,
        /^(?![\s\S]*(FIRST_EDIT|LATER_PROMPT|ORIGINAL_REQUEST[\s\S]*ORIGINAL_REQUEST|SECOND_EDIT[\s\S]*SECOND_EDIT|EDIT_REPLY[\s\S]*EDIT_REPLY))[\s\S]*ORIGINAL_REQUEST[\s\S]*SECOND_EDIT[\s\S]*EDIT_REPLY[\s\S]*RECOVER$/,
      ),
      Story.projection(t, ({ attempts, runs }) => {
        const attempt = attempts.find(({ id }) => id === runs.at(-1)?.activeAttemptId);
        assert.isDefined(attempt?.nativeThreadId);
        assert.notEqual(attempt?.nativeThreadId, unrecorded);
      }),
      Story.when(Thread.send(t, "CONTINUE")),
      ...answers(t, target, "CONTINUE"),
      Story.projection(t, ({ runs, turnItems }) => {
        assert.deepEqual(
          runs.slice(3).map(({ status }) => status),
          ["completed", "completed", "completed"],
        );
        assert.equal(
          turnItems.find(
            (item) => item.type === "handoff" && item.contextHandoffId === first.handoff,
          )?.runId,
          runs[3]!.id,
        );
        const [recovered, next] = turns.slice(-2).map(sentTo);
        assert.isString(recovered);
        assert.notEqual(recovered, unrecorded);
        assert.equal(next, recovered);
      }),
    );
  });
});

describe("Spec: a handoff within the provider's context window", () => {
  const nearlyFull = { usedTokens: 30_000, maxTokens: 32_000 };
  const begins = (t: ThreadId, attachments: ReadonlyArray<ChatAttachment> = []) => [
    Story.when(Thread.create(t)),
    Story.when(Thread.send(t, "ORIGINAL_REQUEST", { attachments })),
    Story.turnStarts(t, "ORIGINAL_REQUEST"),
    Story.emit(Provider.assistantMessage(t, "ORIGINAL_WORK")),
    Story.emit(Provider.turnCompleted(t)),
  ];

  it.effect("native compaction right after a switch has the injected history to compact", () => {
    const t = Thread.ref("compact-injected");
    const { story, injected, codex, claude } = handoffStory("compact-injected", { injects: true });
    return story(
      ...begins(t),
      Story.when(Thread.send(t, "/compact", { modelSelection: claudeModel })),
      ...unloads(t, codex),
      Story.call(claude.compactThread, { threadId: t, text: "/compact" }),
      Story.succeed(claude.compactThread),
      Story.emit(Provider.turnRunning(t)),
      Story.emit(Provider.turnCompleted(t)),
      Story.projection(t, ({ contextHandoffs, runs }) => {
        assert.equal(runs.at(-1)?.status, "completed");
        assert.equal(contextHandoffs.at(-1)?.delivery?.status, "injected");
        assert.include(JSON.stringify(injected), "ORIGINAL_REQUEST");
      }),
    );
  });

  it.effect("compacting before the history arrived fails and leaves it to the next prompt", () => {
    const t = Thread.ref("compact-too-early");
    const legacy = makeLegacyRecords();
    const { story, turns, codex, claude } = handoffStory("compact-too-early", legacy);
    return story(
      ...begins(t),
      Story.when(Thread.send(t, "/compact", { modelSelection: claudeModel })),
      ...unloads(t, codex),
      Story.projection(t, ({ contextHandoffs, runs, turnItems }) => {
        assert.equal(runs.at(-1)?.status, "failed");
        assert.isTrue(turnItems.some((item) => item.title === "Nothing to compact yet"));
        assert.isUndefined(contextHandoffs.at(-1)?.delivery);
        assert.lengthOf(turns, 1);
      }),
      // Handoffs stored by older versions have no selected history of their own.
      Story.when(
        legacy.before(Thread.send(t, "CONTINUE"), ({ contextHandoffs, thread }) =>
          contextHandoffs.map(({ history: _history, ...payload }) => ({
            id: EventId.make("legacy-handoff"),
            type: "context-handoff.updated",
            threadId: thread.id,
            occurredAt: payload.updatedAt,
            payload,
          })),
        ),
      ),
      ...answers(t, claude, /ORIGINAL_REQUEST[\s\S]*ORIGINAL_WORK[\s\S]*CONTINUE$/),
      Story.projection(t, ({ contextHandoffs }) => {
        assert.equal(contextHandoffs.at(-1)?.delivery?.status, "inline");
      }),
    );
  });

  // ACP expands a command only when the prompt starts with it, so nothing may come before it.
  it.effect(
    "a switched agent that runs a command first gets the history with the next prompt",
    () => {
      const t = Thread.ref("command-after-switch");
      const acpModel = { instanceId: ProviderInstanceId.make("acp"), model: "acp-model" };
      const story = Story.make({
        name: "command-after-switch",
        defaultModel: codexModel,
        providers: {
          codex: { driver: "codex" },
          acp: { driver: "acp", capabilities: AcpProviderCapabilities },
        },
      });
      const { codex, acp } = story.providers;
      return story(
        ...begins(t),
        Story.when(Thread.send(t, "/implement do X", { modelSelection: acpModel })),
        ...unloads(t, codex),
        ...answers(t, acp, "/implement do X"),
        Story.when(Thread.send(t, "CONTINUE")),
        ...answers(t, acp, /ORIGINAL_REQUEST[\s\S]*ORIGINAL_WORK[\s\S]*User message:\nCONTINUE$/),
        Story.runs(t, ["completed", "completed", "completed"]),
      );
    },
  );

  it.effect(
    "a large prompt fits beside the history when the provider reports a large window",
    () => {
      const t = Thread.ref("reported-capacity");
      const attachments = screenshots(8);
      const { story, injected, turns, codex, claude } = handoffStory("reported-capacity", {
        injects: true,
        // The new session repeats usage from the account's last one; only its window is real.
        adapt: (session) => ({
          ...session,
          ensureThread: (input) =>
            session.ensureThread(input).pipe(
              Effect.map((thread) => ({
                ...thread,
                contextUsage: { usedTokens: 999_999, maxTokens: 1_000_000 },
              })),
            ),
        }),
      });
      const current = "x".repeat(70_000);
      return story(
        ...begins(t),
        Story.when(Thread.send(t, current, { modelSelection: claudeModel, attachments })),
        ...unloads(t, codex),
        ...answers(t, claude, current, { attachments: attachments.map(({ name }) => name) }),
        Story.projection(t, ({ contextHandoffs, runs }) => {
          assert.equal(runs.at(-1)?.status, "completed");
          assert.equal(contextHandoffs.at(-1)?.delivery?.status, "injected");
          assert.include(JSON.stringify(injected), "ORIGINAL_REQUEST");
          assert.deepEqual(turns.at(-1)?.message.attachments, attachments);
        }),
      );
    },
  );

  it.effect(
    "a larger context option keeps the nearly full session, also after a failed start",
    () => {
      const t = Thread.ref("larger-window-option");
      const attachments = screenshots(8);
      const larger = { ...claudeModel, options: [{ id: "contextWindow", value: "1m" }] };
      const { story, injected, turns, codex, claude } = handoffStory("larger-window-option", {
        injects: true,
        window: ({ options }) => (options === undefined ? 32_000 : 1_000_000),
      });
      const current = "x".repeat(70_000);
      let nativeId: string | undefined;
      const claudeThread = (threads: ReadonlyArray<OrchestrationV2ProviderThread>) =>
        threads.find((thread) => thread.providerInstanceId === claudeModel.instanceId);
      return story(
        ...begins(t),
        Story.when(Thread.send(t, "Establish target", { modelSelection: claudeModel })),
        ...unloads(t, codex),
        Story.turnStarts(t, "Establish target", { provider: claude }),
        // The threshold belongs to the smaller window, so it must not survive the larger one.
        Story.emit(
          altered(Provider.contextUsage(t, nearlyFull), (event) =>
            event.type === "provider_thread.updated"
              ? {
                  ...event,
                  providerThread: {
                    ...event.providerThread,
                    contextUsage: { ...nearlyFull, autoCompactThreshold: 31_000 },
                  },
                }
              : event,
          ),
        ),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "NEW_CONSTRAINT", { modelSelection: codexModel })),
        ...unloads(t, claude),
        ...answers(t, codex, /NEW_CONSTRAINT$/),
        Story.projection(t, ({ providerThreads }) => {
          nativeId = nativeIdOf(claudeThread(providerThreads)) ?? undefined;
          assert.isDefined(nativeId);
        }),
        Story.when(Thread.send(t, current, { modelSelection: larger, attachments })),
        ...unloads(t, codex),
        Story.call(claude.startTurn, { threadId: t, text: current }),
        Story.fail(claude.startTurn, Provider.startError("transient")),
        Story.projection(t, ({ providerThreads, runs }) => {
          assert.equal(runs.at(-1)?.status, "failed");
          assert.deepEqual(claudeThread(providerThreads)?.contextUsage, {
            usedTokens: 30_000,
            maxTokens: 1_000_000,
          });
        }),
        Story.when(Thread.send(t, current, { modelSelection: larger, attachments })),
        ...answers(t, claude, current, { attachments: attachments.map(({ name }) => name) }),
        Story.projection(t, (p) => {
          assert.equal(p.runs.at(-1)?.status, "completed");
          assert.equal(nativeIdOf(claudeThread(p.providerThreads)), nativeId);
          assert.equal(sentTo(turns.at(-1)), nativeId);
          assert.equal(handoffTo(p, 4)?.delivery?.status, "injected");
          assert.include(JSON.stringify(injected), "NEW_CONSTRAINT");
          assert.include(JSON.stringify(injected), "ORIGINAL_REQUEST");
          assert.deepEqual(turns.at(-1)?.message.attachments, attachments);
        }),
      );
    },
  );

  /** Claude works once, Codex adds to the conversation, and the user returns with `current`. */
  const returns = (
    t: ThreadId,
    { codex, claude }: Pick<ReturnType<typeof handoffStory>, "codex" | "claude">,
    current: string,
    options: {
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly usage?: { readonly usedTokens: number; readonly maxTokens: number };
      readonly target?: { readonly prompt: string; readonly reply: string };
      readonly beforeReturn?: ReturnType<typeof Story.projection>;
    },
  ) => [
    ...begins(t),
    Story.when(
      Thread.send(t, options.target?.prompt ?? "TARGET_REQUEST", { modelSelection: claudeModel }),
    ),
    ...unloads(t, codex),
    Story.turnStarts(t, /./, { provider: claude }),
    ...(options.target === undefined
      ? []
      : [Story.emit(Provider.assistantMessage(t, options.target.reply))]),
    ...(options.usage === undefined ? [] : [Story.emit(Provider.contextUsage(t, options.usage))]),
    Story.emit(Provider.turnCompleted(t)),
    Story.when(Thread.send(t, "NEW_CONSTRAINT", { modelSelection: codexModel })),
    ...unloads(t, claude),
    ...answers(t, codex, /NEW_CONSTRAINT$/),
    ...(options.beforeReturn === undefined ? [] : [options.beforeReturn]),
    Story.when(
      Thread.send(t, current, {
        modelSelection: claudeModel,
        ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
      }),
    ),
    ...unloads(t, codex),
  ];

  it.effect.each(["injected", "inline", "estimated"] as const)(
    "a full session is replaced by one that gets the whole conversation once (%s)",
    (kind) => {
      const t = Thread.ref(`full-session-${kind}`);
      const handoff = handoffStory(`full-session-${kind}`, {
        window: 32_000,
        injects: kind !== "inline",
      });
      const { story, injected, replacements, turns, codex, claude } = handoff;
      const attachments = screenshots(1);
      const toClaude = () =>
        turns.filter((turn) => turn.modelSelection.instanceId === claudeModel.instanceId);
      let injections = 0;
      const everything = /ORIGINAL_REQUEST[\s\S]*ORIGINAL_WORK[\s\S]*NEW_CONSTRAINT/;
      return story(
        ...returns(t, handoff, "CURRENT_REQUEST", {
          attachments,
          // Without reported usage, the server estimates what the session already holds.
          ...(kind === "estimated"
            ? { target: { prompt: "x".repeat(12_000), reply: "x".repeat(64_000) } }
            : { usage: nearlyFull }),
        }),
        ...answers(
          t,
          claude,
          kind === "inline"
            ? new RegExp(`${everything.source}[\\s\\S]*CURRENT_REQUEST$`)
            : "CURRENT_REQUEST",
          { attachments: ["screenshot-0.png"] },
        ),
        Story.projection(t, (p) => {
          assert.equal(replacements.count, 1);
          injections = injected.length;
          if (kind !== "inline") assert.match(JSON.stringify(injected.at(-1)), everything);
          const run = p.runs.at(-1)!;
          assert.equal(run.status, "completed");
          assert.equal(handoffTo(p)?.delivery?.status, kind === "inline" ? "inline" : "injected");
          const [full, fresh] = toClaude();
          assert.isString(sentTo(full));
          assert.notEqual(sentTo(fresh), sentTo(full));
          assert.equal(
            p.attempts.find(({ id }) => id === run.activeAttemptId)?.nativeThreadId,
            sentTo(fresh),
          );
          assert.deepEqual(fresh?.message.attachments, attachments);
        }),
        Story.when(Thread.send(t, "FOLLOW_UP")),
        ...answers(t, claude, "FOLLOW_UP"),
        Story.projection(t, ({ runs }) => {
          assert.equal(runs.at(-1)?.status, "completed");
          assert.equal(replacements.count, 1);
          assert.lengthOf(injected, injections);
          assert.equal(sentTo(toClaude()[2]), sentTo(toClaude()[1]));
        }),
        // What the abandoned session held no longer counts against its replacement.
        ...(kind === "estimated"
          ? [
              Story.when(Thread.send(t, "ANOTHER_CODEX_TURN", { modelSelection: codexModel })),
              ...unloads(t, claude),
              ...answers(t, codex, /ANOTHER_CODEX_TURN$/),
              Story.when(Thread.send(t, "RETURN", { modelSelection: claudeModel })),
              ...unloads(t, codex),
              ...answers(t, claude, /RETURN$/),
              Story.projection(t, ({ runs }) => {
                assert.equal(runs.at(-1)?.status, "completed");
                assert.equal(replacements.count, 1);
                assert.equal(sentTo(toClaude()[3]), sentTo(toClaude()[1]));
              }),
            ]
          : []),
      );
    },
  );

  it.effect.each([
    "an oversized prompt",
    "a tiny window",
    "background work",
    "a subagent",
  ] as const)(
    "a full session is kept, and the prompt with it, when %s rules out a fresh one",
    (reason) => {
      const t = Thread.ref("full-session-kept");
      const backgroundWork = reason === "background work" || reason === "a subagent";
      let busy = false;
      const handoff = handoffStory("full-session-kept", {
        injects: true,
        window: reason === "a tiny window" ? 18_241 : 32_000,
        // Replacing the session would orphan its work; only a probe for it lists subagents.
        adapt: (session) => ({
          ...session,
          hasPendingBackgroundWorkForThread: (_thread, options) =>
            Effect.sync(
              () => busy && (reason === "background work" || options?.includeSubagents === true),
            ),
        }),
      });
      const current = reason === "an oversized prompt" ? "x".repeat(40_000) : "CURRENT_REQUEST";
      const attachments = screenshots(1);
      return handoff.story(
        ...returns(t, handoff, current, {
          attachments,
          usage: nearlyFull,
          beforeReturn: Story.projection(t, () => {
            busy = backgroundWork;
          }),
        }),
        ...(backgroundWork ? startRetries : []),
        Story.projection(t, ({ messages, runs, turnItems }) => {
          assert.equal(runs.at(-1)?.status, "failed");
          assert.equal(handoff.replacements.count, 0);
          assert.equal(messages.at(-1)?.text, current);
          assert.deepEqual(messages.at(-1)?.attachments, attachments);
          const error = turnItems.findLast((item) => item.type === "error");
          assert(error?.type === "error");
          const working =
            "The target provider still has background work running. Wait for it to finish or stop it before retrying the handoff.";
          if (backgroundWork) assert.equal(error.failure.message, working);
          else assert.notEqual(error.failure.message, working);
          // Only the earlier turn reached this provider.
          assert.lengthOf(
            handoff.turns.filter(
              (turn) => turn.modelSelection.instanceId === claudeModel.instanceId,
            ),
            1,
          );
        }),
      );
    },
  );

  // A session's own images cost its window; images it never received must not.
  it.effect.each([
    { images: "the session holds", fits: false },
    { images: "only the other provider saw", fits: true },
    { images: "the session compacted away", fits: true },
    { images: "a failed start never sent", fits: true },
    { images: "a replaced session held", fits: true },
  ] as const)("the switched history fits beside images $images: $fits", ({ images, fits }) => {
    const t = Thread.ref("prior-images");
    const legacy = makeLegacyRecords();
    const replaced = images === "a replaced session held";
    const { story, injected, replacements, codex, claude } = handoffStory("prior-images", {
      ...legacy,
      window: 32_000,
      injects: images !== "only the other provider saw",
      losesSession: replaced,
    });
    const image = { attachments: screenshots(1) };
    const constraint = `NEW_CONSTRAINT ${"q".repeat(9_000)}`;
    const resumed = replaced
      ? [Story.call(claude.resumeThread, { threadId: t }), Story.succeed(claude.resumeThread)]
      : [];
    const switches = (text: string) => [
      Story.when(Thread.send(t, text, { modelSelection: codexModel })),
      ...unloads(t, claude),
      ...answers(t, codex, new RegExp(`${text}$`)),
    ];
    return story(
      ...begins(t, images === "only the other provider saw" ? image.attachments : []),
      Story.when(
        Thread.send(t, "TARGET_REQUEST", {
          modelSelection: claudeModel,
          ...(images === "only the other provider saw" ? {} : image),
        }),
      ),
      ...unloads(t, codex),
      ...(images === "a failed start never sent"
        ? [
            Story.call(claude.startTurn, { threadId: t }),
            Story.fail(claude.startTurn, Provider.startError("never sent")),
          ]
        : [
            Story.turnStarts(t, /TARGET_REQUEST$/, { provider: claude }),
            ...(images === "the session compacted away"
              ? [Story.emit(Provider.contextUsage(t, { usedTokens: 100, maxTokens: 32_000 }))]
              : []),
            Story.emit(Provider.turnCompleted(t)),
          ]),
      ...(replaced
        ? [
            ...switches("EARLIER_CONSTRAINT"),
            Story.when(
              legacy.before(
                Thread.send(t, "REPLACE", { modelSelection: claudeModel }),
                unnamedAttempts,
              ),
            ),
            ...unloads(t, codex),
            ...losesSession(t, claude),
            ...answers(t, claude, /REPLACE$/),
            // An older version also stored no list of what the replacement session got.
            Story.when(
              legacy.before(Thread.send(t, "AFTER_REPLACE"), (p) => {
                const { history: _history, ...handoff } = handoffTo(p)!;
                const { nativeThreadId, status } = handoff.delivery!;
                return [
                  {
                    id: EventId.make("legacy-replacement-handoff"),
                    type: "context-handoff.updated",
                    threadId: t,
                    occurredAt: handoff.updatedAt,
                    payload: { ...handoff, delivery: { nativeThreadId, status, itemIds: [] } },
                  },
                ];
              }),
            ),
            ...answers(t, claude, "AFTER_REPLACE"),
          ]
        : []),
      ...switches(constraint),
      Story.when(Thread.send(t, "CURRENT_REQUEST", { modelSelection: claudeModel })),
      ...unloads(t, codex),
      ...resumed,
      ...answers(
        t,
        claude,
        images === "only the other provider saw"
          ? /NEW_CONSTRAINT q{9000}[\s\S]*CURRENT_REQUEST$/
          : "CURRENT_REQUEST",
      ),
      Story.projection(t, (p) => {
        const { attempts, contextHandoffs, providerThreads, runs, turnItems } = p;
        const item = turnItems.find(
          (candidate) => candidate.type === "user_message" && candidate.text === constraint,
        );
        assert.isDefined(item);
        const deliveries = contextHandoffs
          .filter(({ targetRunId }) => targetRunId === runs.at(-1)!.id)
          .map(({ delivery }) => delivery);
        const delivered = deliveries.flatMap((delivery) => delivery?.itemIds ?? []);
        assert.equal(delivered.includes(item.id), fits);
        assert.equal(
          deliveries.some((delivery) => delivery?.omittedItemIds?.includes(item.id)),
          !fits,
        );
        assert.equal(runs.at(-1)?.status, "completed");
        const attempt = attempts.find(({ id }) => id === runs.at(-1)?.activeAttemptId);
        assert.isString(attempt?.nativeThreadId);
        assert.equal(
          attempt?.nativeThreadId,
          nativeIdOf(providerThreads.find(({ id }) => id === attempt?.providerThreadId)),
        );
        assert.equal(replacements.count, replaced ? 1 : 0);
        if (images !== "only the other provider saw")
          assert.equal(JSON.stringify(injected).includes(constraint), fits);
      }),
    );
  });

  it.effect("a replacement session drops the lost one's usage and keeps its window", () => {
    const t = Thread.ref("small-replacement");
    const low = { ...claudeModel, options: [{ id: "reasoningEffort", value: "low" }] };
    const handoff = handoffStory("small-replacement", {
      injects: true,
      losesSession: true,
      adapt: (session) => ({ ...session, canReuseContextUsage: () => true }),
    });
    const { story, replacements, turns, codex, claude } = handoff;
    return story(
      ...begins(t),
      Story.when(
        Thread.send(t, "x".repeat(27_460), {
          modelSelection: claudeModel,
          attachments: screenshots(8, "prior"),
        }),
      ),
      ...unloads(t, codex),
      Story.turnStarts(t, /x$/, { provider: claude }),
      Story.emit(Provider.contextUsage(t, nearlyFull)),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "NEW_CONSTRAINT", { modelSelection: codexModel })),
      ...unloads(t, claude),
      ...answers(t, codex, /NEW_CONSTRAINT$/),
      Story.when(
        Thread.send(t, "CURRENT_REQUEST", { modelSelection: low, attachments: screenshots(2) }),
      ),
      ...unloads(t, codex),
      ...losesSession(t, claude),
      // The replacement is as small as the lost session, so the prompt and its images do not fit.
      Story.projection(t, ({ providerThreads, runs }) => {
        assert.equal(runs.at(-1)?.status, "failed");
        const target = providerThreads.find(
          (thread) => thread.providerInstanceId === claudeModel.instanceId,
        );
        assert.match(nativeIdOf(target) ?? "", /:fresh-1$/);
        assert.isNull(target?.contextUsage);
        assert.equal(replacements.count, 1);
        assert.equal(turns.at(-1)?.modelSelection.instanceId, codexModel.instanceId);
      }),
    );
  });

  it.effect("a long prompt still gets what the other provider did injected beside it", () => {
    const t = Thread.ref("long-return");
    const handoff = handoffStory("long-return", { injects: true, window: 32_000 });
    const { story, injected, turns, claude } = handoff;
    const current = "x".repeat(9_000);
    return story(
      ...returns(t, handoff, current, {}),
      ...answers(t, claude, current),
      Story.projection(t, (p) => {
        assert.equal(p.runs.at(-1)?.status, "completed");
        assert.equal(handoffTo(p)?.delivery?.status, "injected");
        assert.match(JSON.stringify(injected[0]), /ORIGINAL_REQUEST/);
        assert.match(JSON.stringify(injected[1]), /NEW_CONSTRAINT/);
        assert.equal(sentTo(turns.at(-1)), sentTo(turns[1]));
      }),
    );
  });
});

describe("Spec: retrying a switched prompt that failed", () => {
  const switched = (t: ThreadId, codex: ReturnType<typeof handoffStory>["codex"], text: string) => [
    Story.runningTurn(t, "ORIGINAL_REQUEST"),
    Story.emit(Provider.assistantMessage(t, "ORIGINAL_WORK")),
    Story.emit(Provider.turnCompleted(t)),
    Story.when(Thread.send(t, text, { modelSelection: claudeModel })),
    ...unloads(t, codex),
  ];

  it.effect.each([
    { missed: "FAILED_REQUEST", retry: "RETRY" },
    // Too long for the retry's share of the window, so it is recorded as left out instead.
    { missed: "x".repeat(7_000), retry: "y".repeat(10_000) },
  ])("adds only the missed request to the history the session already has", ({ missed, retry }) => {
    const t = Thread.ref("retry-in-session");
    const { story, injected, replacements, turns, codex, claude } = handoffStory(
      "retry-in-session",
      {
        injects: true,
        window: 32_000,
      },
    );
    const fits = missed.length < 7_000;
    let handoffs = 0;
    const followUp = "z".repeat(6_000);
    return story(
      ...switched(t, codex, missed),
      Story.call(claude.startTurn, { threadId: t, text: missed }),
      Story.fail(claude.startTurn, Provider.startError("failed after the injection")),
      Story.runs(t, ["completed", "failed"]),
      Story.projection(t, ({ contextHandoffs }) => {
        assert.equal(contextHandoffs.at(-1)?.delivery?.status, "injected");
        assert.lengthOf(injected, 1);
      }),
      Story.when(Thread.send(t, retry)),
      ...answers(t, claude, retry),
      Story.projection(t, (p) => {
        assert.lengthOf(injected, 2);
        const delta = JSON.stringify(injected[1]);
        assert.notMatch(delta, /ORIGINAL_REQUEST|ORIGINAL_WORK/);
        assert.equal(delta.includes(missed), fits);
        assert.equal(delta.includes("omitted 1 item."), !fits);
        const item = p.turnItems.find(
          (candidate) => candidate.type === "user_message" && candidate.text === missed,
        )!;
        const delivery = handoffTo(p)?.delivery;
        assert.equal(delivery?.itemIds.includes(item.id), fits);
        assert.equal(delivery?.omittedItemIds?.includes(item.id) ?? false, !fits);
        assert.equal(replacements.count, 0);
        assert.equal(sentTo(turns[2]), sentTo(turns[1]));
        handoffs = p.contextHandoffs.length;
      }),
      Story.when(Thread.send(t, followUp)),
      ...answers(t, claude, followUp),
      Story.runs(t, ["completed", "failed", "completed", "completed"]),
      Story.projection(t, ({ contextHandoffs }) => {
        assert.lengthOf(injected, 2);
        assert.lengthOf(contextHandoffs, handoffs);
      }),
    );
  });

  it.effect.each(["whose injection went unanswered", "that has since filled up"] as const)(
    "leaves a session %s for one that gets the whole history once",
    (reason) => {
      const t = Thread.ref("retry-in-fresh-session");
      const lost = reason === "whose injection went unanswered";
      let unanswered = lost;
      let left: string | undefined;
      let handoffs = 0;
      const { story, injected, replacements, turns, codex, claude } = handoffStory("retry-fresh", {
        injects: true,
        window: 32_000,
        adapt: (session) => ({
          ...session,
          injectHistory: (history) =>
            session.injectHistory!(history).pipe(
              Effect.flatMap((accepted) => {
                if (!unanswered) return Effect.succeed(accepted);
                unanswered = false;
                return Effect.fail(
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: session.driver,
                    detail: "lost injection acknowledgement",
                  }),
                );
              }),
            ),
          resumeThread: (input) =>
            session.resumeThread(input).pipe(
              Effect.map((thread) => ({
                ...thread,
                ...(lost ? {} : { contextUsage: { usedTokens: 30_000, maxTokens: 32_000 } }),
              })),
            ),
        }),
      });
      return story(
        ...switched(t, codex, "FAILED_REQUEST"),
        ...(lost
          ? []
          : [
              Story.call(claude.startTurn, { threadId: t }),
              Story.fail(claude.startTurn, Provider.startError("failed after the injection")),
            ]),
        Story.projection(t, ({ contextHandoffs, runs }) => {
          assert.equal(runs.at(-1)?.status, "failed");
          const delivery = contextHandoffs.at(-1)?.delivery;
          assert.equal(delivery?.status, lost ? "pending" : "injected");
          left = delivery?.nativeThreadId;
          assert.isString(left);
          assert.lengthOf(injected, 1);
        }),
        Story.when(Thread.send(t, "RETRY")),
        ...answers(t, claude, "RETRY"),
        Story.projection(t, (p) => {
          const fresh = handoffTo(p)?.delivery?.nativeThreadId;
          assert.isString(fresh);
          assert.notEqual(fresh, left);
          assert.equal(sentTo(turns.at(-1)), fresh);
          handoffs = p.contextHandoffs.length;
          assert.equal(replacements.count, 1);
          assert.lengthOf(injected, 2);
          const history = JSON.stringify(injected[1]);
          assert.match(history, /ORIGINAL_REQUEST[\s\S]*ORIGINAL_WORK[\s\S]*FAILED_REQUEST/);
          assert.notInclude(history, "RETRY");
        }),
        Story.when(Thread.send(t, "FOLLOW_UP")),
        ...answers(t, claude, "FOLLOW_UP"),
        Story.runs(t, ["completed", "failed", "completed", "completed"]),
        Story.projection(t, ({ contextHandoffs }) => {
          assert.lengthOf(injected, 2);
          assert.equal(replacements.count, 1);
          assert.lengthOf(contextHandoffs, handoffs);
        }),
      );
    },
  );

  // Same tag as the adapter's unexported error raised when Claude never answers setMcpServers.
  class ClaudeMcpRegistrationTimeoutError extends Schema.TaggedError<ClaudeMcpRegistrationTimeoutError>()(
    "ClaudeMcpRegistrationTimeoutError",
    {},
  ) {}

  it.effect("starts refused before the prompt keep the session and resend what it missed", () => {
    const t = Thread.ref("refused-starts");
    const { story, replacements, turns, codex } = handoffStory("refused-starts");
    const causes: ReadonlyArray<readonly [prompt: string, cause: unknown]> = [
      ["MISSED_1", new ClaudeBackgroundWorkBlocksQueryReplacementError()],
      // From here on each prompt carries the ones before it, and must take them back.
      ["MISSED_2", new ClaudeBackgroundWorkBlocksQueryReplacementError()],
      ["MISSED_3", new ClaudeAppendSystemPromptFileError({ path: "missing.md" })],
      [
        "MISSED_4",
        new ClaudeAgentSdkQueryRunnerError({
          method: "setMcpServers",
          cause: new ClaudeMcpRegistrationTimeoutError(),
        }),
      ],
      [
        "MISSED_5",
        // Claude Code rejects a resume point by ending the query.
        new ProviderAdapter.ProviderAdapterProtocolError({
          driver: ProviderDriverKind.make("claudeAgent"),
          detail: "Claude provider query ended before the turn could start.",
        }),
      ],
      [
        "MISSED_6",
        // ACP rejects a model it cannot select before sending the prompt.
        new ProviderAdapter.ProviderAdapterTurnStartError({
          driver: ProviderDriverKind.make("acp"),
          threadId: t,
          providerThreadId: ProviderThreadId.make("rejected-model"),
          runId: RunId.make("rejected-model"),
          refusedBeforePrompt: true,
        }),
      ],
    ];
    const missed = (count: number) =>
      causes
        .slice(0, count)
        .map(([prompt]) => prompt)
        .join("[\\s\\S]*");
    return story(
      Story.runningTurn(t, "BASELINE"),
      Story.emit(Provider.turnCompleted(t)),
      ...causes.flatMap(([prompt, cause], index) => [
        Story.when(Thread.send(t, prompt, index === 0 ? { attachments: screenshots(1) } : {})),
        Story.call(codex.startTurn, {
          threadId: t,
          text: new RegExp(`${missed(index + 1)}$`),
          attachments: ["screenshot-0.png"],
        }),
        Story.fail(codex.startTurn, Provider.startError(cause)),
        Story.projection(t, ({ runs }) => {
          assert.equal(runs.at(-1)?.status, "failed");
          assert.equal(replacements.count, 0, prompt);
        }),
      ]),
      Story.when(Thread.send(t, "RETRY")),
      ...answers(
        t,
        codex,
        new RegExp(`^(?![\\s\\S]*BASELINE)[\\s\\S]*${missed(causes.length)}[\\s\\S]*RETRY$`),
        { attachments: ["screenshot-0.png"] },
      ),
      Story.projection(t, ({ runs }) => {
        assert.equal(runs.at(-1)?.status, "completed");
        assert.equal(replacements.count, 0);
        assert.isString(sentTo(turns[0]));
        for (const turn of turns) assert.equal(sentTo(turn), sentTo(turns[0]));
        assert.deepEqual(turns.at(-1)?.message.attachments, screenshots(1));
      }),
      Story.when(Thread.send(t, "FOLLOW_UP")),
      ...answers(t, codex, "FOLLOW_UP", { attachments: [] }),
    );
  });

  it.effect.each(["injected text", "a replaced session"] as const)(
    "missed images outlive %s, which carries text only",
    (between) => {
      const t = Thread.ref("missed-images");
      const replaced = between === "a replaced session";
      const { story, injected, replacements, turns, codex, claude } = handoffStory(
        "missed-images",
        {
          injects: !replaced,
          losesSession: replaced,
        },
      );
      return story(
        Story.runningTurn(t, "ORIGINAL_REQUEST"),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(
          Thread.send(t, "MISSED", { modelSelection: claudeModel, attachments: screenshots(1) }),
        ),
        ...unloads(t, codex),
        Story.call(claude.startTurn, { threadId: t, attachments: ["screenshot-0.png"] }),
        Story.fail(
          claude.startTurn,
          Provider.startError(new ClaudeBackgroundWorkBlocksQueryReplacementError()),
        ),
        Story.runs(t, ["completed", "failed"]),
        Story.when(Thread.send(t, "RETRY")),
        ...(replaced ? losesSession(t, claude) : []),
        ...answers(t, claude, replaced ? /ORIGINAL_REQUEST[\s\S]*MISSED[\s\S]*RETRY$/ : "RETRY", {
          attachments: ["screenshot-0.png"],
        }),
        Story.runs(t, ["completed", "failed", "completed"]),
        Story.projection(t, () => {
          assert.equal(replacements.count, replaced ? 1 : 0);
          assert.equal(sentTo(turns[2]) === sentTo(turns[1]), !replaced);
          assert.deepEqual(turns[2]?.message.attachments, screenshots(1));
          if (!replaced) assert.include(JSON.stringify(injected), "MISSED");
        }),
      );
    },
  );

  it.effect("refuses a prompt that recovered attachments push over the input limit", () => {
    const t = Thread.ref("recovered-attachment-limit");
    const { story, turns, codex } = handoffStory("recovered-attachment-limit");
    // Fits by itself, as does the later prompt; together they do not.
    const capture: ChatImageAttachment = {
      ...screenshot("window"),
      source: {
        kind: "snap-shot",
        capturedAt: "2026-08-24T11:00:00.000Z",
        appName: "Editor",
        windowTitle: "notes.md",
        accessibleText: "c".repeat(SNAP_SHOT_ACCESSIBLE_TEXT_MAX_CHARS),
      },
    };
    const long = "r".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS - 31_000);
    return story(
      Story.runningTurn(t, "Baseline"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, long)),
      ...answers(t, codex, long),
      Story.when(Thread.send(t, "MISSED", { attachments: [capture] })),
      Story.call(codex.startTurn, { threadId: t, attachments: ["window.png"] }),
      Story.fail(codex.startTurn, Provider.startError("refused", { refusedBeforePrompt: true })),
      Story.when(Thread.send(t, long)),
      Story.runs(t, ["completed", "completed", "failed", "failed"]),
      Story.when(Thread.send(t, "RETRY")),
      ...answers(t, codex, /MISSED[\s\S]*RETRY$/, { attachments: ["window.png"] }),
      Story.projection(t, () => {
        // The refused prompt never reached the provider.
        assert.deepEqual(
          turns.map(({ message }) => message.attachments.length),
          [0, 0, 1, 1],
        );
        assert.deepEqual(turns.at(-1)?.message.attachments, [capture]);
      }),
    );
  });

  it.effect("a stopped request its provider never kept goes out with the next one", () => {
    const t = Thread.ref("stopped-request-dropped");
    const story = Story.make({
      name: "stopped-request-dropped",
      providers: { codex: { scriptNativeTurnKept: true } },
    });
    const { codex } = story.providers;
    return story(
      Story.runningTurn(t, "GREETING"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "STOPPED_REQUEST")),
      Story.turnStarts(t, "STOPPED_REQUEST"),
      Story.when(Thread.stop(t)),
      ...Story.turnInterrupts(t),
      Story.when(Thread.send(t, "NEXT")),
      Story.call(Provider.nativeTurnKept, { threadId: t }),
      Story.succeed(Provider.nativeTurnKept, false),
      ...answers(t, codex, /^(?![\s\S]*GREETING)[\s\S]*STOPPED_REQUEST[\s\S]*NEXT$/),
      Story.projection(t, ({ providerTurns, runs }) => {
        assert.equal(runs[1]?.status, "interrupted");
        assert.isTrue(
          providerTurns.find(({ runAttemptId }) => runAttemptId === runs[1]?.activeAttemptId)
            ?.promptDropped,
        );
      }),
    );
  });
});

describe("Spec: a native session that cannot continue", () => {
  const acpLost = (method: "load" | "transport") =>
    method === "load"
      ? EffectAcpErrors.AcpRequestError.fromProtocolError(
          { code: -32603, message: "Session not found: native" },
          { method: "session/load" },
        )
      : new EffectAcpErrors.AcpTransportError({
          detail: "Antigravity sent a protocol line that is too large.",
          cause: new Error("protocol line too large"),
        });

  // regression: #44152 #46045 the session was lost while the server still held it as loaded.
  it.effect.each(["load", "transport"] as const)(
    "a start that finds the session gone continues in a fresh one within its run (%s)",
    (method) => {
      const t = Thread.ref("lost-on-start");
      const { story, replacements, turns, codex } = handoffStory("lost-on-start");
      return story(
        Story.runningTurn(t, "ORIGINAL_REQUEST"),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "CONTINUE")),
        Story.call(codex.startTurn, { threadId: t, text: "CONTINUE" }),
        Story.fail(codex.startTurn, Provider.startError(acpLost(method))),
        ...answers(t, codex, /ORIGINAL_REQUEST[\s\S]*CONTINUE$/),
        Story.runs(t, ["completed", "completed"]),
        Story.projection(t, (p) => {
          assert.equal(p.contextTransfers.at(-1)?.targetRunId, p.runs[1]!.id);
          assert.equal(handoffTo(p)?.strategy, "full_thread_summary");
          assert.equal(replacements.count, 1);
          assert.equal(sentTo(turns[1]), sentTo(turns[0]));
          assert.isString(sentTo(turns[2]));
          assert.notEqual(sentTo(turns[2]), sentTo(turns[0]));
          assert.isFalse(p.turnItems.some((item) => item.type === "error"));
        }),
      );
    },
  );

  it.effect.each([true, false])(
    "a replacement session starts as new, then keeps its turns (attempts name sessions = %s)",
    (named) => {
      const t = Thread.ref("replacement-turns");
      const legacy = makeLegacyRecords();
      const { story, replacements, turns, claude } = handoffStory("replacement-turns", {
        ...legacy,
        losesSession: true,
      });
      const send = Thread.send(t, "SECOND");
      return story(
        Story.when(Thread.create(t, { modelSelection: claudeModel })),
        Story.when(Thread.send(t, "FIRST")),
        ...answers(t, claude, "FIRST"),
        Story.emit(Provider.streamEnded(t)),
        Story.when(named ? send : legacy.before(send, unnamedAttempts)),
        ...losesSession(t, claude),
        Story.call(claude.startTurn, { threadId: t, text: /FIRST[\s\S]*SECOND$/ }),
        // New to its session, not to the conversation: a reused number never finishes the run.
        Story.projection(t, () => assert.isAbove(turns[1]!.providerTurnOrdinal, 1)),
        Story.succeed(claude.startTurn),
        Story.emit(Provider.turnRunning(t)),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "THIRD")),
        ...answers(t, claude, "THIRD"),
        Story.runs(t, ["completed", "completed", "completed"]),
        Story.projection(t, (p) => {
          const { runs, turnItems } = p;
          assert.deepEqual(
            turns.slice(1).map((turn) => turn.nativeThreadHasTurns),
            [false, true],
          );
          assert.isString(sentTo(turns[1]));
          assert.notEqual(sentTo(turns[1]), sentTo(turns[0]));
          assert.equal(sentTo(turns[2]), sentTo(turns[1]));
          assert.equal(replacements.count, 1);
          const shown = turnItems
            .filter((item) => item.runId === runs[1]!.id)
            .toSorted((left, right) => left.ordinal - right.ordinal);
          assert.deepEqual(
            shown.slice(0, 2).map((item) => item.type),
            ["handoff", "user_message"],
          );
          assert(shown[0]?.type === "handoff");
          assert.equal(shown[0].contextHandoffId, handoffTo(p, 2)?.id);
        }),
      );
    },
  );

  it.effect("a provider that returns the lost session again fails the run without a retry", () => {
    const t = Thread.ref("reused-session");
    const { story, turns, claude } = handoffStory("reused-session", {
      losesSession: true,
      adapt: (session) => ({
        ...session,
        ensureThread: ({ forceNewNativeThread: _force, ...input }) => session.ensureThread(input),
      }),
    });
    return story(
      Story.when(Thread.create(t, { modelSelection: claudeModel })),
      Story.when(Thread.send(t, "FIRST")),
      ...answers(t, claude, "FIRST"),
      Story.emit(Provider.streamEnded(t)),
      Story.when(Thread.send(t, "SECOND")),
      ...losesSession(t, claude),
      ...startRetries,
      Story.projection(t, ({ contextHandoffs, contextTransfers, runs, turnItems }) => {
        assert.equal(runs.at(-1)?.status, "failed");
        assert.isEmpty(contextHandoffs);
        assert.isEmpty(contextTransfers);
        const error = turnItems.findLast((item) => item.type === "error");
        assert(error?.type === "error");
        assert.equal(
          error.failure.message,
          "claudeAgent provider protocol error: the provider returned its existing session when asked for a fresh one, so the conversation context could not be moved to a new session.",
        );
        assert.lengthOf(turns, 1);
      }),
    );
  });

  // Codex accepts a resume of history it then refuses in every turn.
  it.effect.each([
    { failure: "a rejected history", code: "invalid_encrypted_content", fresh: true },
    {
      failure: "a rejected history that cannot be injected",
      code: "invalid_encrypted_content",
      fresh: true,
    },
    {
      failure: "a rejected history of an unnamed session",
      code: "invalid_encrypted_content",
      fresh: true,
    },
    { failure: "a raw rejection", code: "other", fresh: true },
    { failure: "another error", code: "serverOverloaded", fresh: false },
    {
      failure: "a rejection by a session since replaced",
      code: "invalid_encrypted_content",
      fresh: false,
    },
  ] as const)(
    "$failure moves the next prompt to a fresh session: $fresh",
    ({ failure, code, fresh }) => {
      const t = Thread.ref("rejected-history");
      const legacy = makeLegacyRecords();
      const message =
        failure === "a raw rejection"
          ? '{"error":{"code":"invalid_encrypted_content","message":"Encrypted content could not be verified"}}'
          : "Encrypted content could not be verified";
      let nativeId: string | null | undefined;
      const next = Thread.send(t, "CONTINUE");
      const injects = failure !== "a rejected history that cannot be injected";
      const { story, injected, replacements, turns, codex } = handoffStory("rejected-history", {
        ...legacy,
        codexInjects: injects,
      });
      const injectsOnce = () => {
        assert.deepEqual(
          injected.map(({ messages }) => messages.map(({ role, text }) => [role, text])),
          fresh && injects
            ? [
                [
                  ["user", "REMEMBER_THIS"],
                  ["assistant", "BASELINE"],
                  ["user", "REJECTED"],
                  ["assistant", message],
                ],
              ]
            : [],
        );
        assert.notMatch(JSON.stringify(injected), /CONTINUE|"encrypted_content"/);
      };
      return story(
        Story.runningTurn(t, "REMEMBER_THIS"),
        Story.emit(Provider.assistantMessage(t, "BASELINE")),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "REJECTED")),
        Story.turnStarts(t, "REJECTED"),
        Story.emit(Provider.turnFailed(t, { code, message })),
        Story.projection(t, ({ runs, turnItems }) => {
          assert.equal(runs.at(-1)?.status, "failed");
          assert.deepEqual(
            turnItems.flatMap((item) => (item.type === "error" ? [item.failure.code] : [])),
            [code],
          );
        }),
        ...(failure === "a rejected history of an unnamed session"
          ? [Story.emit(Provider.streamEnded(t))]
          : []),
        Story.when(
          failure === "a rejected history of an unnamed session"
            ? legacy.before(next, unnamedAttempts)
            : failure === "a rejection by a session since replaced"
              ? legacy.before(next, ({ providerThreads, thread }) =>
                  providerThreads.map((providerThread) => ({
                    id: EventId.make("repaired"),
                    type: "provider-thread.updated",
                    threadId: thread.id,
                    occurredAt: thread.createdAt,
                    payload: {
                      ...providerThread,
                      nativeThreadRef: {
                        ...providerThread.nativeThreadRef!,
                        nativeId: "already-replaced",
                      },
                    },
                  })),
                )
              : next,
        ),
        ...answers(
          t,
          codex,
          fresh && !injects
            ? /^(?![\s\S]*"encrypted_content")[\s\S]*REMEMBER_THIS[\s\S]*BASELINE[\s\S]*CONTINUE$/
            : "CONTINUE",
          { reply: "RECOVERED" },
        ),
        Story.projection(t, ({ contextHandoffs, providerThreads, runs, turnItems }) => {
          assert.equal(runs.at(-1)?.status, "completed");
          assert.isTrue(
            turnItems.some(
              (item) => item.type === "assistant_message" && item.text === "RECOVERED",
            ),
          );
          assert.equal(replacements.count, fresh ? 1 : 0);
          assert.equal(turns[2]?.providerThread.id, turns[1]?.providerThread.id);
          injectsOnce();
          nativeId = nativeIdOf(providerThreads[0]);
          assert.equal(/:fresh-\d+$/.test(nativeId ?? ""), fresh);
          assert.lengthOf(contextHandoffs, fresh ? 1 : 0);
        }),
        Story.when(Thread.send(t, "FOLLOW_UP")),
        ...answers(t, codex, "FOLLOW_UP"),
        Story.projection(t, ({ contextHandoffs, providerThreads, runs }) => {
          assert.equal(runs.at(-1)?.status, "completed");
          assert.equal(replacements.count, fresh ? 1 : 0);
          injectsOnce();
          assert.equal(sentTo(turns[3]), nativeId);
          assert.equal(nativeIdOf(providerThreads[0]), nativeId);
          assert.lengthOf(contextHandoffs, fresh ? 1 : 0);
        }),
      );
    },
  );

  it.effect("a rejected history stays with a working subagent until it finishes", () => {
    const t = Thread.ref("rejected-history-busy");
    let busy = true;
    const story = Story.make({
      name: "rejected-history-busy",
      providers: {
        codex: {
          adapt: adaptSession((session) => ({
            ...session,
            hasPendingBackgroundWorkForThread: (_thread, options) =>
              Effect.sync(() => busy && options?.includeSubagents === true),
          })),
        },
      },
    });
    const { codex } = story.providers;
    return story(
      Story.runningTurn(t, "REMEMBER_THIS"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "REJECTED")),
      Story.turnStarts(t, "REJECTED"),
      Story.emit(
        Provider.turnFailed(t, { code: "invalid_encrypted_content", message: "Not verified" }),
      ),
      Story.when(Thread.send(t, "TOO_EARLY")),
      ...startRetries,
      Story.runs(t, ["completed", "failed", "failed"]),
      Story.projection(t, ({ providerThreads }) => {
        assert.notMatch(nativeIdOf(providerThreads[0]) ?? "", /:fresh-/);
        busy = false;
      }),
      Story.when(Thread.send(t, "CONTINUE")),
      ...answers(t, codex, /REMEMBER_THIS[\s\S]*TOO_EARLY[\s\S]*CONTINUE$/),
      Story.projection(t, ({ providerThreads }) => {
        assert.match(nativeIdOf(providerThreads[0]) ?? "", /:fresh-1$/);
      }),
      Story.runs(t, ["completed", "failed", "failed", "completed"]),
    );
  });

  // Like a session imported from another app: its messages have no run here.
  it.effect.each(["resumes", "is lost"] as const)(
    "an imported session that %s gets its history only when it must",
    (outcome) => {
      const t = Thread.ref("imported-session");
      const legacy = makeLegacyRecords();
      const { story, turns, claude } = handoffStory("imported-session", {
        ...legacy,
        losesSession: true,
      });
      const ref = {
        driver: ProviderDriverKind.make("claudeAgent"),
        nativeId: "native-session",
        strength: "strong",
      } as const;
      return story(
        Story.when(Thread.create(t, { modelSelection: claudeModel })),
        Story.when(
          legacy.before(Thread.send(t, "What was the code word?"), ({ thread }) => {
            const at = thread.createdAt;
            const providerThreadId = ProviderThreadId.make("provider-thread:imported");
            const messageId = MessageId.make("imported-message");
            return [
              {
                id: EventId.make("imported-thread"),
                type: "thread.metadata-updated",
                threadId: t,
                occurredAt: at,
                payload: {
                  ...thread,
                  historyOrigin: "v1_import",
                  activeProviderThreadId: providerThreadId,
                },
              },
              {
                id: EventId.make("imported-item"),
                type: "turn-item.updated",
                threadId: t,
                occurredAt: at,
                payload: makeTurnItem(t, TurnItemId.make("imported-item"), at, {
                  type: "user_message",
                  createdBy: "user",
                  creationSource: "server",
                  messageId,
                  inputIntent: "turn_start",
                  text: "Remember the code word PELICAN.",
                  attachments: [],
                }),
              },
              {
                id: EventId.make("imported-provider-thread"),
                type: "provider-thread.updated",
                threadId: t,
                occurredAt: at,
                payload: makeProviderThread(t, providerThreadId, at, {
                  driver: ref.driver,
                  providerInstanceId: claudeModel.instanceId,
                  providerSessionId: null,
                  nativeThreadRef: ref,
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                }),
              },
            ];
          }),
        ),
        ...(outcome === "is lost"
          ? [
              ...losesSession(t, claude),
              ...answers(t, claude, /PELICAN[\s\S]*What was the code word\?$/),
            ]
          : [
              Story.call(claude.resumeThread, { threadId: t, nativeThreadId: ref.nativeId }),
              Story.succeed(claude.resumeThread),
              ...answers(t, claude, "What was the code word?"),
            ]),
        Story.projection(t, ({ contextHandoffs, providerThreads, runs }) => {
          assert.deepEqual(
            contextHandoffs.map(({ strategy }) => strategy),
            outcome === "is lost" ? ["full_thread_summary"] : [],
          );
          assert.equal(nativeIdOf(providerThreads[0]) === ref.nativeId, outcome === "resumes");
          assert.isString(sentTo(turns[0]));
          assert.equal(sentTo(turns[0]) === ref.nativeId, outcome === "resumes");
          assert.equal(runs.at(-1)?.status, "completed");
        }),
      );
    },
  );
});

describe("Spec: an Antigravity conversation that outgrew its input limit", () => {
  const limit = 1_048_576;
  const model = { instanceId: ProviderInstanceId.make("antigravity"), model: "gemini" };
  type Row = {
    readonly name: string;
    readonly moves: boolean;
    /** What the last measurement counted, the input Gemini refused and the window it reported. */
    readonly used?: number;
    readonly refused?: number;
    readonly window?: number | null;
    readonly failure?: "quota" | "another 400";
    readonly nextModel?: string;
    /** What happens between the refusal and the user's next message. */
    readonly between?: "a restart" | "an agent's prompt" | "a command" | "work" | "resumed work";
    readonly refusedAgain?: true;
  };
  const rows: ReadonlyArray<Row> = [
    { name: "a full session", moves: true },
    { name: "history that is most of the input", moves: true, used: 1_000_000 },
    { name: "a full session after a restart", moves: true, between: "a restart" },
    { name: "a full session an agent prompted since", moves: true, between: "an agent's prompt" },
    { name: "a full session that failed to compact", moves: true, between: "a command" },
    { name: "a full session, once its work ends", moves: true, between: "work" },
    { name: "a full session, once resumed work ends", moves: true, between: "resumed work" },
    { name: "a fresh session refused too, only once", moves: true, refusedAgain: true },
    // A large message is no reason to leave the session.
    { name: "a short history", moves: false, used: 200 },
    { name: "an addition larger than the history", moves: false, used: 500_000 },
    { name: "an addition as large as the history", moves: false, used: 524_300 },
    { name: "an addition no session could take", moves: false, refused: 2_200_000 },
    { name: "a session of unknown size", moves: false, window: null },
    { name: "a session with another window", moves: false, window: 1_100_000 },
    { name: "a message for another model", moves: false, nextModel: "other" },
    { name: "a spent quota", moves: false, failure: "quota" },
    { name: "another invalid request", moves: false, failure: "another 400" },
  ];
  it.effect.each(rows)("$name moves to a fresh session: $moves", (row) => {
    const { between, failure, moves, refusedAgain = false } = row;
    const { used = 1_048_000, refused = 1_048_600, window = limit } = row;
    const t = Thread.ref("input-overflow");
    let busy = false;
    let replacements = 0;
    const story = Story.make({
      name: "input-overflow",
      defaultModel: model,
      providers: {
        antigravity: {
          capabilities: AntigravityProviderCapabilities,
          adapt: adaptSession((session) => ({
            ...session,
            ensureThread: (input) => {
              if (input.forceNewNativeThread === true) replacements += 1;
              return session.ensureThread(input);
            },
            // A resume can report tasks before the live probe sees them.
            resumeThread: (input) =>
              session.resumeThread(input).pipe(
                Effect.map((thread) =>
                  busy && between === "resumed work"
                    ? {
                        ...thread,
                        pendingBackgroundTasks: [{ taskId: "shell", kind: "command" as const }],
                      }
                    : thread,
                ),
              ),
            hasPendingBackgroundWorkForThread: (_thread, options) =>
              Effect.sync(() => busy && between === "work" && options?.includeSubagents === true),
          })),
        },
      },
    });
    const { antigravity } = story.providers;
    const refusal = altered(
      Provider.turnFailed(t, {
        class: failure === "quota" ? "usage_limit" : "provider_error",
        code: failure === "quota" ? "RESOURCE_EXHAUSTED" : "INVALID_ARGUMENT",
        message:
          failure === "another 400"
            ? "Request contains an invalid argument."
            : `The input token count (${refused}) exceeds the maximum number of tokens allowed (${limit}).${inputLimitAdvice}`,
      }),
      (event) =>
        event.type === "turn.terminal" && event.status === "failed"
          ? {
              ...event,
              failure: { ...event.failure, httpStatus: failure === "quota" ? 429 : 400 },
            }
          : event,
    );
    const measured = altered(
      Provider.contextUsage(t, { usedTokens: used, maxTokens: window ?? limit }),
      (event) =>
        window === null && event.type === "provider_thread.updated"
          ? {
              ...event,
              providerThread: { ...event.providerThread, contextUsage: { usedTokens: used } },
            }
          : event,
    );
    let first: OrchestrationV2ProviderThread | undefined;
    const stays = Story.projection(t, ({ contextHandoffs, runs }) => {
      assert.equal(runs.at(-1)?.status, "failed");
      assert.equal(replacements, 0);
      assert.isEmpty(contextHandoffs);
    });
    const blocked = between === "work" || between === "resumed work";
    return story(
      Story.runningTurn(t, "BASELINE_REQUEST"),
      Story.emit(Provider.assistantMessage(t, "BASELINE_ANSWER")),
      Story.emit(measured),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "REFUSED_REQUEST")),
      Story.turnStarts(t, "REFUSED_REQUEST"),
      // The turn already acted, so nothing may send its prompt again by itself.
      Story.emit(Provider.assistantMessage(t, "PARTIAL_WORK")),
      Story.emit(
        Provider.commandItem(t, { id: "acted", command: "create-report", status: "completed" }),
      ),
      Story.emit(refusal),
      stays,
      Story.projection(t, ({ providerThreads }) => {
        first = providerThreads[0];
        assert.equal(first?.contextUsage?.usedTokens, used);
        busy = blocked;
      }),
      ...(between === "a restart" || between === "resumed work"
        ? [Story.emit(Provider.streamEnded(t))]
        : []),
      ...(between === "an agent's prompt" || between === "a command"
        ? [
            Story.when(
              between === "a command"
                ? Thread.send(t, "/compact")
                : Thread.send(t, "AGENT_PROMPT", { createdBy: "agent", creationSource: "mcp" }),
            ),
            ...(between === "a command"
              ? [
                  Story.call(antigravity.compactThread, { threadId: t, text: "/compact" }),
                  Story.succeed(antigravity.compactThread),
                  Story.emit(Provider.turnRunning(t)),
                ]
              : Story.turnStarts(t, /AGENT_PROMPT$/)),
            Story.emit(refusal),
            stays,
          ]
        : []),
      ...(blocked
        ? [
            Story.when(Thread.send(t, "TOO_EARLY")),
            ...startRetries,
            stays,
            Story.projection(t, ({ turnItems }) => {
              const error = turnItems.findLast((item) => item.type === "error");
              assert.include(error?.failure.message, "background work running");
              busy = false;
            }),
          ]
        : []),
      Story.when(
        Thread.send(
          t,
          "WHAT_REMAINS",
          row.nextModel === undefined ? {} : { modelSelection: { ...model, model: row.nextModel } },
        ),
      ),
      Story.turnStarts(
        t,
        moves
          ? /^(?=[\s\S]*Historical material is context)[\s\S]*BASELINE_REQUEST[\s\S]*BASELINE_ANSWER[\s\S]*REFUSED_REQUEST[\s\S]*PARTIAL_WORK[\s\S]*create-report[\s\S]*User message:\s*WHAT_REMAINS$/
          : "WHAT_REMAINS",
      ),
      // A fresh session that is as full, before it answered anything, has nothing to gain from a move.
      ...(refusedAgain
        ? [Story.emit(measured), Story.emit(refusal)]
        : [Story.emit(Provider.turnCompleted(t))]),
      Story.projection(t, ({ runs }) =>
        assert.equal(runs.at(-1)?.status, refusedAgain ? "failed" : "completed"),
      ),
      Story.when(Thread.send(t, "THANKS")),
      ...answers(t, antigravity, "THANKS"),
      Story.projection(t, ({ contextHandoffs, providerThreads, runs, turnItems }) => {
        assert.equal(runs.at(-1)?.status, "completed");
        assert.equal(replacements, moves ? 1 : 0);
        assert.lengthOf(providerThreads, 1);
        assert.equal(providerThreads[0]?.id, first?.id);
        assert.equal(nativeIdOf(providerThreads[0]) !== nativeIdOf(first), moves);
        assert.lengthOf(contextHandoffs, moves ? 1 : 0);
        assert.deepEqual(
          turnItems.flatMap((item) => (item.type === "handoff" ? [item.title] : [])),
          moves ? ["Recovered context"] : [],
        );
        // The command the refused turn ran is history, not work to repeat.
        assert.lengthOf(
          turnItems.filter((item) => item.type === "command_execution"),
          1,
        );
      }),
    );
  });
});

describe("Spec: what the provider receives after a rewind", () => {
  it.effect.each([
    // Agents that cannot truncate (ACP) answer a rewind with an empty session.
    { session: "an empty one", history: "plain" },
    { session: "an empty one, from unnamed attempts", history: "plain" },
    { session: "an empty one", history: "fork" },
    { session: "an empty one", history: "cleared" },
    // Claude answers a rewind to a thread's start with another provider thread.
    { session: "an empty provider thread", history: "fork" },
    { session: "an empty provider thread, then /clear", history: "fork" },
    // Pi forks into a session that still holds the kept turns.
    { session: "a copy of the kept turns", history: "plain" },
    { session: "a truncated one that is then lost", history: "plain" },
  ] as const)("$session: the kept $history conversation, never the rewound turn", (row) => {
    const { session: after, history } = row;
    const t = Thread.ref("rewound");
    const source = Thread.ref("rewound-source");
    const empty = after.startsWith("an empty one");
    const lost = after === "a truncated one that is then lost";
    const clears = after === "an empty provider thread, then /clear";
    const legacy = makeLegacyRecords();
    let replacements = 0;
    let handoffs = 0;
    const story = Story.make({
      name: "rewound",
      wrapProjectionStore: legacy.wrapProjectionStore,
      providers: {
        codex: {
          driver: empty ? "acp" : "claudeAgent",
          ...(empty ? { capabilities: AcpProviderCapabilities } : {}),
          scriptResumeThread: lost,
          adapt: adaptSession((session) => ({
            ...session,
            ensureThread: (input) => {
              if (input.forceNewNativeThread === true) replacements += 1;
              return session.ensureThread(input);
            },
            rollbackThread: (input) =>
              session.rollbackThread(input).pipe(
                Effect.map((snapshot) => {
                  const { providerThread } = snapshot;
                  if (lost || providerThread.nativeThreadRef === null) return snapshot;
                  return {
                    ...snapshot,
                    providerThread: {
                      ...providerThread,
                      ...(after.startsWith("an empty provider thread")
                        ? {
                            id: ProviderThreadId.make(`${providerThread.id}:rewound`),
                            firstRunOrdinal: null,
                            lastRunOrdinal: null,
                          }
                        : {}),
                      nativeThreadRef: {
                        ...providerThread.nativeThreadRef,
                        nativeId: `${providerThread.nativeThreadRef.nativeId}:rewound`,
                      },
                    },
                  };
                }),
              ),
          })),
        },
      },
    });
    const { codex } = story.providers;
    const earlier = (threadId: ThreadId) => [
      Story.when(Thread.create(threadId)),
      Story.when(Thread.send(threadId, "HOME_OSLO")),
      ...answers(threadId, codex, "HOME_OSLO"),
    ];
    const first = Thread.send(
      t,
      "COLOUR_TEAL",
      history === "cleared" ? { freshContext: true } : {},
    );
    const native = history === "fork" && !empty;
    const rollback = Thread.rollback(t, history === "fork" ? 0 : history === "cleared" ? 2 : 1, {
      restoreFiles: false,
    });
    const kept =
      clears || after === "a copy of the kept turns"
        ? "QUESTION"
        : history === "fork"
          ? /^(?![\s\S]*(COLOUR_TEAL|ANIMAL_OTTER))[\s\S]*HOME_OSLO[\s\S]*QUESTION$/
          : /^(?![\s\S]*(HOME_OSLO|ANIMAL_OTTER))[\s\S]*COLOUR_TEAL[\s\S]*QUESTION$/;
    return story(
      ...(history === "fork"
        ? [...earlier(source), Story.when(Thread.fork(source, t))]
        : history === "cleared"
          ? earlier(t)
          : [Story.when(Thread.create(t))]),
      Story.when(first),
      ...(native
        ? [Story.call(codex.forkThread, { threadId: t }), Story.succeed(codex.forkThread)]
        : []),
      ...answers(t, codex, /COLOUR_TEAL$/),
      Story.when(Thread.send(t, "ANIMAL_OTTER")),
      ...answers(t, codex, "ANIMAL_OTTER"),
      Story.when(
        after === "an empty one, from unnamed attempts"
          ? legacy.before(rollback, unnamedAttempts)
          : rollback,
      ),
      Story.call(codex.rollbackThread, { threadId: t }),
      Story.succeed(codex.rollbackThread),
      Story.runs(t, [
        ...(history === "cleared" ? (["completed"] as const) : []),
        history === "fork" ? "rolled_back" : "completed",
        "rolled_back",
      ]),
      ...(lost ? [Story.emit(Provider.streamEnded(t))] : []),
      Story.when(Thread.send(t, "QUESTION", clears ? { freshContext: true } : {})),
      ...(lost ? losesSession(t, codex) : []),
      ...answers(t, codex, kept),
      // The rewind already opened an empty session, so the prompt fills that one.
      Story.projection(t, ({ contextHandoffs }) => {
        assert.equal(replacements, lost ? 1 : 0);
        handoffs = contextHandoffs.length;
      }),
      // The session now holds the kept turns, so nothing is replayed again.
      Story.when(Thread.send(t, "FOLLOW_UP")),
      ...answers(t, codex, "FOLLOW_UP"),
      Story.projection(t, ({ contextHandoffs, runs }) => {
        assert.equal(runs.at(-1)?.status, "completed");
        assert.equal(replacements, lost ? 1 : 0);
        assert.lengthOf(contextHandoffs, handoffs);
      }),
    );
  });
});

describe("Spec: what a switch carries from an unfinished turn", () => {
  /** Ends the latest turn as `status`, with its provider thread broken if asked. */
  const ends = (t: ThreadId, status: "failed" | "interrupted" | "cancelled", broken = false) => [
    ...(broken
      ? [
          Story.emit(
            altered(
              Provider.contextUsage(t, { usedTokens: 1, maxTokens: 100_000 }),
              (event) =>
                event.type === "provider_thread.updated"
                  ? { ...event, providerThread: { ...event.providerThread, status: "error" } }
                  : event,
              (event) =>
                event.type === "provider-thread.updated" && event.payload.status === "error",
            ),
          ),
        ]
      : []),
    Story.emit(
      status === "failed"
        ? altered(Provider.turnFailed(t, { message: "Provider failed" }), (event) =>
            broken && event.type === "turn.terminal"
              ? { ...event, threadDisposition: "broken" }
              : event,
          )
        : status === "interrupted"
          ? Provider.turnInterrupted(t)
          : altered(
              Provider.turnInterrupted(t),
              (event) =>
                event.type === "turn.terminal"
                  ? { ...event, status: "cancelled", failure: null }
                  : event,
              (event) => event.type === "run.updated" && event.payload.status === "cancelled",
            ),
    ),
  ];

  it.effect.each([
    { status: "failed", queued: false, returning: false, native: false, broken: false },
    { status: "failed", queued: false, returning: false, native: false, broken: true },
    { status: "failed", queued: true, returning: true, native: true, broken: false },
    { status: "interrupted", queued: false, returning: true, native: false, broken: false },
    { status: "interrupted", queued: true, returning: false, native: true, broken: false },
    { status: "cancelled", queued: false, returning: false, native: false, broken: false },
    { status: "cancelled", queued: true, returning: true, native: false, broken: false },
  ] as const)(
    "a $status turn's request and partial work (queued=$queued, returning=$returning, native=$native, broken=$broken)",
    ({ status, queued, returning, native, broken }) => {
      const t = Thread.ref("unfinished-turn");
      const injected: Array<ProviderAdapter.ProviderAdapterHistoricalContext> = [];
      const story = Story.make({
        name: "unfinished-turn",
        defaultModel: returning ? claudeModel : codexModel,
        providers: {
          codex: { driver: "codex", scriptResumeThread: broken },
          claude: {
            driver: "claudeAgent",
            adapt: adaptSession((session) => ({
              ...session,
              ...(native
                ? {
                    injectHistory: (history) =>
                      Effect.sync(() => {
                        injected.push(history);
                        return true;
                      }),
                  }
                : {}),
            })),
          },
        },
      });
      const { codex, claude } = story.providers;
      const target = Thread.send(t, "CONTINUE", { modelSelection: claudeModel });
      const delivered = new RegExp(
        `^(?![\\s\\S]*EARLIER_REQUEST)(?=[\\s\\S]*run-status=${status})[\\s\\S]*UNFINISHED_REQUEST[\\s\\S]*PARTIAL_WORK[\\s\\S]*User message:\\nCONTINUE$`,
      );
      return story(
        Story.when(Thread.create(t)),
        ...(returning
          ? [
              Story.when(Thread.send(t, "EARLIER_REQUEST")),
              ...answers(t, claude, "EARLIER_REQUEST"),
            ]
          : []),
        Story.when(Thread.send(t, "UNFINISHED_REQUEST", { modelSelection: codexModel })),
        ...(returning ? unloads(t, claude) : []),
        Story.turnStarts(t, /UNFINISHED_REQUEST$/, { provider: codex }),
        ...(queued
          ? [
              Story.when(Thread.queue(t, "CONTINUE", { modelSelection: claudeModel })),
              Story.projection(t, ({ runs }) => assert.equal(runs.at(-1)?.status, "queued")),
            ]
          : []),
        Story.emit(Provider.assistantMessage(t, "PARTIAL_WORK")),
        ...ends(t, status, broken),
        // Scient holds the queue after a failure or a stop until the user resumes it.
        ...(!queued
          ? [Story.when(target)]
          : status === "cancelled"
            ? []
            : [
                Story.projection(t, ({ runs }) => {
                  assert.equal(runs.at(-1)?.status, "queued");
                  assert.isTrue(runs.at(-1)?.queueHeld);
                }),
                Story.when(Thread.resumeQueue(t)),
              ]),
        ...unloads(t, codex),
        ...answers(t, claude, native ? "CONTINUE" : delivered),
        Story.projection(t, ({ contextHandoffs, runs }) => {
          const run = runs.at(-1)!;
          const handoff = contextHandoffs.find(({ id }) => id === run.contextHandoffId);
          const source = returning ? 2 : 1;
          assert.equal(
            handoff?.strategy,
            returning ? "delta_since_target_last_seen" : "full_thread_summary",
          );
          assert.deepEqual(handoff?.coveredRunOrdinals, { from: source, to: source });
          assert.equal(handoff?.delivery?.status, native ? "injected" : "inline");
          if (!native) return;
          const [history] = injected;
          assert.deepEqual(
            history?.messages
              .slice(0, 2)
              .map(({ role, runStatus, text }) => [role, runStatus, text]),
            [
              ["user", status, "UNFINISHED_REQUEST"],
              ["assistant", status, "PARTIAL_WORK"],
            ],
          );
          assert.notMatch(JSON.stringify(injected), /EARLIER_REQUEST|CONTINUE/);
        }),
        // A reusable session still has its own turn; a broken one starts over.
        Story.when(Thread.send(t, "BACK", { modelSelection: codexModel })),
        ...unloads(t, claude),
        ...(broken ? losesSession(t, codex) : []),
        ...answers(
          t,
          codex,
          broken
            ? /UNFINISHED_REQUEST[\s\S]*PARTIAL_WORK[\s\S]*BACK$/
            : /^(?![\s\S]*(UNFINISHED_REQUEST|PARTIAL_WORK))[\s\S]*BACK$/,
        ),
        Story.runs(t, [
          ...(returning ? (["completed"] as const) : []),
          status,
          "completed",
          "completed",
        ]),
        Story.projection(t, ({ providerThreads }) => {
          const back = providerThreads.find(
            (thread) => thread.providerInstanceId === codexModel.instanceId,
          );
          assert.equal(/:fresh-\d+$/.test(nativeIdOf(back) ?? ""), broken);
        }),
      );
    },
  );

  it.effect.each([
    { ended: "failed and dropped its prompt", next: "a retry" },
    { ended: "failed and dropped its prompt", next: "another switch and back" },
    { ended: "was cancelled and dropped its prompt", next: "a retry" },
    { ended: "was cut off before the provider kept it", next: "a retry" },
    { ended: "failed and kept its prompt", next: "a retry" },
  ] as const)("the handoff of a returning turn that $ended, after $next", ({ ended, next }) => {
    const t = Thread.ref("returning-turn");
    const cut = ended === "was cut off before the provider kept it";
    const kept = ended === "failed and kept its prompt";
    const dropped = !cut && !kept;
    const story = Story.make({
      name: "returning-turn",
      defaultModel: codexModel,
      providers: {
        codex: { driver: "codex", scriptNativeTurnKept: cut },
        claude: { driver: "claudeAgent" },
      },
    });
    const { codex, claude } = story.providers;
    /** The runs whose prompt the provider did not keep. */
    const droppedRuns = ({ providerTurns, runs }: OrchestrationV2ThreadProjection) =>
      runs.flatMap(({ activeAttemptId, ordinal }) =>
        providerTurns.some(
          (turn) => turn.runAttemptId === activeAttemptId && turn.promptDropped === true,
        )
          ? [ordinal]
          : [],
      );
    return story(
      Story.runningTurn(t, "MORNING_TASK"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "AFTERNOON_TASK", { modelSelection: claudeModel })),
      ...unloads(t, codex),
      ...answers(t, claude, /AFTERNOON_TASK$/, { reply: "AFTERNOON_WORK" }),
      Story.when(Thread.send(t, "UNANSWERED", { modelSelection: codexModel })),
      ...unloads(t, claude),
      Story.turnStarts(t, /AFTERNOON_WORK[\s\S]*UNANSWERED$/, { provider: codex }),
      ...(ended.startsWith("failed")
        ? [
            Story.emit(
              Provider.turnFailed(t, {
                message: "Provider failed",
                ...(dropped ? { promptDropped: true } : {}),
              }),
            ),
          ]
        : [
            Story.emit(
              altered(
                Provider.turnInterrupted(t, dropped ? { promptDropped: true } : {}),
                (event) =>
                  event.type === "turn.terminal"
                    ? { ...event, status: "cancelled", failure: null }
                    : event,
                (event) => event.type === "run.updated" && event.payload.status === "cancelled",
              ),
            ),
          ]),
      Story.projection(t, (p) => {
        const handoff = handoffTo(p, 3);
        assert.equal(p.runs[2]?.status, ended.startsWith("failed") ? "failed" : "cancelled");
        assert.deepEqual(handoff?.coveredRunOrdinals, { from: 2, to: 2 });
        if (dropped) assert.isUndefined(handoff?.delivery);
        else assert.equal(handoff?.delivery?.status, "inline");
        assert.deepEqual(droppedRuns(p), dropped ? [3] : []);
      }),
      ...(next === "a retry"
        ? [
            Story.when(Thread.send(t, "RETRY")),
            ...(cut
              ? [
                  Story.call(codex.nativeTurnKept, { threadId: t }),
                  Story.succeed(codex.nativeTurnKept, false),
                ]
              : []),
            ...answers(
              t,
              codex,
              kept ? "RETRY" : /AFTERNOON_WORK[\s\S]*UNANSWERED[\s\S]*User message:\nRETRY$/,
            ),
            Story.projection(t, (p) => {
              assert.equal(handoffTo(p, 3)?.delivery?.status, "inline");
              assert.deepEqual(droppedRuns(p), kept ? [] : [3]);
              assert.equal(p.runs[3]?.status, "completed");
            }),
          ]
        : [
            Story.when(Thread.send(t, "EVENING_TASK", { modelSelection: claudeModel })),
            ...unloads(t, codex),
            ...answers(t, claude, /UNANSWERED[\s\S]*EVENING_TASK$/, { reply: "EVENING_WORK" }),
            Story.when(Thread.send(t, "BACK", { modelSelection: codexModel })),
            ...unloads(t, claude),
            ...answers(t, codex, /AFTERNOON_WORK[\s\S]*EVENING_WORK[\s\S]*BACK$/),
            Story.projection(t, (p) => {
              assert.deepEqual(handoffTo(p)?.coveredRunOrdinals, { from: 2, to: 4 });
            }),
          ]),
    );
  });
});
