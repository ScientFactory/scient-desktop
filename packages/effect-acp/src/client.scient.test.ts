import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, assert } from "@effect/vitest";

import * as AcpClient from "./client.ts";
import * as AcpSchema from "./_generated/schema.gen.ts";
import * as AcpSchemaV1 from "./_generated/schema-v1.gen.ts";
import * as AcpError from "./errors.ts";
import { encodeJsonl, jsonRpcRequest, jsonRpcResponse } from "./_internal/shared.ts";
import { makeInMemoryStdio } from "./_internal/stdio.ts";

import antigravityInitialize from "../test/fixtures/antigravity-initialize.json" with { type: "json" };

const InitializeRequestV1 = jsonRpcRequest("initialize", AcpSchemaV1.InitializeRequest);
const InitializeResponseV1 = jsonRpcResponse(AcpSchemaV1.InitializeResponse);
const PromptResponseV1 = jsonRpcResponse(AcpSchemaV1.PromptResponse);
const PromptRequest = jsonRpcRequest("session/prompt", AcpSchema.PromptRequest);
const PromptResponse = jsonRpcResponse(AcpSchema.PromptResponse);
const decodePromptRequestLine = Schema.decodeEffect(Schema.fromJsonString(PromptRequest));
const encodeUnknownJsonString = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encoder = new TextEncoder();

it.layer(NodeServices.layer)("effect-acp client (Scient)", (it) => {
  it.effect.each(
    (["blocked", "defect", "throw"] as const).map((observer) => ({
      caseTitle: `cleans pending prompts before a ${observer} termination observer`,
      observer,
    })),
  )("$caseTitle", ({ observer }) =>
    Effect.gen(function* () {
      const { stdio, input, output } = yield* makeInMemoryStdio();
      const acknowledged = yield* Deferred.make<void>();
      const acp = yield* AcpClient.make(stdio, {
        onResponse: () => Deferred.succeed(acknowledged, undefined).pipe(Effect.asVoid),
        onTermination: () => {
          if (observer === "throw") throw new Error("observer threw");
          return observer === "defect" ? Effect.die("observer defect") : Effect.never;
        },
      });
      const pending = yield* acp.agent
        .prompt({ sessionId: "session-1", prompt: [{ type: "text", text: "pending" }] })
        .pipe(Effect.forkScoped);
      const request = yield* decodePromptRequestLine(yield* Queue.take(output));
      yield* Queue.offer(
        input,
        yield* encodeJsonl(PromptResponse, { jsonrpc: "2.0", id: request.id, result: {} }),
      );
      yield* Deferred.await(acknowledged);
      yield* Queue.end(input);
      const failure = yield* Fiber.join(pending).pipe(Effect.flip);
      assert.instanceOf(failure, AcpError.AcpInputStreamEndedError);
      const next = yield* acp.agent
        .prompt({ sessionId: "session-1", prompt: [{ type: "text", text: "after exit" }] })
        .pipe(Effect.flip);
      assert.strictEqual(next, failure);
    }),
  );

  it.effect("normalizes v1 grouped config options and keeps response errors typed", () =>
    Effect.gen(function* () {
      const { stdio, input, output } = yield* makeInMemoryStdio();
      const scope = yield* Scope.make();
      const acp = yield* AcpClient.make(stdio).pipe(Effect.provideService(Scope.Scope, scope));
      // The client only picks a wire generation during initialize; without the
      // handshake it sends v2 requests, so negotiate v1 explicitly to match the
      // v1 request/response schemas this test drives.
      const initialize = yield* acp.agent
        .initialize({ protocolVersion: 1 })
        .pipe(Effect.forkScoped);
      const initializeRequest = yield* Queue.take(output).pipe(
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(InitializeRequestV1))),
      );
      yield* Queue.offer(
        input,
        yield* encodeJsonl(InitializeResponseV1, {
          jsonrpc: "2.0",
          id: initializeRequest.id,
          result: { ...antigravityInitialize, protocolVersion: 1 },
        }),
      );
      yield* Fiber.join(initialize);
      assert.equal(yield* acp.getProtocolGeneration, 1);

      // v1 agents name an option group `group`; the client hands it on as `groupId`.
      const option = {
        id: "native-mode",
        type: "select" as const,
        name: "Mode",
        currentValue: "yolo",
        options: [{ value: "yolo", name: "Full access" }],
      };
      const groupedOption = {
        ...option,
        id: "native-grouped-mode",
        options: [
          {
            group: "native-group",
            name: "Native group",
            _meta: { source: "agent" },
            options: option.options,
          },
        ],
      };
      const configWrite = yield* acp.agent
        .setSessionConfigOption({ sessionId: "session-1", configId: option.id, value: "yolo" })
        .pipe(Effect.forkScoped);
      const configRequest = yield* Queue.take(output).pipe(
        Effect.flatMap(
          Schema.decodeEffect(
            Schema.fromJsonString(jsonRpcRequest("session/set_config_option", Schema.Unknown)),
          ),
        ),
      );
      yield* Queue.offer(
        input,
        yield* encodeJsonl(jsonRpcResponse(Schema.Unknown), {
          jsonrpc: "2.0",
          id: configRequest.id,
          result: { configOptions: [option, groupedOption] },
        }),
      );
      assert.deepEqual(yield* Fiber.join(configWrite), {
        configOptions: [
          option,
          {
            ...groupedOption,
            options: [
              {
                groupId: "native-group",
                name: "Native group",
                _meta: { source: "agent" },
                options: option.options,
              },
            ],
          },
        ],
      });

      const failedPrompt = yield* acp.agent
        .prompt({
          sessionId: "session-1",
          prompt: [{ type: "text", text: "first" }],
        })
        .pipe(Effect.forkScoped);
      const failedRequest = yield* decodePromptRequestLine(yield* Queue.take(output));
      yield* Queue.offer(
        input,
        encoder.encode(
          `${encodeUnknownJsonString({
            jsonrpc: "2.0",
            id: failedRequest.id,
            error: {
              code: -32603,
              message: "Internal error: Agent error",
              data: "403 Complete 18+ age confirmation in OpenRouter settings.",
            },
          })}\n`,
        ),
      );

      const failure = yield* Fiber.join(failedPrompt).pipe(Effect.flip);
      assert.instanceOf(failure, AcpError.AcpRequestError);
      assert.deepInclude(failure, {
        code: -32603,
        errorMessage: "Internal error: Agent error",
        data: "403 Complete 18+ age confirmation in OpenRouter settings.",
        method: "session/prompt",
        operation: "receive-response",
      });

      const nextPrompt = yield* acp.agent
        .prompt({
          sessionId: "session-1",
          prompt: [{ type: "text", text: "second" }],
        })
        .pipe(Effect.forkScoped);
      const nextRequest = yield* decodePromptRequestLine(yield* Queue.take(output));
      yield* Queue.offer(
        input,
        yield* encodeJsonl(PromptResponseV1, {
          jsonrpc: "2.0",
          id: nextRequest.id,
          result: { stopReason: "end_turn" },
        }),
      );
      assert.deepEqual(yield* Fiber.join(nextPrompt), { stopReason: "end_turn" });
      yield* Scope.close(scope, Exit.void);
    }),
  );
  it.effect("sends the negotiated method for requests built before initialize", () =>
    Effect.gen(function* () {
      const { stdio, input, output } = yield* makeInMemoryStdio();
      const scope = yield* Scope.make();
      const acp = yield* AcpClient.make(stdio).pipe(Effect.provideService(Scope.Scope, scope));
      // A runtime builds its logout request when it is created, before any initialize.
      const logout = acp.agent.logout({});
      const authenticate = acp.agent.authenticate({ methodId: "oauth-personal" });

      const initializeFiber = yield* acp.agent
        .initialize({ protocolVersion: 1 })
        .pipe(Effect.forkScoped);
      const initializeRequest = yield* Queue.take(output).pipe(
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(InitializeRequestV1))),
      );
      yield* Queue.offer(
        input,
        yield* encodeJsonl(InitializeResponseV1, {
          jsonrpc: "2.0",
          id: initializeRequest.id,
          result: { ...antigravityInitialize, protocolVersion: 1 },
        }),
      );
      yield* Fiber.join(initializeFiber);

      const sentMethod = <A, E>(effect: Effect.Effect<A, E>) =>
        Effect.gen(function* () {
          const fiber = yield* effect.pipe(Effect.forkScoped);
          const request = yield* Queue.take(output).pipe(
            Effect.flatMap(
              Schema.decodeEffect(
                Schema.fromJsonString(Schema.Struct({ id: Schema.Number, method: Schema.String })),
              ),
            ),
          );
          yield* Queue.offer(
            input,
            yield* encodeJsonl(jsonRpcResponse(Schema.Unknown), {
              jsonrpc: "2.0",
              id: request.id,
              result: {},
            }),
          );
          yield* Fiber.join(fiber);
          return request.method;
        });
      assert.equal(yield* sentMethod(logout), "logout");
      assert.equal(yield* sentMethod(authenticate), "authenticate");
      yield* Scope.close(scope, Exit.void);
    }),
  );
});
