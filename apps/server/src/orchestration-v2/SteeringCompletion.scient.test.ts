import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  COMPOSER_CONTEXT_TERMINAL_TEXT_MAX_CHARS,
  ComposerContextId,
} from "@t3tools/contracts/composerContext";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { persistChatAttachments } from "../AttachmentPersistence.ts";
import type * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import {
  makeScriptedProviderAdapter,
  type ScriptedStartedTurn,
} from "../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };

it.effect.each(["user", "notification"] as const)(
  "a %s steer over the input limit: only a user's is refused at once, on the steer",
  (sender) =>
    Effect.scoped(
      Effect.gen(function* () {
        const name = `steer-input-limit-${sender}`;
        const cwd = yield* checkpointWorkspace(name);
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
        const started: ProviderAdapter.ProviderAdapterTurnInput[] = [];
        const steered: string[] = [];
        const capabilities = {
          ...CodexProviderCapabilities,
          turns: { ...CodexProviderCapabilities.turns, supportsActiveSteering: true },
        };
        const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
          instanceId,
          driver,
          getCapabilities: () => Effect.succeed(capabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          openSession: (input) =>
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              const startTurn = (turn: ProviderAdapter.ProviderAdapterTurnInput) =>
                Effect.gen(function* () {
                  started.push(turn);
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: {
                      id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                      providerThreadId: turn.providerThread.id,
                      nodeId: turn.rootNodeId,
                      runAttemptId: turn.attemptId,
                      nativeTurnRef: {
                        driver,
                        nativeId: `native:${turn.attemptId}`,
                        strength: "strong",
                      },
                      ordinal: turn.providerTurnOrdinal,
                      status: "running",
                      startedAt: now,
                      completedAt: null,
                    },
                  });
                });
              return {
                instanceId,
                driver,
                providerSessionId: input.providerSessionId,
                providerSession: {
                  id: input.providerSessionId,
                  driver,
                  providerInstanceId: instanceId,
                  status: "ready",
                  cwd,
                  model: modelSelection.model,
                  capabilities,
                  createdAt: now,
                  updatedAt: now,
                  lastError: null,
                },
                events: Stream.fromQueue(events),
                ensureThread: ({ threadId }) =>
                  Effect.succeed({
                    id: ProviderThreadId.make(`provider-thread:${threadId}`),
                    driver,
                    providerInstanceId: instanceId,
                    providerSessionId: input.providerSessionId,
                    appThreadId: threadId,
                    ownerNodeId: null,
                    nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
                    nativeConversationHeadRef: null,
                    status: "idle",
                    firstRunOrdinal: null,
                    lastRunOrdinal: null,
                    handoffIds: [],
                    forkedFrom: null,
                    createdAt: now,
                    updatedAt: now,
                  }),
                resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
                startTurn,
                compactThread: startTurn,
                steerTurn: (turn) => Effect.sync(() => void steered.push(turn.message.text)),
                interruptTurn: () => Effect.die("unused"),
                respondToRuntimeRequest: () => Effect.void,
                readThreadSnapshot: () => Effect.die("unused"),
                rollbackThread: () => Effect.die("unused"),
                forkThread: () => Effect.die("unused"),
              };
            }),
        };
        const layer = ProviderReplayHarness.layerWithRegistry(
          { name },
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          { runEffectWorker: false },
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
          const threadId = ThreadId.make(`thread:${name}`);
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create"),
            threadId,
            projectId: ProjectId.make(`project:${name}`),
            title: "Steer over the input limit",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const running = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("first"),
            threadId,
            messageId: MessageId.make("message:first"),
            text: "first",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(running);
          yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(
            threadId,
            Effect.void,
          );

          // Terminal excerpts are projected into the provider input, past the limit.
          const text =
            "Read [one](t3-context://v1/terminal/one) and [two](t3-context://v1/terminal/two)";
          const context = {
            version: 1 as const,
            records: (["one", "two"] as const).map((id) => ({
              version: 1 as const,
              kind: "terminal" as const,
              contextId: ComposerContextId.make(id),
              label: id,
              terminalId: "terminal",
              terminalLabel: "Terminal",
              lineStart: 1,
              lineEnd: 1,
              text: "y".repeat(COMPOSER_CONTEXT_TERMINAL_TEXT_MAX_CHARS),
            })),
          };
          assert.isAbove(
            projectComposerContextForProvider({ text, records: context.records }).length,
            PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
          );
          const messageId = MessageId.make("message:large-context");
          const commandId = CommandId.make("large-context-steer");
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId,
            threadId,
            messageId,
            text,
            context,
            attachments: [],
            ...(sender === "user"
              ? {
                  dispatchMode: { type: "start_immediately" as const },
                  deliveryIntent: "auto" as const,
                  createdBy: "user" as const,
                  creationSource: "web" as const,
                }
              : {
                  notification: {
                    source: {
                      kind: "delegated_task" as const,
                      taskIds: [NodeId.make("task:question")],
                      childThreadId: ThreadId.make("thread:question-child"),
                    },
                    outcome: "updated" as const,
                    summary: "Delegated task has a question",
                  },
                  dispatchMode: { type: "queue_after_active" as const },
                  createdBy: "agent" as const,
                  creationSource: "server" as const,
                }),
          });
          yield* worker.drain();

          const [steer] = yield* outbox.listByCommandId(commandId);
          assert.equal(steer?.request.type, "provider-turn.steer");
          assert.deepEqual(steered, []);
          assert.lengthOf(started, 1);
          if (sender === "notification") {
            // Server notifications keep the retry path; nothing is recorded on their behalf.
            assert.equal(steer?.status, "pending");
            assert.equal(steer?.attemptCount, 1);
            assert.include(steer?.lastError ?? "", "ProviderCurrentInputError");
            assert.isFalse(
              (yield* orchestrator.getThreadProjection(threadId)).turnItems.some(
                (item) => item.type === "error",
              ),
            );
            assert.isTrue(
              Option.isNone(
                yield* receipts.getByCommandId(
                  CommandId.make(`command:steer-input-refused:${steer!.id}`),
                ),
              ),
            );
            return;
          }
          assert.equal(steer?.status, "succeeded");
          assert.equal(steer?.attemptCount, 1);

          const projection = yield* orchestrator.getThreadProjection(threadId);
          const run = projection.runs.find((candidate) => candidate.id === started[0]!.runId);
          assert.equal(run?.status, "running");
          assert.lengthOf(projection.runs, 1);
          assert.equal(
            projection.messages.find((candidate) => candidate.id === messageId)?.runId,
            run?.id,
          );
          const steerItemId = IdAllocator.derive.userTurnItem({ messageId });
          const errors = projection.turnItems.filter((item) => item.type === "error");
          assert.lengthOf(errors, 1);
          const [refusal] = errors;
          assert.ok(refusal?.type === "error");
          assert.equal(refusal.parentItemId, steerItemId);
          assert.equal(refusal.runId, run?.id);
          assert.isNull(refusal.nodeId);
          assert.isTrue(projection.visibleTurnItems.some((row) => row.item.id === refusal.id));
          assert.include(refusal.failure.message, "complete current request");
          assert.isTrue(
            Option.isNone(
              yield* receipts.getByCommandId(
                CommandId.make(`command:steer-follow-up:${steer!.id}`),
              ),
            ),
          );

          // A second refusal for the same steer adds nothing.
          yield* orchestrator.dispatch({
            type: "steer-input.refuse",
            commandId: CommandId.make("refuse-again"),
            threadId,
            messageId,
            message: refusal.failure.message,
          });
          assert.lengthOf(
            (yield* orchestrator.getThreadProjection(threadId)).turnItems.filter(
              (item) => item.type === "error",
            ),
            1,
          );
        }).pipe(Effect.provide(layer));
      }),
    ),
);

/** A thread whose first turn runs on a provider that takes steers, or declines them. */
const withRunningTurn = <E>(
  answer: "takes" | "declines",
  body: (
    thread: Effect.Success<ReturnType<typeof startTurn>>,
  ) => Effect.Effect<
    void,
    E,
    | Orchestrator.OrchestratorV2
    | EffectWorker.OrchestrationEffectWorkerV2
    | EventSink.EventSinkV2
    | ThreadManagementService.ThreadManagementService
    | NodeServices.NodeServices
    | ServerConfig.ServerConfig
    | Scope.Scope
  >,
) =>
  Effect.gen(function* () {
    const turns: ScriptedStartedTurn[] = [];
    const steered: string[] = [];
    const scripted = makeScriptedProviderAdapter({
      instanceId,
      driver,
      model: modelSelection.model,
      cwd: yield* checkpointWorkspace("steered-send"),
      capabilities: CodexProviderCapabilities,
      turns,
    });
    const layerHarness = ProviderReplayHarness.layerWithRegistry(
      { name: "steered-send" },
      ProviderAdapterRegistry.layerSingle({
        ...scripted,
        openSession: (input) =>
          Effect.map(scripted.openSession(input), (session) => ({
            ...session,
            steerTurn: (steer) =>
              answer === "takes"
                ? Effect.sync(() => void steered.push(steer.message.text))
                : Effect.fail(
                    new ProviderAdapter.ProviderAdapterSteerDeclinedError({
                      driver,
                      providerThreadId: steer.providerThread.id,
                      providerTurnId: steer.providerTurnId,
                    }),
                  ),
          })),
      }),
      { runEffectWorker: false },
    );
    const layer = ThreadManagementService.layer.pipe(
      Layer.provideMerge(layerHarness),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
      Layer.provideMerge(NodeServices.layer),
    );
    yield* startTurn(turns, steered).pipe(Effect.flatMap(body), Effect.provide(layer));
  });

const startTurn = Effect.fn("startTurn")(function* (
  turns: ReadonlyArray<ScriptedStartedTurn>,
  steered: ReadonlyArray<string>,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const threadId = ThreadId.make("thread:steered-send");
  const projectId = ProjectId.make("project:steered-send");
  const awaitEvent = (matches: (event: OrchestrationV2DomainEvent) => boolean) =>
    orchestrator.streamDomainEvents.pipe(
      Stream.filter(matches),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped({ startImmediately: true }),
    );
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId,
    title: "Steered send",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const running = yield* awaitEvent(
    (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
  );
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("first"),
    threadId,
    messageId: MessageId.make("message:first"),
    text: "first",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  yield* worker.drain();
  yield* Fiber.join(running);
  const { turn, events } = turns[0]!;
  const finishTurn = Effect.gen(function* () {
    const completed = yield* awaitEvent(
      (event) =>
        event.type === "run.updated" &&
        event.payload.id === turn.runId &&
        event.payload.status === "completed",
    );
    yield* Queue.offer(events, {
      type: "turn.terminal",
      driver,
      providerThreadId: turn.providerThread.id,
      providerTurnId: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
      runOrdinal: turn.runOrdinal,
      status: "completed",
      failure: null,
      threadDisposition: "reusable",
    });
    yield* Fiber.join(completed);
    yield* worker.drain();
  });
  return {
    orchestrator,
    worker,
    threadId,
    projectId,
    runId: turn.runId,
    turns,
    steered,
    events,
    awaitEvent,
    finishTurn,
  };
});

const instruction = {
  messageId: MessageId.make("message:instruction"),
  text: "Please report the test result",
  attachments: [],
  createdBy: "agent",
  creationSource: "mcp",
} as const;

it.effect("a declined steer starts the next turn with its stored image", () =>
  withRunningTurn(
    "declines",
    Effect.fn("declinedImage")(function* (thread) {
      const messageId = MessageId.make("message:image");
      const attachments = yield* persistChatAttachments({
        threadId: thread.threadId,
        messageId,
        attachments: [
          {
            type: "image",
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 10,
            dataUrl: "data:image/png;base64,AAECAwQFBgcICQ==",
          },
        ],
      });
      yield* thread.orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("steer-image"),
        threadId: thread.threadId,
        messageId,
        text: "fix the popover",
        attachments,
        dispatchMode: { type: "steer_active", targetRunId: thread.runId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* thread.worker.drain();
      yield* thread.finishTurn;
      yield* thread.orchestrator.resumeQueuedRuns;
      yield* thread.worker.drain();
      assert.lengthOf(thread.turns, 2);
      const { message } = thread.turns[1]!.turn;
      assert.equal(message.messageId, messageId);
      assert.deepEqual(message.attachments, attachments);
    }),
  ),
);

it.effect("sending a steer again after it was read reports the same delivery", () =>
  withRunningTurn(
    "takes",
    Effect.fn("replayedSteer")(function* (thread) {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const input = {
        ...instruction,
        projectId: thread.projectId,
        threadId: thread.threadId,
        commandId: CommandId.make("steer"),
        mode: "steer",
      } as const;
      const accepted = yield* threads.sendToThread(input);
      assert.deepInclude(accepted, { delivery: "steered", read: false });
      yield* thread.worker.drain();
      const read = yield* thread.awaitEvent(
        (event) =>
          event.type === "turn-item.updated" &&
          event.payload.type === "user_message" &&
          event.payload.messageId === input.messageId &&
          event.payload.status === "completed",
      );
      yield* TestClock.adjust("1 second");
      for (const status of ["pending", "completed"] as const) {
        yield* Queue.offer(thread.events, {
          type: "steer.updated",
          driver,
          threadId: thread.threadId,
          runId: thread.runId,
          messageId: input.messageId,
          status,
        });
      }
      yield* Fiber.join(read);
      yield* thread.finishTurn;

      const replayed = yield* threads.sendToThread(input);
      assert.deepInclude(replayed, { delivery: "steered", read: true });
      assert.isTrue(replayed.dispatch.replayed);
      assert.equal(replayed.message.id, accepted.message.id);
      assert.equal(replayed.run.id, accepted.run.id);
      assert.equal(replayed.run.status, "completed");

      // With nothing left to steer, a new one starts a turn of its own.
      const fresh = yield* threads.sendToThread({
        ...input,
        commandId: CommandId.make("fresh"),
        messageId: MessageId.make("message:fresh"),
      });
      assert.equal(fresh.delivery, "started");
      assert.notEqual(fresh.run.id, accepted.run.id);
      yield* thread.worker.drain();
      assert.deepEqual(thread.steered, [
        `[Scient: this message came through Scient's tools, not from the user typing in this chat.]\n\n${input.text}`,
      ]);
      assert.lengthOf(thread.turns, 2);
    }),
  ),
);

// Agents act on what the send reports, so it must say where the message went.
it.effect("an agent's send reports steering past its own queued message", () =>
  withRunningTurn(
    "takes",
    Effect.fn("agentSendReports")(function* (thread) {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const send = (text: string, mode: "auto" | "queue") =>
        threads.sendToThread({
          ...instruction,
          projectId: thread.projectId,
          threadId: thread.threadId,
          commandId: CommandId.make(text),
          messageId: MessageId.make(text),
          text,
          mode,
          senderThreadId: ThreadId.make("thread:sender"),
        });
      const later = yield* send("later", "queue");
      const now = yield* send("now", "auto");
      yield* thread.worker.drain();
      const { runs } = yield* thread.orchestrator.getThreadProjection(thread.threadId);
      assert.deepEqual(
        {
          later: later.delivery,
          now: now.delivery,
          target: now.run.id,
          received: thread.steered.map((text) => text.split("\n").at(-1)),
          queued: runs.filter((run) => run.status === "queued").map((run) => run.id),
        },
        {
          later: "queued",
          now: "steered",
          target: thread.runId,
          received: ["now"],
          queued: [later.run.id],
        },
      );
      assert.lengthOf(thread.turns, 1);
    }),
  ),
);

it.effect("an agent's send to a run that is still stopping waits instead of steering it", () =>
  withRunningTurn(
    "takes",
    Effect.fn("sendWhileStopping")(function* (thread) {
      const { orchestrator, projectId, threadId } = thread;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const send = (text: string, mode: "auto" | "queue") =>
        threads.sendToThread({
          ...instruction,
          projectId,
          threadId,
          commandId: CommandId.make(text),
          messageId: MessageId.make(text),
          text,
          mode,
        });
      yield* send("queued before Stop", "queue");
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop"),
        threadId,
      });
      assert.equal((yield* send("sent after Stop", "auto")).delivery, "queued");
      const { runs } = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        runs.map((run) => [run.status, run.queueHeld === true]),
        [
          ["running", false],
          ["queued", true],
          ["queued", true],
        ],
      );
    }),
  ),
);

it.effect("messages sent now join one turn, and one queued again can be sent now again", () =>
  withRunningTurn(
    "takes",
    Effect.fn("promotedAgain")(function* (thread) {
      const { orchestrator, threadId, worker } = thread;
      const queue = (text: string, commandId: string) =>
        orchestrator.dispatch({
          ...instruction,
          type: "message.dispatch",
          commandId: CommandId.make(commandId),
          threadId,
          messageId: MessageId.make(`message:${text}`),
          text,
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
      const waiting = Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) =>
        runs.filter((run) => run.status === "queued"),
      );
      const promote = Effect.fn("promote")(function* (text: string, commandId: string) {
        const queued = (yield* waiting).find((run) => run.userMessageId === `message:${text}`);
        yield* orchestrator.dispatch({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make(commandId),
          threadId,
          queuedRunId: queued!.id,
          targetRunId: thread.runId,
        });
      });
      const shown = (text: string) =>
        Effect.map(orchestrator.getThreadProjection(threadId), ({ turnItems }) =>
          turnItems
            .filter((item) => item.type === "user_message" && item.messageId === `message:${text}`)
            .map((item) => item.status),
        );
      for (const text of ["one", "two", "remaining"]) yield* queue(text, `queue-${text}`);
      yield* promote("one", "promote-one");
      yield* promote("two", "promote-two");
      yield* worker.drain();
      assert.deepEqual(thread.steered, ["one", "two"]);

      // A steer that loses the race with its turn's end is sent to the queue under its own id.
      yield* queue("one", "requeue-one");
      assert.deepEqual(yield* shown("one"), ["pending"]);
      yield* promote("one", "promote-one-again");
      yield* worker.drain();
      assert.deepEqual(thread.steered, ["one", "two", "one"]);
      assert.lengthOf(thread.turns, 1);
      assert.deepEqual(
        (yield* waiting).map((run) => run.userMessageId),
        [MessageId.make("message:remaining")],
      );
      for (const text of ["one", "two"]) assert.deepEqual(yield* shown(text), ["completed"]);
    }),
  ),
);

it.effect("a steer on the turn's own model brings a thread moved elsewhere back to it", () =>
  withRunningTurn(
    "takes",
    Effect.fn("steerBack")(function* (thread) {
      const { orchestrator, threadId } = thread;
      const other = { instanceId: ProviderInstanceId.make("codex-work"), model: "other" };
      const { thread: row } = yield* orchestrator.getThreadProjection(threadId);
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make("switched-away"),
            type: "thread.provider-switched",
            threadId,
            providerInstanceId: other.instanceId,
            occurredAt: yield* DateTime.now,
            payload: { ...row, providerInstanceId: other.instanceId, modelSelection: other },
          },
        ],
      });
      yield* orchestrator.dispatch({
        ...instruction,
        type: "message.dispatch",
        commandId: CommandId.make("steer-back"),
        threadId,
        text: "steer back",
        modelSelection,
        dispatchMode: { type: "steer_active", targetRunId: thread.runId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* thread.worker.drain();
      assert.deepEqual(thread.steered, ["steer back"]);
      const { thread: back, attempts } = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(back.providerInstanceId, instanceId);
      assert.deepEqual(back.modelSelection, modelSelection);
      assert.lengthOf(attempts, 1);
    }),
  ),
);

it.effect.each(["queue", "steer"] as const)(
  "a web %s whose reply was lost after it was stored is admitted once",
  (mode) =>
    withRunningTurn(
      "takes",
      Effect.fn("lostReply")(function* (thread) {
        const { orchestrator, threadId, worker } = thread;
        const command = {
          type: "message.dispatch",
          commandId: CommandId.make("composer-submission:qitem_retry"),
          messageId: MessageId.make("qitem_retry"),
          threadId,
          text: "Check the sample size",
          attachments: [],
          modelSelection,
          ...(mode === "queue"
            ? ({ dispatchMode: { type: "queue_after_active" } } as const)
            : ({ dispatchMode: { type: "start_immediately" }, deliveryIntent: "steer" } as const)),
          createdBy: "user",
          creationSource: "web",
        } as const;
        yield* orchestrator.dispatch(command);
        yield* worker.drain();
        const replay = yield* orchestrator.dispatch(command);
        yield* worker.drain();
        assert.isTrue(replay.replayed);
        const { messages, runs } = yield* orchestrator.getThreadProjection(threadId);
        assert.lengthOf(
          messages.filter((message) => message.id === command.messageId),
          1,
        );
        assert.lengthOf(
          runs.filter((run) => run.userMessageId === command.messageId && run.status === "queued"),
          mode === "queue" ? 1 : 0,
        );
        assert.deepEqual(thread.steered, mode === "steer" ? [command.text] : []);
        assert.lengthOf(thread.turns, 1);
      }),
    ),
);

it.effect("waiting on a queued send promoted into a turn follows that turn", () =>
  withRunningTurn(
    "takes",
    Effect.fn("promotedSend")(function* (thread) {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const { projectId, threadId } = thread;
      const accepted = yield* threads.sendToThread({
        ...instruction,
        projectId,
        threadId,
        commandId: CommandId.make("queue"),
        mode: "queue",
      });
      assert.equal(accepted.delivery, "queued");
      assert.isUndefined(accepted.read);
      yield* thread.orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote"),
        threadId,
        queuedRunId: accepted.run.id,
        targetRunId: thread.runId,
      });
      yield* thread.worker.drain();
      yield* thread.finishTurn;
      assert.lengthOf(thread.turns, 1);
      assert.lengthOf(thread.steered, 1);
      const waited = yield* threads.waitForThread({
        projectId,
        threadId,
        runId: accepted.run.id,
        timeoutMs: 1_000,
        untilDelegatedWorkSettled: true,
      });
      assert.equal(waited.run?.id, thread.runId);
      assert.equal(waited.resultRun?.id, thread.runId);
    }),
  ),
);

it.effect("a steer waits while its run's workspace is prepared, then joins the turn", () =>
  withRunningTurn(
    "takes",
    Effect.fn("preparingSteer")(function* (thread) {
      const { orchestrator, threadId, runId } = thread;
      const sink = yield* EventSink.EventSinkV2;
      const before = yield* orchestrator.getThreadProjection(threadId);
      const run = before.runs[0]!;
      const turn = before.providerTurns[0]!;
      const occurredAt = yield* DateTime.now;
      yield* sink.write({
        events: [
          {
            id: EventId.make("preparing-run"),
            type: "run.updated",
            threadId,
            occurredAt,
            payload: { ...run, status: "preparing" },
          },
          {
            id: EventId.make("preparing-turn"),
            type: "provider-turn.updated",
            threadId,
            occurredAt,
            payload: { ...turn, status: "pending" },
          },
        ],
      });
      const send = (text: string, deliveryIntent?: "steer") =>
        orchestrator.dispatch({
          ...instruction,
          type: "message.dispatch",
          commandId: CommandId.make(text),
          threadId,
          messageId: MessageId.make(`message:${text}`),
          text,
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "queue_after_active" },
          ...(deliveryIntent === undefined ? {} : { deliveryIntent }),
        });
      yield* send("steered", "steer");
      yield* send("promoted");
      const waiting = (yield* orchestrator.getThreadProjection(threadId)).runs.slice(1);
      assert.deepEqual(
        waiting.map((queued) => queued.steerWhenReadyRunId),
        [runId, undefined],
      );
      yield* orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote"),
        threadId,
        queuedRunId: waiting[1]!.id,
        targetRunId: runId,
      });
      yield* thread.worker.drain();
      assert.deepEqual(thread.steered, []);

      const joined = yield* thread.awaitEvent(
        (event) =>
          event.type === "run.updated" &&
          event.payload.id === waiting[1]!.id &&
          event.payload.status === "cancelled",
      );
      yield* sink.write({
        events: [
          {
            id: EventId.make("prepared-run"),
            type: "run.updated",
            threadId,
            occurredAt,
            payload: run,
          },
        ],
      });
      yield* Queue.offer(thread.events, {
        type: "provider_turn.updated",
        driver,
        providerTurn: turn,
      });
      yield* Fiber.join(joined);
      yield* thread.worker.drain();
      assert.deepEqual(thread.steered, ["steered", "promoted"]);
      assert.lengthOf(thread.turns, 1);
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        after.messages.slice(1).map((message) => message.runId),
        [runId, runId],
      );
    }),
  ),
);
