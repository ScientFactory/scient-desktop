// SCIENT-FORK:START clerk-legacy-instance — whole file.
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";
import { makeKey } from "../auth/ClerkTestKey.scient.ts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import { clerkInstanceForJwt } from "../auth/ClerkInstances.ts";
import * as IdentityProvider from "../auth/IdentityProvider.ts";
import * as ScientIdentityProvider from "../auth/ScientIdentityProvider.ts";
import * as RelayConfiguration from "../Config.ts";
import { verifyRelayClientBearerToken as verifyWithProvider } from "./Api.ts";

// The worker's identity provider, built for one configuration.
const verifyRelayClientBearerToken = (
  config: RelayConfiguration.RelayConfiguration["Service"],
  token: string,
) =>
  IdentityProvider.IdentityProvider.pipe(
    Effect.flatMap((identityProvider) => verifyWithProvider(config, identityProvider, token)),
    Effect.provide(
      ScientIdentityProvider.layerClerk.pipe(
        Layer.provide(Layer.succeed(RelayConfiguration.RelayConfiguration, config)),
      ),
    ),
  );

const publishableKey = (frontendApi: string) => `pk_test_${btoa(`${frontendApi}$`)}`;
const base64Url = (value: string) =>
  btoa(value).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
const jwtFrom = (issuer: string) =>
  `${base64Url('{"alg":"RS256"}')}.${base64Url(JSON.stringify({ iss: issuer, sub: "x" }))}.sig`;

const primaryOnly: RelayConfiguration.RelayConfiguration["Service"] = {
  relayIssuer: "https://relay.example.test",
  apns: null,
  clerkSecretKey: Redacted.make("sk_live_primary"),
  clerkPublishableKey: publishableKey("clerk.example.com"),
  clerkJwtAudience: "scient-connect-relay",
  apnsDeliveryJobSigningSecret: Redacted.make("apns-delivery-secret"),
  cloudMintPrivateKey: Redacted.make("cloud-mint-private-key"),
  cloudMintPublicKey: "cloud-mint-public-key",
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
};
const withLegacy: RelayConfiguration.RelayConfiguration["Service"] = {
  ...primaryOnly,
  clerkLegacy: {
    secretKey: Redacted.make("sk_test_legacy"),
    publishableKey: publishableKey("legacy-osprey.clerk.accounts.dev"),
  },
};

const legacyJwt = jwtFrom("https://legacy-osprey.clerk.accounts.dev");
const primaryJwt = jwtFrom("https://clerk.example.com");

const makeRelay = Effect.fnUntraced(function* (acceptLegacyOAuth = false) {
  const now = 1_800_000_000;
  yield* TestClock.setTime(now * 1000);
  IdentityProvider.__resetKeySetCacheForTest();
  const audience = withLegacy.clerkJwtAudience;
  const primary = yield* makeKey("ins_1", audience, now);
  const legacy = yield* makeKey("ins_1", audience, now);
  const calls: Array<string> = [];
  const client = HttpClient.make((request) => {
    const path = new URL(request.url).pathname;
    const legacyRequest = request.headers.authorization === "Bearer sk_test_legacy";
    const primaryRequest = request.headers.authorization === "Bearer sk_live_primary";
    calls.push(legacyRequest ? "legacy" : primaryRequest ? "primary" : "unknown");
    const body =
      path === "/v1/jwks"
        ? { keys: [legacyRequest ? legacy.jwk : primary.jwk] }
        : path === "/oauth_applications/access_tokens/verify" && acceptLegacyOAuth && legacyRequest
          ? { subject: "user_dev_cli", revoked: false, expired: false }
          : undefined;
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json(body ?? {}, {
          status: body && (primaryRequest || legacyRequest) ? 200 : 401,
        }),
      ),
    );
  });
  const verify = (token: string, config = withLegacy) =>
    verifyRelayClientBearerToken(config, token).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.provide(Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))),
    );
  return { primary, legacy, calls, verify };
});

describe("Clerk legacy instance", () => {
  it("picks the legacy instance only for tokens it issued", () => {
    expect(clerkInstanceForJwt(withLegacy, legacyJwt).name).toBe("legacy");
    expect(clerkInstanceForJwt(withLegacy, primaryJwt).name).toBe("primary");
    expect(clerkInstanceForJwt(withLegacy, "not-a-jwt").name).toBe("primary");
    expect(clerkInstanceForJwt(withLegacy, jwtFrom("https://evil.example")).name).toBe("primary");
    expect(clerkInstanceForJwt(primaryOnly, legacyJwt).name).toBe("primary");
  });

  it.effect("keeps primary and legacy keys separate even when key IDs coincide", () =>
    Effect.gen(function* () {
      const { primary, legacy, calls, verify } = yield* makeRelay();
      const header = { cat: "cl_B7d4PD111AAA" };
      const dev = yield* legacy.sign(header, {
        iss: "https://legacy-osprey.clerk.accounts.dev",
        sub: "user_dev",
      });
      const prod = yield* primary.sign(header, {
        iss: "https://clerk.example.com",
        sub: "user_prod",
      });
      expect(yield* verify(dev)).toEqual({ sub: "user_dev", mode: "clerk_session_bearer" });
      expect(yield* verify(prod)).toEqual({ sub: "user_prod", mode: "clerk_session_bearer" });
      expect((yield* verify(dev)).sub).toBe("user_dev");
      expect(calls).toEqual(["legacy", "primary"]);
    }),
  );

  it.effect("tries the legacy instance for an OAuth token production rejects", () =>
    Effect.gen(function* () {
      const { verify, calls } = yield* makeRelay(true);
      expect(yield* verify("oat_legacy")).toEqual({
        sub: "user_dev_cli",
        mode: "clerk_oauth_bearer",
      });
      expect(calls).toEqual(["primary", "legacy"]);
    }),
  );

  it.effect("rejects a token neither instance accepts", () =>
    Effect.gen(function* () {
      const { verify, calls } = yield* makeRelay();
      expect(Exit.isFailure(yield* Effect.exit(verify("oat_unknown")))).toBe(true);
      expect(calls).toEqual(["primary", "legacy"]);
    }),
  );

  it.effect("checks only production when no legacy instance is set", () =>
    Effect.gen(function* () {
      const { verify, calls } = yield* makeRelay();
      expect(Exit.isFailure(yield* Effect.exit(verify("oat_unknown", primaryOnly)))).toBe(true);
      expect(calls).toEqual(["primary"]);
    }),
  );
});
// SCIENT-FORK:END clerk-legacy-instance
