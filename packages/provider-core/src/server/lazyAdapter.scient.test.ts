import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { makeLazyProviderAdapter } from "./lazyAdapter.ts";
import { turnScopedSelectionTransition } from "./selectionTransition.ts";

it.effect("reports the host MCP channel before loading unless the driver has none", () =>
  Effect.gen(function* () {
    const reported = (mcpSessionInjection?: boolean) =>
      makeLazyProviderAdapter({
        instanceId: ProviderInstanceId.make("agent"),
        driver: ProviderDriverKind.make("agent"),
        ...(mcpSessionInjection === undefined ? {} : { mcpSessionInjection }),
        planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
        loadModule: () => Promise.resolve(),
        create: () => Effect.die("The adapter must not load"),
      }).pipe(Effect.map((adapter) => adapter.mcpSessionInjection));

    // regression: GitHub Copilot's driver did not opt in, so its threads had no Scient tools.
    assert.isTrue(yield* reported());
    assert.isFalse(yield* reported(false));
  }).pipe(Effect.scoped),
);
