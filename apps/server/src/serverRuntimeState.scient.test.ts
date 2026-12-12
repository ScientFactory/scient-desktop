import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "./processRunner.ts";
import * as ServerOwnership from "./serverOwnership.ts";
import * as ServerRuntimeState from "./serverRuntimeState.ts";

describe("server ownership (Scient)", () => {
  // An empty home, so no boot service unit installed on this machine is read.
  const layerOwnership = Layer.mergeAll(
    ProcessRunner.layer,
    Layer.effect(
      HostProcess.HomeDirectory,
      Effect.gen(function* () {
        return yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      }),
    ),
    Layer.succeed(HostProcess.Environment, {}),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
  const makeState = ServerRuntimeState.makePersistedServerRuntimeState({
    config: { host: undefined, devUrl: undefined },
    port: 3773,
  });

  // A launch during a database repair waits for it instead of failing.
  it.effect("waits for a database repair to finish instead of failing the launch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-owner-repair-" });
      const statePath = path.join(root, "server-runtime.json");
      const marker = path.join(root, "maintenance-in-progress");
      const finished = yield* Deferred.make<void>();
      const holding = yield* Deferred.make<void>();
      const repair = yield* Effect.forkChild(
        Effect.scoped(
          ServerOwnership.holdServerOwnershipForMaintenance(statePath).pipe(
            Effect.andThen(Deferred.succeed(holding, undefined)),
            Effect.andThen(Deferred.await(finished)),
          ),
        ),
      );
      yield* Deferred.await(holding);
      assert.isTrue(yield* fs.exists(marker));
      const launch = yield* Effect.forkChild(
        Effect.scoped(ServerOwnership.acquireServerOwnership(statePath)).pipe(Effect.result),
      );
      yield* TestClock.adjust("5 seconds");
      assert.isUndefined(launch.pollUnsafe(), "the launch waits while the repair runs");
      yield* Deferred.succeed(finished, undefined);
      yield* Fiber.join(repair);
      assert.isFalse(yield* fs.exists(marker));
      yield* TestClock.adjust("2 seconds");
      assert.equal((yield* Fiber.join(launch))._tag, "Success");
    }).pipe(Effect.provide(layerOwnership)),
  );

  it.effect("lets a launch waiting for a repair be cancelled", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-owner-cancel-" });
      const statePath = path.join(root, "server-runtime.json");
      const finished = yield* Deferred.make<void>();
      const holding = yield* Deferred.make<void>();
      const repair = yield* Effect.forkChild(
        Effect.scoped(
          ServerOwnership.holdServerOwnershipForMaintenance(statePath).pipe(
            Effect.andThen(Deferred.succeed(holding, undefined)),
            Effect.andThen(Deferred.await(finished)),
          ),
        ),
      );
      yield* Deferred.await(holding);
      const launch = yield* Effect.forkChild(
        Effect.scoped(ServerOwnership.acquireServerOwnership(statePath)),
      );
      yield* TestClock.adjust("3 seconds");
      // Cancelling finishes while the repair still holds the lock.
      yield* Fiber.interrupt(launch);
      assert.isUndefined(repair.pollUnsafe());
      yield* Deferred.succeed(finished, undefined);
      yield* Fiber.join(repair);
    }).pipe(Effect.provide(layerOwnership)),
  );

  // A stale pre-lock record whose PID now names a SYSTEM process: its start time
  // is readable only through CIM, and it started after the record was written.
  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
    "ignores a stale record whose PID now names a SYSTEM process",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-owner-system-" });
        const statePath = path.join(root, "server-runtime.json");
        const state = yield* makeState;
        yield* ServerRuntimeState.persistServerRuntimeState({
          path: statePath,
          state: { ...state, pid: 4, startedAt: "2000-01-01T00:00:00.000Z" },
        });
        yield* Effect.scoped(ServerOwnership.acquireServerOwnership(statePath));
      }).pipe(Effect.provide(layerOwnership)),
  );
});
