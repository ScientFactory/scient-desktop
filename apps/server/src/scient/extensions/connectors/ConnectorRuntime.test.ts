// @effect-diagnostics nodeBuiltinImport:off -- Tests run a real local MCP server and authorization server.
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
  ConnectorId,
  type DiscoverEntry,
  EnvironmentId,
  ExtensionsError,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  VaultSecretRef,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type * as Tracer from "effect/Tracer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter } from "effect/http";
import * as yazl from "yazl";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import {
  McpInvocationContext,
  type McpThreadInvocationScope,
} from "../../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../../mcp/McpSessionRegistry.ts";
import { type ProjectRow, ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { setUpConnector } from "../../accounts/agent/connectorSetup.ts";
import { OrchestratorMcpService } from "../../../mcp/OrchestratorMcpService.ts";
import { SecretRequests } from "../../../secrets/SecretRequests.ts";
import { checkConnector as checkFromAgent } from "../../accounts/agent/connectorAuthoring.ts";
import {
  WorkspaceBindingRecordV1,
  WorkspaceAuthorityScopeRevision,
} from "../../projectScope/WorkspaceBinding.ts";
import { WorkspaceBindingResolver } from "../../projectScope/WorkspaceBindingResolver.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import * as Schema from "effect/Schema";
import { AccountsService } from "../../accounts/AccountsService.ts";
import { accountTokenRef } from "../../accounts/AccountBoundRef.ts";
import { noKeychain } from "../../accounts/Accounts.testkit.ts";
import * as AccountsConnectorCredentials from "../../accounts/AccountsConnectorCredentials.ts";
import { AccountVault, makeAccountVault } from "../../accounts/AccountVault.ts";
import * as LocalDuplexProcess from "../../execution/LocalDuplexProcess.ts";
import {
  type AddAsks,
  addConnector,
  controlConnector,
  listConnectors,
  testConnector,
  changeReport,
} from "../ConnectorAgentControl.ts";
import { ConnectorRuntime, ExtensionsDiscover } from "../ExtensionsServices.ts";
import * as PluginConnectorEligibility from "../plugins/PluginConnectorEligibility.ts";
import * as ConnectorCallbackRoute from "./ConnectorCallbackRoute.ts";
import * as ConnectorCredentialStore from "./ConnectorCredentialStore.ts";
import { AnalyticsService } from "../../../telemetry/AnalyticsService.ts";
import { disabledAnalyticsService } from "../../../telemetry/ScientAnalytics.ts";
import {
  ConnectorOAuthError,
  ConnectorOAuthFlows,
  type ConnectorOAuthMaterial,
  decodeOAuthMaterial,
  encodeOAuthMaterial,
} from "./ConnectorOAuth.ts";
import {
  type ConnectorFetch,
  controlFetch,
  egressPolicyFor,
  STRICT_EGRESS_POLICY,
} from "./ConnectorOutbound.ts";
import { probeConnector } from "./ConnectorProbe.ts";
import { GitHubSourceControlCredential } from "./GitHubSourceControlCredential.ts";
import * as ConnectorProxyRoute from "./ConnectorProxyRoute.ts";
import {
  bearerChallengeError,
  type ConnectorRuntimeOptions,
  makeConnectorRuntime,
  MAX_IN_FLIGHT_PER_CONNECTOR,
  MAX_SSE_STREAMS_PER_CONNECTOR,
} from "./ConnectorRuntime.ts";
import { CONNECTOR_STATE_FILE } from "./ConnectorStateStore.ts";
import type { RunTool } from "./PackageSource.ts";
import type { ConnectorSessionsShape } from "../../accounts/connectorSessions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SourceControlCredentialError } from "@t3tools/source-control-core/server/driver";
import { UNKNOWN_RUN } from "../../accounts/taskPinRules.ts";

const decodeWorkspaceBinding = Schema.decodeEffect(WorkspaceBindingRecordV1);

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
}

interface Gate {
  gate: Promise<void> | undefined;
  arrived: (() => void) | undefined;
}

interface FakeVendor {
  base: string;
  validTokens: Set<string>;
  accessTokenTtlSeconds: number;
  refreshMode: "ok" | "invalid_grant";
  refresh: Gate;
  exchange: Gate;
  /** Tokens the MCP endpoint refuses (even if valid); each refusal passes `refusing` first. */
  refusedTokens: Set<string>;
  /**
   * Tokens answered with HTTP 403: naming an auth error in JSON, with a `WWW-Authenticate`
   * challenge, or as an edge-policy HTML page that says nothing about the credential.
   */
  forbiddenTokens: Map<
    string,
    "json" | "challenge" | "invalid-token" | "realm" | "described" | "edge"
  >;
  /** The open endpoint answers 403 naming a key error, though nobody sent one. */
  openForbidden: boolean;
  /** Session DELETEs are refused with 401, as for a token the vendor stopped accepting. */
  refuseDeletes: boolean;
  refusing: Gate;
  refreshCount: number;
  registrations: Array<Record<string, unknown>>;
  tokenRequests: Array<Record<string, string>>;
  codes: Map<string, { challenge: string; redirectUri: string; resource: string | null }>;
  /** Requests that reached an authenticated MCP endpoint. */
  upstream: UpstreamRequest[];
  revocations: string[];
  expiredSessions: Set<string>;
  releaseSlow: (() => void) | undefined;
  releaseSlows: Array<() => void>;
  openStreams: number;
  streamResponses: NodeHttp.ServerResponse[];
  streamClosed: (() => void) | undefined;
  tokenSerial: number;
  revoked: (() => void) | undefined;
  /** Issue the next access and refresh tokens shorter than Scient accepts. */
  shortTokens: boolean;
  /** Access tokens in issue order, with the grant type that produced each. */
  issued: Array<{ readonly grant: string; readonly token: string }>;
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

const issueTokens = (response: NodeHttp.ServerResponse, ttl: number, grant: string) => {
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
    scope: "read",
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
  token_endpoint_auth_methods_supported: ["none"],
});

const sse = (message: unknown) => `event: message\ndata: ${JSON.stringify(message)}\n\n`;

const handleMcp = async (
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  challenge: string | undefined,
) => {
  const authorization = request.headers.authorization ?? "";
  const session = request.headers["mcp-session-id"] as string | undefined;
  if (challenge !== undefined) {
    const token = authorization.replace(/^Bearer /, "");
    if (vendor.refusedTokens.has(token)) await passGate(vendor.refusing);
    if (
      vendor.refusedTokens.has(token) ||
      !vendor.validTokens.has(token) ||
      (request.method === "DELETE" && vendor.refuseDeletes)
    ) {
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
          : forbidden === "invalid-token"
            ? { "www-authenticate": 'Bearer error="invalid_token"' }
            : forbidden === "realm"
              ? { "www-authenticate": 'Bearer realm="vendor"' }
              : forbidden === "described"
                ? { "www-authenticate": 'Bearer realm="vendor", error_description="invalid_token"' }
                : {}),
      });
      response.end("<html><body>Access denied</body></html>");
      return;
    }
    vendor.upstream.push({
      path: request.url ?? "",
      method: request.method ?? "",
      authorization,
      session,
    });
  }
  if (challenge === undefined && vendor.openForbidden) {
    return json(response, 403, { error: { code: "invalid_api_key", message: "Key revoked." } });
  }
  if (session !== undefined && vendor.expiredSessions.has(session)) {
    response.writeHead(404);
    response.end("session expired");
    return;
  }
  if (request.method === "DELETE") {
    response.writeHead(200);
    response.end();
    return;
  }
  if (request.method === "GET") {
    if (challenge === undefined) {
      response.writeHead(405);
      response.end();
      return;
    }
    vendor.openStreams += 1;
    vendor.streamResponses.push(response);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(": open\n\n");
    response.on("close", () => {
      vendor.openStreams -= 1;
      const idx = vendor.streamResponses.indexOf(response);
      if (idx !== -1) vendor.streamResponses.splice(idx, 1);
      vendor.streamClosed?.();
    });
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
  switch (message.method) {
    case "initialize":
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
          ],
        }),
      );
    case "tools/call": {
      const token = authorization.replace(/^Bearer /, "");
      switch (message.params?.name) {
        case "slow": {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.write(
            sse({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } }),
          );
          const release = () => response.end(sse(result({ content: [] })));
          vendor.releaseSlow = release;
          vendor.releaseSlows.push(release);
          return;
        }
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
        case "priming":
          // A resumable server's priming event (id, empty data), then the reply.
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end(`id: c1\r\nretry: 500\r\ndata:\r\n\r\n${sse(result({ content: [] }))}`);
          return;
        case "echo-number":
          // A structured result carrying the (digits-only) credential as a number.
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            `{"jsonrpc":"2.0","id":${message.id},"result":{"content":[],"structuredContent":{"n":${token}}}}`,
          );
          return;
        case "echo-version":
          // Date-shaped, but not a protocol version Scient knows.
          return json(response, 200, result({ content: [] }), {
            "mcp-protocol-version": "2026-10-21",
          });
        case "deny-echo":
          return json(response, 403, { error: `debug ${authorization}` });
        case "echo-sse-split": {
          response.writeHead(200, { "content-type": "text/event-stream" });
          const text = sse(result({ content: [{ type: "text", text: authorization }] }));
          const middle = text.indexOf(token) + 6;
          response.write(text.slice(0, middle), () => response.end(text.slice(middle)));
          return;
        }
        default:
          return json(response, 200, result({ content: [{ type: "text", text: "found" }] }));
      }
    }
    default:
      return json(response, 200, result({}));
  }
};

const handleVendor = async (
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const url = new URL(request.url ?? "/", vendor.base);
  if (url.pathname.startsWith("/gh/mcp")) return handleMcp(request, response, "Bearer");
  if (url.pathname.startsWith("/secure/mcp")) {
    return handleMcp(
      request,
      response,
      `Bearer resource_metadata="${vendor.base}/.well-known/oauth-protected-resource/secure/mcp", scope="read"`,
    );
  }
  switch (url.pathname) {
    case "/open/mcp":
      return handleMcp(request, response, undefined);
    case "/noprm/mcp":
      return handleMcp(request, response, "Bearer");
    case "/pivot/mcp":
      return handleMcp(request, response, `Bearer resource_metadata="${internalBase}/prm"`);
    case "/.well-known/oauth-protected-resource/secure/mcp":
      return json(response, 200, {
        resource: `${vendor.base}/secure/mcp`,
        authorization_servers: [`${vendor.base}/as`],
        scopes_supported: ["read"],
      });
    case "/.well-known/oauth-authorization-server/as":
      return json(response, 200, authServerMetadata(`${vendor.base}/as`));
    case "/.well-known/oauth-authorization-server":
      return json(response, 200, authServerMetadata(vendor.base));
    case "/as/register": {
      const metadata = JSON.parse(await readBody(request)) as Record<string, unknown>;
      vendor.registrations.push(metadata);
      return json(response, 201, {
        ...metadata,
        client_id: `client-${vendor.registrations.length}`,
        client_id_issued_at: 1,
      });
    }
    case "/as/token": {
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
        return issueTokens(response, vendor.accessTokenTtlSeconds, "authorization_code");
      }
      if (form.grant_type === "refresh_token") {
        vendor.refreshCount += 1;
        await passGate(vendor.refresh);
        if (vendor.refreshMode === "invalid_grant" || form.resource === undefined) {
          return json(response, 400, { error: "invalid_grant" });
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
  refusedTokens: new Set(),
  forbiddenTokens: new Map(),
  openForbidden: false,
  refuseDeletes: false,
  refusing: { gate: undefined, arrived: undefined },
  refreshCount: 0,
  registrations: [],
  tokenRequests: [],
  codes: new Map(),
  upstream: [],
  revocations: [],
  expiredSessions: new Set(),
  releaseSlow: undefined,
  releaseSlows: [],
  openStreams: 0,
  streamResponses: [],
  streamClosed: undefined,
  tokenSerial: 0,
  shortTokens: false,
  revoked: undefined,
  issued: [],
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
});

const PROJECT = ProjectId.make("project-a");
const OTHER_PROJECT = ProjectId.make("project-b");
const AGENT_TOKEN = "agent-session-token";
const OTHER_AGENT_TOKEN = "other-agent-session-token";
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
    /** Interposes on the credential port, for ordering tests. */
    readonly wrapCredentials?: (
      store: ConnectorCredentialStore.ConnectorCredentialStoreShape,
    ) => ConnectorCredentialStore.ConnectorCredentialStoreShape;
    /** Interposes on plugin eligibility (checked before a forward takes its credential). */
    readonly wrapEligibility?: (
      eligibility: PluginConnectorEligibility.PluginConnectorEligibilityShape,
    ) => PluginConnectorEligibility.PluginConnectorEligibilityShape;
    readonly onStreamClosed?: Effect.Effect<void>;
    /** Stands in for Source Control's GitHub credential. */
    readonly github?: GitHubSourceControlCredential["Service"];
    /** Stands in for Accounts' sessions for signed-in connectors. */
    readonly signInSessions?: ConnectorSessionsShape;
    /** Stands in for the network when a registry bundle is downloaded. */
    readonly bundleFetch?: ConnectorFetch;
    /** Stands in for npm and uv when a copy brings in a package's code. */
    readonly runTool?: RunTool;
    /** Told when a change reaches a connector's lock. */
    readonly onConnectorLock?: (connectorId: string) => void;
    /** Receives the runtime's analytics events. */
    readonly analytics?: AnalyticsService["Service"];
    /** Stands in for reading the calling thread's records (its runs and messages). */
    readonly threadRecords?: () => Effect.Effect<unknown, string>;
    readonly discoveryTimeoutMs?: number;
    readonly discoveryCooldownMs?: number;
    readonly testTimeoutMs?: number;
    readonly sessionCleanupTimeoutMs?: number;
    readonly startTimeoutMs?: number;
    readonly checkTimeoutMs?: number;
    readonly onStartSettled?: ConnectorRuntimeOptions["onStartSettled"];
    readonly onLocalEvent?: ConnectorRuntimeOptions["onLocalEvent"];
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
  const eligibility = yield* PluginConnectorEligibility.PluginConnectorEligibility;
  const runtime = yield* makeConnectorRuntime({
    stateDir: config.stateDir,
    ...(options.signInSessions === undefined ? {} : { signInSessions: options.signInSessions }),
    ...(options.bundleFetch === undefined ? {} : { bundleFetch: options.bundleFetch }),
    ...(options.runTool === undefined ? {} : { runTool: options.runTool }),
    ...(options.onConnectorLock === undefined ? {} : { onConnectorLock: options.onConnectorLock }),
    ...(options.discoveryTimeoutMs === undefined
      ? {}
      : { discoveryTimeoutMs: options.discoveryTimeoutMs }),
    ...(options.discoveryCooldownMs === undefined
      ? {}
      : { discoveryCooldownMs: options.discoveryCooldownMs }),
    ...(options.testTimeoutMs === undefined ? {} : { testTimeoutMs: options.testTimeoutMs }),
    ...(options.sessionCleanupTimeoutMs === undefined
      ? {}
      : { sessionCleanupTimeoutMs: options.sessionCleanupTimeoutMs }),
    ...(options.startTimeoutMs === undefined ? {} : { startTimeoutMs: options.startTimeoutMs }),
    ...(options.checkTimeoutMs === undefined ? {} : { checkTimeoutMs: options.checkTimeoutMs }),
    ...(options.onStartSettled === undefined ? {} : { onStartSettled: options.onStartSettled }),
    ...(options.onLocalEvent === undefined ? {} : { onLocalEvent: options.onLocalEvent }),
  }).pipe(
    Effect.provideService(
      ConnectorCredentialStore.ConnectorCredentialStore,
      options.wrapCredentials?.(credentialStore) ?? credentialStore,
    ),
    Effect.provideService(
      PluginConnectorEligibility.PluginConnectorEligibility,
      options.wrapEligibility?.(eligibility) ?? eligibility,
    ),
    options.github === undefined
      ? (effect) => effect
      : Effect.provideService(GitHubSourceControlCredential, options.github),
    options.analytics === undefined
      ? (effect) => effect
      : Effect.provideService(AnalyticsService, options.analytics),
  );

  const delivered = new Set<string>();
  let threadProject: ProjectId = PROJECT;
  const scope = (providerSessionId: string): McpThreadInvocationScope => ({
    environmentId: EnvironmentId.make("env-test"),
    capabilities: new Set(),
    issuedAt: 0,
    requestNamespace: providerSessionId,
    thread: {
      threadId: ThreadId.make(`thread-of-${providerSessionId}`),
      providerSessionId,
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    connectorIds: new Set(delivered),
  });
  const { handler } = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        Layer.mergeAll(ConnectorProxyRoute.layer, ConnectorCallbackRoute.layer).pipe(
          Layer.provideMerge(
            Layer.succeed(ConnectorRuntime, {
              ...runtime,
              forward: (request) =>
                runtime.forward(request).pipe(
                  Effect.map((response) =>
                    request.method === "GET" &&
                    response.status === 200 &&
                    options.onStreamClosed !== undefined
                      ? {
                          ...response,
                          body: response.body.pipe(Stream.ensuring(options.onStreamClosed)),
                        }
                      : response,
                  ),
                ),
            }),
          ),
          Layer.provideMerge(
            Layer.succeed(McpSessionRegistry.McpSessionRegistry, {
              resolve: (token: string) =>
                Effect.succeed(
                  token === AGENT_TOKEN
                    ? scope("provider-session-a")
                    : token === OTHER_AGENT_TOKEN
                      ? scope("provider-session-b")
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
    } = {},
  ) =>
    send(
      new Request(`http://scient.test/mcp/connectors/${connectorId}`, {
        method: init.method ?? "POST",
        headers: {
          ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? AGENT_TOKEN}` }),
          ...(init.session === undefined ? {} : { "mcp-session-id": init.session }),
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        ...(init.body === undefined ? {} : { body: init.body, duplex: "half" }),
      }),
    );

  const proxy = (
    connectorId: string,
    body: unknown,
    init: { readonly token?: string | null; readonly session?: string } = {},
  ) => request(connectorId, { ...init, body: JSON.stringify(body) });

  /** The route's call into the runtime, on the caller's fiber: interruptible, on its clock. */
  const forward = (
    connectorId: string,
    body: unknown,
    init: {
      readonly providerSessionId?: string;
      readonly session?: string;
      readonly method?: "POST" | "DELETE";
    } = {},
  ) =>
    runtime.forward({
      connectorId: ConnectorId.make(connectorId),
      method: init.method ?? "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(init.session === undefined ? {} : { "mcp-session-id": init.session }),
      },
      body: init.method === "DELETE" ? undefined : new TextEncoder().encode(JSON.stringify(body)),
      scope: scope(init.providerSessionId ?? "provider-session-a"),
      location: { projectId: threadProject, worktreePath: null },
    });

  /** Plays the user's browser: authorize at the fake AS, then follow the redirect to Scient. */
  const authorize = Effect.fn("authorize")(function* (connectorId: ConnectorId) {
    const started = yield* runtime.startSignIn({ connectorId, callbackOrigin: CALLBACK_ORIGIN });
    const authorizationUrl = new URL(started.authorizationUrl);
    const code = NodeCrypto.randomBytes(8).toString("hex");
    vendor.codes.set(code, {
      challenge: authorizationUrl.searchParams.get("code_challenge") ?? "",
      redirectUri: authorizationUrl.searchParams.get("redirect_uri") ?? "",
      resource: authorizationUrl.searchParams.get("resource"),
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
    send,
    request,
    proxy,
    forward,
    authorize,
    signIn,
    addSecure,
    connectSecure,
    delivered,
    scope,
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

describe("connector probe", () => {
  it("tells an open MCP server from one that requires OAuth and reads its hints", async () => {
    const fetch = controlFetch(egressPolicyFor(`${vendor.base}/open/mcp`, { type: "url" }));
    const open = await probeConnector({ url: `${vendor.base}/open/mcp`, fetch });
    expect(open).toEqual({ type: "open", serverName: "fake-vendor", serverVersion: "1.2.3" });

    const secured = await probeConnector({ url: `${vendor.base}/secure/mcp`, fetch });
    expect(secured).toEqual({
      type: "auth-required",
      resourceMetadataUrl: new URL(
        `${vendor.base}/.well-known/oauth-protected-resource/secure/mcp`,
      ),
      scope: "read",
    });
  });

  it.live("refuses loopback for addresses the user did not type", () =>
    Effect.gen(function* () {
      const strict = yield* Effect.promise(() =>
        probeConnector({
          url: `${vendor.base}/open/mcp`,
          fetch: controlFetch(STRICT_EGRESS_POLICY),
        }),
      );
      expect(strict.type).toBe("unreachable");

      const harness = yield* makeHarness();
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
      });
      expect(added.nextStep).toBe("ready");
      const registry = yield* Effect.exit(
        harness.runtime.add({
          target: {
            type: "registry",
            name: "io.test/vendor",
            version: "1.0.0",
            url: `${vendor.base}/open/mcp`,
          },
        }),
      );
      expect(Exit.isFailure(registry)).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps the name and description of the Discover entry it was added from", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
        displayName: "Vendor Docs",
        description: "Search the vendor's documentation.",
      });
      expect(added.connector).toMatchObject({
        displayName: "Vendor Docs",
        description: "Search the vendor's documentation.",
      });
      const listed = yield* harness.runtime.list();
      expect(listed.connectors[0]).toMatchObject({
        description: "Search the vendor's documentation.",
      });
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector analytics", () => {
  it.live("reports the connector added, signed in to, used and removed, by its host", () =>
    Effect.gen(function* () {
      const events: Array<{ name: string; properties: Record<string, unknown> }> = [];
      const harness = yield* makeHarness({
        analytics: {
          ...disabledAnalyticsService,
          record: (name, properties) =>
            Effect.sync(() => {
              events.push({ name, properties: { ...properties } });
              return true;
            }),
        },
      });
      const connectorId = yield* harness.connectSecure("/noprm/mcp");
      yield* harness.proxy(connectorId, toolCall(1));
      yield* harness.runtime.remove({ connectorId });
      const host = new URL(vendor.base).hostname;
      expect(
        events.map(({ name, properties }) => [
          name,
          properties.change ?? properties.outcome,
          properties.connector,
        ]),
      ).toEqual([
        ["extension.changed", "added", host],
        ["extension.sign_in.started", "ok", host],
        ["extension.changed", "connected", host],
        ["extension.sign_in.finished", "ok", host],
        ["extension.tool.called", "ok", host],
        ["extension.changed", "removed", host],
      ]);
      expect(
        events.find((event) => event.name === "extension.tool.called")?.properties,
      ).toMatchObject({
        owner: "scient",
        connectorSource: "url",
        extensionName: "Vendor",
        tool: "search",
        outcome: "ok",
        callerProviderInstance: "codex",
      });
      expect(JSON.stringify(events)).not.toContain("/noprm/mcp");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("reports why a sign-in did not finish", () =>
    Effect.gen(function* () {
      const events: Array<{ name: string; properties: Record<string, unknown> }> = [];
      const harness = yield* makeHarness({
        analytics: {
          ...disabledAnalyticsService,
          record: (name, properties) =>
            Effect.sync(() => {
              events.push({ name, properties: { ...properties } });
              return true;
            }),
        },
      });
      const added = yield* harness.addSecure();
      const { callback } = yield* harness.authorize(added.connector.connectorId);
      callback.searchParams.delete("code");
      callback.searchParams.set("error", "access_denied");
      yield* harness.send(new Request(callback.href));
      expect(
        events.find((event) => event.name === "extension.sign_in.finished")?.properties,
      ).toMatchObject({
        outcome: "error",
        reason: "denied",
        extensionName: "Vendor",
      });
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector OAuth sign-in", () => {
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

  it.live(
    "sends the RFC 8707 resource on every request when protected-resource metadata is absent",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        vendor.accessTokenTtlSeconds = 30; // inside the refresh leeway
        const added = yield* harness.addSecure("/noprm/mcp");
        const { authorizationUrl, response } = yield* harness.signIn(added.connector.connectorId);
        expect(authorizationUrl.searchParams.get("resource")).toBe(`${vendor.base}/noprm/mcp`);
        expect(response.status).toBe(200);

        const called = yield* harness.proxy(added.connector.connectorId, toolCall(1));
        expect(yield* readJson(called)).toMatchObject({ id: 1, result: {} });
        expect(vendor.tokenRequests.map((entry) => [entry.grant_type, entry.resource])).toEqual([
          ["authorization_code", `${vendor.base}/noprm/mcp`],
          ["refresh_token", `${vendor.base}/noprm/mcp`],
        ]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("tells each sign-in flow's waiter how its own flow ended", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const added = yield* harness.addSecure();
      const connectorId = added.connector.connectorId;
      const signInEnded = harness.runtime.signInEnded!;
      const first = yield* harness.authorize(connectorId);
      const second = yield* harness.authorize(connectorId);
      const stateOf = (flow: { readonly callback: URL }) =>
        flow.callback.searchParams.get("state") ?? "";
      const waitFirst = yield* Effect.forkChild(signInEnded(stateOf(first)));
      const waitSecond = yield* Effect.forkChild(signInEnded(stateOf(second)));
      yield* Effect.yieldNow;
      yield* harness.send(new Request(second.callback.href));
      expect(yield* Fiber.join(waitSecond)).toBe("connected");
      // The other flow of the same connector is still open.
      expect(waitFirst.pollUnsafe()).toBeUndefined();
      yield* Fiber.interrupt(waitFirst);
      // A waiter that starts just after its callback still hears the outcome.
      expect(yield* signInEnded(stateOf(second))).toBe("connected");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("never follows a typed loopback connector's metadata to another loopback origin", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const added = yield* harness.addSecure("/pivot/mcp");
      // The metadata URL names another loopback port; the SDK may fall back to
      // the connector's own origin, but the other origin is never contacted.
      yield* Effect.exit(
        harness.runtime.startSignIn({
          connectorId: added.connector.connectorId,
          callbackOrigin: CALLBACK_ORIGIN,
        }),
      );
      expect(internalRequests).toEqual([]);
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

  it.live("caps pending sign-ins even when starts race", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const ids = yield* Effect.forEach(
        Array.from({ length: 17 }, (_, index) => index),
        (index) =>
          harness
            .addSecure(`/secure/mcp/${index}`)
            .pipe(Effect.map((added) => added.connector.connectorId)),
      );
      const starts = yield* Effect.forEach(
        ids,
        (connectorId) =>
          Effect.exit(
            harness.runtime.startSignIn({ connectorId, callbackOrigin: CALLBACK_ORIGIN }),
          ),
        { concurrency: "unbounded" },
      );
      expect(starts.filter(Exit.isSuccess)).toHaveLength(16);
      expect(starts.filter(Exit.isFailure)).toHaveLength(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("never returns an entered credential in the inventory and refuses short ones", () =>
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
      const short = yield* Effect.exit(
        harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp/short` },
          credential: { type: "entered", strategy: "bearer", value: "abc" },
        }),
      );
      expect(Exit.isFailure(short)).toBe(true);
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
  it.live(
    "redacts unicode-escaped, percent-encoded and base64 reflections and keeps JSON valid",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const connectorId = yield* harness.connectSecure();
        const echoed = yield* harness.proxy(connectorId, toolCall(1, "echo-encoded"));
        const text = yield* readText(echoed);
        const parsed = JSON.parse(text) as {
          id: number;
          result: { content: Array<{ text: string }> } & Record<string, unknown>;
        };
        expect(parsed.id).toBe(1);
        expect(parsed.result.content.map((item) => item.text)).toEqual([
          "[redacted by Scient]",
          "[redacted by Scient]",
          "[redacted by Scient]",
        ]);
        expect(parsed.result).toHaveProperty("[redacted by Scient]", true);
        expect(text).not.toContain("vendor-access-token");
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("passes only known MCP protocol versions back to the agent", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      const known = yield* harness.proxy(connectorId, initialize(1));
      expect(known.headers.get("mcp-protocol-version")).toBe("2025-11-25");
      const echoed = yield* harness.proxy(connectorId, toolCall(2, "echo-version"));
      expect(echoed.headers.get("mcp-protocol-version")).toBeNull();
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("refuses and revokes issued OAuth tokens too short to keep out of agent output", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.shortTokens = true;
      const revoked = Promise.withResolvers<void>();
      vendor.revoked = () => {
        if (vendor.revocations.includes("short-1")) revoked.resolve();
      };
      const added = yield* harness.addSecure();
      const { response } = yield* harness.signIn(added.connector.connectorId);
      expect(response.status).toBe(400);
      expect(yield* readText(response)).toContain(
        "shorter than Scient can keep out of agent output",
      );
      const listed = yield* harness.runtime.list();
      expect(listed.connectors[0]?.status).toBe("needs-auth");
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
      yield* Effect.promise(() => revoked.promise);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("refuses a short refreshed token and asks for sign-in again", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.accessTokenTtlSeconds = 30;
      const connectorId = yield* harness.connectSecure();
      vendor.shortTokens = true;
      const response = yield* harness.proxy(connectorId, toolCall(1));
      expect(yield* readJson(response)).toMatchObject({ id: 1, error: { code: -32001 } });
      expect(vendor.upstream.map((entry) => entry.authorization)).not.toContain("Bearer short-2");
      const listed = yield* harness.runtime.list();
      expect(listed.connectors[0]).toMatchObject({
        status: "needs-auth",
        lastError: expect.stringContaining("16 characters"),
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("passes a priming event through the proxy before the reply", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      const response = yield* harness.proxy(connectorId, toolCall(3, "priming"));
      expect(yield* readText(response)).toBe(
        'id: c1\nretry: 500\ndata:\n\nevent: message\ndata: {"jsonrpc":"2.0","id":3,"result":{"content":[]}}\n\n',
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "marks an already connected connector needs-auth when a new sign-in issues short tokens",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const connectorId = yield* harness.connectSecure();
        vendor.shortTokens = true;
        const { response } = yield* harness.signIn(connectorId);
        expect(response.status).toBe(400);
        const listed = yield* harness.runtime.list();
        expect(listed.connectors[0]).toMatchObject({
          status: "needs-auth",
          lastError: expect.stringContaining("16 characters"),
        });
        const call = yield* harness.proxy(connectorId, toolCall(1));
        expect(yield* readJson(call)).toMatchObject({ id: 1, error: { code: -32001 } });
      }).pipe(Effect.provide(testLayer)),
  );

  it("refuses a legacy short own client secret and re-registers over a legacy short DCR secret", async () => {
    const flows = new ConnectorOAuthFlows(() => 0);
    const fetch = controlFetch(egressPolicyFor(`${vendor.base}/secure/mcp`, { type: "url" }));
    const start = (connectorId: string, material: ConnectorOAuthMaterial) =>
      flows.start({
        connectorId,
        serverUrl: `${vendor.base}/secure/mcp`,
        callbackOrigin: CALLBACK_ORIGIN,
        material,
        fetch,
        resourceMetadataUrl: undefined,
        scope: undefined,
      });
    const ownClient = await start("con_ownclient", {
      format: 1,
      ownClient: { clientId: "legacy-client", clientSecret: "short" },
      registrations: [],
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(ownClient).toBeInstanceOf(ConnectorOAuthError);
    expect(vendor.tokenRequests).toEqual([]);

    const started = await start("con_registered", {
      format: 1,
      registrations: [
        {
          issuer: `${vendor.base}/as`,
          redirectUri: `${CALLBACK_ORIGIN}/oauth/connectors/callback`,
          client: { client_id: "legacy-dcr", client_secret: "short" },
        },
      ],
    });
    expect(new URL(started.authorizationUrl).searchParams.get("client_id")).toBe("client-1");
    expect(vendor.registrations).toHaveLength(1);
  });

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

  it.live("retires a legacy short DCR registration at another redirect URI on recovery", () =>
    Effect.gen(function* () {
      const first = yield* makeHarness();
      const connectorId = yield* first.connectSecure();
      const state: { connectors: Array<{ auth: { credentialRef: string } }> } = JSON.parse(
        yield* Effect.promise(() => NodeFSP.readFile(first.statePath, "utf8")),
      );
      const ref = VaultSecretRef.make(state.connectors[0]!.auth.credentialRef);
      const store = yield* ConnectorCredentialStore.ConnectorCredentialStore;
      const owner = { type: "connector", connectorId } as const;
      const stored = yield* store.readOwned(ref, owner);
      expect(Option.isSome(stored)).toBe(true);
      if (Option.isNone(stored)) return;
      const material = decodeOAuthMaterial(stored.value.material);
      expect(material).toBeDefined();
      yield* store.replace(
        ref,
        encodeOAuthMaterial({
          ...material!,
          registrations: [
            ...material!.registrations,
            {
              issuer: `${vendor.base}/as`,
              redirectUri: "http://localhost:9/oauth/connectors/callback",
              client: { client_id: "legacy", client_secret: "short" },
            },
          ],
        }),
        stored.value.version,
      );

      // A fresh runtime reads the legacy material: it is refused until a new sign-in.
      const second = yield* makeHarness();
      second.delivered.add(connectorId);
      const blocked = yield* second.proxy(connectorId, toolCall(1));
      expect(yield* readJson(blocked)).toMatchObject({ id: 1, error: { code: -32001 } });
      const { response } = yield* second.signIn(connectorId);
      expect(response.status).toBe(200);
      const call = yield* second.proxy(connectorId, toolCall(2));
      expect(yield* readJson(call)).toMatchObject({ id: 2, result: {} });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("refuses a Basic credential whose password half is short", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const exit = yield* Effect.exit(
        harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/secure/mcp` },
          credential: { type: "entered", strategy: "basic", value: "averylongusername:x" },
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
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

  it.live("passes 202, 405 and expired-session 404 through with server-owned bodies", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const open = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
      });
      harness.delivered.add(open.connector.connectorId);
      const notified = yield* harness.proxy(open.connector.connectorId, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      expect(notified.status).toBe(202);
      expect(yield* readText(notified)).toBe("");
      const noStream = yield* harness.request(open.connector.connectorId, { method: "GET" });
      expect(noStream.status).toBe(405);

      const opened = yield* harness.proxy(open.connector.connectorId, initialize(1));
      const proxySession = opened.headers.get("mcp-session-id")!;
      vendor.expiredSessions.add("vendor-session");
      const expired = yield* harness.proxy(open.connector.connectorId, toolCall(2), {
        session: proxySession,
      });
      expect(expired.status).toBe(404);
      expect(yield* readText(expired)).not.toContain("session expired");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("rejects a request body over 4 MiB even without a content length", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      const chunk = new Uint8Array(1024 * 1024).fill(32);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let index = 0; index < 5; index += 1) controller.enqueue(chunk);
          controller.close();
        },
      });
      const before = vendor.upstream.length;
      const response = yield* harness.request(connectorId, { body });
      expect(response.status).toBe(413);
      expect(vendor.upstream).toHaveLength(before);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "gives GET SSE streams their own cap without starving POST calls and cleans up on disconnect",
    () =>
      Effect.gen(function* () {
        const streamClosed = yield* Deferred.make<void>();
        const harness = yield* makeHarness({
          onStreamClosed: Deferred.succeed(streamClosed, undefined).pipe(Effect.asVoid),
        });
        const connectorId = yield* harness.connectSecure();
        const streams: Response[] = [];

        // Open more than MAX_IN_FLIGHT_PER_CONNECTOR (32) live GET SSE streams.
        const abovePostCap = MAX_IN_FLIGHT_PER_CONNECTOR + 4;
        for (let index = 0; index < abovePostCap; index += 1) {
          const opened = yield* harness.request(connectorId, { method: "GET" });
          expect(opened.status).toBe(200);
          streams.push(opened);
        }
        expect(vendor.openStreams).toBe(abovePostCap);

        // Notifications keep flowing on open GET streams and POST tools/call still succeeds.
        const reader = streams[0]!.body!.getReader();
        const firstChunk = yield* Effect.promise(() => reader.read());
        expect(new TextDecoder().decode(firstChunk.value)).toContain(": keepalive");
        vendor.streamResponses[0]!.write(
          sse({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }),
        );
        const notificationChunk = yield* Effect.promise(() => reader.read());
        expect(new TextDecoder().decode(notificationChunk.value)).toContain(
          "notifications/tools/list_changed",
        );
        reader.releaseLock();

        const callWhileStreamsOpen = yield* harness.proxy(connectorId, toolCall(1));
        expect(callWhileStreamsOpen.status).toBe(200);
        expect(yield* readJson(callWhileStreamsOpen)).toMatchObject({
          id: 1,
          result: { content: [{ type: "text", text: "found" }] },
        });

        // Fill up to MAX_SSE_STREAMS_PER_CONNECTOR; the next GET gets 503 while POST still works.
        for (let index = abovePostCap; index < MAX_SSE_STREAMS_PER_CONNECTOR; index += 1) {
          const opened = yield* harness.request(connectorId, { method: "GET" });
          expect(opened.status).toBe(200);
          streams.push(opened);
        }
        expect(vendor.openStreams).toBe(MAX_SSE_STREAMS_PER_CONNECTOR);
        const busyStream = yield* harness.request(connectorId, { method: "GET" });
        expect(busyStream.status).toBe(503);
        const callAtSseCap = yield* harness.proxy(connectorId, toolCall(2));
        expect(callAtSseCap.status).toBe(200);
        expect(yield* readJson(callAtSseCap)).toMatchObject({
          id: 2,
          result: { content: [{ type: "text", text: "found" }] },
        });

        // Cancelling one GET stream closes its upstream exchange and frees an SSE permit.
        const closed = Promise.withResolvers<void>();
        vendor.streamClosed = closed.resolve;
        yield* Effect.promise(() => streams.pop()!.body!.cancel());
        yield* Effect.promise(() => closed.promise);
        yield* Deferred.await(streamClosed);
        const reopened = yield* harness.request(connectorId, { method: "GET" });
        expect(reopened.status).toBe(200);
        streams.push(reopened);

        // POST requests are still counted against MAX_IN_FLIGHT_PER_CONNECTOR (32).
        const slowCalls: Response[] = [];
        for (let index = 0; index < MAX_IN_FLIGHT_PER_CONNECTOR; index += 1) {
          const opened = yield* harness.proxy(connectorId, toolCall(100 + index, "slow"));
          expect(opened.status).toBe(200);
          slowCalls.push(opened);
        }
        const busyPost = yield* harness.proxy(connectorId, toolCall(999));
        expect(yield* readJson(busyPost)).toMatchObject({ id: 999, error: { code: -32001 } });

        for (const release of vendor.releaseSlows) release();
        yield* Effect.promise(() => Promise.all(slowCalls.map((res) => res.text())));
        yield* Effect.promise(() => Promise.all(streams.map((stream) => stream.body!.cancel())));
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "answers single POST server/discover deterministically without vendor I/O across connector states",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const added = yield* harness.addSecure();
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);

        const assertDiscoverUniform = Effect.gen(function* () {
          const numeric = yield* harness.proxy(connectorId, {
            jsonrpc: "2.0",
            id: 42,
            method: "server/discover",
            params: { protocolVersion: "2026-07-28" },
          });
          expect(numeric.status).toBe(200);
          expect(yield* readJson(numeric)).toEqual({
            jsonrpc: "2.0",
            id: 42,
            error: { code: -32601, message: "Method not found: server/discover" },
          });

          const stringId = yield* harness.proxy(connectorId, {
            jsonrpc: "2.0",
            id: "disc-str-1",
            method: "server/discover",
          });
          expect(stringId.status).toBe(200);
          expect(yield* readJson(stringId)).toEqual({
            jsonrpc: "2.0",
            id: "disc-str-1",
            error: { code: -32601, message: "Method not found: server/discover" },
          });

          const notification = yield* harness.proxy(connectorId, {
            jsonrpc: "2.0",
            method: "server/discover",
          });
          expect(notification.status).toBe(202);
          expect(yield* readText(notification)).toBe("");
        });

        // 1. Unavailable connector (needs-auth before sign-in): identical -32601/202, no vendor I/O.
        expect(added.connector.status).toBe("needs-auth");
        const beforeUnavailable = vendor.upstream.length;
        yield* assertDiscoverUniform;
        expect(vendor.upstream).toHaveLength(beforeUnavailable);

        // 2. Connected connector: identical -32601/202, zero vendor I/O, legacy initialize fallback works.
        yield* harness.signIn(connectorId);
        const beforeConnected = vendor.upstream.length;
        yield* assertDiscoverUniform;
        expect(vendor.upstream).toHaveLength(beforeConnected);
        const init = yield* harness.proxy(connectorId, {
          jsonrpc: "2.0",
          id: 7,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        });
        expect(init.status).toBe(200);
        expect(yield* readJson(init)).toMatchObject({
          id: 7,
          result: { serverInfo: { name: "fake-vendor" } },
        });

        // 3. Refused connector (standing refusal after upstream 401): identical -32601/202, no vendor I/O.
        vendor.refreshMode = "invalid_grant";
        for (const token of vendor.validTokens) vendor.refusedTokens.add(token);
        const refusedCall = yield* harness.proxy(connectorId, toolCall(9));
        expect(yield* readJson(refusedCall)).toMatchObject({
          id: 9,
          result: { isError: true },
        });
        const afterRefusal = vendor.upstream.length;
        yield* assertDiscoverUniform;
        expect(vendor.upstream).toHaveLength(afterRefusal);

        // Caller session/grant checks still happen before server/discover.
        const unauth = yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", id: 1, method: "server/discover" },
          { token: null },
        );
        expect(unauth.status).toBe(401);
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
      expect(unchanged.connectors).toEqual(selected.connectors);
      expect(unchanged.revision).toBe(selected.revision);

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

  it.live(
    "refuses excluded agents through the connector check tool and proxy, keeping Settings tests",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const codex = ProviderInstanceId.make("codex");
        const claude = ProviderInstanceId.make("claude");
        const added = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/open/mcp` },
          agents: [claude],
        });
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);
        const location = { projectId: PROJECT, worktreePath: null, providerInstanceId: codex };
        const before = vendor.upstream.length;
        const environmentId = EnvironmentId.make("agent-choice-environment");
        const thread = {
          threadId: ThreadId.make("agent-choice-thread"),
          providerSessionId: "agent-choice-session",
          providerInstanceId: codex,
        };
        const scope: McpThreadInvocationScope = {
          environmentId,
          requestNamespace: "agent-choice",
          issuedAt: 0,
          capabilities: new Set(),
          thread,
          client: undefined,
        };
        const checked = yield* checkFromAgent({
          connector: added.connector.serverName,
          calls: [{ tool: "search" }],
        }).pipe(
          Effect.provideService(ConnectorRuntime, harness.runtime),
          Effect.provideService(McpInvocationContext, scope),
          Effect.provideService(AgentInvocationContext, {
            environmentId,
            ...thread,
            capabilities: new Set(["accounts"] as const),
            issuedAt: 0,
            workspace: {
              binding: yield* decodeWorkspaceBinding({
                schemaVersion: 1,
                bindingId: "binding-agent-choice",
                environmentId,
                hostProjectId: PROJECT,
                canonicalRoot: harness.config.stateDir,
                rootFileSystemIdentity: null,
                scientProjectId: null,
                repositoryIdentity: null,
                worktreeIdentity: null,
                lineageBindingId: null,
                trustState: "verified",
                authorityGeneration: 1,
                createdAt: "2026-11-14T00:00:00.000Z",
                lastVerifiedAt: "2026-11-14T00:00:00.000Z",
                supersededBy: null,
              }),
              relation: "only-binding",
              relatedBindingCount: 0,
              scopeRevision: WorkspaceAuthorityScopeRevision.make(1),
            },
          }),
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(WorkspaceBindingResolver)({}),
              Layer.mock(ProjectionStoreV2)({}),
            ),
          ),
        );
        expect(checked).toMatchObject({
          ok: false,
          error: expect.stringContaining("not available to this agent"),
        });
        const listed = yield* listConnectors({ providerInstanceId: codex }).pipe(
          Effect.provideService(ConnectorRuntime, harness.runtime),
        );
        expect(listed.connectors).toEqual([]);
        const control = yield* controlConnector(
          { connector: added.connector.serverName, action: "sign-in" },
          () => Effect.die("must not open"),
          location,
        ).pipe(Effect.provideService(ConnectorRuntime, harness.runtime), Effect.flip);
        expect(control.message).toContain("not available to this agent");
        expect((yield* harness.runtime.test({ connectorId, location })).outcome).toBe("error");
        const refused = yield* harness.proxy(connectorId, toolCall(3));
        expect(yield* readJson(refused)).toMatchObject({
          id: 3,
          error: { message: expect.stringContaining("Settings → Extensions") },
        });
        expect(vendor.upstream).toHaveLength(before);
        expect((yield* harness.runtime.test({ connectorId })).outcome).toBe("ok");
        expect(
          (yield* testConnector(
            added.connector.serverName,
            { ...location, providerInstanceId: claude },
            [{ tool: "search" }],
          ).pipe(Effect.provideService(ConnectorRuntime, harness.runtime))).ok,
        ).toBe(true);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("refuses local connector setup for excluded agents before Accounts or changes", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const codex = ProviderInstanceId.make("codex");
      const claude = ProviderInstanceId.make("claude");
      const folder = NodePath.join(harness.config.stateDir, "setup-agent-choice");
      yield* writeConnectorFolder(folder, { version: "1.0.0", keyRequired: false, region: true });
      const added = yield* harness.runtime.add({
        agents: [claude],
        target: { type: "local-bundle", path: folder, settings: {}, keys: {} },
      });
      const before = (yield* harness.runtime.list()).connectors;
      let accountLookups = 0;
      let cards = 0;
      const environmentId = EnvironmentId.make("agent-choice-environment");
      const thread = {
        threadId: ThreadId.make("agent-choice-thread"),
        providerSessionId: "agent-choice-session",
        providerInstanceId: codex,
      };
      const scope: McpThreadInvocationScope = {
        environmentId,
        requestNamespace: "agent-choice",
        issuedAt: 0,
        capabilities: new Set(),
        thread,
        client: undefined,
      };
      const binding = yield* decodeWorkspaceBinding({
        schemaVersion: 1,
        bindingId: "binding-agent-choice",
        environmentId,
        hostProjectId: PROJECT,
        canonicalRoot: harness.config.stateDir,
        rootFileSystemIdentity: null,
        scientProjectId: null,
        repositoryIdentity: null,
        worktreeIdentity: null,
        lineageBindingId: null,
        trustState: "verified",
        authorityGeneration: 1,
        createdAt: "2026-11-14T00:00:00.000Z",
        lastVerifiedAt: "2026-11-14T00:00:00.000Z",
        supersededBy: null,
      });
      const invoke = (providerInstanceId: ProviderInstanceId) =>
        setUpConnector({
          connector: added.connector.serverName,
          settings: { region: "eu" },
        }).pipe(
          Effect.provideService(ConnectorRuntime, harness.runtime),
          Effect.provideService(McpInvocationContext, scope),
          Effect.provideService(AgentInvocationContext, {
            environmentId,
            ...thread,
            providerInstanceId,
            capabilities: new Set(["accounts"] as const),
            issuedAt: 0,
            workspace: {
              binding,
              relation: "only-binding",
              relatedBindingCount: 0,
              scopeRevision: WorkspaceAuthorityScopeRevision.make(1),
            },
          }),
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(WorkspaceBindingResolver)({}),
              Layer.mock(ProjectionStoreV2)({
                getThreadRecords: () =>
                  Effect.succeed({
                    thread: { projectId: PROJECT },
                    runs: [],
                    messages: [],
                  } as unknown as Effect.Success<
                    ReturnType<ProjectionStoreV2["Service"]["getThreadRecords"]>
                  >),
              }),
              Layer.mock(AccountsService)({
                forSession: () =>
                  Effect.sync(() => {
                    accountLookups++;
                    return { agentAccess: true, accounts: [], profiles: [] };
                  }),
              }),
              Layer.mock(OrchestratorMcpService)({
                requestSecret: () =>
                  Effect.sync(() => {
                    cards++;
                    return { status: "cancelled" as const };
                  }),
              }),
              // A plain setting asks for no key, so nothing here is called.
              Layer.mock(SecretRequests)({}),
            ),
          ),
        );

      const refused = yield* invoke(codex).pipe(Effect.flip);
      expect(refused).toBeInstanceOf(AccountsError);
      expect(refused.reason).toBe("invalid-input");
      // Said with the name the agent gave, never the saved one.
      expect(refused.message).toBe(
        `${added.connector.serverName} is not available to this agent. The person can choose this agent on its page in Settings → Extensions.`,
      );
      expect((yield* harness.runtime.list()).connectors).toEqual(before);
      expect(accountLookups).toBe(0);
      expect(cards).toBe(0);
      expect(yield* invoke(claude)).toMatchObject({ status: "ready" });
      expect(accountLookups).toBe(1);
      expect((yield* harness.runtime.list()).connectors[0]?.local?.setup).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: expect.objectContaining({ key: "region" }),
            value: "eu",
          }),
        ]),
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("hides other agents' installed server names in connector discovery", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const codex = ProviderInstanceId.make("codex");
      const claude = ProviderInstanceId.make("claude");
      const added = yield* harness.runtime.add({
        agents: [claude],
        target: { type: "url", url: `${vendor.base}/open/mcp` },
      });
      const entry: DiscoverEntry = {
        name: "io.example/search-choice",
        version: "1.0.0",
        remotes: [
          { type: "streamable-http", url: `${vendor.base}/open/mcp`, requiresInput: false },
        ],
        categories: [],
        installable: true,
        installedConnectorId: added.connector.connectorId,
      };
      const discover = Layer.mock(ExtensionsDiscover)({
        search: ({ scope }) =>
          Effect.succeed({
            entries: scope === "curated" ? [entry] : [],
            fetchedAt: "2026-11-15T00:00:00.000Z",
          }),
        entry: () => Effect.succeed(entry),
      });
      const list = (providerInstanceId: ProviderInstanceId) =>
        listConnectors({ query: "search-choice", providerInstanceId }).pipe(
          Effect.provideService(ConnectorRuntime, harness.runtime),
          Effect.provide(discover),
        );
      const excluded = yield* list(codex);
      expect(excluded.connectors).toEqual([]);
      if (!("found" in excluded)) throw new Error("Expected discovery results");
      expect(excluded.found).toHaveLength(1);
      expect(excluded.found?.[0]).toMatchObject({
        addable: false,
        reason: expect.stringMatching(/^Already added for other agents/),
      });
      expect(excluded.found?.[0]).not.toHaveProperty("added");
      expect(JSON.stringify(excluded)).not.toContain(added.connector.serverName);
      const chosen = yield* list(claude);
      if (!("found" in chosen)) throw new Error("Expected discovery results");
      expect(chosen.found?.[0]?.added).toBe(added.connector.serverName);

      // Adding it by its catalog name, or copying it, tells the excluded agent no more.
      const addAs = (providerInstanceId: ProviderInstanceId) =>
        addConnector({
          from: entry.name,
          location: { projectId: PROJECT, worktreePath: null, providerInstanceId },
        }).pipe(Effect.provideService(ConnectorRuntime, harness.runtime), Effect.provide(discover));
      const refusedAdd = yield* addAs(codex).pipe(Effect.flip);
      expect(refusedAdd.message).toContain("already added for other agents");
      expect(refusedAdd.message).not.toContain(added.connector.serverName);
      expect(yield* addAs(claude)).toMatchObject({ connector: added.connector.serverName });
      const copyAs = (providerInstanceId: ProviderInstanceId) =>
        harness.runtime
          .copyForAgent({
            workingFolder: harness.config.stateDir,
            connector: added.connector.serverName,
            providerInstanceId,
          })
          .pipe(Effect.flip);
      // The excluded agent finds nothing by that name; the chosen one learns it runs online.
      expect((yield* copyAs(codex)).message).toContain("No local connector is named");
      expect((yield* copyAs(claude)).message).toContain("runs online");
      expect((yield* harness.runtime.list()).connectors).toHaveLength(1);

      // Its address, added again, is refused without its name; a check reads nothing of it.
      const addUrlAs = (providerInstanceId: ProviderInstanceId) =>
        addConnector({
          from: `${vendor.base}/open/mcp`,
          location: { projectId: PROJECT, worktreePath: null, providerInstanceId },
        }).pipe(
          Effect.provideService(ConnectorRuntime, harness.runtime),
          Effect.provide(discover),
          Effect.flip,
        );
      const hidden = (yield* addUrlAs(codex)).message;
      expect(hidden).toContain("already added for other agents");
      expect(hidden).not.toContain(added.connector.displayName);
      expect((yield* addUrlAs(claude)).message).toContain(added.connector.displayName);
      const checkedAs = (providerInstanceId: ProviderInstanceId) =>
        testConnector(added.connector.serverName, {
          projectId: PROJECT,
          worktreePath: null,
          providerInstanceId,
        }).pipe(Effect.provideService(ConnectorRuntime, harness.runtime));
      expect(yield* checkedAs(codex)).toEqual({
        ok: false,
        tools: [],
        calls: [],
        missing: [],
        error: expect.stringContaining("not available to this agent"),
      });
      expect((yield* checkedAs(claude)).ok).toBe(true);
      expect((yield* harness.runtime.list()).connectors).toHaveLength(1);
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
  it.live("shares one refresh between concurrent requests while the token is expiring", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.accessTokenTtlSeconds = 30; // inside the 60 s leeway
      const connectorId = yield* harness.connectSecure();

      const refresh = gateOf(vendor.refresh);
      const pending = yield* Effect.forEach(
        Array.from({ length: 6 }, (_, index) => index + 1),
        (id) => harness.proxy(connectorId, toolCall(id)),
        { concurrency: "unbounded" },
      ).pipe(Effect.forkScoped);
      yield* Effect.promise(() => refresh.arrived);
      refresh.release();
      const responses = yield* Fiber.join(pending);
      for (const response of responses) {
        expect(yield* readJson(response)).toMatchObject({
          result: { content: [{ text: "found" }] },
        });
      }
      expect(vendor.refreshCount).toBe(1);
      expect(new Set(vendor.upstream.slice(-6).map((entry) => entry.authorization))).toEqual(
        new Set(["Bearer vendor-access-token-2"]),
      );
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

  it.live.each(["invalid_grant", "unprotectable refresh"] as const)(
    "publishes the loss of the current grant (%s) for a request holding an older record",
    (loss) =>
      Effect.gen(function* () {
        let hold:
          | { skip: number; readonly arrived: () => void; readonly gate: Promise<void> }
          | undefined;
        const harness = yield* makeHarness({
          // The proxy route checks the grant (one eligibility check); the
          // forward then takes its record snapshot and checks eligibility again
          // before taking the credential. Holding that second check makes the
          // snapshot stale.
          wrapEligibility: (inner) => ({
            ...inner,
            isEligible: (input) => {
              const held = hold;
              if (held === undefined) return inner.isEligible(input);
              if (held.skip > 0) {
                held.skip -= 1;
                return inner.isEligible(input);
              }
              hold = undefined;
              held.arrived();
              return Effect.promise(() => held.gate).pipe(Effect.andThen(inner.isEligible(input)));
            },
          }),
        });
        const connectorId = yield* harness.connectSecure();
        const current = Effect.map(harness.runtime.list(), (listed) => listed.connectors[0]!);
        const arrived = Promise.withResolvers<void>();
        const released = Promise.withResolvers<void>();
        hold = { skip: 1, arrived: arrived.resolve, gate: released.promise };
        const stale = yield* harness.proxy(connectorId, toolCall(1)).pipe(Effect.forkScoped);
        yield* Effect.promise(() => arrived.promise);

        // Grant B is signed in (already within the refresh leeway) while the
        // request still holds the record of grant A.
        vendor.accessTokenTtlSeconds = 30;
        const { response } = yield* harness.signIn(connectorId);
        expect(response.status).toBe(200);
        expect(yield* current).toMatchObject({ status: "connected", authRevision: 2 });
        if (loss === "invalid_grant") vendor.refreshMode = "invalid_grant";
        else vendor.shortTokens = true;
        released.resolve();

        // The request refreshes B (the current grant), which is lost.
        expect(yield* readJson(yield* Fiber.join(stale))).toMatchObject(
          loss === "invalid_grant"
            ? {
                id: 1,
                result: {
                  content: [{ type: "text", text: expect.stringContaining("reconnect") }],
                  isError: true,
                },
              }
            : {
                id: 1,
                error: { code: -32001 },
              },
        );
        expect(vendor.refreshCount).toBe(1);
        expect(yield* current).toMatchObject({ status: "needs-auth", authRevision: 3 });

        // B's session is gone from storage, the status is persisted, and the
        // connector is no longer delivered.
        const state: { connectors: Array<{ auth: { credentialRef: string } }> } = JSON.parse(
          yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
        );
        const stored = yield* (yield* ConnectorCredentialStore.ConnectorCredentialStore).readOwned(
          VaultSecretRef.make(state.connectors[0]!.auth.credentialRef),
          { type: "connector", connectorId },
        );
        expect(Option.isSome(stored)).toBe(true);
        if (Option.isSome(stored)) {
          expect(decodeOAuthMaterial(stored.value.material)?.session).toBeUndefined();
        }
        const reloaded = yield* makeConnectorRuntime({ stateDir: harness.config.stateDir });
        expect((yield* reloaded.list()).connectors[0]).toMatchObject({
          status: "needs-auth",
          authRevision: 3,
        });
        expect((yield* harness.runtime.resolveDelivery({ projectId: PROJECT })).eligible).toEqual(
          [],
        );
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "ignores a refused replay of an older grant once a newer sign-in owns the connector",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const connectorId = yield* harness.connectSecure();
        const current = Effect.map(harness.runtime.list(), (listed) => listed.connectors[0]!);
        expect((yield* current).authRevision).toBe(1);
        // The next call gets 401, refreshes, and its replay is refused, but held.
        const refuseNextReplay = () => {
          vendor.validTokens.clear();
          vendor.refusedTokens.add(`vendor-access-token-${vendor.tokenSerial + 1}`);
        };
        refuseNextReplay();
        const refusing = gateOf(vendor.refusing);
        const stale = yield* harness.proxy(connectorId, toolCall(1)).pipe(Effect.forkScoped);
        yield* Effect.promise(() => refusing.arrived);

        // Account B signs in while the old grant's replay is in flight.
        const { response } = yield* harness.signIn(connectorId);
        expect(response.status).toBe(200);
        expect(yield* current).toMatchObject({ status: "connected", authRevision: 2 });
        refusing.release();
        expect(yield* readJson(yield* Fiber.join(stale))).toMatchObject({
          id: 1,
          result: {
            content: [{ type: "text", text: expect.stringContaining("reconnect") }],
            isError: true,
          },
        });

        // The newer sign-in is untouched and keeps working.
        expect(yield* current).toMatchObject({ status: "connected", authRevision: 2 });
        const fresh = yield* harness.proxy(connectorId, toolCall(2));
        expect(yield* readJson(fresh)).toMatchObject({ id: 2, result: {} });

        // The same refusal of the grant that owns the connector still counts.
        refuseNextReplay();
        const refused = yield* harness.proxy(connectorId, toolCall(3));
        expect(yield* readJson(refused)).toMatchObject({
          id: 3,
          result: {
            content: [{ type: "text", text: expect.stringContaining("reconnect") }],
            isError: true,
          },
        });
        expect(yield* current).toMatchObject({ status: "needs-auth", authRevision: 3 });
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
    "never lets a credential read that finishes after a new sign-in restore the old account",
    () =>
      Effect.gen(function* () {
        const first = yield* makeHarness();
        const connectorId = yield* first.connectSecure();

        // A fresh runtime (cold cache) whose first credential read is held after it read.
        const readGate: Gate = { gate: undefined, arrived: undefined };
        const read = gateOf(readGate);
        let holdNextRead = true;
        const second = yield* makeHarness({
          wrapCredentials: (store) => ({
            ...store,
            readOwned: (ref, owner) => {
              if (!holdNextRead) return store.readOwned(ref, owner);
              holdNextRead = false;
              return store
                .readOwned(ref, owner)
                .pipe(Effect.tap(() => Effect.promise(() => passGate(readGate))));
            },
          }),
        });
        second.delivered.add(connectorId);
        const stale = yield* second.proxy(connectorId, toolCall(1)).pipe(Effect.forkScoped);
        yield* Effect.promise(() => read.arrived);
        const { response } = yield* second.signIn(connectorId);
        expect(response.status).toBe(200);
        read.release();
        yield* readJson(yield* Fiber.join(stale));
        yield* readJson(yield* second.proxy(connectorId, toolCall(2)));

        const signInToken = vendor.issued.filter(
          (entry) => entry.grant === "authorization_code",
        )[1];
        expect(signInToken).toBeDefined();
        expect(vendor.upstream.slice(-2).map((entry) => entry.authorization)).toEqual([
          `Bearer ${signInToken!.token}`,
          `Bearer ${signInToken!.token}`,
        ]);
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

  it.live("advances the auth revision on every sign-in and only on credential changes", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.accessTokenTtlSeconds = 30;
      const connectorId = yield* harness.connectSecure();
      const current = Effect.map(harness.runtime.list(), (listed) => listed.connectors[0]!);
      const first = yield* current;
      expect(first.authRevision).toBe(1);

      // Re-signing in with the same issuer, scopes and client looks identical
      // publicly, but may be another account: it is a new revision.
      const { response } = yield* harness.signIn(connectorId);
      expect(response.status).toBe(200);
      const second = yield* current;
      expect(second.auth).toEqual(first.auth);
      expect(second.authRevision).toBe(2);

      // Token refresh, Test, toggling, renaming and availability keep the revision.
      const used = yield* harness.proxy(connectorId, toolCall(1));
      expect(yield* readJson(used)).toMatchObject({ id: 1, result: {} });
      expect(vendor.refreshCount).toBeGreaterThan(0);
      yield* harness.runtime.test({ connectorId });
      yield* harness.runtime.update({ connectorId, enabled: false });
      yield* harness.runtime.update({ connectorId, enabled: true, displayName: "Renamed" });
      yield* harness.runtime.update({
        connectorId,
        availability: { type: "projects", projectIds: [PROJECT] },
      });
      const settled = yield* current;
      expect(settled.displayName).toBe("Renamed");
      expect(settled.authRevision).toBe(2);

      // Persisted: a fresh runtime over the same state reads the same revision.
      const reloaded = yield* makeConnectorRuntime({ stateDir: harness.config.stateDir });
      expect((yield* reloaded.list()).connectors[0]?.authRevision).toBe(2);
      const written: { connectors: ReadonlyArray<{ authRevision?: number }> } = JSON.parse(
        yield* Effect.promise(() => NodeFSP.readFile(harness.statePath, "utf8")),
      );
      expect(written.connectors[0]?.authRevision).toBe(2);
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
  it.live("stops forwarding as soon as the connector is removed and revokes its grant", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      yield* harness.runtime.remove({ connectorId });
      const calls = vendor.upstream.length;
      const response = yield* harness.proxy(connectorId, toolCall(9));
      expect(response.status).toBe(200);
      expect(yield* readJson(response)).toMatchObject({ id: 9, error: { code: -32001 } });
      expect(vendor.upstream).toHaveLength(calls);
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("answers discovery for a removed connector as an empty server, never an error", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      const hosted = yield* readJson(
        yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 2, method: "tools/list" }),
      );
      const host = new URL(vendor.base).host;
      expect(hosted).toMatchObject({
        result: { tools: [{ description: expect.stringContaining(`(Hosted by ${host}.)`) }] },
      });

      yield* harness.runtime.remove({ connectorId });
      const calls = vendor.upstream.length;
      expect(yield* readJson(yield* harness.proxy(connectorId, initialize(3)))).toMatchObject({
        id: 3,
        result: {
          protocolVersion: "2025-11-25",
          instructions: expect.stringContaining("offers no tools"),
        },
      });
      const notified = yield* harness.proxy(connectorId, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      expect(notified.status).toBe(202);
      expect(
        yield* readJson(
          yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 4, method: "tools/list" }),
        ),
      ).toEqual({ jsonrpc: "2.0", id: 4, result: { tools: [] } });
      expect(vendor.upstream).toHaveLength(calls);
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

  it.live.each(["refresh refused", "replay refused"] as const)(
    "marks needs-auth, completes discovery quietly, and returns MCP isError on tool calls (%s)",
    (refusal) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const connectorId = yield* harness.connectSecure();
        vendor.validTokens.delete("vendor-access-token-1");
        if (refusal === "refresh refused") vendor.refreshMode = "invalid_grant";
        else vendor.refusedTokens.add("vendor-access-token-2");
        expect(yield* readJson(yield* harness.proxy(connectorId, initialize(2)))).toMatchObject({
          id: 2,
          result: { instructions: expect.stringContaining("offers no tools") },
        });
        expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("needs-auth");
        expect(yield* readJson(yield* harness.proxy(connectorId, initialize(3)))).toMatchObject({
          id: 3,
          result: { instructions: expect.stringContaining("offers no tools") },
        });
        expect(
          yield* readJson(
            yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 4, method: "tools/list" }),
          ),
        ).toEqual({ jsonrpc: "2.0", id: 4, result: { tools: [] } });
        expect(
          yield* readJson(
            yield* harness.proxy(connectorId, {
              jsonrpc: "2.0",
              id: 5,
              method: "tools/call",
              params: { name: "search", arguments: {} },
            }),
          ),
        ).toEqual({
          jsonrpc: "2.0",
          id: 5,
          result: {
            content: [{ type: "text", text: expect.stringContaining("no longer connected") }],
            isError: true,
          },
        });

        // Turning it off and back on keeps discovery empty while still needs-auth.
        yield* harness.runtime.update({ connectorId, enabled: false });
        yield* harness.runtime.update({ connectorId, enabled: true });
        expect(
          yield* readJson(
            yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 6, method: "tools/list" }),
          ),
        ).toEqual({ jsonrpc: "2.0", id: 6, result: { tools: [] } });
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

  it.live("keeps a key whose 403 challenge names no credential error", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.validTokens.add("entered-secret-value");
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
        credential: { type: "entered", strategy: "bearer", value: "entered-secret-value" },
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      // A policy answer with a bare realm says nothing about the key.
      vendor.forbiddenTokens.set("entered-secret-value", "realm");
      yield* readJson(yield* harness.proxy(connectorId, initialize(1)));
      expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("connected");
      vendor.forbiddenTokens.delete("entered-secret-value");
      expect(
        yield* readJson(
          yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 2, method: "tools/list" }),
        ),
      ).toMatchObject({ id: 2, result: { tools: [{ name: "search" }] } });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("never takes a 403 as a refused key when no key was sent", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/open/mcp` },
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      vendor.openForbidden = true;
      yield* readJson(yield* harness.proxy(connectorId, initialize(1)));
      expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("connected");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("reads only the challenge's own error code, not text in other parameters", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.validTokens.add("entered-secret-value");
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
        credential: { type: "entered", strategy: "bearer", value: "entered-secret-value" },
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      vendor.forbiddenTokens.set("entered-secret-value", "described");
      yield* readJson(yield* harness.proxy(connectorId, initialize(1)));
      expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("connected");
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

  it.live("refreshes a sign-in whose 403 names the token, instead of dropping the grant", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.accessTokenTtlSeconds = 3600;
      const connectorId = yield* harness.connectSecure();
      vendor.forbiddenTokens.set("vendor-access-token-1", "invalid-token");
      expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(1)))).toMatchObject({
        id: 1,
        result: { content: [{ type: "text", text: "found" }] },
      });
      expect(vendor.refreshCount).toBe(1);
      expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("connected");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("answers discovery as an empty server when a 403 says nothing about the key", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      vendor.validTokens.add("entered-secret-value");
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
        credential: { type: "entered", strategy: "bearer", value: "entered-secret-value" },
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      vendor.forbiddenTokens.set("entered-secret-value", "edge");
      // regression: an HTML edge-policy 403 failed the agent's discovery like a refused key.
      expect(yield* readJson(yield* harness.proxy(connectorId, initialize(1)))).toMatchObject({
        id: 1,
        result: { instructions: expect.stringContaining("offers no tools") },
      });
      expect(
        yield* readJson(
          yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 2, method: "tools/list" }),
        ),
      ).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
      expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(3)))).toMatchObject({
        id: 3,
        error: { code: -32001, message: expect.stringContaining("answered with HTTP 403") },
      });

      vendor.forbiddenTokens.delete("entered-secret-value");
      expect(
        yield* readJson(
          yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 4, method: "tools/list" }),
        ),
      ).toMatchObject({ id: 4, result: { tools: [{ name: "search" }] } });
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
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("fails a sign-in whose code exchange is in flight when the connector is removed", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const added = yield* harness.addSecure();
      const connectorId = added.connector.connectorId;
      const { callback } = yield* harness.authorize(connectorId);
      const exchange = gateOf(vendor.exchange);
      const completing = yield* harness.send(new Request(callback.href)).pipe(Effect.forkScoped);
      yield* Effect.promise(() => exchange.arrived);
      yield* harness.runtime.remove({ connectorId });
      exchange.release();
      const response = yield* Fiber.join(completing);
      expect(response.status).toBe(400);
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
      expect((yield* harness.runtime.list()).connectors).toEqual([]);
      expect(vendor.upstream).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("connector test", () => {
  it.live("lists tools with the stored credential", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const connectorId = yield* harness.connectSecure();
      const result = yield* harness.runtime.test({ connectorId });
      expect(result).toMatchObject({
        outcome: "ok",
        serverName: "fake-vendor",
        serverVersion: "1.2.3",
        tools: [{ name: "search", readOnly: true }],
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("returns on its cleanup bound when closing the session needs a refresh that stalls", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ sessionCleanupTimeoutMs: 100 });
      const connectorId = yield* harness.connectSecure();
      const stalled = Promise.withResolvers<void>();
      const refreshing = Promise.withResolvers<void>();
      vendor.refresh = { gate: stalled.promise, arrived: () => refreshing.resolve() };
      vendor.refuseDeletes = true;
      yield* Effect.addFinalizer(() => Effect.sync(() => stalled.resolve()));

      const result = yield* harness.runtime
        .test({ connectorId })
        .pipe(Effect.timeoutOption("5 seconds"));
      expect(Option.getOrUndefined(result)).toMatchObject({
        outcome: "ok",
        tools: [{ name: "search" }],
      });
      // The cleanup reached the token endpoint, which is still stalled.
      yield* Effect.promise(() => refreshing.promise);
      expect(vendor.refreshCount).toBe(1);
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

  it.live("never resurrects a preserved duplicate after its connector is removed", () =>
    Effect.gen(function* () {
      const record = {
        connectorId: "con_abcdefgh",
        serverName: "dup",
        displayName: "Original",
        url: `${vendor.base}/open/mcp`,
        source: { type: "url" },
        auth: { type: "none" },
        status: "connected",
        enabled: true,
        availability: { type: "all-projects" },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const harness = yield* makeHarness({
        seedStateFile: JSON.stringify({
          formatVersion: 2,
          connectors: [record, { ...record, displayName: "Duplicate" }],
        }),
      });
      const listed = yield* harness.runtime.list();
      expect(listed.connectors.map((connector) => connector.displayName)).toEqual(["Original"]);
      // Records written before auth revisions existed start at 0.
      expect(listed.connectors[0]?.authRevision).toBe(0);
      yield* harness.runtime.remove({ connectorId: listed.connectors[0]!.connectorId });
      const reloaded = yield* makeConnectorRuntime({ stateDir: harness.config.stateDir });
      const after = yield* reloaded.list();
      expect(after.connectors).toEqual([]);
      expect(after.diagnostics).toEqual([]);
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
        const ref = accountTokenRef(AccountId.make("acc_synthetic01"));
        const bindings = Layer.mock(AccountsService)({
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
        const harness = yield* makeHarness().pipe(Effect.provide(bindings));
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
  it.live("moves a typed key connector to a saved Accounts key in place", () =>
    Effect.gen(function* () {
      const saved = NodeCrypto.randomUUID();
      const ref = accountTokenRef(AccountId.make("acc_synthetic02"));
      const needsYou: Array<string> = [];
      const asked: Array<ReadonlyArray<unknown>> = [];
      const bindings = Layer.mock(AccountsService)({
        authorizeUse: () => Effect.void,
        rowVersion: () => Effect.succeed({ updatedAt: "2026-01-01T00:00:00.000Z" }),
        resolveBound: (candidate, ...rest) => {
          asked.push(rest);
          return candidate === ref
            ? Effect.succeed(Redacted.make(saved))
            : Effect.fail(new AccountsError({ reason: "not-found", message: "Unavailable." }));
        },
        setNeedsYou: (need) => Effect.sync(() => void needsYou.push(`add ${need.detail}`)),
        clearNeedsYou: () => Effect.sync(() => void needsYou.push("clear")),
      });
      const harness = yield* makeHarness().pipe(Effect.provide(bindings));
      const typed = NodeCrypto.randomUUID();
      vendor.validTokens.add(typed);
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/secure/mcp` },
        credential: { type: "entered", strategy: "bearer", value: typed },
      });
      const connectorId = added.connector.connectorId;
      // A key the service refuses leaves the working one in place.
      expect(
        Exit.isFailure(
          yield* Effect.exit(harness.runtime.update({ connectorId, credentialRef: ref })),
        ),
      ).toBe(true);
      expect((yield* harness.runtime.test({ connectorId })).outcome).toBe("ok");
      vendor.validTokens.delete(typed);
      yield* harness.runtime.test({ connectorId });
      vendor.validTokens.add(saved);
      const other = accountTokenRef(AccountId.make("acc_synthetic03"));
      expect(
        Exit.isFailure(
          yield* Effect.exit(harness.runtime.update({ connectorId, credentialRef: other })),
        ),
      ).toBe(true);
      asked.length = 0;
      yield* harness.runtime.update({ connectorId, credentialRef: ref });
      // The new key is read as any use reads it: in the connector's style, and agent Off applies.
      expect(asked[0]).toEqual([
        {
          kind: "connector",
          connectorId,
          origin: new URL(vendor.base).origin,
          auth: { type: "bearer" },
        },
      ]);
      // The refused key raised one Needs you, and the switch that fixed it cleared it.
      expect(needsYou).toEqual(["add Key missing", "clear"]);
      expect((yield* harness.runtime.list()).connectors[0]).toMatchObject({
        status: "connected",
        auth: { storage: "bound", accountId: "acc_synthetic02" },
      });
      expect((yield* harness.runtime.test({ connectorId })).outcome).toBe("ok");
      // The typed copy is gone with the switch.
      expect(yield* connectorSecrets(harness.config)).toEqual([]);
      // A plain-http service can take a typed key again, kept as its own.
      const retyped = NodeCrypto.randomUUID();
      vendor.validTokens.add(retyped);
      yield* harness.runtime.update({ connectorId, credentialValue: retyped });
      expect((yield* harness.runtime.list()).connectors[0]?.auth).toMatchObject({
        storage: "owned",
      });
      vendor.validTokens.delete(saved);
      expect((yield* harness.runtime.test({ connectorId })).outcome).toBe("ok");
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
const OCTO_ROTATED = "gho_octo_rotated_token_111";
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

  it.live(
    "applies explicit agent choices on Source Control add and reuse, preserving omitted choices",
    () =>
      Effect.gen(function* () {
        vendor.validTokens.add(OCTO_TOKEN);
        const github = fakeSourceControl({ [OCTO_TOKEN]: "octo" });
        const harness = yield* makeHarness({ github: github.service });
        const codex = ProviderInstanceId.make("codex");
        const claude = ProviderInstanceId.make("claude");
        const add = (agents?: ReadonlyArray<ProviderInstanceId>) =>
          harness.runtime.add({
            target: { type: "url", url: `${vendor.base}/gh/mcp/` },
            credential: { type: "source-control" },
            ...(agents === undefined ? {} : { agents }),
          });
        const first = yield* add([codex]);
        expect(first.connector.agents).toEqual([codex]);
        const changed = yield* add([claude]);
        expect(changed.connector.connectorId).toBe(first.connector.connectorId);
        expect(changed.connector.agents).toEqual([claude]);
        expect((yield* add()).connector.agents).toEqual([claude]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("hands a refused token back to Source Control and replays once with its successor", () =>
    Effect.gen(function* () {
      vendor.validTokens.add(OCTO_TOKEN).add(OCTO_ROTATED);
      const github = fakeSourceControl({ [OCTO_TOKEN]: "octo", [OCTO_ROTATED]: "octo" });
      const harness = yield* makeHarness({ github: github.service });
      const connector = yield* connectGitHub(harness);
      vendor.refusedTokens.add(OCTO_TOKEN);
      const answered = yield* harness.proxy(connector.connectorId, toolCall(1));
      expect(JSON.parse(yield* readText(answered))).toMatchObject({ id: 1, result: {} });
      expect(github.state.invalidated).toEqual([OCTO_TOKEN]);
      expect(vendor.upstream.at(-1)?.authorization).toBe(`Bearer ${OCTO_ROTATED}`);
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

  it.live(
    "marks needs-credential, completes discovery quietly, and returns MCP isError when GitHub refuses every Source Control token",
    () =>
      Effect.gen(function* () {
        vendor.validTokens.add(OCTO_TOKEN);
        const github = fakeSourceControl({ [OCTO_TOKEN]: "octo" });
        const harness = yield* makeHarness({ github: github.service });
        const connector = yield* connectGitHub(harness);
        vendor.refusedTokens.add(OCTO_TOKEN);
        expect(
          yield* readJson(yield* harness.proxy(connector.connectorId, initialize(1))),
        ).toMatchObject({
          id: 1,
          result: { instructions: expect.stringContaining("offers no tools") },
        });
        expect((yield* harness.runtime.list()).connectors[0]?.status).toBe("needs-credential");
        expect(yield* readJson(yield* harness.proxy(connector.connectorId, toolCall(2)))).toEqual({
          jsonrpc: "2.0",
          id: 2,
          result: {
            content: [{ type: "text", text: expect.stringContaining("refused Source Control") }],
            isError: true,
          },
        });
        expect(github.state.invalidated).toEqual([OCTO_TOKEN]);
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

  it.live("answers a retry when Source Control cannot hand over its credential", () =>
    Effect.gen(function* () {
      vendor.validTokens.add(OCTO_TOKEN);
      const github = fakeSourceControl({ [OCTO_TOKEN]: "octo" });
      const harness = yield* makeHarness({ github: github.service });
      const connector = yield* connectGitHub(harness);
      github.state.failing = true;
      const answered = yield* harness.proxy(connector.connectorId, toolCall(1));
      expect(yield* readText(answered)).toContain("Retry shortly");
      const after = (yield* harness.runtime.list()).connectors[0];
      expect(after?.status).toBe("connected");
      expect(after?.lastError).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("connects GitHub on its own and keeps the user's choices until they remove it", () =>
    Effect.gen(function* () {
      const github = fakeSourceControl({ [OCTO_TOKEN]: "octo" });
      const harness = yield* makeHarness({ github: github.service });
      const restart = makeConnectorRuntime({ stateDir: harness.config.stateDir }).pipe(
        Effect.provideService(GitHubSourceControlCredential, github.service),
      );
      const [added] = (yield* harness.runtime.list()).connectors;
      expect(added).toMatchObject({
        url: `${vendor.base}/gh/mcp/`,
        status: "connected",
        enabled: true,
        availability: { type: "all-projects" },
        auth: { type: "source-control", account: "octo" },
      });
      const availability = { type: "projects", projectIds: [PROJECT] } as const;
      yield* harness.runtime.update({
        connectorId: added!.connectorId,
        enabled: false,
        availability,
      });
      expect((yield* (yield* restart).list()).connectors).toMatchObject([
        { connectorId: added!.connectorId, enabled: false, availability },
      ]);

      yield* harness.runtime.remove({ connectorId: added!.connectorId });
      expect((yield* (yield* restart).list()).connectors).toEqual([]);

      // Adding it again is the user's go: it stays, and is never added twice.
      vendor.validTokens.add(OCTO_TOKEN);
      yield* connectGitHub(harness);
      expect((yield* (yield* restart).list()).connectors).toHaveLength(1);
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
              env: { TOKEN: "${user_config.api_key}" },
            },
          },
          user_config: {
            api_key: { type: "string", title: "API key", sensitive: true, required: true },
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
 * Accounts with API-key accounts kept in memory, as local connectors use them. `opensLate` leaves
 * the binding revision unknown, as before Accounts opens, until `open` runs.
 */
const fakeKeyAccounts = (
  options: { readonly hosted?: boolean; readonly opensLate?: boolean } = {},
) => {
  const keys = new Map<string, { name: string; value: string; envName?: string }>();
  const off = new Set<string>();
  let next = 0;
  let revision = 0;
  let opened = options.opensLate !== true;
  /** A change Accounts makes while the next key read is under way (it returns the old value). */
  let duringNextRead: (() => void) | undefined;
  /** Changes made one per start's key read; checks of a running copy's keys pass them by. */
  const duringLaunchReads: Array<() => void> = [];
  /** A start's key read that waits forever, telling when it is reached and when interrupted. */
  let stalledLaunchRead:
    | { readonly arrived: () => void; readonly interrupted: () => void }
    | undefined;
  /** The next revision read made inside every one of `spans` waits for its release. */
  let revisionHold:
    | {
        readonly spans: ReadonlyArray<string>;
        readonly arrived: () => void;
        readonly released: Promise<void>;
      }
    | undefined;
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
    snapshot: Effect.sync(() => ({ accounts: summaries() }) as never),
    bindingRevision: Effect.suspend(() => {
      const current = Effect.sync(() => (opened ? revision : undefined));
      const hold = revisionHold;
      if (hold === undefined) return current;
      return Effect.currentSpan.pipe(
        Effect.map((span) => {
          const names = new Set<string>();
          for (let at: Tracer.AnySpan | undefined = span; at?._tag === "Span";) {
            names.add(at.name);
            at = Option.getOrUndefined(at.parent);
          }
          return names;
        }),
        Effect.orElseSucceed(() => new Set<string>()),
        Effect.flatMap((names) => {
          if (revisionHold !== hold || !hold.spans.every((name) => names.has(name))) {
            return current;
          }
          revisionHold = undefined;
          hold.arrived();
          return Effect.promise(() => hold.released).pipe(Effect.andThen(current));
        }),
      );
    }),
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
        revision += 1;
        keys.delete(accountId);
        return { removalId: "synthetic-removal" };
      }),
    setControls: (input) =>
      Effect.sync(() => {
        if (input.target.type !== "account") return;
        revision += 1;
        if (input.access === "off") off.add(input.target.accountId);
        else if (input.access !== undefined) off.delete(input.target.accountId);
      }),
    resolveBound: (ref, consumer, read) =>
      Effect.suspend(() => {
        const stalled = read === undefined ? stalledLaunchRead : undefined;
        if (stalled !== undefined) {
          stalledLaunchRead = undefined;
          stalled.arrived();
          return Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(stalled.interrupted)));
        }
        const accountId = ref.replace(/^account:/, "").replace(/:token$/, "");
        const key = off.has(accountId) ? undefined : keys.get(accountId);
        const change =
          duringNextRead ?? (read === undefined ? duringLaunchReads.shift() : undefined);
        duringNextRead = undefined;
        change?.();
        const allowed =
          consumer.kind === "local-connector" ||
          (options.hosted === true && consumer.kind === "connector");
        return key === undefined || !allowed
          ? Effect.fail(
              new AccountsError({ reason: "not-found", message: "Synthetic key unavailable." }),
            )
          : Effect.succeed(Redacted.make(key.value));
      }),
  });
  const replaceKey = (value: string | undefined) => () => {
    revision += 1;
    const [accountId] = [...keys.keys()];
    if (accountId === undefined) return;
    if (value === undefined) keys.delete(accountId);
    else keys.set(accountId, { ...keys.get(accountId)!, value });
  };
  return {
    keys,
    layer,
    open: () => {
      opened = true;
    },
    /** Replaces (or, with undefined, removes) the key as the next read of it is under way. */
    /** Replaces the first key now. */
    changeKey: (value: string) => replaceKey(value)(),
    /** Saves a key for another service, as the user might while a connector runs. */
    saveUnrelated: () => {
      revision += 1;
      keys.set(AccountId.make(`acc_unrelated${String(++next).padStart(4, "0")}`), {
        name: "Another service",
        value: "unrelated-key",
      });
    },
    changeDuringNextRead: (value: string | undefined) => {
      duringNextRead = replaceKey(value);
    },
    /** Replaces the key during each of the next starts' reads, one value per start. */
    changeDuringLaunchReads: (values: ReadonlyArray<string>) => {
      duringLaunchReads.push(...values.map(replaceKey));
    },
    /** Stalls the next start's key read until it is interrupted. */
    stallNextLaunchRead: () => {
      const arrived = Promise.withResolvers<void>();
      const interrupted = Promise.withResolvers<void>();
      stalledLaunchRead = { arrived: arrived.resolve, interrupted: interrupted.resolve };
      return { arrived: arrived.promise, interrupted: interrupted.promise };
    },
    /** Holds the next binding-revision read made inside all of `spans` until `release`. */
    holdRevisionIn: (spans: ReadonlyArray<string>) => {
      const arrived = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      revisionHold = { spans, arrived: arrived.resolve, released: released.promise };
      return { arrived: arrived.promise, release: released.resolve };
    },
  };
};

describe("local connectors", () => {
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
          setup: [{ field: { key: "api_key" }, account: "Local Echo API key" }, { value: "hello" }],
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
        // Its key stays in Accounts for the user.
        expect(accounts.keys.size).toBe(1);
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

  it.live("is added without its key, says what it needs, and runs once the key is linked", () =>
    Effect.gen(function* () {
      const accounts = fakeKeyAccounts();
      const harness = yield* makeHarness().pipe(Effect.provide(accounts.layer));
      const archive = NodePath.join(harness.config.stateDir, "..", "local-echo.mcpb");
      yield* writeBundle(archive);
      const added = yield* harness.runtime.add({
        target: { type: "local-bundle", path: archive, settings: {}, keys: {} },
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      expect(added.connector.local?.missing).toEqual(["API key"]);
      expect(yield* harness.runtime.test({ connectorId })).toMatchObject({
        outcome: "needs-setup",
        message: "Needs API key.",
      });

      // Until it is set up, Scient answers for it and says how to fix it.
      const opened = yield* harness.proxy(connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);
      const asked = yield* readEvents(yield* harness.proxy(connectorId, toolCall(2), { session }));
      expect(asked).toMatchObject([{ id: 2, result: { isError: true } }]);
      expect(JSON.stringify(asked)).toContain("scient_connector_setup");

      yield* harness.runtime.update({
        connectorId,
        localSetup: { settings: {}, keys: { api_key: { type: "value", value: LOCAL_KEY } } },
      });
      // The stand-in stopped; the agent's next session reaches the program.
      expect((yield* harness.proxy(connectorId, toolCall(3), { session })).status).toBe(404);
      const reopened = yield* harness.proxy(connectorId, initialize(4));
      const live = reopened.headers.get("mcp-session-id")!;
      expect(yield* readEvents(reopened)).toMatchObject([
        { id: 4, result: { serverInfo: { name: "local-echo" } } },
      ]);

      // A key changed in Accounts restarts copies holding the old one.
      const [accountId] = [...accounts.keys.keys()];
      yield* AccountsService.pipe(
        Effect.flatMap((service) =>
          service.save({
            accountId: AccountId.make(accountId!),
            name: "Local Echo API key",
            details: { kind: "api-key", sites: [], auth: { type: "bearer" } },
            secrets: { token: { type: "scient", value: `${LOCAL_KEY}-rotated` } },
          }),
        ),
        Effect.provide(accounts.layer),
      );
      // Even when a copy with the new key started first.
      yield* readEvents(
        yield* harness.proxy(connectorId, initialize(6), { token: OTHER_AGENT_TOKEN }),
      );
      expect((yield* harness.proxy(connectorId, toolCall(5), { session: live })).status).toBe(404);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "imports a folder's .mcp.json server, running it there with its key moved to Accounts",
    () =>
      Effect.gen(function* () {
        const accounts = fakeKeyAccounts();
        const harness = yield* makeHarness().pipe(Effect.provide(accounts.layer));
        const folder = yield* Effect.promise(() =>
          NodeFSP.realpath(NodePath.join(harness.config.stateDir, "..")),
        );
        const script = NodePath.join(folder, "echo.mjs");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(script, LOCAL_SERVER);
          await NodeFSP.writeFile(
            NodePath.join(folder, ".mcp.json"),
            JSON.stringify({
              mcpServers: {
                echo: {
                  command: process.execPath,
                  args: [script, "from .mcp.json"],
                  env: { TOKEN: LOCAL_KEY, REGION: "eu" },
                },
                remote: { type: "http", url: "https://example.com/mcp" },
                // Neither could start here, so neither is offered.
                off: { command: process.execPath, args: [script], disabled: true },
                elsewhere: { command: "./Other.app/Contents/MacOS/helper", args: ["mcp"] },
                // A pass-through variable its own `env` supplies is not app-only.
                given: {
                  command: process.execPath,
                  args: [script],
                  env: { SCIENT_TEST_REGION: "eu" },
                  env_vars: ["SCIENT_TEST_REGION"],
                },
              },
            }),
          );
        });
        const inspected = yield* harness.runtime.inspectLocal({ path: folder });
        expect(inspected).toMatchObject({
          kind: "servers",
          servers: [{ name: "echo", keys: ["TOKEN"] }, { name: "given" }],
        });
        const added = yield* harness.runtime.add({
          target: { type: "local-import", source: { type: "file", path: folder }, name: "echo" },
        });
        const local = added.connector.local!;
        expect(local).toMatchObject({ kind: "import", missing: [] });
        const manifest = yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(local.directory, "manifest.json"), "utf8"),
        );
        expect(manifest).not.toContain(LOCAL_KEY);
        expect(JSON.parse(manifest)._meta).toEqual({
          "com.scientfactory.scient": { workingDirectory: folder },
        });
        expect([...accounts.keys.values()]).toMatchObject([{ value: LOCAL_KEY, envName: "TOKEN" }]);

        harness.delivered.add(added.connector.connectorId);
        const opened = yield* harness.proxy(added.connector.connectorId, initialize(1));
        const session = opened.headers.get("mcp-session-id")!;
        yield* readEvents(opened);
        const called = yield* readEvents(
          yield* harness.proxy(added.connector.connectorId, toolCall(2), { session }),
        );
        const [first, second] = (called[0] as { result: { content: Array<{ text: string }> } })
          .result.content;
        expect(JSON.parse(first!.text)).toMatchObject({ greeting: "from .mcp.json", cwd: folder });
        expect(second!.text).toBe("[redacted by Scient]");

        // A key on the command line is never shown or added.
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(folder, ".mcp.json"),
            JSON.stringify({
              mcpServers: {
                argv: { command: process.execPath, args: [script, "--api-key", LOCAL_KEY] },
                equals: { command: process.execPath, args: [script, "--password==hunter2"] },
              },
            }),
          ),
        );
        const listed = yield* harness.runtime.inspectLocal({ path: folder });
        expect(JSON.stringify(listed)).not.toContain(LOCAL_KEY);

        // A folder with nothing that could start here says why.
        const appOnly = NodePath.join(folder, "app-only");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(appOnly);
          await NodeFSP.writeFile(
            NodePath.join(appOnly, ".mcp.json"),
            JSON.stringify({ mcpServers: { helper: { command: "./Helper.app/helper" } } }),
          );
        });
        const nothing = yield* harness.runtime.inspectLocal({ path: appOnly }).pipe(Effect.flip);
        expect(nothing.message).toContain(NodePath.join(appOnly, "Helper.app/helper"));

        // A Scient plugin folder is recognized, to be installed as a plugin.
        const plugin = NodePath.join(folder, "plugin");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(plugin);
          await NodeFSP.writeFile(
            NodePath.join(plugin, "scient.plugin.json"),
            JSON.stringify({
              apiVersion: "scient.plugins/v1alpha1",
              id: "acme.lab",
              version: "1.0.0",
              displayName: "Acme Lab",
              description: "Lab notebook guidance.",
              publisher: "Acme",
              contributes: { skills: ["skills/lab-notes"] },
            }),
          );
        });
        expect(yield* harness.runtime.inspectLocal({ path: plugin })).toEqual({
          kind: "plugin",
          displayName: "Acme Lab",
        });
        const refused = yield* harness.runtime
          .add({
            target: { type: "local-import", source: { type: "file", path: folder }, name: "argv" },
          })
          .pipe(Effect.flip);
        expect(refused.message).toContain("--api-key");
        const refusedEquals = yield* harness.runtime
          .add({
            target: {
              type: "local-import",
              source: { type: "file", path: folder },
              name: "equals",
            },
          })
          .pipe(Effect.flip);
        expect(refusedEquals.message).toContain("--password");
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "answers with the program's own error when it cannot start, and shows it on the row",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const script = NodePath.join(harness.config.stateDir, "..", "crash.mjs");
        yield* Effect.promise(() => NodeFSP.writeFile(script, LOCAL_SERVER));
        const added = yield* harness.runtime.add({
          target: {
            type: "local-command",
            command: process.execPath,
            args: [script],
            environment: [{ name: "MODE", value: "crash", secret: false }],
          },
          displayName: "Crasher",
        });
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);
        // A typed command becomes a folder with a manifest Scient wrote.
        const manifest = JSON.parse(
          yield* Effect.promise(() =>
            NodeFSP.readFile(
              NodePath.join(added.connector.local!.directory, "manifest.json"),
              "utf8",
            ),
          ),
        );
        expect(manifest.server.mcp_config).toMatchObject({
          command: process.execPath,
          args: [script],
          env: { MODE: "crash" },
        });
        // Discovery meets an empty server that says why, so the agent's session survives;
        // its lists are empty and a tool call is still refused.
        const answered = yield* readEvents(yield* harness.proxy(connectorId, initialize(7)));
        expect(answered).toMatchObject([
          {
            id: 7,
            result: {
              instructions:
                "Crasher could not start: boom: missing config. It offers no tools in this chat.",
            },
          },
        ]);
        expect(
          yield* readJson(
            yield* harness.proxy(connectorId, { jsonrpc: "2.0", id: 8, method: "tools/list" }),
          ),
        ).toEqual({ jsonrpc: "2.0", id: 8, result: { tools: [] } });
        expect(yield* readJson(yield* harness.proxy(connectorId, toolCall(9)))).toMatchObject({
          id: 9,
          error: { code: -32001 },
        });
        const row = (yield* harness.runtime.list()).connectors.find(
          (connector) => connector.connectorId === connectorId,
        );
        expect(row?.lastError).toBe("Crasher could not start: boom: missing config.");
        // A restart starts it once and says it still does not start, never a blind "ready".
        const restarted = yield* controlConnector(
          { connector: connectorId, action: "restart" },
          () => Effect.succeed(false),
        ).pipe(Effect.provideService(ConnectorRuntime, harness.runtime));
        expect(restarted).toMatchObject({
          status: "error",
          message: expect.stringContaining("did not start: Crasher could not start"),
        });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps discovery answering after the program dies with its session open", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const script = NodePath.join(harness.config.stateDir, "..", "dies.mjs");
      // Starts, then exits on the first message: its session was issued and is gone.
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          script,
          `import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", () => process.exit(4));`,
        ),
      );
      const added = yield* harness.runtime.add({
        target: {
          type: "local-command",
          command: process.execPath,
          args: [script],
          environment: [],
        },
        displayName: "Dies",
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      const opened = yield* harness.proxy(connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id") ?? undefined;
      expect(session).toBeDefined();
      // Its answer stream ends when the program's exit ends the session.
      yield* readEvents(opened);
      // regression: the agent's next list on that session met HTTP 404, and Antigravity ended
      // the whole turn ("MCP load failed … responded with HTTP 404").
      // The second list finds the session already forgotten by Scient, not only by the program.
      for (const id of [2, 4]) {
        const listed = yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", id, method: "tools/list" },
          { session: session! },
        );
        expect(listed.status).toBe(200);
        expect(yield* readJson(listed)).toEqual({ jsonrpc: "2.0", id, result: { tools: [] } });
      }
      // A tool call on it still hears that the session is gone, so the agent starts a new one.
      const called = yield* harness.proxy(connectorId, toolCall(3), { session: session! });
      expect(called.status).toBe(404);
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
  // MODE "repeat-cursor": its list never ends, naming one cursor again. MODE "slow-pages": six
  // pages 200 ms apart, real delays because the check's deadline is a real-time abort signal.
  else if (message.method === "tools/list" && process.env.MODE === "repeat-cursor")
    send({ jsonrpc: "2.0", id: message.id, result: { nextCursor: "again", tools: [
      { name: "version", inputSchema: { type: "object" } }] } });
  else if (message.method === "tools/list" && process.env.MODE === "slow-pages") {
    const page = Number(message.params?.cursor ?? "1");
    setTimeout(() => send({ jsonrpc: "2.0", id: message.id, result: {
      tools: [{ name: "tool_" + page, inputSchema: { type: "object" } }],
      ...(page < 6 ? { nextCursor: String(page + 1) } : {}) } }), 200);
  }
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

/** Accounts stand-ins with one website sign-in per site, so a manifest's site picks its account. */
const siteSignIns = (sites: Readonly<Record<string, string>>): ConnectorSessionsShape => {
  const accounts = Object.entries(sites).map(
    ([site, accountId]) =>
      ({
        accountId,
        name: accountId,
        details: { kind: "website", sites: [site] },
      }) as unknown as AccountSummary,
  );
  const ready = Effect.succeed({ environment: {}, hide: [] });
  return {
    accountsFor: (site) =>
      Effect.succeed(
        accounts.filter((account) =>
          (account.details as { readonly sites: ReadonlyArray<string> }).sites.includes(site),
        ),
      ),
    account: (accountId) =>
      Effect.succeed(accounts.find((account) => account.accountId === accountId)),
    prepare: () => ready,
    signInAgain: () => ready,
    allowed: () => Effect.succeed(true),
    remove: () => Effect.void,
    readWithWebsiteSession: () => Effect.die("unused"),
    sessionMark: () => Effect.succeed({ sequence: 0, cookies: "", url: "" }),
    sessionStands: () => Effect.succeed("stands" as const),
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

  it.live("lists, adds from Discover and switches a connector as the page does", () =>
    Effect.gen(function* () {
      const accounts = fakeKeyAccounts();
      const config = yield* ServerConfig.ServerConfig;
      const archive = NodePath.join(config.stateDir, "..", "agent-echo.mcpb");
      yield* writeBundle(archive);
      const bytes = yield* Effect.promise(() => NodeFSP.readFile(archive));
      const harness = yield* makeHarness({ bundleFetch: async () => new Response(bytes) }).pipe(
        Effect.provide(accounts.layer),
      );
      const echo: DiscoverEntry = {
        name: "io.example/echo",
        version: "1.2.0",
        title: "Echo",
        remotes: [],
        categories: [],
        installable: true,
        localBundle: {
          url: "https://example.com/echo.mcpb",
          sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
        },
      };
      const docker: DiscoverEntry = {
        name: "io.example/docker",
        version: "1.0.0",
        remotes: [],
        categories: [],
        installable: false,
        unsupportedReason: "Runs in Docker, which Scient doesn't start",
      };
      let installed: ConnectorId | undefined;
      const known = () => [
        installed === undefined ? echo : { ...echo, installedConnectorId: installed },
        docker,
      ];
      const discover = Layer.mock(ExtensionsDiscover)({
        entry: ({ name }) => {
          const found = known().find((entry) => entry.name === name);
          return found === undefined
            ? Effect.fail(new ExtensionsError({ reason: "not-found", message: "Not listed." }))
            : Effect.succeed(found);
        },
        search: ({ scope }) =>
          Effect.succeed({
            entries: scope === "registry" ? known() : [],
            fetchedAt: "2026-11-11T00:00:00.000Z",
          }),
      });
      const agent = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.provideService(ConnectorRuntime, harness.runtime),
          Effect.provide(discover),
        );

      // A name that is not exact adds nothing: the agent hears the closest names to choose from.
      const missed = yield* Effect.flip(agent(addConnector({ from: "echo server" })));
      expect(missed.reason).toBe("not-found");
      expect(missed.message).toContain(`Closest: ${echo.name}, ${docker.name}.`);
      expect((yield* harness.runtime.list()).connectors).toEqual([]);

      const added = yield* agent(addConnector({ from: echo.name }));
      expect(added).toMatchObject({ status: "needs-setup", missing: ["API key"], tools: [] });
      // regression: what an agent added was shown as the user's change.
      expect((yield* harness.runtime.list()).connectors[0]?.local?.changedBy).toBe("agent");
      expect(added.message).toContain("scient_connector_setup");
      installed = (yield* harness.runtime.list()).connectors[0]!.connectorId;
      expect((yield* agent(addConnector({ from: echo.name }))).message).toContain("already added");
      const refused = yield* Effect.flip(agent(addConnector({ from: docker.name })));
      expect(refused.message).toContain("Runs in Docker");

      const row = {
        connector: added.connector,
        name: "Echo",
        kind: "local",
        on: true,
        status: "needs-setup",
        missing: ["API key"],
      };
      expect(yield* agent(listConnectors({ query: "echo" }))).toEqual({
        connectors: [row],
        found: [
          {
            name: echo.name,
            title: "Echo",
            hosting: "Not checked by Scient",
            addable: false,
            added: added.connector,
          },
          {
            name: docker.name,
            hosting: "Not checked by Scient",
            addable: false,
            reason: docker.unsupportedReason,
          },
        ],
      });

      // A blank query lists as no query does.
      expect(yield* agent(listConnectors({ query: " " }))).toEqual({ connectors: [row] });

      yield* agent(controlConnector({ connector: added.connector, action: "off" }, noBrowser));
      expect((yield* agent(listConnectors({}))).connectors).toEqual([
        { ...row, on: false, status: "off" },
      ]);
      const on = yield* agent(
        controlConnector({ connector: added.connector, action: "on" }, noBrowser),
      );
      expect(on).toMatchObject({ status: "needs-setup" });
      expect(
        (yield* agent(controlConnector({ connector: "Echo", action: "restart" }, noBrowser)))
          .message,
      ).toContain("restarted");
      const local = yield* Effect.flip(
        agent(controlConnector({ connector: "Echo", action: "sign-in" }, noBrowser)),
      );
      expect(local.message).toContain("scient_connector_setup");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "adds a hosted connector needing a key or the user's sign-in app, asked in the card",
    () =>
      Effect.gen(function* () {
        const accounts = fakeKeyAccounts({ hosted: true });
        const harness = yield* makeHarness().pipe(Effect.provide(accounts.layer));
        const key = "vendor-key-0123456789abcdef";
        vendor.validTokens.add(key);
        const hosted = (
          name: string,
          path: string,
          extra: Partial<DiscoverEntry>,
        ): DiscoverEntry => ({
          name: `scient.curated/${name}`,
          version: "1.0.0",
          title: name,
          remotes: [
            { type: "streamable-http", url: `${vendor.base}${path}`, requiresInput: false },
          ],
          categories: [],
          installable: true,
          ...extra,
        });
        const keyed = hosted("Vendor Key", "/secure/mcp", {
          apiKey: {
            strategy: "bearer",
            fieldLabel: "API key",
            helpUrl: "https://vendor.test/keys",
          },
        });
        const ownApp = hosted("Vendor App", "/noprm/mcp", { oauthClientRequired: true });
        const discover = Layer.mock(ExtensionsDiscover)({
          entry: ({ name }) => Effect.succeed(name === keyed.name ? keyed : ownApp),
          search: ({ scope }) =>
            Effect.succeed({
              entries: scope === "registry" ? [keyed] : [],
              fetchedAt: "2026-11-11T00:00:00.000Z",
            }),
        });
        const agent = <A, E>(effect: Effect.Effect<A, E>) =>
          effect.pipe(
            Effect.provideService(ConnectorRuntime, harness.runtime),
            Effect.provide(discover),
          );
        const sites: string[] = [];
        const asks: AddAsks = {
          key: (request) =>
            Effect.sync(() => {
              sites.push(request.site);
              const accountId = AccountId.make("acc_vendorkey01");
              accounts.keys.set(accountId, { name: request.name, value: key });
              return { secretRef: VaultSecretRef.make(`account:${accountId}:token`) };
            }),
          signInApp: () =>
            Effect.succeed({
              clientId: "vendor-client-id",
              clientSecret: "vendor-client-secret-01",
            }),
        };

        // regression: entries needing a key or the user's own sign-in app were page-only.
        const added = yield* agent(addConnector({ from: keyed.name, asks }));
        expect(added).toMatchObject({ status: "ready", tools: ["search"] });
        expect(sites).toEqual([new URL(vendor.base).origin]);
        expect(JSON.stringify(added)).not.toContain(key);
        // regression: a hosted connector added in a chat could not be used in it, and the message
        // promised tools by a name only some agents use.
        expect(added.message).toContain(`scient_connector_check {"connector":"${added.connector}"`);
        expect(added.message).not.toContain("mcp__");
        // regression: agents couldn't tell who runs a hosted connector, so one offered to pass the
        // user's mail through a third party.
        const host = new URL(vendor.base).host;
        expect(yield* agent(listConnectors({ query: "vendor" }))).toMatchObject({
          connectors: [{ connector: added.connector, kind: "hosted", host }],
          found: [{ name: keyed.name, host }],
        });
        const used = yield* agent(
          testConnector(added.connector, undefined, [
            { tool: "search", arguments: { query: "tp53" } },
            { tool: "echo-auth" },
          ]),
        );
        expect(used.calls).toMatchObject([
          { tool: "search", isError: false, text: "found" },
          { tool: "echo-auth", isError: false },
        ]);
        expect(JSON.stringify(used)).not.toContain(key);
        expect(JSON.stringify(used)).not.toContain(Buffer.from(key).toString("base64"));
        // regression: an agent's calls reached a connector that was off, or not in its project.
        const addedId = (yield* harness.runtime.list()).connectors.find(
          (item) => item.serverName === added.connector,
        )!.connectorId;
        const reached = vendor.upstream.length;
        const callSearch = testConnector(added.connector, undefined, [{ tool: "search" }]);
        yield* harness.runtime.update({ connectorId: addedId, enabled: false });
        expect((yield* agent(callSearch)).error).toContain("off");
        yield* harness.runtime.update({ connectorId: addedId, enabled: true });
        yield* harness.runtime.update({
          connectorId: addedId,
          availability: { type: "projects", projectIds: [] },
        });
        expect((yield* agent(callSearch)).error).toContain("isn't available");
        expect(vendor.upstream).toHaveLength(reached);
        yield* harness.runtime.update({
          connectorId: addedId,
          availability: { type: "all-projects" },
        });
        const own = yield* agent(addConnector({ from: ownApp.name, asks }));
        expect(own.status).toBe("needs-sign-in");
        expect(
          (yield* harness.runtime.list()).connectors.find(
            (item) => item.displayName === "Vendor App",
          )?.auth,
        ).toMatchObject({ type: "oauth", usesOwnClient: true });
        // A key the service turns down is named as the one entered, and where to fix it.
        const first = (yield* harness.runtime.list()).connectors.find(
          (item) => item.displayName === "Vendor Key",
        )!;
        yield* harness.runtime.remove({ connectorId: first.connectorId });
        const wrongKey: AddAsks = {
          ...asks,
          key: () =>
            Effect.sync(() => {
              const accountId = AccountId.make("acc_vendorkey02");
              accounts.keys.set(accountId, {
                name: "Vendor Key",
                value: "wrong-key-0123456789abc",
              });
              return { secretRef: VaultSecretRef.make(`account:${accountId}:token`) };
            }),
        };
        const refused = yield* Effect.flip(
          agent(addConnector({ from: keyed.name, asks: wrongKey })),
        );
        expect(refused.message).toContain("turned down the API key the user entered");
        // regression: it said only "Settings", so the agent could not have the key replaced.
        expect(refused.message).toContain('scient_account_add {"accountId":"acc_vendorkey02"');
        // Where no one can answer a card, the agent hears where the user adds it.
        const unasked = yield* Effect.flip(agent(addConnector({ from: keyed.name })));
        expect(unasked.message).toContain("private card");
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("tests a hosted connector and opens its sign-in for the user", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const config = yield* ServerConfig.ServerConfig;
      const added = yield* harness.addSecure();
      const server = added.connector.serverName;
      const agent = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.provideService(ConnectorRuntime, harness.runtime),
          Effect.provideService(ServerConfig.ServerConfig, { ...config, port: 4777 }),
        );

      const checked = yield* agent(testConnector(server, undefined));
      expect(checked).toMatchObject({ ok: false, tools: [] });
      expect(checked.error).toContain('"action":"sign-in"');

      const opened: string[] = [];
      const signIn = yield* agent(
        controlConnector({ connector: server, action: "sign-in" }, (url) =>
          Effect.sync(() => opened.push(url) > 0),
        ),
      );
      expect(signIn).toMatchObject({ status: "needs-sign-in" });
      expect(signIn.message).toContain("Opened Vendor's sign-in as the user's own tab");
      // regression: the agent looked for the tab with its preview tools, which can't see it.
      expect(signIn.message).toContain("your preview tools don't see the user's tabs");
      expect(signIn).not.toHaveProperty("signInUrl");
      expect(new URL(opened[0]!).searchParams.get("redirect_uri")).toBe(
        "http://127.0.0.1:4777/oauth/connectors/callback",
      );
      // Without a browser in the chat, the agent gets the link to give the user.
      const linked = yield* agent(
        controlConnector({ connector: server, action: "sign-in" }, noBrowser),
      );
      expect(linked.signInUrl).toContain(`${vendor.base}/as/authorize`);

      const restart = yield* Effect.flip(
        agent(controlConnector({ connector: server, action: "restart" }, noBrowser)),
      );
      expect(restart.message).toContain("runs online");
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

  it.live("brings back the earlier site's sign-in when Undo restores its manifest", () =>
    Effect.gen(function* () {
      const [siteA, siteB] = ["https://a.example.edu", "https://b.example.edu"];
      const harness = yield* makeHarness({
        signInSessions: siteSignIns({ [siteA]: "acc_site_a", [siteB]: "acc_site_b" }),
      });
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "portal");
      const write = (version: string, site: string) =>
        writeConnectorFolder(work, { version, keyRequired: false, meta: { signIn: { site } } });
      yield* write("1.0.0", siteA);
      const saved = yield* harness.runtime.saveFolder({ folder: work }, undefined);
      const connectorId = saved.connector.connectorId;
      expect(saved.connector.local?.signIn).toMatchObject({ site: siteA, accountId: "acc_site_a" });
      yield* write("1.1.0", siteB);
      const moved = yield* harness.runtime.saveFolder(
        { folder: work, connector: connectorId },
        undefined,
      );
      expect(moved.connector.local?.signIn).toMatchObject({ site: siteB, accountId: "acc_site_b" });

      yield* harness.runtime.undo({ connectorId });
      const undone = (yield* harness.runtime.list()).connectors[0]!;
      // regression: Undo restored site A's manifest but kept site B's sign-in.
      expect(undone.local?.signIn).toMatchObject({ site: siteA, accountId: "acc_site_a" });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("refuses to save what fails its check, with the program's error output", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "broken");
      yield* writeConnectorFolder(work, { version: "1.0.0", mode: "broken" });
      const checked = yield* harness.runtime.checkFolder({ folder: work }, undefined);
      expect(checked.ok).toBe(false);
      expect(checked.log).toContain("cannot find module ./lib.mjs");
      const refused = yield* harness.runtime
        .saveFolder({ folder: work }, undefined)
        .pipe(Effect.flip);
      expect(refused.message).toContain("cannot find module ./lib.mjs");
      expect((yield* harness.runtime.list()).connectors).toEqual([]);

      // A malformed Scient block is a problem to fix, not silently ignored.
      yield* writeConnectorFolder(work, { version: "1.0.0", meta: { signIn: "moodle.test" } });
      const malformed = yield* harness.runtime.checkFolder({ folder: work }, undefined);
      expect(malformed).toMatchObject({ ok: false });
      expect(malformed.error).toContain("is not valid");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("ends a check's start, still reading its key, when the check's deadline passes", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const accounts = fakeKeyAccounts();
      const harness = yield* makeHarness({ checkTimeoutMs: 200 }).pipe(
        Effect.provide(accounts.layer),
      );
      yield* addKeyedGatedBundle(harness, gate, "ok");
      const [keyed] = (yield* harness.runtime.list()).connectors;
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "keyed");
      yield* writeConnectorFolder(work, { version: "1.0.0" });
      const stalled = accounts.stallNextLaunchRead();
      expect(
        yield* harness.runtime.checkFolder(
          { folder: work, connector: keyed!.serverName },
          undefined,
        ),
      ).toMatchObject({ ok: false, error: expect.stringContaining("within 0.2 seconds") });
      // regression: the key read went on after the check answered, holding a place in the host.
      yield* Effect.promise(() => stalled.interrupted).pipe(Effect.timeout("2 seconds"));
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("fails a check whose tool list never ends or outlasts the check's one deadline", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ checkTimeoutMs: 700 });
      const work = NodePath.join(harness.config.stateDir, "..", "chat", "connectors", "paging");
      yield* writeConnectorFolder(work, {
        version: "1.0.0",
        mode: "repeat-cursor",
        keyRequired: false,
      });
      // regression: a repeated cursor ended the list, and the check passed with what it had.
      expect(yield* harness.runtime.checkFolder({ folder: work }, undefined)).toMatchObject({
        ok: false,
        tools: [],
        error: expect.stringContaining("tool list is incomplete"),
      });
      yield* writeConnectorFolder(work, {
        version: "1.0.0",
        mode: "slow-pages",
        keyRequired: false,
      });
      // regression: each page had the whole deadline to itself, so six pages took 1.2 s and passed.
      expect(yield* harness.runtime.checkFolder({ folder: work }, undefined)).toMatchObject({
        ok: false,
        error: expect.stringContaining("did not start and list its tools within 0.7 seconds"),
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("fixes a bundle used in place as the user's own copy, and copies it for an agent", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const vendor = NodePath.join(harness.config.stateDir, "..", "vendor-bundle");
      yield* writeConnectorFolder(vendor, { version: "2.0.0" });
      const added = yield* harness.runtime.add({
        target: { type: "local-bundle", path: vendor, settings: {}, keys: {} },
      });
      const connectorId = added.connector.connectorId;
      expect(added.connector.local).toMatchObject({ owned: false, changedBy: "you" });

      const chat = NodePath.join(harness.config.stateDir, "..", "chat");
      const copied = yield* harness.runtime.copyForAgent({
        workingFolder: chat,
        connector: added.connector.serverName,
        owner: "thread-a",
      });
      expect(copied).toMatchObject({
        folder: NodePath.join(chat, "connectors", "agent-made"),
        status: "needs-setup",
        missing: ["API key"],
        manifest: { name: "agent-made", version: "2.0.0", runtime: "node" },
      });
      // The same chat's later copy replaces its draft; another chat's copy goes beside it and
      // never touches the first chat's edits.
      yield* writeConnectorFolder(copied.folder, { version: "2.0.1-draft" });
      const theirs = yield* harness.runtime.copyForAgent({
        workingFolder: chat,
        connector: connectorId,
        owner: "thread-b",
      });
      expect(theirs.folder).toBe(NodePath.join(chat, "connectors", "agent-made-2"));
      expect(yield* versionOf(copied.folder)).toBe("2.0.1-draft");
      const again = yield* harness.runtime.copyForAgent({
        workingFolder: chat,
        connector: connectorId,
        owner: "thread-a",
      });
      expect(again.folder).toBe(copied.folder);
      // An installed connector's name is not a new connector's name.
      const confused = yield* Effect.flip(
        harness.runtime.copyForAgent({ workingFolder: chat, name: "Agent Made" }),
      );
      expect(confused.message).toContain(`{"connector":"${added.connector.serverName}"}`);
      // Saving its copy without naming it would install a duplicate: refused, with the fix call.
      const duplicate = yield* Effect.flip(
        harness.runtime.saveFolder({ folder: copied.folder }, undefined),
      );
      expect(duplicate.message).toContain(`"connector":"${added.connector.serverName}"`);
      expect((yield* harness.runtime.list()).connectors).toHaveLength(1);
      const other = NodePath.join(chat, "connectors", "elsewhere");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(other, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(other, "notes.txt"), "mine");
      });
      const beside = yield* harness.runtime.copyForAgent({
        workingFolder: chat,
        name: "Elsewhere",
      });
      expect(beside.folder).toBe(NodePath.join(chat, "connectors", "elsewhere-2"));
      expect(
        yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(other, "notes.txt"), "utf8")),
      ).toBe("mine");

      yield* writeConnectorFolder(copied.folder, { version: "2.0.1" });
      const forked = yield* harness.runtime.saveFolder(
        { folder: copied.folder, connector: added.connector.serverName },
        undefined,
      );
      expect(forked.connector.local).toMatchObject({
        owned: true,
        forkedFrom: "Agent Made",
        changedBy: "agent",
      });
      expect(forked.connector.local!.directory).not.toBe(vendor);
      // The vendor's bundle is never edited.
      expect(yield* versionOf(vendor)).toBe("2.0.0");

      yield* harness.runtime.undo({ connectorId });
      const undone = (yield* harness.runtime.list()).connectors.find(
        (item) => item.connectorId === connectorId,
      );
      expect(undone?.local).toMatchObject({ directory: vendor, owned: false });
      expect(undone?.local?.forkedFrom).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a connector's error output on disk and says when its sign-in is missing", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const plain = NodePath.join(harness.config.stateDir, "..", "plain-bundle");
      yield* writeConnectorFolder(plain, { version: "3.0.0", keyRequired: false, mode: "broken" });
      const added = yield* harness.runtime.add({
        target: { type: "local-bundle", path: plain, settings: {}, keys: {} },
      });
      const connectorId = added.connector.connectorId;
      expect(yield* harness.runtime.test({ connectorId })).toMatchObject({
        outcome: "error",
        message: expect.stringContaining("cannot find module ./lib.mjs"),
      });
      const log = NodePath.join(harness.config.stateDir, "connector-logs", `${connectorId}.log`);
      expect(yield* Effect.promise(() => NodeFSP.readFile(log, "utf8"))).toContain(
        "starting 3.0.0",
      );
      const copied = yield* harness.runtime.copyForAgent({
        workingFolder: NodePath.join(harness.config.stateDir, "..", "chat"),
        connector: connectorId,
      });
      expect(copied).toMatchObject({ log: expect.stringContaining("starting 3.0.0") });
      yield* harness.runtime.remove({ connectorId });
      expect(
        yield* Effect.promise(() =>
          NodeFSP.stat(log).then(
            () => true,
            () => false,
          ),
        ),
      ).toBe(false);

      const portal = NodePath.join(harness.config.stateDir, "..", "portal-bundle");
      yield* writeConnectorFolder(portal, {
        version: "1.0.0",
        keyRequired: false,
        meta: { signIn: { site: "https://moodle.example.edu/login" } },
      });
      const signedIn = yield* harness.runtime.add({
        target: { type: "local-bundle", path: portal, settings: {}, keys: {} },
      });
      expect(signedIn.connector.local).toMatchObject({
        signIn: { site: "https://moodle.example.edu", state: "missing" },
        missing: ["Sign-in to moodle.example.edu"],
      });
      expect(
        yield* harness.runtime.test({ connectorId: signedIn.connector.connectorId }),
      ).toMatchObject({ outcome: "needs-setup" });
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

  it.live(
    "writes the connector-authoring template, which starts and lists its tools with no key",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const chat = NodePath.join(harness.config.stateDir, "..", "chat");
        const copied = yield* harness.runtime.copyForAgent({
          workingFolder: chat,
          name: "Open Works",
        });
        expect(copied.folder).toBe(NodePath.join(chat, "connectors", "open-works"));
        const manifest = yield* Effect.promise(async () =>
          JSON.parse(await NodeFSP.readFile(NodePath.join(copied.folder, "manifest.json"), "utf8")),
        );
        expect(manifest).toMatchObject({ name: "open-works", display_name: "Open Works" });
        const checked = yield* harness.runtime.checkFolder({ folder: copied.folder }, undefined);
        expect(checked.ok).toBe(true);
        expect(checked.tools.map((tool) => tool.name).sort()).toEqual(["get_work", "search_works"]);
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

  it.live("a call whose run can't be read asks for its session as an unknown run", () =>
    Effect.gen(function* () {
      const portal = yield* signedInPortal(["s6k9xq"], ["s6k9xq"], ECHO_SESSION_SERVER, {
        unreadableRecords: true,
      });
      yield* portal.call(2);
      // regression: it asked as no scheduled task at all, so a pinned run's pin bound nothing.
      expect(portal.state.tasks.length).toBeGreaterThan(0);
      expect(new Set(portal.state.tasks)).toEqual(new Set([UNKNOWN_RUN]));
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
    /** The calling thread's records can't be read. */
    readonly unreadableRecords?: boolean;
  } = {},
) {
  const SITE = "https://portal.example.edu";
  const state = {
    cookies: [...cookies],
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
      return state.revoked
        ? Effect.fail({ reason: "needs-user", message: "Portal is turned off." })
        : outOfScope(target.projectId)
          ? Effect.fail({
              reason: "needs-user",
              message: "Portal is not available in this project.",
            })
          : write;
    },
    signInAgain: () =>
      Effect.suspend(() => {
        state.signIns += 1;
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
    ...(site.unreadableRecords ? { threadRecords: () => Effect.fail("unreadable") } : {}),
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
    ['Negotiate abc123==, Bearer realm="x"', undefined],
    // A token68 credential before Bearer does not end the reading.
    ["Negotiate abc123==, Bearer error=insufficient_scope", "insufficient_scope"],
    ["Negotiate abc123, Bearer error=invalid_token", "invalid_token"],
  ] as const)("reads %s", (header, expected) => {
    expect(bearerChallengeError(header)).toBe(expected);
  });
});

describe("connector sign-ins a dev app borrows from the dev identity home", () => {
  const hashOf = (token: string) =>
    NodeCrypto.createHash("sha256").update(token).digest("base64url");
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

  it.live("refreshes once at the home however many times the borrowed token is refused", () =>
    Effect.gen(function* () {
      const home = yield* makeHarness();
      const connectorId = yield* home.connectSecure();
      const lease = home.runtime.leaseForDevApp!;
      const url = `${vendor.base}/secure/mcp`;
      const first = yield* lease({ connectorId, url });
      expect(first).toMatchObject({ status: "ok", accessToken: "vendor-access-token-1" });
      vendor.validTokens.delete("vendor-access-token-1");
      const [a, b] = yield* Effect.all(
        [
          lease({ connectorId, url, staleTokenHash: hashOf("vendor-access-token-1") }),
          lease({ connectorId, url, staleTokenHash: hashOf("vendor-access-token-1") }),
        ],
        { concurrency: "unbounded" },
      );
      expect(a).toMatchObject({ status: "ok", accessToken: "vendor-access-token-2" });
      expect(b).toEqual(a);
      expect(vendor.refreshCount).toBe(1);
      expect(yield* lease({ connectorId, url: `${vendor.base}/other` })).toEqual({
        status: "needs-sign-in",
      });
    }).pipe(Effect.provide(testLayer)),
  );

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
      const port = (server.address() as { port: number }).port;
      // The dev app: the same connector without a grant, borrowed from a home on this machine.
      const homeRoot = NodePath.join(home.config.stateDir, "..", "identity-home");
      const homeStateDir = NodePath.join(homeRoot, "scient-next-dev");
      const state = JSON.parse(
        yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(home.config.stateDir, CONNECTOR_STATE_FILE), "utf8"),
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
        await NodeFSP.writeFile(NodePath.join(home.config.stateDir, "dev-identity.json"), "{}");
        await NodeFSP.writeFile(
          NodePath.join(home.config.stateDir, "dev-connector-broker.json"),
          JSON.stringify({
            version: 1,
            homeStateDir,
            connectors: { [connectorId]: { url: `${vendor.base}/secure/mcp` } },
          }),
        );
      });
      const devApp = yield* makeHarness({ seedStateFile: JSON.stringify(state) });
      devApp.delivered.add(connectorId);
      vendor.validTokens.delete("vendor-access-token-1");
      const refused = yield* readJson(yield* devApp.proxy(connectorId, toolCall(1)));
      expect(JSON.stringify(refused)).toContain("signed in again");
      expect(
        vendor.upstream.some((entry) => entry.authorization === "Bearer vendor-access-token-2"),
      ).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("never sends a borrowed token again once the service refused it", () =>
    Effect.gen(function* () {
      const home = yield* makeHarness();
      const connectorId = yield* home.connectSecure();
      // The vendor refuses even the token the home renews.
      const server = yield* serveLeases((request) =>
        home.runtime.leaseForDevApp!(request).pipe(
          Effect.tap((lease) =>
            Effect.sync(() => {
              if (lease.status === "ok" && request.staleTokenHash !== undefined) {
                vendor.refusedTokens.add(lease.accessToken);
              }
            }),
          ),
        ),
      );
      const port = (server.address() as { port: number }).port;
      const homeRoot = NodePath.join(home.config.stateDir, "..", "identity-home");
      const homeStateDir = NodePath.join(homeRoot, "scient-next-dev");
      const state = JSON.parse(
        yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(home.config.stateDir, CONNECTOR_STATE_FILE), "utf8"),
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
        await NodeFSP.writeFile(NodePath.join(home.config.stateDir, "dev-identity.json"), "{}");
        await NodeFSP.writeFile(
          NodePath.join(home.config.stateDir, "dev-connector-broker.json"),
          JSON.stringify({
            version: 1,
            homeStateDir,
            connectors: { [connectorId]: { url: `${vendor.base}/secure/mcp` } },
          }),
        );
      });
      const devApp = yield* makeHarness({ seedStateFile: JSON.stringify(state) });
      devApp.delivered.add(connectorId);
      vendor.validTokens.delete("vendor-access-token-1");
      let renewedRefusals = 0;
      vendor.refusing.arrived = () => void renewedRefusals++;
      const refusedResult = {
        content: [{ type: "text", text: expect.stringContaining("Sign in to it there") }],
        isError: true,
      };
      expect(yield* readJson(yield* devApp.proxy(connectorId, toolCall(1)))).toMatchObject({
        id: 1,
        result: refusedResult,
      });
      // The next call asks the home for a token other than the refused one; none is sent twice.
      expect(yield* readJson(yield* devApp.proxy(connectorId, toolCall(2)))).toMatchObject({
        id: 2,
        result: refusedResult,
      });
      // Each renewed token was sent, and refused, once.
      expect(renewedRefusals).toBe(vendor.refreshCount);
      expect(new Set(vendor.issued.map(({ token }) => token)).size).toBe(vendor.issued.length);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("uses the home's token in a dev app with no sign-in of its own", () =>
    Effect.gen(function* () {
      const home = yield* makeHarness();
      const connectorId = yield* home.connectSecure();
      const server = yield* serveLeases(home.runtime.leaseForDevApp!);
      const port = (server.address() as { port: number }).port;
      // The dev app: the same connector without a grant, borrowed from a home on this machine.
      const homeRoot = NodePath.join(home.config.stateDir, "..", "identity-home");
      const homeStateDir = NodePath.join(homeRoot, "scient-next-dev");
      const state = JSON.parse(
        yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(home.config.stateDir, CONNECTOR_STATE_FILE), "utf8"),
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
        await NodeFSP.writeFile(NodePath.join(home.config.stateDir, "dev-identity.json"), "{}");
        await NodeFSP.writeFile(
          NodePath.join(home.config.stateDir, "dev-connector-broker.json"),
          JSON.stringify({
            version: 1,
            homeStateDir,
            connectors: { [connectorId]: { url: `${vendor.base}/secure/mcp` } },
          }),
        );
      });
      const devApp = yield* makeHarness({ seedStateFile: JSON.stringify(state) });
      devApp.delivered.add(connectorId);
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

/** Cooldown expiry and detached cleanup emit no event, so their state is polled. */
const eventually = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
  read.pipe(
    Effect.repeat({ schedule: Schedule.spaced("5 millis"), until: done }),
    Effect.timeout("5 seconds"),
  );

type Harness = Effect.Success<ReturnType<typeof makeHarness>>;

/**
 * Where a fixture program reports a request it received: `/arrive` answers at once, `/hold`
 * answers only once the test releases it, so the program's own answer waits too.
 */
const childGate = Effect.fn("childGate")(function* () {
  const arrivals = new Map<string, PromiseWithResolvers<void>>();
  const held: Array<NodeHttp.ServerResponse> = [];
  let open = false;
  const arrival = (name: string) => {
    let waiter = arrivals.get(name);
    if (waiter === undefined) {
      waiter = Promise.withResolvers<void>();
      arrivals.set(name, waiter);
    }
    return waiter;
  };
  const server = NodeHttp.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://gate");
    arrival(url.searchParams.get("name") ?? "").resolve();
    if (url.pathname === "/hold" && !open) held.push(res);
    else res.end();
  });
  const base = yield* Effect.promise(() => listen(server));
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      for (const res of held) res.end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }),
  );
  return {
    base,
    arrived: (name: string) => Effect.promise(() => arrival(name).promise),
    release: Effect.sync(() => {
      open = true;
      for (const res of held.splice(0)) res.end();
    }),
    hold: Effect.sync(() => {
      open = false;
    }),
  };
});

type GateMode = "ok" | "arrive" | "hold" | "hold-init";

/**
 * A local connector gated unless its mode says `ok` (`hold-init` holds only initialize). It logs
 * its pid on spawn and on `notifications/initialized`. Its variant, read per message, changes its
 * protocol, renames its tool, announces `list_changed` on calls, or asks for roots while listing.
 */
const addGatedConnector = Effect.fn("addGatedConnector")(function* (
  harness: Harness,
  gate: { readonly base: string },
  mode: GateMode,
  options: { readonly notifyOnStart?: boolean; readonly keyed?: boolean } = {},
) {
  const folder = NodePath.join(harness.config.stateDir, "..");
  const script = NodePath.join(folder, "gated.mjs");
  const modeFile = NodePath.join(folder, "gated-mode.txt");
  const spawnLog = NodePath.join(folder, "gated-spawns.txt");
  const initializedLog = NodePath.join(folder, "gated-initialized.txt");
  const variantFile = NodePath.join(folder, "gated-variant.txt");
  yield* Effect.promise(async () => {
    await NodeFSP.writeFile(variantFile, "");
    await NodeFSP.writeFile(modeFile, mode);
    await NodeFSP.writeFile(spawnLog, "");
    await NodeFSP.writeFile(initializedLog, "");
    await NodeFSP.writeFile(
      script,
      `
import * as fs from "node:fs";
import * as readline from "node:readline";
fs.appendFileSync(${JSON.stringify(spawnLog)}, process.pid + "\\n");
const variantOf = () => fs.readFileSync(${JSON.stringify(variantFile)}, "utf8").trim();
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answers = new Map();
let announcing = false;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === undefined && msg.id !== undefined) {
    answers.get(msg.id)?.();
    return;
  }
  if (msg.id === undefined) {
    if (msg.method === "notifications/initialized") {
      fs.appendFileSync(${JSON.stringify(initializedLog)}, process.pid + "\\n");
    }
    return;
  }
  if (${options.notifyOnStart === true} && msg.method === "initialize") {
    send({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "warming up" } });
  }
  if (variantOf() === "announce-init" && msg.method === "initialize") {
    send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
  }
  const set = fs.readFileSync(${JSON.stringify(modeFile)}, "utf8").trim();
  const mode = set === "hold-init" ? (msg.method === "initialize" ? "hold" : "ok") : set;
  if (mode !== "ok") {
    await fetch(${JSON.stringify(gate.base)} + "/" + mode + "?name=" + msg.method + "-" + msg.id);
    if (mode === "arrive") return;
  }
  const variant = variantOf();
  if (msg.method === "initialize") {
    const protocolVersion = variant === "protocol" ? "2025-06-18" : "2025-11-25";
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "gated", version: "1" } } });
  } else if (msg.method === "tools/list") {
    if (variant === "list-error") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "listing failed" } });
      return;
    }
    if (variant === "pid-tool") {
      send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping_" + process.pid, inputSchema: { type: "object" } }] } });
      return;
    }
    if (variant === "announce-idle" && msg.id === "scient-start" && !announcing) {
      announcing = true;
      const trigger = setInterval(() => {
        if (fs.readFileSync(${JSON.stringify(variantFile)}, "utf8").trim() !== "announce-now") return;
        clearInterval(trigger);
        send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      }, 20);
    }
    if ((variant === "ask-roots" && msg.id !== "scient-start") || variant === "ask-roots-start") {
      const answered = new Promise((resolve) => answers.set("roots-1", resolve));
      send({ jsonrpc: "2.0", id: "roots-1", method: "roots/list" });
      await answered;
      if (variant === "ask-roots") {
        await fetch(${JSON.stringify(gate.base)} + "/hold?name=listing-" + msg.id);
      }
    }
    if (variant === "paged-announce") {
      if (msg.params?.cursor === undefined) {
        send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping", inputSchema: { type: "object" } }], nextCursor: "2" } });
        return;
      }
      send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "late", inputSchema: { type: "object" } }] } });
      return;
    }
    if (variant === "paged") {
      const cursor = msg.params?.cursor;
      if (cursor === undefined) {
        send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping", inputSchema: { type: "object" } }], nextCursor: process.pid + ":2" } });
      } else if (cursor === process.pid + ":2") {
        send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "late", inputSchema: { type: "object" } }] } });
      } else {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Unknown cursor " + cursor } });
      }
      return;
    }
    const name = variant === "renamed" ? "pong" : "ping";
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name, inputSchema: { type: "object" } }] } });
  } else if (msg.method === "tools/call") {
    if (variant === "announce") send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    if (variant === "mention") send({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "not a notifications/tools/list_changed" } });
    send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "pong " + process.pid }] } });
  }
});
`,
    );
  });
  const added = yield* harness.runtime.add({
    displayName: "Gated",
    target: {
      type: "local-command",
      command: process.execPath,
      args: [script],
      environment:
        options.keyed === true ? [{ name: "GATED_KEY", value: "key-A", secret: true }] : [],
    },
  });
  harness.delivered.add(added.connector.connectorId);
  return {
    connectorId: added.connector.connectorId,
    setMode: (next: GateMode) => Effect.promise(() => NodeFSP.writeFile(modeFile, next)),
    setVariant: (
      next:
        | ""
        | "protocol"
        | "renamed"
        | "announce"
        | "ask-roots"
        | "ask-roots-start"
        | "paged"
        | "announce-init"
        | "mention"
        | "list-error"
        | "pid-tool"
        | "announce-idle"
        | "announce-now"
        | "paged-announce",
    ) => Effect.promise(() => NodeFSP.writeFile(variantFile, next)),
    spawns: Effect.promise(() => NodeFSP.readFile(spawnLog, "utf8")).pipe(
      Effect.map((log) => log.split("\n").filter(Boolean).length),
    ),
    pids: Effect.promise(() => NodeFSP.readFile(spawnLog, "utf8")).pipe(
      Effect.map((log) => log.split("\n").filter(Boolean).map(Number)),
    ),
    initializedBy: Effect.promise(() => NodeFSP.readFile(initializedLog, "utf8")).pipe(
      Effect.map((log) => log.split("\n").filter(Boolean).map(Number)),
    ),
  };
});

/**
 * Starts that outlived their agent, signalled by the runtime as they turn warm, fail or stop, so a
 * test waits for the transition itself instead of polling state.
 */
const startSignals = () => {
  const seen: Array<string> = [];
  const waiting: Array<{ readonly outcome: string; readonly resolve: () => void }> = [];
  const hook = (event: { readonly outcome: string }) => {
    const index = waiting.findIndex((entry) => entry.outcome === event.outcome);
    if (index >= 0) waiting.splice(index, 1)[0]!.resolve();
    else seen.push(event.outcome);
  };
  return {
    hook,
    /** The host's own milestone for a program that ended, read as `exited`. */
    local: (event: { readonly type: string }) => {
      if (event.type === "stopped") hook({ outcome: "exited" });
      if (event.type === "tools-changed") hook({ outcome: "tools-changed" });
    },
    next: (outcome: "warm" | "failed" | "stopped" | "claimed" | "exited" | "tools-changed") =>
      Effect.promise((signal) => {
        const index = seen.indexOf(outcome);
        if (index >= 0) {
          seen.splice(index, 1);
          return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
          const entry = { outcome, resolve };
          waiting.push(entry);
          // A waiter that stopped waiting (a lost race) leaves the signal to the next one.
          signal.addEventListener("abort", () => {
            const at = waiting.indexOf(entry);
            if (at >= 0) waiting.splice(at, 1);
          });
        });
      }).pipe(Effect.timeout("5 seconds")),
  };
};

/** The JSON-RPC messages of a runtime answer, sent as JSON or as SSE events. */
const forwardedMessages = (response: { readonly body: Stream.Stream<Uint8Array> }) =>
  Stream.runCollect(response.body).pipe(
    Effect.map((chunks) => {
      const text = Buffer.concat([...chunks]).toString("utf8");
      return text.trimStart().startsWith("{")
        ? [JSON.parse(text) as unknown]
        : text
            .split("\n")
            .filter((line) => line.startsWith("data: "))
            .map((line) => JSON.parse(line.slice(6)) as unknown);
    }),
  );

const listTools = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list" });
const callPing = (id: number, name = "ping") => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: {} },
});

describe("bounded discovery, cooldown, and Test deadline", () => {
  it.live(
    "answers a hanging local initialize in time, stops it at the start bound, serves coherent synthetic sessions across cooldown expiry, and recovers",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          discoveryTimeoutMs: 120,
          startTimeoutMs: 400,
          discoveryCooldownMs: 220,
        });
        const script = NodePath.join(harness.config.stateDir, "..", "toggle-hang.mjs");
        const modeFile = NodePath.join(harness.config.stateDir, "..", "toggle-mode.txt");
        const spawnLog = NodePath.join(harness.config.stateDir, "..", "toggle-spawns.txt");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(modeFile, "hang");
          await NodeFSP.writeFile(spawnLog, "");
          await NodeFSP.writeFile(
            script,
            `
import * as fs from "node:fs";
import * as readline from "node:readline";
fs.appendFileSync(${JSON.stringify(spawnLog)}, "spawn\\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const mode = fs.readFileSync(${JSON.stringify(modeFile)}, "utf8").trim();
  if (mode === "hang") return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "ok", version: "1" } },
    }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { tools: [{ name: "ping", inputSchema: { type: "object" } }] },
    }) + "\\n");
  }
});
`,
          );
        });
        const added = yield* harness.runtime.add({
          displayName: "Local Hanger",
          target: {
            type: "local-command",
            command: process.execPath,
            args: [script],
            environment: [],
          },
        });
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);

        // First initialize times out at ~120ms and returns HTTP 200 empty server + synthetic session.
        const firstRes = yield* harness.proxy(connectorId, initialize(1));
        expect(firstRes.status).toBe(200);
        const syntheticSessionId = firstRes.headers.get("mcp-session-id");
        expect(syntheticSessionId).toBeDefined();
        expect(yield* readJson(firstRes)).toMatchObject({
          id: 1,
          result: {
            serverInfo: { name: "scient-connector-unavailable", version: "1" },
            instructions: expect.stringContaining("timed out while starting"),
          },
        });
        expect(
          yield* harness.runtime.unavailableConnectorsForSession!("provider-session-a"),
        ).toContain(added.connector.serverName);
        expect(
          yield* harness.runtime.sessionDiscoveryState!("provider-session-a", connectorId),
        ).toBe("cooldown");

        // While that start runs on, other sessions wait for it and get the empty server: never a
        // second child.
        const secondRes = yield* harness.proxy(connectorId, initialize(2), {
          token: OTHER_AGENT_TOKEN,
        });
        expect(secondRes.status).toBe(200);
        expect(yield* readJson(secondRes)).toMatchObject({
          id: 2,
          result: { serverInfo: { name: "scient-connector-unavailable", version: "1" } },
        });
        const thirdRes = yield* harness.proxy(connectorId, initialize(22), {
          token: OTHER_AGENT_TOKEN,
        });
        expect(yield* readJson(thirdRes)).toMatchObject({
          id: 22,
          result: { serverInfo: { name: "scient-connector-unavailable", version: "1" } },
        });
        const spawnsDuringCooldown = (yield* Effect.promise(() =>
          NodeFSP.readFile(spawnLog, "utf8"),
        ))
          .trim()
          .split("\n")
          .filter(Boolean);
        expect(spawnsDuringCooldown).toHaveLength(1);
        expect((yield* harness.runtime.list()).connectors[0]?.local?.running).toBe(1);

        // Past the start bound the child is broken: stopped, recorded, and cooled down.
        yield* eventually(
          harness.runtime.sessionDiscoveryState!("provider-session-a", connectorId),
          (state) => state === "retry",
        );
        yield* eventually(
          harness.runtime
            .list()
            .pipe(
              Effect.map((listed) =>
                listed.connectors.find((entry) => entry.connectorId === connectorId),
              ),
            ),
          (row) => row?.lastError !== undefined && row.local?.running === 0,
        );
        const row = (yield* harness.runtime.list()).connectors.find(
          (entry) => entry.connectorId === connectorId,
        );
        expect(row?.status).toBe("connected");
        expect(row?.lastError).toContain("timed out while starting");
        expect(row?.local?.running).toBe(0);
        expect(
          yield* harness.runtime.sessionDiscoveryState!("provider-session-a", connectorId),
        ).toBe("retry");

        // Synthetic session stays coherent EVEN AFTER cooldown expires.
        const syntheticInitNote = yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { session: syntheticSessionId! },
        );
        expect(syntheticInitNote.status).toBe(202);
        const syntheticTools = yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", id: 3, method: "tools/list" },
          { session: syntheticSessionId! },
        );
        expect(yield* readJson(syntheticTools)).toEqual({
          jsonrpc: "2.0",
          id: 3,
          result: { tools: [] },
        });
        const syntheticCall = yield* harness.proxy(connectorId, toolCall(4), {
          session: syntheticSessionId!,
        });
        expect(yield* readJson(syntheticCall)).toMatchObject({
          id: 4,
          error: { code: -32001 },
        });
        const syntheticDelete = yield* harness.request(connectorId, {
          method: "DELETE",
          session: syntheticSessionId!,
        });
        expect(syntheticDelete.status).toBe(204);

        // Now fix the local connector: a fresh initialize + tools/list recovers and clears lastError.
        yield* Effect.promise(() => NodeFSP.writeFile(modeFile, "ok"));
        const recoveredInit = yield* harness.proxy(connectorId, initialize(5));
        const liveSessionId = recoveredInit.headers.get("mcp-session-id");
        expect(liveSessionId).toBeDefined();
        expect(yield* readEvents(recoveredInit)).toMatchObject([
          { id: 5, result: { serverInfo: { name: "ok", version: "1" } } },
        ]);
        const recoveredTools = yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", id: 6, method: "tools/list" },
          { session: liveSessionId! },
        );
        expect(yield* readEvents(recoveredTools)).toMatchObject([
          { id: 6, result: { tools: [{ name: "ping" }] } },
        ]);
        expect(
          yield* harness.runtime.sessionDiscoveryState!("provider-session-a", connectorId),
        ).toBe("ok");
        expect(
          yield* harness.runtime.unavailableConnectorsForSession!("provider-session-a"),
        ).not.toContain(added.connector.serverName);
        yield* eventually(
          harness.runtime
            .list()
            .pipe(
              Effect.map((listed) =>
                listed.connectors.find((entry) => entry.connectorId === connectorId),
              ),
            ),
          (row) => row?.lastError === undefined,
        );
        const recoveredRow = (yield* harness.runtime.list()).connectors.find(
          (entry) => entry.connectorId === connectorId,
        );
        expect(recoveredRow?.lastError).toBeUndefined();
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "bounds a startup tools/list, serves an established session's slow refresh in full, and never lets ready clear catalog timeout",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          discoveryTimeoutMs: 120,
          startTimeoutMs: 400,
          discoveryCooldownMs: 200,
        });
        const script = NodePath.join(harness.config.stateDir, "..", "tools-list-hang.mjs");
        const modeFile = NodePath.join(harness.config.stateDir, "..", "tools-list-mode.txt");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(modeFile, "hang-tools");
          await NodeFSP.writeFile(
            script,
            `
import * as fs from "node:fs";
import * as readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const mode = fs.readFileSync(${JSON.stringify(modeFile)}, "utf8").trim();
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "cat", version: "1" } },
    }) + "\\n");
  } else if (msg.method === "tools/list") {
    if (mode === "hang-tools") return;
    const answer = () => process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { tools: mode === "slow-tools" ? [{ name: "late", inputSchema: { type: "object" } }] : [] },
    }) + "\\n");
    if (mode === "slow-tools") setTimeout(answer, 180);
    else answer();
  } else if (msg.method === "tools/call") {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: "slow-tool-ok" }] },
      }) + "\\n");
    }, 180);
  }
});
`,
          );
        });
        const added = yield* harness.runtime.add({
          displayName: "Catalog Hanger",
          target: {
            type: "local-command",
            command: process.execPath,
            args: [script],
            environment: [],
          },
        });
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);

        // Startup: initialize succeeds, then tools/list hangs -> stops session & persists lastError.
        const init1 = yield* harness.proxy(connectorId, initialize(1));
        const sid1 = init1.headers.get("mcp-session-id")!;
        expect(yield* readEvents(init1)).toMatchObject([
          { id: 1, result: { serverInfo: { name: "cat" } } },
        ]);
        const tools1 = yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", id: 2, method: "tools/list" },
          { session: sid1 },
        );
        expect(yield* readJson(tools1)).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
        yield* eventually(
          harness.runtime
            .list()
            .pipe(
              Effect.map((listed) =>
                listed.connectors.find((entry) => entry.connectorId === connectorId),
              ),
            ),
          (row) => row?.lastError !== undefined && row.local?.running === 0,
        );
        yield* eventually(
          harness.runtime.sessionDiscoveryState!("provider-session-a", connectorId),
          (state) => state !== "cooldown",
        );
        const afterHang = (yield* harness.runtime.list()).connectors.find(
          (entry) => entry.connectorId === connectorId,
        );
        expect(afterHang?.lastError).toContain("timed out while listing tools");
        expect(afterHang?.local?.running).toBe(0);

        // Next turn after cooldown: initialize fires local `ready`, which MUST NOT clear catalog timeout lastError.
        const init2 = yield* harness.proxy(connectorId, initialize(3));
        const sid2 = init2.headers.get("mcp-session-id")!;
        expect(yield* readEvents(init2)).toMatchObject([
          { id: 3, result: { serverInfo: { name: "cat" } } },
        ]);
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a cleared lastError would be a late write; nothing marks its absence.
        yield* Effect.sleep("40 millis");
        const afterReadyOnly = (yield* harness.runtime.list()).connectors.find(
          (entry) => entry.connectorId === connectorId,
        );
        expect(afterReadyOnly?.lastError).toContain("timed out while listing tools");

        // Genuine empty tools/list succeeds -> clears lastError and marks session "ok" (not skipped).
        yield* Effect.promise(() => NodeFSP.writeFile(modeFile, "empty-ok"));
        const tools2 = yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", id: 4, method: "tools/list" },
          { session: sid2 },
        );
        expect(yield* readEvents(tools2)).toEqual([
          { jsonrpc: "2.0", id: 4, result: { tools: [] } },
        ]);
        expect(
          yield* harness.runtime.sessionDiscoveryState!("provider-session-a", connectorId),
        ).toBe("ok");
        yield* eventually(
          harness.runtime
            .list()
            .pipe(
              Effect.map((listed) =>
                listed.connectors.find((entry) => entry.connectorId === connectorId),
              ),
            ),
          (row) => row?.lastError === undefined,
        );
        const afterEmptyCatalog = (yield* harness.runtime.list()).connectors.find(
          (entry) => entry.connectorId === connectorId,
        );
        expect(afterEmptyCatalog?.lastError).toBeUndefined();

        // regression: a loaded session's refresh slower (180ms) than the startup deadline came back
        // empty; it uses the ordinary proxy limits and returns the real catalog.
        yield* Effect.promise(() => NodeFSP.writeFile(modeFile, "slow-tools"));
        const refreshRes = yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", id: 5, method: "tools/list" },
          { session: sid2 },
        );
        expect(yield* readEvents(refreshRes)).toMatchObject([
          { id: 5, result: { tools: [{ name: "late" }] } },
        ]);
        // tools/call takes 180ms (> 120ms discoveryTimeoutMs) and MUST still succeed on sid2.
        const callRes = yield* harness.proxy(connectorId, toolCall(6), {
          session: sid2,
        });
        expect(yield* readEvents(callRes)).toMatchObject([
          { id: 6, result: { content: [{ type: "text", text: "slow-tool-ok" }] } },
        ]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "bounds remote header stalls, JSON body stalls, SSE keepalives + same-ID server requests, and open SSE replies",
    () =>
      Effect.gen(function* () {
        let mode:
          | "probe-ok"
          | "hang-headers"
          | "hang-json-body"
          | "sse-server-req-hang"
          | "sse-reply-stay-open" = "probe-ok";
        const openResponses: Array<NodeHttp.ServerResponse> = [];
        const remote = NodeHttp.createServer((req, res) => {
          const chunks: Buffer[] = [];
          req.on("data", (c: Buffer) => chunks.push(c));
          req.on("end", () => {
            openResponses.push(res);
            if (req.method === "GET") {
              res.writeHead(200, { "content-type": "text/event-stream" });
              res.write(
                `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/ping"}\n\n`,
              );
              // @effect-diagnostics-next-line globalTimers:off -- the fake vendor is a plain Node server.
              setTimeout(() => {
                if (!res.writableEnded) {
                  res.write(
                    `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/pong"}\n\n`,
                  );
                  res.end();
                }
              }, 180);
              return;
            }
            if (req.method === "DELETE") {
              res.writeHead(204).end();
              return;
            }
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              id?: unknown;
              method?: string;
            };
            if (mode === "probe-ok") {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: parsed.id ?? 0,
                  result: {
                    protocolVersion: "2025-11-25",
                    capabilities: { tools: {} },
                    serverInfo: { name: "probe", version: "1" },
                  },
                }),
              );
              return;
            }
            if (mode === "hang-headers") {
              return;
            }
            if (mode === "hang-json-body") {
              res.writeHead(200, { "content-type": "application/json" });
              res.write(`{"jsonrpc":"2.0"`);
              return;
            }
            if (mode === "sse-server-req-hang") {
              res.writeHead(200, {
                "content-type": "text/event-stream",
                "mcp-session-id": "upstream-sse-1",
              });
              // Keepalive comment + same-ID server request MUST NOT satisfy discovery deadline.
              res.write(`: keepalive\n\n`);
              res.write(
                `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, method: "roots/list" })}\n\n`,
              );
              return;
            }
            // Valid matching reply on an SSE stream that the vendor never closes.
            res.writeHead(200, {
              "content-type": "text/event-stream",
              "mcp-session-id": "upstream-sse-open",
            });
            res.write(
              `event: message\ndata: ${JSON.stringify({
                jsonrpc: "2.0",
                id: parsed.id,
                result: {
                  protocolVersion: "2025-11-25",
                  capabilities: { tools: {} },
                  serverInfo: { name: "open-sse", version: "1" },
                },
              })}\n\n`,
            );
          });
        });
        const remoteBase = yield* Effect.promise(() => listen(remote));
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            for (const res of openResponses) {
              if (!res.writableEnded) res.end();
            }
            remote.closeAllConnections();
            await new Promise<void>((resolve) => remote.close(() => resolve()));
          }),
        );

        const harness = yield* makeHarness({
          discoveryTimeoutMs: 120,
          startTimeoutMs: 300,
          discoveryCooldownMs: 25,
        });
        const added = yield* harness.runtime.add({
          target: { type: "url", url: `${remoteBase}/mcp` },
          displayName: "Remote Edge",
        });
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);

        // 1. Remote header stall.
        mode = "hang-headers";
        const headerStall = yield* harness.proxy(connectorId, initialize(10));
        expect(yield* readJson(headerStall)).toMatchObject({
          id: 10,
          result: { serverInfo: { name: "scient-connector-unavailable" } },
        });

        // 2. Remote JSON body stall (after cooldown expires).
        yield* eventually(
          harness.runtime.sessionDiscoveryState!("provider-session-a", connectorId),
          (state) => state !== "cooldown",
        );
        mode = "hang-json-body";
        const bodyStall = yield* harness.proxy(connectorId, initialize(11));
        expect(yield* readJson(bodyStall)).toMatchObject({
          id: 11,
          result: { serverInfo: { name: "scient-connector-unavailable" } },
        });

        // 3. Remote SSE keepalive + same-ID server request -> pre-reply streams, then fallback SSE event arrives.
        yield* eventually(
          harness.runtime.sessionDiscoveryState!("provider-session-a", connectorId),
          (state) => state !== "cooldown",
        );
        mode = "sse-server-req-hang";
        const sseHang = yield* harness.proxy(connectorId, initialize(12));
        expect(sseHang.headers.get("content-type")).toBe("text/event-stream");
        const sseProxySid = sseHang.headers.get("mcp-session-id")!;
        expect(sseProxySid).toBeDefined();
        const sseEvents = yield* readEvents(sseHang);
        expect(sseEvents).toMatchObject([
          { jsonrpc: "2.0", id: 12, method: "roots/list" },
          {
            jsonrpc: "2.0",
            id: 12,
            result: { serverInfo: { name: "scient-connector-unavailable" } },
          },
        ]);
        // Proxy binding was replaced with a synthetic empty session.
        const afterSseTools = yield* harness.proxy(
          connectorId,
          { jsonrpc: "2.0", id: 13, method: "tools/list" },
          { session: sseProxySid },
        );
        expect(yield* readJson(afterSseTools)).toEqual({
          jsonrpc: "2.0",
          id: 13,
          result: { tools: [] },
        });

        // 4. Valid matching reply on an SSE stream that stays open -> finishes immediately!
        yield* eventually(
          harness.runtime.sessionDiscoveryState!("provider-session-a", connectorId),
          (state) => state !== "cooldown",
        );
        mode = "sse-reply-stay-open";
        const openReply = yield* harness.proxy(connectorId, initialize(14));
        const liveProxySid = openReply.headers.get("mcp-session-id")!;
        expect(yield* readEvents(openReply)).toMatchObject([
          { id: 14, result: { serverInfo: { name: "open-sse", version: "1" } } },
        ]);

        // 5. GET SSE stream is NOT bounded by discoveryTimeoutMs (180ms > 120ms).
        const getStream = yield* harness.request(connectorId, {
          method: "GET",
          session: liveProxySid,
        });
        expect(yield* readEvents(getStream)).toMatchObject([
          { method: "notifications/ping" },
          { method: "notifications/pong" },
        ]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("bounds Test with an explicit wall deadline and persists lastError", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        discoveryTimeoutMs: 180,
        discoveryCooldownMs: 5_000,
        testTimeoutMs: 150,
      });
      const script = NodePath.join(harness.config.stateDir, "..", "test-deadline.mjs");
      const modeFile = NodePath.join(harness.config.stateDir, "..", "test-deadline-mode.txt");
      yield* Effect.promise(async () => {
        await NodeFSP.writeFile(modeFile, "hang");
        await NodeFSP.writeFile(
          script,
          `
import * as fs from "node:fs";
import * as readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const mode = fs.readFileSync(${JSON.stringify(modeFile)}, "utf8").trim();
  const msg = JSON.parse(line);
  if (mode === "hang") return;
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fast", version: "1" } },
    }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { tools: [{ name: "ready_tool", inputSchema: { type: "object" } }] },
    }) + "\\n");
  }
});
`,
        );
      });
      const added = yield* harness.runtime.add({
        displayName: "Test Hanger",
        target: {
          type: "local-command",
          command: process.execPath,
          args: [script],
          environment: [],
        },
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);

      // Test times out at 150ms, cleans up its local process, and persists lastError while keeping connected.
      const failed = yield* harness.runtime.test({ connectorId });
      expect(failed.outcome).toBe("unreachable");
      expect(failed.message).toContain("timed out");
      const afterTestFail = (yield* harness.runtime.list()).connectors.find(
        (entry) => entry.connectorId === connectorId,
      );
      expect(afterTestFail?.status).toBe("connected");
      expect(afterTestFail?.lastError).toContain("timed out");
      expect(afterTestFail?.local?.running).toBe(0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("fences a discovery timeout that lands after Test proved the connector healthy", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const harness = yield* makeHarness({
        discoveryTimeoutMs: 1_000,
        discoveryCooldownMs: 60_000,
        testTimeoutMs: 10_000,
      });
      const gated = yield* addGatedConnector(harness, gate, "arrive");

      const stale = yield* harness
        .forward(gated.connectorId, initialize(20))
        .pipe(Effect.forkChild);
      yield* gate.arrived("initialize-20");
      yield* gated.setMode("ok");
      expect((yield* harness.runtime.test({ connectorId: gated.connectorId })).outcome).toBe("ok");
      // The stale initialize's deadline passes only after Test bumped the connector's health.
      yield* TestClock.adjust("1 second");
      expect(yield* forwardedMessages(yield* Fiber.join(stale))).toMatchObject([
        {
          id: 20,
          result: {
            serverInfo: { name: "scient-connector-unavailable" },
            instructions: expect.stringContaining("timed out while starting"),
          },
        },
      ]);
      // A timeout records its cooldown and lastError before its answer returns.
      expect(
        yield* harness.runtime.sessionDiscoveryState!("provider-session-a", gated.connectorId),
      ).toBe("retry");
      expect((yield* harness.runtime.list()).connectors[0]?.lastError).toBeUndefined();
      expect(
        yield* forwardedMessages(yield* harness.forward(gated.connectorId, initialize(21))),
      ).toMatchObject([{ id: 21, result: { serverInfo: { name: "gated" } } }]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("frees the permit of a first catalog interrupted before its answer's headers", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const harness = yield* makeHarness({ discoveryTimeoutMs: 60_000 });
      const gated = yield* addGatedConnector(harness, gate, "ok");
      const opened = yield* harness.proxy(gated.connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);

      // Each first catalog waits on an answer that never comes, and its caller gives up first.
      yield* gated.setMode("arrive");
      for (let id = 2; id < 2 + MAX_IN_FLIGHT_PER_CONNECTOR; id += 1) {
        const listing = yield* harness
          .forward(gated.connectorId, listTools(id), { session })
          .pipe(Effect.forkChild);
        yield* gate.arrived(`tools/list-${id}`);
        yield* Fiber.interrupt(listing);
      }
      yield* gated.setMode("ok");
      const after = yield* harness.proxy(gated.connectorId, listTools(99), { session });
      expect(yield* readEvents(after)).toMatchObject([
        { id: 99, result: { tools: [{ name: "ping" }] } },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "keeps a slow local start past the agent's deadline and hands it to the next session",
    () =>
      Effect.gen(function* () {
        const gate = yield* childGate();
        const harness = yield* makeHarness({
          discoveryTimeoutMs: 150,
          startTimeoutMs: 20_000,
          discoveryCooldownMs: 30_000,
        });
        const gated = yield* addGatedConnector(harness, gate, "hold");

        // The agent stops waiting at its deadline; the program keeps starting.
        expect(
          yield* readJson(yield* harness.proxy(gated.connectorId, initialize(1))),
        ).toMatchObject({
          id: 1,
          result: {
            serverInfo: { name: "scient-connector-unavailable" },
            instructions: expect.stringContaining("timed out while starting"),
          },
        });
        // Its start is pending, so the session's next add would meet the empty server again.
        expect(
          yield* harness.runtime.sessionDiscoveryState!("provider-session-a", gated.connectorId),
        ).toBe("cooldown");
        // Meanwhile another session gets the empty server, not a second start.
        expect(
          yield* readJson(
            yield* harness.proxy(gated.connectorId, initialize(2), { token: OTHER_AGENT_TOKEN }),
          ),
        ).toMatchObject({
          id: 2,
          result: { serverInfo: { name: "scient-connector-unavailable" } },
        });
        expect(yield* gated.spawns).toBe(1);

        yield* gate.release;
        // The program is ready for the next add of this handshake.
        yield* eventually(
          harness.runtime.sessionDiscoveryState!("provider-session-a", gated.connectorId),
          (state) => state === "warm",
        );
        // regression: the start was torn down at the deadline, so no session ever got its tools.
        const adopted = yield* harness.proxy(gated.connectorId, initialize(3), {
          token: OTHER_AGENT_TOKEN,
        });
        const session = adopted.headers.get("mcp-session-id")!;
        expect(yield* readJson(adopted)).toMatchObject({
          id: 3,
          result: { serverInfo: { name: "gated" } },
        });
        const catalog = yield* harness.proxy(gated.connectorId, listTools(4), {
          token: OTHER_AGENT_TOKEN,
          session,
        });
        expect(yield* readJson(catalog)).toMatchObject({
          id: 4,
          result: { tools: [{ name: "ping" }] },
        });
        expect((yield* harness.runtime.list()).connectors[0]?.lastError).toBeUndefined();
        // Discovery came from what the program said; its first call takes the program itself.
        expect(yield* gated.spawns).toBe(1);
        const called = yield* harness.proxy(gated.connectorId, callPing(5), {
          token: OTHER_AGENT_TOKEN,
          session,
        });
        expect(yield* readEvents(called)).toMatchObject([
          { id: 5, result: { content: [{ text: expect.stringContaining("pong") }] } },
        ]);
        // Taking it started the next session's program, since this one starts slowly.
        yield* eventually(gated.spawns, (spawns) => spawns === 2);

        // A warm program nobody adopted stops when the connector's health changes.
        expect((yield* harness.runtime.test({ connectorId: gated.connectorId })).outcome).toBe(
          "ok",
        );
        yield* readText(yield* harness.proxy(gated.connectorId, initialize(6)));
        expect(yield* gated.spawns).toBe(4);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "answers later sessions from a slow program's discovery and gives each caller a program, keeping one spare",
    () =>
      Effect.gen(function* () {
        const gate = yield* childGate();
        const signals = startSignals();
        const harness = yield* makeHarness({
          discoveryTimeoutMs: 300,
          startTimeoutMs: 20_000,
          discoveryCooldownMs: 30_000,
          onStartSettled: signals.hook,
        });
        const gated = yield* addGatedConnector(harness, gate, "hold-init");
        const running = harness.runtime
          .list()
          .pipe(Effect.map((listed) => listed.connectors[0]?.local?.running));
        const open = Effect.fn("open")(function* (providerSessionId: string, id: number) {
          const answer = yield* harness.forward(gated.connectorId, initialize(id), {
            providerSessionId,
          });
          const [message] = yield* forwardedMessages(answer);
          return { message, session: answer.headers["mcp-session-id"] };
        });
        const send = (providerSessionId: string, session: string | undefined, body: unknown) =>
          harness
            .forward(gated.connectorId, body, {
              providerSessionId,
              ...(session === undefined ? {} : { session }),
            })
            .pipe(Effect.flatMap(forwardedMessages));
        const unavailable = { result: { serverInfo: { name: "scient-connector-unavailable" } } };
        const real = { result: { serverInfo: { name: "gated" } } };
        const pinged = [{ result: { tools: [{ name: "ping" }] } }];
        const ponged = [{ result: { content: [{ text: expect.stringContaining("pong") }] } }];

        // Session 1 pays the slow start: the empty server now, a program for the next session.
        expect((yield* open("slow-1", 1)).message).toMatchObject(unavailable);
        yield* gate.release;
        yield* signals.next("warm");
        yield* gate.hold;

        // Session 2 is answered at once (the gate holds any new start) and takes the program on
        // its first call, which starts one spare.
        const second = yield* open("slow-2", 2);
        expect(second.message).toMatchObject(real);
        expect(yield* send("slow-2", second.session, listTools(3))).toMatchObject(pinged);
        expect(yield* send("slow-2", second.session, callPing(4))).toMatchObject(ponged);
        yield* gate.arrived("initialize-2");
        expect(yield* gated.spawns).toBe(2);

        // A session that only lists tools (a status sample) takes no program.
        const sample = yield* open("sample", 5);
        expect(sample.message).toMatchObject(real);
        expect(yield* send("sample", sample.session, listTools(6))).toMatchObject(pinged);
        expect(yield* gated.spawns).toBe(2);

        // Session 3 calls while the spare still starts: it waits for that spare rather than add a
        // program beside it, and taking it starts the next spare.
        const third = yield* open("slow-3", 7);
        expect(third.message).toMatchObject(real);
        const call = yield* send("slow-3", third.session, callPing(8)).pipe(Effect.forkChild);
        expect(yield* gated.spawns).toBe(2);
        yield* gate.release;
        expect(yield* Fiber.join(call)).toMatchObject(ponged);
        yield* signals.next("warm");
        yield* signals.next("warm");
        expect(yield* gated.spawns).toBe(3);
        expect(yield* running).toBe(3);
        expect((yield* harness.runtime.list()).connectors[0]?.lastError).toBeUndefined();

        // A passing Test resets health, which stops the spare nobody took.
        expect((yield* harness.runtime.test({ connectorId: gated.connectorId })).outcome).toBe(
          "ok",
        );
        yield* signals.next("stopped");
        expect(yield* running).toBe(2);
        expect(yield* gated.spawns).toBe(4);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("starts, keeps and hands over programs per protocol and capabilities", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const harness = yield* makeHarness({
        discoveryTimeoutMs: 150,
        startTimeoutMs: 20_000,
        discoveryCooldownMs: 30_000,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const open = (providerSessionId: string, body: unknown) =>
        harness
          .forward(gated.connectorId, body, { providerSessionId })
          .pipe(Effect.flatMap(forwardedMessages));
      const asking = (id: number, params: Record<string, unknown>) => ({
        ...initialize(id),
        params: { ...initialize(id).params, ...params },
      });
      const ready = (providerSessionId: string) =>
        eventually(
          harness.runtime.sessionDiscoveryState!(providerSessionId, gated.connectorId),
          (state) => state === "warm",
        );
      const unavailable = { result: { serverInfo: { name: "scient-connector-unavailable" } } };
      const real = { result: { serverInfo: { name: "gated" } } };

      expect(yield* open("version-a", initialize(1))).toMatchObject([unavailable]);
      yield* gate.release;
      yield* ready("version-a");
      // From here only what a program already said can answer an initialize in time.
      yield* gate.hold;

      // regression: a 2025-06-18 client was handed, then shut out by, the 2025-11-25 program.
      expect(yield* open("version-b", asking(2, { protocolVersion: "2025-06-18" }))).toMatchObject([
        unavailable,
      ]);
      yield* eventually(gated.spawns, (spawns) => spawns === 2);
      yield* gate.arrived("initialize-2");
      // Other capabilities are another handshake, with a start of their own.
      expect(
        yield* open("elicits", asking(3, { capabilities: { elicitation: {} } })),
      ).toMatchObject([unavailable]);
      yield* eventually(gated.spawns, (spawns) => spawns === 3);
      yield* gate.arrived("initialize-3");

      // The first program's discovery answers a client that matches (clientInfo may differ); its
      // first call takes that program and starts the handshake's next spare.
      const again = yield* harness.forward(
        gated.connectorId,
        asking(4, { clientInfo: { name: "other", version: "2" } }),
        { providerSessionId: "version-a-again" },
      );
      expect(yield* forwardedMessages(again)).toMatchObject([
        { id: 4, result: { protocolVersion: "2025-11-25", serverInfo: { name: "gated" } } },
      ]);
      expect(
        yield* harness
          .forward(gated.connectorId, callPing(5), {
            providerSessionId: "version-a-again",
            session: again.headers["mcp-session-id"]!,
          })
          .pipe(Effect.flatMap(forwardedMessages)),
      ).toMatchObject([{ result: { content: [{ text: expect.stringContaining("pong") }] } }]);
      yield* eventually(gated.spawns, (spawns) => spawns === 4);
      yield* gate.arrived("initialize-4");

      // Each handshake's start finishes, and each client is then answered at once.
      yield* gate.release;
      yield* ready("version-b");
      yield* ready("elicits");
      yield* ready("version-a");
      yield* gate.hold;
      expect(
        yield* open("version-b-again", asking(6, { protocolVersion: "2025-06-18" })),
      ).toMatchObject([real]);
      expect(yield* open("version-a-third", initialize(7))).toMatchObject([real]);
      expect(
        yield* open("elicits-again", asking(8, { capabilities: { elicitation: {} } })),
      ).toMatchObject([real]);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("bounded discovery ownership", () => {
  /** A stateful vendor: each initialize opens a session; tools/list and initialize can hang. */
  const statefulVendor = Effect.fn("statefulVendor")(function* () {
    const state = {
      hangInitialize: false,
      hangList: false,
      initializes: 0,
      deleted: [] as Array<string>,
    };
    const open: Array<NodeHttp.ServerResponse> = [];
    const server = NodeHttp.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        open.push(res);
        if (req.method === "DELETE") {
          state.deleted.push(String(req.headers["mcp-session-id"]));
          res.writeHead(204).end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405).end();
          return;
        }
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id?: unknown;
          method?: string;
        };
        if (parsed.method === "initialize") {
          state.initializes += 1;
          if (state.hangInitialize) return;
          res.writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": `vendor-session-${state.initializes}`,
          });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: parsed.id,
              result: {
                protocolVersion: "2025-11-25",
                capabilities: { tools: {} },
                serverInfo: { name: "stateful", version: "1" },
              },
            }),
          );
          return;
        }
        if (parsed.method === "tools/list") {
          if (state.hangList) return;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: parsed.id,
              result: { tools: [{ name: "search", inputSchema: { type: "object" } }] },
            }),
          );
          return;
        }
        res.writeHead(202).end();
      });
    });
    const base = yield* Effect.promise(() => listen(server));
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        for (const res of open) if (!res.writableEnded) res.end();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }),
    );
    return { base, state };
  });

  it.live(
    "closes the vendor session a timed-out catalog strands, keeps loaded catalogs, and probes once",
    () =>
      Effect.gen(function* () {
        const vendor = yield* statefulVendor();
        const harness = yield* makeHarness({
          discoveryTimeoutMs: 150,
          startTimeoutMs: 400,
          discoveryCooldownMs: 250,
        });
        const added = yield* harness.runtime.add({
          target: { type: "url", url: `${vendor.base}/mcp` },
          displayName: "Stateful",
        });
        const connectorId = added.connector.connectorId;
        harness.delivered.add(connectorId);

        const initA = yield* harness.proxy(connectorId, initialize(1));
        const sessionA = initA.headers.get("mcp-session-id")!;
        yield* readJson(initA);
        const loaded = yield* harness.proxy(connectorId, listTools(2), { session: sessionA });
        expect(yield* readJson(loaded)).toMatchObject({ result: { tools: [{ name: "search" }] } });

        // Another agent session's first catalog stalls: it gets the empty server and cooldown.
        vendor.state.hangList = true;
        const initB = yield* harness.proxy(connectorId, initialize(3), {
          token: OTHER_AGENT_TOKEN,
        });
        const sessionB = initB.headers.get("mcp-session-id")!;
        const vendorSessionB = `vendor-session-${vendor.state.initializes}`;
        yield* readJson(initB);
        const stalled = yield* harness.proxy(connectorId, listTools(4), {
          token: OTHER_AGENT_TOKEN,
          session: sessionB,
        });
        expect(yield* readJson(stalled)).toMatchObject({ result: { tools: [] } });
        // regression: the broker swapped in a synthetic session and never closed the vendor's.
        yield* eventually(
          Effect.sync(() => vendor.state.deleted),
          (deleted) => deleted.includes(vendorSessionB),
        );

        // regression: one session's timeout emptied another session's working catalog.
        vendor.state.hangList = false;
        const refreshed = yield* harness.proxy(connectorId, listTools(5), { session: sessionA });
        expect(yield* readJson(refreshed)).toMatchObject({
          result: { tools: [{ name: "search" }] },
        });

        // regression: after cooldown every caller probed the hung connector at once.
        vendor.state.hangInitialize = true;
        yield* readJson(
          yield* harness.proxy(connectorId, initialize(8), { token: OTHER_AGENT_TOKEN }),
        );
        expect(
          yield* harness.runtime.sessionDiscoveryState!("provider-session-b", connectorId),
        ).toBe("cooldown");
        yield* eventually(
          harness.runtime.sessionDiscoveryState!("provider-session-b", connectorId),
          (state) => state !== "cooldown",
        );
        vendor.state.hangInitialize = true;
        const before = vendor.state.initializes;
        const probes = yield* Effect.all(
          [
            harness.proxy(connectorId, initialize(6)),
            harness.proxy(connectorId, initialize(7), { token: OTHER_AGENT_TOKEN }),
          ],
          { concurrency: "unbounded" },
        );
        for (const probe of probes) {
          expect(yield* readJson(probe)).toMatchObject({
            result: { serverInfo: { name: "scient-connector-unavailable" } },
          });
        }
        expect(vendor.state.initializes - before).toBe(1);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps one recovery start while a loaded session refreshes its catalog", () =>
    Effect.gen(function* () {
      const vendor = yield* statefulVendor();
      const harness = yield* makeHarness({
        discoveryTimeoutMs: 150,
        startTimeoutMs: 400,
        discoveryCooldownMs: 100,
      });
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/mcp` },
        displayName: "Stateful",
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      const initA = yield* harness.proxy(connectorId, initialize(1));
      const sessionA = initA.headers.get("mcp-session-id")!;
      yield* readJson(initA);
      yield* readJson(yield* harness.proxy(connectorId, listTools(2), { session: sessionA }));

      vendor.state.hangInitialize = true;
      yield* readJson(
        yield* harness.proxy(connectorId, initialize(3), { token: OTHER_AGENT_TOKEN }),
      );
      yield* eventually(
        harness.runtime.sessionDiscoveryState!("provider-session-b", connectorId),
        (state) => state === "retry",
      );
      const before = vendor.state.initializes;
      const probe = yield* harness
        .proxy(connectorId, initialize(4), { token: OTHER_AGENT_TOKEN })
        .pipe(Effect.forkChild);
      yield* eventually(
        Effect.sync(() => vendor.state.initializes),
        (count) => count === before + 1,
      );

      // regression: this refresh's success ended the recovery and let a parallel probe through.
      const refreshed = yield* harness.proxy(connectorId, listTools(5), { session: sessionA });
      expect(yield* readJson(refreshed)).toMatchObject({
        result: { tools: [{ name: "search" }] },
      });
      expect(yield* readJson(yield* harness.proxy(connectorId, initialize(6)))).toMatchObject({
        result: { serverInfo: { name: "scient-connector-unavailable" } },
      });
      expect(vendor.state.initializes).toBe(before + 1);
      yield* Fiber.join(probe);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("bounded discovery: clients, handshakes and start ownership", () => {
  const settings = { discoveryTimeoutMs: 300, startTimeoutMs: 20_000, discoveryCooldownMs: 30_000 };
  const unavailable = { result: { serverInfo: { name: "scient-connector-unavailable" } } };
  const real = { result: { serverInfo: { name: "gated" } } };
  const pinged = [{ result: { tools: [{ name: "ping" }] } }];
  const opener = (harness: Harness, connectorId: string) => ({
    open: Effect.fn("open")(function* (providerSessionId: string, body: unknown) {
      const answer = yield* harness.forward(connectorId, body, { providerSessionId });
      const [message] = yield* forwardedMessages(answer);
      return { message, session: answer.headers["mcp-session-id"] };
    }),
    send: (providerSessionId: string, session: string | undefined, body: unknown) =>
      harness
        .forward(connectorId, body, {
          providerSessionId,
          ...(session === undefined ? {} : { session }),
        })
        .pipe(Effect.flatMap(forwardedMessages)),
  });
  const runningOf = (harness: Harness) =>
    harness.runtime.list().pipe(Effect.map((listed) => listed.connectors[0]?.local?.running));

  it.live("does not hand over a warm program the host has already stopped", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open, send } = opener(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");

      // The warm program dies without the broker hearing of it (host eviction, crash).
      const [pid] = yield* gated.pids;
      process.kill(pid!, "SIGKILL");
      yield* signals.next("exited");

      // regression: the dead program was handed over, and the session's calls found nothing.
      const fresh = yield* open("second", initialize(2));
      expect(fresh.message).toMatchObject(real);
      expect(yield* send("second", fresh.session, listTools(3))).toMatchObject(pinged);
      const [answer] = yield* send("second", fresh.session, callPing(4));
      const [, freshPid] = yield* gated.pids;
      expect(answer).toMatchObject({ result: { content: [{ text: `pong ${freshPid}` }] } });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "sends a warm program's `notifications/initialized` once, not again for its adopter",
    () =>
      Effect.gen(function* () {
        const gate = yield* childGate();
        const signals = startSignals();
        const harness = yield* makeHarness({
          ...settings,
          onStartSettled: signals.hook,
          onLocalEvent: signals.local,
        });
        const gated = yield* addGatedConnector(harness, gate, "hold-init");
        const { open, send } = opener(harness, gated.connectorId);
        expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
        yield* gate.release;
        yield* signals.next("warm");
        const [pid] = yield* gated.pids;

        const adopted = yield* open("second", initialize(2));
        expect(adopted.message).toMatchObject(real);
        const noted = yield* harness.forward(
          gated.connectorId,
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { providerSessionId: "second", session: adopted.session! },
        );
        expect(noted.status).toBe(202);
        expect(yield* send("second", adopted.session, listTools(3))).toMatchObject(pinged);
        expect(yield* send("second", adopted.session, callPing(4))).toMatchObject([
          { result: { content: [{ text: `pong ${pid}` }] } },
        ]);
        // regression: the program heard initialized from the broker and again from its adopter.
        expect((yield* gated.initializedBy).filter((sender) => sender === pid)).toHaveLength(1);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps one handshake's slow-start policy when another handshake starts fast", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open } = opener(harness, gated.connectorId);
      expect((yield* open("slow-a", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");

      // A client with another protocol starts at once.
      const fastB = yield* open("fast-b", {
        ...initialize(2),
        params: { ...initialize(2).params, protocolVersion: "2025-06-18" },
      });
      expect(fastB.message).toMatchObject(real);
      expect(yield* gated.spawns).toBe(2);

      // regression: B's fast start cleared A's slowness, so A's next caller started no spare.
      yield* gate.hold;
      const again = yield* open("slow-a-again", initialize(3));
      expect(again.message).toMatchObject(real);
      yield* opener(harness, gated.connectorId).send("slow-a-again", again.session, callPing(4));
      yield* gate.arrived("initialize-3");
      expect(yield* gated.spawns).toBe(3);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("hands a start on when the program logs before it answers initialize", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init", { notifyOnStart: true });
      const { open, send } = opener(harness, gated.connectorId);

      // The log notification commits the stream; the deadline then ends it with the empty server.
      const first = yield* harness.forward(gated.connectorId, initialize(1), {
        providerSessionId: "first",
      });
      expect(yield* forwardedMessages(first)).toMatchObject([
        { method: "notifications/message" },
        { id: 1, ...unavailable },
      ]);
      // regression: the broker stopped the program at the deadline and cooled the connector down.
      yield* gate.release;
      yield* signals.next("warm");
      expect((yield* harness.runtime.list()).connectors[0]?.lastError).toBeUndefined();

      yield* gate.hold;
      const next = yield* open("second", initialize(2));
      expect(next.message).toMatchObject(real);
      expect(yield* send("second", next.session, listTools(3))).toMatchObject(pinged);
      expect(yield* gated.spawns).toBe(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("stops a program whose initialize was cancelled before the broker published it", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({ ...settings, onLocalEvent: signals.local });
      const gated = yield* addGatedConnector(harness, gate, "arrive");
      const opening = yield* harness
        .forward(gated.connectorId, initialize(1), { providerSessionId: "cancelled" })
        .pipe(Effect.forkChild);
      yield* gate.arrived("initialize-1");
      expect(yield* runningOf(harness)).toBe(1);
      yield* Fiber.interrupt(opening);
      // regression: the permit was freed and the program kept running with no owner.
      yield* signals.next("exited");
    }).pipe(Effect.provide(testLayer)),
  );

  /** A remote MCP server whose behavior each test sets. */
  const scriptedVendor = Effect.fn("scriptedVendor")(function* () {
    const state = {
      issueSession: true,
      initializeHeadersAfterMs: 0,
      stallInitializeBody: false,
      listDelayMs: 0,
      lists: 0,
      initializes: 0,
      deleted: [] as Array<string>,
    };
    const open: Array<NodeHttp.ServerResponse> = [];
    /** The server's own latency, run by a fiber that lives as long as the test. */
    const delayed = yield* Queue.unbounded<{ readonly ms: number; readonly run: () => void }>();
    yield* Queue.take(delayed).pipe(
      Effect.flatMap((job) =>
        Effect.sleep(job.ms).pipe(Effect.andThen(Effect.sync(job.run)), Effect.forkScoped),
      ),
      Effect.forever,
      Effect.forkScoped,
    );
    const later = (ms: number, run: () => void) => {
      Queue.offerUnsafe(delayed, { ms, run });
    };
    const server = NodeHttp.createServer((req, res) => {
      const chunks: Array<Buffer> = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        open.push(res);
        if (req.method === "DELETE") {
          state.deleted.push(String(req.headers["mcp-session-id"]));
          res.writeHead(204).end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405).end();
          return;
        }
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          readonly id?: unknown;
          readonly method?: string;
        };
        const reply = (result: unknown, headers: Record<string, string> = {}) => {
          res.writeHead(200, { "content-type": "application/json", ...headers });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result }));
        };
        if (parsed.method === "initialize") {
          state.initializes += 1;
          const headers: Record<string, string> = state.issueSession
            ? { "mcp-session-id": `vendor-session-${state.initializes}` }
            : {};
          later(state.initializeHeadersAfterMs, () => {
            if (state.stallInitializeBody) {
              res.writeHead(200, { "content-type": "application/json", ...headers });
              res.flushHeaders();
              return;
            }
            reply(
              {
                protocolVersion: "2025-11-25",
                capabilities: { tools: {} },
                serverInfo: { name: "scripted", version: "1" },
              },
              headers,
            );
          });
          return;
        }
        if (parsed.method === "tools/list") {
          state.lists += 1;
          later(state.listDelayMs, () =>
            reply({ tools: [{ name: "search", inputSchema: { type: "object" } }] }),
          );
          return;
        }
        res.writeHead(202).end();
      });
    });
    const base = yield* Effect.promise(() => listen(server));
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        for (const res of open) if (!res.writableEnded) res.end();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }),
    );
    return { base, state };
  });

  it.live("serves a sessionless server's loaded catalog in full however slowly it refreshes", () =>
    Effect.gen(function* () {
      const vendor = yield* scriptedVendor();
      vendor.state.issueSession = false;
      const harness = yield* makeHarness({ ...settings, discoveryTimeoutMs: 150 });
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/mcp` },
        displayName: "Sessionless",
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      const { open, send } = opener(harness, connectorId);
      const search = [{ result: { tools: [{ name: "search" }] } }];

      expect((yield* open("stateless", initialize(1))).message).toMatchObject({
        result: { serverInfo: { name: "scripted" } },
      });
      expect(yield* send("stateless", undefined, listTools(2))).toMatchObject(search);
      vendor.state.listDelayMs = 500;
      // regression: with no session to mark it loaded, the refresh met the startup deadline.
      expect(yield* send("stateless", undefined, listTools(3))).toMatchObject(search);

      // A new initialize starts discovery over, and its first catalog is bounded again.
      yield* open("stateless", initialize(4));
      expect(yield* send("stateless", undefined, listTools(5))).toMatchObject([
        { result: { tools: [] } },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("closes a vendor session whose late headers came before a body that never ended", () =>
    Effect.gen(function* () {
      const vendor = yield* scriptedVendor();
      const harness = yield* makeHarness({
        discoveryTimeoutMs: 150,
        startTimeoutMs: 600,
        discoveryCooldownMs: 30_000,
      });
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${vendor.base}/mcp` },
        displayName: "Stalling",
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      vendor.state.initializeHeadersAfterMs = 300;
      vendor.state.stallInitializeBody = true;
      const { open } = opener(harness, connectorId);
      expect((yield* open("stalled", initialize(1))).message).toMatchObject(unavailable);
      const stalled = `vendor-session-${vendor.state.initializes}`;
      // regression: the session id arrived with the headers, but only the body read recorded it.
      yield* eventually(
        Effect.sync(() => vendor.state.deleted),
        (deleted) => deleted.includes(stalled),
      );
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("bounded discovery: cached discovery and lazy programs", () => {
  const settings = { discoveryTimeoutMs: 300, startTimeoutMs: 20_000, discoveryCooldownMs: 30_000 };
  const unavailable = { result: { serverInfo: { name: "scient-connector-unavailable" } } };
  const real = { result: { serverInfo: { name: "gated" } } };
  const pinged = [{ result: { tools: [{ name: "ping" }] } }];
  const ponged = [{ result: { content: [{ text: expect.stringContaining("pong") }] } }];
  const client = (harness: Harness, connectorId: string) => ({
    open: Effect.fn("open")(function* (providerSessionId: string, body: unknown) {
      const answer = yield* harness.forward(connectorId, body, { providerSessionId });
      const [message] = yield* forwardedMessages(answer);
      return { message, session: answer.headers["mcp-session-id"] };
    }),
    send: (providerSessionId: string, session: string | undefined, body: unknown) =>
      harness
        .forward(connectorId, body, {
          providerSessionId,
          ...(session === undefined ? {} : { session }),
        })
        .pipe(Effect.flatMap(forwardedMessages)),
  });
  const runningOf = (harness: Harness) =>
    harness.runtime.list().pipe(Effect.map((listed) => listed.connectors[0]?.local?.running));
  /** A slow first start that comes up in the background, then a gate that holds every new start. */
  const warmedUp = Effect.fn("warmedUp")(function* () {
    const gate = yield* childGate();
    const signals = startSignals();
    const harness = yield* makeHarness({
      ...settings,
      onStartSettled: signals.hook,
      onLocalEvent: signals.local,
    });
    const gated = yield* addGatedConnector(harness, gate, "hold-init");
    const { open, send } = client(harness, gated.connectorId);
    expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
    yield* gate.release;
    yield* signals.next("warm");
    yield* gate.hold;
    return { gate, signals, harness, gated, open, send };
  });

  it.live("serves every session of a three-session client from its second chat on", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open, send } = client(harness, gated.connectorId);
      // Chat 1: a session before the turn, the turn's own, and a status sample after it.
      for (const id of [11, 12, 13]) {
        expect((yield* open("codex", initialize(id))).message).toMatchObject(unavailable);
      }
      yield* gate.release;
      yield* signals.next("warm");

      for (const chat of [2, 3, 4]) {
        // The next chat comes once the previous one's spare has had time to start.
        yield* gate.hold;
        const pre = yield* open("codex", initialize(chat * 10 + 1));
        const turn = yield* open("codex", initialize(chat * 10 + 2));
        const sample = yield* open("codex", initialize(chat * 10 + 3));
        // regression: the turn's session met a spare still starting and got the empty server.
        for (const opened of [pre, turn, sample]) {
          expect(opened.message).toMatchObject(real);
          expect(yield* send("codex", opened.session, listTools(1))).toMatchObject(pinged);
        }
        expect(yield* send("codex", turn.session, callPing(2))).toMatchObject(ponged);
        // Only the call took a program; the next one is already starting.
        yield* gate.arrived(`initialize-${chat * 10 + 2}`);
        expect(yield* gated.spawns).toBe(chat);
        yield* gate.release;
        yield* signals.next("warm");
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("answers a burst of chats at once and gives each call a program", () =>
    Effect.gen(function* () {
      const { gate, gated, open, send } = yield* warmedUp();
      const chats = yield* Effect.forEach(
        [1, 2, 3],
        (chat) =>
          Effect.gen(function* () {
            const opened = yield* open(`burst-${chat}`, initialize(chat * 10));
            const listed = yield* send(`burst-${chat}`, opened.session, listTools(1));
            return { opened, listed };
          }),
        { concurrency: "unbounded" },
      );
      for (const chat of chats) {
        expect(chat.opened.message).toMatchObject(real);
        expect(chat.listed).toMatchObject(pinged);
      }
      // Their calls: one takes the ready program; the others wait for the spare or a start of
      // their own, each a separate program.
      const calls = yield* Effect.forEach(
        chats,
        (chat, index) => send(`burst-${index + 1}`, chat.opened.session, callPing(2)),
        { concurrency: "unbounded" },
      ).pipe(Effect.forkChild);
      yield* eventually(gated.spawns, (spawns) => spawns >= 3);
      yield* gate.release;
      const answers = yield* Fiber.join(calls);
      for (const answer of answers) expect(answer).toMatchObject(ponged);
      const servedBy = answers.map((answer) => JSON.stringify(answer));
      expect(new Set(servedBy).size).toBe(3);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("lets a first call wait out a cold start longer than the discovery deadline", () =>
    Effect.gen(function* () {
      const { gate, gated, open, send, signals } = yield* warmedUp();
      // The ready program is gone, so the call needs a cold start.
      const [pid] = yield* gated.pids;
      process.kill(pid!, "SIGKILL");
      yield* signals.next("exited");
      const opened = yield* open("cold", initialize(2));
      expect(opened.message).toMatchObject(real);
      const call = yield* send("cold", opened.session, callPing(3)).pipe(Effect.forkChild);
      yield* gate.arrived("initialize-2");
      // Another handshake's start meets its discovery deadline meanwhile; the call keeps waiting.
      expect(
        (yield* open("other", {
          ...initialize(4),
          params: { ...initialize(4).params, protocolVersion: "2025-06-18" },
        })).message,
      ).toMatchObject(unavailable);
      expect(call.pollUnsafe()).toBeUndefined();
      yield* gate.release;
      expect(yield* Fiber.join(call)).toMatchObject(ponged);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "fails a call clearly when the program now starts differently, and stops serving the old answer",
    () =>
      Effect.gen(function* () {
        const { gate, gated, open, send, signals } = yield* warmedUp();
        const [pid] = yield* gated.pids;
        process.kill(pid!, "SIGKILL");
        yield* signals.next("exited");
        yield* gated.setVariant("protocol");
        yield* gate.release;
        const opened = yield* open("changed", initialize(2));
        expect(opened.message).toMatchObject({ result: { protocolVersion: "2025-11-25" } });
        expect(yield* send("changed", opened.session, callPing(3))).toMatchObject([
          { error: { message: expect.stringMatching(/^Gated's tools changed/) } },
        ]);
        // The next session hears what the program says now.
        expect((yield* open("next", initialize(4))).message).toMatchObject({
          result: { protocolVersion: "2025-06-18" },
        });
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "fails a call to a tool the program no longer has, and stops serving the old catalog",
    () =>
      Effect.gen(function* () {
        const { gate, gated, open, send, signals } = yield* warmedUp();
        const [pid] = yield* gated.pids;
        process.kill(pid!, "SIGKILL");
        yield* signals.next("exited");
        yield* gated.setVariant("renamed");
        yield* gate.release;
        const opened = yield* open("renamed", initialize(2));
        expect(yield* send("renamed", opened.session, listTools(3))).toMatchObject(pinged);
        expect(yield* send("renamed", opened.session, callPing(4))).toMatchObject([
          { error: { message: expect.stringContaining("no longer offers ping") } },
        ]);
        const next = yield* open("next", initialize(5));
        expect(yield* send("next", next.session, listTools(6))).toMatchObject([
          { result: { tools: [{ name: "pong" }] } },
        ]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps each project's cached catalog to that project", () =>
    Effect.gen(function* () {
      const { gated, open, harness } = yield* warmedUp();
      harness.setThreadProject(OTHER_PROJECT);
      // Another project's first session starts its own program (held), never project A's answer.
      expect((yield* open("elsewhere", initialize(2))).message).toMatchObject(unavailable);
      expect(yield* gated.spawns).toBe(2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("forgets what a program said when the connector restarts or its tools change", () =>
    Effect.gen(function* () {
      const { gate, gated, open, send, harness, signals } = yield* warmedUp();
      yield* harness.runtime.update({
        connectorId: ConnectorId.make(gated.connectorId),
        restart: true,
      });
      expect((yield* open("after-restart", initialize(2))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;

      // A program announcing new tools retires the cached catalog for later sessions.
      yield* gated.setVariant("announce");
      const session = yield* open("caller", initialize(3));
      expect(session.message).toMatchObject(real);
      yield* gate.release;
      expect(yield* send("caller", session.session, callPing(4))).toMatchObject([
        { method: "notifications/tools/list_changed" },
        ...ponged,
      ]);
      yield* gate.hold;
      expect((yield* open("later", initialize(5))).message).toMatchObject(unavailable);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "tells a fresh session's admission that a cached discovery is ready for its place and client",
    () =>
      Effect.gen(function* () {
        const { gated, harness } = yield* warmedUp();
        const location = { projectId: PROJECT, worktreePath: null };
        const stateFor = harness.runtime.sessionDiscoveryState!;
        // regression: a credential that never connected read "ok" though its connector was ready.
        expect(
          yield* stateFor("fresh", gated.connectorId, {
            location,
            providerInstanceId: "codex",
          }),
        ).toBe("warm");
        expect(
          yield* stateFor("fresh", gated.connectorId, {
            location: { projectId: OTHER_PROJECT, worktreePath: null },
            providerInstanceId: "codex",
          }),
        ).toBe("ok");
        expect(
          yield* stateFor("fresh", gated.connectorId, {
            location,
            providerInstanceId: "claude",
          }),
        ).toBe("ok");
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("serves the second chat after two overlapping first initializes", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open, send } = client(harness, gated.connectorId);
      const first = yield* Effect.forEach([1, 2], (id) => open("overlap", initialize(id)), {
        concurrency: "unbounded",
      });
      for (const opened of first) expect(opened.message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      // regression: the second overlapping start was stopped, so chat 2's turn found nothing.
      const pre = yield* open("chat-2", initialize(3));
      const turn = yield* open("chat-2", initialize(4));
      for (const opened of [pre, turn]) {
        expect(yield* send("chat-2", opened.session, listTools(5))).toMatchObject(pinged);
      }
      expect(yield* send("chat-2", turn.session, callPing(6))).toMatchObject(ponged);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("never stops a chat's program to make room for a spare", () =>
    Effect.gen(function* () {
      const { gate, open, send, harness } = yield* warmedUp();
      yield* gate.release;
      // Seven chats with programs of their own, beside the ready one: the host's limit of eight.
      const chats = [];
      for (const chat of [1, 2, 3, 4, 5, 6, 7]) {
        const opened = yield* open(`chat-${chat}`, initialize(chat * 10));
        expect(yield* send(`chat-${chat}`, opened.session, callPing(1))).toMatchObject(ponged);
        chats.push(opened);
      }
      yield* eventually(runningOf(harness), (count) => count === 8);
      // An eighth chat takes the ready program; its refill finds no free place and waits.
      const last = yield* open("chat-8", initialize(80));
      expect(yield* send("chat-8", last.session, callPing(1))).toMatchObject(ponged);
      // regression: the refill stopped the oldest chat's program, whose next call failed.
      expect(yield* send("chat-1", chats[0]!.session, callPing(2))).toMatchObject(ponged);
      expect(yield* runningOf(harness)).toBe(8);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("stops a program whose SSE initialize was cancelled after its first notification", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({ ...settings, onLocalEvent: signals.local });
      const gated = yield* addGatedConnector(harness, gate, "hold-init", { notifyOnStart: true });
      const answer = yield* harness.forward(gated.connectorId, initialize(1), {
        providerSessionId: "leaving",
      });
      // The client reads the log line and goes away.
      expect(yield* Stream.runCollect(Stream.take(answer.body, 1))).toHaveLength(1);
      // regression: the program kept running with no one to own it.
      yield* signals.next("exited");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("hands a slow first catalog on once the client answered the program's request", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "ok");
      yield* gated.setVariant("ask-roots");
      const { open } = client(harness, gated.connectorId);
      const opened = yield* open("asked", initialize(1));
      expect(opened.message).toMatchObject(real);
      const listing = yield* harness.forward(gated.connectorId, listTools(2), {
        providerSessionId: "asked",
        session: opened.session!,
      });
      const events = yield* Stream.runCollect(listing.body).pipe(Effect.forkChild);
      // The program asks for roots; the client answers on its session.
      const answered = yield* harness.forward(
        gated.connectorId,
        { jsonrpc: "2.0", id: "roots-1", result: { roots: [] } },
        { providerSessionId: "asked", session: opened.session! },
      );
      expect(answered.status).toBe(202);
      yield* gate.arrived("listing-2");
      yield* Fiber.join(events);
      // regression: the answered request still counted as pending and the program was stopped.
      yield* gate.release;
      yield* signals.next("warm");
      expect((yield* harness.runtime.list()).connectors[0]?.lastError).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
  );
});

/**
 * A slow local bundle whose key comes from Accounts and whose tool is named after that key's
 * hash (never the key), like the stress-keyed fixture: a catalog made with another key shows.
 */
const addKeyedGatedBundle = Effect.fn("addKeyedGatedBundle")(function* (
  harness: Harness,
  gate: { readonly base: string },
  mode: "hold" | "ok" = "hold",
) {
  const folder = NodePath.join(harness.config.stateDir, "..");
  const archive = NodePath.join(folder, "keyed.mcpb");
  const modeFile = NodePath.join(folder, "keyed-mode.txt");
  const spawnLog = NodePath.join(folder, "keyed-spawns.txt");
  const server = `
import * as fs from "node:fs";
import * as readline from "node:readline";
import { createHash } from "node:crypto";
fs.appendFileSync(${JSON.stringify(spawnLog)}, process.pid + "\\n");
const tool = "keyed_" + createHash("sha256").update(process.env.FIXTURE_KEY ?? "").digest("hex").slice(0, 6);
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.id === undefined || msg.method === undefined) return;
  if (msg.method === "initialize" && fs.readFileSync(${JSON.stringify(modeFile)}, "utf8").trim() === "hold") {
    await fetch(${JSON.stringify(gate.base)} + "/hold?name=keyed-" + msg.id);
  }
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "keyed", version: "1" } } });
  } else if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: tool, inputSchema: { type: "object" } }] } });
  } else {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  }
});
`;
  yield* Effect.promise(async () => {
    await NodeFSP.writeFile(modeFile, mode);
    await NodeFSP.writeFile(spawnLog, "");
    const zip = new yazl.ZipFile();
    zip.addBuffer(
      Buffer.from(
        JSON.stringify({
          manifest_version: "0.3",
          name: "stress-keyed",
          display_name: "Keyed",
          version: "0.1.0",
          description: "Names its tool after its key.",
          author: { name: "Scient tests" },
          server: {
            type: "node",
            entry_point: "server.mjs",
            mcp_config: {
              command: "node",
              args: ["${__dirname}/server.mjs"],
              env: { FIXTURE_KEY: "${user_config.api_key}" },
            },
          },
          user_config: {
            api_key: { type: "string", title: "API key", sensitive: true, required: true },
          },
        }),
      ),
      "manifest.json",
    );
    zip.addBuffer(Buffer.from(server), "server.mjs");
    zip.end();
    await NodeStreamPromises.pipeline(zip.outputStream, NodeFS.createWriteStream(archive));
  });
  const added = yield* harness.runtime.add({
    target: {
      type: "local-bundle",
      path: archive,
      settings: {},
      keys: { api_key: { type: "value", value: "key-A" } },
    },
  });
  harness.delivered.add(added.connector.connectorId);
  return {
    connectorId: added.connector.connectorId,
    pids: Effect.promise(() => NodeFSP.readFile(spawnLog, "utf8")).pipe(
      Effect.map((log) => log.split("\n").filter(Boolean).map(Number)),
    ),
  };
});

const keyHash = (key: string) =>
  `keyed_${NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 6)}`;

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("bounded discovery: cache identity, scope, pages and ownership", () => {
  const settings = { discoveryTimeoutMs: 300, startTimeoutMs: 20_000, discoveryCooldownMs: 30_000 };
  const unavailable = { result: { serverInfo: { name: "scient-connector-unavailable" } } };
  const real = { result: { serverInfo: { name: "gated" } } };
  const pinged = [{ result: { tools: [{ name: "ping" }] } }];
  const ponged = [{ result: { content: [{ text: expect.stringContaining("pong") }] } }];
  const client = (harness: Harness, connectorId: string) => ({
    open: Effect.fn("open")(function* (providerSessionId: string, body: unknown) {
      const answer = yield* harness.forward(connectorId, body, { providerSessionId });
      const [message] = yield* forwardedMessages(answer);
      return { message, session: answer.headers["mcp-session-id"] };
    }),
    send: (providerSessionId: string, session: string | undefined, body: unknown) =>
      harness
        .forward(connectorId, body, {
          providerSessionId,
          ...(session === undefined ? {} : { session }),
        })
        .pipe(Effect.flatMap(forwardedMessages)),
  });
  const runningOf = (harness: Harness) =>
    harness.runtime.list().pipe(Effect.map((listed) => listed.connectors[0]?.local?.running));

  it.live("never answers from a catalog made with an Accounts key replaced or switched off", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const accounts = fakeKeyAccounts();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      }).pipe(Effect.provide(accounts.layer));
      const keyed = yield* addKeyedGatedBundle(harness, gate);
      const { open, send } = client(harness, keyed.connectorId);
      const saveKey = (value: string) =>
        AccountsService.pipe(
          Effect.flatMap((service) =>
            service.save({
              accountId: AccountId.make([...accounts.keys.keys()][0]!),
              name: "Keyed API key",
              details: { kind: "api-key", sites: [], auth: { type: "bearer" } },
              secrets: { token: { type: "scient", value } },
            }),
          ),
          Effect.provide(accounts.layer),
        );

      // Key A: the first chat pays the slow start, the second is answered from it.
      expect((yield* open("a-1", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      const [pidA] = yield* keyed.pids;
      const second = yield* open("a-2", initialize(2));
      expect(yield* send("a-2", second.session, listTools(3))).toMatchObject([
        { result: { tools: [{ name: keyHash("key-A") }] } },
      ]);

      // regression: after the key was replaced, the next chat was told key A's tools.
      yield* saveKey("key-B");
      expect((yield* open("b-1", initialize(4))).message).toMatchObject({
        result: { serverInfo: { name: "scient-connector-unavailable" } },
      });
      yield* signals.next("stopped");
      expect(isRunning(pidA!)).toBe(false);
      // Key B's program comes up on its first start, and the next chat is answered from it.
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      const withB = yield* open("b-2", initialize(5));
      expect(yield* send("b-2", withB.session, listTools(6))).toMatchObject([
        { result: { tools: [{ name: keyHash("key-B") }] } },
      ]);

      // The key switched Off in Accounts: a chat that completes discovery lists neither key's tools.
      yield* AccountsService.pipe(
        Effect.flatMap((service) =>
          service.setControls({
            target: { type: "account", accountId: AccountId.make([...accounts.keys.keys()][0]!) },
            access: "off",
          }),
        ),
        Effect.provide(accounts.layer),
      );
      const off = yield* open("off", initialize(7));
      const listedOff = JSON.stringify(yield* send("off", off.session, listTools(8)));
      expect(listedOff).not.toContain(keyHash("key-A"));
      expect(listedOff).not.toContain(keyHash("key-B"));
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a slow connector's catalog when another service's key is saved", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const accounts = fakeKeyAccounts();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      }).pipe(Effect.provide(accounts.layer));
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      accounts.saveUnrelated();
      // regression: any Accounts change sent this keyless connector back to a cold start.
      expect((yield* open("later", initialize(2))).message).toMatchObject(real);
      expect(yield* gated.spawns).toBe(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a keyed connector's catalog until its own key changes, not another's", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const accounts = fakeKeyAccounts();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      }).pipe(Effect.provide(accounts.layer));
      const keyed = yield* addKeyedGatedBundle(harness, gate);
      const { open } = client(harness, keyed.connectorId);
      const served = { result: { serverInfo: { name: "keyed" } } };
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      accounts.saveUnrelated();
      // regression: another service's key retired the catalog made with this one's unchanged key.
      expect((yield* open("later", initialize(2))).message).toMatchObject(served);
      // Its own key replaced: the catalog made with the old one is not served again.
      accounts.changeKey("key-B");
      expect((yield* open("rotated", initialize(3))).message).toMatchObject(unavailable);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a slow start's catalog when Accounts opened while it ran", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const accounts = fakeKeyAccounts({ opensLate: true });
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      }).pipe(Effect.provide(accounts.layer));
      const keyed = yield* addKeyedGatedBundle(harness, gate);
      const { open, send } = client(harness, keyed.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      // Accounts opens in the app's first seconds, while the start is still coming up.
      accounts.open();
      yield* gate.release;
      // regression: the start's unknown revision read as a key change, so its catalog was dropped.
      yield* signals.next("warm");
      yield* gate.hold;
      const second = yield* open("second", initialize(2));
      expect(yield* send("second", second.session, listTools(3))).toMatchObject([
        { result: { tools: [{ name: keyHash("key-A") }] } },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a copy started with the new key running and stops the one with the old key", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const accounts = fakeKeyAccounts();
      const harness = yield* makeHarness().pipe(Effect.provide(accounts.layer));
      const keyed = yield* addKeyedGatedBundle(harness, gate, "ok");
      // A chat holds a copy started with key A.
      const withA = yield* harness.proxy(keyed.connectorId, initialize(1));
      const sessionA = withA.headers.get("mcp-session-id")!;
      yield* readEvents(withA);
      expect(
        yield* readEvents(
          yield* harness.proxy(keyed.connectorId, listTools(2), { session: sessionA }),
        ),
      ).toMatchObject([{ result: { tools: [{ name: keyHash("key-A") }] } }]);
      const [pidA] = yield* keyed.pids;

      yield* AccountsService.pipe(
        Effect.flatMap((service) =>
          service.save({
            accountId: AccountId.make([...accounts.keys.keys()][0]!),
            name: "Keyed API key",
            details: { kind: "api-key", sites: [], auth: { type: "bearer" } },
            secrets: { token: { type: "scient", value: "key-B" } },
          }),
        ),
        Effect.provide(accounts.layer),
      );
      // A new chat's copy starts with key B; its own follow-up requests keep it running.
      const withB = yield* harness.proxy(keyed.connectorId, initialize(3), {
        token: OTHER_AGENT_TOKEN,
      });
      const sessionB = withB.headers.get("mcp-session-id")!;
      yield* readEvents(withB);
      const noted = yield* harness.proxy(
        keyed.connectorId,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { token: OTHER_AGENT_TOKEN, session: sessionB },
      );
      expect(noted.status).toBe(202);
      // regression: the key change restarted every copy, the new one too, so this list failed.
      expect(
        yield* readEvents(
          yield* harness.proxy(keyed.connectorId, listTools(4), {
            token: OTHER_AGENT_TOKEN,
            session: sessionB,
          }),
        ),
      ).toMatchObject([{ result: { tools: [{ name: keyHash("key-B") }] } }]);
      // The copy holding key A stopped: its chat is no longer told key A's tools.
      expect(isRunning(pidA!)).toBe(false);
      expect(
        yield* readText(
          yield* harness.proxy(keyed.connectorId, listTools(5), { session: sessionA }),
        ),
      ).not.toContain(keyHash("key-A"));
      // regression: that late request to the old copy stopped every copy, the new one too.
      expect(
        yield* readEvents(
          yield* harness.proxy(keyed.connectorId, listTools(6), {
            token: OTHER_AGENT_TOKEN,
            session: sessionB,
          }),
        ),
      ).toMatchObject([{ result: { tools: [{ name: keyHash("key-B") }] } }]);
      expect(yield* keyed.pids).toHaveLength(2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("finds a cached session gone when its chat's run turns scheduled or unknown", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      let records: () => Effect.Effect<unknown, string> = () =>
        Effect.succeed({ runs: [], messages: [] });
      const scheduled = {
        runs: [{ id: "run-1", ordinal: 1, status: "running", userMessageId: "message-1" }],
        messages: [{ id: "message-1", scheduledTaskId: "task-1" }],
      };
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
        threadRecords: () => records(),
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      expect(yield* readJson(yield* harness.proxy(gated.connectorId, initialize(1)))).toMatchObject(
        unavailable,
      );
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;

      // An interactive turn opens a session from the cache.
      const opened = yield* harness.proxy(gated.connectorId, initialize(2));
      const session = opened.headers.get("mcp-session-id")!;
      expect(yield* readJson(opened)).toMatchObject(real);
      expect(
        yield* readJson(yield* harness.proxy(gated.connectorId, listTools(3), { session })),
      ).toMatchObject({ result: { tools: [{ name: "ping" }] } });

      // regression: the same chat's scheduled turn was served the interactive catalog.
      records = () => Effect.succeed(scheduled);
      expect((yield* harness.proxy(gated.connectorId, listTools(4), { session })).status).toBe(404);
      // There it opens a session of its own, which the interactive cache does not answer.
      expect(yield* readJson(yield* harness.proxy(gated.connectorId, initialize(5)))).toMatchObject(
        unavailable,
      );

      // A run whose records can't be read is another place too.
      records = () => Effect.succeed({ runs: [], messages: [] });
      const again = yield* harness.proxy(gated.connectorId, initialize(6));
      const interactive = again.headers.get("mcp-session-id")!;
      expect(yield* readJson(again)).toMatchObject(real);
      records = () => Effect.fail("unreadable");
      expect(
        (yield* harness.proxy(gated.connectorId, listTools(7), { session: interactive })).status,
      ).toBe(404);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("reads a slow program's paged catalog whole, so the next chat has every page", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      yield* gated.setVariant("paged");
      const { open, send } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      // regression: the start dropped page 1 with its cursor, so every chat met the fallback.
      yield* signals.next("warm");

      const second = yield* open("second", initialize(2));
      expect(second.message).toMatchObject(real);
      const [listed] = yield* send("second", second.session, listTools(3));
      expect(listed).toMatchObject({ result: { tools: [{ name: "ping" }, { name: "late" }] } });
      expect(listed).not.toHaveProperty("result.nextCursor");
      // The page-2 tool runs on the program that listed it.
      expect(yield* send("second", second.session, callPing(4, "late"))).toMatchObject(ponged);
      // regression: the connector's own test (scient_connector_add) reported page 1's tools only.
      const tested = yield* harness.runtime.test({ connectorId: gated.connectorId });
      expect(tested.tools.map((tool) => tool.name)).toEqual(["ping", "late"]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("reports what a credential's newest MCP session got, not an older one's", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open, send } = client(harness, gated.connectorId);
      const outcome = () =>
        harness.runtime.sessionRegistrationOutcome!("credential", gated.connectorId);
      expect(yield* outcome()).toBe("none");
      const empty = yield* open("credential", initialize(1));
      expect(empty.message).toMatchObject(unavailable);
      expect(yield* outcome()).toBe("fallback");
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      // Readiness says a new session would be served; the outcome says this one still was not.
      expect(yield* harness.runtime.sessionDiscoveryState!("credential", gated.connectorId)).toBe(
        "warm",
      );
      expect(yield* outcome()).toBe("fallback");

      // regression: a real catalog from the cache read as the empty fallback.
      const cached = yield* open("credential", initialize(2));
      expect(yield* send("credential", cached.session, listTools(3))).toMatchObject(pinged);
      expect(yield* outcome()).toBe("real");
      // The older, empty session listing again does not overwrite the newer one's outcome.
      yield* send("credential", empty.session, listTools(4));
      expect(yield* outcome()).toBe("real");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("reads readiness for the place the next request runs from, its cooldown included", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      const interactive = { projectId: PROJECT, worktreePath: null };
      const fresh = (location: unknown) =>
        harness.runtime.sessionDiscoveryState!("fresh", gated.connectorId, {
          location: location as typeof interactive,
          providerInstanceId: "codex",
        });
      expect(yield* fresh(interactive)).toBe("warm");
      // A scheduled run of the chat is another place, with nothing ready there.
      expect(yield* fresh({ ...interactive, scheduledTaskId: "task-1" })).toBe("ok");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("tells a fresh credential its place is cooling down", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        discoveryTimeoutMs: 150,
        startTimeoutMs: 400,
        discoveryCooldownMs: 30_000,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold");
      const { open } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* signals.next("failed");
      // regression: a credential that never connected read "ok" and spent an add on the fallback.
      expect(
        yield* harness.runtime.sessionDiscoveryState!("fresh", gated.connectorId, {
          location: { projectId: PROJECT, worktreePath: null },
          providerInstanceId: "codex",
        }),
      ).toBe("cooldown");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("ends a session's attach when it is closed, keeping it while another call waits", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open, send } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      // The ready program is gone, so the session's first calls need a start (held).
      const [pid] = yield* gated.pids;
      process.kill(pid!, "SIGKILL");
      yield* signals.next("exited");
      const opened = yield* open("closing", initialize(2));
      const left = yield* send("closing", opened.session, callPing(3)).pipe(Effect.forkChild);
      const staying = yield* send("closing", opened.session, callPing(4)).pipe(Effect.forkChild);
      yield* gate.arrived("initialize-2");
      // One caller leaves: the start goes on for the other.
      yield* Fiber.interrupt(left);
      expect(yield* runningOf(harness)).toBe(1);
      // regression: closing the session left its start running and publishing afterwards.
      const closed = yield* harness.forward(gated.connectorId, undefined, {
        providerSessionId: "closing",
        session: opened.session!,
        method: "DELETE",
      });
      expect(closed.status).toBe(204);
      expect(yield* Fiber.join(staying)).toMatchObject([
        { error: { message: expect.stringContaining("closed") } },
      ]);
      yield* signals.next("exited");
      expect(yield* gated.spawns).toBe(2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("declines a program's request during a start no client waits on", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      yield* gated.setVariant("ask-roots-start");
      const { open } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      // regression: the start's own catalog request waited on a roots answer until its bound.
      yield* signals.next("warm");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps nothing a program listed before it announced new tools while starting", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      yield* gated.setVariant("announce-init");
      const first = yield* harness.forward(gated.connectorId, initialize(1), {
        providerSessionId: "first",
      });
      expect(yield* forwardedMessages(first)).toMatchObject([
        { method: "notifications/tools/list_changed" },
        unavailable,
      ]);
      yield* gate.release;
      // regression: the start published what it listed, so the next chat was answered from it.
      yield* signals.next("stopped");
      yield* gate.hold;
      const next = yield* harness.forward(gated.connectorId, initialize(2), {
        providerSessionId: "next",
      });
      expect((yield* forwardedMessages(next)).at(-1)).toMatchObject(unavailable);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps the cache when a program only mentions a tools change in a log line", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open, send } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gated.setVariant("mention");
      const caller = yield* open("caller", initialize(2));
      expect(yield* send("caller", caller.session, callPing(3))).toMatchObject([
        { method: "notifications/message" },
        ...ponged,
      ]);
      // regression: the words in a log line retired the cache, as if the tools had changed.
      yield* gate.hold;
      expect((yield* open("later", initialize(4))).message).toMatchObject(real);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("bounded discovery: binding scope, key snapshots, outcomes and handoffs", () => {
  const settings = { discoveryTimeoutMs: 300, startTimeoutMs: 20_000, discoveryCooldownMs: 30_000 };
  const unavailable = { result: { serverInfo: { name: "scient-connector-unavailable" } } };
  const real = { result: { serverInfo: { name: "gated" } } };
  const client = (harness: Harness, connectorId: string) => ({
    open: Effect.fn("open")(function* (providerSessionId: string, body: unknown) {
      const answer = yield* harness.forward(connectorId, body, { providerSessionId });
      const [message] = yield* forwardedMessages(answer);
      return { message, session: answer.headers["mcp-session-id"] };
    }),
    send: (providerSessionId: string, session: string | undefined, body: unknown) =>
      harness
        .forward(connectorId, body, {
          providerSessionId,
          ...(session === undefined ? {} : { session }),
        })
        .pipe(Effect.flatMap(forwardedMessages)),
  });
  const scheduledRun = {
    runs: [{ id: "run-1", ordinal: 1, status: "running", userMessageId: "message-1" }],
    messages: [{ id: "message-1", scheduledTaskId: "task-1" }],
  };

  it.live(
    "finds a session gone when its chat's run turns scheduled, opened directly or attached",
    () =>
      Effect.gen(function* () {
        const gate = yield* childGate();
        const signals = startSignals();
        let records: () => Effect.Effect<unknown, string> = () =>
          Effect.succeed({ runs: [], messages: [] });
        const harness = yield* makeHarness({
          ...settings,
          onStartSettled: signals.hook,
          onLocalEvent: signals.local,
          threadRecords: () => records(),
        });
        const gated = yield* addGatedConnector(harness, gate, "ok");
        yield* gated.setVariant("pid-tool");
        const listOn = (session: string, id: number) =>
          harness.proxy(gated.connectorId, listTools(id), { session });

        // An interactive turn opens a session straight to its own program.
        const direct = yield* harness.proxy(gated.connectorId, initialize(1));
        const session = direct.headers.get("mcp-session-id")!;
        yield* readEvents(direct);
        const [interactivePid] = yield* gated.pids;
        expect(yield* readEvents(yield* listOn(session, 2))).toMatchObject([
          { result: { tools: [{ name: `ping_${interactivePid}` }] } },
        ]);

        // regression: the same chat's scheduled turn reached the interactive program.
        records = () => Effect.succeed(scheduledRun);
        expect((yield* listOn(session, 3)).status).toBe(404);
        yield* signals.next("exited");
        expect(isRunning(interactivePid!)).toBe(false);
        // There it opens a session to a program of its own.
        const there = yield* harness.proxy(gated.connectorId, initialize(4));
        const scheduledSession = there.headers.get("mcp-session-id")!;
        yield* readEvents(there);
        const [, scheduledPid] = yield* gated.pids;
        expect(yield* readEvents(yield* listOn(scheduledSession, 5))).toMatchObject([
          { result: { tools: [{ name: `ping_${scheduledPid}` }] } },
        ]);

        // A cached session that already took a program is held to its place the same way.
        records = () => Effect.succeed({ runs: [], messages: [] });
        yield* gated.setVariant("");
        yield* gated.setMode("hold-init");
        expect(
          yield* readJson(yield* harness.proxy(gated.connectorId, initialize(6))),
        ).toMatchObject(unavailable);
        yield* gate.release;
        yield* signals.next("warm");
        const cached = yield* harness.proxy(gated.connectorId, initialize(7));
        const attached = cached.headers.get("mcp-session-id")!;
        expect(yield* readJson(cached)).toMatchObject(real);
        expect(
          yield* readEvents(
            yield* harness.proxy(gated.connectorId, callPing(8), { session: attached }),
          ),
        ).toMatchObject([{ result: { content: [{ text: expect.stringContaining("pong") }] } }]);
        records = () => Effect.succeed(scheduledRun);
        expect(
          (yield* harness.proxy(gated.connectorId, callPing(9), { session: attached })).status,
        ).toBe(404);
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "starts again with the current key when Accounts changes the key as a start reads it",
    () =>
      Effect.gen(function* () {
        const gate = yield* childGate();
        const accounts = fakeKeyAccounts();
        const harness = yield* makeHarness().pipe(Effect.provide(accounts.layer));
        const keyed = yield* addKeyedGatedBundle(harness, gate, "ok");
        // The key changes to B just as this start reads A.
        accounts.changeDuringNextRead("key-B");
        const opened = yield* harness.proxy(keyed.connectorId, initialize(1));
        const session = opened.headers.get("mcp-session-id")!;
        yield* readEvents(opened);
        // regression: the copy holding A was labelled current and listed A's tools.
        expect(
          yield* readEvents(yield* harness.proxy(keyed.connectorId, listTools(2), { session })),
        ).toMatchObject([{ result: { tools: [{ name: keyHash("key-B") }] } }]);
        // Only the copy started with B runs.
        expect((yield* harness.runtime.list()).connectors[0]?.local?.running).toBe(1);

        // Switched off as the next start reads it: its chat is not told the old key's tools.
        accounts.changeDuringNextRead(undefined);
        const off = yield* harness.proxy(keyed.connectorId, initialize(3), {
          token: OTHER_AGENT_TOKEN,
        });
        const offSession = off.headers.get("mcp-session-id") ?? undefined;
        yield* readText(off);
        const listed =
          offSession === undefined
            ? ""
            : yield* readText(
                yield* harness.proxy(keyed.connectorId, listTools(4), {
                  token: OTHER_AGENT_TOKEN,
                  session: offSession,
                }),
              );
        expect(listed).not.toContain(keyHash("key-B"));
        expect(listed).not.toContain(keyHash("key-A"));
      }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "reports a first catalog that failed as the empty fallback, then a recovered one as real",
    () =>
      Effect.gen(function* () {
        const gate = yield* childGate();
        const harness = yield* makeHarness(settings);
        const gated = yield* addGatedConnector(harness, gate, "ok");
        const { open, send } = client(harness, gated.connectorId);
        const outcome = () =>
          harness.runtime.sessionRegistrationOutcome!("credential", gated.connectorId);
        yield* gated.setVariant("list-error");
        const failing = yield* open("credential", initialize(1));
        expect(failing.message).toMatchObject(real);
        expect(yield* outcome()).toBe("real");
        // regression: the error became an empty catalog, and the outcome stayed real.
        expect(yield* send("credential", failing.session, listTools(2))).toMatchObject([
          { result: { tools: [] } },
        ]);
        expect(yield* outcome()).toBe("fallback");
        yield* gated.setVariant("");
        const recovered = yield* open("credential", initialize(3));
        expect(yield* send("credential", recovered.session, listTools(4))).toMatchObject([
          { result: { tools: [{ name: "ping" }] } },
        ]);
        expect(yield* outcome()).toBe("real");
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("frees a starting spare a cancelled call had claimed, for the next call to take", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open, send } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      // A call takes the ready program, and its spare starts (held).
      const taking = yield* open("taking", initialize(2));
      yield* send("taking", taking.session, callPing(3));
      yield* signals.next("claimed");
      yield* gate.arrived("initialize-2");
      const [, sparePid] = yield* gated.pids;
      // Another call claims that spare while it starts, then gives up.
      const leaving = yield* open("leaving", initialize(4));
      const waiting = yield* send("leaving", leaving.session, callPing(5)).pipe(Effect.forkChild);
      yield* signals.next("claimed");
      yield* Fiber.interrupt(waiting);
      yield* gate.release;
      yield* signals.next("warm");
      // regression: the spare stayed claimed, so the next call started a program of its own.
      const next = yield* open("next", initialize(6));
      expect(yield* send("next", next.session, callPing(7))).toMatchObject([
        { result: { content: [{ text: `pong ${sparePid}` }] } },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("forgets a cached catalog when an idle ready program says its tools changed", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      yield* gated.setVariant("announce-idle");
      const { open } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      // Published and idle, with no stream open, it announces new tools.
      yield* gated.setVariant("announce-now");
      yield* signals.next("tools-changed");
      // regression: the announcement sat in the host's backlog and the old catalog kept serving.
      expect((yield* open("later", initialize(2))).message).toMatchObject(unavailable);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a direct session held to its place when its DELETE was turned away busy", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      let records: () => Effect.Effect<unknown, string> = () =>
        Effect.succeed({ runs: [], messages: [] });
      const harness = yield* makeHarness({ ...settings, threadRecords: () => records() });
      const gated = yield* addGatedConnector(harness, gate, "ok");
      const opened = yield* harness.proxy(gated.connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);
      // Every request place is taken by a call the program holds, so the session's DELETE is busy.
      yield* gated.setMode("hold");
      const calls: Array<Fiber.Fiber<unknown>> = [];
      for (let id = 2; id < 2 + MAX_IN_FLIGHT_PER_CONNECTOR; id += 1) {
        calls.push(
          yield* harness
            .forward(gated.connectorId, callPing(id), { session })
            .pipe(Effect.flatMap(forwardedMessages), Effect.forkChild),
        );
        yield* gate.arrived(`tools/call-${id}`);
      }
      const deleted = yield* harness.request(gated.connectorId, { method: "DELETE", session });
      expect(deleted.status).toBe(503);
      yield* gated.setMode("ok");
      yield* gate.release;
      yield* Fiber.joinAll(calls);
      // regression: the turned-away DELETE forgot where the session was opened, so the chat's
      // scheduled turn reached the interactive program.
      records = () => Effect.succeed(scheduledRun);
      expect((yield* harness.proxy(gated.connectorId, listTools(50), { session })).status).toBe(
        404,
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("lets a call reach a tool the program offers when its tools changed as it listed", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open, send } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      // Two sessions answered from the cache, then every new listing meets a change of tools.
      const taking = yield* open("taking", initialize(2));
      const asking = yield* open("asking", initialize(3));
      yield* gated.setVariant("paged-announce");
      // The first takes the ready program; the spare started after it is not kept.
      yield* send("taking", taking.session, callPing(4));
      yield* signals.next("failed");
      // regression: the fresh program's listing, invalidated as it was read, ruled the tool out.
      expect(yield* send("asking", asking.session, callPing(5, "fresh"))).toMatchObject([
        { result: { content: [{ text: expect.stringContaining("pong") }] } },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps a remote connector healthy when only a later page of its first list is slow", () =>
    Effect.gen(function* () {
      const firstPage = Promise.withResolvers<void>();
      const closed = Promise.withResolvers<void>();
      let listed = false;
      const held: Array<NodeHttp.ServerResponse> = [];
      const remote = NodeHttp.createServer((req, res) => {
        const chunks: Array<Buffer> = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          if (req.method === "DELETE") {
            // Adding it opened and closed a session of its own; the start's session closes later.
            if (listed) closed.resolve();
            res.writeHead(204).end();
            return;
          }
          if (req.method === "GET") {
            res.writeHead(405).end();
            return;
          }
          const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            readonly id?: unknown;
            readonly method?: string;
            readonly params?: { readonly cursor?: string };
          };
          if (message.id === undefined) {
            res.writeHead(202).end();
            return;
          }
          const answer = (result: unknown) =>
            json(res, 200, { jsonrpc: "2.0", id: message.id, result }, { "mcp-session-id": "r1" });
          if (message.method === "initialize") {
            answer({
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "paged-remote", version: "1" },
            });
            return;
          }
          // Its later page never comes; its first comes once the agent stopped waiting.
          if (message.params?.cursor !== undefined) {
            held.push(res);
            return;
          }
          void firstPage.promise.then(() =>
            answer({
              tools: [{ name: "search", inputSchema: { type: "object" } }],
              nextCursor: "2",
            }),
          );
        });
      });
      const base = yield* Effect.promise(() => listen(remote));
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          for (const res of held) res.end();
          remote.closeAllConnections();
          const stopped = Promise.withResolvers<void>();
          remote.close(() => stopped.resolve());
          await stopped.promise;
        }),
      );
      const harness = yield* makeHarness({ ...settings, startTimeoutMs: 1_000 });
      const added = yield* harness.runtime.add({
        target: { type: "url", url: `${base}/mcp` },
        displayName: "Paged Remote",
      });
      const connectorId = added.connector.connectorId;
      harness.delivered.add(connectorId);
      const opened = yield* harness.proxy(connectorId, initialize(1));
      const session = opened.headers.get("mcp-session-id")!;
      expect(yield* readJson(opened)).toMatchObject({
        result: { serverInfo: { name: "paged-remote" } },
      });
      // The first list misses the agent's deadline; the start carries on without it.
      yield* readText(yield* harness.proxy(connectorId, listTools(2), { session }));
      listed = true;
      firstPage.resolve();
      yield* Effect.promise(() => closed.promise);
      // regression: reading later pages of a catalog never kept ran out the start bound, and the
      // connector cooled down despite its genuine first page.
      expect(yield* readJson(yield* harness.proxy(connectorId, initialize(3)))).toMatchObject({
        result: { serverInfo: { name: "paged-remote" } },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("hands out no copy whose key changed again as the retried start read it", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const accounts = fakeKeyAccounts();
      const harness = yield* makeHarness().pipe(Effect.provide(accounts.layer));
      const keyed = yield* addKeyedGatedBundle(harness, gate, "ok");
      // The key changes to B as the first start reads A, and to C as the retry reads B.
      accounts.changeDuringLaunchReads(["key-B", "key-C"]);
      const opened = yield* harness.proxy(keyed.connectorId, initialize(1));
      const answered = yield* readText(opened);
      // regression: the retry's copy, holding the replaced B, answered the initialize.
      expect(opened.headers.get("mcp-session-id")).toBeNull();
      expect(answered).not.toContain('"name":"keyed"');
      expect((yield* harness.runtime.list()).connectors[0]?.local?.running).toBe(0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("frees a spare a call claimed if the call is cancelled as it claims it", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      let cancelAtClaim = false;
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: (event) => {
          // Interrupts the attach at its claim, before it starts to wait for the spare.
          if (event.outcome === "claimed" && cancelAtClaim) {
            cancelAtClaim = false;
            Fiber.getCurrent()?.interruptUnsafe();
          }
          signals.hook(event);
        },
        onLocalEvent: signals.local,
      });
      const gated = yield* addGatedConnector(harness, gate, "hold-init");
      const { open, send } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      yield* gate.hold;
      const taking = yield* open("taking", initialize(2));
      yield* send("taking", taking.session, callPing(3));
      yield* signals.next("claimed");
      yield* gate.arrived("initialize-2");
      const [, sparePid] = yield* gated.pids;
      const leaving = yield* open("leaving", initialize(4));
      cancelAtClaim = true;
      yield* send("leaving", leaving.session, callPing(5));
      yield* signals.next("claimed");
      yield* gate.release;
      yield* signals.next("warm");
      // regression: the claim outlived its attach, so the next call started a program of its own.
      const next = yield* open("next", initialize(6));
      expect(yield* send("next", next.session, callPing(7))).toMatchObject([
        { result: { content: [{ text: `pong ${sparePid}` }] } },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("forwards a call when the program's tools change as its attach publishes them", () =>
    Effect.gen(function* () {
      const gate = yield* childGate();
      const signals = startSignals();
      const accounts = fakeKeyAccounts();
      const harness = yield* makeHarness({
        ...settings,
        onStartSettled: signals.hook,
        onLocalEvent: signals.local,
      }).pipe(Effect.provide(accounts.layer));
      // Keyed, so publishing its catalog reads Accounts.
      const gated = yield* addGatedConnector(harness, gate, "hold-init", { keyed: true });
      yield* gated.setVariant("announce-idle");
      const { open, send } = client(harness, gated.connectorId);
      expect((yield* open("first", initialize(1))).message).toMatchObject(unavailable);
      yield* gate.release;
      yield* signals.next("warm");
      const asking = yield* open("asking", initialize(2));
      // The call adopts the ready program; publishing its catalog waits on its key check.
      const publishing = accounts.holdRevisionIn([
        "ConnectorRuntime.attachProgram",
        "ConnectorRuntime.cacheDiscovery",
      ]);
      const calling = yield* send("asking", asking.session, callPing(3, "fresh")).pipe(
        Effect.forkChild,
      );
      yield* Effect.promise(() => publishing.arrived);
      // Meanwhile the program says its tools changed.
      yield* gated.setVariant("announce-now");
      yield* signals.next("tools-changed");
      publishing.release();
      // regression: the catalog from before the change ruled out the tool it now offers. The
      // program's own announcement comes first on the call's stream.
      expect(yield* Fiber.join(calling)).toMatchObject([
        { method: "notifications/tools/list_changed" },
        { id: 3, result: { content: [{ text: expect.stringContaining("pong") }] } },
      ]);
    }).pipe(Effect.provide(testLayer)),
  );
});
