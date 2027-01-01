import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderSessionId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderContinuationRequest } from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { makePiRpcConnection, type PiRpcRecord } from "@t3tools/provider-pi/testing";
import { buildPiRuntimeGuidance } from "../../provider/PiDriverComposition.ts";
import { scientOrchestrationSections } from "../../provider/ScientProviderInstructions.ts";
import {
  binary,
  json,
  decodeRecord,
  layer,
  fixture,
  collect,
  serve,
  ensure,
} from "./PiNativeTestHarness.ts";
import { makeScientPiAdapterV2 } from "./ScientPiAdapter.testkit.ts";

const decodeModelMessages = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown })),
);

it.layer(layer, { excludeTestServices: true })("real Pi native V2", (it) => {
  for (const capabilities of [
    new Set<string>(),
    new Set(["preview", "documents:build", "skills:read"]),
  ]) {
    it.effect.skipIf(!binary)(
      `real native Pi discovers and invokes the Scient MCP bridge over SSE with structured errors and ${capabilities.size} grants`,
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const calls: Array<Record<string, unknown>> = [];
            const modelRequests: string[] = [];
            const baseUrl = yield* serve(async (request, response) => {
              assert.equal(request.method, "POST");
              let body = "";
              for await (const chunk of request) body += String(chunk);
              const parsed = decodeRecord(body);
              if (request.url === "/mcp") {
                if (request.headers.authorization !== "Bearer synthetic-only") {
                  response.writeHead(401);
                  response.end();
                  return;
                }
                calls.push(parsed);
                if (parsed.method === "notifications/initialized") {
                  response.writeHead(202);
                  response.end();
                  return;
                }
                const result =
                  parsed.method === "initialize"
                    ? {
                        protocolVersion: "2025-06-18",
                        capabilities: { tools: {} },
                        serverInfo: { name: "synthetic-scient", version: "1" },
                      }
                    : parsed.method === "tools/list"
                      ? {
                          tools: [
                            {
                              name: "scient_test_echo",
                              description: "Synthetic bridge verification",
                              inputSchema: {
                                type: "object",
                                properties: { value: { type: "string" } },
                                required: ["value"],
                              },
                            },
                          ],
                        }
                      : {
                          content: [{ type: "text", text: "Bridge: שלום π" }],
                          structuredContent: {
                            test: "preserved",
                            count: calls.filter((call) => call.method === "tools/call").length,
                          },
                          isError:
                            calls.filter((call) => call.method === "tools/call").length === 2,
                        };
                response.writeHead(200, {
                  "content-type": "text/event-stream",
                  "mcp-session-id": "synthetic-session",
                });
                response.write(": heartbeat\r\n\r\n");
                response.end(
                  `event: message\r\ndata: ${json({ jsonrpc: "2.0", id: parsed.id, result })}\r\n\r\n`,
                );
                return;
              }
              modelRequests.push(body);
              const tool = modelRequests.length % 2 === 1;
              response.writeHead(200, { "content-type": "text/event-stream" });
              const delta = tool
                ? {
                    role: "assistant",
                    tool_calls: [
                      {
                        index: 0,
                        id: `call-${modelRequests.length}`,
                        type: "function",
                        function: {
                          name: "scient_test_echo",
                          arguments: json({ value: "synthetic" }),
                        },
                      },
                    ],
                  }
                : { role: "assistant", content: "Bridge completed." };
              response.write(
                `data: ${json({ id: "bridge-test", object: "chat.completion.chunk", model: "synthetic", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
              );
              response.end(
                `data: ${json({ id: "bridge-test", object: "chat.completion.chunk", model: "synthetic", choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } })}\n\ndata: [DONE]\n\n`,
              );
            });

            const h = yield* fixture(`bridge-${capabilities.size}`);
            yield* h.models(`${baseUrl}/v1`);
            const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
            yield* Effect.acquireRelease(
              mcpSessions.set({
                threadId: h.threadId,
                providerInstanceId: h.instanceId,
                environmentId: EnvironmentId.make("pi-real-mcp"),
                providerSessionId: "synthetic",
                endpoint: `${baseUrl}/mcp`,
                authorizationHeader: "Bearer synthetic-only",
                capabilities,
                connectors: [],
              }),
              () => mcpSessions.clear(h.threadId),
            );
            const runtime = yield* h.open();
            const thread = yield* ensure(h, runtime);
            const c = yield* collect(runtime);
            for (let turn = 0; turn < 2; turn++) {
              const offset = c.events.length;
              yield* h.send(runtime, thread, turn + 1, "Exercise the synthetic Scient tool");
              const terminal = yield* c.take((event) => event.type === "turn.terminal");
              assert.equal(
                terminal.type === "turn.terminal" ? terminal.status : undefined,
                "completed",
                json(terminal),
              );
              const events = c.events.slice(offset);
              const tool = events.findLast(
                (event) =>
                  event.type === "turn_item.updated" &&
                  event.turnItem.type === "dynamic_tool" &&
                  event.turnItem.toolName === "scient_test_echo",
              );
              if (tool?.type !== "turn_item.updated" || tool.turnItem.type !== "dynamic_tool")
                return yield* Effect.die("Missing bridge result");
              assert.equal(tool.turnItem.status, turn === 1 ? "failed" : "completed");
              assert.deepEqual(tool.turnItem.output, {
                content: [{ type: "text", text: "Bridge: שלום π" }],
                structuredContent: { test: "preserved", count: turn + 1 },
              });
              assert.isTrue(
                events.some(
                  (event) =>
                    event.type === "provider_turn.updated" &&
                    event.providerTurn.tokenUsage !== undefined,
                ),
              );
              assert.include(modelRequests.at(-1)!, "Bridge: שלום π");
              assert.notInclude(modelRequests.at(-1)!, "preserved");
              const nativeFile = thread.nativeThreadRef?.nativeId;
              if (nativeFile == null) return yield* Effect.die("Missing native session file");
              const session = yield* h.fs.readFileString(nativeFile);
              const records = session
                .trim()
                .split("\n")
                .map((line) => decodeRecord(line));
              const results = records.flatMap((record) => {
                const message = record.message;
                return typeof message === "object" &&
                  message !== null &&
                  "role" in message &&
                  message.role === "toolResult" &&
                  "toolName" in message &&
                  message.toolName === "scient_test_echo"
                  ? [message]
                  : [];
              });
              assert.lengthOf(results, turn + 1);
              assert.deepInclude(decodeRecord(json(results.at(-1))), {
                isError: turn === 1,
                details: {
                  server: "scient",
                  tool: "scient_test_echo",
                  isError: turn === 1,
                },
              });
            }
            assert.lengthOf(
              calls.filter((call) => call.method === "tools/call"),
              2,
            );
            assert.lengthOf(modelRequests, 4);
            assert.include(modelRequests[0]!, "scient_test_echo");
            const messages = decodeModelMessages(decodeRecord(modelRequests[0]!).messages);
            const system = messages.find((message) => message.role === "system")?.content;
            if (typeof system !== "string") return yield* Effect.die("Missing native system input");
            // This profile has no subagent tool, so Pi gets the delegate-only text.
            assert.include(system, scientOrchestrationSections(false).join("\n\n").trim());
            assert.include(system, buildPiRuntimeGuidance(capabilities));
            assert.deepEqual(messages.find((message) => message.role === "user")?.content, [
              { type: "text", text: "Exercise the synthetic Scient tool" },
            ]);
            for (const [capability, heading] of [
              ["preview", "## Scient browser"],
              ["documents:build", "## Scient PDF builds"],
              ["skills:read", "## Scient skills"],
              ["device", "## Scient devices"],
              ["compute", "## Scient Compute"],
            ] as const) {
              assert.equal(system.includes(heading), capabilities.has(capability));
            }
          }),
        ),
      30000,
    );
  }

  it.effect.skipIf(!binary)(
    "streams repeated real native turns, templates, skills, failures and concurrent isolated sessions",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const requests: string[] = [];
          let finishFirst: (() => void) | undefined;
          const baseUrl = yield* serve(async (request, response) => {
            assert.equal(request.method, "POST");
            let body = "";
            for await (const chunk of request) body += String(chunk);
            requests.push(body);
            if (requests.length === 13) {
              response.writeHead(400, { "content-type": "application/json" });
              response.end(
                json({
                  error: { message: "Synthetic model failure", type: "invalid_request_error" },
                }),
              );
              return;
            }
            response.writeHead(200, { "content-type": "text/event-stream" });
            if (requests.length === 1)
              response.write(
                `data: ${json({ id: "test", object: "chat.completion.chunk", model: "synthetic", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Synthetic reasoning before completion." }, finish_reason: null }] })}\n\n`,
              );
            response.write(
              `data: ${json({ id: "test", object: "chat.completion.chunk", model: "synthetic", choices: [{ index: 0, delta: { role: "assistant", content: "Synthetic response: שלום π \u2028 preserved." }, finish_reason: null }] })}\n\n`,
            );
            const exhausted = requests.length === 15;
            const finish = () =>
              response.end(
                `data: ${json({ id: "test", object: "chat.completion.chunk", model: "synthetic", choices: [{ index: 0, delta: {}, finish_reason: exhausted ? "length" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: exhausted ? 1024 : 8, total_tokens: exhausted ? 1034 : 18 } })}\n\ndata: [DONE]\n\n`,
              );
            if (requests.length === 1) finishFirst = finish;
            else finish();
          });
          const h = yield* fixture("repeat");
          yield* h.models(`${baseUrl}/v1`, true);
          yield* h.fs.makeDirectory(h.path.join(h.profile, "prompts"));
          yield* h.fs.writeFileString(
            h.path.join(h.profile, "prompts", "native-template.md"),
            "Native prompt sentinel: $ARGUMENTS",
          );
          yield* h.fs.makeDirectory(h.path.join(h.profile, "skills", "native-skill"), {
            recursive: true,
          });
          yield* h.fs.writeFileString(
            h.path.join(h.profile, "skills", "native-skill", "SKILL.md"),
            "---\nname: native-skill\ndescription: Synthetic native skill\n---\nNative skill sentinel.",
          );
          const runtime = yield* h.open();
          const thread = yield* ensure(h, runtime);
          const c = yield* collect(runtime);
          for (let turn = 0; turn < 16; turn++) {
            const offset = c.events.length;
            yield* h.send(
              runtime,
              thread,
              turn + 1,
              turn === 1
                ? "/native-template exact arguments"
                : turn === 2
                  ? "/skill:native-skill"
                  : `Synthetic turn ${turn}`,
            );
            if (turn === 0) {
              yield* c.take(
                (event) =>
                  event.type === "message.updated" &&
                  event.message.role === "assistant" &&
                  event.message.text.includes("שלום π"),
              );
              const hasReasoning = (event: (typeof c.events)[number]) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "reasoning" &&
                event.turnItem.text.includes("Synthetic reasoning");
              if (!c.events.some(hasReasoning)) yield* c.take(hasReasoning);
              assert.isFalse(c.events.some((event) => event.type === "turn.terminal"));
              assert.isDefined(finishFirst);
              finishFirst!();
            }
            const terminal = yield* c.take((event) => event.type === "turn.terminal");
            assert.equal(
              terminal.type === "turn.terminal" ? terminal.status : undefined,
              turn === 12 ? "failed" : "completed",
            );
            const events = c.events.slice(offset);
            assert.lengthOf(
              events.filter((event) => event.type === "turn.terminal"),
              1,
            );
            if (turn !== 12)
              assert.isTrue(
                events.some(
                  (event) =>
                    event.type === "message.updated" &&
                    event.message.role === "assistant" &&
                    event.message.text.includes("שלום π \u2028 preserved"),
                ),
              );
            if (turn === 14) {
              assert.isTrue(
                events.some(
                  (event) =>
                    event.type === "turn_item.updated" &&
                    event.turnItem.type === "notification" &&
                    event.turnItem.source.kind === "output_truncated",
                ),
              );
              assert.isFalse(
                events.some(
                  (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
                ),
              );
            }
          }
          const sessions = yield* Effect.forEach(
            [0, 1, 2, 3],
            (index) =>
              Effect.gen(function* () {
                const concurrent = yield* fixture(`concurrent-${index}`);
                yield* concurrent.models(`${baseUrl}/v1`, true);
                const runtime = yield* concurrent.open();
                const thread = yield* ensure(concurrent, runtime);
                const c = yield* collect(runtime);
                return { h: concurrent, runtime, thread, c };
              }),
            { concurrency: 2 },
          );
          assert.equal(
            new Set(sessions.map(({ thread }) => thread.nativeThreadRef?.nativeId)).size,
            4,
          );
          yield* Effect.forEach(
            sessions,
            ({ h, runtime, thread, c }) =>
              Effect.gen(function* () {
                yield* h.send(runtime, thread, 1, "Concurrent synthetic turn");
                const terminal = yield* c.take((event) => event.type === "turn.terminal");
                assert.equal(
                  terminal.type === "turn.terminal" ? terminal.status : undefined,
                  "completed",
                );
                assert.lengthOf(
                  c.events.filter((event) => event.type === "turn.terminal"),
                  1,
                );
              }),
            { concurrency: 4 },
          );
          assert.lengthOf(requests, 20);
          const firstRequest = decodeRecord(requests[0]!);
          assert.equal(firstRequest.max_tokens ?? firstRequest.max_completion_tokens, 1024);
          assert.include(requests[1]!, "Native prompt sentinel: exact arguments");
          assert.include(requests[2]!, "Native skill sentinel.");
        }),
      ),
    60000,
  );

  it.effect.skipIf(!binary)(
    "answers real native extension questions exactly and cancels a pending question with Stop",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* fixture("questions");
          yield* h.models("http://127.0.0.1:9/v1");
          yield* h.fs.makeDirectory(h.path.join(h.profile, "extensions"));
          yield* h.fs.writeFileString(
            h.path.join(h.profile, "extensions", "question.js"),
            `export default function(pi) {
      pi.registerCommand("synthetic-question", { description: "Synthetic native questions", handler: async (args, ctx) => {
        if (args !== "") throw new Error("Native command arguments were changed");
        const choice = await ctx.ui.select("Select synthetic value", ["Beta", " Beta "]);
        const confirmed = await ctx.ui.confirm("Synthetic confirmation", "Confirm the test?");
        const input = await ctx.ui.input("Synthetic input", "Enter synthetic text");
        const editor = await ctx.ui.editor("Synthetic editor", "Initial text");
        ctx.ui.notify(JSON.stringify({ choice, confirmed, input, editor }), "info");
      }});
    }`,
          );
          const runtime = yield* h.open();
          const providerThread = yield* ensure(h, runtime);
          const c = yield* collect(runtime);
          yield* h.send(runtime, providerThread, 1, "/synthetic-question");
          const answers = [" Beta ", "true", "שלום π", "Line one\nLine two"];
          for (let index = 0; index < answers.length; index++) {
            const pending = yield* c.take(
              (event) =>
                event.type === "runtime_request.updated" &&
                event.runtimeRequest.status === "pending",
            );
            assert.equal(pending.type, "runtime_request.updated");
            if (pending.type !== "runtime_request.updated") return;
            assert.isFalse(c.events.some((event) => event.type === "turn.terminal"));
            const item = c.events.findLast(
              (event) =>
                event.type === "turn_item.updated" &&
                (event.turnItem.type === "user_input_request" ||
                  event.turnItem.type === "approval_request") &&
                event.turnItem.requestId === pending.runtimeRequest.id,
            );
            if (index === 1) {
              assert.equal(pending.runtimeRequest.kind, "command");
              yield* runtime.respondToRuntimeRequest({
                requestId: pending.runtimeRequest.id,
                decision: "accept",
              });
            } else {
              if (item?.type !== "turn_item.updated" || item.turnItem.type !== "user_input_request")
                return yield* Effect.die("Missing native question item");
              const question = item.turnItem.questions[0]!;
              if (index === 0) {
                assert.isFalse(question.allowCustomAnswer);
                assert.deepEqual(
                  question.options.map((option) => option.value),
                  ["Beta", " Beta "],
                );
              }
              if (index === 3) assert.equal(question.initialAnswer, "Initial text");
              yield* runtime.respondToRuntimeRequest({
                requestId: pending.runtimeRequest.id,
                answers: { [question.id]: answers[index]! },
              });
            }
          }
          const completed = yield* c.take((event) => event.type === "turn.terminal");
          assert.equal(
            completed.type === "turn.terminal" ? completed.status : undefined,
            "completed",
          );
          assert.lengthOf(
            c.events.filter(
              (event) =>
                event.type === "runtime_request.updated" &&
                event.runtimeRequest.status === "resolved",
            ),
            4,
          );
          const notice = c.events.findLast(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
          );
          if (notice?.type !== "turn_item.updated" || notice.turnItem.type !== "system_notice")
            return yield* Effect.die("Missing native notification");
          assert.equal(
            notice.turnItem.message,
            json({
              choice: " Beta ",
              confirmed: true,
              input: "שלום π",
              editor: "Line one\nLine two",
            }),
          );
          assert.equal(notice.turnItem.level, "info");
          yield* h.send(runtime, providerThread, 2, "/synthetic-question");
          const waiting = yield* c.take(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
          );
          if (
            waiting.type !== "runtime_request.updated" ||
            waiting.runtimeRequest.providerTurnId === null
          )
            return yield* Effect.die("Missing question owner");
          yield* runtime.interruptTurn({
            providerThread,
            providerTurnId: waiting.runtimeRequest.providerTurnId,
            requestRuntimeRestart: true,
          });
          const stopped = yield* c.take((event) => event.type === "turn.terminal");
          assert.equal(
            stopped.type === "turn.terminal" ? stopped.status : undefined,
            "interrupted",
          );
          assert.lengthOf(
            c.events.filter((event) => event.type === "turn.terminal"),
            2,
          );
          assert.isFalse(
            c.events.some(
              (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
            ),
          );
          assert.isTrue(
            c.events.some(
              (event) =>
                event.type === "runtime_request.updated" &&
                event.runtimeRequest.id === waiting.runtimeRequest.id &&
                event.runtimeRequest.status === "cancelled",
            ),
          );
          const replacement = yield* h.open(providerThread.nativeThreadRef?.nativeId ?? undefined);
          const recovered = yield* replacement.resumeThread({
            providerThread,
            threadId: h.threadId,
            modelSelection: h.modelSelection,
            runtimePolicy: h.policy,
          });
          assert.equal(
            recovered.nativeThreadRef?.nativeId,
            providerThread.nativeThreadRef?.nativeId,
          );
        }),
      ),
    30000,
  );

  for (const stopped of [false, true]) {
    it.effect.skipIf(!binary)(
      stopped
        ? "drops work Pi starts after its turn when Stop comes first, and reuses its session"
        : "takes over work Pi starts after its turn without another prompt",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const h = yield* fixture(`wake-${stopped}`);
            yield* h.fs.makeDirectory(h.path.join(h.profile, "extensions"));
            yield* h.fs.writeFileString(
              h.path.join(h.profile, "extensions", "wake.js"),
              `import fs from "node:fs";
export default function (pi) {
  pi.registerCommand("synthetic-arm", { description: "Synthetic late work", handler: async () => {
    const poll = setInterval(() => {
      if (!fs.existsSync(${json(`${h.root}/wake`)})) return;
      clearInterval(poll);
      pi.sendMessage({ customType: "synthetic", content: "Finish the late work.", display: true }, { triggerTurn: true });
    }, 10);
  }});
}`,
            );
            const modelAsked = Promise.withResolvers<void>();
            const answer = Promise.withResolvers<void>();
            yield* Effect.addFinalizer(() => Effect.sync(() => answer.resolve()));
            const models: string[] = [];
            const baseUrl = yield* serve(async (request, response) => {
              let body = "";
              for await (const chunk of request) body += String(chunk);
              models.push(body);
              modelAsked.resolve();
              await answer.promise;
              response.writeHead(200, { "content-type": "text/event-stream" });
              response.end(
                `data: ${json({ id: "wake", object: "chat.completion.chunk", model: "synthetic", choices: [{ index: 0, delta: { role: "assistant", content: "Late work done: שלום π." }, finish_reason: null }] })}\n\ndata: ${json({ id: "wake", object: "chat.completion.chunk", model: "synthetic", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } })}\n\ndata: [DONE]\n\n`,
              );
            });
            yield* h.models(`${baseUrl}/v1`);
            const offered = yield* Deferred.make<ProviderContinuationRequest>();
            const sent: PiRpcRecord[] = [];
            const adapter = yield* makeScientPiAdapterV2({
              ...h.adapterOptions,
              continuationRequests: {
                offer: (packet) => Effect.asVoid(Deferred.succeed(offered, packet)),
              },
              makeConnection: (input) =>
                makePiRpcConnection(input).pipe(
                  Effect.map((connection) => ({
                    ...connection,
                    send: (record) =>
                      Effect.sync(() => sent.push(record)).pipe(
                        Effect.andThen(connection.send(record)),
                      ),
                  })),
                ),
            });
            const runtime = yield* adapter.openSession({
              threadId: h.threadId,
              providerSessionId: ProviderSessionId.make(h.threadId),
              modelSelection: h.modelSelection,
              runtimePolicy: h.policy,
            });
            const thread = yield* ensure(h, runtime);
            const c = yield* collect(runtime);
            yield* h.send(runtime, thread, 1, "/synthetic-arm");
            yield* c.take((e) => e.type === "turn.terminal").pipe(Effect.timeout("10 seconds"));
            assert.lengthOf(models, 0);
            yield* h.fs.writeFileString(`${h.root}/wake`, "start");
            const packet = yield* Deferred.await(offered).pipe(Effect.timeout("10 seconds"));
            yield* Effect.promise(() => modelAsked.promise).pipe(Effect.timeout("10 seconds"));
            const work = packet.initiated!;
            assert.equal(work.modelSelection.model, h.modelSelection.model);
            assert.equal(work.runtimePolicy.cwd, h.root);
            const taken = yield* h
              .send(
                {
                  ...runtime,
                  startTurn: (input) =>
                    runtime.startTurn({
                      ...input,
                      modelSelection: work.modelSelection,
                      runtimePolicy: work.runtimePolicy,
                      shouldStartProviderTurn: () => Effect.succeed(!stopped),
                      message: {
                        ...input.message,
                        createdBy: "agent",
                        creationSource: "provider",
                        notification: {
                          source: {
                            kind: "provider_work",
                            workId: work.workId,
                            providerSessionId: work.providerSessionId,
                            providerThreadId: packet.providerThreadId,
                            modelSelection: work.modelSelection,
                            runtimePolicy: work.runtimePolicy,
                          },
                          outcome: "updated",
                          summary: "Late work",
                        },
                      },
                    }),
                },
                thread,
                2,
              )
              .pipe(Effect.exit);
            assert.equal(Exit.isFailure(taken), stopped);
            answer.resolve();
            if (!stopped) {
              const terminal = yield* c
                .take((e) => e.type === "turn.terminal")
                .pipe(Effect.timeout("10 seconds"));
              assert.isTrue(
                terminal.type === "turn.terminal" &&
                  terminal.status === "completed" &&
                  terminal.runOrdinal === 2,
              );
              const reply = c.events.findLast((e) => e.type === "message.updated");
              assert.isTrue(
                reply?.type === "message.updated" &&
                  reply.message.text === "Late work done: שלום π." &&
                  !reply.message.streaming &&
                  reply.message.runId === `pi-real-run-wake-${stopped}-2`,
              );
            }
            assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
            assert.isTrue(Option.isNone(yield* packet.dispatchIfCurrent!(Effect.succeed("stale"))));
            assert.lengthOf(models, 1);
            assert.lengthOf(
              sent.filter((record) => record.type === "prompt"),
              1,
            );
            assert.lengthOf(
              c.events.filter((e) => e.type === "turn.terminal"),
              stopped ? 1 : 2,
            );
            if (stopped) {
              const replacement = yield* h.open(thread.nativeThreadRef?.nativeId ?? undefined);
              const reused = yield* ensure(h, replacement);
              const next = yield* collect(replacement);
              yield* h.send(replacement, reused, 3, "Fresh owned reuse");
              const terminal = yield* next
                .take((e) => e.type === "turn.terminal")
                .pipe(Effect.timeout("10 seconds"));
              assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
              assert.lengthOf(models, 2);
            }
          }),
        ),
      30000,
    );
  }
});
