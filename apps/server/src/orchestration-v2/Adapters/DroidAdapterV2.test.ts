// @effect-diagnostics nodeBuiltinImport:off
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFS from "node:fs";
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
} from "@t3tools/contracts";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { scriptedDroid } from "../../provider/testUtils/scriptedDroid.ts";
import { ChildProcessSpawner } from "effect/process";
import * as ServerConfig from "../../config.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import type { McpCapability } from "../../mcp/McpInvocationContext.ts";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import {
  makeDroidAcpRuntime,
  type DroidAcpRuntimeFactory,
} from "../../provider/acp/DroidAcpSupport.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { makeDroidAdapterV2 } from "./DroidAdapterV2.ts";
import type { DroidControlClientFactory } from "../../provider/droid/DroidControl.ts";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeDroidSettings = Schema.decodeEffect(DroidSettings);
const decodeElicitationCapabilities = Schema.decodeUnknownSync(
  Schema.Struct({
    elicitation: Schema.Struct({ form: Schema.Record(Schema.String, Schema.Unknown) }),
  }),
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
const harness = Effect.fnUntraced(function* (
  locked = false,
  truncated = false,
  approveSpec = false,
  capabilities?: ReadonlySet<McpCapability>,
  scenario?: {
    readonly body: string;
    readonly liveClock?: boolean;
    readonly environment?: Record<string, string>;
    readonly model?: string;
    readonly makeRuntime?: DroidAcpRuntimeFactory;
    readonly sensitiveValues?: ReadonlyArray<string>;
    readonly onPeer?: (peer: Effect.Success<ReturnType<typeof scriptedDroid>>) => void;
    readonly makeControlClient?: DroidControlClientFactory;
  },
) {
  const random = yield* SecureRandom.SecureRandom;
  const config = yield* ServerConfig.ServerConfig;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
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
  const nativeTerminated = yield* Deferred.make<void>();
  const rejectedAuthentication: string[] = [];
  const adapter = yield* makeDroidAdapterV2({
    instanceId,
    settings: yield* decodeDroidSettings({
      enabled: true,
      binaryPath: scripted?.binaryPath ?? binary,
    }),
    environment: {
      PATH: (yield* HostProcess.Environment).PATH,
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
        onTermination: (error) =>
          (input.onTermination?.(error) ?? Effect.void).pipe(
            Effect.andThen(Deferred.succeed(nativeTerminated, undefined)),
          ),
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
    continuationRequests: { offer: () => Effect.void },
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
  ) =>
    runtime.startTurn({
      appThread,
      threadId,
      providerThread,
      modelSelection: { instanceId, model },
      runtimePolicy: { ...runtimePolicy, runtimeMode: mode, interactionMode },
      runId: RunId.make(`droid-run-${ordinal}`),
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
    nativeTerminated: Deferred.await(nativeTerminated),
    waitForMessage: (text: string) =>
      Effect.gen(function* () {
        while (true) {
          const event = yield* Queue.take(queue);
          if (event.type === "message.updated" && event.message.text.includes(text)) return;
          if (event.type === "turn.terminal")
            return yield* Effect.die("Turn ended before readiness");
        }
      }),
    rejectedAuthentication,
    arguments: () => NodeFS.readFileSync(argvLogPath, "utf8").trimEnd().split("\t"),
    send,
    terminal,
    requests,
    recorded,
    recordedEvents,
    approval,
    runtime,
    readLog: scripted?.readLog,
    ownedPids: () => NodeFS.readFileSync(pidsPath, "utf8").trim().split("\n").map(Number),
    providerThread,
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
`;

it.layer(testLayer)("Droid native turns", (it) => {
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
});
const nativeTurn = (h: Effect.Success<ReturnType<typeof harness>>, ordinal: number) => {
  const event = h.recorded.find(
    (event) => event.type === "provider_turn.updated" && event.providerTurn.ordinal === ordinal,
  );
  if (event?.type !== "provider_turn.updated") throw new Error("Missing owned native turn");
  return event.providerTurn;
};
it.layer(testLayer, { excludeTestServices: true })("Droid native lifecycle", (it) => {
  it.effect(
    "fails a native turn once after process death and recovers with partial output intact",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness(false, false, false, undefined, {
            liveClock: true,
            body: `function onPrompt(message) {
          if (!fs.existsSync(__CONTROL_PATH__)) {
            fs.writeFileSync(__CONTROL_PATH__, "died");
            update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Before death."}});
            setTimeout(() => process.exit(7), 30);
          } else reply(message, {stopReason: "end_turn"});
        }`,
          });
          yield* h.send(1, "full-access");
          assert.equal((yield* h.terminal).status, "failed");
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
            ["failed", "completed"],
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
});
