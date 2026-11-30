// @effect-diagnostics nodeBuiltinImport:off
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  DroidSettings,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type ChatAttachment,
  type ModelSelection,
} from "@t3tools/contracts";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as Duration from "effect/Duration";
import { TestClock } from "effect/testing";
import { scriptedDroid } from "../../provider/testUtils/scriptedDroid.ts";
import { ChildProcessSpawner } from "effect/process";
import * as ServerConfig from "../../config.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import type { McpCapability } from "../../mcp/McpInvocationContext.ts";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import {
  droidCustomModelId,
  makeDroidCustomModelsRuntimeFactory,
} from "../../provider/droid/DroidCustomModels.ts";
import type { ResolvedModelConnection } from "../../customModels.ts";
import {
  makeDroidAcpRuntime,
  type DroidAcpRuntimeFactory,
} from "../../provider/acp/DroidAcpSupport.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { makeDroidAdapterV2 } from "./DroidAdapterV2.ts";
import type { DroidControlClientFactory } from "../../provider/droid/DroidControl.ts";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeDroidSettings = Schema.decodeEffect(DroidSettings);
const decodeElicitationCapabilities = Schema.decodeUnknownSync(
  Schema.Struct({
    elicitation: Schema.Struct({ form: Schema.Record(Schema.String, Schema.Unknown) }),
  }),
);
const isDelayedModelWrite = Schema.is(
  Schema.Struct({ configId: Schema.Literal("model"), value: Schema.Literal("droid-other") }),
);
const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.optional(Schema.String),
      params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "scient-droid-v2-parity-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
  TestProviderHost.layer({ settings: DEFAULT_SERVER_SETTINGS, runBackgroundWork: false }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);
const mockAgentPath = NodeURL.fileURLToPath(
  new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
);
const withNativeContentReceipts = (content: Queue.Queue<string>): DroidAcpRuntimeFactory =>
  Effect.fn("DroidAdapterV2.test.nativeContentReceipts")(function* (input) {
    const native = yield* makeDroidAcpRuntime(input);
    return {
      ...native,
      getEvents: () =>
        native
          .getEvents()
          .pipe(
            Stream.tap((event) =>
              event._tag === "ContentDelta" ? Queue.offer(content, event.text) : Effect.void,
            ),
          ),
    };
  });
const harness = Effect.fnUntraced(function* (
  locked = false,
  truncated = false,
  approveSpec = false,
  capabilities?: ReadonlySet<McpCapability>,
  scenario?: {
    readonly body: string;
    readonly idleMillis?: number;
    readonly blockPromptWrite?: boolean;
    readonly liveClock?: boolean;
    /** Replaces the 5 s wait for Droid's report of a written setting. */
    readonly settleTimeout?: Duration.Input;
    readonly blockModelWrite?: boolean;
    readonly slowToolLogging?: boolean;
    readonly environment?: Record<string, string>;
    readonly model?: string;
    readonly options?: ModelSelection["options"];
    readonly makeRuntime?: DroidAcpRuntimeFactory;
    readonly sensitiveValues?: ReadonlyArray<string>;
    readonly onPeer?: (peer: Effect.Success<ReturnType<typeof scriptedDroid>>) => void;
    readonly makeControlClient?: DroidControlClientFactory;
    readonly beforeContinuationSettled?: () => Effect.Effect<void>;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const config = yield* ServerConfig.ServerConfig;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  if (scenario)
    yield* fs.remove(NodePath.join(config.stateDir, "watchdog-signal"), { force: true });
  const requestsPath = NodePath.join(config.stateDir, `requests-${yield* random.uuidV4()}.jsonl`);
  const argvLogPath = NodePath.join(config.stateDir, `argv-${yield* random.uuidV4()}.txt`);
  const binary = writeFakeCli({
    directory: config.stateDir,
    name: "droid",
    source: [
      'import { appendFileSync } from "node:fs";',
      'import { pathToFileURL } from "node:url";',
      `appendFileSync(${JSON.stringify(argvLogPath)}, process.argv.slice(2).join("\\t") + "\\n");`,
      `await import(pathToFileURL(${JSON.stringify(mockAgentPath)}).href);`,
    ].join("\n"),
  });
  const scenarioId = yield* random.uuidV4();
  const controlPath = NodePath.join(config.stateDir, `activity-control-${scenarioId}`);
  const pidsPath = NodePath.join(config.stateDir, `owned-pids-${scenarioId}`);
  const scripted = scenario
    ? yield* scriptedDroid(
        `fs.appendFileSync(${encodeJson(pidsPath)}, String(process.pid) + "\\n");\n` +
          scenario.body.replaceAll("__CONTROL_PATH__", encodeJson(controlPath)),
        scenario.environment,
      )
    : undefined;
  if (scripted) scenario?.onPeer?.(scripted);
  const instanceId = ProviderInstanceId.make("droid-v2-test");
  const threadId = ThreadId.make("droid-v2-thread");
  const modelSelection = {
    instanceId,
    model: scenario?.model ?? (scripted ? "droid-native" : "default"),
    ...(scenario?.options === undefined ? {} : { options: scenario.options }),
  };
  const runtimePolicy = {
    cwd: config.stateDir,
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
  };
  if (capabilities !== undefined) {
    yield* mcpSessions.set({
      environmentId: EnvironmentId.make("droid-awareness"),
      threadId,
      providerSessionId: "droid-awareness",
      providerInstanceId: instanceId,
      endpoint: "http://127.0.0.1:43123/mcp",
      authorizationHeader: "Bearer synthetic-droid-awareness",
      capabilities,
      connectors: [],
    });
    yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
  }
  let promptWriter: Fiber.Fiber<unknown, unknown> | undefined;
  const writeBlocked = yield* Deferred.make<void>();
  const writeCancelled = yield* Deferred.make<void>();
  const releaseWrite = yield* Deferred.make<void>();
  const nativeTerminated = yield* Deferred.make<void>();
  const toolLogBlocked = yield* Deferred.make<void>();
  const releaseToolLog = yield* Deferred.make<void>();
  const rejectedAuthentication: string[] = [];
  const continuations =
    yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
  // An event is recorded inside its decoded batch, and a Steer is refused until that ends.
  let openBatches = 0;
  const batchWaiters = new Set<() => void>();
  const trackBatch = (phase: "begin" | "end" | "failed") =>
    Effect.sync(() => {
      openBatches = Math.max(0, openBatches + (phase === "begin" ? 1 : -1));
      if (openBatches > 0) return;
      for (const wake of batchWaiters) wake();
      batchWaiters.clear();
    });
  const adapter = yield* makeDroidAdapterV2({
    instanceId,
    settings: yield* decodeDroidSettings({
      enabled: true,
      binaryPath: scripted?.binaryPath ?? binary,
    }),
    environment: {
      PATH: (yield* HostProcess.Environment).PATH,
      ...(scenario?.idleMillis === undefined
        ? {}
        : { SCIENT_DROID_TURN_IDLE_TIMEOUT_MS: String(scenario.idleMillis) }),
      T3_ACP_DROID_AUTONOMY: "normal",
      T3_ACP_DROID_EMPTY_CONFIG_RESPONSE: "1",
      T3_ACP_DROID_ASYNC_CONFIG_REFRESH: "1",
      T3_ACP_REQUEST_LOG_PATH: requestsPath,
      ...scenario?.environment,
      ...(approveSpec
        ? { T3_ACP_EMIT_TOOL_CALLS: "1", T3_ACP_PERMISSION_TITLE: "Approve Spec" }
        : {}),
      ...(locked ? { T3_ACP_DROID_AUTONOMY_LOCKED: "1" } : {}),
    },
    sensitiveEnvironmentValues: scenario?.sensitiveValues ?? [],
    makeRuntime: (input) =>
      (scenario?.makeRuntime ?? makeDroidAcpRuntime)({
        ...input,
        // Teardown sleeps this whole grace after SIGTERM (1 s by default).
        processGroupTerminationGrace: "100 millis",
        ...(input.onDecodedBatch === undefined
          ? {}
          : {
              onDecodedBatch: (phase) =>
                phase === "begin"
                  ? trackBatch(phase).pipe(Effect.andThen(input.onDecodedBatch!(phase)))
                  : input.onDecodedBatch!(phase).pipe(Effect.ensuring(trackBatch(phase))),
            }),
        ...(scenario?.settleTimeout === undefined
          ? {}
          : { configOptionSettleTimeout: scenario.settleTimeout }),
        onTermination: (error) =>
          (input.onTermination?.(error) ?? Effect.void).pipe(
            Effect.andThen(Deferred.succeed(nativeTerminated, undefined)),
          ),
        ...(scenario?.slowToolLogging
          ? {
              protocolLogging: {
                ...input.protocolLogging,
                // Incoming frames are no longer logged by default; this stall needs them.
                logIncoming: true,
                logger: (event) =>
                  event.direction === "incoming" &&
                  event.stage === "raw" &&
                  typeof event.payload === "string" &&
                  event.payload.includes('"tool_call"')
                    ? Deferred.succeed(toolLogBlocked, undefined).pipe(
                        Effect.andThen(Deferred.await(releaseToolLog)),
                      )
                    : (input.protocolLogging?.logger?.(event) ?? Effect.void),
              },
            }
          : {}),
        requestLogger: (event) => {
          const prompt = event.status === "started" && event.method === "session/prompt";
          const block =
            (prompt && scenario?.blockPromptWrite) ||
            (scenario?.blockModelWrite &&
              event.status === "started" &&
              event.method === "session/set_config_option" &&
              isDelayedModelWrite(event.payload));
          const log = block
            ? Deferred.succeed(writeBlocked, undefined).pipe(
                Effect.andThen(Deferred.await(releaseWrite)),
                Effect.onInterrupt(() => Deferred.succeed(writeCancelled, undefined)),
              )
            : (input.requestLogger?.(event) ?? Effect.void);
          return prompt
            ? Effect.withFiber((writer) => {
                promptWriter = writer;
                return log;
              })
            : log;
        },
      }).pipe(
        Effect.map((native) => {
          const runtime =
            scenario && !scenario.liveClock && native.terminateProcessGroup
              ? {
                  ...native,
                  terminateProcessGroup: TestClock.withLive(native.terminateProcessGroup),
                }
              : native;
          return truncated
            ? {
                ...runtime,
                prompt: (request, dispatch) =>
                  runtime
                    .prompt(request, dispatch)
                    .pipe(Effect.as({ stopReason: "max_tokens" as const })),
              }
            : runtime;
        }),
      ),
    childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
    selfInvocation: yield* resolveSelfInvocation(),
    onAuthenticationRejected: (message) =>
      Effect.sync(() => {
        rejectedAuthentication.push(message);
      }),
    ...(scenario?.makeControlClient ? { makeControlClient: scenario.makeControlClient } : {}),
    ...(scenario?.beforeContinuationSettled
      ? { testHooks: { beforeContinuationSettled: scenario.beforeContinuationSettled } }
      : {}),
    continuationRequests: {
      offer: (request) => Queue.offer(continuations, request).pipe(Effect.asVoid),
    },
  });
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("droid-v2-session"),
    modelSelection,
    runtimePolicy,
  });
  let providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
  const now = yield* DateTime.now;
  const appThread: OrchestrationV2AppThread = {
    id: threadId,
    projectId: ProjectId.make("droid-v2-project"),
    title: "Droid parity",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: instanceId,
    modelSelection,
    runtimeMode: "approval-required",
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
  const recorded: ProviderAdapter.ProviderAdapterV2Event[] = [];
  const queue = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  // Every recorded event, for waits that subscribe before reading `recorded`.
  const recordedEvents = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  yield* runtime.events.pipe(
    Stream.runForEach((event) =>
      Effect.sync(() => recorded.push(event)).pipe(
        Effect.andThen(Queue.offer(queue, event)),
        Effect.andThen(PubSub.publish(recordedEvents, event)),
      ),
    ),
    Effect.forkScoped,
  );
  const send = (
    ordinal: number,
    mode: ProviderAdapter.ProviderAdapterV2RuntimePolicy["runtimeMode"],
    interactionMode: "default" | "plan" = "default",
    text = "Say hello",
    model = modelSelection.model,
    attachments: ReadonlyArray<ChatAttachment> = [],
    options: ModelSelection["options"] = undefined,
    authoritativeRunId = RunId.make(`droid-run-${ordinal}`),
  ) =>
    runtime.startTurn({
      appThread,
      threadId,
      providerThread,
      modelSelection: { instanceId, model, ...(options === undefined ? {} : { options }) },
      runtimePolicy: { ...runtimePolicy, runtimeMode: mode, interactionMode },
      runId: authoritativeRunId,
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId: RunAttemptId.make(`droid-attempt-${ordinal}`),
      rootNodeId: NodeId.make(`droid-root-${ordinal}`),
      message: {
        messageId: MessageId.make(`droid-message-${ordinal}`),
        text,
        attachments: [...attachments],
        createdBy: "user",
        creationSource: "web",
      },
    });
  /** The run Scient starts when Droid works on after a turn, as the orchestrator starts it. */
  const continueTurn = (ordinal: number) =>
    runtime.startTurn({
      appThread,
      threadId,
      providerThread,
      modelSelection,
      runtimePolicy: { ...runtimePolicy, runtimeMode: "full-access" },
      runId: RunId.make(`droid-run-${ordinal}`),
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId: RunAttemptId.make(`droid-attempt-${ordinal}`),
      rootNodeId: NodeId.make(`droid-root-${ordinal}`),
      message: {
        messageId: MessageId.make(`droid-message-${ordinal}`),
        text: "Background work finished.",
        attachments: [],
        createdBy: "agent",
        creationSource: "provider",
      },
    });
  const terminal = Effect.gen(function* () {
    while (true) {
      const event = yield* Queue.take(queue);
      if (event.type === "turn.terminal") return event;
    }
  });
  const approval = Effect.gen(function* () {
    while (true) {
      const event = yield* Queue.take(queue);
      if (event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending")
        return event.runtimeRequest;
      if (event.type === "turn.terminal")
        return yield* Effect.die("The specification was approved without user permission");
    }
  });
  const requests = () =>
    NodeFS.readFileSync(requestsPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => decodeRequest(line));
  return {
    adapter,
    observed: recorded,
    nativeTerminated: Deferred.await(nativeTerminated),
    nativePid: fs
      .readFileString(NodePath.join(config.stateDir, "droid-watchdog-pid"))
      .pipe(Effect.map(Number)),
    signalActivity: fs.writeFileString(NodePath.join(config.stateDir, "watchdog-signal"), "reset"),
    nativeRequests: scripted?.readLog,
    ready: Effect.gen(function* () {
      while (true) {
        const event = yield* Queue.take(queue);
        if (event.type === "message.updated" && event.message.text.includes("watchdog-ready"))
          return;
        if (event.type === "turn.terminal") return yield* Effect.die("Turn ended before readiness");
      }
    }),
    waitForMessage: (text: string) =>
      Effect.gen(function* () {
        while (true) {
          const event = yield* Queue.take(queue);
          if (event.type === "message.updated" && event.message.text.includes(text)) return;
          if (event.type === "turn.terminal")
            return yield* Effect.die("Turn ended before readiness");
        }
      }),
    toolLogBlocked,
    releaseToolLog,
    rejectedAuthentication,
    arguments: () => NodeFS.readFileSync(argvLogPath, "utf8").trimEnd().split("\t"),
    send,
    continueTurn,
    continuations,
    terminal,
    requests,
    recorded,
    recordedEvents,
    approval,
    runtime,
    readLog: scripted?.readLog,
    ownedPids: () => NodeFS.readFileSync(pidsPath, "utf8").trim().split("\n").map(Number),
    providerThread,
    writeBlocked,
    promptWriterDone: Effect.suspend(() =>
      promptWriter === undefined
        ? Effect.die("No native prompt writer started")
        : Fiber.await(promptWriter).pipe(Effect.asVoid),
    ),
    writeCancelled,
    releaseWrite,
    signal: (value: string) => {
      const nextControlPath = `${controlPath}.next`;
      return fs
        .writeFileString(nextControlPath, value)
        .pipe(Effect.andThen(fs.rename(nextControlPath, controlPath)));
    },
    /** Waits until no decoded batch is open, such as the one that carried a recorded event. */
    batchesClosed: Effect.callback<void>((resume) => {
      if (openBatches === 0) return resume(Effect.void);
      const wake = () => resume(Effect.void);
      batchWaiters.add(wake);
      return Effect.sync(() => batchWaiters.delete(wake));
    }),
    useProviderThread: (next: OrchestrationV2ProviderThread) => {
      providerThread = next;
    },
  };
});

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.layer(testLayer, { excludeTestServices: true })("DroidAdapterV2", (it) => {
  it.effect("never opens Droid's session for rewind when its own process may still hold it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let controlOpened = false;
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt(message) { reply(message, { stopReason: "end_turn" }); }`,
          liveClock: true,
          makeRuntime: (input) =>
            makeDroidAcpRuntime(input).pipe(
              Effect.map((native) => ({
                ...native,
                terminateProcessGroup: Effect.fail(
                  new AcpSessionRuntime.AcpProcessGroupTerminationError({
                    detail: "still running",
                  }),
                ),
              })),
            ),
          makeControlClient: async () => {
            controlOpened = true;
            throw new Error("Rewind must not open a second owner.");
          },
        });
        yield* h.send(1, "full-access");
        yield* h.terminal;
        const turn: OrchestrationV2ProviderTurn = {
          id: ProviderTurnId.make("droid-turn-1"),
          providerThreadId: h.providerThread.id,
          nodeId: NodeId.make("droid-root-1"),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 1,
          status: "completed",
          nativeAcceptance: "accepted",
          startedAt: null,
          completedAt: null,
        };

        const exit = yield* h.runtime
          .rollbackThread({
            providerThread: h.providerThread,
            providerThreadTurns: [turn],
            target: {
              type: "provider_turn",
              checkpointId: CheckpointId.make("droid-checkpoint-1"),
              appRunOrdinal: 1,
              providerTurn: turn,
            },
          })
          .pipe(Effect.exit);

        assert.isTrue(Exit.isFailure(exit));
        assert.isFalse(controlOpened);
      }),
    ),
  );
  it.effect("rewinds in a forked Droid session, after releasing its own process", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let ownedPids: () => ReadonlyArray<number> = () => [];
        let liveWhenControlOpened: ReadonlyArray<number> | undefined;
        const rewoundBefore: Array<string> = [];
        const prompt = (id: string, text: string) => ({
          id,
          role: "user",
          content: [{ type: "text", text }],
        });
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt(message) { reply(message, { stopReason: "end_turn" }); }`,
          liveClock: true,
          makeControlClient: async (input) => {
            liveWhenControlOpened = ownedPids().filter(isAlive);
            assert.equal(input.sessionId, "scripted");
            return {
              messages: [
                {
                  id: "context-1",
                  role: "user",
                  content: [{ type: "text", text: "<system-reminder>tools" }],
                },
                prompt("droid-1", "Remember ALPHA"),
                { id: "hook-record", role: "user", content: [] },
                prompt("droid-2", "Remember BRAVO"),
              ],
              close: async () => undefined,
              listSkills: async () => ({ skills: [] }),
              listMcpServers: async () => ({ servers: [] }),
              setSkillDisabled: async () => undefined,
              rewindBefore: async (messageId) => {
                rewoundBefore.push(messageId);
                return { newSessionId: "droid-rewound" };
              },
            };
          },
        });
        ownedPids = h.ownedPids;
        yield* h.send(1, "full-access", "default", "Remember ALPHA");
        yield* h.terminal;
        yield* h.send(2, "full-access", "default", "Remember BRAVO");
        yield* h.terminal;
        const turn = (ordinal: number): OrchestrationV2ProviderTurn => ({
          id: ProviderTurnId.make(`droid-turn-${ordinal}`),
          providerThreadId: h.providerThread.id,
          nodeId: NodeId.make(`droid-root-${ordinal}`),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal,
          status: "completed",
          nativeAcceptance: "accepted",
          startedAt: null,
          completedAt: null,
        });

        const rolledBack = yield* h.runtime.rollbackThread({
          providerThread: h.providerThread,
          providerThreadTurns: [turn(1), turn(2)],
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("droid-checkpoint-1"),
            appRunOrdinal: 1,
            providerTurn: turn(1),
            message: { role: "user", text: "Remember ALPHA", attachments: [] },
          },
        });

        // Droid writes to a session it loads: no ACP process may still hold it.
        assert.deepEqual(liveWhenControlOpened, []);
        assert.deepEqual(rewoundBefore, ["droid-2"]);
        assert.equal(rolledBack.providerThread.nativeThreadRef?.nativeId, "droid-rewound");
        h.useProviderThread(rolledBack.providerThread);
        yield* h.send(3, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        const loaded = (yield* h.readLog!())
          .filter((message) => message.method === "session/load")
          .map((message) => message.params?.sessionId);
        assert.equal(loaded.at(-1), "droid-rewound");
      }),
    ),
  );
  it.effect("accepts for the session with allow-once when Droid offers no allow-always", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `async function onPrompt(message) {
        await request("session/request_permission", {
          toolCall: { toolCallId: "edit", title: "Edit file", kind: "edit", status: "pending" },
          options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, {optionId: "no", name: "Decline", kind: "reject_once"}],
        });
        reply(message, {stopReason: "end_turn"});
      }`,
        });
        yield* h.send(1, "approval-required");
        const approval = yield* h.approval;
        yield* h.runtime.respondToRuntimeRequest({
          requestId: approval.id,
          decision: "acceptForSession",
        });
        assert.equal((yield* h.terminal).status, "completed");
        assert.deepEqual(
          (yield* h.readLog!())
            .filter((message) => message.result?.outcome)
            .map((message) => message.result?.outcome),
          [{ outcome: "selected", optionId: "once" }],
        );
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );
  it.effect("advertises and completes standard ACP form elicitation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `async function onPrompt(message) {
        await request("elicitation/create", { mode: "form", message: "Which scope should Droid use?", requestedSchema: {
          type: "object", properties: { scope: {type: "string", title: "Scope", oneOf: [{const: "workspace", title: "Workspace"}, {const: "session", title: "Session"}]}}, required: ["scope"],
        }});
        reply(message, {stopReason: "end_turn"});
      }`,
        });
        yield* h.send(1, "full-access");
        const question = yield* h.approval;
        assert.equal(question.kind, "user_input");
        const item = h.recorded.find(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "user_input_request",
        );
        if (item?.type !== "turn_item.updated" || item.turnItem.type !== "user_input_request")
          return yield* Effect.die("Missing native question card");
        assert.deepEqual(item.turnItem.questions, [
          {
            id: "scope",
            header: "Scope",
            question: "Which scope should Droid use?",
            options: [
              { label: "Workspace", description: "Workspace", value: "workspace" },
              { label: "Session", description: "Session", value: "session" },
            ],
            allowCustomAnswer: false,
          },
        ]);
        yield* h.runtime.respondToRuntimeRequest({
          requestId: question.id,
          decision: "accept",
          answers: { scope: "workspace" },
        });
        assert.equal((yield* h.terminal).status, "completed");
        const log = yield* h.readLog!();
        const initialize = log.find((message) => message.method === "initialize");
        assert.deepNestedInclude(initialize?.params, { "clientCapabilities.elicitation.form": {} });
        assert.deepEqual(
          log
            .filter((message) => message.result && !message.method)
            .map((message) => message.result),
          [{ action: "accept", content: { scope: "workspace" } }],
        );
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );
  it.effect.each(
    [false, true].map((granted) => ({
      caseTitle: `delivers capability-scoped Scient awareness in native Droid system prompt with grants ${granted}`,
      granted,
    })),
  )("$caseTitle", ({ granted }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const capabilities = granted
          ? new Set<McpCapability>(["preview", "documents:build", "skills:read"])
          : undefined;
        const h = yield* harness(false, false, false, capabilities);
        yield* h.send(1, "approval-required");
        assert.equal((yield* h.terminal).status, "completed");
        const args = h.arguments();
        const prompt = args[args.indexOf("--append-system-prompt") + 1];
        assert.equal((prompt ?? "").includes("preview_status"), granted);
        assert.equal((prompt ?? "").includes("scient_pdf_build"), granted);
        assert.notInclude(prompt ?? "", "device_list");
      }),
    ),
  );
  it.effect("requires explicit specification approval in full access", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, true);
        yield* h.send(1, "full-access");
        const request = yield* h.approval;
        assert.equal(request.status, "pending");
        yield* h.runtime.respondToRuntimeRequest({ requestId: request.id, decision: "accept" });
        assert.equal((yield* h.terminal).status, "completed");
      }),
    ),
  );
  it.effect("keeps token-budget truncation successful and persists its notice", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, true);
        yield* h.send(1, "approval-required");
        assert.equal((yield* h.terminal).status, "completed");
        assert.isTrue(
          h.recorded.some(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "notification" &&
              event.turnItem.source.kind === "output_truncated" &&
              event.turnItem.source.stopReason === "max_tokens",
          ),
        );
      }),
    ),
  );
  it.effect("confirms native autonomy on consecutive mode changes and plan entry", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        for (const [ordinal, mode, interaction] of [
          [1, "full-access", "default"],
          [2, "approval-required", "default"],
          [3, "full-access", "plan"],
        ] as const) {
          yield* h.send(ordinal, mode, interaction);
          assert.equal((yield* h.terminal).status, "completed");
        }
        const writes = h
          .requests()
          .filter(
            (request) =>
              request.method === "session/set_config_option" &&
              request.params?.configId === "autonomy_level",
          );
        assert.deepEqual(
          writes.map((request) => request.params?.value),
          ["auto-high", "normal", "spec"],
        );
        assert.equal(
          h.requests().filter((request) => request.method === "session/prompt").length,
          3,
        );
        assert.isFalse(h.requests().some((request) => request.method === "session/set_mode"));
      }),
    ),
  );
  it.effect("refuses delivery when Droid acknowledges an autonomy write without applying it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(true);
        const result = yield* Effect.result(h.send(1, "full-access"));
        assert.equal(result._tag, "Failure");
        assert.isFalse(h.requests().some((request) => request.method === "session/prompt"));
      }),
    ),
  );
});

const livePause = (millis = 10) => TestClock.withLive(Effect.sleep(millis));
const untilRecorded = (
  h: Effect.Success<ReturnType<typeof harness>>,
  predicate: (event: ProviderAdapter.ProviderAdapterV2Event) => boolean,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      // Subscribe first: an event recorded after the check still arrives.
      const events = yield* PubSub.subscribe(h.recordedEvents);
      if (h.recorded.some(predicate)) return;
      while (!predicate(yield* PubSub.take(events)));
    }),
  );
const terminals = (h: Effect.Success<ReturnType<typeof harness>>) =>
  h.recorded.filter((event) => event.type === "turn.terminal");
const announced = (event: ProviderAdapter.ProviderAdapterV2Event) =>
  event.type === "turn_item.updated" ||
  (event.type === "message.updated" &&
    event.message.role === "assistant" &&
    event.message.text.length > 0);

const nativeTasks = (h: Effect.Success<ReturnType<typeof harness>>) =>
  h.recorded.flatMap((event) => (event.type === "subagent.updated" ? [event.subagent] : []));
const nativeTools = (h: Effect.Success<ReturnType<typeof harness>>) =>
  h.recorded.flatMap((event) =>
    event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
      ? [event.turnItem]
      : [],
  );
const taskPeerHelpers = `
const task = (id, description) => update({ sessionUpdate: "tool_call", toolCallId: id, title: "Task", kind: "other", status: "pending", rawInput: { subagent_type: "explorer", description, prompt: "Audit it.", await: true } });
const result = (id, status, text) => update({ sessionUpdate: "tool_call_update", toolCallId: id, status, rawOutput: { text }, content: [{ type: "content", content: { type: "text", text } }] });
const wait = (id, taskId, block, timeout) => update({ sessionUpdate: "tool_call", toolCallId: id, title: "TaskOutput", kind: "other", status: "pending", rawInput: { task_id: taskId, block, ...(timeout === undefined ? {} : { timeout }) } });
`;

/** Droid 1.2.0: a background Task's call stays open past its turn, then Droid works on. */
const backgroundTaskBody = `let answering;
// Carries no output; its projection shows the updates before it were handled.
const mark = (title) => update({ sessionUpdate: "session_info_update", title });
function onPrompt(message) {
  if (state.prompts > 1) {
    if (process.env.ANSWER_IN_SECOND_PROMPT !== "1") return reply(message, { stopReason: "end_turn" });
    answering = message;
    return update({ sessionUpdate: "tool_call", toolCallId: "look", title: "Read", kind: "read", status: "in_progress", rawInput: { path: "notes.md" } });
  }
  update({ sessionUpdate: "tool_call", toolCallId: "task", title: "Task", kind: "other", status: "pending", rawInput: { subagent_type: "worker", description: "Sleep", prompt: "Sleep, then report." } });
  update({ sessionUpdate: "tool_call_update", toolCallId: "task", status: "in_progress", rawOutput: { text: "Running in background" } });
  if (process.env.SECOND_BACKGROUND === "1") {
    update({ sessionUpdate: "tool_call", toolCallId: "task-2", title: "Task", kind: "other", status: "pending", rawInput: { subagent_type: "worker", description: "Watch", prompt: "Watch the logs." } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "task-2", status: "in_progress", rawOutput: { text: "Running in background" } });
  }
  reply(message, { stopReason: "end_turn" });
  let previous = "";
  setInterval(() => {
    if (!fs.existsSync(__CONTROL_PATH__)) return;
    const next = fs.readFileSync(__CONTROL_PATH__, "utf8");
    if (next === previous) return;
    previous = next;
    if (next === "finished") {
      update({ sessionUpdate: "tool_call_update", toolCallId: "task", status: "completed", rawOutput: { text: "Slept." } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The background task finished." } });
      if (answering) {
        update({ sessionUpdate: "tool_call_update", toolCallId: "look", status: "completed", rawOutput: { text: "notes" } });
        return reply(answering, { stopReason: "end_turn" });
      }
      update({ sessionUpdate: "tool_call", toolCallId: "check", title: "Execute", kind: "execute", status: "pending", rawInput: { command: "sleep 90" } });
      mark("finished");
    } else if (next === "progress") {
      update({ sessionUpdate: "tool_call_update", toolCallId: "check", content: [{ type: "content", content: { type: "text", text: "still sleeping" } }] });
      mark("progress");
    } else if (next === "die") {
      process.exit(7);
    } else if (next === "ask") {
      request("session/request_permission", {
        toolCall: { toolCallId: "edit", title: "Edit file", kind: "edit", status: "pending" },
        options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "no", name: "Decline", kind: "reject_once" }],
      }).then(() => {
        update({ sessionUpdate: "tool_call_update", toolCallId: "edit", status: "completed", rawOutput: { text: "edited" } });
        update({ sessionUpdate: "tool_call_update", toolCallId: "task", status: "completed", rawOutput: { text: "Slept." } });
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Edited." } });
      });
    } else if (next === "checked") {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " Checked." } });
      update({ sessionUpdate: "tool_call_update", toolCallId: "check", status: "completed", rawOutput: { text: "done" } });
      mark("checked");
    }
  }, 5);
}`;

const silentBody = `function onPrompt(message) {
  if (message.params.prompt.some(block => block.text?.includes("recover"))) return reply(message, { stopReason: "end_turn" });
  update({ sessionUpdate: "tool_call", toolCallId: "read", title: "Read file", kind: "read", status: "in_progress", rawInput: { path: "file.txt" }, rawOutput: { text: "Partial tool output." } });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Partial work." } });
}`;

it.layer(testLayer)("Droid native inactivity supervision", (it) => {
  it.effect(
    "fails a silent live peer once, retains partial output and recovers the next prompt",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            body: silentBody,
            idleMillis: 300,
          });
          yield* h.send(1, "full-access");
          yield* untilRecorded(
            h,
            (event) => event.type === "message.updated" && event.message.text === "Partial work.",
          );
          yield* h.batchesClosed;
          yield* TestClock.adjust(350);
          const failed = yield* h.terminal;
          assert.equal(failed.status, "failed");
          assert.include(failed.failure?.message ?? "", "idle timeout (300ms)");
          assert.throws(() => process.kill(h.ownedPids()[0]!, 0), /ESRCH/);
          assert.isTrue(
            h.recorded.some(
              (event) => event.type === "message.updated" && event.message.text === "Partial work.",
            ),
          );
          const tool = h.recorded.findLast(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === "read",
          );
          assert.equal(
            tool?.type === "turn_item.updated" ? tool.turnItem.status : undefined,
            "failed",
          );
          yield* h.send(2, "full-access", "default", "recover");
          assert.equal((yield* h.terminal).status, "completed");
          yield* TestClock.adjust("2 hours");
          yield* h.promptWriterDone;
          yield* h.batchesClosed;
          assert.deepEqual(
            terminals(h).map((event) => event.status),
            ["failed", "completed"],
          );
          assert.equal(
            (yield* h.readLog!()).filter((message) => message.method === "session/prompt").length,
            2,
          );
        }),
      ),
  );
  it.effect(
    "active native updates reset the deadline and idle time before a new prompt does not count",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const content = yield* Queue.unbounded<string>();
          const h = yield* harness(false, false, false, undefined, {
            body: `function onPrompt() {
          let previous = "";
          setInterval(() => {
            if (!fs.existsSync(__CONTROL_PATH__)) return;
            const next = fs.readFileSync(__CONTROL_PATH__, "utf8");
            if (next === previous) return;
            previous = next;
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: next } });
          }, 5);
        }`,
            idleMillis: 300,
            makeRuntime: withNativeContentReceipts(content),
          });
          yield* TestClock.adjust("2 hours");
          yield* h.send(1, "full-access");
          for (const pulse of ["one", "two", "three", "four", "five"]) {
            yield* h.signal(pulse);
            assert.equal(yield* Queue.take(content), pulse);
            // Native activity precedes the controlled clock's coalesced publication.
            yield* TestClock.adjust(250);
            yield* untilRecorded(
              h,
              (event) => event.type === "message.updated" && event.message.text.endsWith(pulse),
            );
            assert.lengthOf(terminals(h), 0);
          }
          yield* TestClock.adjust(100);
          assert.equal((yield* h.terminal).status, "failed");
          assert.lengthOf(terminals(h), 1);
        }),
      ),
  );
  it.effect.each(
    (["approval", "question"] as const).map((kind) => ({
      caseTitle: `pauses for a native ${kind} and gives a full window after the answer`,
      kind,
    })),
  )("$caseTitle", ({ kind }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const body =
          kind === "approval"
            ? `async function onPrompt() { await request("session/request_permission", {
              toolCall: { toolCallId: "edit", title: "Edit file", kind: "edit", status: "pending" },
              options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
            }); update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answered." } }); }`
            : `async function onPrompt() { await request("session/elicitation", {
              mode: "form", message: "Choose", requestedSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] },
            }); update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answered." } }); }`;
        const h = yield* harness(false, false, false, undefined, { body, idleMillis: 300 });
        yield* h.send(1, "approval-required");
        const request = yield* h.approval;
        yield* TestClock.adjust("2 hours");
        assert.lengthOf(terminals(h), 0);
        yield* h.runtime.respondToRuntimeRequest({
          requestId: request.id,
          ...(kind === "approval"
            ? { decision: "accept" as const }
            : { answers: { answer: "yes" } }),
        });
        yield* untilRecorded(
          h,
          (event) => event.type === "message.updated" && event.message.text === "Answered.",
        );
        yield* TestClock.adjust(250);
        assert.lengthOf(terminals(h), 0);
        yield* TestClock.adjust(100);
        assert.equal((yield* h.terminal).status, "failed");
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );
  it.effect.each(
    [
      {
        name: "Task named only by title",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "task",
          title: "Task",
          kind: "other",
          status: "pending",
        },
        quiet: "11 minutes",
        failAfter: "50 minutes",
        window: "60m",
      },
      {
        name: "Task named only by input",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "task",
          title: "Anything",
          kind: "other",
          status: "pending",
          rawInput: { subagent_type: "worker" },
        },
        quiet: "11 minutes",
        failAfter: "50 minutes",
        window: "60m",
      },
      {
        name: "ordinary Read call",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "read",
          title: "Read file",
          kind: "read",
          status: "pending",
          rawInput: {},
        },
        quiet: "570 seconds",
        failAfter: "1 minute",
        window: "10m",
      },
      {
        name: "untitled call",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "other",
          kind: "other",
          status: "pending",
        },
        quiet: "570 seconds",
        failAfter: "1 minute",
        window: "10m",
      },
      {
        name: "silent ordinary turn",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "On it." } },
        quiet: "570 seconds",
        failAfter: "1 minute",
        window: "10m",
      },
      {
        name: "announced wait",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "wait",
          title: "TaskOutput",
          kind: "other",
          status: "pending",
          rawInput: { task_id: "earlier", block: true, timeout: 600000 },
        },
        quiet: "630 seconds",
        failAfter: "1 minute",
        window: "11m",
      },
      {
        name: "unbounded announced wait",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "wait",
          title: "TaskOutput",
          kind: "other",
          status: "pending",
          rawInput: { task_id: "earlier", block: true },
        },
        quiet: "11 minutes",
        failAfter: "50 minutes",
        window: "60m",
      },
    ].map((scenario) => ({ caseTitle: `allows a finite window for ${scenario.name}`, scenario })),
  )("$caseTitle", ({ scenario }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt() { update(${encodeJson(scenario.update)}); }`,
        });
        yield* h.send(1, "full-access");
        yield* untilRecorded(h, announced);
        yield* TestClock.adjust(scenario.quiet as Duration.Input);
        assert.lengthOf(terminals(h), 0);
        yield* TestClock.adjust(scenario.failAfter as Duration.Input);
        const failed = yield* h.terminal;
        assert.equal(failed.status, "failed");
        assert.include(failed.failure?.message ?? "", `idle timeout (${scenario.window})`);
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );
  it.effect("keeps a launched background Task's allowance until TaskOutput reports its end", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt() {
          update({ sessionUpdate: "tool_call", toolCallId: "task", title: "Task", kind: "other", status: "pending", rawInput: { subagent_type: "worker" } });
          update({ sessionUpdate: "tool_call_update", toolCallId: "task", status: "completed", rawOutput: { text: "Task launched in background.\\ntask_id: native-task" } });
          const timer = setInterval(() => {
            if (!fs.existsSync(__CONTROL_PATH__)) return;
            clearInterval(timer);
            update({ sessionUpdate: "tool_call", toolCallId: "result", title: "TaskOutput", kind: "other", status: "completed", rawInput: { task_id: "native-task", block: false }, rawOutput: { text: "Status: completed" } });
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Background finished." } });
          }, 5);
        }`,
        });
        yield* h.send(1, "full-access");
        yield* untilRecorded(
          h,
          (event) =>
            event.type === "subagent.updated" &&
            event.subagent.status === "running" &&
            event.subagent.result?.startsWith("Running in the background.") === true,
        );
        yield* TestClock.adjust("11 minutes");
        assert.lengthOf(terminals(h), 0);
        yield* h.signal("finished");
        yield* untilRecorded(
          h,
          (event) =>
            event.type === "message.updated" && event.message.text === "Background finished.",
        );
        yield* TestClock.adjust("570 seconds");
        assert.lengthOf(terminals(h), 0);
        yield* TestClock.adjust("1 minute");
        const failed = yield* h.terminal;
        assert.equal(failed.status, "failed");
        assert.include(failed.failure?.message ?? "", "idle timeout (10m)");
        assert.notInclude(failed.failure?.message ?? "", "subagent");
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );
  it.effect.each(
    (["after its turn", "after a later turn", "while another runs on"] as const).map((when) => ({
      caseTitle: `follows a Droid 1.2.0 background Task that ends ${when} into the work Droid starts`,
      later: when === "after a later turn",
      second: when === "while another runs on",
    })),
  )("$caseTitle", ({ later, second }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: backgroundTaskBody,
          ...(second ? { environment: { SECOND_BACKGROUND: "1" } } : {}),
        });
        const latest = (nativeId: string) =>
          nativeTasks(h).findLast((task) => task.nativeTaskRef?.nativeId === nativeId);
        const checkTool = (done: boolean) => (event: ProviderAdapter.ProviderAdapterV2Event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === "check" &&
          (event.turnItem.status === "completed") === done;
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        const launched = latest("task");
        assert.equal(launched?.status, "running");
        if (later) {
          yield* h.send(2, "full-access");
          assert.equal((yield* h.terminal).status, "completed");
          assert.equal(nativeTasks(h).at(-1)?.status, "running");
        }
        assert.equal(yield* Queue.size(h.continuations), 0);

        yield* h.signal("finished");
        yield* Queue.take(h.continuations);
        const wakeOrdinal = later ? 3 : 2;
        yield* h.continueTurn(wakeOrdinal);
        yield* untilRecorded(h, checkTool(false));
        const finished = latest("task");
        assert.deepEqual(
          [finished?.id, finished?.runId, finished?.status, finished?.result],
          [launched?.id, launched?.runId, "completed", "Slept."],
        );
        // Droid marks no end to this work: an open tool holds it open however long it runs.
        yield* TestClock.adjust("5 minutes");
        assert.lengthOf(terminals(h), wakeOrdinal - 1);

        yield* h.signal("checked");
        yield* untilRecorded(h, checkTool(true));
        yield* TestClock.adjust("39 seconds");
        assert.lengthOf(terminals(h), wakeOrdinal - 1);
        yield* TestClock.adjust("2 seconds");
        assert.equal((yield* h.terminal).status, "completed");
        assert.isTrue(
          h.recorded.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.runId === RunId.make(`droid-run-${wakeOrdinal}`) &&
              event.message.text.startsWith("The background task finished."),
          ),
        );
        assert.equal(new Set(nativeTasks(h).map((task) => task.id)).size, second ? 2 : 1);
        assert.equal(latest("task-2")?.status, second ? "running" : undefined);
      }),
    ),
  );
  it.effect("ends a Droid 1.2.0 background Task inside the user turn Droid reports it in", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: backgroundTaskBody,
          environment: { ANSWER_IN_SECOND_PROMPT: "1" },
        });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        const launched = nativeTasks(h).at(-1);
        yield* h.send(2, "full-access");
        yield* untilRecorded(
          h,
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === "look",
        );
        yield* h.signal("finished");
        assert.equal((yield* h.terminal).status, "completed");
        const finished = nativeTasks(h).at(-1);
        assert.deepEqual(
          [finished?.id, finished?.runId, finished?.status, finished?.result],
          [launched?.id, launched?.runId, "completed", "Slept."],
        );
        assert.equal(yield* Queue.size(h.continuations), 0);
      }),
    ),
  );
  it.effect.each(
    (["while Droid works on after its turn", "between turns"] as const).map((when) => ({
      caseTitle: `ends a Droid 1.2.0 background Task when Droid dies ${when}`,
      working: when === "while Droid works on after its turn",
    })),
  )("$caseTitle", ({ working }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: backgroundTaskBody,
          environment: { SECOND_BACKGROUND: "1" },
        });
        const watch = (event: ProviderAdapter.ProviderAdapterV2Event) =>
          event.type === "subagent.updated" &&
          event.subagent.nativeTaskRef?.nativeId === "task-2" &&
          event.subagent.status !== "running";
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        if (working) {
          yield* h.signal("finished");
          yield* Queue.take(h.continuations);
          yield* h.continueTurn(2);
          yield* untilRecorded(
            h,
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === "check",
          );
        }
        yield* h.signal("die");
        if (working) {
          const ended = yield* h.terminal;
          assert.deepEqual([ended.status, ended.failure?.class], ["failed", "transport_error"]);
        }
        yield* untilRecorded(h, watch);
      }),
    ),
  );
  it.effect(
    "fails work Droid started after its turn when Droid dies while that work attaches",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const attaching = yield* Deferred.make<void>();
          const resume = yield* Deferred.make<void>();
          const h = yield* harness(false, false, false, undefined, {
            body: backgroundTaskBody,
            beforeContinuationSettled: () =>
              Deferred.succeed(attaching, undefined).pipe(Effect.andThen(Deferred.await(resume))),
          });
          yield* h.send(1, "full-access");
          assert.equal((yield* h.terminal).status, "completed");
          yield* h.signal("finished");
          yield* Queue.take(h.continuations);
          const started = yield* Effect.forkScoped(h.continueTurn(2));
          yield* Deferred.await(attaching);
          yield* h.signal("die");
          yield* h.nativeTerminated;
          yield* Deferred.succeed(resume, undefined);
          yield* Fiber.join(started);
          const ended = yield* h.terminal;
          assert.deepEqual([ended.status, ended.failure?.class], ["failed", "transport_error"]);
        }),
      ),
  );
  it.effect("answers a Droid permission request made after its turn in the work Droid starts", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, { body: backgroundTaskBody });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        // Droid asks before it reports the sub-agent's end, so nothing else offers the work.
        yield* h.signal("ask");
        yield* Queue.take(h.continuations);
        yield* h.continueTurn(2);
        yield* untilRecorded(
          h,
          (event) =>
            event.type === "subagent.updated" &&
            event.subagent.nativeTaskRef?.nativeId === "task" &&
            event.subagent.status === "completed",
        );
        // Its last output is text, so it ends 20 s later, before the watcher's first 40 s wait.
        yield* TestClock.adjust("19 seconds");
        assert.lengthOf(terminals(h), 1);
        yield* TestClock.adjust("2 seconds");
        assert.equal((yield* h.terminal).status, "completed");
        assert.isTrue(
          h.recorded.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.runId === RunId.make("droid-run-2") &&
              event.message.text === "Edited.",
          ),
        );
        assert.deepEqual(
          (yield* h.readLog!())
            .filter((message) => message.result?.outcome)
            .map((message) => message.result?.outcome),
          [{ outcome: "selected", optionId: "once" }],
        );
      }),
    ),
  );
  it.effect("holds a Steer until work Droid started after its turn ends in silence", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, { body: backgroundTaskBody });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        yield* h.signal("finished");
        yield* Queue.take(h.continuations);
        yield* h.continueTurn(2);
        yield* h.signal("checked");
        yield* untilRecorded(
          h,
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === "check" &&
            event.turnItem.status === "completed",
        );
        yield* h.batchesClosed;
        const running = h.recorded.findLast(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running",
        );
        if (running?.type !== "provider_turn.updated")
          return yield* Effect.die("Missing the continuation turn");
        const reserve = h.runtime.reserveDroidSteer!({
          attemptId: RunAttemptId.make("droid-attempt-2"),
          providerTurnId: running.providerTurn.id,
          revision: "steer",
        });
        // Droid 1.2.0 folds a prompt sent now into this work and never answers it.
        assert.isUndefined(yield* reserve);
        yield* TestClock.adjust("41 seconds");
        assert.equal((yield* h.terminal).status, "completed");
        yield* h.batchesClosed;
        const lease = yield* reserve;
        if (lease === undefined) return yield* Effect.die("Droid was not ready for a Steer");
        assert.isTrue(
          yield* h.runtime.consumeDroidSteer!({
            providerThread: h.providerThread,
            providerTurnId: running.providerTurn.id,
            droidSteerLease: lease,
          }),
        );
      }),
    ),
  );
  it.effect(
    "holds a Steer on the turn that launched a background Task while Droid works after it",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, { body: backgroundTaskBody });
          yield* h.send(1, "full-access");
          assert.equal((yield* h.terminal).status, "completed");
          yield* h.batchesClosed;
          const first = h.recorded.find((event) => event.type === "provider_turn.updated");
          if (first?.type !== "provider_turn.updated") return yield* Effect.die("Missing the turn");
          const reserve = h.runtime.reserveDroidSteer!({
            attemptId: RunAttemptId.make("droid-attempt-1"),
            providerTurnId: first.providerTurn.id,
            revision: "steer",
          });
          assert.isUndefined(yield* reserve);
          const handled = (title: string) =>
            untilRecorded(
              h,
              (event) =>
                event.type === "provider_thread.updated" &&
                event.providerThread.nativeMetadata?.title === title,
            ).pipe(Effect.andThen(h.batchesClosed));
          // Its run stays open for the held Steer, so no follow-up run can take this work.
          yield* h.signal("finished");
          yield* handled("finished");
          assert.isUndefined(yield* reserve);
          // Droid's own tool holds it past the silence, through a progress update without a status.
          yield* TestClock.adjust("41 seconds");
          assert.isUndefined(yield* reserve);
          yield* h.signal("progress");
          yield* handled("progress");
          yield* TestClock.adjust("41 seconds");
          assert.isUndefined(yield* reserve);
          yield* h.signal("checked");
          yield* handled("checked");
          yield* TestClock.adjust("39 seconds");
          assert.isUndefined(yield* reserve);
          yield* TestClock.adjust("2 seconds");
          const lease = yield* reserve;
          if (lease === undefined) return yield* Effect.die("Droid was not ready for a Steer");
          assert.isTrue(
            yield* h.runtime.consumeDroidSteer!({
              providerThread: h.providerThread,
              providerTurnId: first.providerTurn.id,
              droidSteerLease: lease,
            }),
          );
        }),
      ),
  );
  it.effect("hands Droid's post-turn work to a user prompt that starts during it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, { body: backgroundTaskBody });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        yield* h.signal("finished");
        yield* untilRecorded(
          h,
          (event) =>
            event.type === "provider_thread.updated" &&
            event.providerThread.nativeMetadata?.title === "finished",
        );
        yield* h.send(2, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        yield* h.batchesClosed;
        const second = h.recorded.findLast(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
        );
        if (second?.type !== "provider_turn.updated") return yield* Effect.die("Missing the turn");
        assert.isDefined(
          yield* h.runtime.reserveDroidSteer!({
            attemptId: RunAttemptId.make("droid-attempt-2"),
            providerTurnId: second.providerTurn.id,
            revision: "steer",
          }),
        );
      }),
    ),
  );
  it.effect(
    "forgets unfinished Tasks after completion and uses the configured next-turn window",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            idleMillis: 300,
            body: `function onPrompt(message) {
          if (state.prompts === 1) {
            update({ sessionUpdate: "tool_call", toolCallId: "task", title: "Task", kind: "other", status: "pending", rawInput: { subagent_type: "worker" } });
            return reply(message, { stopReason: "end_turn" });
          }
          update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Second turn." } });
        }`,
          });
          yield* h.send(1, "full-access");
          assert.equal((yield* h.terminal).status, "completed");
          yield* h.send(2, "full-access");
          yield* untilRecorded(
            h,
            (event) => event.type === "message.updated" && event.message.text === "Second turn.",
          );
          yield* TestClock.adjust(350);
          const failed = yield* h.terminal;
          assert.equal(failed.status, "failed");
          assert.include(failed.failure?.message ?? "", "idle timeout (300ms)");
          assert.notInclude(failed.failure?.message ?? "", "subagent");
          assert.deepEqual(
            terminals(h).map((event) => event.status),
            ["completed", "failed"],
          );
        }),
      ),
  );
  it.effect.each(
    [false, true].map((stopped) => ({
      caseTitle: stopped
        ? "Stop never writes a prompt blocked before dispatch"
        : "reports why inactivity ended a prompt blocked before dispatch",
      stopped,
    })),
  )("$caseTitle", ({ stopped }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: silentBody,
          idleMillis: 300,
          blockPromptWrite: true,
        });
        yield* h.send(1, "full-access");
        yield* Deferred.await(h.writeBlocked);
        if (stopped) {
          const turn = h.recorded.find(
            (event) =>
              event.type === "provider_turn.updated" && event.providerTurn.status === "running",
          );
          if (turn?.type !== "provider_turn.updated")
            return yield* Effect.die("Missing accepted turn");
          yield* h.runtime.interruptTurn({
            providerThread: h.providerThread,
            providerTurnId: turn.providerTurn.id,
            requestRuntimeRestart: true,
          });
        } else yield* TestClock.adjust(350);
        const outcome = yield* h.terminal;
        assert.equal(outcome.status, stopped ? "interrupted" : "failed");
        if (!stopped) assert.include(outcome.failure?.message ?? "", "idle timeout (300ms)");
        const settled = h.recorded.findLast((event) => event.type === "provider_turn.updated");
        if (settled?.type !== "provider_turn.updated")
          return yield* Effect.die("Missing native turn receipt");
        assert.equal(settled.providerTurn.nativeAcceptance, "pending");
        assert.isUndefined(settled.providerTurn.acceptedAt);
        yield* Deferred.succeed(h.releaseWrite, undefined);
        yield* h.promptWriterDone;
        assert.isTrue(
          yield* Deferred.isDone(h.writeCancelled),
          "Blocked prompt writer was cancelled before dispatch",
        );
        assert.isFalse(
          (yield* h.readLog!()).some((message) => message.method === "session/prompt"),
        );
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );
  it.effect(
    "Stop wins a pending watchdog and the next prompt recovers without a late terminal",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            body: silentBody,
            idleMillis: 300,
          });
          yield* h.send(1, "full-access");
          yield* untilRecorded(h, announced);
          const turn = h.recorded.find(
            (event) =>
              event.type === "provider_turn.updated" && event.providerTurn.status === "running",
          );
          if (turn?.type !== "provider_turn.updated")
            return yield* Effect.die("No running native turn");
          yield* h.runtime.interruptTurn({
            providerThread: h.providerThread,
            providerTurnId: turn.providerTurn.id,
            requestRuntimeRestart: true,
          });
          assert.equal((yield* h.terminal).status, "interrupted");
          assert.throws(() => process.kill(h.ownedPids()[0]!, 0), /ESRCH/);
          yield* h.send(2, "full-access", "default", "recover");
          assert.equal((yield* h.terminal).status, "completed");
          yield* TestClock.adjust("2 hours");
          yield* h.promptWriterDone;
          yield* h.batchesClosed;
          assert.deepEqual(
            terminals(h).map((event) => event.status),
            ["interrupted", "completed"],
          );
        }),
      ),
  );
  it.effect.each(
    ["", "Preserved partial answer"].map((partial) => ({
      caseTitle: `settles native token truncation with ${partial ? "partial text" : "empty text"} and recovers on one peer`,
      partial,
    })),
  )("$caseTitle", ({ partial }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt(message) {
        const text = state.prompts === 1 ? ${encodeJson(partial)} : "Recovered.";
        if (text) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
        reply(message, { stopReason: state.prompts === 1 ? "max_tokens" : "end_turn" });
      }`,
        });
        for (const ordinal of [1, 2]) {
          yield* h.send(ordinal, "approval-required");
          const terminal = yield* h.terminal;
          assert.equal(terminal.status, "completed");
          assert.equal(terminal.threadDisposition, "reusable");
          const messages = h.recorded.flatMap((event) =>
            event.type === "message.updated" &&
            event.message.runId === RunId.make(`droid-run-${ordinal}`)
              ? [event.message]
              : [],
          );
          assert.equal(messages.at(-1)?.text ?? "", ordinal === 1 ? partial : "Recovered.");
          const notices = h.recorded.filter(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.runId === RunId.make(`droid-run-${ordinal}`) &&
              event.turnItem.type === "notification" &&
              event.turnItem.source.kind === "output_truncated",
          );
          assert.equal(notices.length > 0, ordinal === 1);
          assert.equal(h.runtime.providerSession.status, "ready");
        }
        assert.lengthOf(terminals(h), 2);
        assert.lengthOf(h.ownedPids(), 1);
        assert.deepEqual(h.rejectedAuthentication, []);
      }),
    ),
  );

  it.effect.each(
    (
      [
        [
          "upstream agent error",
          'fail(message, { code: -32603, message: "Internal error: Agent error", data: "429 Too many requests, retry later" });',
          "429 Too many requests, retry later",
        ],
        [
          "refusal stop",
          'reply(message, { stopReason: "refusal" });',
          "Droid ended the turn because its agent reported an error.",
        ],
      ] as const
    ).map(([name, response, expected]) => ({
      caseTitle: `fails one accepted native turn for ${name} and recovers without a send failure`,
      name,
      response,
      expected,
    })),
  )("$caseTitle", ({ name: _name, response, expected }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt(message) { if (state.prompts === 1) { ${response} } else reply(message, { stopReason: "end_turn" }); }`,
        });
        yield* h.send(1, "full-access");
        const failure = yield* h.terminal;
        assert.equal(failure.status, "failed");
        if (failure.status === "failed") assert.equal(failure.failure.message, expected);
        yield* h.send(2, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        assert.lengthOf(terminals(h), 2);
        assert.deepEqual(h.rejectedAuthentication, []);
      }),
    ),
  );

  it.effect.each([
    {
      droid: "0.235",
      error: { code: -32603, message: "Internal error: Agent error", data: "401 Invalid API key" },
    },
    {
      droid: "0.241",
      error: {
        code: -32603,
        message: "Internal error: 401 Invalid API key",
        data: { sessionId: "fixture-session", reason: "model_authentication_failed" },
      },
    },
  ])(
    "attributes native and custom-model authentication failures to the executing model (Droid $droid)",
    ({ error }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            body: `function onPrompt(message) { fail(message, ${encodeJson(error)}); }`,
          });
          yield* h.send(1, "full-access");
          const native = yield* h.terminal;
          assert.equal(native.status, "failed");
          if (native.status === "failed")
            assert.equal(native.failure.message, "401 Invalid API key");
          yield* h.send(2, "full-access", "default", "custom", "custom:scient-fixture");
          assert.equal((yield* h.terminal).status, "failed");
          assert.deepEqual(h.rejectedAuthentication, ["401 Invalid API key"]);
        }),
      ),
  );

  it.effect("classifies Droid's turn-end reason and keeps its session id out of the failure", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const error = {
          code: -32603,
          message: "Internal error: Agent turn ended: model_usage_exhausted",
          data: { sessionId: "fixture-native-session", reason: "model_usage_exhausted" },
        };
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt(message) { fail(message, ${encodeJson(error)}); }`,
        });
        yield* h.send(1, "full-access");
        const terminal = yield* h.terminal;
        assert.equal(terminal.status, "failed");
        if (terminal.status === "failed") {
          assert.deepEqual(terminal.failure, {
            class: "usage_limit",
            message: "Your Droid usage limit for this model is used up.",
            code: "model_usage_exhausted",
            retryable: true,
          });
        }
        assert.notInclude(JSON.stringify(h.recorded), "fixture-native-session");
      }),
    ),
  );

  it.effect("does not blame Factory for a custom model selected as Droid's native default", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          model: "default",
          environment: { MODEL: "custom:scient-fixture" },
          body: `function onPrompt(message) { fail(message, { code: -32603, message: "Internal error: Agent error", data: "401 Incorrect API key" }); }`,
        });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "failed");
        assert.deepEqual(h.rejectedAuthentication, []);
      }),
    ),
  );

  it.effect.each(
    (
      [
        ["custom:scient-fixture", "droid-native", false],
        ["droid-native", "custom:scient-fixture", true],
      ] as const
    ).map(([running, changed, blameFactory]) => ({
      caseTitle: `attributes a native 401 to executing ${running} when reported configuration changes to ${changed}`,
      running,
      changed,
      blameFactory,
    })),
  )("$caseTitle", ({ running, changed, blameFactory }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          model: running,
          environment: { MODEL: running },
          body: `function onPrompt(message) {
        state.model = ${encodeJson(changed)}; publish();
        setTimeout(() => fail(message, { code: -32603, message: "Internal error: Agent error", data: "401 Unauthorized" }), 30);
      }`,
        });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "failed");
        assert.deepEqual(h.rejectedAuthentication, blameFactory ? ["401 Unauthorized"] : []);
      }),
    ),
  );

  it.effect(
    "redacts instance credentials in native reasoning, text, failures and authentication status",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const key = "synthetic-factory-key-0123456789";
          const token = "synthetic-gateway-token-0123456789";
          const h = yield* harness(false, false, false, undefined, {
            environment: { FACTORY_API_KEY: key },
            sensitiveValues: [token],
            body: `function onPrompt(message) {
      if (state.prompts === 1) {
        update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "The key ${key} was refused." } });
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Error: 401 Invalid API key Bearer ${key}" } });
        return fail(message, { code: -32603, message: "Internal error: Agent error", data: "401 Invalid API key ${key} (proxy ${token})" });
      }
      process.stderr.write("fatal: could not refresh ${key}\\n");
      process.exit(3);
    }`,
          });
          yield* h.send(1, "full-access");
          const failure = yield* h.terminal;
          assert.equal(failure.status, "failed");
          if (failure.status === "failed")
            assert.equal(
              failure.failure.message,
              "401 Invalid API key [redacted] (proxy [redacted])",
            );
          const text = h.recorded.flatMap((event) =>
            event.type === "turn_item.updated" &&
            (event.turnItem.type === "reasoning" || event.turnItem.type === "assistant_message") &&
            event.turnItem.status === "completed"
              ? [event.turnItem.text]
              : [],
          );
          assert.deepEqual(text, [
            "The key [redacted] was refused.",
            "Error: 401 Invalid API key Bearer [redacted]",
          ]);
          assert.deepEqual(h.rejectedAuthentication, [
            "401 Invalid API key [redacted] (proxy [redacted])",
          ]);
          yield* h.send(2, "full-access");
          const exited = yield* h.terminal;
          assert.equal(exited.status, "failed");
          if (exited.status === "failed") {
            assert.include(exited.failure.message, "[redacted]");
            assert.include(exited.failure.message, "fatal: could not refresh");
          }
          const serialized = encodeJson({ events: h.recorded, auth: h.rejectedAuthentication });
          assert.notInclude(serialized, key);
          assert.notInclude(serialized, token);
          assert.lengthOf(terminals(h), 2);
        }),
      ),
  );

  it.effect(
    "keeps reasoning separate and closes each assistant segment before the next thought",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            body: `function onPrompt(message) {
      const text = value => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });
      const thought = value => update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: value } });
      text("I'll go straight to verification."); thought("The user asks what is going on.");
      text("I was running two parallel deep-dive audits."); thought("Now the second audit.");
      reply(message, { stopReason: "end_turn" });
    }`,
          });
          yield* h.send(1, "full-access");
          assert.equal((yield* h.terminal).status, "completed");
          const completedUpdates = h.recorded.flatMap((event) =>
            event.type === "turn_item.updated" &&
            (event.turnItem.type === "reasoning" || event.turnItem.type === "assistant_message") &&
            event.turnItem.status === "completed"
              ? [event.turnItem]
              : [],
          );
          // Upstream republishes each completed assistant item at finish with phase final_answer.
          // The first completion per item ID fixes the ordered segment list; later completions must
          // repeat the same item text, and assistant completions must carry the final-answer phase.
          const firstCompleted = new Map<string, (typeof completedUpdates)[number]>();
          for (const item of completedUpdates) {
            const first = firstCompleted.get(item.id);
            if (first === undefined) {
              firstCompleted.set(item.id, item);
              continue;
            }
            assert.equal(item.type, first.type);
            assert.equal(item.text, first.text);
            if (item.type === "assistant_message") assert.equal(item.phase, "final_answer");
          }
          const completed = [...firstCompleted.values()];
          assert.deepEqual(
            completed.map((item) => [item.type, item.text]),
            [
              ["assistant_message", "I'll go straight to verification."],
              ["reasoning", "The user asks what is going on."],
              ["assistant_message", "I was running two parallel deep-dive audits."],
              ["reasoning", "Now the second audit."],
            ],
          );
          assert.equal(firstCompleted.size, 4);
        }),
      ),
  );
  it.effect("settles native startup and confirms each changed model before prompt delivery", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt(message) {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "using:" + state.model } });
      reply(message, { stopReason: "end_turn" });
    }`,
        });
        assert.equal(h.runtime.providerSession.status, "ready");
        assert.equal(h.providerThread.nativeThreadRef?.nativeId, "scripted");
        for (const [ordinal, model] of [
          [1, "droid-native"],
          [2, "droid-other"],
        ] as const) {
          yield* h.send(ordinal, "full-access", "default", "go", model);
          assert.equal((yield* h.terminal).status, "completed");
          assert.equal(h.runtime.providerSession.model, model);
          const response = h.recorded
            .flatMap((event) =>
              event.type === "message.updated" &&
              event.message.runId === RunId.make(`droid-run-${ordinal}`)
                ? [event.message.text]
                : [],
            )
            .at(-1);
          assert.equal(response, `using:${model}`);
        }
        const log = yield* h.readLog!();
        const applied = log.findIndex(
          (message) =>
            message.method === "session/set_config_option" &&
            message.params?.configId === "model" &&
            message.params?.value === "droid-other",
        );
        const lastPrompt = log.findLastIndex((message) => message.method === "session/prompt");
        assert.isAtLeast(applied, 0);
        assert.isBelow(applied, lastPrompt);
        assert.lengthOf(terminals(h), 2);
        assert.lengthOf(h.ownedPids(), 1);
      }),
    ),
  );
  it.effect(
    "projects each foreground Droid Task once with its role, prompt and native result",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            body:
              taskPeerHelpers +
              `function onPrompt(message) {
      if (state.prompts === 1) {
        task("task-code", "Audit code"); task("task-ci", "Audit pipeline");
        result("task-ci", "completed", "The pipeline is sound.");
        result("task-code", "completed", "The code is sound.");
      } else {
        task("task-failed", "Audit context"); result("task-failed", "failed", "Error: context exceeded");
      }
      reply(message, { stopReason: "end_turn" });
    }`,
          });
          const capabilities = yield* h.adapter.getCapabilities();
          assert.isTrue(capabilities.subagents.supportsSubagents);
          assert.isTrue(capabilities.subagents.emitsSubagentLifecycle);
          assert.isFalse(capabilities.subagents.exposesSubagentThreadIds);
          // Droid advertises session/fork (as 1.2.0 does); forks stay portable.
          assert.isFalse(h.runtime.providerSession.capabilities.threads.canForkThread);
          yield* h.send(1, "full-access");
          assert.equal((yield* h.terminal).status, "completed");
          yield* h.send(2, "full-access");
          assert.equal((yield* h.terminal).status, "completed");
          const tasks = nativeTasks(h);
          assert.equal(new Set(tasks.map((task) => task.id)).size, 3);
          assert.deepEqual(
            tasks
              .filter((task) => task.completedAt !== null)
              .map((task) => [
                task.nativeTaskRef?.nativeId,
                task.title,
                task.prompt,
                task.status,
                task.result,
              ]),
            [
              [
                "task-ci",
                "Audit pipeline [explorer]",
                "Audit it.",
                "completed",
                "The pipeline is sound.",
              ],
              [
                "task-code",
                "Audit code [explorer]",
                "Audit it.",
                "completed",
                "The code is sound.",
              ],
              [
                "task-failed",
                "Audit context [explorer]",
                "Audit it.",
                "failed",
                "context exceeded",
              ],
            ],
          );
          assert.isTrue(
            tasks.some(
              (task) => task.result === "Droid reports a sub-agent's steps only when it finishes.",
            ),
          );
          assert.isTrue(
            tasks.every(
              (task) =>
                task.runId ===
                RunId.make(
                  task.nativeTaskRef?.nativeId === "task-failed" ? "droid-run-2" : "droid-run-1",
                ),
            ),
          );
          assert.lengthOf(terminals(h), 2);
          assert.lengthOf(nativeTools(h), 0);
        }),
      ),
  );

  it.effect(
    "preserves native subagent cancellation words and ignores reannounced terminal Tasks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            body:
              taskPeerHelpers +
              `function onPrompt(message) {
      task("cancelled", "Audit code"); result("cancelled", "failed", "Error: Tool execution cancelled by user");
      update({ sessionUpdate: "tool_call", toolCallId: "cancelled", title: "Tool call", kind: "other", status: "pending", rawInput: {} });
      result("cancelled", "failed", "Error: Tool execution cancelled by user");
      update({ sessionUpdate: "tool_call", toolCallId: "read", title: "Read file", kind: "read", status: "completed", rawInput: { path: "/a" }, rawOutput: { text: "ordinary" } });
      reply(message, { stopReason: "end_turn" });
    }`,
          });
          yield* h.send(1, "full-access");
          yield* h.terminal;
          const ended = nativeTasks(h).filter((task) => task.completedAt !== null);
          assert.lengthOf(ended, 1);
          assert.equal(ended[0]?.status, "cancelled");
          assert.equal(ended[0]?.result, "Tool execution cancelled by user");
          assert.equal(new Set(nativeTasks(h).map((task) => task.id)).size, 1);
          assert.isFalse(
            nativeTools(h).some((tool) => tool.nativeItemRef?.nativeId === "cancelled"),
          );
          assert.isTrue(
            nativeTools(h).some(
              (tool) =>
                tool.status === "completed" &&
                tool.toolName === "Read" &&
                encodeJson(tool.input) === encodeJson({ path: "/a" }) &&
                encodeJson(tool.output) === encodeJson({ text: "ordinary" }),
            ),
          );
        }),
      ),
  );

  it.effect("follows a background Droid Task through named checks, waits and its own result", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body:
            taskPeerHelpers +
            `function onPrompt(message) {
      task("background", "Review host"); result("background", "completed", "Task launched in background.\\ntask_id: droid-1");
      wait("peek", "droid-1", false); result("peek", "completed", "Description: Review host\\nStatus: running\\nLatest progress: Read two files.");
      wait("wait", "droid-1", true, 600000); result("wait", "completed", "Description: Review host\\nStatus: completed\\n\\nAll good.");
      task("unknown", "Review tests"); result("unknown", "completed", "Task launched in background.\\ntask_id: droid-2");
      reply(message, { stopReason: "end_turn" });
    }`,
        });
        yield* h.send(1, "full-access");
        yield* h.terminal;
        const tasks = nativeTasks(h);
        assert.equal(new Set(tasks.map((task) => task.id)).size, 2);
        assert.isTrue(
          tasks.some((task) => task.result === "Read two files." && task.status === "running"),
        );
        assert.isTrue(
          tasks.some((task) => task.result === "All good." && task.status === "completed"),
        );
        assert.isTrue(
          tasks.some(
            (task) =>
              task.status === "idle" &&
              task.result === "The turn ended. Droid has not reported this sub-agent's result.",
          ),
        );
        const titles = nativeTools(h).map((tool) => tool.title);
        assert.includeMembers(titles, [
          "Checking sub-agent · Review host",
          "Checked sub-agent · Review host",
          "Waiting for sub-agent · Review host (up to 10 min)",
          "Waited for sub-agent · Review host",
        ]);
        assert.isFalse(
          nativeTools(h).some(
            (tool) =>
              tool.nativeItemRef?.nativeId === "background" ||
              tool.nativeItemRef?.nativeId === "unknown",
          ),
        );
      }),
    ),
  );

  it.effect.each(
    (
      [
        ["completed", "completed"],
        ["failed", "failed"],
        ["cancelled", "cancelled"],
        ["rescheduled", "idle"],
      ] as const
    ).map(([reported, expected]) => ({
      caseTitle: `reads native background TaskOutput ${reported} without inventing a result`,
      reported,
      expected,
    })),
  )("$caseTitle", ({ reported, expected }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body:
            taskPeerHelpers +
            `function onPrompt(message) {
        task("background", "Review host"); result("background", "completed", "Task launched in background.\\ntask_id: droid-1");
        wait("wait", "droid-1", true, 90000); result("wait", "completed", "Description: Review host\\nStatus: ${reported}\\n\\nAll good.");
        reply(message, { stopReason: "end_turn" });
      }`,
        });
        yield* h.send(1, "full-access");
        yield* h.terminal;
        const last = nativeTasks(h).at(-1);
        assert.equal(last?.status, expected);
        assert.equal(
          last?.result,
          reported === "rescheduled"
            ? "The turn ended. Droid has not reported this sub-agent's result."
            : "All good.",
        );
        assert.equal(new Set(nativeTasks(h).map((task) => task.id)).size, 1);
        assert.isTrue(
          nativeTools(h).some((tool) => tool.title === "Waited for sub-agent · Review host"),
        );
      }),
    ),
  );

  it.effect(
    "labels unobserved native waits and retains their failed lookup text without a phantom subagent",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            body:
              taskPeerHelpers +
              `function onPrompt(message) {
      wait("missing", "earlier", true, 90000); result("missing", "failed", "Error: No task with that id.");
      wait("old", "old-task", false); result("old", "completed", "Description: Earlier audit\\nStatus: completed\\n\\nAll good.");
      reply(message, { stopReason: "end_turn" });
    }`,
          });
          yield* h.send(1, "full-access");
          yield* h.terminal;
          assert.lengthOf(nativeTasks(h), 0);
          const tools = nativeTools(h);
          assert.isTrue(
            tools.some(
              (tool) =>
                tool.status === "failed" &&
                tool.title === "Waiting for a sub-agent (up to 90 s)" &&
                encodeJson(tool.output) === encodeJson({ text: "Error: No task with that id." }),
            ),
          );
          assert.isTrue(tools.some((tool) => tool.title === "Checked sub-agent · Earlier audit"));
        }),
      ),
  );

  it.effect.each(
    (["completion", "Stop", "failure"] as const).map((reason) => ({
      caseTitle: `explains open native subagent outcomes after ${reason}`,
      reason,
    })),
  )("$caseTitle", ({ reason }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body:
            taskPeerHelpers +
            `function onPrompt(message) {
        task("foreground", "Foreground"); task("background", "Background");
        result("background", "completed", "Task launched in background.\\ntask_id: droid-bg");
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Both running." } });
        ${reason === "completion" ? 'reply(message, { stopReason: "end_turn" });' : reason === "failure" ? 'fail(message, { code: -32603, message: "peer failed" });' : ""}
      }`,
        });
        yield* h.send(1, "full-access");
        if (reason === "Stop") {
          yield* untilRecorded(
            h,
            (event) => event.type === "message.updated" && event.message.text === "Both running.",
          );
          const running = h.recorded.find(
            (event) =>
              event.type === "provider_turn.updated" && event.providerTurn.status === "running",
          );
          if (!running || running.type !== "provider_turn.updated")
            return yield* Effect.die("Missing native turn");
          yield* h.runtime.interruptTurn({
            providerThread: h.providerThread,
            providerTurnId: running.providerTurn.id,
            requestRuntimeRestart: true,
          });
        }
        const terminal = yield* h.terminal;
        assert.equal(
          terminal.status,
          reason === "completion" ? "completed" : reason === "Stop" ? "interrupted" : "failed",
        );
        const byId = new Map(nativeTasks(h).map((task) => [task.nativeTaskRef?.nativeId, task]));
        assert.deepEqual(
          [...byId.values()].map((task) => [task.status, task.result]),
          reason === "completion"
            ? [
                ["interrupted", "The turn ended before Droid reported this sub-agent's result."],
                ["idle", "The turn ended. Droid has not reported this sub-agent's result."],
              ]
            : reason === "Stop"
              ? [
                  ["cancelled", "Cancelled when you stopped the turn."],
                  [
                    "interrupted",
                    "Scient closed this Droid session and can no longer follow this sub-agent.",
                  ],
                ]
              : [
                  ["interrupted", "The Droid session ended."],
                  ["interrupted", "The Droid session ended."],
                ],
        );
        assert.lengthOf(terminals(h), 1);
        assert.lengthOf(nativeTools(h), 0);
      }),
    ),
  );
  it.effect(
    "starts a fresh native inactivity window after idle silence and model preparation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            idleMillis: 60000,
            blockModelWrite: true,
            body: `function onPrompt(message) { reply(message, { stopReason: "end_turn" }); }`,
          });
          yield* h.send(1, "full-access");
          assert.equal((yield* h.terminal).status, "completed");
          yield* TestClock.adjust("2 minutes");
          const preparing = yield* h
            .send(2, "full-access", "default", "Second message", "droid-other")
            .pipe(Effect.forkChild);
          yield* Deferred.await(h.writeBlocked);
          yield* TestClock.adjust("20 seconds");
          yield* livePause(100);
          assert.lengthOf(terminals(h), 1);
          assert.lengthOf(
            (yield* h.readLog!()).filter((message) => message.method === "session/prompt"),
            1,
          );
          yield* Deferred.succeed(h.releaseWrite, undefined);
          yield* Fiber.join(preparing);
          assert.equal((yield* h.terminal).status, "completed");
          assert.deepEqual(
            terminals(h).map((event) => event.status),
            ["completed", "completed"],
          );
        }),
      ),
  );

  it.effect("advertises native Droid form elicitation and preserves the selected answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `async function onPrompt(message) {
          const response = await request("session/elicitation", {
            mode: "form", message: "Turn scope", requestedSchema: {
              type: "object", title: "Turn scope", properties: { scope: {
                type: "string", title: "Scope", description: "Which scope should Droid use?",
                oneOf: [{ const: "workspace", title: "Workspace" }, { const: "session", title: "Session" }]
              } }, required: ["scope"]
            }
          });
          update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(response.result.action) } });
          reply(message, { stopReason: "end_turn" });
        }`,
        });
        yield* h.send(1, "full-access");
        const request = yield* h.approval;
        assert.equal(request.kind, "user_input");
        yield* untilRecorded(
          h,
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "user_input_request",
        );
        const item = h.recorded
          .flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "user_input_request"
              ? [event.turnItem]
              : [],
          )
          .at(-1);
        assert.deepEqual(item?.questions, [
          {
            id: "scope",
            header: "Scope",
            question: "Which scope should Droid use?",
            options: [
              { label: "Workspace", description: "Workspace", value: "workspace" },
              { label: "Session", description: "Session", value: "session" },
            ],
            allowCustomAnswer: false,
          },
        ]);
        const initialize = (yield* h.readLog!()).find((message) => message.method === "initialize");
        const capabilities = decodeElicitationCapabilities(initialize?.params?.clientCapabilities);
        assert.deepEqual(capabilities.elicitation.form, {});
        yield* h.runtime.respondToRuntimeRequest({
          requestId: request.id,
          answers: { scope: "workspace" },
        });
        assert.equal((yield* h.terminal).status, "completed");
        assert.equal(
          h.recorded
            .flatMap((event) => (event.type === "message.updated" ? [event.message.text] : []))
            .at(-1),
          '{"action":"accept","content":{"scope":"workspace"}}',
        );
        const wireAnswer = (yield* h.readLog!()).find(
          (message) => message.id === 1000 && message.method === undefined,
        );
        assert.equal(
          encodeJson(wireAnswer?.result),
          encodeJson({
            action: { action: "accept", content: { scope: "workspace" } },
          }),
        );
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );

  it.effect("answers native Droid session approval with its offered allow-once option", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `async function onPrompt(message) {
          const response = await request("session/request_permission", {
            toolCall: { toolCallId: "run", title: "Run", kind: "execute", status: "pending" },
            options: [{ optionId: "once", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }]
          });
          update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(response.result) } });
          reply(message, { stopReason: "end_turn" });
        }`,
        });
        yield* h.send(1, "approval-required");
        const request = yield* h.approval;
        yield* h.runtime.respondToRuntimeRequest({
          requestId: request.id,
          decision: "acceptForSession",
        });
        assert.equal((yield* h.terminal).status, "completed");
        assert.deepEqual(
          (yield* h.readLog!())
            .filter((message) => message.result?.outcome)
            .map((message) => message.result?.outcome),
          [{ outcome: "selected", optionId: "once" }],
        );
        assert.isTrue(
          h.recorded.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.text === '{"outcome":{"outcome":"selected","optionId":"once"}}',
          ),
        );
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );

  it.effect.each(
    [true, false].map((acknowledgesCancel) => ({
      caseTitle: `settles native Droid command and TaskOutput rows before Stop with acknowledgement=${acknowledgesCancel}`,
      acknowledgesCancel,
    })),
  )("$caseTitle", ({ acknowledgesCancel }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `const pending = [];
            function onPrompt(message) {
              pending.push(message);
              update({ sessionUpdate: "tool_call", toolCallId: "run", title: "Run the tests", kind: "execute", status: "pending" });
              update({ sessionUpdate: "tool_call", toolCallId: "wait", title: "TaskOutput", kind: "other", status: "pending", rawInput: { task_id: "t-1", block: true, timeout: 600000 } });
            }
            onCancel = () => { ${acknowledgesCancel ? 'for (const message of pending.splice(0)) reply(message, { stopReason: "cancelled" });' : ""} };`,
        });
        yield* h.send(1, "full-access");
        yield* untilRecorded(
          h,
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === "wait",
        );
        const active = h.recorded.find(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running",
        );
        if (active?.type !== "provider_turn.updated")
          return yield* Effect.die("Missing native turn");
        yield* h.runtime.interruptTurn({
          providerThread: h.providerThread,
          providerTurnId: active.providerTurn.id,
          requestRuntimeRestart: true,
        });
        assert.equal((yield* h.terminal).status, "interrupted");
        const rows = new Map(
          h.recorded.flatMap((event) =>
            event.type === "turn_item.updated" &&
            ["run", "wait"].includes(event.turnItem.nativeItemRef?.nativeId ?? "")
              ? [[event.turnItem.nativeItemRef?.nativeId, event.turnItem] as const]
              : [],
          ),
        );
        assert.equal(rows.get("run")?.status, "interrupted");
        assert.equal(rows.get("run")?.title, "Ran command");
        assert.equal(rows.get("wait")?.status, "interrupted");
        assert.equal(rows.get("wait")?.title, "Waiting for a sub-agent (up to 10 min)");
        const order = h.recorded.flatMap((event) =>
          event.type === "turn_item.updated" &&
          ["run", "wait"].includes(event.turnItem.nativeItemRef?.nativeId ?? "") &&
          event.turnItem.status === "interrupted"
            ? [event.turnItem.nativeItemRef?.nativeId]
            : event.type === "turn.terminal"
              ? ["terminal"]
              : [],
        );
        assert.deepEqual(order, ["run", "wait", "terminal"]);
        assert.lengthOf(terminals(h), 1);
        for (const pid of h.ownedPids()) assert.throws(() => process.kill(pid, 0));
      }),
    ),
  );

  it.effect(
    "fails an ordinary native Droid tool before its turn receipt even when logging stalls",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            slowToolLogging: true,
            body: `function onPrompt(message) {
          update({ sessionUpdate: "tool_call", toolCallId: "run", title: "Run the tests", kind: "execute", status: "pending" });
          fail(message, { code: -32603, message: "Internal error: Agent error", data: "500 upstream error" });
        }`,
          });
          yield* h.send(1, "full-access");
          yield* Deferred.await(h.toolLogBlocked);
          assert.lengthOf(terminals(h), 0);
          yield* Deferred.succeed(h.releaseToolLog, undefined);
          assert.equal((yield* h.terminal).status, "failed");
          const story = h.recorded.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === "run"
              ? [event.turnItem.status]
              : event.type === "turn.terminal"
                ? [`turn ${event.status}`]
                : [],
          );
          assert.deepEqual(story, ["pending", "failed", "turn failed"]);
          assert.lengthOf(terminals(h), 1);
        }),
      ),
  );

  it.effect("leaves a replacement native Droid turn alone when an earlier Stop arrives late", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt(message) {
          if (state.prompts === 1) return reply(message, { stopReason: "end_turn" });
          update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Second turn running." } });
        }`,
        });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        const earlier = h.recorded.find(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running",
        );
        if (earlier?.type !== "provider_turn.updated")
          return yield* Effect.die("Missing earlier native turn");
        yield* h.runtime.interruptTurn({
          providerThread: h.providerThread,
          providerTurnId: earlier.providerTurn.id,
        });
        assert.lengthOf(terminals(h), 1);
        assert.isFalse(
          (yield* h.readLog!()).some((message) => message.method === "session/cancel"),
        );
        for (const pid of h.ownedPids()) assert.doesNotThrow(() => process.kill(pid, 0));
        const capturedStop = {
          providerThread: h.providerThread,
          providerTurnId: earlier.providerTurn.id,
          requestRuntimeRestart: true,
        };
        yield* h.send(2, "full-access");
        yield* untilRecorded(
          h,
          (event) =>
            event.type === "message.updated" && event.message.text === "Second turn running.",
        );
        yield* h.runtime.interruptTurn(capturedStop);
        assert.lengthOf(terminals(h), 1);
        assert.lengthOf(h.ownedPids(), 1);
        for (const pid of h.ownedPids()) assert.doesNotThrow(() => process.kill(pid, 0));
        const current = h.recorded.findLast(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running",
        );
        if (current?.type !== "provider_turn.updated")
          return yield* Effect.die("Missing replacement turn");
        assert.notEqual(current.providerTurn.id, earlier.providerTurn.id);
        yield* h.runtime.interruptTurn({
          providerThread: h.providerThread,
          providerTurnId: current.providerTurn.id,
          requestRuntimeRestart: true,
        });
        assert.equal((yield* h.terminal).status, "interrupted");
        assert.lengthOf(terminals(h), 2);
      }),
    ),
  );
});

// Real stdio, controlled host clock: native peer stays alive and deliberately
// withholds its prompt response. These are supervision proofs, not live model runs.
it.layer(testLayer)("DroidAdapterV2 idle supervision", (it) => {
  const ready = `fs.writeFileSync("droid-watchdog-pid", String(process.pid)); update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "watchdog-ready" } });`;
  it.effect.each(
    (
      [
        {
          name: "silent prompt",
          announce: "",
          before: "570 seconds",
          after: "1 minute",
          failure: "(10m).",
        },
        {
          name: "foreground native Task",
          announce: `update({ sessionUpdate: "tool_call", toolCallId: "task-1", title: "Task", kind: "other", status: "pending", rawInput: { subagent_type: "explorer", description: "Audit", prompt: "Audit it", await: true } });`,
          before: "11 minutes",
          after: "50 minutes",
          failure: "(60m) while executing 1 subagent task(s).",
        },
        {
          name: "announced bounded TaskOutput",
          announce: `update({ sessionUpdate: "tool_call", toolCallId: "wait-1", title: "TaskOutput", kind: "other", status: "pending", rawInput: { task_id: "earlier", block: true, timeout: 600000 } });`,
          before: "630 seconds",
          after: "1 minute",
          failure: "(11m) while waiting for a sub-agent.",
        },
        {
          name: "announced unbounded TaskOutput with a finite host cap",
          announce: `update({ sessionUpdate: "tool_call", toolCallId: "wait-1", title: "TaskOutput", kind: "other", status: "pending", rawInput: { task_id: "earlier", block: true } });`,
          before: "11 minutes",
          after: "50 minutes",
          failure: "(60m) while waiting for a sub-agent.",
        },
      ] as const
    ).map((scenario) => ({
      caseTitle: `fails ${scenario.name} only after its supervised allowance`,
      scenario,
    })),
  )("$caseTitle", ({ scenario }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt() { ${scenario.announce} ${ready} }`,
        });
        yield* h.send(1, "full-access");
        yield* h.ready;
        yield* TestClock.adjust(scenario.before);
        assert.isFalse(h.observed.some((event) => event.type === "turn.terminal"));
        yield* TestClock.adjust(scenario.after);
        const terminal = yield* h.terminal;
        assert.equal(terminal.status, "failed");
        assert.include(
          terminal.failure?.message ?? "",
          `Droid turn exceeded the idle timeout ${scenario.failure}`,
        );
        assert.equal(h.observed.filter((event) => event.type === "turn.terminal").length, 1);
        yield* h.nativeTerminated;
        const pid = yield* h.nativePid;
        assert.isTrue(Number.isInteger(pid) && pid > 0);
        assert.throws(() => process.kill(pid, 0), /ESRCH/);
      }),
    ),
  );
  it.effect("pauses while a real user permission is pending, then gives a full idle window", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `async function onPrompt() { ${ready}
        await request("session/request_permission", {
          toolCall: { toolCallId: "decision", title: "Write", kind: "edit", status: "pending", rawInput: { path: "file.txt" } },
          options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }],
        });
        ${ready}
      }`,
        });
        yield* h.send(1, "approval-required");
        const request = yield* h.approval;
        yield* TestClock.adjust("61 minutes");
        assert.isFalse(h.observed.some((event) => event.type === "turn.terminal"));
        yield* h.runtime.respondToRuntimeRequest({ requestId: request.id, decision: "accept" });
        // The permission waiter consumed the first readiness; await the native answer receipt.
        yield* h.ready;
        yield* TestClock.adjust("9 minutes");
        assert.isFalse(h.observed.some((event) => event.type === "turn.terminal"));
        yield* TestClock.adjust("2 minutes");
        assert.equal((yield* h.terminal).status, "failed");
      }),
    ),
  );
  it.effect("resets the deadline on real native activity instead of total turn duration", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const content = yield* Queue.unbounded<string>();
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt() {
        const watch = fs.watch(".", (_event, name) => {
          if (name !== "watchdog-signal") return;
          watch.close();
          update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "activity-reset" } });
        });
        ${ready}
      }`,
          makeRuntime: withNativeContentReceipts(content),
        });
        yield* h.send(1, "full-access");
        yield* h.ready;
        assert.equal(yield* Queue.take(content), "watchdog-ready");
        yield* TestClock.adjust("9 minutes");
        yield* h.signalActivity;
        assert.equal(yield* Queue.take(content), "activity-reset");
        yield* TestClock.adjust("9 minutes");
        yield* h.waitForMessage("activity-reset");
        assert.isFalse(h.observed.some((event) => event.type === "turn.terminal"));
        yield* TestClock.adjust("2 minutes");
        assert.equal((yield* h.terminal).status, "failed");
      }),
    ),
  );
  it.effect("pauses for native form elicitation until the user's answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `async function onPrompt() { ${ready}
        await request("elicitation/create", {
          mode: "form", message: "Choose scope", requestedSchema: {
            type: "object", properties: { scope: { type: "string", title: "Scope" } }, required: ["scope"],
          },
        });
        ${ready}
      }`,
        });
        yield* h.send(1, "full-access");
        const question = yield* h.approval;
        assert.equal(question.kind, "user_input");
        yield* TestClock.adjust("61 minutes");
        assert.isFalse(h.observed.some((event) => event.type === "turn.terminal"));
        yield* h.runtime.respondToRuntimeRequest({
          requestId: question.id,
          decision: "accept",
          answers: { scope: ["workspace"] },
        });
        yield* h.ready;
        yield* TestClock.adjust("11 minutes");
        assert.equal((yield* h.terminal).status, "failed");
      }),
    ),
  );
  it.effect("reopens the retired native runtime before a later turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt(message) { ${ready} if (fs.existsSync("watchdog-signal")) reply(message, { stopReason: "end_turn" }); }`,
        });
        yield* h.send(1, "full-access");
        yield* h.ready;
        yield* TestClock.adjust("11 minutes");
        assert.equal((yield* h.terminal).status, "failed");
        yield* h.nativeTerminated;
        yield* h.signalActivity;
        yield* h.send(2, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
      }),
    ),
  );
  it.effect("retiring a completed prompt cannot time out the next native turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          body: `function onPrompt(message) { ${ready} if (state.prompts === 1) reply(message, { stopReason: "end_turn" }); }`,
        });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        yield* TestClock.adjust("9 minutes");
        yield* h.send(2, "full-access");
        yield* h.ready;
        yield* TestClock.adjust("2 minutes");
        assert.equal(h.observed.filter((event) => event.type === "turn.terminal").length, 1);
        yield* TestClock.adjust("9 minutes");
        const terminal = yield* h.terminal;
        assert.equal(terminal.status, "failed");
        assert.equal(terminal.runOrdinal, 2);
      }),
    ),
  );
});

const nativeTurn = (h: Effect.Success<ReturnType<typeof harness>>, ordinal: number) => {
  const event = h.recorded.find(
    (event) => event.type === "provider_turn.updated" && event.providerTurn.ordinal === ordinal,
  );
  if (event?.type !== "provider_turn.updated") throw new Error("Missing owned native turn");
  return event.providerTurn;
};
it.layer(testLayer, { excludeTestServices: true })("Droid native lifecycle", (it) => {
  it.effect.each(
    [false, true].map((idle) => ({
      caseTitle: idle
        ? "drops an idle dead runtime and cold-starts the next send"
        : "fails a native turn once after process death and recovers with partial output intact",
      idle,
    })),
  )("$caseTitle", ({ idle }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          liveClock: true,
          body: `function onPrompt(message) {
          if (!fs.existsSync(__CONTROL_PATH__)) {
            fs.writeFileSync(__CONTROL_PATH__, "died");
            update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Before death."}});
            ${idle ? 'reply(message, {stopReason: "end_turn"});' : ""}
            setTimeout(() => process.exit(7), 30);
          } else reply(message, {stopReason: "end_turn"});
        }`,
        });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, idle ? "completed" : "failed");
        yield* h.nativeTerminated;
        assert.isTrue(
          h.recorded.some(
            (event) => event.type === "message.updated" && event.message.text === "Before death.",
          ),
        );
        yield* h.send(2, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        assert.deepEqual(
          terminals(h).map((event) => event.status),
          [idle ? "completed" : "failed", "completed"],
        );
        assert.equal(new Set(h.ownedPids()).size, 2);
      }),
    ),
  );
  it.effect("refuses a missing native autonomy selector without delivering a prompt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let peer: Effect.Success<ReturnType<typeof scriptedDroid>> | undefined;
        const result = yield* Effect.result(
          harness(false, false, false, undefined, {
            liveClock: true,
            body: `function onPrompt(message) {reply(message, {stopReason: "end_turn"});}`,
            environment: { AUTONOMY: "none" },
            onPeer: (value) => {
              peer = value;
            },
          }),
        );
        assert.equal(result._tag, "Failure");
        if (!peer) return yield* Effect.die("Missing actual ACP peer");
        assert.isFalse(
          (yield* peer.readLog()).some((message) => message.method === "session/prompt"),
        );
      }),
    ),
  );
  it.effect("keeps a stale Stop from interrupting the next native turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          liveClock: true,
          body: `function onPrompt(message) {
        if (state.prompts === 1) reply(message, {stopReason: "end_turn"});
        else update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Still working."}});
      }`,
        });
        yield* h.send(1, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        const previous = nativeTurn(h, 1);
        yield* h.runtime.interruptTurn({
          providerThread: h.providerThread,
          providerTurnId: previous.id,
        });
        yield* h.send(2, "full-access");
        yield* h.waitForMessage("Still working.");
        yield* h.runtime.interruptTurn({
          providerThread: h.providerThread,
          providerTurnId: previous.id,
          requestRuntimeRestart: true,
        });
        // The stale request completed under the transition permit without touching turn two.
        assert.lengthOf(terminals(h), 1);
        assert.isFalse(
          (yield* h.readLog!()).some((message) => message.method === "session/cancel"),
        );
        assert.lengthOf(h.ownedPids(), 1);
        yield* h.runtime.interruptTurn({
          providerThread: h.providerThread,
          providerTurnId: nativeTurn(h, 2).id,
          requestRuntimeRestart: true,
        });
        assert.equal((yield* h.terminal).status, "interrupted");
        assert.lengthOf(terminals(h), 2);
      }),
    ),
  );
  it.effect("reports no acceptance when the peer dies before the prompt write", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          liveClock: true,
          blockPromptWrite: true,
          body: `
        setInterval(() => {if (fs.existsSync(__CONTROL_PATH__)) process.exit(7);}, 5);
        function onPrompt(message) { reply(message, {stopReason: "end_turn"}); }
      `,
        });
        yield* h.send(1, "full-access");
        yield* Deferred.await(h.writeBlocked);
        yield* h.signal("die");
        yield* h.nativeTerminated;
        // Keep the RPC outside the transport until teardown interrupts it. Releasing
        // it here lets the transport error race the runtime scope's interruption.
        assert.equal((yield* h.terminal).status, "failed");
        const settled = h.recorded.findLast((event) => event.type === "provider_turn.updated");
        if (settled?.type !== "provider_turn.updated")
          return yield* Effect.die("Missing native terminal receipt");
        assert.equal(settled.providerTurn.nativeAcceptance, "pending");
        assert.isUndefined(settled.providerTurn.acceptedAt);
        assert.isFalse(
          (yield* h.readLog!()).some((message) => message.method === "session/prompt"),
        );
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );
  it.effect("keeps image bytes out of the native thread snapshot", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* ProviderHost.ProviderHost;
        const fs = yield* FileSystem.FileSystem;
        const image = {
          type: "image" as const,
          id: "droid-native-image-1234",
          name: "image.png",
          mimeType: "image/png",
          sizeBytes: 4,
        };
        const attachmentPath = host.resolveAttachmentPath(image);
        if (!attachmentPath) return yield* Effect.die("Test host did not resolve the attachment");
        yield* fs.writeFile(attachmentPath, new TextEncoder().encode("PNG!"));
        const h = yield* harness(false, false, false, undefined, {
          liveClock: true,
          body: `function onPrompt(message) {reply(message, {stopReason: "end_turn"});}`,
        });
        yield* h.send(1, "full-access", "default", "look", "droid-native", [image]);
        assert.equal((yield* h.terminal).status, "completed");
        const prompt = (yield* h.readLog!()).find((message) => message.method === "session/prompt");
        const encodedImage = Buffer.from("PNG!").toString("base64");
        assert.include(encodeJson(prompt), encodedImage);
        const snapshot = encodeJson(
          yield* h.runtime.readThreadSnapshot({ providerThread: h.providerThread }),
        );
        assert.notInclude(snapshot, encodedImage);
        assert.include(snapshot, "image/png");
      }),
    ),
  );
  it.effect("retires an unconfirmed native settings change before the next send", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, false, false, undefined, {
          liveClock: true,
          settleTimeout: "500 millis",
          body: `
        unreported = message => message.params.value === "droid-other";
        function onPrompt(message) {reply(message, {stopReason: "end_turn"});}
      `,
        });
        const failed = yield* h
          .send(1, "full-access", "default", "wrong model", "droid-other")
          .pipe(Effect.result);
        assert.equal(failed._tag, "Failure");
        assert.isFalse(
          (yield* h.readLog!()).some((message) => message.method === "session/prompt"),
        );
        yield* h.send(2, "full-access");
        assert.equal((yield* h.terminal).status, "completed");
        assert.equal(new Set(h.ownedPids()).size, 2);
        assert.lengthOf(terminals(h), 1);
      }),
    ),
  );
});

const customModelFixture = Effect.fnUntraced(function* (
  defaultReasoningLevel: "high" | "minimal" = "high",
  origin = "http://127.0.0.1:9/v1",
) {
  const instanceId = ProviderInstanceId.make("droid-v2-test");
  let connections: ReadonlyArray<
    ResolvedModelConnection & {
      readonly apiKey: Redacted.Redacted<string>;
      readonly credentialError?: never;
    }
  > = [
    {
      id: "fixture",
      name: "Fixture",
      protocol: "openai-completions",
      baseUrl: origin,
      credentialId: "synthetic-key-id",
      apiKey: Redacted.make("synthetic-native-custom-model-key"),
      models: [
        {
          id: "model",
          modelId: "fixture-model",
          name: "Fixture",
          contextWindow: 128000,
          maxOutputTokens: 8192,
          images: false,
          reasoning: true,
          instanceIds: [instanceId],
          defaultReasoningLevel,
          reasoningMetadata: {
            status: "known",
            source: "provider",
            supported: true,
            mode: "effort",
            levels: ["minimal", "low", "medium", "high"],
            defaultLevel: "medium",
            stale: false,
            checkedAt: "2026-10-04T00:00:00.000Z",
          },
        },
      ],
    },
  ];
  const changes = yield* PubSub.unbounded<typeof DEFAULT_SERVER_SETTINGS>();
  const handledChanges = yield* Queue.unbounded<void>();
  const nativeClosed = yield* Deferred.make<void>();
  const snapshot = () => ({
    ...DEFAULT_SERVER_SETTINGS,
    customModels: { revision: 0, connections },
  });
  const factory = yield* makeDroidCustomModelsRuntimeFactory(
    {
      committedCustomModels: () => snapshot().customModels,
      resolveCustomModels: () => Effect.sync(() => connections),
      subscribeChanges: PubSub.subscribe(changes).pipe(
        Effect.map((subscription) =>
          Stream.fromSubscription(subscription).pipe(
            Stream.flatMap((settings) =>
              Stream.concat(
                Stream.succeed(settings),
                Stream.fromEffectDrain(Queue.offer(handledChanges, undefined)),
              ),
            ),
          ),
        ),
      ),
    },
    instanceId,
    (input) =>
      // Register first so the receipt follows every native process finalizer.
      Effect.addFinalizer(() => Deferred.succeed(nativeClosed, undefined)).pipe(
        Effect.andThen(makeDroidAcpRuntime(input)),
      ),
    () => Effect.succeed("overlay-hooks-allowed" as const),
  );
  const update = (change: "add" | "rotate" | "remove") =>
    Effect.gen(function* () {
      connections =
        change === "remove"
          ? []
          : connections.map((connection) => ({
              ...connection,
              ...(change === "rotate"
                ? { credentialId: "rotated", apiKey: Redacted.make("synthetic-rotated-model-key") }
                : {}),
              models:
                change === "add"
                  ? [
                      ...connection.models,
                      { ...connection.models[0]!, id: "added", modelId: "added" },
                    ]
                  : connection.models,
            }));
      yield* PubSub.publish(changes, snapshot());
      yield* Queue.take(handledChanges);
    });
  const model = droidCustomModelId("fixture", "model");
  const body = `
    const settingsIndex = process.argv.indexOf("--settings");
    const models = JSON.parse(fs.readFileSync(process.argv[settingsIndex + 1], "utf8")).customModels;
    const originalOptions = options;
    state.effort = "high";
    options = () => [...originalOptions().map(option => option.id === "model" ? {...option, options: [...option.options, ...models.map(model => ({value: model.id, name: model.displayName}))]} : option),
      ...(state.model.startsWith("custom:") ? [{id: "reasoning_effort", name: "Reasoning", category: "thought_level", type: "select", currentValue: state.effort, options: ["minimal", "low", "medium", "high"].map(value => ({value, name: value}))}] : [])];
    onConfig = message => {if (message.params.configId === "reasoning_effort") state.effort = process.env.REPLACE_DEFAULT === "1" && message.params.value === "minimal" ? "low" : message.params.value;};
    function onPrompt(message) {
      update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: state.model + ":" + state.effort}});
      reply(message, {stopReason: "end_turn"});
    }
  `;
  return { factory, model, body, update, nativeClosed: Deferred.await(nativeClosed) };
});
const notices = (h: Effect.Success<ReturnType<typeof harness>>) =>
  h.recorded.flatMap((event) => {
    if (event.type !== "turn_item.updated") return [];
    const item = event.turnItem;
    const summary =
      item.type === "system_notice"
        ? item.message
        : item.type === "notification"
          ? item.summary
          : undefined;
    return summary === undefined
      ? []
      : [{ id: item.id, runId: item.runId, providerTurnId: item.providerTurnId, summary }];
  });

it.layer(testLayer, { excludeTestServices: true })("Droid native custom model selection", (it) => {
  it.effect(
    "rejects text-only custom images before reading the file and reports loaded capacity",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* customModelFixture();
          const h = yield* harness(false, false, false, undefined, {
            liveClock: true,
            body: f.body,
            model: f.model,
            makeRuntime: f.factory,
          });
          assert.equal(
            h.runtime.getModelContextWindow?.({ instanceId: h.runtime.instanceId, model: f.model }),
            128000,
          );
          assert.isUndefined(
            h.runtime.getModelContextWindow?.({
              instanceId: h.runtime.instanceId,
              model: "droid-native",
            }),
          );
          assert.isUndefined(
            h.runtime.getModelContextWindow?.({
              instanceId: ProviderInstanceId.make("foreign"),
              model: f.model,
            }),
          );
          const rejected = yield* h
            .send(1, "full-access", "default", "image", f.model, [
              {
                type: "image",
                id: "absent-native-custom-image",
                name: "absent.png",
                mimeType: "image/png",
                sizeBytes: 4,
              },
            ])
            .pipe(Effect.result);
          assert.equal(rejected._tag, "Failure");
          if (rejected._tag === "Failure")
            assert.include(
              String(
                rejected.failure._tag === "ProviderAdapterTurnStartError"
                  ? rejected.failure.cause
                  : rejected.failure,
              ),
              "does not support image",
            );
          assert.isFalse(
            (yield* h.readLog!()).some((message) => message.method === "session/prompt"),
          );
          yield* h.send(2, "full-access", "default", "recover", f.model);
          assert.equal((yield* h.terminal).status, "completed");
        }),
      ),
  );
  it.effect("preserves explicit and inherited native effort over the saved default", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* customModelFixture();
        const h = yield* harness(false, false, false, undefined, {
          liveClock: true,
          body: f.body,
          model: f.model,
          makeRuntime: f.factory,
          options: [{ id: "reasoningEffort", value: "low" }],
        });
        for (const [index, explicit] of [true, false, false].entries()) {
          yield* h.send(
            index + 1,
            index === 2 ? "approval-required" : "full-access",
            "default",
            "effort",
            f.model,
            [],
            explicit ? [{ id: "reasoningEffort", value: "low" }] : undefined,
          );
          assert.equal((yield* h.terminal).status, "completed");
        }
        assert.deepEqual(
          [
            ...new Map(
              h.recorded.flatMap((event) =>
                event.type === "message.updated" && event.message.role === "assistant"
                  ? [[event.message.id, event.message.text] as const]
                  : [],
              ),
            ).values(),
          ],
          Array(3).fill(f.model + ":low"),
        );
        assert.lengthOf(notices(h), 0);
      }),
    ),
  );
  it.effect.each(
    (["unchanged", "effort", "model", "first-message"] as const).map((selected) => ({
      caseTitle: `reports a replaced default only for the native prompt selection: ${selected}`,
      selected,
    })),
  )("$caseTitle", ({ selected }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* customModelFixture("minimal");
        const initial = selected === "first-message" ? "droid-native" : f.model;
        const h = yield* harness(false, false, false, undefined, {
          liveClock: true,
          body: f.body,
          model: initial,
          makeRuntime: f.factory,
          environment: { REPLACE_DEFAULT: "1" },
        });
        const model = selected === "model" ? "droid-native" : f.model;
        const effort = selected === "effort" ? "high" : "minimal";
        for (const ordinal of [1, 2, 3]) {
          yield* h.send(
            ordinal,
            "full-access",
            "default",
            "selected",
            model,
            [],
            selected === "model" || ordinal === 3
              ? undefined
              : [{ id: "reasoningEffort", value: effort }],
          );
          assert.equal((yield* h.terminal).status, "completed");
        }
        assert.deepEqual(
          notices(h).map((item) => item.summary),
          selected === "effort" || selected === "model"
            ? []
            : ["Droid uses Low for this model instead of the configured default Minimal."],
        );
        assert.isTrue(
          h.recorded.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.text === model + ":" + (selected === "effort" ? "high" : "low"),
          ),
        );
      }),
    ),
  );
});

it.layer(testLayer, { excludeTestServices: true })(
  "Droid native custom model generations",
  (it) => {
    it.effect(
      "finishes the active prompt and adopts an added model only at the idle boundary",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const f = yield* customModelFixture();
            const body =
              f.body +
              `
        const normalPrompt = onPrompt;
        onPrompt = message => {if (state.prompts > 1 || fs.existsSync(__CONTROL_PATH__)) return normalPrompt(message);
          let finished = false;
          const finish = () => {if (finished || !fs.existsSync(__CONTROL_PATH__)) return; finished = true; watcher.close(); normalPrompt(message);};
          const watcher = fs.watch(".", finish);
          update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Held active prompt."}});
          finish();
        };
      `;
            const h = yield* harness(false, false, false, undefined, {
              liveClock: true,
              body,
              model: f.model,
              makeRuntime: f.factory,
            });
            yield* h.send(1, "full-access", "default", "held", f.model);
            yield* h.waitForMessage("Held active prompt.");
            yield* f.update("add");
            assert.lengthOf(terminals(h), 0);
            assert.lengthOf(h.ownedPids(), 1);
            yield* h.signal("finish");
            assert.equal((yield* h.terminal).status, "completed");
            const added = droidCustomModelId("fixture", "added");
            yield* h.send(2, "full-access", "default", "new model", added);
            assert.equal((yield* h.terminal).status, "completed");
            assert.equal(new Set(h.ownedPids()).size, 2);
            assert.isTrue(
              h.recorded.some(
                (event) => event.type === "message.updated" && event.message.text.includes(added),
              ),
            );
            assert.lengthOf(terminals(h), 2);
          }),
        ),
    );
    it.effect(
      "rejects an already-retired generation with a typed undelivered receipt then recovers",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const f = yield* customModelFixture();
            const h = yield* harness(false, false, false, undefined, {
              liveClock: true,
              body: f.body,
              model: f.model,
              makeRuntime: f.factory,
            });
            yield* f.update("rotate");
            const pid = h.ownedPids()[0]!;
            yield* f.nativeClosed;
            yield* Effect.sync(() => assert.throws(() => process.kill(pid, 0), /ESRCH/));
            const rejected = yield* h
              .send(1, "full-access", "default", "retired", f.model)
              .pipe(Effect.result);
            assert.equal(rejected._tag, "Failure");
            if (rejected._tag === "Failure") {
              assert.equal(rejected.failure._tag, "ProviderAdapterTurnStartError");
              assert.include(
                String(
                  rejected.failure._tag === "ProviderAdapterTurnStartError"
                    ? rejected.failure.cause
                    : rejected.failure,
                ),
                "Custom models changed",
              );
            }
            assert.isFalse(
              (yield* h.readLog!()).some((message) => message.method === "session/prompt"),
            );
            assert.lengthOf(terminals(h), 0);
            yield* h.send(2, "full-access", "default", "recovered", f.model);
            assert.equal((yield* h.terminal).status, "completed");
            assert.equal(new Set(h.ownedPids()).size, 2);
            assert.lengthOf(terminals(h), 1);
          }),
        ),
    );
    it.effect.each(
      (["rotate", "remove"] as const).map((change) => ({
        caseTitle: `preserves partial native output, cancels once and recovers after ${change}`,
        change,
      })),
    )("$caseTitle", ({ change }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* customModelFixture();
          const h = yield* harness(false, false, false, undefined, {
            liveClock: true,
            model: f.model,
            makeRuntime: f.factory,
            body:
              f.body +
              `
          const normalPrompt = onPrompt;
          onPrompt = message => {if (fs.existsSync(__CONTROL_PATH__)) return normalPrompt(message);
            fs.writeFileSync(__CONTROL_PATH__, "started");
            update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Preserved partial answer."}});
          };
        `,
          });
          yield* h.send(1, "full-access", "default", "partial", f.model);
          yield* h.waitForMessage("Preserved partial answer.");
          yield* f.update("add");
          assert.lengthOf(terminals(h), 0);
          yield* f.update(change);
          assert.equal((yield* h.terminal).status, "cancelled");
          assert.isTrue(
            h.recorded.some(
              (event) =>
                event.type === "message.updated" &&
                event.message.text === "Preserved partial answer.",
            ),
          );
          assert.deepEqual(
            notices(h).map((item) => item.summary),
            [
              "Stopped because a custom model's key was replaced or a model was removed or changed in Custom models. Send a message to continue.",
            ],
          );
          yield* h.send(
            2,
            "full-access",
            "default",
            "continue",
            change === "remove" ? "droid-native" : f.model,
          );
          assert.equal((yield* h.terminal).status, "completed");
          assert.deepEqual(
            terminals(h).map((event) => event.status),
            ["cancelled", "completed"],
          );
          assert.equal(new Set(h.ownedPids()).size, 2);
        }),
      ),
    );
  },
);

const nativeModelApi = Effect.fnUntraced(function* (mode: "length" | "retry" | "retry-length") {
  let requests = 0;
  let finish = mode === "retry" ? "stop" : "length";
  let retrying = mode !== "length";
  const server = NodeHttp.createServer(async (request, response) => {
    for await (const _chunk of request);
    requests++;
    if (retrying && requests % 3 !== 0) {
      response.writeHead(429);
      response.end("Synthetic rate limit");
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `data: ${encodeJson({ choices: [{ index: 0, delta: { content: "partial" }, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`,
    );
  });
  yield* Effect.acquireRelease(
    Effect.promise(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))),
    () =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
  );
  const address = server.address();
  if (address === null || typeof address === "string")
    return yield* Effect.die("Missing synthetic native model endpoint");
  return {
    origin: `http://127.0.0.1:${address.port}/v1`,
    requests: () => requests,
    recover: () => {
      finish = "stop";
      retrying = false;
    },
    stopRetries: () => {
      retrying = false;
    },
    retryAgain: () => {
      retrying = true;
      finish = "stop";
    },
  };
});
const nativeModelPrompt = `
  onCancel = () => {state.cancelled = true;};
  onPrompt = async message => {
    state.cancelled = false;
    const selected = models.find(model => model.id === state.model);
    const hold = process.env.HOLD_FIRST_MODEL_LEG === "1" && !fs.existsSync(__CONTROL_PATH__);
    const requestLimit = hold ? Math.min(3, Number(process.env.MODEL_REQUESTS)) : Number(process.env.MODEL_REQUESTS);
    for (let index = 0; index < requestLimit; index++) {
      if (state.cancelled) break;
      const response = await fetch(selected.baseUrl + "/chat/completions", {method: "POST", headers: {authorization: "Bearer " + selected.apiKey}, body: JSON.stringify({model: selected.model, stream: true})});
      const text = await response.text();
      if (response.status === 200 && text.includes('"finish_reason":"stop"')) break;
      if (response.status === 200) update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Partial model output."}});
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (hold) {
      fs.writeFileSync(__CONTROL_PATH__, "held");
      update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Held model leg."}});
      while (!state.cancelled) await new Promise(resolve => setTimeout(resolve, 5));
    }
    reply(message, {stopReason: state.cancelled ? "cancelled" : "end_turn"});
  };
`;
it.layer(testLayer, { excludeTestServices: true })(
  "Droid native model endpoint supervision",
  (it) => {
    it.effect(
      "consumes the retry notice once across same-run process replacement without resetting its budget",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const api = yield* nativeModelApi("retry-length");
            const f = yield* customModelFixture("high", api.origin);
            const h = yield* harness(false, false, false, undefined, {
              liveClock: true,
              body: f.body + nativeModelPrompt,
              model: f.model,
              makeRuntime: f.factory,
              environment: { MODEL_REQUESTS: "8", HOLD_FIRST_MODEL_LEG: "1" },
            });
            const runId = RunId.make("droid-run-1");
            yield* h.send(1, "full-access", "default", "retry first leg", f.model);
            yield* h.waitForMessage("Held model leg.");
            assert.equal(api.requests(), 3);
            const retries = () =>
              notices(h).filter((item) => item.summary.includes("Droid is retrying"));
            assert.lengthOf(retries(), 1);
            assert.equal(retries()[0]?.runId, runId);
            yield* h.runtime.interruptTurn({
              providerThread: h.providerThread,
              providerTurnId: nativeTurn(h, 1).id,
              requestRuntimeRestart: true,
            });
            assert.equal((yield* h.terminal).status, "interrupted");
            api.stopRetries();
            yield* h.send(
              2,
              "full-access",
              "default",
              "replacement leg",
              f.model,
              [],
              undefined,
              runId,
            );
            assert.equal((yield* h.terminal).status, "completed");
            assert.equal(new Set(h.ownedPids()).size, 2);
            // The first leg consumed two retries and one length response. Four
            // more length responses reach the original five-response limit.
            assert.equal(api.requests(), 7);
            assert.lengthOf(retries(), 1);
            assert.isTrue(notices(h).some((item) => item.summary.includes("5 times in a row")));
            api.retryAgain();
            yield* h.send(3, "full-access", "default", "new run retry", f.model);
            assert.equal((yield* h.terminal).status, "completed");
            assert.equal(api.requests(), 9);
            assert.deepEqual(
              retries().map((item) => item.runId),
              [runId, RunId.make("droid-run-3")],
            );
            assert.lengthOf(terminals(h), 3);
          }),
        ),
    );

    it.effect("reports actual endpoint retries once per owned native turn", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const api = yield* nativeModelApi("retry");
          const f = yield* customModelFixture("high", api.origin);
          const h = yield* harness(false, false, false, undefined, {
            liveClock: true,
            body: f.body + nativeModelPrompt,
            model: f.model,
            makeRuntime: f.factory,
            environment: { MODEL_REQUESTS: "8" },
          });
          for (const ordinal of [1, 2]) {
            yield* h.send(ordinal, "full-access", "default", "retry", f.model);
            assert.equal((yield* h.terminal).status, "completed");
          }
          assert.deepEqual(
            notices(h).map((item) => [item.runId, item.summary]),
            [1, 2].map((ordinal) => [
              RunId.make(`droid-run-${ordinal}`),
              "The model endpoint answered HTTP 429 (rate limited). Droid is retrying it, which can take a few minutes.",
            ]),
          );
          assert.equal(api.requests(), 6);
          assert.lengthOf(h.ownedPids(), 1);
        }),
      ),
    );
    it.effect("starts a fresh broker budget for each native turn on the same process", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const api = yield* nativeModelApi("length");
          const f = yield* customModelFixture("high", api.origin);
          const h = yield* harness(false, false, false, undefined, {
            liveClock: true,
            body: f.body + nativeModelPrompt,
            model: f.model,
            makeRuntime: f.factory,
            environment: { MODEL_REQUESTS: "3" },
          });
          for (const ordinal of [1, 2]) {
            yield* h.send(ordinal, "full-access", "default", "three requests", f.model);
            assert.equal((yield* h.terminal).status, "completed");
          }
          assert.equal(api.requests(), 6);
          assert.lengthOf(notices(h), 0);
          assert.lengthOf(h.ownedPids(), 1);
          assert.lengthOf(terminals(h), 2);
        }),
      ),
    );
    it.effect(
      "ends the broker request loop truthfully once and replaces the native process for recovery",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const api = yield* nativeModelApi("length");
            const f = yield* customModelFixture("high", api.origin);
            const h = yield* harness(false, false, false, undefined, {
              liveClock: true,
              body: f.body + nativeModelPrompt,
              model: f.model,
              makeRuntime: f.factory,
              environment: { MODEL_REQUESTS: "8" },
            });
            yield* h.send(1, "full-access", "default", "loop", f.model);
            const limited = yield* h.terminal;
            assert.equal(limited.status, "completed");
            const truncation = h.recorded.find(
              (event) =>
                event.type === "turn_item.updated" && event.turnItem.type === "notification",
            );
            if (
              truncation?.type !== "turn_item.updated" ||
              truncation.turnItem.type !== "notification"
            )
              return yield* Effect.die("Missing broker limit outcome");
            assert.deepEqual(truncation.turnItem.source, {
              kind: "output_truncated",
              stopReason: "max_tokens",
            });
            const retiredPid = h.ownedPids()[0]!;
            const alive = yield* Effect.sync(() => {
              try {
                process.kill(retiredPid, 0);
                return true;
              } catch {
                return false;
              }
            });
            assert.isFalse(alive);

            assert.equal(api.requests(), 5);
            assert.deepEqual(
              notices(h).map((item) => item.summary),
              [
                "The model stopped at its output limit 5 times in a row and Droid kept asking it to continue. Scient ended the turn to stop the request loop.",
              ],
            );
            assert.isTrue(
              h.recorded.some(
                (event) =>
                  event.type === "message.updated" &&
                  event.message.text.includes("Partial model output."),
              ),
            );
            api.recover();
            yield* h.send(2, "full-access", "default", "recovery", f.model);
            assert.equal((yield* h.terminal).status, "completed");
            assert.equal(api.requests(), 6);
            assert.equal(new Set(h.ownedPids()).size, 2);
            assert.lengthOf(terminals(h), 2);
            assert.lengthOf(notices(h), 1);
          }),
        ),
    );
    it.effect.each(
      [false, true].map((replace) => ({
        caseTitle: `preserves the Scient run budget across a replacement attempt, new process=${replace}`,
        replace,
      })),
    )("$caseTitle", ({ replace }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const api = yield* nativeModelApi("length");
          const f = yield* customModelFixture("high", api.origin);
          const h = yield* harness(false, false, false, undefined, {
            liveClock: true,
            body: f.body + nativeModelPrompt,
            model: f.model,
            makeRuntime: f.factory,
            environment: { MODEL_REQUESTS: "3", HOLD_FIRST_MODEL_LEG: replace ? "1" : "0" },
          });
          const runId = RunId.make("droid-run-1");
          yield* h.send(1, "full-access", "default", "first leg", f.model);
          if (replace) {
            yield* h.waitForMessage("Held model leg.");
            assert.lengthOf(terminals(h), 0);
          } else assert.equal((yield* h.terminal).status, "completed");
          assert.equal(api.requests(), 3);
          if (replace) {
            yield* h.runtime.interruptTurn({
              providerThread: h.providerThread,
              providerTurnId: nativeTurn(h, 1).id,
              requestRuntimeRestart: true,
            });
            assert.equal((yield* h.terminal).status, "interrupted");
          }
          yield* h.send(
            2,
            "full-access",
            "default",
            "replacement leg",
            f.model,
            [],
            undefined,
            runId,
          );
          assert.equal((yield* h.terminal).status, "completed");
          assert.equal(api.requests(), 5);
          assert.lengthOf(notices(h), 1);
          assert.equal(notices(h)[0]?.runId, runId);
          assert.equal(new Set(h.ownedPids()).size, replace ? 2 : 1);
          api.recover();
          yield* h.send(3, "full-access", "default", "new run", f.model);
          assert.equal((yield* h.terminal).status, "completed");
          assert.equal(api.requests(), 6);
          assert.lengthOf(terminals(h), 3);
          assert.lengthOf(notices(h), 1);
        }),
      ),
    );
  },
);
