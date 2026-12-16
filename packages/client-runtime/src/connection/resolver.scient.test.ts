import { EnvironmentId, ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { ConnectionCatalogEntry } from "./catalog.ts";
import * as ConnectionCredentialStore from "./credentialStore.ts";
import { PrimaryConnectionTarget } from "./model.ts";
import * as ConnectionProfileStore from "./profileStore.ts";
import * as ConnectionResolver from "./resolver.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");

const primaryTarget = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Primary",
  httpBaseUrl: "http://127.0.0.1:3777",
  wsBaseUrl: "ws://127.0.0.1:3777",
});
const primaryEntry: ConnectionCatalogEntry = {
  target: primaryTarget,
  profile: Option.none(),
  enabled: true,
};

const unused = () => Effect.die("unused");

/** A resolver whose host answers discovery with `descriptor`; no remote path is reachable. */
const layerResolver = (descriptor: Record<string, unknown>) =>
  ConnectionResolver.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        RpcHttp.layerRemoteHttpClient((() =>
          Promise.resolve(
            Response.json({
              environmentId: ENVIRONMENT_ID,
              label: "Compatible environment",
              platform: { os: "linux", arch: "x64" },
              serverVersion: "0.0.0-test",
              ...descriptor,
            }),
          )) satisfies typeof fetch),
        Layer.succeed(
          ConnectionProfileStore.ConnectionProfileStore,
          ConnectionProfileStore.ConnectionProfileStore.of({
            get: () => Effect.succeedNone,
            put: () => Effect.void,
            remove: () => Effect.void,
          }),
        ),
        Layer.succeed(
          ConnectionCredentialStore.ConnectionCredentialStore,
          ConnectionCredentialStore.make({
            get: () => Effect.succeedNone,
            put: () => Effect.void,
            remove: () => Effect.void,
          }),
        ),
        Layer.succeed(
          ClientCapabilities.PrimaryEnvironmentAuth,
          ClientCapabilities.PrimaryEnvironmentAuth.of({
            bearerToken: Effect.succeedNone,
          }),
        ),
        Layer.succeed(
          ClientCapabilities.ClientPresentation,
          ClientCapabilities.ClientPresentation.of({
            metadata: { label: "Test Client", deviceType: "desktop", surface: "web" },
          }),
        ),
        Layer.succeed(
          RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
          RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization.of({
            authorizeBearer: unused,
            authorizeDpop: unused,
            authorizeDpopHttp: unused,
            authorizeDirectDpop: unused,
            authorizeDirectDpopHttp: unused,
            rememberCheckedDescriptor: () => Effect.void,
            renewDpopBeforeExpiry: unused,
          }),
        ),
        Layer.succeed(
          ClientCapabilities.SshEnvironmentGateway,
          ClientCapabilities.SshEnvironmentGateway.of({
            provision: unused,
            prepare: unused,
            disconnect: () => Effect.void,
          }),
        ),
      ),
    ),
  );

describe("ConnectionResolver in Scient", () => {
  it.effect("names Scient when an old host must be updated", () =>
    Effect.gen(function* () {
      const broker = yield* ConnectionResolver.ConnectionResolver.pipe(
        Effect.provide(layerResolver({ capabilities: { repositoryIdentity: true } })),
      );
      const error = yield* Effect.flip(broker.prepare(primaryEntry));

      expect(error).toMatchObject({ reason: "unsupported" });
      expect(error.message).toContain("Update Scient on Compatible environment");
    }),
  );

  it.effect("prepares a direct socket without reading telemetry or Connect identities", () =>
    Effect.gen(function* () {
      const broker = yield* ConnectionResolver.ConnectionResolver.pipe(
        Effect.provide(
          layerResolver({
            orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
            capabilities: { repositoryIdentity: true },
          }),
        ),
        Effect.provideService(
          ClientCapabilities.CloudSession,
          ClientCapabilities.CloudSession.of({
            identity: Effect.die("Unexpected telemetry account read"),
            clerkToken: Effect.die("Unexpected Connect credential read"),
          }),
        ),
        Effect.provideService(ClientCapabilities.AnalyticsDevice, {
          id: Effect.die("Unexpected analytics device read"),
        }),
      );

      const prepared = yield* broker.prepare(primaryEntry);

      expect(prepared.environmentId).toBe(ENVIRONMENT_ID);
      expect(prepared.httpAuthorization).toBeNull();
      expect(prepared.socketUrl).toContain("connectionMethod=direct");
    }),
  );
});
