import * as AcpError from "./errors.ts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { it, assert } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";

import * as AcpSchema from "./schema.ts";
import * as AcpProtocol from "./protocol.ts";
import { encodeJsonl, jsonRpcNotification, jsonRpcResponse } from "./_internal/shared.ts";
import { makeInMemoryStdio } from "./_internal/stdio.ts";

const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const SessionUpdateNotification = jsonRpcNotification(
  "session/update",
  AcpSchema.SessionNotification,
);
const ExtResponse = jsonRpcResponse(Schema.Struct({ ok: Schema.Boolean }));
const encoder = new TextEncoder();

it.layer(NodeServices.layer)("effect-acp protocol (Scient)", (it) => {
  it.effect("reports a request's id when sent and its response in arrival order", () =>
    Effect.gen(function* () {
      const { stdio, input, output } = yield* makeInMemoryStdio();
      const arrivals: Array<string> = [];
      const chunks = yield* Queue.unbounded<unknown>();
      const transport = yield* AcpProtocol.makeAcpPatchedProtocol({
        stdio,
        serverRequestMethods: new Set(),
        onNotification: (notification) =>
          Effect.gen(function* () {
            if (notification._tag !== "SessionUpdate") return;
            const { update } = notification.params;
            arrivals.push(`update:${update.sessionUpdate}`);
            if (update.sessionUpdate === "agent_message_chunk")
              yield* Queue.offer(chunks, update.content);
          }),
        onRequest: (request) =>
          Effect.sync(() => {
            arrivals.push(`request:${request.method}:${String(request.requestId)}`);
          }),
        onResponse: (response) =>
          Effect.sync(() => {
            arrivals.push(`response:${String(response.requestId)}`);
          }),
      });
      const delivered = yield* Deferred.make<void>();
      yield* transport.clientProtocol
        .run(0, () => Deferred.succeed(delivered, undefined).pipe(Effect.asVoid))
        .pipe(Effect.forkScoped);
      yield* transport.clientProtocol.send(0, {
        _tag: "Request",
        id: "7",
        tag: "session/set_config_option",
        payload: { sessionId: "session-1", configId: "model", value: "a" },
        headers: [],
      });
      // Known before the request's bytes go out, so its response cannot come first.
      assert.deepEqual(arrivals, ["request:session/set_config_option:7"]);
      yield* Queue.take(output);
      // A response to an extension request is not the generated client's.
      const extension = yield* transport
        .request("x/test", { hello: "world" })
        .pipe(Effect.forkScoped);
      yield* Queue.take(output);
      yield* Queue.offer(
        input,
        yield* encodeJsonl(ExtResponse, { jsonrpc: "2.0", id: 1, result: { ok: true } }),
      );
      yield* Fiber.join(extension);
      const update = (text: string) =>
        encodeJsonl(SessionUpdateNotification, {
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "session-1",
            update: {
              sessionUpdate: "agent_message_chunk",
              messageId: "message-1",
              content: { type: "text", text },
            },
          },
        });
      // One chunk: an update, the response, and an update right behind it.
      const chunk = new Uint8Array([
        ...(yield* update("before")),
        ...encoder.encode(`${encodeUnknownJson({ jsonrpc: "2.0", id: 7, result: {} })}\n`),
        ...(yield* update("after")),
      ]);
      yield* Queue.offer(input, chunk);
      yield* Deferred.await(delivered);
      assert.deepEqual(yield* Queue.takeN(chunks, 2), [
        { type: "text", text: "before" },
        { type: "text", text: "after" },
      ]);
      assert.deepEqual(arrivals, [
        "request:session/set_config_option:7",
        "update:agent_message_chunk",
        "response:7",
        "update:agent_message_chunk",
      ]);
    }),
  );

  it.effect(
    "fences the whole decoded array before a yielding logger and through ordered updates and responses",
    () =>
      Effect.gen(function* () {
        const { stdio, input, output } = yield* makeInMemoryStdio();
        const order: string[] = [];
        const logged = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const ended = yield* Deferred.make<void>();
        const transport = yield* AcpProtocol.makeAcpPatchedProtocol({
          stdio,
          serverRequestMethods: new Set(),
          logIncoming: true,
          logger: (event) =>
            event.stage === "decoded"
              ? Effect.sync(() => {
                  order.push("logged");
                }).pipe(
                  Effect.andThen(Deferred.succeed(logged, undefined)),
                  Effect.andThen(Deferred.await(release)),
                )
              : Effect.void,
          onDecodedBatch: (phase) =>
            Effect.sync(() => {
              order.push(phase);
            }).pipe(
              Effect.andThen(
                phase === "end"
                  ? Deferred.succeed(ended, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              ),
            ),
          onNotification: () =>
            Effect.sync(() => {
              order.push("update");
            }),
          onResponse: () =>
            Effect.sync(() => {
              order.push("response");
            }),
        });
        yield* transport.clientProtocol.run(0, () => Effect.void).pipe(Effect.forkScoped);
        yield* transport.clientProtocol.send(0, {
          _tag: "Request",
          id: "7",
          tag: "session/set_config_option",
          payload: { sessionId: "session-1", configId: "model", value: "a" },
          headers: [],
        });
        yield* Queue.take(output);
        const frame = encoder.encode(
          [
            encodeUnknownJson({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "session-1",
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "first" },
                },
              },
            }),
            encodeUnknownJson({ jsonrpc: "2.0", id: 7, result: {} }),
            encodeUnknownJson({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "session-1",
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "last" },
                },
              },
            }),
            "",
          ].join("\n"),
        );
        yield* Queue.offer(input, frame);
        yield* Deferred.await(logged);
        assert.deepEqual(order, ["begin", "logged"]);
        yield* Deferred.succeed(release, undefined);
        yield* Deferred.await(ended);
        assert.deepEqual(order, ["begin", "logged", "update", "response", "update", "end"]);
      }),
  );

  it.effect(
    "observes a decoded array with logging disabled and closes its fence on interruption",
    () =>
      Effect.gen(function* () {
        const { stdio, input } = yield* makeInMemoryStdio();
        const order: string[] = [];
        const entered = yield* Deferred.make<void>();
        const readerScope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(readerScope, Exit.void));
        yield* AcpProtocol.makeAcpPatchedProtocol({
          stdio,
          serverRequestMethods: new Set(),
          onDecodedBatch: (phase) =>
            Effect.sync(() => {
              order.push(phase);
            }),
          onNotification: () =>
            Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        }).pipe(Effect.provideService(Scope.Scope, readerScope));
        yield* Queue.offer(
          input,
          encoder.encode(
            encodeUnknownJson({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "session-1",
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "last" },
                },
              },
            }) + "\n",
          ),
        );
        yield* Deferred.await(entered);
        assert.deepEqual(order, ["begin"]);
        yield* Scope.close(readerScope, Exit.void);
        assert.deepEqual(order, ["begin", "failed"]);
      }),
  );

  it.effect("reports a request as sent only when it is handed to the writer", () =>
    Effect.gen(function* () {
      const { stdio, output } = yield* makeInMemoryStdio();
      const sent: Array<string> = [];
      const logging = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const transport = yield* AcpProtocol.makeAcpPatchedProtocol({
        stdio,
        serverRequestMethods: new Set(),
        logOutgoing: true,
        // A log flush that has not returned yet: nothing is written while it waits.
        logger: () =>
          Deferred.succeed(logging, undefined).pipe(Effect.andThen(Deferred.await(release))),
        onRequest: (request) =>
          Effect.sync(() => {
            sent.push(`${request.method}:${String(request.requestId)}`);
          }),
      });
      const request = (id: string) =>
        transport.clientProtocol.send(0, {
          _tag: "Request",
          id,
          tag: "session/prompt",
          payload: { sessionId: "session-1", prompt: [] },
          headers: [],
        });
      const stopped = yield* request("1").pipe(Effect.forkScoped);
      yield* Deferred.await(logging);
      yield* Fiber.interrupt(stopped);
      // Stopped before the write: not sent, and nothing reached the agent.
      assert.deepEqual(sent, []);
      assert.equal(Option.isNone(yield* Queue.poll(output)), true);
      yield* Deferred.succeed(release, undefined);
      yield* request("2");
      assert.deepEqual(sent, ["session/prompt:2"]);
      assert.include(yield* Queue.take(output), '"id":"2"');
    }),
  );

  it.effect("classifies an exited native child when its writer fails first", () =>
    Effect.gen(function* () {
      const terminated = yield* Deferred.make<AcpError.AcpError>();
      const nativeExit = new AcpError.AcpProcessExitedError({ code: 3, pid: 123 });
      const transport = yield* AcpProtocol.makeAcpPatchedProtocol({
        stdio: Stdio.make({
          args: Effect.succeed([]),
          stdin: Stream.never,
          stdout: () => Sink.forEach(() => Effect.die("closed native stdin")),
          stderr: () => Sink.drain,
        }),
        terminationError: Effect.succeed(nativeExit),
        serverRequestMethods: new Set(),
        onTermination: (error) => Deferred.succeed(terminated, error).pipe(Effect.asVoid),
      });
      yield* transport.serverProtocol
        .send(0, {
          _tag: "Exit",
          requestId: "native-exit",
          exit: { _tag: "Success", value: {} },
        })
        .pipe(Effect.exit);
      assert.strictEqual(yield* Deferred.await(terminated), nativeExit);
    }),
  );

  it.effect("falls back to a transport error when exit classification stalls", () =>
    Effect.gen(function* () {
      const classificationStarted = yield* Deferred.make<void>();
      const terminated = yield* Deferred.make<AcpError.AcpError>();
      const transport = yield* AcpProtocol.makeAcpPatchedProtocol({
        stdio: Stdio.make({
          args: Effect.succeed([]),
          stdin: Stream.never,
          stdout: () => Sink.forEach(() => Effect.die("stdout failed")),
          stderr: () => Sink.drain,
        }),
        terminationError: Deferred.succeed(classificationStarted, undefined).pipe(
          Effect.andThen(Effect.never),
        ),
        serverRequestMethods: new Set(),
        onTermination: (error) => Deferred.succeed(terminated, error).pipe(Effect.asVoid),
      });
      yield* transport.serverProtocol
        .send(0, { _tag: "Exit", requestId: "stalled", exit: { _tag: "Success", value: {} } })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Deferred.await(classificationStarted);
      yield* TestClock.adjust("250 millis");
      assert.instanceOf(yield* Deferred.await(terminated), AcpError.AcpTransportError);
    }),
  );
});
