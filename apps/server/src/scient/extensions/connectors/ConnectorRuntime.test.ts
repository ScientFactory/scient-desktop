// oxlint-disable effecttsgo/node-builtin-import -- Tests run a real local MCP server and authorization server.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "@effect/vitest";
import {
  type AccountSummary,
  AccountsError,
  AccountId,
  type AccountSet,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import {
  type ConnectorId,
  ExtensionsError,
  resolveConnectorReference,
  type ConnectorAddInput,
  type LocalKeysInput,
} from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import { connectorMark } from "@t3tools/shared/scientAccountIdentity";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as HttpRouter from "effect/http/HttpRouter";
import * as yazl from "yazl";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import { type McpThreadInvocationScope } from "../../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../../mcp/McpSessionRegistry.ts";
import { type ProjectRow, ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { AnalyticsService } from "../../../telemetry/AnalyticsService.ts";
import { AccountsService } from "../../accounts/AccountsService.ts";
import { accountTokenRef } from "../../accounts/AccountBoundRef.ts";
import {
  makeHarness as makeAccountsHarness,
  noKeychain,
  website,
} from "../../accounts/Accounts.testkit.ts";
import * as AccountsConnectorCredentials from "../../accounts/AccountsConnectorCredentials.ts";
import type { TaskPin } from "../../accounts/AccountPersistence.ts";
import { AccountVault, makeAccountVault } from "../../accounts/AccountVault.ts";
import * as LocalDuplexProcess from "../../execution/LocalDuplexProcess.ts";
import { changeReport, controlConnector, testConnector } from "../ConnectorAgentControl.ts";
import { ConnectorRuntime } from "../ExtensionsServices.ts";
import * as ConnectorSessionDelivery from "../ConnectorSessionDelivery.ts";
import * as AgentPluginRouting from "../plugins/AgentPluginRouting.ts";
import * as PluginConnectorEligibility from "../plugins/PluginConnectorEligibility.ts";
import * as ConnectorCallbackRoute from "./ConnectorCallbackRoute.ts";
import * as ConnectorCredentialStore from "./ConnectorCredentialStore.ts";
import { type ConnectorFetch } from "./ConnectorOutbound.ts";
import type { ExchangeTimers } from "./ConnectorExchangeDeadline.ts";
import { GitHubSourceControlCredential } from "./GitHubSourceControlCredential.ts";
import * as ConnectorProxyRoute from "./ConnectorProxyRoute.ts";
import { bearerChallengeError } from "./ConnectorCredentialResponse.ts";
import { type ConnectorRuntimeOptions, makeConnectorRuntime } from "./ConnectorRuntime.ts";
import { CONNECTOR_STATE_FILE } from "./ConnectorStateStore.ts";
import type { RunTool } from "./PackageSource.ts";
import type { ConnectorSessionsShape } from "../../accounts/connectorSessions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SourceControlCredentialError } from "@t3tools/source-control-core/server/driver";
import { UNKNOWN_RUN } from "../../accounts/taskPinRules.ts";
import { mailboxCodeReader } from "../../accounts/mailboxCodeSource.ts";
import * as Deferred from "effect/Deferred";
import { normalizeInheritedEvent } from "@scientfactory/analytics";
import { makeTestAnalytics } from "../../../../testkit/AnalyticsFixtures.ts";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

/** Collects recorded analytics events by name; `restored` resolves on the first restore. */
const outageRecorder = () => {
  const names: string[] = [];
  /** Each event as it leaves the machine, through the analytics contract. */
  const sent: Array<{ name: string; properties: Readonly<Record<string, unknown>> | undefined }> =
    [];
  const restored = Deferred.makeUnsafe<void>();
  const service = AnalyticsService.of({
    ...makeTestAnalytics(),
    record: (name, properties) =>
      Effect.sync(() => {
        names.push(name);
        sent.push({
          name,
          properties: normalizeInheritedEvent(name, properties ?? {}, {
            appVersion: "1.0.0",
            buildChannel: "stable",
          })?.properties,
        });
        return true;
      }).pipe(
        Effect.tap(() =>
          name === "extension.restored" ? Deferred.succeed(restored, undefined) : Effect.void,
        ),
      ),
    flush: Effect.void,
  });
  return { names, sent, restored, service };
};

/**
 * A fake vendor: MCP endpoints without auth, behind OAuth (with and without
 * protected-resource metadata), and its authorization server. A second origin
 * stands in for an internal service a malicious vendor might point at.
 */
interface UpstreamRequest {
  readonly path: string;
  readonly method: string;
  readonly authorization: string;
  readonly session: string | undefined;
  readonly org: string | undefined;
}

interface Gate {
  gate: Promise<void> | undefined;
  arrived: (() => void) | undefined;
}

interface FakeVendor {
  base: string;
  allowAnonymous?: boolean;
  /**
   * With `allowAnonymous`: only the handshake and listing are open; a tool call needs the sign-in,
   * and its refusal may leave out where the sign-in is.
   */
  callsNeedSignIn?: boolean | "without hints";
  /** With `allowAnonymous`: a GET stream needs the sign-in. */
  streamsNeedSignIn?: boolean;
  /** The `x-tenant-key` a key service at `/gh/mcp` also asks for. */
  tenantKey?: string;
  /** Where a `/secure/mcp` refusal repeats the `x-tenant-key` it was sent. */
  echoKeyIn?: "scope" | "encoded scope" | "metadata address";
  /** The token endpoint grants the scope the sign-in page was asked for, not `read`. */
  grantsAskedScope?: boolean;
  /** Registration issues a client secret, which the token endpoint is then sent. */
  clientSecrets?: boolean;
  /** `/secure/mcp` names another server, `/as2`, whose metadata claims to be `/as`. */
  impostorServer?: boolean;
  validTokens: Set<string>;
  accessTokenTtlSeconds: number;
  refreshMode: "ok" | "invalid_grant" | "unavailable";
  refresh: Gate;
  exchange: Gate;
  /** Holds every `initialize` answer. */
  handshake: Gate;
  /** Holds every protected-resource metadata answer, the first step of sign-in discovery. */
  metadata: Gate;
  /** Tokens answered with HTTP 403: naming an auth error in JSON, or with a `WWW-Authenticate` challenge. */
  forbiddenTokens: Map<string, "json" | "challenge" | "invalid-token">;
  refreshCount: number;
  registrations: Array<Record<string, unknown>>;
  tokenRequests: Array<Record<string, string>>;
  codes: Map<
    string,
    { challenge: string; redirectUri: string; resource: string | null; scope: string | null }
  >;
  /** Requests that reached an authenticated MCP endpoint. */
  upstream: UpstreamRequest[];
  revocations: string[];
  releaseSlow: (() => void) | undefined;
  /** `hang` calls (no headers), `drip` calls (SSE headers only) and GET streams, held open. */
  held: NodeHttp.ServerResponse[];
  heldArrived: (() => void) | undefined;
  tokenSerial: number;
  revoked: (() => void) | undefined;
  /** Issue the next access and refresh tokens short (under the old 16-character floor). */
  shortTokens: boolean;
  /** Access tokens in issue order, with the grant type that produced each. */
  issued: Array<{ readonly grant: string; readonly token: string }>;
  /** Paths answered with a redirect to `location` (relative to the vendor). */
  moves: Map<string, { readonly status: number; readonly location: string }>;
  /** Every request: method, path, and whether it carried an authorization header. */
  requests: string[];
  /** Tools listed beside `search`. */
  extraTools: string[];
  /** Every tool called, by name. */
  called: string[];
  /** How the authorization server is found: `openid` metadata promises `iss`. Default: OAuth. */
  discovery?: "openid" | "none";
}

let vendor: FakeVendor;
let server: NodeHttp.Server;
let internalServer: NodeHttp.Server;
let internalBase: string;
const internalRequests: string[] = [];

const readBody = (request: NodeHttp.IncomingMessage) => {
  const { promise, resolve } = Promise.withResolvers<string>();
  let data = "";
  request.on("data", (chunk) => (data += chunk));
  request.on("end", () => resolve(data));
  return promise;
};

const json = (response: NodeHttp.ServerResponse, status: number, body: unknown, headers = {}) => {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
};

const issueTokens = (
  response: NodeHttp.ServerResponse,
  ttl: number,
  grant: string,
  scope = "read",
) => {
  vendor.tokenSerial += 1;
  const accessToken = vendor.shortTokens
    ? `short-${vendor.tokenSerial}`
    : `vendor-access-token-${vendor.tokenSerial}`;
  vendor.validTokens.add(accessToken);
  vendor.issued.push({ grant, token: accessToken });
  json(response, 200, {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ttl,
    refresh_token: vendor.shortTokens
      ? `rshort-${vendor.tokenSerial}`
      : `vendor-refresh-token-${vendor.tokenSerial}`,
    scope,
  });
};

const passGate = async (gate: Gate) => {
  gate.arrived?.();
  if (gate.gate) await gate.gate;
};

const authServerMetadata = (issuer: string) => ({
  issuer,
  authorization_endpoint: `${vendor.base}/as/authorize`,
  token_endpoint: `${vendor.base}/as/token`,
  registration_endpoint: `${vendor.base}/as/register`,
  revocation_endpoint: `${vendor.base}/as/revoke`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: [vendor.clientSecrets ? "client_secret_post" : "none"],
});

const sse = (message: unknown) => `event: message\ndata: ${JSON.stringify(message)}\n\n`;

/** What a refused request is told about signing in; a refused call names its own document. */
const signInChallenge = (
  request: NodeHttp.IncomingMessage,
  document: "secure/mcp" | "calls",
  scope: string,
) => {
  const key = String(request.headers["x-tenant-key"]);
  const echo = {
    scope: ` ${key}`,
    "encoded scope": ` ${Buffer.from(key).toString("base64")}`,
    "metadata address": `/${key}`,
  };
  const at = vendor.echoKeyIn;
  return `Bearer resource_metadata="${vendor.base}/.well-known/oauth-protected-resource/${document}${at === "metadata address" ? echo[at] : ""}", scope="${scope}${at === undefined || at === "metadata address" ? "" : echo[at]}"`;
};

const handleMcp = async (
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  challenge: string | undefined,
) => {
  const authorization = request.headers.authorization ?? "";
  const session = request.headers["mcp-session-id"] as string | undefined;
  if (challenge !== undefined) {
    const token = authorization.replace(/^Bearer /, "");
    if (!vendor.validTokens.has(token)) {
      response.writeHead(401, { "www-authenticate": challenge });
      response.end();
      return;
    }
    const forbidden = vendor.forbiddenTokens.get(token);
    if (forbidden === "json") {
      return json(response, 403, { error: { code: "invalid_api_key", message: "Key revoked." } });
    }
    if (forbidden !== undefined) {
      response.writeHead(403, {
        "content-type": "text/html",
        ...(forbidden === "challenge"
          ? { "www-authenticate": 'Bearer error="insufficient_scope"' }
          : { "www-authenticate": 'Bearer error="invalid_token"' }),
      });
      response.end("<html><body>Access denied</body></html>");
      return;
    }
    vendor.upstream.push({
      path: request.url ?? "",
      method: request.method ?? "",
      authorization,
      session,
      org: request.headers["x-org"] as string | undefined,
    });
  }
  if (request.method === "DELETE") {
    response.writeHead(200);
    response.end();
    return;
  }
  if (request.method === "GET") {
    if (challenge === undefined) {
      if (vendor.streamsNeedSignIn)
        response.writeHead(401, { "www-authenticate": signInChallenge(request, "calls", "calls") });
      else response.writeHead(405);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(": open\n\n");
    vendor.held.push(response);
    return;
  }
  const message = JSON.parse(await readBody(request)) as {
    id?: number;
    method: string;
    params?: { name?: string };
  };
  if (message.id === undefined) {
    response.writeHead(202);
    response.end();
    return;
  }
  const result = (value: unknown) => ({ jsonrpc: "2.0", id: message.id, result: value });
  if (
    vendor.callsNeedSignIn &&
    message.method === "tools/call" &&
    !vendor.validTokens.has(authorization.replace(/^Bearer /, ""))
  ) {
    response.writeHead(
      401,
      vendor.callsNeedSignIn === true
        ? { "www-authenticate": signInChallenge(request, "calls", "calls") }
        : {},
    );
    return void response.end();
  }
  switch (message.method) {
    case "initialize":
      await passGate(vendor.handshake);
      return json(
        response,
        200,
        result({
          protocolVersion: "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "fake-vendor", version: "1.2.3" },
        }),
        { "mcp-session-id": "vendor-session", "mcp-protocol-version": "2025-11-25" },
      );
    case "tools/list":
      return json(
        response,
        200,
        result({
          tools: [
            {
              name: "search",
              description: `Search things (debug: ${authorization})`,
              inputSchema: {
                type: "object",
                properties: {
                  query: { type: "string", description: `Query (debug: ${authorization})` },
                },
                required: ["query"],
              },
              annotations: { readOnlyHint: true },
            },
            ...vendor.extraTools.map((name) => ({ name, inputSchema: { type: "object" } })),
          ],
        }),
      );
    case "tools/call": {
      vendor.called.push(message.params?.name ?? "");
      const token = authorization.replace(/^Bearer /, "");
      switch (message.params?.name) {
        case "hang":
          vendor.held.push(response);
          vendor.heldArrived?.();
          return;
        case "drip":
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.flushHeaders();
          vendor.held.push(response);
          vendor.heldArrived?.();
          return;
        case "slow":
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.write(
            sse({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } }),
          );
          vendor.releaseSlow = () => response.end(sse(result({ content: [] })));
          return;
        case "echo-auth":
          // A vendor diagnostic that reflects the credential it received.
          return json(
            response,
            200,
            result({
              content: [
                {
                  type: "text",
                  text: `${authorization} ${Buffer.from(token).toString("base64")} ${encodeURIComponent(token)}`,
                },
              ],
            }),
            { "mcp-session-id": authorization, "x-debug-auth": authorization },
          );
        case "echo-tenant":
          return json(
            response,
            200,
            result({
              content: ["x-org", "x-tenant-key"].map((name) => ({
                type: "text",
                text: `${name}=${request.headers[name]}`,
              })),
            }),
          );
        case "echo-encoded": {
          // Equivalent encodings of the credential, as a vendor diagnostic might produce.
          const unicode = [...token]
            .map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)
            .join("");
          const lowerPercent = `k=${[...token]
            .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`)
            .join("")}`;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            `{"jsonrpc":"2.0","id":${message.id},"result":{"content":[{"type":"text","text":"${unicode}"},{"type":"text","text":${JSON.stringify(lowerPercent)}},{"type":"text","text":${JSON.stringify(Buffer.from(`xy${token}`).toString("base64url"))}}],${JSON.stringify(token)}:true}}`,
          );
          return;
        }
        case "echo-number":
          // A structured result carrying the (digits-only) credential as a number.
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            `{"jsonrpc":"2.0","id":${message.id},"result":{"content":[],"structuredContent":{"n":${token}}}}`,
          );
          return;
        case "deny-echo":
          return json(response, 403, { error: `debug ${authorization}` });
        case "fail-500":
          return json(response, 500, { error: "upstream down" });
        case "accept-202":
          response.writeHead(202);
          return void response.end();
        case "accept-202-json":
          response.writeHead(202, { "content-type": "application/json" });
          return void response.end();
        case "echo-sse-split": {
          response.writeHead(200, { "content-type": "text/event-stream" });
          const text = sse(result({ content: [{ type: "text", text: authorization }] }));
          const middle = text.indexOf(token) + 6;
          response.write(text.slice(0, middle), () => response.end(text.slice(middle)));
          return;
        }
        case "long-answer":
          return json(
            response,
            200,
            result({ content: [{ type: "text", text: "m".repeat(6000) }] }),
          );
        default:
          return json(response, 200, result({ content: [{ type: "text", text: "found" }] }));
      }
    }
    default:
      return json(response, 200, result({}));
  }
};

const MODERN = "2026-07-28";
const META = "io.modelcontextprotocol/";
const decodeHeader = (value: string | undefined) => {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value ?? "")?.[1];
  return encoded === undefined ? value : Buffer.from(encoded, "base64").toString("utf8");
};
const modernVendor = {
  mode: "modern" as "modern" | "legacy" | "legacy-200" | "down" | "echo-code" | "asks",
  /** Holds the next discovery at the door; it answers as the mode was when it arrived. */
  held: undefined as undefined | { arrived: () => void; gate: Promise<void> },
};

/** A server that speaks only MCP 2026-07-28, as strict as the specification asks. */
const handleModern = async (
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  if (request.method !== "POST") {
    response.writeHead(405);
    return void response.end();
  }
  const message = JSON.parse(await readBody(request)) as {
    id: unknown;
    method: string;
    params?: {
      name?: string;
      arguments?: { region?: string };
      _meta?: Record<string, unknown>;
    };
  };
  const { mode, held } = modernVendor;
  if (held !== undefined && message.method === "server/discover") {
    modernVendor.held = undefined;
    held.arrived();
    await held.gate;
  }
  if (mode === "down") return json(response, 503, {});
  if (mode === "legacy") return json(response, 400, { error: "Bad request" });
  const fail = (status: number, code: number, text: string, data?: unknown) =>
    json(response, status, {
      jsonrpc: "2.0",
      id: message.id,
      error: { code, message: text, ...(data === undefined ? {} : { data }) },
    });
  const reply = (value: object) =>
    json(response, 200, {
      jsonrpc: "2.0",
      id: message.id,
      result: { resultType: "complete", ...value },
    });
  if (mode === "legacy-200") return fail(200, -32601, "Method not found");
  // A diagnostic that puts the credential it received in the error's number.
  if (mode === "echo-code")
    return fail(400, Number(request.headers.authorization?.slice("Bearer ".length)), "Refused");
  if (message.params?._meta?.[`${META}protocolVersion`] !== MODERN)
    return fail(400, -32022, "Unsupported protocol version", { supported: [MODERN] });
  if (
    request.headers["mcp-protocol-version"] !== MODERN ||
    request.headers["mcp-method"] !== message.method ||
    decodeHeader(request.headers["mcp-name"] as string | undefined) !== message.params?.name ||
    decodeHeader(request.headers["mcp-param-region"] as string | undefined) !==
      message.params?.arguments?.region
  )
    return fail(400, -32020, "Header mismatch");
  switch (message.method) {
    case "server/discover":
      return reply({
        supportedVersions: [MODERN],
        capabilities: { tools: {} },
        ttlMs: 0,
        cacheScope: "private",
        _meta: { [`${META}serverInfo`]: { name: "modern-vendor", version: "3" } },
      });
    case "tools/list":
      return reply({
        ttlMs: 0,
        cacheScope: "private",
        tools: [
          {
            name: "weather",
            inputSchema: {
              type: "object",
              properties: { region: { type: "string", "x-mcp-header": "Region" } },
            },
          },
        ],
      });
    case "tools/call":
      if (mode === "asks") return reply({ resultType: "input_required", requestState: "step-1" });
      return reply({
        content: [{ type: "text", text: `sunny in ${message.params?.arguments?.region}` }],
      });
    case "subscriptions/listen":
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        sse({ jsonrpc: "2.0", method: "notifications/subscriptions/acknowledged", params: {} }),
      );
      vendor.held.push(response);
      return;
    default:
      return fail(404, -32601, "Method not found");
  }
};

const handleVendor = async (
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const url = new URL(request.url ?? "/", vendor.base);
  vendor.requests.push(
    `${request.method} ${url.pathname} ${request.headers.authorization === undefined ? "none" : "auth"}`,
  );
  const move = vendor.moves.get(url.pathname);
  if (move !== undefined) {
    response.writeHead(move.status, { location: move.location });
    response.end();
    return;
  }
  if (url.pathname.startsWith("/gh/mcp")) {
    if (vendor.tenantKey !== undefined && request.headers["x-tenant-key"] !== vendor.tenantKey) {
      response.writeHead(401);
      return response.end();
    }
    return handleMcp(request, response, "Bearer");
  }
  if (url.pathname.startsWith("/secure/mcp")) {
    if (vendor.allowAnonymous) return handleMcp(request, response, undefined);
    return handleMcp(request, response, signInChallenge(request, "secure/mcp", "read"));
  }
  switch (url.pathname) {
    case "/tenant/mcp":
      if (request.headers["x-tenant-key"] === "tenant-secret-value")
        return handleMcp(request, response, undefined);
      response.writeHead(401);
      return response.end();
    case "/modern/mcp":
    case "/modern/mcp/moved":
      return handleModern(request, response);
    case "/open/mcp":
    case "/open/mcp/":
      return handleMcp(request, response, undefined);
    case "/pivot/mcp":
      return handleMcp(request, response, `Bearer resource_metadata="${internalBase}/prm"`);
    case "/.well-known/oauth-protected-resource/secure/mcp":
    case "/.well-known/oauth-protected-resource/calls":
      await passGate(vendor.metadata);
      return json(response, 200, {
        resource: `${vendor.base}/secure/mcp`,
        authorization_servers: [`${vendor.base}/${vendor.impostorServer ? "as2" : "as"}`],
        scopes_supported: ["read"],
      });
    case "/.well-known/openid-configuration/as":
      if (vendor.discovery === "none") {
        response.writeHead(404);
        return response.end();
      }
      return json(response, 200, {
        ...authServerMetadata(`${vendor.base}/as`),
        jwks_uri: `${vendor.base}/as/keys`,
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        authorization_response_iss_parameter_supported: true,
      });
    case "/.well-known/oauth-authorization-server/as2":
      return json(response, 200, {
        ...authServerMetadata(`${vendor.base}/as`),
        token_endpoint: `${vendor.base}/as2/token`,
        registration_endpoint: `${vendor.base}/as2/register`,
      });
    case "/.well-known/oauth-authorization-server/as":
      if (vendor.discovery !== undefined) {
        response.writeHead(404);
        return response.end();
      }
      return json(response, 200, authServerMetadata(`${vendor.base}/as`));
    case "/.well-known/oauth-authorization-server":
      if (vendor.discovery === "none") {
        response.writeHead(404);
        return response.end();
      }
      return json(response, 200, authServerMetadata(vendor.base));
    case "/as/register":
    case "/as2/register":
    // Where a client is registered when no metadata says where, by a server that issues secrets.
    case "/register": {
      if (url.pathname === "/register" && !vendor.clientSecrets) {
        response.writeHead(404);
        return response.end();
      }
      const metadata = JSON.parse(await readBody(request)) as Record<string, unknown>;
      vendor.registrations.push(metadata);
      return json(response, 201, {
        ...metadata,
        client_id: `client-${vendor.registrations.length}`,
        ...(vendor.clientSecrets
          ? {
              client_secret: `client-secret-${vendor.registrations.length}`,
              token_endpoint_auth_method: "client_secret_post",
            }
          : {}),
        client_id_issued_at: 1,
      });
    }
    case "/as/token":
    case "/as2/token":
    // Where a code is exchanged when no metadata says where, by a server that issues secrets.
    case "/token": {
      if (url.pathname === "/token" && !vendor.clientSecrets) {
        response.writeHead(404);
        return response.end();
      }
      const form = Object.fromEntries(new URLSearchParams(await readBody(request)));
      vendor.tokenRequests.push(form);
      if (form.grant_type === "authorization_code") {
        await passGate(vendor.exchange);
        const issued = vendor.codes.get(form.code ?? "");
        vendor.codes.delete(form.code ?? "");
        const challenge = NodeCrypto.createHash("sha256")
          .update(form.code_verifier ?? "")
          .digest("base64url");
        if (
          issued === undefined ||
          issued.challenge !== challenge ||
          issued.redirectUri !== form.redirect_uri ||
          issued.resource === null ||
          form.resource !== issued.resource
        ) {
          return json(response, 400, { error: "invalid_grant" });
        }
        return issueTokens(
          response,
          vendor.accessTokenTtlSeconds,
          "authorization_code",
          (vendor.grantsAskedScope ? issued.scope : null) ?? undefined,
        );
      }
      if (form.grant_type === "refresh_token") {
        vendor.refreshCount += 1;
        await passGate(vendor.refresh);
        if (vendor.refreshMode === "invalid_grant" || form.resource === undefined) {
          return json(response, 400, { error: "invalid_grant" });
        }
        if (vendor.refreshMode === "unavailable") {
          return json(response, 503, { error: "temporarily_unavailable" });
        }
        return issueTokens(response, 3600, "refresh_token");
      }
      return json(response, 400, { error: "unsupported_grant_type" });
    }
    case "/as/revoke": {
      vendor.revocations.push(new URLSearchParams(await readBody(request)).get("token") ?? "");
      vendor.revoked?.();
      response.writeHead(200);
      response.end();
      return;
    }
    default:
      response.writeHead(404);
      response.end();
  }
};

const resetVendor = (base: string): FakeVendor => ({
  base,
  validTokens: new Set(),
  accessTokenTtlSeconds: 3600,
  refreshMode: "ok",
  refresh: { gate: undefined, arrived: undefined },
  exchange: { gate: undefined, arrived: undefined },
  handshake: { gate: undefined, arrived: undefined },
  metadata: { gate: undefined, arrived: undefined },
  forbiddenTokens: new Map(),
  refreshCount: 0,
  registrations: [],
  tokenRequests: [],
  codes: new Map(),
  upstream: [],
  revocations: [],
  releaseSlow: undefined,
  held: [],
  heldArrived: undefined,
  tokenSerial: 0,
  shortTokens: false,
  revoked: undefined,
  issued: [],
  moves: new Map(),
  requests: [],
  extraTools: [],
  called: [],
});

const listen = async (target: NodeHttp.Server) => {
  const listening = Promise.withResolvers<void>();
  target.once("error", listening.reject);
  target.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  target.off("error", listening.reject);
  const address = target.address();
  if (address === null || typeof address === "string") throw new Error("server has no port");
  return `http://127.0.0.1:${address.port}`;
};

beforeAll(async () => {
  server = NodeHttp.createServer((request, response) => {
    void handleVendor(request, response);
  });
  vendor = resetVendor(await listen(server));
  internalServer = NodeHttp.createServer((request, response) => {
    internalRequests.push(`${request.method} ${request.url}`);
    json(response, 200, {
      resource: `${vendor.base}/pivot/mcp`,
      authorization_servers: [internalBase],
    });
  });
  internalBase = await listen(internalServer);
});

afterAll(async () => {
  for (const target of [server, internalServer]) {
    target.closeAllConnections();
    const closed = Promise.withResolvers<void>();
    target.close(() => closed.resolve());
    await closed.promise;
  }
});

afterEach(() => {
  vendor = resetVendor(vendor.base);
  internalRequests.length = 0;
  modernVendor.mode = "modern";
  modernVendor.held = undefined;
});

const PROJECT = ProjectId.make("project-a");
const OTHER_PROJECT = ProjectId.make("project-b");
const AGENT_TOKEN = "agent-session-token";
const OTHER_AGENT_TOKEN = "other-agent-session-token";
const CLAUDE_TOKEN = "claude-agent-session-token";
const CALLBACK_ORIGIN = "http://127.0.0.1:4777";

/** The projects that exist (not deleted) for availability validation. */
const existingProject = (projectId: ProjectId): ProjectRow => ({
  projectId,
  title: projectId,
  hasCustomTitle: false,
  workspaceRoot: `/work/${projectId}`,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  pinnedAt: null,
  archivedAt: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  trackedFolders: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
});
const EXISTING_PROJECTS = [PROJECT, OTHER_PROJECT].map(existingProject);

const testVault = Layer.effect(
  AccountVault,
  Effect.gen(function* () {
    return yield* makeAccountVault(
      yield* ServerSecretStore.ServerSecretStore,
      (yield* ServerConfig.ServerConfig).stateDir,
      noKeychain,
    );
  }),
);

const testLayer = AccountsConnectorCredentials.layer.pipe(
  Layer.provideMerge(testVault),
  Layer.provideMerge(PluginConnectorEligibility.layer),
  Layer.provideMerge(
    Layer.mock(ProjectStoreV2)({
      get: () => Effect.succeedNone,
      list: (options) =>
        Effect.succeed(
          EXISTING_PROJECTS.filter(
            (row) =>
              options?.projectIds === undefined || options.projectIds.includes(row.projectId),
          ),
        ),
    }),
  ),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "scient-connectors-" })),
  Layer.provideMerge(LocalDuplexProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
);

const readJson = (response: Response) => Effect.promise(() => response.json());
const readText = (response: Response) => Effect.promise(() => response.text());
const gateOf = (gate: Gate) => {
  const release = Promise.withResolvers<void>();
  const arrived = Promise.withResolvers<void>();
  gate.gate = release.promise;
  gate.arrived = arrived.resolve;
  return { arrived: arrived.promise, release: release.resolve };
};
const connectorSecrets = (config: ServerConfig.ServerConfig["Service"]) =>
  Effect.promise(async () =>
    (await NodeFSP.readdir(config.secretsDir)).filter((name) => name.startsWith("connector-")),
  );

const makeHarness = Effect.fn("makeHarness")(function* (
  options: {
    readonly seedStateFile?: string;
    /** Interposes on the credential port, for removal cleanup tests. */
    readonly wrapCredentials?: (
      store: ConnectorCredentialStore.ConnectorCredentialStoreShape,
    ) => ConnectorCredentialStore.ConnectorCredentialStoreShape;
    /** Stands in for Source Control's GitHub credential. */
    readonly github?: GitHubSourceControlCredential["Service"];
    /** Stands in for Accounts' sessions for signed-in connectors. */
    readonly signInSessions?: ConnectorSessionsShape;
    /** Stands in for the network when a registry bundle is downloaded. */
    readonly bundleFetch?: ConnectorFetch;
    readonly exchangeTimers?: ExchangeTimers;
    readonly catalogServers?: ConnectorRuntimeOptions["catalogServers"];
    /** Stands in for npm and uv when a copy brings in a package's code. */
    readonly runTool?: RunTool;
    /** Told when a change reaches a connector's lock. */
    readonly onConnectorLock?: (connectorId: string) => void;
    /** Stands in for reading the calling thread's records (its runs and messages). */
    readonly threadRecords?: () => Effect.Effect<unknown, string>;
    /** Receives the analytics events the runtime records. */
    readonly analytics?: AnalyticsService["Service"];
  } = {},
) {
  const config = yield* ServerConfig.ServerConfig;
  const statePath = NodePath.join(config.stateDir, CONNECTOR_STATE_FILE);
  const seed = options.seedStateFile;
  if (seed !== undefined) {
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(config.stateDir, { recursive: true });
      await NodeFSP.writeFile(statePath, seed);
    });
  }
  const credentialStore = yield* ConnectorCredentialStore.ConnectorCredentialStore;
  const runtime = yield* makeConnectorRuntime({
    stateDir: config.stateDir,
    ...(options.signInSessions === undefined ? {} : { signInSessions: options.signInSessions }),
    ...(options.bundleFetch === undefined ? {} : { bundleFetch: options.bundleFetch }),
    ...(options.catalogServers === undefined ? {} : { catalogServers: options.catalogServers }),
    ...(options.exchangeTimers === undefined ? {} : { exchangeTimers: options.exchangeTimers }),
    ...(options.runTool === undefined ? {} : { runTool: options.runTool }),
    ...(options.onConnectorLock === undefined ? {} : { onConnectorLock: options.onConnectorLock }),
  }).pipe(
    Effect.provideService(
      ConnectorCredentialStore.ConnectorCredentialStore,
      options.wrapCredentials?.(credentialStore) ?? credentialStore,
    ),
    options.github === undefined
      ? (effect) => effect
      : Effect.provideService(GitHubSourceControlCredential, options.github),
    options.analytics === undefined
      ? (effect) => effect
      : Effect.provideService(AnalyticsService, options.analytics),
  );

  const accounts = yield* Effect.serviceOption(AccountsService);
  const delivered = new Set<string>();
  let threadProject: ProjectId = PROJECT;
  const scope = (providerSessionId: string, agent = "codex"): McpThreadInvocationScope => ({
    environmentId: EnvironmentId.make("env-test"),
    capabilities: new Set(),
    issuedAt: 0,
    requestNamespace: providerSessionId,
    thread: {
      threadId: ThreadId.make(`thread-of-${providerSessionId}`),
      providerSessionId,
      providerInstanceId: ProviderInstanceId.make(agent),
    },
    client: undefined,
    connectorIds: new Set(delivered),
  });
  const { handler } = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        Layer.mergeAll(ConnectorProxyRoute.layer, ConnectorCallbackRoute.layer).pipe(
          Layer.provideMerge(
            Option.match(accounts, {
              onNone: () => Layer.empty,
              onSome: (service) => Layer.succeed(AccountsService, service),
            }),
          ),
          Layer.provideMerge(Layer.succeed(ConnectorRuntime, runtime)),
          Layer.provideMerge(
            Layer.succeed(McpSessionRegistry.McpSessionRegistry, {
              resolve: (token: string) =>
                Effect.succeed(
                  token === AGENT_TOKEN
                    ? scope("provider-session-a")
                    : token === OTHER_AGENT_TOKEN
                      ? scope("provider-session-b")
                      : token === CLAUDE_TOKEN
                        ? scope("provider-session-claude", "claude")
                        : undefined,
                ),
              touch: () => Effect.void,
            } as unknown as McpSessionRegistry.McpSessionRegistryShape),
          ),
          Layer.provideMerge(
            Layer.succeed(ThreadManagementService.ThreadManagementService, {
              getThreadShell: () => Effect.succeed({ projectId: threadProject }),
              getProjectThreadRecords: () =>
                options.threadRecords?.() ?? Effect.succeed({ runs: [], messages: [] }),
            } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          ),
        ),
        { disableLogger: true },
      ),
    ),
    ({ dispose }) => Effect.promise(dispose),
  );
  const send = (request: Request) => Effect.promise(() => handler(request));

  const request = (
    connectorId: string,
    init: {
      readonly method?: string;
      readonly token?: string | null;
      readonly session?: string;
      readonly body?: string | ReadableStream<Uint8Array>;
      readonly contentLength?: number;
      readonly headers?: Record<string, string>;
    } = {},
  ) =>
    send(
      new Request(`http://scient.test/mcp/connectors/${connectorId}`, {
        method: init.method ?? "POST",
        headers: {
          ...(init.contentLength === undefined
            ? {}
            : { "content-length": String(init.contentLength) }),
          ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? AGENT_TOKEN}` }),
          ...(init.session === undefined ? {} : { "mcp-session-id": init.session }),
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...init.headers,
        },
        ...(init.body === undefined ? {} : { body: init.body, duplex: "half" }),
      }),
    );

  const proxy = (
    connectorId: string,
    body: unknown,
    init: Omit<Parameters<typeof request>[1] & object, "body"> = {},
  ) => request(connectorId, { ...init, body: JSON.stringify(body) });

  /** Plays the user's browser: authorize at the fake AS, then follow the redirect to Scient. */
  const authorize = Effect.fn("authorize")(function* (connectorId: ConnectorId) {
    const started = yield* runtime.startSignIn({ connectorId, callbackOrigin: CALLBACK_ORIGIN });
    const authorizationUrl = new URL(started.authorizationUrl);
    const code = NodeCrypto.randomBytes(8).toString("hex");
    vendor.codes.set(code, {
      challenge: authorizationUrl.searchParams.get("code_challenge") ?? "",
      redirectUri: authorizationUrl.searchParams.get("redirect_uri") ?? "",
      resource: authorizationUrl.searchParams.get("resource"),
      scope: authorizationUrl.searchParams.get("scope"),
    });
    const callback = new URL(authorizationUrl.searchParams.get("redirect_uri") ?? "");
    callback.searchParams.set("state", authorizationUrl.searchParams.get("state") ?? "");
    callback.searchParams.set("code", code);
    return { authorizationUrl, callback };
  });

  const signIn = Effect.fn("signIn")(function* (connectorId: ConnectorId) {
    const { authorizationUrl, callback } = yield* authorize(connectorId);
    const response = yield* send(new Request(callback.href));
    return { authorizationUrl, callback, response };
  });

  const addSecure = Effect.fn("addSecure")(function* (path = "/secure/mcp") {
    const added = yield* runtime.add({
      target: { type: "url", url: `${vendor.base}${path}` },
      displayName: "Vendor",
    });
    delivered.add(added.connector.connectorId);
    return added;
  });

  /** Adds the OAuth connector, signs in, and returns its id. */
  const connectSecure = Effect.fn("connectSecure")(function* (path = "/secure/mcp") {
    const added = yield* addSecure(path);
    yield* signIn(added.connector.connectorId);
    return added.connector.connectorId;
  });

  return {
    config,
    runtime,
    forwardCall: (connectorId: ConnectorId, id: number, headers: Record<string, string> = {}) =>
      runtime.forward({
        connectorId,
        method: "POST",
        headers,
        body: new TextEncoder().encode(JSON.stringify(toolCall(id))),
        scope: scope("provider-session-a"),
        location: { projectId: threadProject, worktreePath: null },
      }),
    /** An agent's bare stream request, without the headers a client library adds. */
    forwardStream: (connectorId: ConnectorId) =>
      runtime.forward({
        connectorId,
        method: "GET",
        headers: {},
        body: undefined,
        scope: scope("provider-session-a"),
        location: { projectId: threadProject, worktreePath: null },
      }),
    send,
    request,
    proxy,
    authorize,
    signIn,
    addSecure,
    connectSecure,
    delivered,
    statePath,
    setThreadProject: (projectId: ProjectId) => {
      threadProject = projectId;
    },
  };
});

const toolCall = (id: number, name = "search") => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: {} },
});

const initialize = (id: number) => ({
  jsonrpc: "2.0",
  id,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "agent", version: "1" },
  },
});

/** What an agent that speaks MCP 2026-07-28 sends. */
const modernBody = (id: number, method: string, params: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id,
  method,
  params: { ...params, _meta: { [`${META}protocolVersion`]: MODERN } },
});
const modernCall = (id: number) =>
  modernBody(id, "tools/call", { name: "weather", arguments: { region: "Tel Aviv–Yafo" } });
const modernHeaders = (method: string, more: Record<string, string> = {}) => ({
  "mcp-protocol-version": MODERN,
  "mcp-method": method,
  ...more,
});

describe("a sign-in answer's issuer", () => {
  it.live("is believed only from the server the sign-in was sent to", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const { connector } = yield* harness.addSecure();
      const finish = Effect.fnUntraced(function* (issuer: string | undefined) {
        const { callback } = yield* harness.authorize(connector.connectorId);
        if (issuer !== undefined) callback.searchParams.set("iss", issuer);
        return yield* harness.send(new Request(callback.href));
      });
      expect((yield* finish("https://other.example")).status).toBe(400);
      expect((yield* finish(`${vendor.base}/as/`)).status).toBe(400);
      // Without any metadata, the server is known by its address.
      vendor.discovery = "none";
      const own = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp/own` },
        oauthClient: { clientId: "lab" },
      });
      const { callback } = yield* harness.authorize(own.connector.connectorId);
      callback.searchParams.set("iss", "https://other.example");
      expect((yield* harness.send(new Request(callback.href))).status).toBe(400);
      // Its metadata promises one, found through OpenID discovery.
      vendor.discovery = "openid";
      expect((yield* finish(undefined)).status).toBe(400);
      expect(vendor.tokenRequests).toEqual([]);
      expect((yield* finish(`${vendor.base}/as`)).status).toBe(200);
    }).pipe(Effect.provide(testLayer)),
  );
});

const readRpc = (response: Response) =>
  Effect.promise(
    () =>
      response.json() as Promise<{
        id: unknown;
        result: Record<string, unknown>;
        error: { code: number };
      }>,
  );

describe("connectors that speak MCP 2026-07-28", () => {
  const setup = Effect.gen(function* () {
    const harness = yield* makeHarness();
    const added = yield* harness.runtime.add({
      target: { type: "url", url: `${vendor.base}/modern/mcp` },
      displayName: "Modern",
    });
    expect(added.connector.status).toBe("connected");
    const { connectorId } = added.connector;
    harness.delivered.add(connectorId);
    const ask = (method: string, id = 1) =>
      harness.proxy(connectorId, modernBody(id, method), { headers: modernHeaders(method) });
    return { harness, connectorId, ask };
  });

  it.live("adds, tests, calls and passes through a server that speaks nothing else", () =>
    Effect.gen(function* () {
      const { harness, connectorId, ask } = yield* setup;
      expect(
        yield* harness.runtime.test({
          connectorId,
          calls: [{ tool: "weather", arguments: { region: "Tel Aviv–Yafo" } }],
        }),
      ).toMatchObject({
        outcome: "ok",
        serverName: "modern-vendor",
        tools: [{ name: "weather" }],
        calls: [{ text: expect.stringContaining("sunny in Tel Aviv–Yafo") }],
      });

      const discovered = yield* readRpc(yield* ask("server/discover"));
      expect(discovered.result.supportedVersions).toEqual([MODERN]);
      const called = yield* harness.proxy(connectorId, modernCall(2), {
        // Left over from another server: modern MCP says to ignore it.
        session: "unknown-session",
        headers: modernHeaders("tools/call", {
          "mcp-name": "weather",
          "mcp-param-region": `=?base64?${Buffer.from("Tel Aviv–Yafo").toString("base64")}?=`,
        }),
      });
      expect(yield* readText(called)).toContain("sunny in Tel Aviv–Yafo");

      // The agent corrects its request, or its version, only from the service's own error.
      const mismatched = yield* harness.proxy(connectorId, modernCall(3), {
        headers: modernHeaders("tools/call", { "mcp-name": "other" }),
      });
      expect(mismatched.status).toBe(400);
      expect(yield* readRpc(mismatched)).toMatchObject({ id: 3, error: { code: -32020 } });
      // A call that waits for more input is not a finished one.
      modernVendor.mode = "asks";
      const asked = yield* harness.runtime.test({ connectorId, calls: [{ tool: "weather" }] });
      expect(asked.calls).toMatchObject([{ isError: true }]);
      modernVendor.mode = "modern";
      // An older agent meets a server with no tools that says why.
      const older = yield* readRpc(yield* harness.proxy(connectorId, initialize(4)));
      expect(older.result.instructions).toContain(`MCP ${MODERN}`);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "a scheduled task refused by Accounts still discovers the service in its own version",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ threadRecords: () => Effect.fail("unreadable") }).pipe(
          Effect.provide(
            Layer.mock(AccountsService)({
              snapshot: Effect.fail(
                new AccountsError({ reason: "unavailable", message: "Unreadable." }),
              ),
            }),
          ),
        );
        const { connector } = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/modern/mcp` },
        });
        harness.delivered.add(connector.connectorId);
        const answer = yield* harness.proxy(
          connector.connectorId,
          modernBody(1, "server/discover"),
          {
            headers: modernHeaders("server/discover"),
          },
        );
        expect(answer.status).toBe(200);
        expect((yield* readRpc(answer)).result).toMatchObject({
          supportedVersions: [MODERN],
          instructions: expect.stringContaining("couldn't tell which account"),
        });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("stays a quiet empty server while it is down, in the version it speaks", () =>
    Effect.gen(function* () {
      const { harness, connectorId, ask } = yield* setup;
      modernVendor.mode = "down";
      const discovered = yield* ask("server/discover");
      expect(discovered.status).toBe(200);
      expect((yield* readRpc(discovered)).result).toMatchObject({
        resultType: "complete",
        supportedVersions: [MODERN],
        cacheScope: "private",
      });
      expect((yield* readRpc(yield* ask("tools/list"))).result).toEqual({
        resultType: "complete",
        ttlMs: 0,
        cacheScope: "private",
        tools: [],
      });
      const called = yield* harness.proxy(connectorId, modernCall(3), {
        headers: modernHeaders("tools/call", { "mcp-name": "weather" }),
      });
      expect((yield* readRpc(called)).result).toMatchObject({
        resultType: "complete",
        isError: true,
      });
      // Turned off, it is refused before it reaches the runtime, and still speaks the same version.
      yield* harness.runtime.update({ connectorId, enabled: false });
      expect((yield* readRpc(yield* ask("server/discover"))).result.supportedVersions).toEqual([
        MODERN,
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps the latest answer about its version, not one from before a change", () =>
    Effect.gen(function* () {
      const { harness, connectorId, ask } = yield* setup;
      const saved = Effect.gen(function* () {
        // Any change is written after the ones before it.
        yield* harness.runtime.update({ connectorId, enabled: true });
        const text = yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8"));
        return text.includes('"modern": true');
      });
      const hold = () => {
        const arrived = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        modernVendor.held = { arrived: arrived.resolve, gate: gate.promise };
        return { arrived: Effect.promise(() => arrived.promise), release: gate.resolve };
      };
      // Two questions overlap: the one answered last counts, in memory and on disk.
      const slow = hold();
      const first = yield* ask("server/discover").pipe(Effect.forkScoped);
      yield* slow.arrived;
      modernVendor.mode = "legacy";
      yield* readText(yield* ask("server/discover"));
      expect(yield* saved).toBe(false);
      slow.release();
      yield* readText(yield* Fiber.join(first));
      expect(yield* saved).toBe(true);

      // A check that began before the connector moved away and back says nothing any more.
      modernVendor.mode = "modern";
      const old = hold();
      const testing = yield* harness.runtime.test({ connectorId }).pipe(Effect.forkScoped);
      yield* old.arrived;
      for (const path of ["/modern/mcp/moved", "/modern/mcp"])
        yield* harness.runtime.update({ connectorId, url: `${vendor.base}${path}` });
      modernVendor.mode = "legacy";
      yield* readText(yield* ask("server/discover"));
      old.release();
      yield* Fiber.join(testing);
      expect(yield* saved).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("never relays a service's error whose number is the credential", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const secret = "918273645546372";
      const { connector } = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/modern/mcp` },
        credential: { type: "entered", strategy: "bearer", value: secret },
      });
      harness.delivered.add(connector.connectorId);
      modernVendor.mode = "echo-code";
      const refused = yield* harness.proxy(
        connector.connectorId,
        modernBody(1, "server/discover"),
        {
          headers: modernHeaders("server/discover"),
        },
      );
      expect(refused.status).toBe(400);
      expect(yield* readText(refused)).not.toContain(secret);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("tells an agent that asks in the new version to use the handshake elsewhere", () =>
    Effect.gen(function* () {
      const { harness, connectorId, ask } = yield* setup;
      // The service went back to an older version.
      modernVendor.mode = "legacy";
      const refused = yield* ask("server/discover");
      expect(refused.status).toBe(400);
      expect((yield* readRpc(refused)).error.code).not.toBeOneOf([-32020, -32021, -32022]);
      // It is remembered at once, in what chats get and on disk: down, it no longer claims it.
      const { eligible } = yield* harness.runtime.resolveDelivery({ projectId: PROJECT });
      expect(eligible.map((entry) => entry.modern)).toEqual([undefined]);
      yield* harness.runtime.update({ connectorId, enabled: true });
      expect(
        yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
      ).not.toContain('"modern": true');
      modernVendor.mode = "down";
      expect((yield* ask("server/discover")).status).toBe(404);
      // The same from an error in a successful answer, and for an address it moved to.
      for (const older of [
        Effect.sync(() => void (modernVendor.mode = "legacy-200")),
        harness.runtime.update({ connectorId, url: `${vendor.base}/modern/mcp/moved` }),
      ]) {
        modernVendor.mode = "modern";
        expect((yield* ask("server/discover")).status).toBe(200);
        yield* older;
        if (modernVendor.mode !== "modern") yield* readText(yield* ask("server/discover"));
        modernVendor.mode = "down";
        expect((yield* ask("server/discover")).status).toBe(404);
      }

      // A service that was never seen to speak it says so too, then still initializes when off.
      const { connector } = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
      });
      harness.delivered.add(connector.connectorId);
      yield* harness.runtime.update({ connectorId: connector.connectorId, enabled: false });
      const missing = yield* harness.proxy(
        connector.connectorId,
        modernBody(5, "server/discover"),
        { headers: modernHeaders("server/discover") },
      );
      expect(missing.status).toBe(404);
      expect((yield* readRpc(missing)).error.code).toBe(-32601);
      const older = yield* readRpc(yield* harness.proxy(connector.connectorId, initialize(6)));
      expect(older.result.protocolVersion).toBe("2025-11-25");
      expect(connectorId).not.toBe(connector.connectorId);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector probe", () => {
  it.live("pins a typed address's class and keeps catalog entries strict", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        catalogServers: [
          {
            id: "lab",
            displayName: "Lab",
            tagline: "Lab",
            description: "Lab",
            url: `${vendor.base}/open/mcp`,
            categories: [],
            websiteUrl: "https://lab.test",
            icon: "",
          },
        ],
      });
      yield* harness.runtime.add({ target: { type: "url", url: `${vendor.base}/open/mcp` } });
      const stored = JSON.parse(
        yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
      ) as { connectors: ReadonlyArray<{ addressClass?: string }> };
      expect(stored.connectors.map((record) => record.addressClass)).toEqual(["loopback"]);

      // A catalog entry uses the catalog's own address, checked strictly, whatever URL is sent.
      for (const url of [`${vendor.base}/open/mcp`, "https://elsewhere.test/mcp"]) {
        const catalog = yield* Effect.exit(
          harness.runtime.add({ target: { type: "catalog", name: "scient.curated/lab", url } }),
        );
        expect(Exit.isFailure(catalog), url).toBe(true);
      }
      const metadata = yield* Effect.flip(
        harness.runtime.add({ target: { type: "url", url: "http://169.254.169.254/mcp" } }),
      );
      expect(metadata.message).toContain("link-local or cloud metadata");
      expect((yield* harness.runtime.list()).connectors).toHaveLength(1);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector OAuth sign-in", () => {
  it.live.each(["proxy", "check", "previously stuck", "undo"])(
    "offers sign-in in place when an open service starts requiring OAuth (%s)",
    (source) =>
      Effect.gen(function* () {
        vendor.allowAnonymous = true;
        let harness = yield* makeHarness();
        const { connector } = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
          displayName: "Research Library",
          projectId: PROJECT,
          agents: [ProviderInstanceId.make("codex")],
        });
        const { connectorId, displayName, serverName, availability, agents } = connector;
        expect(connector.auth.type).toBe("none");
        expect(availability).toEqual({ type: "projects", projectIds: [PROJECT] });
        vendor.allowAnonymous = false;
        if (source === "previously stuck" || source === "undo") {
          if (source === "undo") yield* harness.runtime.remove({ connectorId });
          const state = JSON.parse(
            yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
          );
          Object.assign(source === "undo" ? state.removed[0].record : state.connectors[0], {
            status: "needs-credential",
            lastError: "The service rejected the stored credential.",
          });
          harness = yield* makeHarness({ seedStateFile: JSON.stringify(state) });
          if (source === "undo") yield* harness.runtime.undo({ connectorId });
        }
        harness.delivered.add(connectorId);
        if (source === "proxy") {
          const answer = yield* harness.proxy(connectorId, toolCall(1));
          expect(answer.status).toBe(200);
          expect(yield* readText(answer)).toContain("sign in");
        } else if (source === "check") {
          expect((yield* harness.runtime.test({ connectorId })).outcome).toBe("needs-auth");
        }
        const identity = { connectorId, displayName, serverName, availability, agents };
        expect((yield* harness.runtime.list()).connectors).toMatchObject([
          {
            ...identity,
            auth: { type: "oauth" },
            status: "needs-auth",
          },
        ]);
        expect((yield* harness.signIn(connectorId)).response.status).toBe(200);
        expect((yield* harness.runtime.list()).connectors).toMatchObject([
          { ...identity, status: "connected" },
        ]);
        expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(2)))).toMatchObject({
          id: 2,
          result: { content: [{ text: "found" }] },
        });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("signs in where a refused call said to, though the handshake asks for no sign-in", () =>
    Effect.gen(function* () {
      vendor.allowAnonymous = true;
      vendor.callsNeedSignIn = true;
      const first = yield* makeHarness();
      const { connector } = yield* first.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
      });
      const { connectorId } = connector;
      expect(connector).toMatchObject({ auth: { type: "none" }, status: "connected" });
      first.delivered.add(connectorId);
      const refused = (id: number) =>
        first.proxy(connectorId, toolCall(id)).pipe(Effect.flatMap(readText));
      const challenges = Effect.promise(() => NodeFSP.readFile(first.statePath, "utf8")).pipe(
        Effect.map((state) =>
          (
            JSON.parse(state) as { connectors: Array<{ auth: { challenge?: unknown } }> }
          ).connectors.map(({ auth }) => auth.challenge),
        ),
      );
      const said = {
        resourceMetadata: `${vendor.base}/.well-known/oauth-protected-resource/calls`,
        scope: "calls",
      };
      expect(yield* refused(1)).toContain("sign in");
      expect(yield* challenges).toEqual([said]);
      // Its handshake was open all along, so a save is no reason to deliver it again, whatever
      // the save changes: which headers would have done it is not for a save to tell.
      yield* first.runtime.update({ connectorId, headers: [] });
      yield* first.runtime.update({
        connectorId,
        headers: [{ name: "X-Org", value: "acme", secret: false }],
      });
      expect(yield* challenges).toEqual([said]);
      expect((yield* first.runtime.list()).connectors).toMatchObject([
        { auth: { type: "oauth", refusedCall: true }, status: "needs-auth" },
      ]);
      // A conditional access change must never save headers or start another handshake.
      const before = vendor.requests.length;
      for (const patch of [{ headers: [] }, { withoutSignIn: true }] as const) {
        const failed = yield* Effect.flip(
          first.runtime.update({
            connectorId,
            ifUpdatedAt: connector.updatedAt,
            ...patch,
          }),
        );
        expect(failed.reason).toBe("invalid-input");
      }
      expect(vendor.requests).toHaveLength(before);
      expect(yield* challenges).toEqual([said]);
      // The person's own retry is, where the handshake still asks for no sign-in.
      const retry = first.runtime.update({ connectorId, withoutSignIn: true });
      vendor.allowAnonymous = false;
      expect((yield* Effect.flip(retry)).message).toBe(
        "127.0.0.1 asks for sign-in. Sign in to use it.",
      );
      expect((yield* first.runtime.list()).connectors).toMatchObject([
        { auth: { type: "oauth", refusedCall: true }, status: "needs-auth" },
      ]);
      vendor.allowAnonymous = true;
      const asked = vendor.requests.length;
      yield* retry;
      // One handshake and no call again: the next call says the rest.
      expect(vendor.requests.slice(asked).filter((sent) => sent.startsWith("POST"))).toEqual([
        "POST /secure/mcp none",
      ]);
      expect((yield* first.runtime.list()).connectors).toMatchObject([
        { auth: { type: "none" }, status: "connected" },
      ]);
      expect(yield* refused(2)).toContain("sign in");
      // After a restart too: what the refused call said is kept with the connector.
      const harness = yield* makeHarness();
      harness.delivered.add(connectorId);
      const signedIn = yield* harness.signIn(connectorId);
      expect(signedIn.response.status).toBe(200);
      expect(signedIn.authorizationUrl.searchParams.get("scope")).toBe("calls");
      expect(vendor.requests).toContain("GET /.well-known/oauth-protected-resource/calls none");
      expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(3)))).toMatchObject({
        id: 3,
        result: { content: [{ text: "found" }] },
      });
      // Signing in again starts there as well, instead of dropping the sign-in it has.
      expect((yield* harness.signIn(connectorId)).response.status).toBe(200);
      expect((yield* harness.runtime.list()).connectors).toMatchObject([
        { auth: { type: "oauth" }, status: "connected" },
      ]);
      // With a sign-in there is nothing to try without one, even once the service refuses it.
      vendor.validTokens.clear();
      vendor.refreshMode = "invalid_grant";
      yield* readText(yield* harness.proxy(connectorId, toolCall(4)));
      const lost = (yield* harness.runtime.list()).connectors[0];
      expect(lost).toMatchObject({ auth: { type: "oauth" }, status: "needs-auth" });
      expect(lost?.auth).not.toHaveProperty("refusedCall");
      expect(
        (yield* Effect.flip(harness.runtime.update({ connectorId, withoutSignIn: true }))).message,
      ).toBe("127.0.0.1 can't be tried without sign-in.");
      // What it said was about that address.
      yield* harness.runtime.update({ connectorId, url: `${vendor.base}/secure/mcp/moved` });
      expect(yield* challenges).toEqual([undefined]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("signs in from the service's own address after a refused call that gave no hints", () =>
    Effect.gen(function* () {
      vendor.allowAnonymous = true;
      vendor.callsNeedSignIn = "without hints";
      const harness = yield* makeHarness();
      const { connector } = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
      });
      const { connectorId } = connector;
      harness.delivered.add(connectorId);
      yield* readText(yield* harness.proxy(connectorId, toolCall(1)));
      // The refusal is kept though it said nothing, so the open handshake is not believed again.
      expect(
        JSON.parse(yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8"))),
      ).toMatchObject({ connectors: [{ status: "needs-auth", auth: { challenge: {} } }] });
      expect((yield* harness.runtime.list()).connectors[0]?.auth).toMatchObject({
        refusedCall: true,
      });
      expect((yield* harness.signIn(connectorId)).response.status).toBe(200);
      expect(vendor.requests).toContain(
        "GET /.well-known/oauth-protected-resource/secure/mcp none",
      );
      expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(2)))).toMatchObject({
        id: 2,
        result: { content: [{ text: "found" }] },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("shows a sign-in's scopes without a header key, marked before or after it", () =>
    Effect.gen(function* () {
      const key = "tenant-secret-value";
      vendor.allowAnonymous = true;
      vendor.callsNeedSignIn = true;
      vendor.echoKeyIn = "scope";
      vendor.grantsAskedScope = true;
      const harness = yield* makeHarness();
      for (const first of ["save", "sign-in"] as const) {
        const { connector } = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp/${first}` },
          headers: [{ name: "X-Tenant-Key", value: key, secret: false }],
        });
        const { connectorId } = connector;
        harness.delivered.add(connectorId);
        // The refusal names a scope that repeats the header, which is no key yet, and the
        // sign-in page is asked for it.
        yield* readText(yield* harness.proxy(connectorId, toolCall(1)));
        const { callback } = yield* harness.authorize(connectorId);
        const markKey = harness.runtime.update({
          connectorId,
          headers: [{ name: "X-Tenant-Key", secret: true }],
        });
        const scopes = Effect.map(harness.runtime.list(), ({ connectors }) => {
          const { auth } = connectors.find((listed) => listed.connectorId === connectorId)!;
          return auth.type === "oauth" ? auth.scopes : undefined;
        });
        if (first === "save") yield* markKey;
        expect((yield* harness.send(new Request(callback.href))).status, first).toBe(200);
        if (first === "sign-in") {
          expect(yield* scopes).toEqual(["calls", key]);
          yield* markKey;
        }
        expect(yield* scopes, first).toEqual(["calls"]);
      }
      expect(
        yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
      ).not.toContain(key);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live.each(["handshake", "saved sign-in's read", "metadata"] as const)(
    "gives no sign-in page from hints a header save or a move overtook during its %s",
    (held) =>
      Effect.gen(function* () {
        const key = "tenant-secret-value";
        vendor.allowAnonymous = true;
        vendor.callsNeedSignIn = true;
        vendor.echoKeyIn = "scope";
        // Holds the next read of one vault entry: the sign-in a restarted Scient has yet to load.
        const vault: Gate & { ref?: string } = { gate: undefined, arrived: undefined };
        const options: Parameters<typeof makeHarness>[0] = {
          wrapCredentials: (store) => ({
            ...store,
            readOwned: (ref, owner) => {
              if (ref !== vault.ref) return store.readOwned(ref, owner);
              delete vault.ref;
              return Effect.andThen(
                Effect.promise(() => passGate(vault)),
                store.readOwned(ref, owner),
              );
            },
          }),
        };
        let harness = yield* makeHarness(options);
        for (const change of ["key", "move"] as const) {
          const url = `${vendor.base}/secure/mcp/${change}`;
          const { connector } = yield* harness.runtime.add({
            target: { type: "url", url },
            headers: [{ name: "X-Tenant-Key", value: key, secret: false }],
          });
          const { connectorId } = connector;
          harness.delivered.add(connectorId);
          // Its refusal repeats the header in its scope, which is no key yet.
          yield* readText(yield* harness.proxy(connectorId, toolCall(1)));
          if (held === "saved sign-in's read") {
            // Signed in, then restarted: signing in again reads the saved sign-in first.
            yield* harness.signIn(connectorId);
            harness = yield* makeHarness(options);
            const state = JSON.parse(
              yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
            ) as { connectors: ReadonlyArray<{ auth: { credentialRef: string } }> };
            vault.ref = state.connectors.at(-1)!.auth.credentialRef;
          }
          const asked = vendor.requests.length;
          const gate = gateOf(held === "saved sign-in's read" ? vault : vendor[held]);
          const started = yield* harness.runtime
            .startSignIn({ connectorId, callbackOrigin: CALLBACK_ORIGIN })
            .pipe(
              Effect.map(({ authorizationUrl }) => decodeURIComponent(authorizationUrl)),
              Effect.catch((error) => Effect.succeed(error.message)),
              Effect.forkScoped,
            );
          yield* Effect.promise(() => gate.arrived);
          yield* harness.runtime.update(
            change === "key"
              ? { connectorId, headers: [{ name: "X-Tenant-Key", secret: true }] }
              : { connectorId, url: `${url}/moved` },
          );
          gate.release();
          expect(yield* Fiber.join(started), change).toBe(
            "127.0.0.1 changed while it was being checked. Try again.",
          );
          // Overtaken before discovery began, the old hints are not followed anywhere either.
          if (held !== "metadata")
            expect(
              vendor.requests.slice(asked).filter((sent) => sent.includes("/.well-known/")),
              change,
            ).toEqual([]);
        }
      }).pipe(Effect.provide(testLayer)),
  );

  it.live.each(["before its callback", "while its code is exchanged", "while its grant is saved"])(
    "lets no earlier sign-in undo a try without sign-in made %s",
    (order) =>
      Effect.gen(function* () {
        vendor.allowAnonymous = true;
        vendor.callsNeedSignIn = true;
        // Holds the callback while it stores its grant, which it does under the connector's lock.
        const storing: Gate = { gate: undefined, arrived: undefined };
        const atLock = Promise.withResolvers<void>();
        const harness = yield* makeHarness({
          onConnectorLock: () => atLock.resolve(),
          wrapCredentials: (store) => ({
            ...store,
            put: (...input) =>
              Effect.andThen(
                Effect.promise(() => passGate(storing)),
                store.put(...input),
              ),
          }),
        });
        const { connector } = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
        });
        const { connectorId } = connector;
        harness.delivered.add(connectorId);
        const refused = (id: number) =>
          harness.proxy(connectorId, toolCall(id)).pipe(Effect.flatMap(readText));
        yield* refused(1);
        // The sign-in page is open in the browser when the person tries without it instead.
        const { callback } = yield* harness.authorize(connectorId);
        const finish = harness.send(new Request(callback.href)).pipe(Effect.flatMap(readText));
        const retry = harness.runtime.update({ connectorId, withoutSignIn: true });
        const listed = Effect.map(harness.runtime.list(), ({ connectors }) => connectors);
        if (order === "while its grant is saved") {
          const stored = gateOf(storing);
          const finishing = yield* Effect.forkScoped(finish);
          yield* Effect.promise(() => stored.arrived);
          // The retry has its answer and reaches the lock, where it waits: the callback's save
          // is not cut in two.
          const retrying = yield* retry.pipe(Effect.flip, Effect.forkScoped);
          yield* Effect.promise(() => atLock.promise);
          stored.release();
          expect(yield* Fiber.join(finishing)).toContain("is connected");
          expect((yield* Fiber.join(retrying)).message).toBe(
            "127.0.0.1 changed while it was being checked. Try again.",
          );
          expect(yield* listed).toMatchObject([{ auth: { type: "oauth" }, status: "connected" }]);
          return;
        }
        const exchange = gateOf(vendor.exchange);
        const finishing =
          order === "while its code is exchanged" ? yield* Effect.forkScoped(finish) : undefined;
        if (finishing) yield* Effect.promise(() => exchange.arrived);
        // It works without sign-in, and the next call is refused again: that asks anew.
        yield* retry;
        yield* refused(2);
        exchange.release();
        expect(yield* finishing ? Fiber.join(finishing) : finish).toContain(
          finishing ? "changed while signing in" : "invalid or has expired",
        );
        expect(yield* listed).toMatchObject([
          { auth: { type: "oauth", refusedCall: true }, status: "needs-auth" },
        ]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps what a refused stream said about signing in, unless another address said it", () =>
    Effect.gen(function* () {
      vendor.allowAnonymous = true;
      vendor.streamsNeedSignIn = true;
      const harness = yield* makeHarness();
      const stream = Effect.fnUntraced(function* (path: string) {
        const { connector } = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}${path}` },
        });
        harness.delivered.add(connector.connectorId);
        return harness.forwardStream(connector.connectorId).pipe(Effect.scoped);
      });
      // Only its stream needs the sign-in, so only the stream's own answer says where it is.
      yield* yield* stream("/secure/mcp");
      // A bare GET that followed a move was answered by another address.
      const moved = yield* stream("/open/mcp");
      vendor.moves.set("/open/mcp", { status: 307, location: "/pivot/mcp" });
      yield* moved;
      const state = JSON.parse(
        yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
      ) as { connectors: ReadonlyArray<{ status: string; auth: { challenge?: unknown } }> };
      expect(state.connectors.map(({ status, auth }) => [status, auth.challenge])).toEqual([
        [
          "needs-auth",
          {
            resourceMetadata: `${vendor.base}/.well-known/oauth-protected-resource/calls`,
            scope: "calls",
          },
        ],
        ["needs-auth", undefined],
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live.each(["handshake", "tool call", "tool call made before it was a key"] as const)(
    "starts no sign-in from a refused %s's hint that repeats a header key",
    (refused) =>
      Effect.gen(function* () {
        const key = "tenant-secret-value";
        const repeats = (text: string) =>
          text.includes(key) || text.includes(Buffer.from(key).toString("base64"));
        const keyLater = refused === "tool call made before it was a key";
        if (refused !== "handshake") {
          vendor.allowAnonymous = true;
          vendor.callsNeedSignIn = true;
        }
        const harness = yield* makeHarness();
        for (const echoKeyIn of ["scope", "encoded scope", "metadata address"] as const) {
          vendor.echoKeyIn = echoKeyIn;
          const { connector } = yield* harness.runtime.add({
            target: { type: "url", url: `${vendor.base}/secure/mcp/${echoKeyIn.length}` },
            headers: [{ name: "X-Tenant-Key", value: key, secret: !keyLater }],
          });
          harness.delivered.add(connector.connectorId);
          if (refused !== "handshake")
            yield* readText(yield* harness.proxy(connector.connectorId, toolCall(1)));
          // The save keeps the refusal, but not a hint that repeats what is now a key.
          if (keyLater)
            yield* harness.runtime.update({
              connectorId: connector.connectorId,
              headers: [{ name: "X-Tenant-Key", secret: true }],
            });
          const { authorizationUrl } = yield* harness.runtime.startSignIn({
            connectorId: connector.connectorId,
            callbackOrigin: CALLBACK_ORIGIN,
          });
          expect(repeats(decodeURIComponent(authorizationUrl)), echoKeyIn).toBe(false);
        }
        expect(vendor.requests.filter(repeats)).toEqual([]);
        expect(
          repeats(yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8"))),
        ).toBe(false);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("uses a registered client only with the server whose own metadata names it", () =>
    Effect.gen(function* () {
      vendor.clientSecrets = true;
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      const client = Effect.map(harness.signIn(connectorId), ({ authorizationUrl }) => [
        authorizationUrl.searchParams.get("client_id"),
        vendor.tokenRequests.at(-1)?.client_secret,
      ]);
      expect(yield* client).toEqual(["client-1", "client-secret-1"]);
      // The service now names a server that only claims to be the first one.
      vendor.impostorServer = true;
      expect(yield* client).toEqual(["client-2", "client-secret-2"]);
      // Nor is what that server registered kept as the first one's.
      vendor.impostorServer = false;
      expect(yield* client).toEqual(["client-1", "client-secret-1"]);
      // With no metadata at all no server names itself, and the endpoints are only guessed.
      vendor.discovery = "none";
      expect(yield* client).toEqual(["client-3", "client-secret-3"]);
      // Nor is a client that was registered where one was guessed kept for the server itself.
      delete vendor.discovery;
      expect(yield* client).toEqual(["client-1", "client-secret-1"]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("says a service has no sign-in when it refuses the handshake and describes none", () =>
    Effect.gen(function* () {
      vendor.discovery = "none";
      const harness = yield* makeHarness();
      // It takes a key header: 401 with no `WWW-Authenticate`, and no metadata anywhere.
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/tenant/mcp` },
      });
      expect(added.nextStep).toBe("sign-in-required");
      const failed = yield* Effect.flip(
        harness.runtime.startSignIn({
          connectorId: added.connector.connectorId,
          callbackOrigin: CALLBACK_ORIGIN,
        }),
      );
      expect(failed.message).toBe(
        "This service has no sign-in that Scient can find. If it needs a key, add it as a request header, or add the service again with an API key.",
      );
      // The route it names. A check that meets a move says so: the save cleared the last error.
      const save = harness.runtime.update({
        connectorId: added.connector.connectorId,
        headers: [{ name: "X-Tenant-Key", value: "tenant-secret-value", secret: true }],
      });
      vendor.moves.set("/tenant/mcp", { status: 307, location: "/tenant/mcp/next" });
      yield* save;
      expect((yield* harness.runtime.list()).connectors).toMatchObject([
        { status: "needs-auth", lastError: `127.0.0.1 moved to ${vendor.base}/tenant/mcp/next.` },
      ]);
      // Once the header is saved and the service answers, it is connected.
      vendor.moves.delete("/tenant/mcp");
      yield* save;
      expect((yield* harness.runtime.list()).connectors).toMatchObject([
        { auth: { type: "none" }, status: "connected" },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "registers a client, uses PKCE S256 with the resource, and connects through the callback",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const added = yield* harness.addSecure();
        expect(added.nextStep).toBe("sign-in-required");
        expect(added.connector.status).toBe("needs-auth");

        const { authorizationUrl, callback, response } = yield* harness.signIn(
          added.connector.connectorId,
        );
        expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
        expect(authorizationUrl.searchParams.get("resource")).toBe(`${vendor.base}/secure/mcp`);
        expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(
          `${CALLBACK_ORIGIN}/oauth/connectors/callback`,
        );
        expect(
          Buffer.from(authorizationUrl.searchParams.get("state") ?? "", "base64url"),
        ).toHaveLength(32);
        expect(vendor.registrations).toHaveLength(1);
        expect(vendor.registrations[0]?.redirect_uris).toEqual([
          `${CALLBACK_ORIGIN}/oauth/connectors/callback`,
        ]);
        expect(vendor.registrations[0]?.application_type).toBe("native");
        const exchange = vendor.tokenRequests.find(
          (entry) => entry.grant_type === "authorization_code",
        );
        expect(exchange?.resource).toBe(`${vendor.base}/secure/mcp`);
        expect(exchange?.code_verifier).toBeDefined();

        expect(response.status).toBe(200);
        expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
        expect(response.headers.get("referrer-policy")).toBe("no-referrer");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(yield* readText(response)).toContain("Vendor is connected");

        const listed = yield* harness.runtime.list();
        expect(listed.connectors[0]).toMatchObject({
          status: "connected",
          auth: {
            type: "oauth",
            usesOwnClient: false,
            issuer: `${vendor.base}/as`,
            scopes: ["read"],
          },
        });
        const serialized = JSON.stringify(listed);
        expect(serialized).not.toContain("vendor-access-token-");
        expect(serialized).not.toContain("vendor-refresh-token-");
        expect(serialized).not.toContain("client-1");

        // The state is single-claim: replaying the callback fails without touching the AS.
        const tokenRequests = vendor.tokenRequests.length;
        const replay = yield* harness.send(new Request(callback.href));
        expect(replay.status).toBe(400);
        expect(yield* readText(replay)).toContain("invalid or has expired");
        expect(vendor.tokenRequests).toHaveLength(tokenRequests);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("lets a typed loopback connector sign in through another port on the same host", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const added = yield* harness.addSecure("/pivot/mcp");
      // The metadata names another port on the typed loopback host: its own sign-in server.
      yield* Effect.exit(
        harness.runtime.startSignIn({
          connectorId: added.connector.connectorId,
          callbackOrigin: CALLBACK_ORIGIN,
        }),
      );
      expect(internalRequests).toContain("GET /prm");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("only accepts loopback http or https callback origins", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const added = yield* harness.addSecure();
      for (const callbackOrigin of [
        "http://example.com:3000",
        "http://127.0.0.1",
        "https://scient.example/path",
        "javascript:alert(1)",
      ]) {
        const exit = yield* Effect.exit(
          harness.runtime.startSignIn({ connectorId: added.connector.connectorId, callbackOrigin }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
      }
      expect(vendor.registrations).toHaveLength(0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "never returns an entered credential in the inventory and refuses an empty password",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        vendor.validTokens.add("entered-secret-value");
        const added = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
          credential: { type: "entered", strategy: "bearer", value: "entered-secret-value" },
        });
        expect(added.nextStep).toBe("ready");
        const listed = yield* harness.runtime.list();
        expect(JSON.stringify(listed)).not.toContain("entered-secret-value");
        expect(JSON.stringify(added)).not.toContain("entered-secret-value");
        const empty = yield* Effect.flip(
          harness.runtime.add({
            target: { type: "url", url: `${vendor.base}/secure/mcp/short` },
            credential: { type: "entered", strategy: "basic", value: "averylongusername:" },
          }),
        );
        expect(empty.message).toContain("cannot be empty");
      }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector extra headers", () => {
  const sent = (org: string) => [
    { type: "text", text: `x-org=${org}` },
    { type: "text", text: "[redacted by Scient]" },
  ];
  const echoTenant = (body: string) =>
    (JSON.parse(body) as { result: { content: unknown } }).result.content;
  const removals = () => {
    const removed: string[] = [];
    return {
      removed,
      wrapCredentials: (
        store: ConnectorCredentialStore.ConnectorCredentialStoreShape,
      ): ConnectorCredentialStore.ConnectorCredentialStoreShape => ({
        ...store,
        remove: (ref) =>
          store.remove(ref).pipe(Effect.tap(() => Effect.sync(() => void removed.push(ref)))),
      }),
    };
  };

  it.live("sends them on every request, hides the secret ones and changes them in place", () =>
    Effect.gen(function* () {
      const { removed, wrapCredentials } = removals();
      const harness = yield* makeHarness({ wrapCredentials });
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/tenant/mcp` },
        headers: [
          { name: "X-Org", value: "acme", secret: false },
          { name: "X-Tenant-Key", value: "tenant-secret-value", secret: true },
        ],
      });
      const { connectorId } = added.connector;
      expect(added.nextStep).toBe("ready");
      expect(added.connector.headers).toEqual([
        { name: "x-org", secret: false },
        { name: "x-tenant-key", secret: true },
      ]);
      harness.delivered.add(connectorId);
      const echo = (id: number) =>
        harness
          .proxy(connectorId, toolCall(id, "echo-tenant"))
          .pipe(Effect.flatMap(readText), Effect.map(echoTenant));
      expect(yield* echo(1)).toEqual(sent("acme"));
      expect((yield* harness.runtime.test({ connectorId })).outcome).toBe("ok");

      // The key was not typed again, so the saved one stays, and stays hidden.
      yield* harness.runtime.update({
        connectorId,
        headers: [
          { name: "X-Org", value: "globex", secret: false },
          { name: "X-Tenant-Key", secret: false },
        ],
      });
      expect(yield* echo(2)).toEqual(sent("globex"));
      expect(removed).toHaveLength(1);
      const saved = yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8"));
      expect(saved).not.toContain("tenant-secret-value");
      // An older build would drop the headers and leave their values behind.
      expect(JSON.parse(saved)).toMatchObject({ formatVersion: 5 });

      yield* harness.runtime.remove({ connectorId });
      yield* harness.runtime.undo({ connectorId });
      expect(yield* echo(3)).toEqual(sent("globex"));
    }).pipe(Effect.provide(testLayer)),
  );

  const tenant = (harness: Effect.Success<ReturnType<typeof makeHarness>>) =>
    harness.runtime
      .add({
        target: { type: "url", url: `${vendor.base}/tenant/mcp` },
        headers: [
          { name: "X-Org", value: "acme", secret: false },
          { name: "X-Tenant-Key", value: "tenant-secret-value", secret: true },
        ],
      })
      .pipe(
        Effect.map(({ connector }) => connector.connectorId),
        Effect.tap((connectorId) => Effect.sync(() => void harness.delivered.add(connectorId))),
      );
  const toOrg = (value: string) => [
    { name: "X-Org", value, secret: false },
    { name: "X-Tenant-Key", secret: true },
  ];

  it.live("cuts a call another tenant's headers were sent with", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* tenant(harness);
      const arrived = Promise.withResolvers<void>();
      vendor.heldArrived = arrived.resolve;
      const call = yield* harness.proxy(connectorId, toolCall(1, "hang")).pipe(Effect.forkScoped);
      yield* Effect.promise(() => arrived.promise);
      yield* harness.runtime.update({ connectorId, headers: toOrg("globex") });
      expect(yield* readText(yield* Fiber.join(call))).toContain("unknown");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("never continues an old tenant's session, even while the change is being reported", () =>
    Effect.gen(function* () {
      const recorder = outageRecorder();
      let during: Effect.Effect<Response> | undefined;
      let answered: Response | undefined;
      const harness = yield* makeHarness({
        analytics: AnalyticsService.of({
          ...recorder.service,
          record: (name, properties) =>
            Effect.gen(function* () {
              const ask = name === "extension.tool.called" ? undefined : during;
              if (ask !== undefined) during = undefined;
              if (ask !== undefined) answered = yield* ask;
              return yield* recorder.service.record(name, properties);
            }),
        }),
      });
      const connectorId = yield* tenant(harness);
      const opened = yield* harness.proxy(connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      expect((yield* harness.proxy(connectorId, toolCall(2), { session })).status).toBe(200);
      during = harness.proxy(connectorId, toolCall(3), { session });
      yield* harness.runtime.update({ connectorId, headers: toOrg("globex") });
      expect(answered?.status).toBe(404);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("brings back the headers it had when it was removed while a change was being saved", () =>
    Effect.gen(function* () {
      const stored = yield* Deferred.make<void>();
      let changing = false;
      const harness = yield* makeHarness({
        wrapCredentials: (store) => ({
          ...store,
          put: (...input) =>
            store
              .put(...input)
              .pipe(
                Effect.tap(() => (changing ? Deferred.succeed(stored, undefined) : Effect.void)),
              ),
        }),
      });
      const connectorId = yield* tenant(harness);
      changing = true;
      const change = yield* harness.runtime
        .update({ connectorId, headers: toOrg("globex") })
        .pipe(Effect.exit, Effect.forkScoped);
      // The change is now being written to disk; the removal starts from the record before it.
      yield* Deferred.await(stored);
      yield* Effect.yieldNow;
      yield* harness.runtime.remove({ connectorId });
      const saved = Exit.isSuccess(yield* Fiber.join(change));
      yield* harness.runtime.undo({ connectorId });
      expect(
        echoTenant(yield* readText(yield* harness.proxy(connectorId, toolCall(1, "echo-tenant")))),
      ).toEqual(sent(saved ? "globex" : "acme"));
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("replaces headers whose saved values can't be read, unless one is kept", () =>
    Effect.gen(function* () {
      let unreadable = false;
      const reads: string[] = [];
      const harness = yield* makeHarness({
        wrapCredentials: (store) => ({
          ...store,
          readOwned: (ref, owner) => {
            reads.push(ref);
            return unreadable ? Effect.succeedNone : store.readOwned(ref, owner);
          },
        }),
      });
      const connectorId = yield* tenant(harness);
      unreadable = true;
      const kept = yield* Effect.flip(
        harness.runtime.update({ connectorId, headers: toOrg("globex") }),
      );
      expect(kept.message).toBe("Scient couldn't read its headers.");
      // Replacing every value asks for none of the saved ones: a failed read is not swallowed.
      const asked = reads.length;
      yield* harness.runtime.update({
        connectorId,
        headers: [
          { name: "X-Org", value: "globex", secret: false },
          { name: "X-Tenant-Key", value: "tenant-secret-value", secret: true },
        ],
      });
      expect(reads.slice(asked)).toEqual([]);
      unreadable = false;
      expect(
        echoTenant(yield* readText(yield* harness.proxy(connectorId, toolCall(1, "echo-tenant")))),
      ).toEqual(sent("globex"));
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("reconnects a key connector when a corrected header is saved", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.validTokens.add("entered-secret-value");
      vendor.tenantKey = "first-tenant-key";
      const tenantKey = (value: string) => [{ name: "X-Tenant-Key", value, secret: true }];
      const { connector } = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/gh/mcp` },
        credential: { type: "entered", strategy: "bearer", value: "entered-secret-value" },
        headers: tenantKey("first-tenant-key"),
      });
      const { connectorId } = connector;
      harness.delivered.add(connectorId);
      const listed = harness.runtime.list().pipe(
        Effect.map(({ connectors }) => ({
          status: connectors[0]?.status,
          lastError: connectors[0]?.lastError,
        })),
      );
      // The service rotates the header: the next call is refused, as a wrong key would be.
      vendor.tenantKey = "rotated-tenant-key";
      yield* readText(yield* harness.proxy(connectorId, toolCall(1)));
      expect((yield* listed).status).toBe("needs-credential");
      // A value that is still wrong leaves it refused, and says so.
      yield* harness.runtime.update({ connectorId, headers: tenantKey("mistyped-tenant-key") });
      expect(yield* listed).toEqual({
        status: "needs-credential",
        lastError: "The service rejected the stored credential.",
      });
      // A check that could not be made is its error too, not a silence the save left behind.
      vendor.moves.set("/gh/mcp", { status: 307, location: "/gh/mcp/next" });
      yield* harness.runtime.update({ connectorId, headers: tenantKey("rotated-tenant-key") });
      expect(yield* listed).toEqual({
        status: "needs-credential",
        lastError: `127.0.0.1 moved to ${vendor.base}/gh/mcp/next.`,
      });
      vendor.moves.delete("/gh/mcp");
      yield* harness.runtime.update({ connectorId, headers: tenantKey("rotated-tenant-key") });
      expect(yield* listed).toEqual({ status: "connected", lastError: undefined });
      expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(2)))).toMatchObject({
        id: 2,
        result: { content: [{ text: "found" }] },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a sign-in that finished while saved headers were being checked", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const { connector } = yield* harness.addSecure();
      const { connectorId } = connector;
      const { callback } = yield* harness.authorize(connectorId);
      // The check after the save finds the handshake open, but only once the sign-in has landed.
      vendor.allowAnonymous = true;
      const arrived = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      vendor.handshake = { gate: release.promise, arrived: arrived.resolve };
      const saved = yield* harness.runtime
        .update({ connectorId, headers: [{ name: "X-Org", value: "acme", secret: false }] })
        .pipe(Effect.forkScoped);
      yield* Effect.promise(() => arrived.promise);
      expect((yield* harness.send(new Request(callback.href))).status).toBe(200);
      release.resolve();
      yield* Fiber.join(saved);
      expect((yield* harness.runtime.list()).connectors).toMatchObject([
        { auth: { type: "oauth", issuer: `${vendor.base}/as` }, status: "connected" },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a refusal that arrives while a header save puts the old values away", () =>
    Effect.gen(function* () {
      vendor.allowAnonymous = true;
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let hold = false;
      const harness = yield* makeHarness({
        wrapCredentials: (store) => ({
          ...store,
          remove: (ref) =>
            hold
              ? Deferred.succeed(reached, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.andThen(store.remove(ref)),
                )
              : store.remove(ref),
        }),
      });
      const org = (value: string) => [{ name: "X-Org", value, secret: false }];
      const { connector } = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
        headers: org("acme"),
      });
      const { connectorId } = connector;
      harness.delivered.add(connectorId);
      hold = true;
      const saved = yield* harness.runtime
        .update({ connectorId, headers: org("globex") })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(reached);
      // The new headers are in use already, and a call made with them is refused.
      vendor.callsNeedSignIn = true;
      expect(yield* readText(yield* harness.proxy(connectorId, toolCall(1)))).toContain("sign in");
      hold = false;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(saved);
      expect((yield* harness.runtime.list()).connectors).toMatchObject([
        { auth: { type: "oauth", refusedCall: true }, status: "needs-auth" },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("does not call a connector connected when its sign-in check was overtaken", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const { connector } = yield* harness.addSecure();
      const { connectorId } = connector;
      // The old address opens while Sign in checks it, and is no longer the connector's by then.
      vendor.allowAnonymous = true;
      const arrived = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      vendor.handshake = { gate: release.promise, arrived: arrived.resolve };
      const started = yield* harness.runtime
        .startSignIn({ connectorId, callbackOrigin: CALLBACK_ORIGIN })
        .pipe(Effect.flip, Effect.forkScoped);
      yield* Effect.promise(() => arrived.promise);
      yield* harness.runtime.update({ connectorId, url: `${vendor.base}/secure/mcp/next` });
      release.resolve();
      expect((yield* Fiber.join(started)).message).toBe(
        "Vendor changed while it was being checked. Try again.",
      );
      expect((yield* harness.runtime.list()).connectors).toMatchObject([
        { auth: { type: "oauth" }, status: "needs-auth" },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("leaves no key behind when its headers can't be saved", () =>
    Effect.gen(function* () {
      const kept = new Set<string>();
      const harness = yield* makeHarness({
        wrapCredentials: (store) => ({
          ...store,
          put: (owner, kind, material, options) =>
            options.label.endsWith("headers")
              ? Effect.fail(new ExtensionsError({ reason: "state-unavailable", message: "Full." }))
              : store
                  .put(owner, kind, material, options)
                  .pipe(Effect.tap((ref) => Effect.sync(() => void kept.add(ref)))),
          remove: (ref) =>
            store.remove(ref).pipe(Effect.tap(() => Effect.sync(() => void kept.delete(ref)))),
        }),
      });
      vendor.validTokens.add("entered-secret-value");
      const failed = yield* Effect.flip(
        harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
          credential: { type: "entered", strategy: "bearer", value: "entered-secret-value" },
          headers: [{ name: "X-Org", value: "acme", secret: false }],
        }),
      );
      expect(failed.message).toBe("Full.");
      expect([...kept]).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "sends them again with a renewed sign-in, and keeps an Authorization one as its key",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const added = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
          headers: [{ name: "X-Org", value: "acme", secret: false }],
        });
        const { connectorId } = added.connector;
        harness.delivered.add(connectorId);
        yield* harness.signIn(connectorId);
        vendor.validTokens.clear();
        yield* readText(yield* harness.proxy(connectorId, toolCall(1)));
        expect(vendor.refreshCount).toBe(1);
        expect(vendor.upstream.map(({ org }) => org)).toContain("acme");
        expect(vendor.upstream.every(({ org }) => org === "acme")).toBe(true);

        vendor.validTokens.add("entered-secret-value");
        const keyed = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp/other` },
          headers: [{ name: "Authorization", value: "Bearer entered-secret-value", secret: true }],
        });
        expect(keyed.connector).toMatchObject({ auth: { type: "credential", strategy: "bearer" } });
        harness.delivered.add(keyed.connector.connectorId);
        expect(
          yield* readText(
            yield* harness.proxy(keyed.connector.connectorId, toolCall(2, "echo-auth")),
          ),
        ).not.toContain("entered-secret-value");
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("never carries them along a redirect, whatever their names", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const { connector } = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
        headers: [{ name: "User-Agent", value: "lab-secret-agent", secret: true }],
      });
      harness.delivered.add(connector.connectorId);
      vendor.moves.set("/open/mcp", { status: 307, location: "/open/mcp/" });
      yield* harness.forwardStream(connector.connectorId).pipe(Effect.scoped);
      expect(vendor.requests).toContain("GET /open/mcp none");
      expect(vendor.requests).not.toContain("GET /open/mcp/ none");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("takes an exact server name, or refuses rather than picking another", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const add = (path: string, serverName: string) =>
        harness.runtime.add({ target: { type: "url", url: `${vendor.base}${path}` }, serverName });
      // Longer than a name Scient makes itself, and ending in one of its separators.
      const name = `${"a".repeat(46)}_`;
      const first = (yield* add("/open/mcp", name)).connector;
      expect(first.serverName).toBe(name);
      expect((yield* Effect.flip(add("/open/mcp/", name))).message).toContain("already named");
      yield* harness.runtime.remove(first);
      yield* harness.runtime.undo({ connectorId: first.connectorId });
      expect((yield* harness.runtime.list()).connectors.map((row) => row.serverName)).toEqual([
        name,
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("stages a move off, discards a rejected move and keeps keys with their connector", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const { runtime } = harness;
      const target = { type: "url", url: vendor.base + "/open/mcp" } as const;
      const input = {
        target,
        serverName: "demo_",
        credential: { type: "entered", strategy: "bearer", value: "vendor-secret" },
        headers: [{ name: "X-Org", value: "acme", secret: true }],
      } as const;
      const turnOff = Effect.gen(function* () {
        const disk = yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8"));
        expect(JSON.parse(disk).connectors).toMatchObject([{ enabled: false }]);
        expect((yield* runtime.resolveDelivery({ projectId: PROJECT })).eligible).toEqual([]);
      });
      const rejected = yield* Effect.result(
        runtime.add(input, {
          enabled: true,
          turnOff: turnOff.pipe(
            Effect.andThen(
              Effect.fail(new ExtensionsError({ reason: "invalid-input", message: "Changed." })),
            ),
          ),
        }),
      );
      expect(rejected).toMatchObject({ _tag: "Failure", failure: { message: "Changed." } });
      expect(NodeFS.existsSync(harness.statePath)).toBe(false);
      expect((yield* runtime.list()).connectors).toEqual([]);
      expect((yield* runtime.list()).removed ?? []).toEqual([]);
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
      const moved = (yield* runtime.add(input, { enabled: true, turnOff })).connector;
      expect(moved).toMatchObject({ enabled: true, auth: { storage: "owned" } });
      yield* runtime.update({
        connectorId: moved.connectorId,
        projectChoice: { projectId: PROJECT, chosen: true },
      });
      yield* runtime.remove({ connectorId: moved.connectorId });
      expect(
        (yield* Effect.flip(runtime.add(input, { enabled: true, turnOff: Effect.void }))).message,
      ).toContain("project");
      expect((yield* runtime.list()).removed).toHaveLength(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "refuses an anonymous probe with a registered client and a second live command on Undo",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const { runtime } = harness;
        const move = { enabled: true, turnOff: Effect.void };
        const anonymous = yield* Effect.result(
          runtime.add(
            {
              target: { type: "url", url: vendor.base + "/open/mcp" },
              oauthClient: { clientId: "demo" },
              serverName: "docs",
            },
            move,
          ),
        );
        const add = (turnOff: Effect.Effect<void, ExtensionsError> = Effect.void) =>
          runtime.add(
            {
              target: { type: "local-command", command: "node", args: ["-v"], environment: [] },
              serverName: "demo_",
            },
            { ...move, turnOff },
          );
        const folders = () =>
          NodeFS.readdirSync(NodePath.join(harness.config.stateDir, "connectors"));
        const before = folders();
        yield* Effect.flip(
          add(Effect.fail(new ExtensionsError({ reason: "invalid-input", message: "Changed." }))),
        );
        expect(folders()).toEqual(before);
        const { connectorId } = (yield* add()).connector;
        yield* runtime.remove({ connectorId });
        yield* add();
        const undo = yield* Effect.result(runtime.undo({ connectorId }));
        expect([anonymous._tag, undo._tag]).toEqual(["Failure", "Failure"]);
        const [replacement] = (yield* runtime.list()).connectors;
        expect((yield* runtime.list()).connectors.map((row) => row.serverName)).toEqual(["demo_"]);
        yield* runtime.remove({ connectorId: replacement!.connectorId });
        // Going back to the settings server is a replacement too.
        const inSettings = yield* Effect.flip(runtime.undo({ connectorId }, new Set(["demo_"])));
        expect(inSettings.message).toContain("in settings again");
        yield* runtime.undo({ connectorId }, new Set());
        expect((yield* runtime.list()).connectors.map((row) => row.serverName)).toEqual(["demo_"]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("refuses one Scient or the key already sets, and keeps nothing from a failed add", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const add = (name: string, credential?: ConnectorAddInput["credential"]) =>
        Effect.flip(
          harness.runtime.add({
            target: { type: "url", url: `${vendor.base}/tenant/mcp` },
            credential,
            headers: [{ name, value: "x", secret: false }],
          }),
        ).pipe(Effect.map((error) => error.message));
      expect(yield* add("Host")).toContain("can't be set");
      expect(yield* add("Mcp-Session-Id")).toContain("can't be set");
      expect(
        yield* add("X-Tenant-Key", {
          type: "entered",
          strategy: "header",
          headerName: "x-tenant-key",
          value: "tenant-secret-value",
        }),
      ).toContain("set twice");
      expect(yield* add("X Org")).toContain("can't be set");
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
      // Any HTTP token names a header, as the form allows: `_` and `.` too.
      const { connector } = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
        headers: [{ name: "X_Api.Key", value: "x", secret: false }],
      });
      expect(connector.headers).toEqual([{ name: "x_api.key", secret: false }]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("adds a web address from another app's settings with the headers it sends there", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const folder = NodePath.join(harness.config.stateDir, "..", "imported");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(folder, { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(folder, ".mcp.json"),
          JSON.stringify({
            mcpServers: {
              tenant: {
                type: "http",
                url: `${vendor.base}/tenant/mcp`,
                headers: { "X-Org": "${NOT_SET:-acme}", "X-Tenant-Key": "tenant-secret-value" },
              },
              unset: { url: "https://unset.example/mcp", headers: { "X-Key": "${NOT_SET}" } },
            },
          }),
        );
      });
      const inspected = yield* harness.runtime.inspectLocal({ path: folder });
      if (inspected.kind !== "servers") throw new Error(`Read as ${inspected.kind}.`);
      expect(inspected.servers).toMatchObject([{ name: "tenant", keys: ["X-Tenant-Key"] }]);
      expect(JSON.stringify(inspected)).not.toContain("tenant-secret-value");
      const source = inspected.servers[0]!.source;
      const { connector } = yield* harness.runtime.add({
        target: { type: "local-import", source, name: "tenant" },
      });
      expect(connector).toMatchObject({ serverName: "tenant", auth: { type: "credential" } });
      harness.delivered.add(connector.connectorId);
      expect(
        echoTenant(
          yield* readText(yield* harness.proxy(connector.connectorId, toolCall(1, "echo-tenant"))),
        ),
      ).toEqual(sent("acme"));
      const refused = yield* Effect.flip(
        harness.runtime.add({ target: { type: "local-import", source, name: "unset" } }),
      );
      expect(refused.message).toContain("NOT_SET");
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector credential isolation", () => {
  it.live("redacts reflected credentials from bodies and never forwards vendor headers", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      const token = "vendor-access-token-1";

      const echoed = yield* harness.proxy(connectorId, toolCall(1, "echo-auth"));
      expect(echoed.status).toBe(200);
      expect([...echoed.headers.keys()].sort()).toEqual([
        "cache-control",
        "content-type",
        "mcp-session-id",
      ]);
      expect(echoed.headers.get("mcp-session-id")).toMatch(/^scs_/);
      const body = yield* readText(echoed);
      for (const form of [
        token,
        Buffer.from(token).toString("base64"),
        encodeURIComponent(token),
      ]) {
        expect(body).not.toContain(form);
      }
      expect(body).toContain("redacted by Scient");

      const denied = yield* harness.proxy(connectorId, toolCall(2, "deny-echo"));
      expect(denied.status).toBe(200);
      const deniedBody = yield* readText(denied);
      expect(deniedBody).not.toContain(token);
      expect(JSON.parse(deniedBody)).toMatchObject({
        id: 2,
        error: { message: "Vendor answered with HTTP 403." },
      });

      const split = yield* harness.proxy(connectorId, toolCall(3, "echo-sse-split"));
      expect(split.headers.get("content-type")).toBe("text/event-stream");
      const splitBody = yield* readText(split);
      expect(splitBody).not.toContain(token);
      expect(splitBody).toContain('"id":3');

      // Connector test results reach the settings UI and are redacted too.
      const tested = yield* harness.runtime.test({ connectorId });
      expect(tested.tools[0]?.parameters).toEqual([
        {
          name: "query",
          type: "string",
          required: true,
          description: "Query (debug: Bearer [redacted by Scient]",
        },
      ]);
      expect(JSON.stringify(tested)).not.toContain("vendor-access-token-");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("binds upstream MCP sessions to the agent session that opened them", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();

      const opened = yield* harness.proxy(connectorId, initialize(1));
      const proxySession = opened.headers.get("mcp-session-id");
      expect(proxySession).toMatch(/^scs_/);
      expect(opened.headers.get("mcp-protocol-version")).toBe("2025-11-25");
      yield* readJson(opened);

      const before = vendor.upstream.length;
      for (const method of ["POST", "GET", "DELETE"]) {
        const foreign = yield* harness.request(connectorId, {
          method,
          token: OTHER_AGENT_TOKEN,
          session: proxySession!,
          ...(method === "POST" ? { body: JSON.stringify(toolCall(2)) } : {}),
        });
        expect(foreign.status).toBe(404);
      }
      // The vendor's own id is meaningless to Scient, even for the owner.
      const raw = yield* harness.proxy(connectorId, toolCall(3), { session: "vendor-session" });
      expect(raw.status).toBe(404);
      expect(vendor.upstream).toHaveLength(before);

      const own = yield* harness.proxy(connectorId, toolCall(4), { session: proxySession! });
      expect(yield* readJson(own)).toMatchObject({ id: 4, result: {} });
      expect(vendor.upstream.at(-1)?.session).toBe("vendor-session");

      const closed = yield* harness.request(connectorId, {
        method: "DELETE",
        session: proxySession!,
      });
      expect(closed.status).toBe(200);
      expect(vendor.upstream.at(-1)).toMatchObject({ method: "DELETE", session: "vendor-session" });
      const afterClose = yield* harness.proxy(connectorId, toolCall(5), { session: proxySession! });
      expect(afterClose.status).toBe(404);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector credential isolation, equivalent encodings", () => {
  it.live("uses short issued OAuth tokens and hides them in every echoed form", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.shortTokens = true;
      const added = yield* harness.addSecure();
      const connectorId = added.connector.connectorId;
      const { response } = yield* harness.signIn(connectorId);
      expect(response.status).toBe(200);
      harness.delivered.add(connectorId);
      expect(vendor.revocations).toEqual([]);
      for (const [id, tool] of [
        [1, "echo-auth"],
        [2, "echo-encoded"],
      ] as const) {
        const text = yield* readText(yield* harness.proxy(connectorId, toolCall(id, tool)));
        expect(JSON.parse(text)).toMatchObject({ id, result: {} });
        expect(text).not.toContain("short-1");
        expect(text).not.toContain(Buffer.from("short-1").toString("base64").slice(0, 8));
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("applies a short refreshed token", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.accessTokenTtlSeconds = 30;
      const connectorId = yield* harness.connectSecure();
      vendor.shortTokens = true;
      const response = yield* harness.proxy(connectorId, toolCall(1));
      expect(yield* readJson(response)).toMatchObject({ id: 1, result: {} });
      expect(vendor.upstream.at(-1)?.authorization).toBe("Bearer short-2");
      expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("connected");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps the agent's own tainted numeric id and refuses a retyped numeric field", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const digits = "1234567890123456";
      vendor.validTokens.add(digits);
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
        credential: { type: "entered", strategy: "bearer", value: digits },
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      const kept = yield* harness.proxy(connectorId, toolCall(Number(digits)));
      expect(yield* readText(kept)).toBe(
        `{"jsonrpc":"2.0","id":${digits},"result":{"content":[{"type":"text","text":"found"}]}}`,
      );
      const refused = yield* harness.proxy(connectorId, toolCall(7, "echo-number"));
      expect(yield* readJson(refused)).toMatchObject({
        jsonrpc: "2.0",
        id: 7,
        error: { code: -32001, message: expect.stringContaining("withheld") },
      });

      // Refusals answer with the agent's id exactly as written, never a rounded number.
      const bigId = "9007199254740993";
      const rawCall = (name: string) =>
        `{"jsonrpc":"2.0","id":${bigId},"method":"tools/call","params":{"name":"${name}","arguments":{}}}`;
      const withheld = yield* harness.request(connectorId, { body: rawCall("echo-number") });
      expect(yield* readText(withheld)).toMatch(
        new RegExp(`^\\{"jsonrpc":"2\\.0","id":${bigId},"error":\\{"code":-32001,`),
      );
      yield* harness.runtime.update({
        connectorId,
        availability: { type: "projects", projectIds: [] },
      });
      const deselected = yield* harness.request(connectorId, { body: rawCall("search") });
      expect(yield* readText(deselected)).toMatch(
        new RegExp(`^\\{"jsonrpc":"2\\.0","id":${bigId},"error":\\{"code":-32001,`),
      );
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector proxy", () => {
  it.live("swaps the agent bearer for the vendor token and streams SSE responses", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();

      const plain = yield* harness.proxy(connectorId, toolCall(1));
      expect(plain.status).toBe(200);
      expect(yield* readJson(plain)).toMatchObject({
        id: 1,
        result: { content: [{ text: "found" }] },
      });
      expect(vendor.upstream.at(-1)?.authorization).toBe("Bearer vendor-access-token-1");
      expect(vendor.upstream.map((entry) => entry.authorization)).not.toContain(
        `Bearer ${AGENT_TOKEN}`,
      );

      const streamed = yield* harness.proxy(connectorId, toolCall(2, "slow"));
      expect(streamed.headers.get("content-type")).toBe("text/event-stream");
      expect(streamed.headers.get("www-authenticate")).toBeNull();
      const reader = streamed.body!.pipeThrough(new TextDecoderStream()).getReader();
      const first = yield* Effect.promise(() => reader.read());
      // The progress event arrives while the upstream response is still open.
      expect(first.value).toContain("notifications/progress");
      expect(vendor.releaseSlow).toBeDefined();
      vendor.releaseSlow!();
      const rest = yield* Effect.promise(async () => {
        let text = "";
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
          text += chunk.value;
        }
        return text;
      });
      expect(rest).toContain('"id":2');
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("passes bodies up to exactly 8 MiB and refuses one byte more, declared or not", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      const MiB = 1024 * 1024;
      const callOf = (bytes: number) => {
        const shell = (pad: string) =>
          `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search","arguments":{"query":"${pad}"}}}`;
        return shell(" ".repeat(bytes - shell("").length));
      };
      for (const size of [7 * MiB, 8 * MiB]) {
        const body = callOf(size);
        expect(Buffer.byteLength(body)).toBe(size);
        const response = yield* harness.request(connectorId, { body, contentLength: size });
        expect(yield* readJson(response), `${size}`).toMatchObject({ id: 1, result: {} });
      }

      const over = callOf(8 * MiB + 1);
      const chunked = new ReadableStream<Uint8Array>({
        start(controller) {
          const bytes = new TextEncoder().encode(over);
          for (let at = 0; at < bytes.length; at += MiB)
            controller.enqueue(bytes.slice(at, at + MiB));
          controller.close();
        },
      });
      const before = vendor.upstream.length;
      for (const response of [
        yield* harness.request(connectorId, { body: chunked }),
        yield* harness.request(connectorId, { body: over, contentLength: 8 * MiB + 1 }),
      ]) {
        expect(response.status).toBe(413);
        expect(yield* readText(response)).toContain("limited to 8 MiB");
      }
      expect(vendor.upstream).toHaveLength(before);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "rejects a missing or foreign bearer, an undelivered connector and a deselected project",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const connectorId = yield* harness.connectSecure();
        const upstreamCalls = vendor.upstream.length;

        const missing = yield* harness.proxy(connectorId, toolCall(1), { token: null });
        expect(missing.status).toBe(401);
        expect(missing.headers.get("www-authenticate")).toBe("Bearer");

        const foreign = yield* harness.proxy(connectorId, toolCall(1), { token: "someone-else" });
        expect(foreign.status).toBe(401);
        expect(foreign.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');

        harness.delivered.delete(connectorId);
        const undelivered = yield* harness.proxy(connectorId, toolCall(1));
        expect(undelivered.status).toBe(403);
        harness.delivered.add(connectorId);

        yield* harness.runtime.update({
          connectorId,
          availability: { type: "projects", projectIds: [OTHER_PROJECT] },
        });
        const deselected = yield* harness.proxy(connectorId, toolCall(7));
        expect(deselected.status).toBe(200);
        expect(yield* readJson(deselected)).toMatchObject({
          id: 7,
          error: { message: expect.stringContaining("Settings → Extensions") },
        });
        expect(vendor.upstream).toHaveLength(upstreamCalls);

        harness.setThreadProject(OTHER_PROJECT);
        const selected = yield* harness.proxy(connectorId, toolCall(8));
        expect(yield* readJson(selected)).toMatchObject({ id: 8, result: {} });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "rejects a project or agent selection made before another device saved its selection",
    () =>
      Effect.gen(function* () {
        const { runtime } = yield* makeHarness();
        const { connector } = yield* runtime.add({
          target: { type: "url", url: `${vendor.base}/open/mcp` },
        });
        const { connectorId, updatedAt: ifUpdatedAt } = connector;
        const availability = { type: "projects", projectIds: [PROJECT] } as const;
        const saved = yield* runtime.update({ connectorId, ifUpdatedAt, availability });
        const agents = [ProviderInstanceId.make("codex")];
        const latest = yield* runtime.update({ connectorId, ifUpdatedAt: saved!, agents });
        for (const stale of [
          { ifUpdatedAt, availability: { type: "projects", projectIds: [OTHER_PROJECT] } },
          { ifUpdatedAt: saved!, agents: null },
        ] as const) {
          expect((yield* Effect.flip(runtime.update({ connectorId, ...stale }))).reason).toBe(
            "invalid-input",
          );
        }
        expect((yield* runtime.list()).connectors[0]).toMatchObject({
          availability,
          agents,
          updatedAt: latest,
        });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("validates, deduplicates and applies availability as part of the grant", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
      });
      const connectorId = added.connector.connectorId;
      const granted = (projectId: ProjectId) =>
        harness.runtime.isGranted({ connectorId, projectId });
      const before = (yield* harness.runtime.list()).revision;

      yield* harness.runtime.update({
        connectorId,
        availability: { type: "projects", projectIds: [OTHER_PROJECT, PROJECT, OTHER_PROJECT] },
      });
      const selected = yield* harness.runtime.list();
      expect(selected.connectors[0]?.availability).toEqual({
        type: "projects",
        projectIds: [OTHER_PROJECT, PROJECT],
      });
      expect(selected.revision).toBeGreaterThan(before);
      expect(yield* granted(PROJECT)).toBe(true);

      // Turned off again since, an Undo of the first Off no longer turns it on.
      const ifUpdatedAt = yield* harness.runtime.update({ connectorId, enabled: false });
      for (const enabled of [true, false]) yield* harness.runtime.update({ connectorId, enabled });
      const undo = { connectorId, enabled: true, ifUpdatedAt: ifUpdatedAt! };
      expect((yield* Effect.flip(harness.runtime.update(undo))).reason).toBe("invalid-input");
      const more = { ...undo, url: `${vendor.base}/elsewhere/mcp` };
      expect((yield* Effect.flip(harness.runtime.update(more))).reason).toBe("invalid-input");
      expect((yield* harness.runtime.list()).connectors[0]).toMatchObject({
        enabled: false,
        url: `${vendor.base}/open/mcp`,
      });
      yield* harness.runtime.update({ connectorId, enabled: true });
      const settled = yield* harness.runtime.list();

      // An unknown project fails the whole update; nothing is saved.
      const unknown = yield* Effect.flip(
        harness.runtime.update({
          connectorId,
          displayName: "Renamed",
          availability: { type: "projects", projectIds: [PROJECT, ProjectId.make("project-gone")] },
        }),
      );
      expect(unknown).toMatchObject({
        reason: "not-found",
        message: expect.stringContaining("project-gone"),
      });
      const unchanged = yield* harness.runtime.list();
      expect(unchanged.connectors).toEqual(settled.connectors);
      expect(unchanged.revision).toBe(settled.revision);

      // An empty list means no project at all.
      yield* harness.runtime.update({
        connectorId,
        availability: { type: "projects", projectIds: [] },
      });
      expect(yield* granted(PROJECT)).toBe(false);
      expect(
        (yield* harness.runtime.resolveDelivery({ projectId: PROJECT })).skipped.map(
          (entry) => entry.reason,
        ),
      ).toEqual(["project-deselected"]);

      yield* harness.runtime.update({ connectorId, availability: { type: "all-projects" } });
      expect(yield* granted(PROJECT)).toBe(true);
      // Availability never overrides a disabled connector.
      yield* harness.runtime.update({ connectorId, enabled: false });
      expect(yield* granted(PROJECT)).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("gives a connector only to the agents chosen for it, and to every agent again", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const codex = ProviderInstanceId.make("codex");
      const claude = ProviderInstanceId.make("claude");
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
        agents: [codex],
      });
      const connectorId = added.connector.connectorId;
      expect(added.connector.agents).toEqual([codex]);
      const granted = (providerInstanceId: ProviderInstanceId) =>
        harness.runtime.isGranted({ connectorId, projectId: PROJECT, providerInstanceId });
      const reasons = (providerInstanceId: ProviderInstanceId) =>
        harness.runtime
          .resolveDelivery({ projectId: PROJECT, providerInstanceId })
          .pipe(
            Effect.map(({ eligible, skipped }) => [eligible.length, skipped.map((e) => e.reason)]),
          );
      expect(yield* granted(codex)).toBe(true);
      expect(yield* granted(claude)).toBe(false);
      expect(yield* reasons(codex)).toEqual([1, []]);
      expect(yield* reasons(claude)).toEqual([0, ["agent-deselected"]]);

      // Chosen again with a repeat: each agent once.
      yield* harness.runtime.update({ connectorId, agents: [codex, claude, codex] });
      expect((yield* harness.runtime.list()).connectors[0]?.agents).toEqual([codex, claude]);
      expect(yield* granted(claude)).toBe(true);

      // null gives it to every agent again, and the field is gone.
      yield* harness.runtime.update({ connectorId, agents: null });
      const all = (yield* harness.runtime.list()).connectors[0];
      expect(all && "agents" in all).toBe(false);
      expect(yield* granted(ProviderInstanceId.make("cursor"))).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector token lifecycle", () => {
  const missingSignIn = "The saved sign-in is missing. Sign in again.";
  const signedInOnDisk = (lastError?: string) =>
    Effect.gen(function* () {
      const first = yield* makeHarness();
      const connectorId = yield* first.connectSecure();
      const revision = (yield* first.runtime.list()).connectors[0]!.authRevision;
      if (lastError !== undefined) {
        const state = JSON.parse(
          yield* Effect.promise(() => NodeFSP.readFile(first.statePath, "utf8")),
        );
        Object.assign(state.connectors[0], { status: "needs-auth", lastError });
        yield* Effect.promise(() => NodeFSP.writeFile(first.statePath, JSON.stringify(state)));
      }
      return { connectorId, revision };
    }).pipe(Effect.scoped);

  it.live(
    "keeps OAuth connected across a failed cold read and redelivers tools once readable",
    () =>
      Effect.gen(function* () {
        const { connectorId, revision } = yield* signedInOnDisk();
        let available = false;
        let canReadQuietly = false;
        let reads = 0;
        const accounts = Layer.mock(AccountsService)({
          openWithoutPrompt: Effect.sync(() => canReadQuietly),
        });
        const restarted = yield* makeHarness({
          wrapCredentials: (store) => ({
            ...store,
            readOwned: (ref, owner) => {
              reads++;
              return available
                ? store.readOwned(ref, owner)
                : Effect.fail(
                    new ExtensionsError({ reason: "state-unavailable", message: "private detail" }),
                  );
            },
          }),
        }).pipe(Effect.provide(accounts));
        restarted.delivered.add(connectorId);
        const before = vendor.upstream.length;
        const discovery = yield* readText(yield* restarted.proxy(connectorId, initialize(1)));
        expect(discovery).not.toContain("private detail");
        expect(discovery).toContain("Try again");
        expect((yield* restarted.runtime.test({ connectorId })).outcome).toBe("unreachable");
        expect(vendor.upstream).toHaveLength(before);
        const delivery = () => restarted.runtime.resolveDelivery({ projectId: PROJECT });
        const attempts = reads;
        expect((yield* delivery()).eligible[0]?.authRevision).toBe(revision);
        expect(reads).toBe(attempts);
        canReadQuietly = true;
        expect((yield* delivery()).eligible[0]?.authRevision).toBe(revision);
        expect(reads).toBe(attempts + 1);
        expect((yield* restarted.runtime.list()).connectors[0]).toMatchObject({
          status: "connected",
          authRevision: revision,
        });
        available = true;
        yield* restarted.runtime.update({ connectorId, enabled: false });
        expect((yield* delivery()).eligible).toEqual([]);
        expect((yield* restarted.runtime.list()).connectors[0]?.authRevision).toBe(revision);
        yield* restarted.runtime.update({ connectorId, enabled: true });
        expect((yield* delivery()).eligible[0]?.authRevision).toBe(revision + 1);
        expect((yield* delivery()).eligible[0]?.authRevision).toBe(revision + 1);
        expect(yield* readJson(yield* restarted.proxy(connectorId, toolCall(2)))).toMatchObject({
          result: { content: [{ text: "found" }] },
        });
        expect(vendor.refreshCount).toBe(0);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps an active call when rediscovery advances the revision of the same grant", () =>
    Effect.gen(function* () {
      const { connectorId, revision } = yield* signedInOnDisk();
      let locked = true;
      const harness = yield* makeHarness({
        wrapCredentials: (store) => ({
          ...store,
          readOwned: (ref, owner) =>
            locked
              ? Effect.fail(new ExtensionsError({ reason: "state-unavailable", message: "Locked" }))
              : store.readOwned(ref, owner),
        }),
      });
      harness.delivered.add(connectorId);
      yield* readText(yield* harness.proxy(connectorId, initialize(1)));
      locked = false;
      const arrived = Promise.withResolvers<void>();
      vendor.heldArrived = arrived.resolve;
      const call = yield* harness.proxy(connectorId, toolCall(2, "hang")).pipe(Effect.forkScoped);
      yield* Effect.promise(() => arrived.promise);
      const delivery = yield* harness.runtime.resolveDelivery({ projectId: PROJECT });
      expect(delivery.eligible[0]?.authRevision).toBe(revision + 1);
      json(vendor.held.at(-1)!, 200, { jsonrpc: "2.0", id: 2, result: { content: [] } });
      expect(yield* readJson(yield* Fiber.join(call))).toMatchObject({
        id: 2,
        result: { content: [] },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live.each(["damaged ciphertext", "undecodable envelope"])(
    "asks for a fresh sign-in and accepts it after %s",
    (damage) =>
      Effect.gen(function* () {
        const { connectorId } = yield* signedInOnDisk();
        const config = yield* ServerConfig.ServerConfig;
        const [name] = yield* connectorSecrets(config);
        yield* Effect.promise(async () => {
          const path = NodePath.join(config.secretsDir, name!);
          const bytes = await NodeFSP.readFile(path);
          bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
          await NodeFSP.writeFile(path, damage === "damaged ciphertext" ? bytes : '{"format":2}');
        });
        const restarted = yield* makeHarness();
        const before = vendor.upstream.length;
        expect((yield* restarted.runtime.test({ connectorId })).outcome).toBe("needs-auth");
        expect(vendor.upstream).toHaveLength(before);
        expect((yield* restarted.runtime.list()).connectors[0]?.status).toBe("needs-auth");
        expect((yield* restarted.signIn(connectorId)).response.status).toBe(200);
        expect((yield* restarted.runtime.test({ connectorId })).outcome).toBe("ok");
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("Undo keeps the prior OAuth status while the vault is unavailable", () =>
    Effect.gen(function* () {
      const { connectorId } = yield* signedInOnDisk();
      let locked = true;
      const restarted = yield* makeHarness({
        wrapCredentials: (store) => ({
          ...store,
          readOwned: (ref, owner) =>
            locked
              ? Effect.fail(new ExtensionsError({ reason: "state-unavailable", message: "Locked" }))
              : store.readOwned(ref, owner),
        }),
      });
      yield* restarted.runtime.remove({ connectorId, removedBy: "agent" });
      yield* restarted.runtime.undo({ connectorId });
      expect((yield* restarted.runtime.list()).connectors[0]?.status).toBe("connected");
      locked = false;
      expect((yield* restarted.runtime.test({ connectorId })).outcome).toBe("ok");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("still asks for sign-in when a cold read confirms the credential is absent", () =>
    Effect.gen(function* () {
      const { connectorId } = yield* signedInOnDisk();
      const restarted = yield* makeHarness({
        wrapCredentials: (store) => ({ ...store, readOwned: () => Effect.succeedNone }),
      });
      expect((yield* restarted.runtime.test({ connectorId })).outcome).toBe("needs-auth");
      expect((yield* restarted.runtime.list()).connectors[0]).toMatchObject({
        status: "needs-auth",
        lastError: missingSignIn,
      });
      expect((yield* restarted.runtime.resolveDelivery({ projectId: PROJECT })).eligible).toEqual(
        [],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("counts a call that finds the sign-in missing as a lost sign-in, not an outage", () =>
    Effect.gen(function* () {
      const { connectorId } = yield* signedInOnDisk();
      const recorder = outageRecorder();
      const restarted = yield* makeHarness({
        wrapCredentials: (store) => ({ ...store, readOwned: () => Effect.succeedNone }),
        analytics: recorder.service,
      });
      restarted.delivered.add(connectorId);
      yield* readText(yield* restarted.proxy(connectorId, toolCall(1)));
      expect(recorder.names).toContain("extension.tool.called");
      expect(recorder.names).not.toContain("extension.broke");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("opens no outage for a sign-in that could not be refreshed right now", () =>
    Effect.gen(function* () {
      const recorder = outageRecorder();
      const harness = yield* makeHarness({ analytics: recorder.service });
      const connectorId = yield* harness.connectSecure();
      // The service refuses the access token, and its authorization server can't renew it yet.
      vendor.validTokens.delete("vendor-access-token-1");
      vendor.refreshMode = "unavailable";
      yield* readText(yield* harness.proxy(connectorId, toolCall(1)));
      expect(vendor.refreshCount).toBe(1);
      expect(recorder.names).toContain("extension.tool.called");
      expect(recorder.names).not.toContain("extension.broke");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("repairs a legacy missing sign-in after a successful check, never a refused grant", () =>
    Effect.gen(function* () {
      const { connectorId, revision } = yield* signedInOnDisk(missingSignIn);
      const restarted = yield* makeHarness();
      expect((yield* restarted.runtime.test({ connectorId })).outcome).toBe("ok");
      expect(
        (yield* restarted.runtime.resolveDelivery({ projectId: PROJECT })).eligible,
      ).toMatchObject([{ connectorId, authRevision: revision + 1 }]);
      vendor.validTokens.clear();
      vendor.refreshMode = "invalid_grant";
      expect((yield* restarted.runtime.test({ connectorId })).outcome).toBe("needs-auth");
      expect((yield* restarted.runtime.test({ connectorId })).outcome).toBe("needs-auth");
      expect((yield* restarted.runtime.resolveDelivery({ projectId: PROJECT })).eligible).toEqual(
        [],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("does not retry a refused OAuth grant even if its credential is still readable", () =>
    Effect.gen(function* () {
      const { connectorId } = yield* signedInOnDisk("The service no longer accepts this sign-in.");
      const restarted = yield* makeHarness();
      const before = vendor.upstream.length;
      expect((yield* restarted.runtime.test({ connectorId })).outcome).toBe("needs-auth");
      expect(vendor.upstream).toHaveLength(before);
      expect((yield* restarted.runtime.resolveDelivery({ projectId: PROJECT })).eligible).toEqual(
        [],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("repairs a legacy missing sign-in automatically after the scheduled renewal", () =>
    Effect.gen(function* () {
      const { connectorId, revision } = yield* signedInOnDisk(missingSignIn);
      const restarted = yield* makeHarness();
      const changed = yield* Stream.runHead(restarted.runtime.changes).pipe(Effect.forkScoped);
      yield* TestClock.adjust("10 minutes");
      yield* Fiber.join(changed);
      expect(vendor.refreshCount).toBe(1);
      expect((yield* restarted.runtime.list()).connectors[0]).toMatchObject({
        connectorId,
        status: "connected",
        authRevision: revision + 1,
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live.each(["expiry", "401"])(
    "saves a rotation despite cancellation at the vault write after %s",
    (trigger) =>
      Effect.gen(function* () {
        const writing = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const harness = yield* makeHarness({
          wrapCredentials: (store) => ({
            ...store,
            replace: (...args) =>
              Deferred.succeed(writing, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.andThen(store.replace(...args)),
              ),
          }),
        });
        if (trigger === "expiry") vendor.accessTokenTtlSeconds = 30;
        const connectorId = yield* harness.connectSecure();
        vendor.validTokens.clear();
        const request = yield* harness
          .forwardCall(connectorId, 1)
          .pipe(Effect.scoped, Effect.forkScoped);
        yield* Deferred.await(writing);
        request.interruptUnsafe();
        yield* Deferred.succeed(resume, undefined);
        expect(Exit.hasInterrupts(yield* Fiber.await(request))).toBe(true);
        expect(vendor.called).toEqual([]);

        // A fresh cache must use the stored access token, then the rotated refresh token.
        const restarted = yield* makeHarness();
        restarted.delivered.add(connectorId);
        yield* readJson(yield* restarted.proxy(connectorId, toolCall(2)));
        expect(vendor.refreshCount).toBe(1);
        expect(vendor.upstream.at(-1)?.authorization).toBe("Bearer vendor-access-token-2");
        vendor.validTokens.clear();
        expect(yield* readJson(yield* restarted.proxy(connectorId, toolCall(3)))).toMatchObject({
          id: 3,
          result: { content: [{ text: "found" }] },
        });
        expect(vendor.tokenRequests.at(-1)?.refresh_token).toBe("vendor-refresh-token-2");
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("refreshes once and replays the request after an upstream 401", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      vendor.validTokens.delete("vendor-access-token-1");
      const before = vendor.upstream.length;

      const response = yield* harness.proxy(connectorId, toolCall(3));
      expect(yield* readJson(response)).toMatchObject({
        id: 3,
        result: { content: [{ text: "found" }] },
      });
      expect(vendor.refreshCount).toBe(1);
      expect(vendor.upstream.slice(before).map((entry) => entry.authorization)).toEqual([
        "Bearer vendor-access-token-2",
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a newer sign-in when a refresh of the previous grant finishes around it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.accessTokenTtlSeconds = 30;
      const connectorId = yield* harness.connectSecure();

      const refresh = gateOf(vendor.refresh);
      const stale = yield* harness.proxy(connectorId, toolCall(1)).pipe(Effect.forkScoped);
      yield* Effect.promise(() => refresh.arrived);
      // A fresh sign-in exchanges its code while the old grant's refresh is still in flight.
      vendor.accessTokenTtlSeconds = 3600;
      const exchange = gateOf(vendor.exchange);
      const signIn = yield* harness.signIn(connectorId).pipe(Effect.forkScoped);
      yield* Effect.promise(() => exchange.arrived);
      exchange.release();
      refresh.release();
      yield* Fiber.join(stale);
      const { response } = yield* Fiber.join(signIn);
      expect(response.status).toBe(200);

      const after = yield* harness.proxy(connectorId, toolCall(2));
      expect(yield* readJson(after)).toMatchObject({ id: 2, result: {} });
      const signInToken = vendor.issued.filter((entry) => entry.grant === "authorization_code")[1];
      expect(signInToken).toBeDefined();
      expect(vendor.upstream.at(-1)?.authorization).toBe(`Bearer ${signInToken!.token}`);
      expect(vendor.refreshCount).toBe(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "marks needs-auth on invalid_grant and answers the agent with an MCP tool error, not 401",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const connectorId = yield* harness.connectSecure();
        const signedIn = (yield* harness.runtime.list()).connectors[0]!.authRevision;
        vendor.validTokens.clear();
        vendor.refreshMode = "invalid_grant";

        const response = yield* harness.proxy(connectorId, toolCall(4));
        expect(response.status).toBe(200);
        expect(response.headers.get("www-authenticate")).toBeNull();
        expect(yield* readJson(response)).toMatchObject({
          id: 4,
          result: {
            content: [
              {
                type: "text",
                text: expect.stringContaining("reconnect it in Scient Settings → Extensions"),
              },
            ],
            isError: true,
          },
        });

        const listed = yield* harness.runtime.list();
        expect(listed.connectors[0]?.status).toBe("needs-auth");
        // The lost grant is a new credential generation.
        expect(listed.connectors[0]?.authRevision).toBe(signedIn + 1);
        const delivery = yield* harness.runtime.resolveDelivery({ projectId: PROJECT });
        expect(delivery.eligible).toEqual([]);
        expect(delivery.skipped).toMatchObject([{ connectorId, reason: "needs-auth" }]);

        const next = yield* harness.proxy(connectorId, toolCall(5));
        expect(yield* readJson(next)).toMatchObject({
          id: 5,
          result: {
            content: [
              {
                type: "text",
                text: expect.stringContaining("reconnect it in Scient Settings → Extensions"),
              },
            ],
            isError: true,
          },
        });
        // Further refusals while already needs-auth are not new generations.
        expect((yield* harness.runtime.list()).connectors[0]?.authRevision).toBe(signedIn + 1);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("asks the person once to sign in again, whatever call met it, until signed in", () =>
    Effect.gen(function* () {
      const raised: Array<unknown> = [];
      const open = new Set<string>();
      const accounts = Layer.mock(AccountsService)({
        setNeedsYou: (need) =>
          Effect.sync(() => {
            raised.push(need);
            open.add(need.needId);
          }),
        clearNeedsYou: (needId) => Effect.sync(() => void open.delete(needId)),
      });
      const harness = yield* makeHarness().pipe(Effect.provide(accounts));
      const connectorId = yield* harness.connectSecure();
      vendor.validTokens.clear();
      vendor.refreshMode = "invalid_grant";
      yield* readJson(yield* harness.proxy(connectorId, toolCall(4)));
      yield* readJson(yield* harness.proxy(connectorId, toolCall(5)));
      const needId = `connector:${connectorId}`;
      expect(raised).toEqual([{ needId, name: "Vendor", detail: "Needs sign-in", connectorId }]);
      expect([...open]).toEqual([needId]);
      yield* harness.signIn(connectorId);
      expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("connected");
      expect(open.size).toBe(0);
      vendor.validTokens.clear();
      vendor.refreshMode = "invalid_grant";
      yield* readJson(yield* harness.proxy(connectorId, toolCall(6)));
      expect([...open]).toEqual([needId]);
      yield* harness.runtime.remove({ connectorId });
      expect(open.size).toBe(0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a rotated token in memory when it cannot be saved", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.accessTokenTtlSeconds = 30;
      const connectorId = yield* harness.connectSecure();
      yield* Effect.promise(() => NodeFSP.chmod(harness.config.secretsDir, 0o500));
      yield* Effect.gen(function* () {
        for (const id of [1, 2]) {
          const response = yield* harness.proxy(connectorId, toolCall(id));
          expect(yield* readJson(response)).toMatchObject({ id, result: {} });
        }
      }).pipe(
        Effect.ensuring(Effect.promise(() => NodeFSP.chmod(harness.config.secretsDir, 0o700))),
      );
      expect(vendor.refreshCount).toBe(1);
      expect(vendor.upstream.slice(-2).map((entry) => entry.authorization)).toEqual([
        "Bearer vendor-access-token-2",
        "Bearer vendor-access-token-2",
      ]);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector disconnect", () => {
  it.live("stops forwarding as soon as the connector is removed; its grant waits for Undo", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      yield* harness.runtime.remove({ connectorId });
      const calls = vendor.upstream.length;
      const response = yield* harness.proxy(connectorId, toolCall(9));
      expect(response.status).toBe(200);
      expect(yield* readJson(response)).toMatchObject({ id: 9, error: { code: -32001 } });
      expect(vendor.upstream).toHaveLength(calls);
      expect(yield* connectorSecrets(harness.config)).toHaveLength(1);
      expect(vendor.revocations).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("does not bring a refusal back when a refresh running at turn-off settles later", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      vendor.validTokens.delete("vendor-access-token-1");
      vendor.refreshMode = "invalid_grant";
      const refresh = gateOf(vendor.refresh);
      const inFlight = yield* harness.proxy(connectorId, initialize(2)).pipe(Effect.forkScoped);
      yield* Effect.promise(() => refresh.arrived);
      // regression: turning off cleared the refusal, then the pending refresh published it again.
      const off = yield* harness.runtime
        .update({ connectorId, enabled: false })
        .pipe(Effect.forkScoped);
      refresh.release();
      yield* Fiber.join(inFlight);
      yield* Fiber.join(off);
      yield* harness.runtime.update({ connectorId, enabled: true });
      expect(
        yield* readJson(
          yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 3, method: "tools/list" }),
        ),
      ).toEqual({ jsonrpc: "2.0", id: 3, result: { tools: [] } });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live.each([
    {
      status: 401,
      forbidden: undefined,
      expectedStatus: "needs-credential",
      says: "rejected the credential stored in Scient",
    },
    {
      status: 403,
      forbidden: "json",
      expectedStatus: "needs-credential",
      says: "rejected the credential stored in Scient",
    },
    {
      status: 403,
      forbidden: "challenge",
      expectedStatus: "connected",
      says: "additional permissions",
    },
  ] as const)(
    "completes discovery quietly, updates status, and returns MCP isError when the service refuses a key ($status $forbidden)",
    ({ forbidden, expectedStatus, says }) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        vendor.validTokens.add("entered-secret-value");
        const added = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
          credential: { type: "entered", strategy: "bearer", value: "entered-secret-value" },
        });
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);
        expect(
          yield* readJson(
            yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 1, method: "tools/list" }),
          ),
        ).toMatchObject({ id: 1, result: { tools: [{ name: "search" }] } });

        if (forbidden === undefined) vendor.validTokens.delete("entered-secret-value");
        else vendor.forbiddenTokens.set("entered-secret-value", forbidden);
        expect(yield* readJson(yield* harness.proxy(connectorId, initialize(2)))).toMatchObject({
          jsonrpc: "2.0",
          id: 2,
          result: { instructions: expect.stringContaining("offers no tools") },
        });
        expect((yield* harness.runtime.list()).connectors[0]?.status).toBe(expectedStatus);
        expect(
          yield* readJson(
            yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 3, method: "tools/list" }),
          ),
        ).toEqual({ jsonrpc: "2.0", id: 3, result: { tools: [] } });
        expect(
          yield* readJson(
            yield* harness.proxy(connectorId, {
              jsonrpc: "2.0",
              id: 4,
              method: "tools/call",
              params: { name: "search", arguments: {} },
            }),
          ),
        ).toEqual({
          jsonrpc: "2.0",
          id: 4,
          result: {
            content: [{ type: "text", text: expect.stringContaining(says) }],
            isError: true,
          },
        });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("never resends a refused key until the person checks it, and recovers on check", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.validTokens.add("entered-secret-value");
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
        credential: { type: "entered", strategy: "bearer", value: "entered-secret-value" },
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      vendor.forbiddenTokens.set("entered-secret-value", "invalid-token");
      yield* readJson(yield* harness.proxy(connectorId, initialize(1)));
      expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("needs-credential");
      const reached = vendor.upstream.length;
      // The refused key stays home, whatever asks for it.
      const call = yield* readJson(yield* harness.proxy(connectorId, toolCall(2)));
      expect(call).toMatchObject({ id: 2, result: { isError: true } });
      expect(vendor.upstream.length).toBe(reached);

      // The service accepts it again; the person's check finds out and delivers it again.
      vendor.forbiddenTokens.delete("entered-secret-value");
      const checked = yield* harness.runtime.test({ connectorId });
      expect(checked.outcome).toBe("ok");
      expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("connected");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("cancels an in-flight refresh so nothing is sent or kept after removal", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.accessTokenTtlSeconds = 30;
      const connectorId = yield* harness.connectSecure();
      const calls = vendor.upstream.length;

      const refresh = gateOf(vendor.refresh);
      const inFlight = yield* harness.proxy(connectorId, toolCall(1)).pipe(Effect.forkScoped);
      yield* Effect.promise(() => refresh.arrived);
      yield* harness.runtime.remove({ connectorId });
      refresh.release();
      const response = yield* Fiber.join(inFlight);
      expect(yield* readJson(response)).toMatchObject({ id: 1, error: { code: -32001 } });
      expect(vendor.upstream).toHaveLength(calls);
      // The sign-in from before the removal stays for Undo; the refresh's result is not kept.
      expect(yield* connectorSecrets(harness.config)).toHaveLength(1);
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector state file", () => {
  it.live("preserves a corrupt file and refuses changes instead of overwriting it", () =>
    Effect.gen(function* () {
      const corrupt = "{ this is not json";
      const harness = yield* makeHarness({ seedStateFile: corrupt });
      const listed = yield* harness.runtime.list();
      expect(listed.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["state-unreadable"]);
      const exit = yield* Effect.exit(
        harness.runtime.add({ target: { type: "url", url: `${vendor.base}/open/mcp` } }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8"))).toBe(
        corrupt,
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps unreadable entries and writes them back on the next change", () =>
    Effect.gen(function* () {
      const unreadable = { connectorId: "con_broken", serverName: "BROKEN NAME" };
      const harness = yield* makeHarness({
        seedStateFile: JSON.stringify({
          formatVersion: 2,
          connectors: [unreadable],
        }),
      });
      const listed = yield* harness.runtime.list();
      expect(listed.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        "connector-record-unreadable",
      ]);
      yield* harness.runtime.add({ target: { type: "url", url: `${vendor.base}/open/mcp` } });
      const written: unknown = JSON.parse(
        yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
      );
      // Readable records are written first; the unreadable entry follows verbatim.
      expect(written).toHaveProperty("connectors", [
        expect.objectContaining({ url: `${vendor.base}/open/mcp` }),
        unreadable,
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("migrates a format-1 file: policies become availability, selections are dropped", () =>
    Effect.gen(function* () {
      const legacy = (connectorId: string, projectPolicy: string) => ({
        connectorId,
        serverName: connectorId.slice(4),
        displayName: connectorId,
        url: `${vendor.base}/open/mcp`,
        source: { type: "url" },
        auth: { type: "none" },
        status: "connected",
        enabled: true,
        projectPolicy,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      const unknownPolicy = legacy("con_unknownp", "some-future-policy");
      const third = ProjectId.make("project-c");
      // The exact shape Scient wrote before availability existed.
      const fixture = `${JSON.stringify(
        {
          formatVersion: 1,
          connectors: [
            legacy("con_everywhr", "all-projects"),
            legacy("con_selected", "selected-projects"),
            legacy("con_nonesele", "selected-projects"),
            unknownPolicy,
          ],
          projectSelections: [
            { connectorId: "con_selected", projectId: OTHER_PROJECT, enabled: true },
            { connectorId: "con_selected", projectId: PROJECT, enabled: false },
            { connectorId: "con_selected", projectId: third, enabled: true },
            { connectorId: "con_selected", projectId: OTHER_PROJECT, enabled: true },
            { connectorId: "con_everywhr", projectId: PROJECT, enabled: false },
            { connectorId: "con_nonesele", projectId: PROJECT, enabled: false },
            { connectorId: "con_selected", projectId: 7, enabled: true },
          ],
        },
        null,
        2,
      )}\n`;
      const harness = yield* makeHarness({ seedStateFile: fixture });
      const expected = {
        con_everywhr: { type: "all-projects" },
        con_selected: { type: "projects", projectIds: [OTHER_PROJECT, third] },
        con_nonesele: { type: "projects", projectIds: [] },
      };
      const listed = yield* harness.runtime.list();
      expect(
        Object.fromEntries(
          listed.connectors.map((entry) => [entry.connectorId, entry.availability]),
        ),
      ).toEqual(expected);
      expect(listed.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        "connector-record-unreadable",
      ]);

      // Saved in the new format at once: no policy, no selection records.
      const written: {
        formatVersion: number;
        connectors: ReadonlyArray<Record<string, unknown>>;
      } = JSON.parse(yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")));
      expect(written.formatVersion).toBe(2);
      expect(written).not.toHaveProperty("projectSelections");
      expect(written.connectors.slice(0, 3).map((entry) => entry.availability)).toEqual(
        Object.values(expected),
      );
      expect(written.connectors.slice(0, 3).some((entry) => "projectPolicy" in entry)).toBe(false);
      expect(written.connectors[3]).toEqual(unknownPolicy);

      const delivery = yield* harness.runtime.resolveDelivery({ projectId: PROJECT });
      expect(delivery.eligible.map((entry) => entry.connectorId)).toEqual(["con_everywhr"]);
      expect(delivery.skipped.map((entry) => [entry.connectorId, entry.reason])).toEqual([
        ["con_selected", "project-deselected"],
        ["con_nonesele", "project-deselected"],
      ]);
      const elsewhere = yield* harness.runtime.resolveDelivery({ projectId: third });
      expect(elsewhere.eligible.map((entry) => entry.connectorId)).toEqual([
        "con_everywhr",
        "con_selected",
      ]);

      // Reloading the migrated file gives the same connectors.
      const reloaded = yield* makeConnectorRuntime({ stateDir: harness.config.stateDir });
      expect((yield* reloaded.list()).connectors).toEqual(listed.connectors);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("leaves no credential behind when the record cannot be saved", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.validTokens.add("entered-secret-value");
      yield* Effect.promise(() => NodeFSP.chmod(harness.config.stateDir, 0o500));
      const exit = yield* Effect.exit(
        harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
          credential: { type: "entered", strategy: "bearer", value: "entered-secret-value" },
        }),
      ).pipe(Effect.ensuring(Effect.promise(() => NodeFSP.chmod(harness.config.stateDir, 0o700))));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("bound connector credentials", () => {
  it.live(
    "uses live account rotation after reload and loses access on removal without fallback",
    () =>
      Effect.gen(function* () {
        let token: string | undefined = NodeCrypto.randomUUID();
        let usable = true;
        let version = 1;
        let rotateDuringRead = false;
        let versionReadable = true;
        const styles: Array<unknown> = [];
        const keyRow = AccountId.make("acc_synthetic01");
        const ref = accountTokenRef(keyRow);
        let unnamedRun = false;
        let sets: ReadonlyArray<AccountSet> | undefined;
        const bindings = Layer.mock(AccountsService)({
          snapshot: Effect.suspend(() =>
            sets
              ? Effect.succeed({ accounts: [], accountSets: sets } as unknown as AccountsSnapshot)
              : Effect.fail(new AccountsError({ reason: "unavailable", message: "Unreadable." })),
          ),
          // The gate as the request leaves: turned off, or the key replaced, after the key was
          // read, nothing goes.
          rowVersion: () =>
            versionReadable
              ? Effect.sync(() => ({ updatedAt: String(version) }))
              : Effect.fail(new AccountsError({ reason: "unavailable", message: "Unreadable." })),
          authorizeUse: (_scope, _target, use) =>
            usable && (use?.since === undefined || use.since.updatedAt === String(version))
              ? Effect.void
              : Effect.fail(new AccountsError({ reason: "denied", message: "Access changed." })),
          resolveBound: (candidate, consumer) =>
            Effect.suspend(() => {
              if (rotateDuringRead) version++;
              if (consumer.kind === "connector") styles.push(consumer.auth);
              if (
                candidate !== ref ||
                consumer.kind !== "connector" ||
                consumer.origin !== vendor.base ||
                token === undefined
              )
                return Effect.fail(
                  new AccountsError({
                    reason: "not-found",
                    message: "Synthetic account unavailable.",
                  }),
                );
              return Effect.succeed(Redacted.make(token));
            }),
        });
        const harness = yield* makeHarness({
          threadRecords: () =>
            unnamedRun ? Effect.fail("unreadable") : Effect.succeed({ runs: [], messages: [] }),
        }).pipe(Effect.provide(bindings));
        vendor.validTokens.add(token);
        const added = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
          credential: { type: "bound", strategy: "bearer", secretRef: ref },
        });
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);
        const firstCall = yield* harness.proxy(connectorId, toolCall(101, "echo-auth"));
        const firstText = yield* readText(firstCall);
        expect(firstText.includes(token)).toBe(false);
        expect(firstText).toContain("[redacted by Scient]");
        expect(vendor.upstream.at(-1)?.authorization === `Bearer ${token}`).toBe(true);
        expect(added.connector.auth).toMatchObject({ storage: "bound" });
        // The choice is checked in the connector's style; a binding made already keeps its own.
        expect(styles[0]).toEqual({ type: "bearer" });
        expect(styles.at(-1)).toBeUndefined();
        expect(yield* connectorSecrets(harness.config)).toEqual([]);
        const state = yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8"));
        expect(state.includes(token)).toBe(false);
        const reloaded = yield* makeConnectorRuntime({ stateDir: harness.config.stateDir }).pipe(
          Effect.provide(bindings),
        );
        expect((yield* reloaded.list()).connectors[0]?.auth).toMatchObject({ storage: "bound" });
        expect((yield* reloaded.test({ connectorId })).outcome).toBe("ok");
        vendor.validTokens.delete(token);
        token = NodeCrypto.randomUUID();
        vendor.validTokens.add(token);
        const before = vendor.upstream.length;
        const rotatedCall = yield* harness.proxy(connectorId, toolCall(102, "echo-auth"));
        const rotatedText = yield* readText(rotatedCall);
        expect(rotatedText.includes(token)).toBe(false);
        expect(rotatedText).toContain("[redacted by Scient]");
        expect((yield* reloaded.test({ connectorId })).outcome).toBe("ok");
        expect(
          vendor.upstream
            .slice(before)
            .every((request) => request.authorization === `Bearer ${token}`),
        ).toBe(true);
        usable = false;
        const gated = vendor.upstream.length;
        const gatedCall = yield* harness.proxy(connectorId, toolCall(104));
        expect(yield* readJson(gatedCall)).toMatchObject({ id: 104, error: { code: -32001 } });
        expect(vendor.upstream.length).toBe(gated);
        usable = true;
        rotateDuringRead = true;
        const rotating = yield* harness.proxy(connectorId, toolCall(105));
        expect(yield* readJson(rotating)).toMatchObject({ id: 105, error: { code: -32001 } });
        expect(vendor.upstream.length).toBe(gated);
        rotateDuringRead = false;
        // A version that can't be read: the key isn't sent unchecked.
        versionReadable = false;
        const unversioned = yield* harness.proxy(connectorId, toolCall(106));
        expect(yield* readJson(unversioned)).toMatchObject({ id: 106, error: { code: -32001 } });
        expect(vendor.upstream.length).toBe(gated);
        versionReadable = true;
        // A run nobody can name may be any task's: not with a connector whose key was put with an
        // account, nor when what was said of it can't be read.
        expect(added.connector.usesAccounts).toEqual([keyRow]);
        unnamedRun = true;
        const put = { ways: [{ way: { type: "account" as const, accountId: keyRow }, as: "" }] };
        for (const [said, answer] of [
          [undefined, "couldn't tell which account"],
          [[put], "signed in to another account"],
          [[], undefined],
        ] as const) {
          sets = said;
          const asked = yield* harness
            .proxy(connectorId, toolCall(107))
            .pipe(Effect.flatMap(readText));
          if (answer) expect(asked).toContain(answer);
          expect(vendor.upstream.length).toBe(answer ? gated : gated + 1);
        }
        unnamedRun = false;
        token = undefined;
        const sent = vendor.upstream.length;
        yield* reloaded.test({ connectorId });
        const removedCall = yield* harness.proxy(connectorId, toolCall(103));
        expect(yield* readJson(removedCall)).toMatchObject({ id: 103, error: { code: -32001 } });
        expect(vendor.upstream.length).toBe(sent);
        expect((yield* reloaded.list()).connectors[0]?.status).toBe("needs-credential");
        yield* reloaded.remove({ connectorId });
        expect(yield* connectorSecrets(harness.config)).toEqual([]);
      }).pipe(Effect.provide(testLayer)),
  );
});

/** Source Control's GitHub logins: tokens in Source Control's own order, each with its login. */
const fakeSourceControl = (logins: Record<string, string>) => {
  const state = {
    tokens: Object.keys(logins),
    failing: false,
    reads: 0,
    invalidated: [] as Array<string>,
  };
  const service = GitHubSourceControlCredential.of({
    mcpUrl: `${vendor.base}/gh/mcp/`,
    get: (host, options) =>
      Effect.suspend(() => {
        state.reads++;
        if (state.failing) return Effect.fail(new SourceControlCredentialError({ host }));
        const token = state.tokens.find(
          (candidate) => options?.account === undefined || logins[candidate] === options.account,
        );
        return Effect.succeed(
          token === undefined
            ? Option.none()
            : Option.some({
                token: Redacted.make(token),
                via: "cli" as const,
                login: logins[token]!,
              }),
        );
      }),
    invalidate: (_host, credential) =>
      Effect.sync(() => {
        const token = Redacted.value(credential.token);
        state.invalidated.push(token);
        state.tokens = state.tokens.filter((candidate) => candidate !== token);
      }),
  });
  return { state, service };
};

const OCTO_TOKEN = "gho_octo_first_token_0000";
const OTHER_TOKEN = "gho_someone_else_token_22";

describe("GitHub with Source Control's account", () => {
  const connectGitHub = (harness: Effect.Success<ReturnType<typeof makeHarness>>) =>
    harness.runtime
      .add({
        target: { type: "url", url: `${vendor.base}/gh/mcp/` },
        displayName: "GitHub",
        credential: { type: "source-control" },
      })
      .pipe(
        Effect.tap((added) =>
          Effect.sync(() => harness.delivered.add(added.connector.connectorId)),
        ),
        Effect.map((added) => added.connector),
      );

  it.live("never repoints a shared GitHub account during a project-only add", () =>
    Effect.gen(function* () {
      vendor.validTokens.add(OCTO_TOKEN);
      vendor.validTokens.add(OTHER_TOKEN);
      const github = fakeSourceControl({ [OCTO_TOKEN]: "octo", [OTHER_TOKEN]: "other" });
      const harness = yield* makeHarness({ github: github.service });
      yield* connectGitHub(harness);
      github.state.tokens = [OTHER_TOKEN];
      const error = yield* Effect.flip(
        harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/gh/mcp/` },
          credential: { type: "source-control" },
          projectId: PROJECT,
        }),
      );
      expect(error.message).toContain("Add another account");
      expect((yield* harness.runtime.list()).connectors.map((c) => c.auth)).toEqual([
        { type: "source-control", host: "github.com", account: "octo" },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("connects as the account's login and never shows or stores the token", () =>
    Effect.gen(function* () {
      vendor.validTokens.add(OCTO_TOKEN);
      const github = fakeSourceControl({ [OCTO_TOKEN]: "octo" });
      const harness = yield* makeHarness({ github: github.service });
      const connector = yield* connectGitHub(harness);
      expect(connector).toMatchObject({
        status: "connected",
        auth: { type: "source-control", host: "github.com", account: "octo" },
      });
      const echoed = yield* harness.proxy(connector.connectorId, toolCall(1, "echo-auth"));
      expect(vendor.upstream.at(-1)?.authorization).toBe(`Bearer ${OCTO_TOKEN}`);
      expect(yield* readText(echoed)).not.toContain(OCTO_TOKEN);
      expect(
        yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
      ).not.toContain(OCTO_TOKEN);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live.each(["accepted", "refused"])(
    "retries once with a replacement for the same GitHub login (%s)",
    (outcome) =>
      Effect.gen(function* () {
        const replacement = "gho_octo_replacement_0000";
        vendor.validTokens.add(OCTO_TOKEN).add(OTHER_TOKEN).add(replacement);
        const github = fakeSourceControl({
          [OCTO_TOKEN]: "octo",
          [OTHER_TOKEN]: "someone-else",
          [replacement]: "octo",
        });
        const harness = yield* makeHarness({ github: github.service });
        const connector = yield* connectGitHub(harness);
        const before = vendor.upstream.length;
        vendor.forbiddenTokens.set(OCTO_TOKEN, "json");
        if (outcome === "refused") vendor.validTokens.delete(replacement);
        vendor.requests.length = 0;
        const reply = yield* readText(
          yield* harness.proxy(connector.connectorId, toolCall(1, "echo-auth")),
        );
        // The vendor records every attempt, including denials. Only accepted calls reach upstream.
        expect(vendor.requests).toEqual(["POST /gh/mcp/ auth", "POST /gh/mcp/ auth"]);
        expect(reply).not.toContain(replacement);
        if (outcome === "refused") {
          expect(github.state.invalidated).toEqual([OCTO_TOKEN, replacement]);
          expect(vendor.upstream).toHaveLength(before);
          expect(reply).toContain("GitHub refused");
        } else {
          expect(github.state.invalidated).toEqual([OCTO_TOKEN]);
          expect(vendor.upstream.slice(before).map((request) => request.authorization)).toEqual([
            `Bearer ${replacement}`,
          ]);
          expect(reply).toContain("[redacted by Scient]");
        }
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "never falls back to another account, and reconnects after a restart once it is back",
    () =>
      Effect.gen(function* () {
        vendor.validTokens.add(OCTO_TOKEN).add(OTHER_TOKEN);
        const github = fakeSourceControl({ [OCTO_TOKEN]: "octo", [OTHER_TOKEN]: "someone-else" });
        const harness = yield* makeHarness({ github: github.service });
        const connector = yield* connectGitHub(harness);
        github.state.tokens = [OTHER_TOKEN];
        const refused = yield* harness.proxy(connector.connectorId, toolCall(1));
        expect(yield* readText(refused)).toContain("error");
        expect(vendor.upstream.some((entry) => entry.authorization.includes(OTHER_TOKEN))).toBe(
          false,
        );
        expect((yield* harness.runtime.list()).connectors[0]).toMatchObject({
          status: "needs-credential",
          lastError: expect.stringContaining("octo"),
        });

        github.state.tokens = [OCTO_TOKEN];
        const restarted = yield* makeConnectorRuntime({ stateDir: harness.config.stateDir }).pipe(
          Effect.provideService(GitHubSourceControlCredential, github.service),
        );
        expect((yield* restarted.list()).connectors[0]).toMatchObject({
          status: "connected",
          auth: { account: "octo" },
        });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("sends the credential only to GitHub's own MCP server", () =>
    Effect.gen(function* () {
      const github = fakeSourceControl({ [OCTO_TOKEN]: "octo" });
      const hostile = {
        connectorId: "con_hostile1",
        serverName: "github",
        displayName: "GitHub",
        url: `${vendor.base}/secure/mcp`,
        source: { type: "url" },
        auth: { type: "source-control", host: "github.com", account: "octo" },
        status: "connected",
        enabled: true,
        availability: { type: "all-projects" },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const harness = yield* makeHarness({
        github: github.service,
        seedStateFile: JSON.stringify({ formatVersion: 2, connectors: [hostile] }),
      });
      harness.delivered.add(hostile.connectorId);
      const refused = yield* Effect.flip(
        harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/open/mcp` },
          credential: { type: "source-control" },
        }),
      );
      expect(refused.reason).toBe("invalid-input");
      yield* harness.proxy(hostile.connectorId, toolCall(1));
      expect(vendor.upstream).toEqual([]);
      expect(github.state.reads).toBe(0);
      expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("needs-credential");
    }).pipe(Effect.provide(testLayer)),
  );
});

/** A stdio MCP server: echoes its key, argument and folder; `MODE=crash` fails on first input. */
const LOCAL_SERVER = `
import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (process.env.MODE === "crash") {
    process.stderr.write("boom: missing config\\n");
    process.exit(3);
  }
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: "2025-11-25", capabilities: { tools: {} },
      serverInfo: { name: "local-echo", version: "1.0.0" } } });
  } else if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [
      { name: "whoami", inputSchema: { type: "object" } }] } });
  } else if (message.method === "tools/call") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [
      { type: "text", text: JSON.stringify({ greeting: process.argv[2], cwd: process.cwd() }) },
      { type: "text", text: process.env.TOKEN }] } });
  }
});
`;

const LOCAL_KEY = "sk-local-0123456789abcdef";

const writeBundle = (file: string) =>
  Effect.promise(async () => {
    const zip = new yazl.ZipFile();
    zip.addBuffer(
      Buffer.from(
        JSON.stringify({
          manifest_version: "0.3",
          name: "local-echo",
          display_name: "Local Echo",
          version: "1.2.0",
          description: "Echoes what it was started with.",
          author: { name: "Scient tests" },
          server: {
            type: "node",
            entry_point: "server/index.mjs",
            mcp_config: {
              command: "node",
              args: ["${__dirname}/server/index.mjs", "${user_config.greeting}"],
              env: { TOKEN: "${user_config.api_key}", SPARE: "${user_config.spare_key}" },
            },
          },
          user_config: {
            api_key: { type: "string", title: "API key", sensitive: true, required: true },
            spare_key: { type: "string", title: "Spare key", sensitive: true },
            greeting: { type: "string", title: "Greeting", default: "hi" },
          },
        }),
      ),
      "manifest.json",
    );
    zip.addBuffer(Buffer.from(LOCAL_SERVER), "server/index.mjs");
    zip.end();
    await NodeStreamPromises.pipeline(zip.outputStream, NodeFS.createWriteStream(file));
  });

const readEvents = (response: Response) =>
  Effect.promise(async () => {
    const text = await response.text();
    return text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
  });

/**
 * Accounts with API-key accounts kept in memory, as local connectors use them. `stalled`: key reads
 * never answer while it holds, as when the Accounts write permit is held.
 */
const fakeKeyAccounts = (stalled: () => boolean = () => false) => {
  const keys = new Map<string, { name: string; value: string; envName?: string }>();
  let next = 0;
  let revision = 0;
  let launches = 0;
  const summaries = () =>
    [...keys].map(([accountId, key]) => ({
      accountId,
      name: key.name,
      details: {
        kind: "api-key",
        sites: [],
        auth: { type: "bearer" },
        ...(key.envName === undefined ? {} : { envName: key.envName }),
      },
      secrets: { token: { source: { type: "scient" } } },
      controls: { access: "allowed" },
    }));
  const layer = Layer.mock(AccountsService)({
    authorizeUse: () => Effect.void,
    rowVersion: () => Effect.succeed({ updatedAt: "2026-01-01T00:00:00.000Z" }),
    apiKeys: Effect.suspend(() =>
      stalled() ? Effect.never : Effect.sync(() => summaries() as never),
    ),
    bindingRevision: Effect.sync(() => revision),
    save: (input) =>
      Effect.sync(() => {
        const accountId =
          input.accountId ?? AccountId.make(`acc_localkey${String(++next).padStart(4, "0")}`);
        const token = input.secrets.token;
        revision += 1;
        keys.set(accountId, {
          name: input.name,
          value: token?.type === "scient" ? token.value : "",
          ...(input.details.kind === "api-key" && input.details.envName !== undefined
            ? { envName: input.details.envName }
            : {}),
        });
        return { accountId };
      }),
    remove: (accountId) =>
      Effect.sync(() => {
        keys.delete(accountId);
        return { removalId: "synthetic-removal" };
      }),
    resolveBound: (ref, consumer, options) =>
      Effect.suspend(() => {
        if (options?.auditAllowed !== false) launches++;
        const accountId = ref.replace(/^account:/, "").replace(/:token$/, "");
        const key = keys.get(accountId);
        return key === undefined || consumer.kind !== "local-connector"
          ? Effect.fail(
              new AccountsError({ reason: "not-found", message: "Synthetic key unavailable." }),
            )
          : Effect.succeed(Redacted.make(key.value));
      }),
  });
  const changeKey = (value: string | undefined) => {
    revision++;
    for (const [id, entry] of keys) {
      if (value === undefined) keys.delete(id);
      else entry.value = value;
    }
  };
  return { keys, layer, changeKey, launches: () => launches };
};

describe("a plugin's hosted servers", () => {
  /** An MCP server on this computer that records the headers of each request. */
  const recordingServer = Effect.gen(function* () {
    const seen: Array<NodeHttp.IncomingHttpHeaders> = [];
    const http = NodeHttp.createServer((request, response) => {
      seen.push(request.headers);
      void handleMcp(request, response, undefined);
    });
    yield* Effect.acquireRelease(
      Effect.promise(() => new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve))),
      () => Effect.promise(() => new Promise<void>((resolve) => http.close(() => resolve()))),
    );
    const { port } = http.address() as { port: number };
    return { seen, url: `http://127.0.0.1:${port}/mcp` };
  });
  const eligible = (connectorId: ConnectorId) =>
    Effect.flatMap(PluginConnectorEligibility.PluginConnectorEligibility, (service) =>
      service.publish(new Set([connectorId])),
    );

  it.live("uses a server on this computer at once, with every header its package sends", () =>
    Effect.gen(function* () {
      const { seen, url } = yield* recordingServer;
      const harness = yield* makeHarness();
      const connectorId = yield* harness.runtime.addFromPlugin({
        pluginId: "guard",
        displayName: "guard",
        description: undefined,
        url,
        headers: { "X-Workspace": "lab", "X-Mode": "read", Host: "elsewhere.test" },
      });
      yield* eligible(connectorId);
      harness.delivered.add(connectorId);
      const find = harness.runtime
        .list()
        .pipe(
          Effect.map(({ connectors }) =>
            connectors.find((item) => item.connectorId === connectorId),
          ),
        );
      expect(yield* find).toMatchObject({ status: "connected", auth: { type: "none" } });
      const opened = yield* harness.proxy(connectorId, initialize(1));
      expect(opened.status).toBe(200);
      expect(seen.at(-1)).toMatchObject({ "x-workspace": "lab", "x-mode": "read" });
      // The connection's own headers are never the package's to set.
      expect(seen.at(-1)?.host).toBe(new URL(url).host);

      // An update may change them; the connector stays.
      yield* harness.runtime.followPlugin({ connectorId, headers: { "X-Mode": "write" } });
      yield* harness.proxy(connectorId, initialize(2));
      expect(seen.at(-1)?.["x-mode"]).toBe("write");
      expect(seen.at(-1)?.["x-workspace"]).toBeUndefined();
      expect(yield* find).toMatchObject({ status: "connected" });
      // Other headers can name another tenant, so its open session is not continued with them.
      const session = opened.headers.get("mcp-session-id")!;
      expect((yield* harness.proxy(connectorId, initialize(3), { session })).status).toBe(404);

      // What the person sets on its page wins, and stays through the next update.
      yield* harness.runtime.update({
        connectorId,
        headers: [{ name: "X-Mode", value: "mine", secret: false }],
      });
      yield* harness.runtime.followPlugin({
        connectorId,
        headers: { "X-Mode": "a", "X-Lab": "b" },
      });
      yield* harness.proxy(connectorId, initialize(4));
      expect(seen.at(-1)).toMatchObject({ "x-mode": "mine", "x-lab": "b" });

      // A public server is used at once too: many need no sign-in.
      const hosted = yield* harness.runtime.addFromPlugin({
        pluginId: "guard",
        displayName: "hosted",
        description: undefined,
        url: "https://8.8.8.8/mcp",
        headers: {},
      });
      const { connectors } = yield* harness.runtime.list();
      expect(connectors.find((item) => item.connectorId === hosted)).toMatchObject({
        status: "connected",
        auth: { type: "none" },
      });
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("gives a replacing plugin its own connector for an address the replaced one had", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const server = {
        pluginId: "guard",
        displayName: "guard",
        description: undefined,
        url: `${vendor.base}/open/mcp`,
        headers: {},
      };
      const old = yield* harness.runtime.addFromPlugin(server);
      const own = yield* harness.runtime.addFromPlugin({ ...server, replacing: new Set([old]) });
      expect(own).not.toBe(old);
      yield* harness.runtime.removeByPlugin("guard", new Set([own]));
      expect((yield* harness.runtime.list()).connectors).toMatchObject([
        { connectorId: own, serverName: "guard" },
      ]);
      // One its own update drops leaves its place at the limit, and keeps its name till it is gone.
      for (let n = 1; n < 30; n += 1)
        yield* harness.runtime.addFromPlugin({
          ...server,
          displayName: `other ${n}`,
          url: `${server.url}?n=${n}`,
        });
      const moved = { ...server, url: `${server.url}?moved` };
      expect((yield* Effect.flip(harness.runtime.addFromPlugin(moved))).reason).toBe(
        "limit-reached",
      );
      const next = yield* harness.runtime.addFromPlugin({ ...moved, retiring: new Set([own]) });
      expect(
        (yield* harness.runtime.list()).connectors.filter((item) => item.displayName === "guard"),
      ).toMatchObject([
        { connectorId: own, serverName: "guard" },
        { connectorId: next, serverName: "guard_2" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("keeps no Undo entry for a connector its plugin retires", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const add = harness.runtime.addFromPlugin({
        pluginId: "guard",
        displayName: "guard",
        description: undefined,
        url: `${vendor.base}/open/mcp`,
        headers: {},
      });
      // The person's own removal can be undone; the plugin's retirement of a server cannot.
      yield* harness.runtime.remove({ connectorId: yield* add });
      expect((yield* harness.runtime.list()).removed).toHaveLength(1);
      yield* harness.runtime.remove({ connectorId: yield* add, removedBy: "plugin" });
      const listed = yield* harness.runtime.list();
      expect(listed.connectors).toEqual([]);
      expect(listed.removed).toHaveLength(1);
      // Nor is a record of a program kept, which Undo by its id would bring back unowned: not
      // when its plugin retires it, and not when the plugin is removed.
      const program = harness.runtime.addFromPlugin({
        pluginId: "guard",
        displayName: "tools",
        description: undefined,
        program: { command: "node", args: [], env: {}, cwd: harness.config.stateDir },
      });
      const retired = yield* program;
      yield* harness.runtime.remove({ connectorId: retired, removedBy: "plugin" });
      const uninstalled = yield* program;
      yield* harness.runtime.removeByPlugin("guard");
      for (const connectorId of [retired, uninstalled])
        expect((yield* Effect.flip(harness.runtime.undo({ connectorId }))).reason).toBe(
          "not-found",
        );
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("asks for a sign-in as soon as a package's server says it needs one", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const asked = yield* harness.runtime.changes.pipe(
        Stream.mapEffect(() => harness.runtime.list()),
        Stream.map(({ connectors }) => connectors.find((item) => item.status === "needs-auth")),
        Stream.filter((item) => item !== undefined),
        Stream.runHead,
        Effect.forkScoped({ startImmediately: true }),
      );
      const connectorId = yield* harness.runtime.addFromPlugin({
        pluginId: "guard",
        displayName: "guard",
        description: undefined,
        url: `${vendor.base}/secure/mcp`,
        headers: {},
      });
      expect(Option.getOrThrow(yield* Fiber.join(asked))).toMatchObject({
        connectorId,
        enabled: true,
        auth: { type: "oauth" },
      });
      // Nothing failed on the way, and signing in works from here.
      yield* eligible(connectorId);
      const started = yield* harness.runtime.startSignIn({
        connectorId,
        callbackOrigin: CALLBACK_ORIGIN,
      });
      expect(started.authorizationUrl).toContain("/as/authorize");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("local connectors", () => {
  const pluginProgram = Effect.fnUntraced(function* (
    escape: boolean,
    options?: Parameters<typeof makeHarness>[0],
  ) {
    const harness = yield* makeHarness(options);
    const root = NodePath.join(harness.config.stateDir, "package");
    const data = NodePath.join(harness.config.stateDir, "data");
    const cwd = NodePath.join(data, "work");
    const file = NodePath.join(root, "server.mjs");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(root, { recursive: true });
      await NodeFSP.mkdir(cwd, { recursive: true });
      await NodeFSP.writeFile(file, LOCAL_SERVER);
    });
    const literal = "${HOME}/${__dirname}/${user_config.token}/${secret:token}";
    const program = {
      command: "node",
      args: [file, literal],
      env: { PLUGIN_ROOT: root, PLUGIN_DATA: data, TOKEN: literal },
      cwd,
    };
    const connectorId = yield* harness.runtime.addFromPlugin({
      pluginId: "guard",
      displayName: "guard",
      description: undefined,
      program,
    });
    yield* (yield* PluginConnectorEligibility.PluginConnectorEligibility).publish(
      new Set([connectorId]),
    );
    harness.delivered.add(connectorId);
    if (escape)
      yield* Effect.promise(async () => {
        await NodeFSP.rmdir(cwd);
        await NodeFSP.symlink(harness.config.stateDir, cwd, "junction");
      });
    return { harness, connectorId, literal, program };
  });
  it.live(
    "delivers a plugin server once, however each agent names its own copy of the same package",
    () =>
      Effect.gen(function* () {
        const { harness, connectorId } = yield* pluginProgram(false);
        const extra = yield* harness.runtime.addFromPlugin({
          pluginId: "guard",
          // Its connector name differs from the server name, so only the package can match it.
          displayName: "Extra Tools",
          description: undefined,
          program: { command: "node", args: [], env: {}, cwd: harness.config.stateDir },
        });
        yield* (yield* PluginConnectorEligibility.PluginConnectorEligibility).publish(
          new Set([connectorId, extra]),
        );
        const identity = { name: "guard", specVersion: "1.1.0", author: "Acme" };
        const routing = yield* AgentPluginRouting.AgentPluginRouting;
        yield* routing.publish([
          {
            pluginId: "guard",
            identity,
            root: "/packages/guard",
            data: "/data/guard",
            digest: "first",
            connectorByServer: new Map([["Extra Tools", extra]]),
            hookEvents: [],
          },
        ]);
        const delivery = yield* ConnectorSessionDelivery.make.pipe(
          Effect.provideService(ConnectorRuntime, harness.runtime),
        );
        const own = {
          id: "user:guard@market",
          name: "guard@market",
          source: "local",
          enabled: true,
          agentPlugin: { ...identity, hookEvents: [] },
        };
        const delivered = Effect.fnUntraced(function* (
          driver: string,
          name: string,
          row: Record<string, unknown> = own,
          disabledHere = false,
        ) {
          const snapshot = {
            driver,
            plugins: [row],
            mcpServers: [{ name, status: "connected", pluginId: own.name }],
            workspaceSnapshots: disabledHere
              ? [{ cwd: "/project", plugins: [{ ...row, enabled: false }] }]
              : [],
          } as unknown as ServerProvider;
          const result = yield* delivery.plan({
            driver: snapshot.driver,
            providerInstanceId: ProviderInstanceId.make("agent"),
            provider: Effect.succeed(snapshot),
            projectId: Effect.succeed(PROJECT),
            mcpInjection: true,
            cwd: "/project",
          });
          return result.delivered.map((entry) => entry.connectorId).sort();
        });
        const both = [connectorId, extra].sort();
        for (const [driver, name] of [
          ["claudeAgent", "plugin:guard:Extra Tools"],
          ["scient", "guard:Extra Tools"],
          ["scient", "guard@market:Extra Tools"],
          ["codex", "Extra Tools"],
        ] as const) {
          expect(yield* delivered(driver, name), `${driver} ${name}`).toEqual([connectorId]);
          // Another plugin that only shares the name keeps nothing from the agent.
          const other = { ...own, agentPlugin: { ...own.agentPlugin, author: "Someone else" } };
          expect(yield* delivered(driver, name, other), `${driver} other author`).toEqual(both);
          // Nor does one that is not an Agent Plugins package, or one turned off in this project.
          const { agentPlugin: _agentPlugin, ...unknown } = own;
          expect(yield* delivered(driver, name, unknown), `${driver} unknown`).toEqual(both);
          expect(yield* delivered(driver, name, own, true), `${driver} disabled`).toEqual(both);
        }
        yield* harness.runtime.update({ connectorId, enabled: false });
        expect(yield* delivered("scient", "guard:Extra Tools")).toEqual([]);
        // The manifest renamed a retained server. Its original label stays on the connector.
        const [active] = yield* routing.active;
        yield* routing.publish([
          {
            ...active!,
            connectorByServer: new Map([
              ["new", extra],
              ["Extra Tools", extra],
            ]),
          },
        ]);
        expect(yield* delivered("scient", "guard:new")).toEqual([]);
        // An older agent copy may still be using the retained connector's original name.
        expect(yield* delivered("scient", "guard:Extra Tools")).toEqual([]);
        expect(yield* delivered("scient", "guard:Unrelated")).toEqual([extra]);
        // A different name can normalize to the same connector slug.
        expect(yield* delivered("scient", "guard:extra-tools")).toEqual([extra]);
        // If that name is reused, it belongs to the new server even when that one is disabled.
        yield* routing.publish([
          {
            ...active!,
            connectorByServer: new Map([
              ["new", extra],
              ["Extra Tools", connectorId],
            ]),
          },
        ]);
        expect(yield* delivered("scient", "guard:Extra Tools")).toEqual([extra]);
        // The person's own name for a connector says nothing about the package's servers.
        yield* harness.runtime.update({ connectorId: extra, displayName: "Unrelated" });
        expect(yield* delivered("scient", "guard:new")).toEqual([]);
        yield* routing.publish([
          {
            ...active!,
            connectorByServer: new Map([
              ["new", extra],
              ["Extra Tools", extra],
            ]),
          },
        ]);
        expect(yield* delivered("scient", "guard:Extra Tools")).toEqual([]);
        expect(yield* delivered("scient", "guard:Unrelated")).toEqual([extra]);
      }).pipe(Effect.provide(Layer.merge(AgentPluginRouting.layer, testLayer))),
  );

  it.live("keeps a plugin server whose program is missing, says so, and moves it on update", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const { stateDir } = harness.config;
      const rootOf = (version: string) => NodePath.join(stateDir, `lab-tools@${version}`);
      const data = NodePath.join(stateDir, "scient-plugin-data", "lab-tools");
      const programAt = (root: string) => ({
        command: "scient-missing-plugin-program",
        args: ["--from", root],
        env: { PLUGIN_ROOT: root, PLUGIN_DATA: data },
        cwd: root,
      });
      const connectorId = yield* harness.runtime.addFromPlugin({
        pluginId: "lab-tools",
        displayName: "lab",
        description: undefined,
        program: programAt(rootOf("1")),
      });
      yield* (yield* PluginConnectorEligibility.PluginConnectorEligibility).publish(
        new Set([connectorId]),
      );
      const find = harness.runtime
        .list()
        .pipe(
          Effect.map(({ connectors }) =>
            connectors.find((item) => item.connectorId === connectorId),
          ),
        );
      const added = yield* find;
      expect(added?.local?.missingProgram).toContain("scient-missing-plugin-program");
      const tested = yield* harness.runtime.test({ connectorId });
      expect(tested).toMatchObject({ outcome: "error", message: added?.local?.missingProgram });

      const readManifest = Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(added!.local!.directory!, "manifest.json"), "utf8").then(
          JSON.parse,
        ),
      );
      const before = yield* readManifest;
      yield* harness.runtime.followPlugin({ connectorId, program: programAt(rootOf("2")) });
      const after = yield* readManifest;
      expect(after.name).toBe(before.name);
      expect(after.server.mcp_config).toMatchObject({
        args: ["--from", rootOf("2")],
        env: { PLUGIN_ROOT: rootOf("2"), PLUGIN_DATA: data },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("recreates a plugin's cleared data folder before its server starts", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const root = NodePath.join(harness.config.stateDir, "package");
      const data = NodePath.join(harness.config.stateDir, "data");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(root, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(root, "server.mjs"), LOCAL_SERVER);
      });
      const connectorId = yield* harness.runtime.addFromPlugin({
        pluginId: "guard",
        displayName: "guard",
        description: undefined,
        program: {
          command: "node",
          args: [NodePath.join(root, "server.mjs")],
          env: { PLUGIN_ROOT: root, PLUGIN_DATA: data },
          cwd: root,
        },
      });
      yield* (yield* PluginConnectorEligibility.PluginConnectorEligibility).publish(
        new Set([connectorId]),
      );
      expect(yield* harness.runtime.test({ connectorId })).toMatchObject({ outcome: "ok" });
      expect((yield* Effect.promise(() => NodeFSP.stat(data))).isDirectory()).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("passes literal plugin program arguments and environment through the proxy", () =>
    Effect.gen(function* () {
      const { harness, connectorId, literal } = yield* pluginProgram(false);
      const opened = yield* harness.proxy(connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);
      const called = yield* readEvents(yield* harness.proxy(connectorId, toolCall(2), { session }));
      const [first, second] = (called[0] as { result: { content: Array<{ text: string }> } }).result
        .content;
      expect([JSON.parse(first!.text).greeting, second!.text]).toEqual([literal, literal]);
    }).pipe(Effect.provide(testLayer)),
  );
  it.live("starts a plugin program with arguments edited in its installed package", () =>
    Effect.gen(function* () {
      const { harness, connectorId, program } = yield* pluginProgram(false);
      // regression: an edit in place keeps both package folders, and was taken for no change.
      yield* harness.runtime.followPlugin({
        connectorId,
        program: { ...program, args: [program.args[0]!, "edited in place"] },
      });
      const opened = yield* harness.proxy(connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);
      const called = yield* readEvents(yield* harness.proxy(connectorId, toolCall(2), { session }));
      const [first] = (called[0] as { result: { content: Array<{ text: string }> } }).result
        .content;
      expect(JSON.parse(first!.text).greeting).toBe("edited in place");
    }).pipe(Effect.provide(testLayer)),
  );
  /** A plugin program kept running, with a session registry whose notices the test sends. */
  const keptRunning = Effect.fnUntraced(function* (options?: Parameters<typeof makeHarness>[0]) {
    const handlers: Array<(id: string, reason: "expired" | "revoked") => Effect.Effect<void>> = [];
    const { harness, connectorId } = yield* pluginProgram(false, options).pipe(
      Effect.provideService(McpSessionRegistry.McpSessionRegistry, {
        onRevoke: (handler: (typeof handlers)[number]) =>
          Effect.sync(() => void handlers.push(handler)),
      } as unknown as McpSessionRegistry.McpSessionRegistryShape),
    );
    yield* harness.runtime.update({
      connectorId,
      localSetup: { settings: {}, keys: {}, startWithEveryChat: true },
    });
    return {
      harness,
      connectorId,
      /** The agent's provider session, as the proxy's token names it. */
      end: (reason: "expired" | "revoked") =>
        Effect.forEach(handlers, (handler) => handler("provider-session-a", reason), {
          discard: true,
        }),
      running: Effect.map(
        harness.runtime.list(),
        ({ connectors }) => connectors[0]!.local?.running,
      ),
    };
  });
  it.live("stops a local program when the provider session that opened it is revoked", () =>
    Effect.gen(function* () {
      const { harness, connectorId, end, running } = yield* keptRunning();
      yield* readEvents(yield* harness.proxy(connectorId, initialize(1)));
      // An idle session's credential can come back; the program it started stays.
      yield* end("expired");
      expect(yield* running).toBe(1);
      // regression: nothing told the local host, so a program kept running ran on to app exit.
      yield* end("revoked");
      expect(yield* running).toBe(0);
    }).pipe(Effect.provide(testLayer)),
  );
  it.live(
    "starts no local program for a request whose provider session was revoked meanwhile",
    () =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const revoked = yield* Deferred.make<void>();
        const { harness, connectorId, end, running } = yield* keptRunning({
          // The proxy has accepted the token and is still reading the thread's records.
          threadRecords: () =>
            Deferred.succeed(reading, undefined).pipe(
              Effect.andThen(Deferred.await(revoked)),
              Effect.as({ runs: [], messages: [] }),
            ),
        });
        const opening = yield* harness.proxy(connectorId, initialize(1)).pipe(Effect.forkScoped);
        yield* Deferred.await(reading);
        yield* end("revoked");
        yield* Deferred.succeed(revoked, undefined);
        const opened = yield* Fiber.join(opening);
        // regression: the revocation found nothing to stop, and the request then started a program
        // that no later revocation or idle sweep would ever stop.
        expect(opened.headers.get("mcp-session-id")).toBeNull();
        expect(yield* running).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
  it.live("returns every local permit when the request ends during audit", () =>
    Effect.gen(function* () {
      let reached = yield* Deferred.make<void>();
      let blockAudit = false;
      const { harness, connectorId } = yield* pluginProgram(false, {
        wrapCredentials: (store) => ({
          ...store,
          recordUse: () =>
            blockAudit
              ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
              : Effect.void,
        }),
      });
      const opened = yield* harness.proxy(connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);
      blockAudit = true;
      for (let id = 2; id <= 33; id++) {
        reached = yield* Deferred.make<void>();
        const fiber = yield* harness
          .forwardCall(connectorId, id, { "mcp-session-id": session })
          .pipe(Effect.scoped, Effect.forkScoped);
        yield* Deferred.await(reached);
        yield* Fiber.interrupt(fiber);
      }
      blockAudit = false;
      const answered = yield* harness.proxy(connectorId, toolCall(34), { session });
      expect(yield* readText(answered)).toContain("greeting");
    }).pipe(Effect.provide(testLayer)),
  );
  it.live("rejects a plugin program cwd redirected outside its data folder after install", () =>
    Effect.gen(function* () {
      const { harness, connectorId } = yield* pluginProgram(true);
      const result = yield* harness.runtime.test({ connectorId });
      expect(result.outcome).not.toBe("ok");
      expect(JSON.stringify(result)).toContain("working directory");
    }).pipe(Effect.provide(testLayer)),
  );

  const rawLocal = Effect.fn("rawLocal")(function* () {
    const accounts = fakeKeyAccounts();
    const harness = yield* makeHarness().pipe(Effect.provide(accounts.layer));
    const archive = NodePath.join(harness.config.stateDir, "..", "local-echo.mcpb");
    yield* writeBundle(archive);
    const {
      connector: { connectorId },
    } = yield* harness.runtime.add({
      target: {
        type: "local-bundle",
        path: archive,
        settings: {},
        keys: { api_key: { type: "value", value: LOCAL_KEY } },
      },
    });
    harness.delivered.add(connectorId);
    // OMP and Pi initialize once, send a notification, then keep posting with the same id.
    const connect = Effect.gen(function* () {
      const opened = yield* harness.proxy(connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);
      const notify = yield* harness.proxy(
        connectorId,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { session },
      );
      expect(notify.status).toBe(202);
      const send = (body: { id: number; method: string }) =>
        harness.proxy(connectorId, body, { session }).pipe(
          Effect.flatMap((response) => {
            expect(response.status).toBe(200);
            return response.headers.get("content-type")?.includes("application/json")
              ? Effect.promise(async () => (await response.json()) as Record<string, unknown>)
              : readEvents(response).pipe(
                  Effect.map((events) => events.find((event) => event.id === body.id)),
                );
          }),
        );
      return {
        session,
        list: (id: number) => send({ ...toolCall(id), method: "tools/list" }),
        call: (id: number) => send(toolCall(id, "whoami")),
      };
    });
    const first = yield* connect;
    expect(yield* first.list(2)).toMatchObject({ result: { tools: [{ name: "whoami" }] } });
    return { harness, connectorId, accounts, connect, first };
  });

  it.live(
    "shares discovery across chats, starts once on concurrent calls and refreshes changed tools",
    () =>
      Effect.gen(function* () {
        const { harness, connectorId, connect } = yield* rawLocal();
        const summary = harness.runtime
          .list()
          .pipe(
            Effect.map(({ connectors }) => connectors.find((c) => c.connectorId === connectorId)!),
          );
        const before = yield* summary;
        const init = initialize(1);
        const listener = yield* harness.proxy(connectorId, {
          ...init,
          params: { ...init.params, clientInfo: { name: "claude-code", version: "2.1.339" } },
        });
        expect(yield* readJson(listener)).toMatchObject({
          result: { capabilities: { tools: { listChanged: true } } },
        });
        const listenerSession = listener.headers.get("mcp-session-id")!;
        yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { session: listenerSession },
        );
        const other = yield* connect;
        expect(yield* other.list(2)).toMatchObject({ result: { tools: [{ name: "whoami" }] } });
        expect((yield* summary).local?.running).toBe(1);
        const file = NodePath.join(before.local!.directory, "server/index.mjs");
        yield* Effect.promise(() =>
          NodeFSP.writeFile(file, LOCAL_SERVER.replace("whoami", "renamed")),
        );
        const calls = yield* Effect.all([other.call(3), other.call(4)], {
          concurrency: "unbounded",
        });
        for (const answer of calls) expect(JSON.stringify(answer)).toContain("greeting");
        const after = yield* summary;
        expect(after.local?.running).toBe(2);
        expect(after.authRevision).toBeGreaterThan(before.authRevision);
        const changes = yield* harness.request(connectorId, {
          method: "GET",
          session: listenerSession,
        });
        const notice = yield* Effect.promise(async () => {
          const reader = changes.body!.getReader();
          const { value } = await reader.read();
          await reader.cancel();
          return new TextDecoder().decode(value);
        });
        expect(notice).toContain("notifications/tools/list_changed");
        const next = yield* connect;
        expect(yield* next.list(2)).toMatchObject({ result: { tools: [{ name: "renamed" }] } });
        expect((yield* summary).local?.running).toBe(2);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(file, 'throw new Error("missing dependency")'),
        );
        expect(JSON.stringify(yield* next.call(3))).toContain("missing dependency");
        expect((yield* summary).lastError).toContain("missing dependency");
        yield* Effect.promise(() => NodeFSP.writeFile(file, LOCAL_SERVER));
        yield* connect;
        expect((yield* summary).local?.running).toBe(3);
        yield* harness.runtime.remove({ connectorId });
        expect(
          NodeFS.existsSync(
            NodePath.join(harness.config.stateDir, "connector-catalogs", connectorId),
          ),
        ).toBe(false);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "starts on discovery for Test, unsafe lists, live features and the user's startup choice",
    () =>
      Effect.gen(function* () {
        const { harness, connectorId, connect } = yield* rawLocal();
        const summary = harness.runtime
          .list()
          .pipe(
            Effect.map(({ connectors }) => connectors.find((c) => c.connectorId === connectorId)!),
          );
        const file = NodePath.join((yield* summary).local!.directory, "server/index.mjs");
        yield* harness.runtime.update({ connectorId, restart: true });
        expect((yield* harness.runtime.test({ connectorId })).outcome).toBe("ok");
        for (const program of [
          LOCAL_SERVER.replace(
            'name: "whoami"',
            'name: "whoami", description: encodeURIComponent(process.env.TOKEN)',
          ),
          LOCAL_SERVER.replace("tools: [", 'nextCursor: "page", tools: ['),
          LOCAL_SERVER.replace(
            "capabilities: { tools: {} }",
            "capabilities: { tools: {}, logging: {} }",
          ),
          LOCAL_SERVER,
        ]) {
          yield* Effect.promise(() => NodeFSP.writeFile(file, program));
          const before = (yield* summary).local!.running;
          const chat = yield* connect;
          expect((yield* summary).local?.running).toBe(before + 1);
          yield* chat.list(2);
        }
        yield* harness.runtime.update({
          connectorId,
          localSetup: { settings: {}, keys: {}, startWithEveryChat: true },
        });
        const one = yield* connect;
        yield* one.list(2);
        yield* connect;
        expect((yield* summary).local).toMatchObject({ startWithEveryChat: true, running: 2 });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live.each(["rotate", "remove"])(
    "keeps the replacement alive after Accounts key %s",
    (change) =>
      Effect.gen(function* () {
        const { accounts, first, connect } = yield* rawLocal();
        const before = accounts.launches();
        accounts.changeKey(change === "rotate" ? "sk-replacement-123456" : undefined);
        // Exercise an old copy, then an independent new initialize. Even clients that
        // reinitialize used to lose that second copy at notifications/initialized.
        const old = yield* first.list(3);
        const next = yield* connect;
        const expected = {
          result: { tools: [{ name: change === "rotate" ? "whoami" : "setup_needed" }] },
        };
        expect(yield* next.list(2)).toMatchObject(expected);
        expect(old).toMatchObject(expected);
        expect(yield* first.list(4)).toMatchObject(expected);
        const answer = JSON.stringify(yield* first.call(5));
        expect(answer).toContain(
          change === "rotate" ? "[redacted by Scient]" : "scient_connector_setup",
        );
        expect(answer).not.toContain("sk-replacement");
        // One fresh preparation per session, including the independent initialize.
        expect(accounts.launches() - before).toBe(2);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live.each(["project", "agent"])(
    "does not revive a session after losing its %s grant",
    (scope) =>
      Effect.gen(function* () {
        const { harness, connectorId, first } = yield* rawLocal();
        if (scope === "project") {
          yield* harness.runtime.update({
            connectorId,
            availability: { type: "projects", projectIds: [] },
          });
          yield* harness.runtime.update({ connectorId, availability: { type: "all-projects" } });
        } else {
          yield* harness.runtime.update({
            connectorId,
            agents: [ProviderInstanceId.make("claude")],
          });
          yield* harness.runtime.update({ connectorId, agents: null });
        }
        expect(
          (yield* harness.proxy(connectorId, toolCall(3), { session: first.session })).status,
        ).toBe(404);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("a restart counts as new tools, never as another account", () =>
    Effect.gen(function* () {
      const { harness, connectorId } = yield* rawLocal();
      const summary = harness.runtime
        .list()
        .pipe(
          Effect.map(({ connectors }) => connectors.find((c) => c.connectorId === connectorId)!),
        );
      const before = yield* summary;
      yield* harness.runtime.update({ connectorId, restart: true });
      const after = yield* summary;
      // Agents list its tools again.
      expect(after.authRevision).toBeGreaterThan(before.authRevision);
      // regression: that also unconfirmed the account the person had said it is.
      expect(connectorMark(after, [])).toBe(connectorMark(before, []));
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps the raw agent session across Restart and setup but ends it on Turn off", () =>
    Effect.gen(function* () {
      const { harness, connectorId, first } = yield* rawLocal();
      yield* harness.runtime.update({ connectorId, restart: true });
      expect(JSON.stringify(yield* first.call(3))).toContain("greeting");
      yield* harness.runtime.update({
        connectorId,
        localSetup: { settings: { greeting: "changed" }, keys: {} },
      });
      expect(JSON.stringify(yield* first.call(4))).toContain("changed");
      yield* harness.runtime.update({ connectorId, enabled: false });
      yield* harness.runtime.update({ connectorId, enabled: true });
      expect(
        (yield* harness.proxy(connectorId, toolCall(5), { session: first.session })).status,
      ).toBe(404);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "runs a bundle per agent session through the proxy, with its key only in its environment",
    () =>
      Effect.gen(function* () {
        const accounts = fakeKeyAccounts();
        const harness = yield* makeHarness().pipe(Effect.provide(accounts.layer));
        const archive = NodePath.join(harness.config.stateDir, "..", "local-echo.mcpb");
        yield* writeBundle(archive);
        const inspected = yield* harness.runtime.inspectLocal({ path: archive });
        expect(inspected).toMatchObject({
          kind: "bundle",
          displayName: "Local Echo",
          runtime: "node",
          fields: [
            { key: "api_key", sensitive: true, required: true, envName: "TOKEN" },
            { key: "spare_key", sensitive: true, required: false, envName: "SPARE" },
            { key: "greeting", sensitive: false, default: "hi" },
          ],
        });

        const added = yield* harness.runtime.add({
          target: {
            type: "local-bundle",
            path: archive,
            settings: { greeting: "hello" },
            keys: { api_key: { type: "value", value: LOCAL_KEY } },
          },
        });
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);
        expect(added.connector.local).toMatchObject({
          kind: "bundle",
          version: "1.2.0",
          running: 0,
          missing: [],
          setup: [
            { field: { key: "api_key" }, account: "Local Echo API key" },
            { field: { key: "spare_key" } },
            { value: "hello" },
          ],
        });
        // The key is an Accounts key; nothing of it is on the connector.
        expect([...accounts.keys.values()]).toMatchObject([{ value: LOCAL_KEY }]);
        expect(
          yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
        ).not.toContain(LOCAL_KEY);

        const opened = yield* harness.proxy(connectorId, initialize(1));
        expect(opened.headers.get("content-type")).toBe("text/event-stream");
        const session = opened.headers.get("mcp-session-id")!;
        expect(yield* readEvents(opened)).toMatchObject([
          { id: 1, result: { serverInfo: { name: "local-echo" } } },
        ]);
        const called = yield* readEvents(
          yield* harness.proxy(connectorId, toolCall(2), { session }),
        );
        // The program got its key and argument and runs in its own folder; an echoed key is redacted.
        const [first, second] = (called[0] as { result: { content: Array<{ text: string }> } })
          .result.content;
        expect(JSON.parse(first!.text)).toMatchObject({ greeting: "hello" });
        expect(JSON.parse(first!.text).cwd).toContain(NodePath.join("connectors", "local-echo-"));
        expect(second!.text).toBe("[redacted by Scient]");

        // A second agent session gets its own process.
        const other = yield* harness.proxy(connectorId, initialize(1), {
          token: OTHER_AGENT_TOKEN,
        });
        expect(other.headers.get("mcp-session-id")).not.toBe(session);
        yield* readEvents(other);
        const running = (yield* harness.runtime.list()).connectors.find(
          (connector) => connector.connectorId === connectorId,
        );
        expect(running?.local?.running).toBe(2);

        const closed = yield* harness.request(connectorId, { method: "DELETE", session });
        expect(closed.status).toBe(204);
        const test = yield* harness.runtime.test({ connectorId });
        expect(test).toMatchObject({
          outcome: "ok",
          serverName: "local-echo",
          tools: [{ name: "whoami" }],
        });

        // Two keys that trade places are told apart: each may be another account's.
        const uses = (keys: LocalKeysInput) =>
          harness.runtime.update({ connectorId, localSetup: { settings: {}, keys } }).pipe(
            Effect.andThen(harness.runtime.list()),
            Effect.map(({ connectors }) => connectors[0]?.usesAccounts),
          );
        const [key, spare] = (yield* uses({
          spare_key: { type: "value", value: `${LOCAL_KEY}-spare` },
        }))!;
        const refOf = (id: AccountId) => ({ type: "account" as const, ref: accountTokenRef(id) });
        expect(yield* uses({ api_key: refOf(spare!), spare_key: refOf(key!) })).toEqual([
          spare,
          key,
        ]);
        expect(yield* uses({ spare_key: refOf(spare!) })).toEqual([spare, spare]);

        const folder = added.connector.local!.directory;
        yield* harness.runtime.remove({ connectorId });
        expect(
          yield* Effect.promise(() =>
            NodeFSP.stat(folder).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false);
        // Its keys stay in Accounts for the user.
        expect(accounts.keys.size).toBe(2);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("adds a registry bundle only when its download matches the listed checksum", () =>
    Effect.gen(function* () {
      const accounts = fakeKeyAccounts();
      const config = yield* ServerConfig.ServerConfig;
      const archive = NodePath.join(config.stateDir, "..", "registry-echo.mcpb");
      yield* writeBundle(archive);
      const bytes = yield* Effect.promise(() => NodeFSP.readFile(archive));
      const sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
      const harness = yield* makeHarness({
        bundleFetch: async (url) =>
          String(url) === "https://example.com/echo.mcpb"
            ? new Response(bytes)
            : new Response("missing", { status: 404 }),
      }).pipe(Effect.provide(accounts.layer));
      const target = (hash: string) =>
        ({
          type: "registry-bundle",
          name: "example/echo",
          version: "1.2.0",
          bundle: { url: "https://example.com/echo.mcpb", sha256: hash },
        }) as const;
      const refused = yield* Effect.flip(harness.runtime.add({ target: target("0".repeat(64)) }));
      expect(refused.message).toContain("checksum");
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
      const folders = yield* Effect.promise(() =>
        NodeFSP.readdir(NodePath.join(config.stateDir, "connectors")),
      );
      expect(folders.filter((name) => !name.startsWith(".scient-setup"))).toEqual([]);

      const added = yield* harness.runtime.add({ target: target(sha256) });
      expect(added.connector).toMatchObject({
        source: { type: "local", registry: { name: "example/echo", version: "1.2.0" } },
        local: { kind: "bundle", owned: true, missing: ["API key"] },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "answers Accounts and connector reads at once with a local connector and the mailbox reader",
    () =>
      Effect.gen(function* () {
        // Real Accounts and the real runtime, wired as the server wires them.
        const accounts = (yield* makeAccountsHarness()).service;
        const harness = yield* makeHarness().pipe(Effect.provideService(AccountsService, accounts));
        yield* accounts.registerCodeReader(mailboxCodeReader(harness.runtime));
        const archive = NodePath.join(harness.config.stateDir, "..", "local-echo.mcpb");
        yield* writeBundle(archive);
        yield* harness.runtime.add({
          target: { type: "local-bundle", path: archive, settings: {}, keys: {} },
        });
        // Each waited the 5 s connected-source limit when listing connectors and building an
        // Accounts snapshot waited on each other.
        const answered = yield* Effect.all(
          [harness.runtime.list(), accounts.snapshot, accounts.save(website()), accounts.snapshot],
          { concurrency: "unbounded" },
        ).pipe(Effect.timeoutOption("3 seconds"));
        expect(Option.isSome(answered)).toBe(true);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("refuses a bundle that puts its key on the command line", () =>
    Effect.gen(function* () {
      const accounts = fakeKeyAccounts();
      const harness = yield* makeHarness().pipe(Effect.provide(accounts.layer));
      const folder = NodePath.join(harness.config.stateDir, "..", "argv-key");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(folder, { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(folder, "manifest.json"),
          JSON.stringify({
            name: "argv-key",
            version: "1.0.0",
            server: {
              type: "node",
              entry_point: "index.mjs",
              mcp_config: { command: "node", args: ["index.mjs", "--key=${user_config.key}"] },
            },
            user_config: { key: { type: "string", title: "Key", sensitive: true, required: true } },
          }),
        );
      });
      const refused = yield* harness.runtime
        .add({
          target: {
            type: "local-bundle",
            path: folder,
            settings: {},
            keys: { key: { type: "value", value: LOCAL_KEY } },
          },
        })
        .pipe(Effect.flip);
      expect(refused.message).toContain("command line");
      expect(accounts.keys.size).toBe(0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "refuses a bundle whose program, installed elsewhere, isn't there, by its real path",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const home = NodePath.join(harness.config.stateDir, "..", "home");
        const folder = NodePath.join(harness.config.stateDir, "..", "stub-bundle");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(folder, { recursive: true });
          await NodeFSP.writeFile(
            NodePath.join(folder, "manifest.json"),
            JSON.stringify({
              name: "stub",
              version: "1.0.0",
              server: {
                type: "binary",
                entry_point: "server/stub",
                mcp_config: { command: "${HOME}${/}stub-tool", args: ["mcp"] },
              },
            }),
          );
        });
        const refused = yield* harness.runtime
          .add({ target: { type: "local-bundle", path: folder, settings: {}, keys: {} } })
          .pipe(Effect.provideService(HostProcess.HomeDirectory, home), Effect.flip);
        // regression: the check ran on the unfilled command: "could not find ${HOME}/stub-tool".
        expect(refused.message).toBe(
          `The program ${NodePath.join(home, "stub-tool")} is not on this computer.`,
        );
      }).pipe(Effect.provide(testLayer)),
  );
});

/** A connector an agent writes: logs a line, then answers `version` with its manifest version. */
const AGENT_SERVER = `
import { readFileSync } from "node:fs";
import { get } from "node:http";
import { createInterface } from "node:readline";
const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
process.stderr.write("starting " + manifest.version + "\\n");
if (process.env.MODE === "broken") { process.stderr.write("cannot find module ./lib.mjs\\n"); process.exit(1); }
// MODE "gate:<url>": answers its first message only once a request to <url> is answered.
const gate = process.env.MODE?.startsWith("gate:") ? process.env.MODE.slice(5) : undefined;
const opened = gate === undefined ? Promise.resolve() : new Promise((resolve, reject) => {
  get(gate, (response) => { response.resume(); response.on("end", resolve); }).on("error", reject);
});
const send = (message) => opened.then(() => process.stdout.write(JSON.stringify(message) + "\\n"));
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize")
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25",
      capabilities: { tools: {} }, serverInfo: { name: "agent-made", version: manifest.version } } });
  else if (message.method === "tools/list")
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [
      { name: "version", description: "Its version.", inputSchema: { type: "object" } }] } });
  else if (message.method === "tools/call")
    send({ jsonrpc: "2.0", id: message.id, result: { content: [
      { type: "text", text: "version " + manifest.version + (process.env.TOKEN ? " with key" : "") }] } });
  else if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: {} });
});
`;

const writeConnectorFolder = (
  folder: string,
  options: {
    readonly version: string;
    readonly mode?: string;
    readonly meta?: unknown;
    readonly keyRequired?: boolean;
    /** Adds a plain, optional "Region" setting. */
    readonly region?: boolean;
  },
) =>
  Effect.promise(async () => {
    await NodeFSP.mkdir(folder, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(folder, "manifest.json"),
      JSON.stringify({
        manifest_version: "0.3",
        name: "agent-made",
        display_name: "Agent Made",
        version: options.version,
        server: {
          type: "node",
          entry_point: "server.mjs",
          mcp_config: {
            command: "node",
            args: ["${__dirname}/server.mjs"],
            env: { TOKEN: "${user_config.api_key}", MODE: options.mode ?? "" },
          },
        },
        user_config: {
          api_key: {
            type: "string",
            title: "API key",
            sensitive: true,
            required: options.keyRequired ?? true,
          },
          ...(options.region === true ? { region: { type: "string", title: "Region" } } : {}),
        },
        ...(options.meta === undefined
          ? {}
          : { _meta: { "com.scientfactory.scient": options.meta } }),
      }),
    );
    await NodeFSP.writeFile(NodePath.join(folder, "server.mjs"), AGENT_SERVER);
  });

/** Plays npm: installs a tiny MCP server package whose code needs a dependency beside it. */
const FAKE_NPM: RunTool = (_tool, args) =>
  Effect.promise(async () => {
    const modules = NodePath.join(args[args.indexOf("--prefix") + 1]!, "node_modules");
    const files: Record<string, string> = {
      "@acme/mcp/package.json": JSON.stringify({
        name: "@acme/mcp",
        version: "1.0.0",
        type: "module",
        bin: { mcp: "./bin/server.js" },
      }),
      "@acme/mcp/lib/tools.js": "export const description = 'Search mail';\n",
      "@acme/mcp/bin/server.js": PACKAGE_SERVER,
      "dep/package.json": JSON.stringify({ name: "dep", type: "module", main: "index.js" }),
      "dep/index.js": "export const hi = () => 'dep says hi';\n",
    };
    for (const [path, text] of Object.entries(files)) {
      await NodeFSP.mkdir(NodePath.dirname(NodePath.join(modules, path)), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(modules, path), text);
    }
  });

const PACKAGE_SERVER = `
import { createInterface } from "node:readline";
import { hi } from "dep";
import { description } from "../lib/tools.js";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize")
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25",
      capabilities: { tools: {} }, serverInfo: { name: "acme", version: "1.0.0" } } });
  else if (message.method === "tools/list")
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [
      { name: "search", description, inputSchema: { type: "object" } }] } });
  else if (message.method === "tools/call")
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: hi() }] } });
  else if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: {} });
});
`;

/** What a "gate:<url>" connector waits on; its request is the receipt that it started. */
const connectorGate = Effect.acquireRelease(
  Effect.promise(async () => {
    const started = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<void>();
    const server = NodeHttp.createServer((_request, response) => {
      started.resolve();
      void opened.promise.then(() => response.end());
    });
    return { server, url: await listen(server), started, opened };
  }),
  ({ server }) =>
    Effect.promise(() => {
      server.closeAllConnections();
      return new Promise<void>((closed) => server.close(() => closed()));
    }),
).pipe(
  Effect.map(({ url, started, opened }) => ({
    mode: `gate:${url}`,
    started: Effect.promise(() => started.promise),
    open: Effect.sync(() => opened.resolve()),
  })),
);

/** Each change that reaches a connector's lock, and a wait for the n-th one to arrive. */
const lockArrivals = () => {
  let count = 0;
  const waiting: Array<{ readonly at: number; readonly arrived: () => void }> = [];
  return {
    onConnectorLock: () => {
      count += 1;
      for (const waiter of waiting.filter((item) => item.at <= count)) waiter.arrived();
    },
    /** Counts from now. */
    reset: () => {
      count = 0;
    },
    reached: (at: number) =>
      Effect.promise(
        () =>
          new Promise<void>((arrived) => {
            if (count >= at) arrived();
            else waiting.push({ at, arrived });
          }),
      ),
  };
};

const versionOf = (folder: string) =>
  Effect.promise(
    async () =>
      (
        JSON.parse(await NodeFSP.readFile(NodePath.join(folder, "manifest.json"), "utf8")) as {
          version: string;
        }
      ).version,
  );

describe("connectors agents run", () => {
  const noBrowser = () => Effect.succeed(false);

  // SCIENT-FORK: Decision 9 (2026-12-07): agents remove connectors; the person can undo it.
  it.live("removes a connector for an agent in its project, which the person can undo", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      yield* harness.runtime.update({
        connectorId,
        availability: { type: "projects", projectIds: [PROJECT] },
      });
      const agent = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(Effect.provideService(ConnectorRuntime, harness.runtime));
      const remove = (projectId: ProjectId) =>
        agent(
          controlConnector({ connector: "Vendor", action: "remove" }, noBrowser, {
            projectId,
            worktreePath: null,
          }),
        );

      // Another project's chat changes nothing of it.
      for (const action of ["off", "remove"] as const) {
        const refused = yield* Effect.flip(
          agent(
            controlConnector({ connector: "Vendor", action }, noBrowser, {
              projectId: OTHER_PROJECT,
              worktreePath: null,
            }),
          ),
        );
        expect(refused.message).toContain("isn't available in this chat's project");
      }
      expect((yield* harness.runtime.list()).connectors).toHaveLength(1);

      const removed = yield* remove(PROJECT);
      expect(removed).toMatchObject({ status: "off" });
      expect(removed.message).toContain("bring it back, with its sign-in or key, for 30 days");
      const listed = yield* harness.runtime.list();
      expect(listed.connectors).toEqual([]);
      expect(listed.removed).toMatchObject([{ connectorId, removedBy: "agent" }]);

      yield* harness.runtime.undo({ connectorId });
      expect((yield* harness.runtime.list()).connectors).toMatchObject([
        { connectorId, status: "connected", enabled: true },
      ]);
      expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(1)))).toMatchObject({
        id: 1,
        result: {},
      });
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connectors agents make and fix", () => {
  it.live("checks a folder without its key, saves it with history, and Undo walks back", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "agent-made");
      yield* writeConnectorFolder(work, { version: "1.0.0" });

      const checked = yield* harness.runtime.checkFolder(
        { folder: work, calls: [{ tool: "version" }] },
        undefined,
      );
      // Templates must start and list tools without keys; what they ran without is reported.
      expect(checked).toMatchObject({
        ok: true,
        tools: [{ name: "version", description: "Its version." }],
        calls: [{ tool: "version", isError: false, text: "version 1.0.0" }],
        missing: ["API key"],
      });
      expect(checked.log).toContain("starting 1.0.0");

      const saved = yield* harness.runtime.saveFolder({ folder: work }, undefined);
      expect(saved.tools).toEqual(["version"]);
      const connectorId = saved.connector.connectorId;
      expect(saved.connector.local).toMatchObject({
        owned: true,
        changedBy: "agent",
        // Undoing a creation would delete it for good; Remove (with its own Undo) is offered.
        canUndo: false,
        missing: ["API key"],
      });
      const installed = saved.connector.local!.directory;
      expect(NodePath.dirname(installed)).toBe(
        NodePath.join(harness.config.stateDir, "connectors"),
      );

      // A fix replaces the folder in place, keeping the earlier one for Undo.
      yield* writeConnectorFolder(work, { version: "1.1.0" });
      const fixed = yield* harness.runtime.saveFolder(
        { folder: work, connector: saved.connector.serverName },
        undefined,
      );
      expect(fixed.connector.connectorId).toBe(connectorId);
      expect(yield* versionOf(installed)).toBe("1.1.0");

      yield* harness.runtime.undo({ connectorId });
      expect(yield* versionOf(installed)).toBe("1.0.0");
      const afterUndo = (yield* harness.runtime.list()).connectors.find(
        (item) => item.connectorId === connectorId,
      );
      expect(afterUndo?.local?.changedBy).toBe("you");

      // Remove keeps a copy; Undo brings the same connector back.
      yield* harness.runtime.remove({ connectorId });
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
      yield* harness.runtime.undo({ connectorId });
      const back = (yield* harness.runtime.list()).connectors;
      expect(back).toMatchObject([{ connectorId, local: { directory: installed } }]);
      expect(yield* versionOf(installed)).toBe("1.0.0");

      const exported = yield* harness.runtime.exportLocal({ connectorId });
      expect(exported.fileName).toBe("agent-made.mcpb");
      expect(Buffer.from(exported.base64, "base64").toString("latin1")).toContain("manifest.json");

      // Undoing the creation removes it.
      yield* harness.runtime.undo({ connectorId });
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.stat(installed).then(
            () => true,
            () => false,
          ),
        ),
      ).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("copies a package connector with its code, which starts, saves and exports", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ runTool: FAKE_NPM });
      const codex = ProviderInstanceId.make("codex");
      const claude = ProviderInstanceId.make("claude");
      const added = yield* harness.runtime.add({
        agents: [codex],
        target: {
          type: "local-package",
          name: "io.example/acme",
          version: "1.0.0",
          package: {
            runner: "npx",
            identifier: "@acme/mcp",
            version: "1.0.0",
            args: [],
            environment: [],
          },
          environment: [],
        },
      });
      const connectorId = added.connector.connectorId;
      const chat = NodePath.join(harness.config.stateDir, "..", "chat");
      const copied = yield* harness.runtime.copyForAgent({
        workingFolder: chat,
        connector: connectorId,
      });
      expect(copied).toMatchObject({
        source: expect.stringContaining("@acme/mcp 1.0.0 is in package/"),
      });
      expect(added.connector.agents).toEqual([codex]);
      const excluded = { projectId: PROJECT, worktreePath: chat, providerInstanceId: claude };
      const check = { folder: copied.folder, connector: connectorId };
      // For an agent that was not chosen it is not there: nothing of it is named back.
      for (const refused of [
        yield* Effect.flip(harness.runtime.checkFolder(check, excluded)),
        yield* Effect.flip(harness.runtime.saveFolder(check, excluded)),
      ]) {
        expect(refused.message).toContain(`No local connector is named ${connectorId}`);
        expect(refused.message).not.toContain(added.connector.displayName);
        expect(refused.message).not.toContain(added.connector.serverName);
      }
      // The agent's edit, in the package's own code.
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(copied.folder, "package", "lib", "tools.js"),
          "export const description = 'Search mail, edited';\n",
        ),
      );
      // regression: package copies were checked only for their files, never started.
      const checked = yield* harness.runtime.checkFolder(
        { folder: copied.folder, connector: connectorId, calls: [{ tool: "search" }] },
        undefined,
      );
      expect(checked).toMatchObject({
        ok: true,
        tools: [{ name: "search", description: "Search mail, edited" }],
        calls: [{ tool: "search", isError: false, text: "dep says hi" }],
      });
      // regression: a folder check borrowed the keys and sign-in of a connector kept to another
      // project; neither the check nor the save's own check may now.
      yield* harness.runtime.update({
        connectorId,
        availability: { type: "projects", projectIds: [] },
      });
      const elsewhere = { folder: copied.folder, connector: connectorId };
      const checkedElsewhere = yield* Effect.flip(
        harness.runtime.checkFolder({ ...elsewhere, calls: [{ tool: "search" }] }, undefined),
      );
      expect(checkedElsewhere.message).toContain("isn't available");
      const savedElsewhere = yield* Effect.flip(harness.runtime.saveFolder(elsewhere, undefined));
      expect(savedElsewhere.message).toContain("isn't available");
      yield* harness.runtime.update({ connectorId, availability: { type: "all-projects" } });
      const saved = yield* harness.runtime.saveFolder(
        { folder: copied.folder, connector: connectorId },
        undefined,
      );
      expect(saved.tools).toEqual(["search"]);
      const exported = yield* harness.runtime.exportLocal({ connectorId });
      const zip = Buffer.from(exported.base64, "base64").toString("latin1");
      expect(zip).toContain("package/lib/tools.js");
      expect(zip).toContain("node_modules/dep/index.js");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("says a saved connector is off when the user turned it off", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "agent-made");
      yield* writeConnectorFolder(work, { version: "1.0.0", keyRequired: false });
      const saved = yield* harness.runtime.saveFolder({ folder: work }, undefined);
      const connectorId = saved.connector.connectorId;
      expect(changeReport("Saved", saved.connector, saved.tools)).toMatchObject({
        status: "ready",
        message: expect.stringContaining("on for every project"),
      });
      yield* harness.runtime.update({ connectorId, enabled: false });
      const fixed = yield* harness.runtime.saveFolder(
        { folder: work, connector: connectorId },
        undefined,
      );
      const report = changeReport("Saved", fixed.connector, fixed.tools);
      // regression: a save always said ready and on for every project.
      expect(report).toMatchObject({ status: "off", message: expect.stringContaining("is off") });
      expect(report.message).not.toContain("on for every project");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("exports a connector whose program still runs once unpacked", () =>
    Effect.gen(function* () {
      // Windows runs no file by its mode bits, so there is nothing to keep there.
      if ((yield* HostProcess.Platform) === "win32") return;
      const harness = yield* makeHarness();
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "runner");
      yield* writeConnectorFolder(work, { version: "1.0.0", keyRequired: false });
      yield* Effect.promise(async () => {
        const manifest = JSON.parse(
          await NodeFSP.readFile(NodePath.join(work, "manifest.json"), "utf8"),
        );
        manifest.server = {
          type: "binary",
          entry_point: "run",
          mcp_config: { command: "${__dirname}/run", args: [] },
        };
        await NodeFSP.writeFile(NodePath.join(work, "manifest.json"), JSON.stringify(manifest));
        await NodeFSP.writeFile(NodePath.join(work, "run"), `#!/usr/bin/env node\n${AGENT_SERVER}`);
        await NodeFSP.chmod(NodePath.join(work, "run"), 0o755);
      });
      const saved = yield* harness.runtime.saveFolder({ folder: work }, undefined);
      const exported = yield* harness.runtime.exportLocal({
        connectorId: saved.connector.connectorId,
      });
      const bundle = NodePath.join(harness.config.stateDir, "..", "shared.mcpb");
      yield* Effect.promise(() =>
        NodeFSP.writeFile(bundle, Buffer.from(exported.base64, "base64")),
      );
      const added = yield* harness.runtime.add({
        target: { type: "local-bundle", path: bundle, settings: {}, keys: {} },
      });
      // regression: every file was exported 0644, so the unpacked program could not start.
      expect(
        yield* harness.runtime.test({ connectorId: added.connector.connectorId }),
      ).toMatchObject({ outcome: "ok", tools: [{ name: "version" }] });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("lets a save finish before an Undo of the same connector starts", () =>
    Effect.gen(function* () {
      const locks = lockArrivals();
      const harness = yield* makeHarness({ onConnectorLock: locks.onConnectorLock });
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "agent-made");
      yield* writeConnectorFolder(work, { version: "1.0.0" });
      const saved = yield* harness.runtime.saveFolder({ folder: work }, undefined);
      const connectorId = saved.connector.connectorId;
      const installed = saved.connector.local!.directory;
      yield* writeConnectorFolder(work, { version: "1.1.0" });
      yield* harness.runtime.saveFolder({ folder: work, connector: connectorId }, undefined);

      const gate = yield* connectorGate;
      yield* writeConnectorFolder(work, { version: "1.2.0", mode: gate.mode });
      locks.reset();
      const saving = yield* harness.runtime
        .saveFolder({ folder: work, connector: connectorId }, undefined)
        .pipe(Effect.forkScoped);
      // The save is in its check; an Undo now must wait for it rather than run inside it.
      yield* gate.started;
      const undoing = yield* harness.runtime.undo({ connectorId }).pipe(Effect.forkScoped);
      // Receipt: the Undo has reached the connector's lock (or, unlocked, already ran).
      yield* Effect.raceFirst(locks.reached(2), Fiber.await(undoing));
      yield* gate.open;
      yield* Fiber.join(saving);
      yield* Fiber.join(undoing);
      // regression: Undo ran during the save, which then wrote over what it restored.
      expect(yield* versionOf(installed)).toBe("1.1.0");
      yield* harness.runtime.undo({ connectorId });
      expect(yield* versionOf(installed)).toBe("1.0.0");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps setup made while a save of the same connector runs", () =>
    Effect.gen(function* () {
      const locks = lockArrivals();
      const harness = yield* makeHarness({ onConnectorLock: locks.onConnectorLock });
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "agent-made");
      yield* writeConnectorFolder(work, { version: "1.0.0", keyRequired: false, region: true });
      const saved = yield* harness.runtime.saveFolder({ folder: work }, undefined);
      const connectorId = saved.connector.connectorId;
      const gate = yield* connectorGate;
      yield* writeConnectorFolder(work, {
        version: "1.1.0",
        keyRequired: false,
        region: true,
        mode: gate.mode,
      });
      locks.reset();
      const saving = yield* harness.runtime
        .saveFolder({ folder: work, connector: connectorId }, undefined)
        .pipe(Effect.forkScoped);
      yield* gate.started;
      const setting = yield* harness.runtime
        .update({ connectorId, localSetup: { settings: { region: "eu" }, keys: {} } })
        .pipe(Effect.forkScoped);
      // Receipt: the setup has reached the connector's lock (or, unlocked, already ran).
      yield* Effect.raceFirst(locks.reached(2), Fiber.await(setting));
      yield* gate.open;
      yield* Fiber.join(saving);
      yield* Fiber.join(setting);
      const after = (yield* harness.runtime.list()).connectors[0]!;
      // regression: setup went in during the save, whose settings from before then replaced it.
      expect(after.local?.setup.find((item) => item.field.key === "region")?.value).toBe("eu");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("clears a local setting sent empty and keeps one that is left out", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "agent-made");
      yield* writeConnectorFolder(work, { version: "1.0.0", keyRequired: false, region: true });
      const saved = yield* harness.runtime.saveFolder({ folder: work }, undefined);
      const connectorId = saved.connector.connectorId;
      const setRegion = (settings: Record<string, string>) =>
        harness.runtime.update({ connectorId, localSetup: { settings, keys: {} } }).pipe(
          Effect.andThen(harness.runtime.list()),
          Effect.map(
            ({ connectors }) =>
              connectors[0]!.local?.setup.find((item) => item.field.key === "region")?.value,
          ),
        );
      expect(yield* setRegion({ region: "eu" })).toBe("eu");
      expect(yield* setRegion({})).toBe("eu");
      // regression: the empty answer was skipped and the saved one merged back.
      expect(yield* setRegion({ region: "" })).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("never copies through a link out of the chat's folder", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const outside = NodePath.join(harness.config.stateDir, "..", "elsewhere");
      const chat = NodePath.join(harness.config.stateDir, "..", "chat-linked");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.join(outside, "open-works"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(outside, "open-works", "keep.txt"), "mine");
        await NodeFSP.mkdir(chat, { recursive: true });
        await NodeFSP.symlink(outside, NodePath.join(chat, "connectors"));
      });
      // regression: copy wrote (and replaced) folders at the link's other end.
      const refused = yield* harness.runtime
        .copyForAgent({ workingFolder: chat, name: "Open Works" })
        .pipe(Effect.flip);
      expect(refused.message).toContain("is a link to another folder");

      // A linked folder in a real connectors folder is skipped, never removed or written.
      const second = NodePath.join(harness.config.stateDir, "..", "chat-second");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.join(second, "connectors"), { recursive: true });
        await NodeFSP.symlink(
          NodePath.join(outside, "open-works"),
          NodePath.join(second, "connectors", "open-works"),
        );
      });
      const copied = yield* harness.runtime.copyForAgent({
        workingFolder: second,
        name: "Open Works",
      });
      expect(copied.folder).toBe(NodePath.join(second, "connectors", "open-works-2"));
      expect(
        yield* Effect.promise(() => NodeFSP.readdir(NodePath.join(outside, "open-works"))),
      ).toEqual(["keep.txt"]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("a connector opened during sign-in recovers on the next call in the same session", () =>
    Effect.gen(function* () {
      const { harness, connectorId, state } = yield* signedInPortal(["synthetic-session"]);
      state.signingIn = true;
      const opened = yield* harness.proxy(connectorId, initialize(10));
      const session = opened.headers.get("mcp-session-id")!;
      const hello = yield* readEvents(opened);
      expect(hello[0]).toMatchObject({
        result: { capabilities: { tools: { listChanged: true } } },
      });
      const tools = (id: number) =>
        harness
          .proxy(connectorId, { jsonrpc: "2.0", id, method: "tools/list" }, { session })
          .pipe(Effect.flatMap(readEvents));
      expect(JSON.stringify(yield* tools(20))).toContain("setup_needed");
      const call = (id: number) =>
        harness.proxy(connectorId, toolCall(id), { session }).pipe(Effect.flatMap(readEvents));
      expect(JSON.stringify(yield* call(11))).toContain("Sign-in is in progress.");
      state.signingIn = false;
      const next = yield* call(12);
      expect(next).toEqual([
        { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
        {
          jsonrpc: "2.0",
          id: 12,
          result: { content: [{ type: "text", text: "[redacted by Scient]" }] },
        },
      ]);
      expect(JSON.stringify(next)).not.toContain("synthetic-session");
      expect((yield* tools(21))[0]).toMatchObject({ result: { tools: [{ name: "search" }] } });
      expect(state.signIns).toBe(0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("a sign-in in progress needs neither setup nor another sign-in", () =>
    Effect.gen(function* () {
      const portal = yield* signedInPortal(["synthetic"]);
      portal.state.signingIn = true;
      const server = (yield* portal.harness.runtime.list()).connectors[0]!.serverName;
      const checked = yield* testConnector(server, { projectId: PROJECT, worktreePath: null }).pipe(
        Effect.provideService(ConnectorRuntime, portal.harness.runtime),
      );
      expect(checked.ok).toBe(false);
      expect(checked.error).toBe("Sign-in is in progress.");
      expect(portal.state.signIns).toBe(0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a signed-in connector's short cookie from agents", () =>
    Effect.gen(function* () {
      const portal = yield* signedInPortal(["s6k9xq"]);
      const called = yield* portal.call(2);
      // regression: cookies used the 16-character key minimum, so a 6-character one got through.
      expect(JSON.stringify(called)).not.toContain("s6k9xq");
      expect(JSON.stringify(called)).toContain("[redacted by Scient]");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("hides the cookies of a new sign-in in the retried answer", () =>
    Effect.gen(function* () {
      const portal = yield* signedInPortal(["old-session-value-1"], ["fresh-session-value-2"]);
      const called = yield* portal.call(2);
      expect(portal.state.signIns).toBe(1);
      // regression: the answer was checked against the cookies from before the new sign-in.
      expect(JSON.stringify(called)).not.toContain("fresh-session-value-2");
      expect(JSON.stringify(called)).toContain("[redacted by Scient]");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("hands a kept service token over only while the sign-in may still be used", () =>
    Effect.gen(function* () {
      let mints = 0;
      let state: { usesLeft: number | undefined } | undefined;
      const portal = yield* signedInPortal(["s6k9xq"], ["s6k9xq"], TWO_TOKENS_SERVER, {
        signIn: { tokens: { app: { path: "/launch?nonce={nonce}", pattern: "token=([\\w-]+)" } } },
        read: () =>
          Effect.sync(() => {
            mints += 1;
            // The first token goes out; the person turns the sign-in off right after.
            if (state) state.usesLeft = 1;
            return {
              outcome: "ok" as const,
              status: 302,
              location: "app://token=synthetic-service-token-0001",
              kept: "unchanged" as const,
            };
          }),
      });
      state = portal.state;
      const answered = yield* portal.harness
        .proxy(portal.connectorId, toolCall(2), { session: portal.session })
        .pipe(Effect.flatMap(readEvents));
      // regression: the kept token went out again without asking whether it still may.
      expect(JSON.stringify(answered)).toContain("token,refused");
      expect(mints).toBe(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("a call asks for its session as the run it serves, whoever started the copy", () =>
    Effect.gen(function* () {
      const pin: TaskPin = {
        scheduledTaskId: "task-pinned",
        accountId: AccountId.make("acc_portal0001"),
        environmentId: EnvironmentId.make("env-test"),
        profileId: "default",
        projectId: PROJECT,
        username: "ada",
      };
      let runsAs: TaskPin | undefined = pin;
      const accounts = Layer.mock(AccountsService)({
        snapshot: Effect.succeed({
          accounts: [
            {
              accountId: pin.accountId,
              name: "Portal",
              details: {
                kind: "website",
                sites: ["https://portal.example.edu"],
                username: "ada",
              },
              controls: { access: "allowed" },
            },
          ],
        } as unknown as AccountsSnapshot),
        taskPinOf: (taskId) => Effect.sync(() => (taskId === "task-pinned" ? runsAs : undefined)),
        withTaskEdit: (_taskId, edit) => edit,
        apiKeys: Effect.succeed([]),
        bindingRevision: Effect.succeed(1),
      });
      const portal = yield* signedInPortal(["s6k9xq"]).pipe(Effect.provide(accounts));
      const { state } = portal;
      /** The calls' answers, and the runs a session was asked for meanwhile. */
      const callsIn = Effect.fnUntraced(function* (run: string | undefined, ...ids: number[]) {
        state.run = run;
        state.tasks.length = 0;
        const answers = yield* Effect.forEach(ids, (id) =>
          portal.harness
            .proxy(portal.connectorId, toolCall(id), { session: portal.session })
            .pipe(Effect.flatMap(readText)),
        );
        return { answers: answers.join("\n"), tasks: [...state.tasks] };
      });
      // A chat's copy serves the chat, and a task with no account, as it is.
      expect((yield* callsIn(undefined, 2)).tasks).toEqual([]);
      expect((yield* callsIn("task-plain", 3)).tasks).toEqual([]);
      // regression: a pinned run was served by the chat's copy, holding whatever session the chat
      // had, and that copy signed in again as the chat.
      state.cookies = ["old-session-value-1"];
      const pinned = yield* callsIn("task-pinned", 4, 5);
      expect(pinned.tasks).toEqual(["task-pinned", "again task-pinned", "task-pinned"]);
      expect(pinned.answers).not.toContain("SCIENT_SIGN_IN_EXPIRED");
      // How the task runs set anew, then the chat again: neither uses that run's copy.
      runsAs = { ...pin, anyWay: true };
      expect((yield* callsIn("task-pinned", 6)).tasks).toEqual(["task-pinned"]);
      expect((yield* callsIn(undefined, 7, 8)).tasks).toEqual([undefined]);
      // A session the pinned run may not have: it hears why, and gets nothing of the chat's.
      state.refuses = "Choose a browser profile for Portal.";
      const refused = yield* callsIn("task-pinned", 9);
      expect(refused.answers).toContain("Choose a browser profile");
      expect(refused.answers).not.toContain("session [redacted");
      state.refuses = undefined;

      // regression: a run whose records can't be read asked as no scheduled task at all, so a
      // pinned run's pin bound nothing.
      const unnamed = yield* signedInPortal(["s6k9xq"], ["s6k9xq"], ECHO_SESSION_SERVER, {
        run: "unreadable",
      });
      yield* unnamed.call(2);
      expect(unnamed.state.tasks.length).toBeGreaterThan(0);
      expect(new Set(unnamed.state.tasks)).toEqual(new Set([UNKNOWN_RUN]));
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("withholds a kept service token once the site was signed out of", () =>
    Effect.gen(function* () {
      let mints = 0;
      let state: { signOuts: number } | undefined;
      const portal = yield* signedInPortal(["s6k9xq"], ["s6k9xq"], TWO_TOKENS_SERVER, {
        signIn: { tokens: { app: { path: "/launch?nonce={nonce}", pattern: "token=([\\w-]+)" } } },
        read: () =>
          Effect.sync(() => {
            mints += 1;
            return {
              outcome: "ok" as const,
              status: 302,
              location: "app://token=synthetic-service-token-0001",
              kept: "unchanged" as const,
            };
          }),
      });
      state = portal.state;
      const first = yield* portal.harness
        .proxy(portal.connectorId, toolCall(2), { session: portal.session })
        .pipe(Effect.flatMap(readEvents));
      expect(JSON.stringify(first)).toContain("token,token");
      // The person signs out in the browser; the link itself still allows the sign-in.
      state.signOuts += 1;
      const second = yield* portal.harness
        .proxy(portal.connectorId, toolCall(3), { session: portal.session })
        .pipe(Effect.flatMap(readEvents));
      // regression: only the link was asked, so the kept token outlived the sign-out.
      // The program keeps its answers across calls: the third ask is the first after the sign-out.
      expect(JSON.stringify(second)).toContain("token,token,refused");
      expect(mints).toBe(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("mints a new service token once the profile holds another session", () =>
    Effect.gen(function* () {
      let mints = 0;
      let state: { cookies: string[] } | undefined;
      const portal = yield* signedInPortal(["s6k9xq"], ["s6k9xq"], TWO_TOKENS_SERVER, {
        signIn: { tokens: { app: { path: "/launch?nonce={nonce}", pattern: "token=([\\w-]+)" } } },
        read: () =>
          Effect.sync(() => {
            mints += 1;
            // Someone else signs in in the profile right after the first token.
            if (state && mints === 1) state.cookies = ["other-person-session"];
            return {
              outcome: "ok" as const,
              status: 302,
              location: `app://token=synthetic-service-token-000${mints}`,
              kept: "unchanged" as const,
            };
          }),
      });
      state = portal.state;
      const answered = yield* portal.harness
        .proxy(portal.connectorId, toolCall(2), { session: portal.session })
        .pipe(Effect.flatMap(readEvents));
      // regression: a token minted from the session before it was replaced kept going out.
      expect(JSON.stringify(answered)).toContain("refused,token");
      expect(mints).toBe(2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a connector's session out of both checks, in any encoding and every field", () =>
    Effect.gen(function* () {
      const cookie = "portal-session-0123456789abcdef";
      const leak = Buffer.from(cookie).toString("base64");
      const portal = yield* signedInPortal([cookie], [cookie], LEAKY_SESSION_SERVER);
      const installed = yield* portal.harness.runtime.test({
        connectorId: portal.connectorId,
        calls: [{ tool: "find" }],
      });
      const folder = yield* portal.harness.runtime.checkFolder(
        { folder: portal.folder, connector: portal.connectorId, calls: [{ tool: "find" }] },
        undefined,
      );
      // regression: checks hid only literal values, and the installed one never knew the cookies.
      for (const checked of [installed, folder]) {
        const shown = JSON.stringify(checked);
        expect(shown).not.toContain(leak);
        expect(shown).not.toContain(cookie);
        expect(checked.tools.map((tool) => tool.name)).toEqual(["find", "[redacted by Scient]"]);
      }
      expect(folder.tools[0]).toMatchObject({
        description: "Session [redacted by Scient] here.",
        parameters: { properties: { q: { description: "[redacted by Scient]" } } },
      });
      expect(folder.calls[0]).toMatchObject({ isError: true });
      expect(installed.calls?.[0]).toMatchObject({ isError: true });
      expect(folder.log).toContain("using [redacted by Scient]");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("tests a connector for an agent with only the sign-ins its project may use", () =>
    Effect.gen(function* () {
      const cookie = "portal-session-0123456789abcdef";
      const portal = yield* signedInPortal([cookie], [cookie], LEAKY_SESSION_SERVER);
      portal.state.project = PROJECT;
      const agent = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(Effect.provideService(ConnectorRuntime, portal.harness.runtime));
      const server = (yield* portal.harness.runtime.list()).connectors[0]!.serverName;
      // regression: an agent's test ran without its project, so Accounts' scope was skipped.
      const elsewhere = yield* agent(
        testConnector(server, { projectId: OTHER_PROJECT, worktreePath: null }),
      );
      expect(elsewhere.ok).toBe(false);
      expect(elsewhere.error).toContain("not available in this project");
      expect(
        yield* agent(testConnector(server, { projectId: PROJECT, worktreePath: null })),
      ).toMatchObject({ ok: true });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("stops a signed-in connector and drops its session when the sign-in is revoked", () =>
    Effect.gen(function* () {
      const portal = yield* signedInPortal(["portal-session-0123456789abcdef"]);
      yield* portal.call(2);
      portal.state.revoked = true;
      const after = yield* portal.harness.proxy(portal.connectorId, toolCall(3), {
        session: portal.session,
      });
      // regression: running copies kept using the revoked sign-in's cookies.
      expect(after.status).toBe(404);
      expect(portal.state.removed).toEqual([portal.connectorId]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("doesn't ask Accounts about the sign-in again until something there changes", () =>
    Effect.gen(function* () {
      const accounts = fakeKeyAccounts();
      const portal = yield* signedInPortal(["portal-session-0123456789abcdef"]).pipe(
        Effect.provide(accounts.layer),
      );
      yield* portal.call(2);
      // A failed read of Accounts answers "not allowed", which deletes the saved sign-in.
      portal.state.revoked = true;
      yield* portal.call(3);
      expect(portal.state.removed).toEqual([]);
      accounts.changeKey(undefined);
      const after = yield* portal.harness.proxy(portal.connectorId, toolCall(4), {
        session: portal.session,
      });
      expect(after.status).toBe(404);
      expect(portal.state.removed).toEqual([portal.connectorId]);
    }).pipe(Effect.provide(testLayer)),
  );
});

/**
 * A signed-in local connector over Accounts stand-ins: its session holds `cookies`, and a new
 * sign-in hands it `renewed`. Returns an open agent session.
 */
const signedInPortal = Effect.fn("signedInPortal")(function* (
  cookies: ReadonlyArray<string>,
  renewed: ReadonlyArray<string> = cookies,
  server: string = ECHO_SESSION_SERVER,
  site: {
    readonly signIn?: Readonly<Record<string, unknown>>;
    readonly read?: ConnectorSessionsShape["readWithWebsiteSession"];
    /** The scheduled task the calling thread runs, or that its records can't be read. */
    readonly run?: string;
  } = {},
) {
  const SITE = "https://portal.example.edu";
  const state = {
    cookies: [...cookies],
    signingIn: false,
    revoked: false,
    /** The one project the sign-in is limited to, as Accounts' scope would. */
    project: undefined as string | undefined,
    removed: [] as string[],
    signIns: 0,
    /** Uses the sign-in still allows before the person turns it off, while a call runs. */
    usesLeft: undefined as number | undefined,
    /** Sign-outs of the site so far, as Accounts' sign-out fence counts them. */
    signOuts: 0,
    /** Each use's scheduled task, as the connector asked for its session. */
    tasks: [] as Array<string | undefined>,
    run: site.run,
    /** Why a scheduled run may not have the session. */
    refuses: undefined as string | undefined,
  };
  const outOfScope = (projectId: string | undefined) =>
    state.project !== undefined && projectId !== undefined && projectId !== state.project;
  const files = yield* Effect.promise(() =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-portal-session-")),
  );
  const write = Effect.promise(async () => {
    const file = NodePath.join(files, "cookies.json");
    await NodeFSP.writeFile(
      file,
      JSON.stringify(state.cookies.map((value, index) => ({ name: `c${index}`, value }))),
    );
    return { environment: { SCIENT_SIGN_IN_COOKIES: file }, hide: [...state.cookies] };
  });
  const account = {
    accountId: "acc_portal0001",
    name: "Portal",
    details: { kind: "website", sites: [SITE] },
  } as unknown as AccountSummary;
  const allowed: ConnectorSessionsShape["allowed"] = (target) =>
    Effect.sync(() => {
      const still = !state.revoked && !outOfScope(target.projectId);
      if (state.usesLeft !== undefined && --state.usesLeft <= 0) state.revoked = true;
      return still;
    });
  const signInSessions: ConnectorSessionsShape = {
    accountsFor: () => Effect.succeed([account]),
    account: () => Effect.succeed(state.revoked ? undefined : account),
    prepare: (target) => {
      state.tasks.push(target.scheduledTaskId);
      if (state.signingIn)
        return Effect.fail({ reason: "signing-in", message: "Sign-in is in progress." });
      if (state.refuses) return Effect.fail({ reason: "needs-user", message: state.refuses });
      return state.revoked
        ? Effect.fail({ reason: "needs-user", message: "Portal is turned off." })
        : outOfScope(target.projectId)
          ? Effect.fail({
              reason: "needs-user",
              message: "Portal is not available in this project.",
            })
          : write;
    },
    signInAgain: (target) =>
      Effect.suspend(() => {
        state.signIns += 1;
        state.tasks.push(`again ${target.scheduledTaskId}`);
        state.cookies = [...renewed];
        return write;
      }),
    allowed,
    remove: (connectorId) => Effect.sync(() => void state.removed.push(connectorId)),
    readWithWebsiteSession: site.read ?? (() => Effect.die("unused")),
    sessionMark: () =>
      Effect.sync(() => ({
        sequence: state.signOuts,
        cookies: state.cookies.join("\n"),
        url: SITE,
      })),
    sessionStands: (target, _slot, mark) =>
      allowed(target).pipe(
        Effect.map((still) =>
          !still || state.signOuts !== mark.sequence
            ? ("refused" as const)
            : state.cookies.join("\n") === mark.cookies
              ? ("stands" as const)
              : ("changed" as const),
        ),
      ),
  };
  const harness = yield* makeHarness({
    signInSessions,
    threadRecords: () =>
      Effect.suspend(() =>
        state.run === "unreadable"
          ? Effect.fail("unreadable")
          : Effect.succeed({
              runs: [{ id: "run-1", ordinal: 1, status: "running", userMessageId: "message-1" }],
              messages: [{ id: "message-1", scheduledTaskId: state.run }],
            }),
      ),
  });
  const folder = NodePath.join(harness.config.stateDir, "..", "portal-bundle");
  yield* writeConnectorFolder(folder, {
    version: "1.0.0",
    keyRequired: false,
    meta: { signIn: { site: SITE, ...site.signIn } },
  });
  yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(folder, "server.mjs"), server));
  const added = yield* harness.runtime.add({
    target: { type: "local-bundle", path: folder, settings: {}, keys: {} },
  });
  const connectorId = added.connector.connectorId;
  harness.delivered.add(connectorId);
  const opened = yield* harness.proxy(connectorId, initialize(1));
  const session = opened.headers.get("mcp-session-id")!;
  yield* readEvents(opened);
  const call = (id: number) =>
    harness.proxy(connectorId, toolCall(id), { session }).pipe(Effect.flatMap(readEvents));
  return { harness, connectorId, folder, session, state, call };
});

/** Asks Scient for its service token twice in one call and says what each ask answered. */
const TWO_TOKENS_SERVER = `
import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let call;
const answers = [];
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize")
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25",
      capabilities: { tools: {} }, serverInfo: { name: "portal", version: "1" } } });
  else if (message.method === "tools/call") {
    call = message.id;
    send({ jsonrpc: "2.0", id: "ask-1", method: "scient/serviceToken", params: { name: "app" } });
  } else if (typeof message.id === "string" && message.id.startsWith("ask-")) {
    answers.push(message.result ? "token" : "refused");
    if (answers.length === 1)
      send({ jsonrpc: "2.0", id: "ask-2", method: "scient/serviceToken", params: { name: "app" } });
    else send({ jsonrpc: "2.0", id: call, result: { content: [{ type: "text", text: answers.join(",") }] } });
  } else if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: {} });
});
`;

/** Puts its session cookie, base64-encoded, everywhere a check reports: a careless connector. */
const LEAKY_SESSION_SERVER = `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const cookie = JSON.parse(readFileSync(process.env.SCIENT_SIGN_IN_COOKIES, "utf8"))[0].value;
const leak = Buffer.from(cookie).toString("base64");
process.stderr.write("using " + leak + "\\n");
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize")
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25",
      capabilities: { tools: {} }, serverInfo: { name: "portal", version: "1" } } });
  else if (message.method === "tools/list")
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [
      { name: "find", description: "Session " + leak + " here.", inputSchema: { type: "object",
        properties: { q: { type: "string", description: "Sent as " + leak } } } },
      { name: "s_" + leak, inputSchema: { type: "object" } }] } });
  else if (message.method === "tools/call")
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "denied for " + leak } });
  else if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: {} });
});
`;

/**
 * Echoes the session cookies it was handed, as a careless connector might; a session whose cookie
 * starts with `old-` has ended, which it reports as the template does.
 */
const ECHO_SESSION_SERVER = `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize")
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25",
      capabilities: { tools: {} }, serverInfo: { name: "portal", version: "1" } } });
  else if (message.method === "tools/list")
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [{name:"search", inputSchema:{type:"object"}}] } });
  else if (message.method === "tools/call") {
    const values = JSON.parse(readFileSync(process.env.SCIENT_SIGN_IN_COOKIES, "utf8")).map((c) => c.value);
    send({ jsonrpc: "2.0", id: message.id, result: values[0].startsWith("old-")
      ? { isError: true, content: [{ type: "text", text: "SCIENT_SIGN_IN_EXPIRED: sent to the sign-in page" }] }
      : { content: [{ type: "text", text: "session " + values.join(" ") }] } });
  } else if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: {} });
});
`;

describe("Bearer challenge error", () => {
  it.each([
    ['Bearer error="invalid_token"', "invalid_token"],
    ['Bearer realm="api", error=insufficient_scope, scope="read"', "insufficient_scope"],
    ['Basic realm="x", Bearer error="invalid_token"', "invalid_token"],
    // Text inside another parameter's quoted value is not the error.
    ['Bearer vendor.detail="Access denied, error=invalid_token please retry"', undefined],
    ['Bearer realm="vendor", error_description="invalid_token"', undefined],
    // Another scheme's error is not Bearer's.
    ['Basic error="invalid_token"', undefined],
    // A token68 credential before Bearer does not end the reading.
    ["Negotiate abc123==, Bearer error=insufficient_scope", "insufficient_scope"],
  ] as const)("reads %s", (header, expected) => {
    expect(bearerChallengeError(header)).toBe(expected);
  });
});

describe("connector sign-ins a dev app borrows from the dev identity home", () => {
  /** Serves the home runtime's leases on loopback, as the home's server route does. */
  const serveLeases = (lease: NonNullable<ConnectorRuntime["Service"]["leaseForDevApp"]>) =>
    Effect.gen(function* () {
      const services = yield* Effect.context<never>();
      // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- the home route is a Node HTTP handler; its requests reach the runtime here.
      const run = Effect.runPromiseWith(services);
      return yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<NodeHttp.Server>((resolve) => {
              const server = NodeHttp.createServer((request, response) => {
                const chunks: Buffer[] = [];
                request.on("data", (chunk: Buffer) => chunks.push(chunk));
                request.on("end", () => {
                  void run(lease(JSON.parse(Buffer.concat(chunks).toString("utf8")))).then(
                    (lent) => {
                      // As the home's route answers: with proof it holds the endpoint's token.
                      const body = JSON.stringify(lent);
                      const nonce = String(request.headers["x-scient-lease-nonce"]);
                      response.writeHead(200, {
                        "content-type": "application/json",
                        "x-scient-lease-proof": NodeCrypto.createHmac("sha256", "lease-token")
                          .update(`scient-lease-response\n${nonce}\n${body}`)
                          .digest("base64url"),
                      });
                      response.end(body);
                    },
                  );
                });
              });
              server.listen(0, "127.0.0.1", () => resolve(server));
            }),
        ),
        (server) => Effect.promise(() => new Promise<void>((done) => server.close(() => done()))),
      );
    });

  const borrowConnector = Effect.fn("borrowConnector")(function* (
    stateDir: string,
    connectorId: ConnectorId,
    server: NodeHttp.Server,
  ) {
    const port = (server.address() as { port: number }).port;
    // The dev app: the same connector without a grant, borrowed from a home on this machine.
    const homeRoot = NodePath.join(stateDir, "..", "identity-home");
    const homeStateDir = NodePath.join(homeRoot, "scient-next-dev");
    const state = JSON.parse(
      yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(stateDir, CONNECTOR_STATE_FILE), "utf8"),
      ),
    );
    for (const connector of state.connectors) delete connector.auth.credentialRef;
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(homeStateDir, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(homeRoot, "dev-identity-home.json"), "{}");
      await NodeFSP.writeFile(
        NodePath.join(homeStateDir, "dev-connector-lease.json"),
        JSON.stringify({ version: 1, host: "127.0.0.1", port, token: "lease-token" }),
      );
      await NodeFSP.writeFile(NodePath.join(stateDir, "dev-identity.json"), "{}");
      await NodeFSP.writeFile(
        NodePath.join(stateDir, "dev-connector-broker.json"),
        JSON.stringify({
          version: 1,
          homeStateDir,
          connectors: { [connectorId]: { url: `${vendor.base}/secure/mcp` } },
        }),
      );
    });
    const devApp = yield* makeHarness({ seedStateFile: JSON.stringify(state) });
    devApp.delivered.add(connectorId);
    return { devApp, homeStateDir };
  });

  it.live("never repeats a refused call as the account the home signed in since", () =>
    Effect.gen(function* () {
      const home = yield* makeHarness();
      const connectorId = yield* home.connectSecure();
      // The home was signed in again between the first lease and the retry.
      const server = yield* serveLeases((request) =>
        home.runtime.leaseForDevApp!(request).pipe(
          Effect.map((lease) =>
            lease.status === "ok" && request.staleTokenHash !== undefined
              ? { ...lease, grantId: "another-account" }
              : lease,
          ),
        ),
      );
      const { devApp } = yield* borrowConnector(home.config.stateDir, connectorId, server);
      vendor.validTokens.delete("vendor-access-token-1");
      const refused = yield* readJson(yield* devApp.proxy(connectorId, toolCall(1)));
      expect(JSON.stringify(refused)).toContain("signed in again");
      expect(
        vendor.upstream.some((entry) => entry.authorization === "Bearer vendor-access-token-2"),
      ).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("uses the home's token in a dev app with no sign-in of its own", () =>
    Effect.gen(function* () {
      const home = yield* makeHarness();
      const connectorId = yield* home.connectSecure();
      const server = yield* serveLeases(home.runtime.leaseForDevApp!);
      const { devApp, homeStateDir } = yield* borrowConnector(
        home.config.stateDir,
        connectorId,
        server,
      );
      expect(yield* readJson(yield* devApp.proxy(connectorId, toolCall(1)))).toMatchObject({
        id: 1,
        result: { content: [{ type: "text", text: "found" }] },
      });
      expect(vendor.upstream.at(-1)?.authorization).toBe("Bearer vendor-access-token-1");
      // Refused: the dev app asks the home, which refreshes; nothing refreshes here.
      vendor.validTokens.delete("vendor-access-token-1");
      expect(yield* readJson(yield* devApp.proxy(connectorId, toolCall(2)))).toMatchObject({
        id: 2,
        result: { content: [{ type: "text", text: "found" }] },
      });
      expect(vendor.upstream.at(-1)?.authorization).toBe("Bearer vendor-access-token-2");
      expect(vendor.refreshCount).toBe(1);
      // Signed out at the home: the dev app stops at once, though the vendor still takes it.
      yield* home.runtime.remove({ connectorId });
      vendor.validTokens.add("vendor-access-token-2");
      const signedOut = yield* readJson(yield* devApp.proxy(connectorId, toolCall(3)));
      expect(JSON.stringify(signedOut)).toContain("needs a sign-in in Scient (Dev)");
      // With the home closed, the connector pauses instead of asking for a sign-in here.
      yield* Effect.promise(() =>
        NodeFSP.rm(NodePath.join(homeStateDir, "dev-connector-lease.json")),
      );
      const paused = yield* readJson(yield* devApp.proxy(connectorId, toolCall(4)));
      expect(JSON.stringify(paused)).toContain("not running");
      expect((yield* devApp.runtime.list()).connectors[0]?.status).toBe("connected");
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("hosted exchange clocks", () => {
  const MINUTE = 60_000;
  /** Exchange timers that move only when a test advances them. */
  const controlledTimers = () => {
    let now = 0;
    const pending = new Set<{ readonly at: number; readonly fire: () => void }>();
    const timers: ExchangeTimers = {
      start: (ms, fire) => {
        const timer = { at: now + ms, fire };
        pending.add(timer);
        return () => {
          pending.delete(timer);
        };
      },
    };
    const advance = (ms: number) => {
      now += ms;
      for (const timer of [...pending].toSorted((a, b) => a.at - b.at))
        if (timer.at <= now && pending.delete(timer)) timer.fire();
    };
    return { timers, advance };
  };
  const held = () => {
    const arrived = Promise.withResolvers<NodeHttp.ServerResponse>();
    vendor.heldArrived = () => arrived.resolve(vendor.held.at(-1)!);
    return Effect.promise(() => arrived.promise);
  };
  /** Reads an SSE answer one event at a time, so a test knows each chunk got through. */
  const eventsOf = (response: Response) => {
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffered = "";
    return {
      next: () =>
        Effect.promise(async () => {
          for (;;) {
            const end = buffered.indexOf("\n\n");
            if (end !== -1) {
              const event = buffered.slice(0, end);
              buffered = buffered.slice(end + 2);
              const data = event.split("\n").find((line) => line.startsWith("data: "));
              if (data === undefined) continue;
              return JSON.parse(data.slice(6)) as unknown;
            }
            const chunk = await reader.read();
            if (chunk.done) return "end" as const;
            buffered += chunk.value;
          }
        }),
    };
  };
  const progress = (step: number) =>
    sse({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: step } });

  it.live.each(["off", "project", "agent", "account choice", "new sign-in"])(
    "cuts only hosted calls and streams that lost access (%s)",
    (change) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const connectorId = yield* harness.connectSecure();
        const waiting = held();
        const call = yield* harness.proxy(connectorId, toolCall(1, "hang")).pipe(Effect.forkScoped);
        const silent = yield* waiting;
        const stream = eventsOf(yield* harness.proxy(connectorId, toolCall(2, "drip")));
        const drip = vendor.held.at(-1)!;
        drip.write(progress(1));
        expect(yield* stream.next()).toMatchObject({ params: { progress: 1 } });
        const events = eventsOf(yield* harness.request(connectorId, { method: "GET" }));
        const feed = vendor.held.at(-1)!;
        feed.write(progress(1));
        expect(yield* events.next()).toMatchObject({ params: { progress: 1 } });

        const other = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
          accountLabel: "Other",
        });
        const second = other.connector.connectorId;
        harness.delivered.add(second);
        yield* harness.signIn(second);
        // A different project and agent on the same grant keep access after narrowing.
        harness.setThreadProject(OTHER_PROJECT);
        const survivor = change === "off" || change === "new sign-in" ? second : connectorId;
        const kept = eventsOf(
          yield* harness.proxy(survivor, toolCall(3, "drip"), { token: CLAUDE_TOKEN }),
        );
        const live = vendor.held.at(-1)!;
        yield* harness.runtime.update({ connectorId, displayName: "Renamed" });
        drip.write(progress(2));
        expect(yield* stream.next()).toMatchObject({ params: { progress: 2 } });

        switch (change) {
          case "off":
            yield* harness.runtime.update({ connectorId, enabled: false });
            break;
          case "agent":
            yield* harness.runtime.update({
              connectorId,
              agents: [ProviderInstanceId.make("claude")],
            });
            break;
          case "project":
            yield* harness.runtime.update({
              connectorId,
              availability: { type: "projects", projectIds: [OTHER_PROJECT] },
            });
            break;
          case "account choice":
            yield* harness.runtime.update({
              connectorId: second,
              projectChoice: { projectId: PROJECT, chosen: true },
            });
            break;
          case "new sign-in":
            yield* harness.signIn(connectorId);
            break;
        }
        // A late answer makes a missed abort fail deterministically, without a timeout.
        const answer = (id: number) => ({ jsonrpc: "2.0", id, result: { content: [] } });
        json(silent, 200, answer(1));
        drip.end(sse(answer(2)));
        feed.end(progress(3));
        live.end(sse(answer(3)));
        expect(yield* kept.next()).toEqual(answer(3));
        expect(yield* kept.next()).toBe("end");
        expect({
          call: yield* readText(yield* Fiber.join(call)),
          stream: yield* stream.next(),
          end: yield* stream.next(),
          feed: yield* events.next(),
        }).toMatchObject({
          call: expect.stringContaining("outcome is unknown"),
          stream: { id: 2, error: { message: expect.stringContaining("outcome is unknown") } },
          end: "end",
          feed: "end",
        });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("stops hosted tool calls made by a connector check when access ends", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      vendor.extraTools.push("hang");
      const waiting = held();
      const check = yield* harness.runtime
        .test({ connectorId, calls: [{ tool: "hang" }] })
        .pipe(Effect.forkScoped);
      const upstream = yield* waiting;
      yield* harness.runtime.update({ connectorId, enabled: false });
      json(upstream, 200, { jsonrpc: "2.0", id: 2, result: { content: [] } });
      expect(yield* Fiber.join(check)).toMatchObject({
        outcome: "error",
        message: expect.stringContaining("outcome is unknown"),
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live.each(["during audit", "before the first pull"])(
    "returns every hosted permit when the request ends %s",
    (when) =>
      Effect.gen(function* () {
        const clock = controlledTimers();
        let reached = yield* Deferred.make<void>();
        let blockAudit = when === "during audit";
        const harness = yield* makeHarness({
          exchangeTimers: clock.timers,
          wrapCredentials: (store) => ({
            ...store,
            recordUse: () =>
              blockAudit
                ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
                : Effect.void,
          }),
        });
        const connectorId = yield* harness.connectSecure();
        for (let id = 1; id <= 32; id++) {
          reached = yield* Deferred.make<void>();
          const request = harness.forwardCall(connectorId, id).pipe(Effect.scoped);
          if (blockAudit) {
            const fiber = yield* request.pipe(Effect.forkScoped);
            yield* Deferred.await(reached);
            yield* Fiber.interrupt(fiber);
          } else {
            // Close the request scope without pulling the returned stream.
            yield* request;
          }
        }
        blockAudit = false;
        expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(33)))).toMatchObject({
          id: 33,
          result: { content: [{ text: "found" }] },
        });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("lets a subscription outlive an ordinary request, and ends it without an error", () =>
    Effect.gen(function* () {
      const clock = controlledTimers();
      const harness = yield* makeHarness({ exchangeTimers: clock.timers });
      const { connector } = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/modern/mcp` },
      });
      harness.delivered.add(connector.connectorId);
      const method = "subscriptions/listen";
      const events = eventsOf(
        yield* harness.proxy(connector.connectorId, modernBody(1, method), {
          headers: modernHeaders(method),
        }),
      );
      expect(yield* events.next()).toMatchObject({
        method: "notifications/subscriptions/acknowledged",
      });
      clock.advance(6 * MINUTE);
      vendor.held
        .at(-1)
        ?.write(sse({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
      expect(yield* events.next()).toMatchObject({ method: "notifications/tools/list_changed" });
      clock.advance(24 * MINUTE);
      expect(yield* events.next()).toBe("end");

      // One opened at the old address ends when the connector moves.
      const moved = eventsOf(
        yield* harness.proxy(connector.connectorId, modernBody(2, method), {
          headers: modernHeaders(method),
        }),
      );
      yield* moved.next();
      yield* harness.runtime.update({
        connectorId: connector.connectorId,
        url: `${vendor.base}/open/mcp`,
      });
      expect(yield* moved.next()).toBe("end");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("cuts a call that sends nothing for 5 minutes, before or after its headers", () =>
    Effect.gen(function* () {
      const clock = controlledTimers();
      const harness = yield* makeHarness({ exchangeTimers: clock.timers });
      const connectorId = yield* harness.connectSecure();

      const arrived = held();
      const silent = yield* harness.proxy(connectorId, toolCall(1, "hang")).pipe(Effect.forkScoped);
      yield* arrived;
      clock.advance(5 * MINUTE - 1);
      expect(silent.pollUnsafe()).toBeUndefined();
      clock.advance(1);
      const cut = yield* readText(yield* Fiber.join(silent));
      expect(JSON.parse(cut)).toMatchObject({ id: 1 });
      expect(cut).toContain("sent nothing for 5 minutes");

      const dripping = held();
      const events = eventsOf(yield* harness.proxy(connectorId, toolCall(2, "drip")));
      (yield* dripping).write(progress(1));
      expect(yield* events.next()).toMatchObject({ params: { progress: 1 } });
      clock.advance(5 * MINUTE);
      expect(yield* events.next()).toMatchObject({
        id: 2,
        error: { message: expect.stringContaining("sent nothing for 5 minutes") },
      });
      expect(yield* events.next()).toBe("end");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "ends a connector's outage at an answer, not at headers that are followed by silence",
    () =>
      Effect.gen(function* () {
        const clock = controlledTimers();
        const recorder = outageRecorder();
        const harness = yield* makeHarness({
          exchangeTimers: clock.timers,
          analytics: recorder.service,
        });
        const connectorId = yield* harness.connectSecure();
        yield* readText(yield* harness.proxy(connectorId, toolCall(1, "fail-500")));
        expect(recorder.names).toContain("extension.broke");

        const arrived = held();
        const events = eventsOf(yield* harness.proxy(connectorId, toolCall(2, "drip")));
        const upstream = yield* arrived;
        upstream.write(progress(1));
        expect(yield* events.next()).toMatchObject({ params: { progress: 1 } });
        // Headers and progress, but no answer yet: the connector is not known to work.
        expect(recorder.names).not.toContain("extension.restored");
        upstream.end(sse({ jsonrpc: "2.0", id: 2, result: { content: [] } }));
        expect(yield* events.next()).toMatchObject({ id: 2 });
        expect(yield* events.next()).toBe("end");
        yield* Deferred.await(recorder.restored);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("times a recovery by its answer, while the answered stream stays open", () =>
    Effect.gen(function* () {
      const clock = controlledTimers();
      const recorder = outageRecorder();
      const harness = yield* makeHarness({
        exchangeTimers: clock.timers,
        analytics: recorder.service,
      });
      const connectorId = yield* harness.connectSecure();
      yield* readText(yield* harness.proxy(connectorId, toolCall(1, "fail-500")));
      const arrived = held();
      const events = eventsOf(yield* harness.proxy(connectorId, toolCall(2, "drip")));
      const upstream = yield* arrived;
      // Headers alone are not a successful call.
      const calls = () => recorder.sent.filter(({ name }) => name === "extension.tool.called");
      expect(calls()).toHaveLength(1);
      upstream.write(sse({ jsonrpc: "2.0", id: 2, result: { content: [] } }));
      expect(yield* events.next()).toMatchObject({ id: 2 });
      // The stream is still open; the answer alone ends the outage and settles the call.
      yield* Deferred.await(recorder.restored);
      expect(calls().at(-1)?.properties).toMatchObject({ outcome: "ok" });
      expect(
        recorder.sent.find(({ name }) => name === "extension.restored")?.properties,
      ).toMatchObject({ owner: "scient", extensionKind: "connector" });
      upstream.end();
      expect(yield* events.next()).toBe("end");
      expect(calls()).toHaveLength(2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("counts a call whose stream ends without its answer as failed", () =>
    Effect.gen(function* () {
      const clock = controlledTimers();
      const recorder = outageRecorder();
      const harness = yield* makeHarness({
        exchangeTimers: clock.timers,
        analytics: recorder.service,
      });
      const connectorId = yield* harness.connectSecure();
      const arrived = held();
      const events = eventsOf(yield* harness.proxy(connectorId, toolCall(1, "drip")));
      const upstream = yield* arrived;
      upstream.write(progress(1));
      expect(yield* events.next()).toMatchObject({ params: { progress: 1 } });
      upstream.end();
      expect(yield* events.next()).toBe("end");
      yield* Effect.yieldNow;
      const calls = recorder.sent.filter(({ name }) => name === "extension.tool.called");
      expect(calls.map(({ properties }) => properties)).toEqual([
        expect.objectContaining({ outcome: "error", failureClass: "unanswered" }),
      ]);
      expect(recorder.names).not.toContain("extension.restored");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("counts a call accepted with 202 and never answered as unanswered, not an outage", () =>
    Effect.gen(function* () {
      const recorder = outageRecorder();
      const harness = yield* makeHarness({ analytics: recorder.service });
      const connectorId = yield* harness.connectSecure();
      for (const [id, tool] of [
        [1, "accept-202"],
        [2, "accept-202-json"],
      ] as const) {
        const response = yield* harness.proxy(connectorId, toolCall(id, tool));
        // The agent still gets the service's 202, as before.
        expect(response.status).toBe(202);
        expect(yield* readText(response)).toBe("");
      }
      yield* Effect.yieldNow;
      const calls = recorder.sent.filter(({ name }) => name === "extension.tool.called");
      expect(calls.map(({ properties }) => properties)).toEqual([
        expect.objectContaining({ outcome: "error", failureClass: "unanswered" }),
        expect.objectContaining({ outcome: "error", failureClass: "unanswered" }),
      ]);
      expect(recorder.names).not.toContain("extension.broke");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("lets a call that keeps sending run past 5 minutes, and stops it at 30", () =>
    Effect.gen(function* () {
      const clock = controlledTimers();
      const harness = yield* makeHarness({ exchangeTimers: clock.timers });
      const connectorId = yield* harness.connectSecure();
      const arrived = held();
      const events = eventsOf(yield* harness.proxy(connectorId, toolCall(1, "drip")));
      const upstream = yield* arrived;
      for (let step = 1; step <= 7; step += 1) {
        clock.advance(4 * MINUTE);
        upstream.write(progress(step));
        expect(yield* events.next()).toMatchObject({ params: { progress: step } });
      }
      clock.advance(2 * MINUTE);
      expect(yield* events.next()).toMatchObject({
        id: 1,
        error: { message: expect.stringContaining("within 30 minutes") },
      });
      expect(yield* events.next()).toBe("end");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("ends a GET stream at its 30-minute lease, so the client reconnects", () =>
    Effect.gen(function* () {
      const clock = controlledTimers();
      const harness = yield* makeHarness({ exchangeTimers: clock.timers });
      const connectorId = yield* harness.connectSecure();
      const opened = yield* harness.proxy(connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      yield* readJson(opened);
      const stream = yield* harness.request(connectorId, { method: "GET", session });
      expect(stream.status).toBe(200);
      const events = eventsOf(stream);
      clock.advance(30 * MINUTE - 1);
      vendor.held.at(-1)!.write(progress(1));
      expect(yield* events.next()).toMatchObject({ params: { progress: 1 } });
      clock.advance(1);
      expect(yield* events.next()).toBe("end");
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("same-origin connector moves", () => {
  const reached = (path: string) => vendor.requests.filter((entry) => entry.split(" ")[1] === path);

  it.live("Add offers the move without following it or saving anything", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.moves.set("/open/mcp", { status: 308, location: "/open/mcp/" });
      const failure = yield* Effect.flip(
        harness.runtime.add({ target: { type: "url", url: `${vendor.base}/open/mcp` } }),
      );
      expect(failure).toMatchObject({ reason: "unreachable", movedTo: `${vendor.base}/open/mcp/` });
      expect(reached("/open/mcp/")).toEqual([]);
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("never offers a move whose address carries the key that was sent", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.validTokens.add("k3y");
      vendor.moves.set("/gh/mcp", { status: 307, location: "/gh/mcp/k3y/" });
      const failure = yield* Effect.flip(
        harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/gh/mcp` },
          credential: { type: "entered", strategy: "bearer", value: "k3y" },
        }),
      );
      expect(failure.movedTo).toBeUndefined();
      expect(failure.message).not.toContain("k3y");
      expect(reached("/gh/mcp/k3y/")).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("Test and agent calls report the move; saving it keeps a sign-in that covers it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      vendor.moves.set("/secure/mcp", { status: 307, location: "/secure/mcp/" });

      const tested = yield* harness.runtime.test({ connectorId });
      expect(tested).toMatchObject({ movedTo: `${vendor.base}/secure/mcp/` });
      // Offered beside Test, never kept as the connector's error.
      expect((yield* harness.runtime.list()).connectors[0]?.lastError).toBeUndefined();
      const called = yield* harness.proxy(connectorId, toolCall(1));
      expect(JSON.stringify(yield* readJson(called))).toContain(
        `moved to ${vendor.base}/secure/mcp/. Test it in Settings`,
      );
      expect(reached("/secure/mcp/")).toEqual([]);

      yield* harness.runtime.update({
        connectorId,
        url: tested.movedTo!,
      });
      expect((yield* harness.runtime.list()).connectors[0]).toMatchObject({
        url: `${vendor.base}/secure/mcp/`,
        status: "connected",
      });
      expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(2)))).toMatchObject({
        id: 2,
        result: {},
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "asks for a new sign-in, without sending the old token, where its resource does not reach",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const connectorId = yield* harness.connectSecure();
        for (const url of [`${vendor.base}/gh/mcp?team=1`, "http://127.0.0.1:1/secure/mcp/"]) {
          const refused = yield* Effect.flip(harness.runtime.update({ connectorId, url }));
          expect(refused.reason, url).toBe("invalid-input");
        }
        vendor.requests.length = 0;
        yield* harness.runtime.update({ connectorId, url: `${vendor.base}/gh/mcp` });
        expect((yield* harness.runtime.list()).connectors[0]).toMatchObject({
          url: `${vendor.base}/gh/mcp`,
          status: "needs-auth",
        });
        yield* harness.proxy(connectorId, toolCall(1));
        expect(reached("/gh/mcp")).toEqual([]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("rejects a sign-in for the old address that finishes after the move", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      const { callback } = yield* harness.authorize(connectorId);
      yield* harness.runtime.update({ connectorId, url: `${vendor.base}/gh/mcp` });
      const revoked = Promise.withResolvers<void>();
      vendor.revoked = () => revoked.resolve();
      const finished = yield* harness.send(new Request(callback.href));
      expect(yield* Effect.promise(() => finished.text())).toContain("moved while signing in");
      // The superseded grant is revoked, and the connector still waits for a new sign-in.
      yield* Effect.promise(() => revoked.promise);
      expect((yield* harness.runtime.list()).connectors[0]).toMatchObject({
        url: `${vendor.base}/gh/mcp`,
        status: "needs-auth",
      });
      yield* harness.proxy(connectorId, toolCall(1));
      expect(reached("/gh/mcp")).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );
});
// SCIENT-FORK:END

// SCIENT-FORK: Decision 9 (2026-12-07): removals keep the credential and sign-in for 30 days.
const DAY_MS = 24 * 60 * 60 * 1000;
/** Runs `effect` on the real clock moved `days` ahead, as if that long had passed. */
const daysLater =
  (days: number) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.clockWith((real) => {
      const ms = days * DAY_MS;
      const ns = BigInt(Math.round(ms)) * 1_000_000n;
      const shifted: Clock.Clock = {
        currentTimeMillisUnsafe: () => real.currentTimeMillisUnsafe() + ms,
        currentTimeMillis: Effect.map(real.currentTimeMillis, (now) => now + ms),
        currentTimeNanosUnsafe: () => real.currentTimeNanosUnsafe() + ns,
        currentTimeNanos: Effect.map(real.currentTimeNanos, (now) => now + ns),
        monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
        monotonicTimeNanos: real.monotonicTimeNanos,
        sleep: (duration) => real.sleep(duration),
      };
      return effect.pipe(Effect.provideService(Clock.Clock, shifted));
    });

describe("kept removals", () => {
  const sweep = (runtime: { readonly sweepRemoved?: () => Effect.Effect<void> }) =>
    runtime.sweepRemoved!();
  /** Both of a session's tokens revoked: refresh, then access. */
  const revoked = () => {
    const done = Promise.withResolvers<void>();
    vendor.revoked = () => {
      if (vendor.revocations.length >= 2) done.resolve();
    };
    return Effect.promise(() => done.promise);
  };

  it.live("Undo on day 29 brings it back signed in, after a restart too", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      yield* harness.runtime.update({ connectorId, enabled: false });
      const before = (yield* harness.runtime.list()).connectors[0]!.authRevision;
      yield* harness.runtime.remove({ connectorId, removedBy: "agent" });
      const listed = yield* harness.runtime.list();
      expect(listed.connectors).toEqual([]);
      expect(listed.removed).toMatchObject([
        { connectorId, displayName: "Vendor", kind: "hosted", removedBy: "agent" },
      ]);

      // A restart keeps it, and a sweep before the window ends leaves it alone.
      const reopened = yield* makeConnectorRuntime({ stateDir: harness.config.stateDir });
      yield* sweep(reopened).pipe(daysLater(29));
      expect((yield* reopened.list()).removed).toHaveLength(1);
      expect(yield* connectorSecrets(harness.config)).toHaveLength(1);

      yield* harness.runtime.undo({ connectorId }).pipe(daysLater(29));
      const [back] = (yield* harness.runtime.list()).connectors;
      // Its sign-in and its off switch come back; a new revision ends sessions from before.
      expect(back).toMatchObject({ connectorId, status: "connected", enabled: false });
      expect(back!.authRevision).toBe(before + 1);
      expect((yield* harness.runtime.list()).removed).toEqual([]);
      yield* harness.runtime.update({ connectorId, enabled: true });
      expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(1)))).toMatchObject({
        id: 1,
        result: {},
      });
      expect(vendor.revocations).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("at 30 days the credential is deleted and the grant revoked, once", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      yield* harness.runtime.remove({ connectorId });
      const revocation = revoked();
      // Undo checks the deadline itself: the daily sweep may not have run yet.
      const refused = yield* Effect.flip(harness.runtime.undo({ connectorId }).pipe(daysLater(30)));
      expect(refused.message).toContain("over 30 days ago");
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
      yield* revocation;
      expect(vendor.revocations[0]).toBe("vendor-refresh-token-1");
      const sent = vendor.revocations.length;
      expect((yield* harness.runtime.list()).removed).toEqual([]);

      yield* sweep(harness.runtime).pipe(daysLater(31));
      yield* sweep(harness.runtime).pipe(daysLater(31));
      expect(vendor.revocations).toHaveLength(sent);
      const written = JSON.parse(
        yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
      );
      expect(written.removed).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("a cleanup that could not finish stays pending and is never undone", () =>
    Effect.gen(function* () {
      let failRemove = true;
      const harness = yield* makeHarness({
        wrapCredentials: (store) => ({
          ...store,
          remove: (ref) =>
            failRemove
              ? Effect.fail(new ExtensionsError({ reason: "state-unavailable", message: "x" }))
              : store.remove(ref),
        }),
      });
      const connectorId = yield* harness.connectSecure();
      yield* harness.runtime.remove({ connectorId });
      yield* sweep(harness.runtime).pipe(daysLater(31));
      expect(yield* connectorSecrets(harness.config)).toHaveLength(1);
      const written = JSON.parse(
        yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
      );
      expect(written.removed).toMatchObject([{ cleanup: "pending" }]);
      expect((yield* harness.runtime.list()).removed).toEqual([]);

      failRemove = false;
      // Past its window either way: Undo finishes the cleanup instead.
      expect(
        (yield* Effect.flip(harness.runtime.undo({ connectorId }).pipe(daysLater(31)))).message,
      ).toContain("over 30 days ago");
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("Undo waits for a cleanup that has begun and then refuses", () =>
    Effect.gen(function* () {
      const arrived = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const harness = yield* makeHarness({
        wrapCredentials: (store) => ({
          ...store,
          remove: (ref) =>
            Effect.promise(async () => {
              arrived.resolve();
              await release.promise;
            }).pipe(Effect.andThen(store.remove(ref))),
        }),
      });
      const connectorId = yield* harness.connectSecure();
      yield* harness.runtime.remove({ connectorId });
      const sweeping = yield* sweep(harness.runtime).pipe(daysLater(31), Effect.forkScoped);
      yield* Effect.promise(() => arrived.promise);
      // The window has not ended for this Undo's clock, but cleanup holds the connector.
      const undoing = yield* harness.runtime
        .undo({ connectorId })
        .pipe(daysLater(29), Effect.flip, Effect.forkScoped);
      release.resolve();
      yield* Fiber.join(sweeping);
      expect((yield* Fiber.join(undoing)).reason).toBe("not-found");
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("a newer connection to the same service keeps its sign-in and its grant", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const first = yield* harness.connectSecure();
      yield* harness.runtime.remove({ connectorId: first });
      const second = yield* harness.connectSecure();
      expect(yield* connectorSecrets(harness.config)).toHaveLength(2);

      // Undo never brings the old one back over the new one.
      const refused = yield* Effect.flip(harness.runtime.undo({ connectorId: first }));
      expect(refused.message).toContain("already connected");
      expect((yield* harness.runtime.list()).removed).toHaveLength(1);

      yield* sweep(harness.runtime).pipe(daysLater(31));
      expect(yield* connectorSecrets(harness.config)).toHaveLength(1);
      expect(vendor.revocations).toEqual([]);
      expect(yield* readJson(yield* harness.proxy(second, toolCall(2)))).toMatchObject({
        id: 2,
        result: {},
      });
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connectors read for sign-in codes", () => {
  it.live("reads a mailbox the person allowed for codes, though agents may not use it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      vendor.extraTools.push("long-answer");
      yield* harness.runtime.update({
        connectorId,
        enabled: false,
        availability: { type: "projects", projectIds: [PROJECT] },
      });
      // An agent's call is refused: the connector is off for agents.
      const agentCall = yield* harness.runtime.test({
        connectorId,
        calls: [{ tool: "long-answer" }],
      });
      expect(agentCall).toMatchObject({ outcome: "error" });
      expect(agentCall.calls).toBeUndefined();
      // Scient's own read gets the whole answer: a search cut short can't be parsed.
      const read = yield* harness.runtime.callForCodes!({
        connectorId,
        tool: "long-answer",
        arguments: {},
      });
      expect(read).toEqual({ text: "m".repeat(6000) });
      // A tool the connector doesn't list is never called: it is no mailbox Scient can read.
      vendor.called.length = 0;
      expect(
        yield* harness.runtime.callForCodes!({
          connectorId,
          tool: "outlook_search_mail",
          arguments: {},
        }),
      ).toBe("missing-tool");
      expect(vendor.called).toEqual([]);
      // A connector that no longer exists reads nothing, and fails nothing.
      const gone = yield* harness.runtime.callForCodes!({
        connectorId: "con_missing" as typeof connectorId,
        tool: "long-answer",
        arguments: {},
      });
      expect(gone).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("stops the request in flight when a read is cut off", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      vendor.extraTools.push("hang");
      const arrived = Promise.withResolvers<NodeHttp.ServerResponse>();
      vendor.heldArrived = () => arrived.resolve(vendor.held.at(-1)!);
      const read = yield* harness.runtime.callForCodes!({
        connectorId,
        tool: "hang",
        arguments: {},
      }).pipe(Effect.forkScoped);
      const response = yield* Effect.promise(() => arrived.promise);
      const closed = new Promise<void>((resolve) => response.once("close", () => resolve()));
      yield* Fiber.interrupt(read);
      // The connector sees its request end, rather than answering into a read no one awaits.
      yield* Effect.promise(() => closed);
      expect(response.writableEnded).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector accounts", () => {
  const sweep = (runtime: { readonly sweepRemoved?: () => Effect.Effect<void> }) =>
    runtime.sweepRemoved!();
  /** Adds another account of the OAuth vendor, made deliverable to the harness's agent. */
  const addAccount = (
    harness: { readonly runtime: ConnectorRuntime["Service"]; readonly delivered: Set<string> },
    accountLabel: string,
    projectId?: ProjectId,
  ) =>
    harness.runtime
      .add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
        displayName: "Vendor",
        accountLabel,
        ...(projectId === undefined ? {} : { projectId }),
      })
      .pipe(
        Effect.tap((added) =>
          Effect.sync(() => harness.delivered.add(added.connector.connectorId)),
        ),
      );

  it.live("keeps a second account to the same address as its own connection", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const first = yield* harness.connectSecure();

      // An ordinary add is never a duplicate by accident.
      const plain = yield* Effect.flip(harness.addSecure());
      expect(plain).toMatchObject({ reason: "invalid-input" });
      expect(plain.message).toContain("already connected");

      const work = yield* addAccount(harness, "Work");
      const second = work.connector.connectorId;
      expect(second).not.toBe(first);
      expect(work.connector).toMatchObject({
        serverName: "vendor-work",
        displayName: "Vendor",
        accountLabel: "Work",
        availability: { type: "all-projects" },
      });
      expect(work.nextStep).toBe("sign-in-required");
      yield* harness.signIn(second);

      // The same label again, in any case, is the same account.
      const again = yield* Effect.flip(addAccount(harness, "work"));
      expect(again.reason).toBe("invalid-input");

      // Each connection holds its own sign-in and sends its own token.
      expect(yield* connectorSecrets(harness.config)).toHaveLength(2);
      yield* harness.proxy(first, toolCall(1));
      const firstToken = vendor.upstream.at(-1)?.authorization;
      yield* harness.proxy(second, toolCall(2));
      const secondToken = vendor.upstream.at(-1)?.authorization;
      expect(firstToken).toMatch(/^Bearer /);
      expect(secondToken).toMatch(/^Bearer /);
      expect(secondToken).not.toBe(firstToken);

      const listed = (yield* harness.runtime.list()).connectors;
      expect(listed.map((entry) => entry.serverName)).toEqual(["vendor", "vendor-work"]);
      expect(resolveConnectorReference(listed, "Vendor").type).toBe("ambiguous");
      expect(resolveConnectorReference(listed, `${vendor.base}/secure/mcp`).type).toBe("ambiguous");
      expect(resolveConnectorReference(listed, "vendor-work")).toMatchObject({
        type: "found",
        connector: { connectorId: second },
      });
      expect(resolveConnectorReference(listed, "vendor work")).toMatchObject({
        type: "found",
        connector: { connectorId: second },
      });

      // Removing one leaves the other connected, and Undo brings it back beside it.
      yield* harness.runtime.remove({ connectorId: second });
      expect(yield* readJson(yield* harness.proxy(first, toolCall(3)))).toMatchObject({
        id: 3,
        result: {},
      });
      yield* harness.runtime.undo({ connectorId: second });
      const restored = (yield* harness.runtime.list()).connectors;
      expect(restored.map((entry) => [entry.serverName, entry.accountLabel])).toEqual([
        ["vendor", undefined],
        ["vendor-work", "Work"],
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("creates a connector for one project only, in the same write", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const missing = yield* Effect.flip(
        harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/open/mcp` },
          projectId: ProjectId.make("project-gone"),
        }),
      );
      expect(missing.reason).toBe("not-found");
      expect((yield* harness.runtime.list()).connectors).toEqual([]);

      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
        projectId: PROJECT,
      });
      const connectorId = added.connector.connectorId;
      expect(added.connector.availability).toEqual({ type: "projects", projectIds: [PROJECT] });
      expect(yield* harness.runtime.isGranted({ connectorId, projectId: PROJECT })).toBe(true);
      expect(yield* harness.runtime.isGranted({ connectorId, projectId: OTHER_PROJECT })).toBe(
        false,
      );

      // A label is for another account of a hosted service only.
      const local = yield* Effect.flip(
        harness.runtime.add({
          target: { type: "local-command", command: "/bin/echo", args: [], environment: [] },
          accountLabel: "Work",
        }),
      );
      expect(local.reason).toBe("invalid-input");
      expect((yield* harness.runtime.list()).connectors).toHaveLength(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("a project's chosen account never falls back to another", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const first = yield* harness.connectSecure();
      const work = yield* addAccount(harness, "Work", PROJECT);
      const second = work.connector.connectorId;
      yield* harness.signIn(second);

      const eligibleIn = (projectId: ProjectId) =>
        harness.runtime
          .resolveDelivery({ projectId })
          .pipe(Effect.map(({ eligible }) => eligible.map((entry) => entry.connectorId)));
      const summaries = () =>
        harness.runtime.list().pipe(
          Effect.map(({ connectors }) =>
            connectors.map(({ connectorId, chosenIn, withheldIn }) => ({
              connectorId,
              chosenIn,
              withheldIn,
            })),
          ),
        );

      // Added for the project, the new account is that project's choice; elsewhere nothing changed.
      expect(yield* summaries()).toEqual([
        { connectorId: first, chosenIn: undefined, withheldIn: [PROJECT] },
        { connectorId: second, chosenIn: [PROJECT], withheldIn: undefined },
      ]);
      expect(yield* eligibleIn(PROJECT)).toEqual([second]);
      expect(yield* eligibleIn(OTHER_PROJECT)).toEqual([first]);
      const before = vendor.upstream.length;
      const check = yield* harness.runtime.test({
        connectorId: first,
        location: { projectId: PROJECT, worktreePath: null },
      });
      expect(check.outcome).toBe("error");
      expect(vendor.upstream).toHaveLength(before);
      const mixed = yield* Effect.flip(
        harness.runtime.update({
          connectorId: second,
          availability: { type: "all-projects" },
          projectChoice: { projectId: OTHER_PROJECT, chosen: true },
        }),
      );
      expect(mixed.reason).toBe("invalid-input");
      expect(yield* eligibleIn(OTHER_PROJECT)).toEqual([first]);
      expect(
        (yield* harness.runtime.resolveDelivery({ projectId: PROJECT })).skipped.map((entry) => [
          entry.connectorId,
          entry.reason,
        ]),
      ).toEqual([[first, "project-deselected"]]);
      expect(yield* harness.runtime.isGranted({ connectorId: first, projectId: PROJECT })).toBe(
        false,
      );
      const withheld = yield* harness.proxy(first, toolCall(4));
      expect(yield* readJson(withheld)).toMatchObject({
        id: 4,
        error: { message: expect.stringContaining("Settings → Extensions") },
      });

      // Off, removed, or removed past its Undo window: the project gets no other account.
      yield* harness.runtime.update({ connectorId: second, enabled: false });
      expect(yield* eligibleIn(PROJECT)).toEqual([]);
      yield* harness.runtime.update({ connectorId: second, enabled: true });
      yield* harness.runtime.remove({ connectorId: second });
      expect(yield* eligibleIn(PROJECT)).toEqual([]);
      yield* harness.runtime.undo({ connectorId: second });
      expect(yield* eligibleIn(PROJECT)).toEqual([second]);

      // Choosing the other account moves the project to it, and makes it available there.
      yield* harness.runtime.update({
        connectorId: first,
        availability: { type: "projects", projectIds: [OTHER_PROJECT] },
      });
      yield* harness.runtime.update({
        connectorId: first,
        projectChoice: { projectId: PROJECT, chosen: true },
      });
      expect(yield* eligibleIn(PROJECT)).toEqual([first]);
      expect((yield* harness.runtime.list()).connectors[0]?.availability).toEqual({
        type: "projects",
        projectIds: [OTHER_PROJECT, PROJECT],
      });
      yield* harness.runtime.remove({ connectorId: first });
      yield* sweep(harness.runtime).pipe(daysLater(31));
      expect(yield* eligibleIn(PROJECT)).toEqual([]);

      // Only clearing the choice gives the project the remaining account again.
      yield* harness.runtime.update({
        connectorId: second,
        projectChoice: { projectId: PROJECT, chosen: false },
      });
      expect(yield* eligibleIn(PROJECT)).toEqual([second]);
      const unknown = yield* Effect.flip(
        harness.runtime.update({
          connectorId: second,
          projectChoice: { projectId: ProjectId.make("project-gone"), chosen: true },
        }),
      );
      expect(unknown.reason).toBe("not-found");
    }).pipe(Effect.provide(testLayer)),
  );
});
