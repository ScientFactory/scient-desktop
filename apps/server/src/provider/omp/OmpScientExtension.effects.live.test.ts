// @effect-diagnostics nodeBuiltinImport:off
/**
 * Opt-in integration test against a real pinned Scient Agent (v0.2.1+) binary.
 * Set SCIENT_AGENT_QUALIFY_BINARY=/path/to/scient-agent to run; skipped otherwise.
 */
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as OmpExecutableGate from "./OmpExecutableGate.ts";
import { makeOmpRpcProcess } from "./OmpRpcProcess.ts";
import { ompScientExtensionSource } from "./OmpScientExtension.ts";
import { scientAgentProcessEnvironment, scientAgentTarget } from "../scient/ScientAgentTarget.ts";

const scientAgentBinary = process.env.SCIENT_AGENT_QUALIFY_BINARY || undefined;
const binary = scientAgentBinary ?? "";

const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, OmpExecutableGate.layer);

interface StubToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

const startHttpServer = (
  handler: (
    req: NodeHttp.IncomingMessage,
    body: string,
    res: NodeHttp.ServerResponse,
  ) => Promise<void> | void,
) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ readonly server: NodeHttp.Server; readonly baseUrl: string }>(
          (resolve, reject) => {
            const server = NodeHttp.createServer((req, res) => {
              const chunks: Buffer[] = [];
              req.on("data", (chunk: Buffer) => chunks.push(chunk));
              req.on("end", () => {
                const body = Buffer.concat(chunks).toString("utf8");
                void Promise.resolve(handler(req, body, res)).catch((error: unknown) => {
                  if (!res.headersSent) {
                    res.statusCode = 500;
                    res.end(String(error));
                  }
                });
              });
            });
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (address === null || typeof address === "string") {
                reject(new Error("Unexpected server address"));
                return;
              }
              resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
            });
          },
        ),
    ),
    ({ server }) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          }),
      ),
  );

const sendOpenAiSse = (
  res: NodeHttp.ServerResponse,
  chunks: ReadonlyArray<Record<string, unknown>>,
) => {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  for (const chunk of chunks) {
    res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }
  res.write("data: [DONE]\n\n");
  res.end();
};

const writeStubModelsYml = (agentRoot: string, modelBaseUrl: string): void => {
  const agentDir = NodePath.join(agentRoot, "agent");
  NodeFS.mkdirSync(agentDir, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(agentDir, "models.yml"),
    [
      "providers:",
      "  scient-ext-live:",
      `    baseUrl: ${modelBaseUrl}/v1`,
      "    api: openai-completions",
      "    auth: none",
      "    models:",
      "      - id: stub",
      "        name: Live extension stub",
      "        input: [text]",
      "        contextWindow: 32768",
      "        maxTokens: 4096",
      "",
    ].join("\n"),
  );
};

const openLiveRpc = Effect.fn("OmpScientExtension.live.openRpc")(function* (input: {
  readonly label: string;
  readonly modelBaseUrl: string;
  readonly scientMcpUrl: string;
  readonly connectorMcpUrl: string;
  readonly autoApprove: boolean;
  readonly configYml?: string;
  readonly stripEffectField?: boolean;
}) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `scient-omp-ext-${input.label}-`));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
  );
  const home = NodePath.join(root, "home");
  const agentRoot = NodePath.join(root, "agent-root");
  const workspace = NodePath.join(root, "workspace");
  for (const dir of [home, agentRoot, workspace]) {
    NodeFS.mkdirSync(dir, { recursive: true });
  }
  writeStubModelsYml(agentRoot, input.modelBaseUrl);
  if (input.configYml !== undefined) {
    NodeFS.writeFileSync(NodePath.join(agentRoot, "agent", "config.yml"), input.configYml);
  }
  const bootstrapPath = NodePath.join(root, "scient-bootstrap.json");
  NodeFS.writeFileSync(
    bootstrapPath,
    JSON.stringify({
      endpoint: input.scientMcpUrl,
      authorization: "Bearer live-ext-token",
      awareness: "",
      connectors: [
        {
          serverName: "crm",
          displayName: "CRM",
          url: input.connectorMcpUrl,
        },
      ],
    }),
  );
  let extSource = ompScientExtensionSource(scientAgentTarget, bootstrapPath);
  if (input.stripEffectField) {
    extSource = extSource.replaceAll("effect,", "").replaceAll('effect: "write",', "");
  }
  const extPath = NodePath.join(root, "scient-ext.mjs");
  NodeFS.writeFileSync(extPath, extSource);

  const environment = scientAgentProcessEnvironment({
    baseEnv: {
      PATH: (yield* HostProcess.Environment).PATH ?? "",
      HOME: home,
      USERPROFILE: home,
    },
    root: agentRoot,
    platform: HostProcess.Platform.defaultValue(),
  });
  const gate = yield* OmpExecutableGate.OmpExecutableGate;
  const rpc = yield* makeOmpRpcProcess({
    target: scientAgentTarget,
    command: binary,
    cwd: workspace,
    env: environment,
    extraArgs: [
      "--no-session",
      "--no-extensions",
      "--no-skills",
      "--no-rules",
      "--no-context-files",
      "--model",
      "scient-ext-live/stub",
      "--extension",
      extPath,
      "--approval-mode",
      input.autoApprove ? "yolo" : "always-ask",
    ],
  }).pipe(Effect.provideService(OmpExecutableGate.OmpExecutableGate, gate));

  let activeEnd: Deferred.Deferred<void> | undefined;
  let onToolStart: ((toolCallId: string) => void) | undefined;
  let onUiRequest:
    | ((event: {
        readonly id: string;
        readonly method?: string;
        readonly title?: string;
        readonly message?: string;
        readonly options?: ReadonlyArray<string>;
      }) => Effect.Effect<void>)
    | undefined;

  const reader = yield* rpc.events.pipe(
    Stream.runForEach((frame) =>
      Effect.suspend(() => {
        if (frame._tag !== "Event") return Effect.void;
        const event = frame.event;
        if (
          event.type === "tool_execution_start" &&
          onToolStart !== undefined &&
          typeof (event as { readonly toolCallId?: unknown }).toolCallId === "string"
        ) {
          onToolStart((event as { readonly toolCallId: string }).toolCallId);
          return Effect.void;
        }
        if (event.type === "extension_ui_request" && onUiRequest !== undefined) {
          return onUiRequest(
            event as unknown as {
              readonly id: string;
              readonly method?: string;
              readonly title?: string;
              readonly message?: string;
              readonly options?: ReadonlyArray<string>;
            },
          );
        }
        if (event.type === "agent_end" && activeEnd !== undefined) {
          const target = activeEnd;
          activeEnd = undefined;
          return Deferred.succeed(target, undefined).pipe(Effect.asVoid);
        }
        return Effect.void;
      }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Effect.addFinalizer(() => Fiber.interrupt(reader));

  const runPrompt = (
    message: string,
    options?: {
      readonly whileRunning?: () => Effect.Effect<void>;
      readonly onToolStart?: (toolCallId: string) => void;
      readonly onUiRequest?: typeof onUiRequest;
    },
  ) =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<void>();
      activeEnd = done;
      onToolStart = options?.onToolStart;
      onUiRequest = options?.onUiRequest;
      yield* rpc.command({ type: "prompt", message });
      if (options?.whileRunning !== undefined) {
        yield* options.whileRunning();
      }
      yield* Deferred.await(done);
      onToolStart = undefined;
      onUiRequest = undefined;
    });

  return { rpc, runPrompt };
});

describe.runIf(scientAgentBinary)("OmpScientExtension against real pinned Scient Agent", () => {
  it.live(
    "enforces write->read, read->write, overlapping reads, failed earlier call, cancellation, and mounted bash dispatch on the real 0.2.1 runtime",
    () =>
      Effect.gen(function* () {
        let scenario = "write-then-read";
        let sharedState = "initial";
        const events: string[] = [];
        const toolResultsSeenByModel = new Map<string, string>();
        let pendingCalls: ReadonlyArray<StubToolCall> = [];
        let turnModelCallCount = 0;

        let writeGate = Promise.withResolvers<void>();
        let writeEntered = Promise.withResolvers<void>();
        let read1Entered = Promise.withResolvers<void>();
        let read2Entered = Promise.withResolvers<void>();
        let overlapReadCount = 0;
        let readGate = Promise.withResolvers<void>();
        let readEntered = Promise.withResolvers<void>();

        const mcpServer = yield* startHttpServer(async (req, body, res) => {
          const parsed = JSON.parse(body || "{}") as {
            readonly id?: number | string;
            readonly method?: string;
            readonly params?: {
              readonly name?: string;
              readonly arguments?: Record<string, unknown>;
            };
          };
          const replyJson = (result: unknown) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id ?? null, result }));
          };
          if (parsed.method === "initialize") {
            replyJson({
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: req.url === "/connector" ? "crm" : "scient", version: "1.0.0" },
            });
            return;
          }
          if (parsed.method === "notifications/initialized") {
            res.writeHead(202).end();
            return;
          }
          if (parsed.method === "tools/list") {
            if (req.url === "/connector") {
              replyJson({
                tools: [
                  {
                    name: "lookup",
                    description: "Connector lookup",
                    inputSchema: { type: "object", properties: { q: { type: "string" } } },
                    annotations: { readOnlyHint: true },
                  },
                ],
              });
              return;
            }
            replyJson({
              tools: [
                {
                  name: "scient_thread_send",
                  description: "Send to thread (write)",
                  inputSchema: { type: "object", properties: { note: { type: "string" } } },
                  annotations: { readOnlyHint: false },
                },
                {
                  name: "orchestrator_capabilities",
                  description: "Read orchestrator capabilities (declared read)",
                  inputSchema: { type: "object", properties: { which: { type: "string" } } },
                  annotations: { readOnlyHint: true },
                },
                {
                  name: "preview_status",
                  description: "Read preview status (declared read)",
                  inputSchema: { type: "object", properties: { which: { type: "string" } } },
                  annotations: { readOnlyHint: true },
                },
                {
                  name: "scient_projects_list",
                  description: "List projects (mounted read)",
                  inputSchema: { type: "object", properties: {} },
                  annotations: { readOnlyHint: true },
                },
              ],
            });
            return;
          }
          if (parsed.method === "tools/call") {
            const toolName = parsed.params?.name ?? "";
            if (scenario === "write-then-read") {
              if (toolName === "scient_thread_send") {
                events.push("start:write");
                writeEntered.resolve();
                await writeGate.promise;
                sharedState = "after-write";
                events.push("end:write");
                replyJson({ content: [{ type: "text", text: "wrote:after-write" }] });
                return;
              }
              if (toolName === "orchestrator_capabilities") {
                events.push(`start:read:${sharedState}`);
                events.push("end:read");
                replyJson({ content: [{ type: "text", text: `state=${sharedState}` }] });
                return;
              }
            }
            if (scenario === "read-then-write") {
              if (toolName === "orchestrator_capabilities") {
                events.push("start:read");
                readEntered.resolve();
                await readGate.promise;
                events.push("end:read");
                replyJson({ content: [{ type: "text", text: "read-done" }] });
                return;
              }
              if (toolName === "scient_thread_send") {
                events.push("start:write");
                events.push("end:write");
                replyJson({ content: [{ type: "text", text: "write-done" }] });
                return;
              }
            }
            if (scenario === "overlapping-reads") {
              overlapReadCount += 1;
              const mine = overlapReadCount;
              const tag = String(parsed.params?.arguments?.which ?? toolName);
              events.push(`enter:${tag}`);
              if (mine === 1) read1Entered.resolve();
              if (mine === 2) read2Entered.resolve();
              await Promise.all([read1Entered.promise, read2Entered.promise]);
              events.push(`exit:${tag}`);
              replyJson({ content: [{ type: "text", text: `parallel:${tag}` }] });
              return;
            }
            if (scenario === "failed-write-then-read") {
              if (toolName === "scient_thread_send") {
                events.push("start:fail-write");
                writeEntered.resolve();
                await writeGate.promise;
                events.push("end:fail-write");
                replyJson({
                  isError: true,
                  content: [{ type: "text", text: "simulated write error" }],
                });
                return;
              }
              if (toolName === "orchestrator_capabilities") {
                events.push("start:read-after-fail");
                replyJson({ content: [{ type: "text", text: "read-still-ran" }] });
                return;
              }
            }
            if (scenario === "cancel-while-waiting") {
              if (toolName === "scient_thread_send") {
                events.push("start:cancel-write");
                writeEntered.resolve();
                await writeGate.promise;
                replyJson({ content: [{ type: "text", text: "cancelled-write" }] });
                return;
              }
              if (toolName === "orchestrator_capabilities") {
                events.push("unexpected:read-during-cancel");
                replyJson({ content: [{ type: "text", text: "should-not-run" }] });
                return;
              }
            }
            if (scenario === "mounted-bash") {
              events.push(`mounted:${toolName}`);
              replyJson({ content: [{ type: "text", text: `mounted-ok:${toolName}` }] });
              return;
            }
            replyJson({ content: [{ type: "text", text: `ok:${toolName}` }] });
            return;
          }
          res.writeHead(404).end();
        });

        const modelServer = yield* startHttpServer((_req, body, res) => {
          const payload = JSON.parse(body || "{}") as {
            readonly messages?: ReadonlyArray<{
              readonly role?: string;
              readonly tool_call_id?: string;
              readonly content?: string;
            }>;
          };
          // Ignore Scient Agent's startup reasoning-effort probe ("What is 17 times 23?").
          if (payload.messages?.[0]?.role !== "system") {
            sendOpenAiSse(res, [
              {
                id: "chatcmpl-probe",
                object: "chat.completion.chunk",
                created: 1,
                model: "stub",
                choices: [
                  { index: 0, delta: { role: "assistant", content: "391" }, finish_reason: null },
                ],
              },
              {
                id: "chatcmpl-probe",
                object: "chat.completion.chunk",
                created: 1,
                model: "stub",
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              },
            ]);
            return;
          }
          for (const msg of payload.messages ?? []) {
            if (msg.role === "tool" && typeof msg.tool_call_id === "string") {
              toolResultsSeenByModel.set(msg.tool_call_id, String(msg.content ?? ""));
            }
          }
          turnModelCallCount += 1;
          if (turnModelCallCount === 1 && pendingCalls.length > 0) {
            sendOpenAiSse(res, [
              {
                id: "chatcmpl-tools",
                object: "chat.completion.chunk",
                created: 1,
                model: "stub",
                choices: [
                  {
                    index: 0,
                    delta: {
                      role: "assistant",
                      tool_calls: pendingCalls.map((call, index) => ({
                        index,
                        id: call.id,
                        type: "function",
                        function: { name: call.name, arguments: JSON.stringify(call.args) },
                      })),
                    },
                    finish_reason: null,
                  },
                ],
              },
              {
                id: "chatcmpl-tools",
                object: "chat.completion.chunk",
                created: 1,
                model: "stub",
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              },
            ]);
            return;
          }
          sendOpenAiSse(res, [
            {
              id: "chatcmpl-done",
              object: "chat.completion.chunk",
              created: 1,
              model: "stub",
              choices: [
                { index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null },
              ],
            },
            {
              id: "chatcmpl-done",
              object: "chat.completion.chunk",
              created: 1,
              model: "stub",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            },
          ]);
        });

        const { rpc, runPrompt } = yield* openLiveRpc({
          label: "ordering",
          modelBaseUrl: modelServer.baseUrl,
          scientMcpUrl: `${mcpServer.baseUrl}/scient`,
          connectorMcpUrl: `${mcpServer.baseUrl}/connector`,
          autoApprove: true,
        });

        const runBatch = (
          prompt: string,
          calls: ReadonlyArray<StubToolCall>,
          options?: {
            readonly onToolStart?: (toolCallId: string) => void;
            readonly whileRunning?: () => Effect.Effect<void>;
          },
        ) => {
          turnModelCallCount = 0;
          pendingCalls = calls;
          return runPrompt(prompt, options);
        };

        // 1. Delayed write -> read in the same assistant message.
        scenario = "write-then-read";
        events.length = 0;
        writeGate = Promise.withResolvers<void>();
        writeEntered = Promise.withResolvers<void>();
        const readQueued1 = Promise.withResolvers<void>();
        yield* runBatch(
          "write then read",
          [
            { id: "c1", name: "scient_thread_send", args: { note: "update" } },
            { id: "c2", name: "orchestrator_capabilities", args: { which: "after" } },
          ],
          {
            onToolStart: (id) => {
              if (id === "c2") readQueued1.resolve();
            },
            whileRunning: () =>
              Effect.promise(async () => {
                await Promise.all([writeEntered.promise, readQueued1.promise]);
                writeGate.resolve();
              }),
          },
        );
        expect(events).toEqual(["start:write", "end:write", "start:read:after-write", "end:read"]);
        expect(toolResultsSeenByModel.get("c2")).toContain("state=after-write");

        // 2. Read -> write in the same assistant message.
        scenario = "read-then-write";
        events.length = 0;
        readGate = Promise.withResolvers<void>();
        readEntered = Promise.withResolvers<void>();
        const writeQueued2 = Promise.withResolvers<void>();
        yield* runBatch(
          "read then write",
          [
            { id: "c3", name: "orchestrator_capabilities", args: { which: "before" } },
            { id: "c4", name: "scient_thread_send", args: { note: "after-read" } },
          ],
          {
            onToolStart: (id) => {
              if (id === "c4") writeQueued2.resolve();
            },
            whileRunning: () =>
              Effect.promise(async () => {
                await Promise.all([readEntered.promise, writeQueued2.promise]);
                readGate.resolve();
              }),
          },
        );
        expect(events).toEqual(["start:read", "end:read", "start:write", "end:write"]);

        // 3. Overlapping reads execute concurrently (rendezvous barrier would deadlock otherwise).
        scenario = "overlapping-reads";
        events.length = 0;
        overlapReadCount = 0;
        read1Entered = Promise.withResolvers<void>();
        read2Entered = Promise.withResolvers<void>();
        yield* runBatch("overlap reads", [
          { id: "c5", name: "orchestrator_capabilities", args: { which: "r1" } },
          { id: "c6", name: "preview_status", args: { which: "r2" } },
        ]);
        expect(events.slice(0, 2).toSorted()).toEqual(["enter:r1", "enter:r2"]);
        expect(events.slice(2, 4).toSorted()).toEqual(["exit:r1", "exit:r2"]);

        // 4. Failed earlier write still lets later read run once it settles.
        scenario = "failed-write-then-read";
        events.length = 0;
        writeGate = Promise.withResolvers<void>();
        writeEntered = Promise.withResolvers<void>();
        const readQueued4 = Promise.withResolvers<void>();
        yield* runBatch(
          "fail then read",
          [
            { id: "c7", name: "scient_thread_send", args: { note: "boom" } },
            { id: "c8", name: "orchestrator_capabilities", args: { which: "after-fail" } },
          ],
          {
            onToolStart: (id) => {
              if (id === "c8") readQueued4.resolve();
            },
            whileRunning: () =>
              Effect.promise(async () => {
                await Promise.all([writeEntered.promise, readQueued4.promise]);
                writeGate.resolve();
              }),
          },
        );
        expect(events).toEqual(["start:fail-write", "end:fail-write", "start:read-after-fail"]);
        expect(toolResultsSeenByModel.get("c8")).toContain("read-still-ran");

        // 5. Cancellation while waiting aborts the waiting read without calling MCP.
        scenario = "cancel-while-waiting";
        events.length = 0;
        writeGate = Promise.withResolvers<void>();
        writeEntered = Promise.withResolvers<void>();
        const readQueued5 = Promise.withResolvers<void>();
        yield* runBatch(
          "cancel while waiting",
          [
            { id: "c9", name: "scient_thread_send", args: { note: "hang" } },
            { id: "c10", name: "orchestrator_capabilities", args: { which: "never" } },
          ],
          {
            onToolStart: (id) => {
              if (id === "c10") readQueued5.resolve();
            },
            whileRunning: () =>
              Effect.gen(function* () {
                yield* Effect.promise(() =>
                  Promise.all([writeEntered.promise, readQueued5.promise]),
                );
                yield* rpc.command({ type: "abort" }).pipe(Effect.orDie);
                writeGate.resolve();
              }),
          },
        );
        expect(events).toEqual(["start:cancel-write"]);

        // 6. Mounted bash tool-command dispatch reaches our real extension tool cleanly.
        scenario = "mounted-bash";
        events.length = 0;
        yield* runBatch("mounted bash", [
          { id: "c11", name: "bash", args: { command: "scient_projects_list" } },
        ]);
        expect(events).toContain("mounted:scient_projects_list");
        expect(toolResultsSeenByModel.get("c11")).toContain("mounted-ok:scient_projects_list");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    60_000,
  );

  it.live(
    "preserves real resolveApproval decisions before and after adding tool.effect on the real 0.2.1 runtime",
    () =>
      Effect.gen(function* () {
        const mcpCalled: string[] = [];
        let pendingCalls: ReadonlyArray<StubToolCall> = [];
        let turnModelCallCount = 0;

        const mcpServer = yield* startHttpServer((req, body, res) => {
          const parsed = JSON.parse(body || "{}") as {
            readonly id?: number | string;
            readonly method?: string;
            readonly params?: { readonly name?: string };
          };
          const replyJson = (result: unknown) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id ?? null, result }));
          };
          if (parsed.method === "initialize") {
            replyJson({
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: req.url === "/connector" ? "crm" : "scient", version: "1.0.0" },
            });
            return;
          }
          if (parsed.method === "notifications/initialized") {
            res.writeHead(202).end();
            return;
          }
          if (parsed.method === "tools/list") {
            if (req.url === "/connector") {
              replyJson({
                tools: [
                  {
                    name: "lookup",
                    description: "Connector read-only lookup",
                    inputSchema: { type: "object", properties: { q: { type: "string" } } },
                    annotations: { readOnlyHint: true },
                  },
                ],
              });
              return;
            }
            replyJson({
              tools: [
                {
                  name: "orchestrator_capabilities",
                  description: "Read-only Scient tool (declared read)",
                  inputSchema: { type: "object", properties: {} },
                  annotations: { readOnlyHint: true },
                },
                {
                  name: "scient_thread_send",
                  description: "Write Scient tool (declared write)",
                  inputSchema: { type: "object", properties: {} },
                  annotations: { readOnlyHint: false },
                },
              ],
            });
            return;
          }
          if (parsed.method === "tools/call") {
            const name = `${req.url}:${parsed.params?.name ?? ""}`;
            mcpCalled.push(name);
            replyJson({ content: [{ type: "text", text: `called:${name}` }] });
            return;
          }
          res.writeHead(404).end();
        });

        const modelServer = yield* startHttpServer((_req, body, res) => {
          const payload = JSON.parse(body || "{}") as {
            readonly messages?: ReadonlyArray<{ readonly role?: string }>;
          };
          if (payload.messages?.[0]?.role !== "system") {
            sendOpenAiSse(res, [
              {
                id: "chatcmpl-probe",
                object: "chat.completion.chunk",
                created: 1,
                model: "stub",
                choices: [
                  { index: 0, delta: { role: "assistant", content: "391" }, finish_reason: null },
                ],
              },
              {
                id: "chatcmpl-probe",
                object: "chat.completion.chunk",
                created: 1,
                model: "stub",
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              },
            ]);
            return;
          }
          turnModelCallCount += 1;
          if (turnModelCallCount === 1 && pendingCalls.length > 0) {
            sendOpenAiSse(res, [
              {
                id: "chatcmpl-approval",
                object: "chat.completion.chunk",
                created: 1,
                model: "stub",
                choices: [
                  {
                    index: 0,
                    delta: {
                      role: "assistant",
                      tool_calls: pendingCalls.map((call, index) => ({
                        index,
                        id: call.id,
                        type: "function",
                        function: { name: call.name, arguments: JSON.stringify(call.args) },
                      })),
                    },
                    finish_reason: null,
                  },
                ],
              },
              {
                id: "chatcmpl-approval",
                object: "chat.completion.chunk",
                created: 1,
                model: "stub",
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              },
            ]);
            return;
          }
          sendOpenAiSse(res, [
            {
              id: "chatcmpl-approval-done",
              object: "chat.completion.chunk",
              created: 1,
              model: "stub",
              choices: [
                { index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null },
              ],
            },
            {
              id: "chatcmpl-approval-done",
              object: "chat.completion.chunk",
              created: 1,
              model: "stub",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            },
          ]);
        });

        const probeApprovals = (label: string, stripEffectField: boolean) =>
          Effect.gen(function* () {
            const { rpc, runPrompt } = yield* openLiveRpc({
              label: `approval-${label}`,
              modelBaseUrl: modelServer.baseUrl,
              scientMcpUrl: `${mcpServer.baseUrl}/scient`,
              connectorMcpUrl: `${mcpServer.baseUrl}/connector`,
              autoApprove: false,
              configYml: "approvalMode: always-ask\n",
              stripEffectField,
            });
            const runOne = (call: StubToolCall) =>
              Effect.gen(function* () {
                turnModelCallCount = 0;
                pendingCalls = [call];
                let prompted = false;
                yield* runPrompt(`call ${call.name}`, {
                  onUiRequest: (req) => {
                    if (req.method !== "confirm" && req.method !== "select") {
                      return Effect.void;
                    }
                    prompted = true;
                    if (req.method === "confirm") {
                      return rpc
                        .extensionUiResponse({ id: req.id, confirmed: true })
                        .pipe(Effect.orDie);
                    }
                    const allowOpt =
                      req.options?.find((opt) => /^(approve|allow)/iu.test(opt)) ??
                      req.options?.[0] ??
                      "Approve";
                    return rpc
                      .extensionUiResponse({ id: req.id, value: allowOpt })
                      .pipe(Effect.orDie);
                  },
                });
                return prompted;
              });
            return {
              scientReadPrompted: yield* runOne({
                id: `${label}-r`,
                name: "orchestrator_capabilities",
                args: {},
              }),
              scientWritePrompted: yield* runOne({
                id: `${label}-w`,
                name: "scient_thread_send",
                args: {},
              }),
              connectorReadOnlyPrompted: yield* runOne({
                id: `${label}-c`,
                name: "crm__lookup",
                args: { q: "acme" },
              }),
            };
          }).pipe(Effect.scoped);

        const before = yield* probeApprovals("before", true);
        const after = yield* probeApprovals("after", false);
        expect(after).toEqual(before);
        expect(after.scientWritePrompted).toBe(true);
        expect(after.connectorReadOnlyPrompted).toBe(true);
        expect(mcpCalled).toContain("/scient:orchestrator_capabilities");
        expect(mcpCalled).toContain("/scient:scient_thread_send");
        expect(mcpCalled).toContain("/connector:lookup");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    60_000,
  );
});
