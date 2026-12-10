import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderConnectionOperation,
  type ProviderRuntimeSummary,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ModelManifest from "./ModelManifest.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type { ScientProviderInstance } from "./ScientProviderInstance.ts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { readProviderStatusCache, resolveProviderStatusCachePath } from "./providerStatusCache.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { layer as ProviderRegistryLive } from "./ProviderRegistry.ts";

const DRIVER = ProviderDriverKind.make("cursor");
const INSTANCE_ID = ProviderInstanceId.make("cursor");
const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const systemRuntime: ProviderRuntimeSummary = {
  source: "system",
  supportTier: "fully_assisted",
  target: "darwin-arm64",
  actions: ["install"],
  managedVersion: null,
  previousManagedVersion: null,
  operation: null,
  message: "Using the Cursor installation on this computer.",
};

const managedRuntimeOperation = {
  operationId: "runtime-cursor-install",
  action: "install",
  status: "succeeded",
  startedAt: "2026-08-24T00:00:00.000Z",
  finishedAt: "2026-08-24T00:00:01.000Z",
  message: "The provider runtime was installed and verified.",
} as const;

const managedRuntime: ProviderRuntimeSummary = {
  source: "scient_managed",
  supportTier: "fully_assisted",
  target: "darwin-arm64",
  actions: ["repair", "remove"],
  managedVersion: "2026.08.11-e8db854",
  previousManagedVersion: null,
  operation: managedRuntimeOperation,
  message: "Scient manages this Cursor runtime.",
};

const connectionOperation: ProviderConnectionOperation = {
  operationId: "connection-cursor-browser",
  method: "cursor_browser",
  status: "waiting_for_browser",
  startedAt: "2026-08-24T00:00:00.000Z",
  finishedAt: null,
  message: "Finish signing in in your browser.",
  authorizationUrl: "https://example.invalid/cursor-login",
};

function provider(checkedAt: string): ServerProvider {
  return {
    instanceId: INSTANCE_ID,
    driver: DRIVER,
    status: "warning",
    enabled: true,
    installed: true,
    auth: { status: "unauthenticated", required: true },
    checkedAt,
    version: "2026.08.11-e8db854",
    models: [],
    slashCommands: [],
    skills: [],
    connection: {
      methods: ["cursor_browser"],
      canDisconnect: false,
      operation: null,
      runtime: systemRuntime,
    },
  };
}

function authenticatedProvider(checkedAt: string): ServerProvider {
  return {
    ...provider(checkedAt),
    status: "ready",
    auth: {
      status: "authenticated",
      required: true,
      email: "scientist@example.com",
      label: "Claude Pro Subscription",
    },
    connection: {
      methods: ["claude_subscription"],
      canDisconnect: true,
      operation: null,
      runtime: systemRuntime,
    },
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

const makeHarness = Effect.fn("ProviderRegistryTransientState.makeHarness")(function* () {
  const snapshotRef = yield* Ref.make(provider("2026-08-24T00:00:00.000Z"));
  const sourceChanges = yield* PubSub.unbounded<ServerProvider>();
  const registryChanges = yield* PubSub.unbounded<void>();
  const beforeRefreshSnapshotRef = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const credentialChanges = yield* PubSub.unbounded<{ readonly changedAt: number }>();

  const makeInstance = (): ScientProviderInstance => ({
    instanceId: INSTANCE_ID,
    driverKind: DRIVER,
    continuationIdentity: {
      driverKind: DRIVER,
      continuationKey: "cursor:instance:cursor",
    },
    displayName: undefined,
    enabled: true,
    snapshot: {
      resolveMaintenance: () =>
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: DRIVER,
            packageName: null,
          }),
        ),
      getSnapshot: Ref.get(snapshotRef),
      applyUsageLimits: () => Effect.void,
      refresh: Effect.gen(function* () {
        const beforeRefreshSnapshot = yield* Ref.get(beforeRefreshSnapshotRef);
        yield* beforeRefreshSnapshot;
        return yield* Ref.get(snapshotRef);
      }),
      streamChanges: Stream.fromPubSub(sourceChanges),
    },
    get orchestrationAdapter(): never {
      throw new Error("Snapshot projection must not start an orchestration adapter.");
    },
    textGeneration: {} as ProviderInstance["textGeneration"],
    credentialChanges: Stream.fromPubSub(credentialChanges),
  });

  const initialInstance = makeInstance();
  const instancesRef = yield* Ref.make<ReadonlyArray<ProviderInstance>>([initialInstance]);
  const instanceRegistryLayer = Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    getInstance: (instanceId) =>
      Ref.get(instancesRef).pipe(
        Effect.map((instances) => instances.find((instance) => instance.instanceId === instanceId)),
      ),
    listInstances: Ref.get(instancesRef),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.fromPubSub(registryChanges),
    subscribeChanges: PubSub.subscribe(registryChanges),
  });
  const services = yield* Layer.build(
    ProviderRegistryLive.pipe(
      Layer.provide(
        Layer.mock(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator)({}),
      ),
      Layer.provideMerge(instanceRegistryLayer),
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "scient-provider-registry-transient-state-",
        }),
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
  return {
    registry,
    snapshotRef,
    beforeRefreshSnapshotRef,
    sourceChanges,
    instancesRef,
    registryChanges,
    makeInstance,
    cachePath,
    credentialChanges,
  };
});

const nextRegistryEmission = Effect.fn("ProviderRegistryTransientState.nextEmission")(function* (
  registry: ProviderRegistry.ProviderRegistry["Service"],
) {
  const fiber = yield* registry.streamChanges.pipe(Stream.runHead, Effect.forkChild);
  yield* Effect.yieldNow;
  return fiber;
});

describe("ProviderRegistry transient lifecycle overlays", () => {
  it.effect(
    "publishes and reapplies transient state without persisting process-local operations",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { registry, snapshotRef, cachePath } = yield* makeHarness();
          yield* Ref.set(snapshotRef, provider("2026-08-24T00:00:01.000Z"));
          yield* registry.refreshInstance(INSTANCE_ID);

          const publishedFiber = yield* nextRegistryEmission(registry);
          const withConnection = yield* registry.setProviderConnectionOperation({
            instanceId: INSTANCE_ID,
            operation: connectionOperation,
          });
          const published = Option.getOrThrow(yield* Fiber.join(publishedFiber));
          assert.deepStrictEqual(published, withConnection);
          assert.deepStrictEqual(withConnection[0]?.connection?.operation, connectionOperation);

          yield* registry.setProviderManagedRuntimeSummary({
            instanceId: INSTANCE_ID,
            runtime: managedRuntime,
          });
          yield* Ref.set(snapshotRef, provider("2026-08-24T00:00:02.000Z"));
          const refreshed = yield* registry.refreshInstance(INSTANCE_ID);

          assert.deepStrictEqual(refreshed[0]?.connection?.operation, connectionOperation);
          assert.deepStrictEqual(refreshed[0]?.connection?.runtime, managedRuntime);
          const cached = yield* readProviderStatusCache(cachePath).pipe(
            Effect.provide(NodeServices.layer),
          );
          assert.exists(cached);
          assert.strictEqual(cached.connection?.operation, null);
          assert.strictEqual(cached.connection?.runtime?.operation, null);

          const clearedConnection = yield* registry.setProviderConnectionOperation({
            instanceId: INSTANCE_ID,
            operation: null,
          });
          yield* registry.setProviderManagedRuntimeSummary({
            instanceId: INSTANCE_ID,
            runtime: null,
          });
          const cleared = yield* registry.refreshInstance(INSTANCE_ID);
          assert.strictEqual(clearedConnection[0]?.connection?.operation, null);
          assert.strictEqual(cleared[0]?.connection?.runtime?.source, "system");
        }),
      ),
  );

  it.effect("publishes a sign-in to one of a provider's accounts in its own field", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry, snapshotRef, cachePath } = yield* makeHarness();
        const accountOperation: ProviderConnectionOperation = {
          ...connectionOperation,
          operationId: "connection-account",
          method: "scient_agent_account",
          account: "openai-codex",
          instructions: "Enter code: ABCD-1234",
        };

        const withAccount = yield* registry.setProviderConnectionOperation({
          instanceId: INSTANCE_ID,
          operation: accountOperation,
        });
        // A client that predates accounts decodes `operation`, and must not
        // meet a method it does not know there.
        assert.strictEqual(withAccount[0]?.connection?.operation, null);
        assert.deepStrictEqual(withAccount[0]?.connection?.accountOperation, accountOperation);

        yield* Ref.set(snapshotRef, provider("2026-08-24T00:00:02.000Z"));
        const refreshed = yield* registry.refreshInstance(INSTANCE_ID);
        assert.deepStrictEqual(refreshed[0]?.connection?.accountOperation, accountOperation);
        // Its link and instructions are never written to the status cache.
        const cached = yield* readProviderStatusCache(cachePath).pipe(
          Effect.provide(NodeServices.layer),
        );
        assert.exists(cached);
        assert.strictEqual(cached.connection?.operation, null);
        assert.strictEqual("accountOperation" in (cached.connection ?? {}), false);

        // An ordinary sign-in replaces it, and neither field keeps the other's.
        const withOrdinary = yield* registry.setProviderConnectionOperation({
          instanceId: INSTANCE_ID,
          operation: connectionOperation,
        });
        assert.deepStrictEqual(withOrdinary[0]?.connection?.operation, connectionOperation);
        assert.strictEqual("accountOperation" in (withOrdinary[0]?.connection ?? {}), false);
      }),
    ),
  );

  it.effect("preserves a concurrent runtime operation during catalog reconciliation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry } = yield* makeHarness();
        yield* registry.setProviderManagedRuntimeSummary({
          instanceId: INSTANCE_ID,
          runtime: managedRuntime,
        });
        const reconciled = yield* registry.setProviderManagedRuntimeSummary({
          instanceId: INSTANCE_ID,
          runtime: {
            ...managedRuntime,
            actions: ["update", "repair", "remove"],
            operation: null,
          },
          preserveOperation: true,
        });

        assert.deepStrictEqual(
          reconciled[0]?.connection?.runtime?.operation,
          managedRuntimeOperation,
        );
        assert.deepStrictEqual(reconciled[0]?.connection?.runtime?.actions, [
          "update",
          "repair",
          "remove",
        ]);
      }),
    ),
  );

  it.effect("prunes overlays when an instance disappears before the same id is rebuilt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry, instancesRef, registryChanges, makeInstance } = yield* makeHarness();
        yield* registry.setProviderConnectionOperation({
          instanceId: INSTANCE_ID,
          operation: connectionOperation,
        });
        yield* registry.setProviderManagedRuntimeSummary({
          instanceId: INSTANCE_ID,
          runtime: managedRuntime,
        });
        yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Provider authentication expired. Sign in again.",
        });

        const removedFiber = yield* nextRegistryEmission(registry);
        yield* Ref.set(instancesRef, []);
        yield* PubSub.publish(registryChanges, undefined);
        assert.deepStrictEqual(Option.getOrThrow(yield* Fiber.join(removedFiber)), []);

        const rebuiltFiber = yield* nextRegistryEmission(registry);
        yield* Ref.set(instancesRef, [makeInstance()]);
        yield* PubSub.publish(registryChanges, undefined);
        const rebuilt = Option.getOrThrow(yield* Fiber.join(rebuiltFiber));

        assert.strictEqual(rebuilt[0]?.connection?.operation, null);
        assert.strictEqual(rebuilt[0]?.connection?.runtime?.source, "system");
        assert.strictEqual(rebuilt[0]?.connection?.runtime?.operation, null);
        assert.strictEqual(rebuilt[0]?.message, undefined);
      }),
    ),
  );

  it.effect("keeps runtime-proven authentication failure until a verified account transition", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry, snapshotRef, beforeRefreshSnapshotRef, cachePath } = yield* makeHarness();
        yield* Ref.set(snapshotRef, authenticatedProvider("2026-08-24T00:00:01.000Z"));
        yield* registry.refreshInstance(INSTANCE_ID);

        const failed = yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "OAuth access token has been revoked. Sign in again.",
        });
        assert.strictEqual(failed[0]?.status, "warning");
        assert.strictEqual(failed[0]?.auth.status, "unauthenticated");
        assert.strictEqual(failed[0]?.auth.rejected, true);
        assert.strictEqual(failed[0]?.connection?.canDisconnect, false);

        yield* Ref.set(snapshotRef, authenticatedProvider("2026-08-24T00:00:02.000Z"));
        const passivelyRefreshed = yield* registry.refreshInstance(INSTANCE_ID);
        assert.strictEqual(passivelyRefreshed[0]?.auth.status, "unauthenticated");
        assert.strictEqual(
          passivelyRefreshed[0]?.message,
          "OAuth access token has been revoked. Sign in again.",
        );

        const cached = yield* readProviderStatusCache(cachePath).pipe(
          Effect.provide(NodeServices.layer),
        );
        assert.strictEqual(cached?.auth.status, "authenticated");

        yield* Ref.set(
          beforeRefreshSnapshotRef,
          Effect.die(new Error("simulated provider refresh failure")),
        );
        const failedRefresh = yield* registry
          .refreshInstanceAfterAccountChange(INSTANCE_ID)
          .pipe(Effect.result);
        assert.strictEqual(failedRefresh._tag, "Failure");
        yield* Ref.set(beforeRefreshSnapshotRef, Effect.void);

        const afterFailedVerification = yield* registry.refreshInstance(INSTANCE_ID);
        assert.strictEqual(afterFailedVerification[0]?.auth.status, "unauthenticated");

        const recovered = yield* registry.refreshInstanceAfterAccountChange(INSTANCE_ID);
        assert.strictEqual(recovered[0]?.status, "ready");
        assert.strictEqual(recovered[0]?.auth.status, "authenticated");
        assert.strictEqual(recovered[0]?.connection?.canDisconnect, true);
      }),
    ),
  );

  it.effect("clears a failure only for a sign-in saved outside Scient after it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry, snapshotRef, credentialChanges, beforeRefreshSnapshotRef } =
          yield* makeHarness();
        yield* Ref.set(snapshotRef, authenticatedProvider("2026-08-24T00:00:01.000Z"));
        yield* registry.refreshInstance(INSTANCE_ID);
        yield* TestClock.setTime(1_000);
        yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Codex sign-in expired. Sign in again.",
        });
        let probes = 0;
        yield* Ref.set(
          beforeRefreshSnapshotRef,
          Effect.sync(() => {
            probes += 1;
          }),
        );

        const cleared = yield* registry.streamChanges.pipe(
          Stream.filter((providers) => providers[0]?.auth.status === "authenticated"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* Ref.set(snapshotRef, authenticatedProvider("2026-08-24T00:00:02.000Z"));
        // Saved before the failure: the sign-in it proved broken, so nothing is checked.
        yield* PubSub.publish(credentialChanges, { changedAt: 1_000 });
        yield* PubSub.publish(credentialChanges, { changedAt: 2_000 });
        const recovered = Option.getOrThrow(yield* Fiber.join(cleared));
        assert.strictEqual(probes, 1);
        assert.strictEqual(recovered[0]?.status, "ready");
        assert.isUndefined(recovered[0]?.message);
      }),
    ),
  );

  it.effect("keeps a failure recorded after the sign-in saved outside Scient", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry, snapshotRef } = yield* makeHarness();
        yield* Ref.set(snapshotRef, authenticatedProvider("2026-08-24T00:00:01.000Z"));
        yield* registry.refreshInstance(INSTANCE_ID);
        // A newer failure landed after the check for a sign-in saved at 1_500 began.
        yield* TestClock.setTime(2_000);
        yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Codex sign-in expired. Sign in again.",
        });

        const checked = yield* registry.refreshInstanceAfterAccountChange(INSTANCE_ID, {
          onlyIfAuthenticated: true,
          changedAt: 1_500,
        });
        assert.strictEqual(checked[0]?.auth.status, "unauthenticated");
        assert.strictEqual(checked[0]?.message, "Codex sign-in expired. Sign in again.");
      }),
    ),
  );

  it.effect("keeps a failure when the sign-in saved outside Scient is still signed out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry, snapshotRef, credentialChanges } = yield* makeHarness();
        yield* Ref.set(snapshotRef, authenticatedProvider("2026-08-24T00:00:01.000Z"));
        yield* registry.refreshInstance(INSTANCE_ID);
        yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Codex sign-in expired. Sign in again.",
        });

        const checked = yield* registry.streamChanges.pipe(
          Stream.filter((providers) => providers[0]?.checkedAt === "2026-08-24T00:00:02.000Z"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* Ref.set(snapshotRef, provider("2026-08-24T00:00:02.000Z"));
        yield* PubSub.publish(credentialChanges, { changedAt: 2_000 });
        const stillFailed = Option.getOrThrow(yield* Fiber.join(checked));
        assert.strictEqual(stillFailed[0]?.auth.status, "unauthenticated");
        assert.strictEqual(stillFailed[0]?.message, "Codex sign-in expired. Sign in again.");

        // The failure is still there: the provider's own sign-in reported later does not hide it.
        yield* Ref.set(snapshotRef, authenticatedProvider("2026-08-24T00:00:03.000Z"));
        const refreshed = yield* registry.refreshInstance(INSTANCE_ID);
        assert.strictEqual(refreshed[0]?.auth.status, "unauthenticated");
        assert.strictEqual(refreshed[0]?.message, "Codex sign-in expired. Sign in again.");
      }),
    ),
  );

  it.effect("signs out only the model account whose sign-in failed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry, snapshotRef } = yield* makeHarness();
        const account = (id: string, sameAccountAs?: string) => ({
          id,
          name: id,
          kind: "account" as const,
          connected: true,
          canDisconnect: true,
          ...(sameAccountAs === undefined ? {} : { sameAccountAs }),
        });
        const signedIn = authenticatedProvider("2026-08-24T00:00:01.000Z");
        // Like Scient Agent: sign-in is per account, with no provider-wide methods.
        yield* Ref.set(snapshotRef, {
          ...signedIn,
          connection: {
            ...signedIn.connection!,
            methods: [],
            accounts: [
              account("chatgpt"),
              account("chatgpt-device", "chatgpt"),
              account("anthropic"),
              account("other"),
            ],
          },
        });
        yield* registry.refreshInstance(INSTANCE_ID);
        const connected = (providers: ReadonlyArray<ServerProvider>) =>
          Object.fromEntries(
            (providers[0]?.connection?.accounts ?? []).map(({ id, connected }) => [id, connected]),
          );
        const allConnected = {
          chatgpt: true,
          "chatgpt-device": true,
          anthropic: true,
          other: true,
        };

        const unknown = yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Sign in again.",
          account: "missing",
        });
        assert.deepEqual(connected(unknown), allConnected);

        // The main entry's failure reaches the entry that shares its sign-in.
        yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Sign in again.",
          account: "chatgpt",
        });
        const failed = yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Sign in again.",
          account: "anthropic",
        });
        assert.strictEqual(failed[0]?.status, "ready");
        assert.strictEqual(failed[0]?.auth.status, "authenticated");
        const bothFailed = { ...allConnected, chatgpt: false, "chatgpt-device": false };
        assert.deepEqual(connected(failed), { ...bothFailed, anthropic: false });
        assert.deepEqual(connected(yield* registry.refreshInstance(INSTANCE_ID)), {
          ...bothFailed,
          anthropic: false,
        });

        // A sign-in that names one account clears only that account's sign-in.
        assert.deepEqual(
          connected(
            yield* registry.refreshInstanceAfterAccountChange(INSTANCE_ID, {
              account: "chatgpt-device",
            }),
          ),
          { ...allConnected, anthropic: false },
        );
        // So does a later successful turn on an account; another account's turn clears nothing.
        assert.deepEqual(
          connected(
            yield* registry.clearProviderAccountAuthenticationFailure({
              instanceId: INSTANCE_ID,
              account: "other",
            }),
          ),
          { ...allConnected, anthropic: false },
        );
        assert.deepEqual(
          connected(
            yield* registry.clearProviderAccountAuthenticationFailure({
              instanceId: INSTANCE_ID,
              account: "anthropic",
            }),
          ),
          allConnected,
        );
      }),
    ),
  );

  it.effect(
    "keeps the authentication failure over concurrent publication when verification fails",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { registry, snapshotRef, sourceChanges, beforeRefreshSnapshotRef } =
            yield* makeHarness();
          yield* Ref.set(snapshotRef, authenticatedProvider("2026-08-24T00:00:01.000Z"));
          yield* registry.refreshInstance(INSTANCE_ID);
          yield* registry.setProviderAuthenticationFailure({
            instanceId: INSTANCE_ID,
            message: "OAuth access token has been revoked. Sign in again.",
          });

          const refreshStarted = yield* Deferred.make<void>();
          const releaseRefresh = yield* Deferred.make<void>();
          yield* Ref.set(
            beforeRefreshSnapshotRef,
            Effect.gen(function* () {
              yield* Deferred.succeed(refreshStarted, undefined);
              yield* Deferred.await(releaseRefresh);
              return yield* Effect.die(new Error("simulated provider refresh failure"));
            }),
          );
          const verificationFiber = yield* registry
            .refreshInstanceAfterAccountChange(INSTANCE_ID)
            .pipe(Effect.result, Effect.forkChild);
          yield* Deferred.await(refreshStarted);

          const publicationFiber = yield* nextRegistryEmission(registry);
          yield* PubSub.publish(sourceChanges, authenticatedProvider("2026-08-24T00:00:02.000Z"));
          const publication = Option.getOrThrow(yield* Fiber.join(publicationFiber));
          assert.strictEqual(publication[0]?.status, "warning");
          assert.strictEqual(publication[0]?.auth.status, "unauthenticated");

          yield* Deferred.succeed(releaseRefresh, undefined);
          assert.strictEqual((yield* Fiber.join(verificationFiber))._tag, "Failure");
          yield* Ref.set(beforeRefreshSnapshotRef, Effect.void);
          const afterFailure = yield* registry.refreshInstance(INSTANCE_ID);
          assert.strictEqual(afterFailure[0]?.auth.status, "unauthenticated");
        }),
      ),
  );

  it.effect("does not clear a newer authentication failure after successful verification", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry, snapshotRef, beforeRefreshSnapshotRef } = yield* makeHarness();
        yield* Ref.set(snapshotRef, authenticatedProvider("2026-08-24T00:00:01.000Z"));
        yield* registry.refreshInstance(INSTANCE_ID);
        yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Original authentication failure.",
        });

        const refreshStarted = yield* Deferred.make<void>();
        const releaseRefresh = yield* Deferred.make<void>();
        yield* Ref.set(
          beforeRefreshSnapshotRef,
          Deferred.succeed(refreshStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseRefresh)),
          ),
        );
        const verificationFiber = yield* registry
          .refreshInstanceAfterAccountChange(INSTANCE_ID)
          .pipe(Effect.forkChild);
        yield* Deferred.await(refreshStarted);
        yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Newer authentication failure.",
        });
        yield* Deferred.succeed(releaseRefresh, undefined);

        const verified = yield* Fiber.join(verificationFiber);
        assert.strictEqual(verified[0]?.status, "warning");
        assert.strictEqual(verified[0]?.auth.status, "unauthenticated");
        assert.strictEqual(verified[0]?.message, "Newer authentication failure.");
      }),
    ),
  );

  it.effect("does not invent assisted recovery for an externally managed account", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { registry, snapshotRef } = yield* makeHarness();
        const externalProvider: ServerProvider = {
          ...authenticatedProvider("2026-08-24T00:00:01.000Z"),
          auth: {
            status: "authenticated",
            required: false,
            type: "apiKey",
            label: "External API key",
          },
          connection: {
            methods: [],
            canDisconnect: false,
            operation: null,
            runtime: systemRuntime,
          },
        };
        yield* Ref.set(snapshotRef, externalProvider);
        yield* registry.refreshInstance(INSTANCE_ID);

        const unchanged = yield* registry.setProviderAuthenticationFailure({
          instanceId: INSTANCE_ID,
          message: "Provider authentication expired. Sign in again.",
        });

        assert.strictEqual(unchanged[0]?.status, "ready");
        assert.strictEqual(unchanged[0]?.auth.status, "authenticated");
        assert.strictEqual(unchanged[0]?.message, undefined);
        assert.deepStrictEqual(unchanged[0]?.connection?.methods, []);
      }),
    ),
  );
});
