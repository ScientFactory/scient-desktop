import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../../auth/http.ts";

/**
 * A Scient route handler: annotates the request, requires the scope, then
 * builds and runs the body, in that order.
 */
export const scopedRequest = <A, E, R>(
  endpointName: string,
  scope: AuthEnvironmentScope,
  body: () => Effect.Effect<A, E, R>,
) =>
  annotateEnvironmentRequest(endpointName).pipe(
    Effect.andThen(requireEnvironmentScope(scope)),
    Effect.andThen(Effect.suspend(body)),
  );
