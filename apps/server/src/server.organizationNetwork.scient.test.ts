// oxlint-disable effecttsgo/node-builtin-import -- A device's own TLS client, which checks the server's certificate by fingerprint.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import type * as NodeTls from "node:tls";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts/auth";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServer from "effect/http/HttpServer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as OrganizationNetworkListener from "./scient/organizationNetwork/OrganizationNetworkListener.ts";
import { buildAppUnderTest, testEnvironmentDescriptor } from "./server.testkit.ts";
import { ServerSettingsService } from "./serverSettings.ts";

const freePort = Effect.promise(
  () =>
    new Promise<number>((resolve) => {
      const probe = NodeNet.createServer();
      probe.listen(0, "0.0.0.0", () => {
        const { port } = probe.address() as NodeNet.AddressInfo;
        probe.close(() => resolve(port));
      });
    }),
);

/** The listener in front of `httpServer`, keeping its certificate in a secret store of its own. */
const layerListener = (httpServer: NodeHttp.Server, port: number) =>
  OrganizationNetworkListener.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerSecretStore.layer.pipe(
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "scient-organization-network-" }),
          ),
        ),
        ServerSettingsService.layerTest({ organizationNetwork: { enabled: true, port } }),
        ManagedPolicy.layerTest(),
        OrganizationNetworkListener.layerHttpConnections(() => httpServer),
      ),
    ),
  );

/**
 * A request as a paired device makes it: any certificate completes the handshake, and the answer
 * counts only when the certificate is the one the pairing link named.
 */
const request = (input: {
  readonly port: number;
  readonly fingerprint: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}) =>
  Effect.promise(
    () =>
      new Promise<{ readonly status: number; readonly body: unknown }>((resolve, reject) => {
        const outgoing = NodeHttps.request(
          {
            host: "127.0.0.1",
            port: input.port,
            path: input.path,
            method: input.method,
            headers: input.headers,
            rejectUnauthorized: false,
            agent: false,
          },
          (response) => {
            const shown = NodeCrypto.createHash("sha256")
              .update((response.socket as NodeTls.TLSSocket).getPeerCertificate().raw)
              .digest("hex");
            if (shown !== input.fingerprint) {
              response.destroy();
              return reject(new Error("The server showed another certificate."));
            }
            let text = "";
            response.on("data", (chunk) => (text += chunk));
            response.on("end", () =>
              resolve({ status: response.statusCode ?? 0, body: text ? JSON.parse(text) : null }),
            );
          },
        );
        outgoing.on("error", reject);
        outgoing.end(input.body);
      }),
  );

const layerSecureRpc = (url: string) =>
  RpcClient.layerProtocolSocket().pipe(
    Layer.provide(
      Socket.layerWebSocket(url).pipe(
        Layer.provide(
          Layer.succeed(
            Socket.WebSocketConstructor,
            (socketUrl, protocols) =>
              new NodeWS.WebSocket(socketUrl, protocols as string | string[] | undefined, {
                rejectUnauthorized: false,
              }) as unknown as globalThis.WebSocket,
          ),
        ),
      ),
    ),
    Layer.provide(RpcSerialization.layerJson),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "organization network listener in front of the server",
  (it) => {
    it.effect("pairs a device over TLS, serves its WebSocket, and stops at revocation", () => {
      const httpServer = NodeHttp.createServer();
      return Effect.gen(function* () {
        const app = yield* buildAppUnderTest();
        const port = yield* freePort;
        yield* Effect.gen(function* () {
          const listener = yield* OrganizationNetworkListener.OrganizationNetworkListener;
          const status = Option.getOrThrow(yield* listener.status.pipe(Stream.runHead));
          assert.equal(status.state, "listening");
          const fingerprint = status.certificateFingerprint!;
          const call = (
            method: "GET" | "POST",
            path: string,
            options?: { readonly headers?: Record<string, string>; readonly body?: string },
          ) => request({ port, fingerprint, method, path, ...options });

          // What a device checks first: the address answers as the machine the link named.
          const descriptor = yield* call("GET", "/.well-known/t3/environment");
          assert.equal(descriptor.status, 200);
          assert.equal(
            (descriptor.body as { readonly environmentId: string }).environmentId,
            testEnvironmentDescriptor.environmentId,
          );

          const pairing = yield* app.auth.issuePairingCredential({
            scopes: ["orchestration:read"],
          });
          const token = yield* call("POST", "/oauth/token", {
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: AuthTokenExchangeGrantType,
              subject_token: pairing.credential,
              subject_token_type: AuthEnvironmentBootstrapTokenType,
              requested_token_type: AuthAccessTokenType,
              scope: "orchestration:read",
            }).toString(),
          });
          assert.equal(token.status, 200);
          const authorization = `Bearer ${(token.body as { readonly access_token: string }).access_token}`;

          const ticket = yield* call("POST", "/api/auth/websocket-ticket", {
            headers: { authorization },
          });
          assert.equal(ticket.status, 200);
          const socketUrl = new URL(`wss://127.0.0.1:${port}/ws`);
          socketUrl.searchParams.set(
            ORCHESTRATION_PROTOCOL_QUERY_PARAM,
            String(ORCHESTRATION_PROTOCOL_VERSION),
          );
          socketUrl.searchParams.set(
            "wsTicket",
            (ticket.body as { readonly ticket: string }).ticket,
          );
          const config = yield* RpcClient.make(WsRpcGroup).pipe(
            Effect.flatMap((client) => client[WS_METHODS.serverGetConfig]({})),
            Effect.provide(layerSecureRpc(socketUrl.toString())),
            Effect.scoped,
          );
          assert.equal(config.environment.environmentId, testEnvironmentDescriptor.environmentId);

          // The listener only decrypts, so removing the device closes this way in too.
          const [session] = yield* app.auth.listSessions();
          assert.isTrue(yield* app.auth.revokeSession(session!.sessionId));
          const refused = yield* call("POST", "/api/auth/websocket-ticket", {
            headers: { authorization },
          });
          assert.equal(refused.status, 401);
        }).pipe(Effect.provide(layerListener(httpServer, port)));
      }).pipe(
        Effect.provide(
          HttpServer.layerTestClient.pipe(
            Layer.provide(FetchHttpClient.layer),
            Layer.provideMerge(
              NodeHttpServer.layer(() => httpServer, { host: "127.0.0.1", port: 0 }),
            ),
          ),
        ),
      );
    });
  },
);
