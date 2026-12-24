import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderRuntimeSummary } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { MANAGED_RUNTIME_CATALOG_PROVIDERS } from "@scientfactory/provider-runtime";
import { CodexDriver } from "../../provider/Drivers/CodexDriver.ts";
import { ClaudeDriver } from "../../provider/Drivers/ClaudeDriver.ts";
import { AntigravityDriver } from "../../provider/Drivers/AntigravityDriver.ts";
import { CursorDriver } from "../../provider/Drivers/CursorDriverComposition.ts";
import { DroidDriver } from "../../provider/Drivers/DroidDriver.ts";
import { OmpDriver } from "../../provider/Drivers/OmpDriver.ts";
import { PiDriver } from "../../provider/PiDriverComposition.ts";
import { ScientAgentDriver } from "../../provider/Drivers/ScientAgentDriver.ts";
import { MuseDriver } from "../../provider/MuseDriverComposition.ts";

import type { ProviderManagedRuntimeActions } from "../../provider/ScientProviderInstanceSeams.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { makeProviderRegistryMock } from "../../provider/testUtils/providerRegistryMock.ts";
import {
  BUNDLED_MANAGED_RUNTIME_CATALOG,
  ManagedRuntimeCatalog,
  UNCHECKED_CATALOG_FRESHNESS,
} from "./ManagedRuntimeCatalog.ts";
import {
  catalogProviderForDriver,
  layer,
  reconcileManagedRuntimeProviders,
} from "./ManagedRuntimeCatalogReconciler.ts";

const INSTANCE = ProviderInstanceId.make("codex");
const currentRuntime: ProviderRuntimeSummary = {
  source: "scient_managed",
  supportTier: "fully_assisted",
  target: "darwin-arm64",
  actions: ["repair", "remove"],
  managedVersion: "0.151.0",
  previousManagedVersion: null,
  operation: null,
  message: "Scient manages this Codex runtime.",
};
const updateRuntime: ProviderRuntimeSummary = {
  ...currentRuntime,
  actions: ["update", "repair", "remove"],
};
const provider: ServerProvider = {
  instanceId: INSTANCE,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "0.151.0",
  status: "ready",
  auth: { status: "authenticated", required: true },
  checkedAt: "2026-09-02T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: {
    methods: ["codex_browser"],
    canDisconnect: true,
    operation: null,
    runtime: currentRuntime,
  },
};

describe("ManagedRuntimeCatalogReconciler", () => {
  it("maps actual managed drivers to every non-ACP catalog key", () => {
    const drivers = [
      CodexDriver,
      ClaudeDriver,
      AntigravityDriver,
      CursorDriver,
      DroidDriver,
      PiDriver,
      OmpDriver,
      ScientAgentDriver,
      MuseDriver,
    ];
    assert.deepStrictEqual(
      drivers.map((driver) => catalogProviderForDriver(driver.driverKind)),
      MANAGED_RUNTIME_CATALOG_PROVIDERS.filter((provider) => provider !== "antigravityAcp"),
    );
    assert.isUndefined(catalogProviderForDriver(ProviderDriverKind.make("opencode")));
    assert.isUndefined(catalogProviderForDriver(ProviderDriverKind.make("antigravityAcp")));
  });
  it.effect("reconciles Claude and Pi at startup even without a new catalog event", () =>
    Effect.gen(function* () {
      const instances = ["claudeAgent", "pi"].map((driver) => ({
        ...provider,
        instanceId: ProviderInstanceId.make(`${driver}-managed`),
        driver: ProviderDriverKind.make(driver),
      }));
      const finished = yield* Deferred.make<void>();
      const calls: ProviderInstanceId[] = [];
      const registry = ProviderRegistry.of({
        ...makeProviderRegistryMock(instances),
        getProviderManagedRuntimeActionsForInstance: (id) =>
          Effect.gen(function* () {
            calls.push(id);
            if (calls.length === instances.length) yield* Deferred.succeed(finished, undefined);
            return undefined;
          }),
      });
      yield* Layer.build(layer.pipe(Layer.provide(Layer.succeed(ProviderRegistry, registry))));
      yield* Deferred.await(finished);
      assert.deepStrictEqual(
        calls,
        instances.map((instance) => instance.instanceId),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("publishes each check's freshness even when no release changed", () =>
    Effect.gen(function* () {
      const checked = {
        checkedAt: "2026-10-14T12:00:00.000Z",
        failure: null,
        checksDisabled: false,
      };
      const freshness = yield* Ref.make(UNCHECKED_CATALOG_FRESHNESS);
      const published = yield* Deferred.make<ProviderRuntimeSummary | null>();
      const catalog = ManagedRuntimeCatalog.of({
        current: Effect.succeed(BUNDLED_MANAGED_RUNTIME_CATALOG),
        refresh: Effect.succeed(BUNDLED_MANAGED_RUNTIME_CATALOG),
        refreshNow: Effect.succeed(BUNDLED_MANAGED_RUNTIME_CATALOG),
        freshness: Ref.get(freshness),
        // The check lands after startup: it changed no release, only freshness.
        subscribeChanges: Effect.succeed(
          Stream.fromEffect(
            Ref.set(freshness, checked).pipe(
              Effect.as({ catalog: BUNDLED_MANAGED_RUNTIME_CATALOG, changedProviders: [] }),
            ),
          ),
        ),
      });
      const actions: ProviderManagedRuntimeActions = {
        getSummary: Ref.get(freshness).pipe(
          Effect.map((catalogFreshness) => ({ ...currentRuntime, catalog: catalogFreshness })),
        ),
        plan: () => Effect.die("plan must not run during catalog reconciliation"),
        run: () => Effect.die("runtime mutation must not run during catalog reconciliation"),
      };
      const registry = ProviderRegistry.of({
        ...makeProviderRegistryMock([provider]),
        getProviderManagedRuntimeActionsForInstance: () => Effect.succeed(actions),
        setProviderManagedRuntimeSummary: (input) =>
          (input.runtime?.catalog?.checkedAt === checked.checkedAt
            ? Deferred.succeed(published, input.runtime)
            : Effect.void
          ).pipe(Effect.as([provider])),
      });
      yield* Layer.build(
        layer.pipe(
          Layer.provide(Layer.succeed(ProviderRegistry, registry)),
          Layer.provide(Layer.succeed(ManagedRuntimeCatalog, catalog)),
        ),
      );
      assert.deepStrictEqual((yield* Deferred.await(published))?.catalog, checked);
    }).pipe(Effect.scoped),
  );

  it.effect("refreshes Antigravity only for CLI changes and ignores the retired pair", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("antigravity");
      const antigravity = {
        ...provider,
        instanceId,
        driver: ProviderDriverKind.make("antigravity"),
      };
      const calls = yield* Ref.make<ReadonlyArray<ProviderInstanceId>>([]);
      const registry = ProviderRegistry.of({
        ...makeProviderRegistryMock([provider, antigravity]),
        getProviderManagedRuntimeActionsForInstance: (id) =>
          Ref.update(calls, (current) => [...current, id]).pipe(Effect.as(undefined)),
      });
      yield* reconcileManagedRuntimeProviders(["antigravityAcp"]).pipe(
        Effect.provideService(ProviderRegistry, registry),
      );
      assert.deepStrictEqual(yield* Ref.get(calls), []);
      yield* reconcileManagedRuntimeProviders(["antigravity"]).pipe(
        Effect.provideService(ProviderRegistry, registry),
      );
      assert.deepStrictEqual(yield* Ref.get(calls), [instanceId]);
    }),
  );

  // regression: 7f68536737 fix(providers): restore managed update discovery and notifications (#254)
  it.effect.each(
    MANAGED_RUNTIME_CATALOG_PROVIDERS.filter((provider) =>
      ["codex", "claudeAgent", "pi"].includes(provider),
    ).map((driver) => ({
      caseTitle: `publishes a newly available ${driver} managed update without reloading the provider`,
      driver,
    })),
  )("$caseTitle", ({ driver }) =>
    Effect.gen(function* () {
      const publications = yield* Ref.make<
        ReadonlyArray<{
          readonly runtime: ProviderRuntimeSummary | null;
          readonly preserveOperation?: boolean;
        }>
      >([]);
      const actions: ProviderManagedRuntimeActions = {
        getSummary: Effect.succeed(updateRuntime),
        plan: () => Effect.die("plan must not run during catalog reconciliation"),
        run: () => Effect.die("runtime mutation must not run during catalog reconciliation"),
      };
      const selectedProvider = { ...provider, driver: ProviderDriverKind.make(driver) };
      const base = makeProviderRegistryMock([selectedProvider]);
      const registry = ProviderRegistry.of({
        ...base,
        getProviderManagedRuntimeActionsForInstance: () => Effect.succeed(actions),
        setProviderManagedRuntimeSummary: (input) =>
          Ref.update(publications, (current) => [
            ...current,
            {
              runtime: input.runtime,
              ...(input.preserveOperation === undefined
                ? {}
                : { preserveOperation: input.preserveOperation }),
            },
          ]).pipe(Effect.as([provider])),
      });

      yield* reconcileManagedRuntimeProviders([driver]).pipe(
        Effect.provideService(ProviderRegistry, registry),
      );

      assert.deepStrictEqual(yield* Ref.get(publications), [
        { runtime: updateRuntime, preserveOperation: true },
      ]);
    }),
  );

  it.effect("does not probe providers whose catalog entry did not change", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const base = makeProviderRegistryMock([provider]);
      const registry = ProviderRegistry.of({
        ...base,
        getProviderManagedRuntimeActionsForInstance: () =>
          Ref.update(calls, (count) => count + 1).pipe(Effect.as(undefined)),
      });
      yield* reconcileManagedRuntimeProviders(["droid"]).pipe(
        Effect.provideService(ProviderRegistry, registry),
      );
      assert.strictEqual(yield* Ref.get(calls), 0);
    }),
  );
});
