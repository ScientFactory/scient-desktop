import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderMcpServer,
  type ServerProviderPlugin,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import { makeProviderPluginManagement } from "../scient/extensions/ProviderPluginManagement.ts";
import * as ServerConfig from "../config.ts";
import * as ModelManifest from "./ModelManifest.ts";
import { readProviderStatusCache, resolveProviderStatusCachePath } from "./providerStatusCache.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import { nextInventoryReadSequence } from "./ProviderNativeInventory.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import type { ScientProviderInstance } from "./ScientProviderInstance.ts";
import type {
  ProviderNativeInventory,
  ProviderPluginActions,
  ProviderWorkspaceInventory,
} from "./ScientProviderInstanceSeams.ts";

const DRIVER = ProviderDriverKind.make("codex");
const INSTANCE_ID = ProviderInstanceId.make("codex");
const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const linear: ServerProviderPlugin = {
  id: "linear@curated",
  name: "linear",
  source: "remote",
  enabled: true,
  canUninstall: true,
};
const notion: ServerProviderMcpServer = {
  name: "notion",
  status: "needs-auth",
  canStartSignIn: true,
};

function provider(
  checkedAt: string,
  inventory: ProviderNativeInventory = {},
  driver: typeof DRIVER = DRIVER,
): ServerProvider {
  return {
    instanceId: INSTANCE_ID,
    driver,
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt,
    version: "0.150.0",
    models: [],
    slashCommands: [],
    skills: [],
    ...inventory,
  };
}

const BackgroundPolicyAlwaysRunLayer = Layer.mock(BackgroundPolicy.BackgroundPolicy)({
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
      updatedAt: TEST_EPOCH,
    },
    leases: [],
    activeForegroundLeaseCount: 0,
    activeScopeKeys: [],
    shouldRunOpportunisticWork: true,
    updatedAt: TEST_EPOCH,
  }),
  shouldRunScopeWork: () => Effect.succeed(true),
  shouldRunOpportunisticWork: Effect.succeed(true),
});

const makeHarness = Effect.fn("ProviderRegistryNativeInventory.makeHarness")(function* (
  actionOverrides: Partial<ProviderPluginActions> = {},
  driver: typeof DRIVER = DRIVER,
) {
  const snapshotRef = yield* Ref.make(provider("2026-10-21T00:00:00.000Z", {}, driver));
  const registryChanges = yield* PubSub.unbounded<void>();

  const harnessScope = yield* Effect.scope;
  // Workspace scans finish when this gate does; tests hold it to run scans concurrently.
  const scanGateRef = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  // Listing cleanup (`cancel`) finishes when this gate does, like a slow teardown.
  const cancelGateRef = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const scanCalls = yield* Ref.make(0);
  const makeInstance = Effect.fn("makeInstance")(function* () {
    const liveInventory = yield* PubSub.unbounded<ProviderNativeInventory>();
    // Workspace listings answer when the test opens this gate, after the scan.
    const workspaceListingGate = yield* Deferred.make<void>();
    const workspaceCalls: Array<string> = [];
    const listingFibers = new Map<string, Fiber.Fiber<void>>();
    const listingReadRef = yield* Ref.make<
      (cwd: string) => Effect.Effect<ReadonlyArray<ServerProviderPlugin> | undefined>
    >(() => Deferred.await(workspaceListingGate).pipe(Effect.as([linear])));
    /** Workspaces whose listing is queued or running. */
    const runningWorkspaceListings = new Set<string>();
    const workspaceInventory: ProviderWorkspaceInventory = {
      awaitCurrent: (cwd) =>
        Effect.suspend(() => {
          const fiber = listingFibers.get(cwd);
          return fiber ? Fiber.await(fiber).pipe(Effect.asVoid) : Effect.void;
        }),
      cancel: (cwd) =>
        Ref.get(cancelGateRef).pipe(
          Effect.flatten,
          Effect.andThen(
            Effect.sync(() => {
              workspaceCalls.push(`cancel ${cwd}`);
              runningWorkspaceListings.delete(cwd);
            }),
          ),
          Effect.andThen(
            Effect.suspend(() => {
              const fiber = listingFibers.get(cwd);
              listingFibers.delete(cwd);
              return fiber ? Fiber.interrupt(fiber).pipe(Effect.asVoid) : Effect.void;
            }),
          ),
        ),
      refresh: (cwd, publish) =>
        Effect.sync(() => {
          workspaceCalls.push(`refresh ${cwd}`);
          runningWorkspaceListings.add(cwd);
        }).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              const sequence = yield* nextInventoryReadSequence;
              const read = yield* Ref.get(listingReadRef);
              const plugins = yield* read(cwd);
              if (plugins !== undefined) yield* publish({ cwd, plugins, sequence });
            }).pipe(
              Effect.forkIn(harnessScope),
              Effect.tap((fiber) =>
                Effect.sync(() => {
                  listingFibers.set(cwd, fiber);
                }),
              ),
            ),
          ),
          Effect.asVoid,
        ),
      retain: (current) =>
        current.pipe(
          Effect.flatMap((keep) =>
            Effect.gen(function* () {
              const runningListings = [...runningWorkspaceListings];
              for (const cwd of runningListings) {
                if (keep.has(cwd)) continue;
                runningWorkspaceListings.delete(cwd);
                workspaceCalls.push(`stop ${cwd}`);
                const fiber = listingFibers.get(cwd);
                listingFibers.delete(cwd);
                if (fiber) yield* Fiber.interrupt(fiber);
              }
            }),
          ),
        ),
    };
    const pluginActions: ProviderPluginActions = {
      listPlugins: () => Effect.die("unused"),
      readMcpServer: () => Effect.die("unused"),
      uninstall: () => Effect.die("unused"),
      startMcpSignIn: () => Effect.die("unused"),
      isRetired: Effect.succeed(false),
      whenRetired: Effect.never,
      ...actionOverrides,
    };
    const instance: ScientProviderInstance = {
      instanceId: INSTANCE_ID,
      driverKind: driver,
      continuationIdentity: { driverKind: driver, continuationKey: `${driver}:instance:codex` },
      displayName: undefined,
      enabled: true,
      snapshot: {
        resolveMaintenance: () =>
          Effect.succeed(
            makeManualOnlyProviderMaintenanceCapabilities({ provider: driver, packageName: null }),
          ),
        getSnapshot: Ref.get(snapshotRef),
        applyUsageLimits: () => Effect.void,
        refresh: Ref.get(snapshotRef),
        streamChanges: Stream.empty,
      },
      snapshotForCwd: () =>
        Ref.update(scanCalls, (count) => count + 1).pipe(
          Effect.andThen(Ref.get(scanGateRef)),
          Effect.flatten,
          Effect.andThen(Ref.get(snapshotRef)),
        ),
      get orchestrationAdapter(): never {
        throw new Error("Snapshot projection must not start an orchestration adapter.");
      },
      textGeneration: {} as ScientProviderInstance["textGeneration"],
      pluginActions,
      nativeInventoryChanges: Stream.fromPubSub(liveInventory),
      workspaceInventory,
    };
    return {
      instance,
      liveInventory,
      pluginActions,
      workspaceListingGate,
      listingReadRef,
      workspaceCalls,
      runningWorkspaceListings,
    };
  });

  const initial = yield* makeInstance();
  const instancesRef = yield* Ref.make<ReadonlyArray<ScientProviderInstance>>([initial.instance]);
  const unavailableRef = yield* Ref.make<ReadonlyArray<ServerProvider>>([]);
  const instanceRegistryLayer = Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    getInstance: (instanceId) =>
      Ref.get(instancesRef).pipe(
        Effect.map((instances) => instances.find((instance) => instance.instanceId === instanceId)),
      ),
    listInstances: Ref.get(instancesRef),
    listUnavailable: Ref.get(unavailableRef),
    streamChanges: Stream.fromPubSub(registryChanges),
    subscribeChanges: PubSub.subscribe(registryChanges),
  });
  const services = yield* Layer.build(
    ProviderRegistry.layer.pipe(
      Layer.provide(
        Layer.mock(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator)({}),
      ),
      Layer.provideMerge(instanceRegistryLayer),
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "scient-provider-native-inventory-" }),
      ),
      Layer.provideMerge(ModelManifest.layerTest),
      Layer.provideMerge(ProviderLatestVersions.layer),
      Layer.provideMerge(BackgroundPolicyAlwaysRunLayer),
      // A login shell that prints nothing, so refreshes never take PATH from the developer's profile.
      Layer.provideMerge(
        Layer.effect(
          HostProcess.Environment,
          Effect.sync(() => ({ ...process.env, SHELL: "/usr/bin/true" })),
        ),
      ),
      Layer.provideMerge(NodeServices.layer),
    ),
  );
  const registry = yield* ProviderRegistry.ProviderRegistry.pipe(Effect.provide(services));
  const config = yield* ServerConfig.ServerConfig.pipe(Effect.provide(services));
  const cachePath = yield* resolveProviderStatusCachePath({
    cacheDir: config.providerStatusCacheDir,
    instanceId: INSTANCE_ID,
  }).pipe(Effect.provide(services));
  const readCache = readProviderStatusCache(cachePath).pipe(Effect.provide(NodeServices.layer));
  return {
    registry,
    snapshotRef,
    registryChanges,
    instancesRef,
    unavailableRef,
    makeInstance,
    liveInventory: initial.liveInventory,
    pluginActions: initial.pluginActions,
    workspaceListingGate: initial.workspaceListingGate,
    listingReadRef: initial.listingReadRef,
    workspaceCalls: initial.workspaceCalls,
    runningWorkspaceListings: initial.runningWorkspaceListings,
    scanGateRef,
    cancelGateRef,
    scanCalls,
    readCache,
  };
});

/**
 * Returns the provider once `ready` holds. The registry commits its state before
 * publishing it, so subscribing before reading cannot miss a later publication.
 */
const awaitProviders = Effect.fn("awaitProviders")(function* (
  registry: ProviderRegistry.ProviderRegistry["Service"],
  ready: (provider: ServerProvider | undefined) => boolean,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const published = yield* Stream.toPull(
        registry.streamChanges.pipe(Stream.filter((providers) => ready(providers[0]))),
      );
      const current = (yield* registry.getProviders)[0];
      if (ready(current)) return current;
      return (yield* published)[0][0];
    }),
  );
});

describe("ProviderRegistry provider-native inventory", () => {
  it.effect(
    "keeps the last complete report across probes and partial reports, never caching it",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { registry, snapshotRef, liveInventory, readCache } = yield* makeHarness();
          yield* registry.refreshInstance(INSTANCE_ID);
          yield* PubSub.publish(liveInventory, { plugins: [linear], mcpServers: [notion] });
          yield* awaitProviders(registry, (current) => current?.plugins?.length === 1);

          // The plugin listing was incomplete this time, so the report omits it.
          yield* PubSub.publish(liveInventory, { mcpServers: [] });
          const partial = yield* awaitProviders(
            registry,
            (current) => current?.mcpServers?.length === 0,
          );
          assert.deepStrictEqual(partial?.plugins, [linear]);

          // A probe never carries this inventory and never erases it.
          yield* Ref.set(snapshotRef, provider("2026-10-21T00:00:02.000Z"));
          const probed = (yield* registry.refreshInstance(INSTANCE_ID))[0];
          const generation = partial?.nativeInventoryGeneration;
          assert.isString(generation);
          assert.strictEqual(probed?.nativeInventoryGeneration, generation);
          assert.deepStrictEqual(probed?.plugins, [linear]);
          assert.strictEqual(probed?.checkedAt, "2026-10-21T00:00:02.000Z");
          const cached = yield* readCache;
          assert.exists(cached);
          assert.strictEqual(cached.checkedAt, "2026-10-21T00:00:02.000Z");
          assert.strictEqual("plugins" in cached, false);
          assert.strictEqual("mcpServers" in cached, false);
          assert.strictEqual("nativeInventoryGeneration" in cached, false);

          // A complete empty listing is authoritative.
          yield* PubSub.publish(liveInventory, { plugins: [] });
          yield* awaitProviders(registry, (current) => current?.plugins?.length === 0);
        }),
      ),
  );

  it.effect("ignores reports and recorded listings from a retired generation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const { registry, instancesRef, registryChanges, makeInstance } = harness;
        yield* registry.refreshInstance(INSTANCE_ID);
        yield* registry.refreshWorkspaceSnapshot({ instanceId: INSTANCE_ID, cwd: "/repo" });
        const generation = (yield* registry.getProviders)[0]?.nativeInventoryGeneration;
        assert.isString(generation);
        const retired = {
          liveInventory: harness.liveInventory,
          pluginActions: harness.pluginActions,
        };

        const rebuilt = yield* makeInstance();
        yield* Ref.set(instancesRef, [rebuilt.instance]);
        yield* PubSub.publish(registryChanges, undefined);
        yield* PubSub.publish(retired.liveInventory, { plugins: [linear] });
        const ignored = yield* registry.recordProviderNativeInventory({
          instanceId: INSTANCE_ID,
          reportedBy: retired.pluginActions,
          inventory: { plugins: [linear] },
        });
        yield* awaitProviders(
          registry,
          (current) => current?.nativeInventoryGeneration !== generation,
        );
        assert.strictEqual(ignored[0]?.plugins, undefined);
        assert.strictEqual((yield* registry.getProviders)[0]?.plugins, undefined);

        yield* registry.refreshWorkspaceSnapshot({ instanceId: INSTANCE_ID, cwd: "/repo" });
        const recorded = yield* registry.recordProviderNativeInventory({
          instanceId: INSTANCE_ID,
          reportedBy: rebuilt.pluginActions,
          inventory: { cwd: "/repo", plugins: [linear] },
        });
        assert.deepStrictEqual(recorded[0]?.workspaceSnapshots?.[0]?.plugins, [linear]);
        // A workspace listing leaves the machine inventory alone.
        assert.strictEqual(recorded[0]?.plugins, undefined);
      }),
    ),
  );

  it.effect("drops the sign-in's verification time when the instance is rebuilt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const antigravity = ProviderDriverKind.make("antigravity");
        const harness = yield* makeHarness({}, antigravity);
        const { registry, snapshotRef, instancesRef, registryChanges, makeInstance } = harness;
        const verified = {
          ...provider("2026-10-21T00:00:00.000Z", {}, antigravity),
          auth: {
            status: "authenticated",
            lastVerifiedAt: "2026-10-21T00:00:00.000Z",
          },
        } satisfies ServerProvider;
        yield* Ref.set(snapshotRef, verified);
        yield* registry.refreshInstance(INSTANCE_ID);

        // An initialize-only check cannot see the sign-in, so the registry keeps the verified one.
        const unchecked = {
          ...verified,
          status: "warning",
          auth: { status: "unknown" },
          checkedAt: "2026-10-21T00:01:00.000Z",
        } satisfies ServerProvider;
        yield* Ref.set(snapshotRef, unchecked);
        const kept = (yield* registry.refreshInstance(INSTANCE_ID))[0];
        assert.deepStrictEqual(kept?.auth, verified.auth);

        // New settings, such as replaced credentials, rebuild the instance; its first check
        // cannot verify them, so the earlier verification must not be shown for them.
        const rebuilt = yield* makeInstance();
        yield* Ref.set(instancesRef, [rebuilt.instance]);
        yield* PubSub.publish(registryChanges, undefined);
        const generation = kept?.nativeInventoryGeneration;
        yield* awaitProviders(
          registry,
          (current) => current?.nativeInventoryGeneration !== generation,
        );
        const shown = (yield* registry.refreshInstance(INSTANCE_ID))[0];
        assert.deepStrictEqual(shown?.auth, { status: "authenticated" });
      }),
    ),
  );

  it.effect("publishes workspace plugins listed after the scan was published", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const { registry, snapshotRef } = harness;
        yield* registry.refreshInstance(INSTANCE_ID);
        const scanned = yield* registry.refreshWorkspaceSnapshot({
          instanceId: INSTANCE_ID,
          cwd: "/repo",
        });
        // The scan returned with its skills; the listing has not answered yet.
        assert.strictEqual(scanned[0]?.workspaceSnapshots?.[0]?.plugins, undefined);
        assert.deepStrictEqual(harness.workspaceCalls, ["cancel /repo", "refresh /repo"]);

        yield* Deferred.succeed(harness.workspaceListingGate, undefined);
        const listed = yield* awaitProviders(
          registry,
          (current) => current?.workspaceSnapshots?.[0]?.plugins !== undefined,
        );
        assert.deepStrictEqual(listed?.workspaceSnapshots?.[0]?.plugins, [linear]);
        assert.strictEqual(listed?.plugins, undefined);

        // A newer scan without a listing keeps the workspace's last list.
        yield* Ref.set(snapshotRef, provider("2026-10-21T00:00:09.000Z"));
        const rescanned = yield* registry.refreshWorkspaceSnapshot({
          instanceId: INSTANCE_ID,
          cwd: "/repo",
          fresh: true,
        });
        assert.deepStrictEqual(rescanned[0]?.workspaceSnapshots?.[0]?.plugins, [linear]);
        assert.deepStrictEqual(harness.workspaceCalls.slice(2), ["cancel /repo", "refresh /repo"]);
      }),
    ),
  );

  it.effect.each(["removed", "evicted"] as const)(
    "refuses workspace uninstall when reacquisition is %s",
    (outcome) =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeHarness();
          const { registry } = harness;
          yield* registry.refreshInstance(INSTANCE_ID);
          yield* Ref.set(harness.listingReadRef, () =>
            Effect.succeed(outcome === "removed" ? [] : [linear]),
          );
          const management = makeProviderPluginManagement(
            {
              ...registry,
              refreshWorkspaceSnapshot: Effect.fn("test.reacquireThenInterleave")(function* (
                input: Parameters<
                  ProviderRegistry.ProviderRegistryShape["refreshWorkspaceSnapshot"]
                >[0],
              ) {
                const reply = yield* registry.refreshWorkspaceSnapshot(input);
                if (outcome === "evicted") {
                  for (let index = 0; index < 16; index++) {
                    yield* registry.refreshWorkspaceSnapshot({
                      instanceId: INSTANCE_ID,
                      cwd: `/other-${index}`,
                      awaitNativeInventory: true,
                    });
                  }
                }
                return reply;
              }),
            },
            yield* Effect.scope,
          );
          const error = yield* management
            .act({
              instanceId: INSTANCE_ID,
              cwd: "/evicted",
              action: { type: "uninstall", pluginId: linear.id },
            })
            .pipe(Effect.flip);
          assert.strictEqual(
            error.reason,
            outcome === "removed" ? "not-found" : "state-unavailable",
          );
        }),
      ),
  );

  it.effect("leaves an unsuccessful full-inventory listing unknown instead of empty", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        yield* harness.registry.refreshInstance(INSTANCE_ID);
        yield* Ref.set(harness.listingReadRef, () => Effect.undefined);
        const reply = yield* harness.registry.refreshWorkspaceSnapshot({
          instanceId: INSTANCE_ID,
          cwd: "/repo",
          awaitNativeInventory: true,
        });
        assert.isUndefined(reply[0]?.workspaceSnapshots?.[0]?.plugins);
      }),
    ),
  );

  it("keeps a workspace's plugins when its scan could not list them", () => {
    const scanned = ProviderRegistry.upsertProviderWorkspaceSnapshot(
      provider("2026-10-21T00:00:00.000Z", { plugins: [] }),
      "/repo",
      provider("2026-10-21T00:00:01.000Z", { plugins: [linear] }),
    );
    assert.deepStrictEqual(scanned.workspaceSnapshots?.[0]?.plugins, [linear]);
    // Machine-level plugins are untouched by a workspace scan.
    assert.deepStrictEqual(scanned.plugins, []);

    const failedScan = ProviderRegistry.upsertProviderWorkspaceSnapshot(
      scanned,
      "/repo",
      provider("2026-10-21T00:00:02.000Z"),
    );
    assert.deepStrictEqual(failedScan.workspaceSnapshots?.[0]?.plugins, [linear]);
    assert.strictEqual(failedScan.workspaceSnapshots?.[0]?.checkedAt, "2026-10-21T00:00:02.000Z");
  });

  it.effect("never lets a read that began earlier replace a verified uninstall", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const { registry, liveInventory, pluginActions } = harness;
        yield* registry.refreshInstance(INSTANCE_ID);
        yield* registry.refreshWorkspaceSnapshot({ instanceId: INSTANCE_ID, cwd: "/repo" });

        // Background listings begin, then an uninstall is verified with a later read.
        const backgroundRead = yield* nextInventoryReadSequence;
        const verifiedRead = yield* nextInventoryReadSequence;
        yield* registry.recordProviderNativeInventory({
          instanceId: INSTANCE_ID,
          reportedBy: pluginActions,
          inventory: { plugins: [], sequence: verifiedRead },
        });
        yield* registry.recordProviderNativeInventory({
          instanceId: INSTANCE_ID,
          reportedBy: pluginActions,
          inventory: { cwd: "/repo", plugins: [], sequence: verifiedRead },
        });

        // The slow background results arrive afterwards.
        yield* PubSub.publish(liveInventory, { plugins: [linear], sequence: backgroundRead });
        yield* PubSub.publish(liveInventory, {
          cwd: "/repo",
          plugins: [linear],
          sequence: backgroundRead,
        });
        // A newer MCP listing still applies.
        yield* PubSub.publish(liveInventory, {
          mcpServers: [notion],
          sequence: yield* nextInventoryReadSequence,
        });
        const current = yield* awaitProviders(
          registry,
          (candidate) => candidate?.mcpServers !== undefined,
        );
        assert.deepStrictEqual(current?.plugins, []);
        assert.deepStrictEqual(current?.workspaceSnapshots?.[0]?.plugins, []);
      }),
    ),
  );
});
