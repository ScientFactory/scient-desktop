import {
  MANAGED_RUNTIME_CATALOG_PROVIDERS,
  type ManagedRuntimeProvider,
  type ManagedRuntimeCatalogProvider,
} from "@scientfactory/provider-runtime";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ManagedRuntimeCatalog } from "./ManagedRuntimeCatalog.ts";

export function catalogProviderForDriver(
  driver: ProviderDriverKind,
): ManagedRuntimeProvider | undefined {
  // The historical paired Antigravity entry has no active channel.
  return MANAGED_RUNTIME_CATALOG_PROVIDERS.find(
    (provider): provider is ManagedRuntimeProvider =>
      provider !== "antigravityAcp" && provider === driver,
  );
}

/** Installers and catalog checks can both change the actions available to the same instance. */
export const reconcileManagedRuntimeInstance = Effect.fn(
  "ManagedRuntimeCatalogReconciler.refreshInstance",
)(
  function* (
    providerRegistry: ProviderRegistry["Service"],
    instanceId: ProviderInstanceId,
    reason?: "vendor-installed",
  ) {
    const actions = yield* providerRegistry.getProviderManagedRuntimeActionsForInstance(instanceId);
    if (!actions) return;
    if (reason === "vendor-installed" && actions.refreshConfiguredRuntime) {
      yield* actions.refreshConfiguredRuntime;
    }
    const runtime = yield* actions.getSummary;
    yield* providerRegistry.setProviderManagedRuntimeSummary({
      instanceId,
      runtime,
      // A refresh can race a user-started install/update.
      // Preserve the supervisor-owned operation atomically in the registry.
      preserveOperation: true,
    });
  },
  (effect, _registry, instanceId, _reason?: "vendor-installed") =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError("managed runtime reconciliation failed", {
              instanceId,
              cause: Cause.pretty(cause),
            }),
      ),
    ),
);

/**
 * Recompute only the volatile managed-runtime summary. Provider processes,
 * sessions, settings, authentication, and selected executable paths remain
 * untouched; a catalog update merely makes an already-qualified action
 * visible on the existing canonical provider snapshot.
 */
export const reconcileManagedRuntimeProviders = Effect.fn(
  "ManagedRuntimeCatalogReconciler.reconcile",
)(function* (changedProviders: ReadonlyArray<ManagedRuntimeCatalogProvider>) {
  const providerRegistry = yield* ProviderRegistry;
  const changed = new Set(changedProviders);
  const providers = yield* providerRegistry.getProviders;
  yield* Effect.forEach(
    providers.filter((provider) => {
      const catalogProvider = catalogProviderForDriver(provider.driver);
      return catalogProvider !== undefined && changed.has(catalogProvider);
    }),
    (provider) => reconcileManagedRuntimeInstance(providerRegistry, provider.instanceId),
    { concurrency: 1, discard: true },
  );
});

/**
 * Process-owned bridge from catalog checks to canonical provider snapshots.
 * Every summary carries when the catalog was last checked, so each finished
 * check refreshes every managed provider, not only those whose release changed.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const catalog = yield* ManagedRuntimeCatalog;
    const changes = yield* catalog.subscribeChanges;
    yield* changes.pipe(
      Stream.runForEach(() => reconcileManagedRuntimeProviders(MANAGED_RUNTIME_CATALOG_PROVIDERS)),
      Effect.forkScoped,
    );

    // The catalog refresh fiber may have completed before this layer acquired
    // its subscription. Reconcile once in the background to close that startup
    // window without delaying HTTP or provider readiness.
    yield* reconcileManagedRuntimeProviders(MANAGED_RUNTIME_CATALOG_PROVIDERS).pipe(
      Effect.forkScoped,
    );
  }),
);
