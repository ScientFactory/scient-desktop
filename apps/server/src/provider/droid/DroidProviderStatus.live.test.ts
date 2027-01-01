// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DroidSettings } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as DateTime from "effect/DateTime";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { beforeAll } from "vite-plus/test";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { DroidDriver } from "../Drivers/DroidDriver.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ModelManifest from "../ModelManifest.ts";
import { awaitDroidHomeIdleOnClose } from "./DroidLiveHome.testkit.ts";
import { factoryFixtureBody, qualifyDroidTestBinary } from "./DroidLiveTestPreflight.ts";
import { layerConfigConsistentTestProviderHost } from "../testUtils/providerHost.ts";

const binary = process.env.SCIENT_DROID_TEST_BINARY;
beforeAll(() => qualifyDroidTestBinary(binary), 10_000);

const decodeDroidSettings = Schema.decodeSync(DroidSettings);
const EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const providerDependenciesLayer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "scient-droid-status-live-" }),
  ServerSettingsService.layerTest({ providerHealthRefreshInterval: Duration.millis(300) }),
  Layer.mock(BackgroundPolicy.BackgroundPolicy)({
    reportClientActivity: () => Effect.void,
    removeRpcClient: () => Effect.void,
    snapshot: Effect.succeed({
      hostPower: {
        source: "unknown",
        idle: "unknown",
        idleSeconds: null,
        locked: "unknown",
        suspended: false,
        onBattery: "unknown",
        lowPowerMode: "unknown",
        thermalState: "unknown",
        stale: true,
        updatedAt: EPOCH,
      },
      leases: [],
      activeForegroundLeaseCount: 0,
      activeScopeKeys: [],
      shouldRunOpportunisticWork: true,
      updatedAt: EPOCH,
    }),
    shouldRunScopeWork: () => Effect.succeed(true),
    shouldRunOpportunisticWork: Effect.succeed(true),
  }),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "0.0.0" }))),
    ),
  ),
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom))),
  Layer.provideMerge(ProviderContinuationRequests.layer),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(ProviderLatestVersions.layer),
  Layer.provideMerge(McpProviderSessions.layer),
);
const layer = layerConfigConsistentTestProviderHost.pipe(
  Layer.provideMerge(providerDependenciesLayer),
);

const sessionFiles = (home: string): ReadonlyArray<string> => {
  const directory = NodePath.join(home, ".factory", "sessions");
  return NodeFS.existsSync(directory)
    ? NodeFS.readdirSync(directory, { recursive: true })
        .map(String)
        .filter((name) => name.endsWith(".jsonl"))
    : [];
};

// Verified against Droid 0.229.0: a full probe starts one Droid session, which
// skill discovery reuses; periodic checks start none.
it.live.skipIf(!binary)(
  "real Droid: one session per full probe and none from periodic checks",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-droid-status-" });
      const home = NodePath.join(root, "home");
      const skill = NodePath.join(home, ".factory", "skills", "status-fixture");
      NodeFS.mkdirSync(skill, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(skill, "SKILL.md"),
        "---\nname: status-fixture\ndescription: Status probe fixture\n---\nTest only.\n",
      );
      // Every Factory request goes to this stub; no account or hosted inference is used.
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          NodeHttp.createServer((request, response) => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(factoryFixtureBody(request.url));
          }),
        ),
        (server) =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                server.close(() => resolve());
                server.closeAllConnections();
              }),
          ),
      );
      yield* Effect.promise(
        () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
      );
      // Droid's exit courier outlives it; the stub stays up until HOME is idle.
      yield* awaitDroidHomeIdleOnClose(home);
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const environment = Object.entries({
        HOME: home,
        FACTORY_PROFILE_DIR: NodePath.join(home, "profile"),
        FACTORY_API_KEY: "fk-fixture",
        FACTORY_API_BASE_URL: origin,
        FACTORY_TELEMETRY_INGEST_BASE_URL: origin,
        FACTORY_DROID_AUTO_UPDATE_ENABLED: "false",
        FACTORY_DISABLE_KEYRING: "true",
      }).map(([name, value]) => ({ name, value, sensitive: false }));
      // Every periodic check is observable: it spawns the binary for a
      // `--version` probe. Counting those spawns gives a real receipt for
      // "many checks ran" without waiting on the wall clock.
      const versionProbes = yield* Ref.make(0);
      const probeTarget = yield* Ref.make(Number.POSITIVE_INFINITY);
      const enoughProbes = yield* Deferred.make<void>();
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const countingSpawner = ChildProcessSpawner.ChildProcessSpawner.of({
        ...spawner,
        spawn: (command) =>
          spawner.spawn(command).pipe(
            Effect.tap(() =>
              Effect.gen(function* () {
                if (!("args" in command) || !command.args.includes("--version")) return;
                const count = yield* Ref.updateAndGet(versionProbes, (n) => n + 1);
                if (count >= (yield* Ref.get(probeTarget)))
                  yield* Deferred.succeed(enoughProbes, undefined);
              }),
            ),
          ),
      });
      const instance = yield* DroidDriver.create({
        instanceId: ProviderInstanceId.make("droid_status_live"),
        displayName: undefined,
        environment,
        enabled: true,
        config: decodeDroidSettings({ enabled: true, binaryPath: binary! }),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, countingSpawner));
      // The startup probe. Subscribe before reading the current snapshot so a
      // ready transition in between cannot be missed.
      const ready = yield* Deferred.make<void>();
      yield* instance.snapshot.streamChanges.pipe(
        Stream.runForEach((snapshot) =>
          snapshot.status === "ready"
            ? Deferred.succeed(ready, undefined).pipe(Effect.asVoid)
            : Effect.void,
        ),
        Effect.forkChild,
      );
      yield* Effect.gen(function* () {
        if ((yield* instance.snapshot.getSnapshot).status !== "ready") yield* Deferred.await(ready);
      }).pipe(Effect.timeout("45 seconds"));
      expect(sessionFiles(home)).toHaveLength(1);
      expect(
        (yield* instance.snapshot.getSnapshot).skills.some(
          (entry) => entry.name === "status-fixture",
        ),
      ).toBe(true);
      // Many periodic checks at 300ms: six more version-probe spawns are their receipt.
      yield* Ref.set(probeTarget, (yield* Ref.get(versionProbes)) + 6);
      if ((yield* Ref.get(versionProbes)) < (yield* Ref.get(probeTarget)))
        yield* Deferred.await(enoughProbes);
      expect(sessionFiles(home)).toHaveLength(1);
      expect((yield* instance.snapshot.getSnapshot).status).toBe("ready");
      // An explicit refresh is one more full probe: one more session, skills included.
      const refreshed = yield* instance.snapshot.refresh;
      expect(refreshed.status).toBe("ready");
      expect(refreshed.skills.some((entry) => entry.name === "status-fixture")).toBe(true);
      expect(sessionFiles(home)).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  120_000,
);
