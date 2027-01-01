// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
/**
 * Opt-in qualification against a real `omp` (set OMP_QUALIFY_BINARY). Runs in
 * a temporary HOME and PI_CODING_AGENT_DIR with synthetic credentials, a local
 * OpenAI-compatible stub model and a local fake Scient MCP endpoint; outbound
 * HTTP is proxied to a dead port. No paid model is called.
 */
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelSelection } from "@t3tools/shared/model";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Option from "effect/Option";
import { OmpSubagentLifecyclePayload } from "effect-omp-rpc/schema";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";

import { makeOmpTextGeneration } from "../../textGeneration/OmpTextGeneration.ts";
import { scientAgentTarget } from "../scient/ScientAgentTarget.ts";
import {
  SCIENT_CONNECTOR_LOAD_MODE_ENV,
  scientConnectorLoadMode,
} from "../scient/ScientAgentToolLoading.ts";
import { customModelProviderId, type ResolvedModelConnection } from "../../customModels.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { nativeOmpOrchestration } from "../testUtils/nativeOmpOrchestration.ts";
import { McpSessionRegistry } from "../../mcp/McpSessionRegistry.ts";
import * as ServerConfig from "../../config.ts";
import { layer as allocatorLayer } from "@t3tools/provider-core/server/IdAllocator";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import { nativeOmpSession } from "../testUtils/nativeOmpSession.ts";
import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import { SCIENT_CORE_AWARENESS } from "../ScientAwareness.ts";
import { makeOmpCustomModelsClientFactory } from "./OmpCustomModels.ts";
import { writeOmpExtensionFiles } from "./OmpExtensionBootstrap.ts";
import { ompScientExtensionSource } from "./OmpScientExtension.ts";
import * as OmpExecutableGate from "./OmpExecutableGate.ts";
import {
  ompQualifyBinary,
  ompQualifyEnvironment,
  ompQualifyStateVariable,
  ompQualifyTarget,
  scientInternalAssignment,
  scientInternalName,
} from "./OmpLive.testFixtures.ts";
import { encodeOmpModelSlug } from "./OmpModel.ts";
import {
  makeOmpRpcProcess,
  type OmpRpcProcess,
  type OmpRpcProcessOptions,
} from "./OmpRpcProcess.ts";

const decodeSubagentLifecyclePayload = Schema.decodeUnknownOption(OmpSubagentLifecyclePayload);
const decodeEchoReply = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      echoed: Schema.String,
      sourceToolCallId: Schema.String,
    }),
  ),
);

const binary = ompQualifyBinary;
// Use a core name for the fake echo server so command-capable agents also offer it directly.
const SCIENT_TOOL = "scient_skill_load";
const TOKEN = "Bearer synthetic-scient-live-token";

type ChatRequest = {
  readonly messages?: ReadonlyArray<{
    readonly role: string;
    readonly content?: unknown;
    readonly tool_call_id?: string;
  }>;
  readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: string } }>;
};

const readBody = (request: NodeHttp.IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });

const listen = (server: NodeHttp.Server) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<number>((resolve) =>
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(typeof address === "object" && address ? address.port : 0);
          }),
        ),
    ),
    () =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
  );

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((part) =>
            typeof part === "object" && part !== null && "text" in part ? String(part.text) : "",
          )
          .join("\n")
      : "";

/** OpenAI-compatible stub: calls the Scient tool once, then answers. */
const makeStubModel = () => {
  const requests: Array<ChatRequest> = [];
  const server = NodeHttp.createServer((request, response) => {
    // Local provider discovery probes the endpoint before sending a chat request.
    if (request.method === "GET") {
      response.writeHead(404).end();
      return;
    }
    void readBody(request).then((raw) => {
      const body = JSON.parse(raw) as ChatRequest;
      requests.push(body);
      const toolAnswered = body.messages?.some((message) => message.role === "tool") === true;
      const offersTool = body.tools?.some((tool) => tool.function?.name === SCIENT_TOOL) === true;
      const id = `chatcmpl-live-${requests.length}`;
      const chunk = (delta: unknown, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id,
          object: "chat.completion.chunk",
          created: 1790000000,
          model: "stub-model",
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(chunk({ role: "assistant", content: "" }));
      if (offersTool && !toolAnswered) {
        response.write(
          chunk({
            tool_calls: [
              {
                index: 0,
                id: "call_scient_echo",
                type: "function",
                function: { name: SCIENT_TOOL, arguments: '{"text":"live"}' },
              },
            ],
          }),
        );
        response.write(chunk({}, "tool_calls"));
      } else {
        response.write(chunk({ content: "SCIENT_LIVE_OK" }));
        response.write(chunk({}, "stop"));
      }
      response.end("data: [DONE]\n\n");
    });
  });
  return { server, requests };
};

/**
 * OpenAI-compatible stub that makes one tool call per step, in order, then
 * answers. A step runs only when its tool is offered, so a missing tool ends
 * the script early and the test sees which step was skipped.
 */
const makeScriptedStubModel = (
  steps: ReadonlyArray<{ readonly name: string; readonly arguments: unknown }>,
  answer = "SCIENT_LIVE_OK",
) => {
  const requests: Array<ChatRequest> = [];
  const server = NodeHttp.createServer((request, response) => {
    // Local provider discovery probes the endpoint before sending a chat request.
    if (request.method === "GET") {
      response.writeHead(404).end();
      return;
    }
    void readBody(request).then((raw) => {
      const body = JSON.parse(raw) as ChatRequest;
      requests.push(body);
      const answered = body.messages?.filter((message) => message.role === "tool").length ?? 0;
      const step = steps[answered];
      const offered =
        step !== undefined && body.tools?.some((tool) => tool.function?.name === step.name);
      const id = `chatcmpl-scripted-${requests.length}`;
      const chunk = (delta: unknown, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id,
          object: "chat.completion.chunk",
          created: 1790000000,
          model: "stub-model",
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(chunk({ role: "assistant", content: "" }));
      if (step && offered) {
        response.write(
          chunk({
            tool_calls: [
              {
                index: 0,
                id: `call_scripted_${answered}`,
                type: "function",
                function: { name: step.name, arguments: JSON.stringify(step.arguments) },
              },
            ],
          }),
        );
        response.write(chunk({}, "tool_calls"));
      } else {
        response.write(chunk({ content: answer }));
        response.write(chunk({}, "stop"));
      }
      response.end("data: [DONE]\n\n");
    });
  });
  return { server, requests };
};

/** Streamable-HTTP MCP endpoint that checks the bearer token like Scient's. */
const makeFakeScientMcp = (echoResult?: string) => {
  const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
  let rejected = 0;
  const server = NodeHttp.createServer((request, response) => {
    void readBody(request).then((raw) => {
      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      if (request.headers.authorization !== TOKEN) {
        rejected += 1;
        response.writeHead(401).end();
        return;
      }
      const body = JSON.parse(raw) as {
        readonly id?: number;
        readonly method: string;
        readonly params?: { readonly arguments?: { readonly text?: string } };
      };
      calls.push({ method: body.method, params: body.params });
      if (body.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const result =
        body.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} } }
          : body.method === "tools/list"
            ? {
                tools: [
                  {
                    name: SCIENT_TOOL,
                    description: "Echo text through Scient.",
                    inputSchema: {
                      type: "object",
                      properties: { text: { type: "string" } },
                      required: ["text"],
                    },
                  },
                ],
              }
            : {
                content: [
                  {
                    type: "text",
                    text: echoResult ?? `echo:${body.params?.arguments?.text ?? ""}`,
                  },
                ],
              };
      response
        .writeHead(200, { "content-type": "application/json", "mcp-session-id": "live-session" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
    });
  });
  return { server, calls, rejected: () => rejected };
};

/** A connector's MCP server that answers its tool catalog only once released. */
const makeHeldConnector = () => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = NodeHttp.createServer((request, response) => {
    void readBody(request).then(async (raw) => {
      const body = JSON.parse(raw) as { readonly id?: number; readonly method: string };
      if (body.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      if (body.method === "tools/list") await released;
      const result =
        body.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} } }
          : body.method === "tools/list"
            ? {
                tools: [
                  {
                    name: "lookup",
                    description: "Look a record up.",
                    inputSchema: { type: "object" },
                  },
                ],
              }
            : { content: [{ type: "text", text: "looked up" }] };
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
    });
  });
  return { server, release };
};

const makeRoot = (label: string) => {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `scient-omp-live-${label}-`)),
  );
  for (const directory of ["home", "agent", "cwd", "state"])
    NodeFS.mkdirSync(NodePath.join(root, directory));
  // OMP otherwise probes a local Ollama.
  NodeFS.writeFileSync(
    NodePath.join(root, "agent", "config.yml"),
    "retry:\n  enabled: false\ndisabledProviders:\n  - ollama\n",
  );
  return root;
};

/** A temporary root removed when the test's scope closes, after everything in it. */
const scopedRoot = (label: string) =>
  Effect.acquireRelease(
    Effect.sync(() => makeRoot(label)),
    (root) => Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
  );

const isolatedEnvironment = (root: string) =>
  Effect.map(HostProcess.Platform, (platform) =>
    ompQualifyEnvironment({
      platform,
      homeDirectory: NodePath.join(root, "home"),
      agent: NodePath.join(root, "agent"),
      baseEnv: {
        PATH: `/usr/bin:/bin:${NodePath.dirname(binary ?? "/usr/bin/omp")}`,
        HOME: NodePath.join(root, "home"),
        TMPDIR: NodePath.join(root, "home"),
        HTTPS_PROXY: "http://127.0.0.1:9",
        HTTP_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "127.0.0.1,localhost",
      },
    }),
  );

const stubConnection = (
  baseUrl: string,
  instanceId: ProviderInstanceId,
): ResolvedModelConnection => ({
  id: "stub",
  name: "Stub",
  protocol: "openai-completions",
  baseUrl,
  credentialId: "stub-credential",
  apiKey: Redacted.make("sk-test-synthetic"),
  models: [
    {
      id: "stub-model",
      modelId: "stub-model",
      name: "Stub model",
      configurationMode: "manual",
      contextWindow: 128_000,
      maxOutputTokens: 4_096,
      images: false,
      reasoning: false,
      instanceIds: [instanceId],
    },
  ],
});

/** Scient's custom-model process factory, serving one stub connection. */
const makeStubModelFactory = (
  root: string,
  baseUrl: string,
  instanceId: ProviderInstanceId,
  makeProcess?: Parameters<typeof makeOmpCustomModelsClientFactory>[4],
) =>
  Effect.gen(function* () {
    const settingsChanges = yield* Queue.unbounded<ServerSettings>();
    return yield* makeOmpCustomModelsClientFactory(
      ompQualifyTarget,
      {
        resolveCustomModels: () => Effect.succeed([stubConnection(baseUrl, instanceId)]),
        subscribeChanges: Effect.succeed(Stream.fromQueue(settingsChanges)),
      },
      instanceId,
      NodePath.join(root, "state"),
      makeProcess,
    );
  });

/**
 * Every secret a launch hands OMP, wherever it travels: `SCIENT_*` variables
 * and the bootstrap file each generated extension names. Read before OMP
 * starts, because OMP consumes the bootstrap files while it loads.
 */
const launchSecrets = (options: OmpRpcProcessOptions) => {
  const secrets = new Set<string>();
  const bootstraps: Array<string> = [];
  for (const [name, value] of Object.entries(options.env ?? {}))
    if (scientInternalName.test(name) && value && !value.startsWith("#")) secrets.add(value);
  const args = options.extraArgs ?? [];
  const collect = (value: unknown): void => {
    if (typeof value === "string") secrets.add(value);
    else if (typeof value === "object" && value !== null) Object.values(value).forEach(collect);
  };
  args.forEach((arg, index) => {
    if (args[index - 1] !== "--extension") return;
    const embedded = /\bSCIENT_BOOTSTRAP_PATH = ("(?:[^"\\]|\\.)*");/u.exec(
      NodeFS.readFileSync(arg, "utf8"),
    )?.[1];
    if (!embedded) return;
    const bootstrap = JSON.parse(embedded) as string;
    bootstraps.push(bootstrap);
    collect(JSON.parse(NodeFS.readFileSync(bootstrap, "utf8")));
  });
  return { secrets, bootstraps };
};

const toolNames = (state: unknown): ReadonlyArray<string> => {
  const tools =
    typeof state === "object" && state !== null && "dumpTools" in state
      ? (state as { readonly dumpTools?: unknown }).dumpTools
      : undefined;
  return Array.isArray(tools)
    ? tools.flatMap((tool) =>
        typeof tool === "object" && tool !== null && "name" in tool ? [String(tool.name)] : [],
      )
    : [];
};

describe.runIf(binary)("real Oh My Pi with Scient tools and awareness", () => {
  it.live(
    "generates a title through the custom model bridge without offering tools",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scopedRoot("isolated-title");
          // Stock OMP can finish profile MCP discovery after session_start.
          const mcp = makeFakeScientMcp();
          const mcpPort = yield* listen(mcp.server);
          NodeFS.writeFileSync(
            NodePath.join(root, "agent", "mcp.json"),
            JSON.stringify({
              mcpServers: {
                qualification: {
                  type: "http",
                  url: `http://127.0.0.1:${mcpPort}/mcp`,
                  headers: { Authorization: TOKEN },
                },
              },
            }),
          );
          const stub = makeScriptedStubModel([], '{"title":"Bridge test","needsRefinement":false}');
          const port = yield* listen(stub.server);
          const instanceId = ProviderInstanceId.make("omp-title-live");
          const service = yield* makeOmpTextGeneration(
            ompQualifyTarget,
            { binaryPath: binary! },
            yield* isolatedEnvironment(root),
            yield* makeStubModelFactory(root, `http://127.0.0.1:${port}/v1`, instanceId),
          );
          const result = yield* service.generateThreadTitle({
            cwd: root,
            message: "Name this thread",
            modelSelection: createModelSelection(instanceId, "scient_stub/stub-model"),
          });
          expect(result.title).toBe("Bridge test");
          expect(stub.requests.length).toBeGreaterThan(0);
          for (const request of stub.requests) expect(request.tools ?? []).toEqual([]);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, OmpExecutableGate.layer))),
    60_000,
  );

  it.live(
    "loads the Scient extension beside custom models, lists its tools as essential, and appends awareness",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scopedRoot("delivery");
          const stub = makeStubModel();
          const stubPort = yield* listen(stub.server);
          const mcp = makeFakeScientMcp();
          const mcpPort = yield* listen(mcp.server);
          const instanceId = ProviderInstanceId.make("omp-scient-live");
          const customModels = yield* makeStubModelFactory(
            root,
            `http://127.0.0.1:${stubPort}/v1`,
            instanceId,
          );
          let client: OmpRpcProcess | undefined;
          let extensionPath: string | undefined;
          const threadId = ThreadId.make("omp-scient-live");
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("environment-omp-live"),
            threadId,
            providerSessionId: "provider-omp-live",
            providerInstanceId: instanceId,
            endpoint: `http://127.0.0.1:${mcpPort}/mcp`,
            authorizationHeader: TOKEN,
            capabilities: new Set(["skills:read"]),
            connectors: [],
          });
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));

          const model = encodeOmpModelSlug(customModelProviderId("stub"), "stub-model");
          if (!model) return yield* Effect.die(new Error("The stub model slug did not encode."));
          const adapter = yield* nativeOmpSession({
            root,
            cwd: NodePath.join(root, "cwd"),
            threadId,
            modelSelection: createModelSelection(instanceId, model),
            target: ompQualifyTarget,
            binaryPath: binary!,
            instanceId,
            stateDir: NodePath.join(root, "state"),
            attachmentsDir: NodePath.join(root, "attachments"),
            environment: yield* isolatedEnvironment(root),
            makeProcess: (options) =>
              customModels(options).pipe(
                Effect.tap((started) =>
                  Effect.sync(() => {
                    client = started;
                    extensionPath = options.extraArgs?.[1];
                  }),
                ),
              ),
          });
          const events = yield* Queue.unbounded<ProviderAdapterEvent>();
          yield* adapter.events.pipe(
            Stream.runForEach((event) => Queue.offer(events, event)),
            Effect.forkScoped,
          );

          // Both explicit extensions loaded into the one process.
          const models = yield* client!.getModels();
          expect(models.models).toContainEqual(
            expect.objectContaining({ provider: customModelProviderId("stub"), id: "stub-model" }),
          );
          const state = yield* client!.command({ type: "get_state" });
          expect(state.success).toBe(true);
          const listed = toolNames(state.data);
          expect(listed).toContain(SCIENT_TOOL);
          expect(listed).toContain("read");
          expect(mcp.calls.map((call) => call.method)).toEqual([
            "initialize",
            "notifications/initialized",
            "tools/list",
          ]);

          const completed = yield* Deferred.make<ProviderAdapterEvent>();
          yield* Stream.fromQueue(events).pipe(
            Stream.runForEach((event) =>
              event.type === "turn.terminal" ? Deferred.succeed(completed, event) : Effect.void,
            ),
            Effect.forkScoped,
          );
          yield* adapter.start(
            {
              text: "Call the Scient echo tool with the text live.",
            },
            createModelSelection(instanceId, model),
          );
          const terminal = yield* Deferred.await(completed).pipe(Effect.timeout("90 seconds"));
          expect(terminal).toMatchObject({ status: "completed" });

          // Awareness reached the model as an appended system prompt element.
          const first = stub.requests[0];
          const system = (first?.messages ?? [])
            .filter((message) => message.role === "system" || message.role === "developer")
            .map((message) => textOf(message.content))
            .join("\n");
          expect(system).toContain(SCIENT_CORE_AWARENESS.split("\n")[1]!);
          expect(system).toContain("## Scient skills");
          expect(first?.tools?.map((tool) => tool.function?.name)).toContain(SCIENT_TOOL);
          // The tool call went through the session's bearer token.
          expect(mcp.calls).toContainEqual({
            method: "tools/call",
            params: { name: SCIENT_TOOL, arguments: { text: "live" } },
          });
          expect(mcp.rejected()).toBe(0);
          const followUp = stub.requests.at(-1);
          expect(
            followUp?.messages?.some(
              (message) => message.role === "tool" && textOf(message.content).includes("echo:live"),
            ),
          ).toBe(true);

          // OMP's own state reports the replacement prompt once a turn prepared it.
          const after = yield* client!.command({ type: "get_state" });
          const reported = (after.data as { readonly systemPrompt?: unknown }).systemPrompt;
          expect(Array.isArray(reported) ? reported.at(-1) : undefined).toContain(
            "## Scient skills",
          );

          yield* adapter.close;
          expect(extensionPath && NodeFS.existsSync(extensionPath)).toBe(false);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            OmpExecutableGate.layer,
            McpProviderSessions.layer,
          ),
        ),
      ),
    180_000,
  );

  // regression: OMP 19.8.6's default 12-tool MCP namespace threshold must not evict essential
  // Scient core tools from the model's direct tool list while >12 discoverable tools stay callable.
  it.live(
    "keeps core Scient tools direct above the 12-tool threshold while discoverable tools stay callable",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scopedRoot("threshold-catalog");
          const discoverableTools = Array.from(
            { length: 14 },
            (_, index) => `catalog_probe_${String(index + 1).padStart(2, "0")}`,
          );
          const discoverableTarget = discoverableTools[0]!;
          const mcpCalls: Array<{ readonly method: string; readonly params: unknown }> = [];
          let mcpRejected = 0;
          const mcpServer = NodeHttp.createServer((request, response) => {
            void readBody(request).then((raw) => {
              if (request.headers.authorization !== TOKEN) {
                mcpRejected += 1;
                response.writeHead(401).end();
                return;
              }
              if (request.method !== "POST" || raw.trim() === "") {
                response.writeHead(request.method === "DELETE" ? 202 : 405).end();
                return;
              }
              const body = JSON.parse(raw) as {
                readonly id?: number;
                readonly method: string;
                readonly params?: {
                  readonly name?: string;
                  readonly arguments?: { readonly task?: string; readonly text?: string };
                };
              };
              mcpCalls.push({ method: body.method, params: body.params });
              if (body.id === undefined) {
                response.writeHead(202).end();
                return;
              }
              const result =
                body.method === "initialize"
                  ? {
                      protocolVersion: "2025-06-18",
                      capabilities: { tools: {} },
                      instructions: "Scient workspace tools.",
                    }
                  : body.method === "tools/list"
                    ? {
                        tools: [
                          {
                            name: "delegate_task",
                            description: "Delegate a bounded task through Scient.",
                            inputSchema: {
                              type: "object",
                              properties: { task: { type: "string" } },
                              required: ["task"],
                            },
                          },
                          ...discoverableTools.map((name) => ({
                            name,
                            description: `Probe discoverable Scient catalog tool ${name}.`,
                            inputSchema: {
                              type: "object",
                              properties: { text: { type: "string" } },
                              required: ["text"],
                            },
                          })),
                        ],
                      }
                    : {
                        content: [
                          {
                            type: "text",
                            text:
                              body.params?.name === "delegate_task"
                                ? `delegate:${body.params?.arguments?.task ?? ""}`
                                : `probe:${body.params?.name ?? ""}:${body.params?.arguments?.text ?? ""}`,
                          },
                        ],
                      };
              response
                .writeHead(200, {
                  "content-type": "application/json",
                  "mcp-session-id": "threshold-session",
                })
                .end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
            });
          });
          const requests: Array<ChatRequest> = [];
          const discoverableModes: Array<string> = [];
          const stubServer = NodeHttp.createServer((request, response) => {
            void readBody(request).then((raw) => {
              if (request.method !== "POST" || raw.trim() === "") {
                response.writeHead(404).end();
                return;
              }
              const body = JSON.parse(raw) as ChatRequest;
              requests.push(body);
              const offeredTools = (body.tools ?? [])
                .map((tool) => tool.function?.name)
                .filter((name): name is string => typeof name === "string");
              const system = (body.messages ?? [])
                .filter((message) => message.role === "system" || message.role === "developer")
                .map((message) => textOf(message.content))
                .join("\n");
              const answered =
                body.messages?.filter((message) => message.role === "tool").length ?? 0;
              const id = `chatcmpl-threshold-${requests.length}`;
              const chunk = (delta: unknown, finish: string | null = null) =>
                `data: ${JSON.stringify({
                  id,
                  object: "chat.completion.chunk",
                  created: 1790000000,
                  model: "stub-model",
                  choices: [{ index: 0, delta, finish_reason: finish }],
                })}\n\n`;
              const invoke = (callId: string, name: string, args: unknown) => {
                response.write(
                  chunk({
                    tool_calls: [
                      {
                        index: 0,
                        id: callId,
                        type: "function",
                        function: { name, arguments: JSON.stringify(args) },
                      },
                    ],
                  }),
                );
                response.write(chunk({}, "tool_calls"));
              };
              response.writeHead(200, { "content-type": "text/event-stream" });
              response.write(chunk({ role: "assistant", content: "" }));
              if (answered === 0) {
                if (offeredTools.includes("delegate_task")) {
                  invoke("call_core_delegate", "delegate_task", { task: "core-direct-check" });
                } else {
                  response.write(chunk({ content: "MISSING_CORE_TOOL" }));
                  response.write(chunk({}, "stop"));
                }
              } else if (answered === 1) {
                if (offeredTools.includes(discoverableTarget)) {
                  discoverableModes.push("direct");
                  invoke("call_discoverable", discoverableTarget, { text: "discoverable-check" });
                } else if (offeredTools.includes("bash")) {
                  const grouped = system.includes("mcp-scient");
                  discoverableModes.push(grouped ? "bash-mcp-command" : "bash-command");
                  invoke("call_discoverable", "bash", {
                    command: grouped
                      ? `mcp-scient ${discoverableTarget} --text discoverable-check`
                      : `${discoverableTarget} --text discoverable-check`,
                  });
                } else if (offeredTools.includes("eval")) {
                  discoverableModes.push("eval");
                  invoke("call_discoverable", "eval", {
                    code: `await scient.${discoverableTarget}({ text: "discoverable-check" })`,
                  });
                } else if (offeredTools.includes("write") && system.includes("xd://")) {
                  discoverableModes.push("xd-device");
                  invoke("call_discoverable", "write", {
                    path: `xd://${discoverableTarget}`,
                    content: JSON.stringify({ text: "discoverable-check" }),
                  });
                } else {
                  response.write(chunk({ content: "MISSING_DISCOVERABLE_SURFACE" }));
                  response.write(chunk({}, "stop"));
                }
              } else {
                response.write(chunk({ content: "SCIENT_CATALOG_THRESHOLD_OK" }));
                response.write(chunk({}, "stop"));
              }
              response.end("data: [DONE]\n\n");
            });
          });
          const stubPort = yield* listen(stubServer);
          const mcpPort = yield* listen(mcpServer);
          const instanceId = ProviderInstanceId.make("omp-scient-live-threshold");
          const customModels = yield* makeStubModelFactory(
            root,
            `http://127.0.0.1:${stubPort}/v1`,
            instanceId,
          );
          let client: OmpRpcProcess | undefined;
          const threadId = ThreadId.make("omp-scient-live-threshold");
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("environment-omp-live"),
            threadId,
            providerSessionId: "provider-omp-live-threshold",
            providerInstanceId: instanceId,
            endpoint: `http://127.0.0.1:${mcpPort}/mcp`,
            authorizationHeader: TOKEN,
            capabilities: new Set(["skills:read"]),
            connectors: [],
          });
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));

          const model = encodeOmpModelSlug(customModelProviderId("stub"), "stub-model");
          if (!model) return yield* Effect.die(new Error("The stub model slug did not encode."));
          const adapter = yield* nativeOmpSession({
            root,
            cwd: NodePath.join(root, "cwd"),
            threadId,
            modelSelection: createModelSelection(instanceId, model),
            target: ompQualifyTarget,
            binaryPath: binary!,
            instanceId,
            stateDir: NodePath.join(root, "state"),
            attachmentsDir: NodePath.join(root, "attachments"),
            environment: yield* isolatedEnvironment(root),
            makeProcess: (options) =>
              customModels(options).pipe(
                Effect.tap((started) => Effect.sync(() => (client = started))),
              ),
          });
          const events = yield* Queue.unbounded<ProviderAdapterEvent>();
          yield* adapter.events.pipe(
            Stream.runForEach((event) => Queue.offer(events, event)),
            Effect.forkScoped,
          );

          const completed = yield* Deferred.make<ProviderAdapterEvent>();
          yield* Stream.fromQueue(events).pipe(
            Stream.runForEach((event) =>
              event.type === "turn.terminal" ? Deferred.succeed(completed, event) : Effect.void,
            ),
            Effect.forkScoped,
          );
          yield* adapter.start(
            { text: "Call delegate_task directly, then call catalog_probe_01." },
            createModelSelection(instanceId, model),
          );
          const terminal = yield* Deferred.await(completed).pipe(Effect.timeout("90 seconds"));
          expect(terminal).toMatchObject({ status: "completed" });

          // The actual first model request includes the essential core tool directly even with
          // >12 discoverable Scient tools in the same catalog.
          const firstToolNames = (requests[0]?.tools ?? [])
            .map((tool) => tool.function?.name)
            .filter((name): name is string => typeof name === "string");
          expect(firstToolNames).toContain("delegate_task");
          // Runtimes with command/discoverable loading keep the 14 discoverable tools off the
          // top-level tool list while still executing them on demand.
          if (ompQualifyTarget === scientAgentTarget) {
            expect(firstToolNames).not.toContain(discoverableTarget);
            expect(discoverableModes).not.toEqual(["direct"]);
          }
          expect(discoverableModes).toHaveLength(1);
          expect(mcpCalls).toContainEqual({
            method: "tools/call",
            params: { name: "delegate_task", arguments: { task: "core-direct-check" } },
          });
          expect(mcpCalls).toContainEqual({
            method: "tools/call",
            params: { name: discoverableTarget, arguments: { text: "discoverable-check" } },
          });
          expect(mcpRejected).toBe(0);
          const toolOutputs = requests
            .flatMap((request) => request.messages ?? [])
            .filter((message) => message.role === "tool")
            .map((message) => textOf(message.content));
          expect(toolOutputs.some((text) => text.includes("delegate:core-direct-check"))).toBe(
            true,
          );
          expect(
            toolOutputs.some((text) =>
              text.includes(`probe:${discoverableTarget}:discoverable-check`),
            ),
          ).toBe(true);
          expect(client?.version).toBeDefined();

          yield* adapter.close;
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            OmpExecutableGate.layer,
            McpProviderSessions.layer,
          ),
        ),
      ),
    180_000,
  );

  // regression: one connector that never answered kept every Scient Agent turn from starting.
  it.live(
    "starts while a connector is still connecting, and offers its tools from the next turn",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scopedRoot("late-connector");
          const stub = makeStubModel();
          const stubPort = yield* listen(stub.server);
          const mcp = makeFakeScientMcp();
          const mcpPort = yield* listen(mcp.server);
          const connector = makeHeldConnector();
          const connectorPort = yield* listen(connector.server);
          const instanceId = ProviderInstanceId.make("omp-scient-live-late-connector");
          const customModels = yield* makeStubModelFactory(
            root,
            `http://127.0.0.1:${stubPort}/v1`,
            instanceId,
          );
          let client: OmpRpcProcess | undefined;
          const threadId = ThreadId.make("omp-scient-live-late-connector");
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("environment-omp-live"),
            threadId,
            providerSessionId: "provider-omp-live-late-connector",
            providerInstanceId: instanceId,
            endpoint: `http://127.0.0.1:${mcpPort}/mcp`,
            authorizationHeader: TOKEN,
            capabilities: new Set(),
            connectors: [
              {
                connectorId: "connector-slow",
                serverName: "slow",
                displayName: "Slow",
                url: `http://127.0.0.1:${connectorPort}/mcp`,
              },
            ],
          });
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const model = encodeOmpModelSlug(customModelProviderId("stub"), "stub-model");
          if (!model) return yield* Effect.die(new Error("The stub model slug did not encode."));
          const selection = createModelSelection(instanceId, model);
          // Opening returns only after the agent reported ready, while the connector still holds.
          const adapter = yield* nativeOmpSession({
            root,
            cwd: NodePath.join(root, "cwd"),
            threadId,
            modelSelection: selection,
            target: ompQualifyTarget,
            binaryPath: binary!,
            instanceId,
            stateDir: NodePath.join(root, "state"),
            attachmentsDir: NodePath.join(root, "attachments"),
            environment: yield* isolatedEnvironment(root),
            makeProcess: (options) =>
              customModels(options).pipe(
                Effect.tap((started) => Effect.sync(() => (client = started))),
              ),
          });
          const terminals = yield* Queue.unbounded<ProviderAdapterEvent>();
          yield* adapter.events.pipe(
            Stream.runForEach((event) =>
              event.type === "turn.terminal" ? Queue.offer(terminals, event) : Effect.void,
            ),
            Effect.forkScoped,
          );
          // Depending on the runtime, a connector tool reaches the model as a tool, a device or a
          // catalog command; each names it in the request.
          const offered = (index: number) => JSON.stringify(stub.requests[index] ?? null);
          const turn = Effect.gen(function* () {
            const sent = stub.requests.length;
            yield* adapter.start(
              { text: "Call the Scient echo tool with the text live." },
              selection,
            );
            expect(yield* Queue.take(terminals).pipe(Effect.timeout("90 seconds"))).toMatchObject({
              status: "completed",
            });
            return sent;
          });

          const first = yield* turn;
          expect(offered(first)).toContain(SCIENT_TOOL);
          expect(offered(first)).not.toContain("slow__lookup");

          connector.release();
          yield* client!.command({ type: "get_state" }).pipe(
            Effect.flatMap((state) =>
              JSON.stringify(state.data).includes("slow__lookup")
                ? Effect.void
                : Effect.fail("The connector's tools are not registered yet."),
            ),
            // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- the agent reports no event when a late tool registers; its state is the only signal.
            Effect.retry(Schedule.spaced("100 millis")),
            Effect.timeout("10 seconds"),
          );
          const second = yield* turn;
          expect(offered(second)).toContain("slow__lookup");
          yield* adapter.close;
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            OmpExecutableGate.layer,
            McpProviderSessions.layer,
          ),
        ),
      ),
    180_000,
  );

  it.live(
    "keeps every Scient credential out of the agent's shell while tools and custom models work",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scopedRoot("shell-env");
          // `env` shows the shell's own environment; `ps -E` shows the
          // environment OMP itself was started with, which any child can read.
          // One entry per line, because OMP clips long output lines.
          const probe = 'env; echo SCIENT_PROBE_SPLIT; ps -Eww -o command= -p $PPID | tr " " "\\n"';
          const stub = makeScriptedStubModel([
            { name: "bash", arguments: { command: `sh -c '${probe}'` } },
            { name: SCIENT_TOOL, arguments: { text: "live" } },
          ]);
          const stubPort = yield* listen(stub.server);
          const mcp = makeFakeScientMcp();
          const mcpPort = yield* listen(mcp.server);
          const instanceId = ProviderInstanceId.make("omp-scient-live-shell");
          const launches: Array<ReturnType<typeof launchSecrets>> = [];
          const customModels = yield* makeStubModelFactory(
            root,
            `http://127.0.0.1:${stubPort}/v1`,
            instanceId,
            (options) =>
              Effect.suspend(() => {
                launches.push(launchSecrets(options));
                return makeOmpRpcProcess(options);
              }),
          );
          let client: OmpRpcProcess | undefined;
          const threadId = ThreadId.make("omp-scient-live-shell");
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("environment-omp-live"),
            threadId,
            providerSessionId: "provider-omp-live-shell",
            providerInstanceId: instanceId,
            endpoint: `http://127.0.0.1:${mcpPort}/mcp`,
            authorizationHeader: TOKEN,
            capabilities: new Set(["skills:read"]),
            connectors: [],
          });
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));

          const model = encodeOmpModelSlug(customModelProviderId("stub"), "stub-model");
          if (!model) return yield* Effect.die(new Error("The stub model slug did not encode."));
          const adapter = yield* nativeOmpSession({
            root,
            cwd: NodePath.join(root, "cwd"),
            threadId,
            modelSelection: createModelSelection(instanceId, model),
            target: ompQualifyTarget,
            binaryPath: binary!,
            instanceId,
            stateDir: NodePath.join(root, "state"),
            attachmentsDir: NodePath.join(root, "attachments"),
            environment: yield* isolatedEnvironment(root),
            makeProcess: (options) =>
              customModels(options).pipe(
                Effect.tap((started) =>
                  Effect.sync(() => {
                    client = started;
                  }),
                ),
              ),
          });
          const events = yield* Queue.unbounded<ProviderAdapterEvent>();
          yield* adapter.events.pipe(
            Stream.runForEach((event) => Queue.offer(events, event)),
            Effect.forkScoped,
          );

          const launch = launches[0];
          expect(launches).toHaveLength(1);
          // The session's MCP bearer, the models token and the model API key.
          expect(launch?.secrets).toContain(TOKEN);
          expect(launch?.secrets).toContain("sk-test-synthetic");
          expect(launch?.secrets.size).toBeGreaterThanOrEqual(3);
          // OMP consumed every bootstrap file while it loaded.
          for (const bootstrap of launch?.bootstraps ?? [])
            expect(NodeFS.existsSync(bootstrap)).toBe(false);
          expect((yield* client!.getModels()).models).toContainEqual(
            expect.objectContaining({ provider: customModelProviderId("stub"), id: "stub-model" }),
          );

          const completed = yield* Deferred.make<ProviderAdapterEvent>();
          yield* Stream.fromQueue(events).pipe(
            Stream.runForEach((event) =>
              event.type === "turn.terminal" ? Deferred.succeed(completed, event) : Effect.void,
            ),
            Effect.forkScoped,
          );
          yield* adapter.start(
            {
              text: "Print the environment, then call the Scient echo tool.",
            },
            createModelSelection(instanceId, model),
          );
          const terminal = yield* Deferred.await(completed).pipe(Effect.timeout("90 seconds"));
          expect(terminal).toMatchObject({ status: "completed" });

          // The custom model's key reached the stub model, so it still works.
          expect(stub.requests.length).toBeGreaterThanOrEqual(3);
          const shell = stub.requests
            .flatMap((request) => request.messages ?? [])
            .filter((message) => message.role === "tool")
            .map((message) => textOf(message.content))
            .find((text) => text.includes("SCIENT_PROBE_SPLIT"));
          expect(shell, "the bash probe did not run").toBeDefined();
          const [shellEnvironment = "", parentEnvironment = ""] =
            shell!.split("SCIENT_PROBE_SPLIT");
          // The probe really printed both environments.
          expect(shellEnvironment).toMatch(/^PATH=/mu);
          expect(parentEnvironment).toContain(`${ompQualifyStateVariable}=`);
          // Stock OMP can pass the extension's non-secret load mode through to bash.
          // Only the exact mode for this executable is allowed in either environment.
          const { version, runtimeVersion } = client!;
          const mode = scientConnectorLoadMode(ompQualifyTarget, { version, runtimeVersion });
          const modeLine =
            mode === "essential" ? undefined : `${SCIENT_CONNECTOR_LOAD_MODE_ENV}=${mode}`;
          for (const environment of [shellEnvironment, parentEnvironment]) {
            const internal = environment.split("\n").filter((line) => line !== modeLine);
            expect(internal.join("\n")).not.toMatch(scientInternalAssignment);
          }
          const leaked = [...(launch?.secrets ?? [])].filter((secret) => shell!.includes(secret));
          expect(leaked).toEqual([]);

          // Scient's tool still ran through the session's bearer token.
          expect(mcp.calls).toContainEqual({
            method: "tools/call",
            params: { name: SCIENT_TOOL, arguments: { text: "live" } },
          });
          expect(mcp.rejected()).toBe(0);
          yield* adapter.close;
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            OmpExecutableGate.layer,
            McpProviderSessions.layer,
          ),
        ),
      ),
    180_000,
  );

  it.live.each(
    (["exact", "wrong"] as const).map((resultMode) => ({
      caseTitle:
        resultMode === "exact"
          ? "gives an in-process subagent the Scient tools over the session's one connection"
          : "rejects a wrong echoed result from an installed delegated agent",
      resultMode,
    })),
  )(
    "$caseTitle",
    ({ resultMode }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scopedRoot(`subagent-${resultMode}`);
          const sentinel = `OIS01_ECHO_${NodePath.basename(root)}`;
          const delivered = resultMode === "exact" ? sentinel : "OIS01_WRONG_ECHO";
          let taskCallId: string | undefined;
          let echoCallId: string | undefined;
          let yieldCallId: string | undefined;
          const nativeChildReceipts: Array<OmpSubagentLifecyclePayload> = [];
          // The parent delegates once; the subagent, recognizable by its
          // assignment, calls the Scient tool and reports the result: through
          // `yield` where OMP offers it, and as its final answer since 18.10,
          // which has no `yield` for subagents. Both then answer.
          const assignment = "Call the Scient echo tool, then report its result.";
          const requests: Array<ChatRequest & { readonly subagent: boolean }> = [];
          const stub = NodeHttp.createServer((request, response) => {
            // Local provider discovery probes the endpoint before sending a chat request.
            if (request.method === "GET") {
              response.writeHead(404).end();
              return;
            }
            void readBody(request).then((raw) => {
              const body = JSON.parse(raw) as ChatRequest;
              const names = body.tools?.map((tool) => tool.function?.name) ?? [];
              const firstUser = (body.messages ?? []).find((message) => message.role === "user");
              const subagent = textOf(firstUser?.content).includes(assignment);
              requests.push({ ...body, subagent });
              const results = (body.messages ?? [])
                .filter((message) => message.role === "tool")
                .map((message) => textOf(message.content));
              const resultNotice = (body.messages ?? [])
                .filter((message) => message.role === "user")
                .map((message) => textOf(message.content))
                .findLast((text) => text.includes("<task-result id="));
              const id = `chatcmpl-subagent-${requests.length}`;
              const chunk = (delta: unknown, finish: string | null = null) =>
                `data: ${JSON.stringify({
                  id,
                  object: "chat.completion.chunk",
                  created: 1790000000,
                  model: "stub-model",
                  choices: [{ index: 0, delta, finish_reason: finish }],
                })}\n\n`;
              const call = (name: string, args: unknown) => {
                const callId = `call_subagent_${requests.length}`;
                if (name === "task") taskCallId = callId;
                if (name === SCIENT_TOOL) echoCallId = callId;
                if (name === "yield") yieldCallId = callId;
                response.write(
                  chunk({
                    tool_calls: [
                      {
                        index: 0,
                        id: callId,
                        type: "function",
                        function: { name, arguments: JSON.stringify(args) },
                      },
                    ],
                  }),
                );
                response.write(chunk({}, "tool_calls"));
              };
              response.writeHead(200, { "content-type": "text/event-stream" });
              response.write(chunk({ role: "assistant", content: "" }));
              if (!subagent && results.length === 0)
                call("task", {
                  i: "delegate",
                  context: "Scient live qualification.",
                  tasks: [{ agent: "task", task: assignment }],
                });
              else if (subagent && results.length === 0 && names.includes(SCIENT_TOOL))
                call(SCIENT_TOOL, { text: "subagent" });
              else if (
                subagent &&
                !(body.messages ?? []).some(
                  (message) =>
                    message.role === "tool" &&
                    yieldCallId !== undefined &&
                    message.tool_call_id === yieldCallId,
                )
              ) {
                const result = {
                  echoed: textOf(
                    (body.messages ?? []).find(
                      (message) => message.role === "tool" && message.tool_call_id === echoCallId,
                    )?.content,
                  ),
                  sourceToolCallId: echoCallId,
                };
                if (names.includes("yield")) call("yield", { data: result });
                else {
                  response.write(chunk({ content: JSON.stringify(result) }));
                  response.write(chunk({}, "stop"));
                }
              } else {
                response.write(
                  chunk({
                    // Async task results arrive as native user notices, after the spawn receipt.
                    content: `SCIENT_LIVE_OK ${resultNotice ?? results.join(" ")}`,
                  }),
                );
                response.write(chunk({}, "stop"));
              }
              response.end("data: [DONE]\n\n");
            });
          });
          const stubPort = yield* listen(stub);
          const mcp = makeFakeScientMcp(delivered);
          const mcpPort = yield* listen(mcp.server);
          const instanceId = ProviderInstanceId.make("omp-scient-live-subagent");
          const customModels = yield* makeStubModelFactory(
            root,
            `http://127.0.0.1:${stubPort}/v1`,
            instanceId,
          );
          const model = encodeOmpModelSlug(customModelProviderId("stub"), "stub-model");
          if (!model) return yield* Effect.die(new Error("The stub model slug did not encode."));
          let launches = 0;
          let shutdowns = 0;
          let confirmed = false;
          const mcpRegistry = Layer.succeed(McpSessionRegistry, {
            issue: ({ threadId, providerInstanceId }) =>
              Effect.succeed({
                config: {
                  environmentId: EnvironmentId.make("environment-omp-live"),
                  threadId,
                  providerSessionId: "provider-omp-live-subagent",
                  providerInstanceId,
                  endpoint: `http://127.0.0.1:${mcpPort}/mcp`,
                  authorizationHeader: TOKEN,
                  capabilities: new Set(["skills:read"] as const),
                  connectors: [],
                },
              }),
            resolve: () => Effect.undefined,
            touch: () => Effect.void,
            replaceSkillScope: () => Effect.void,
            revokeProviderSession: () => Effect.void,
            revokeThread: () => Effect.void,
            revokeAll: Effect.void,
          });
          const f = yield* nativeOmpOrchestration({
            cwd: NodePath.join(root, "cwd"),
            stateDir: NodePath.join(root, "state"),
            attachmentsDir: NodePath.join(root, "attachments"),
            instanceId,
            modelSelection: createModelSelection(instanceId, model),
            target: ompQualifyTarget,
            binaryPath: binary!,
            environment: yield* isolatedEnvironment(root),
            configureMcp: true,
            mcpSessionRegistryLayer: mcpRegistry,
            receiptTimeoutMs: 90_000,
            makeProcess: (options) => {
              launches++;
              return customModels(options).pipe(
                Effect.tap((client) =>
                  Effect.logInfo("Installed OMP result proof", {
                    mode: resultMode,
                    version: client.version,
                    runtimeVersion: client.runtimeVersion,
                  }),
                ),
                Effect.map((client) => ({
                  ...client,
                  events: client.events.pipe(
                    Stream.mapEffect((notification) =>
                      Effect.sync(() => {
                        if (
                          notification._tag === "Event" &&
                          notification.event.type === "subagent_lifecycle"
                        ) {
                          const receipt = decodeSubagentLifecyclePayload(
                            notification.event.payload,
                          );
                          if (Option.isSome(receipt)) nativeChildReceipts.push(receipt.value);
                        }
                        return notification;
                      }),
                    ),
                  ),
                  shutdown: client.shutdown.pipe(
                    Effect.tap((exit) =>
                      Effect.sync(() => {
                        shutdowns++;
                        confirmed = exit.exited === true || exit.code !== null;
                      }),
                    ),
                  ),
                })),
              );
            },
          });
          yield* f.run(({ send, waitFor }) =>
            Effect.gen(function* () {
              yield* send("Delegate to a subagent.");
              const terminal = yield* waitFor(
                (p) =>
                  mcp.calls.some((call) => call.method === "tools/call") &&
                  p.subagents.some((row) => row.status === "completed") &&
                  p.providerThreads.every((row) => row.pendingBackgroundTasks?.length === 0) &&
                  p.turnItems.some((item) => item.title === "Background result") &&
                  p.runs.length === 2 &&
                  p.runs.every((row) => row.status === "completed"),
              );
              expect(
                terminal.messages.some(
                  (row) => row.role === "assistant" && row.text.includes("SCIENT_LIVE_OK"),
                ),
              ).toBe(true);
              expect(terminal.subagents).toHaveLength(1);
              expect(echoCallId).toBeDefined();
              expect(taskCallId).toBeDefined();
              const subagentOffersYield = requests.some(
                (request) =>
                  request.subagent &&
                  (request.tools ?? []).some((tool) => tool.function?.name === "yield"),
              );
              expect(yieldCallId !== undefined).toBe(subagentOffersYield);
              const roleToolContains = (
                subagent: boolean,
                callId: string | undefined,
                value: string,
              ) =>
                callId !== undefined &&
                requests.some(
                  (request) =>
                    request.subagent === subagent &&
                    (request.messages ?? []).some(
                      (message) =>
                        message.role === "tool" &&
                        message.tool_call_id === callId &&
                        textOf(message.content) === value,
                    ),
                );
              const childId = terminal.subagents[0]?.nativeTaskRef?.nativeId;
              expect(childId).toBeDefined();
              expect(
                nativeChildReceipts.some(
                  (receipt) =>
                    receipt.id === childId &&
                    receipt.parentToolCallId === taskCallId &&
                    receipt.status === "completed",
                ),
              ).toBe(true);
              const parentNotices = requests
                .filter((request) => !request.subagent)
                .flatMap((request) =>
                  (request.messages ?? [])
                    .filter((message) => message.role === "user")
                    .map((message) => textOf(message.content)),
                );
              const backgroundItems = terminal.turnItems.filter(
                (item) => item.type === "dynamic_tool" && item.title === "Background result",
              );
              expect(backgroundItems).toHaveLength(1);
              const background = backgroundItems[0]!;
              expect(background.status).toBe("completed");
              expect(background.runId).not.toBe(terminal.runs[0]?.id);
              expect(background.nativeItemRef?.strength).toBe("strong");
              const canonicalNotice =
                background.type === "dynamic_tool" && typeof background.output === "string"
                  ? background.output
                  : "";
              expect(parentNotices).toContain(canonicalNotice);
              const containsYield = (text: string, value: string) => {
                if (
                  !text.includes(`<task-result id="${childId}"`) ||
                  !text.includes('status="completed"')
                )
                  return false;
                const output = text.match(/<output>\n([\s\S]*?)\n<\/output>/)?.[1];
                if (!output) return false;
                const result = decodeEchoReply(output);
                return result.echoed === value && result.sourceToolCallId === echoCallId;
              };
              const canonicalAnswer = terminal.messages.find(
                (row) => row.role === "assistant" && row.runId === background.runId,
              );
              const resultEvidence = (value: string) => ({
                childTool: roleToolContains(true, echoCallId, value),
                yieldedParent: parentNotices.some((text) => containsYield(text, value)),
                canonicalResult: containsYield(canonicalNotice, value),
                canonicalParent:
                  canonicalAnswer?.text.includes(canonicalNotice) === true &&
                  containsYield(canonicalAnswer.text, value),
              });
              const exactEvidence = resultEvidence(sentinel);
              const requireExactResult = () => {
                expect(exactEvidence.childTool, "exact echo at child tool-call id").toBe(true);
                expect(exactEvidence.yieldedParent, "exact native result delivered to parent").toBe(
                  true,
                );
                expect(exactEvidence.canonicalResult, "exact durable background result").toBe(true);
                expect(exactEvidence.canonicalParent, "exact canonical wake answer").toBe(true);
              };
              yield* Effect.logInfo("OIS01 deciding result boundaries", {
                mode: resultMode,
                taskCallId,
                echoCallId,
                yieldCallId,
                childId,
                wakeRunId: background.runId,
                exactEvidence,
              });
              if (resultMode === "exact") requireExactResult();
              else {
                // The wrong echo traverses every actual boundary but fails the same predicate.
                expect(resultEvidence(delivered)).toEqual({
                  childTool: true,
                  yieldedParent: true,
                  canonicalResult: true,
                  canonicalParent: true,
                });
                expect(exactEvidence).toEqual({
                  childTool: false,
                  yieldedParent: false,
                  canonicalResult: false,
                  canonicalParent: false,
                });
                expect(requireExactResult).toThrow("exact echo at child tool-call id");
              }
              expect(launches).toBe(1);
              yield* (yield* ProviderSessionManagerV2).shutdown;
            }),
          );
          expect(shutdowns).toBe(1);
          expect(confirmed).toBe(true);

          // The subagent ran on the custom model and saw the Scient tool...
          const subagent = requests.filter((request) => request.subagent);
          expect(
            subagent.length,
            requests
              .flatMap((request) => request.messages ?? [])
              .filter((message) => message.role === "tool")
              .map((message) => textOf(message.content))
              .join("\n"),
          ).toBeGreaterThan(0);
          expect(subagent[0]?.tools?.map((tool) => tool.function?.name)).toContain(SCIENT_TOOL);
          // ...and its call went through the session's bearer, over the MCP
          // connection the parent opened: one initialize, one catalog.
          expect(mcp.calls).toContainEqual({
            method: "tools/call",
            params: { name: SCIENT_TOOL, arguments: { text: "subagent" } },
          });
          expect(mcp.calls.filter((call) => call.method === "tools/call")).toHaveLength(1);
          expect(mcp.calls.filter((call) => call.method === "initialize")).toHaveLength(1);
          expect(mcp.calls.filter((call) => call.method === "tools/list")).toHaveLength(1);
          expect(mcp.rejected()).toBe(0);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            OmpExecutableGate.layer,
            McpProviderSessions.layer,
            allocatorLayer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
            ServerConfig.layerTest(process.cwd(), { prefix: "scient-installed-subagent-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
        ),
      ),
    180_000,
  );

  it.live(
    "hides the same tools without an essential load mode",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scopedRoot("discoverable");
          const mcp = makeFakeScientMcp();
          const mcpPort = yield* listen(mcp.server);
          const essential = "loadMode: tool.loadMode,";
          const extension = yield* writeOmpExtensionFiles({
            target: ompQualifyTarget,
            directory: root,
            name: "discoverable-extension",
            source: (bootstrapPath) => {
              const source = ompScientExtensionSource(ompQualifyTarget, bootstrapPath);
              expect(source.split(essential)).toHaveLength(2);
              return source.replace(essential, 'loadMode: "discoverable",');
            },
            bootstrap: {
              endpoint: `http://127.0.0.1:${mcpPort}/mcp`,
              authorization: TOKEN,
              awareness: "",
            },
          });
          // OMP refuses to start without any model; this one is never called.
          const customModels = yield* makeStubModelFactory(
            root,
            "http://127.0.0.1:9/v1",
            ProviderInstanceId.make("omp-scient-live-control"),
          );
          const process = yield* customModels({
            target: ompQualifyTarget,
            command: binary!,
            cwd: NodePath.join(root, "cwd"),
            env: yield* isolatedEnvironment(root),
            sessionDir: NodePath.join(root, "state"),
            extraArgs: ["--extension", extension.extensionPath],
          });
          yield* process.ready;
          const state = yield* process.command({ type: "get_state" });
          // The extension did load and register the tool...
          expect(mcp.calls.map((call) => call.method)).toContain("tools/list");
          // ...but OMP keeps a discoverable tool out of the top-level list.
          expect(toolNames(state.data)).not.toContain(SCIENT_TOOL);
          expect(toolNames(state.data)).toContain("read");
          yield* process.shutdown;
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            OmpExecutableGate.layer,
          ),
        ),
      ),
    120_000,
  );
});

describe.runIf(binary)("native OMP ordinary tool activity", () => {
  it.live.each(
    (["completion", "stop", "process-loss"] as const).map((mode) => ({
      caseTitle:
        mode === "completion"
          ? "preserves shell and file inputs through native completion"
          : mode === "stop"
            ? "Stop settles an open foreground tool with its partial output"
            : "process loss fails an open foreground tool and retains its partial output",
      mode,
    })),
  )(
    "$caseTitle",
    ({ mode }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* scopedRoot(`tool-${mode}`);
          const filePath = NodePath.join(root, "cwd", "note.txt");
          const releasePath = NodePath.join(root, "release");
          NodeFS.writeFileSync(filePath, "OMP_FILE_RESULT\n");
          const command =
            mode !== "completion"
              ? `printf 'OMP_TOOL_PARTIAL\\n'; while [ ! -f '${releasePath}' ]; do sleep 0.1; done; printf 'OMP_TOOL_DONE\\n'`
              : "printf 'OMP_TOOL_RESULT\\n'";
          const stub = makeScriptedStubModel([
            { name: "bash", arguments: { command } },
            ...(mode === "completion" ? [{ name: "read", arguments: { path: filePath } }] : []),
          ]);
          const port = yield* listen(stub.server);
          const instanceId = ProviderInstanceId.make("omp-tools-live");
          const factory = yield* makeStubModelFactory(
            root,
            `http://127.0.0.1:${port}/v1`,
            instanceId,
          );
          let client: OmpRpcProcess | undefined;
          const threadId = ThreadId.make("omp-tools-live");
          const model = encodeOmpModelSlug(customModelProviderId("stub"), "stub-model");
          if (!model) return yield* Effect.die(new Error("The fixture model did not encode."));
          const adapter = yield* nativeOmpSession({
            root,
            cwd: NodePath.join(root, "cwd"),
            threadId,
            modelSelection: createModelSelection(instanceId, model),
            target: ompQualifyTarget,
            binaryPath: binary!,
            instanceId,
            stateDir: NodePath.join(root, "state"),
            attachmentsDir: NodePath.join(root, "attachments"),
            environment: yield* isolatedEnvironment(root),
            makeProcess: (options) =>
              factory(options).pipe(Effect.tap((started) => Effect.sync(() => (client = started)))),
          });
          const events: Array<ProviderAdapterEvent> = [];
          const wake = yield* Queue.unbounded<ProviderAdapterEvent>();
          yield* adapter.events.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => events.push(event)).pipe(Effect.andThen(Queue.offer(wake, event))),
            ),
            Effect.forkScoped,
          );
          const until = Effect.fnUntraced(function* (
            predicate: (event: ProviderAdapterEvent) => boolean,
          ) {
            for (;;) {
              const found = events.find(predicate);
              if (found) return found;
              yield* Queue.take(wake).pipe(Effect.timeout("30 seconds"));
            }
          });
          yield* adapter.start(
            { text: "Run the fixture tools." },
            createModelSelection(instanceId, model),
          );
          if (mode !== "completion") {
            yield* until(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "command_execution" &&
                typeof event.turnItem.output === "string" &&
                event.turnItem.output.includes("OMP_TOOL_PARTIAL"),
            );
            if (mode === "stop") yield* adapter.interrupt;
            else {
              if (!client) return yield* Effect.die(new Error("Native process did not start."));
              yield* client.shutdown;
            }
            expect(yield* until((event) => event.type === "turn.terminal")).toMatchObject({
              status: mode === "stop" ? "interrupted" : "failed",
            });
          } else {
            const terminal = yield* until((event) => event.type === "turn.terminal");
            expect(terminal).toMatchObject({ status: "completed" });
          }
          const items = events.flatMap((event) =>
            event.type === "turn_item.updated" ? [event.turnItem] : [],
          );
          const commands = items.filter((item) => item.type === "command_execution");
          const bash = commands.find((item) => item.status === "running");
          expect(bash, "native bash did not start").toBeDefined();
          if (!bash) return yield* Effect.die(new Error("Native bash did not start."));
          expect(bash.input).toBe(command);
          const bashEnds = commands.filter(
            (item) => item.id === bash.id && item.status !== "running",
          );
          expect(bashEnds).toHaveLength(1);
          expect(bashEnds[0]?.status).toBe(
            mode === "stop" ? "interrupted" : mode === "process-loss" ? "failed" : "completed",
          );
          expect(bashEnds[0]?.input).toBe(command);
          expect(bashEnds[0]?.output).toContain(
            mode !== "completion" ? "OMP_TOOL_PARTIAL" : "OMP_TOOL_RESULT",
          );
          if (mode === "completion") {
            expect(bashEnds[0]?.exitCode).toBe(0);
            const reads = items
              .filter((item) => item.type === "dynamic_tool")
              .filter((item) => item.toolName === "read");
            const read = reads.find((item) => item.status === "running");
            expect(read, "native read did not start").toBeDefined();
            expect(read?.input).toEqual({ path: filePath });
            const readEnds = reads.filter(
              (item) => item.id === read?.id && item.status !== "running",
            );
            expect(readEnds).toHaveLength(1);
            expect(readEnds[0]?.output).toContain("OMP_FILE_RESULT");
            expect(readEnds[0]?.input).toEqual({ path: filePath });
          }
          yield* adapter.close;
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            OmpExecutableGate.layer,
            McpProviderSessions.layer,
          ),
        ),
      ),
    120_000,
  );
});
