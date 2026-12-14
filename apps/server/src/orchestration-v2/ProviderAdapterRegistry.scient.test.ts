import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex_personal");
const rebuilt = {
  instanceId,
  driverKind: driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:test" },
  displayName: "Codex",
  enabled: true,
  orchestrationAdapter: { instanceId, driver } as ProviderAdapter.ProviderAdapterV2["Service"],
} as unknown as ProviderInstance;

const layerWith = (current: Ref.Ref<ProviderInstance | undefined>) =>
  Layer.merge(
    ProviderAdapterRegistry.layerFromProviderInstanceRegistry.pipe(
      Layer.provide(ModelManifest.layerTest),
      Layer.provide(
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          getInstance: () => Ref.get(current),
        }),
      ),
    ),
    ProviderInstallationGate.layer,
  );

it.effect("finds the rebuilt instance when a lookup arrives during a runtime switch", () =>
  Effect.gen(function* () {
    const current = yield* Ref.make<ProviderInstance | undefined>(undefined);
    yield* Effect.gen(function* () {
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
      // The switch holds the instance and has removed it to rebuild it.
      const switching = yield* Scope.make();
      assert.isTrue(
        yield* gate.holdIfIdle([instanceId]).pipe(Effect.provideService(Scope.Scope, switching)),
      );
      const lookup = yield* registry
        .get(instanceId)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      assert.isUndefined(lookup.pollUnsafe());

      yield* Ref.set(current, rebuilt);
      yield* Scope.close(switching, Exit.void);
      assert.strictEqual((yield* Fiber.join(lookup)).instanceId, instanceId);
    }).pipe(Effect.provide(layerWith(current)));
  }),
);

it.effect("still reports an instance that no switch is rebuilding as missing", () =>
  Effect.gen(function* () {
    const current = yield* Ref.make<ProviderInstance | undefined>(undefined);
    const lookup = yield* Effect.gen(function* () {
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      return yield* registry.get(instanceId).pipe(Effect.exit);
    }).pipe(Effect.provide(layerWith(current)));
    assert.include(JSON.stringify(lookup), "ProviderAdapterRegistryLookupError");
  }),
);
