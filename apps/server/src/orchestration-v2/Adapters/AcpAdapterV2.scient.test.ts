import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2TurnItem,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import {
  AcpProviderCapabilitiesV2,
  acpScopedNativeId,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
} from "@t3tools/provider-acp/server/adapter";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { GrokSettings } from "@t3tools/provider-grok/settings";
import {
  makeGrokAcpAdapterFlavor,
  makeGrokAdapterV2,
  makeXAiPromptCompletionRuntime,
  normalizeXAiAcpToolCallState,
  registerXAiBackgroundTaskTracking,
} from "@t3tools/provider-grok/testing";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpProtocol from "effect-acp/protocol";
import type * as EffectAcpSchema from "effect-acp/compat";

import * as DocumentText from "../../provider/DocumentText.ts";
import { makeTurnInput } from "./AcpAdapterV2.testkit.ts";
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
}): AcpAdapterV2Flavor["makeRuntime"] => {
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

// Ported from the pre-harness AcpAdapterV2 suite: these Scient cases drive the real ACP runtime
// against `scripts/acp-mock-agent.ts`, which T3's fake runtime does not replace.
const ACP_TEST_DRIVER = ProviderDriverKind.make("acp-test");
const DEFAULT_GROK_SETTINGS = Schema.decodeSync(GrokSettings)({});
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
}): AcpAdapterV2Flavor["makeRuntime"] {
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
  const adapter = yield* makeAcpAdapterV2({
    instanceId,
    flavor: {
      driver: ACP_TEST_DRIVER,
      capabilities: AcpProviderCapabilitiesV2,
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
  const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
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

function rawProtocolPromptTextBlocks(
  event: EffectAcpProtocol.AcpProtocolLogEvent,
): Array<{ type: "text"; text: string }> {
  const prompt = rawProtocolRequestParam(event, "prompt");
  if (!Array.isArray(prompt)) return [];
  return prompt.flatMap((block) =>
    typeof block === "object" &&
    block !== null &&
    Reflect.get(block, "type") === "text" &&
    typeof Reflect.get(block, "text") === "string"
      ? [{ type: "text" as const, text: Reflect.get(block, "text") as string }]
      : [],
  );
}

describe("AcpAdapterV2 Scient awareness delivery", () => {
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
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ProviderDriverKind.make("acp-test"),
          capabilities: AcpProviderCapabilitiesV2,
          application: scientAcpProviderBridge,
          makeRuntime: mockRuntime({ childProcessSpawner, mockAgentPath, protocolEvents }),
        },
        selfInvocation: yield* resolveSelfInvocation(),
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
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

describe("AcpAdapterV2 Scient connectors, credentials and Grok", () => {
  it.live(
    "terminalizes an empty successful foreground Grok Bash tool when the turn completes",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* acpMockAgentPath;
        const protocolEvents = yield* Queue.bounded<EffectAcpProtocol.AcpProtocolLogEvent>(256);
        const instanceId = ProviderInstanceId.make("acp-test");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: (runtimeOrdinal) =>
                runtimeOrdinal === 1 ? { T3_ACP_EMIT_EMPTY_SUCCESSFUL_BASH_THEN_HANG: "1" } : {},
              ownDetachedProcessGroup: true,
              processGroupTerminationGrace: 0,
              protocolEvents,
            }),
            // SCIENT-FORK: Scient still runs Grok over ACP, whose tool-call states it normalizes.
            normalizeToolCall: normalizeXAiAcpToolCallState,
            restartRuntimeAfterInterrupt: true,
            terminateRuntimeProcessGroupOnInterrupt: true,
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-acp-empty-successful-bash");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-empty-successful-bash"),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now }),
        );

        const statuses: string[] = [];
        let runningStartedAt: DateTime.Utc | null = null;
        let completedStartedAt: DateTime.Utc | null = null;
        let completedAt: DateTime.Utc | null = null;
        let completedInput: string | null = null;
        let completedOutput: string | null | undefined;
        let completedExitCode: number | null | undefined;
        let runningProjectedExitCode: number | undefined = undefined;
        let terminal = false;
        while (!terminal) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === "tool-call-empty-success-1"
          ) {
            statuses.push(event.turnItem.status);
            if (event.turnItem.status === "running") {
              runningStartedAt ??= event.turnItem.startedAt;
              if (event.turnItem.type === "command_execution") {
                runningProjectedExitCode = event.turnItem.exitCode;
              }
            }
            if (event.turnItem.status === "completed") {
              completedStartedAt = event.turnItem.startedAt;
              completedAt = event.turnItem.completedAt;
              if (event.turnItem.type === "command_execution") {
                completedInput = event.turnItem.input;
                completedOutput = event.turnItem.output;
                completedExitCode = event.turnItem.exitCode;
              }
            }
          }
          if (event.type === "turn.terminal") terminal = true;
        }

        // SCIENT-FORK: the normalized Grok card reports running before the turn completes it.
        assert.deepEqual(statuses, ["running", "running", "completed"]);
        assert.deepEqual(completedStartedAt, runningStartedAt);
        assert.isNotNull(completedAt);
        assert.equal(completedInput, "true");
        assert.equal(completedOutput, undefined);
        assert.equal(
          runningProjectedExitCode,
          undefined,
          "mid-stream exit_code must not project until the tool is terminal",
        );
        assert.equal(completedExitCode, 0);

        yield* Queue.takeAll(protocolEvents);
        yield* runtime
          .startTurn(
            makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 2 }),
          )
          .pipe(Effect.forkScoped);
        yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
          ),
          Stream.runHead,
        );
        const secondProviderTurnId = idAllocator.derive.providerTurn({
          driver: ACP_TEST_DRIVER,
          nativeTurnId: acpScopedNativeId(instanceId, "mock-session-1:turn:2"),
        });
        yield* runtime.interruptTurn({
          providerThread,
          providerTurnId: secondProviderTurnId,
          requestRuntimeRestart: true,
        });
        yield* runtime.startTurn(
          makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, now, ordinal: 3 }),
        );
        const loadAfterRestart = yield* Stream.fromQueue(protocolEvents).pipe(
          Stream.filter(
            (event) =>
              event.direction === "outgoing" && rawProtocolMethod(event) === "session/resume",
          ),
          Stream.runHead,
        );
        assert.isTrue(Option.isSome(loadAfterRestart));
      }).pipe(Effect.provide(layerTest)),
  );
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
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            protocolEvents,
            environment: acpMcp ? { T3_ACP_MCP_ACP: "1" } : {},
          }),
        },
        selfInvocation,
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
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
      const adapter = yield* makeAcpAdapterV2({
        instanceId,
        flavor: {
          driver: ACP_TEST_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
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
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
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

  it.live("settles a Grok background command that completed before an ACP v2 idle error", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const mockAgentPath = yield* acpMockAgentPath;
      const instanceId = ProviderInstanceId.make("grok-idle-error-background");
      const adapter = yield* makeGrokAdapterV2({
        instanceId,
        settings: DEFAULT_GROK_SETTINGS,
        environment: {},
        hostPlatform: yield* HostProcess.Platform,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeMockRuntime({
            childProcessSpawner,
            mockAgentPath,
            environment: { T3_ACP_IDLE_ERROR: "grok-background" },
          })(input).pipe(Effect.flatMap(makeXAiPromptCompletionRuntime)),
      });
      const threadId = ThreadId.make("grok-idle-error-background");
      const modelSelection = { instanceId, model: "default" } as const;
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("grok-idle-error-background"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
        }),
      );
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
      );
      const terminal = events.at(-1);
      assert.equal(terminal?.type === "turn.terminal" ? terminal.status : undefined, "failed");
      const command = events.findLast(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === "call-idle-error-background",
      );
      assert.equal(
        command?.type === "turn_item.updated" ? command.turnItem.status : undefined,
        "completed",
      );
    }).pipe(Effect.provide(layerTest)),
  );

  // Oracle: Grok incident frames. Command completion must release the turn even
  // when the CLI keeps the prompt RPC and process alive. Command polls stay visible.
  it.live(
    "completes a structured Grok background command from poll with an unanswered prompt RPC",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const mockAgentPath = yield* acpMockAgentPath;
        const instanceId = ProviderInstanceId.make("grok-background-completion");
        const adapter = yield* makeGrokAdapterV2({
          instanceId,
          settings: DEFAULT_GROK_SETTINGS,
          environment: {},
          hostPlatform: yield* HostProcess.Platform,
          selfInvocation: yield* resolveSelfInvocation(),
          makeRuntime: (input) =>
            makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              environment: { T3_ACP_GROK_BACKGROUND_TASK_COMPLETION: "poll" },
            })(input).pipe(Effect.flatMap(makeXAiPromptCompletionRuntime)),
        });
        const threadId = ThreadId.make("grok-background-completion");
        const modelSelection = { instanceId, model: "default" } as const;
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("grok-background-completion"),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
          }),
        );
        const observed = yield* Stream.fromQueue(events).pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        );
        const allEvents = [...observed];
        let next = yield* Queue.poll(events);
        while (Option.isSome(next)) {
          allEvents.push(next.value);
          next = yield* Queue.poll(events);
        }
        const terminals = allEvents.filter((event) => event.type === "turn.terminal");
        assert.deepEqual(
          terminals.map((event) => event.status),
          ["completed"],
        );
        const items = allEvents.flatMap((event) =>
          event.type === "turn_item.updated" ? [event.turnItem] : [],
        );
        assert.isFalse(items.some((item) => item.type === "subagent"));
        const command = items.findLast(
          (item) => item.nativeItemRef?.nativeId === "call-fb9d0000-0000-0000-0000-000000000026-29",
        );
        assert.equal(command?.type, "command_execution");
        assert.equal(command?.status, "completed");
        assert.isTrue(
          items.some((item) => item.nativeItemRef?.nativeId === "call-background-poll"),
          "command TaskOutput must retain its normal tool frame",
        );
      }).pipe(Effect.provide(layerTest)),
  );

  // Grok expands only a leading `/name`, so a picked leading `$name`
  // must reach it in that form; anything else keeps the user's text.
  it.live.each([
    { text: "$deploy ship it", sent: "/deploy ship it", native: true },
    { text: "ship $deploy", sent: "ship $deploy", native: false },
  ])("Grok sends $text with a picked skill as $sent", ({ text, sent, native }) =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const mockAgentPath = yield* acpMockAgentPath;
      const hostPlatform = yield* HostProcess.Platform;
      // Stands in for `grok inspect --json`, the catalog behind the `$` picker.
      const catalog = { skills: [{ name: "deploy", source: { path: "/s/deploy/SKILL.md" } }] };
      const grokPath = writeFakeCli({
        directory: yield* fileSystem.makeTempDirectoryScoped(),
        name: "grok",
        source: `process.stdout.write(${JSON.stringify(`${JSON.stringify(catalog)}\n`)});\n`,
        platform: hostPlatform,
      });
      const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
      const instanceId = ProviderInstanceId.make("grok-skill-mention");
      const adapter = yield* makeGrokAdapterV2({
        instanceId,
        settings: { ...DEFAULT_GROK_SETTINGS, binaryPath: grokPath },
        // The fake CLI needs `node` on its PATH.
        environment: { ...process.env },
        hostPlatform,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeMockRuntime({ childProcessSpawner, mockAgentPath, protocolEvents })(input).pipe(
            Effect.flatMap(makeXAiPromptCompletionRuntime),
          ),
      });
      const threadId = ThreadId.make("grok-skill-mention");
      const modelSelection = { instanceId, model: "default" } as const;
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("grok-skill-mention"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
          messageText: text,
        }),
      );
      const prompt = yield* Stream.fromQueue(protocolEvents).pipe(
        Stream.filter(
          (event) =>
            event.direction === "outgoing" && rawProtocolMethod(event) === "session/prompt",
        ),
        Stream.runHead,
      );
      const blocks = rawProtocolPromptTextBlocks(Option.getOrThrow(prompt));
      if (native) {
        // Same shape as a typed native command: one bare text block, no T3 instructions.
        assert.deepEqual(blocks, [{ type: "text", text: sent }]);
      } else {
        assert.isTrue(blocks.some((block) => block.text.includes(sent)));
        assert.isFalse(blocks.some((block) => block.text.trimStart().startsWith("/")));
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.each([{ status: "completed" as const, exitCode: 0 }])(
    "retains early Grok $status command completion across sparse notifications and replayed ACKs",
    ({ status, exitCode }) =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const selfInvocation = yield* resolveSelfInvocation();
        const mockAgentPath = yield* acpMockAgentPath;
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        let taskCompleted:
          | ((payload: unknown) => Effect.Effect<void, EffectAcpErrors.AcpError>)
          | undefined;
        const promptStarted = yield* Deferred.make<void>();
        const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
        const continuationOffered = yield* Deferred.make<void>();
        const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
          [];
        const instanceId = ProviderInstanceId.make("acp-test");
        const grokFlavor = makeGrokAcpAdapterFlavor(
          {
            instanceId,
            settings: DEFAULT_GROK_SETTINGS,
            environment: {},
            hostPlatform: yield* HostProcess.Platform,
            selfInvocation,
          },
          yield* HostProcess.HomeDirectory,
        );
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          selfInvocation,
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            enablePostSettleContinuation: true,
            deferFinalizeForBackgroundWork: true,
            normalizeToolCall: grokFlavor.normalizeToolCall!,
            extractBackgroundTaskId: grokFlavor.extractBackgroundTaskId!,
            isBackgroundCommandTool: grokFlavor.isBackgroundCommandTool!,
            registerExtensions: ({ runtime, applyBackgroundTaskMutation }) =>
              registerXAiBackgroundTaskTracking(runtime, applyBackgroundTaskMutation),
            makeRuntime: makeMockRuntime({
              childProcessSpawner,
              mockAgentPath,
              wrapRuntime: (runtime) => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdateHandler = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                handleExtNotification: (method, schema, handler) =>
                  Effect.sync(() => {
                    if (method === "x.ai/task_completed") {
                      taskCompleted = (payload) =>
                        handler(Schema.decodeUnknownSync(schema)(payload));
                    }
                  }).pipe(Effect.andThen(runtime.handleExtNotification(method, schema, handler))),
                prompt: () =>
                  Deferred.succeed(promptStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(promptGate)),
                  ),
              }),
            }),
          },
          continuationRequests: {
            offer: (request) =>
              Effect.sync(() => continuationRequests.push(request)).pipe(
                Effect.andThen(Deferred.succeed(continuationOffered, undefined)),
                Effect.asVoid,
              ),
          },
        });
        const threadId = ThreadId.make("thread-acp-early-command");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = { instanceId, model: "default" } as const;
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-early-command"),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        const turnInput = makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now,
          ordinal: 1,
        });
        yield* runtime.startTurn(turnInput).pipe(Effect.forkScoped);
        yield* Deferred.await(promptStarted);
        assert.isDefined(sessionUpdateHandler);
        assert.isDefined(taskCompleted);
        const update = (update: EffectAcpSchema.SessionUpdate) =>
          sessionUpdateHandler!({ sessionId: "mock-session-1", update });
        const complete = (taskId: string, snapshot?: { output?: string; exit_code?: number }) =>
          taskCompleted!({
            sessionId: "mock-session-1",
            update: { sessionUpdate: "task_completed", task_id: taskId, task_snapshot: snapshot },
          });
        for (const taskId of ["early", "blocker"]) {
          yield* update({
            sessionUpdate: "tool_call",
            toolCallId: taskId,
            title: `Run ${taskId}`,
            kind: "execute",
            status: "completed",
            rawInput: { command: `echo ${taskId}` },
            rawOutput: { type: "BackgroundTaskStarted", task_id: taskId },
          });
        }
        // Progress removes the ACK carrying the task identity before a reportless completion.
        yield* update({
          sessionUpdate: "tool_call_update",
          toolCallId: "early",
          status: "in_progress",
          rawOutput: { type: "Text", text: "Command progress" },
        });
        yield* complete("early", { exit_code: exitCode, output: "EARLY_BG_DONE\n" });
        // The real decoder treats this exit-code-free duplicate as completed, even after failure.
        yield* complete("early");
        assert.lengthOf(continuationRequests, 0);

        yield* update({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "EARLY_SUCCESS_DONE" },
        });

        let backgroundItem: ProviderAdapter.ProviderAdapterV2Event | undefined;
        let checkpoint = 0;
        const assertCommand = Effect.fnUntraced(function* (expectedStatus: string, output: string) {
          const title = `Checkpoint ${++checkpoint}`;
          // A later tool event fences the emitted updates without waiting for a terminal that may never come.
          yield* update({ sessionUpdate: "tool_call_update", toolCallId: "blocker", title });
          while (true) {
            const event = yield* Queue.take(events);
            if (event.type !== "turn_item.updated") continue;
            if (event.turnItem.nativeItemRef?.nativeId === "early") backgroundItem = event;
            if (
              event.turnItem.nativeItemRef?.nativeId === "blocker" &&
              event.turnItem.title === title
            )
              break;
          }
          assert.equal(backgroundItem?.type, "turn_item.updated");
          if (backgroundItem?.type !== "turn_item.updated") return;
          assert.equal(backgroundItem.turnItem.status, expectedStatus);
          assert.equal(backgroundItem.turnItem.type, "command_execution");
          if (backgroundItem.turnItem.type === "command_execution") {
            assert.equal(backgroundItem.turnItem.output ?? "", output);
          }
        });
        yield* Deferred.succeed(promptGate, { stopReason: "end_turn" });
        while (true) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === "early"
          )
            backgroundItem = event;
          if (event.type !== "turn.terminal") continue;
          assert.equal(event.status, "completed", "the running blocker does not hold the root");
          break;
        }
        yield* assertCommand(status, "EARLY_BG_DONE\n");
        assert.lengthOf(continuationRequests, 0, "the running blocker defers the wake");

        const replayAck = () =>
          update({
            sessionUpdate: "tool_call_update",
            toolCallId: "early",
            status: "completed",
            rawOutput: { type: "BackgroundTaskStarted", task_id: "early" },
          });
        yield* replayAck();
        yield* assertCommand(status, "EARLY_BG_DONE\n");
        // Sparse ACP updates must retain the command result after projection replaces the ACK.
        for (const sparseStatus of ["completed", "in_progress"] as const) {
          yield* update({
            sessionUpdate: "tool_call_update",
            toolCallId: "early",
            status: sparseStatus,
          });
          yield* assertCommand(status, "EARLY_BG_DONE\n");
        }
        if (status === "completed") {
          for (const output of ["", "UPDATED_OUTPUT\n"]) {
            yield* complete("early", { output });
            yield* replayAck();
            yield* assertCommand(status, output);
          }
        }
        yield* complete("blocker", { exit_code: 0, output: "BLOCKER_DONE\n" });
        while (true) {
          const event = yield* Queue.take(events);
          if (event.type !== "turn_item.updated") continue;
          if (event.turnItem.nativeItemRef?.nativeId !== "blocker") continue;
          if (event.turnItem.status !== "completed") continue;
          assert.equal(event.turnItem.runId, turnInput.runId, "the row stays on its run");
          if (event.turnItem.type === "command_execution") {
            assert.equal(event.turnItem.output, "BLOCKER_DONE\n");
          }
          break;
        }
        yield* complete("early");
        yield* complete("blocker");
        assert.lengthOf(
          continuationRequests,
          0,
          "a task completion without native wake output must not replace the root answer",
        );
        assert.isTrue(yield* runtime.hasPendingBackgroundWork!);

        yield* update({
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Preparing the background report" },
        });
        yield* complete("early");
        assert.lengthOf(continuationRequests, 0, "reasoning alone is not a result-bearing wake");
        yield* update({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "LATE_NATIVE_ANSWER" },
        });
        yield* Deferred.await(continuationOffered);
        assert.lengthOf(
          continuationRequests,
          1,
          "duplicate completions must not offer another continuation",
        );
      }).pipe(Effect.provide(layerTest)),
  );

  // A dev server started as a background shell never exits, so it must not hold the root turn.
  const startGrokBackgroundShellTurn = Effect.fnUntraced(function* (name: string) {
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const path = yield* Path.Path;
    const selfInvocation = yield* resolveSelfInvocation();
    const mockAgentPath = yield* path.fromFileUrl(
      new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
    );
    type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
    let sessionUpdateHandler: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
    let taskCompleted:
      | ((payload: unknown) => Effect.Effect<void, EffectAcpErrors.AcpError>)
      | undefined;
    const promptStarted = yield* Deferred.make<void>();
    const promptGate = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
    const promptHeld = yield* Deferred.make<void>();
    const finalizeScheduled = yield* Deferred.make<Duration.Input>();
    const instanceId = ProviderInstanceId.make("acp-test");
    const grokFlavor = makeGrokAcpAdapterFlavor(
      {
        instanceId,
        settings: DEFAULT_GROK_SETTINGS,
        environment: {},
        hostPlatform: yield* HostProcess.Platform,
        selfInvocation,
      },
      yield* HostProcess.HomeDirectory,
    );
    const adapter = yield* makeAcpAdapterV2({
      instanceId,
      selfInvocation,
      testHooks: {
        afterPromptSettledWithBackgroundWork: () =>
          Deferred.succeed(promptHeld, undefined).pipe(Effect.asVoid),
        onDeferredFinalizeScheduled: (debounce) =>
          Deferred.succeed(finalizeScheduled, debounce).pipe(Effect.asVoid),
      },
      flavor: {
        driver: ACP_TEST_DRIVER,
        capabilities: AcpProviderCapabilitiesV2,
        enablePostSettleContinuation: true,
        deferFinalizeForBackgroundWork: grokFlavor.deferFinalizeForBackgroundWork!,
        normalizeToolCall: grokFlavor.normalizeToolCall!,
        extractBackgroundTaskId: grokFlavor.extractBackgroundTaskId!,
        isBackgroundCommandTool: grokFlavor.isBackgroundCommandTool!,
        isPersistentBackgroundTool: grokFlavor.isPersistentBackgroundTool!,
        registerExtensions: ({ runtime, applyBackgroundTaskMutation }) =>
          registerXAiBackgroundTaskTracking(runtime, applyBackgroundTaskMutation),
        makeRuntime: makeMockRuntime({
          childProcessSpawner,
          mockAgentPath,
          wrapRuntime: (runtime) => ({
            ...runtime,
            handleSessionUpdate: (handler) =>
              Effect.sync(() => {
                sessionUpdateHandler = handler;
              }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
            handleExtNotification: (method, schema, handler) =>
              Effect.sync(() => {
                if (method === "x.ai/task_completed") {
                  taskCompleted = (payload) => handler(Schema.decodeUnknownSync(schema)(payload));
                }
              }).pipe(Effect.andThen(runtime.handleExtNotification(method, schema, handler))),
            prompt: () =>
              Deferred.succeed(promptStarted, undefined).pipe(
                Effect.andThen(Deferred.await(promptGate)),
              ),
          }),
        }),
      },
    });
    const threadId = ThreadId.make(`thread-acp-${name}`);
    const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: process.cwd(),
    });
    const modelSelection = { instanceId, model: "default" } as const;
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make(`provider-session-acp-${name}`),
      modelSelection,
      runtimePolicy,
    });
    const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    yield* runtime.events.pipe(
      Stream.runForEach((event) => Queue.offer(events, event)),
      Effect.forkScoped,
    );
    const providerThread = yield* runtime.ensureThread({
      threadId,
      modelSelection,
      runtimePolicy,
    });
    const turnInput = makeTurnInput({
      threadId,
      providerThread,
      instanceId,
      runtimePolicy,
      now: yield* DateTime.now,
    });
    yield* runtime.startTurn(turnInput).pipe(Effect.forkScoped);
    yield* Deferred.await(promptStarted);
    assert.isDefined(sessionUpdateHandler);
    assert.isDefined(taskCompleted);
    const update = (update: EffectAcpSchema.SessionUpdate) =>
      sessionUpdateHandler!({ sessionId: "mock-session-1", update });
    const complete = (taskId: string, snapshot?: { output?: string; exit_code?: number }) =>
      taskCompleted!({
        sessionId: "mock-session-1",
        update: { sessionUpdate: "task_completed", task_id: taskId, task_snapshot: snapshot },
      });
    const startDevServer = Effect.gen(function* () {
      yield* update({
        sessionUpdate: "tool_call",
        toolCallId: "call-dev-server",
        title: "run_terminal_command",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "vp run dev" },
      });
      yield* update({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-dev-server",
        status: "completed",
        rawOutput: {
          type: "BackgroundTaskStarted",
          task_id: "call-dev-server",
          task_type: "bash",
          status: "running",
          command: "vp run dev",
        },
      });
    });
    /** Settles the prompt and returns the dev server rows emitted up to the turn terminal. */
    const settle = Effect.gen(function* () {
      const rows: Array<OrchestrationV2TurnItem> = [];
      const takeTerminal = Effect.gen(function* () {
        while (true) {
          const event = yield* Queue.take(events);
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === "call-dev-server"
          )
            rows.push(event.turnItem);
          if (event.type === "turn.terminal") return event.status;
        }
      });
      yield* Deferred.succeed(promptGate, { stopReason: "end_turn" });
      const status = yield* Effect.raceAll([
        takeTerminal,
        Deferred.await(finalizeScheduled).pipe(
          Effect.flatMap(TestClock.adjust),
          Effect.andThen(takeTerminal),
        ),
        // The hold never ends on its own, so report it instead of waiting forever.
        Deferred.await(promptHeld).pipe(Effect.as("held open by the background shell")),
      ]);
      return { status, rows };
    });
    /** Dev server rows emitted before a usage update fences them. */
    const takeRows = Effect.gen(function* () {
      yield* update({ sessionUpdate: "usage_update", used: 10, size: 100 });
      const rows: Array<OrchestrationV2TurnItem> = [];
      while (true) {
        const event = yield* Queue.take(events);
        if (event.type === "provider_thread.updated") return rows;
        if (
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === "call-dev-server"
        )
          rows.push(event.turnItem);
      }
    });
    return { update, complete, startDevServer, settle, takeRows, runId: turnInput.runId };
  });

  it.effect("completes a settled Grok turn while a background shell keeps running", () =>
    Effect.gen(function* () {
      const harness = yield* startGrokBackgroundShellTurn("grok-dev-server");
      yield* harness.startDevServer;
      yield* harness.update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "The dev server is running." },
      });
      assert.equal((yield* harness.settle).status, "completed");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
  it.effect("keeps a streaming Grok background shell running on its run after settling", () =>
    Effect.gen(function* () {
      const harness = yield* startGrokBackgroundShellTurn("grok-dev-server-progress");
      yield* harness.startDevServer;
      // Progress replaces the BackgroundTaskStarted output that carried the task identity.
      yield* harness.update({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-dev-server",
        status: "in_progress",
        rawOutput: { type: "Text", text: "VITE ready\n" },
      });
      const settled = yield* harness.settle;
      assert.equal(settled.status, "completed");
      assert.notInclude(
        settled.rows.map((row) => row.status),
        "completed",
        "the running dev server was finalized as a foreground tool",
      );

      yield* harness.update({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-dev-server",
        status: "in_progress",
        rawOutput: { type: "Text", text: "VITE ready\nhmr update\n" },
      });
      yield* harness.complete("call-dev-server", { exit_code: 0, output: "DEV_SERVER_DONE\n" });
      const row = (yield* harness.takeRows).at(-1);
      assert.equal(row?.status, "completed");
      assert.equal(row?.runId, harness.runId);
      assert.equal(row?.type === "command_execution" ? row.output : undefined, "DEV_SERVER_DONE\n");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});
