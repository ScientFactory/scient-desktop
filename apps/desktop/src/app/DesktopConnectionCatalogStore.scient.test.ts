import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

const encodeLegacySavedEnvironments = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literal(1), records: Schema.Array(Schema.Unknown) }),
  ),
);

function layerObservedSafeStorageFor(calls: Ref.Ref<readonly string[]>, available: boolean | null) {
  const record = (operation: string) => Ref.update(calls, (current) => [...current, operation]);
  return Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
    isEncryptionAvailable: record("isEncryptionAvailable").pipe(
      Effect.andThen(
        available === null
          ? Effect.die("Empty connection catalogs must not access secure storage")
          : Effect.succeed(available),
      ),
    ),
    encryptString: () =>
      record("encryptString").pipe(Effect.andThen(Effect.die("Unexpected encryption"))),
    decryptString: () =>
      record("decryptString").pipe(Effect.andThen(Effect.die("Unexpected decryption"))),
    selectedStorageBackend: record("selectedStorageBackend").pipe(Effect.as(Option.none())),
  } satisfies ElectronSafeStorage.ElectronSafeStorage["Service"]);
}

function layerFor(
  baseDir: string,
  layerSafeStorage: Layer.Layer<ElectronSafeStorage.ElectronSafeStorage>,
) {
  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: "darwin",
    processArch: "arm64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ SCIENT_NEXT_HOME: baseDir })),
    ),
  );
  const layerDependencies = Layer.mergeAll(
    layerEnvironment,
    layerSafeStorage,
    NodeServices.layer,
    NodeCrypto.layer,
  );
  const layerSavedEnvironments = DesktopSavedEnvironments.layer.pipe(
    Layer.provideMerge(layerDependencies),
  );
  return DesktopConnectionCatalogStore.layer.pipe(
    Layer.provideMerge(layerSavedEnvironments),
    Layer.provideMerge(layerDependencies),
  );
}

// regression: 43220d4af7 fix(desktop): avoid Keychain access for empty connection catalogs
const withObservedStore = <A, E, R>(
  effect: Effect.Effect<A, E, R | DesktopConnectionCatalogStore.DesktopConnectionCatalogStore>,
  calls: Ref.Ref<readonly string[]>,
  available: boolean | null,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-connection-catalog-test-",
    });
    return yield* effect.pipe(
      Effect.provide(layerFor(baseDir, layerObservedSafeStorageFor(calls, available))),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const catalogExists = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem.exists(path.join(environment.stateDir, "connection-catalog.json"));
});

describe("DesktopConnectionCatalogStore secure storage access", () => {
  it.effect.each(["missing", "empty"] as const)(
    "does not access secure storage for a %s legacy registry",
    (registry) =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<readonly string[]>([]);
        yield* withObservedStore(
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            const environment = yield* DesktopEnvironment.DesktopEnvironment;
            const fileSystem = yield* FileSystem.FileSystem;
            if (registry === "empty") {
              yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
              yield* fileSystem.writeFileString(
                environment.savedEnvironmentRegistryPath,
                '{"version":1,"records":[]}',
              );
            }
            assert.deepStrictEqual(yield* store.get, Option.none());
            assert.deepStrictEqual(yield* Ref.get(calls), []);
            assert.isFalse(yield* catalogExists);
          }),
          calls,
          null,
        );
      }),
  );

  it.effect("reports corrupt legacy metadata without accessing secure storage", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make<readonly string[]>([]);
      yield* withObservedStore(
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          const environment = yield* DesktopEnvironment.DesktopEnvironment;
          const fileSystem = yield* FileSystem.FileSystem;
          yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
          yield* fileSystem.writeFileString(environment.savedEnvironmentRegistryPath, "{not-json");
          const error = yield* store.get.pipe(Effect.flip);
          assert.instanceOf(
            error,
            DesktopConnectionCatalogStore.DesktopConnectionCatalogStoreMigrationError,
          );
          assert.equal(error.operation, "read-legacy-registry");
          assert.deepStrictEqual(yield* Ref.get(calls), []);
          assert.equal(
            yield* fileSystem.readFileString(environment.savedEnvironmentRegistryPath),
            "{not-json",
          );
          assert.isFalse(yield* catalogExists);
        }),
        calls,
        null,
      );
    }),
  );

  it.effect(
    "does not read legacy secrets or write a catalog when secure storage is unavailable",
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<readonly string[]>([]);
        yield* withObservedStore(
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            const environment = yield* DesktopEnvironment.DesktopEnvironment;
            const fileSystem = yield* FileSystem.FileSystem;
            yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
            const registry = yield* encodeLegacySavedEnvironments({
              version: 1,
              records: [
                {
                  environmentId: EnvironmentId.make("protected-legacy-environment"),
                  label: "Protected",
                  httpBaseUrl: "https://protected.example.com/",
                  wsBaseUrl: "wss://protected.example.com/",
                  createdAt: "2026-06-01T00:00:00.000Z",
                  lastConnectedAt: null,
                  encryptedBearerToken: "not-base64",
                },
              ],
            });
            yield* fileSystem.writeFileString(environment.savedEnvironmentRegistryPath, registry);
            assert.deepStrictEqual(yield* store.get, Option.none());
            assert.deepStrictEqual(yield* Ref.get(calls), ["isEncryptionAvailable"]);
            assert.equal(
              yield* fileSystem.readFileString(environment.savedEnvironmentRegistryPath),
              registry,
            );
            assert.isFalse(yield* catalogExists);
          }),
          calls,
          false,
        );
      }),
  );
});
