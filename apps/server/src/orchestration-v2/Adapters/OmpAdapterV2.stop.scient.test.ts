import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunId,
  RunAttemptId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { isRecord } from "effect-omp-rpc/schema";
import * as ServerConfig from "../../config.ts";
import { nativeOmpOrchestration } from "../../provider/testUtils/nativeOmpOrchestration.ts";
import { scriptedOmpRpc } from "../../provider/testUtils/scriptedOmpRpc.ts";
import { ompTarget, type OmpTarget } from "../../provider/omp/OmpTarget.ts";
import { OMP_LOOP_NEEDS_PROMPT, OMP_LOOP_OFF_COMMAND } from "../../provider/omp/OmpLoop.ts";
import { OmpModelRefreshError } from "../../provider/omp/OmpModel.ts";
import { scientAgentTarget } from "../../provider/scient/ScientAgentTarget.ts";
import { makeOmpAdapterV2 } from "./OmpAdapterV2.ts";

const TestLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  Layer.succeed(HostProcess.Platform, "darwin"),
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  McpProviderSessions.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "scient-omp-stop-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);

const harness = Effect.fnUntraced(function* (
  configuration: Partial<Parameters<typeof scriptedOmpRpc>[0]> = {},
  target: OmpTarget = ompTarget,
  /** Runs once a file is written, before the write reports back. */
  written: (file: string) => Effect.Effect<void> = () => Effect.void,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const observed = yield* Deferred.make<void>();
  const abortSent = yield* Deferred.make<void>();
  let wakes = 0;
  let processes = 0;
  const peer = scriptedOmpRpc({
    models: [{ provider: "test", id: "selected", input: ["text"] }],
    initial: { provider: "test", id: "selected" },
    version: target.driverKind === "scient" ? "0.1.2" : "18.12.6",
    abortResponse: { steering: [], followUp: [] },
    ...configuration,
  });
  const instanceId = ProviderInstanceId.make(`stop-${target.driverKind}`);
  const threadId = ThreadId.make("stop-thread");
  const modelSelection = { instanceId, model: "test/selected" };
  const runtimePolicy = {
    cwd: config.stateDir,
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
  };
  const adapter = yield* makeOmpAdapterV2({
    target,
    instanceId,
    settings: { binaryPath: target.driverKind },
    environment: {},
    homePath: path.join(config.stateDir, "home"),
    spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
    fileSystem: {
      ...fs,
      writeFileString: (file, data, options) =>
        fs.writeFileString(file, data, options).pipe(Effect.tap(() => written(file))),
    },
    path,
    random: yield* SecureRandom.SecureRandom,
    serverConfig: config,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    continuations: {
      offer: () =>
        Effect.sync(() => {
          wakes++;
        }),
    },
    makeProcess: (options) => {
      processes++;
      // Keep the audit across restarts, but reset the peer's process-local session.
      peer.state.sessionOrdinal = 0;
      peer.state.sessionFile = undefined;
      return peer.makeProcess(options);
    },
    nativeEventLogger: {
      filePath: "synthetic",
      close: () => Effect.void,
      write: (record) => {
        if (!isRecord(record) || !isRecord(record.event)) return Effect.void;
        if (record.event.kind === "command" && record.event.method === "abort_and_restore_queue")
          return Deferred.succeed(abortSent, undefined).pipe(Effect.asVoid);
        if (record.event.kind === "notification" && record.event.method === "session_settled")
          return Deferred.succeed(observed, undefined).pipe(Effect.asVoid);
        return Effect.void;
      },
    },
  });
  let runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("stop-session"),
    modelSelection,
    runtimePolicy,
  });
  let providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
  const now = yield* DateTime.now;
  const appThread: OrchestrationV2AppThread = {
    id: threadId,
    projectId: ProjectId.make("stop-project"),
    title: "Stop",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: instanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  const events = yield* Queue.unbounded<ProviderAdapterEvent>();
  const recorded: ProviderAdapterEvent[] = [];
  const collect = () =>
    runtime.events.pipe(
      Stream.runForEach((event) => {
        recorded.push(event);
        return Queue.offer(events, event);
      }),
      Effect.forkScoped,
    );
  yield* collect();
  const until = Effect.fnUntraced(function* (predicate: (event: ProviderAdapterEvent) => boolean) {
    while (true) {
      const event = yield* Queue.take(events);
      if (predicate(event)) return event;
    }
  });
  const start = Effect.fnUntraced(function* (
    ordinal: number,
    continuation = false,
    shouldStartProviderTurn: () => Effect.Effect<boolean> = () => Effect.succeed(true),
    thinkingLevel?: string,
    message: { readonly text?: string; readonly attachments?: ReadonlyArray<ChatAttachment> } = {},
    model = modelSelection.model,
  ) {
    return yield* runtime.startTurn({
      appThread,
      shouldStartProviderTurn,
      threadId,
      providerThread,
      modelSelection:
        thinkingLevel === undefined
          ? { ...modelSelection, model }
          : { ...modelSelection, model, options: [{ id: "thinkingLevel", value: thinkingLevel }] },
      runtimePolicy,
      runId: RunId.make(`stop-run-${ordinal}`),
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId: RunAttemptId.make(`stop-attempt-${ordinal}`),
      rootNodeId: NodeId.make(`stop-root-${ordinal}`),
      message: {
        messageId: MessageId.make(`stop-message-${ordinal}`),
        text: "Hello",
        attachments: [],
        ...message,
        createdBy: continuation ? "agent" : "user",
        creationSource: continuation ? "provider" : "web",
      },
    });
  });
  yield* start(1);
  yield* peer.promptDelivered();
  yield* peer.emit([{ type: "agent_start" }]);
  const offered = yield* until(
    (event) =>
      event.type === "provider_turn.updated" && event.providerTurn.acceptedAt !== undefined,
  );
  if (offered.type !== "provider_turn.updated") return yield* Effect.die("Missing native turn");
  const nativeId = providerThread.nativeThreadRef?.nativeId;
  if (!nativeId) return yield* Effect.die("Missing native transcript");
  const settle = () =>
    peer.emit([
      { type: "agent_end", messages: [], isTerminal: true, yielded: true },
      {
        type: "prompt_result",
        id: peer.state.frames.find((frame) => frame.type === "prompt")?.id,
        agentInvoked: true,
        status: "aborted",
        sessionSettled: true,
      },
    ]);
  return {
    peer,
    runtime,
    providerThread,
    recorded,
    start,
    settle,
    until,
    abortSent,
    observed,
    wakes: () => wakes,
    processes: () => processes,
    reopen: Effect.gen(function* () {
      runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("stop-session-2"),
        modelSelection,
        runtimePolicy,
      });
      yield* collect();
      providerThread = yield* runtime.resumeThread({ providerThread });
    }),
    stop: () => runtime.interruptTurn({ providerThread, providerTurnId: offered.providerTurn.id }),
    lockExists: () => fs.exists(path.join(path.dirname(nativeId), ".session.lock")),
  };
});

it.layer(TestLayer)("OMP graceful Stop", (it) => {
  it.effect(
    "stops the owned process if an acknowledged abort leaves a background job running",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness({}, scientAgentTarget);
          h.peer.state.pendingAsyncWork = true;
          const stopping = yield* h.stop().pipe(Effect.forkChild);
          yield* Deferred.await(h.abortSent);
          yield* h.settle();
          yield* Fiber.join(stopping);
          assert.equal(h.peer.state.shutdowns, 1);
          assert.isFalse(yield* h.lockExists());
        }),
      ),
  );

  it.effect.each([ompTarget, scientAgentTarget])(
    "keeps $driverKind alive and fences autonomous starts until the next explicit send",
    (target) =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness({}, target);
          const stopping = yield* h.stop().pipe(Effect.forkChild);
          yield* Deferred.await(h.abortSent);
          assert.equal(h.peer.state.shutdowns, 0);
          assert.equal(h.recorded.filter((event) => event.type === "turn.terminal").length, 0);
          yield* h.settle();
          yield* Fiber.join(stopping);
          const terminal = yield* h.until((event) => event.type === "turn.terminal");
          assert.equal(terminal.type === "turn.terminal" && terminal.status, "interrupted");
          assert.equal(terminal.type === "turn.terminal" && terminal.threadDisposition, "reusable");
          assert.equal(h.peer.state.shutdowns, 0);
          assert.isTrue(yield* h.lockExists());
          yield* h.peer.emit([
            { type: "agent_start" },
            { type: "message_end", message: { role: "assistant", content: "phantom" } },
            { type: "agent_end", messages: [], isTerminal: true },
            { type: "session_settled" },
          ]);
          yield* Deferred.await(h.observed);
          assert.equal(h.wakes(), 0);
          yield* h.start(2);
          yield* h.until(
            (event) =>
              event.type === "provider_turn.updated" &&
              event.providerTurn.ordinal === 2 &&
              event.providerTurn.acceptedAt !== undefined,
          );
          yield* h.peer.finish();
          const next = yield* h.until(
            (event) => event.type === "turn.terminal" && event.runOrdinal === 2,
          );
          assert.equal(next.type === "turn.terminal" && next.status, "completed");
          assert.equal(h.peer.state.shutdowns, 0);
          assert.equal(
            h.peer.state.frames.filter((frame) => frame.type === "new_session").length,
            1,
          );
          assert.equal(
            h.peer.state.frames.filter((frame) => frame.type === "switch_session").length,
            0,
          );
          assert.equal(h.recorded.filter((event) => event.type === "turn.terminal").length, 2);
        }),
      ),
  );

  it.effect(
    "kills an old runtime without plain abort and resumes the next message in a new process",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness({
            version: "18.3.1",
            commandError: (frame) =>
              frame.type === "abort_and_restore_queue"
                ? "Unknown command: abort_and_restore_queue"
                : undefined,
          });
          yield* h.stop();
          const terminal = yield* h.until((event) => event.type === "turn.terminal");
          assert.equal(terminal.type === "turn.terminal" && terminal.status, "interrupted");
          assert.equal(terminal.type === "turn.terminal" && terminal.threadDisposition, "broken");
          assert.equal(h.runtime.providerSession.status, "stopped");
          assert.equal(h.peer.state.shutdowns, 1);
          assert.equal(h.peer.state.frames.filter((frame) => frame.type === "abort").length, 0);
          assert.isFalse(yield* h.lockExists());
          assert.equal(h.wakes(), 0);
          yield* h.reopen;
          yield* h.start(2);
          yield* h.peer.promptDelivered();
          yield* h.peer.finish();
          const next = yield* h.until(
            (event) => event.type === "turn.terminal" && event.runOrdinal === 2,
          );
          assert.equal(next.type === "turn.terminal" && next.status, "completed");
          assert.equal(next.type === "turn.terminal" && next.threadDisposition, "reusable");
          assert.equal(h.processes(), 2);
          assert.equal(h.peer.state.shutdowns, 1);
          assert.equal(
            h.peer.state.frames.filter((frame) => frame.type === "new_session").length,
            2,
          );
          assert.equal(
            h.peer.state.frames.filter((frame) => frame.type === "switch_session").length,
            1,
          );
          assert.isTrue(yield* h.lockExists());
        }),
      ),
  );

  it.effect("cancels an unowned question and delivers detached results after Stop", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const replied = yield* Deferred.make<void>();
        const h = yield* harness(
          {
            holdReply: (frame) =>
              frame.type === "extension_ui_response"
                ? Deferred.succeed(replied, undefined).pipe(Effect.asVoid)
                : Effect.void,
          },
          scientAgentTarget,
        );
        yield* h.peer.emit([
          {
            type: "subagent_lifecycle",
            payload: { id: "detached", status: "started", description: "Review files" },
          },
        ]);
        const child = yield* h.until((event) => event.type === "subagent.updated");
        if (child.type !== "subagent.updated") return yield* Effect.die("Missing child");
        const stopping = yield* h.stop().pipe(Effect.forkChild);
        yield* Deferred.await(h.abortSent);
        yield* h.settle();
        yield* Fiber.join(stopping);
        yield* h.until((event) => event.type === "turn.terminal");
        yield* h.peer.emit([
          {
            type: "extension_ui_request",
            id: "late-confirm",
            method: "confirm",
            title: "Continue?",
          },
          { type: "message_end", message: { role: "assistant", content: "unowned tail" } },
          { type: "tool_execution_start", toolCallId: "late-tool", toolName: "read", args: {} },
          {
            type: "subagent_lifecycle",
            payload: {
              id: "detached",
              status: "completed",
              output: "Detached final report.",
            },
          },
        ]);
        yield* Deferred.await(replied);
        assert.deepEqual(
          h.peer.state.frames.find((frame) => frame.id === "late-confirm"),
          {
            type: "extension_ui_response",
            id: "late-confirm",
            cancelled: true,
          },
        );
        const finished = yield* h.until(
          (event) =>
            event.type === "subagent.updated" && event.subagent.result === "Detached final report.",
        );
        assert.equal(
          finished.type === "subagent.updated" && finished.subagent.id,
          child.subagent.id,
        );
        assert.equal(finished.type === "subagent.updated" && finished.subagent.status, "completed");
        assert.isTrue(
          h.recorded.some(
            (event) =>
              event.type === "message.updated" && event.message.text === "Detached final report.",
          ),
        );
        assert.equal(h.wakes(), 0);
        assert.isFalse(h.recorded.some((event) => event.type === "runtime_request.updated"));
        assert.isFalse(
          h.recorded.some(
            (event) =>
              (event.type === "message.updated" && event.message.text === "unowned tail") ||
              (event.type === "turn_item.updated" &&
                event.turnItem.type === "dynamic_tool" &&
                event.turnItem.toolName === "read"),
          ),
        );
      }),
    ),
  );

  it.effect.each(["no settlement", "no reply", "command failure"])(
    "kills the owned process on %s",
    (failure) =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness({
            silentReply: (frame) =>
              failure === "no reply" && frame.type === "abort_and_restore_queue",
            commandError: (frame) =>
              failure === "command failure" && frame.type === "abort_and_restore_queue"
                ? "Abort failed"
                : undefined,
          });
          const stopping = yield* h.stop().pipe(Effect.forkChild);
          yield* Deferred.await(h.abortSent);
          if (failure !== "command failure") yield* TestClock.adjust("3 seconds");
          yield* Fiber.join(stopping);
          const terminal = yield* h.until((event) => event.type === "turn.terminal");
          assert.equal(terminal.type === "turn.terminal" && terminal.threadDisposition, "broken");
          assert.equal(h.peer.state.shutdowns, 1);
          assert.equal(h.peer.state.frames.filter((frame) => frame.type === "abort").length, 0);
          assert.isFalse(yield* h.lockExists());
        }),
      ),
  );

  it.effect.each([false, true])(
    "finishes Stop receipts after caller cancellation with fallback=%s",
    (fallback) =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness();
          const stopping = yield* h.stop().pipe(Effect.forkChild);
          yield* Deferred.await(h.abortSent);
          const cancelling = yield* Fiber.interrupt(stopping).pipe(Effect.forkChild);
          if (fallback) yield* TestClock.adjust("3 seconds");
          else yield* h.settle();
          yield* Fiber.join(cancelling);
          const terminal = yield* h.until((event) => event.type === "turn.terminal");
          assert.equal(terminal.type === "turn.terminal" && terminal.status, "interrupted");
          assert.equal(
            terminal.type === "turn.terminal" && terminal.threadDisposition,
            fallback ? "broken" : "reusable",
          );
          assert.equal(h.peer.state.shutdowns, fallback ? 1 : 0);
        }),
      ),
  );

  it.effect(
    "reports withdrawn steers and follow-ups before Stop finishes without resending them",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness({
            abortResponse: {
              steering: [{ text: "unused steer" }],
              followUp: [{ text: "unused follow-up" }],
              imagesDropped: true,
              truncated: true,
            },
          });
          const active = h.recorded.find((event) => event.type === "provider_turn.updated");
          if (active?.type !== "provider_turn.updated")
            return yield* Effect.die("Missing steer owner");
          yield* h.runtime.steerTurn({
            threadId: ThreadId.make("stop-thread"),
            runId: RunId.make("stop-run-1"),
            providerThread: h.providerThread,
            providerTurnId: active.providerTurn.id,
            message: {
              messageId: MessageId.make("unused-steer"),
              text: "unused steer",
              attachments: [],
              createdBy: "user",
              creationSource: "web",
            },
          });
          const stopping = yield* h.stop().pipe(Effect.forkChild);
          yield* Deferred.await(h.abortSent);
          yield* h.settle();
          yield* Fiber.join(stopping);
          yield* h.until((event) => event.type === "turn.terminal");
          const warning = h.recorded.find(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "system_notice" &&
              event.turnItem.message.includes("unused steer"),
          );
          assert.ok(warning);
          if (warning.type !== "turn_item.updated" || warning.turnItem.type !== "system_notice")
            return;
          assert.include(warning.turnItem.message, "unused follow-up");
          assert.include(warning.turnItem.message, "omitted withdrawn images");
          assert.include(warning.turnItem.message, "omitted some withdrawn messages");
          assert.equal(
            h.peer.state.prompts.filter((prompt) => prompt.frame.type === "prompt").length,
            1,
          );
          assert.equal(
            h.peer.state.prompts.filter((prompt) => prompt.frame.type === "steer").length,
            1,
          );
          assert.equal(h.peer.state.shutdowns, 0);
        }),
      ),
  );
});

/** Turn 1 is done; turn 2's first state request goes unanswered, as when connector tools flood the agent. */
const busyStart = Effect.fnUntraced(function* () {
  let busy = false;
  let stopped = false;
  const asked = yield* Deferred.make<string | undefined>();
  const h = yield* harness(
    {
      holdReply: (frame) =>
        busy && frame.type === "get_state"
          ? Deferred.succeed(asked, frame.id).pipe(Effect.asVoid)
          : Effect.void,
      silentReply: (frame) => busy && frame.type === "get_state",
    },
    scientAgentTarget,
  );
  yield* h.peer.finish();
  yield* h.until((event) => event.type === "turn.terminal");
  busy = true;
  const starting = yield* h
    .start(2, false, () => Effect.sync(() => !stopped))
    .pipe(Effect.exit, Effect.forkChild);
  const requestId = yield* Deferred.await(asked);
  return {
    ...h,
    starting,
    /** The late answer to the first request. */
    answer: h.peer.emit([
      { id: requestId, type: "response", command: "get_state", success: true, data: {} },
    ]),
    prompts: () => h.peer.state.prompts.length,
    recover: () => {
      busy = false;
    },
    recordStop: () => {
      stopped = true;
    },
    ending: h.until((event) => event.type === "turn.terminal" && event.runOrdinal === 2),
  };
});

it.layer(TestLayer)("a Scient Agent too busy to answer while a turn starts", (it) => {
  it.effect("sends the message once the agent answers, past the RPC limit", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* busyStart();
        yield* TestClock.adjust("29 seconds");
        h.recover();
        yield* TestClock.adjust("1 second");
        assert.isTrue(Exit.isSuccess(yield* Fiber.join(h.starting)));
        yield* h.peer.promptDelivered();
        assert.equal(h.prompts(), 2);
      }),
    ),
  );

  it.effect("fails the turn without waiting when the agent exits", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* busyStart();
        yield* h.peer.close();
        assert.isTrue(Exit.isFailure(yield* Fiber.join(h.starting)));
        assert.equal(h.prompts(), 1);
      }),
    ),
  );

  it.effect("gives up after two minutes on an agent that never answers", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* busyStart();
        yield* TestClock.adjust("119 seconds");
        assert.isUndefined(h.starting.pollUnsafe());
        yield* TestClock.adjust("1 second");
        assert.isTrue(Exit.isFailure(yield* Fiber.join(h.starting)));
        assert.equal(h.prompts(), 1);
      }),
    ),
  );

  it.effect("sends nothing when the agent answers between a Stop and the next look for one", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* busyStart();
        yield* TestClock.adjust("10200 millis");
        const before = h.peer.state.frames.length;
        h.recordStop();
        yield* h.answer;
        yield* Fiber.join(h.starting);
        // The agent, still busy, is asked for nothing more.
        assert.lengthOf(h.peer.state.frames, before);
        assert.equal(h.prompts(), 1);
        assert.deepInclude(yield* h.ending, { status: "interrupted", promptDropped: true });
        assert.equal(h.peer.state.shutdowns, 0);
      }),
    ),
  );

  it.effect("ends as stopped when a Stop is recorded just before the wait runs out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* busyStart();
        yield* TestClock.adjust("119500 millis");
        h.recordStop();
        yield* TestClock.adjust("500 millis");
        yield* Fiber.join(h.starting);
        assert.equal(h.prompts(), 1);
        assert.deepInclude(yield* h.ending, { status: "interrupted", promptDropped: true });
      }),
    ),
  );

  it.effect.each(["confirmed", "refused", "unanswered"] as const)(
    "undoes a reasoning change when a Stop is recorded while it is applied (undo %s)",
    (undo) =>
      Effect.scoped(
        Effect.gen(function* () {
          let stopped = false;
          const applying = yield* Deferred.make<void>();
          const h = yield* harness(
            {
              models: [
                {
                  provider: "test",
                  id: "selected",
                  input: ["text"],
                  reasoning: true,
                  thinking: { efforts: ["low", "medium", "high"], defaultLevel: "medium" },
                },
              ],
              initial: { provider: "test", id: "selected", level: "low" },
              holdReply: (frame) =>
                Effect.suspend(() => {
                  if (frame.type !== "set_thinking_level" || frame.level !== "high")
                    return Effect.void;
                  stopped = true;
                  return Deferred.succeed(applying, undefined).pipe(Effect.asVoid);
                }),
              silentReply: (frame) =>
                stopped && undo === "unanswered" && frame.type === "set_model",
              setThinkingLevelError: (level) =>
                stopped && undo === "refused" && level === "low" ? "Refused" : undefined,
            },
            scientAgentTarget,
          );
          yield* h.peer.finish();
          yield* h.until((event) => event.type === "turn.terminal");
          const starting = yield* h
            .start(2, false, () => Effect.sync(() => !stopped), "high")
            .pipe(Effect.forkChild);
          yield* Deferred.await(applying);
          if (undo === "unanswered") yield* TestClock.adjust("3 seconds");
          yield* Fiber.join(starting);
          assert.lengthOf(h.peer.state.prompts, 1);
          if (undo === "confirmed") assert.equal(h.peer.state.thinkingLevel, "low");
          const ending = yield* h.until(
            (event) => event.type === "turn.terminal" && event.runOrdinal === 2,
          );
          assert.deepInclude(ending, {
            status: "interrupted",
            promptDropped: true,
            threadDisposition: undo === "confirmed" ? "reusable" : "broken",
          });
        }),
      ),
  );

  // The turn's own requests in order: state, state, model list, then the change and two more states.
  it.effect.each([
    { request: "get_state", ordinal: 2, outcome: "unanswered" },
    { request: "get_available_models", ordinal: 1, outcome: "unanswered" },
    { request: "set_thinking_level", ordinal: 1, outcome: "unanswered" },
    { request: "set_thinking_level", ordinal: 1, outcome: "refused" },
  ])("stops at once when $request is $outcome after a Stop", ({ request, ordinal, outcome }) =>
    Effect.scoped(
      Effect.gen(function* () {
        let stopped = false;
        let seen = Number.NEGATIVE_INFINITY;
        const reached = yield* Deferred.make<void>();
        const h = yield* harness(
          {
            models: [
              {
                provider: "test",
                id: "selected",
                input: ["text"],
                reasoning: true,
                thinking: { efforts: ["low", "high"], defaultLevel: "low" },
              },
            ],
            initial: { provider: "test", id: "selected", level: "low" },
            silentReply: (frame) => {
              if (frame.type !== request || ++seen !== ordinal) return false;
              stopped = true;
              Deferred.doneUnsafe(reached, Effect.void);
              return outcome === "unanswered";
            },
            setThinkingLevelError: (level) =>
              outcome === "refused" && level === "high" ? "Refused" : undefined,
          },
          scientAgentTarget,
        );
        yield* h.peer.finish();
        yield* h.until((event) => event.type === "turn.terminal");
        seen = 0;
        const starting = yield* h
          .start(2, false, () => Effect.sync(() => !stopped), "high")
          .pipe(Effect.forkChild);
        yield* Deferred.await(reached);
        if (outcome === "unanswered") yield* TestClock.adjust("1 second");
        yield* Fiber.join(starting);
        assert.lengthOf(h.peer.state.prompts, 1);
        assert.equal(h.peer.state.thinkingLevel, "low");
        const ending = yield* h.until(
          (event) => event.type === "turn.terminal" && event.runOrdinal === 2,
        );
        assert.deepInclude(ending, {
          status: "interrupted",
          promptDropped: true,
          threadDisposition: "reusable",
        });
      }),
    ),
  );

  it.effect.each([
    { name: "answered", ops: ["enter", "exit"], disposition: "reusable" },
    { name: "unanswered", ops: ["enter", "exit"], disposition: "reusable" },
    { name: "never undone", ops: ["enter", "exit"], disposition: "broken" },
    { name: "already on", ops: ["enter"], disposition: "reusable" },
  ] as const)(
    "keeps the task of /plan unsent when a Stop is recorded while plan mode turns on ($name)",
    ({ name, ops, disposition }) =>
      Effect.scoped(
        Effect.gen(function* () {
          let stopped = false;
          const entering = yield* Deferred.make<void>();
          const planned: Array<unknown> = [];
          const h = yield* harness(
            {
              silentReply: (frame) => {
                if (frame.type !== "plan") return false;
                planned.push((frame as { readonly op?: unknown }).op);
                stopped = true;
                Deferred.doneUnsafe(entering, Effect.void);
                return name === "never undone" || (name === "unanswered" && planned.length === 1);
              },
            },
            scientAgentTarget,
          );
          if (name === "already on") yield* h.peer.emit([{ type: "plan_updated", enabled: true }]);
          yield* h.peer.finish();
          yield* h.until((event) => event.type === "turn.terminal");
          const starting = yield* h
            .start(2, false, () => Effect.sync(() => !stopped), undefined, {
              text: "/plan compare them",
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(entering);
          if (name === "unanswered") yield* TestClock.adjust("1 second");
          if (name === "never undone") yield* TestClock.adjust("4 seconds");
          yield* Fiber.join(starting);
          assert.deepEqual(planned, [...ops]);
          assert.lengthOf(h.peer.state.prompts, 1);
          const ending = yield* h.until(
            (event) => event.type === "turn.terminal" && event.runOrdinal === 2,
          );
          assert.deepInclude(ending, {
            status: "interrupted",
            promptDropped: true,
            threadDisposition: disposition,
          });
          if (disposition === "broken") return;
          // The conversation takes the next message as usual.
          yield* h.start(3);
          yield* h.peer.promptDelivered();
          yield* h.peer.finish();
          const next = yield* h.until(
            (event) => event.type === "turn.terminal" && event.runOrdinal === 3,
          );
          assert.deepInclude(next, { status: "completed" });
          assert.lengthOf(h.peer.state.prompts, 2);
        }),
      ),
  );

  /** Turn 1 is done, and turn 2 starts with a Stop that `stop` records. */
  const secondTurn = Effect.fnUntraced(function* (
    configure: (stop: () => void) => Parameters<typeof harness>[0],
    ...[thinkingLevel, message, model]: [
      level?: string,
      message?: { readonly text?: string; readonly attachments?: ReadonlyArray<ChatAttachment> },
      model?: string,
    ]
  ) {
    let stopped = false;
    const stop = () => {
      stopped = true;
    };
    const h = yield* harness(configure(stop), scientAgentTarget);
    yield* h.peer.finish();
    yield* h.until((event) => event.type === "turn.terminal");
    return {
      ...h,
      stop,
      starting: yield* h
        .start(2, false, () => Effect.sync(() => !stopped), thinkingLevel, message, model)
        .pipe(Effect.exit, Effect.forkChild),
      ending: h.until((event) => event.type === "turn.terminal" && event.runOrdinal === 2),
    };
  });

  it.effect("holds a /plan task that is itself a command while background work is pending", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({}, scientAgentTarget);
        yield* h.peer.finish();
        yield* h.until((event) => event.type === "turn.terminal");
        h.peer.state.pendingAsyncWork = true;
        const refused = yield* h
          .start(2, false, undefined, undefined, { text: "/plan /help" })
          .pipe(Effect.flip);
        assert.include(JSON.stringify(refused), "commands wait until background work settles");
        // Neither plan mode nor the command reached the agent.
        assert.lengthOf(h.peer.state.prompts, 1);
        assert.notInclude(h.peer.state.log, "plan");
      }),
    ),
  );

  it.effect("ends as stopped when a Stop is recorded just before custom models time out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* secondTurn(
          () => ({
            refreshModels: Effect.sleep("5500 millis").pipe(
              Effect.andThen(
                Effect.fail(new OmpModelRefreshError({ reason: "timeout", detail: "Too slow" })),
              ),
            ),
          }),
          undefined,
          undefined,
          "scient_lab/custom",
        );
        yield* TestClock.adjust("5200 millis");
        h.stop();
        yield* TestClock.adjust("300 millis");
        assert.isTrue(Exit.isSuccess(yield* Fiber.join(h.starting)));
        assert.lengthOf(h.peer.state.prompts, 1);
        assert.deepInclude(yield* h.ending, {
          status: "interrupted",
          promptDropped: true,
          threadDisposition: "reusable",
        });
      }),
    ),
  );

  it.effect("fails when the agent exits while an image is prepared, even after a Stop", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
        yield* fs.writeFile(
          path.join(config.attachmentsDir, "stop-image.png"),
          Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]),
        );
        let listing = false;
        const reached = yield* Deferred.make<void>();
        const h = yield* secondTurn(
          () => ({
            models: [{ provider: "test", id: "selected" }],
            silentReply: (frame) => {
              if (!listing || frame.type !== "get_available_models") {
                listing ||= frame.type === "prompt";
                return false;
              }
              Deferred.doneUnsafe(reached, Effect.void);
              return true;
            },
          }),
          undefined,
          {
            attachments: [
              {
                type: "image",
                id: "stop-image",
                name: "stop-image.png",
                mimeType: "image/png",
                sizeBytes: 12,
              },
            ],
          },
        );
        yield* Deferred.await(reached);
        h.stop();
        yield* h.peer.close();
        assert.isTrue(Exit.isFailure(yield* Fiber.join(h.starting)));
        assert.deepInclude(yield* h.ending, { status: "failed" });
      }),
    ),
  );

  it.effect("undoes a refused reasoning change once when a Stop is recorded with it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const undoing: Array<string> = [];
        const h = yield* secondTurn(
          (stop) => ({
            models: [
              {
                provider: "test",
                id: "selected",
                input: ["text"],
                reasoning: true,
                thinking: { efforts: ["low", "high"], defaultLevel: "low" },
              },
            ],
            initial: { provider: "test", id: "selected", level: "low" },
            setThinkingLevelError: (level) => {
              if (level !== "high") return undefined;
              stop();
              return "Refused";
            },
            // A second undo would go unanswered.
            silentReply: (frame) => frame.type === "set_model" && undoing.push(frame.type) > 1,
          }),
          "high",
        );
        yield* Fiber.join(h.starting);
        assert.lengthOf(undoing, 1);
        assert.deepInclude(yield* h.ending, {
          status: "interrupted",
          threadDisposition: "reusable",
        });
      }),
    ),
  );

  it.effect.each([
    { text: "/plan", op: "enter" },
    { text: "/plan off", op: "exit" },
  ])("$text completes when a Stop is recorded before the agent confirms it", ({ text, op }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const planned: Array<unknown> = [];
        const h = yield* secondTurn(
          (stop) => ({
            silentReply: (frame) => {
              if (frame.type === "plan") {
                planned.push((frame as { readonly op?: unknown }).op);
                stop();
              }
              return false;
            },
          }),
          undefined,
          { text },
        );
        yield* Fiber.join(h.starting);
        assert.deepEqual(planned, [op]);
        assert.deepInclude(yield* h.ending, { status: "completed" });
      }),
    ),
  );

  const backgroundResult = [
    { type: "message_end", message: { role: "assistant", content: "Background result" } },
    { type: "agent_end", messages: [], isTerminal: true },
  ];

  it.effect.each([
    { stopped: true, refused: true, finishes: "after" },
    { stopped: true, refused: false, finishes: "after" },
    { stopped: true, refused: false, finishes: "before" },
    { stopped: false, refused: false, finishes: "after" },
    { stopped: false, refused: false, finishes: "before" },
  ])(
    "shows background work that joins a /plan turn and finishes $finishes the answer (stopped: $stopped, refused: $refused)",
    ({ stopped, refused, finishes }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const reached = yield* Deferred.make<void>();
          const answer = yield* Deferred.make<void>();
          const planned: Array<unknown> = [];
          const h = yield* secondTurn(
            () => ({
              commandError: (frame) => {
                if (frame.type !== "plan") return undefined;
                planned.push((frame as { readonly op?: unknown }).op);
                return refused ? "Plan mode is disabled" : undefined;
              },
              holdReply: (frame) =>
                frame.type === "plan" && planned.length === 1
                  ? Deferred.succeed(reached, undefined).pipe(
                      Effect.andThen(Deferred.await(answer)),
                    )
                  : Effect.void,
            }),
            undefined,
            { text: "/plan compare them" },
          );
          yield* Deferred.await(reached);
          const shown = (text: string) =>
            h.until((event) => event.type === "message.updated" && event.message.text === text);
          yield* h.peer.emit([
            { type: "agent_start" },
            { type: "message_end", message: { role: "assistant", content: "Background step" } },
          ]);
          yield* shown("Background step");
          if (finishes === "before") {
            yield* h.peer.emit(backgroundResult);
            yield* shown("Background result");
          }
          if (stopped) h.stop();
          yield* Deferred.succeed(answer, undefined);
          yield* Fiber.join(h.starting);
          if (!stopped) yield* h.peer.promptDelivered();
          assert.lengthOf(h.peer.state.prompts, stopped ? 1 : 2);
          // A refused command left no plan mode to turn off.
          assert.deepEqual(planned, stopped && !refused ? ["enter", "exit"] : ["enter"]);
          if (finishes === "after") yield* h.peer.emit(backgroundResult);
          if (!stopped) yield* h.peer.finish();
          assert.deepInclude(
            yield* h.ending,
            stopped
              ? { status: "interrupted", promptDropped: true, threadDisposition: "reusable" }
              : { status: "completed" },
          );
          assert.isTrue(
            h.recorded.some(
              (event) =>
                event.type === "message.updated" && event.message.text === "Background result",
            ),
          );
          assert.lengthOf(
            h.recorded.filter((event) => event.type === "turn.terminal"),
            2,
          );
          assert.equal(h.wakes(), 0);
        }),
      ),
  );

  it.effect.each(["Hello", "/plan compare them"])(
    "sends nothing when a Stop is recorded while the turn waits to open (%s)",
    (text) =>
      Effect.scoped(
        Effect.gen(function* () {
          const asked = yield* Deferred.make<string | undefined>();
          let changed = false;
          const h = yield* harness(
            {
              silentReply: (frame) => {
                if (!changed || frame.type !== "get_state") return false;
                Deferred.doneUnsafe(asked, Effect.succeed(frame.id));
                return true;
              },
            },
            scientAgentTarget,
          );
          yield* h.peer.finish();
          yield* h.until((event) => event.type === "turn.terminal");
          let stopped = false;
          let looks = 0;
          const starting = yield* h
            .start(
              2,
              false,
              () =>
                Effect.gen(function* () {
                  // The last look before the turn opens follows the whole selection. A model change
                  // then has the session ask for the state, which goes unanswered.
                  if (++looks === 3) {
                    changed = true;
                    yield* h.peer.emit([{ type: "model_changed" }]);
                    yield* Deferred.await(asked);
                    return true;
                  }
                  return !stopped;
                }),
              undefined,
              { text },
            )
            .pipe(Effect.forkChild);
          const requestId = yield* Deferred.await(asked);
          stopped = true;
          yield* TestClock.adjust("1 second");
          yield* Fiber.join(starting);
          const ending = yield* h.until(
            (event) => event.type === "turn.terminal" && event.runOrdinal === 2,
          );
          assert.deepInclude(ending, {
            status: "interrupted",
            promptDropped: true,
            threadDisposition: "reusable",
          });
          changed = false;
          yield* h.peer.emit([
            { id: requestId, type: "response", command: "get_state", success: true, data: {} },
          ]);
          yield* h.start(3);
          yield* h.peer.promptDelivered();
          yield* h.peer.finish();
          assert.deepInclude(
            yield* h.until((event) => event.type === "turn.terminal" && event.runOrdinal === 3),
            { status: "completed" },
          );
          assert.lengthOf(h.peer.state.prompts, 2);
          assert.lengthOf(
            h.peer.state.frames.filter((frame) => frame.type === "plan"),
            0,
          );
        }),
      ),
  );

  it.effect("turns plan mode off when a Stop is recorded just before /plan times out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const entering = yield* Deferred.make<void>();
        const planned: Array<unknown> = [];
        const h = yield* secondTurn(
          () => ({
            silentReply: (frame) => {
              if (frame.type !== "plan") return false;
              planned.push((frame as { readonly op?: unknown }).op);
              Deferred.doneUnsafe(entering, Effect.void);
              return planned.length === 1;
            },
          }),
          undefined,
          { text: "/plan compare them" },
        );
        yield* Deferred.await(entering);
        yield* h.peer.emit([{ type: "plan_updated", enabled: true }]);
        yield* TestClock.adjust("29500 millis");
        h.stop();
        yield* TestClock.adjust("500 millis");
        yield* Fiber.join(h.starting);
        assert.deepEqual(planned, ["enter", "exit"]);
        assert.deepInclude(yield* h.ending, { status: "interrupted", promptDropped: true });
      }),
    ),
  );

  it.effect("removes the prompt file when a Stop interrupts its write", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let prompt: string | undefined;
      yield* Effect.scoped(
        Effect.gen(function* () {
          let stopped = false;
          const reached = yield* Deferred.make<void>();
          const h = yield* harness({ maxFrameBytes: 8_192 }, scientAgentTarget, (file) =>
            Effect.suspend(() => {
              if (!file.includes("scient-prompt-")) return Effect.void;
              prompt = file;
              return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never));
            }),
          );
          yield* h.peer.finish();
          yield* h.until((event) => event.type === "turn.terminal");
          const starting = yield* h
            .start(2, false, () => Effect.sync(() => !stopped), undefined, {
              text: "x".repeat(20_000),
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(reached);
          stopped = true;
          yield* TestClock.adjust("1 second");
          yield* Fiber.join(starting);
          assert.lengthOf(h.peer.state.prompts, 1);
        }),
      );
      assert.isDefined(prompt);
      assert.isFalse(yield* fs.exists(prompt!));
    }),
  );
});

it.live.each(["run.interrupt", "thread.stop"] as const)(
  "public %s ends a turn waiting for a busy agent and keeps its message unsent",
  (type) =>
    Effect.scoped(
      Effect.gen(function* () {
        let busy = false;
        const asked = yield* Deferred.make<string | undefined>();
        const peer = scriptedOmpRpc({
          models: [{ provider: "test", id: "selected" }],
          initial: { provider: "test", id: "selected" },
          abortResponse: { steering: [], followUp: [] },
          holdReply: (frame) =>
            Effect.suspend(() => {
              // Opening the conversation ends with its command list; the turn's own request is next.
              if (frame.type === "get_available_commands") busy = true;
              return busy && frame.type === "get_state"
                ? Deferred.succeed(asked, frame.id).pipe(Effect.asVoid)
                : Effect.void;
            }),
          silentReply: (frame) => busy && frame.type === "get_state",
        });
        const f = yield* nativeOmpOrchestration({
          target: scientAgentTarget,
          makeProcess: peer.makeProcess,
        });
        yield* f.run(({ send, waitFor, orchestrator }) =>
          Effect.gen(function* () {
            yield* send("Stopped message");
            const requestId = yield* Deferred.await(asked);
            yield* waitFor((p) => p.providerTurns.length === 1);
            const { runs } = yield* orchestrator.getThreadProjection(f.threadId);
            const stop = { commandId: CommandId.make("busy-stop"), threadId: f.threadId };
            yield* orchestrator.dispatch(
              type === "thread.stop" ? { ...stop, type } : { ...stop, type, runId: runs[0]!.id },
            );
            // The agent has not answered: only the turn itself can notice the Stop.
            const ended = yield* waitFor((p) => p.runs[0]?.status === "interrupted");
            assert.isTrue(ended.providerTurns[0]?.promptDropped);
            busy = false;
            yield* peer.emit([
              { id: requestId, type: "response", command: "get_state", success: true, data: {} },
            ]);
            yield* send("Next message");
            yield* waitFor((p) => p.providerTurns.some((t) => t.nativeAcceptance === "accepted"));
            assert.lengthOf(peer.state.prompts, 1);
            assert.include(String(peer.state.prompts[0]?.frame.message), "Next message");
            assert.equal(peer.state.shutdowns, 0);
          }),
        );
      }),
    ).pipe(Effect.provide(TestLayer)),
);

it.live.each([{ joined: false }, { joined: true }])(
  "public run.interrupt keeps a /plan task unsent and Resume sends it (background work joined: $joined)",
  ({ joined }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const entering = yield* Deferred.make<void>();
        const aborting = yield* Deferred.make<void>();
        const planned: Array<unknown> = [];
        const peer = scriptedOmpRpc({
          models: [{ provider: "test", id: "selected" }],
          initial: { provider: "test", id: "selected" },
          abortResponse: { steering: [], followUp: [] },
          silentReply: (frame) => {
            if (frame.type === "abort_and_restore_queue")
              Deferred.doneUnsafe(aborting, Effect.void);
            if (frame.type !== "plan") return false;
            planned.push((frame as { readonly op?: unknown }).op);
            Deferred.doneUnsafe(entering, Effect.void);
            return planned.length === 1;
          },
        });
        const f = yield* nativeOmpOrchestration({
          target: scientAgentTarget,
          makeProcess: peer.makeProcess,
        });
        yield* f.run(({ send, waitFor, orchestrator }) =>
          Effect.gen(function* () {
            yield* send("/plan compare the two models");
            yield* Deferred.await(entering);
            yield* waitFor((p) => p.providerTurns.length === 1);
            if (joined) {
              yield* peer.emit([
                { type: "agent_start" },
                { type: "message_end", message: { role: "assistant", content: "Background step" } },
              ]);
              yield* waitFor((p) => p.messages.some((m) => m.text === "Background step"));
            }
            const { runs } = yield* orchestrator.getThreadProjection(f.threadId);
            yield* orchestrator.dispatch({
              type: "run.interrupt",
              commandId: CommandId.make("plan-stop"),
              threadId: f.threadId,
              runId: runs[0]!.id,
            });
            if (joined) {
              // The queued Stop reaches the agent while the joined work still runs.
              yield* Deferred.await(aborting);
              yield* peer.emit([{ type: "agent_end", messages: [], isTerminal: true }]);
            }
            const ended = yield* waitFor((p) => p.runs[0]?.status === "interrupted");
            assert.isTrue(ended.providerTurns[0]?.promptDropped);
            assert.deepEqual(planned, ["enter", "exit"]);
            assert.lengthOf(peer.state.prompts, 0);
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("plan-resume"),
              threadId: f.threadId,
              messageId: MessageId.make("plan-resume"),
              text: "Continue where you left off.",
              attachments: [],
              createdBy: "user",
              creationSource: "web",
              manualContinuationOfRunId: runs[0]!.id,
              dispatchMode: { type: "start_immediately" },
            });
            yield* waitFor((p) => p.providerTurns.some((t) => t.nativeAcceptance === "accepted"));
            assert.lengthOf(peer.state.prompts, 1);
            assert.include(String(peer.state.prompts[0]?.frame.message), "compare the two models");
            assert.equal(peer.state.shutdowns, 0);
          }),
        );
      }),
    ).pipe(Effect.provide(TestLayer)),
);

it.layer(TestLayer)("Scient Agent loop mode", (it) => {
  const notices = (events: ReadonlyArray<ProviderAdapterEvent>) =>
    events.flatMap((event) =>
      event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
        ? [event.turnItem.message]
        : [],
    );
  const loopShown = (shown: boolean) => (event: ProviderAdapterEvent) =>
    event.type === "provider_thread.updated" && (event.providerThread.loop != null) === shown;
  it.effect("follows the loop on the thread and says when the prompt was sent again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({}, scientAgentTarget);
        const running = (remaining: number) => ({
          type: "loop_updated",
          loop: { state: "running", limit: { kind: "iterations", initial: 2, remaining } },
        });
        yield* h.peer.emit([{ type: "command_output", text: "Loop mode enabled." }, running(2)]);
        const started = yield* h.until(loopShown(true));
        assert.deepEqual(
          started.type === "provider_thread.updated" && started.providerThread.loop,
          { remaining: 2 },
        );
        // The agent is idle and unsettled while it decides the next repeat: the turn stays open.
        h.peer.state.pendingAsyncWork = true;
        yield* h.peer.emit([
          { type: "agent_end", messages: [], isTerminal: true, yielded: true },
          {
            type: "prompt_result",
            id: h.peer.state.frames.find((frame) => frame.type === "prompt")?.id,
            agentInvoked: true,
            status: "completed",
            sessionSettled: false,
          },
          { type: "agent_start" },
        ]);
        yield* h.peer.emit([
          running(1),
          running(0),
          {
            type: "notice",
            source: "loop",
            level: "info",
            message: "Loop limit reached. Loop mode disabled.",
          },
          { type: "loop_updated", loop: null },
        ]);
        yield* h.until(loopShown(false));
        assert.deepEqual(notices(h.recorded), [
          "Loop: sent the prompt again, 1 more to go.",
          "Loop: sent the prompt again, for the last time.",
          "Loop ended: it reached its limit.",
        ]);
        // Scient's own notices say it, so the agent's "enabled" line stays out.
        assert.notInclude(JSON.stringify(h.recorded), "Loop mode enabled.");
        // The agent ended this loop itself, so Scient sends nothing.
        assert.lengthOf(h.peer.state.prompts, 1);
        h.peer.state.pendingAsyncWork = false;
        yield* h.peer.emit([
          { type: "agent_end", messages: [], isTerminal: true, yielded: true },
          { type: "session_settled" },
        ]);
        yield* h.until((event) => event.type === "turn.terminal");
        // One turn for the whole loop, ended after its last repeat.
        assert.lengthOf(
          h.recorded.filter((event) => event.type === "turn.terminal"),
          1,
        );
      }),
    ),
  );

  it.effect.each([
    { name: "the agent paused", state: "paused", notice: [] },
    { name: "a turn left without a prompt", state: "waiting", notice: [OMP_LOOP_NEEDS_PROMPT] },
  ])("ends a loop $name", ({ state, notice }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const ended = yield* Deferred.make<void>();
        const h = yield* harness(
          {
            holdReply: (frame) =>
              frame.message === OMP_LOOP_OFF_COMMAND
                ? Deferred.succeed(ended, undefined).pipe(Effect.asVoid)
                : Effect.void,
          },
          scientAgentTarget,
        );
        if (state === "paused") {
          yield* h.peer.emit([{ type: "loop_updated", loop: { state: "running" } }]);
          yield* h.until(loopShown(true));
          yield* h.peer.emit([{ type: "loop_updated", loop: { state } }]);
          yield* h.until(loopShown(false));
        } else {
          yield* h.peer.emit([{ type: "loop_updated", loop: { state } }]);
          yield* h.peer.finish();
          yield* h.until((event) => event.type === "turn.terminal");
        }
        yield* Deferred.await(ended);
        assert.lengthOf(h.peer.state.prompts, 2);
        assert.deepEqual(notices(h.recorded), notice);
      }),
    ),
  );

  it.effect("shows a loop's stop command without a credential in it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const secret = "opaque-fixture-credential-abcdefghijk";
        const h = yield* harness({ environment: { SYNTHETIC_API_KEY: secret } }, scientAgentTarget);
        yield* h.peer.emit([
          {
            type: "loop_updated",
            loop: { state: "running", condition: { command: `probe ${secret}`, until: true } },
          },
        ]);
        const shown = yield* h.until(loopShown(true));
        assert.deepEqual(shown.type === "provider_thread.updated" && shown.providerThread.loop, {
          condition: { command: "probe [REDACTED]", until: true },
        });
      }),
    ),
  );

  it.effect.each([
    { name: "ends the loop before the next message", cleanup: "ends" },
    { name: "retires the agent, message unsent, when the agent refuses", cleanup: "refused" },
    { name: "retires the agent, message unsent, when the loop is still on", cleanup: "ignored" },
    { name: "retires the agent on a Stop while the agent does not answer", cleanup: "silent" },
    { name: "retires the agent, message unsent, when the agent never answers", cleanup: "late" },
  ] as const)("after a failed cleanup $name", ({ cleanup }) =>
    Effect.scoped(
      Effect.gen(function* () {
        let ends = 0;
        let greetings = 0;
        let stopped = false;
        const greetedAgain = yield* Deferred.make<void>();
        const asked = yield* Deferred.make<void>();
        const isEnd = (frame: { readonly message?: unknown }) =>
          frame.message === OMP_LOOP_OFF_COMMAND;
        const h = yield* harness(
          {
            // The first `/loop off` is the cleanup that fails; the second is the guard's.
            commandError: (frame) =>
              isEnd(frame) && (++ends === 1 || cleanup === "refused")
                ? "The agent is busy."
                : undefined,
            silentReply: (frame) =>
              isEnd(frame) && ends === 2 && (cleanup === "silent" || cleanup === "late"),
            holdReply: (frame) =>
              Effect.gen(function* () {
                if (isEnd(frame) && ends === 2) {
                  if (cleanup === "ends") h.peer.state.loop = null;
                  if (cleanup === "silent") stopped = true;
                  yield* Deferred.succeed(asked, undefined);
                }
                if (frame.type === "prompt" && frame.message === "Hello" && ++greetings === 2)
                  yield* Deferred.succeed(greetedAgain, undefined);
              }),
          },
          scientAgentTarget,
        );
        h.peer.state.loop = { state: "paused" };
        yield* h.peer.emit([
          { type: "loop_updated", loop: { state: "running" } },
          { type: "loop_updated", loop: { state: "paused" } },
        ]);
        yield* h.peer.finish();
        yield* h.until((event) => event.type === "turn.terminal");
        const starting = yield* h
          .start(2, false, () => Effect.succeed(!stopped))
          .pipe(Effect.exit, Effect.forkChild);
        yield* Deferred.await(asked);
        // A recorded Stop is looked for once a second while the agent leaves the request open.
        if (cleanup === "silent") yield* TestClock.adjust("1 second");
        // Without a Stop the wait for the agent's answer runs out.
        if (cleanup === "late") yield* TestClock.adjust("10 seconds");
        const second = yield* Fiber.join(starting);
        const sent = () =>
          h.peer.state.frames.flatMap((frame) => (frame.type === "prompt" ? [frame.message] : []));
        if (cleanup === "ends") {
          assert.isTrue(Exit.isSuccess(second));
          yield* Deferred.await(greetedAgain);
          // The paused loop would have taken "Hello" as its prompt and repeated it.
          assert.deepEqual(sent(), ["Hello", OMP_LOOP_OFF_COMMAND, OMP_LOOP_OFF_COMMAND, "Hello"]);
          return;
        }
        assert.equal(Exit.isFailure(second), cleanup !== "silent");
        assert.deepEqual(sent(), ["Hello", OMP_LOOP_OFF_COMMAND, OMP_LOOP_OFF_COMMAND]);
        const ended = yield* h.until(
          (event) => event.type === "turn.terminal" && event.runOrdinal === 2,
        );
        assert.deepInclude(ended, {
          status: cleanup === "silent" ? "interrupted" : "failed",
          threadDisposition: "broken",
        });
      }),
    ),
  );

  it.effect("ends a loop that a refused /loop left waiting, before the next message", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let greetings = 0;
        const greetedAgain = yield* Deferred.make<void>();
        const h = yield* harness(
          {
            // The agent turns the loop on, then refuses the prompt that came with it.
            commandError: (frame) =>
              frame.message === "Hello" && greetings === 1
                ? "The skill could not be read."
                : undefined,
            holdReply: (frame) =>
              Effect.gen(function* () {
                if (frame.message === OMP_LOOP_OFF_COMMAND) h.peer.state.loop = null;
                if (frame.message !== "Hello") return;
                greetings++;
                if (greetings === 2) h.peer.state.loop = { state: "waiting" };
                if (greetings === 3) yield* Deferred.succeed(greetedAgain, undefined);
              }),
          },
          scientAgentTarget,
        );
        yield* h.peer.finish();
        yield* h.until((event) => event.type === "turn.terminal");
        yield* h.start(2).pipe(Effect.exit);
        yield* h.until((event) => event.type === "turn.terminal" && event.runOrdinal === 2);
        yield* h.start(3);
        yield* Deferred.await(greetedAgain);
        assert.deepEqual(
          h.peer.state.frames.flatMap((frame) => (frame.type === "prompt" ? [frame.message] : [])),
          ["Hello", "Hello", OMP_LOOP_OFF_COMMAND, "Hello"],
        );
        assert.isNull(h.peer.state.loop);
      }),
    ),
  );
});
