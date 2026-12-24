// SCIENT-FORK:START clerk-legacy-instance — whole file.
// Session JWTs verify with their issuing Clerk instance. Opaque OAuth tokens try primary,
// then legacy; user lookups stay on primary. Remove with CLERK_LEGACY_*.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as RelayConfiguration from "../Config.ts";
import * as ClerkHttpClient from "./ClerkHttpClient.ts";
import * as ClerkInstances from "./ClerkInstances.ts";
import * as IdentityProvider from "./IdentityProvider.ts";

const providerFor = (
  config: RelayConfiguration.RelayConfiguration["Service"],
  instance: ClerkInstances.ClerkInstance,
) =>
  IdentityProvider.IdentityProvider.pipe(
    Effect.provide(
      IdentityProvider.layerClerk.pipe(
        Layer.provide(ClerkHttpClient.layer),
        Layer.provide(
          Layer.succeed(RelayConfiguration.RelayConfiguration, {
            ...config,
            clerkSecretKey: instance.secretKey,
            clerkPublishableKey: instance.publishableKey,
          }),
        ),
      ),
    ),
  );

const make = Effect.gen(function* () {
  const config = yield* RelayConfiguration.RelayConfiguration;
  const primary = yield* providerFor(config, ClerkInstances.primaryClerkInstance(config));
  const legacyInstance = ClerkInstances.legacyClerkInstance(config);
  if (!legacyInstance) return primary;
  const legacy = yield* providerFor(config, legacyInstance);

  return IdentityProvider.IdentityProvider.of({
    // Untraced, so the annotation lands on the caller's verify_clerk_bearer_token span, as before.
    verifySessionToken: Effect.fnUntraced(function* (token) {
      const instance = ClerkInstances.clerkInstanceForJwt(config, token);
      yield* Effect.annotateCurrentSpan("relay.auth.clerk_instance", instance.name);
      return yield* (instance.name === "legacy" ? legacy : primary).verifySessionToken(token);
    }),
    verifyOAuthToken: Effect.fnUntraced(function* (token) {
      return yield* primary
        .verifyOAuthToken(token)
        .pipe(Effect.catch(() => legacy.verifyOAuthToken(token)));
    }),
    getUserEmails: primary.getUserEmails,
  });
});

/** T3's `IdentityProvider.layerClerk`, also accepting tokens from the legacy Clerk instance. */
export const layerClerk = Layer.effect(IdentityProvider.IdentityProvider, make);
// SCIENT-FORK:END clerk-legacy-instance
