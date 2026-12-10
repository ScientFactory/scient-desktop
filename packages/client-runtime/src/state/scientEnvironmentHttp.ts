import * as Effect from "effect/Effect";

import { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import type { makeEnvironmentHttpApiGroupClient } from "../rpc/http.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";

/**
 * Sends a Scient environment HTTP request on an explicit connection, signed with
 * whichever DPoP signer and relay authorization the caller's context provides.
 * Untraced: every caller is a named Effect.fn, and the request keeps its own span.
 */
export const executeScientEnvironmentHttpRequest = Effect.fnUntraced(function* <
  Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1],
  A,
  E,
  R,
>(
  input: Omit<
    Parameters<typeof executeAuthenticatedEnvironmentHttpRequest<Group, A, E, R>>[0],
    "signer" | "remoteAuthorization"
  >,
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...input,
    signer: yield* Effect.serviceOption(ManagedRelayDpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(RemoteEnvironmentAuthorization),
  });
});
