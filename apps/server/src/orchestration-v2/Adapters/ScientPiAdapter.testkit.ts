import {
  makePiAdapter,
  type PiAdapterOptions,
  piContinuationRequestsIfProvided,
} from "@t3tools/provider-pi/server";
import * as Effect from "effect/Effect";

import { scientPiAdapterOptions } from "../../provider/PiDriverComposition.ts";

/** A Pi adapter opened directly, with the same application policy as the production driver. */
export const makeScientPiAdapterV2 = Effect.fn("makeScientPiAdapterV2")(function* (
  options: Omit<PiAdapterOptions, keyof typeof scientPiAdapterOptions>,
) {
  const continuationRequests =
    options.continuationRequests ?? (yield* piContinuationRequestsIfProvided);
  return yield* makePiAdapter({
    ...options,
    ...scientPiAdapterOptions,
    ...(continuationRequests === undefined ? {} : { continuationRequests }),
  });
});
