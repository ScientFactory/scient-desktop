import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  AcpProviderCapabilities,
  makeAcpAdapter,
  type AcpAdapterFlavor,
} from "@t3tools/provider-acp/server/adapter";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpProtocol from "effect-acp/protocol";
import type * as EffectAcpSchema from "effect-acp/compat";

import * as DocumentText from "../../provider/DocumentText.ts";
import { makeTurnInput } from "./AcpAdapter.testkit.ts";
import { scientAcpProviderBridge } from "./ScientAcpApplicationBridge.ts";

const layerTest = Layer.mergeAll(
  DocumentText.layer.pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  NodeServices.layer,
  NodeCrypto.layer,
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
);
const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** The first text block of an outgoing `session/prompt`: the composed instructions and request. */
const outgoingPromptText = (event: EffectAcpProtocol.AcpProtocolLogEvent) => {
  if (event.direction !== "outgoing" || event.stage !== "raw" || typeof event.payload !== "string")
    return undefined;
  for (const line of event.payload.split("\n")) {
    const decoded = Option.getOrUndefined(decodeUnknownJson(line.trim()));
    if (typeof decoded !== "object" || decoded === null) continue;
    if (Reflect.get(decoded, "method") !== "session/prompt") continue;
    const prompt = Reflect.get(Reflect.get(decoded, "params") ?? {}, "prompt");
    const text = Array.isArray(prompt)
      ? prompt.find(
          (block) =>
            typeof block === "object" && block !== null && Reflect.get(block, "type") === "text",
        )
      : undefined;
    return text === undefined ? "" : String(Reflect.get(text, "text"));
  }
  return undefined;
};

const mockRuntime = (input: {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly mockAgentPath: string;
  readonly protocolEvents: Queue.Queue<EffectAcpProtocol.AcpProtocolLogEvent>;
}): AcpAdapterFlavor["makeRuntime"] => {
  return (runtimeInput) =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          ...runtimeInput,
          protocolLogging: {
            ...runtimeInput.protocolLogging,
            logIncoming: true,
            logOutgoing: true,
            logger: (event) => Queue.offer(input.protocolEvents, event).pipe(Effect.asVoid),
          },
          spawn: {
            command: process.execPath,
            args: [input.mockAgentPath],
            cwd: runtimeInput.cwd,
            env: { T3_ACP_SESSION_LIFECYCLE: "1" },
          },
          authMethodId: "test",
        }).pipe(
          Layer.provide(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
          ),
        ),
      );
      return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
    });
};

// Ported from the pre-harness AcpAdapter suite: these Scient cases drive the real ACP runtime
// against `scripts/acp-mock-agent.ts`, which T3's fake runtime does not replace.
const ACP_TEST_DRIVER = ProviderDriverKind.make("acp-test");
const encodeFixtureJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const acpMockAgentPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  return yield* path.fromFileUrl(new URL("../../../scripts/acp-mock-agent.ts", import.meta.url));
});

function makeMockRuntime(input: {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly mockAgentPath: string;
  readonly environment?:
    | Readonly<Record<string, string>>
    | ((runtimeOrdinal: number) => Readonly<Record<string, string>>);
  readonly protocolEvents?: Queue.Queue<EffectAcpProtocol.AcpProtocolLogEvent>;
  readonly ownDetachedProcessGroup?: boolean;
  readonly processGroupTerminationGrace?: Duration.Input;
  readonly wrapRuntime?: (
    runtime: AcpSessionRuntime.AcpSessionRuntime["Service"],
    runtimeOrdinal: number,
  ) => AcpSessionRuntime.AcpSessionRuntime["Service"];
}): AcpAdapterFlavor["makeRuntime"] {
  let runtimeOrdinal = 0;
  return (runtimeInput) =>
    Effect.gen(function* () {
      runtimeOrdinal += 1;
      const protocolEvents = input.protocolEvents;
      const protocolLogging =
        protocolEvents === undefined
          ? runtimeInput.protocolLogging
          : {
              ...runtimeInput.protocolLogging,
              logIncoming: true,
              logOutgoing: true,
              logger: (event: EffectAcpProtocol.AcpProtocolLogEvent) =>
                Queue.offer(protocolEvents, event).pipe(
                  Effect.andThen(runtimeInput.protocolLogging.logger?.(event) ?? Effect.void),
                  Effect.asVoid,
                ),
            };
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          ...runtimeInput,
          ...(input.ownDetachedProcessGroup === true
            ? { ownDetachedProcessGroup: true, processGroupPlatform: "linux" as const }
            : {}),
          ...(input.processGroupTerminationGrace === undefined
            ? {}
            : { processGroupTerminationGrace: input.processGroupTerminationGrace }),
          protocolLogging,
          spawn: {
            command: process.execPath,
            args: [input.mockAgentPath],
            cwd: runtimeInput.cwd,
            env: {
              T3_ACP_SESSION_LIFECYCLE: "1",
              ...(typeof input.environment === "function"
                ? input.environment(runtimeOrdinal)
                : input.environment),
            },
          },
          authMethodId: "test",
        }).pipe(
          Layer.provide(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
          ),
        ),
      );
      const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
      return input.wrapRuntime?.(runtime, runtimeOrdinal) ?? runtime;
    });
}

/** An adapter over the mock agent with one turn API and a way to inject session updates. */
const makePromptInactivityHarness = Effect.fnUntraced(function* (input: {
  readonly environment: (runtimeOrdinal: number) => Readonly<Record<string, string>>;
}) {
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const natives: Array<AcpSessionRuntime.AcpSessionRuntime["Service"]> = [];
  const instanceId = ProviderInstanceId.make("acp-prompt-inactivity");
  const adapter = yield* makeAcpAdapter({
    instanceId,
    flavor: {
      driver: ACP_TEST_DRIVER,
      capabilities: AcpProviderCapabilities,
      promptInactivityTimeout: "15 minutes",
      makeRuntime: makeMockRuntime({
        childProcessSpawner,
        mockAgentPath: yield* acpMockAgentPath,
        environment: input.environment,
        wrapRuntime: (runtime) => {
          natives.push(runtime);
          return runtime;
        },
      }),
    },
    selfInvocation: yield* resolveSelfInvocation(),
  });
  const threadId = ThreadId.make("thread-acp-prompt-inactivity");
  const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: process.cwd(),
  });
  const modelSelection = { instanceId, model: "default" } as const;
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-acp-prompt-inactivity"),
    modelSelection,
    runtimePolicy,
  });
  const providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
  return {
    runtime,
    startTurn: (ordinal: number) =>
      DateTime.now.pipe(
        Effect.flatMap((now) =>
          runtime.startTurn(
            makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal }),
          ),
        ),
      ),
    emitUpdate: (notification: EffectAcpSchema.SessionNotification) =>
      natives.at(-1)!.request("_test/emit-update", notification),
  };
});

function rawProtocolRequest(
  event: EffectAcpProtocol.AcpProtocolLogEvent,
): { readonly method?: unknown; readonly params?: unknown } | undefined {
  if (event.stage !== "raw" || typeof event.payload !== "string") return undefined;
  for (const line of event.payload.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const decoded = Option.getOrUndefined(decodeUnknownJson(trimmed));
    if (typeof decoded === "object" && decoded !== null && "method" in decoded) {
      return decoded;
    }
  }
  return undefined;
}

function rawProtocolMethod(event: EffectAcpProtocol.AcpProtocolLogEvent): string | undefined {
  const method = rawProtocolRequest(event)?.method;
  return typeof method === "string" ? method : undefined;
}

function rawProtocolRequestParam(
  event: EffectAcpProtocol.AcpProtocolLogEvent,
  key: string,
): unknown {
  const params = rawProtocolRequest(event)?.params;
  return typeof params === "object" && params !== null ? Reflect.get(params, key) : undefined;
}

describe("AcpAdapter Scient awareness delivery", () => {
  it.live("re-sends prompt awareness when the session's grants change, and only then", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
      const instanceId = ProviderInstanceId.make("acp-test-awareness-transitions");
      const threadId = ThreadId.make("thread-acp-awareness-transitions");
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const grant = (capabilities: ReadonlyArray<string>) =>
        mcpSessions.set({
          environmentId: EnvironmentId.make("environment-acp-awareness-transitions"),
          threadId,
          providerSessionId: "mcp-session-acp-awareness-transitions",
          providerInstanceId: instanceId,
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer awareness-transition-token",
          capabilities: new Set(capabilities),
          connectors: [],
        });
      yield* grant(["accounts"]);
      const adapter = yield* makeAcpAdapter({
        instanceId,
        flavor: {
          driver: ProviderDriverKind.make("acp-test"),
          capabilities: AcpProviderCapabilities,
          application: scientAcpProviderBridge,
          makeRuntime: mockRuntime({ childProcessSpawner, mockAgentPath, protocolEvents }),
        },
        selfInvocation: yield* resolveSelfInvocation(),
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-awareness-transitions"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      const runTurn = Effect.fnUntraced(function* (ordinal: number, messageText: string) {
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now,
            ordinal,
            messageText,
          }),
        );
        yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runDrain,
        );
        while (true) {
          const prompt = outgoingPromptText(yield* Queue.take(protocolEvents));
          if (prompt !== undefined) return prompt;
        }
      });

      const first = yield* runTurn(0, "First request.");
      assert.include(first, "## Scient papers");
      assert.notInclude(first, "## Scient Compute");
      assert.notInclude(first, "## Scient browser");
      assert.equal(yield* runTurn(1, "Unchanged grants."), "Unchanged grants.");

      yield* grant(["accounts", "compute", "preview"]);
      const widened = yield* runTurn(2, "Wider grants.");
      assert.include(widened, "## Scient Compute");
      assert.include(widened, "## Scient browser");
      assert.include(widened, "Wider grants.");
      assert.equal(yield* runTurn(3, "Unchanged again."), "Unchanged again.");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});

describe("AcpAdapter Scient connectors and credentials", () => {
  it.effect("keeps the outer diagnostic and images on OMP bash fallback cards", () =>
    Effect.gen(function* () {
      const harness = yield* makePromptInactivityHarness({
        environment: () => ({ T3_ACP_EMIT_TRACKED_TOOL_CALL_KIND_THEN_HANG: "execute" }),
      });
      yield* harness.startTurn(1);
      yield* harness.runtime.events.pipe(
        Stream.filter(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === "tracked-tool-call",
        ),
        Stream.runHead,
      );
      const shell = "scient_connector_list\nprintf diagnostic >&2\nexit 1";
      const image = { type: "image", mimeType: "image/png", data: "AAAA" };
      const text = { type: "text", text: "Generated image" };
      for (const [id, script, tool, status, content] of [
        ["mixed", shell, "scient_connector_list", "failed", [{ type: "text", text: "diagnostic" }]],
        ["image", "generate_image --prompt chart", "generate_image", "completed", [text, image]],
      ] as const) {
        yield* harness.emitUpdate({
          sessionId: "mock-session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: id,
            name: "bash",
            title: "bash",
            kind: "execute",
            status,
            rawInput: { command: script },
            rawOutput: {
              content,
              // Oh My Pi 19.1 reports the exit code under details, as bash.ts does.
              details: {
                exitCode: status === "failed" ? 1 : 0,
                toolCommands: [
                  { tool, mode: "execute", args: {}, exitCode: 0, inner: { content: [] } },
                ],
              },
            },
          },
        });
      }
      const events = yield* harness.runtime.events.pipe(
        Stream.filter((event) => event.type === "turn_item.updated"),
        Stream.takeUntil((event) => event.turnItem.nativeItemRef?.nativeId === "image"),
        Stream.runCollect,
      );
      const items = events.map((event) => event.turnItem);
      assert.deepInclude(
        items.find((item) => item.nativeItemRef?.nativeId === "mixed"),
        {
          type: "command_execution",
          input: shell,
          status: "failed",
          exitCode: 1,
          output: "diagnostic",
        },
      );
      assert.deepInclude(
        items.find((item) => item.nativeItemRef?.nativeId === "image"),
        {
          type: "dynamic_tool",
          toolName: "bash",
          input: { command: "generate_image --prompt chart" },
          output: { content: [text, image], exitCode: 0 },
        },
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.each(
    [{ acpMcp: false }, { acpMcp: true }].map(({ acpMcp }) => ({
      caseTitle: `delivers each Scient connector as a stdio bridge beside Scient MCP over ${acpMcp ? "ACP" : "stdio"}`,
      acpMcp,
    })),
  )("$caseTitle", ({ acpMcp }) =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      const instanceId = ProviderInstanceId.make("acp-test-connectors");
      const threadId = ThreadId.make("thread-acp-connectors");
      const authorization = "Bearer connector-session-token";
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* mcpSessions.set({
        environmentId: EnvironmentId.make("environment-acp-connectors"),
        threadId,
        providerSessionId: "mcp-session-acp-connectors",
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: authorization,
        capabilities: new Set(),
        connectors: [
          {
            connectorId: "connector-linear",
            serverName: "linear",
            displayName: "Linear",
            url: "http://127.0.0.1:43123/mcp/connectors/connector-linear",
          },
          {
            connectorId: "connector-notion",
            serverName: "notion_2",
            displayName: "Notion",
            url: "http://127.0.0.1:43123/mcp/connectors/connector-notion",
          },
        ],
      });
      yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
      const adapter = yield* makeAcpAdapter({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilities,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            protocolEvents,
            environment: acpMcp ? { T3_ACP_MCP_ACP: "1" } : {},
          }),
        },
        selfInvocation,
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-connectors"),
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });

      const bridgeArgs = [
        process.argv[1] === undefined ? "t3" : path.resolve(process.argv[1]),
        "acp-mcp-bridge",
      ];
      const bridge = (name: string, endpoint: string) => ({
        type: "stdio",
        name,
        command: process.execPath,
        args: bridgeArgs,
        env: [
          { name: "ELECTRON_RUN_AS_NODE", value: "1" },
          { name: "T3_ACP_MCP_ENDPOINT", value: endpoint },
          { name: "T3_ACP_MCP_AUTHORIZATION", value: authorization },
        ],
      });
      const createdRequest = Option.getOrThrow(
        yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) => event.direction === "outgoing" && rawProtocolMethod(event) === "session/new",
          ),
          Stream.runHead,
        ),
      );
      assert.deepEqual(rawProtocolRequestParam(createdRequest, "mcpServers"), [
        acpMcp
          ? { type: "acp", name: "scient", serverId: "t3-code" }
          : bridge("scient", "http://127.0.0.1:43123/mcp"),
        bridge("linear", "http://127.0.0.1:43123/mcp/connectors/connector-linear"),
        bridge("notion_2", "http://127.0.0.1:43123/mcp/connectors/connector-notion"),
      ]);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect.each(
    [false, true].map((acpMcp) => ({
      caseTitle: `refuses source-ID native forks without rebinding source credentials over ${acpMcp ? "ACP" : "stdio"}`,
      acpMcp,
    })),
  )("$caseTitle", ({ acpMcp }) =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const selfInvocation = yield* resolveSelfInvocation();
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let nativeRuntime: RuntimeService | undefined;
      let createTerminal: Parameters<RuntimeService["handleCreateTerminal"]>[0] | undefined;
      let readTerminalOutput: Parameters<RuntimeService["handleTerminalOutput"]>[0] | undefined;
      let waitForTerminalExit:
        | Parameters<RuntimeService["handleTerminalWaitForExit"]>[0]
        | undefined;
      const peerDir = yield* fileSystem.makeTempDirectoryScoped({
        directory: path.dirname(mockAgentPath),
        prefix: ".source-fork-refusal-",
      });
      const peerPath = path.join(peerDir, "source-id-agent.ts");
      const originalPeer = yield* fileSystem.readFileString(mockAgentPath);
      const response = "sessionId: `${request.sessionId}-fork`,";
      assert.equal(originalPeer.split(response).length, 2);
      yield* fileSystem.writeFileString(
        peerPath,
        originalPeer
          .replace(
            `${response}\n        configOptions: configOptions(),`,
            'sessionId: request.sessionId,\n        configOptions: configOptions().map((option) => option.category === "mode" ? { ...option, currentValue: "plan" } : option.category === "model" ? { ...option, currentValue: "gpt-5.4" } : option),',
          )
          .replace(
            '"./acpMockCancellationState.ts"',
            encodeFixtureJson(
              path.join(path.dirname(mockAgentPath), "acpMockCancellationState.ts"),
            ),
          ),
      );
      const makeRuntime = makeMockRuntime({
        childProcessSpawner,
        mockAgentPath: peerPath,
        protocolEvents,
        environment: acpMcp ? { T3_ACP_MCP_ACP: "1" } : {},
        wrapRuntime: (runtime) => {
          nativeRuntime = runtime;
          return {
            ...runtime,
            handleCreateTerminal: (handler) =>
              Effect.sync(() => {
                createTerminal = handler;
              }).pipe(Effect.andThen(runtime.handleCreateTerminal(handler))),
            handleTerminalOutput: (handler) =>
              Effect.sync(() => {
                readTerminalOutput = handler;
              }).pipe(Effect.andThen(runtime.handleTerminalOutput(handler))),
            handleTerminalWaitForExit: (handler) =>
              Effect.sync(() => {
                waitForTerminalExit = handler;
              }).pipe(Effect.andThen(runtime.handleTerminalWaitForExit(handler))),
          };
        },
      });

      const instanceId = ProviderInstanceId.make("acp-test");
      const adapter = yield* makeAcpAdapter({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilities,
          makeRuntime,
        },
        selfInvocation,
        clientTerminals: {},
      });
      const sourceThreadId = ThreadId.make("thread-acp-native-fork-source");
      const targetThreadId = ThreadId.make("thread-acp-native-fork-target");
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* mcpSessions.set({
        environmentId: EnvironmentId.make("environment-acp-native-fork-source"),
        threadId: sourceThreadId,
        providerSessionId: "mcp-session-acp-native-fork-source",
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer source-thread-token",
        capabilities: new Set(["preview"] as const),
        connectors: [],
      });
      yield* mcpSessions.set({
        environmentId: EnvironmentId.make("environment-acp-native-fork"),
        threadId: targetThreadId,
        providerSessionId: "mcp-session-acp-native-fork",
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer target-thread-token",
        capabilities: new Set(["preview"] as const),
        connectors: [],
      });
      yield* Effect.addFinalizer(() =>
        Effect.all([mcpSessions.clear(sourceThreadId), mcpSessions.clear(targetThreadId)]),
      );
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId: sourceThreadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-native-fork"),
        modelSelection,
        runtimePolicy,
      });

      assert.isTrue(runtime.providerSession.capabilities.threads.canForkThread);
      assert.isTrue(runtime.providerSession.capabilities.threads.canReadThreadSnapshot);
      assert.isTrue(runtime.providerSession.capabilities.sessions.supportsModelSwitchInSession);
      assert.isFalse(
        runtime.providerSession.capabilities.sessions.supportsRuntimeModeSwitchInSession,
      );

      const sourceProviderThread = yield* runtime.ensureThread({
        threadId: sourceThreadId,
        modelSelection,
        runtimePolicy,
      });
      const expectedMcpServers = (authorization: string) =>
        acpMcp
          ? [{ type: "acp", name: "scient", serverId: "t3-code" }]
          : [
              {
                type: "stdio",
                name: "scient",
                command: process.execPath,
                args: [
                  process.argv[1] === undefined ? "t3" : path.resolve(process.argv[1]),
                  "acp-mcp-bridge",
                ],
                env: [
                  { name: "ELECTRON_RUN_AS_NODE", value: "1" },
                  { name: "T3_ACP_MCP_ENDPOINT", value: "http://127.0.0.1:43123/mcp" },
                  { name: "T3_ACP_MCP_AUTHORIZATION", value: authorization },
                ],
              },
            ];
      const createdRequest = Option.getOrThrow(
        yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) => event.direction === "outgoing" && rawProtocolMethod(event) === "session/new",
          ),
          Stream.runHead,
        ),
      );
      assert.deepEqual(
        rawProtocolRequestParam(createdRequest, "mcpServers"),
        expectedMcpServers("Bearer source-thread-token"),
      );
      assert.ok(nativeRuntime);
      const nativeBefore = encodeFixtureJson({
        start: yield* nativeRuntime.start(),
        mode: yield* nativeRuntime.getModeState,
        config: yield* nativeRuntime.getConfigOptions,
      });
      const sourceBefore = encodeFixtureJson(sourceProviderThread);
      const forkError = yield* runtime
        .forkThread({ sourceProviderThread, targetThreadId })
        .pipe(Effect.flip);
      assert.equal(forkError._tag, "ProviderAdapterForkThreadError");
      assert.include(Cause.pretty(Cause.fail(forkError)), "source native thread");
      assert.equal(
        encodeFixtureJson({
          start: yield* nativeRuntime.start(),
          mode: yield* nativeRuntime.getModeState,
          config: yield* nativeRuntime.getConfigOptions,
        }),
        nativeBefore,
        "Invalid fork response must not replace lower source mode/config/start state",
      );
      const forkEvents = yield* Queue.clear(protocolEvents);
      const forkRequestEvent = forkEvents.find(
        (event) => event.direction === "outgoing" && rawProtocolMethod(event) === "session/fork",
      );
      assert.ok(
        forkRequestEvent,
        encodeFixtureJson(
          forkEvents.map((event) => ({
            direction: event.direction,
            stage: event.stage,
            method: rawProtocolMethod(event),
          })),
        ),
      );
      assert.deepEqual(
        Option.getOrThrow(Option.fromNullishOr(rawProtocolRequest(forkRequestEvent))).params,
        {
          sessionId: "mock-session-1",
          cwd: process.cwd(),
          mcpServers: expectedMcpServers("Bearer target-thread-token"),
        },
      );
      assert.equal(encodeFixtureJson(sourceProviderThread), sourceBefore);
      if (
        createTerminal === undefined ||
        readTerminalOutput === undefined ||
        waitForTerminalExit === undefined
      ) {
        return yield* Effect.die("ACP runtime must register terminal handlers");
      }
      const unknownTerminal = yield* createTerminal(
        {
          sessionId: "mock-child-session-without-credential-scope",
          command: process.execPath,
          args: ["-e", "process.stdout.write(process.env.T3_ACP_MCP_AUTHORIZATION ?? '')"],
        },
        { requestId: "test-unknown-terminal-create", method: "terminal/create" },
      );
      yield* waitForTerminalExit(
        {
          sessionId: "mock-child-session-without-credential-scope",
          terminalId: unknownTerminal.terminalId,
        },
        { requestId: "test-unknown-terminal-wait", method: "terminal/wait_for_exit" },
      );
      const unknownTerminalOutput = yield* readTerminalOutput(
        {
          sessionId: "mock-child-session-without-credential-scope",
          terminalId: unknownTerminal.terminalId,
        },
        { requestId: "test-unknown-terminal-output", method: "terminal/output" },
      );
      assert.equal(unknownTerminalOutput.output, "");

      const terminal = yield* createTerminal(
        {
          sessionId: "mock-session-1",
          command: process.execPath,
          args: ["-e", "process.stdout.write(process.env.T3_ACP_MCP_AUTHORIZATION ?? '')"],
        },
        { requestId: "test-terminal-create", method: "terminal/create" },
      );
      yield* waitForTerminalExit(
        {
          sessionId: "mock-session-1",
          terminalId: terminal.terminalId,
        },
        { requestId: "test-terminal-wait", method: "terminal/wait_for_exit" },
      );
      const terminalOutput = yield* readTerminalOutput(
        {
          sessionId: "mock-session-1",
          terminalId: terminal.terminalId,
        },
        { requestId: "test-terminal-output", method: "terminal/output" },
      );
      assert.equal(
        terminalOutput.output,
        "Bearer source-thread-token",
        "Invalid fork response must leave source native terminal credentials bound to source",
      );
      assert.equal(encodeFixtureJson(sourceProviderThread), sourceBefore);
      const events = [...forkEvents, ...(yield* Queue.clear(protocolEvents))];
      assert.isFalse(
        events.some(
          (event) =>
            event.direction === "outgoing" &&
            ["session/prompt", "session/load", "session/resume"].includes(
              rawProtocolMethod(event) ?? "",
            ),
        ),
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});
