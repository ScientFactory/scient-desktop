import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CodexSettings } from "@t3tools/contracts/settings";
import type { ProviderReplayTranscript } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as CodexClient from "effect-codex-app-server/client";
import type * as CodexError from "effect-codex-app-server/errors";
import * as CodexReplay from "effect-codex-app-server/replay";
import * as CodexSchema from "effect-codex-app-server/schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import { toMcpCapabilities } from "../../mcp/McpInvocationContext.ts";
import { buildScientRuntimeInstructions } from "../../provider/ScientRuntimeInstructions.ts";
import { buildScientAwareness } from "../../provider/ScientAwareness.ts";
import { scientToolProjectionForProvider } from "../../provider/ScientToolProjection.ts";
import { prepareScientSkillTurn } from "../../scient/skills/ScientSkillInvocation.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { ProviderAdapterDriverCreateError } from "@t3tools/provider-core/server/adapterDriver";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import {
  makeReplayServerConfig,
  type OrchestratorV2ProviderReplayHarness,
} from "../../../testkit/ProviderReplayHarness.ts";
import type { ProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import * as CodexAdapter from "./CodexAdapter.ts";
import {
  CODEX_DEFAULT_INSTANCE_ID,
  CODEX_DRIVER_KIND,
  CodexAppServerClientFactory,
} from "./CodexAdapterSupport.ts";

const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});

export class CodexReplayTranscriptDecodeError extends Schema.TaggedError<CodexReplayTranscriptDecodeError>()(
  "CodexReplayTranscriptDecodeError",
  {
    driver: Schema.optional(Schema.String),
    protocol: Schema.optional(Schema.String),
    scenario: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode Codex app-server replay transcript for scenario ${this.scenario ?? "<unknown>"}.`;
  }
}

export const CodexOrchestratorReplayHarnessError = Schema.Union([
  CodexReplayTranscriptDecodeError,
  CodexReplay.CodexAppServerReplayError,
  ProviderAdapterDriverCreateError,
]);
export type CodexOrchestratorReplayHarnessError = typeof CodexOrchestratorReplayHarnessError.Type;

// SCIENT-FORK: Scient's replay testkit (CodexAdapter.replay.testkit.ts) reuses this wrapper.
export function withCodexReplayChildMetadata(
  client: CodexClient.CodexAppServerClient["Service"],
  transcript: CodexReplay.CodexAppServerReplayTranscript,
  readMetadata: (
    threadId: string,
    method: "thread/read" | "thread/resume",
  ) => Effect.Effect<unknown, CodexError.CodexAppServerError> = (threadId) =>
    Effect.succeed({ thread: { id: threadId }, model: null }),
): CodexClient.CodexAppServerClient["Service"] {
  const childThreadIds = new Set(
    transcript.entries.flatMap((entry) => {
      if (entry.type !== "emit_inbound" || !Predicate.isObject(entry.frame)) return [];
      const params = entry.frame.params;
      if (!Predicate.isObject(params) || !Predicate.isObject(params.item)) return [];
      const item = params.item;
      if (item.type === "subAgentActivity" && typeof item.agentThreadId === "string") {
        return [item.agentThreadId];
      }
      return item.type === "collabAgentToolCall" && Array.isArray(item.receiverThreadIds)
        ? item.receiverThreadIds.filter(Predicate.isString)
        : [];
    }),
  );
  return {
    ...client,
    raw: {
      ...client.raw,
      request: (method, params) =>
        (method === "thread/read" || method === "thread/resume") &&
        Predicate.isObject(params) &&
        (method === "thread/read" ? params.includeTurns === false : params.excludeTurns === true) &&
        typeof params.threadId === "string" &&
        childThreadIds.has(params.threadId)
          ? readMetadata(params.threadId, method)
          : client.raw.request(method, params),
    },
  };
}

function metadataFromTranscript(transcript: ProviderReplayTranscript): {
  readonly provider?: string;
  readonly protocol?: string;
  readonly scenario?: string;
} {
  return {
    provider: transcript.provider,
    protocol: transcript.protocol,
    scenario: transcript.scenario,
  };
}

export function layer(input: {
  readonly transcript: CodexReplay.CodexAppServerReplayTranscript;
  readonly driver?: CodexReplay.CodexAppServerReplayDriver;
  readonly instanceIds?: ReadonlyArray<ProviderInstanceId>;
}) {
  const layerReplay =
    input.driver === undefined
      ? CodexReplay.layerReplay(input.transcript)
      : CodexReplay.layerReplayWithDriver(input.driver);
  const layerReplayClientFactory = Layer.succeed(CodexAppServerClientFactory, {
    open: (openInput) =>
      Effect.gen(function* () {
        const context = yield* Layer.build(layerReplay).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver: CODEX_DRIVER_KIND,
                providerSessionId: openInput.providerSessionId,
                cause,
              }),
          ),
        );
        return yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
          Effect.map((client) => withCodexReplayChildMetadata(client, input.transcript)),
          Effect.provide(context),
        );
      }),
  });
  const layerServerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    makeReplayServerConfig(input.transcript.scenario).pipe(Effect.orDie),
  ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
  // SCIENT-FORK:START — replay can register several configured Codex instances.
  const layerRegistry = ProviderAdapterRegistry.layerFromAdaptersEffect(
    Effect.forEach(input.instanceIds ?? [CODEX_DEFAULT_INSTANCE_ID], (instanceId) =>
      CodexAdapter.createCodexAdapter({
        instanceId,
        displayName: undefined,
        environment: [],
        enabled: true,
        config: DEFAULT_CODEX_SETTINGS,
      }),
    ),
  ).pipe(
    // SCIENT-FORK:END
    Layer.provide(
      Layer.mergeAll(
        layerReplayClientFactory,
        layerServerConfig,
        ServerSettings.layerTest().pipe(Layer.orDie),
        IdAllocator.layer,
        PortScanner.layerTest,
      ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    ),
  );

  return layerRegistry;
}

const decodeCodexAppServerReplayTranscript = Schema.decodeUnknownEffect(
  CodexReplay.CodexAppServerReplayTranscript,
);

/** Adapt recorded request expectations for Scient identity and always-on core guidance.
 * Native response/event frames and the structural matcher remain unchanged.
 */
function materializeScientClientIdentity(transcript: ProviderReplayTranscript) {
  return {
    ...transcript,
    entries: transcript.entries.map((entry) => {
      if (entry.type !== "expect_outbound" || !Predicate.isObject(entry.frame)) return entry;
      const frame = entry.frame;
      if (
        frame.method === "turn/start" &&
        Predicate.isObject(frame.params) &&
        frame.params.additionalContext === undefined
      ) {
        return {
          ...entry,
          frame: {
            ...frame,
            params: {
              ...frame.params,
              additionalContext: {
                t3_code_runtime: {
                  kind: "application",
                  value: buildScientRuntimeInstructions({
                    harness: "Codex",
                    pullRequestLinking: false,
                    model: typeof frame.params.model === "string" ? frame.params.model : "gpt-5.4",
                    reasoningEffort:
                      typeof frame.params.effort === "string" ? frame.params.effort : "medium",
                  }),
                },
                scient_awareness: { kind: "application", value: buildScientAwareness() },
              },
            },
          },
        };
      }
      if (frame.method !== "initialize" || !Predicate.isObject(frame.params)) return entry;
      const params = frame.params;
      if (!Predicate.isObject(params.clientInfo)) return entry;
      const clientInfo = params.clientInfo;
      if (clientInfo.name !== "T3 Code" || clientInfo.title !== "T3 Code") return entry;
      return {
        ...entry,
        frame: {
          ...frame,
          params: {
            ...params,
            clientInfo: { ...clientInfo, name: "t3code_desktop", title: "Scient Desktop" },
          },
        },
      };
    }),
  };
}

const makeCodexReplayRegistryLayer = (
  transcript: CodexReplay.CodexAppServerReplayTranscript,
  options: {
    readonly replayGate?: ProviderReplayGate;
    readonly materializeExpectedOutbound?: CodexReplay.CodexAppServerReplayDriver["materializeExpectedOutbound"];
  } = {},
) => {
  return Layer.effectContext(
    Effect.gen(function* () {
      const replayGate = options.replayGate;
      if (replayGate !== undefined) {
        yield* Effect.addFinalizer(() => Effect.sync(() => replayGate.releaseAll()));
      }
      const driver = yield* CodexReplay.makeReplayDriver(transcript, {
        ...(options.materializeExpectedOutbound === undefined
          ? {}
          : { materializeExpectedOutbound: options.materializeExpectedOutbound }),
        ...(replayGate === undefined
          ? {}
          : {
              beforeEmitInbound: (entry) =>
                Effect.promise((signal) => replayGate.beforeEmit(entry.label, signal)),
            }),
      });
      return yield* Layer.build(layer({ transcript, driver }));
    }),
  );
};

export const CodexOrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  CodexReplay.CodexAppServerReplayTranscript,
  CodexOrchestratorReplayHarnessError
> = {
  driver: CODEX_DRIVER_KIND,
  decodeTranscript: (transcript) =>
    decodeCodexAppServerReplayTranscript(materializeScientClientIdentity(transcript)).pipe(
      Effect.mapError(
        (cause) =>
          new CodexReplayTranscriptDecodeError({
            ...metadataFromTranscript(transcript),
            cause,
          }),
      ),
    ),
  makeProviderAdapterRegistryLayer: makeCodexReplayRegistryLayer,
};

export interface IssuedCodexReplayScope {
  readonly listenerOwner: string;
  readonly threadId: ThreadId;
  readonly instanceId: ProviderInstanceId;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterRuntimePolicy;
  /** Whether this fixture's real skill planner delivers an empty catalog marker. */
  readonly includeEmptySkillCatalogMarker?: boolean;
}

const decodeReplayCodexInput = Schema.decodeUnknownEffect(Schema.Array(CodexSchema.V2UserInput));

/** Project a fixture-declared complete empty skill scope, independently of outbound frames. */
export function emptyMcpReplayPrompt(driver: ProviderDriverKind, text: string): string {
  const tools = scientToolProjectionForProvider(driver);
  return (
    prepareScientSkillTurn(
      text,
      [],
      new Map(),
      {
        includeCatalogMarker: true,
        skillListToolName: tools.name("scient_skills_list"),
        skillLoadToolName: tools.name("scient_skill_load"),
        providerNativeSkillTool: tools.providerNativeSkillTool,
        deferred: tools.deferred,
      },
      [],
      "complete",
    ).input ?? text
  );
}

/** Resolve only fixture-mapped issued scopes; never derive expectations from outbound requests. */
export function withIssuedCodexMcpReplayExpectations(
  scopeForLabel: (label: string) => IssuedCodexReplayScope | undefined,
): typeof CodexOrchestratorReplayHarness {
  return {
    ...CodexOrchestratorReplayHarness,
    makeProviderAdapterRegistryLayer: (transcript, options) =>
      Layer.unwrap(
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          return makeCodexReplayRegistryLayer(transcript, {
            ...options,
            materializeExpectedOutbound: (entry) =>
              Effect.gen(function* () {
                const frame = entry.frame;
                if (
                  !Predicate.isObject(frame) ||
                  !Predicate.isObject(frame.params) ||
                  typeof frame.method !== "string" ||
                  !["thread/start", "thread/resume", "thread/fork", "turn/start"].includes(
                    frame.method,
                  )
                )
                  return frame;
                const scope = entry.label === undefined ? undefined : scopeForLabel(entry.label);
                if (scope === undefined)
                  return yield* Effect.die(
                    "Native MCP replay request has no fixture-owned scope mapping.",
                  );
                const issued = yield* mcpSessions.read(scope.threadId);
                if (
                  issued === undefined ||
                  issued.providerInstanceId !== scope.instanceId ||
                  scope.modelSelection.instanceId !== scope.instanceId
                ) {
                  return yield* Effect.die(
                    "Native MCP replay scope has no matching issued instance credential.",
                  );
                }
                const params = frame.params;
                if (frame.method !== "turn/start") {
                  const native = CodexAdapter.codexThreadRuntimeParams({
                    backgroundCompaction: false,
                    lateBackgroundCompaction: false,
                    mcpToolRefresh: false,
                    threadId: scope.threadId,
                    mcpSession: issued,
                    modelSelection: scope.modelSelection,
                    runtimePolicy: scope.runtimePolicy,
                  });
                  return {
                    ...frame,
                    params: {
                      ...native,
                      // SCIENT-FORK: recordings that predate thread sources started user threads.
                      ...(frame.method === "thread/start" ? { threadSource: "user" } : {}),
                      ...params,
                      config: {
                        ...(Predicate.isObject(params.config) ? params.config : {}),
                        ...native.config,
                        "shell_environment_policy.set.T3CODE_LISTENER_OWNER": scope.listenerOwner,
                      },
                    },
                  };
                }
                if (typeof params.threadId !== "string")
                  return yield* Effect.die(
                    "Native MCP replay turn has no recorded native thread id.",
                  );
                const recordedInput = yield* decodeReplayCodexInput(params.input).pipe(
                  Effect.orDie,
                );
                const codexInput = recordedInput.map((item) =>
                  item.type === "text" &&
                  scope.includeEmptySkillCatalogMarker === true &&
                  issued.capabilities.has("skills:read")
                    ? {
                        ...item,
                        text: emptyMcpReplayPrompt(CODEX_DRIVER_KIND, item.text),
                      }
                    : item,
                );
                const native = yield* CodexAdapter.buildCodexTurnStartParams({
                  nativeThreadId: params.threadId,
                  codexInput,
                  runtimePolicy: scope.runtimePolicy,
                  modelSelection: scope.modelSelection,
                  hasT3Mcp: true,
                  mcpCapabilities: toMcpCapabilities(issued.capabilities),
                }).pipe(Effect.orDie);
                return {
                  ...frame,
                  params: {
                    ...native,
                    ...params,
                    input: codexInput,
                    // The scope's runtime policy owns the approval policy; recordings predate T3's
                    // full-access policy that keeps MCP prompts interactive.
                    approvalPolicy: native.approvalPolicy,
                    additionalContext: native.additionalContext,
                    collaborationMode: native.collaborationMode,
                  },
                };
              }),
          });
        }),
      ),
  };
}
