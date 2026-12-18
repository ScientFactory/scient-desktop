// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as EffectAcpErrors from "effect-acp/errors";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const mockAgentPath = NodePath.join(__dirname, "../../../scripts/acp-mock-agent.ts");
const mockAgentCommand = process.execPath;
const mockAgentArgs = [mockAgentPath];
const mockRuntimeOptions = {
  spawn: { command: mockAgentCommand, args: mockAgentArgs },
  cwd: process.cwd(),
  clientInfo: { name: "t3-test", version: "0.0.0" },
  authMethodId: "test",
} satisfies AcpSessionRuntime.AcpSessionRuntimeOptions;

describe("AcpSessionRuntime (Scient)", () => {
  it.effect("confirmed requests accept full snapshots and propagate model rejections", () =>
    Effect.gen(function* () {
      for (const rejected of [false, true]) {
        const runtime = yield* AcpSessionRuntime.make({
          ...mockRuntimeOptions,
          configOptionTransport: "request-confirmed",
          spawn: {
            ...mockRuntimeOptions.spawn,
            env: rejected ? { T3_ACP_FAIL_SET_CONFIG_OPTION: "1" } : {},
          },
        });
        yield* runtime.start();
        const before = yield* runtime.getConfigOptions;
        const result = yield* Effect.result(runtime.setModel("composer-2"));
        if (rejected) {
          expect(result._tag).toBe("Failure");
          expect(yield* runtime.getConfigOptions).toEqual(before);
        } else {
          expect(result._tag).toBe("Success");
          expect(
            (yield* runtime.getConfigOptions).find((option) => option.id === "model")?.currentValue,
          ).toBe("composer-2");
        }
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("does not invent a confirmed model from an empty acknowledgement", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const runtime = yield* AcpSessionRuntime.make({
        ...mockRuntimeOptions,
        configOptionTransport: "request-confirmed",
        configOptionSettleTimeout: "1 second",
        spawn: { ...mockRuntimeOptions.spawn, env: { T3_ACP_DROID_EMPTY_CONFIG_RESPONSE: "1" } },
        requestLogger: (event) =>
          event.method === "session/set_config_option" && event.status === "started"
            ? Deferred.succeed(started, undefined).pipe(Effect.asVoid)
            : Effect.void,
      });
      yield* runtime.start();
      const before = yield* runtime.getConfigOptions;
      const pending = yield* Effect.result(runtime.setModel("composer-2")).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(pending);
      expect(result._tag).toBe("Failure");
      expect(yield* runtime.getConfigOptions).toEqual(before);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("shares initialize across a concurrent probe and full session startup", () => {
    const requestEvents: Array<AcpSessionRuntime.AcpSessionRequestLogEvent> = [];
    return Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime.AcpSessionRuntime;
      const [initialized, started] = yield* Effect.all([runtime.initialize(), runtime.start()], {
        concurrency: "unbounded",
      });

      expect(started.initializeResult).toEqual(initialized);
      expect(
        requestEvents.filter(
          (event) => event.status === "started" && event.method === "initialize",
        ),
      ).toHaveLength(1);
      expect(
        requestEvents.filter((event) => event.status === "started").map((event) => event.method),
      ).toEqual(["initialize", "authenticate", "session/new"]);
    }).pipe(
      Effect.provide(
        AcpSessionRuntime.layer({
          spawn: { command: mockAgentCommand, args: mockAgentArgs },
          cwd: process.cwd(),
          clientInfo: { name: "t3-probe-start-test", version: "0.0.0" },
          authMethodId: "test",
          authenticateEagerly: true,
          requestLogger: (event) =>
            Effect.sync(() => requestEvents.push(event)).pipe(Effect.asVoid),
        }),
      ),
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
  });

  const droidOrderedRuntime = (env: Record<string, string>) =>
    AcpSessionRuntime.make({
      ...mockRuntimeOptions,
      configOptionTransport: "request-confirmed",
      // Far above the expected settle time, so a wait for it shows as a failure.
      configOptionSettleTimeout: "30 seconds",
      spawn: {
        ...mockRuntimeOptions.spawn,
        env: { T3_ACP_DROID_ASYNC_CONFIG_REFRESH: "1", ...env },
      },
    });

  it.live("fails a confirmed write at once when the agent applies another value", () =>
    Effect.gen(function* () {
      const runtime = yield* droidOrderedRuntime({
        T3_ACP_DROID_AUTONOMY: "normal",
        T3_ACP_DROID_AUTONOMY_LOCKED: "1",
      });
      yield* runtime.start();
      const startedAt = yield* Clock.currentTimeMillis;
      const result = yield* Effect.exit(runtime.setConfigOption("autonomy_level", "auto-high"));
      const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
      expect(Exit.isFailure(result)).toBe(true);
      const error = Exit.isFailure(result) ? Cause.squash(result.cause) : undefined;
      expect(error).toBeInstanceOf(EffectAcpErrors.AcpRequestError);
      expect(String((error as Error).message)).toBe(
        'The agent applied autonomy_level "normal" instead of "auto-high".',
      );
      expect((error as EffectAcpErrors.AcpRequestError).data).toEqual({
        configId: "autonomy_level",
        requestedValue: "auto-high",
        appliedValue: "normal",
      });
      expect(elapsed).toBeLessThan(3_000);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("tracks a successful config write when the agent returns an empty response", () =>
    Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime.AcpSessionRuntime;
      yield* runtime.start();
      const updates = yield* Stream.toPull(
        runtime.getEvents().pipe(Stream.filter((event) => event._tag === "ConfigOptionsUpdated")),
      );

      yield* runtime.setConfigOption("mode", "code");
      const configOptions = yield* runtime.getConfigOptions;
      expect((yield* updates)[0]?.configOptions).toEqual(configOptions);
      const modeOption = configOptions.find((option) => option.id === "mode");
      expect(modeOption?.currentValue).toBe("code");
    }).pipe(
      Effect.provide(
        AcpSessionRuntime.layer({
          spawn: {
            command: mockAgentCommand,
            args: mockAgentArgs,
            env: { T3_ACP_DROID_EMPTY_CONFIG_RESPONSE: "1" },
          },
          cwd: process.cwd(),
          clientCapabilities: {
            _meta: { parameterizedModelPicker: true },
          },
          clientInfo: { name: "t3-test", version: "0.0.0" },
          authMethodId: "test",
        }),
      ),
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  );
});
