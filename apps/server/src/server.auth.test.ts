// @effect-diagnostics nodeBuiltinImport:off
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "node:crypto";
import {
  AuthAccessTokenType,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpBody, HttpClient, HttpClientResponse } from "effect/http";
import {
  NodeHttpServerTest,
  bootstrapBrowserSession,
  buildAppUnderTest,
  encodeTestJson,
  exchangeAccessToken,
  fetchEffect,
  getAuthenticatedSessionCookieHeader,
  getHttpServerUrl,
  jsonRequestBody,
  makeCloudEnvironmentHealthRequest,
  makeCloudMintCredentialRequest,
  makeDpopProof,
  responseJsonEffect,
  seedV2StreamThread,
  setProcessEnvironment,
  testEnvironmentDescriptor,
} from "./server.testkit.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "server router seam: auth",
  (it) => {
    it.effect.each(
      [
        // regression: 27e6cc27fe perf(server): cache and stream static web assets (#9669)
        { label: "malformed", contents: "{not-json" },
      ].map((manifest) => ({
        caseTitle: `revalidates hash-like static filenames with a ${manifest.label} manifest`,
        manifest,
      })),
    )("$caseTitle", ({ manifest }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const staticDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-static-mutable-",
        });
        yield* fileSystem.makeDirectory(path.join(staticDir, "assets"));
        yield* fileSystem.makeDirectory(path.join(staticDir, ".vite"));
        yield* fileSystem.writeFileString(
          path.join(staticDir, ".vite", "manifest.json"),
          manifest.contents,
        );
        const filePath = path.join(staticDir, "assets", "config-20260904.js");
        yield* fileSystem.writeFileString(filePath, "first config");
        yield* buildAppUnderTest({ config: { staticDir } });

        const initial = yield* HttpClient.get("/assets/config-20260904.js");
        assert.equal(initial.headers["cache-control"], "no-cache");
        assert.equal(yield* initial.text, "first config");

        yield* fileSystem.writeFileString(filePath, "replacement config");
        const changed = yield* HttpClient.get("/assets/config-20260904.js", {
          headers: { "if-none-match": initial.headers.etag! },
        });
        assert.equal(changed.status, 200);
        assert.equal(changed.headers["cache-control"], "no-cache");
        assert.notEqual(changed.headers.etag, initial.headers.etag);
        assert.equal(yield* changed.text, "replacement config");
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("serves snapshots for MCP handoff thread IDs above the router default", () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(
          "thread:mcp:abfba0d2-b591-4b7e-aad1-e943d89811fa:handoff%3A0ae5edf4-2ea3-4ee3-ba7c-48de3ac92896%3A2026-08-24T17%3A08%3A52.138Z:0",
        );
        const app = yield* buildAppUnderTest();
        yield* seedV2StreamThread(app, threadId);

        const response = yield* fetchEffect(
          yield* getHttpServerUrl(`/api/orchestration/threads/${encodeURIComponent(threadId)}`),
          {
            headers: {
              cookie: yield* getAuthenticatedSessionCookieHeader(),
              [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
            },
          },
        );
        const snapshot = yield* responseJsonEffect<{
          readonly projection: { readonly thread: { readonly id: ThreadId } };
        }>(response);

        assert.equal(response.status, 200, encodeTestJson(snapshot));
        assert.equal(snapshot.projection.thread.id, threadId);
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "bootstraps a browser session and authenticates the session endpoint via cookie",
      () =>
        Effect.gen(function* () {
          yield* buildAppUnderTest();

          const {
            response: bootstrapResponse,
            body: bootstrapBody,
            cookie: setCookie,
          } = yield* bootstrapBrowserSession();

          assert.equal(bootstrapResponse.status, 200);
          assert.equal(bootstrapBody.authenticated, true);
          assert.equal(bootstrapBody.sessionMethod, "browser-session-cookie");
          assert.isUndefined((bootstrapBody as { readonly sessionToken?: string }).sessionToken);
          assert.isDefined(setCookie);

          const sessionUrl = yield* getHttpServerUrl("/api/auth/session");
          const sessionResponse = yield* fetchEffect(sessionUrl, {
            headers: {
              cookie: setCookie?.split(";")[0] ?? "",
            },
          });
          const sessionBody = yield* responseJsonEffect<{
            readonly authenticated: boolean;
            readonly sessionMethod?: string;
          }>(sessionResponse);

          assert.equal(sessionResponse.status, 200);
          assert.equal(sessionBody.authenticated, true);
          assert.equal(sessionBody.sessionMethod, "browser-session-cookie");
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("migrates a valid legacy remote-web session cookie", () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest({ config: { mode: "web", host: "192.168.1.50" } });

        const { cookie } = yield* bootstrapBrowserSession();
        const currentCookie = cookie?.split(";")[0] ?? "";
        const legacyCookie = currentCookie.replace(/^t3_session_[^=]+=/, "t3_session=");
        const sessionUrl = yield* getHttpServerUrl("/api/auth/session");
        const response = yield* fetchEffect(sessionUrl, {
          headers: { cookie: legacyCookie },
        });
        const body = yield* responseJsonEffect<{ readonly authenticated: boolean }>(response);

        assert.equal(body.authenticated, true);
        assert.equal(response.headers["set-cookie"], cookie);
        assert.equal(response.headers["cache-control"], "no-store");
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("exchanges a bootstrap grant for a scoped bearer access token", () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const { response: tokenResponse, body: tokenBody } = yield* exchangeAccessToken();

        assert.equal(tokenResponse.status, 200);
        assert.equal(tokenBody.issued_token_type, AuthAccessTokenType);
        assert.equal(tokenBody.token_type, "Bearer");
        assert.equal(
          tokenBody.scope,
          "orchestration:read orchestration:operate terminal:operate relay:read access:read access:write relay:write",
        );
        assert.equal(typeof tokenBody.access_token, "string");

        const sessionUrl = yield* getHttpServerUrl("/api/auth/session");
        const sessionResponse = yield* fetchEffect(sessionUrl, {
          headers: {
            authorization: `Bearer ${tokenBody.access_token ?? ""}`,
          },
        });
        const sessionBody = yield* responseJsonEffect<{
          readonly authenticated: boolean;
          readonly sessionMethod?: string;
          readonly scopes?: ReadonlyArray<string>;
        }>(sessionResponse);

        assert.equal(sessionResponse.status, 200);
        assert.equal(sessionBody.authenticated, true);
        assert.equal(sessionBody.sessionMethod, "bearer-access-token");
        assert.deepEqual(sessionBody.scopes, [
          "orchestration:read",
          "orchestration:operate",
          "terminal:operate",
          "relay:read",
          "access:read",
          "access:write",
          "relay:write",
        ]);
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "exchanges a bootstrap credential for a DPoP-bound access token without bearer downgrade",
      () =>
        Effect.gen(function* () {
          yield* buildAppUnderTest();

          const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
          const credentialResponse = yield* HttpClient.post("/api/auth/pairing-token", {
            headers: { cookie: ownerCookie },
            body: yield* HttpBody.json({}),
          });
          const credential = (yield* credentialResponse.json) as { readonly credential: string };
          const tokenUrl = yield* getHttpServerUrl("/oauth/token");
          const now = yield* DateTime.now;
          const tokenProof = makeDpopProof({
            method: "POST",
            url: tokenUrl,
            iat: Math.floor(now.epochMilliseconds / 1_000),
            jti: "token-exchange-proof",
          });
          const tokenResponse = yield* fetchEffect(tokenUrl, {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              dpop: tokenProof.proof,
            },
            body: new URLSearchParams({
              grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
              subject_token: credential.credential,
              subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
              requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
              scope: "orchestration:read orchestration:operate terminal:operate",
            }).toString(),
          });
          const token = yield* responseJsonEffect<{
            readonly access_token: string;
            readonly token_type: string;
          }>(tokenResponse);

          assert.equal(tokenResponse.status, 200);
          assert.equal(tokenResponse.headers["cache-control"], "no-store");
          assert.equal(token.token_type, "DPoP");

          const sessionUrl = yield* getHttpServerUrl("/api/auth/session");
          const bearerResponse = yield* fetchEffect(sessionUrl, {
            headers: { authorization: `Bearer ${token.access_token}` },
          });
          const bearerState = yield* responseJsonEffect<{ readonly authenticated: boolean }>(
            bearerResponse,
          );
          assert.equal(bearerState.authenticated, false);

          const sessionProof = makeDpopProof({
            method: "GET",
            url: sessionUrl,
            iat: Math.floor(now.epochMilliseconds / 1_000),
            jti: "session-proof",
            accessToken: token.access_token,
            privateKey: tokenProof.privateKey,
            publicJwk: tokenProof.publicJwk,
          });
          const dpopResponse = yield* fetchEffect(sessionUrl, {
            headers: {
              authorization: `DPoP ${token.access_token}`,
              dpop: sessionProof.proof,
            },
          });
          const dpopState = yield* responseJsonEffect<{
            readonly authenticated: boolean;
            readonly sessionMethod?: string;
          }>(dpopResponse);
          assert.equal(dpopState.authenticated, true);
          assert.equal(dpopState.sessionMethod, "dpop-access-token");
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("rejects token exchange DPoP proofs bound to spoofed forwarded hosts", () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
        const credentialResponse = yield* HttpClient.post("/api/auth/pairing-token", {
          headers: {
            cookie: ownerCookie,
          },
          body: yield* HttpBody.json({}),
        });
        const credential = (yield* credentialResponse.json) as {
          readonly credential: string;
        };
        const tokenUrl = yield* getHttpServerUrl("/oauth/token");
        const spoofedUrl = new URL(tokenUrl);
        spoofedUrl.hostname = "environment.example.test";
        const now = yield* DateTime.now;
        const dpop = makeDpopProof({
          method: "POST",
          url: spoofedUrl.href,
          iat: Math.floor(now.epochMilliseconds / 1_000),
        });

        const bootstrap = yield* exchangeAccessToken(credential.credential, {
          headers: {
            dpop: dpop.proof,
            "x-forwarded-host": spoofedUrl.host,
          },
          scope: "orchestration:read orchestration:operate terminal:operate",
        });

        assert.equal(bootstrap.response.status, 401);
        assert.equal(bootstrap.body._tag, "EnvironmentAuthInvalidError");
        assert.equal(bootstrap.body.code, "auth_invalid");
        assert.equal(bootstrap.body.reason, "invalid_credential");
        assert.equal(bootstrap.body.dpopFailureReason, "request_mismatch");
        assert.equal(typeof bootstrap.body.traceId, "string");
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("rejects relay config with insecure relay metadata or empty credentials", () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const cloudKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
          privateKeyEncoding: { format: "pem", type: "pkcs8" },
          publicKeyEncoding: { format: "pem", type: "spki" },
        });
        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
        const relayConfigUrl = yield* getHttpServerUrl("/api/connect/relay-config");
        const postRelayConfig = (body: {
          readonly relayUrl: string;
          readonly relayIssuer?: string;
          readonly cloudUserId: string;
          readonly environmentCredential: string;
        }) =>
          fetchEffect(relayConfigUrl, {
            method: "POST",
            headers: {
              cookie: ownerCookie,
              "content-type": "application/json",
            },
            body: jsonRequestBody({
              ...body,
              cloudMintPublicKey: cloudKeyPair.publicKey,
              endpointRuntime: null,
            }),
          });

        const insecureRelayUrl = yield* postRelayConfig({
          relayUrl: "http://relay.example.test",
          cloudUserId: "user_123",
          environmentCredential: "t3env_test_credential",
        });
        const insecureRelayIssuer = yield* postRelayConfig({
          relayUrl: "https://relay.example.test",
          cloudUserId: "user_123",
          relayIssuer: "http://relay.example.test",
          environmentCredential: "t3env_test_credential",
        });
        const nonOriginRelayUrl = yield* postRelayConfig({
          relayUrl: "https://relay.example.test/path",
          cloudUserId: "user_123",
          environmentCredential: "t3env_test_credential",
        });
        const emptyCredential = yield* postRelayConfig({
          relayUrl: "https://relay.example.test",
          cloudUserId: "user_123",
          environmentCredential: "   ",
        });
        const insecureRelayUrlBody = yield* responseJsonEffect<{ readonly message?: string }>(
          insecureRelayUrl,
        );
        const insecureRelayIssuerBody = yield* responseJsonEffect<{ readonly message?: string }>(
          insecureRelayIssuer,
        );
        const nonOriginRelayUrlBody = yield* responseJsonEffect<{ readonly message?: string }>(
          nonOriginRelayUrl,
        );
        const emptyCredentialBody = yield* responseJsonEffect<{ readonly message?: string }>(
          emptyCredential,
        );

        assert.equal(insecureRelayUrl.status, 400);
        assert.equal(
          insecureRelayUrlBody.message,
          "Relay URL must be a secure absolute HTTPS URL.",
        );
        assert.equal(insecureRelayIssuer.status, 400);
        assert.equal(
          insecureRelayIssuerBody.message,
          "Relay issuer must be a secure absolute HTTPS URL.",
        );
        assert.equal(nonOriginRelayUrl.status, 400);
        assert.equal(
          nonOriginRelayUrlBody.message,
          "Relay URL must be a secure absolute HTTPS URL.",
        );
        assert.equal(emptyCredential.status, 400);
        assert.equal(emptyCredentialBody.message, "Relay environment credential is required.");
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("rejects relay config replacement from a different cloud account", () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const cloudKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
          privateKeyEncoding: { format: "pem", type: "pkcs8" },
          publicKeyEncoding: { format: "pem", type: "spki" },
        });
        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
        const relayConfigUrl = yield* getHttpServerUrl("/api/connect/relay-config");
        const postRelayConfig = (cloudUserId: string, environmentCredential: string) =>
          fetchEffect(relayConfigUrl, {
            method: "POST",
            headers: {
              cookie: ownerCookie,
              "content-type": "application/json",
            },
            body: jsonRequestBody({
              relayUrl: "https://relay.example.test",
              cloudUserId,
              environmentCredential,
              cloudMintPublicKey: cloudKeyPair.publicKey,
              endpointRuntime: null,
            }),
          });

        const firstResponse = yield* postRelayConfig("user_123", "t3env_first_credential");
        const replacementResponse = yield* postRelayConfig("user_456", "t3env_second_credential");
        const replacementBody = yield* responseJsonEffect<{
          readonly _tag?: string;
          readonly message?: string;
        }>(replacementResponse);

        assert.equal(firstResponse.status, 200);
        assert.equal(replacementResponse.status, 409);
        assert.equal(replacementBody._tag, "EnvironmentHttpConflictError");
        assert.equal(
          replacementBody.message,
          "This environment is already linked to a different cloud account. Unlink it before switching accounts.",
        );
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("does not expose internal cloud reconciliation over HTTP", () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const reconcileUrl = yield* getHttpServerUrl("/api/connect/reconcile");
        const response = yield* fetchEffect(reconcileUrl, {
          method: "POST",
        });

        assert.equal(response.status, 404);
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("unlinks local cloud state and disables the managed endpoint runtime", () =>
      Effect.gen(function* () {
        const appliedRuntimeConfigs: Array<unknown> = [];
        const requestedRecoveryConfigs: Array<unknown> = [];
        yield* buildAppUnderTest({
          layers: {
            cloudManagedEndpointRuntime: {
              applyConfig: (config) => {
                appliedRuntimeConfigs.push(config);
                if (!config) {
                  return Effect.succeed({ status: "disabled" });
                }
                return Effect.succeed({
                  status: "running",
                  providerKind: "cloudflare_tunnel",
                  pid: 123,
                  ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
                  ...(config.tunnelName ? { tunnelName: config.tunnelName } : {}),
                });
              },
              requestRecovery: (config) =>
                Effect.sync(() => {
                  requestedRecoveryConfigs.push(config);
                }),
            },
            httpClient: HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(request, Response.json({ status: "ready" })),
              ),
            ),
          },
        });

        const cloudKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
          privateKeyEncoding: { format: "pem", type: "pkcs8" },
          publicKeyEncoding: { format: "pem", type: "spki" },
        });
        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
        const relayConfigUrl = yield* getHttpServerUrl("/api/connect/relay-config");
        const unlinkUrl = yield* getHttpServerUrl("/api/connect/unlink");
        const linkStateUrl = yield* getHttpServerUrl("/api/connect/link-state");

        const relayConfigResponse = yield* fetchEffect(relayConfigUrl, {
          method: "POST",
          headers: {
            cookie: ownerCookie,
            "content-type": "application/json",
          },
          body: jsonRequestBody({
            relayUrl: "https://transport.example.test",
            relayIssuer: "https://relay.example.test",
            cloudUserId: "user_123",
            environmentCredential: "t3env_test_credential",
            cloudMintPublicKey: cloudKeyPair.publicKey,
            endpointRuntime: {
              providerKind: "cloudflare_tunnel",
              connectorToken: "connector-token",
              tunnelId: "tunnel-id",
              tunnelName: "tunnel-name",
            },
          }),
        });
        assert.equal(relayConfigResponse.status, 200);

        const unlinkResponse = yield* fetchEffect(unlinkUrl, {
          method: "POST",
          headers: {
            cookie: ownerCookie,
          },
        });
        const unlinkBody = yield* responseJsonEffect<{
          readonly ok?: boolean;
          readonly endpointRuntimeStatus?: { readonly status?: string };
        }>(unlinkResponse);
        assert.equal(unlinkResponse.status, 200);
        assert.equal(unlinkBody.ok, true);
        assert.equal(unlinkBody.endpointRuntimeStatus?.status, "disabled");

        const linkStateResponse = yield* fetchEffect(linkStateUrl, {
          headers: {
            cookie: ownerCookie,
          },
        });
        const linkStateBody = yield* responseJsonEffect<{
          readonly linked?: boolean;
          readonly cloudUserId?: string | null;
          readonly relayUrl?: string | null;
          readonly relayIssuer?: string | null;
        }>(linkStateResponse);
        assert.equal(linkStateResponse.status, 200);
        assert.equal(linkStateBody.linked, false);
        assert.equal(linkStateBody.cloudUserId, null);
        assert.equal(linkStateBody.relayUrl, null);
        assert.equal(linkStateBody.relayIssuer, null);
        assert.deepEqual(appliedRuntimeConfigs, [
          null,
          {
            providerKind: "cloudflare_tunnel",
            connectorToken: "connector-token",
            tunnelId: "tunnel-id",
            tunnelName: "tunnel-name",
          },
          null,
        ]);
        assert.deepEqual(requestedRecoveryConfigs, []);
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("rejects replayed cloud mint requests atomically", () =>
      // This is a cloud protocol regression test; opt the test process into
      // the otherwise-disabled D4 cloud route explicitly.
      Effect.acquireUseRelease(
        Effect.sync(() =>
          setProcessEnvironment({
            SCIENT_NEXT_CLOUD_ENABLED: "true",
            T3CODE_RELAY_URL: "https://relay.example.test",
            T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_example",
            T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_test",
          }),
        ),
        () =>
          Effect.gen(function* () {
            yield* buildAppUnderTest();

            const cloudKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
              privateKeyEncoding: { format: "pem", type: "pkcs8" },
              publicKeyEncoding: { format: "pem", type: "spki" },
            });
            const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
            const relayConfigUrl = yield* getHttpServerUrl("/api/connect/relay-config");
            const relayConfigResponse = yield* fetchEffect(relayConfigUrl, {
              method: "POST",
              headers: {
                cookie: ownerCookie,
                "content-type": "application/json",
              },
              body: jsonRequestBody({
                relayUrl: "https://relay.example.test",
                cloudUserId: "user_123",
                environmentCredential: "t3env_test_credential",
                cloudMintPublicKey: cloudKeyPair.publicKey,
                endpointRuntime: null,
              }),
            });
            assert.equal(relayConfigResponse.status, 200);

            const now = yield* DateTime.now;
            const request = makeCloudMintCredentialRequest({
              privateKey: cloudKeyPair.privateKey,
              environmentId: testEnvironmentDescriptor.environmentId,
              clientProofKeyThumbprint: "client-proof-key-thumbprint",
              nonce: "cloud-mint-nonce-1",
              issuedAt: DateTime.formatIso(now),
              expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
            });
            const mintUrl = yield* getHttpServerUrl("/api/t3-connect/mint-credential");
            const postMint = () =>
              fetchEffect(mintUrl, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                },
                body: jsonRequestBody(request),
              });

            const firstResponse = yield* postMint();
            const replayResponse = yield* postMint();
            const replayBody = yield* responseJsonEffect<{
              readonly _tag?: string;
              readonly message?: string;
            }>(replayResponse);

            assert.equal(firstResponse.status, 200);
            assert.equal(replayResponse.status, 409);
            assert.equal(replayBody._tag, "EnvironmentHttpConflictError");
            assert.equal(replayBody.message, "Cloud mint request was already consumed.");
          }),
        (restore) => Effect.sync(restore),
      ).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("rejects replayed cloud health requests atomically", () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const cloudKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
          privateKeyEncoding: { format: "pem", type: "pkcs8" },
          publicKeyEncoding: { format: "pem", type: "spki" },
        });
        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
        const relayConfigUrl = yield* getHttpServerUrl("/api/connect/relay-config");
        const relayConfigResponse = yield* fetchEffect(relayConfigUrl, {
          method: "POST",
          headers: {
            cookie: ownerCookie,
            "content-type": "application/json",
          },
          body: jsonRequestBody({
            relayUrl: "https://relay.example.test",
            cloudUserId: "user_123",
            environmentCredential: "t3env_test_credential",
            cloudMintPublicKey: cloudKeyPair.publicKey,
            endpointRuntime: null,
          }),
        });
        assert.equal(relayConfigResponse.status, 200);

        const now = yield* DateTime.now;
        const request = makeCloudEnvironmentHealthRequest({
          privateKey: cloudKeyPair.privateKey,
          environmentId: testEnvironmentDescriptor.environmentId,
          jti: "cloud-health-jti-replay",
          nonce: "cloud-health-nonce-replay",
          issuedAt: DateTime.formatIso(now),
          expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
        });
        const healthUrl = yield* getHttpServerUrl("/api/t3-connect/health");
        const postHealth = () =>
          fetchEffect(healthUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
            },
            body: jsonRequestBody(request),
          });

        const firstResponse = yield* postHealth();
        const replayResponse = yield* postHealth();
        const replayBody = yield* responseJsonEffect<{
          readonly _tag?: string;
          readonly message?: string;
        }>(replayResponse);

        assert.equal(firstResponse.status, 200);
        assert.equal(replayResponse.status, 409);
        assert.equal(replayBody._tag, "EnvironmentHttpConflictError");
        assert.equal(replayBody.message, "Cloud health request was already consumed.");
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "validates cloud proofs against the configured relay issuer, not the transport URL",
      () =>
        Effect.gen(function* () {
          yield* buildAppUnderTest();

          const cloudKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
            privateKeyEncoding: { format: "pem", type: "pkcs8" },
            publicKeyEncoding: { format: "pem", type: "spki" },
          });
          const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
          const relayConfigUrl = yield* getHttpServerUrl("/api/connect/relay-config");
          const relayConfigResponse = yield* fetchEffect(relayConfigUrl, {
            method: "POST",
            headers: {
              cookie: ownerCookie,
              "content-type": "application/json",
            },
            body: jsonRequestBody({
              relayUrl: "https://transport.example.test",
              cloudUserId: "user_123",
              relayIssuer: "https://relay.example.test",
              environmentCredential: "t3env_test_credential",
              cloudMintPublicKey: cloudKeyPair.publicKey,
              endpointRuntime: null,
            }),
          });
          assert.equal(relayConfigResponse.status, 200);

          const now = yield* DateTime.now;
          const mintUrl = yield* getHttpServerUrl("/api/t3-connect/mint-credential");
          const postMint = (request: ReturnType<typeof makeCloudMintCredentialRequest>) =>
            fetchEffect(mintUrl, {
              method: "POST",
              headers: {
                "content-type": "application/json",
              },
              body: jsonRequestBody(request),
            });

          const acceptedResponse = yield* postMint(
            makeCloudMintCredentialRequest({
              privateKey: cloudKeyPair.privateKey,
              environmentId: testEnvironmentDescriptor.environmentId,
              clientProofKeyThumbprint: "client-proof-key-thumbprint",
              issuer: "https://relay.example.test",
              jti: "cloud-mint-jti-explicit-relay-issuer",
              nonce: "cloud-mint-nonce-explicit-relay-issuer",
              issuedAt: DateTime.formatIso(now),
              expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
            }),
          );
          const rejectedResponse = yield* postMint(
            makeCloudMintCredentialRequest({
              privateKey: cloudKeyPair.privateKey,
              environmentId: testEnvironmentDescriptor.environmentId,
              clientProofKeyThumbprint: "client-proof-key-thumbprint",
              issuer: "https://transport.example.test",
              jti: "cloud-mint-jti-transport-url",
              nonce: "cloud-mint-nonce-transport-url",
              issuedAt: DateTime.formatIso(now),
              expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
            }),
          );

          assert.equal(acceptedResponse.status, 200);
          assert.equal(rejectedResponse.status, 401);
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "rejects cloud mint requests with the wrong issuer, audience, subject or connect scope",
      () =>
        Effect.gen(function* () {
          yield* buildAppUnderTest();

          const cloudKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
            privateKeyEncoding: { format: "pem", type: "pkcs8" },
            publicKeyEncoding: { format: "pem", type: "spki" },
          });
          const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
          const relayConfigUrl = yield* getHttpServerUrl("/api/connect/relay-config");
          const relayConfigResponse = yield* fetchEffect(relayConfigUrl, {
            method: "POST",
            headers: {
              cookie: ownerCookie,
              "content-type": "application/json",
            },
            body: jsonRequestBody({
              relayUrl: "https://relay.example.test/",
              cloudUserId: "user_123",
              environmentCredential: "t3env_test_credential",
              cloudMintPublicKey: cloudKeyPair.publicKey,
              endpointRuntime: null,
            }),
          });
          assert.equal(relayConfigResponse.status, 200);

          const now = yield* DateTime.now;
          const mintUrl = yield* getHttpServerUrl("/api/t3-connect/mint-credential");
          const post = (
            claim: string,
            overrides: Partial<Parameters<typeof makeCloudMintCredentialRequest>[0]>,
          ) =>
            fetchEffect(mintUrl, {
              method: "POST",
              headers: {
                "content-type": "application/json",
              },
              body: jsonRequestBody(
                makeCloudMintCredentialRequest({
                  privateKey: cloudKeyPair.privateKey,
                  environmentId: testEnvironmentDescriptor.environmentId,
                  clientProofKeyThumbprint: "client-proof-key-thumbprint",
                  jti: `cloud-mint-jti-${claim}`,
                  nonce: `cloud-mint-nonce-${claim}`,
                  issuedAt: DateTime.formatIso(now),
                  expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
                  ...overrides,
                }),
              ),
            });

          for (const [claim, overrides] of [
            ["wrong-issuer", { issuer: "https://attacker.example.test" }],
            ["wrong-audience", { audience: "t3-env:other-environment" }],
            ["wrong-subject", { subject: "user_other" }],
            ["duplicate-scope", { scope: ["environment:connect", "environment:connect"] }],
          ] as const) {
            assert.equal((yield* post(claim, overrides)).status, 401, claim);
          }
          // The same fixture accepts a valid proof, so the refusals are not a blanket 401.
          assert.equal((yield* post("valid", {})).status, 200);
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "rejects cloud health requests with the wrong issuer, audience, subject or status scope",
      () =>
        Effect.gen(function* () {
          yield* buildAppUnderTest();

          const cloudKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
            privateKeyEncoding: { format: "pem", type: "pkcs8" },
            publicKeyEncoding: { format: "pem", type: "spki" },
          });
          const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
          const relayConfigUrl = yield* getHttpServerUrl("/api/connect/relay-config");
          const relayConfigResponse = yield* fetchEffect(relayConfigUrl, {
            method: "POST",
            headers: {
              cookie: ownerCookie,
              "content-type": "application/json",
            },
            body: jsonRequestBody({
              relayUrl: "https://relay.example.test/",
              cloudUserId: "user_123",
              environmentCredential: "t3env_test_credential",
              cloudMintPublicKey: cloudKeyPair.publicKey,
              endpointRuntime: null,
            }),
          });
          assert.equal(relayConfigResponse.status, 200);

          const now = yield* DateTime.now;
          const healthUrl = yield* getHttpServerUrl("/api/t3-connect/health");
          const post = (
            claim: string,
            overrides: Partial<Parameters<typeof makeCloudEnvironmentHealthRequest>[0]>,
          ) =>
            fetchEffect(healthUrl, {
              method: "POST",
              headers: {
                "content-type": "application/json",
              },
              body: jsonRequestBody(
                makeCloudEnvironmentHealthRequest({
                  privateKey: cloudKeyPair.privateKey,
                  environmentId: testEnvironmentDescriptor.environmentId,
                  jti: `cloud-health-jti-${claim}`,
                  nonce: `cloud-health-nonce-${claim}`,
                  issuedAt: DateTime.formatIso(now),
                  expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
                  ...overrides,
                }),
              ),
            });

          for (const [claim, overrides] of [
            ["wrong-issuer", { issuer: "https://attacker.example.test" }],
            ["wrong-audience", { audience: "t3-env:other-environment" }],
            ["wrong-subject", { subject: "user_other" }],
            ["duplicate-scope", { scope: ["environment:status", "environment:status"] }],
          ] as const) {
            assert.equal((yield* post(claim, overrides)).status, 401, claim);
          }
          // The same fixture accepts a valid proof, so the refusals are not a blanket 401.
          assert.equal((yield* post("valid", {})).status, 200);
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );
  },
);
