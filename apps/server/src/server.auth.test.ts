// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "node:crypto";
import { AuthAccessTokenType } from "@t3tools/contracts/auth";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "@t3tools/contracts/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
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
  testEnvironmentDescriptor,
} from "./server.testkit.ts";

const generateCloudKeyPair = () =>
  NodeCrypto.generateKeyPairSync("ed25519", {
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });

const postJson = (pathname: string, body: unknown, headers: Record<string, string> = {}) =>
  Effect.gen(function* () {
    return yield* fetchEffect(yield* getHttpServerUrl(pathname), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: jsonRequestBody(body),
    });
  });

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
      "authenticates the session endpoint by browser cookie and by scoped bearer token",
      () =>
        Effect.gen(function* () {
          yield* buildAppUnderTest();
          const sessionUrl = yield* getHttpServerUrl("/api/auth/session");
          const readSession = (headers: Record<string, string>) =>
            Effect.gen(function* () {
              const response = yield* fetchEffect(sessionUrl, { headers });
              assert.equal(response.status, 200);
              return yield* responseJsonEffect<{
                readonly authenticated: boolean;
                readonly sessionMethod?: string;
                readonly scopes?: ReadonlyArray<string>;
              }>(response);
            });

          const {
            response: bootstrapResponse,
            body: bootstrapBody,
            cookie,
          } = yield* bootstrapBrowserSession();
          assert.equal(bootstrapResponse.status, 200);
          assert.equal(bootstrapBody.authenticated, true);
          assert.equal(bootstrapBody.sessionMethod, "browser-session-cookie");
          assert.isUndefined((bootstrapBody as { readonly sessionToken?: string }).sessionToken);
          assert.isDefined(cookie);
          const cookieSession = yield* readSession({ cookie: cookie?.split(";")[0] ?? "" });
          assert.equal(cookieSession.authenticated, true);
          assert.equal(cookieSession.sessionMethod, "browser-session-cookie");

          const fullScopes = [
            "orchestration:read",
            "orchestration:operate",
            "terminal:operate",
            "relay:read",
            "access:read",
            "access:write",
            "relay:write",
          ];
          const { response: tokenResponse, body: tokenBody } = yield* exchangeAccessToken();
          assert.equal(tokenResponse.status, 200);
          assert.equal(tokenBody.issued_token_type, AuthAccessTokenType);
          assert.equal(tokenBody.token_type, "Bearer");
          assert.equal(tokenBody.scope, fullScopes.join(" "));
          assert.equal(typeof tokenBody.access_token, "string");
          const bearerSession = yield* readSession({
            authorization: `Bearer ${tokenBody.access_token ?? ""}`,
          });
          assert.equal(bearerSession.authenticated, true);
          assert.equal(bearerSession.sessionMethod, "bearer-access-token");
          assert.deepEqual(bearerSession.scopes, fullScopes);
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

    it.effect("binds DPoP access tokens to their proof key and the real request host", () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();
        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
        const issuePairingCredential = Effect.gen(function* () {
          const response = yield* HttpClient.post("/api/auth/pairing-token", {
            headers: { cookie: ownerCookie },
            body: yield* HttpBody.json({}),
          });
          return ((yield* response.json) as { readonly credential: string }).credential;
        });
        const tokenUrl = yield* getHttpServerUrl("/oauth/token");
        const sessionUrl = yield* getHttpServerUrl("/api/auth/session");
        const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
        const scope = "orchestration:read orchestration:operate terminal:operate";

        const spoofedUrl = new URL(tokenUrl);
        spoofedUrl.hostname = "environment.example.test";
        const spoofed = yield* exchangeAccessToken(yield* issuePairingCredential, {
          headers: {
            dpop: makeDpopProof({ method: "POST", url: spoofedUrl.href, iat }).proof,
            "x-forwarded-host": spoofedUrl.host,
          },
          scope,
        });
        assert.equal(spoofed.response.status, 401);
        assert.equal(spoofed.body._tag, "EnvironmentAuthInvalidError");
        assert.equal(spoofed.body.code, "auth_invalid");
        assert.equal(spoofed.body.reason, "invalid_credential");
        assert.equal(spoofed.body.dpopFailureReason, "request_mismatch");
        assert.equal(typeof spoofed.body.traceId, "string");

        const tokenProof = makeDpopProof({
          method: "POST",
          url: tokenUrl,
          iat,
          jti: "token-exchange-proof",
        });
        const { response: tokenResponse, body: token } = yield* exchangeAccessToken(
          yield* issuePairingCredential,
          { headers: { dpop: tokenProof.proof }, scope },
        );
        assert.equal(tokenResponse.status, 200);
        assert.equal(tokenResponse.headers["cache-control"], "no-store");
        assert.equal(token.token_type, "DPoP");
        const accessToken = token.access_token ?? "";

        const bearerResponse = yield* fetchEffect(sessionUrl, {
          headers: { authorization: `Bearer ${accessToken}` },
        });
        const bearerState = yield* responseJsonEffect<{ readonly authenticated: boolean }>(
          bearerResponse,
        );
        assert.equal(bearerState.authenticated, false);

        const sessionProof = makeDpopProof({
          method: "GET",
          url: sessionUrl,
          iat,
          jti: "session-proof",
          accessToken,
          privateKey: tokenProof.privateKey,
          publicJwk: tokenProof.publicJwk,
        });
        const dpopResponse = yield* fetchEffect(sessionUrl, {
          headers: { authorization: `DPoP ${accessToken}`, dpop: sessionProof.proof },
        });
        const dpopState = yield* responseJsonEffect<{
          readonly authenticated: boolean;
          readonly sessionMethod?: string;
        }>(dpopResponse);
        assert.equal(dpopState.authenticated, true);
        assert.equal(dpopState.sessionMethod, "dpop-access-token");
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "accepts relay config only with HTTPS metadata, a credential and one cloud account",
      () =>
        Effect.gen(function* () {
          yield* buildAppUnderTest();
          const { publicKey } = generateCloudKeyPair();
          const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
          const postRelayConfig = (
            overrides: Partial<{
              readonly relayUrl: string;
              readonly relayIssuer: string;
              readonly cloudUserId: string;
              readonly environmentCredential: string;
            }>,
          ) =>
            postJson(
              "/api/connect/relay-config",
              {
                relayUrl: "https://relay.example.test",
                cloudUserId: "user_123",
                environmentCredential: "t3env_first_credential",
                ...overrides,
                cloudMintPublicKey: publicKey,
                endpointRuntime: null,
              },
              { cookie: ownerCookie },
            );

          for (const [overrides, message] of [
            [
              { relayUrl: "http://relay.example.test" },
              "Relay URL must be a secure absolute HTTPS URL.",
            ],
            [
              { relayIssuer: "http://relay.example.test" },
              "Relay issuer must be a secure absolute HTTPS URL.",
            ],
            [
              { relayUrl: "https://relay.example.test/path" },
              "Relay URL must be a secure absolute HTTPS URL.",
            ],
            [{ environmentCredential: "   " }, "Relay environment credential is required."],
          ] as const) {
            const refused = yield* postRelayConfig(overrides);
            assert.equal(refused.status, 400, message);
            assert.equal(
              (yield* responseJsonEffect<{ readonly message?: string }>(refused)).message,
              message,
            );
          }

          assert.equal((yield* postRelayConfig({})).status, 200);
          const replacement = yield* postRelayConfig({
            cloudUserId: "user_456",
            environmentCredential: "t3env_second_credential",
          });
          assert.equal(replacement.status, 409);
          assert.deepEqual(
            yield* responseJsonEffect<{ readonly _tag?: string; readonly message?: string }>(
              replacement,
            ),
            {
              _tag: "EnvironmentHttpConflictError",
              message:
                "This environment is already linked to a different cloud account. Unlink it before switching accounts.",
            },
          );

          // Cloud reconciliation is internal and has no HTTP route.
          const reconcile = yield* fetchEffect(yield* getHttpServerUrl("/api/connect/reconcile"), {
            method: "POST",
          });
          assert.equal(reconcile.status, 404);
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

    it.effect(
      "accepts each cloud mint and health proof once, and only for the linked relay, environment, account and scope",
      () =>
        Effect.gen(function* () {
          yield* buildAppUnderTest();
          const cloudKeyPair = generateCloudKeyPair();
          // With no relay issuer configured, proofs are checked against the relay URL.
          const linked = yield* postJson(
            "/api/connect/relay-config",
            {
              relayUrl: "https://relay.example.test/",
              cloudUserId: "user_123",
              environmentCredential: "t3env_test_credential",
              cloudMintPublicKey: cloudKeyPair.publicKey,
              endpointRuntime: null,
            },
            { cookie: yield* getAuthenticatedSessionCookieHeader() },
          );
          assert.equal(linked.status, 200);

          const now = yield* DateTime.now;
          const lifetime = {
            issuedAt: DateTime.formatIso(now),
            expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
          };
          const wrongClaims = [
            ["wrong-issuer", { issuer: "https://attacker.example.test" }],
            ["wrong-audience", { audience: "t3-env:other-environment" }],
            ["wrong-subject", { subject: "user_other" }],
          ] as const;
          const mint = (
            claim: string,
            overrides: Partial<Parameters<typeof makeCloudMintCredentialRequest>[0]> = {},
          ) =>
            postJson(
              "/api/t3-connect/mint-credential",
              makeCloudMintCredentialRequest({
                privateKey: cloudKeyPair.privateKey,
                environmentId: testEnvironmentDescriptor.environmentId,
                clientProofKeyThumbprint: "client-proof-key-thumbprint",
                jti: `cloud-mint-jti-${claim}`,
                nonce: `cloud-mint-nonce-${claim}`,
                ...lifetime,
                ...overrides,
              }),
            );
          const health = (
            claim: string,
            overrides: Partial<Parameters<typeof makeCloudEnvironmentHealthRequest>[0]> = {},
          ) =>
            postJson(
              "/api/t3-connect/health",
              makeCloudEnvironmentHealthRequest({
                privateKey: cloudKeyPair.privateKey,
                environmentId: testEnvironmentDescriptor.environmentId,
                jti: `cloud-health-jti-${claim}`,
                nonce: `cloud-health-nonce-${claim}`,
                ...lifetime,
                ...overrides,
              }),
            );

          for (const [claim, overrides] of [
            ...wrongClaims,
            ["duplicate-scope", { scope: ["environment:connect", "environment:connect"] }],
          ] as const) {
            assert.equal((yield* mint(claim, overrides)).status, 401, `mint ${claim}`);
          }
          for (const [claim, overrides] of [
            ...wrongClaims,
            ["duplicate-scope", { scope: ["environment:status", "environment:status"] }],
          ] as const) {
            assert.equal((yield* health(claim, overrides)).status, 401, `health ${claim}`);
          }

          // The same fixture accepts a valid proof once, so the refusals are not a blanket 401.
          for (const [request, post] of [
            ["mint", () => mint("valid")],
            ["health", () => health("valid")],
          ] as const) {
            assert.equal((yield* post()).status, 200, request);
            const replay = yield* post();
            assert.equal(replay.status, 409, request);
            assert.deepEqual(
              yield* responseJsonEffect<{ readonly _tag?: string; readonly message?: string }>(
                replay,
              ),
              {
                _tag: "EnvironmentHttpConflictError",
                message: `Cloud ${request} request was already consumed.`,
              },
            );
          }
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "validates cloud proofs against the configured relay issuer, not the transport URL",
      () =>
        Effect.gen(function* () {
          yield* buildAppUnderTest();
          const cloudKeyPair = generateCloudKeyPair();
          const linked = yield* postJson(
            "/api/connect/relay-config",
            {
              relayUrl: "https://transport.example.test",
              cloudUserId: "user_123",
              relayIssuer: "https://relay.example.test",
              environmentCredential: "t3env_test_credential",
              cloudMintPublicKey: cloudKeyPair.publicKey,
              endpointRuntime: null,
            },
            { cookie: yield* getAuthenticatedSessionCookieHeader() },
          );
          assert.equal(linked.status, 200);

          const now = yield* DateTime.now;
          const mintWithIssuer = (issuer: string, claim: string) =>
            postJson(
              "/api/t3-connect/mint-credential",
              makeCloudMintCredentialRequest({
                privateKey: cloudKeyPair.privateKey,
                environmentId: testEnvironmentDescriptor.environmentId,
                clientProofKeyThumbprint: "client-proof-key-thumbprint",
                issuer,
                jti: `cloud-mint-jti-${claim}`,
                nonce: `cloud-mint-nonce-${claim}`,
                issuedAt: DateTime.formatIso(now),
                expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
              }),
            );

          assert.equal(
            (yield* mintWithIssuer("https://relay.example.test", "relay-issuer")).status,
            200,
          );
          assert.equal(
            (yield* mintWithIssuer("https://transport.example.test", "transport-url")).status,
            401,
          );
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );
  },
);
