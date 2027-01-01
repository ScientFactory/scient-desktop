import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const layerServerConfig = () =>
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-secret-store-test-" });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "ServerSecretStore temporary files",
  (it) => {
    it.effect("reclaims a write's temporary file a crash left, never one still in flight", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        // A fixed now: the stale file was last written an hour before it, the fresh one at it.
        const now = 1_800_000_000_000;
        yield* TestClock.setTime(now);
        const directory = (yield* ServerSecretStore.make).directory!;
        const uuid = "0f0f0f0f-1111-4222-8333-444455556666";
        const stale = `${directory}/accounts-value-${uuid}.bin.${uuid}.tmp`;
        const fresh = `${directory}/accounts-value-${uuid}.bin.${uuid.replace("0f", "1e")}.tmp`;
        yield* fileSystem.writeFileString(stale, "ciphertext");
        yield* fileSystem.writeFileString(fresh, "ciphertext");
        yield* fileSystem.utimes(stale, (now - 60 * 60_000) / 1000, (now - 60 * 60_000) / 1000);
        yield* fileSystem.utimes(fresh, now / 1000, now / 1000);
        // The server starts again.
        const restarted = yield* ServerSecretStore.make;
        assert.isFalse(yield* fileSystem.exists(stale));
        assert.isTrue(yield* fileSystem.exists(fresh));
        // Once the fresh one ages out, the writer's next look reclaims it too.
        yield* TestClock.adjust("11 minutes");
        yield* restarted.reclaimTemporary!;
        assert.isFalse(yield* fileSystem.exists(fresh));
      }).pipe(Effect.provide(layerServerConfig())),
    );

    it.effect("never reclaims the temporary file of a write still running, however old", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const entered = yield* Deferred.make<string>();
        const release = yield* Deferred.make<void>();
        // A write whose rename stalls (a slow disk) past the age a crash's leftover is reclaimed at.
        const stalling: FileSystem.FileSystem = {
          ...fileSystem,
          rename: (from, to) =>
            Deferred.succeed(entered, String(from)).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(fileSystem.rename(from, to)),
            ),
        };
        const store = yield* ServerSecretStore.make.pipe(
          Effect.provideService(FileSystem.FileSystem, stalling),
        );
        const write = yield* store
          .set("session-signing-key", Uint8Array.from([1, 2, 3]))
          .pipe(Effect.forkChild);
        const temporary = yield* Deferred.await(entered);
        const modified = Option.getOrThrow((yield* fileSystem.stat(temporary)).mtime).getTime();
        yield* TestClock.setTime(modified + 11 * 60_000);
        yield* store.reclaimTemporary!;
        assert.isTrue(yield* fileSystem.exists(temporary));
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(write);
        const stored = yield* store.get("session-signing-key");
        assert.deepEqual(Array.from(Option.getOrThrow(stored)), [1, 2, 3]);
      }).pipe(Effect.provide(layerServerConfig())),
    );
  },
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "ServerSecretStore permissions and durability",
  (it) => {
    it.effect("uses restrictive permissions for the secret directory and files", () =>
      Effect.gen(function* () {
        const chmodCalls: Array<{ readonly path: string; readonly mode: number }> = [];
        const layerRecordingFileSystem = Layer.effect(
          FileSystem.FileSystem,
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;

            return {
              ...fileSystem,
              // The real directory lets replace open and sync its temporary file; only
              // permission changes and the rename are recorded.
              rename: () => Effect.void,
              chmod: (path, mode) =>
                Effect.sync(() => {
                  chmodCalls.push({ path: String(path), mode });
                }),
            } satisfies FileSystem.FileSystem;
          }),
        ).pipe(Layer.provide(NodeServices.layer));

        yield* Effect.gen(function* () {
          const secretStore = yield* ServerSecretStore.ServerSecretStore;
          yield* secretStore.set("session-signing-key", Uint8Array.from([1, 2, 3]));
        }).pipe(
          Effect.provide(
            ServerSecretStore.layer.pipe(
              Layer.provide(layerServerConfig()),
              Layer.provideMerge(layerRecordingFileSystem),
            ),
          ),
        );

        assert.isTrue(
          chmodCalls.some((call) => call.mode === 0o700 && /[\\/]secrets$/.test(call.path)),
        );
        assert.isAtLeast(chmodCalls.filter((call) => call.mode === 0o600).length, 2);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    const syncFailure = (code: string, method: string) =>
      PlatformError.systemError({
        _tag: "Unknown",
        module: "FileSystem",
        method,
        cause: Object.assign(new Error(code), { code }),
      });
    const layerSyncFileSystem = (options: {
      readonly dataSync?: string;
      readonly directoryOpen?: string;
    }) =>
      Layer.effect(
        FileSystem.FileSystem,
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          return {
            ...fileSystem,
            open: (path, openOptions) => {
              if (openOptions?.flag === "r" && options.directoryOpen !== undefined) {
                return Effect.fail(syncFailure(options.directoryOpen, "open"));
              }
              const failure = options.dataSync;
              return fileSystem.open(path, openOptions).pipe(
                Effect.map((file) =>
                  openOptions?.flag === "w" && failure !== undefined
                    ? new Proxy(file, {
                        get: (target, key) =>
                          key === "sync"
                            ? Effect.fail(syncFailure(failure, "sync"))
                            : Reflect.get(target, key, target),
                      })
                    : file,
                ),
              );
            },
          } satisfies FileSystem.FileSystem;
        }),
      ).pipe(Layer.provide(NodeServices.layer));
    const withStore = <A, E>(
      fileSystemLayer: Layer.Layer<FileSystem.FileSystem>,
      use: (store: ServerSecretStore.ServerSecretStore["Service"]) => Effect.Effect<A, E>,
    ) =>
      Effect.flatMap(ServerSecretStore.ServerSecretStore, use).pipe(
        Effect.provide(
          ServerSecretStore.layer.pipe(
            Layer.provide(layerServerConfig()),
            Layer.provideMerge(fileSystemLayer),
          ),
        ),
      );

    it.effect("fails a replace whose data cannot be synced instead of acknowledging it", () =>
      withStore(layerSyncFileSystem({ dataSync: "EIO" }), (secretStore) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(secretStore.set("connector-sync", Uint8Array.from([1])));
          assert.instanceOf(error, ServerSecretStore.SecretStorePersistError);
          assert.isTrue(Option.isNone(yield* secretStore.get("connector-sync")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    );
    it.effect("fails directory sync errors but skips platforms that cannot sync a directory", () =>
      Effect.gen(function* () {
        yield* withStore(layerSyncFileSystem({ directoryOpen: "EIO" }), (failing) =>
          Effect.gen(function* () {
            assert.instanceOf(
              yield* Effect.flip(failing.set("connector-sync", Uint8Array.from([1]))),
              ServerSecretStore.SecretStorePersistError,
            );
            assert.instanceOf(
              yield* Effect.flip(failing.create("connector-created", Uint8Array.from([3]))),
              ServerSecretStore.SecretStorePersistError,
            );
            assert.instanceOf(
              yield* Effect.flip(failing.remove("connector-sync")),
              ServerSecretStore.SecretStoreRemoveError,
            );
          }),
        );
        yield* withStore(layerSyncFileSystem({ directoryOpen: "EISDIR" }), (unsupported) =>
          Effect.gen(function* () {
            yield* unsupported.set("connector-sync", Uint8Array.from([2]));
            yield* unsupported.create("connector-created", Uint8Array.from([3]));
            yield* unsupported.remove("connector-created");
            assert.deepStrictEqual(
              Option.map(yield* unsupported.get("connector-sync"), (bytes) => [...bytes]),
              Option.some([2]),
            );
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    );
  },
);
