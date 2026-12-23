import * as HttpServer from "effect/http/HttpServer";
import { RelayClientAuth, RelayClientPrincipal } from "@t3tools/contracts/relay";
import * as EnvironmentLinker from "../environments/EnvironmentLinker.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import * as Devices from "../agentActivity/Devices.ts";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import {
  RelayApi,
  RelayEnvironmentLinkUnavailableError,
  RelayEnvironmentLinkRequest,
} from "@t3tools/contracts/relay";
import { markedTextEnglish } from "@t3tools/client-runtime/errors";
import { relayProtectedErrorText } from "@t3tools/client-runtime/relay";

import * as RelayHttpApi from "./Api.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as ManagedEndpointProvider from "../environments/ManagedEndpointProvider.ts";
import * as HostRequests from "../environments/HostRequests.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";
import * as T3ChatAccounts from "../t3chat/T3ChatAccounts.ts";

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(),
  verifyToken: vi.fn(),
}));

const relaySettings: RelayConfiguration.RelayConfiguration["Service"] = {
  relayIssuer: "https://relay.example.test",
  apns: {
    teamId: "apns-team",
    keyId: "apns-key",
    privateKey: Redacted.make("apns-private-key"),
    bundleId: "com.example.t3",
    environment: "sandbox",
  },
  clerkSecretKey: Redacted.make("clerk-secret-key"),
  clerkPublishableKey: "pk_test_test",
  clerkJwtAudience: "t3-code-relay",
  apnsDeliveryJobSigningSecret: Redacted.make("apns-delivery-secret"),
  cloudMintPrivateKey: Redacted.make("cloud-mint-private-key"),
  cloudMintPublicKey: "cloud-mint-public-key",
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
};

const encodeLinkRequest = Schema.encodeEffect(Schema.fromJsonString(RelayEnvironmentLinkRequest));
const decodeLinkUnavailableError = Schema.decodeUnknownEffect(RelayEnvironmentLinkUnavailableError);

describe("managed endpoint provisioning errors", () => {
  it.effect("returns the failed stage without exposing provider secrets through HTTP", () => {
    let traceId = "";
    const handlers = RelayHttpApi.layerClientApi.pipe(
      HttpRouter.provideRequest(
        Layer.mergeAll(
          Layer.mock(EnvironmentCredentials.EnvironmentCredentials, {}),
          Layer.mock(EnvironmentLinks.EnvironmentLinks, {}),
          Layer.mock(ManagedEndpointProvider.ManagedEndpointProvider, {}),
          Layer.mock(RelayDb.RelayTransactions, {}),
          Layer.mock(HookInbox.HookInbox, {}),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(RelayConfiguration.RelayConfiguration, relaySettings),
          NodeCryptoLayer.layer,
          Layer.mock(RelayTokens.RelayTokens, { resolveDpopAccessTokenScopes: () => null }),
          Layer.mock(EnvironmentLinker.EnvironmentLinker, {
            link: () =>
              Effect.gen(function* () {
                traceId = (yield* Effect.currentSpan.pipe(Effect.orDie)).traceId;
                return yield* new ManagedEndpointProvider.ManagedEndpointProvisioningFailed({
                  userId: "user-1",
                  environmentId: "environment-1",
                  stage: "ensure-tunnel",
                  tunnelId: "private-tunnel-id",
                  cause: new Error("private-provider-token"),
                });
              }),
          }),
          Layer.mock(EnvironmentLinks.EnvironmentLinks, {}),
          Layer.mock(ManagedEndpointProvider.ManagedEndpointProvider, {}),
          Layer.mock(Devices.Devices, {}),
          Layer.mock(T3ChatAccounts.T3ChatAccounts, { available: false }),
          Layer.mock(ManagedTunnelLimits.ManagedTunnelLimits, { defaultMaxTunnels: 3 }),
          Layer.mock(HostRequests.HostRequests, {}),
        ),
      ),
      Layer.provideMerge(
        Layer.succeed(RelayClientAuth, {
          clientBearer: (effect) =>
            Effect.provideService(effect, RelayClientPrincipal, {
              userId: "user-1",
              token: "test-token",
            }),
        }),
      ),
    );
    return Effect.gen(function* () {
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.client)).pipe(
              Layer.provide(handlers),
              Layer.provide(HttpServer.layerServices),
            ),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );
      const payload = yield* encodeLinkRequest({
        proof: "test-proof",
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: true,
      });
      const response = yield* Effect.promise(() =>
        app.handler(
          new Request("https://relay.example.test/v1/client/environment-links", {
            method: "POST",
            headers: {
              authorization: "Bearer test-token",
              "content-type": "application/json",
            },
            body: payload,
          }),
        ),
      );
      expect(response.status).toBe(503);
      const body = yield* Effect.promise(() => response.json());
      expect(body).toEqual({
        _tag: "RelayEnvironmentLinkUnavailableError",
        code: "environment_link_unavailable",
        reason: "managed_endpoint_provisioning_failed",
        provisioningStage: "ensure-tunnel",
        traceId,
      });
      const error = yield* decodeLinkUnavailableError(body);
      expect(markedTextEnglish(relayProtectedErrorText(error))).toBe(
        "Relay cannot provision the managed endpoint (managed_endpoint_provisioning_failed). Failed stage: ensure-tunnel.",
      );
    }).pipe(Effect.scoped);
  });
});
