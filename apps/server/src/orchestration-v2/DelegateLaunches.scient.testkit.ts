import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DelegateLaunches from "./DelegateLaunches.ts";

/** Admits every launch at once, for tests that don't exercise the delegate launch gate. */
export const layerPassThrough = Layer.succeed(DelegateLaunches.DelegateLaunches, {
  quotaBlocks: Effect.succeed([]),
  acquire: () => Effect.succeed({ valid: Effect.succeed(true), retry: Effect.void }),
  accepted: () => Effect.void,
  observe: () => Effect.void,
  finish: () => Effect.void,
});
