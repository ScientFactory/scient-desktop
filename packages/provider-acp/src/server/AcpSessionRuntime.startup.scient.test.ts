import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as AcpSessionRuntime from "./AcpSessionRuntime.ts";

it.effect.each([90, 300])(
  "applies the %i second handshake deadline to an unresponsive peer",
  (seconds) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "acp-cold-start-" });
      const waiting = yield* Deferred.make<void>();
      const runtime = yield* AcpSessionRuntime.make({
        spawn: { command: process.execPath, args: ["-e", "process.stdin.resume()"] },
        cwd,
        clientInfo: { name: "startup-fixture", version: "0.0.0" },
        authMethodId: undefined,
        ...(seconds === 300 ? { startupRequestTimeout: 300_000 } : {}),
        requestLogger: (event) =>
          event.method === "initialize" && event.status === "started"
            ? Deferred.succeed(waiting, undefined).pipe(Effect.asVoid)
            : Effect.void,
      });
      const start = yield* runtime.initialize().pipe(Effect.flip, Effect.forkScoped);
      yield* Deferred.await(waiting);
      yield* TestClock.adjust((seconds - 1) * 1000);
      expect(start.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(start)).toMatchObject({
        _tag: "AcpTransportError",
        method: "initialize",
      });
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
