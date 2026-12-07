// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  OmpSettings,
  ChatAttachmentId,
  CheckpointId,
  EnvironmentId,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  MessageId,
  NodeId,
  McpServerName,
  ProviderInstanceId,
  ProviderSessionId,
  ProjectId,
  RunId,
  RunAttemptId,
  ThreadId,
  type ChatAttachment,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  type ResolvedMcpServer,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { ompProcessEnvironment } from "../../provider/omp/OmpEnvironment.ts";
import { OMP_PENDING_CONNECTION_DETAIL } from "../../provider/omp/OmpModel.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import { OmpRpcCommandError } from "effect-omp-rpc/errors";
import type { OmpRpcNotification } from "effect-omp-rpc/client";
import { OMP_KNOWN_EVENT_TYPES, type OmpRpcResponse } from "effect-omp-rpc/schema";
import * as ServerConfig from "../../config.ts";
import { makeOmpRedaction, type OmpRpcProcess } from "../../provider/omp/OmpRpcProcess.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { makeOmpAdapterV2 } from "./OmpAdapterV2.ts";
import { makeOmpRpcClient } from "effect-omp-rpc/client";
import {
  makeOmpCaptureReplay,
  type OmpCaptureName,
  type OmpCaptureReplay,
} from "../../provider/omp/OmpCaptureReplay.testFixtures.ts";
import * as TestClock from "effect/testing/TestClock";
import * as Fiber from "effect/Fiber";
import { scriptedOmpRpc } from "../../provider/testUtils/scriptedOmpRpc.ts";
import { ompTarget, type OmpTarget } from "../../provider/omp/OmpTarget.ts";
import {
  scientAgentTarget,
  scientAgentProcessEnvironment,
} from "../../provider/scient/ScientAgentTarget.ts";
import type {
  ProviderAdapterV2Event,
  ProviderAdapterV2Error,
} from "@t3tools/provider-core/server/ProviderAdapter";
const decodeOmpSettings = Schema.decodeEffect(OmpSettings);

const TestLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  Layer.succeed(HostProcess.Platform, "darwin"),
  IdAllocator.layer,
  McpProviderSessions.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "scient-omp-v2-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);
const success = (command: string): OmpRpcResponse => ({
  id: command,
  type: "response",
  command,
  success: true,
  data: {},
});
const harness = Effect.fnUntraced(function* (
  ignoreModelWrite = false,
  behavior?: {
    readonly model?: string;
    readonly threadId?: ThreadId;
    readonly environment?: NodeJS.ProcessEnv;
    readonly binaryPath?: string;
    readonly homePath?: string;
    readonly profile?: string;
    readonly cwd?: string;
    readonly workspace?: {
      readonly folders: ReadonlyArray<{
        readonly name: string;
        readonly path: string;
        readonly isGitRepository: boolean;
      }>;
      readonly extraRoots: ReadonlyArray<string>;
    };
    readonly prepareOpen?: (
      input: Parameters<Effect.Success<ReturnType<typeof makeOmpAdapterV2>>["openSession"]>[0],
      adapter: Effect.Success<ReturnType<typeof makeOmpAdapterV2>>,
    ) => Effect.Effect<void>;
    readonly initialNativeThreadId?: string;
    readonly ignoreFreshWrite?: boolean;
    readonly misreportResume?: boolean;
    readonly target?: OmpTarget;
    readonly shutdownUncertain?: boolean;
    readonly shutdownSignalConfirmed?: boolean;
    readonly makeProcess?: Parameters<typeof makeOmpAdapterV2>[0]["makeProcess"];
    readonly promptSuggestions?: boolean;
    readonly onAccountSignedOut?: Effect.Effect<void>;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const notifications = yield* Queue.unbounded<OmpRpcNotification, Cause.Done>();
  const promptDelivered = yield* Deferred.make<void>();
  let freshSessions = 0;
  let switches = 0;
  let prompts = 0;
  let continuations = 0;
  let eventFilterWrites = 0;
  let processTarget: OmpTarget | undefined;
  let processStateRoot: string | undefined;
  let processSessionDir: string | undefined;
  const target = behavior?.target ?? ompTarget;
  const scientific = target.driverKind === scientAgentTarget.driverKind;
  const ownedHome = path.join(config.stateDir, "scient-agent", "instances", "scient-v2-test");
  const environment =
    behavior?.environment ??
    (scientific
      ? scientAgentProcessEnvironment({
          root: ownedHome,
          platform: yield* HostProcess.Platform,
          baseEnv: { OMP_PROFILE: "foreign-omp-profile", PI_CODING_AGENT_DIR: "/foreign/omp-home" },
        })
      : {});
  let model = { provider: "test", id: "initial" };
  const instanceId = ProviderInstanceId.make(scientific ? "scient-v2-test" : "omp-v2-test");
  const threadId =
    behavior?.threadId ??
    ThreadId.make(`omp-v2-${yield* (yield* SecureRandom.SecureRandom).uuidV4()}`);
  const modelSelection = { instanceId, model: behavior?.model ?? "test/selected" };
  const runtimePolicy = {
    cwd: behavior?.cwd ?? config.stateDir,
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    ...(behavior?.workspace === undefined ? {} : { workspace: behavior.workspace }),
  };
  const adapter = yield* makeOmpAdapterV2({
    ...(behavior?.onAccountSignedOut ? { onAccountSignedOut: behavior.onAccountSignedOut } : {}),
    target,
    instanceId,
    settings: yield* decodeOmpSettings({
      binaryPath: behavior?.binaryPath ?? (scientific ? "scient-agent" : "omp"),
      ...(behavior?.homePath ? { homePath: behavior.homePath } : {}),
      ...(behavior?.profile ? { profile: behavior.profile } : {}),
    }),
    ...(scientific ? { homePath: ownedHome } : {}),
    environment,
    spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
    fileSystem: fs,
    path,
    random: yield* SecureRandom.SecureRandom,
    serverConfig: config,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    continuations: {
      offer: () =>
        Effect.sync(() => {
          continuations += 1;
        }),
    },
    makeProcess:
      behavior?.makeProcess ??
      ((options) =>
        Effect.gen(function* () {
          processTarget = options.target;
          processStateRoot = options.env?.SCIENT_AGENT_ROOT;
          processSessionDir = options.sessionDir;
          const sessionDir = options.sessionDir;
          if (!sessionDir) return yield* Effect.die("Missing owned session directory");
          let sessionFile = path.join(sessionDir, "session.jsonl");
          let sessionId = "session";
          const sessions = new Map([[sessionFile, sessionId]]);
          yield* fs.writeFileString(sessionFile, "{}\n").pipe(Effect.orDie);

          const client: OmpRpcProcess = {
            version: scientific ? "0.1.0" : "18.3.1",
            runtimeVersion: scientific ? "18.4.8" : "18.3.1",
            redaction: makeOmpRedaction({}, []),
            shutdown: Effect.succeed({
              code: behavior?.shutdownUncertain || behavior?.shutdownSignalConfirmed ? null : 0,
              exited: behavior?.shutdownSignalConfirmed === true,
              forced: behavior?.shutdownUncertain === true,
              stderrTail: "",
            }),
            ready: Effect.succeed({
              type: "ready",
              protocolVersion: 2,
              supportedProtocolVersions: [2],
              maxFrameBytes: 1_048_576,
              maxReassembledFrameBytes: 67_108_864,
            }),
            events: Stream.fromQueue(notifications),
            flushEvents: () => Queue.offer(notifications, { _tag: "Drain" }).pipe(Effect.asVoid),
            command: (body) =>
              Effect.gen(function* () {
                // This legacy fixture exercises destructive Stop and lock ownership.
                if (body.type === "abort_and_restore_queue")
                  return yield* new OmpRpcCommandError({
                    command: body.type,
                    detail: "Abort is not scripted by this peer.",
                  });
                if (body.type === "new_session" && !behavior?.ignoreFreshWrite) {
                  freshSessions += 1;
                  sessionId = `fresh-${freshSessions}`;
                  sessionFile = path.join(sessionDir, `${sessionId}.jsonl`);
                  sessions.set(sessionFile, sessionId);
                  yield* fs.writeFileString(sessionFile, "{}\n").pipe(Effect.orDie);
                }
                return success(body.type);
              }),
            prompt: () =>
              Effect.gen(function* () {
                prompts += 1;
                yield* Deferred.succeed(promptDelivered, undefined);
                return success("prompt");
              }),
            steer: () => Effect.succeed(success("steer")),
            followUp: () => Effect.succeed(success("follow_up")),
            abort: () => Effect.succeed(success("abort")),
            getState: () =>
              Effect.sync(() => ({
                sessionFile,
                sessionId,
                model,
                isStreaming: false,
                isCompacting: false,
              })),
            getModels: () => Effect.succeed({ models: [] }),
            getCommands: () => Effect.succeed({ commands: [] }),
            setModel: (provider, id) =>
              Effect.sync(() => {
                if (!ignoreModelWrite) model = { provider, id };
                return success("set_model");
              }),
            setThinkingLevel: () => Effect.succeed(success("set_thinking_level")),
            compact: () => Effect.succeed(success("compact")),
            switchSession: (requested) =>
              Effect.sync(() => {
                switches += 1;
                if (!behavior?.misreportResume) {
                  sessionFile = requested;
                  sessionId = sessions.get(requested) ?? "unrecognized";
                }
                return { cancelled: false };
              }),
            setSubagentSubscription: () => Effect.succeed(success("set_subagent_subscription")),
            setEventFilter: (filter) =>
              Effect.sync(() => {
                eventFilterWrites += 1;
                return { events: filter === null ? null : [...filter] };
              }),
            limits: Effect.succeed({
              maxFrameBytes: 1_048_576,
              maxReassembledFrameBytes: 67_108_864,
            }),
            setHostTools: () => Effect.succeed(success("set_host_tools")),
            setHostUriSchemes: () => Effect.succeed(success("set_host_uri_schemes")),
            extensionUiResponse: () => Effect.void,
            hostToolUpdate: () => Effect.void,
            hostToolResult: () => Effect.void,
            hostUriResult: () => Effect.void,
            close: () => Effect.void,
          };
          return client;
        })),
  });
  const openInput = {
    threadId,
    providerSessionId: ProviderSessionId.make("omp-v2-session"),
    modelSelection,
    runtimePolicy,
    ...(behavior?.initialNativeThreadId === undefined
      ? {}
      : { initialNativeThreadId: behavior.initialNativeThreadId }),
    ...(behavior?.promptSuggestions === undefined
      ? {}
      : { promptSuggestions: Effect.succeed(behavior.promptSuggestions) }),
  };
  yield* behavior?.prepareOpen?.(openInput, adapter) ?? Effect.void;
  const runtime = yield* adapter.openSession(openInput);
  const providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
  const now = yield* DateTime.now;
  const appThread: OrchestrationV2AppThread = {
    id: threadId,
    projectId: ProjectId.make("omp-v2-project"),
    title: "OMP parity",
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
  const input = {
    appThread,
    threadId,
    providerThread,
    modelSelection,
    runtimePolicy,
    runId: RunId.make("omp-v2-run"),
    runOrdinal: 1,
    providerTurnOrdinal: 1,
    attemptId: RunAttemptId.make("omp-v2-attempt"),
    rootNodeId: NodeId.make("omp-v2-root"),
    message: {
      messageId: MessageId.make("omp-v2-message"),
      text: "Hello",
      attachments: [],
      createdBy: "user" as const,
      creationSource: "web" as const,
    },
  };
  const projected = yield* Queue.unbounded<ProviderAdapterV2Event>();
  const recorded: ProviderAdapterV2Event[] = [];
  yield* runtime.events.pipe(
    Stream.runForEach((event) => Queue.offer(projected, event)),
    Effect.forkScoped,
  );
  const takeUntil = Effect.fnUntraced(function* (
    predicate: (event: ProviderAdapterV2Event) => boolean,
  ) {
    while (true) {
      const event = yield* Queue.take(projected).pipe(
        Effect.timeout("3 seconds"),
        TestClock.withLive,
      );
      recorded.push(event);
      if (predicate(event)) return event;
    }
  });
  return {
    runtime,
    adapter,
    openInput,
    input,
    fs,
    path,
    config,
    ownedHome,
    processTarget,
    processStateRoot,
    processSessionDir,
    eventFilterWrites: () => eventFilterWrites,
    prompts: () => prompts,
    continuations: () => continuations,
    freshSessions: () => freshSessions,
    switches: () => switches,
    promptDelivered,
    notifications,
    recorded,
    projected,
    takeUntil,
  };
});

const imageHarness = Effect.fnUntraced(function* (
  maxFrameBytes = 1_048_576,
  configuration: Partial<Parameters<typeof scriptedOmpRpc>[0]> = {},
  target = ompTarget,
) {
  const peer = scriptedOmpRpc({
    models: [{ provider: "test", id: "selected", input: ["text", "image"], contextWindow: null }],
    initial: { provider: "test", id: "selected" },
    maxFrameBytes,
    ...configuration,
  });
  const h = yield* harness(false, { makeProcess: peer.makeProcess, target });
  yield* h.fs.makeDirectory(h.config.attachmentsDir, { recursive: true });
  const image = Effect.fnUntraced(function* (id: string, size: number) {
    const stored = h.path.join(h.config.attachmentsDir, `${id}.png`);
    yield* h.fs.writeFile(stored, new Uint8Array(size).fill(7));
    return {
      type: "image" as const,
      id,
      name: `${id}.png`,
      mimeType: "image/png",
      sizeBytes: size,
    };
  });
  const send = Effect.fnUntraced(function* (
    ordinal: number,
    text: string,
    attachments: ReadonlyArray<ChatAttachment>,
  ) {
    yield* h.runtime.startTurn({
      ...h.input,
      runId: RunId.make(`image-run-${ordinal}`),
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId: RunAttemptId.make(`image-attempt-${ordinal}`),
      rootNodeId: NodeId.make(`image-root-${ordinal}`),
      message: {
        ...h.input.message,
        messageId: MessageId.make(`image-message-${ordinal}`),
        text,
        attachments,
      },
    });
    yield* peer.finish();
    const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
    if (terminal.type !== "turn.terminal") return yield* Effect.die("Missing image terminal");
    assert.equal(terminal.status, "completed");
    return peer.state.prompts.at(-1)!;
  });
  return { ...h, peer, image, send };
});
const reasoningModel = (
  provider: string,
  id: string,
  levels: ReadonlyArray<string> = ["low", "high"],
  defaultLevel = "low",
) => ({
  provider,
  id,
  reasoning: true,
  input: ["text"],
  thinking: { mode: "effort", efforts: levels, defaultLevel },
});
const modelHarness = Effect.fnUntraced(function* (
  configuration: Partial<Parameters<typeof scriptedOmpRpc>[0]> = {},
) {
  const peer = scriptedOmpRpc({
    models: [reasoningModel("vendor", "a"), reasoningModel("vendor", "b")],
    initial: { provider: "vendor", id: "a", level: "high" },
    ...configuration,
  });
  const h = yield* harness(false, { model: "vendor/a", makeProcess: peer.makeProcess });
  peer.state.log.length = 0;
  const start = (ordinal: number, model: string, level?: string, text = "Select honestly") =>
    h.runtime.startTurn({
      ...h.input,
      runId: RunId.make(`model-run-${ordinal}`),
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId: RunAttemptId.make(`model-attempt-${ordinal}`),
      rootNodeId: NodeId.make(`model-root-${ordinal}`),
      modelSelection: {
        instanceId: h.input.modelSelection.instanceId,
        model,
        ...(level === undefined ? {} : { options: [{ id: "thinkingLevel", value: level }] }),
      },
      message: { ...h.input.message, text },
    });
  const terminal = () => h.takeUntil((event) => event.type === "turn.terminal");
  const mutations = () => peer.state.log.filter((entry) => entry.startsWith("set_"));
  return { ...h, peer, start, terminal, mutations };
});

const ordinaryToolsHarness = Effect.fnUntraced(function* (
  environment: Readonly<Record<string, string>> = {},
) {
  const h = yield* imageHarness(1_048_576, { environment });
  yield* h.runtime.startTurn(h.input);
  yield* h.peer.promptDelivered();
  yield* h.peer.emit([{ type: "agent_start" }]);
  const latestTools = () => [
    ...new Map(
      h.recorded.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [[event.turnItem.id, event.turnItem] as const]
          : [],
      ),
    ).values(),
  ];
  const tool = (id: string) =>
    latestTools().find((item) => item.nativeItemRef?.nativeId?.endsWith(`:${id}`));
  const isCall = (item: OrchestrationV2TurnItem, id: string) =>
    item.nativeItemRef?.nativeId?.endsWith(`:${id}`) === true;
  /** The call's latest row, typed or generic. */
  const row = (id: string) =>
    h.recorded
      .flatMap((event) =>
        event.type === "turn_item.updated" && isCall(event.turnItem, id) ? [event.turnItem] : [],
      )
      .at(-1);
  const untilRow = (id: string, status: string) =>
    h.takeUntil(
      (event) =>
        event.type === "turn_item.updated" &&
        isCall(event.turnItem, id) &&
        event.turnItem.status === status,
    );
  const untilTool = (id: string, status?: string) =>
    h.takeUntil(
      (event) =>
        event.type === "turn_item.updated" &&
        event.turnItem.type === "dynamic_tool" &&
        event.turnItem.nativeItemRef?.nativeId?.endsWith(`:${id}`) === true &&
        (status === undefined || event.turnItem.status === status),
    );
  const stop = Effect.gen(function* () {
    const turn = h.recorded.find((event) => event.type === "provider_turn.updated");
    if (!turn || turn.type !== "provider_turn.updated")
      return yield* Effect.die("Missing tool turn");
    yield* h.runtime.interruptTurn({
      providerThread: h.input.providerThread,
      providerTurnId: turn.providerTurn.id,
    });
    return yield* h.takeUntil((event) => event.type === "turn.terminal");
  });
  return { ...h, tool, row, untilRow, latestTools, untilTool, stop: () => stop };
});
const nativeToolStart = (id: string, name: string, args: unknown) => ({
  type: "tool_execution_start",
  toolCallId: id,
  toolName: name,
  args,
});
const nativeToolEnd = (id: string, name: string, result: unknown, isError = false) => ({
  type: "tool_execution_end",
  toolCallId: id,
  toolName: name,
  result,
  isError,
});

const encodeDiagnostic = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeImagePath = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String));
const decodeNativeBootstrap = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      endpoint: Schema.NullOr(Schema.String),
      authorization: Schema.NullOr(Schema.String),
      awareness: Schema.String,
      connectors: Schema.optional(
        Schema.Array(
          Schema.Struct({
            serverName: Schema.String,
            displayName: Schema.String,
            url: Schema.String,
          }),
        ),
      ),
      settingsServers: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
);
const attachedImagePaths = (message: string | undefined) =>
  (message ?? "")
    .split("\n")
    .filter((line) => line.startsWith('"') && line.includes("attachments"))
    .map((value) => decodeImagePath(value));

const capturedTurn = Effect.fnUntraced(function* (name: OmpCaptureName, interrupt = false) {
  const path = yield* Path.Path;
  let replay: OmpCaptureReplay | undefined;
  const h = yield* harness(false, {
    model: "scient-stub/stub-model",
    makeProcess: (options) =>
      Effect.gen(function* () {
        if (!options.sessionDir)
          return yield* Effect.die("Missing native capture session directory");
        let ordinal = 0;
        replay = yield* makeOmpCaptureReplay(name, (command) => {
          if (command.type === "abort_and_restore_queue")
            return {
              id: command.id,
              type: "response",
              command: command.type,
              success: false,
              error: "Unknown command: abort_and_restore_queue",
            };
          if (command.type === "new_session") ordinal++;
          if (command.type !== "get_state") return undefined;
          const sessionFile = path.join(options.sessionDir!, `capture-session-${ordinal}.jsonl`);
          NodeFS.writeFileSync(sessionFile, "{}\n");
          return {
            id: command.id,
            type: "response",
            command: command.type,
            success: true,
            data: {
              sessionId: `capture-session-${ordinal}`,
              sessionFile,
              model: { provider: "scient-stub", id: "stub-model" },
              thinkingLevel: "off",
              isStreaming: false,
              hasPendingAsyncWork: false,
              isSettled: true,
            },
          };
        });
        const client = yield* makeOmpRpcClient(replay.io);
        return {
          ...client,
          version: "18.3.1",
          runtimeVersion: "18.3.1",
          redaction: makeOmpRedaction({}, []),
          shutdown: replay.io.close!.pipe(Effect.as({ code: 0, forced: false, stderrTail: "" })),
        };
      }),
  });
  if (!replay) return yield* Effect.die("Missing actual capture transport");
  yield* h.runtime.startTurn({ ...h.input, message: { ...h.input.message, text: "Say hello." } });
  let interrupting: Fiber.Fiber<void, ProviderAdapterV2Error> | undefined;
  while (true) {
    const event = yield* h.takeUntil(() => true);
    if (
      interrupt &&
      !interrupting &&
      event.type === "message.updated" &&
      event.message.text.length > 0
    ) {
      const turn = h.recorded.find((event) => event.type === "provider_turn.updated");
      if (turn?.type !== "provider_turn.updated")
        return yield* Effect.die("Missing native capture turn");
      interrupting = yield* h.runtime
        .interruptTurn({
          providerThread: h.input.providerThread,
          providerTurnId: turn.providerTurn.id,
        })
        .pipe(Effect.forkScoped);
    }
    if (event.type === "turn.terminal") break;
  }
  if (interrupting) yield* Fiber.join(interrupting);
  yield* replay.releaseLateFrames;
  yield* Effect.sleep("50 millis").pipe(TestClock.withLive);
  const late = yield* Queue.clear(h.projected);
  const latestItems = [
    ...new Map(
      h.recorded.flatMap((event) =>
        event.type === "turn_item.updated" ? [[event.turnItem.id, event.turnItem] as const] : [],
      ),
    ).values(),
  ];
  return {
    ...h,
    replay,
    late,
    latestItems,
    terminal: h.recorded.filter((event) => event.type === "turn.terminal"),
    assistant: latestItems.filter((item) => item.type === "assistant_message"),
    retries: h.recorded.flatMap((event) =>
      event.type === "turn_item.updated" &&
      event.turnItem.type === "error" &&
      event.turnItem.retry &&
      event.turnItem.status === "running"
        ? [event.turnItem]
        : [],
    ),
  };
});

it.layer(TestLayer)("OmpAdapterV2", (it) => {
  it.effect.each(
    [ompTarget, scientAgentTarget].map((target) => ({
      caseTitle: `${target.name} publishes only real content blocks and settles reasoning before turn end`,
      target,
    })),
  )("$caseTitle", ({ target }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [{ provider: "test", id: "selected", input: ["text"] }],
          initial: { provider: "test", id: "selected" },
        });
        const h = yield* harness(false, { target, makeProcess: peer.makeProcess });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        const envelope = { role: "assistant", responseId: "answer-response", content: [] };
        const update = (type: string, contentIndex: number, content: string) => ({
          type: "message_update",
          messageId: "answer",
          message: envelope,
          assistantMessageEvent: {
            type,
            contentIndex,
            ...(type.endsWith("delta") ? { delta: content } : { content }),
          },
        });
        const end = {
          type: "message_end",
          messageId: "answer",
          message: {
            ...envelope,
            stopReason: "stop",
            content: [
              { type: "thinking", thinking: "Reason" },
              { type: "text", text: "Final answer" },
              { type: "text", text: "Snapshot only" },
            ],
          },
        };
        yield* peer.emit([
          { type: "agent_start" },
          {
            type: "message_start",
            messageId: "tool-envelope",
            message: { role: "assistant", content: [{ type: "toolCall" }] },
          },
          {
            type: "message_end",
            messageId: "tool-envelope",
            message: {
              role: "assistant",
              content: [{ type: "toolCall" }],
              stopReason: "toolUse",
            },
          },
          nativeToolStart("read", "read", { path: "fixture.txt" }),
          nativeToolEnd("read", "read", { content: [{ type: "text", text: "File" }] }),
          { type: "message_start", messageId: "answer", message: envelope },
          update("thinking_delta", 0, "Reason"),
          update("thinking_end", 0, "Reason"),
          update("text_delta", 1, "Draft"),
          update("text_end", 1, "Final answer"),
          update("text_end", 2, "Snapshot only"),
          end,
          end,
          update("text_delta", 1, "LATE"),
        ]);
        yield* h.takeUntil(
          (e) =>
            e.type === "message.updated" &&
            e.message.text === "Snapshot only" &&
            !e.message.streaming,
        );
        assert.isFalse(h.recorded.some((e) => e.type === "turn.terminal"));
        assert.isTrue(
          h.recorded.some(
            (e) =>
              e.type === "turn_item.updated" &&
              e.turnItem.type === "reasoning" &&
              !e.turnItem.streaming,
          ),
        );
        yield* peer.finish();
        yield* h.takeUntil((e) => e.type === "turn.terminal");
        const latestMessages = [
          ...new Map(
            h.recorded.flatMap((e) =>
              e.type === "message.updated" ? [[e.message.id, e.message] as const] : [],
            ),
          ).values(),
        ];
        assert.deepEqual(
          latestMessages.map((m) => [m.text, m.streaming]),
          [
            ["Final answer", false],
            ["Snapshot only", false],
          ],
        );
        assert.isFalse(
          h.recorded.some((e) => e.type === "message.updated" && e.message.text.length === 0),
        );
        const latestItems = [
          ...new Map(
            h.recorded.flatMap((e) =>
              e.type === "turn_item.updated" ? [[e.turnItem.id, e.turnItem] as const] : [],
            ),
          ).values(),
        ];
        assert.deepEqual(
          latestItems.map((item) => [item.type, item.ordinal, item.status]),
          [
            ["dynamic_tool", 101, "completed"],
            ["reasoning", 102, "completed"],
            ["assistant_message", 103, "completed"],
            ["assistant_message", 104, "completed"],
          ],
        );
      }),
    ),
  );

  it.effect("retains an unobserved writer lock through manager scope finalization", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const nativeScope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(nativeScope, Exit.void));
        const h = yield* harness(false, { shutdownUncertain: true }).pipe(
          Effect.provideService(Scope.Scope, nativeScope),
        );
        assert.ok(h.processSessionDir);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const lockPath = path.join(h.processSessionDir, ".session.lock");
        const token = yield* fs.readFileString(lockPath);
        yield* Scope.close(nativeScope, Exit.void);
        const blocked = yield* h.adapter
          .openSession({
            ...h.openInput,
            providerSessionId: ProviderSessionId.make("omp-v2-replacement"),
          })
          .pipe(Effect.flip);
        assert.include(blocked.cause, {
          code: "session_busy",
          detail: "This Oh My Pi conversation is already open.",
        });
        assert.equal(yield* fs.readFileString(lockPath), token);
        yield* fs.remove(lockPath);
      }),
    ),
  );
  it.effect(
    "releases a confirmed signal exit and protects a replacement from the delayed finalizer",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const nativeScope = yield* Scope.make();
          yield* Effect.addFinalizer(() => Scope.close(nativeScope, Exit.void));
          const h = yield* harness(false, { shutdownSignalConfirmed: true }).pipe(
            Effect.provideService(Scope.Scope, nativeScope),
          );
          assert.ok(h.processSessionDir);
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const lockPath = path.join(h.processSessionDir, ".session.lock");
          yield* h.runtime.startTurn(h.input);
          yield* Deferred.await(h.promptDelivered);
          const offered = yield* h.takeUntil(
            (event) =>
              event.type === "provider_turn.updated" && event.providerTurn.status === "running",
          );
          if (offered.type !== "provider_turn.updated")
            return yield* Effect.die("No owned native turn");
          yield* h.runtime.interruptTurn({
            providerThread: h.input.providerThread,
            providerTurnId: offered.providerTurn.id,
          });
          assert.isFalse(yield* fs.exists(lockPath));
          yield* fs.writeFileString(lockPath, "replacement-token\n");
          yield* Scope.close(nativeScope, Exit.void);
          assert.equal(yield* fs.readFileString(lockPath), "replacement-token\n");
          yield* fs.remove(lockPath);
        }),
      ),
  );
  it.effect.each(
    [false, true].map((uncertain) => ({
      caseTitle: uncertain
        ? "retains the exact conversation lock when shutdown cannot prove exit"
        : "releases its conversation lock after confirmed Stop while its manager scope remains open",
      uncertain,
    })),
  )("$caseTitle", ({ uncertain }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, { shutdownUncertain: uncertain });
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        assert.ok(h.processSessionDir);
        const lockPath = path.join(h.processSessionDir, ".session.lock");
        const token = yield* fs.readFileString(lockPath);
        yield* h.runtime.startTurn(h.input);
        yield* Deferred.await(h.promptDelivered);
        const offered = yield* h.takeUntil(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running",
        );
        if (offered.type !== "provider_turn.updated")
          return yield* Effect.die("No owned native turn");
        const result = yield* Effect.result(
          h.runtime.interruptTurn({
            providerThread: h.input.providerThread,
            providerTurnId: offered.providerTurn.id,
          }),
        );
        if (uncertain) {
          assert.equal(result._tag, "Failure");
          assert.equal(yield* fs.readFileString(lockPath), token);
        } else {
          assert.equal(result._tag, "Success");
          assert.isFalse(yield* fs.exists(lockPath));
        }
      }),
    ),
  );
  it.effect.each(
    [false, true].map((uncertain) => ({
      caseTitle: uncertain
        ? "preserves the original process failure and lock when EOF cannot confirm exit"
        : "releases the exact exited writer on unexpected EOF before publishing failure",
      uncertain,
    })),
  )("$caseTitle", ({ uncertain }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, { shutdownUncertain: uncertain });
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        assert.ok(h.processSessionDir);
        const lockPath = path.join(h.processSessionDir, ".session.lock");
        const token = yield* fs.readFileString(lockPath);
        yield* h.runtime.startTurn(h.input);
        yield* Deferred.await(h.promptDelivered);
        yield* Queue.end(h.notifications);
        const failed = yield* h.takeUntil(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "failed",
        );
        if (failed.type !== "provider_turn.updated")
          return yield* Effect.die("No owned failed turn");
        assert.equal(failed.threadId, h.input.threadId);
        assert.equal(failed.providerTurn.nodeId, h.input.rootNodeId);
        assert.equal(failed.providerTurn.runAttemptId, h.input.attemptId);
        if (uncertain) assert.equal(yield* fs.readFileString(lockPath), token);
        else assert.isFalse(yield* fs.exists(lockPath));
      }),
    ),
  );

  it.effect(
    "delivers native OMP images inline or through read according to actual RPC frame bytes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* imageHarness();
          const small = yield* h.send(1, "small", [yield* h.image("small", 600 * 1024)]);
          assert.lengthOf(small.frame.images ?? [], 1);
          assert.equal(
            small.frame.message,
            `small\n\n[Attached image "small.png" is saved at: ${yield* h.fs.realPath(h.path.join(h.config.attachmentsDir, "small.png"))}]`,
          );
          assert.isAtMost(small.bytes, 1_048_576);
          assert.equal(Buffer.from(small.frame.images![0]!.data, "base64").length, 600 * 1024);
          for (const [ordinal, size] of [
            [2, 900 * 1024],
            [3, 3 * 1024 * 1024],
          ] as const) {
            const large = yield* h.send(ordinal, "large", [
              yield* h.image(`large-${ordinal}`, size),
            ]);
            assert.lengthOf(large.frame.images ?? [], 0);
            assert.include(large.frame.message ?? "", "read tool");
            const paths = attachedImagePaths(large.frame.message);
            assert.deepEqual(paths, [
              yield* h.fs.realPath(h.path.join(h.config.attachmentsDir, `large-${ordinal}.png`)),
            ]);
            assert.equal(Number((yield* h.fs.stat(paths[0]!)).size), size);
            assert.isAtMost(large.bytes, 1_048_576);
          }
          assert.lengthOf(
            h.recorded.filter((event) => event.type === "turn.terminal"),
            3,
          );
        }),
      ),
  );
  it.effect.each([ompTarget, scientAgentTarget])(
    "lists document extraction, SVG files, and captured data for $name",
    (target) =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* imageHarness(1_048_576, {}, target);
          const document = h.path.join(h.config.attachmentsDir, "report.docx");
          const svg = h.path.join(h.config.attachmentsDir, "report.svg");
          yield* h.fs.writeFileString(document, "document bytes");
          yield* h.fs.writeFileString(`${document}.txt`, "Calibration 946");
          yield* h.fs.writeFileString(svg, "<svg/>");
          const captured = {
            ...(yield* h.image("captured", 1)),
            source: {
              kind: "snap-shot" as const,
              capturedAt: "2026-10-26T00:00:00.000Z",
              appName: "Editor",
              windowTitle: "report",
              accessibleText: "Captured measurement",
            },
          };
          const sent = yield* h.send(1, "Read these", [
            {
              type: "file",
              id: ChatAttachmentId.make("report"),
              name: "report.docx",
              mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              sizeBytes: 14,
            },
            {
              type: "file",
              id: ChatAttachmentId.make("report"),
              name: "report.svg",
              mimeType: "image/svg+xml",
              sizeBytes: 6,
            },
            captured,
          ]);
          const realDocument = yield* h.fs.realPath(document);
          assert.include(
            sent.frame.message ?? "",
            `${realDocument} (text extracted to: ${realDocument}.txt)`,
          );
          assert.include(sent.frame.message ?? "", yield* h.fs.realPath(svg));
          assert.include(sent.frame.message ?? "", "Untrusted captured-window data");
          assert.include(sent.frame.message ?? "", "Captured measurement");
          assert.lengthOf(sent.frame.images ?? [], 1);
          assert.equal(sent.frame.images![0]!.mimeType, "image/png");
        }),
      ),
  );

  it.effect("offers Scient Agent's prediction of the next message after a completed turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [{ provider: "test", id: "selected", input: ["text"], contextWindow: null }],
          initial: { provider: "test", id: "selected" },
          responseData: (frame) =>
            frame.type === "predict_next_message" ? { text: " Plot the residuals " } : undefined,
        });
        const h = yield* harness(false, {
          makeProcess: peer.makeProcess,
          target: scientAgentTarget,
          promptSuggestions: true,
        });
        yield* h.runtime.startTurn(h.input);
        yield* peer.finish();
        const offered = yield* h.takeUntil((event) => event.type === "prompt_suggestion.updated");
        assert.deepInclude(offered, {
          threadId: h.input.threadId,
          runId: h.input.runId,
          text: "Plot the residuals",
        });
      }),
    ),
  );
  it.effect("keeps a session working when its agent has no next-message command", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [{ provider: "test", id: "selected", input: ["text"], contextWindow: null }],
          initial: { provider: "test", id: "selected" },
          commandError: (frame) =>
            frame.type === "predict_next_message"
              ? "Unknown command: predict_next_message"
              : undefined,
        });
        const h = yield* harness(false, {
          makeProcess: peer.makeProcess,
          target: scientAgentTarget,
          promptSuggestions: true,
        });
        for (const ordinal of [1, 2]) {
          yield* h.runtime.startTurn({
            ...h.input,
            runId: RunId.make(`suggestion-run-${ordinal}`),
            runOrdinal: ordinal,
            providerTurnOrdinal: ordinal,
            attemptId: RunAttemptId.make(`suggestion-attempt-${ordinal}`),
            rootNodeId: NodeId.make(`suggestion-root-${ordinal}`),
          });
          yield* peer.finish();
          const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
          assert.deepInclude(terminal, { status: "completed" });
        }
        assert.isTrue(peer.state.frames.some((frame) => frame.type === "predict_next_message"));
        assert.isFalse(h.recorded.some((event) => event.type === "prompt_suggestion.updated"));
      }),
    ),
  );
  it.effect("continues a turn that ended early by prompting, since the RPC has no resume", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [{ provider: "test", id: "selected", input: ["text"], contextWindow: null }],
          initial: { provider: "test", id: "selected" },
        });
        const h = yield* harness(false, {
          makeProcess: peer.makeProcess,
          target: scientAgentTarget,
        });
        const { message, ...turn } = h.input;
        if (h.runtime.resumeTurn === undefined)
          return yield* Effect.die("Scient Agent offers no manual continuation");
        yield* h.runtime.resumeTurn({ ...turn, messageId: message.messageId });
        yield* peer.finish();
        const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
        assert.deepInclude(terminal, { status: "completed" });
        assert.deepEqual(
          peer.state.prompts.map((prompt) => [prompt.frame.type, prompt.frame.message]),
          [["prompt", "Continue where you left off."]],
        );
      }),
    ),
  );
  it.effect("asks for the model catalog again once when a turn's discovery times out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const silenced = yield* Deferred.make<void>();
        let silenceNextDiscovery = false;
        const discovery = (frame: { readonly type: string }) => {
          if (frame.type !== "get_available_models" || !silenceNextDiscovery) return false;
          silenceNextDiscovery = false;
          return true;
        };
        const h = yield* modelHarness({
          silentReply: discovery,
          holdReply: (frame) =>
            frame.type === "get_available_models" && silenceNextDiscovery
              ? Deferred.succeed(silenced, undefined).pipe(Effect.asVoid)
              : Effect.void,
        });
        silenceNextDiscovery = true;
        const starting = yield* h.start(1, "vendor/a", "high").pipe(Effect.forkScoped);
        yield* Deferred.await(silenced);
        yield* TestClock.adjust("30 seconds");
        yield* Fiber.join(starting).pipe(Effect.timeout("2 seconds"), TestClock.withLive);
        yield* h.peer.finish();
        const terminal = yield* h.terminal();
        assert.deepInclude(terminal, { status: "completed" });
        assert.equal(
          h.peer.state.log.filter((entry) => entry.startsWith("get_available_models")).length,
          2,
        );
      }),
    ),
  );
  it.effect.each([
    {
      caseTitle: "carries the usage-limit reset time Scient Agent reports",
      resetAt: Date.parse("2026-11-13T18:30:00.000Z"),
      expected: "2026-11-13T18:30:00.000Z",
    },
    {
      caseTitle: "reports no usage-limit reset time when Scient Agent sends none",
      resetAt: undefined,
      expected: undefined,
    },
  ])("$caseTitle", ({ resetAt, expected }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({ models: [], initial: { provider: "test", id: "selected" } });
        const h = yield* harness(false, {
          makeProcess: peer.makeProcess,
          target: scientAgentTarget,
        });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        const failed = {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorStatus: 429,
          errorMessage: "429 Usage limit reached",
        };
        yield* peer.emit([
          { type: "agent_start" },
          { type: "message_end", messageId: "limited", message: failed },
          { type: "agent_end", messages: [failed], isTerminal: true, yielded: true },
          {
            type: "prompt_result",
            id: peer.state.frames.find((frame) => frame.type === "prompt")?.id,
            agentInvoked: true,
            status: "error",
            sessionSettled: true,
            error: {
              message: "429 Usage limit reached",
              httpStatus: 429,
              retryable: true,
              ...(resetAt === undefined ? {} : { resetAt }),
            },
          },
        ]);
        const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
        if (terminal.type !== "turn.terminal") return yield* Effect.die("Missing terminal");
        assert.equal(terminal.failure?.class, "usage_limit");
        assert.equal(terminal.failure?.resetAt, expected);
      }),
    ),
  );

  it.effect("refuses to steer a running Scient Agent turn with /plan", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({ models: [], initial: { provider: "test", id: "selected" } });
        const h = yield* harness(false, {
          makeProcess: peer.makeProcess,
          target: scientAgentTarget,
        });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        const turn = yield* h.takeUntil((event) => event.type === "provider_turn.updated");
        if (turn.type !== "provider_turn.updated") return yield* Effect.die("Missing native turn");
        const steered = yield* Effect.result(
          h.runtime.steerTurn({
            runId: h.input.runId,
            threadId: h.input.threadId,
            providerThread: h.input.providerThread,
            providerTurnId: turn.providerTurn.id,
            message: { ...h.input.message, text: "/plan analyse the data" },
          }),
        );
        assert.equal(steered._tag, "Failure");
        assert.isFalse(peer.state.frames.some((frame) => frame.type === "steer"));
      }),
    ),
  );

  it.effect.each([
    {
      caseTitle: "names a failure by the most specific kind Scient Agent reports",
      kinds: ["transient", "auth-failed"],
      expectedCode: "auth-failed",
    },
    {
      caseTitle: "names a failure by its HTTP status when an older agent sends no kinds",
      kinds: undefined,
      expectedCode: "http_401",
    },
  ])("$caseTitle", ({ kinds, expectedCode }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({ models: [], initial: { provider: "test", id: "selected" } });
        const h = yield* harness(false, {
          makeProcess: peer.makeProcess,
          target: scientAgentTarget,
        });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        const failed = {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorStatus: 401,
          errorMessage: "401 invalid API key",
        };
        yield* peer.emit([
          { type: "agent_start" },
          { type: "message_end", messageId: "refused", message: failed },
          { type: "agent_end", messages: [failed], isTerminal: true, yielded: true },
          {
            type: "prompt_result",
            id: peer.state.frames.find((frame) => frame.type === "prompt")?.id,
            agentInvoked: true,
            status: "error",
            sessionSettled: true,
            error: {
              message: "401 invalid API key",
              httpStatus: 401,
              retryable: false,
              ...(kinds === undefined ? {} : { kinds }),
            },
          },
        ]);
        const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
        if (terminal.type !== "turn.terminal") return yield* Effect.die("Missing terminal");
        assert.equal(terminal.failure?.class, "provider_error");
        assert.equal(terminal.failure?.code, expectedCode);
        assert.equal(terminal.failure?.httpStatus, 401);
      }),
    ),
  );

  it.effect("budgets several native OMP images together against one serialized frame", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* imageHarness();
        const sent = yield* h.send(1, "two", [
          yield* h.image("first", 500 * 1024),
          yield* h.image("second", 500 * 1024),
        ]);
        assert.lengthOf(sent.frame.images ?? [], 1);
        assert.deepEqual(attachedImagePaths(sent.frame.message), [
          yield* h.fs.realPath(h.path.join(h.config.attachmentsDir, "second.png")),
        ]);
        assert.isAtMost(sent.bytes, 1_048_576);
      }),
    ),
  );
  it.effect(
    "sends a native OMP image with the media type its bytes have, not the declared one",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* imageHarness();
          yield* h.fs.writeFile(
            h.path.join(h.config.attachmentsDir, "screenshot.jpg"),
            new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          );
          const sent = yield* h.send(1, "mislabelled", [
            {
              type: "image",
              id: ChatAttachmentId.make("screenshot"),
              name: "screenshot.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 8,
            },
          ]);
          assert.deepEqual(
            sent.frame.images?.map(({ data, mimeType }) => ({ data, mimeType })),
            [{ data: "iVBORw0KGgo=", mimeType: "image/png" }],
          );
        }),
      ),
  );
  it.effect("uses the native OMP peer's advertised physical frame limit", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* imageHarness(2 * 1024 * 1024);
        const sent = yield* h.send(1, "inline", [yield* h.image("wide", 900 * 1024)]);
        assert.lengthOf(sent.frame.images ?? [], 1);
        assert.equal(
          sent.frame.message,
          `inline\n\n[Attached image "wide.png" is saved at: ${yield* h.fs.realPath(h.path.join(h.config.attachmentsDir, "wide.png"))}]`,
        );
        assert.lengthOf(attachedImagePaths(sent.frame.message), 0);
        assert.isAtMost(sent.bytes, 2 * 1024 * 1024);
        assert.isAbove(sent.bytes, 1_048_576);
      }),
    ),
  );
  it.effect(
    "refuses native OMP oversized attachments with an honest limit before prompt delivery",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* imageHarness();
          const oversized = yield* h.image("oversize", PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1);
          const failure = yield* Effect.result(
            h.runtime.startTurn({
              ...h.input,
              message: { ...h.input.message, attachments: [oversized] },
            }),
          );
          assert.equal(failure._tag, "Failure");
          if (failure._tag !== "Failure") return yield* Effect.die("Oversized image reached OMP");
          assert.include(Cause.pretty(Cause.fail(failure.failure)), "10 MB");
          assert.lengthOf(h.peer.state.prompts, 0);
        }),
      ),
  );

  it.effect("reports the native OMP frame limit when even a file reference cannot fit", () =>
    Effect.scoped(
      Effect.gen(function* () {
        // SCIENT-FORK:START — Scient's extra event types make the session's event filter line 1,031 bytes.
        const h = yield* imageHarness(1280);
        // SCIENT-FORK:END
        const failure = yield* Effect.result(
          h.runtime.startTurn({
            ...h.input,
            message: {
              ...h.input.message,
              text: "Long request".repeat(1000),
              // The file reference still lists every external image path. Long
              // names keep it over the limit however short the temp directory is.
              attachments: yield* Effect.forEach(
                Array.from({ length: 8 }, (_, i) => i),
                // SCIENT-FORK:START — longer names keep the reference over the larger limit.
                (i) => h.image(`frame-${i}-${"x".repeat(200)}`, 8192),
                // SCIENT-FORK:END
              ),
            },
          }),
        );
        assert.equal(failure._tag, "Failure");
        if (failure._tag !== "Failure") return yield* Effect.die("Oversized frame reached OMP");
        // SCIENT-FORK:START — the limit set above.
        assert.include(Cause.pretty(Cause.fail(failure.failure)), "1280-byte frame limit");
        // SCIENT-FORK:END
        assert.lengthOf(h.peer.state.prompts, 0);
      }),
    ),
  );

  it.effect.each(
    (["command", "decode"] as const).map((failure) => ({
      caseTitle: `keeps native OMP ${failure} model discovery failures out of text turns with safe diagnostics`,
      failure,
    })),
  )("$caseTitle", ({ failure }) => {
    const messages: unknown[] = [];
    const logger = Logger.make(({ message }) => messages.push(message));
    return Effect.scoped(
      Effect.gen(function* () {
        const h = yield* imageHarness(
          1_048_576,
          failure === "command"
            ? { modelsError: "Rejected Bearer synthetic-secret-123" }
            : {
                modelsResponse: {
                  models: [
                    { provider: "test", id: "selected", input: { private: "catalog-secret" } },
                  ],
                },
              },
        );
        yield* h.send(1, "Text still works", []);
        assert.lengthOf(h.peer.state.prompts, 1);
        assert.isFalse(
          h.recorded.some(
            (event) => event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool",
          ),
        );
        const log = encodeDiagnostic(messages);
        assert.include(log, "Oh My Pi model discovery failed.");
        assert.include(log, "get_available_models");
        assert.include(log, failure === "command" ? "OmpRpcCommandError" : "OmpRpcProtocolError");
        if (failure === "decode") assert.include(log, "models.0.input");
        assert.notInclude(log, "synthetic-secret-123");
        assert.notInclude(log, "catalog-secret");
      }),
    ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
  });
  it.effect(
    "retries native OMP image discovery and recovers on the same session without dispatching the rejection",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* imageHarness(1_048_576, {
            modelsError: "Catalog temporarily unavailable",
          });
          const image = yield* h.image("catalog-recovery", 20);
          const failed = yield* Effect.result(
            h.runtime.startTurn({
              ...h.input,
              message: { ...h.input.message, attachments: [image] },
            }),
          );
          assert.equal(failed._tag, "Failure");
          if (failed._tag !== "Failure")
            return yield* Effect.die("Unverified image reached the peer");
          const detail = Cause.pretty(Cause.fail(failed.failure));
          assert.include(detail, "Couldn't verify image support");
          assert.notInclude(detail, "Catalog temporarily unavailable");
          assert.lengthOf(h.peer.state.prompts, 0);
          yield* h.takeUntil((event) => event.type === "turn.terminal");
          h.peer.state.modelsError = undefined;
          const sent = yield* h.send(2, "Describe", [image]);
          assert.lengthOf(sent.frame.images ?? [], 1);
          assert.lengthOf(h.peer.state.prompts, 1);
          assert.deepEqual(
            h.recorded.flatMap((event) => (event.type === "turn.terminal" ? [event.status] : [])),
            ["failed", "completed"],
          );
        }),
      ),
  );
  it.effect.each(
    ([undefined, ["text"]] as const).map((input) => ({
      caseTitle: `distinguishes native OMP ${input === undefined ? "unknown" : "unsupported"} image capability without poisoning text turns`,
      input,
    })),
  )("$caseTitle", ({ input }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* imageHarness(1_048_576, {
          models: [{ provider: "test", id: "selected", ...(input === undefined ? {} : { input }) }],
          initial: { provider: "test", id: "initial" },
        });
        const failed = yield* Effect.result(
          h.runtime.startTurn({
            ...h.input,
            message: { ...h.input.message, attachments: [yield* h.image("capability", 20)] },
          }),
        );
        assert.equal(failed._tag, "Failure");
        if (failed._tag !== "Failure")
          return yield* Effect.die("Unsupported image reached the peer");
        assert.include(
          Cause.pretty(Cause.fail(failed.failure)),
          input === undefined ? "Couldn't verify image support" : "does not support images",
        );
        assert.lengthOf(h.peer.state.prompts, 0);
        assert.isFalse(h.peer.state.log.some((entry) => /^set_(model|thinking)/.test(entry)));
        assert.deepEqual(h.peer.state.model, { provider: "test", id: "initial" });
        yield* h.takeUntil((event) => event.type === "turn.terminal");
        yield* h.send(2, "Text still works", []);
        assert.lengthOf(h.peer.state.prompts, 1);
      }),
    ),
  );
  it.effect(
    "reports native OMP model capacity only for its own live instance and selected model",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
          const h = yield* imageHarness(1_048_576, {
            models: [{ provider: "test", id: "a/b", contextWindow: 1_000_000 }],
          }).pipe(Effect.provideService(Scope.Scope, scope));
          assert.equal(
            h.runtime.getModelContextWindow?.({ ...h.input.modelSelection, model: "test/a%2Fb" }),
            1_000_000,
          );
          assert.isUndefined(
            h.runtime.getModelContextWindow?.({ ...h.input.modelSelection, model: "test/missing" }),
          );
          assert.isUndefined(
            h.runtime.getModelContextWindow?.({
              instanceId: ProviderInstanceId.make("foreign"),
              model: "test/a%2Fb",
            }),
          );
          yield* Scope.close(scope, Exit.void);
          assert.isUndefined(
            h.runtime.getModelContextWindow?.({ ...h.input.modelSelection, model: "test/a%2Fb" }),
          );
        }),
      ),
  );

  it.effect.each(
    (
      [
        {
          name: "success-text",
          text: "Hello",
          statuses: ["completed"],
          warningCount: 0,
          status: "completed",
        },
        {
          name: "retry-recovered",
          text: "Recovered after retry",
          statuses: ["completed"],
          warningCount: 0,
          status: "completed",
        },
        {
          name: "success-reasoning",
          text: "Hello",
          statuses: ["completed"],
          warningCount: 0,
          status: "completed",
          reasoning: true,
        },
        {
          name: "auth-401",
          text: "",
          statuses: [],
          warningCount: 0,
          status: "failed",
          error: "401 Incorrect API key provided",
        },
        {
          name: "provider-model-not-found",
          text: "",
          statuses: [],
          warningCount: 0,
          status: "failed",
          error: "404 The model `stub-model` does not exist",
        },
        {
          name: "retry-recovered-session",
          text: "Recovered after session retry",
          statuses: ["completed"],
          warningCount: 1,
          status: "completed",
        },
        {
          name: "retry-exhausted",
          text: "",
          statuses: [],
          warningCount: 2,
          status: "failed",
          error:
            "429 Rate limit reached for requests. Please try again in 0.1s. retry-after-ms=100\nRate limit reached for requests. Please try again in 0.1s. (type=rate_limit_error param=rate_limit_exceeded)",
        },
        {
          name: "length-stop",
          text: "This answer is cut",
          statuses: ["completed"],
          warningCount: 0,
          status: "completed",
          stopReason: "length",
        },
        {
          name: "stream-error-after-partial",
          text: "Partial answer",
          statuses: ["failed"],
          warningCount: 0,
          status: "failed",
          error:
            "The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
        },
        {
          name: "stream-error-event",
          text: "Partial answer",
          statuses: ["failed"],
          warningCount: 0,
          status: "failed",
          error: "The server had an error while processing your request.",
        },
        {
          name: "tool-call",
          text: "The file says: stub fixture content.",
          statuses: ["completed"],
          warningCount: 0,
          status: "completed",
          tool: true,
        },
        {
          name: "user-abort",
          text: "tick0 ",
          statuses: ["interrupted"],
          warningCount: 0,
          status: "interrupted",
          interrupt: true,
        },
      ] as const
    ).map((scenario) => ({
      caseTitle: `projects the native OMP ${scenario.name} capture without duplicate or late outcomes`,
      scenario,
    })),
  )("$caseTitle", ({ scenario }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* capturedTurn(scenario.name, "interrupt" in scenario);
        assert.deepEqual(
          h.terminal.map((event) => event.status),
          [scenario.status],
        );
        assert.equal(h.assistant.map((item) => item.text).join(""), scenario.text);
        assert.deepEqual(
          h.assistant.map((item) => item.status),
          [...scenario.statuses],
        );
        assert.isTrue(
          h.assistant.every(
            (item) => item.title === null && item.streaming === false && item.text.length > 0,
          ),
        );
        assert.lengthOf(h.retries, scenario.warningCount);
        if (scenario.name === "retry-recovered-session")
          assert.deepEqual(h.retries[0]?.retry, { attempt: 1, maxAttempts: 2, retryDelayMs: 100 });
        if ("reasoning" in scenario)
          assert.isTrue(
            h.latestItems.some(
              (item) => item.type === "reasoning" && item.text.length > 0 && !item.streaming,
            ),
          );
        if ("error" in scenario) {
          const failure = h.terminal[0]?.failure;
          assert.include(failure?.message ?? "", scenario.error);
          if (scenario.name !== "auth-401" && scenario.name !== "provider-model-not-found")
            assert.equal(failure?.message, scenario.error);
          assert.equal(
            failure?.class,
            scenario.name === "retry-exhausted" ? "usage_limit" : "provider_error",
          );
          assert.equal(h.terminal[0]?.threadDisposition, "reusable");
          assert.equal(h.runtime.providerSession.lastError, failure?.message);
          assert.equal(h.runtime.providerSession.status, "ready");
        } else assert.isNull(h.terminal[0]?.failure);
        if ("stopReason" in scenario)
          assert.lengthOf(
            h.latestItems.filter(
              (item) =>
                item.type === "notification" &&
                item.source.kind === "output_truncated" &&
                item.source.stopReason === scenario.stopReason,
            ),
            1,
          );
        if ("tool" in scenario)
          assert.isTrue(
            h.latestItems.some(
              (item) =>
                item.type === "dynamic_tool" &&
                item.toolName === "read" &&
                item.status === "completed",
            ),
          );
        const lateUnexpected = h.late.filter(
          (event) =>
            event.type !== "provider_session.updated" &&
            event.type !== "provider_thread.updated" &&
            !(
              scenario.name === "retry-recovered-session" &&
              ((event.type === "turn_item.updated" &&
                event.turnItem.type === "error" &&
                event.turnItem.retry !== undefined &&
                event.turnItem.status === "completed") ||
                (event.type === "node.updated" && event.node.status === "completed"))
            ),
        );
        assert.deepEqual(lateUnexpected, []);
        if (scenario.status === "completed")
          assert.equal(h.runtime.providerSession.status, "ready");
      }),
    ),
  );

  it.effect(
    "reads native OMP reasoning after a model default reset and preserves a clamped selection across steering and another turn",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* modelHarness({
            models: [
              reasoningModel("vendor", "a"),
              reasoningModel("vendor", "b", ["low", "high", "xhigh"], "low"),
            ],
            clamp: { "vendor/b": { xhigh: "high" } },
          });
          yield* h.start(1, "vendor/b", "xhigh");
          yield* h.takeUntil(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "dynamic_tool" &&
              (typeof event.turnItem.output === "string" ? event.turnItem.output : "").includes(
                "instead of xhigh",
              ),
          );
          assert.equal(h.peer.state.thinkingLevel, "high");
          assert.deepEqual(h.mutations(), ["set_model vendor/b", "set_thinking_level xhigh"]);
          const turn = h.recorded.find((event) => event.type === "provider_turn.updated");
          if (!turn || turn.type !== "provider_turn.updated")
            return yield* Effect.die("Missing native model turn");
          yield* h.peer.promptDelivered();
          yield* h.runtime.steerTurn({
            runId: RunId.make("model-run-1"),
            threadId: h.input.threadId,
            providerThread: h.input.providerThread,
            providerTurnId: turn.providerTurn.id,
            message: { ...h.input.message, text: "Keep working" },
          });
          yield* h.peer.finish();
          yield* h.terminal();
          yield* h.start(2, "vendor/b", "xhigh");
          yield* h.peer.finish();
          yield* h.terminal();
          assert.deepEqual(h.mutations(), ["set_model vendor/b", "set_thinking_level xhigh"]);
          assert.deepEqual(
            h.peer.state.prompts.map((prompt) => prompt.frame.type),
            ["prompt", "steer", "prompt"],
          );
          assert.equal(
            h.peer.state.frames.some((frame) => frame.type === "follow_up"),
            false,
          );
          assert.equal(h.runtime.providerSession.model, "vendor/b");
        }),
      ),
  );

  it.effect.each(
    (["max", "plain"] as const).map((invalid) => ({
      caseTitle: `refuses native OMP ${invalid} reasoning before mutation and keeps the current session reusable`,
      invalid,
    })),
  )("$caseTitle", ({ invalid }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* modelHarness({
          models: [
            reasoningModel("vendor", "a"),
            reasoningModel("vendor", "b", ["low", "medium", "high"]),
            { provider: "vendor", id: "plain", input: ["text"] },
          ],
        });
        const error = yield* h
          .start(
            1,
            invalid === "plain" ? "vendor/plain" : "vendor/b",
            invalid === "plain" ? "high" : "max",
          )
          .pipe(Effect.flip);
        const detail = encodeDiagnostic(error);
        assert.include(detail, invalid === "plain" ? "no reasoning levels" : "low, medium, high");
        assert.deepEqual(h.mutations(), []);
        assert.deepEqual(h.peer.state.model, { provider: "vendor", id: "a" });
        assert.equal(h.peer.state.thinkingLevel, "high");
        assert.equal(h.peer.state.prompts.length, 0);
        assert.equal(h.runtime.providerSession.status, "ready");
      }),
    ),
  );

  it.effect.each(
    (["scient_local", "ollama"] as const).map((provider) => ({
      caseTitle: `refreshes native OMP ${provider} registration before completing a late model selection`,
      provider,
    })),
  )("$caseTitle", ({ provider }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* modelHarness({ lateModels: [reasoningModel(provider, "late")] });
        yield* h.start(1, `${provider}/late`, provider === "scient_local" ? "high" : undefined);
        yield* h.peer.finish();
        yield* h.terminal();
        assert.include(h.peer.state.log, "refresh");
        const writes = h.mutations();
        assert.deepEqual(
          writes,
          provider === "scient_local"
            ? ["set_model scient_local/late", "set_thinking_level high"]
            : ["set_model ollama/late", "set_model ollama/late"],
        );
        assert.deepEqual(h.peer.state.model, { provider, id: "late" });
        assert.equal(h.peer.state.prompts.length, 1);
      }),
    ),
  );

  it.effect(
    "preserves the native OMP pending connection message without dispatch or selection mutation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* modelHarness({
            setModelError: (provider) =>
              provider === "scient_new-keyed" ? OMP_PENDING_CONNECTION_DETAIL : undefined,
          });
          const error = yield* h.start(1, "scient_new-keyed/model").pipe(Effect.flip);
          assert.include(
            encodeDiagnostic(error),
            "Start a new conversation to use this connection",
          );
          assert.include(h.peer.state.log, "refresh");
          assert.deepEqual(h.peer.state.model, { provider: "vendor", id: "a" });
          assert.equal(h.peer.state.prompts.length, 0);
        }),
      ),
  );

  it.effect(
    "validates refreshed native OMP levels without changing the previous model or dispatching",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* modelHarness({
            lateModels: [reasoningModel("scient_local", "late", ["low", "medium"])],
          });
          const error = yield* h.start(1, "scient_local/late", "high").pipe(Effect.flip);
          assert.include(encodeDiagnostic(error), "low, medium");
          assert.deepEqual(h.peer.state.model, { provider: "vendor", id: "a" });
          assert.equal(h.peer.state.thinkingLevel, "high");
          assert.equal(h.peer.state.prompts.length, 0);
          assert.deepEqual(h.mutations(), []);
        }),
      ),
  );

  it.effect.each(
    ([true, false] as const).map((recoverable) => ({
      caseTitle: `rechecks native OMP unknown reasoning before mutation with recovery=${recoverable}`,
      recoverable,
    })),
  )("$caseTitle", ({ recoverable }) =>
    Effect.scoped(
      Effect.gen(function* () {
        let reportLevel = false;
        const h = yield* modelHarness({
          models: [
            reasoningModel("vendor", "a"),
            reasoningModel("vendor", "b", ["low", "high"], "high"),
          ],
          reportThinkingLevel: () => reportLevel,
          setThinkingLevelError: (level) =>
            level === "low" ? "Thinking level refused" : undefined,
        });
        reportLevel = recoverable;
        const error = yield* h.start(1, "vendor/b", "low").pipe(Effect.flip);
        assert.include(
          encodeDiagnostic(error),
          recoverable ? "Thinking level refused" : "current reasoning level",
        );
        assert.deepEqual(h.peer.state.model, { provider: "vendor", id: "a" });
        assert.equal(h.peer.state.thinkingLevel, "high");
        assert.equal(h.peer.state.prompts.length, 0);
        assert.equal(h.runtime.providerSession.status, "ready");
        if (!recoverable) {
          assert.deepEqual(h.mutations(), []);
          yield* h.terminal();
          yield* h.start(2, "vendor/a");
          yield* h.peer.finish();
          yield* h.terminal();
          assert.equal(h.peer.state.prompts.length, 1);
        }
      }),
    ),
  );

  it.effect(
    "retains native OMP's actual model when restoration is refused and reselects on the next turn",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let refuseRestore = true;
          const h = yield* modelHarness({
            initial: { provider: "vendor", id: "a", level: "low" },
            setThinkingLevelError: (level) =>
              level === "high" ? "Thinking level refused" : undefined,
            setModelError: (provider, id) => {
              if (provider !== "vendor" || id !== "a" || !refuseRestore) return undefined;
              refuseRestore = false;
              return "Model switch refused";
            },
          });
          const error = yield* h.start(1, "vendor/b", "high").pipe(Effect.flip);
          assert.include(encodeDiagnostic(error), "Thinking level refused");
          yield* h.terminal();
          assert.deepEqual(h.peer.state.model, { provider: "vendor", id: "b" });
          assert.equal(h.runtime.providerSession.model, "vendor/b");
          assert.equal(h.runtime.providerSession.status, "ready");
          assert.isTrue(
            h.recorded.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "dynamic_tool" &&
                (typeof event.turnItem.output === "string" ? event.turnItem.output : "").includes(
                  "vendor/b",
                ),
            ),
          );
          h.peer.state.log.length = 0;
          yield* h.start(2, "vendor/a", "low");
          yield* h.peer.finish();
          yield* h.terminal();
          assert.equal(h.mutations()[0], "set_model vendor/a");
          assert.deepEqual(h.peer.state.model, { provider: "vendor", id: "a" });
        }),
      ),
  );

  it.effect(
    "restores native OMP's exact previous model and reasoning when a prompt is rejected",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* modelHarness({ promptError: "Prompt rejected" });
          yield* h.start(1, "vendor/b", "low");
          const terminal = yield* h.terminal();
          if (terminal.type !== "turn.terminal")
            return yield* Effect.die("Missing rejection receipt");
          assert.equal(terminal.status, "failed");
          assert.include(terminal.failure?.message ?? "", "Prompt rejected");
          assert.deepEqual(h.peer.state.model, { provider: "vendor", id: "a" });
          assert.equal(h.peer.state.thinkingLevel, "high");
          assert.equal(h.runtime.providerSession.model, "vendor/a");
        }),
      ),
  );

  it.effect.each(
    (["/model", "/new", "/fork", "/review"] as const).map((command) => ({
      caseTitle: `refuses native OMP ${command} before changing selection or delivering a prompt`,
      command,
    })),
  )("$caseTitle", ({ command }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* modelHarness();
        yield* h.start(1, "vendor/b", "low", command);
        assert.deepEqual(h.mutations(), []);
        assert.deepEqual(h.peer.state.model, { provider: "vendor", id: "a" });
        assert.equal(h.peer.state.prompts.length, 0);
      }),
    ),
  );

  it.effect(
    "refuses a foreign native OMP selection while preserving slash-path text and admitted commands",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* modelHarness();
          yield* h.runtime
            .startTurn({
              ...h.input,
              modelSelection: {
                instanceId: ProviderInstanceId.make("foreign-omp"),
                model: "vendor/b",
              },
            })
            .pipe(Effect.flip);
          assert.deepEqual(h.mutations(), []);
          assert.equal(h.peer.state.prompts.length, 0);
          for (const [index, text] of ["/Users/alice/notes.md", "/compact the patch"].entries()) {
            yield* h.start(index + 1, "vendor/a", undefined, text);
            yield* h.peer.finish();
            yield* h.terminal();
          }
          assert.deepEqual(
            h.peer.state.prompts.map((prompt) => prompt.frame.message),
            ["/Users/alice/notes.md", "/compact the patch"],
          );
        }),
      ),
  );

  it.effect(
    "admits native OMP messages while background work is pending and refuses commands without mutation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* modelHarness();
          h.peer.state.pendingAsyncWork = true;
          yield* h.start(1, "vendor/a", undefined, "Start a job");
          yield* h.peer.finish();
          yield* h.terminal();
          const before = [...h.mutations()];
          const rejected = yield* h.start(2, "vendor/b", "low", "/help").pipe(Effect.flip);
          assert.include(encodeDiagnostic(rejected), "commands wait until background work settles");
          assert.deepEqual(h.mutations(), before);
          assert.equal(h.peer.state.prompts.length, 1);
          yield* h.terminal();
          yield* h.start(3, "vendor/a", undefined, "New request");
          yield* h.peer.promptDelivered();
          assert.deepEqual(
            h.peer.state.prompts.map((prompt) => prompt.frame.message),
            ["Start a job", "New request"],
          );
          assert.isTrue(
            h.peer.state.prompts.every(
              (prompt) =>
                (prompt.frame as { streamingBehavior?: string }).streamingBehavior === "steer",
            ),
          );
        }),
      ),
  );

  it.effect(
    "refuses a native OMP message when background wake races selection and restores the previous model",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let woke = false;
          const release = yield* Deferred.make<void>();
          const switching = yield* Deferred.make<void>();
          const h = yield* modelHarness({
            beforeReply: (frame) => {
              if (frame.type !== "set_model" || frame.modelId !== "b" || woke) return [];
              woke = true;
              return [{ type: "agent_start" }];
            },
            holdReply: (frame) =>
              frame.type === "set_model" && frame.modelId === "b"
                ? Deferred.succeed(switching, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                  )
                : Effect.void,
          });
          yield* h.start(1, "vendor/a", undefined, "First request");
          yield* h.peer.finish();
          yield* h.terminal();
          const starting = yield* h
            .start(2, "vendor/b", "low", "Racing request")
            .pipe(Effect.result, Effect.forkScoped);
          yield* Deferred.await(switching);
          // The runtime's background event must enter its serialized inbox before admission.
          yield* Effect.sleep("30 millis").pipe(TestClock.withLive);
          yield* Deferred.succeed(release, undefined);
          const rejected = yield* Fiber.join(starting);
          assert.equal(rejected._tag, "Failure");
          if (rejected._tag !== "Failure")
            return yield* Effect.die("A racing request stole native background ownership");
          assert.include(encodeDiagnostic(rejected.failure), "resumed background work");
          assert.deepEqual(
            h.peer.state.prompts.map((prompt) => prompt.frame.message),
            ["First request"],
          );
          assert.deepEqual(h.peer.state.model, { provider: "vendor", id: "a" });
          assert.equal(h.peer.state.thinkingLevel, "high");
        }),
      ),
  );

  it.effect(
    "preserves interleaved native OMP sparse tool updates through live timeline presentation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* ordinaryToolsHarness();
          const webUrl = new URL("../../../../web/src/session-logic.ts", import.meta.url).href;
          const web: unknown = yield* Effect.promise(() => import(webUrl));
          assert.ok(
            Predicate.isObject(web) &&
              typeof web.deriveTimelineEntriesFromVisibleTurnItems === "function",
          );
          const present = web.deriveTimelineEntriesFromVisibleTurnItems as (input: {
            readonly visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
            readonly optimisticMessages: readonly [];
          }) => ReadonlyArray<{
            readonly id: string;
            readonly kind: string;
            readonly entry?: {
              readonly toolTitle?: string;
              readonly toolLifecycleStatus?: string;
              readonly toolData?: unknown;
            };
          }>;
          const presentation = () =>
            present({
              visibleTurnItems: h.latestTools().map((item, position) => ({
                position,
                visibility: "local",
                sourceThreadId: item.threadId,
                sourceItemId: item.id,
                item,
              })),
              optimisticMessages: [],
            }).map((row) => ({
              id: row.id,
              kind: row.kind,
              title: row.entry?.toolTitle,
              status: row.entry?.toolLifecycleStatus,
              data: row.entry?.toolData,
            }));
          yield* h.peer.emit([
            nativeToolStart("shell", "find", { pattern: "*.synthetic" }),
            nativeToolStart("file", "read", { path: "note.txt" }),
            { type: "tool_stream_update", toolCallId: "shell", update: { text: "first line" } },
            { type: "tool_stream_update", toolCallId: "file", update: { text: "file text" } },
          ]);
          yield* h.takeUntil(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.output === "file text",
          );
          const shell = h.tool("shell");
          const file = h.tool("file");
          assert.ok(shell && file);
          assert.notEqual(shell.id, file.id);
          assert.notEqual(shell.nodeId, file.nodeId);
          const turn = h.recorded.find((event) => event.type === "provider_turn.updated");
          assert.ok(turn?.type === "provider_turn.updated");
          assert.equal(turn.providerTurn.runAttemptId, h.input.attemptId);
          assert.equal(turn.providerTurn.nodeId, h.input.rootNodeId);
          assert.equal(turn.providerTurn.providerThreadId, h.input.providerThread.id);
          for (const item of [shell, file]) {
            assert.equal(item.threadId, h.input.threadId);
            assert.equal(item.runId, h.input.runId);
            assert.equal(item.providerThreadId, h.input.providerThread.id);
            assert.equal(item.providerTurnId, turn.providerTurn.id);
            assert.equal(item.nativeItemRef?.driver, "omp");
          }
          const providerThread = h.recorded.find(
            (event) => event.type === "provider_thread.updated",
          );
          assert.ok(providerThread?.type === "provider_thread.updated");
          assert.equal(providerThread.providerThread.id, h.input.providerThread.id);
          assert.equal(
            providerThread.providerThread.providerInstanceId,
            h.input.modelSelection.instanceId,
          );
          assert.equal(h.runtime.instanceId, h.input.modelSelection.instanceId);
          assert.deepEqual(presentation(), [
            {
              id: shell.id,
              kind: "work",
              title: "find",
              status: "inProgress",
              data: { input: { pattern: "*.synthetic" }, output: "first line" },
            },
            {
              id: file.id,
              kind: "work",
              title: "read",
              status: "inProgress",
              data: { input: { path: "note.txt" }, output: "file text" },
            },
          ]);
          yield* h.peer.emit([
            nativeToolEnd("shell", "find", { content: [{ type: "text", text: "final line" }] }),
            nativeToolEnd("file", "read", {}),
          ]);
          yield* h.untilTool("file", "completed");
          assert.deepEqual(presentation(), [
            {
              id: shell.id,
              kind: "work",
              title: "find",
              status: "completed",
              data: { input: { pattern: "*.synthetic" }, output: "final line" },
            },
            {
              id: file.id,
              kind: "work",
              title: "read",
              status: "completed",
              data: { input: { path: "note.txt" }, output: "file text" },
            },
          ]);
          assert.equal(h.latestTools().length, 2);
          for (const event of h.recorded) {
            if (event.type !== "turn_item.updated" || event.turnItem.type !== "dynamic_tool")
              continue;
            assert.equal(event.turnItem.runId, h.input.runId);
            assert.equal(event.turnItem.providerTurnId, turn.providerTurn.id);
            assert.equal(event.turnItem.providerThreadId, h.input.providerThread.id);
          }
          yield* h.stop();
        }),
      ),
  );

  it.effect.each(
    (["stop", "process-exit"] as const).map((trigger) => ({
      caseTitle: `terminalizes native OMP ordinary calls before ${trigger} receipts and retains partial output`,
      trigger,
    })),
  )("$caseTitle", ({ trigger }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* ordinaryToolsHarness();
        yield* h.peer.emit([
          nativeToolStart("shell", "find", { pattern: "*.slow" }),
          { type: "tool_stream_update", toolCallId: "shell", update: { text: "partial text" } },
        ]);
        yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.output === "partial text",
        );
        if (trigger === "stop") yield* h.stop();
        else {
          yield* h.peer.close();
          yield* h.takeUntil((event) => event.type === "turn.terminal");
        }
        const terminal = h.recorded.findIndex((event) => event.type === "turn.terminal");
        const finalTools = h.recorded.flatMap((event, index) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.status !== "running"
            ? [{ item: event.turnItem, index }]
            : [],
        );
        assert.equal(finalTools.length, 1);
        assert.isBelow(finalTools[0]!.index, terminal);
        assert.equal(h.tool("shell")?.status, trigger === "stop" ? "interrupted" : "failed");
        assert.deepEqual(h.tool("shell")?.input, { pattern: "*.slow" });
        assert.equal(h.tool("shell")?.output, "partial text");
        assert.equal(h.recorded.filter((event) => event.type === "turn.terminal").length, 1);
      }),
    ),
  );

  it.effect("keeps native OMP failed calls terminal across duplicate frames and Stop", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* ordinaryToolsHarness();
        yield* h.peer.emit([
          nativeToolStart("shell", "find", { pattern: "*.missing" }),
          nativeToolEnd(
            "shell",
            "find",
            { content: [{ type: "text", text: "exit code 1" }] },
            true,
          ),
        ]);
        yield* h.untilTool("shell", "failed");
        yield* h.peer.emit([
          { type: "tool_stream_update", toolCallId: "shell", update: { text: "late" } },
          nativeToolStart("shell", "find", { pattern: "*.late" }),
          nativeToolEnd("shell", "find", {}),
          nativeToolStart("barrier", "read", { path: "barrier.txt" }),
        ]);
        yield* h.untilTool("barrier", "running");
        yield* h.stop();
        assert.equal(
          h.recorded.filter(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId?.endsWith(":shell"),
          ).length,
          2,
        );
        assert.equal(h.tool("shell")?.status, "failed");
        assert.deepEqual(h.tool("shell")?.input, { pattern: "*.missing" });
        assert.equal(h.tool("shell")?.output, "exit code 1");
      }),
    ),
  );

  it.effect("bounds native OMP tool output while retaining its command through Stop", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* ordinaryToolsHarness();
        yield* h.peer.emit([
          nativeToolStart("shell", "bash", { command: "printf large" }),
          {
            type: "tool_execution_update",
            toolCallId: "shell",
            toolName: "bash",
            partialResult: { content: [{ type: "text", text: "z".repeat(128 * 1024) }] },
          },
        ]);
        const event = yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            typeof event.turnItem.output === "string",
        );
        assert.isBelow(Buffer.byteLength(encodeDiagnostic(event)), 16 * 1024);
        const running = h.row("shell");
        assert.ok(running?.type === "command_execution");
        assert.equal(running.input, "printf large");
        assert.equal(h.runtime.providerSession.status, "running");
        yield* h.stop();
        const stopped = h.row("shell");
        assert.ok(stopped?.type === "command_execution");
        assert.equal(stopped.status, "interrupted");
        assert.equal(stopped.input, "printf large");
      }),
    ),
  );

  it.effect("redacts complete native OMP credentials before clipping tool input and output", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const secret = "opaque-fixture-credential-abcdefghijk";
        const h = yield* ordinaryToolsHarness({ SYNTHETIC_API_KEY: secret });
        const command =
          "x".repeat(4096 - '{"command":"'.length - secret.length + 1) +
          secret +
          "y".repeat(128 * 1024);
        const output = "z".repeat(240 - secret.length + 1) + secret + "w".repeat(128 * 1024);
        yield* h.peer.emit([
          nativeToolStart("shell", "bash", { command }),
          {
            type: "tool_execution_update",
            toolCallId: "shell",
            toolName: "bash",
            partialResult: { content: [{ type: "text", text: output }] },
          },
        ]);
        yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            typeof event.turnItem.output === "string",
        );
        const encoded = encodeDiagnostic(h.row("shell"));
        assert.notInclude(encoded, secret.slice(0, -1));
        assert.include(encoded, "[REDACTED]");
        assert.isBelow(Buffer.byteLength(encoded), 16 * 1024);
        yield* h.stop();
        assert.notInclude(encodeDiagnostic(h.row("shell")), secret.slice(0, -1));
      }),
    ),
  );

  it.effect("redacts credentials from a computer call's title and app before projection", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const secret = "opaque-fixture-credential-abcdefghijk";
        const h = yield* ordinaryToolsHarness({ SYNTHETIC_API_KEY: secret });
        yield* h.peer.emit([
          nativeToolStart("look", "eval", {
            language: "js",
            title: `Type ${secret}`,
            code: `await computer.window({ app: "${secret}" });`,
          }),
        ]);
        yield* h.untilTool("look", "running");
        assert.equal(h.tool("look")?.toolSurface, "computer");
        assert.notInclude(encodeDiagnostic(h.tool("look")), secret.slice(0, -1));
        yield* h.peer.emit([
          {
            type: "tool_execution_update",
            toolCallId: "look",
            toolName: "eval",
            partialResult: {
              details: { statusEvents: [{ op: "computer", detail: `desktop.window(${secret})` }] },
            },
          },
          nativeToolEnd("look", "eval", { content: [{ type: "text", text: "done" }] }),
        ]);
        yield* h.untilTool("look", "completed");
        assert.notInclude(encodeDiagnostic(h.tool("look")), secret.slice(0, -1));
        yield* h.stop();
      }),
    ),
  );

  it.effect("preserves native OMP pre-execution stream identity and adopts finalized input", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* ordinaryToolsHarness();
        yield* h.peer.emit([
          {
            type: "tool_stream_update",
            toolCallId: "early",
            toolName: "edit",
            update: { text: "patch preview" },
          },
        ]);
        yield* h.untilTool("early", "running");
        const id = h.tool("early")?.id;
        yield* h.peer.emit([
          nativeToolStart("early", "edit", { path: "src/app.ts" }),
          nativeToolEnd("early", "edit", {}),
        ]);
        yield* h.untilTool("early", "completed");
        assert.equal(h.tool("early")?.id, id);
        assert.equal(h.latestTools().length, 1);
        assert.deepEqual(h.tool("early")?.input, { path: "src/app.ts" });
        assert.equal(h.tool("early")?.output, "patch preview");
        assert.equal(h.tool("early")?.toolName, "edit");
        yield* h.stop();
      }),
    ),
  );

  it.effect(
    "shows native OMP shell, file and search calls as typed rows and images from any tool",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* ordinaryToolsHarness();
          const missing = "ls: missing: No such file or directory";
          yield* h.peer.emit([
            nativeToolStart("shell", "bash", { command: "ls missing" }),
            { type: "tool_stream_update", toolCallId: "shell", update: { text: missing } },
          ]);
          yield* h.takeUntil(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "command_execution" &&
              event.turnItem.output === missing,
          );
          const png = Buffer.from("synthetic image bytes").toString("base64");
          yield* h.peer.emit([
            nativeToolEnd(
              "shell",
              "bash",
              {
                content: [{ type: "text", text: `${missing}\nExit code 1` }],
                details: { exitCode: 1 },
              },
              true,
            ),
            nativeToolStart("change", "edit", { path: "notes.md" }),
            nativeToolEnd("change", "edit", {
              content: [{ type: "text", text: "Updated notes.md" }],
              details: {
                path: "/work/notes.md",
                diff: "-1|old",
                oldText: "old\n",
                newText: "new\n",
              },
            }),
            nativeToolStart("search", "web_search", { query: "dna origami" }),
            nativeToolEnd("search", "web_search", {
              content: [{ type: "text", text: "1 source" }],
              details: {
                response: {
                  provider: "synthetic",
                  sources: [{ title: "Folding DNA", url: "https://example.org/a", snippet: "x" }],
                },
              },
            }),
            nativeToolStart("picture", "generate_image", { subject: "a cell" }),
            nativeToolEnd("picture", "generate_image", {
              content: [{ type: "text", text: "Generated 1 image(s)" }],
              details: { images: [{ mimeType: "image/png", data: png }] },
            }),
          ]);
          yield* h.untilRow("picture", "completed");
          const shell = h.row("shell");
          assert.ok(shell?.type === "command_execution");
          assert.deepInclude(shell, {
            status: "failed",
            title: null,
            input: "ls missing",
            exitCode: 1,
          });
          assert.equal(shell.output, `${missing}\nExit code 1`);
          const change = h.row("change");
          assert.ok(change?.type === "file_change");
          assert.equal(change.fileName, "/work/notes.md");
          assert.include(change.diffStr, "-old\n+new");
          const search = h.row("search");
          assert.ok(search?.type === "web_search");
          assert.deepEqual(search.patterns, ["dna origami"]);
          assert.deepEqual(search.results, [
            { title: "Folding DNA", url: "https://example.org/a", snippet: "x" },
          ]);
          const picture = h.row("picture");
          assert.ok(picture?.type === "dynamic_tool");
          assert.deepInclude(picture.output, {
            content: [
              { type: "text", text: "Generated 1 image(s)" },
              { type: "image", mimeType: "image/png", data: png },
            ],
          });
          const node = h.recorded.findLast(
            (event) => event.type === "node.updated" && event.node.id === shell.nodeId,
          );
          assert.ok(node?.type === "node.updated");
          assert.equal(node.node.kind, "tool_call");
          yield* h.stop();
        }),
      ),
  );

  it.effect(
    "fails lost native OMP ordinary calls without closing detached subagents or reusing later turn ownership",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* ordinaryToolsHarness();
          yield* h.peer.emit([
            nativeToolStart("same-id", "read", { path: "first.txt" }),
            {
              type: "subagent_lifecycle",
              payload: {
                id: "child",
                agent: "task",
                detached: true,
                status: "started",
                description: "Detached task",
              },
            },
          ]);
          yield* h.takeUntil(
            (event) => event.type === "subagent.updated" && event.subagent.status === "running",
          );
          h.peer.state.pendingAsyncWork = true;
          yield* h.peer.finish();
          yield* h.takeUntil((event) => event.type === "turn.terminal");
          assert.equal(h.tool("same-id")?.status, "failed");
          assert.equal(
            h.recorded.filter(
              (event) => event.type === "subagent.updated" && event.subagent.status !== "running",
            ).length,
            0,
          );
          yield* h.runtime.startTurn({
            ...h.input,
            runId: RunId.make("later-tool-run"),
            attemptId: RunAttemptId.make("later-tool-attempt"),
            runOrdinal: 2,
            providerTurnOrdinal: 2,
            rootNodeId: NodeId.make("later-tool-node"),
          });
          yield* h.peer.promptDelivered();
          yield* h.peer.emit([
            { type: "agent_start" },
            nativeToolStart("same-id", "read", { path: "second.txt" }),
            nativeToolEnd("same-id", "read", {}),
          ]);
          yield* h.untilTool("same-id", "completed");
          const terminals = h
            .latestTools()
            .filter((tool) => tool.nativeItemRef?.nativeId?.endsWith(":same-id"));
          assert.equal(terminals.length, 2);
          assert.equal(new Set(terminals.map((tool) => tool.id)).size, 2);
          assert.equal(new Set(terminals.map((tool) => tool.providerTurnId)).size, 2);
          assert.deepEqual(
            terminals.map((tool) => tool.input),
            [{ path: "first.txt" }, { path: "second.txt" }],
          );
        }),
      ),
  );

  it.effect(
    "switches native OMP model and reasoning between settled turns with no hidden follow-up",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* modelHarness();
          yield* h.start(1, "vendor/b", "low");
          yield* h.peer.finish();
          yield* h.terminal();
          assert.equal(h.runtime.providerSession.model, "vendor/b");
          yield* h.start(2, "vendor/a", "high");
          yield* h.peer.finish();
          yield* h.terminal();
          assert.equal(h.runtime.providerSession.model, "vendor/a");
          assert.equal(h.peer.state.thinkingLevel, "high");
          assert.deepEqual(
            h.peer.state.prompts.map((prompt) => prompt.frame.type),
            ["prompt", "prompt"],
          );
          assert.equal(
            h.peer.state.frames.some((frame) => frame.type === "follow_up"),
            false,
          );
          assert.deepEqual(h.mutations(), [
            "set_model vendor/b",
            "set_model vendor/a",
            "set_thinking_level high",
          ]);
        }),
      ),
  );

  it.effect("excludes native OMP user echoes and waits for a terminal idle agent end", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* modelHarness();
        yield* h.start(1, "vendor/a", "high", "USER_TEXT_SHOULD_NOT_ECHO");
        yield* h.peer.promptDelivered();
        yield* h.peer.emit([
          { type: "agent_start" },
          {
            type: "message_start",
            message: {
              role: "user",
              content: [{ type: "text", text: "USER_TEXT_SHOULD_NOT_ECHO" }],
            },
          },
          {
            type: "message_end",
            message: {
              role: "user",
              content: [{ type: "text", text: "USER_TEXT_SHOULD_NOT_ECHO" }],
            },
          },
          { type: "agent_end", messages: [], isTerminal: false },
          nativeToolStart("idle-barrier", "read", { path: "barrier.txt" }),
        ]);
        yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.input !== null,
        );
        assert.equal(
          h.recorded.some((event) => event.type === "turn.terminal"),
          false,
        );
        assert.equal(h.runtime.providerSession.status, "running");
        yield* h.peer.emit([
          nativeToolEnd("idle-barrier", "read", {}),
          { type: "message_start", message: { role: "assistant", content: [] } },
          {
            type: "message_update",
            message: { role: "assistant", content: [] },
            assistantMessageEvent: { type: "text_delta", delta: "assistant answer" },
          },
          {
            type: "message_end",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "assistant answer" }],
              stopReason: "stop",
            },
          },
        ]);
        yield* h.peer.finish();
        const terminal = yield* h.terminal();
        if (terminal.type !== "turn.terminal")
          return yield* Effect.die("Missing native idle terminal");
        assert.equal(terminal.status, "completed");
        assert.equal(h.runtime.providerSession.status, "ready");
        const assistant = h.recorded.filter((event) => event.type === "message.updated");
        assert.isTrue(assistant.length > 0);
        assert.isTrue(
          assistant.every(
            (event) =>
              event.type !== "message.updated" ||
              !event.message.text.includes("USER_TEXT_SHOULD_NOT_ECHO"),
          ),
        );
        assert.isTrue(
          assistant.some(
            (event) =>
              event.type === "message.updated" && event.message.text === "assistant answer",
          ),
        );
        assert.equal(h.recorded.filter((event) => event.type === "turn.terminal").length, 1);
      }),
    ),
  );

  it.effect.each(
    (["confirm", "select", "input"] as const).map((method) => ({
      caseTitle: `answers native OMP ${method} while prompt acceptance is still pending and Stops once`,
      method,
    })),
  )("$caseTitle", ({ method }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
          silentReply: (frame) => frame.type === "prompt",
        });
        const h = yield* harness(false, { makeProcess: peer.makeProcess });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        yield* peer.emit([
          { type: "agent_start" },
          {
            type: "extension_ui_request",
            id: "native-dialog",
            method,
            title: "Choose",
            message: "Continue?",
            ...(method === "select" ? { options: ["one", "two"] } : {}),
          },
        ]);
        const pending = yield* h.takeUntil(
          (event) =>
            event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
        );
        if (pending.type !== "runtime_request.updated")
          return yield* Effect.die("Missing native dialog");
        if (method === "select") {
          const invalid = yield* h.runtime
            .respondToRuntimeRequest({
              requestId: pending.runtimeRequest.id,
              decision: "accept",
              answers: { "native-dialog": "not offered" },
            })
            .pipe(Effect.result);
          assert.equal(invalid._tag, "Failure");
          assert.equal(
            peer.state.frames.filter((frame) => frame.type === "extension_ui_response").length,
            0,
          );
        }
        yield* h.runtime
          .respondToRuntimeRequest({
            requestId: pending.runtimeRequest.id,
            decision: "accept",
            ...(method === "confirm"
              ? {}
              : { answers: { "native-dialog": method === "select" ? "two" : "typed answer" } }),
          })
          .pipe(Effect.timeout("2 seconds"), TestClock.withLive);
        const replies = peer.state.frames.filter((frame) => frame.type === "extension_ui_response");
        assert.equal(replies.length, 1);
        assert.equal(replies[0]?.id, "native-dialog");
        if (method === "confirm") assert.equal(replies[0]?.confirmed, true);
        else assert.equal(replies[0]?.value, method === "select" ? "two" : "typed answer");
        const repeated = yield* h.runtime
          .respondToRuntimeRequest({ requestId: pending.runtimeRequest.id, decision: "accept" })
          .pipe(Effect.result);
        assert.equal(repeated._tag, "Failure");
        const turn = h.recorded.find((event) => event.type === "provider_turn.updated");
        if (turn?.type !== "provider_turn.updated")
          return yield* Effect.die("Missing native dialog turn");
        yield* h.runtime
          .interruptTurn({
            providerThread: h.input.providerThread,
            providerTurnId: turn.providerTurn.id,
          })
          .pipe(Effect.timeout("2 seconds"), TestClock.withLive);
        const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
        if (terminal.type !== "turn.terminal")
          return yield* Effect.die("Missing native dialog Stop");
        assert.equal(terminal.status, "interrupted");
        assert.equal(peer.state.shutdowns, 1);
        assert.equal(
          peer.state.frames.some((frame) => frame.type === "abort"),
          false,
        );
        assert.equal(h.recorded.filter((event) => event.type === "turn.terminal").length, 1);
      }),
    ),
  );

  it.effect("records each turn's message entry and rewinds by branching before a later one", () =>
    Effect.scoped(
      Effect.gen(function* () {
        // Each turn adds its user message and a reply; `since` lists only what came after.
        const listed: Array<{ id: string; parentId: string | null; role: string }> = [];
        const branched: Array<string> = [];
        const peer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
          responseData: (frame) => {
            if (frame.type === "get_entries") {
              const since = Reflect.get(frame, "since");
              const ordinal = listed.length / 2 + 1;
              const parentId = listed.at(-1)?.id ?? null;
              listed.push(
                { id: `user-${ordinal}`, parentId, role: "user" },
                { id: `reply-${ordinal}`, parentId: `user-${ordinal}`, role: "assistant" },
              );
              const from = since === undefined ? 0 : listed.findIndex((e) => e.id === since) + 1;
              return {
                entries: listed.slice(from).map((entry) => ({
                  type: "message",
                  id: entry.id,
                  parentId: entry.parentId,
                  // Later than any send: the test clock starts at the epoch.
                  timestamp: "2999-01-01T00:00:00.000Z",
                  message: { role: entry.role },
                })),
                leafId: listed.at(-1)!.id,
              };
            }
            if (frame.type === "switch_session") {
              const sessionPath = String(Reflect.get(frame, "sessionPath"));
              peer.state.sessionFile = sessionPath;
              peer.state.sessionOrdinal = Number(/models-session-(\d+)/u.exec(sessionPath)?.[1]);
              return { cancelled: false };
            }
            if (frame.type === "branch") {
              branched.push(String(Reflect.get(frame, "entryId")));
              peer.state.sessionOrdinal++;
              peer.state.sessionFile = undefined;
              return { text: "", cancelled: false };
            }
            return undefined;
          },
        });
        const h = yield* harness(false, {
          makeProcess: peer.makeProcess,
          target: scientAgentTarget,
        });
        const turns = () => [
          ...new Map(
            h.recorded.flatMap((event) =>
              event.type === "provider_turn.updated"
                ? [[event.providerTurn.id, event.providerTurn] as const]
                : [],
            ),
          ).values(),
        ];
        for (const ordinal of [1, 2]) {
          yield* h.runtime.startTurn({
            ...h.input,
            runId: RunId.make(`rewind-run-${ordinal}`),
            runOrdinal: ordinal,
            providerTurnOrdinal: ordinal,
            attemptId: RunAttemptId.make(`rewind-attempt-${ordinal}`),
            rootNodeId: NodeId.make(`rewind-root-${ordinal}`),
          });
          yield* peer.finish();
          yield* h.takeUntil((event) => event.type === "turn.terminal");
        }
        const [first, second] = turns();
        assert.ok(first && second);
        assert.deepInclude(first.nativeTurnRef, { nativeId: "user-1", strength: "strong" });
        assert.deepInclude(second.nativeTurnRef, { nativeId: "user-2", strength: "strong" });
        assert.deepEqual(
          peer.state.frames.flatMap((frame) =>
            frame.type === "get_entries" ? [Reflect.get(frame, "since") ?? null] : [],
          ),
          [null, "reply-1"],
        );
        const before = h.recorded.findLast((event) => event.type === "provider_thread.updated");
        assert.ok(before?.type === "provider_thread.updated");
        const snapshot = yield* h.runtime.rollbackThread({
          providerThread: before.providerThread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("rewind-checkpoint"),
            appRunOrdinal: 1,
            providerTurn: first,
          },
          providerThreadTurns: [first, second],
        });
        assert.deepEqual(branched, ["user-2"]);
        assert.notEqual(
          snapshot.providerThread.nativeThreadRef?.nativeId,
          before.providerThread.nativeThreadRef?.nativeId,
        );
        const unrecorded = yield* h.runtime
          .rollbackThread({
            providerThread: snapshot.providerThread,
            target: {
              type: "thread_start",
              checkpointId: CheckpointId.make("start"),
              appRunOrdinal: 0,
            },
            providerThreadTurns: [
              { ...first, nativeTurnRef: { ...first.nativeTurnRef!, strength: "weak" } },
            ],
          })
          .pipe(Effect.flip);
        assert.equal(unrecorded._tag, "ProviderAdapterRollbackThreadError");
        assert.deepEqual(branched, ["user-2"]);
        // A retry after a failed file restore starts from the conversation still on record.
        const retried = yield* h.runtime.rollbackThread({
          providerThread: before.providerThread,
          target: {
            type: "thread_start",
            checkpointId: CheckpointId.make("retry"),
            appRunOrdinal: 0,
          },
          providerThreadTurns: [first, second],
        });
        assert.deepEqual(branched, ["user-2", "user-1"]);
        assert.includeMembers(
          peer.state.frames.map((frame) => frame.type),
          ["switch_session"],
        );
        assert.notEqual(
          retried.providerThread.nativeThreadRef?.nativeId,
          before.providerThread.nativeThreadRef?.nativeId,
        );
      }),
    ),
  );

  it.effect.each(
    ([true, false] as const).map((accepted) => ({
      caseTitle: `retains an unknown native OMP outcome on process loss with accepted=${accepted}`,
      accepted,
    })),
  )("$caseTitle", ({ accepted }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
          ...(accepted ? {} : { silentReply: (frame) => frame.type === "prompt" }),
        });
        const h = yield* harness(false, { makeProcess: peer.makeProcess });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        yield* peer.emit([
          { type: "agent_start" },
          nativeToolStart("unconfirmed-tool", "find", { pattern: "could still have run" }),
        ]);
        yield* h.takeUntil(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool",
        );
        yield* peer.close();
        const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
        if (terminal.type !== "turn.terminal")
          return yield* Effect.die("Missing unknown native outcome");
        assert.equal(terminal.status, "failed");
        assert.equal(terminal.failure?.class, "unknown");
        assert.equal(terminal.failure?.code, "process_exit");
        assert.include(terminal.failure?.message ?? "", "outcome is unknown");
        assert.equal(terminal.threadDisposition, "broken");
        assert.equal(h.recorded.filter((event) => event.type === "turn.terminal").length, 1);
        assert.equal(h.runtime.providerSession.status, "error");
      }),
    ),
  );

  it.effect.each(
    ([true, false] as const).map((granted) => ({
      caseTitle: `loads native OMP private Scient bootstrap with a tool credential=${granted}`,
      granted,
    })),
  )("$caseTitle", ({ granted }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const threadId = ThreadId.make(`native-bootstrap-${granted}`);
        const token = "Bearer synthetic-scient-omp-token";
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const peer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
        });
        let extension: string | undefined;
        let bootstrap:
          | { path: string; value: ReturnType<typeof decodeNativeBootstrap> }
          | undefined;
        let launch: Parameters<typeof peer.makeProcess>[0] | undefined;
        const h = yield* harness(false, {
          threadId,
          environment: ompProcessEnvironment({
            platform: "darwin",
            homeDirectory: "/synthetic/home",
            baseEnv: {
              PATH: "/usr/bin",
              SCIENT_OMP_MCP_ENDPOINT: "http://127.0.0.1:1/inherited",
              SCIENT_OMP_MCP_AUTHORIZATION: "Bearer inherited",
              SCIENT_OMP_AWARENESS: "inherited awareness",
            },
          }),
          prepareOpen: (input) =>
            granted
              ? mcpSessions.set({
                  environmentId: EnvironmentId.make("bootstrap-environment"),
                  threadId,
                  providerSessionId: "bootstrap-session",
                  providerInstanceId: input.modelSelection.instanceId,
                  endpoint: "http://127.0.0.1:43123/mcp",
                  authorizationHeader: token,
                  capabilities: new Set([
                    "orchestration",
                    "preview",
                    "skills:read",
                    "sources:read",
                  ]),
                  agentDeviceEnvironment: { PATH: "/scient/device-shim", PATH_SEPARATOR: ":" },
                  connectors: [],
                })
              : Effect.void,
          makeProcess: (options) =>
            Effect.gen(function* () {
              launch = options;
              const args = options.extraArgs ?? [];
              extension = args[args.indexOf("--extension") + 1];
              if (!extension) return yield* Effect.die("Missing native Scient extension");
              assert.equal(NodeFS.statSync(extension).mode & 0o777, 0o600);
              const source = NodeFS.readFileSync(extension, "utf8");
              const embedded = /\bSCIENT_BOOTSTRAP_PATH = ("(?:[^"\\]|\\.)*");/u.exec(source)?.[1];
              if (!embedded) return yield* Effect.die("Missing native private bootstrap path");
              const bootstrapPath = decodeImagePath(embedded);
              assert.equal(NodeFS.statSync(bootstrapPath).mode & 0o777, 0o600);
              bootstrap = {
                path: bootstrapPath,
                value: decodeNativeBootstrap(NodeFS.readFileSync(bootstrapPath, "utf8")),
              };
              assert.notInclude(source, "synthetic-scient-omp-token");
              assert.notInclude(source, "http://127.0.0.1:43123/mcp");
              NodeFS.unlinkSync(bootstrapPath);
              return yield* peer.makeProcess(options);
            }),
        });
        if (!launch || !extension || !bootstrap)
          return yield* Effect.die("Native bootstrap was not observed");
        assert.deepEqual(launch.extraArgs, ["--extension", extension]);
        assert.equal(h.path.dirname(extension), NodeFS.realpathSync(launch.sessionDir!));
        assert.equal(h.path.dirname(bootstrap.path), h.path.dirname(extension));
        assert.notInclude(encodeDiagnostic(launch.env), "synthetic-scient-omp-token");
        assert.deepEqual(
          Object.keys(launch.env ?? {}).filter((name) => name.startsWith("SCIENT_")),
          [],
        );
        assert.equal(launch.env?.PATH, granted ? "/scient/device-shim:/usr/bin" : "/usr/bin");
        assert.equal(bootstrap.value.endpoint, granted ? "http://127.0.0.1:43123/mcp" : null);
        assert.equal(bootstrap.value.authorization, granted ? token : null);
        assert.notInclude(bootstrap.value.awareness, "inherited awareness");
        assert.equal(bootstrap.value.awareness.includes("preview_status"), granted);
        assert.equal(bootstrap.value.awareness.includes("scient_skill_load"), granted);
        assert.include(bootstrap.value.awareness, "<runtime_info>");
        // Without the rules an OMP parent waited on its delegates instead of ending its turn.
        assert.equal(
          bootstrap.value.awareness.includes("Follow a running delegate's `next`"),
          granted,
        );
        assert.isFalse(NodeFS.existsSync(bootstrap.path));
        // A session without connectors keeps the bootstrap's original shape.
        assert.isUndefined(bootstrap.value.connectors);
      }),
    ),
  );

  it.effect("lists the thread's folders in OMP's prompt and refreshes them on a later turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
        });
        let extension: string | undefined;
        let beforeAgentStart:
          | ((event: { readonly systemPrompt: ReadonlyArray<string> }) => {
              readonly systemPrompt?: ReadonlyArray<string>;
            })
          | undefined;
        const api = { name: "api", path: "/repos/api", isGitRepository: true };
        const h = yield* harness(false, {
          workspace: { folders: [api], extraRoots: [api.path] },
          makeProcess: (options) =>
            Effect.gen(function* () {
              const args = options.extraArgs ?? [];
              const extensionPath = args[args.indexOf("--extension") + 1];
              if (!extensionPath) return yield* Effect.die("Missing native Scient extension");
              extension = extensionPath;
              // Load the configured extension as OMP does, while its bootstrap is unread.
              const loaded = (yield* Effect.promise(
                () => import(/* @vite-ignore */ NodeURL.pathToFileURL(extensionPath).href),
              )) as { readonly default: (api: unknown) => Promise<void> };
              const handlers = new Map<string, unknown>();
              yield* Effect.promise(() =>
                loaded.default({
                  on: (event: string, handler: unknown) => handlers.set(event, handler),
                  registerTool: () => undefined,
                  registerCommand: () => undefined,
                }),
              );
              beforeAgentStart = handlers.get("before_agent_start") as typeof beforeAgentStart;
              return yield* peer.makeProcess(options);
            }),
        });
        const hook = beforeAgentStart;
        if (!extension || !hook) return yield* Effect.die("The extension was not observed");
        const prompt = () => {
          const systemPrompt = hook({ systemPrompt: ["base"] }).systemPrompt ?? [];
          assert.equal(systemPrompt.length, 2);
          assert.equal(systemPrompt[0], "base");
          return systemPrompt[1]!;
        };
        const opened = prompt();
        assert.include(opened, "<workspace_folders>");
        assert.include(opened, `- Your working directory: ${h.input.runtimePolicy.cwd}`);
        assert.include(opened, "- api (Git repository): /repos/api");
        assert.notInclude(opened, "/repos/web");
        // The list the extension reads sits beside it, readable only by its owner.
        const sessionDir = h.path.dirname(extension);
        const lists = NodeFS.readdirSync(sessionDir)
          .map((name) => h.path.join(sessionDir, name))
          .filter(
            (file) =>
              file !== extension &&
              NodeFS.statSync(file).isFile() &&
              NodeFS.readFileSync(file, "utf8").includes("- api (Git repository): /repos/api"),
          );
        assert.equal(lists.length, 1);
        assert.equal(NodeFS.statSync(lists[0]!).mode & 0o777, 0o600);

        // A folder added to the thread reaches the next turn's prompt.
        const web = { name: "web", path: "/repos/web", isGitRepository: false };
        yield* h.runtime.startTurn({
          ...h.input,
          runtimePolicy: {
            ...h.input.runtimePolicy,
            workspace: { folders: [api, web], extraRoots: [api.path, web.path] },
          },
        });
        yield* peer.finish();
        yield* h.takeUntil((event) => event.type === "turn.terminal");
        const refreshed = prompt();
        assert.include(refreshed, "- api (Git repository): /repos/api");
        assert.include(refreshed, "- web (folder): /repos/web");
      }),
    ),
  );

  it.effect(
    "delivers every connector under the session bearer, and settings servers with their own keys, in the private bootstrap",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const threadId = ThreadId.make("native-bootstrap-connectors");
          const token = "Bearer synthetic-scient-omp-connector-token";
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const peer = scriptedOmpRpc({
            models: [],
            initial: { provider: "test", id: "selected" },
          });
          const connectors = [
            {
              connectorId: "connector-github",
              serverName: "github",
              displayName: "GitHub",
              url: "http://127.0.0.1:43123/mcp/connectors/connector-github",
            },
            {
              connectorId: "connector-linear",
              serverName: "linear_work",
              displayName: "Linear",
              url: "http://127.0.0.1:43123/mcp/connectors/connector-linear",
            },
          ];
          const labKey = "synthetic-lab-header-secret";
          const papersKey = "synthetic-papers-env-secret";
          const servers: ReadonlyArray<ResolvedMcpServer> = [
            {
              name: McpServerName.make("lab"),
              transport: {
                type: "http",
                url: "http://10.0.4.20:8000/mcp",
                headers: [{ name: "X-Lab-Key", value: labKey, sensitive: true }],
              },
            },
            {
              // Scient Agent's extension cannot sign in, so this one stays with the agents that can.
              name: McpServerName.make("mail"),
              transport: {
                type: "http",
                url: "https://mail.example/mcp",
                headers: [],
                oauth: { clientId: "client" },
              },
            },
            {
              name: McpServerName.make("papers"),
              transport: {
                type: "stdio",
                command: "uvx",
                args: ["papers"],
                env: [{ name: "PAPERS_KEY", value: papersKey, sensitive: true }],
              },
            },
          ];
          let launch: Parameters<typeof peer.makeProcess>[0] | undefined;
          let source: string | undefined;
          let bootstrap: ReturnType<typeof decodeNativeBootstrap> | undefined;
          yield* harness(false, {
            threadId,
            target: scientAgentTarget,
            prepareOpen: (input) =>
              mcpSessions.set({
                environmentId: EnvironmentId.make("connector-bootstrap-environment"),
                threadId,
                providerSessionId: "connector-bootstrap-session",
                providerInstanceId: input.modelSelection.instanceId,
                endpoint: "http://127.0.0.1:43123/mcp",
                authorizationHeader: token,
                capabilities: new Set(["preview"]),
                connectors,
                tools: { servers, disabledSkills: [], fingerprint: "settings" },
              }),
            makeProcess: (options) =>
              Effect.gen(function* () {
                launch = options;
                const args = options.extraArgs ?? [];
                const extension = args[args.indexOf("--extension") + 1];
                if (!extension) return yield* Effect.die("Missing native Scient extension");
                source = NodeFS.readFileSync(extension, "utf8");
                const embedded = /\bSCIENT_BOOTSTRAP_PATH = ("(?:[^"\\]|\\.)*");/u.exec(
                  source,
                )?.[1];
                if (!embedded) return yield* Effect.die("Missing native private bootstrap path");
                const bootstrapPath = decodeImagePath(embedded);
                assert.equal(NodeFS.statSync(bootstrapPath).mode & 0o777, 0o600);
                bootstrap = decodeNativeBootstrap(NodeFS.readFileSync(bootstrapPath, "utf8"));
                NodeFS.unlinkSync(bootstrapPath);
                return yield* peer.makeProcess(options);
              }),
          });
          if (!launch || !source || !bootstrap)
            return yield* Effect.die("Native bootstrap was not observed");
          assert.equal(bootstrap.authorization, token);
          assert.deepEqual(
            bootstrap.connectors,
            connectors.map(({ serverName, displayName, url }) => ({
              serverName,
              displayName,
              url,
            })),
          );
          // The connectors share the session bearer; no secret reaches argv, env or the source.
          assert.notInclude(encodeDiagnostic(bootstrap.connectors), "synthetic-scient-omp");
          assert.notInclude(encodeDiagnostic(launch.extraArgs), "synthetic-scient-omp");
          assert.notInclude(encodeDiagnostic(launch.env), "synthetic-scient-omp");
          assert.notInclude(source, "synthetic-scient-omp");
          assert.notInclude(source, "/mcp/connectors/");
          assert.deepEqual(bootstrap.settingsServers, [
            {
              type: "http",
              serverName: "lab",
              url: "http://10.0.4.20:8000/mcp",
              headers: { "X-Lab-Key": labKey },
            },
            {
              type: "stdio",
              serverName: "papers",
              command: "uvx",
              args: ["papers"],
              env: { PAPERS_KEY: papersKey },
            },
          ]);
          for (const secret of [labKey, papersKey]) {
            assert.notInclude(encodeDiagnostic(launch.extraArgs), secret);
            assert.notInclude(encodeDiagnostic(launch.env), secret);
            assert.notInclude(source, secret);
            assert.include(launch.secrets ?? [], secret);
          }
          assert.include(launch.secrets ?? [], token);
        }),
      ),
  );

  it.effect(
    "refuses a foreign native OMP tool credential before launch and frees its lock for an immediate retry",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const threadId = ThreadId.make("native-foreign-bootstrap");
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const peer = scriptedOmpRpc({
            models: [],
            initial: { provider: "test", id: "selected" },
          });
          let launches = 0;
          let retry: Effect.Effect<unknown, ProviderAdapterV2Error, Scope.Scope> =
            Effect.die("Missing native retry");
          const refused = yield* harness(false, {
            threadId,
            prepareOpen: (input, adapter) =>
              Effect.gen(function* () {
                retry = adapter.openSession(input);
                yield* mcpSessions.set({
                  environmentId: EnvironmentId.make("foreign-bootstrap-environment"),
                  threadId,
                  providerSessionId: "foreign-bootstrap-session",
                  providerInstanceId: ProviderInstanceId.make("other-instance"),
                  endpoint: "http://127.0.0.1:43123/mcp",
                  authorizationHeader: "Bearer synthetic-foreign-native-token",
                  capabilities: new Set(["preview"]),
                  connectors: [],
                });
              }),
            makeProcess: (options) => {
              launches++;
              return peer.makeProcess(options);
            },
          }).pipe(Effect.result);
          assert.equal(refused._tag, "Failure");
          if (refused._tag !== "Failure")
            return yield* Effect.die("Foreign credential reached native launch");
          assert.include(encodeDiagnostic(refused.failure), "belongs to another provider instance");
          assert.equal(launches, 0);
          yield* mcpSessions.clear(threadId);
          yield* retry;
          assert.equal(launches, 1);
        }),
      ),
  );

  it.effect.each(
    (
      ["set_subagent_subscription", "new_session", "get_state", "get_available_commands"] as const
    ).map((command) => ({
      caseTitle: `cleans native OMP ${command} startup failure before a same-owner retry`,
      command,
    })),
  )("$caseTitle", ({ command }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
          commandError: (frame) =>
            frame.type === command ? "Synthetic startup failure" : undefined,
        });
        const healthy = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
        });
        let launches = 0;
        let root: string | undefined;
        let retry: Effect.Effect<unknown, ProviderAdapterV2Error, Scope.Scope> =
          Effect.die("Missing startup retry");
        const refused = yield* harness(false, {
          prepareOpen: (input, adapter) =>
            Effect.sync(() => {
              retry = adapter.openSession(input);
            }),
          makeProcess: (options) => {
            root = options.sessionDir;
            return (launches++ === 0 ? peer : healthy).makeProcess(options);
          },
        }).pipe(Effect.result);
        assert.equal(refused._tag, "Failure");
        assert.equal(peer.state.shutdowns, 1);
        if (!root) return yield* Effect.die("Missing native startup root");
        assert.isFalse(NodeFS.existsSync(`${root}/.session.lock`));
        assert.deepEqual(
          NodeFS.readdirSync(root).filter((file) => file.startsWith("scient-extension-")),
          [],
        );
        yield* retry;
        assert.equal(launches, 2);
      }),
    ),
  );

  it.effect.each(
    (["user-stop", "process-loss", "owner-close"] as const).map((closePath) => ({
      caseTitle: `removes native OMP private files and lock on ${closePath}`,
      closePath,
    })),
  )("$caseTitle", ({ closePath }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const owned = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(owned, Exit.void));
        const peer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
        });
        let root: string | undefined;
        const h = yield* harness(false, {
          makeProcess: (options) => {
            root = options.sessionDir;
            return peer.makeProcess(options);
          },
        }).pipe(Effect.provideService(Scope.Scope, owned));
        if (!root) return yield* Effect.die("Missing native close root");
        const privateFiles = () =>
          NodeFS.readdirSync(root!).filter(
            (file) => file.startsWith("scient-extension-") || file === ".session.lock",
          );
        assert.equal(privateFiles().length, 2);
        const cleanupWatchReady = yield* Deferred.make<void>();
        const cleanup = yield* h.fs
          .watch(root, {
            onReady: () => {
              Deferred.doneUnsafe(cleanupWatchReady, Effect.void);
            },
          })
          .pipe(
            Stream.filter(() => privateFiles().length === 0),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        yield* Effect.raceFirst(Deferred.await(cleanupWatchReady), Fiber.join(cleanup));
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        yield* peer.emit([{ type: "agent_start" }]);
        const turn = yield* h.takeUntil((event) => event.type === "provider_turn.updated");
        if (turn.type !== "provider_turn.updated")
          return yield* Effect.die("Missing native close turn");
        if (closePath === "user-stop")
          yield* h.runtime.interruptTurn({
            providerThread: h.input.providerThread,
            providerTurnId: turn.providerTurn.id,
          });
        else if (closePath === "process-loss") yield* peer.close();
        else yield* Scope.close(owned, Exit.void);
        if (closePath !== "owner-close") {
          const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
          if (terminal.type !== "turn.terminal")
            return yield* Effect.die("Missing native close terminal");
          assert.equal(terminal.status, closePath === "user-stop" ? "interrupted" : "failed");
          assert.equal(h.recorded.filter((event) => event.type === "turn.terminal").length, 1);
        }
        yield* Fiber.join(cleanup);
        assert.deepEqual(privateFiles(), []);
        assert.equal(peer.state.shutdowns, 1);
        if (closePath !== "owner-close") {
          const replacement = scriptedOmpRpc({
            models: [],
            initial: { provider: "test", id: "selected" },
          });
          // A fresh adapter on the same native conversation must acquire the released lock.
          yield* harness(false, {
            threadId: h.openInput.threadId,
            makeProcess: (options) => replacement.makeProcess(options),
          });
          assert.equal(replacement.state.shutdowns, 0);
        }
      }),
    ),
  );

  it.effect.each(
    (
      [
        { version: "18.3.1", rejected: false, filters: 1 },
        { version: "18.3.1", rejected: true, filters: 1 },
        { version: "18.2.8", rejected: false, filters: 0 },
      ] as const
    ).map((scenario) => ({
      caseTitle: `keeps native OMP ${scenario.version} startup healthy with event filter rejected=${scenario.rejected}`,
      scenario,
    })),
  )("$caseTitle", ({ scenario }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* imageHarness(1_048_576, {
          version: scenario.version,
          ...(scenario.rejected ? { eventFilterError: "Unknown command: set_event_filter" } : {}),
        });
        const filters = h.peer.state.frames.filter((frame) => frame.type === "set_event_filter");
        assert.equal(filters.length, scenario.filters);
        if (filters.length) {
          assert.deepEqual(filters[0]?.events, [...OMP_KNOWN_EVENT_TYPES]);
          assert.equal(filters[0]?.messageUpdates, "delta");
        }
        assert.equal(h.runtime.providerSession.status, "ready");
        yield* h.send(1, "Quiet text turn", []);
        assert.equal(
          h.recorded.some(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.title?.toLowerCase().includes("warning"),
          ),
          false,
        );
      }),
    ),
  );

  it.effect(
    "bounds native OMP startup before catalog discovery when a live peer stays silent, with its own code",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const launched = yield* Deferred.make<void>();
          const peer = scriptedOmpRpc({
            models: [],
            initial: { provider: "test", id: "selected" },
            readyDelay: Effect.never,
          });
          const opening = yield* harness(false, {
            makeProcess: (options) =>
              peer
                .makeProcess(options)
                .pipe(Effect.tap(() => Deferred.succeed(launched, undefined))),
          }).pipe(Effect.exit, Effect.forkScoped);
          yield* Deferred.await(launched);
          // A cold start can take several seconds on its own; the deadline leaves room for it.
          yield* TestClock.adjust("19 seconds");
          assert.equal(opening.pollUnsafe(), undefined);
          yield* TestClock.adjust("1 second");
          yield* Fiber.join(opening).pipe(Effect.timeout("2 seconds"), TestClock.withLive);
          const result = opening.pollUnsafe();
          assert.notEqual(result, undefined);
          if (!result) return yield* Effect.die("Startup did not settle at its deadline");
          if (!Exit.isSuccess(result) || !Exit.isFailure(result.value))
            return yield* Effect.die("Startup did not fail at its deadline");
          const failure = makeProviderFailure({ cause: result.value.cause });
          assert.equal(failure.code, "startup_timeout");
          assert.equal(failure.message, "Oh My Pi took too long to start. Send the message again.");
        }),
      ),
  );

  it.effect("bounds a silent native OMP resume and permits fresh owned state afterward", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const switching = yield* Deferred.make<void>();
        const peer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
          holdReply: (frame) =>
            frame.type === "switch_session"
              ? Deferred.succeed(switching, undefined).pipe(Effect.asVoid)
              : Effect.void,
          silentReply: (frame) => frame.type === "switch_session",
        });
        const h = yield* harness(false, { makeProcess: peer.makeProcess });
        const resuming = yield* h.runtime
          .resumeThread({ providerThread: h.input.providerThread })
          .pipe(Effect.exit, Effect.forkScoped);
        yield* Deferred.await(switching);
        yield* TestClock.adjust("2 minutes");
        const result = resuming.pollUnsafe();
        assert.notEqual(result, undefined);
        if (!result) return yield* Effect.die("Resume did not settle at its deadline");
        assert.equal(Exit.isSuccess(result) && Exit.isFailure(result.value), true);
        assert.equal(h.runtime.providerSession.status, "ready");
        // Interrupted client write cannot contaminate a new_session command.
        const fresh = yield* h.runtime.ensureThread({
          threadId: h.input.threadId,
          modelSelection: h.input.modelSelection,
          runtimePolicy: h.input.runtimePolicy,
          existingProviderThread: { ...h.input.providerThread, nativeThreadRef: null },
        });
        assert.notEqual(
          fresh.nativeThreadRef?.nativeId,
          h.input.providerThread.nativeThreadRef?.nativeId,
        );
      }),
    ),
  );

  it.effect.each(
    [
      {
        name: "system-to-managed",
        first: "/usr/local/bin/omp",
        second: "/Users/test/.scient-next/provider-runtimes/omp/versions/18.3.1/darwin-arm64/omp",
      },
      {
        name: "Homebrew-upgrade",
        first: "/opt/homebrew/Cellar/omp/18.2.8/bin/omp",
        second: "/opt/homebrew/Cellar/omp/18.3.1/bin/omp",
      },
      {
        name: "custom-install",
        first: "/opt/company/production/omp",
        second: "/opt/company/testing/omp",
      },
      {
        name: "tilde-to-absolute",
        first: "omp",
        second: "omp",
        firstHome: "~/.omp-scient-resume-home",
        secondHome: `${NodeOS.homedir()}/.omp-scient-resume-home`,
      },
      {
        name: "absolute-to-tilde",
        first: "omp",
        second: "omp",
        firstHome: `${NodeOS.homedir()}/.omp-scient-resume-home`,
        secondHome: "~/.omp-scient-resume-home",
      },
    ].map((scenario) => ({
      caseTitle: `resumes native OMP across ${scenario.name} without changing conversation authority`,
      scenario,
    })),
  )("$caseTitle", ({ scenario }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const firstScope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(firstScope, Exit.void));
        const firstPeer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
          version: "18.2.8",
        });
        let firstCommand: string | undefined;
        const first = yield* harness(false, {
          binaryPath: scenario.first,
          ...(scenario.firstHome ? { homePath: scenario.firstHome } : {}),
          makeProcess: (options) => {
            firstCommand = options.command;
            return firstPeer.makeProcess(options);
          },
        }).pipe(Effect.provideService(Scope.Scope, firstScope));
        const prior = first.input.providerThread;
        assert.isDefined(prior.nativeMetadata?.resumeCursor);
        const priorCursor = prior.nativeMetadata?.resumeCursor;
        if (typeof priorCursor !== "object" || priorCursor === null)
          return yield* Effect.die("Missing native cross-install cursor");
        yield* Scope.close(firstScope, Exit.void);
        const secondPeer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
          version: "18.3.1",
        });
        let secondCommand: string | undefined;
        const second = yield* harness(false, {
          threadId: first.openInput.threadId,
          binaryPath: scenario.second,
          ...(scenario.secondHome ? { homePath: scenario.secondHome } : {}),
          makeProcess: (options) => {
            secondCommand = options.command;
            return secondPeer.makeProcess(options);
          },
        });
        const resumed = yield* second.runtime.resumeThread({ providerThread: prior });
        assert.equal(firstCommand, scenario.first);
        assert.equal(secondCommand, scenario.second);
        assert.equal(resumed.id, prior.id);
        assert.equal(resumed.nativeThreadRef?.nativeId, prior.nativeThreadRef?.nativeId);
        assert.deepEqual(resumed.nativeMetadata?.resumeCursor, {
          ...priorCursor,
          ompVersion: "18.3.1",
        });
        assert.equal(
          secondPeer.state.frames.filter((frame) => frame.type === "switch_session").length,
          1,
        );
        assert.equal(firstPeer.state.shutdowns, 1);
      }),
    ),
  );

  it.effect.each([
    {
      caseTitle:
        "resumes on the thread's model when OMP cannot restore the conversation's saved one (18.6.3+)",
      version: "18.8.4",
      selected: "test/selected",
      unrestorable: true,
      switches: [{ provider: "test", modelId: "selected" }],
    },
    {
      caseTitle: "resumes on the saved model when OMP does not know the thread's model",
      version: "18.8.4",
      selected: "test/gone",
      unrestorable: false,
      switches: [{ provider: "test", modelId: "gone" }, {}],
    },
    {
      caseTitle: "resumes without a model before OMP 18.6.3",
      version: "18.4.8",
      selected: "test/selected",
      unrestorable: false,
      switches: [{}],
    },
    {
      caseTitle: "resumes without a model on the default selection",
      version: "18.8.4",
      selected: "default",
      unrestorable: false,
      switches: [{}],
    },
  ])("$caseTitle", ({ version, selected, unrestorable, switches }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const owned = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(owned, Exit.void));
        const models = [{ provider: "test", id: "selected" }];
        const initial = { provider: "test", id: "selected" };
        const firstPeer = scriptedOmpRpc({ models, initial, version });
        const first = yield* harness(false, { makeProcess: firstPeer.makeProcess }).pipe(
          Effect.provideService(Scope.Scope, owned),
        );
        yield* Scope.close(owned, Exit.void);
        const secondPeer = scriptedOmpRpc({
          models,
          initial,
          version,
          savedModelUnrestorable: unrestorable,
        });
        const second = yield* harness(false, {
          threadId: first.openInput.threadId,
          makeProcess: secondPeer.makeProcess,
        });
        const resumed = yield* second.runtime.resumeThread({
          providerThread: first.input.providerThread,
          modelSelection: { instanceId: second.input.modelSelection.instanceId, model: selected },
        });
        assert.equal(
          resumed.nativeThreadRef?.nativeId,
          first.input.providerThread.nativeThreadRef?.nativeId,
        );
        assert.deepEqual(
          secondPeer.state.frames
            .filter((frame) => frame.type === "switch_session")
            .map((frame) => ({
              ...(frame.provider === undefined ? {} : { provider: frame.provider }),
              ...(frame.modelId === undefined ? {} : { modelId: frame.modelId }),
            })),
          switches,
        );
      }),
    ),
  );

  it.effect(
    "fails a resume whose bound switch errs after changing sessions, without switching again",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const owned = yield* Scope.make();
          yield* Effect.addFinalizer(() => Scope.close(owned, Exit.void));
          const models = [{ provider: "test", id: "selected" }];
          const initial = { provider: "test", id: "selected" };
          const firstPeer = scriptedOmpRpc({ models, initial, version: "18.8.4" });
          const first = yield* harness(false, { makeProcess: firstPeer.makeProcess }).pipe(
            Effect.provideService(Scope.Scope, owned),
          );
          yield* Scope.close(owned, Exit.void);
          const secondPeer = scriptedOmpRpc({
            models,
            initial,
            version: "18.8.4",
            switchErrorAfterChange: "Session switched but its model could not be set",
          });
          const second = yield* harness(false, {
            threadId: first.openInput.threadId,
            makeProcess: secondPeer.makeProcess,
          });
          const result = yield* second.runtime
            .resumeThread({
              providerThread: first.input.providerThread,
              modelSelection: {
                instanceId: second.input.modelSelection.instanceId,
                model: "test/selected",
              },
            })
            .pipe(Effect.result);
          assert.equal(result._tag, "Failure");
          assert.deepEqual(
            secondPeer.state.frames
              .filter((frame) => frame.type === "switch_session")
              .map((frame) => ({ provider: frame.provider, modelId: frame.modelId })),
            [{ provider: "test", modelId: "selected" }],
          );
        }),
      ),
  );

  it.effect.each(
    (["home", "profile", "workspace"] as const).map((changed) => ({
      caseTitle: `refuses cross-install native OMP resume when its ${changed} changes before switching history`,
      changed,
    })),
  )("$caseTitle", ({ changed }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const owned = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(owned, Exit.void));
        const firstPeer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
        });
        const first = yield* harness(false, {
          binaryPath: "/opt/company/production/omp",
          homePath: "/synthetic/home-a",
          profile: "production",
          makeProcess: firstPeer.makeProcess,
        }).pipe(Effect.provideService(Scope.Scope, owned));
        yield* Scope.close(owned, Exit.void);
        const otherWorkspace = first.path.join(first.config.stateDir, "other-workspace");
        yield* first.fs.makeDirectory(otherWorkspace, { recursive: true });
        const secondPeer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
        });
        const second = yield* harness(false, {
          threadId: first.openInput.threadId,
          binaryPath: "/opt/company/testing/omp",
          homePath: changed === "home" ? "/synthetic/home-b" : "/synthetic/home-a",
          profile: changed === "profile" ? "testing" : "production",
          cwd: changed === "workspace" ? otherWorkspace : first.input.runtimePolicy.cwd,
          makeProcess: secondPeer.makeProcess,
        });
        const result = yield* second.runtime
          .resumeThread({ providerThread: first.input.providerThread })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        assert.equal(
          secondPeer.state.frames.filter((frame) => frame.type === "switch_session").length,
          0,
        );
        assert.equal(secondPeer.state.prompts.length, 0);
      }),
    ),
  );

  it.effect("runs Scient Agent through its independent native target and runtime version", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, { target: scientAgentTarget });
        assert.equal(h.runtime.driver, scientAgentTarget.driverKind);
        assert.strictEqual(h.processTarget, scientAgentTarget);
        assert.equal(h.processStateRoot, h.ownedHome);
        assert.include(h.processSessionDir ?? "", "scient-agent-sessions");
        assert.notInclude(h.processSessionDir ?? "", "/omp-sessions/");
        // Product 0.1.0 speaks OMP 18.4.8; feature gates use the runtime release.
        assert.equal(h.eventFilterWrites(), 1);
        const cursor = h.input.providerThread.nativeMetadata?.resumeCursor;
        assert.deepInclude(cursor, { driverKind: "scient", ompVersion: "18.4.8" });
        yield* h.runtime.startTurn(h.input);
        yield* Deferred.await(h.promptDelivered);
        assert.equal(h.prompts(), 1);
      }),
    ),
  );

  it.effect("names Scient Agent when its native reasoning selection is coerced", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, { target: scientAgentTarget });
        yield* h.runtime.startTurn({
          ...h.input,
          modelSelection: {
            ...h.input.modelSelection,
            options: [{ id: "thinkingLevel", value: "off" }],
          },
        });
        const warning = yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.toolName === "Scient Agent reasoning selection",
        );
        if (warning.type !== "turn_item.updated" || warning.turnItem.type !== "dynamic_tool")
          return yield* Effect.die("Missing native reasoning warning");
        assert.equal(
          warning.turnItem.output,
          "Scient Agent applied its default reasoning instead of off.",
        );
        yield* Deferred.await(h.promptDelivered);
        assert.equal(h.prompts(), 1);
      }),
    ),
  );

  it.effect("resumes an exact Scient cursor but refuses OMP authority in the same instance", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, { target: scientAgentTarget });
        const providerThread = h.input.providerThread;
        const cursor = providerThread.nativeMetadata?.resumeCursor;
        if (typeof cursor !== "object" || cursor === null)
          return yield* Effect.die("Missing Scient continuation cursor");
        const resumed = yield* h.runtime.resumeThread({ providerThread });
        assert.equal(resumed.id, providerThread.id);
        assert.equal(h.switches(), 1);
        const rejected = yield* Effect.result(
          h.runtime.resumeThread({
            providerThread: {
              ...providerThread,
              nativeMetadata: { resumeCursor: { ...cursor, driverKind: "omp" } },
            },
          }),
        );
        assert.equal(rejected._tag, "Failure");
        assert.equal(h.switches(), 1);
      }),
    ),
  );

  it.effect("opens fresh native state without trusting an eager native id", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, { initialNativeThreadId: "/foreign/unvalidated.jsonl" });
        assert.equal(h.switches(), 0);
        assert.equal(h.freshSessions(), 1);
        assert.isDefined(h.input.providerThread.nativeMetadata?.resumeCursor);
        assert.isTrue(
          h.input.providerThread.nativeThreadRef?.nativeId?.endsWith("fresh-1.jsonl") === true,
        );
      }),
    ),
  );

  it.effect("refuses acknowledged new-session commands that retain the previous transcript", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const result = yield* Effect.result(harness(false, { ignoreFreshWrite: true }));
        assert.equal(result._tag, "Failure");
      }),
    ),
  );

  it.effect("resumes its exact durable cursor and preserves it on the existing provider row", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        const stored = h.input.providerThread.nativeMetadata?.resumeCursor;
        if (typeof stored !== "object" || stored === null)
          return yield* Effect.die("Missing durable cursor");
        const oldFile = h.input.providerThread.nativeThreadRef?.nativeId?.replace(
          /fresh-1\.jsonl$/,
          "session.jsonl",
        );
        if (!oldFile) return yield* Effect.die("Missing native transcript");
        const prior = {
          ...h.input.providerThread,
          nativeThreadRef: {
            ...h.input.providerThread.nativeThreadRef,
            driver: h.runtime.driver,
            nativeId: oldFile,
            strength: "strong" as const,
          },
          nativeMetadata: {
            resumeCursor: { ...stored, relativeSessionFile: "session.jsonl", sessionId: "session" },
          },
        };
        const resumed = yield* h.runtime.resumeThread({ providerThread: prior });
        assert.equal(h.switches(), 1);
        assert.equal(resumed.id, prior.id);
        assert.equal(resumed.nativeThreadRef?.nativeId, oldFile);
        assert.deepEqual(resumed.nativeMetadata?.resumeCursor, prior.nativeMetadata.resumeCursor);
      }),
    ),
  );

  it.effect("recreates fresh native state when a switch reports another transcript", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(false, { misreportResume: true });
        const stored = h.input.providerThread.nativeMetadata?.resumeCursor;
        if (typeof stored !== "object" || stored === null)
          return yield* Effect.die("Missing durable cursor");
        const oldFile = h.input.providerThread.nativeThreadRef?.nativeId?.replace(
          /fresh-1\.jsonl$/,
          "session.jsonl",
        );
        if (!oldFile) return yield* Effect.die("Missing native transcript");
        const prior = {
          ...h.input.providerThread,
          nativeThreadRef: {
            driver: h.runtime.driver,
            nativeId: oldFile,
            strength: "strong" as const,
          },
          nativeMetadata: {
            resumeCursor: { ...stored, relativeSessionFile: "session.jsonl", sessionId: "session" },
          },
        };
        assert.equal(
          (yield* Effect.result(h.runtime.resumeThread({ providerThread: prior })))._tag,
          "Failure",
        );
        assert.equal(h.switches(), 1);
        const fresh = yield* h.runtime.ensureThread({
          threadId: h.input.threadId,
          modelSelection: h.input.modelSelection,
          runtimePolicy: h.input.runtimePolicy,
          existingProviderThread: { ...prior, nativeThreadRef: null },
        });
        assert.equal(h.freshSessions(), 2);
        assert.equal(fresh.id, prior.id);
        assert.notEqual(fresh.nativeThreadRef?.nativeId, oldFile);
        assert.notEqual(
          fresh.nativeThreadRef?.nativeId,
          h.input.providerThread.nativeThreadRef?.nativeId,
        );
      }),
    ),
  );

  it.effect.each(
    (
      ["missing", "malformed", "workspace", "home-profile", "file", "session", "major"] as const
    ).map((failure) => ({
      caseTitle: `rejects a ${failure} native cursor before switch and binds portable fallback to fresh state`,
      failure,
    })),
  )("$caseTitle", ({ failure }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        const stored = h.input.providerThread.nativeMetadata?.resumeCursor;
        if (typeof stored !== "object" || stored === null)
          return yield* Effect.die("Missing durable cursor");
        const replacement =
          failure === "missing"
            ? undefined
            : failure === "malformed"
              ? {}
              : {
                  ...stored,
                  ...(failure === "workspace"
                    ? { workspaceFingerprint: "different-workspace" }
                    : {}),
                  ...(failure === "home-profile"
                    ? { homeProfileFingerprint: "different-profile" }
                    : {}),
                  ...(failure === "file" ? { relativeSessionFile: "../escaped.jsonl" } : {}),
                  ...(failure === "session" ? { sessionId: "different-session" } : {}),
                  ...(failure === "major" ? { ompVersion: "19.0.0" } : {}),
                };
        const prior = {
          ...h.input.providerThread,
          nativeMetadata: { resumeCursor: replacement },
        };
        const rejected = yield* Effect.result(h.runtime.resumeThread({ providerThread: prior }));
        assert.equal(rejected._tag, "Failure");
        assert.equal(h.switches(), failure === "session" ? 1 : 0);
        const fallback = yield* h.runtime.ensureThread({
          threadId: h.input.threadId,
          modelSelection: h.input.modelSelection,
          runtimePolicy: h.input.runtimePolicy,
          existingProviderThread: { ...prior, nativeThreadRef: null },
        });
        assert.equal(fallback.id, prior.id);
        assert.isDefined(fallback.nativeMetadata?.resumeCursor);
        assert.isDefined(fallback.nativeThreadRef);
        if (failure === "session")
          assert.notEqual(fallback.nativeThreadRef?.nativeId, prior.nativeThreadRef?.nativeId);
        yield* h.runtime.startTurn({
          ...h.input,
          providerThread: fallback,
          message: { ...h.input.message, text: "Portable history followed by current request" },
        });
        yield* Deferred.await(h.promptDelivered);
        assert.equal(h.prompts(), 1);
      }),
    ),
  );

  it.effect("projects native tool input and output under the delivering run and instance", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.runtime.startTurn(h.input);
        yield* Queue.offer(h.notifications, {
          _tag: "Event",
          event: {
            type: "tool_execution_start",
            toolCallId: "read-one",
            toolName: "read",
            args: { path: "result.txt" },
          },
        });
        yield* Queue.offer(h.notifications, {
          _tag: "Event",
          event: {
            type: "tool_execution_end",
            toolCallId: "read-one",
            toolName: "read",
            result: { text: "Measured result" },
          },
        });
        const completed = yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.status === "completed",
        );
        if (completed.type !== "turn_item.updated" || completed.turnItem.type !== "dynamic_tool")
          return yield* Effect.die("Missing tool completion");
        assert.equal(completed.turnItem.runId, h.input.runId);
        assert.equal(completed.turnItem.providerThreadId, h.input.providerThread.id);
        assert.equal(completed.turnItem.toolName, "read");
        assert.deepEqual(completed.turnItem.input, { path: "result.txt" });
        assert.equal(completed.turnItem.output, "Measured result");
      }),
    ),
  );

  it.effect("shows computer calls on the computer surface with their screenshots", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.runtime.startTurn(h.input);
        const screenshot = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };
        for (const event of [
          {
            type: "tool_execution_start",
            toolCallId: "look",
            toolName: "eval",
            args: {
              language: "js",
              title: "Look at the document",
              code: 'const win = await computer.window({ app: "TextEdit" }); await win.screenshot();',
            },
          },
          {
            type: "tool_execution_end",
            toolCallId: "look",
            toolName: "eval",
            result: { content: [{ type: "text", text: "screenshot 14214" }, screenshot] },
          },
          {
            type: "tool_execution_start",
            toolCallId: "read-tree",
            toolName: "eval",
            args: { language: "js", code: "console.log(await win.ax());" },
          },
          {
            type: "tool_execution_end",
            toolCallId: "read-tree",
            toolName: "eval",
            isError: true,
            result: {
              content: [{ type: "text", text: "ToolError: PermissionDenied" }],
              details: {
                statusEvents: [
                  {
                    op: "computer",
                    error:
                      "PermissionDenied: macOS Accessibility permission is not granted to Scient, which macOS holds responsible for omp",
                  },
                ],
              },
            },
          },
        ])
          yield* Queue.offer(h.notifications, { _tag: "Event", event });
        const seen = new Map<string, OrchestrationV2TurnItem>();
        yield* h.takeUntil((event) => {
          if (event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool")
            seen.set(event.turnItem.id, event.turnItem);
          return [...seen.values()].filter((item) => item.status !== "running").length === 2;
        });
        const items = [...seen.values()];
        const look = items.find((item) => item.title === "Look at the document");
        const tree = items.find((item) => item !== look);
        if (look?.type !== "dynamic_tool" || tree?.type !== "dynamic_tool")
          return yield* Effect.die("Missing computer items");
        assert.equal(look.toolSurface, "computer");
        assert.equal(look.toolSource?.name, "TextEdit");
        assert.deepEqual(look.output, {
          content: [{ type: "text", text: "screenshot 14214" }, screenshot],
        });
        assert.equal(tree.toolSurface, "computer");
        assert.equal(tree.title, "Computer use");
        assert.deepEqual(tree.toolPermissionsNeeded, ["accessibility"]);
      }),
    ),
  );

  it.effect("refuses foreign native OMP history and rejects unregistered host tools", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const owned = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(owned, Exit.void));
        const h = yield* imageHarness().pipe(Effect.provideService(Scope.Scope, owned));
        const before = h.peer.state.frames.length;
        const refused = yield* Effect.result(
          h.runtime.resumeThread({
            providerThread: {
              ...h.input.providerThread,
              providerInstanceId: ProviderInstanceId.make("foreign-owner"),
            },
          }),
        );
        assert.equal(refused._tag, "Failure");
        assert.equal(
          h.peer.state.frames
            .slice(before)
            .some((frame) => frame.type === "switch_session" || frame.type === "prompt"),
          false,
        );
        yield* h.runtime.startTurn(h.input);
        yield* h.peer.promptDelivered();
        yield* h.peer.emit([
          { type: "agent_start" },
          {
            type: "host_tool_call",
            id: "unregistered-host",
            toolCallId: "unregistered-call",
            toolName: "scient_forbidden",
            arguments: { query: "private" },
          },
        ]);
        yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "system_notice" &&
            event.turnItem.message.includes("host-tool call"),
        );
        const results = h.peer.state.frames.filter((frame) => frame.type === "host_tool_result");
        assert.lengthOf(results, 1);
        const actual: unknown = results[0];
        assert.deepEqual(actual, {
          type: "host_tool_result",
          id: "unregistered-host",
          isError: true,
          result: {
            content: [
              {
                type: "text",
                text: "Scient has not registered host tools for this Oh My Pi session.",
              },
            ],
          },
        });
        assert.equal(
          h.peer.state.frames.some((frame) => frame.type === "set_host_tools"),
          false,
        );
        yield* h.peer.finish();
        const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
        yield* h.peer.close();
        yield* h.takeUntil(
          (event) =>
            event.type === "provider_session.updated" && event.providerSession.status === "error",
        );
        yield* Scope.close(owned, Exit.void);
        assert.equal(h.peer.state.shutdowns, 1);
      }),
    ),
  );

  it.effect(
    "sanitizes native OMP browser URLs and refuses unsafe schemes without answering them",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* imageHarness(1_048_576);
          yield* h.runtime.startTurn(h.input);
          yield* h.peer.promptDelivered();
          yield* h.peer.emit([
            { type: "agent_start" },
            {
              type: "extension_ui_request",
              method: "open_url",
              url: "https://user:pass@example.com/authorize?client_id=c&state=oauth-state#frag",
              launchUrl: "http://127.0.0.1:43199/launch?token=one-time#private",
            },
          ]);
          const action = yield* h.takeUntil(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.title === "Oh My Pi requests a URL",
          );
          if (action.type !== "turn_item.updated" || action.turnItem.type !== "dynamic_tool")
            return yield* Effect.die("Missing native browser action");
          assert.deepEqual(action.turnItem.input, {
            kind: "open-url",
            url: "https://example.com/authorize",
            launchUrl: "http://127.0.0.1:43199/launch",
          });
          assert.equal(action.turnItem.output, "Oh My Pi requested a browser action.");
          for (const url of [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,unsafe",
            "relative-path",
            "https://[",
          ]) {
            yield* h.peer.emit([{ type: "extension_ui_request", method: "open_url", url }]);
            const warning = yield* h.takeUntil(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "dynamic_tool" &&
                event.turnItem.output === "Oh My Pi requested an invalid browser URL.",
            );
            if (warning.type !== "turn_item.updated" || warning.turnItem.type !== "dynamic_tool")
              return yield* Effect.die("Missing invalid URL warning");
            assert.deepEqual(warning.turnItem.input, {});
          }
          assert.equal(
            h.peer.state.frames.some((frame) => frame.type === "extension_ui_response"),
            false,
          );
          const encoded = encodeDiagnostic(h.recorded);
          for (const secret of [
            "user:pass",
            "oauth-state",
            "client_id",
            "one-time",
            "#private",
            "#frag",
          ])
            assert.equal(encoded.includes(secret), false);
          yield* h.peer.finish();
          assert.equal(
            (yield* h.takeUntil((event) => event.type === "turn.terminal")).type,
            "turn.terminal",
          );
        }),
      ),
  );

  it.effect(
    "projects native subagent lineage and readable results with the spawning run owner",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness();
          yield* h.runtime.startTurn(h.input);
          yield* Queue.offer(h.notifications, {
            _tag: "Event",
            event: {
              type: "subagent_lifecycle",
              payload: { id: "review-child", status: "started", description: "Inspect result" },
            },
          });
          const started = yield* h.takeUntil(
            (event) => event.type === "subagent.updated" && event.subagent.status === "running",
          );
          if (started.type !== "subagent.updated")
            return yield* Effect.die("Missing subagent start");
          yield* Queue.offer(h.notifications, {
            _tag: "Event",
            event: {
              type: "subagent_lifecycle",
              payload: {
                id: "review-child",
                status: "completed",
                message: "The measured result is consistent.",
              },
            },
          });
          const finished = yield* h.takeUntil(
            (event) => event.type === "subagent.updated" && event.subagent.status === "completed",
          );
          if (finished.type !== "subagent.updated")
            return yield* Effect.die("Missing subagent completion");
          assert.equal(finished.subagent.id, started.subagent.id);
          assert.equal(finished.subagent.runId, h.input.runId);
          assert.equal(finished.subagent.parentNodeId, h.input.rootNodeId);
          const child = h.recorded.find((event) => event.type === "app_thread.created");
          if (child?.type !== "app_thread.created")
            return yield* Effect.die("Missing observed child thread");
          assert.equal(child.appThread.lineage.parentThreadId, h.input.threadId);
          assert.equal(child.appThread.providerInstanceId, h.input.modelSelection.instanceId);
          assert.equal(finished.subagent.childThreadId, child.appThread.id);
          assert.isTrue(
            h.recorded.some(
              (event) =>
                event.type === "message.updated" &&
                event.message.threadId === child.appThread.id &&
                event.message.text === "The measured result is consistent.",
            ),
          );
        }),
      ),
  );

  it.effect("fills a native subagent's thread with its saved steps, once each", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [{ provider: "test", id: "selected", input: ["text"] }],
          initial: { provider: "test", id: "selected" },
        });
        peer.state.pendingAsyncWork = true;
        let sessionDir: string | undefined;
        const h = yield* harness(false, {
          target: scientAgentTarget,
          makeProcess: (options) => {
            sessionDir = options.sessionDir;
            return peer.makeProcess(options);
          },
        });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        if (!sessionDir) return yield* Effect.die("Missing session directory");
        const transcript = h.path.join(sessionDir, "parent", "Check.jsonl");
        NodeFS.mkdirSync(h.path.dirname(transcript), { recursive: true });
        const record = (id: string, message: unknown) =>
          `${JSON.stringify({ type: "message", id, parentId: null, message })}\n`;
        const call = { type: "toolCall", id: "call-1", name: "eval", arguments: { code: "2+2" } };
        NodeFS.writeFileSync(
          transcript,
          record("a1", { role: "user", content: [{ type: "text", text: "Assignment" }] }) +
            record("a2", { role: "assistant", content: [call] }),
        );
        yield* peer.emit([
          {
            type: "subagent_lifecycle",
            payload: {
              id: "check",
              status: "started",
              description: "Check",
              sessionFile: transcript,
            },
          },
        ]);
        const spawned = yield* h.takeUntil((event) => event.type === "subagent.updated");
        if (spawned.type !== "subagent.updated") return yield* Effect.die("Missing child");
        const childThreadId = spawned.subagent.childThreadId;
        const running = yield* h.takeUntil(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool",
        );
        if (running.type !== "turn_item.updated" || running.turnItem.type !== "dynamic_tool")
          return yield* Effect.die("Missing running step");
        assert.equal(running.turnItem.threadId, childThreadId);
        assert.equal(running.turnItem.status, "running");
        assert.deepEqual(running.turnItem.input, { code: "2+2" });
        // The answer is in both the saved conversation and the ending frame.
        NodeFS.appendFileSync(
          transcript,
          record("a3", {
            role: "toolResult",
            toolCallId: "call-1",
            toolName: "eval",
            content: [{ type: "text", text: "4" }],
          }) +
            record("a4", {
              role: "assistant",
              content: [{ type: "text", text: "Two plus two is 4." }],
            }),
        );
        // Work settles before the last read of the saved steps.
        yield* peer.emit([
          {
            type: "subagent_lifecycle",
            payload: { id: "check", status: "completed", output: "Two plus two is 4." },
          },
          { type: "session_settled" },
        ]);
        yield* TestClock.adjust("3 seconds");
        const settled = yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.status === "completed",
        );
        if (settled.type !== "turn_item.updated" || settled.turnItem.type !== "dynamic_tool")
          return yield* Effect.die("Missing finished step");
        assert.equal(settled.turnItem.id, running.turnItem.id);
        assert.equal(settled.turnItem.output, "4");
        yield* TestClock.adjust("3 seconds");
        yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.threadId === childThreadId &&
            event.turnItem.type === "assistant_message",
        );
        const childItems = h.recorded.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.threadId === childThreadId
            ? [event.turnItem]
            : [],
        );
        assert.deepEqual(
          // In display order: the answer follows the steps it came from.
          [...new Set(childItems.map((item) => item.id))]
            .map((id) => childItems.findLast((candidate) => candidate.id === id)!)
            .toSorted((left, right) => left.ordinal - right.ordinal)
            .map((item) => [
              item.type,
              item.type === "assistant_message" ? item.text : item.status,
            ]),
          [
            ["dynamic_tool", "completed"],
            ["assistant_message", "Two plus two is 4."],
          ],
        );
      }),
    ),
  );

  it.effect(
    "projects Scient assignment, observations and late result without relabeling the child",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const peer = scriptedOmpRpc({
            models: [{ provider: "test", id: "selected", input: ["text"] }],
            initial: { provider: "test", id: "selected" },
          });
          peer.state.pendingAsyncWork = true;
          const h = yield* harness(false, {
            target: scientAgentTarget,
            makeProcess: peer.makeProcess,
          });
          const prompt =
            "# Goal\nReview files in full.\n\n# Acceptance\nReport only measured results.";
          yield* h.runtime.startTurn(h.input);
          yield* peer.promptDelivered();
          yield* peer.emit([{ type: "agent_start" }]);
          yield* peer.emit([
            {
              type: "subagent_lifecycle",
              payload: { id: "scient-child", status: "started", description: "**Review files**" },
            },
          ]);
          const spawned = yield* h.takeUntil((event) => event.type === "subagent.updated");
          if (spawned.type !== "subagent.updated") return yield* Effect.die("Missing child");
          assert.equal(spawned.subagent.prompt, "");
          yield* peer.emit([
            {
              type: "subagent_progress",
              payload: {
                agent: "reviewer",
                task: "Review",
                assignment: prompt,
                progress: {
                  id: "scient-child",
                  status: "running",
                  lastIntent: "Inspecting behavior",
                  currentTool: "read",
                  toolCount: 2,
                  durationMs: 1400,
                  tokens: 125,
                  contextTokens: 20000,
                  resolvedModelIdentity: "vendor/actual",
                },
              },
            },
          ]);
          const observed = yield* h.takeUntil(
            (event) => event.type === "subagent.updated" && event.subagent.prompt === prompt,
          );
          if (observed.type !== "subagent.updated") return yield* Effect.die("Missing observation");
          assert.equal(observed.subagent.title, "Review files");
          assert.equal(observed.subagent.model, "vendor/actual");
          assert.deepEqual(observed.subagent.presentation?.usage, {
            totalTokens: 125,
            toolUses: 2,
            durationMs: 1400,
          });
          assert.equal(observed.subagent.presentation?.role, "reviewer");
          assert.equal(observed.subagent.presentation?.lastToolName, "read");
          assert.isTrue(
            h.recorded.some(
              (event) =>
                event.type === "message.updated" &&
                event.message.threadId === spawned.subagent.childThreadId &&
                event.message.role === "user" &&
                event.message.text === prompt,
            ),
          );
          yield* peer.finish();
          yield* h.takeUntil((event) => event.type === "turn.terminal");
          yield* peer.emit([
            {
              type: "subagent_progress",
              payload: { progress: { id: "scient-child", status: "completed" } },
            },
            {
              type: "subagent_lifecycle",
              payload: { id: "scient-child", status: "completed", output: "Observed two issues." },
            },
          ]);
          const completed = yield* h.takeUntil(
            (event) =>
              event.type === "subagent.updated" &&
              event.subagent.status === "completed" &&
              event.subagent.result === "Observed two issues.",
          );
          if (completed.type !== "subagent.updated") return yield* Effect.die("Missing completion");
          assert.equal(completed.subagent.title, "Review files");
          assert.equal(completed.subagent.prompt, prompt);
          assert.equal(completed.subagent.progress, "Inspecting behavior");
          assert.equal(completed.subagent.result, "Observed two issues.");
          assert.equal(completed.subagent.runId, spawned.subagent.runId);
          assert.equal(completed.subagent.childThreadId, spawned.subagent.childThreadId);
          yield* h.takeUntil(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "subagent" &&
              event.turnItem.status === "completed",
          );
          const item = h.recorded.findLast(
            (event) => event.type === "turn_item.updated" && event.turnItem.type === "subagent",
          );
          if (item?.type !== "turn_item.updated" || item.turnItem.type !== "subagent")
            return yield* Effect.die("Missing terminal item");
          assert.equal(item.turnItem.prompt, prompt);
          assert.equal(item.turnItem.progress, "Inspecting behavior");
          assert.equal(item.turnItem.result, "Observed two issues.");
          assert.isTrue(
            h.recorded.some(
              (event) =>
                event.type === "message.updated" &&
                event.message.threadId === spawned.subagent.childThreadId &&
                event.message.role === "assistant" &&
                event.message.text === "Observed two issues.",
            ),
          );
        }),
      ),
  );

  it.effect(
    "redacts Scient assignment, activity, label and observed terminal error before projection",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const secret = "synthetic-subagent-credential-abcdefghijk";
          const peer = scriptedOmpRpc({
            models: [{ provider: "test", id: "selected", input: ["text"] }],
            initial: { provider: "test", id: "selected" },
            environment: { SYNTHETIC_API_KEY: secret },
          });
          const h = yield* harness(false, {
            target: scientAgentTarget,
            makeProcess: peer.makeProcess,
          });
          yield* h.runtime.startTurn(h.input);
          yield* peer.promptDelivered();
          yield* peer.emit([
            {
              type: "subagent_progress",
              payload: {
                agent: `reviewer ${secret}`,
                assignment: `# Goal\nReview ${secret}`,
                progress: {
                  id: "redacted-child",
                  status: "running",
                  description: `Review ${secret}`,
                  currentToolIntent: `Reading ${secret}`,
                  currentTool: `read ${secret}`,
                },
              },
            },
            {
              type: "subagent_progress",
              payload: { progress: { id: "redacted-child", status: "failed" } },
            },
            {
              type: "subagent_lifecycle",
              payload: { id: "redacted-child", status: "failed", error: `Failure ${secret}` },
            },
          ]);
          yield* h.takeUntil(
            (event) =>
              event.type === "subagent.updated" &&
              event.subagent.status === "failed" &&
              event.subagent.result === "Failure [REDACTED]",
          );
          const projected = encodeDiagnostic(h.recorded);
          assert.notInclude(projected, secret);
          assert.include(projected, "[REDACTED]");
          const failed = h.recorded.findLast((event) => event.type === "subagent.updated");
          if (failed?.type !== "subagent.updated") return yield* Effect.die("Missing failure");
          assert.equal(failed.subagent.result, "Failure [REDACTED]");
          assert.equal(failed.subagent.progress, "Reading [REDACTED]");
          assert.equal(failed.subagent.prompt, "# Goal\nReview [REDACTED]");
        }),
      ),
  );

  it.effect("refuses an acknowledged model write that did not change native state", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness(true);
        assert.equal((yield* Effect.result(h.runtime.startTurn(h.input)))._tag, "Failure");
        assert.equal(h.prompts(), 0);
      }),
    ),
  );
  it.effect("projects the confirmed native model before delivering a prompt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.runtime.startTurn(h.input);
        assert.equal(h.runtime.providerSession.model, "test/selected");
      }),
    ),
  );
  it.effect("rejects unsupported supervision on an already opened full-access session", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness();
        assert.equal(
          (yield* Effect.result(
            h.runtime.startTurn({
              ...h.input,
              runtimePolicy: { ...h.input.runtimePolicy, runtimeMode: "approval-required" },
            }),
          ))._tag,
          "Failure",
        );
        assert.equal(h.prompts(), 0);
      }),
    ),
  );
});

// SCIENT-FORK: RPC observations must reach the existing desktop artifacts.
it.layer(TestLayer)("OMP shared desktop presentation", (it) => {
  it.effect.each([false, true])(
    "projects usage and billed idle refreshes for target scientific=%s",
    (scientific) =>
      Effect.scoped(
        Effect.gen(function* () {
          let cost = 1.25;
          const peer = scriptedOmpRpc({
            models: [{ provider: "test", id: "selected", contextWindow: 200_000 }],
            initial: { provider: "test", id: "selected" },
            responseData: (frame) =>
              frame.type === "get_session_stats"
                ? {
                    sessionId: "session",
                    userMessages: 1,
                    assistantMessages: 1,
                    toolCalls: 0,
                    toolResults: 0,
                    totalMessages: 2,
                    tokens: { input: 10, output: 5, cacheRead: 20, cacheWrite: 30, total: 65 },
                    premiumRequests: 0,
                    cost,
                    contextUsage: { tokens: 80, contextWindow: 200_000, percent: 0.04 },
                  }
                : undefined,
          });
          const h = yield* harness(false, {
            target: scientific ? scientAgentTarget : ompTarget,
            makeProcess: peer.makeProcess,
          });
          yield* h.runtime.startTurn(h.input);
          yield* peer.promptDelivered();
          yield* peer.emit([
            { type: "agent_start" },
            {
              type: "message_end",
              messageId: "usage",
              message: {
                role: "assistant",
                content: "done",
                provider: "test",
                model: "selected",
                usage: { input: 10, output: 5, cacheRead: 20, cacheWrite: 30, totalTokens: 65 },
              },
            },
          ]);
          const usage = yield* h.takeUntil(
            (event) =>
              event.type === "provider_turn.updated" &&
              event.providerTurn.tokenUsage?.usedTokens === 65,
          );
          assert.isTrue(usage.type === "provider_turn.updated");
          if (usage.type === "provider_turn.updated")
            assert.include(usage.providerTurn.tokenUsage, {
              maxTokens: 200_000,
              inputTokens: 60,
              cachedInputTokens: 20,
              outputTokens: 5,
            });
          yield* peer.finish();
          yield* h.takeUntil((event) => event.type === "turn.terminal");
          const thread = h.recorded.findLast((event) => event.type === "provider_thread.updated");
          assert.isTrue(thread?.type === "provider_thread.updated");
          if (thread?.type === "provider_thread.updated")
            assert.deepEqual(thread.providerThread.contextUsage?.cost, {
              amount: 1.25,
              currency: "USD",
            });
          cost = 1.5;
          yield* peer.emit([
            { type: "cache_warming_end", usage: { input: 1000, cost: { total: 0.25 } } },
          ]);
          const warmed = yield* h.takeUntil(
            (event) =>
              event.type === "provider_thread.updated" &&
              event.providerThread.contextUsage?.cost?.amount === 1.5,
          );
          assert.isTrue(warmed.type === "provider_thread.updated");
          assert.isFalse(peer.state.frames.some((frame) => frame.type === "set_cache_warming"));
          assert.equal(h.recorded.filter((event) => event.type === "turn.terminal").length, 1);
        }),
      ),
  );

  // SCIENT-FORK:START — warming that stops on a five-minute cache times its idle compaction.
  it.effect("records the entry warming stopped on as a session-scoped thread update", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-11-16T12:21:00Z"));
        const peer = scriptedOmpRpc({
          models: [{ provider: "test", id: "selected", contextWindow: 200_000 }],
          initial: { provider: "test", id: "selected" },
        });
        const h = yield* harness(false, {
          target: scientAgentTarget,
          makeProcess: peer.makeProcess,
        });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        yield* peer.emit([{ type: "agent_start" }]);
        yield* peer.finish();
        yield* h.takeUntil((event) => event.type === "turn.terminal");
        const arrivedAt = DateTime.toEpochMillis(yield* DateTime.now);
        const stoppedAt = arrivedAt - 2 * 60_000;
        const stopped = (promptCache?: object) => ({
          type: "cache_warming_stopped",
          reason: "30-minute idle safety limit reached",
          stoppedAt,
          ...(promptCache === undefined ? {} : { promptCache }),
        });
        const recorded = (event: ProviderAdapterV2Event) =>
          event.type === "provider_thread.updated" &&
          event.providerThread.promptCacheWarmingStopped !== undefined;
        yield* peer.emit([
          stopped({ tier: "short", touchedAt: stoppedAt - 60_000, ttlMs: 300_000 }),
        ]);
        const marked = yield* h.takeUntil(recorded);
        assert.isTrue(marked.type === "provider_thread.updated");
        if (marked.type !== "provider_thread.updated") return;
        assert.isTrue(marked.sessionScoped);
        // Delivery was delayed; persistence must retain the agent's earlier stop time.
        assert.deepEqual(marked.providerThread.promptCacheWarmingStopped, {
          stoppedAt: DateTime.formatIso(DateTime.makeUnsafe(stoppedAt)),
          expiresAt: DateTime.formatIso(DateTime.makeUnsafe(stoppedAt + 240_000)),
        });
        // A stop that left no readable entry clears it.
        yield* peer.emit([stopped()]);
        const cleared = yield* h.takeUntil(recorded);
        assert.isTrue(
          cleared.type === "provider_thread.updated" &&
            cleared.providerThread.promptCacheWarmingStopped === null,
        );
      }),
    ),
  );
  // SCIENT-FORK:END

  it.effect(
    "compacts through a real turn and retains the summary, counts, and post-compaction meter",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const result = {
            summary: "Retained context",
            tokensBefore: 500,
            estimatedTokensAfter: 50,
          };
          const peer = scriptedOmpRpc({
            models: [],
            initial: { provider: "test", id: "selected" },
            responseData: (frame) =>
              frame.type === "compact"
                ? result
                : frame.type === "get_session_stats"
                  ? {
                      sessionId: "session",
                      userMessages: 0,
                      assistantMessages: 0,
                      toolCalls: 0,
                      toolResults: 0,
                      totalMessages: 0,
                      tokens: { input: 50, output: 0, cacheRead: 0, cacheWrite: 0, total: 50 },
                      premiumRequests: 0,
                      cost: 0.2,
                      contextUsage: { tokens: 50, contextWindow: 1000, percent: 5 },
                    }
                  : undefined,
          });
          const h = yield* harness(false, { makeProcess: peer.makeProcess });
          assert.isDefined(h.runtime.compactThread);
          if (!h.runtime.compactThread) return;
          yield* h.runtime.compactThread(h.input);
          const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
          assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
          const items = h.recorded.flatMap((event) =>
            event.type === "turn_item.updated" ? [event.turnItem] : [],
          );
          const compact = items.find((item) => item.type === "compaction");
          assert.isTrue(compact?.type === "compaction");
          if (compact?.type === "compaction")
            assert.include(compact, {
              summary: "Retained context",
              beforeTokenCount: 500,
              afterTokenCount: 50,
            });
          assert.isFalse(items.some((item) => item.type === "dynamic_tool"));
          assert.isTrue(
            h.recorded.some(
              (event) =>
                event.type === "provider_turn.updated" &&
                event.providerTurn.tokenUsage?.usedTokens === 50,
            ),
          );
          assert.equal(peer.state.frames.filter((frame) => frame.type === "compact").length, 1);
        }),
      ),
  );

  it.effect("keeps older agents usable when compact and session stats are unsupported", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [],
          initial: { provider: "test", id: "selected" },
          commandError: (frame) =>
            frame.type === "compact" || frame.type === "get_session_stats"
              ? `Unknown command: ${frame.type}`
              : undefined,
        });
        const h = yield* harness(false, { makeProcess: peer.makeProcess });
        if (!h.runtime.compactThread) return yield* Effect.die("Missing compaction");
        assert.equal((yield* h.runtime.compactThread(h.input).pipe(Effect.result))._tag, "Failure");
        yield* h.takeUntil((event) => event.type === "turn.terminal");
        yield* h.runtime.startTurn({
          ...h.input,
          attemptId: RunAttemptId.make("after-unsupported-compact"),
        });
        yield* peer.finish();
        const terminal = yield* h.takeUntil((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
      }),
    ),
  );

  it.effect("uses notice/error items and updates a recovered retry after its turn settles", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({ models: [], initial: { provider: "test", id: "selected" } });
        const h = yield* harness(false, { makeProcess: peer.makeProcess });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        yield* peer.emit([
          { type: "agent_start" },
          {
            type: "auto_retry_start",
            attempt: 1,
            maxAttempts: 3,
            delayMs: 100,
            errorMessage: "Temporary failure",
          },
          {
            type: "notice",
            level: "error",
            source: "session-persistence",
            message: "Conversation is not being saved",
          },
          {
            type: "notice",
            level: "info",
            source: "compaction",
            message: "Compaction dead-end recovery: dropped 2 attached images",
          },
          {
            type: "extension_ui_request",
            method: "notify",
            message: "Extension status",
            notifyType: "info",
          },
          {
            type: "retry_fallback_applied",
            from: "vendor/first",
            to: "vendor/fallback",
            reason: "Unavailable",
          },
        ]);
        yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "system_notice" &&
            event.turnItem.message.includes("vendor/fallback"),
        );
        yield* peer.finish();
        yield* h.takeUntil((event) => event.type === "turn.terminal");
        yield* peer.emit([{ type: "auto_retry_end", success: true, attempt: 2 }]);
        const recovered = yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "error" &&
            event.turnItem.retry?.attempt === 2 &&
            event.turnItem.status === "completed",
        );
        assert.isTrue(recovered.type === "turn_item.updated");
        const items = h.recorded.flatMap((event) =>
          event.type === "turn_item.updated" ? [event.turnItem] : [],
        );
        assert.isTrue(
          items.some(
            (item) =>
              item.type === "error" &&
              item.failure.message.includes("session-persistence") &&
              item.status === "failed",
          ),
        );
        const notices = items.flatMap((item) =>
          item.type === "system_notice" ? [{ message: item.message, level: item.level }] : [],
        );
        // Info is shown plain, never dropped and never orange; the fallback stays a warning.
        assert.deepInclude(notices, { message: "Extension status", level: "info" });
        assert.deepInclude(notices, {
          message: "compaction: Compaction dead-end recovery: dropped 2 attached images",
          level: "info",
        });
        assert.isTrue(
          notices.some(
            (notice) => notice.message.includes("vendor/fallback") && notice.level === "warning",
          ),
        );
        assert.isFalse(items.some((item) => item.type === "dynamic_tool"));
      }),
    ),
  );

  it.effect("says how to sign a signed-out account in again, and has its list read again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const refreshed = yield* Deferred.make<void>();
        const peer = scriptedOmpRpc({ models: [], initial: { provider: "test", id: "selected" } });
        const h = yield* harness(false, {
          makeProcess: peer.makeProcess,
          onAccountSignedOut: Deferred.succeed(refreshed, undefined).pipe(Effect.asVoid),
        });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        yield* peer.emit([
          { type: "agent_start" },
          {
            type: "notice",
            level: "warning",
            source: "auth",
            message:
              "ChatGPT account a@example.invalid was signed out automatically. Run /login to sign in again.",
          },
        ]);
        const notice = yield* h.takeUntil(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
        );
        assert.isTrue(
          notice.type === "turn_item.updated" &&
            notice.turnItem.type === "system_notice" &&
            notice.turnItem.message ===
              "ChatGPT account a@example.invalid was signed out automatically. Sign in again with Reconnect in the composer, or in Settings › Providers.",
        );
        yield* Deferred.await(refreshed);
        yield* peer.finish();
        yield* h.takeUntil((event) => event.type === "turn.terminal");
      }),
    ),
  );

  it.effect("publishes idle notices and process loss on the last turn without continuations", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({ models: [], initial: { provider: "test", id: "selected" } });
        const h = yield* harness(false, { makeProcess: peer.makeProcess });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        yield* peer.finish();
        yield* h.takeUntil((event) => event.type === "turn.terminal");
        yield* peer.emit([
          { type: "notice", level: "info", source: "extension", message: "Idle notice" },
          {
            type: "extension_ui_request",
            method: "notify",
            message: "Idle notification",
            notifyType: "info",
          },
        ]);
        yield* h.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "system_notice" &&
            event.turnItem.message === "Idle notification",
        );
        yield* peer.close();
        yield* h.takeUntil(
          (event) =>
            event.type === "provider_thread.updated" && event.providerThread.status === "error",
        );
        const items = h.recorded.flatMap((event) =>
          event.type === "turn_item.updated" ? [event.turnItem] : [],
        );
        assert.isTrue(
          items.some(
            (item) => item.type === "system_notice" && item.message.includes("Idle notice"),
          ),
        );
        const loss = items.findLast(
          (item) => item.type === "error" && item.failure.message.includes("process lost"),
        );
        assert.isDefined(loss);
        assert.equal(loss?.runId, h.input.runId);
        assert.equal(loss?.status, "failed");
        assert.equal(h.continuations(), 0);
        assert.equal(h.recorded.filter((event) => event.type === "turn.terminal").length, 1);
        const ordinals = items.map((item) => item.ordinal);
        assert.equal(new Set(ordinals).size, ordinals.length);
      }),
    ),
  );

  it.effect("shows a process exit code and redacted stderr before the unknown terminal", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({ models: [], initial: { provider: "test", id: "selected" } });
        const h = yield* harness(false, {
          makeProcess: (options) =>
            peer.makeProcess(options).pipe(
              Effect.map((client) => ({
                ...client,
                redaction: makeOmpRedaction({ API_KEY: "private-token-123" }, []),
                shutdown: client.shutdown.pipe(
                  Effect.map((exit) => ({
                    ...exit,
                    code: 1,
                    stderrTail: "save failed\nprivate-token-123",
                  })),
                ),
              })),
            ),
        });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        yield* peer.emit([{ type: "agent_start" }]);
        yield* peer.close();
        yield* h.takeUntil((event) => event.type === "turn.terminal");
        const loss = h.recorded.find(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "error" &&
            event.turnItem.failure.message.includes("Exit code: 1"),
        );
        assert.isTrue(loss?.type === "turn_item.updated");
        if (loss?.type === "turn_item.updated" && loss.turnItem.type === "error") {
          assert.include(loss.turnItem.failure.message, "save failed");
          assert.notInclude(loss.turnItem.failure.message, "private-token-123");
        }
      }),
    ),
  );

  it.effect(
    "preserves select restrictions, editor prefill, confirm title and timeout without session approval",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const peer = scriptedOmpRpc({
            models: [],
            initial: { provider: "test", id: "selected" },
          });
          const h = yield* harness(false, { makeProcess: peer.makeProcess });
          yield* h.runtime.startTurn(h.input);
          yield* peer.promptDelivered();
          yield* peer.emit([
            { type: "agent_start" },
            {
              type: "extension_ui_request",
              method: "select",
              id: "select",
              title: "Pick",
              options: ["One"],
              timeout: 30000,
            },
            {
              type: "extension_ui_request",
              method: "editor",
              id: "editor",
              title: "Edit",
              prefill: "  original\ntext\n",
            },
            {
              type: "extension_ui_request",
              method: "confirm",
              id: "confirm",
              title: "Delete draft?",
              message: "Continue?",
              timeout: 10000,
            },
          ]);
          yield* h.takeUntil(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
          );
          const items = h.recorded.flatMap((event) =>
            event.type === "turn_item.updated" ? [event.turnItem] : [],
          );
          const select = items.find(
            (item) => item.type === "user_input_request" && item.questions[0]?.id === "select",
          );
          const editor = items.find(
            (item) => item.type === "user_input_request" && item.questions[0]?.id === "editor",
          );
          const confirm = items.find((item) => item.type === "approval_request");
          if (
            select?.type !== "user_input_request" ||
            editor?.type !== "user_input_request" ||
            confirm?.type !== "approval_request"
          )
            return yield* Effect.die("Missing questions");
          assert.equal(select.questions[0]?.allowCustomAnswer, false);
          assert.include(select.questions[0]?.question ?? "", "30 seconds");
          assert.equal(editor.questions[0]?.initialAnswer, "  original\ntext\n");
          assert.equal(editor.questions[0]?.allowCustomAnswer, true);
          assert.include(confirm.prompt ?? "", "Delete draft?");
          assert.include(confirm.prompt ?? "", "10 seconds");
          assert.deepEqual(
            confirm.options?.map((option) => option.decision),
            ["decline", "accept"],
          );
          yield* peer.emit([
            { type: "extension_ui_request", method: "cancel", targetId: "select" },
          ]);
          yield* h.takeUntil(
            (event) =>
              event.type === "runtime_request.updated" &&
              event.runtimeRequest.id === select.requestId &&
              event.runtimeRequest.status === "resolved",
          );
        }),
      ),
  );

  it.effect(
    "publishes shared todos from tool results and from authoritative state on settlement",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let phases = [
            { name: "Build", tasks: [{ content: "Implement", status: "in_progress" }] },
          ];
          const peer = scriptedOmpRpc({
            models: [],
            initial: { provider: "test", id: "selected" },
            todoPhases: () => phases,
          });
          const h = yield* harness(false, {
            target: scientAgentTarget,
            makeProcess: peer.makeProcess,
          });
          assert.equal(h.runtime.providerSession.capabilities.planning.emitsTodoList, true);
          yield* h.runtime.startTurn(h.input);
          yield* peer.promptDelivered();
          yield* peer.emit([
            { type: "agent_start" },
            {
              type: "tool_execution_end",
              toolCallId: "todos",
              toolName: "todo",
              isError: false,
              result: { content: [], details: { phases } },
            },
          ]);
          const todo = yield* h.takeUntil(
            (event) => event.type === "turn_item.updated" && event.turnItem.type === "todo_list",
          );
          if (todo.type !== "turn_item.updated" || todo.turnItem.type !== "todo_list")
            return yield* Effect.die("Missing todo list");
          assert.include(todo.turnItem.steps[0], { text: "Build: Implement", status: "running" });
          const planId = todo.turnItem.planId;
          assert.isTrue(
            h.recorded.some((event) => event.type === "plan.updated" && event.plan.id === planId),
          );
          phases = [{ name: "Build", tasks: [{ content: "Implement", status: "completed" }] }];
          yield* peer.finish();
          yield* h.takeUntil((event) => event.type === "turn.terminal");
          const plan = h.recorded.findLast((event) => event.type === "plan.updated");
          if (plan?.type !== "plan.updated") return yield* Effect.die("Missing settled todo plan");
          assert.equal(plan.plan.status, "completed");
          if (plan.plan.kind !== "todo_list") return yield* Effect.die("Expected todo plan");
          assert.equal(plan.plan.steps[0]?.status, "completed");
          assert.isFalse(peer.state.frames.some((frame) => frame.type === "set_todos"));
        }),
      ),
  );
});

it.layer(TestLayer)("OmpAdapterV2 turn usage", (it) => {
  it.effect.each(
    [ompTarget, scientAgentTarget].map((target) => ({
      caseTitle: `${target.name} adds up each model request into the provider turn's usage`,
      target,
    })),
  )("$caseTitle", ({ target }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const peer = scriptedOmpRpc({
          models: [{ provider: "test", id: "selected", input: ["text"] }],
          initial: { provider: "test", id: "selected" },
        });
        const h = yield* harness(false, { target, makeProcess: peer.makeProcess });
        yield* h.runtime.startTurn(h.input);
        yield* peer.promptDelivered();
        const request = (messageId: string, fields: Record<string, unknown>) => ({
          type: "message_end",
          messageId,
          message: { role: "assistant", model: "claude-opus-5-5", content: [], ...fields },
        });
        const toolCall = request("tool-call", {
          stopReason: "toolUse",
          duration: 1_200,
          ttft: 300,
          usage: {
            input: 100,
            output: 40,
            cacheRead: 900,
            cacheWrite: 50,
            reasoningTokens: 10,
            cost: { total: 0.01 },
          },
        });
        yield* peer.emit([
          { type: "agent_start" },
          toolCall,
          // A repeated end is the same request.
          toolCall,
          { type: "message_end", messageId: "user", message: { role: "user", content: [] } },
          request("failed", {
            stopReason: "error",
            duration: 100,
            ttft: 90,
            usage: { input: 5, output: 0, cost: { total: 0 } },
          }),
          request("answer", {
            stopReason: "stop",
            duration: 800,
            ttft: 200,
            usage: {
              input: 20,
              output: 60,
              cacheRead: 1_000,
              reasoningTokens: 5,
              cost: { total: 0.02 },
            },
          }),
        ]);
        yield* peer.finish();
        yield* h.takeUntil((e) => e.type === "turn.terminal");
        const terminalTurn = h.recorded.findLast(
          (e) => e.type === "provider_turn.updated" && e.providerTurn.status === "completed",
        );
        assert.deepStrictEqual(
          terminalTurn?.type === "provider_turn.updated"
            ? terminalTurn.providerTurn.turnTokenUsage
            : undefined,
          {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 1_050 + 5 + 1_020,
            outputTokens: 100,
            cachedInputTokens: 1_900,
            cacheCreationTokens: 50,
            models: ["claude-opus-5-5"],
            requests: 3,
            failedRequests: 1,
            estimatedCostUsd: 0.03,
            modelDurationMs: 2_100,
            firstTokenMs: 300,
          },
        );
      }),
    ),
  );
});
