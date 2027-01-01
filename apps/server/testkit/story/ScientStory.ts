/** What Scient stories share on top of T3's story kit. */
import * as NodeAssert from "node:assert/strict";
import { ProviderSessionId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "../../src/orchestration-v2/ProjectionStore.ts";
import type { CallView, ProviderOps } from "./ProviderOps.ts";
import type { ProviderEventBuilder } from "./ProviderEvents.ts";
import { Provider, Story, type StoryProviderConfig } from "./Story.ts";
import { type CommandBuilder, type CommandContext, projectionOf } from "./ThreadCommands.ts";

type Adapter = ProviderAdapter.ProviderAdapter["Service"];
export type StorySession = Effect.Success<ReturnType<Adapter["openSession"]>>;
type Store = ProjectionStore.ProjectionStoreV2["Service"];
type Command = Effect.Success<ReturnType<CommandBuilder["build"]>>;

/** Changes what a stub provider's live session does or reports. */
export const adaptSession =
  (adapt: (session: StorySession) => StorySession): NonNullable<StoryProviderConfig["adapt"]> =>
  (adapter) => ({
    ...adapter,
    openSession: (input) => adapter.openSession(input).pipe(Effect.map(adapt)),
  });

/** Records each session the provider closes, on top of what `adapt` changes. */
export const closesSessions =
  (
    closed: Array<string>,
    adapt: NonNullable<StoryProviderConfig["adapt"]> = (adapter) => adapter,
  ): NonNullable<StoryProviderConfig["adapt"]> =>
  (stub) => {
    const adapter = adapt(stub);
    return {
      ...adapter,
      openSession: (input) =>
        adapter.openSession(input).pipe(
          Effect.tap(() =>
            Effect.addFinalizer(() =>
              Effect.sync(() => {
                closed.push(input.providerSessionId);
              }),
            ),
          ),
        ),
    };
  };

export type StoryTurn = Parameters<StorySession["startTurn"]>[0];

/** Records every turn a provider receives, also one it then refuses. */
export const recordsTurns = (turns: Array<StoryTurn>, session: StorySession): StorySession => ({
  ...session,
  startTurn: (turn) => {
    turns.push(turn);
    return session.startTurn(turn);
  },
});

/** The native session a turn went to. */
export const sentTo = (turn: StoryTurn | undefined) =>
  turn?.providerThread.nativeThreadRef?.nativeId;

/** Marks the prompt offered before the scripted call, so a story can fail only the delivery write. */
export const offersBeforeAcceptance = (session: StorySession): StorySession => ({
  ...session,
  startTurn: (turn) =>
    (turn.onPromptOffer ?? Effect.void).pipe(
      Effect.andThen(session.startTurn({ ...turn, onPromptOffer: Effect.void })),
    ),
});

/** The provider runs a whole turn for a prompt. */
export const answers = (
  threadId: ThreadId,
  provider: ProviderOps,
  text: string | RegExp,
  options: { readonly reply?: string; readonly attachments?: ReadonlyArray<string> } = {},
) => [
  Story.call(provider.startTurn, {
    threadId,
    text,
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
  }),
  Story.succeed(provider.startTurn),
  Story.emit(Provider.turnRunning(threadId)),
  ...(options.reply === undefined
    ? []
    : [Story.emit(Provider.assistantMessage(threadId, options.reply))]),
  Story.emit(Provider.turnCompleted(threadId)),
];

export const unloads = (threadId: ThreadId, provider: ProviderOps) => [
  Story.call(provider.unloadThread, { threadId }),
  Story.succeed(provider.unloadThread),
];

/** The provider no longer has the session it is asked to resume. */
export const losesSession = (threadId: ThreadId, provider: ProviderOps) => [
  Story.call(provider.resumeThread, { threadId }),
  Story.fail(
    provider.resumeThread,
    ({ driver, providerThreadId }: CallView<"resumeThread">) =>
      new ProviderAdapter.ProviderAdapterResumeThreadError({
        driver,
        providerThreadId,
        providerSessionId: ProviderSessionId.make("lost"),
      }),
  ),
];

/** Changes the provider events a builder reports, and optionally what shows they were ingested. */
export const altered = (
  event: ProviderEventBuilder,
  change: (event: ProviderAdapter.ProviderAdapterEvent) => ProviderAdapter.ProviderAdapterEvent,
  ingested?: (event: OrchestrationV2DomainEvent) => boolean,
): ProviderEventBuilder => ({
  ...event,
  build: (turn, ctx) =>
    event.build(turn, ctx).pipe(
      Effect.map((built) => ({
        ...built,
        events: built.events.map(change),
        ...(ingested === undefined ? {} : { ingested }),
      })),
    ),
});

/** Changes a built command before it is sent; `peer` is the source thread of a fork or merge-back. */
export const altersCommand = (
  command: CommandBuilder,
  change: (
    built: Command,
    projectionOfThread: (threadId: ThreadId) => ReturnType<typeof projectionOf>,
    peer: ThreadId | undefined,
  ) => ReturnType<CommandBuilder["build"]>,
): CommandBuilder =>
  command.peerId === undefined
    ? {
        ...command,
        build: (ctx, threadId) =>
          Effect.flatMap(command.build(ctx, threadId), (built) =>
            change(built, (id) => projectionOf(ctx.orchestrator, id), undefined),
          ),
      }
    : {
        ...command,
        build: (ctx: CommandContext, threadId: ThreadId, peer: ThreadId) =>
          Effect.flatMap(command.build(ctx, threadId, peer), (built) =>
            change(built, (id) => projectionOf(ctx.orchestrator, id), peer),
          ),
      };

/** Reads the events a command itself stored, so a later commit cannot stand in for one of them. */
export const readsCommit = (
  command: CommandBuilder,
  read: (events: ReadonlyArray<OrchestrationV2DomainEvent>) => void,
): CommandBuilder => ({
  ...command,
  bindAlias: (stored) => {
    read(stored.map(({ event }) => event));
    return command.bindAlias?.(stored);
  },
});

/** The waiting messages in delivery order, with whether each one is held. */
export const waitingMessages = (
  threadId: ThreadId,
  expected: ReadonlyArray<readonly [text: string, held: boolean]>,
) =>
  Story.projection(threadId, ({ runs, messages }) => {
    NodeAssert.deepStrictEqual(
      runs
        .filter((run) => run.status === "queued")
        .toSorted((left, right) => (left.queuePosition ?? 0) - (right.queuePosition ?? 0))
        .map((run) => [
          messages.find((message) => message.id === run.userMessageId)?.text,
          run.queueHeld === true,
        ]),
      expected,
    );
  });

/** The agent reports its goal, from its turn or from its session after the turn ended. */
export const reportsGoal = (
  threadId: ThreadId,
  status: NonNullable<OrchestrationV2ProviderThread["goal"]>["status"],
  options: { readonly sessionScoped?: true } = {},
): ProviderEventBuilder => ({
  _tag: "ProviderEventBuilder",
  label: `goal ${status}`,
  threadId,
  build: Effect.fn("Story.reportsGoal")(function* (turn, ctx) {
    const { providerThreads } = yield* projectionOf(ctx.orchestrator, turn.threadId);
    const owner = providerThreads.find((candidate) => candidate.id === turn.providerThreadId)!;
    return {
      events: [
        {
          type: "provider_thread.updated",
          driver: turn.driver,
          ...options,
          providerThread: { ...owner, goal: { objective: "all tests pass", status } },
        },
      ],
      ingested: (event) =>
        event.type === "provider-thread.updated" && event.payload.goal?.status === status,
    };
  }),
});

/** Lets a story store records an older version left, which no current command writes. */
export const makeLegacyRecords = () => {
  let store: Store | undefined;
  return {
    wrapProjectionStore: (wrapped: Store): Store => (store = wrapped),
    /** Stores `records` right before `command` is sent, reading the thread it is sent to. */
    before: (
      command: CommandBuilder,
      records: (
        projection: OrchestrationV2ThreadProjection,
      ) => ReadonlyArray<OrchestrationV2DomainEvent>,
    ): CommandBuilder =>
      altersCommand(command, (built, projectionOfThread) =>
        projectionOfThread(command.threadId).pipe(
          Effect.flatMap((projection) =>
            Effect.forEach(
              records(projection),
              (event) => Effect.suspend(() => store!.apply(event)).pipe(Effect.orDie),
              { discard: true },
            ),
          ),
          Effect.as(built),
        ),
      ),
  };
};
