/**
 * Disconnect tombstones before other work and aborts the lifetime signal. Serialize
 * refresh/sign-in/disconnect under one lifecycle lock so in-flight work cannot send, persist, or
 * retain grants afterward; revoke grants obtained across the fence.
 */
// oxlint-disable effecttsgo/node-builtin-import -- Hash-only credential fingerprints never expose secrets.
import * as NodeCrypto from "node:crypto";
import { ANALYTICS_TEXT_INPUT_LIMIT } from "@scientfactory/analytics";
import { extractWWWAuthenticateParams } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import {
  CONNECTOR_HEADER_NAME,
  type ConnectorAddInput,
  type ConnectorHeaderInput,
  type ConnectorAddResult,
  type ConnectorAuthSummary,
  ConnectorId,
  type ConnectorSummary,
  type ConnectorTestResult,
  type ExtensionDeliverySkipReason,
  type ExtensionsChangedEvent,
  ExtensionsError,
  isReservedConnectorServerName,
  matchesExtensionAddressTemplate,
} from "@t3tools/contracts/scient/extensions";
import type { GrantScope, VaultSecretRef } from "@t3tools/contracts/scient/secrets";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { AccountsService, typedDigest } from "../../accounts/AccountsService.ts";
import { connectorKeyAuth, keepTypedConnectorKeys } from "./connectorKeyMigration.ts";
import { accountTokenRef, boundAccountId } from "../../accounts/AccountBoundRef.ts";
import { accountName, type AccountId } from "@t3tools/contracts/scient/accounts";
import {
  type ConnectorSessionsShape,
  makeConnectorSessions,
} from "../../accounts/connectorSessions.ts";
import { ServerEnvironment } from "../../../environment/ServerEnvironment.ts";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AnalyticsService } from "../../../telemetry/AnalyticsService.ts";
import * as ServerConfig from "../../../config.ts";
import { ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import {
  ConnectorRuntime,
  type ConnectorForwardRequest,
  type ConnectorForwardResponse,
  type ConnectorRuntimeShape,
  type PluginOwnedConnector,
  type PluginProgram,
  type SettingsMove,
  type EligibleConnector,
} from "../ExtensionsServices.ts";
import {
  PLUGIN_PROGRAM,
  PluginConnectorEligibility,
} from "../plugins/PluginConnectorEligibility.ts";
import { connectorRecordIdentity, connectorServerNameBase } from "../ConnectorIdentity.ts";
import { extractToolParameters } from "./toolParameters.ts";
import {
  connectorHostOf,
  discoveryFinisher,
  discoveryRequestOf,
  errorJson,
  isKnownProtocolVersion,
} from "./ConnectorDiscovery.ts";
import {
  answers,
  connectorUnavailableResponse,
  credentialRefusal,
  errorMessageFor,
  refusal,
  sessionGoneResponse,
} from "./ConnectorReplies.ts";
import { sweepRemovedHistory } from "../../storage/FolderHistory.ts";
import { loadDevConnectorBroker } from "./DevConnectorLease.ts";
import { ServerEnvironmentIdentity } from "../../../environment/ServerEnvironment.ts";
import { ConnectorCredentialStore } from "./ConnectorCredentialStore.ts";
import {
  applySignIn,
  isConnectorOAuthError,
  isExpectedIssuer,
  ConnectorOAuthFlows,
  type ConnectorOAuthMaterial,
  type ConnectorOAuthSession,
  decodeOAuthMaterial,
  emptyOAuthMaterial,
  encodeOAuthMaterial,
  isGrantLost,
  normalizeCallbackOrigin,
  refreshConnectorSession,
  revokeConnectorSession,
  sessionServes,
} from "./ConnectorOAuth.ts";
import {
  cameAfterRedirect,
  checkConnectorUrl,
  classifyTypedAddress,
  type ConnectorAddressClass,
  type ConnectorEgressPolicy,
  isConnectorEgressRejected,
  isConnectorUnreachable,
  CONNECTOR_CONTROL_TIMEOUT_MS,
  CONNECTOR_CONTROL_MAX_RESPONSE_BYTES,
  controlFetch,
  describeEgressFailure,
  egressPolicyFor,
  isConnectorMoved,
  ConnectorMoved,
  REDIRECT_REFUSED_MESSAGE,
  type ConnectorFetch,
  makeConnectorFetch,
  proxyFetch,
  signInEgressPolicy,
  STRICT_EGRESS_POLICY,
} from "./ConnectorOutbound.ts";
import {
  type ExchangeDeadline,
  type ExchangeTimers,
  startExchangeDeadline,
  systemExchangeTimers,
} from "./ConnectorExchangeDeadline.ts";
import { discoverVerdict, MODERN_PROTOCOL_VERSION, WRONG_ERA_STATUSES } from "./ConnectorModern.ts";
import { type ConnectorProbeResult, makeDualEraFetch, probeConnector } from "./ConnectorProbe.ts";
import { bundleFetch } from "./LocalBundleDownload.ts";
import {
  agentRequestIds,
  requestIdToken,
  credentialSet,
  type CredentialSet,
  isTainted,
  type RedactionContext,
  redactEventStream,
  redactJsonStream,
  redactText,
} from "./ConnectorRedaction.ts";
import {
  type ForbiddenClassification,
  credentialVerdict,
  rpcErrorIn,
} from "./ConnectorCredentialResponse.ts";
import { makeConnectorLifecycles } from "./ConnectorLifecycle.ts";
import { ConnectorSessionBindings } from "./ConnectorSessionBindings.ts";
import {
  GitHubSourceControlCredential,
  isCredentialDestination,
} from "./GitHubSourceControlCredential.ts";
import type { SourceControlCredential } from "@t3tools/source-control-core/server/driver";
import {
  CURATED_NAME_PREFIX,
  CURATED_SERVERS,
  type CuratedServer,
  curatedServerForUrl,
} from "../discover/curatedCatalog.ts";
import {
  type ConnectorAuthRecord,
  type ConnectorRecord,
  type ConnectorStateData,
  type RemovedConnectorRecord,
} from "./ConnectorStateStore.ts";
import type { McpInvocationScope } from "../../../mcp/McpInvocationContext.ts";
import { McpSessionRegistry } from "../../../mcp/McpSessionRegistry.ts";
import * as LocalDuplexProcess from "../../execution/LocalDuplexProcess.ts";
import { makeConnectorLogs } from "./ConnectorLogs.ts";
import {
  type ConnectorChoiceView,
  choiceFieldsOf,
  choiceViewOf,
  choicesAfterMove,
  duplicateConnection,
  serverNameBaseOf,
  withProjectChoice,
} from "./ConnectorAccounts.ts";
import {
  isAvailableIn,
  isForAgent,
  isOn,
  makeWatchedConnectorStore,
  NOT_FOR_THIS_AGENT,
} from "./ConnectorAccess.ts";
import { observeFeature } from "./observedFeature.ts";
import {
  connectorChangeEvents,
  connectorCredential,
  createConnectorCredentialCauses,
  connectorFacts,
  connectorInventoryEvents,
  createConnectorOutages,
  INVENTORY_INTERVAL_MS,
  holdsCredential,
  type ExtensionEvent,
} from "../../../telemetry/ExtensionAnalytics.ts";
import {
  CredentialAnalytics,
  type CredentialBrokenState,
  type CredentialDetector,
} from "../../../telemetry/CredentialAnalytics.ts";
import { withNeedEnded } from "../../../telemetry/AccountCredentialAnalytics.ts";
import { callTools, makeLocalConnectorAuthoring } from "./LocalConnectorAuthoring.ts";
import {
  answeredByHost,
  type LocalSignInHandler,
  makeLocalConnectorHost,
} from "./LocalConnectorProcesses.ts";
import { hostedAccessOf } from "./LocalConnectorImport.ts";
import { makeLocalConnectors } from "./LocalConnectors.ts";
import { makeRunTool, type RunTool } from "./PackageSource.ts";

/** Refresh this long before the access token expires. */
const TOKEN_REFRESH_LEEWAY_MS = 60_000;
/** After startup settles, then daily; a token expiring before the next sweep is refreshed now. */
const REFRESH_AHEAD_FIRST = "10 minutes";
const REFRESH_AHEAD_EVERY = "1 day";
const REFRESH_AHEAD_MS = 24 * 60 * 60 * 1000;
/** Days a removed connector can still be brought back with Undo. */
const REMOVED_HISTORY_DAYS = 30;
/** Source Control is followed at most this often, from listings and session starts. */
const FOLLOW_SOURCE_CONTROL_MS = 60_000;
const FORBIDDEN_CREDENTIAL_HEADERS: Readonly<Record<string, true>> = {
  host: true,
  "content-length": true,
  "content-type": true,
  accept: true,
  "mcp-session-id": true,
  "mcp-protocol-version": true,
  "mcp-method": true,
  "mcp-name": true,
  "last-event-id": true,
  cookie: true,
  connection: true,
  "transfer-encoding": true,
};

/**
 * A package's fixed headers as sent: names lowercased, without the ones that belong to a request
 * or a connection. What Scient or a sign-in sets under the same name wins over them.
 */
const sentHeadersOf = (
  record: Pick<ConnectorRecord, "fixedHeaders">,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(record.fixedHeaders ?? {})
      .map(([name, value]) => [name.toLowerCase(), value] as const)
      .filter(([name]) => name === "cookie" || FORBIDDEN_CREDENTIAL_HEADERS[name] !== true),
  );

/** A mailbox's search answer is read whole: cut short, it can't be parsed. */
const CODES_RESULT_CHARS = 64_000;

export interface ConnectorRuntimeOptions {
  readonly stateDir: string;
  /** Owner-only files: a signed-in connector's session. */
  readonly secretsDir?: string;
  /** Stands in for Accounts' connector sessions (tests). */
  readonly signInSessions?: ConnectorSessionsShape;
  /** Stands in for npm and uv when a copy brings in a package's code (tests). */
  readonly runTool?: RunTool;
  /** Stands in for the network when a registry bundle is downloaded (tests). */
  readonly bundleFetch?: ConnectorFetch;
  /** Stands in for Scient's catalog (tests). */
  readonly catalogServers?: ReadonlyArray<CuratedServer>;
  /** Told when a change reaches a connector's lock, before it waits there (tests). */
  readonly onConnectorLock?: (connectorId: string) => void;
  /** A controlled clock for hosted exchange deadlines (tests). */
  readonly exchangeTimers?: ExchangeTimers;
  /** This app's environment id, recorded in each sign-in it makes. */
  readonly environmentId?: Effect.Effect<string | undefined>;
}

type Credential =
  | {
      readonly type: "ok";
      readonly headers: Readonly<Record<string, string>>;
      readonly accessToken: string | undefined;
      /** Every credential value applied or held for this request, for redaction. */
      readonly secrets: ReadonlyArray<string | undefined>;
      /** Borrowed from Source Control, which is told when the service refuses it. */
      readonly borrowed?: SourceControlCredential;
      /** Lent by the dev identity home, which alone refreshes it: the sign-in it belongs to. */
      readonly brokeredGrant?: string;
      /** An Accounts key's row as its value was read, for the gate as the request leaves. */
      readonly accountVersion?: Pick<AccountSummary, "updatedAt">;
    }
  | { readonly type: "lost"; readonly message: string }
  | { readonly type: "failed"; readonly message: string; readonly vaultUnavailable?: boolean }
  | CredentialRejected;

/**
 * The service (or its authorization server) refused the credential for good: the person has to
 * fix it, so every request fails, discovery too. Only benign unavailability meets the empty server.
 */
type CredentialRejected = {
  readonly type: "rejected";
  readonly message: string;
  /** A refused exchange whose body is still open, disposed of without waiting. */
  readonly response?: Response;
};

type SendOutcome =
  | {
      readonly type: "response";
      readonly response: Response;
      readonly secrets: ReadonlyArray<string | undefined>;
      /** The current credentials, for an exchange that can gain some while it streams. */
      readonly live?: () => CredentialSet;
      /** What a 403 to a request that carried a credential said about it, read once. */
      readonly forbidden?: ForbiddenClassification;
    }
  | { readonly type: "lost"; readonly message: string }
  /**
   * `movedTo`: a same-origin move, never followed. `unreachable`: the request could not reach the
   * service, the only failure that says the service may be down; a credential that could not be
   * read, lent or refreshed says nothing about it.
   */
  | {
      readonly type: "failed";
      readonly message: string;
      readonly movedTo?: string;
      readonly vaultUnavailable?: boolean;
      readonly unreachable?: boolean;
    }
  | CredentialRejected;

type AppliedCredential = Extract<Credential, { type: "ok" }>;

type ReplayResult =
  | Extract<SendOutcome, { type: "lost" | "response" | "failed" }>
  | { readonly type: "refused" };

const vaultUnavailable = {
  type: "failed",
  vaultUnavailable: true,
  message: "Scient couldn't read the saved sign-in. Try again shortly.",
} as const;

type RefreshOutcome =
  | typeof vaultUnavailable
  | { readonly type: "ok"; readonly session: ConnectorOAuthSession }
  | { readonly type: "transient"; readonly session: ConnectorOAuthSession }
  | { readonly type: "lost"; readonly message: string }
  | CredentialRejected;

class ConnectorUpstreamError extends Schema.TaggedError<ConnectorUpstreamError>()(
  "ConnectorUpstreamError",
  { cause: Schema.Defect() },
) {}

/** Thrown into the MCP SDK client when the credential is lost or the request failed. */
class ConnectorUnavailableError extends Schema.TaggedError<ConnectorUnavailableError>()(
  "ConnectorUnavailableError",
  { kind: Schema.Literals(["lost", "failed"]), message: Schema.String },
) {}

const isConnectorUnavailableError = Schema.is(ConnectorUnavailableError);

/** A catalog entry's address, from Scient's own catalog; a templated one only as the user filled it. */
const catalogAddress = (
  servers: ReadonlyArray<CuratedServer>,
  name: string,
  url: string,
): string | undefined => {
  if (!name.startsWith(CURATED_NAME_PREFIX)) return undefined;
  const server = servers.find((entry) => entry.id === name.slice(CURATED_NAME_PREFIX.length));
  if (server === undefined || server.registry !== undefined || server.url === undefined)
    return undefined;
  if (server.address === undefined) return server.url;
  return matchesExtensionAddressTemplate(url, server.address.urlTemplate) ? url.trim() : undefined;
};

/** An address as records hold it. */
const addressOf = (url: string) => {
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.href;
};

/** See `settleFromPlugin`: the same record when it is settled already. */
const settledRecord = (
  record: ConnectorRecord,
  { suspended, offWithPlugin, url }: Parameters<ConnectorRuntimeShape["settleFromPlugin"]>[0],
): ConnectorRecord => {
  const enabled = record.enabled || (record.suspended === undefined && offWithPlugin);
  const pluginUrl =
    record.pluginUrl ??
    (record.local === undefined && url !== undefined ? addressOf(url) : undefined);
  return record.suspended === suspended &&
    record.enabled === enabled &&
    record.pluginUrl === pluginUrl
    ? record
    : { ...record, enabled, suspended, ...(pluginUrl === undefined ? {} : { pluginUrl }) };
};

/** A plugin's new connector with all the person had set for the one it had under this id. */
const asItWasKept = (fresh: ConnectorRecord, kept: ConnectorRecord): ConnectorRecord => {
  // They had it at an address of their own.
  const own =
    fresh.local === undefined &&
    kept.local === undefined &&
    kept.pluginUrl !== undefined &&
    kept.pluginUrl !== kept.url;
  const { startWithEveryChat } = kept.local ?? {};
  return {
    ...fresh,
    serverName: kept.serverName,
    displayName: kept.displayName,
    ...(kept.accountLabel === undefined ? {} : { accountLabel: kept.accountLabel }),
    enabled: kept.enabled,
    availability: kept.availability,
    ...(kept.agents === undefined ? {} : { agents: kept.agents }),
    ...(kept.headers === undefined ? {} : { headers: kept.headers }),
    ...(own ? { url: kept.url, addressClass: kept.addressClass } : {}),
    ...(fresh.local === undefined || startWithEveryChat === undefined
      ? {}
      : { local: { ...fresh.local, startWithEveryChat } }),
    authRevision: kept.authRevision + 1,
    createdAt: kept.createdAt,
  };
};

const policyOf = (record: Pick<ConnectorRecord, "source" | "url" | "addressClass">) =>
  egressPolicyFor(record.url, record.source, record.addressClass);

/** That connector's own OAuth traffic: discovery, token, refresh and revocation. */
const signInPolicyOf = (record: Pick<ConnectorRecord, "source" | "url" | "addressClass">) =>
  signInEgressPolicy(policyOf(record));

const authSummary = (auth: ConnectorAuthRecord): ConnectorAuthSummary => {
  switch (auth.type) {
    case "none":
      return { type: "none" };
    case "oauth":
      return {
        type: "oauth",
        usesOwnClient: auth.usesOwnClient,
        ...(auth.issuer === undefined ? {} : { issuer: auth.issuer }),
        ...(auth.scopes === undefined ? {} : { scopes: auth.scopes }),
        ...(auth.challenge !== undefined && auth.credentialRef === undefined
          ? { refusedCall: true as const }
          : {}),
      };
    case "credential":
      return {
        type: "credential",
        strategy: auth.strategy,
        storage: auth.storage,
        ...(auth.headerName === undefined ? {} : { headerName: auth.headerName }),
        ...Option.match(boundAccountId(auth.accountRef ?? auth.credentialRef), {
          onNone: () => ({}),
          onSome: (accountId) => ({ accountId }),
        }),
      };
    case "source-control":
      return { type: "source-control", host: auth.host, account: auth.account };
  }
};

const toSummary = (record: ConnectorRecord, view?: ConnectorChoiceView): ConnectorSummary => ({
  connectorId: record.connectorId,
  serverName: record.serverName,
  displayName: record.displayName,
  ...(record.accountLabel === undefined ? {} : { accountLabel: record.accountLabel }),
  ...(record.description === undefined ? {} : { description: record.description }),
  url: record.url,
  source: record.source,
  auth: authSummary(record.auth),
  // A program takes none; they wait for when its plugin has an address for it again.
  ...(record.headers === undefined || record.local !== undefined
    ? {}
    : { headers: record.headers.names }),
  status: record.status,
  enabled: isOn(record),
  authRevision: record.authRevision,
  availability: record.availability,
  ...(record.agents === undefined ? {} : { agents: record.agents }),
  ...(view === undefined ? {} : choiceFieldsOf(record, view)),
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
  ...(record.lastError === undefined ? {} : { lastError: record.lastError }),
});

const eligibleOf = (record: ConnectorRecord): EligibleConnector => ({
  ...(record.source.type === "plugin" ? { pluginId: record.source.pluginId } : {}),
  connectorId: record.connectorId,
  serverName: record.serverName,
  displayName: record.displayName,
  ...(record.accountLabel === undefined ? {} : { accountLabel: record.accountLabel }),
  authRevision: record.authRevision,
  ...(record.modern === true ? { modern: true } : {}),
});

const secretFingerprint = (secrets: ReadonlyArray<string | undefined>): string =>
  NodeCrypto.createHash("sha256")
    .update(secrets.filter((secret): secret is string => secret !== undefined).join("\0"))
    .digest("hex");

const pluginKeyRefusalMessage = (record: Pick<ConnectorRecord, "displayName">) =>
  `${record.displayName} rejected the key bound in Scient Accounts. Ask the user to update that account, then retry.`;

const refusedBorrowedSignInMessage = (record: Pick<ConnectorRecord, "displayName">) =>
  `${record.displayName} refused the sign-in borrowed from Scient (Dev) · identity. Sign in to it there.`;

/** What a dev app says about a refused token, so the token itself never leaves it. */
const tokenHash = (token: string) =>
  NodeCrypto.createHash("sha256").update(token).digest("base64url");

/** Unique `[a-z0-9][a-z0-9_-]{0,47}` name; reserved and taken names get `_2`, `_3`, … */
const uniqueServerName = (displayName: string, taken: ReadonlySet<string>): string => {
  const base = connectorServerNameBase(displayName);
  if (!isReservedConnectorServerName(base) && !taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}_${suffix}`;
    if (!isReservedConnectorServerName(candidate) && !taken.has(candidate)) return candidate;
  }
};

const credentialHeadersFor = (
  auth: Pick<Extract<ConnectorAuthRecord, { type: "credential" }>, "strategy" | "headerName">,
  value: string,
): Readonly<Record<string, string>> => {
  switch (auth.strategy) {
    case "bearer":
      return { authorization: `Bearer ${value}` };
    case "basic":
      return { authorization: `Basic ${Buffer.from(value).toString("base64")}` };
    case "header":
      // As HTTP sends it, and as a service may echo it.
      return { [(auth.headerName ?? "authorization").toLowerCase()]: value.trim() };
  }
};

/**
 * The independently secret parts of an entered credential: the value, and for
 * Basic the password half of `user:password` (the user name is not a secret).
 */
const enteredSecrets = (strategy: string, value: string): ReadonlyArray<string> => {
  const separator = value.indexOf(":");
  return strategy === "basic"
    ? [value, separator >= 0 ? value.slice(separator + 1) : ""]
    : strategy === "header"
      ? headerValueSecrets(value)
      : [value];
};

/** A header value, and its token alone when a scheme such as `Bearer` precedes it. */
const headerValueSecrets = (header: string): ReadonlyArray<string> => {
  const value = header.trim();
  const token = /^(?:bearer|basic|token|api-?key|key)\s+(\S.*)$/i.exec(value)?.[1];
  return token === undefined ? [value] : [value, token];
};

/** An empty secret cannot be told apart from none, so every entered part must have a value. */
const hasEverySecret = (strategy: string, value: string) =>
  enteredSecrets(strategy, value).every((secret) => secret.length > 0);

interface ExtraHeader {
  /** Lowercase. */
  readonly name: string;
  readonly value: string;
  readonly secret: boolean;
}
const ExtraHeadersJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, secret: Schema.Boolean }),
  ),
);
const encodeExtraHeaders = Schema.encodeSync(ExtraHeadersJson);
const decodeExtraHeaders = Schema.decodeUnknownOption(ExtraHeadersJson);
const headerFields = (headers: ReadonlyArray<ExtraHeader>) =>
  Object.fromEntries(headers.map(({ name, value }) => [name, value]));
const headerSecrets = (headers: ReadonlyArray<ExtraHeader>) =>
  headers.flatMap(({ value, secret }) => (secret ? headerValueSecrets(value) : []));

/** What a service's session was opened with; it is not continued with anything else. */
const sessionReach = (record: Pick<ConnectorRecord, "url" | "headers" | "fixedHeaders">) =>
  `${record.url} ${record.headers?.ref ?? ""} ${JSON.stringify(record.fixedHeaders ?? {})}`;

/** Whether a request carries a header whose name the person chose. */
const sendsOwnHeaders = (record: Pick<ConnectorRecord, "auth" | "headers">) =>
  record.headers !== undefined ||
  (record.auth.type === "credential" && record.auth.strategy === "header");

const isCredentialHeader = (name: string) =>
  CONNECTOR_HEADER_NAME.test(name) &&
  FORBIDDEN_CREDENTIAL_HEADERS[name] !== true &&
  !name.startsWith("mcp-param-");

/**
 * The headers as saved, or why they can't be: `credentialHeader` is what the key already uses.
 * `Authorization` is always the sign-in's or key's own.
 */
const checkExtraHeaders = (
  input: ReadonlyArray<ConnectorHeaderInput>,
  credentialHeader: string | undefined,
  saved: ReadonlyArray<ExtraHeader> = [],
): Effect.Effect<ReadonlyArray<ExtraHeader>, ExtensionsError> => {
  const headers: ExtraHeader[] = [];
  for (const entry of input) {
    const name = entry.name.toLowerCase();
    const kept = saved.find((header) => header.name === name);
    const value = entry.value?.trim() ?? kept?.value;
    if (!isCredentialHeader(name) || name === "authorization")
      return Effect.fail(extensionsError("invalid-input", `${entry.name} can't be set here.`));
    if (name === credentialHeader || headers.some((header) => header.name === name))
      return Effect.fail(extensionsError("invalid-input", `${entry.name} is set twice.`));
    // Printable text: a header with other characters is refused before it reaches the network.
    if (value === undefined || !/^[\x20-\x7e\u0080-\u00ff]+$/.test(value))
      return Effect.fail(extensionsError("invalid-input", `Enter a value for ${entry.name}.`));
    // Whoever changes the headers may not know a saved key, so only a new value can be plain.
    const secret = entry.secret || (entry.value === undefined && kept?.secret === true);
    headers.push({ name, value, secret });
  }
  return Effect.succeed(headers);
};

const clientSecretOf = (client: Readonly<Record<string, unknown>> | undefined) =>
  typeof client?.client_secret === "string" ? client.client_secret : undefined;

/** Every secret an OAuth material holds: tokens and client secrets. */
const oauthSecrets = (material: ConnectorOAuthMaterial | undefined): Array<string | undefined> => [
  material?.session?.accessToken,
  material?.session?.refreshToken,
  clientSecretOf(material?.session?.client),
  material?.ownClient?.clientSecret,
  ...(material?.registrations ?? []).map((entry) => clientSecretOf(entry.client)),
];

const sessionSecrets = (session: ConnectorOAuthSession | undefined) => [
  session?.accessToken,
  session?.refreshToken,
  clientSecretOf(session?.client),
];

const extensionsError = (reason: ExtensionsError["reason"], message: string) =>
  new ExtensionsError({ reason, message });

/** A same-origin move to offer, unless the server's address carries a credential that was sent. */
const offeredMove = (url: string, secrets: ReadonlyArray<string | undefined>) =>
  isTainted(url, credentialSet(secrets)) ? undefined : url;

type SignInChallenge = NonNullable<Extract<ConnectorAuthRecord, { type: "oauth" }>["challenge"]>;

/**
 * What a refused request said about signing in, less anything that repeats a credential sent
 * with it: the hints go on to discovery and into the sign-in page's address.
 */
const signInChallengeOf = (
  hints: { readonly resourceMetadata?: string | undefined; readonly scope?: string | undefined },
  secrets: ReadonlyArray<string | undefined>,
): SignInChallenge => {
  const sent = credentialSet(secrets);
  const kept = (text: string | undefined) =>
    text === undefined || text.trim().length === 0 || isTainted(text, sent)
      ? undefined
      : text.trim();
  const resourceMetadata = kept(hints.resourceMetadata);
  const scope = kept(hints.scope);
  return {
    ...(resourceMetadata === undefined ? {} : { resourceMetadata }),
    ...(scope === undefined ? {} : { scope }),
  };
};

/**
 * The scopes a sign-in is shown with, in summaries and the state file: none that repeats a header
 * key. An issuer may grant the very scope a refused request named, a header's value included.
 */
const shownScopesOf = <Scope extends string>(
  scopes: ReadonlyArray<Scope> | undefined,
  secrets: ReadonlyArray<string | undefined>,
) => {
  const sent = credentialSet(secrets);
  const shown = (scopes ?? []).filter((scope) => scope.length > 0 && !isTainted(scope, sent));
  return shown.length === 0 || isTainted(shown.join(" "), sent) ? undefined : shown;
};

/** A hosted request that could not be sent: what to say, and a same-origin move to offer. */
const egressFailed = (
  record: Pick<ConnectorRecord, "displayName">,
  cause: unknown,
  secrets: ReadonlyArray<string | undefined>,
): Extract<SendOutcome, { type: "failed" }> => {
  if (!isConnectorMoved(cause)) {
    // Only a network, TLS or timeout failure says the service may be down; Scient's own address
    // policy, a request it could not build, or an unknown error does not.
    return {
      type: "failed",
      message: describeEgressFailure(cause),
      ...(isConnectorUnreachable(cause) ? { unreachable: true } : {}),
    };
  }
  const movedTo = offeredMove(cause.url, secrets);
  return movedTo === undefined
    ? { type: "failed", message: REDIRECT_REFUSED_MESSAGE }
    : {
        type: "failed",
        message: `${record.displayName} moved to ${movedTo}. Test it in Settings → Extensions to save the new address.`,
        movedTo,
      };
};

// Older versions also saved this exact error when the vault could not be opened.
const MISSING_SIGN_IN = "The saved sign-in is missing. Sign in again.";
const canRecheckSignIn = (record: ConnectorRecord) =>
  record.status === "needs-auth" &&
  record.lastError === MISSING_SIGN_IN &&
  record.auth.type === "oauth" &&
  record.auth.credentialRef !== undefined;

const lostGrantMessage = (record: Pick<ConnectorRecord, "displayName">) =>
  `${record.displayName} is no longer connected in Scient. Ask the user to reconnect it in Scient Settings → Extensions, then retry.`;

const ACCESS_CHANGED = "Access to this connector changed in Scient.";
const CALL_ACCESS_CHANGED = `${ACCESS_CHANGED} Scient stopped waiting. The call's outcome is unknown. Check the service before retrying.`;

const changedWhileChecked = (record: Pick<ConnectorRecord, "displayName">) =>
  `${record.displayName} changed while it was being checked. Try again.`;

const movedSignInMessage = (record: Pick<ConnectorRecord, "displayName">) =>
  `Sign in again to use ${record.displayName} at its new address.`;

/** The method and tool name of a buffered request body, for the credential-use audit. */
const parseRpcRequest = (
  body: Uint8Array | undefined,
): {
  readonly method?: string;
  readonly toolName?: string;
} => {
  if (body === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const method =
    "method" in parsed && typeof parsed.method === "string" ? parsed.method : undefined;
  const params = "params" in parsed ? parsed.params : undefined;
  const toolName =
    typeof params === "object" &&
    params !== null &&
    "name" in params &&
    typeof params.name === "string"
      ? params.name
      : undefined;
  return {
    ...(method === undefined ? {} : { method }),
    ...(toolName === undefined ? {} : { toolName }),
  };
};

const cancelBody = (response: Response) =>
  Effect.promise(() => response.body?.cancel().catch(() => undefined) ?? Promise.resolve());

export const makeConnectorRuntime = Effect.fn("ConnectorRuntime.make")(function* (
  options: ConnectorRuntimeOptions,
) {
  const credentials = yield* ConnectorCredentialStore;
  const catalogServers = options.catalogServers ?? CURATED_SERVERS;
  const accounts = yield* Effect.serviceOption(AccountsService);
  const github = yield* Effect.serviceOption(GitHubSourceControlCredential);
  const pluginHttp = new Map<
    string,
    {
      readonly record: ConnectorRecord;
      readonly authorize: Parameters<
        NonNullable<ConnectorRuntimeShape["registerPluginKeyHttp"]>
      >[0]["authorize"];
    }
  >();
  const eligibility = yield* PluginConnectorEligibility;
  const projects = yield* ProjectStoreV2;
  const analytics = Option.getOrUndefined(yield* Effect.serviceOption(AnalyticsService));
  const recordExtensionEvents = (events: ReadonlyArray<ExtensionEvent>) =>
    analytics === undefined || events.length === 0
      ? Effect.void
      : Effect.forEach(
          events,
          (event) => analytics.record(event.name, event.properties).pipe(Effect.ignoreCause()),
          { discard: true },
        );
  const credentialAnalytics = Option.getOrUndefined(
    yield* Effect.serviceOption(CredentialAnalytics),
  );
  const credentialCauses = createConnectorCredentialCauses();
  /** When each connector stops answering agents' calls, and when it answers again. */
  const outages = createConnectorOutages();
  /** Names why a connector loses its sign-in or key, around the status write that says so. */
  const brokenBy = (
    connectorId: string,
    detectedBy: CredentialDetector,
    state: CredentialBrokenState,
  ) => credentialCauses.around(connectorId, { type: "broke", detectedBy, state });
  const recordCredentialChanges = (
    before: ReadonlyArray<ConnectorRecord>,
    after: ReadonlyArray<ConnectorRecord>,
  ) =>
    credentialAnalytics === undefined
      ? Effect.void
      : Effect.forEach(
          credentialCauses.actions(before, after),
          (action) =>
            action.type === "signedIn"
              ? credentialAnalytics.signedIn(action.credential, "person")
              : action.type === "forget"
                ? credentialAnalytics.forget(action.credential)
                : credentialAnalytics.broke(action.credential, {
                    detectedBy: action.detectedBy,
                    state: action.state,
                  }),
          { discard: true },
        );
  // Every status change passes here, so one "Needs you" is raised when a connector needs the
  // person and cleared when it works again, whichever path changed it.
  const needsYouFor = (
    before: ReadonlyArray<ConnectorRecord>,
    after: ReadonlyArray<ConnectorRecord>,
  ) => {
    if (Option.isNone(accounts)) return Effect.void;
    const service = accounts.value;
    const current = new Map(after.map((record) => [record.connectorId, record]));
    return Effect.forEach(
      // A connector just added is the person's own step, not a repair.
      before,
      (previous) => {
        const needId = `connector:${previous.connectorId}`;
        const record = current.get(previous.connectorId);
        if (!record)
          return Effect.exit(service.clearNeedsYou(needId).pipe(withNeedEnded(needId, "expired")));
        if (record.status === previous.status) return Effect.exit(Effect.void);
        return Effect.exit(
          record.status === "connected"
            ? service.clearNeedsYou(needId).pipe(withNeedEnded(needId, "answered"))
            : service.setNeedsYou({
                needId,
                name: record.displayName,
                // The words of the connector's row under Apps and connectors.
                detail: record.status === "needs-auth" ? "Needs sign-in" : "Key missing",
                connectorId: record.connectorId,
              }),
        );
      },
      { discard: true },
    );
  };
  const { savedStore, watchGrant } = yield* makeWatchedConnectorStore(options.stateDir);
  // Every saved change, from any path (Extensions, agents, plugins, sign-in), says what it did.
  const store: typeof savedStore = {
    read: savedStore.read,
    // The saved before and after travel with the result, so each run reports its own change.
    update: (transform, move) =>
      savedStore
        .update(
          (current) =>
            Effect.map(transform(current), ([result, next]) => {
              const change =
                next === current ? undefined : ([current.connectors, next.connectors] as const);
              return [[result, change] as const, next] as const;
            }),
          move,
        )
        .pipe(
          Effect.flatMap(([result, change]) =>
            change === undefined
              ? Effect.succeed(result)
              : recordExtensionEvents(connectorChangeEvents(...change)).pipe(
                  Effect.andThen(recordCredentialChanges(...change)),
                  Effect.andThen(needsYouFor(...change)),
                  Effect.as(result),
                ),
          ),
        ),
  };
  yield* recordExtensionEvents(connectorInventoryEvents((yield* store.read).connectors));
  // A server that runs for days reports its connectors again once a day.
  yield* store.read.pipe(
    Effect.flatMap(({ connectors }) => recordExtensionEvents(connectorInventoryEvents(connectors))),
    Effect.ignore,
    Effect.delay(Duration.millis(INVENTORY_INTERVAL_MS)),
    Effect.forever,
    Effect.forkScoped,
  );
  if (credentialAnalytics !== undefined)
    yield* credentialAnalytics.inventorySource(
      ["connector"],
      store.read.pipe(
        Effect.map(({ connectors }) =>
          connectors.filter(holdsCredential).map((record) => ({
            credential: connectorCredential(record),
            working: record.status === "connected",
          })),
        ),
        Effect.orElseSucceed(() => undefined),
      ),
    );
  if (Option.isSome(accounts))
    yield* keepTypedConnectorKeys({ store, credentials, accounts: accounts.value }).pipe(
      Effect.ignore,
      Effect.forkScoped,
    );
  const runtimeScope = yield* Effect.scope;
  const clock = yield* Clock.Clock;
  const random = yield* SecureRandom.SecureRandom;
  const now = () => clock.currentTimeMillisUnsafe();
  const isoNow = Effect.map(DateTime.now, DateTime.formatIso);
  const revision = yield* Ref.make(0);
  const changes = yield* PubSub.unbounded<ExtensionsChangedEvent>();
  const flows = new ConnectorOAuthFlows(now);
  const devBroker = loadDevConnectorBroker(options.stateDir);
  const sessions = new ConnectorSessionBindings();
  /** Latest OAuth material of the current grant, including rotated tokens that could not be persisted. */
  const oauthCache = new Map<
    string,
    { readonly material: ConnectorOAuthMaterial; readonly version: number }
  >();
  /**
   * Bumped on every cache publication (sign-in commit, refresh, drop). A read
   * from the credential store fills the cache only if no publication happened
   * while it was in flight, so a stale read never restores an older grant.
   */
  const cacheEpochs = new Map<string, number>();
  const publishOAuth = (
    connectorId: string,
    entry: { readonly material: ConnectorOAuthMaterial; readonly version: number } | undefined,
  ) => {
    cacheEpochs.set(connectorId, (cacheEpochs.get(connectorId) ?? 0) + 1);
    if (entry === undefined) oauthCache.delete(connectorId);
    else oauthCache.set(connectorId, entry);
  };
  const lifecycles = makeConnectorLifecycles();
  const { lifecycle, lifetimeOf, isLive } = lifecycles;
  /** SHA-256 fingerprints of rejected non-OAuth secrets so unchanged bad keys stay blocked until updated. */
  const rejectedCredentialFingerprints = new Map<string, string>();
  /**
   * In a dev app, the last few tokens borrowed from the dev identity home that a service refused
   * (hashes). A lease names the newest, so the home lends a renewed token or none; a lent token
   * refused here is renewed once more, never sent. The home refreshes only its current token.
   */
  const refusedBorrowedTokens = new Map<string, ReadonlyArray<string>>();
  const refuseBorrowedToken = (connectorId: string, token: string) => {
    const hash = tokenHash(token);
    const kept = (refusedBorrowedTokens.get(connectorId) ?? []).filter((held) => held !== hash);
    // A few, so a refusal that arrives late cannot hide a newer one.
    refusedBorrowedTokens.set(connectorId, [...kept.slice(-7), hash]);
    return hash;
  };
  /** Accounts' binding revision when a plugin key was refused; a later revision may hold a new key. */
  const pluginRefusalBindingRevisions = new Map<string, number | undefined>();
  /** Raised when a plugin key's refusal starts or ends, so its next delivery reloads the tools. */
  const pluginKeyRevisions = new Map<string, number>();
  const accountsBindingRevision =
    Option.isSome(accounts) && accounts.value.bindingRevision !== undefined
      ? accounts.value.bindingRevision
      : Effect.undefined;
  const bumpPluginKeyRevision = (connectorId: string) =>
    pluginKeyRevisions.set(connectorId, (pluginKeyRevisions.get(connectorId) ?? 0) + 1);
  /** Whether an enabled, verified plugin has this connector's server, wherever that is now. */
  const isPluginsOwn = (record: ConnectorRecord, isAt?: (declared: string) => boolean) =>
    eligibility.isEligible({
      connectorId: record.connectorId,
      pluginId: record.source.type === "plugin" ? record.source.pluginId : undefined,
      ...(isAt === undefined ? {} : { isAt }),
    });
  /**
   * A plugin's connector is usable only while it is also where the plugin declares it, or where
   * the person put it. One that could not follow yet waits, with what it holds for the old place.
   */
  const isPluginEligible = (record: ConnectorRecord) =>
    isPluginsOwn(record, (declared) =>
      record.local !== undefined
        ? declared === PLUGIN_PROGRAM
        : declared !== PLUGIN_PROGRAM &&
          (record.pluginUrl === undefined ||
            record.pluginUrl !== record.url ||
            addressOf(record.pluginUrl) === declared),
    );
  /**
   * Why an agent may not use a connector from a chat in `projectId`, the rules delivery uses
   * (on, eligible, available in the project); undefined when it may. Fixing one the user turned
   * off is allowed (`offAllowed`): agents may turn it on anyway, while the project is the user's.
   */
  const unusableIn = Effect.fn("ConnectorRuntime.unusableIn")(function* (
    record: ConnectorRecord,
    projectId: ProjectId | undefined,
    offAllowed = false,
    providerInstanceId?: ProviderInstanceId,
  ) {
    if (!isForAgent(record, providerInstanceId)) return NOT_FOR_THIS_AGENT;
    if (!(yield* isPluginEligible(record)))
      return `${record.displayName} belongs to a plugin that is off or not verified.`;
    if (!isOn(record) && !offAllowed)
      return `${record.displayName} is off. Turn it on first (scient_connector_control).`;
    if (!isAvailableIn(record, projectId, choiceViewOf(yield* store.read)))
      return `${record.displayName} isn't available in this chat's project; the user can make it available on its page in Settings → Extensions.`;
    return undefined;
  });

  /** What the agent hears when a service refused this connector's key. */
  const refusedKeyMessage = (record: ConnectorRecord) =>
    pluginHttp.has(record.connectorId)
      ? pluginKeyRefusalMessage(record)
      : record.auth.type === "source-control"
        ? `GitHub refused Source Control's credential for ${record.auth.account}. Check the sign-in in Settings → Source Control.`
        : `${record.displayName} rejected the credential stored in Scient. Ask the user to update it in Scient Settings → Extensions.`;
  /** Best-effort revocation outside the connector's lifetime, which may already be aborted. */
  const revokeLater = (record: ConnectorRecord, session: ConnectorOAuthSession) =>
    Effect.promise(() =>
      revokeConnectorSession(session, controlFetch(signInPolicyOf(record))),
    ).pipe(Effect.forkDetach, Effect.asVoid);

  const publishChange = Ref.updateAndGet(revision, (value) => value + 1).pipe(
    Effect.flatMap((next) => PubSub.publish(changes, { revision: next })),
    Effect.asVoid,
  );

  const findRecord = (connectorId: string) =>
    Effect.map(store.read, (state) =>
      state.connectors.find((record) => record.connectorId === connectorId),
    );

  const requireRecord = (connectorId: string) =>
    findRecord(connectorId).pipe(
      Effect.filterOrFail(
        (record): record is ConnectorRecord => record !== undefined,
        () => extensionsError("not-found", "That connected service no longer exists."),
      ),
    );

  /**
   * Applies a change to one record and publishes it. A change that returns the
   * record it was given leaves the state (and the change feed) untouched. Says whether it changed.
   */
  const updateRecord = Effect.fn("ConnectorRuntime.updateRecord")(function* (
    connectorId: string,
    change: (record: ConnectorRecord, updatedAt: string) => ConnectorRecord,
    /** List the vault entries the change drops, for `deleteUnusedCredentials`. */
    dropsCredentials = false,
  ) {
    const updatedAt = yield* isoNow;
    const changed = yield* store.update((current) => {
      const index = current.connectors.findIndex((record) => record.connectorId === connectorId);
      if (index === -1 || !isLive(connectorId)) {
        return Effect.fail(
          extensionsError("not-found", "That connected service no longer exists."),
        );
      }
      const previous = current.connectors[index]!;
      const next = change(previous, updatedAt);
      if (next === previous) return Effect.succeed([false, current] as const);
      const connectors = [...current.connectors];
      connectors[index] = next;
      const projectChoices =
        next.url === previous.url
          ? (current.projectChoices ?? [])
          : choicesAfterMove(choiceViewOf(current), previous, next.url);
      return Effect.succeed([
        true,
        {
          ...current,
          connectors,
          projectChoices,
          ...(dropsCredentials ? { credentialsToDelete: droppedBy(current, previous, next) } : {}),
        },
      ] as const);
    });
    if (changed) yield* publishChange;
    return changed;
  });

  /**
   * One write: the project chooses this connection for its address (made available there if it is
   * project-limited), or no longer has a choice for that address.
   */
  const chooseForProject = Effect.fn("ConnectorRuntime.chooseForProject")(function* (
    connectorId: string,
    projectId: ProjectId,
    chosen: boolean,
  ) {
    const updatedAt = yield* isoNow;
    const changed = yield* store.update((current) => {
      const index = current.connectors.findIndex((record) => record.connectorId === connectorId);
      if (index === -1 || !isLive(connectorId)) {
        return Effect.fail(
          extensionsError("not-found", "That connected service no longer exists."),
        );
      }
      const record = current.connectors[index]!;
      const projectChoices = withProjectChoice(choiceViewOf(current), record, projectId, chosen);
      const widened =
        chosen &&
        record.availability.type === "projects" &&
        !record.availability.projectIds.includes(projectId);
      const connectors = widened
        ? current.connectors.map((entry, at) =>
            at === index && entry.availability.type === "projects"
              ? {
                  ...entry,
                  availability: {
                    type: "projects" as const,
                    projectIds: [...entry.availability.projectIds, projectId],
                  },
                  updatedAt,
                }
              : entry,
          )
        : current.connectors;
      const same =
        !widened && JSON.stringify(projectChoices) === JSON.stringify(current.projectChoices ?? []);
      return Effect.succeed(
        same
          ? ([false, current] as const)
          : ([true, { ...current, connectors, projectChoices }] as const),
      );
    });
    if (changed) yield* publishChange;
  });

  const observed = observeFeature(analytics);
  const logs = yield* makeConnectorLogs(options.stateDir);
  const broker = yield* Effect.serviceOption(PreviewAutomationBroker);
  const environment = yield* Effect.serviceOption(ServerEnvironment);
  const signInSessions =
    options.signInSessions !== undefined
      ? Option.some(options.signInSessions)
      : options.secretsDir !== undefined &&
          Option.isSome(accounts) &&
          Option.isSome(broker) &&
          Option.isSome(environment)
        ? Option.some(
            yield* makeConnectorSessions({ secretsDir: options.secretsDir }).pipe(
              Effect.provideService(AccountsService, accounts.value),
              Effect.provideService(PreviewAutomationBroker, broker.value),
              Effect.provideService(ServerEnvironment, environment.value),
            ),
          )
        : Option.none();
  const localHost = yield* makeLocalConnectorHost({
    stateDir: options.stateDir,
    secretsDir: options.secretsDir,
    onEvent: (event) => {
      switch (event.type) {
        case "stderr":
          return logs.append(event.connectorId, event.text, {
            keep: !event.connectorId.startsWith("check_"),
          });
        case "started":
        case "stopped":
          return publishChange;
        case "tools-changed":
          // All providers already compare this revision before reusing their MCP setup.
          return updateRecord(event.connectorId, (current, updatedAt) => ({
            ...current,
            authRevision: current.authRevision + 1,
            updatedAt,
          })).pipe(Effect.ignore);
        case "ready":
          return updateRecord(event.connectorId, (current, updatedAt) =>
            current.lastError === undefined
              ? current
              : { ...current, lastError: undefined, updatedAt },
          ).pipe(Effect.ignore);
        case "failed":
          return updateRecord(event.connectorId, (current, updatedAt) =>
            current.lastError === event.message
              ? current
              : { ...current, lastError: event.message, updatedAt },
          ).pipe(Effect.ignore);
      }
    },
  });
  yield* localHost.sweepIdle.pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.forkScoped);
  // A revoked provider session cannot reach its local programs again; an expired one can revive.
  const providerSessions = yield* Effect.serviceOption(McpSessionRegistry);
  if (Option.isSome(providerSessions) && providerSessions.value.onRevoke)
    yield* providerSessions.value.onRevoke((id, reason) =>
      reason === "revoked" ? localHost.endProviderSession(id) : Effect.void,
    );
  const localConnectors = yield* makeLocalConnectors({
    stateDir: options.stateDir,
    accounts,
    projects,
    sessions: signInSessions,
    bundleFetch: options.bundleFetch ?? bundleFetch,
  });
  /** One connector as clients see it; a local one reads its manifest for what it needs. */
  const summarizeWith =
    (names: ReadonlyMap<VaultSecretRef, string>, view: ConnectorChoiceView) =>
    (record: ConnectorRecord): Effect.Effect<ConnectorSummary> =>
      record.local === undefined
        ? Effect.succeed(toSummary(record, view))
        : localConnectors.summarize(record, record.local, names).pipe(
            Effect.map((local) => ({
              ...toSummary(record, view),
              local: { ...local, running: localHost.running(record.connectorId) },
            })),
          );
  const keyNamesFor = (records: ReadonlyArray<ConnectorRecord>) =>
    records.some((record) => record.local !== undefined)
      ? localConnectors.keyNames
      : Effect.succeed(new Map<VaultSecretRef, string>());
  const summaryOf = (record: ConnectorRecord) =>
    Effect.flatMap(Effect.all([keyNamesFor([record]), store.read]), ([names, state]) =>
      summarizeWith(names, choiceViewOf(state))(record),
    );

  const authoring = makeLocalConnectorAuthoring({
    local: localConnectors,
    host: localHost,
    logs,
    sessions: signInSessions,
    records: Effect.map(store.read, (state) => state.connectors),
    summaryOf: (record) => summaryOf(record),
    newConnectorId: Effect.suspend(() => newConnectorId),
    add: (record, restoring) =>
      (restoring
        ? store.update((current) => {
            const { connectorId, source, updatedAt } = record;
            const removed = current.removed?.find(
              (entry) => entry.record.connectorId === connectorId,
            );
            // Its plugin gave it up while its folder came back.
            if (removed === undefined && source.type === "plugin")
              return Effect.fail(
                extensionsError("not-found", `${record.displayName} can't be brought back now.`),
              );
            return Effect.map(
              withNewRecord(
                current,
                // The folder's copy of the record is from the removal. This one may be newer.
                removed === undefined ? record : { ...removed.record, updatedAt },
                { mode: "restore", exactName: record.movedFromSettings === true },
              ),
              ([created, next]) =>
                [
                  created,
                  {
                    ...next,
                    removed: (current.removed ?? []).filter((entry) => entry !== removed),
                  },
                ] as const,
            );
          })
        : commitNewRecord(record)
      ).pipe(Effect.tap(() => publishChange)),
    update: (connectorId, change) => updateRecord(connectorId, change),
    drop: (record) => Effect.suspend(() => removeRecord(record, { keepCopy: false })),
    revive: lifecycles.revive,
    isoNow,
    runTool: options.runTool ?? (yield* makeRunTool),
    unusableIn,
    ...(options.onConnectorLock === undefined ? {} : { onLock: options.onConnectorLock }),
  });

  // Undo copies of connectors removed over 30 days ago, and never brought back, are forgotten.
  yield* Effect.gen(function* () {
    const live = new Set<string>(
      (yield* store.read).connectors.map((record) => record.connectorId),
    );
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.promise(() =>
      sweepRemovedHistory(localConnectors.historyRoot, {
        now,
        olderThanMs: REMOVED_HISTORY_DAYS * 24 * 60 * 60 * 1000,
        live: (key) => live.has(key),
      }),
    );
  }).pipe(Effect.ignore, Effect.forkScoped);

  /** Marks whether signing in again needs the person; the connector page shows Sign in. */
  const markNeedsUser = (connectorId: string, needsUser: boolean) =>
    updateRecord(connectorId, (current, updatedAt) =>
      current.local === undefined || (current.local.signInNeedsUser === true) === needsUser
        ? current
        : {
            ...current,
            local: needsUser
              ? { ...current.local, signInNeedsUser: true }
              : (({ signInNeedsUser: _dropped, ...rest }) => rest)(current.local),
            updatedAt,
          },
    ).pipe(Effect.ignore);

  /** The site ended a signed-in connector's session: sign in again, or say who must. */
  const signInHandler = (
    record: ConnectorRecord,
    location: ConnectorForwardRequest["location"],
  ): LocalSignInHandler => ({
    expired: (generation) =>
      observed("connectors.session.refresh")(
        Effect.gen(function* () {
          const current = (yield* findRecord(record.connectorId)) ?? record;
          const renewed = yield* localConnectors.signInAgain(current, generation, location);
          yield* markNeedsUser(record.connectorId, renewed.type === "needs-user");
          return renewed;
        }),
        (renewed) =>
          renewed.type === "signed-in"
            ? {}
            : { outcome: renewed.type === "needs-user" ? "needs-user" : "error" },
      ).pipe(
        Effect.map((renewed) =>
          renewed.type === "signed-in"
            ? ({ retry: true } as const)
            : ({
                retry: false,
                message:
                  renewed.type === "needs-user"
                    ? `${renewed.message} Tell the user; there is a Sign in button on the connector's page.`
                    : `${record.displayName} could not sign in again: ${renewed.message}`,
              } as const),
        ),
      ),
    stillExpired: Effect.gen(function* () {
      yield* markNeedsUser(record.connectorId, true);
      const site = yield* localConnectors.signInSiteOf(record.local!);
      const host = site !== undefined && URL.canParse(site) ? new URL(site).host : "The site";
      return `${host} still ended the session right after Scient signed in again. The connector may not send the session the way the site expects; fix it with scient_connector_copy, or ask the user to sign in on the connector's page.`;
    }),
    hostRequest: Effect.fn("ConnectorRuntime.hostRequest")(function* (method, params) {
      const current = (yield* findRecord(record.connectorId)) ?? record;
      return yield* localConnectors.hostRequest(current, location, method, params);
    }),
  });

  const exchangeLocal = Effect.fn("ConnectorRuntime.exchangeLocal")(function* (
    record: ConnectorRecord,
    request: {
      readonly method: "GET" | "POST" | "DELETE";
      readonly sessionId: string | undefined;
      readonly body: Uint8Array | undefined;
      readonly signal: AbortSignal;
    },
    location: ConnectorForwardRequest["location"],
    agent?: { providerInstanceId: ProviderInstanceId | undefined; providerSessionId?: string },
  ) {
    if (
      request.sessionId !== undefined &&
      record.local?.signIn !== undefined &&
      !(yield* localConnectors.signInAllowed(record, location?.projectId))
    ) {
      yield* localHost.close(
        record.connectorId,
        "The connector's sign-in is no longer available.",
        ({ projectId }) => projectId === location?.projectId,
      );
      if (Option.isSome(signInSessions)) yield* signInSessions.value.remove(record.connectorId);
    }
    const response = yield* localHost.exchange(
      {
        connectorId: record.connectorId,
        displayName: record.displayName,
        projectId: location?.projectId,
        providerInstanceId: agent?.providerInstanceId,
        providerSessionId: agent?.providerSessionId,
        test: agent === undefined,
      },
      request,
      localConnectors.start(record, record.serverName, location, { agent: agent !== undefined }),
      record.local?.signIn === undefined ? undefined : signInHandler(record, location),
    );
    return {
      type: "response",
      response,
      // A program may echo its own key back; every key it holds stays out of agent output.
      secrets: localConnectors.secretsFor(record.connectorId),
      // A new sign-in during the exchange adds cookies; each answer is checked against all of them.
      live: () => localConnectors.credentialsFor(record.connectorId),
    } satisfies SendOutcome;
  });

  /** Deduplicated (first occurrence kept); every project must exist and not be deleted. */
  const checkAvailability = Effect.fn("ConnectorRuntime.checkAvailability")(function* (
    availability: GrantScope,
  ) {
    if (availability.type === "all-projects") return availability;
    const projectIds = [...new Set(availability.projectIds)];
    if (projectIds.length === 0) return { type: "projects", projectIds } satisfies GrantScope;
    const rows = yield* projects
      .list({ projectIds })
      .pipe(
        Effect.mapError(() =>
          extensionsError("state-unavailable", "Projects could not be read. Try again."),
        ),
      );
    const unknown = projectIds.filter((id) => !rows.some((row) => row.projectId === id));
    if (unknown.length > 0) {
      return yield* extensionsError(
        "not-found",
        `${unknown.length === 1 ? "A selected project does not exist" : "Some selected projects do not exist"}: ${unknown.join(", ")}.`,
      );
    }
    return { type: "projects", projectIds } satisfies GrantScope;
  });

  /**
   * Apply credential failures only to the generation that observed them; late old-key errors cannot
   * overwrite a new sign-in. Status publication must not fail the request; auth revision changes
   * only on credential loss/state transition, not repeated status.
   */
  const markStatus = (
    record: ConnectorRecord,
    status: ConnectorRecord["status"],
    lastError: string,
    /** The service refused the sign-in for good: later requests keep hearing this. */
    refusal?: string,
    /** What the request that an open service refused said about signing in. */
    challenge?: SignInChallenge,
  ) =>
    isLive(record.connectorId)
      ? Effect.suspend(() => {
          let marked: ConnectorRecord | undefined;
          return updateRecord(record.connectorId, (current, updatedAt) => {
            marked =
              current.authRevision !== record.authRevision
                ? undefined
                : {
                    ...current,
                    // The same 401 as during Add, but the service used to allow anonymous use.
                    ...(status === "needs-auth" && current.auth.type === "none" && !current.local
                      ? {
                          auth: {
                            type: "oauth" as const,
                            usesOwnClient: false,
                            ...(challenge === undefined ? {} : { challenge }),
                          },
                        }
                      : {}),
                    status,
                    lastError,
                    ...(status !== current.status && status !== "connected"
                      ? { authRevision: current.authRevision + 1 }
                      : {}),
                    updatedAt,
                  };
            return marked ?? current;
          }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (refusal === undefined || marked === undefined) return;
                lifecycles.rememberRefusal(marked, refusal);
              }),
            ),
            Effect.catch((error) =>
              Effect.logWarning("connector status could not be saved", {
                connectorId: record.connectorId,
                reason: error.reason,
              }),
            ),
          );
        })
      : Effect.void;

  // Earlier versions put an open service's 401 in a key repair state with no key to replace.
  const stuckWithoutKey = (record: ConnectorRecord) =>
    record.local === undefined &&
    record.auth.type === "none" &&
    record.status === "needs-credential";
  const requireFirstSignIn = (record: ConnectorRecord, challenge?: SignInChallenge) =>
    markStatus(record, "needs-auth", "Sign in to use this service.", undefined, challenge);
  for (const record of (yield* store.read).connectors) {
    if (stuckWithoutKey(record)) yield* requireFirstSignIn(record);
  }
  /** Learns early whether a server wants a sign-in, so its page offers one before a session fails. */
  const askWhetherSignInIsNeeded = (record: ConnectorRecord) =>
    Effect.promise((signal) =>
      probeConnector({
        url: record.url,
        fetch: controlFetch(policyOf(record), lifetimeOf(record.connectorId)),
        headers: sentHeadersOf(record),
        signal,
      }),
    ).pipe(
      Effect.flatMap((probe) =>
        probe.type === "auth-required" ? requireFirstSignIn(record) : Effect.void,
      ),
    );

  /**
   * An OAuth grant was refused outside the lifecycle lock. Under the lock (so
   * no sign-in can commit in between), the loss is published only if that
   * grant still owns the connector.
   */
  const markGrantLost = (
    connectorId: string,
    grantId: string,
    lastError: string,
    refusal?: string,
  ) =>
    lifecycle(connectorId)
      .withPermits(1)(
        Effect.gen(function* () {
          const current = yield* findRecord(connectorId);
          if (current === undefined) return;
          const entry = yield* loadOAuth(current);
          if (entry?.material.session?.grantId !== grantId) return;
          yield* markStatus(current, "needs-auth", lastError, refusal);
        }),
      )
      .pipe(brokenBy(connectorId, "connector_call", "revoked"));

  /** A borrowed or updated credential is back: bump authRevision so providers refresh stale catalogs. */
  const markConnected = (record: ConnectorRecord) =>
    updateRecord(record.connectorId, (current, updatedAt) =>
      current.authRevision !== record.authRevision ||
      current.status === "connected" ||
      (canRecheckSignIn(record) && !canRecheckSignIn(current))
        ? current
        : {
            ...current,
            status: "connected",
            authRevision: current.authRevision + 1,
            lastError: undefined,
            updatedAt,
          },
    ).pipe(
      Effect.tap(() => Effect.sync(() => sessions.dropConnector(record.connectorId))),
      Effect.ignore,
    );

  const isGitHubDestination = (url: string) =>
    Option.isSome(github) && isCredentialDestination(url, github.value.mcpUrl);

  const accountGone = (account: string) =>
    `Source Control no longer has a GitHub sign-in for ${account}. Sign in to GitHub as ${account} again, or remove GitHub and add it with another account.`;

  /** Source Control's credential for the record's own account; never another account's. */
  const borrow = Effect.fn("ConnectorRuntime.borrow")(function* (
    record: ConnectorRecord,
    auth: Extract<ConnectorAuthRecord, { type: "source-control" }>,
  ) {
    const lost = { type: "lost", message: lostGrantMessage(record) } satisfies Credential;
    if (Option.isNone(github) || !isCredentialDestination(record.url, github.value.mcpUrl)) {
      yield* markStatus(
        record,
        "needs-credential",
        "Scient sends Source Control's GitHub credential only to GitHub's own MCP server.",
      );
      return lost;
    }
    const lent = yield* github.value.get(auth.host, { account: auth.account }).pipe(Effect.result);
    if (Result.isFailure(lent)) {
      yield* Effect.logWarning("connector could not borrow Source Control's credential", {
        connectorId: record.connectorId,
      });
      return { type: "failed", message: lent.failure.message } satisfies Credential;
    }
    const borrowed = Option.getOrUndefined(lent.success);
    const token = borrowed === undefined ? "" : Redacted.value(borrowed.token);
    if (borrowed === undefined || token.length === 0) {
      yield* markStatus(record, "needs-credential", accountGone(auth.account));
      return lost;
    }
    if (record.status !== "connected") yield* markConnected(record);
    return {
      type: "ok",
      headers: { authorization: `Bearer ${token}` },
      accessToken: undefined,
      secrets: [token],
      borrowed,
    } satisfies Credential;
  });

  const readStoredOAuth = Effect.fn("ConnectorRuntime.readStoredOAuth")(function* (
    record: ConnectorRecord,
  ) {
    if (record.auth.type !== "oauth" || record.auth.credentialRef === undefined) {
      return undefined;
    }
    const stored = yield* credentials
      .readOwned(record.auth.credentialRef, {
        type: "connector",
        connectorId: record.connectorId,
      })
      .pipe(
        // A corrupt envelope, like invalid OAuth material below, can only be replaced
        // by a new sign-in. A vault-open failure must still reach the caller.
        Effect.catchIf(
          (error) => error.reason === "invalid-input",
          () => Effect.succeedNone,
        ),
      );
    if (Option.isNone(stored)) return undefined;
    const material = decodeOAuthMaterial(stored.value.material);
    return material === undefined ? undefined : { material, version: stored.value.version };
  });

  const loadOAuth = Effect.fn("ConnectorRuntime.loadOAuth")(function* (record: ConnectorRecord) {
    const cached = oauthCache.get(record.connectorId);
    if (cached) return cached;
    const epoch = cacheEpochs.get(record.connectorId) ?? 0;
    const entry = yield* readStoredOAuth(record);
    // A sign-in, refresh or drop published while this read was in flight wins.
    if ((cacheEpochs.get(record.connectorId) ?? 0) !== epoch) {
      return oauthCache.get(record.connectorId);
    }
    if (entry !== undefined && isLive(record.connectorId)) {
      oauthCache.set(record.connectorId, entry);
    }
    return entry;
  });

  // Retry only the local read. After it succeeds, let the provider discover tools again
  // (or see a confirmed loss) through the usual authorized request path. Never race a
  // refresh publishing a refusal for this revision, or wait for it during session setup.
  const retryDiscovery = (record: ConnectorRecord) =>
    lifecycle(record.connectorId)
      .withPermitsIfAvailable(1)(
        Effect.gen(function* () {
          if (!oauthCache.has(record.connectorId)) {
            // Preparing a chat must not bring up a keychain dialog, or queue behind one.
            if (Option.isSome(accounts) && !(yield* accounts.value.openWithoutPrompt)) return;
            const loaded = yield* loadOAuth(record).pipe(Effect.timeoutOption("250 millis"));
            if (Option.isNone(loaded)) return;
          }
          yield* updateRecord(record.connectorId, (current, updatedAt) =>
            current.authRevision !== record.authRevision
              ? current
              : { ...current, authRevision: current.authRevision + 1, updatedAt },
          );
          lifecycles.clearRediscovery(record);
        }),
      )
      .pipe(Effect.ignore);

  /**
   * Persists a refreshed session of the grant that was read (compare-and-swap
   * on the version read). A conflict is resolved by re-reading: the same grant
   * takes the newer rotation; a different grant wins and ours is revoked.
   * A failed save keeps the rotation in memory for this grant only.
   */
  const commitRefresh = Effect.fn("ConnectorRuntime.commitRefresh")(function* (
    record: ConnectorRecord,
    entry: { readonly material: ConnectorOAuthMaterial; readonly version: number },
    refreshed: ConnectorOAuthSession,
  ) {
    if (record.auth.type !== "oauth" || record.auth.credentialRef === undefined) {
      return { type: "ok", session: refreshed } satisfies RefreshOutcome;
    }
    const ref = record.auth.credentialRef;
    const material = { ...entry.material, session: refreshed };
    publishOAuth(record.connectorId, { material, version: entry.version });
    const saved = yield* credentials
      .replace(ref, encodeOAuthMaterial(material), entry.version)
      .pipe(Effect.exit);
    if (Exit.isSuccess(saved)) {
      publishOAuth(record.connectorId, { material, version: saved.value });
      return { type: "ok", session: refreshed } satisfies RefreshOutcome;
    }
    const failure = Option.getOrUndefined(Exit.findErrorOption(saved));
    if (failure?._tag !== "SecretVersionConflict") {
      yield* Effect.logWarning("connector credential could not be saved; keeping it in memory", {
        connectorId: record.connectorId,
      });
      return { type: "ok", session: refreshed } satisfies RefreshOutcome;
    }
    const stored = yield* readStoredOAuth(record).pipe(Effect.orElseSucceed(() => undefined));
    if (stored?.material.session?.grantId === refreshed.grantId) {
      const merged = { ...stored.material, session: refreshed };
      const retried = yield* credentials
        .replace(ref, encodeOAuthMaterial(merged), stored.version)
        .pipe(Effect.exit);
      publishOAuth(record.connectorId, {
        material: merged,
        version: Exit.isSuccess(retried) ? retried.value : stored.version,
      });
      return { type: "ok", session: refreshed } satisfies RefreshOutcome;
    }
    // Another grant was stored meanwhile: it wins, and the tokens we just obtained go.
    yield* revokeLater(record, refreshed);
    if (stored === undefined || stored.material.session === undefined) {
      publishOAuth(record.connectorId, undefined);
      return { type: "lost", message: lostGrantMessage(record) } satisfies RefreshOutcome;
    }
    publishOAuth(record.connectorId, stored);
    return { type: "ok", session: stored.material.session } satisfies RefreshOutcome;
  });

  const sessionNeedsRefresh = (session: ConnectorOAuthSession, at: number) =>
    session.expiresAt !== undefined && session.expiresAt - TOKEN_REFRESH_LEEWAY_MS <= at;

  /**
   * Re-read the current record under the lifecycle lock: callers may hold pre-sign-in tokens.
   * Refresh single-flight there so queued callers reuse the new grant and any loss is published for
   * the actual current credential.
   */
  const refreshSession = (
    snapshot: ConnectorRecord,
    staleAccessToken: string | undefined,
    detectedBy: CredentialDetector = "connector_call",
  ) =>
    lifecycle(snapshot.connectorId).withPermits(1)(
      // The issuer can spend the old refresh token even if the caller goes away.
      // Waiting for the lock stays interruptible. Removal still aborts the lifetime signal.
      Effect.gen(function* () {
        const record = yield* findRecord(snapshot.connectorId);
        if (record === undefined || record.auth.type !== "oauth" || !isLive(record.connectorId)) {
          return { type: "lost", message: lostGrantMessage(snapshot) } satisfies RefreshOutcome;
        }
        const loaded = yield* loadOAuth(record).pipe(Effect.result);
        if (Result.isFailure(loaded)) return vaultUnavailable;
        const entry = loaded.success;
        const session = entry?.material.session;
        if (entry === undefined || session === undefined) {
          return { type: "lost", message: lostGrantMessage(record) } satisfies RefreshOutcome;
        }
        if (session.accessToken !== staleAccessToken) {
          return { type: "ok", session } satisfies RefreshOutcome;
        }
        const refreshed = yield* Effect.tryPromise({
          try: () =>
            refreshConnectorSession(
              session,
              controlFetch(signInPolicyOf(record), lifetimeOf(record.connectorId)),
              now(),
            ),
          catch: (cause) => new ConnectorUpstreamError({ cause }),
        }).pipe(Effect.exit);
        if (!isLive(record.connectorId)) {
          if (Exit.isSuccess(refreshed)) yield* revokeLater(record, refreshed.value);
          return { type: "lost", message: lostGrantMessage(record) } satisfies RefreshOutcome;
        }
        // The grant being refreshed is gone (or unusable): drop its session from
        // memory and storage, then publish the loss for the record it belongs to.
        const loseGrant = Effect.fn("ConnectorRuntime.loseGrant")(function* (
          lastError: string,
          refusal?: string,
        ) {
          const { session: _dropped, ...withoutSession } = entry.material;
          publishOAuth(record.connectorId, { material: withoutSession, version: entry.version });
          if (record.auth.type === "oauth" && record.auth.credentialRef !== undefined) {
            yield* credentials
              .replace(
                record.auth.credentialRef,
                encodeOAuthMaterial(withoutSession),
                entry.version,
              )
              .pipe(
                Effect.flatMap((version) =>
                  Effect.sync(() =>
                    publishOAuth(record.connectorId, { material: withoutSession, version }),
                  ),
                ),
                Effect.ignore,
              );
          }
          yield* markStatus(record, "needs-auth", lastError, refusal).pipe(
            brokenBy(record.connectorId, detectedBy, "expired"),
          );
          return { type: "lost", message: lostGrantMessage(record) } satisfies RefreshOutcome;
        });
        if (Exit.isSuccess(refreshed)) {
          const saved = yield* commitRefresh(record, entry, refreshed.value);
          if (
            detectedBy === "status_probe" &&
            canRecheckSignIn(record) &&
            saved.type === "ok" &&
            saved.session.grantId === session.grantId &&
            sessionServes(saved.session, record.url)
          )
            yield* markConnected(record);
          return saved;
        }
        const failure = Option.getOrUndefined(Exit.findErrorOption(refreshed))?.cause;
        if (isGrantLost(failure)) {
          const lost = yield* loseGrant(
            "The sign-in expired or was revoked. Sign in again to reconnect.",
            lostGrantMessage(record),
          );
          return { type: "rejected", message: lost.message } satisfies RefreshOutcome;
        }
        yield* Effect.logWarning("connector token refresh failed; keeping the connection", {
          connectorId: record.connectorId,
        });
        return { type: "transient", session } satisfies RefreshOutcome;
      }).pipe(Effect.uninterruptible),
    );

  /**
   * Once a day, each own grant whose token would expire before the next sweep is refreshed, so a
   * refresh token idle between uses stays alive and a revoked one shows "needs sign-in" before an
   * agent hits it. Grants the dev identity home lends are its own to refresh.
   */
  const refreshAhead = Effect.fn("ConnectorRuntime.refreshAhead")(function* () {
    for (const record of (yield* store.read).connectors) {
      if (record.auth.type !== "oauth" || !isLive(record.connectorId)) continue;
      const entry = yield* loadOAuth(record).pipe(Effect.orElseSucceed(() => undefined));
      const session = entry?.material.session;
      if (session?.refreshToken === undefined || session.expiresAt === undefined) continue;
      if (session.expiresAt - REFRESH_AHEAD_MS > (yield* Clock.currentTimeMillis)) continue;
      yield* refreshSession(record, session.accessToken, "status_probe").pipe(Effect.ignore);
    }
  });
  yield* refreshAhead().pipe(
    Effect.ignore,
    Effect.delay(REFRESH_AHEAD_FIRST),
    Effect.repeat(Schedule.spaced(REFRESH_AHEAD_EVERY)),
    Effect.forkScoped,
  );

  /** A grant whose RFC 8707 resource does not cover the connector's address is never sent there. */
  const outsideResource = (record: ConnectorRecord) =>
    markStatus(record, "needs-auth", movedSignInMessage(record)).pipe(
      brokenBy(record.connectorId, "connector_call", "unknown"),
      Effect.as({ type: "lost", message: lostGrantMessage(record) } satisfies Credential),
    );

  const storeHeaders = Effect.fn("ConnectorRuntime.storeHeaders")(function* (
    record: Pick<ConnectorRecord, "connectorId" | "displayName">,
    headers: ReadonlyArray<ExtraHeader>,
  ) {
    if (headers.length === 0) return undefined;
    const ref = yield* credentials.put(
      { type: "connector", connectorId: record.connectorId },
      "header",
      new TextEncoder().encode(encodeExtraHeaders(headers)),
      { label: `${record.displayName} headers` },
    );
    return { ref, names: headers.map(({ name, secret }) => ({ name, secret })) };
  });

  const extraHeadersOf = Effect.fn("ConnectorRuntime.extraHeadersOf")(function* (
    record: Pick<ConnectorRecord, "connectorId" | "headers">,
  ) {
    if (record.headers === undefined) return [];
    const stored = yield* credentials.readOwned(record.headers.ref, {
      type: "connector",
      connectorId: record.connectorId,
    });
    const headers = Option.flatMap(stored, ({ material }) =>
      decodeExtraHeaders(new TextDecoder().decode(material)),
    );
    if (Option.isNone(headers))
      return yield* extensionsError("state-unavailable", "Scient couldn't read its headers.");
    return headers.value;
  });

  /** What every request to a connector carries: its sign-in or key, and its extra headers. */
  const credentialFor = Effect.fn("ConnectorRuntime.credentialFor")(function* (
    record: ConnectorRecord,
    scope?: McpInvocationScope,
  ) {
    const credential: Credential = yield* signInFor(record, scope);
    if (credential.type !== "ok" || record.headers === undefined) return credential;
    const extra = yield* extraHeadersOf(record).pipe(Effect.option);
    if (Option.isNone(extra)) return vaultUnavailable;
    return {
      ...credential,
      headers: { ...headerFields(extra.value), ...credential.headers },
      secrets: [...credential.secrets, ...headerSecrets(extra.value)],
    } satisfies Credential;
  });

  const signInFor = Effect.fn("ConnectorRuntime.signInFor")(function* (
    record: ConnectorRecord,
    scope?: McpInvocationScope,
  ) {
    if (!isLive(record.connectorId)) {
      return { type: "lost", message: lostGrantMessage(record) } satisfies Credential;
    }
    const plugin = pluginHttp.get(record.connectorId);
    if (plugin) {
      const resolved = yield* plugin.authorize(scope).pipe(Effect.result);
      if (
        resolved._tag === "Failure" ||
        !resolved.success.secrets.every((secret) => secret.length > 0 && !/[\r\n\0]/.test(secret))
      )
        return { type: "lost", message: lostGrantMessage(record) } satisfies Credential;
      return { type: "ok", ...resolved.success, accessToken: undefined } satisfies Credential;
    }
    const auth = record.auth;
    switch (auth.type) {
      case "none":
        return {
          type: "ok",
          headers: {},
          accessToken: undefined,
          secrets: [],
        } satisfies Credential;
      case "credential": {
        // An owned key kept in Accounts too is read from there; its typed copy is for older builds.
        const accountRef = auth.storage === "bound" ? auth.credentialRef : auth.accountRef;
        // The row as it was before the read: the gate as the request leaves refuses any edit since.
        const boundId = accountRef === undefined ? Option.none() : boundAccountId(accountRef);
        const since =
          Option.isSome(boundId) && Option.isSome(accounts)
            ? yield* accounts.value
                .rowVersion(boundId.value)
                .pipe(Effect.orElseSucceed(() => undefined))
            : undefined;
        const stored = yield* accountRef !== undefined
          ? Option.isSome(accounts)
            ? accounts.value
                .resolveBound(accountRef, {
                  kind: "connector",
                  connectorId: record.connectorId,
                  origin: new URL(record.url).origin,
                  // A key the person bound already worked in the connector's own style.
                  ...(auth.storage === "bound" ? {} : { auth: connectorKeyAuth(auth) }),
                })
                .pipe(
                  Effect.map((value) => Option.some(Redacted.value(value))),
                  Effect.orElseSucceed(() => Option.none<string>()),
                )
            : Effect.succeed(Option.none<string>())
          : credentials
              .readOwned(auth.credentialRef, {
                type: "connector",
                connectorId: record.connectorId,
              })
              .pipe(
                Effect.map(Option.map((value) => new TextDecoder().decode(value.material))),
                Effect.orElseSucceed(() => Option.none<string>()),
              );
        if (Option.isNone(stored)) {
          yield* markStatus(record, "needs-credential", "The stored credential is missing.");
          return { type: "lost", message: lostGrantMessage(record) } satisfies Credential;
        }
        const value = stored.value;
        if (!hasEverySecret(auth.strategy, value)) {
          yield* markStatus(
            record,
            "needs-credential",
            "The stored credential has an empty password. Add the service again with its password.",
          );
          return { type: "lost", message: lostGrantMessage(record) } satisfies Credential;
        }
        return {
          type: "ok",
          headers: credentialHeadersFor(auth, value),
          accessToken: undefined,
          secrets: enteredSecrets(auth.strategy, value),
          ...(since ? { accountVersion: since } : {}),
        } satisfies Credential;
      }
      case "oauth": {
        const loaded = yield* loadOAuth(record).pipe(Effect.result);
        if (loaded._tag === "Failure") {
          // A failed read says nothing about this grant. Do not fall back to another identity.
          return vaultUnavailable;
        }
        const entry = loaded.success;
        let session = entry?.material.session;
        // This app's own sign-in comes first; without one, the dev identity home may lend one.
        if (
          session === undefined &&
          (auth.credentialRef === undefined || entry !== undefined) &&
          !canRecheckSignIn(record) &&
          devBroker?.binds(record.connectorId, record.url) === true
        ) {
          return yield* leasedCredential(
            record,
            refusedBorrowedTokens.get(record.connectorId)?.at(-1),
          );
        }
        if (session === undefined) {
          if (record.status === "connected") {
            yield* markStatus(record, "needs-auth", MISSING_SIGN_IN, lostGrantMessage(record)).pipe(
              brokenBy(record.connectorId, "connector_call", "unknown"),
            );
          }
          return { type: "lost", message: lostGrantMessage(record) } satisfies Credential;
        }
        const held = oauthSecrets(entry?.material);
        if (
          sessionNeedsRefresh(session, yield* Clock.currentTimeMillis) &&
          session.refreshToken !== undefined
        ) {
          const refreshed = yield* refreshSession(record, session.accessToken);
          if (refreshed.type !== "ok" && refreshed.type !== "transient") {
            return refreshed satisfies Credential;
          }
          session = refreshed.session;
        }
        if (!sessionServes(session, record.url)) return yield* outsideResource(record);
        return {
          type: "ok",
          headers: { authorization: `Bearer ${session.accessToken}` },
          accessToken: session.accessToken,
          secrets: [...held, ...sessionSecrets(session)],
        } satisfies Credential;
      }
      case "source-control":
        return yield* borrow(record, auth);
    }
  });

  /**
   * A token from the dev identity home, asked for on every use so a sign-out, new account or
   * closed home there takes effect at once. The home refreshes; an unreachable home is a pause,
   * never a reason to sign in here.
   */
  const leasedCredential = Effect.fn("ConnectorRuntime.leasedCredential")(function* (
    record: ConnectorRecord,
    /** SHA-256 of the token a service refused; the home lends a renewed one or none. */
    staleTokenHash: string | undefined,
  ) {
    const ask = (stale: string | undefined) =>
      devBroker!.lease({
        connectorId: record.connectorId,
        url: record.url,
        ...(stale === undefined ? {} : { staleTokenHash: stale }),
      });
    const refusedHere = (token: string) =>
      (refusedBorrowedTokens.get(record.connectorId) ?? []).includes(tokenHash(token));
    let lease = yield* ask(staleTokenHash);
    // The home lends a token refused here after the one named: it renews that one instead.
    if (
      lease.status === "ok" &&
      refusedHere(lease.accessToken) &&
      tokenHash(lease.accessToken) !== staleTokenHash
    ) {
      lease = yield* ask(tokenHash(lease.accessToken));
    }
    if (
      lease.status === "ok" &&
      (refusedHere(lease.accessToken) || tokenHash(lease.accessToken) === staleTokenHash)
    ) {
      return { type: "failed", message: refusedBorrowedSignInMessage(record) } satisfies Credential;
    }
    if (lease.status !== "ok" || lease.accessToken.length === 0) {
      return {
        type: "failed",
        message:
          lease.status === "needs-sign-in"
            ? `${record.displayName} needs a sign-in in Scient (Dev) · identity, which this dev app borrows it from.`
            : `${record.displayName} is borrowed from Scient (Dev) · identity, which is not running. Start it, then retry.`,
      } satisfies Credential;
    }
    return {
      type: "ok",
      headers: { authorization: `Bearer ${lease.accessToken}` },
      accessToken: lease.accessToken,
      secrets: [lease.accessToken],
      brokeredGrant: lease.grantId,
    } satisfies Credential;
  });

  /**
   * After a 401 to a borrowed credential: Source Control forgets that token, and the request is
   * sent once more only with a different one for the same account.
   */
  const replayBorrowed = Effect.fn("ConnectorRuntime.replayBorrowed")(function* (
    record: ConnectorRecord,
    auth: Extract<ConnectorAuthRecord, { type: "source-control" }>,
    refused: AppliedCredential,
    replay: (next: AppliedCredential) => Effect.Effect<ReplayResult>,
    scope?: McpInvocationScope,
  ) {
    const message = refusedKeyMessage(record);
    const rejected = Effect.gen(function* () {
      rejectedCredentialFingerprints.set(record.connectorId, secretFingerprint(refused.secrets));
      yield* markStatus(record, "needs-credential", message, message).pipe(
        brokenBy(record.connectorId, "connector_call", "rejected"),
      );
      return { type: "rejected", message } satisfies SendOutcome;
    });
    if (Option.isNone(github) || refused.borrowed === undefined) return yield* rejected;
    yield* github.value.invalidate(auth.host, refused.borrowed);
    const next: Credential = yield* credentialFor(record, scope);
    // Source Control has no other token for the account (and has said so): the refusal stands.
    if (next.type === "lost" && isLive(record.connectorId)) {
      rejectedCredentialFingerprints.set(record.connectorId, secretFingerprint(refused.secrets));
      const latest = (yield* findRecord(record.connectorId)) ?? record;
      yield* markStatus(latest, "needs-credential", message, message).pipe(
        brokenBy(record.connectorId, "connector_call", "rejected"),
      );
      return { type: "rejected", message } satisfies SendOutcome;
    }
    if (next.type !== "ok") return next satisfies SendOutcome;
    if (!isLive(record.connectorId)) {
      return { type: "lost", message: lostGrantMessage(record) } satisfies SendOutcome;
    }
    if (
      next.borrowed === undefined ||
      Redacted.value(next.borrowed.token) === Redacted.value(refused.borrowed.token)
    ) {
      return yield* rejected;
    }
    const result = yield* replay(next);
    if (result.type !== "refused") return result;
    yield* github.value.invalidate(auth.host, next.borrowed);
    return yield* rejected;
  });

  /**
   * Sends one upstream request with the credential applied. On 401 with OAuth:
   * one forced refresh, then one replay of the same buffered request. Every
   * send is aborted by a disconnect and refused once the connector is gone.
   */
  const sendAuthorized = Effect.fn("ConnectorRuntime.sendAuthorized")(function* (
    record: ConnectorRecord,
    request: {
      readonly method: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: Uint8Array | string | undefined;
      readonly signal: AbortSignal | undefined;
    },
    fetch: (url: string, init: RequestInit) => Promise<Response>,
    scope?: McpInvocationScope,
    /** The person asked to check it: a key refused before is tried once more. */
    recheck = false,
  ) {
    const lifetime = lifetimeOf(record.connectorId);
    const signal =
      request.signal === undefined ? lifetime : AbortSignal.any([request.signal, lifetime]);
    const send = (headers: Readonly<Record<string, string>>) =>
      Effect.tryPromise({
        try: () =>
          fetch(record.url, {
            method: request.method,
            headers: { ...sentHeadersOf(record), ...request.headers, ...headers },
            ...(request.body === undefined
              ? {}
              : { body: request.body as NonNullable<RequestInit["body"]> }),
            signal,
          }),
        catch: (cause) => new ConnectorUpstreamError({ cause }),
      }).pipe(
        Effect.tap((response) =>
          Effect.annotateCurrentSpan("http.response.status_code", response.status),
        ),
        Effect.withSpan("ConnectorRuntime.upstreamHeaders", {
          attributes: { "http.request.method": request.method },
        }),
        Effect.exit,
      );
    const gone = { type: "lost", message: lostGrantMessage(record) } satisfies SendOutcome;
    const refusedCredential = credentialVerdict(record, signal);

    const credential: Credential = yield* credentialFor(record, scope);
    if (credential.type !== "ok") return credential satisfies SendOutcome;
    if (!isLive(record.connectorId)) return gone;
    const currentFingerprint =
      credential.secrets.length > 0 ? secretFingerprint(credential.secrets) : undefined;
    // The same key the service refused is not sent again until it changes or the person checks.
    if (
      !recheck &&
      record.auth.type !== "oauth" &&
      currentFingerprint !== undefined &&
      rejectedCredentialFingerprints.get(record.connectorId) === currentFingerprint
    ) {
      return { type: "rejected", message: refusedKeyMessage(record) } satisfies SendOutcome;
    }
    // An Accounts key's outcome on this connector, so a refusal shows on the key's uses.
    const boundKey =
      record.auth.type === "credential"
        ? boundAccountId(
            record.auth.storage === "bound"
              ? record.auth.credentialRef
              : (record.auth.accountRef ?? record.auth.credentialRef),
          )
        : Option.none();
    // An Accounts key is checked once more as the request leaves: Off, Remove, a narrower scope
    // or a new value or site since the read wins. A key read with no version can't be checked.
    if (
      Option.isSome(boundKey) &&
      Option.isSome(accounts) &&
      (credential.accountVersion === undefined ||
        !(yield* accounts.value
          .authorizeUse(
            { projectId: undefined, unattended: true },
            { type: "account", accountId: boundKey.value },
            {
              origin: new URL(record.url).origin,
              key: { kind: "connector", id: record.connectorId },
              linked: true,
              since: credential.accountVersion,
            },
          )
          .pipe(Effect.isSuccess)))
    )
      return gone;
    const first = yield* send(credential.headers);
    if (Exit.isFailure(first)) {
      if (!isLive(record.connectorId)) return gone;
      return egressFailed(
        record,
        Option.getOrUndefined(Exit.findErrorOption(first))?.cause,
        credential.secrets,
      ) satisfies SendOutcome;
    }
    const firstVerdict = yield* refusedCredential(first.value, credential.secrets);
    if (Option.isSome(boundKey) && Option.isSome(accounts) && accounts.value.reportKeyUse) {
      if (firstVerdict.refused || first.value.ok)
        yield* accounts.value
          .reportKeyUse(
            boundKey.value,
            { kind: "connector", id: record.connectorId },
            firstVerdict.refused ? "refused" : "ok",
            typedDigest(credential.secrets[0] ?? ""),
          )
          .pipe(Effect.exit);
    }
    if (!firstVerdict.refused) {
      if (first.value.ok && rejectedCredentialFingerprints.delete(record.connectorId)) {
        if (pluginHttp.has(record.connectorId)) {
          pluginRefusalBindingRevisions.delete(record.connectorId);
          bumpPluginKeyRevision(record.connectorId);
          yield* publishChange;
        }
      }
      return {
        type: "response",
        response: first.value,
        secrets: credential.secrets,
        ...(firstVerdict.forbidden === undefined ? {} : { forbidden: firstVerdict.forbidden }),
      } satisfies SendOutcome;
    }
    if (pluginHttp.has(record.connectorId)) {
      if (
        currentFingerprint !== undefined &&
        rejectedCredentialFingerprints.get(record.connectorId) !== currentFingerprint
      ) {
        rejectedCredentialFingerprints.set(record.connectorId, currentFingerprint);
        pluginRefusalBindingRevisions.set(record.connectorId, yield* accountsBindingRevision);
        bumpPluginKeyRevision(record.connectorId);
        yield* publishChange;
      }
      // This transient registration has no persisted connector status and no OAuth grant.
      // Hand the rejected exchange back without awaiting an untrusted response body's cancel.
      return {
        type: "rejected",
        response: first.value,
        message: pluginKeyRefusalMessage(record),
      } satisfies SendOutcome;
    }
    yield* cancelBody(first.value);

    // A replacement gets one send. Each source decides what to do if it is refused again.
    // Redaction always covers both attempts. A borrowed token is checked on its own, while
    // a refreshed session still sends the original connector's extra headers.
    const replay = Effect.fnUntraced(function* (
      replacement: Pick<AppliedCredential, "headers" | "secrets">,
      source: "borrowed" | "refreshed",
    ) {
      const secrets = [...credential.secrets, ...replacement.secrets];
      const sent = yield* send(replacement.headers);
      if (Exit.isFailure(sent)) {
        if (source === "refreshed" && !isLive(record.connectorId)) return gone;
        return egressFailed(
          record,
          Option.getOrUndefined(Exit.findErrorOption(sent))?.cause,
          secrets,
        );
      }
      const verdict = yield* refusedCredential(
        sent.value,
        source === "refreshed" ? secrets : replacement.secrets,
      );
      if (verdict.refused) {
        yield* cancelBody(sent.value);
        return { type: "refused" } as const;
      }
      return {
        type: "response",
        response: sent.value,
        secrets,
        ...(verdict.forbidden === undefined ? {} : { forbidden: verdict.forbidden }),
      } satisfies SendOutcome;
    });
    if (record.auth.type === "source-control" && credential.borrowed !== undefined) {
      return yield* replayBorrowed(
        record,
        record.auth,
        credential,
        (next) => replay(next, "borrowed"),
        scope,
      );
    }
    if (record.auth.type === "none") {
      // Its handshake may stay open: only this answer says where its sign-in is. One that a
      // followed move brought is another address's.
      const said = cameAfterRedirect(first.value)
        ? undefined
        : extractWWWAuthenticateParams(first.value);
      yield* requireFirstSignIn(
        record,
        said &&
          signInChallengeOf(
            { resourceMetadata: said.resourceMetadataUrl?.href, scope: said.scope },
            credential.secrets,
          ),
      );
      return {
        type: "rejected",
        message: `${record.displayName} now requires sign-in. Ask the user to sign in from Scient Settings → Extensions, then retry.`,
      } satisfies SendOutcome;
    }
    if (record.auth.type !== "oauth") {
      if (currentFingerprint !== undefined) {
        rejectedCredentialFingerprints.set(record.connectorId, currentFingerprint);
      }
      const rejectedMessage = refusedKeyMessage(record);
      yield* markStatus(
        record,
        "needs-credential",
        "The service rejected the stored credential.",
        rejectedMessage,
      ).pipe(brokenBy(record.connectorId, "connector_call", "rejected"));
      return {
        type: "rejected",
        message: rejectedMessage,
      } satisfies SendOutcome;
    }
    if (credential.brokeredGrant !== undefined && credential.accessToken !== undefined) {
      // The home refreshes the grant it owns; this app only asks for the new token once.
      const refusedHash = refuseBorrowedToken(record.connectorId, credential.accessToken);
      const leased: Credential = yield* leasedCredential(record, refusedHash);
      if (leased.type !== "ok") return leased satisfies SendOutcome;
      const refusedBorrowed = {
        type: "rejected",
        message: refusedBorrowedSignInMessage(record),
      } satisfies SendOutcome;
      // The refused token itself is never sent again.
      if (leased.accessToken === credential.accessToken) return refusedBorrowed;
      // Signed in again at the home meanwhile: never repeat the request as another account.
      if (leased.brokeredGrant !== credential.brokeredGrant) {
        return {
          type: "failed",
          message: `${record.displayName} was signed in again in Scient (Dev) · identity. Retry to use that account.`,
        } satisfies SendOutcome;
      }
      const result = yield* replay(
        { headers: { ...credential.headers, ...leased.headers }, secrets: leased.secrets },
        "borrowed",
      );
      if (result.type !== "refused") return result;
      if (leased.accessToken !== undefined)
        refuseBorrowedToken(record.connectorId, leased.accessToken);
      return refusedBorrowed;
    }
    const refreshed = yield* refreshSession(record, credential.accessToken);
    if (refreshed.type !== "ok" && refreshed.type !== "transient") {
      return refreshed satisfies SendOutcome;
    }
    if (refreshed.type === "transient") {
      return {
        type: "failed",
        message: `${record.displayName} could not refresh its sign-in right now. Retry shortly.`,
      } satisfies SendOutcome;
    }
    if (!isLive(record.connectorId)) return gone;
    if (!sessionServes(refreshed.session, record.url)) {
      return (yield* outsideResource(record)) satisfies SendOutcome;
    }
    const result = yield* replay(
      {
        headers: {
          ...credential.headers,
          authorization: `Bearer ${refreshed.session.accessToken}`,
        },
        secrets: sessionSecrets(refreshed.session),
      },
      "refreshed",
    );
    if (result.type !== "refused") return result;
    // Only if the refused grant still owns the connector: a sign-in may have
    // committed while this replay was in flight.
    const checked = yield* markGrantLost(
      record.connectorId,
      refreshed.session.grantId,
      "The service no longer accepts this sign-in.",
      lostGrantMessage(record),
    ).pipe(Effect.result);
    if (Result.isFailure(checked)) return vaultUnavailable;
    return { type: "rejected", message: lostGrantMessage(record) } satisfies SendOutcome;
  });

  /** Adding GitHub, whatever its sign-in, is the user's go to connect it again. */
  const withNewRecord = Effect.fn("ConnectorRuntime.withNewRecord")(function* (
    current: ConnectorStateData,
    record: ConnectorRecord,
    options: {
      /** `restore`: Undo brings back one connection among others to its address. */
      readonly mode?: "add" | "restore";
      /** This project chooses the new connection, even if an earlier choice was removed. */
      readonly chooseIn?: ProjectId;
      /** `record.serverName` as it is, or not at all. */
      readonly exactName?: boolean;
      /** It was known by `record.serverName` before, so it is again while that is free. */
      readonly keepsName?: boolean;
    } = {},
  ) {
    const others = current.connectors;
    const duplicate = duplicateConnection(others, record, options.mode ?? "add");
    if (duplicate) {
      return yield* extensionsError(
        "invalid-input",
        record.accountLabel === undefined || duplicate.accountLabel === undefined
          ? `This service is already connected as ${duplicate.displayName}.`
          : `The account name “${duplicate.accountLabel}” is already in use for ${duplicate.displayName}.`,
      );
    }
    const taken = new Set(others.map((existing) => existing.serverName));
    if (
      options.exactName === true &&
      (taken.has(record.serverName) || isReservedConnectorServerName(record.serverName))
    )
      return yield* extensionsError(
        "invalid-input",
        `Another connector is already named ${record.serverName}.`,
      );
    const serverName =
      options.exactName === true ||
      ((options.mode === "restore" || options.keepsName === true) &&
        !taken.has(record.serverName) &&
        !isReservedConnectorServerName(record.serverName))
        ? record.serverName
        : uniqueServerName(record.serverName, taken);
    const created: ConnectorRecord = { ...record, serverName };
    const chooseIn = options.chooseIn;
    const view = choiceViewOf(current);
    const next: ConnectorStateData = {
      connectors: [...current.connectors, created],
      githubFromSourceControlDeclined:
        current.githubFromSourceControlDeclined && !isGitHubDestination(record.url),
      ...(chooseIn !== undefined
        ? {
            projectChoices: withProjectChoice(
              { ...view, records: [...view.records, created] },
              created,
              chooseIn,
              true,
            ),
          }
        : {}),
    };
    return [created, next] as const;
  });

  const commitNewRecord = (
    record: ConnectorRecord,
    {
      chooseIn,
      exactName = false,
      move,
    }: {
      readonly chooseIn?: ProjectId | undefined;
      readonly exactName?: boolean;
      readonly move?: SettingsMove | undefined;
    } = {},
  ) =>
    store.update(
      (current) => {
        if (move && choiceFieldsOf(record, choiceViewOf(current)).withheldIn?.length)
          return Effect.fail(
            extensionsError(
              "unsupported",
              current.connectors.some((existing) => existing.url === record.url)
                ? "A project uses another connector for this address, so it would not get this one. The server stays in settings."
                : "A project still counts on a connector for this address that was removed, so it would not get this one. The server stays in settings.",
            ),
          );
        return withNewRecord(
          current,
          move ? { ...record, enabled: move.enabled, movedFromSettings: true } : record,
          {
            ...(chooseIn === undefined ? {} : { chooseIn }),
            exactName,
          },
        );
      },
      move && { connectorId: record.connectorId, turnOff: move.turnOff },
    );

  const newConnectorId = random
    .randomBytes(12)
    .pipe(
      Effect.map((bytes) => ConnectorId.make(`con_${Buffer.from(bytes).toString("base64url")}`)),
    );

  const checkUrl = (raw: string, policy: ConnectorEgressPolicy) => {
    const checked = checkConnectorUrl(raw, policy);
    return isConnectorEgressRejected(checked)
      ? Effect.fail(extensionsError("invalid-input", checked.message))
      : Effect.succeed(checked.href);
  };

  const probeFailure = (
    result: Exclude<ConnectorProbeResult, { type: "open" | "auth-required" }>,
    name = "This service",
    secrets: ReadonlyArray<string | undefined> = [],
  ) =>
    result.type !== "moved"
      ? extensionsError(
          result.type === "busy" ? "unreachable" : result.type,
          result.type === "busy"
            ? `${name} is busy right now. Try again in a minute.`
            : result.message,
        )
      : offeredMove(result.url, secrets) === undefined
        ? extensionsError("unreachable", REDIRECT_REFUSED_MESSAGE)
        : new ExtensionsError({
            reason: "unreachable",
            message: `${name} moved to ${result.url}.`,
            movedTo: result.url,
          });

  const emptySecret = (what: string) =>
    extensionsError("invalid-input", `Enter the ${what}; it cannot be empty.`);

  /** GitHub with Source Control's account. Adding it again repoints the one already there. */
  const connectSourceControl = Effect.fn("ConnectorRuntime.connectSourceControl")(
    function* (input: {
      readonly url: string;
      readonly policy: ConnectorEgressPolicy;
      readonly source: ConnectorRecord["source"];
      readonly addressClass: ConnectorAddressClass | undefined;
      readonly displayName: string;
      readonly description: string | undefined;
      readonly account: string | undefined;
      readonly agents: ConnectorRecord["agents"];
      readonly accountLabel: string | undefined;
      readonly availability: GrantScope;
      readonly projectId: ProjectId | undefined;
    }) {
      if (Option.isNone(github) || !isCredentialDestination(input.url, github.value.mcpUrl)) {
        return yield* extensionsError(
          "invalid-input",
          "Source Control's GitHub account connects only GitHub's own MCP server.",
        );
      }
      const source = github.value;
      const lent = yield* source
        .get("github.com", input.account === undefined ? undefined : { account: input.account })
        .pipe(Effect.mapError((error) => extensionsError("unreachable", error.message)));
      if (Option.isNone(lent)) {
        return yield* extensionsError(
          "sign-in-failed",
          input.account === undefined
            ? "Source Control has no GitHub account. Sign in with GitHub first."
            : `Source Control has no GitHub sign-in for ${input.account}.`,
        );
      }
      const probe = yield* Effect.promise((signal) =>
        probeConnector({
          signal,
          url: input.url,
          fetch: controlFetch(input.policy),
          headers: { authorization: `Bearer ${Redacted.value(lent.value.token)}` },
        }),
      );
      if (probe.type === "auth-required") {
        yield* source.invalidate("github.com", lent.value);
        return yield* extensionsError(
          "sign-in-failed",
          "GitHub refused Source Control's credential. Check the sign-in in Settings → Source Control.",
        );
      }
      if (probe.type !== "open")
        return yield* probeFailure(probe, input.displayName, [Redacted.value(lent.value.token)]);
      const auth = {
        type: "source-control",
        host: "github.com",
        account: lent.value.login,
      } as const;
      const updatedAt = yield* isoNow;
      const record: ConnectorRecord = {
        connectorId: yield* newConnectorId,
        serverName: serverNameBaseOf(input.displayName, input.accountLabel),
        displayName: input.displayName,
        ...(input.accountLabel === undefined ? {} : { accountLabel: input.accountLabel }),
        ...(input.description === undefined ? {} : { description: input.description }),
        url: input.url,
        source: input.source,
        ...(input.addressClass === undefined ? {} : { addressClass: input.addressClass }),
        auth,
        status: "connected",
        enabled: true,
        authRevision: 0,
        availability: input.availability,
        ...(input.agents === undefined ? {} : { agents: input.agents }),
        createdAt: updatedAt,
        updatedAt,
      };
      const connected = yield* store.update((current) => {
        // A labelled add is another account: it never repoints the one already there.
        const existing =
          input.accountLabel === undefined
            ? current.connectors.find(
                (entry) =>
                  entry.auth.type === "source-control" &&
                  entry.accountLabel === undefined &&
                  isLive(entry.connectorId) &&
                  isCredentialDestination(entry.url, source.mcpUrl),
              )
            : undefined;
        if (existing === undefined)
          return withNewRecord(
            current,
            record,
            input.projectId === undefined || input.accountLabel === undefined
              ? {}
              : { chooseIn: input.projectId },
          );
        // A project-only add must never swap the credential used by other projects.
        if (input.projectId !== undefined) {
          return Effect.fail(
            extensionsError(
              "invalid-input",
              "GitHub is already connected. Choose Add another account on its page to use a different account in this project.",
            ),
          );
        }
        const repointed: ConnectorRecord = {
          ...existing,
          ...(input.agents === undefined ? {} : { agents: input.agents }),
          auth,
          status: "connected",
          lastError: undefined,
          authRevision:
            existing.auth.type === "source-control" && existing.auth.account === auth.account
              ? existing.authRevision
              : existing.authRevision + 1,
          updatedAt,
        };
        return Effect.succeed([
          repointed,
          {
            ...current,
            connectors: current.connectors.map((entry) => (entry === existing ? repointed : entry)),
            githubFromSourceControlDeclined: false,
          },
        ] as const);
      });
      yield* publishChange;
      return {
        connector: yield* summaryOf(connected),
        nextStep: "ready",
      } satisfies ConnectorAddResult;
    },
  );

  /** The folder and keys first, then the record; a failed commit removes what was made. */
  const addLocal = Effect.fn("ConnectorRuntime.addLocal")(function* (
    input: Parameters<ConnectorRuntimeShape["add"]>[0],
    target: Extract<
      ConnectorAddInput["target"],
      {
        readonly type:
          | "local-bundle"
          | "local-command"
          | "local-package"
          | "local-import"
          | "registry-bundle";
      }
    >,
    availability: GrantScope,
    move?: SettingsMove,
  ) {
    const connectorId = yield* newConnectorId;
    const prepared = yield* localConnectors.prepare(
      connectorId,
      target,
      input.displayName,
      move !== undefined,
    );
    const createdAt = yield* isoNow;
    const description = input.description ?? prepared.description;
    const record: ConnectorRecord = {
      connectorId,
      serverName: input.serverName ?? prepared.displayName,
      displayName: prepared.displayName,
      ...(description === undefined ? {} : { description }),
      url: `scient-local:${connectorId}`,
      source:
        prepared.registry === undefined
          ? { type: "local" }
          : { type: "local", registry: prepared.registry },
      auth: { type: "none" },
      status: "connected",
      enabled: true,
      authRevision: 0,
      availability,
      ...(input.agents === undefined ? {} : { agents: input.agents }),
      createdAt,
      updatedAt: createdAt,
      local: { ...prepared.local, changedBy: input.changedBy ?? "you" },
    };
    const committed = yield* commitNewRecord(record, {
      exactName: input.serverName !== undefined,
      move,
    }).pipe(Effect.tapError(() => prepared.cleanup));
    yield* publishChange;
    return {
      connector: yield* summaryOf(committed),
      nextStep: "ready",
    } satisfies ConnectorAddResult;
  });

  /** A folder with the launch a plugin declares, for the connector `connectorId`. */
  const preparePluginProgram = (
    connectorId: ConnectorId,
    server: { readonly displayName: string; readonly description: string | undefined },
    program: PluginProgram,
  ) =>
    localConnectors.prepare(
      connectorId,
      {
        type: "plugin-program",
        name: server.displayName,
        description: server.description,
        program,
      },
      server.displayName,
    );

  const addFromPlugin: ConnectorRuntimeShape["addFromPlugin"] = Effect.fn(
    "ConnectorRuntime.addFromPlugin",
  )(function* (input) {
    const { connectorId } = input;
    const source = { type: "plugin", pluginId: input.pluginId } as const;
    /** What it does without: its removal by the person came later than the plugin's wish for it. */
    const stays = (state: ConnectorStateData) => {
      const removedAt =
        state.kept?.find((entry) => entry.record.connectorId === connectorId)?.removedAt ??
        state.removed?.find((entry) => entry.record.connectorId === connectorId)?.removedAt;
      return (
        state.connectors.some((record) => record.connectorId === connectorId) ||
        (removedAt !== undefined && removedAt !== input.despite)
      );
    };
    const make = Effect.gen(function* () {
      if (stays(yield* store.read)) return undefined;
      const place =
        input.program !== undefined
          ? yield* preparePluginProgram(connectorId, input, input.program).pipe(
              Effect.map(({ local, cleanup, description }) => ({
                description,
                cleanup,
                record: {
                  url: `scient-local:${connectorId}`,
                  local: { ...local, changedBy: "you" as const },
                },
              })),
            )
          : yield* Effect.gen(function* () {
              const addressClass = yield* Effect.promise(() => classifyTypedAddress(input.url));
              if (isConnectorEgressRejected(addressClass))
                return yield* extensionsError("invalid-input", addressClass.message);
              const url = yield* checkUrl(
                input.url,
                egressPolicyFor(input.url, source, addressClass),
              );
              const headers = input.headers ?? {};
              return {
                description: undefined,
                cleanup: Effect.void,
                record: {
                  url,
                  pluginUrl: url,
                  addressClass,
                  ...(Object.keys(headers).length === 0 ? {} : { fixedHeaders: headers }),
                },
              };
            });
      const createdAt = yield* isoNow;
      const description = input.description?.trim() || place.description;
      const fresh: ConnectorRecord = {
        connectorId,
        serverName: input.displayName,
        displayName: input.displayName,
        ...(description ? { description } : {}),
        source,
        // Installing never signs in. Many servers need no sign-in, so each is used as it is until
        // it asks for one: to the check below, or to a session.
        auth: { type: "none" },
        status: "connected",
        enabled: true,
        suspended: input.suspended ?? false,
        availability: { type: "all-projects" },
        authRevision: 0,
        createdAt,
        updatedAt: createdAt,
        ...place.record,
      };
      const created = yield* store
        .update((current) => {
          if (stays(current)) return Effect.succeed([undefined, current] as const);
          const kept = current.kept?.find(
            (entry) => entry.record.connectorId === connectorId,
          )?.record;
          if (kept === undefined) return withNewRecord(current, fresh);
          return withNewRecord(current, asItWasKept(fresh, kept), { keepsName: true }).pipe(
            Effect.map(
              ([record, next]) =>
                [
                  record,
                  {
                    ...next,
                    projectChoices: choicesAfterMove(choiceViewOf(current), kept, record.url),
                  },
                ] as const,
            ),
          );
        })
        .pipe(Effect.tapError(() => place.cleanup));
      if (created === undefined) {
        yield* place.cleanup.pipe(Effect.ignore);
        return undefined;
      }
      startsAnew(connectorId);
      return created;
    });
    const created = yield* authoring.exclusive(connectorId)(
      lifecycle(connectorId).withPermits(1)(make),
    );
    if (created === undefined) return;
    yield* publishChange;
    // Not awaited: an install must not wait for, or fail on, a server that is slow or offline.
    if (isOn(created) && created.local === undefined)
      yield* askWhetherSignInIsNeeded(created).pipe(Effect.forkIn(runtimeScope));
  });

  type Add = ConnectorRuntimeShape["add"];
  const add: Add = Effect.fn("ConnectorRuntime.add")(function* (given, move) {
    // A web address another app uses is added like a typed one, with the headers it sends.
    const imported =
      given.target.type === "local-import"
        ? yield* localConnectors.importedRemote(given.target)
        : undefined;
    // Authorization is the primary key. Its token is hidden by itself too.
    const authorized =
      given.credential === undefined &&
      given.headers?.some(({ name }) => name.toLowerCase() === "authorization")
        ? {
            headers: undefined,
            ...hostedAccessOf(
              given.headers.map((header) => ({ ...header, value: header.value ?? "" })),
            ),
          }
        : {};
    const input: Parameters<ConnectorRuntimeShape["add"]>[0] =
      imported === undefined || given.target.type !== "local-import"
        ? { ...given, ...authorized }
        : {
            ...given,
            target: { type: "url", url: imported.url },
            displayName: given.displayName ?? given.target.name,
            credential: imported.credential,
            headers: imported.headers,
          };
    const target = input.target;
    // Checked first, so a project-only connector is never made for every project.
    const availability: GrantScope =
      input.projectId === undefined
        ? { type: "all-projects" }
        : yield* checkAvailability({ type: "projects", projectIds: [input.projectId] });
    if (
      target.type === "local-bundle" ||
      target.type === "local-command" ||
      target.type === "local-package" ||
      target.type === "local-import" ||
      target.type === "registry-bundle"
    ) {
      if (input.accountLabel !== undefined)
        return yield* extensionsError(
          "invalid-input",
          "Only hosted connections support account labels.",
        );
      if (input.headers !== undefined)
        return yield* extensionsError("invalid-input", "Only hosted connections send headers.");
      return yield* addLocal(input, target, availability, move);
    }
    const accountLabel = input.accountLabel;
    // A labelled extra account is chosen by the project it was added for.
    const chooseIn = accountLabel === undefined ? undefined : input.projectId;
    const address =
      target.type === "catalog"
        ? catalogAddress(catalogServers, target.name, target.url)
        : target.url;
    if (address === undefined)
      return yield* extensionsError("invalid-input", "That catalog entry has no such address.");
    const source: ConnectorRecord["source"] =
      target.type === "registry"
        ? { type: "registry", name: target.name, version: target.version }
        : target.type === "catalog"
          ? { type: "catalog", name: target.name }
          : { type: "url" };
    // Only a typed address is classed, on this server and before the first request to it.
    let addressClass: ConnectorAddressClass | undefined;
    if (source.type === "url") {
      const classified = yield* Effect.promise(() => classifyTypedAddress(address));
      if (isConnectorEgressRejected(classified))
        return yield* extensionsError("invalid-input", classified.message);
      addressClass = classified;
    }
    const policy = egressPolicyFor(address, source, addressClass);
    const url = yield* checkUrl(address, policy);
    if (
      input.credential?.type === "entered" &&
      !hasEverySecret(input.credential.strategy, input.credential.value)
    ) {
      return yield* emptySecret(
        input.credential.strategy === "basic" ? "password (after the colon)" : "credential",
      );
    }
    if (input.oauthClient?.clientSecret === "") return yield* emptySecret("client secret");
    // A curated endpoint keeps its curated name and description even when the
    // client added it by URL ("DeepWiki", not "mcp.deepwiki.com").
    const curated = curatedServerForUrl(url);
    const displayName =
      input.displayName ??
      curated?.displayName ??
      (target.type === "registry"
        ? (target.name.split("/").pop() ?? target.name)
        : new URL(url).hostname);
    if (
      curated?.id === "github" &&
      input.credential?.type !== "source-control" &&
      input.credential?.strategy !== "bearer"
    )
      return yield* extensionsError(
        "invalid-input",
        "Add GitHub with your Source Control account or a personal access token.",
      );
    const description = input.description ?? curated?.description;
    if (input.credential?.type === "source-control") {
      if (input.headers !== undefined)
        return yield* extensionsError(
          "invalid-input",
          "GitHub from Source Control takes no extra headers.",
        );
      return yield* connectSourceControl({
        url,
        policy,
        source,
        addressClass,
        displayName,
        description,
        account: input.credential.account,
        agents: input.agents,
        accountLabel,
        availability,
        projectId: input.projectId,
      });
    }
    const connectorId = yield* newConnectorId;
    const owner = { type: "connector", connectorId } as const;
    const createdAt = yield* isoNow;
    const fetch = controlFetch(policy);
    const extra = yield* checkExtraHeaders(
      input.headers ?? [],
      input.credential?.strategy === "header"
        ? input.credential.headerName?.toLowerCase()
        : undefined,
    );

    let auth: ConnectorAuthRecord;
    let status: ConnectorRecord["status"];
    let modern: true | undefined;
    let keptAccount: AccountId | undefined;
    const entered = input.credential;
    if (entered !== undefined) {
      if (entered.strategy === "header") {
        const headerName = entered.headerName?.toLowerCase();
        if (headerName === undefined || !isCredentialHeader(headerName)) {
          return yield* extensionsError(
            "invalid-input",
            "Enter a valid header name for this credential.",
          );
        }
      }
      const credentialAuth = {
        type: "credential",
        strategy: entered.strategy,
        storage: entered.type === "bound" ? "bound" : "owned",
        ...(entered.headerName === undefined ? {} : { headerName: entered.headerName }),
      } as const;
      const value =
        entered.type === "bound"
          ? Option.isSome(accounts)
            ? Redacted.value(
                yield* accounts.value
                  .resolveBound(entered.secretRef, {
                    kind: "connector",
                    connectorId,
                    origin: new URL(url).origin,
                    auth: connectorKeyAuth(credentialAuth),
                  })
                  .pipe(
                    Effect.mapError(() =>
                      extensionsError(
                        "invalid-input",
                        "This account key is unavailable for this service.",
                      ),
                    ),
                  ),
              )
            : yield* extensionsError("unsupported", "Accounts is unavailable on this server.")
          : entered.value;
      if (entered.type === "bound" && !hasEverySecret(entered.strategy, value))
        return yield* emptySecret("credential");
      const probe = yield* Effect.promise((signal) =>
        probeConnector({
          signal,
          url,
          fetch,
          headers: { ...headerFields(extra), ...credentialHeadersFor(credentialAuth, value) },
        }),
      );
      if (probe.type === "auth-required") {
        return yield* extensionsError("sign-in-failed", "The service rejected this credential.");
      }
      if (probe.type !== "open")
        return yield* probeFailure(probe, displayName, [
          ...enteredSecrets(entered.strategy, value),
          ...headerSecrets(extra),
        ]);
      modern = probe.modern;
      // Settings keys must stay private. Only a new key entered for Add goes to Accounts.
      const keptId =
        entered.type === "entered" &&
        Option.isSome(accounts) &&
        move === undefined &&
        new URL(url).protocol === "https:"
          ? (yield* accounts.value
              .save({
                name: accountName(displayName),
                details: {
                  kind: "api-key",
                  sites: [new URL(url).origin],
                  auth: connectorKeyAuth(credentialAuth),
                },
                secrets: { token: { type: "scient", value } },
              })
              .pipe(
                Effect.mapError(() =>
                  extensionsError("state-unavailable", "Accounts couldn't keep this key."),
                ),
              )).accountId
          : undefined;
      if (keptId !== undefined) keptAccount = keptId;
      const credentialRef =
        entered.type === "bound"
          ? entered.secretRef
          : keptId !== undefined
            ? accountTokenRef(keptId)
            : yield* credentials.put(owner, entered.strategy, new TextEncoder().encode(value), {
                label: `${displayName} credential`,
              });
      auth = {
        ...credentialAuth,
        ...(keptId !== undefined ? { storage: "bound" as const } : {}),
        credentialRef,
      };
      status = "connected";
    } else {
      const probe = yield* Effect.promise((signal) =>
        probeConnector({ url, fetch, signal, headers: headerFields(extra) }),
      );
      if (probe.type === "open") {
        if (move && input.oauthClient)
          return yield* extensionsError(
            "unsupported",
            "This service lets you in without signing in. Moving it would lose your sign-in app.",
          );
        auth = { type: "none" };
        status = "connected";
        modern = probe.modern;
      } else if (probe.type === "auth-required") {
        const ownClient = input.oauthClient;
        const credentialRef =
          ownClient === undefined
            ? undefined
            : yield* credentials.put(
                owner,
                "oauth-connection",
                encodeOAuthMaterial({
                  ...emptyOAuthMaterial,
                  ownClient: {
                    clientId: ownClient.clientId,
                    ...(ownClient.clientSecret === undefined
                      ? {}
                      : { clientSecret: ownClient.clientSecret }),
                  },
                }),
                { label: `${displayName} sign-in` },
              );
        auth = {
          type: "oauth",
          usesOwnClient: ownClient !== undefined,
          ...(credentialRef === undefined ? {} : { credentialRef }),
        };
        status = "needs-auth";
      } else {
        return yield* probeFailure(probe, displayName, headerSecrets(extra));
      }
    }
    const record: ConnectorRecord = {
      connectorId,
      serverName: input.serverName ?? serverNameBaseOf(displayName, accountLabel),
      displayName,
      ...(accountLabel === undefined ? {} : { accountLabel }),
      ...(description === undefined ? {} : { description }),
      url,
      source,
      ...(addressClass === undefined ? {} : { addressClass }),
      auth,
      status,
      ...(modern === undefined ? {} : { modern }),
      enabled: true,
      authRevision: 0,
      availability,
      ...(input.agents === undefined ? {} : { agents: input.agents }),
      createdAt,
      updatedAt: createdAt,
    };
    // Credentials first, then the record that refers to them; a failed record
    // commit removes them so nothing is left unreferenced.
    const options = { chooseIn, exactName: input.serverName !== undefined, move };
    const removeKey = (ref: Parameters<typeof credentials.remove>[0]) =>
      credentials
        .remove(ref)
        .pipe(
          Effect.catch(() =>
            move
              ? Effect.fail(
                  extensionsError(
                    "state-unavailable",
                    "Scient couldn't remove a key from the failed move.",
                  ),
                )
              : Effect.void,
          ),
        );
    const created = yield* storeHeaders(record, extra).pipe(
      Effect.flatMap((headers) =>
        headers === undefined
          ? commitNewRecord(record, options)
          : commitNewRecord({ ...record, headers }, options).pipe(
              Effect.tapError(() => removeKey(headers.ref)),
            ),
      ),
      Effect.tapError(() =>
        keptAccount !== undefined && Option.isSome(accounts)
          ? accounts.value.remove(keptAccount).pipe(Effect.ignore)
          : "credentialRef" in auth &&
              auth.credentialRef !== undefined &&
              !(auth.type === "credential" && auth.storage === "bound")
            ? removeKey(auth.credentialRef)
            : Effect.void,
      ),
    );
    yield* publishChange;
    return {
      connector: yield* summaryOf(created),
      nextStep: status === "connected" ? "ready" : "sign-in-required",
    } satisfies ConnectorAddResult;
  });

  /** The connector's own vault entries, deleted with it; Accounts' and Source Control's stay. */
  const ownedRefsOf = (record: ConnectorRecord) =>
    [
      record.auth.type === "none" ||
      record.auth.type === "source-control" ||
      (record.auth.type === "credential" && record.auth.storage === "bound")
        ? undefined
        : record.auth.credentialRef,
      record.headers?.ref,
    ].filter((ref) => ref !== undefined);

  /** The vault entries still to delete once `next` has taken the place of `previous`. */
  const droppedBy = (
    current: ConnectorStateData,
    previous: ConnectorRecord,
    next: ConnectorRecord | undefined,
  ) => {
    const used = new Set(next === undefined ? [] : ownedRefsOf(next));
    return [
      ...new Set([
        ...(current.credentialsToDelete ?? []),
        ...ownedRefsOf(previous).filter((ref) => !used.has(ref)),
      ]),
    ];
  };

  const deleteUnusedCredentials = Effect.fn("ConnectorRuntime.deleteUnusedCredentials")(
    function* () {
      const listed = (yield* store.read).credentialsToDelete ?? [];
      if (listed.length === 0) return;
      const { connectors, removed = [], kept = [] } = yield* store.read;
      const inUse = new Set(
        [...connectors, ...[...removed, ...kept].map(({ record }) => record)].flatMap(ownedRefsOf),
      );
      const left: Array<(typeof listed)[number]> = [];
      for (const ref of listed) {
        if (inUse.has(ref)) continue;
        const deleted = yield* credentials.remove(ref).pipe(Effect.result);
        if (deleted._tag === "Failure") left.push(ref);
      }
      const done = new Set(listed.filter((ref) => !left.includes(ref)));
      if (done.size > 0)
        yield* store.update((current) =>
          Effect.succeed([
            undefined,
            {
              ...current,
              credentialsToDelete: (current.credentialsToDelete ?? []).filter(
                (ref) => !done.has(ref),
              ),
            },
          ] as const),
        );
      if (left.length > 0)
        return yield* extensionsError(
          "state-unavailable",
          "A sign-in or key that is no longer used could not be deleted yet.",
        );
    },
  );

  /** A connector that is back under an id used before has nothing of the earlier one's. */
  const startsAnew = (connectorId: ConnectorId) => {
    lifecycles.revive(connectorId);
    lifecycles.resetSignal(connectorId);
    lifecycles.clearRefusal(connectorId);
    publishOAuth(connectorId, undefined);
    sessions.dropConnector(connectorId);
    rejectedCredentialFingerprints.delete(connectorId);
    eraSeen.delete(connectorId);
  };

  /**
   * A connector's extra headers without its secret ones: settings the person made, while a key was
   * given for one place. `made` is a new vault entry, for the caller to delete if it isn't used.
   */
  const plainHeadersOf = Effect.fn("ConnectorRuntime.plainHeadersOf")(function* (
    record: ConnectorRecord,
  ) {
    const { headers } = record;
    if (headers === undefined || !headers.names.some(({ secret }) => secret)) return { headers };
    if (headers.names.every(({ secret }) => secret)) return { headers: undefined };
    const stored = yield* credentials
      .readOwned(headers.ref, { type: "connector", connectorId: record.connectorId })
      .pipe(
        // Damaged for good, unlike a vault that can't be opened now.
        Effect.catchIf(
          (error) => error.reason === "invalid-input",
          () => Effect.succeedNone,
        ),
      );
    const values = Option.flatMap(stored, ({ material }) =>
      decodeExtraHeaders(new TextDecoder().decode(material)),
    );
    if (Option.isNone(values)) return { headers: undefined };
    const plain = yield* storeHeaders(
      record,
      values.value.filter(({ secret }) => !secret),
    );
    return { headers: plain, made: plain?.ref };
  });

  // SCIENT-FORK: Decision 9 (2026-12-07): the person's and agents' removals keep the credential
  // and sign-in for Undo (`removedBy`); a failed-authoring rollback discards now.
  const removeRecord = Effect.fn("ConnectorRuntime.removeRecord")(function* (
    record: ConnectorRecord,
    options: { readonly keepCopy?: boolean; readonly removedBy?: "you" | "agent" } = {},
  ) {
    const retained = options.removedBy;
    const removedAt = yield* isoNow;
    const connectorId = record.connectorId;
    // Fence first: in-flight refreshes, exchanges and proxied requests are
    // aborted and can no longer send, persist or keep what they obtain.
    lifecycles.beginRemoval(connectorId);
    flows.cancelConnector(connectorId);
    sessions.dropConnector(connectorId);
    yield* localHost.close(connectorId, `${record.displayName} was removed in Scient.`);
    const committed = yield* lifecycle(connectorId)
      .withPermits(1)(
        Effect.gen(function* () {
          const oauth =
            retained !== undefined
              ? undefined
              : (oauthCache.get(connectorId) ??
                (yield* readStoredOAuth(record).pipe(Effect.orElseSucceed(() => undefined))));
          // Committed before cleanup, so a failed cleanup never leaves it delivered or granted.
          // The same write keeps Source Control's GitHub from coming back, and the record as it is
          // now for Undo: a change that finished first may have given it new credentials.
          const last = yield* store.update((current) => {
            const last = current.connectors.find((entry) => entry.connectorId === connectorId);
            // Its plugin gave it up meanwhile.
            if (last === undefined)
              return Effect.fail(
                extensionsError("not-found", "That connected service no longer exists."),
              );
            return Effect.succeed([
              last,
              {
                connectors: current.connectors.filter((entry) => entry.connectorId !== connectorId),
                githubFromSourceControlDeclined:
                  current.githubFromSourceControlDeclined || isGitHubDestination(last.url),
                // Without Undo, its entry says only that its own credentials still have to go.
                ...(retained === undefined && ownedRefsOf(last).length === 0
                  ? {}
                  : {
                      removed: [
                        ...(current.removed ?? []).filter(
                          (entry) => entry.record.connectorId !== connectorId,
                        ),
                        {
                          record: last,
                          removedAt,
                          removedBy: retained ?? "you",
                          ...(retained === undefined ? { cleanup: "pending" as const } : {}),
                        },
                      ],
                    }),
              } satisfies ConnectorStateData,
            ] as const);
          });
          publishOAuth(connectorId, undefined);
          yield* publishChange;
          if (retained === undefined && ownedRefsOf(last).length > 0)
            yield* Effect.forEach(ownedRefsOf(last), credentials.remove, { discard: true }).pipe(
              Effect.andThen(changeTombstone(connectorId, () => undefined)),
              Effect.catch(() =>
                Effect.logWarning("connector credential could not be removed", { connectorId }),
              ),
            );
          // Its keys are Accounts keys the user may use elsewhere, so they stay. A local connector's
          // folder and record are kept so Undo can bring it back.
          if (last.local !== undefined) {
            if (options.keepCopy === false) yield* localConnectors.discard(last.local);
            else if (retained !== undefined) yield* authoring.keepRemoved(last);
            else {
              yield* localConnectors.discard(last.local);
              yield* logs.remove(connectorId);
              if (Option.isSome(signInSessions)) yield* signInSessions.value.remove(connectorId);
            }
          }
          const session = oauth?.material.session;
          if (session !== undefined) yield* revokeLater(last, session);
        }),
      )
      .pipe(Effect.exit);
    if (Exit.isFailure(committed)) {
      // The record is still there; let it work again.
      lifecycles.revive(connectorId);
      lifecycles.resetSignal(connectorId);
      return yield* committed;
    }
    lifecycles.finishRemoval(connectorId);
  });

  const REMOVED_WINDOW_MS = REMOVED_HISTORY_DAYS * 24 * 60 * 60 * 1000;
  const expiresAtMs = (entry: RemovedConnectorRecord) =>
    Date.parse(entry.removedAt) + REMOVED_WINDOW_MS;
  const tombstoneOf = (connectorId: string) =>
    Effect.map(store.read, (state) =>
      state.removed?.find((entry) => entry.record.connectorId === connectorId),
    );
  const changeTombstone = (
    connectorId: string,
    change: (entry: RemovedConnectorRecord) => RemovedConnectorRecord | undefined,
  ) =>
    store.update((current) => {
      const removedNow = current.removed ?? [];
      if (!removedNow.some((entry) => entry.record.connectorId === connectorId))
        return Effect.succeed([undefined, current] as const);
      return Effect.succeed([
        undefined,
        {
          ...current,
          removed: removedNow.flatMap((entry) => {
            if (entry.record.connectorId !== connectorId) return [entry];
            const next = change(entry);
            return next === undefined ? [] : [next];
          }),
        },
      ] as const);
    });

  /**
   * A plugin gives up its connector, live or removed, or a removed one's Undo is over. The record
   * goes to `kept` as it is in this write, so a change the person made before it is in it, and one
   * they make after it is refused. Nothing else says what they chose. The caller holds its
   * lifecycle lock.
   */
  const giveUp = Effect.fn("ConnectorRuntime.giveUp")(function* (
    connectorId: ConnectorId,
    keep: ((record: ConnectorRecord) => ConnectorRecord) | undefined,
  ) {
    const before = yield* store.read;
    const live = before.connectors.find((record) => record.connectorId === connectorId);
    const removed = before.removed?.find((entry) => entry.record.connectorId === connectorId);
    const record = live ?? removed?.record;
    if (record === undefined) {
      if (
        keep === undefined &&
        before.kept?.some((entry) => entry.record.connectorId === connectorId)
      )
        yield* store.update((current) => {
          const gone = current.kept?.find((entry) => entry.record.connectorId === connectorId);
          return Effect.succeed([
            undefined,
            gone === undefined
              ? current
              : {
                  ...current,
                  kept: (current.kept ?? []).filter((entry) => entry !== gone),
                  credentialsToDelete: droppedBy(current, gone.record, undefined),
                },
          ] as const);
        });
      return;
    }
    // Before the write that ends its Undo: a copy left behind could still be brought back.
    if (live === undefined && record.local !== undefined) yield* authoring.forget(connectorId);
    const oauth =
      oauthCache.get(connectorId) ??
      (yield* readStoredOAuth(record).pipe(Effect.orElseSucceed(() => undefined)));
    const plain = keep === undefined ? { headers: undefined } : yield* plainHeadersOf(record);
    const last = yield* store
      .update((current) => {
        const now = current.connectors.find((entry) => entry.connectorId === connectorId);
        const tombstone = current.removed?.find(
          (entry) => entry.record.connectorId === connectorId,
        );
        const last = now ?? tombstone?.record;
        if (last === undefined || last.headers?.ref !== record.headers?.ref)
          return Effect.fail(
            extensionsError("state-unavailable", `${record.displayName} changed meanwhile.`),
          );
        const { headers: _headers, modern: _modern, lastError: _lastError, ...rest } = last;
        const kept: ConnectorRecord | undefined = keep?.({
          ...rest,
          ...(plain.headers === undefined ? {} : { headers: plain.headers }),
          auth: { type: "none" },
          status: "connected",
          authRevision: last.authRevision + 1,
        });
        return Effect.succeed([
          last,
          {
            ...current,
            connectors: current.connectors.filter((entry) => entry !== now),
            removed: (current.removed ?? []).filter((entry) => entry !== tombstone),
            githubFromSourceControlDeclined:
              current.githubFromSourceControlDeclined ||
              (now !== undefined && isGitHubDestination(last.url)),
            kept: [
              ...(current.kept ?? []).filter((entry) => entry.record.connectorId !== connectorId),
              ...(kept === undefined
                ? []
                : [
                    {
                      record: kept,
                      ...(now === undefined && tombstone !== undefined
                        ? { removedAt: tombstone.removedAt }
                        : {}),
                    },
                  ]),
            ],
            credentialsToDelete: droppedBy(current, last, kept),
          } satisfies ConnectorStateData,
        ] as const);
      })
      .pipe(
        Effect.tapError(() =>
          "made" in plain && plain.made !== undefined
            ? credentials.remove(plain.made).pipe(Effect.ignore)
            : Effect.void,
        ),
      );
    publishOAuth(connectorId, undefined);
    yield* publishChange;
    if (last.local !== undefined) {
      yield* localConnectors.discard(last.local);
      yield* authoring.forget(connectorId).pipe(Effect.ignore);
      yield* logs.remove(connectorId);
      if (Option.isSome(signInSessions)) yield* signInSessions.value.remove(connectorId);
    }
    // Some services end the whole grant on revocation, so not while the same one is connected.
    const session = oauth?.material.session;
    if (
      session !== undefined &&
      !(yield* store.read).connectors.some((current) => current.url === last.url)
    )
      yield* revokeLater(last, session);
    yield* deleteUnusedCredentials().pipe(Effect.ignore);
  });

  /** `giveUp` of one that may be in use: its requests and sign-ins end first, as on removal. */
  const giveUpFromPlugin = (
    connectorId: ConnectorId,
    keep: ((record: ConnectorRecord) => ConnectorRecord) | undefined,
  ) =>
    authoring.exclusive(connectorId)(
      Effect.gen(function* () {
        const record = yield* findRecord(connectorId);
        if (record === undefined)
          return yield* lifecycle(connectorId).withPermits(1)(giveUp(connectorId, keep));
        lifecycles.beginRemoval(connectorId);
        flows.cancelConnector(connectorId);
        sessions.dropConnector(connectorId);
        yield* localHost.close(connectorId, `${record.displayName} left with its Scient plugin.`);
        yield* lifecycle(connectorId)
          .withPermits(1)(giveUp(connectorId, keep))
          .pipe(
            Effect.onError(() =>
              Effect.sync(() => {
                // The record is still there; let it work again.
                lifecycles.revive(connectorId);
                lifecycles.resetSignal(connectorId);
              }),
            ),
          );
        lifecycles.finishRemoval(connectorId);
      }),
    );

  /**
   * Ends a removed connector's Undo window: deletes its own credential and revokes its sign-in.
   * The caller holds its lifecycle lock, so Undo and expiry never interleave. Cleanup is marked
   * pending first and the entry stays until the credential is gone, so a crash retries it.
   */
  const expireNow = Effect.fn("ConnectorRuntime.expireRemoved")(function* (connectorId: string) {
    const entry = yield* tombstoneOf(connectorId);
    if (entry === undefined) return;
    const record = entry.record;
    const live = (yield* store.read).connectors;
    // Brought back already (its entry outlived the write that restored it): its credential is live.
    if (live.some((current) => current.connectorId === connectorId))
      return yield* changeTombstone(connectorId, () => undefined);
    // Its plugin may still have the server: what the person chose, this removal too, still counts.
    if (record.source.type === "plugin") return yield* giveUp(record.connectorId, (kept) => kept);
    if (entry.cleanup === undefined)
      yield* changeTombstone(connectorId, (current) => ({ ...current, cleanup: "pending" }));
    const inUse = new Set(live.flatMap(ownedRefsOf));
    const refs = ownedRefsOf(record).filter((ref) => !inUse.has(ref));
    if (refs.length > 0) {
      const oauth = yield* readStoredOAuth(record).pipe(Effect.orElseSucceed(() => undefined));
      const deleted = yield* Effect.forEach(refs, credentials.remove, { discard: true }).pipe(
        Effect.result,
      );
      if (deleted._tag === "Failure") {
        yield* Effect.logWarning("removed connector credential could not be deleted yet", {
          connectorId,
        });
        return yield* extensionsError(
          "state-unavailable",
          `The sign-in of ${record.displayName} could not be deleted yet.`,
        );
      }
      // Some services end the whole grant on revocation, so not while the same one is connected again.
      const session = oauth?.material.session;
      if (session !== undefined && !live.some((current) => current.url === record.url))
        yield* revokeLater(record, session);
    }
    yield* changeTombstone(connectorId, () => undefined);
  });

  const sweepRemoved = Effect.fn("ConnectorRuntime.sweepRemoved")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const due = ((yield* store.read).removed ?? []).filter(
      (entry) => entry.cleanup !== undefined || expiresAtMs(entry) <= now,
    );
    for (const entry of due) {
      const connectorId = entry.record.connectorId;
      yield* lifecycle(connectorId)
        .withPermits(1)(expireNow(connectorId))
        .pipe(
          Effect.catch(() =>
            Effect.logWarning("removed connector cleanup will be retried", { connectorId }),
          ),
        );
    }
    yield* deleteUnusedCredentials().pipe(
      Effect.catch(() => Effect.logWarning("unused connector credentials are still to be deleted")),
    );
  });

  /** A brought-back connector shows the sign-in or key it still has; the service may have ended it. */
  const restoredStatus = Effect.fn("ConnectorRuntime.restoredStatus")(function* (
    record: ConnectorRecord,
  ) {
    if (record.auth.type === "oauth") {
      const stored = yield* readStoredOAuth(record).pipe(Effect.result);
      if (Result.isFailure(stored)) return record.status;
      return stored.success?.material.session === undefined
        ? ("needs-auth" as const)
        : record.status;
    }
    if (record.auth.type === "credential") {
      const resolved = yield* credentialFor(record);
      return resolved.type === "ok" ? record.status : ("needs-credential" as const);
    }
    return record.status;
  });

  const expiredRemoval = (record: ConnectorRecord) =>
    extensionsError(
      "not-found",
      `${record.displayName} was removed over ${REMOVED_HISTORY_DAYS} days ago, so it can't be brought back. Add it again.`,
    );

  const unusedByPlugin = (record: ConnectorRecord) =>
    extensionsError(
      "unsupported",
      `${record.displayName} belongs to a Scient plugin that is off, needs reinstalling or no longer includes it. Turn the plugin on or reinstall it, then Undo again.`,
    );

  /** Undo of a removal within its window: the record, its credential and sign-in, and its on/off. */
  const restoreRemoved = Effect.fn("ConnectorRuntime.restoreRemoved")(function* (
    entry: RemovedConnectorRecord,
    /** Its plugin asks, which owns it even while the plugin is off. */
    byPlugin = false,
  ) {
    const connectorId = entry.record.connectorId;
    const lapsed = (current: RemovedConnectorRecord) =>
      Effect.map(
        Clock.currentTimeMillis,
        (now) => current.cleanup !== undefined || expiresAtMs(current) <= now,
      );
    if (entry.record.local !== undefined) {
      // Its folder comes back from history; its keys are Accounts keys that never left.
      if (yield* lapsed(entry)) {
        yield* lifecycle(connectorId).withPermits(1)(expireNow(connectorId)).pipe(Effect.ignore);
        return yield* expiredRemoval(entry.record);
      }
      if (!byPlugin && !(yield* isPluginsOwn(entry.record)))
        return yield* unusedByPlugin(entry.record);
      const undone = yield* authoring.undo(connectorId).pipe(Effect.result);
      // No copy to bring back, or it is already here: the entry has nothing left to offer.
      if (undone._tag === "Success" || undone.failure.reason !== "unsupported")
        yield* lifecycle(connectorId).withPermits(1)(expireNow(connectorId)).pipe(Effect.ignore);
      if (undone._tag === "Failure") return yield* undone.failure;
      return;
    }
    yield* lifecycle(connectorId).withPermits(1)(
      Effect.gen(function* () {
        const current = yield* tombstoneOf(connectorId);
        if (current === undefined)
          return yield* extensionsError(
            "not-found",
            `${entry.record.displayName} was already brought back, or its ${REMOVED_HISTORY_DAYS} days ended.`,
          );
        if (yield* lapsed(current)) {
          yield* expireNow(connectorId).pipe(Effect.ignore);
          return yield* expiredRemoval(current.record);
        }
        const record: ConnectorRecord = stuckWithoutKey(current.record)
          ? {
              ...current.record,
              auth: { type: "oauth", usesOwnClient: false },
              status: "needs-auth",
            }
          : current.record;
        if (!byPlugin && !(yield* isPluginsOwn(record))) return yield* unusedByPlugin(record);
        lifecycles.revive(connectorId);
        const committed = yield* Effect.gen(function* () {
          const status = yield* restoredStatus(record);
          const updatedAt = yield* isoNow;
          // A newer connection to the same service and account stays; this one is not brought
          // back over it. Another account's connection to the address does not stop it.
          yield* store.update((state) =>
            Effect.map(
              withNewRecord(
                state,
                {
                  ...record,
                  status,
                  authRevision: record.authRevision + 1,
                  lastError: canRecheckSignIn(record) ? MISSING_SIGN_IN : undefined,
                  updatedAt,
                },
                { mode: "restore", exactName: record.movedFromSettings === true },
              ),
              ([created, next]) =>
                [
                  created,
                  {
                    ...next,
                    removed: (state.removed ?? []).filter(
                      (other) => other.record.connectorId !== connectorId,
                    ),
                  },
                ] as const,
            ),
          );
        }).pipe(Effect.exit);
        if (Exit.isFailure(committed)) {
          lifecycles.cancelRestore(connectorId);
          return yield* committed;
        }
        // A new lifetime, and no session from before the removal.
        lifecycles.resetSignal(connectorId);
        publishOAuth(connectorId, undefined);
        sessions.dropConnector(connectorId);
        rejectedCredentialFingerprints.delete(connectorId);
        yield* publishChange;
      }),
    );
  });

  /**
   * What the plugin's layer knows of a connector it owns, live or removed. Only `suspended` says
   * whether the plugin can use it. An older record has one switch for that and for the person's
   * choice; the two are told apart once, in this write, so nothing later mistakes one for the other.
   */
  const settleFromPlugin: ConnectorRuntimeShape["settleFromPlugin"] = Effect.fn(
    "ConnectorRuntime.settleFromPlugin",
  )(function* (input) {
    const { connectorId, suspended } = input;
    const settle = (record: ConnectorRecord) => settledRecord(record, input);
    if (yield* findRecord(connectorId)) {
      // Its programs stop even if this cannot be saved: the plugin may not run them now.
      if (suspended)
        yield* localHost.close(connectorId, "This connector's plugin was turned off in Scient.");
      yield* updateRecord(connectorId, (current, updatedAt) => {
        const next = settle(current);
        return next === current ? current : { ...next, updatedAt };
      });
      return;
    }
    const entry = yield* tombstoneOf(connectorId);
    if (entry !== undefined && settle(entry.record) !== entry.record)
      yield* changeTombstone(connectorId, (current) => ({
        ...current,
        record: settle(current.record),
      }));
    if (entry !== undefined) return;
    yield* store.update((current) => {
      const kept = (current.kept ?? []).map((entry) =>
        entry.record.connectorId === connectorId && settle(entry.record) !== entry.record
          ? { ...entry, record: settle(entry.record) }
          : entry,
      );
      return Effect.succeed([
        undefined,
        kept.every((entry, index) => entry === current.kept?.[index])
          ? current
          : { ...current, kept },
      ] as const);
    });
  });

  /**
   * A plugin's server is now somewhere else: another address, or a program instead of one. The
   * connector is still that server's, with all the person chose for it, but a sign-in or key was
   * given for the old place, so it is deleted and never reaches the new one.
   */
  const moveWithPlugin = Effect.fn("ConnectorRuntime.moveWithPlugin")(function* (
    record: ConnectorRecord,
    place: Pick<ConnectorRecord, "url"> &
      Partial<Pick<ConnectorRecord, "addressClass" | "fixedHeaders" | "pluginUrl" | "local">>,
  ) {
    const { connectorId } = record;
    const moved = yield* lifecycle(connectorId).withPermits(1)(
      Effect.gen(function* () {
        const before = yield* requireRecord(connectorId);
        // The person moved it while this waited: it stays where they want it.
        if (before.url !== record.url) return undefined;
        const oauth =
          oauthCache.get(connectorId) ??
          (yield* readStoredOAuth(before).pipe(Effect.orElseSucceed(() => undefined)));
        const plain = yield* plainHeadersOf(before);
        yield* updateRecord(
          connectorId,
          (current, updatedAt) => {
            const {
              modern: _modern,
              headers: _headers,
              addressClass: _addressClass,
              fixedHeaders: _fixedHeaders,
              pluginUrl: _pluginUrl,
              local: _local,
              lastError: _lastError,
              ...kept
            } = current;
            return {
              ...kept,
              ...place,
              ...(plain.headers === undefined ? {} : { headers: plain.headers }),
              auth: { type: "none" },
              status: "connected",
              authRevision: current.authRevision + 1,
              updatedAt,
            };
          },
          true,
        ).pipe(
          credentialCauses.around(connectorId, { type: "moved" }),
          Effect.tapError(() =>
            "made" in plain && plain.made !== undefined
              ? credentials.remove(plain.made).pipe(Effect.ignore)
              : Effect.void,
          ),
        );
        flows.cancelConnector(connectorId);
        lifecycles.clearRefusal(connectorId);
        publishOAuth(connectorId, undefined);
        const session = oauth?.material.session;
        if (session !== undefined) yield* revokeLater(before, session);
        return yield* requireRecord(connectorId);
      }),
    );
    yield* deleteUnusedCredentials().pipe(Effect.ignore);
    if (moved === undefined) return;
    moves.set(connectorId, (moves.get(connectorId) ?? 0) + 1);
    eraSeen.delete(connectorId);
    sessions.dropConnector(connectorId);
    rejectedCredentialFingerprints.delete(connectorId);
    yield* localHost.close(connectorId, `${record.displayName} moved with its plugin.`);
    if (record.local !== undefined) {
      yield* localConnectors.discard(record.local);
      yield* logs.remove(connectorId);
      if (Option.isSome(signInSessions)) yield* signInSessions.value.remove(connectorId);
    }
    if (moved.local === undefined && isOn(moved))
      yield* askWhetherSignInIsNeeded(moved).pipe(Effect.forkIn(runtimeScope));
  });

  const followPlugin: ConnectorRuntimeShape["followPlugin"] = Effect.fn(
    "ConnectorRuntime.followPlugin",
  )(function* (input) {
    const record = yield* requireRecord(input.connectorId);
    const { source } = record;
    if (source.type !== "plugin")
      return yield* extensionsError("invalid-input", "No plugin owns this connector.");
    if (input.program !== undefined) {
      if (record.local === undefined) {
        const prepared = yield* preparePluginProgram(
          record.connectorId,
          { displayName: record.displayName, description: record.description },
          input.program,
        );
        return yield* moveWithPlugin(record, {
          url: `scient-local:${record.connectorId}`,
          local: { ...prepared.local, changedBy: "you" },
        }).pipe(Effect.tapError(() => prepared.cleanup));
      }
      const moved = yield* localConnectors.movePluginProgram(record.local, {
        type: "plugin-program",
        name: record.displayName,
        description: record.description,
        program: input.program,
      });
      if (moved) yield* publishChange;
      return;
    }
    const { headers } = input;
    const declared = input.url === undefined ? undefined : addressOf(input.url);
    if (
      declared !== undefined &&
      (record.local !== undefined ||
        (record.pluginUrl !== undefined &&
          record.pluginUrl !== declared &&
          record.pluginUrl === record.url))
    ) {
      const addressClass = yield* Effect.promise(() => classifyTypedAddress(declared));
      if (isConnectorEgressRejected(addressClass))
        return yield* extensionsError("invalid-input", addressClass.message);
      const url = yield* checkUrl(declared, egressPolicyFor(declared, source, addressClass));
      const other = (yield* store.read).connectors.find(
        (existing) =>
          existing.connectorId !== record.connectorId &&
          existing.url === url &&
          !(existing.source.type === "plugin" && existing.source.pluginId === source.pluginId),
      );
      if (other !== undefined)
        return yield* extensionsError(
          "invalid-input",
          `This service is already connected as ${other.displayName}.`,
        );
      return yield* moveWithPlugin(record, {
        url,
        pluginUrl: url,
        addressClass,
        ...(Object.keys(headers).length === 0 ? {} : { fixedHeaders: headers }),
      });
    }
    const text = (value: Readonly<Record<string, string>> | undefined) =>
      JSON.stringify(Object.entries(value ?? {}).sort());
    if (text(record.fixedHeaders) === text(headers)) {
      // The person has it at an address of their own, so only what the package declares changes.
      if (declared !== undefined && record.pluginUrl !== declared)
        yield* updateRecord(record.connectorId, (current, updatedAt) => ({
          ...current,
          pluginUrl: declared,
          updatedAt,
        }));
      return;
    }
    yield* updateRecord(record.connectorId, (current, updatedAt) => {
      const { fixedHeaders: _previous, lastError: _error, ...rest } = current;
      const sends = Object.keys(headers).length > 0;
      // Never signed in, so nothing is lost by trying the new headers first.
      const untried =
        sends && current.auth.type === "oauth" && current.auth.credentialRef === undefined;
      return {
        ...rest,
        ...(declared === undefined ? {} : { pluginUrl: declared }),
        ...(sends ? { fixedHeaders: headers } : {}),
        ...(untried ? { auth: { type: "none" as const }, status: "connected" as const } : {}),
        authRevision: current.authRevision + 1,
        updatedAt,
      };
    });
  });

  const releaseFromPlugin: ConnectorRuntimeShape["releaseFromPlugin"] = (input) =>
    giveUpFromPlugin(input.connectorId, (record) =>
      settledRecord(record, { ...input, suspended: true }),
    ).pipe(Effect.withSpan("ConnectorRuntime.releaseFromPlugin"));

  const forgetFromPlugin: ConnectorRuntimeShape["forgetFromPlugin"] = (connectorId) =>
    giveUpFromPlugin(connectorId, undefined).pipe(
      Effect.withSpan("ConnectorRuntime.forgetFromPlugin"),
    );

  const restoreFromPlugin: ConnectorRuntimeShape["restoreFromPlugin"] = Effect.fn(
    "ConnectorRuntime.restoreFromPlugin",
  )(function* (connectorId, removedAt) {
    const entry = yield* tombstoneOf(connectorId);
    if (entry?.removedAt !== removedAt || (yield* findRecord(connectorId))) return "gone" as const;
    return yield* restoreRemoved(entry, true).pipe(
      Effect.as("restored" as const),
      // Its window ended or its folder is lost. Any other refusal is for now, and it is kept.
      Effect.catchIf(
        (error) => error.reason === "not-found",
        () => Effect.succeed("gone" as const),
      ),
    );
  });

  /** One handshake with the connector's headers and no sign-in: whether it asks for one at all. */
  const handshakeWithoutSignIn = Effect.fn("ConnectorRuntime.handshakeWithoutSignIn")(function* (
    record: ConnectorRecord,
  ) {
    const extra = yield* extraHeadersOf(record);
    const probe = yield* Effect.promise((signal) =>
      probeConnector({
        url: record.url,
        fetch: controlFetch(policyOf(record), lifetimeOf(record.connectorId)),
        signal,
        headers: { ...sentHeadersOf(record), ...headerFields(extra) },
      }),
    );
    return { probe, secrets: headerSecrets(extra) };
  });

  /**
   * Its handshake was answered without a sign-in: it needs none, and is connected. Only the
   * record that was probed: a sign-in, new headers or a move since then has its own answer.
   */
  const connectWithoutSignIn = (probed: ConnectorRecord) =>
    Effect.suspend(() => {
      options.onConnectorLock?.(probed.connectorId);
      // Under the lock a sign-in's callback saves its grant under, so one of the two wins whole.
      return lifecycle(probed.connectorId).withPermits(1)(
        updateRecord(probed.connectorId, (current, updatedAt) =>
          current.authRevision !== probed.authRevision ||
          current.url !== probed.url ||
          current.auth.type !== "oauth" ||
          current.auth.credentialRef !==
            (probed.auth.type === "oauth" ? probed.auth.credentialRef : undefined)
            ? current
            : {
                ...current,
                auth: { type: "none" },
                authRevision: current.authRevision + 1,
                status: "connected",
                lastError: undefined,
                updatedAt,
              },
        ).pipe(
          // A sign-in begun while it asked for one is not this connector's any more, whatever
          // it comes to ask later.
          Effect.tap((connected) =>
            Effect.sync(() => {
              if (connected) flows.voidConnector(probed.connectorId);
            }),
          ),
        ),
      );
    });

  /** Whether the connector is still the record a check began with: no save, sign-in or move since. */
  const isUnchanged = (probed: ConnectorRecord) =>
    Effect.map(
      findRecord(probed.connectorId),
      (current) => current?.authRevision === probed.authRevision && current.url === probed.url,
    );

  const startSignInSteps: ConnectorRuntimeShape["startSignIn"] = Effect.fn(
    "ConnectorRuntime.startSignIn",
  )(function* (input) {
    const callbackOrigin = normalizeCallbackOrigin(input.callbackOrigin);
    if (callbackOrigin === undefined) {
      return yield* extensionsError(
        "invalid-input",
        "Sign-in must start from a loopback (http://127.0.0.1, localhost or [::1] with a port) or https Scient address.",
      );
    }
    const record = yield* requireRecord(input.connectorId);
    if (record.auth.type !== "oauth") {
      return yield* extensionsError("invalid-input", `${record.displayName} does not use sign-in.`);
    }
    const { probe, secrets } = yield* handshakeWithoutSignIn(record);
    // A handshake that asks for no sign-in can't say where one is; a request it refused did.
    const challenge =
      probe.type === "open"
        ? record.auth.challenge
        : probe.type === "auth-required"
          ? signInChallengeOf(
              { resourceMetadata: probe.resourceMetadataUrl?.href, scope: probe.scope },
              secrets,
            )
          : undefined;
    if (probe.type === "open" && challenge === undefined) {
      return yield* extensionsError(
        "invalid-input",
        (yield* connectWithoutSignIn(record))
          ? `${record.displayName} does not require sign-in; it is now connected.`
          : changedWhileChecked(record),
      );
    }
    if (probe.type !== "auth-required" && probe.type !== "open")
      return yield* probeFailure(probe, record.displayName, secrets);
    const entry = yield* loadOAuth(record);
    // The hints are this record's. A header save during the handshake or the vault read may have
    // made one of them a key's echo, and a move another address's: nothing is discovered from them.
    if (!(yield* isUnchanged(record)))
      return yield* extensionsError("invalid-input", changedWhileChecked(record));
    const started = yield* Effect.tryPromise({
      try: () =>
        flows.start({
          connectorId: record.connectorId,
          serverUrl: record.url,
          callbackOrigin,
          material: entry?.material ?? emptyOAuthMaterial,
          fetch: controlFetch(signInPolicyOf(record), lifetimeOf(record.connectorId)),
          policy: signInPolicyOf(record),
          resourceMetadataUrl:
            challenge?.resourceMetadata !== undefined && URL.canParse(challenge.resourceMetadata)
              ? new URL(challenge.resourceMetadata)
              : undefined,
          scope: challenge?.scope,
        }),
      catch: (error) =>
        isConnectorOAuthError(error)
          ? extensionsError(
              error.reason,
              curatedServerForUrl(record.url) && error.reason === "registration-unsupported"
                ? "Sign-in is not available for this service right now."
                : error.message,
            )
          : extensionsError("sign-in-failed", "Sign-in could not be started."),
    });
    if (!isLive(record.connectorId)) {
      flows.cancelConnector(record.connectorId);
      return yield* extensionsError("not-found", "That connected service no longer exists.");
    }
    // Nor does its address go to the browser: only this sign-in is dropped, not a newer one.
    if (!(yield* isUnchanged(record))) {
      flows.cancel(started.state);
      return yield* extensionsError("invalid-input", changedWhileChecked(record));
    }
    return {
      authorizationUrl: started.authorizationUrl,
      expiresAt: DateTime.formatIso(DateTime.makeUnsafe(started.expiresAt)),
    };
  });

  // OAuth 2.0 authorization error codes (RFC 6749 §4.1.2.1, OIDC); any other is "service_error".
  const OAUTH_ERROR_CODES = new Set([
    "invalid_request",
    "unauthorized_client",
    "unsupported_response_type",
    "invalid_scope",
    "server_error",
    "temporarily_unavailable",
    "login_required",
    "consent_required",
    "interaction_required",
  ]);
  // How each sign-in ended, kept beside its result for the analytics wrapper below.
  const signInEnds = new WeakMap<object, { record?: ConnectorRecord; reason: string }>();
  const signInFailed = (
    displayName: string | undefined,
    message: string,
    reason: string,
    record?: ConnectorRecord,
  ) => {
    const result = { outcome: "failed" as const, displayName, message };
    signInEnds.set(result, { reason, ...(record === undefined ? {} : { record }) });
    return result;
  };

  const completeSignInSteps: ConnectorRuntimeShape["completeSignIn"] = Effect.fn(
    "ConnectorRuntime.completeSignIn",
  )(function* (query) {
    const claimed = query.state === undefined ? undefined : flows.claim(query.state);
    if (claimed === undefined) {
      return signInFailed(
        undefined,
        "This sign-in link is invalid or has expired. Start sign-in again from Scient.",
        "expired_link",
      );
    }
    const removedMessage = "This connected service was removed before sign-in finished.";
    const record = yield* findRecord(claimed.connectorId);
    if (record === undefined || record.auth.type !== "oauth" || !isLive(record.connectorId)) {
      return signInFailed(undefined, removedMessage, "removed");
    }
    const fail = (message: string, reason: string) =>
      markStatus(record, record.status, message).pipe(
        Effect.as(signInFailed(record.displayName, message, reason, record)),
      );
    // Before anything else in the answer is believed, its error included.
    if (!isExpectedIssuer(claimed, query.issuer))
      return yield* fail("The sign-in answer came from another service.", "wrong_issuer");
    if (query.error !== undefined) {
      const code = query.error.replace(/[^\w.-]/g, "").slice(0, 64);
      return yield* fail(
        code === "access_denied"
          ? "Sign-in was cancelled or denied."
          : `The service could not complete sign-in${code ? ` (${code})` : ""}.`,
        code === "access_denied"
          ? "denied"
          : OAUTH_ERROR_CODES.has(code)
            ? `service_${code}`
            : "service_error",
      );
    }
    if (query.code === undefined || query.code.length === 0) {
      return yield* fail("The service did not return an authorization code.", "no_code");
    }
    const code = query.code;
    const exchanged = yield* Effect.tryPromise({
      try: () => flows.complete(claimed, code),
      catch: (error) =>
        isConnectorOAuthError(error) ? error.message : "Sign-in could not be completed.",
    }).pipe(Effect.exit);
    if (Exit.isFailure(exchanged)) {
      if (!isLive(record.connectorId)) return signInFailed(undefined, removedMessage, "removed");
      return yield* fail(
        Option.getOrElse(Exit.findErrorOption(exchanged), () => "Sign-in could not be completed."),
        "exchange_failed",
      );
    }
    const result = exchanged.value;
    // Commit under the lifecycle lock, so a refresh of the previous grant or a
    // disconnect cannot interleave; anything that loses the race is revoked.
    return yield* lifecycle(record.connectorId).withPermits(1)(
      Effect.gen(function* () {
        const current = yield* findRecord(record.connectorId);
        if (current === undefined || !isLive(record.connectorId)) {
          yield* revokeLater(record, result.session);
          return signInFailed(undefined, removedMessage, "removed");
        }
        // Started before it was used without sign-in again: a refusal since then asks anew.
        if (!flows.isCurrent(claimed)) {
          yield* revokeLater(current, result.session);
          return signInFailed(
            current.displayName,
            `${current.displayName} changed while signing in. Sign in again from Scient.`,
            "superseded",
            current,
          );
        }
        if (current.auth.type !== "oauth") {
          yield* revokeLater(record, result.session);
          return signInFailed(undefined, removedMessage, "removed");
        }
        // Started before the address moved: its grant is for the old address.
        if (!sessionServes(result.session, current.url)) {
          yield* revokeLater(current, result.session);
          return signInFailed(
            current.displayName,
            `${current.displayName} moved while signing in. Sign in again from Scient.`,
            "superseded",
            current,
          );
        }
        const previousRef = current.auth.credentialRef;
        const stored = yield* readStoredOAuth(current).pipe(Effect.orElseSucceed(() => undefined));
        const base =
          oauthCache.get(record.connectorId)?.material ?? stored?.material ?? emptyOAuthMaterial;
        const material = applySignIn(
          base,
          result,
          options.environmentId === undefined ? undefined : yield* options.environmentId,
        );
        const saved = yield* Effect.gen(function* () {
          if (previousRef !== undefined && stored !== undefined) {
            const version = yield* credentials.replace(
              previousRef,
              encodeOAuthMaterial(material),
              stored.version,
            );
            return { ref: previousRef, version };
          }
          const ref = yield* credentials.put(
            { type: "connector", connectorId: record.connectorId },
            "oauth-connection",
            encodeOAuthMaterial(material),
            { label: `${record.displayName} sign-in` },
          );
          return { ref, version: 1 };
        }).pipe(Effect.exit);
        if (Exit.isFailure(saved)) {
          yield* revokeLater(record, result.session);
          return yield* fail("The sign-in could not be saved.", "save_failed");
        }
        const session = result.session;
        // The keys of the headers it has now: a header save waits for the lock held here.
        const keys = yield* extraHeadersOf(current).pipe(Effect.map(headerSecrets), Effect.option);
        const scopes = Option.isNone(keys)
          ? undefined
          : shownScopesOf(session.scope?.split(/\s+/), keys.value);
        const updated = yield* updateRecord(
          record.connectorId,
          (latest, updatedAt) => ({
            ...latest,
            auth: {
              type: "oauth",
              credentialRef: saved.value.ref,
              usesOwnClient: material.ownClient !== undefined,
              issuer: session.issuer,
              ...(scopes === undefined ? {} : { scopes }),
              // Its handshake still asks for no sign-in, so the next sign-in starts there too.
              ...(latest.auth.type === "oauth" && latest.auth.challenge !== undefined
                ? { challenge: latest.auth.challenge }
                : {}),
            },
            // Every sign-in is a new credential generation, even for the same
            // issuer and scopes (it may be another account).
            authRevision: latest.authRevision + 1,
            status: "connected",
            lastError: undefined,
            updatedAt,
          }),
          true,
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              sessions.dropConnector(record.connectorId);
              lifecycles.clearRefusal(record.connectorId);
              rejectedCredentialFingerprints.delete(record.connectorId);
            }),
          ),
          Effect.exit,
        );
        if (Exit.isFailure(updated)) {
          yield* revokeLater(record, session);
          // Only a credential created by this sign-in is discarded; an existing one keeps its client.
          if (saved.value.ref !== previousRef) {
            yield* credentials.remove(saved.value.ref).pipe(Effect.ignore);
          }
          return signInFailed(
            record.displayName,
            "The sign-in could not be saved.",
            "save_failed",
            record,
          );
        }
        // The previous entry could not be read, so a new one replaced it.
        if (previousRef !== undefined && previousRef !== saved.value.ref)
          yield* deleteUnusedCredentials().pipe(Effect.ignore);
        publishOAuth(record.connectorId, { material, version: saved.value.version });
        const connected = {
          outcome: "connected" as const,
          displayName: record.displayName,
          message: `${record.displayName} is connected. You can close this tab and return to Scient.`,
        };
        signInEnds.set(connected, { reason: "connected", record });
        return connected;
      }),
    );
  });

  /** Sign-ins people start, and how each one ended: connected, or why it did not. */
  const startSignIn: ConnectorRuntimeShape["startSignIn"] = (input) =>
    findRecord(input.connectorId).pipe(
      Effect.flatMap((record) =>
        startSignInSteps(input).pipe(
          Effect.onExit((exit) =>
            record === undefined
              ? Effect.void
              : recordExtensionEvents([
                  {
                    name: "extension.sign_in.started",
                    properties: {
                      owner: "scient",
                      ...connectorFacts(record),
                      outcome: Exit.isSuccess(exit) ? "ok" : "error",
                      ...(Exit.isSuccess(exit)
                        ? {}
                        : {
                            failureClass: Option.match(Exit.findErrorOption(exit), {
                              onNone: () => "unknown",
                              onSome: (error) => error.reason,
                            }),
                          }),
                    },
                  },
                ]),
          ),
        ),
      ),
    );
  /** Each sign-in flow's waiters and, briefly, how it ended, by its OAuth `state`. */
  const signInWaiters = new Map<string, Set<Deferred.Deferred<"connected" | "failed">>>();
  const signInOutcomes = new Map<string, "connected" | "failed">();
  const signInEnded: NonNullable<ConnectorRuntimeShape["signInEnded"]> = (state) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const waiter = Deferred.makeUnsafe<"connected" | "failed">();
        const ended = signInOutcomes.get(state);
        if (ended !== undefined) Deferred.doneUnsafe(waiter, Exit.succeed(ended));
        const waiters = signInWaiters.get(state) ?? new Set();
        waiters.add(waiter);
        signInWaiters.set(state, waiters);
        return waiter;
      }),
      (waiter) => Deferred.await(waiter),
      (waiter) =>
        Effect.sync(() => {
          const waiters = signInWaiters.get(state);
          waiters?.delete(waiter);
          if (waiters?.size === 0) signInWaiters.delete(state);
        }),
    );
  const completeSignIn: ConnectorRuntimeShape["completeSignIn"] = (query) =>
    completeSignInSteps(query).pipe(
      Effect.tap((result) => {
        const end = signInEnds.get(result);
        if (query.state !== undefined) {
          const outcome = result.outcome === "connected" ? "connected" : "failed";
          // Kept a little while, for a waiter that starts just after the callback.
          signInOutcomes.set(query.state, outcome);
          for (const old of [...signInOutcomes.keys()].slice(0, -50)) signInOutcomes.delete(old);
          for (const waiter of signInWaiters.get(query.state) ?? [])
            Deferred.doneUnsafe(waiter, Exit.succeed(outcome));
        }
        return recordExtensionEvents([
          {
            name: "extension.sign_in.finished",
            properties: {
              owner: "scient",
              ...(end?.record === undefined ? {} : connectorFacts(end.record)),
              outcome: result.outcome === "connected" ? "ok" : "error",
              reason: (end?.reason ?? "unknown").replace(/[^\w.-]/g, "").slice(0, 64),
            },
          },
        ]);
      }),
    );

  /**
   * Saves a same-origin move the person chose. Nothing is sent at the new path here. A sign-in
   * keeps working only where its RFC 8707 resource covers the new address; otherwise the
   * connector waits for a new sign-in, so its token never goes there.
   */
  const moveTo = Effect.fn("ConnectorRuntime.moveTo")(function* (
    connectorId: ConnectorId,
    raw: string,
  ) {
    yield* lifecycle(connectorId).withPermits(1)(
      Effect.gen(function* () {
        const record = yield* requireRecord(connectorId);
        const target = new URL(record.url);
        const typed = URL.canParse(raw) ? new URL(raw) : undefined;
        if (
          record.local !== undefined ||
          pluginHttp.has(connectorId) ||
          record.auth.type === "source-control" ||
          typed === undefined ||
          typed.origin !== target.origin ||
          typed.username !== "" ||
          typed.password !== "" ||
          typed.search !== "" ||
          typed.hash !== ""
        )
          return yield* extensionsError(
            "invalid-input",
            `Only a new path on ${target.origin} can be saved for ${record.displayName}. Add the service again for another address.`,
          );
        // The record's own query stays.
        target.pathname = typed.pathname;
        const url = yield* checkUrl(target.href, policyOf(record));
        if (url === record.url) return;
        // A sign-in that can't be read can't be shown to cover the new address.
        const signInLost =
          record.auth.type === "oauth" &&
          (yield* loadOAuth(record).pipe(
            Effect.map((entry) => entry?.material.session),
            Effect.map((session) => session !== undefined && !sessionServes(session, url)),
            Effect.orElseSucceed(() => true),
          ));
        // Which MCP version it speaks was learned at the old address, and so was what a request
        // that address refused said about signing in.
        yield* updateRecord(connectorId, ({ modern: _previous, ...latest }, updatedAt) => {
          let auth = latest.auth;
          if (auth.type === "oauth") {
            const { challenge: _said, ...rest } = auth;
            auth = rest;
          }
          return {
            ...latest,
            url,
            auth,
            authRevision: latest.authRevision + 1,
            ...(signInLost
              ? {
                  status: "needs-auth" as const,
                  lastError: movedSignInMessage(record),
                }
              : { lastError: undefined }),
            updatedAt,
          };
        }).pipe(credentialCauses.around(connectorId, { type: "moved" }));
        moves.set(connectorId, (moves.get(connectorId) ?? 0) + 1);
        eraSeen.delete(connectorId);
      }),
    );
    sessions.dropConnector(connectorId);
    rejectedCredentialFingerprints.delete(connectorId);
  });

  /**
   * Replaces a hosted connector's extra headers; one sent without a value keeps its saved one.
   * Returns the record as saved: calls use it while the old values are still being put away.
   */
  const setHeaders = Effect.fn("ConnectorRuntime.setHeaders")(function* (
    connectorId: ConnectorId,
    input: ReadonlyArray<ConnectorHeaderInput>,
  ) {
    return yield* lifecycle(connectorId).withPermits(1)(
      Effect.gen(function* () {
        const record = yield* requireRecord(connectorId);
        if (
          record.local !== undefined ||
          pluginHttp.has(connectorId) ||
          record.auth.type === "source-control"
        )
          return yield* extensionsError(
            "invalid-input",
            `${record.displayName} takes no extra headers.`,
          );
        // Saved values that can't be read can still be replaced, each by a typed one.
        const saved = input.some((entry) => entry.value === undefined)
          ? yield* extraHeadersOf(record)
          : [];
        const next = yield* checkExtraHeaders(
          input,
          record.auth.type === "credential" ? record.auth.headerName?.toLowerCase() : undefined,
          saved,
        );
        const headers = yield* storeHeaders(record, next);
        const keys = headerSecrets(next);
        let committed = record;
        yield* updateRecord(
          connectorId,
          ({ headers: _previous, ...latest }, updatedAt) => {
            let auth = latest.auth;
            // A sign-in's scopes and what a refused request said stay, less what repeats a header
            // that is now a key.
            if (auth.type === "oauth") {
              const { scopes: _granted, challenge, ...kept } = auth;
              const scopes = shownScopesOf(auth.scopes, keys);
              auth = {
                ...kept,
                ...(scopes === undefined ? {} : { scopes }),
                ...(challenge === undefined
                  ? {}
                  : { challenge: signInChallengeOf(challenge, keys) }),
              };
            }
            committed = {
              ...latest,
              auth,
              ...(headers === undefined ? {} : { headers }),
              authRevision: latest.authRevision + 1,
              lastError: undefined,
              updatedAt,
            };
            return committed;
          },
          true,
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              sessions.dropConnector(connectorId);
              rejectedCredentialFingerprints.delete(connectorId);
            }),
          ),
          Effect.tapError(() =>
            headers === undefined
              ? Effect.void
              : credentials.remove(headers.ref).pipe(Effect.ignore),
          ),
        );
        if (record.headers !== undefined) yield* deleteUnusedCredentials().pipe(Effect.ignore);
        return committed;
      }),
    );
  });

  const runTest = Effect.fn("ConnectorRuntime.test")(function* (
    input: Parameters<ConnectorRuntimeShape["test"]>[0],
    /** Scient's own read for sign-in codes: the person's consent, not an agent's access, allows it. */
    forCodes = false,
  ) {
    const record = yield* requireRecord(input.connectorId);
    const checkedAt = yield* isoNow;
    const localLocation =
      input.location?.projectId === undefined
        ? undefined
        : { projectId: input.location.projectId, worktreePath: input.location.worktreePath };
    const result = (
      outcome: ConnectorTestResult["outcome"],
      message?: string,
    ): ConnectorTestResult => ({
      connectorId: record.connectorId,
      outcome,
      checkedAt,
      tools: [],
      ...(message === undefined ? {} : { message }),
    });
    // An agent that was not chosen learns nothing about it, not even that it needs a sign-in; a
    // plain check of one that is merely off still works, as before.
    if (!isForAgent(record, input.location?.providerInstanceId))
      return result("error", NOT_FOR_THIS_AGENT);
    if (
      !forCodes &&
      input.location &&
      !isAvailableIn(record, input.location.projectId, choiceViewOf(yield* store.read))
    )
      return result("error", "This account is unavailable in this project.");
    if (record.status === "needs-auth" && !canRecheckSignIn(record))
      return result("needs-auth", "Sign in to use this service.");
    // Calling its tools is using it: only where a chat would get it (on, eligible, this project).
    if (forCodes && !(yield* isPluginEligible(record)))
      return result(
        "error",
        `${record.displayName} belongs to a plugin that is off or not verified.`,
      );
    if ((input.calls?.length ?? 0) > 0 && !forCodes) {
      const unusable = yield* unusableIn(
        record,
        input.location?.projectId,
        false,
        input.location?.providerInstanceId,
      );
      if (unusable !== undefined) return result("error", unusable);
    }
    if (record.local !== undefined) {
      const local = (yield* summaryOf(record)).local;
      const broken = local?.problem ?? local?.missingProgram;
      if (broken !== undefined) return result("error", broken);
      if (local !== undefined && local.missing.length > 0) {
        return result("needs-setup", `Needs ${local.missing.join(", ")}.`);
      }
      // What the caller's project may use: a sign-in or key scoped elsewhere is missing here.
      const ready = yield* localConnectors
        .start(record, record.serverName, localLocation, { checking: true })
        .pipe(Effect.result);
      if (ready._tag === "Success" && ready.success.signInProgress)
        return result("error", ready.success.signInProgress);
      if (ready._tag === "Success" && ready.success.missing.length > 0)
        return result("needs-setup", `Needs ${ready.success.missing.join(", ")}.`);
    }
    const fetch = makeConnectorFetch({
      policy: policyOf(record),
      // As the proxy, so Test reports a same-origin move.
      redirect: "same-origin-get",
      ownHeaders: sendsOwnHeaders(record),
      timeoutMs: CONNECTOR_CONTROL_TIMEOUT_MS,
      maxResponseBytes: CONNECTOR_CONTROL_MAX_RESPONSE_BYTES * 8,
    });
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const applied: Array<string | undefined> = [];
    let callAccess: AbortSignal | undefined;
    const authorizedFetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, name) => {
        headers[name] = value;
      });
      if (record.local !== undefined) {
        const method = init?.method ?? "GET";
        const body = init?.body;
        const outcome = await run(
          exchangeLocal(
            record,
            {
              method: method === "POST" || method === "DELETE" ? method : "GET",
              sessionId: headers["mcp-session-id"],
              body: typeof body === "string" ? new TextEncoder().encode(body) : undefined,
              signal: init?.signal ?? new AbortController().signal,
            },
            localLocation,
          ),
        );
        applied.push(...outcome.secrets);
        return outcome.response;
      }
      if (callAccess?.aborted)
        throw new ConnectorUnavailableError({ kind: "failed", message: CALL_ACCESS_CHANGED });
      const outcome: SendOutcome = await run(
        sendAuthorized(
          record,
          {
            method: init?.method ?? "GET",
            headers,
            body: init?.body as string | undefined,
            signal:
              callAccess && init?.signal
                ? AbortSignal.any([callAccess, init.signal])
                : (callAccess ?? init?.signal ?? undefined),
          },
          (_url, requestInit) => fetch(url, requestInit),
          undefined,
          true,
        ),
      );
      if (outcome.type === "response") {
        applied.push(...outcome.secrets);
        {
          const classified = outcome.forbidden;
          if (classified === "insufficient-scope") {
            void outcome.response.body?.cancel().catch(() => undefined);
            const scopeMessage = `${record.displayName} needs additional permissions (insufficient scope). Check the account or reconnect in Settings → Extensions.`;
            await run(markStatus(record, record.status, scopeMessage));
            throw new ConnectorUnavailableError({ kind: "failed", message: scopeMessage });
          }
        }
        return outcome.response;
      }
      if (outcome.type === "rejected") {
        void outcome.response?.body?.cancel().catch(() => undefined);
        // A refused sign-in reads as needing sign-in; a refused key names what refused it.
        throw new ConnectorUnavailableError({
          kind: record.auth.type === "oauth" || record.auth.type === "none" ? "lost" : "failed",
          message: outcome.message,
        });
      }
      if (outcome.type === "failed" && outcome.movedTo !== undefined)
        throw new ConnectorMoved({ url: outcome.movedTo, message: outcome.message });
      throw new ConnectorUnavailableError({ kind: outcome.type, message: outcome.message });
    };
    // Server-provided text reaches the settings UI and agents; a reflected credential must not.
    const credentialsNow = () =>
      record.local === undefined
        ? credentialSet(applied)
        : localConnectors.credentialsFor(record.connectorId);
    const listing = Effect.tryPromise({
      try: async (signal) => {
        // Cut off (a code read's time limit), the request in flight stops too.
        const spoken = makeDualEraFetch(
          (url, init) =>
            authorizedFetch(url, {
              ...init,
              signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
            }),
          {
            modern: speaksModern(record),
            onVerdict: eraReport(record),
          },
        );
        const transport = new StreamableHTTPClientTransport(new URL(record.url), {
          fetch: spoken.fetch,
        });
        const client = new Client({ name: "Scient", version: "1" });
        try {
          // exactOptionalPropertyTypes rejects the SDK's own transport class against its interface.
          await client.connect(transport as unknown as Transport);
          const listed = await client.listTools();
          const tools = { tools: spoken.usable(listed.tools) };
          return {
            serverName: client.getServerVersion()?.name,
            serverVersion: client.getServerVersion()?.version,
            tools: tools.tools,
            calls:
              input.calls === undefined
                ? undefined
                : await callTools(
                    client,
                    // Scient's own read calls only a tool the connector says it has.
                    forCodes
                      ? input.calls.filter((call) =>
                          tools.tools.some((tool) => tool.name === call.tool),
                        )
                      : input.calls,
                    credentialsNow,
                    forCodes ? CODES_RESULT_CHARS : undefined,
                  ),
          };
        } finally {
          await transport.terminateSession().catch(() => undefined);
          await client.close().catch(() => undefined);
        }
      },
      catch: (cause) => new ConnectorUpstreamError({ cause }),
    }).pipe(Effect.exit);
    // Explicit agent tool calls share the proxy's grant. A plain check can still test an
    // off connector, and the person's separate consent governs mailbox code reads.
    const listed = yield* record.local === undefined && !forCodes && (input.calls?.length ?? 0) > 0
      ? watchGrant(record, input.location?.projectId, input.location?.providerInstanceId).pipe(
          Effect.flatMap((access) => {
            callAccess = access;
            return listing;
          }),
          Effect.scoped,
        )
      : listing;
    if (callAccess?.aborted) return result("error", CALL_ACCESS_CHANGED);
    if (Exit.isFailure(listed)) {
      const error = Option.getOrUndefined(Exit.findErrorOption(listed))?.cause;
      if (isConnectorUnavailableError(error)) {
        return error.kind === "lost"
          ? result("needs-auth", "Sign in again to use this service.")
          : result("unreachable", error.message);
      }
      // Offered beside Test, saved only when the person chooses. "unreachable" is for clients
      // that predate `movedTo`.
      if (isConnectorMoved(error))
        return {
          ...result("unreachable", `${record.displayName} moved to ${error.url}.`),
          movedTo: error.url,
        };
      if (isConnectorEgressRejected(error) || error instanceof TypeError) {
        return result("unreachable", describeEgressFailure(error));
      }
      // Scient writes a local program's start and stop failures for people; the program's own
      // error text may still carry its key or session.
      if (record.local !== undefined && error instanceof Error) {
        const message = redactText(
          error.message,
          localConnectors.credentialsFor(record.connectorId),
        )
          .replace(/^MCP error -?\d+: /, "")
          .trim();
        if (message.length > 0) return result("error", message);
      }
      return result("error", "The service did not complete the MCP handshake and tool listing.");
    }
    // Only a successful handshake and tool listing can repair an old missing sign-in here.
    if (
      canRecheckSignIn(record) ||
      (record.status === "needs-credential" &&
        (record.auth.type === "credential" || record.auth.type === "source-control"))
    ) {
      rejectedCredentialFingerprints.delete(record.connectorId);
      yield* markConnected(record);
    } else if (record.lastError !== undefined) {
      yield* updateRecord(record.connectorId, (current, updatedAt) => ({
        ...current,
        lastError: undefined,
        updatedAt,
      })).pipe(Effect.ignore);
    }
    const credentials = credentialsNow();
    const clean = (text: string | undefined) => {
      const trimmed = text === undefined ? "" : redactText(text, credentials).trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };
    const serverName = clean(listed.value.serverName);
    const serverVersion = clean(listed.value.serverVersion);
    return {
      ...result("ok"),
      ...(serverName === undefined ? {} : { serverName }),
      ...(serverVersion === undefined ? {} : { serverVersion }),
      ...(listed.value.calls === undefined ? {} : { calls: listed.value.calls }),
      tools: listed.value.tools.flatMap((tool) => {
        const name = clean(tool.name);
        if (name === undefined) return [];
        const title = clean(tool.title);
        const parameters = extractToolParameters(tool.inputSchema, (text) =>
          redactText(text, credentials),
        );
        return [
          {
            name,
            ...(parameters === undefined ? {} : { parameters }),
            ...(title === undefined ? {} : { title }),
            ...(tool.description === undefined
              ? {}
              : { description: redactText(tool.description, credentials) }),
            ...(tool.annotations?.readOnlyHint === undefined
              ? {}
              : { readOnly: tool.annotations.readOnlyHint }),
            ...(tool.annotations?.destructiveHint === undefined
              ? {}
              : { destructive: tool.annotations.destructiveHint }),
          },
        ];
      }),
    };
  });
  /**
   * New headers may be all a refused connector lacked, so it is checked once with them: a key
   * connector as Test does, and one that never signed in by its handshake, which they may open.
   * A check that could not be made is the connector's error, as the save cleared the last one.
   * Only the record the save committed: a refusal or other change since has its own answer.
   */
  const recheckWithHeaders = Effect.fn("ConnectorRuntime.recheckWithHeaders")(function* (
    record: ConnectorRecord,
  ) {
    const { connectorId } = record;
    if ((yield* requireRecord(connectorId)).authRevision !== record.authRevision) return;
    const failed = (message: string | undefined) =>
      updateRecord(connectorId, (current, updatedAt) =>
        message === undefined ||
        current.authRevision !== record.authRevision ||
        current.lastError !== undefined
          ? current
          : { ...current, lastError: message, updatedAt },
      );
    if (record.status === "needs-credential" && record.auth.type === "credential") {
      const checked = yield* runTest({ connectorId });
      if (checked.outcome !== "ok") yield* failed(checked.message);
      return;
    }
    if (
      record.status !== "needs-auth" ||
      record.auth.type !== "oauth" ||
      record.auth.credentialRef !== undefined
    )
      return;
    // A request it refused showed that its open handshake proves nothing, whatever a save
    // changes. Trying it again is the person's own act (`tryWithoutSignIn`), not a save's.
    if (record.auth.challenge !== undefined) return;
    const { probe, secrets } = yield* handshakeWithoutSignIn(record);
    if (probe.type === "open") yield* connectWithoutSignIn(record);
    else if (probe.type !== "auth-required")
      yield* failed(probeFailure(probe, record.displayName, secrets).message);
  });

  /**
   * The person's retry of a connector whose request was refused though its handshake asks for no
   * sign-in: the headers may have been what it lacked, or the service may have opened. One
   * handshake; no tool call is repeated, and the next one says the rest.
   */
  const tryWithoutSignIn = Effect.fn("ConnectorRuntime.tryWithoutSignIn")(function* (
    connectorId: ConnectorId,
  ) {
    const record = yield* requireRecord(connectorId);
    if (
      record.status !== "needs-auth" ||
      record.auth.type !== "oauth" ||
      record.auth.challenge === undefined ||
      record.auth.credentialRef !== undefined
    )
      return yield* extensionsError(
        "invalid-input",
        `${record.displayName} can't be tried without sign-in.`,
      );
    const { probe, secrets } = yield* handshakeWithoutSignIn(record);
    if (probe.type === "auth-required")
      return yield* extensionsError(
        "sign-in-failed",
        `${record.displayName} asks for sign-in. Sign in to use it.`,
      );
    if (probe.type !== "open") return yield* probeFailure(probe, record.displayName, secrets);
    if (!(yield* connectWithoutSignIn(record)))
      return yield* extensionsError("invalid-input", changedWhileChecked(record));
  });

  const test: ConnectorRuntimeShape["test"] = (input) => runTest(input);
  const callForCodes: NonNullable<ConnectorRuntimeShape["callForCodes"]> = (input) =>
    runTest(
      {
        connectorId: input.connectorId,
        calls: [{ tool: input.tool, arguments: input.arguments }],
      },
      true,
    ).pipe(
      Effect.map((checked: Effect.Success<ReturnType<ConnectorRuntimeShape["test"]>>) => {
        if (checked.outcome !== "ok") return undefined;
        if (!checked.tools.some((tool) => tool.name === input.tool)) return "missing-tool" as const;
        const call = checked.calls?.[0];
        return call === undefined || call.isError ? undefined : { text: call.text };
      }),
      Effect.catch(() => Effect.undefined),
    );

  /**
   * Follows Source Control: connects GitHub with its account unless GitHub is there or the user
   * removed it, and moves Source Control connectors between connected and needs-credential.
   * Never changes whether a connector is on or which projects receive it.
   */
  const followSourceControl = Effect.fn("ConnectorRuntime.followSourceControl")(function* () {
    if (Option.isNone(github)) return;
    const source = github.value;
    const state = yield* store.read;
    if (!state.writable) return;
    const present = state.connectors.filter((record) =>
      isCredentialDestination(record.url, source.mcpUrl),
    );
    for (const record of present) {
      if (record.auth.type !== "source-control" || !isLive(record.connectorId)) continue;
      const lent = yield* source
        .get(record.auth.host, { account: record.auth.account })
        .pipe(Effect.option);
      // Source Control could not answer just now: leave the status as it is.
      if (Option.isNone(lent)) continue;
      if (Option.isSome(lent.value)) {
        const borrowedFp = secretFingerprint([Redacted.value(lent.value.value.token)]);
        const rejectedFp = rejectedCredentialFingerprints.get(record.connectorId);
        if (rejectedFp === undefined || rejectedFp !== borrowedFp) {
          rejectedCredentialFingerprints.delete(record.connectorId);
          if (record.status !== "connected") yield* markConnected(record);
        }
      } else if (record.status === "connected") {
        yield* markStatus(record, "needs-credential", accountGone(record.auth.account));
      }
    }
    if (present.length > 0 || state.githubFromSourceControlDeclined) return;
    const lent = yield* source.get("github.com").pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(lent)) return;
    const curated = curatedServerForUrl(source.mcpUrl);
    const displayName = curated?.displayName ?? "GitHub";
    const createdAt = yield* isoNow;
    const record: ConnectorRecord = {
      connectorId: yield* newConnectorId,
      serverName: displayName,
      displayName,
      ...(curated?.description === undefined ? {} : { description: curated.description }),
      url: source.mcpUrl,
      source:
        curated?.registry === undefined
          ? { type: "url" }
          : { type: "registry", name: curated.registry.name, version: curated.registry.version },
      auth: { type: "source-control", host: "github.com", account: lent.value.login },
      status: "connected",
      enabled: true,
      authRevision: 0,
      availability: { type: "all-projects" },
      createdAt,
      updatedAt: createdAt,
    };
    // Checked again inside the write, so a removal that got there first wins.
    const created = yield* store
      .update((current) =>
        current.githubFromSourceControlDeclined ||
        current.connectors.some((entry) => isCredentialDestination(entry.url, source.mcpUrl))
          ? Effect.succeed([false, current] as const)
          : withNewRecord(current, record).pipe(Effect.map(([, next]) => [true, next] as const)),
      )
      .pipe(Effect.orElseSucceed(() => false));
    if (created) yield* publishChange;
  });

  let followedAt = Number.NEGATIVE_INFINITY;
  const followLock = Semaphore.makeUnsafe(1);
  const followSourceControlNow = followLock.withPermits(1)(
    Effect.suspend(() => {
      if (now() - followedAt < FOLLOW_SOURCE_CONTROL_MS) return Effect.void;
      followedAt = now();
      return followSourceControl();
    }),
  );

  const sessionGone = Effect.fn("ConnectorRuntime.sessionGone")(function* (
    record: ConnectorRecord,
    request: Pick<ConnectorForwardRequest, "body">,
  ) {
    const stopped =
      record.local === undefined
        ? undefined
        : ((yield* summaryOf(record)).local?.problem ?? `${record.displayName} stopped running.`);
    return sessionGoneResponse(request.body, stopped);
  });

  /**
   * What a service's own answers said about MCP 2026-07-28 at the address they came from. Current
   * at once for every answer and delivery, and saved beside the exchange that brought it.
   */
  const eraSeen = new Map<string, { readonly url: string; readonly modern: boolean }>();
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const speaksModern = (record: Pick<ConnectorRecord, "connectorId" | "url" | "modern">) => {
    const seen = eraSeen.get(record.connectorId);
    return seen?.url === record.url ? seen.modern : record.modern === true;
  };
  /** Moves of each connector: an answer from before one says nothing about its address now. */
  const moves = new Map<string, number>();
  /** Takes the verdict of one exchange with the service, started now. */
  const eraReport = (record: ConnectorRecord) => {
    const { connectorId, url } = record;
    const started = moves.get(connectorId);
    return (modern: boolean) => {
      if (moves.get(connectorId) !== started || pluginHttp.has(connectorId)) return;
      eraSeen.set(connectorId, { url, modern });
      // Compared with the record as saved then: another answer may have changed it since.
      runFork(
        updateRecord(connectorId, (current, updatedAt) => {
          const latest = speaksModern(current);
          if ((current.modern === true) === latest) return current;
          const { modern: _previous, ...rest } = current;
          return { ...rest, ...(latest ? { modern: latest } : {}), updatedAt };
        }).pipe(Effect.ignore),
      );
    };
  };
  const deliveredOf = (record: ConnectorRecord) =>
    eligibleOf({ ...record, modern: speaksModern(record) });

  const unavailable: ConnectorRuntimeShape["unavailable"] = (request, message) =>
    store.read.pipe(
      Effect.map(({ connectors }) => {
        const record = connectors.find((entry) => entry.connectorId === request.connectorId);
        return connectorUnavailableResponse(request, message, record && speaksModern(record));
      }),
    );

  const forward: ConnectorRuntimeShape["forward"] = Effect.fn("ConnectorRuntime.forward")(
    function* (request) {
      const state = yield* store.read;
      const record =
        state.connectors.find((entry) => entry.connectorId === request.connectorId) ??
        pluginHttp.get(request.connectorId)?.record;
      const rpc = request.method === "POST" ? parseRpcRequest(request.body) : {};
      const asked = request.method === "POST" ? discoveryRequestOf(request.body) : undefined;
      const modern = asked?.modern === true;
      const correlationId = yield* random.uuidV4();
      const recordToolUse = (decision: "allowed" | "denied", outcome?: "ok" | "error") =>
        record !== undefined && rpc.method === "tools/call" && rpc.toolName !== undefined
          ? credentials.recordUse({
              scope: request.scope,
              target: `${record.serverName}/${rpc.toolName}`,
              decision,
              ...(outcome === undefined ? {} : { outcome }),
              correlationId,
            })
          : Effect.void;
      // Which connector agents actually use: one event per tool call, with what the agent got.
      const recordToolCall = (
        outcome: "ok" | "error" | "denied",
        detail: { readonly failureClass?: string; readonly httpStatus?: number } = {},
      ) =>
        record !== undefined && rpc.method === "tools/call" && rpc.toolName !== undefined
          ? recordExtensionEvents([
              {
                name: "extension.tool.called",
                properties: {
                  owner: "scient",
                  ...connectorFacts(record),
                  // Cut only for memory; the contract's sanitizer cleans and shortens it.
                  tool: rpc.toolName.slice(0, ANALYTICS_TEXT_INPUT_LIMIT),
                  outcome,
                  status: record.status,
                  ...(request.scope.thread === undefined
                    ? {}
                    : { callerProviderInstance: request.scope.thread.providerInstanceId }),
                  ...detail,
                },
              },
            ])
          : Effect.void;
      /**
       * Opens or closes the connector's outage: a transport failure or a broken answer opens one;
       * only an MCP answer to the call, seen in its body, closes it. A lost sign-in, an unreadable
       * vault and a call still waiting say nothing about whether the service works.
       */
      const recordOutage = (
        outcome: "ok" | "error",
        detail: { readonly failureClass?: string; readonly httpStatus?: number } = {},
      ) =>
        record !== undefined && rpc.method === "tools/call" && rpc.toolName !== undefined
          ? Clock.currentTimeMillis.pipe(
              Effect.flatMap((at) =>
                recordExtensionEvents(outages.toolCall(record, outcome, detail, at)),
              ),
            )
          : Effect.void;
      const usable =
        record !== undefined &&
        isLive(record.connectorId) &&
        isOn(record) &&
        (yield* isPluginEligible(record));
      if (!usable || record.status !== "connected") {
        yield* recordToolUse("denied");
        yield* recordToolCall("denied", {
          failureClass: usable
            ? record.status
            : record !== undefined && !isOn(record)
              ? "disabled"
              : "unavailable",
        });
        // A sign-in the service refused stays the person's to fix: discovery keeps failing.
        const refused = usable ? lifecycles.standingRefusal(record) : undefined;
        if (refused !== undefined && record !== undefined)
          return credentialRefusal(request, refused, speaksModern(record));
        return connectorUnavailableResponse(
          request,
          record === undefined
            ? "This connected service was removed in Scient."
            : lostGrantMessage(record),
          record !== undefined && speaksModern(record),
        );
      }
      const reportEra = eraReport(record);
      const providerSessionId = request.scope.thread?.providerSessionId;
      if (providerSessionId === undefined) {
        return connectorUnavailableResponse(
          request,
          lostGrantMessage(record),
          speaksModern(record),
        );
      }

      // The agent only ever holds proxy-owned session ids bound to its own session.
      const { "mcp-session-id": sentSessionId, ...forwarded } = request.headers;
      // Modern MCP has no sessions and says to ignore one.
      const proxySessionId = modern ? undefined : sentSessionId;
      let upstreamSessionId: string | undefined;
      if (proxySessionId !== undefined) {
        upstreamSessionId = sessions.resolve(
          proxySessionId,
          record.connectorId,
          providerSessionId,
          sessionReach(record),
        );
        if (upstreamSessionId === undefined) {
          yield* recordToolCall("error", { failureClass: "session_gone" });
          return yield* sessionGone(record, request);
        }
      }

      const permits = lifecycles.permitsFor(record.connectorId);
      // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- The returned body owns this exchange beyond the request fiber; release aborts it on body completion or cancellation.
      const exchange = new AbortController();
      let deadline: ExchangeDeadline | undefined;
      let released = false;
      const release = Effect.suspend(() => {
        if (released) return Effect.void;
        released = true;
        deadline?.dispose();
        exchange.abort();
        return Semaphore.release(permits, 1).pipe(Effect.asVoid);
      }).pipe(Effect.uninterruptible);
      // The HTTP scope also closes if the request ends during the audit or the body is never
      // pulled. Register cleanup atomically with admission, before any interruptible work.
      const admitted = yield* Effect.acquireRelease(
        Semaphore.takeIfAvailable(permits, 1),
        (taken) => (taken ? release : Effect.void),
      );
      if (!admitted) {
        yield* recordToolCall("error", { failureClass: "busy" });
        return refusal(
          request,
          `${record.displayName} has too many requests in progress. Retry shortly.`,
          { status: 503, error: "connector_busy", modern: speaksModern(record) },
        );
      }
      // Hosted exchanges run on their own clocks; a local program keeps its own lifetime.
      deadline =
        record.local === undefined
          ? startExchangeDeadline({
              kind:
                request.method === "GET" || rpc.method === "subscriptions/listen"
                  ? "stream"
                  : rpc.method === "tools/call"
                    ? "call"
                    : "request",
              timers: options.exchangeTimers ?? systemExchangeTimers,
              abort: (reason) => exchange.abort(reason),
            })
          : undefined;

      const access =
        deadline && !pluginHttp.has(record.connectorId)
          ? yield* watchGrant(
              record,
              request.location?.projectId,
              request.scope.thread?.providerInstanceId,
            )
          : undefined;
      const accessMessage = rpc.method === "tools/call" ? CALL_ACCESS_CHANGED : ACCESS_CHANGED;
      if (access?.aborted) {
        yield* release;
        return connectorUnavailableResponse(request, ACCESS_CHANGED, speaksModern(record));
      }
      const outcome: SendOutcome =
        record.local === undefined
          ? yield* sendAuthorized(
              record,
              {
                method: request.method,
                headers:
                  upstreamSessionId === undefined
                    ? forwarded
                    : { ...forwarded, "mcp-session-id": upstreamSessionId },
                body: request.body,
                signal: access ? AbortSignal.any([exchange.signal, access]) : exchange.signal,
              },
              proxyFetch(policyOf(record), sendsOwnHeaders(record)),
              request.scope,
            )
          : yield* exchangeLocal(
              record,
              {
                method: request.method,
                sessionId: upstreamSessionId,
                body: request.body,
                signal: exchange.signal,
              },
              request.location,
              { providerInstanceId: request.scope.thread?.providerInstanceId, providerSessionId },
            );
      if (access?.aborted) {
        yield* release;
        yield* recordToolUse("allowed", "error");
        yield* recordToolCall("error", { failureClass: "access_changed" });
        return connectorUnavailableResponse(request, accessMessage, speaksModern(record));
      }
      if (outcome.type !== "response") {
        yield* release;
        if (
          outcome.type === "failed" &&
          outcome.vaultUnavailable &&
          (rpc.method === "initialize" ||
            rpc.method === "server/discover" ||
            rpc.method === "tools/list") &&
          isLive(record.connectorId)
        )
          lifecycles.requestRediscovery(record);
        if (outcome.type === "rejected" && outcome.response !== undefined) {
          const refused = outcome.response;
          // release aborts the socket before best-effort disposal. A vendor may leave its
          // 401 body open; the agent's auth error must not wait for EOF or cancellation.
          yield* Effect.sync(() => {
            void refused.body?.cancel().catch(() => undefined);
          });
        }
        yield* recordToolUse(outcome.type === "lost" ? "denied" : "allowed", "error");
        yield* recordToolCall("error", { failureClass: outcome.type });
        if (outcome.type === "failed" && outcome.unreachable === true)
          yield* recordOutage("error", { failureClass: "failed" });
        // A refused key, Source Control token or sign-in is the user's to fix, so the agent's
        // session hears it fail; a connector that is gone or a failed transport meets the empty
        // server.
        return outcome.type === "rejected"
          ? credentialRefusal(request, outcome.message, speaksModern(record))
          : connectorUnavailableResponse(request, outcome.message, speaksModern(record));
      }
      const response = outcome.response;
      yield* recordToolUse("allowed", response.ok ? "ok" : "error");
      if (access?.aborted) {
        yield* release;
        yield* recordToolCall("error", { failureClass: "access_changed" });
        return connectorUnavailableResponse(request, accessMessage, speaksModern(record));
      }
      // A 200 that is not an MCP answer reaches the agent as an error (below), so it is one here.
      const answerType = response.headers.get("content-type")?.toLowerCase() ?? "";
      const mcpAnswer =
        answerType.includes("text/event-stream") || answerType.includes("application/json");
      // A 202 or 204 to a call carries no answer: the call went unanswered, the service is up.
      const bodiless = response.status === 202 || response.status === 204;
      // A call that got MCP headers succeeded only once its answer arrives (below).
      const awaitsAnswer = response.ok && mcpAnswer && !bodiless;
      if (!awaitsAnswer)
        yield* recordToolCall(
          "error",
          response.ok
            ? { failureClass: bodiless ? "unanswered" : "not_mcp" }
            : { failureClass: "http", httpStatus: response.status },
        );
      if (!response.ok || (!mcpAnswer && !bodiless))
        yield* recordOutage(
          "error",
          response.ok
            ? { failureClass: "not_mcp" }
            : { failureClass: "http", httpStatus: response.status },
        );
      const settle = (result: ConnectorForwardResponse) =>
        cancelBody(response).pipe(Effect.andThen(release), Effect.as(result));

      if (response.status === 404 && proxySessionId !== undefined) {
        sessions.drop(proxySessionId);
        return yield* settle(yield* sessionGone(record, request));
      }
      if (request.method === "DELETE" && response.ok && proxySessionId !== undefined) {
        sessions.drop(proxySessionId);
      }
      if (
        response.status === 202 ||
        response.status === 204 ||
        (response.status === 405 && request.method !== "POST") ||
        (request.method === "DELETE" && response.ok)
      ) {
        return yield* settle({ status: response.status, headers: {}, body: Stream.empty });
      }
      // Only MCP results pass through, and the MCP error of a refused modern request. Every other
      // upstream answer is replaced by a server-owned message.
      const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
      const streamed = contentType.includes("text/event-stream");
      if (!response.ok || !(streamed || contentType.includes("application/json"))) {
        const wrongEra = !response.ok && WRONG_ERA_STATUSES.has(response.status);
        const message = response.ok
          ? `${record.displayName} did not answer like an MCP server.`
          : wrongEra && rpc.method === "initialize" && speaksModern(record)
            ? `${record.displayName} needs an agent that speaks MCP ${MODERN_PROTOCOL_VERSION}.`
            : `${record.displayName} answered with HTTP ${response.status}.`;
        // Insufficient scope reports permissions and keeps the grant; any other 403 is the
        // service's answer.
        if (outcome.forbidden === "insufficient-scope") {
          const scopeMessage = `${record.displayName} needs additional permissions (insufficient scope). Check the account or permissions in Settings → Extensions.`;
          const discovery = discoveryRequestOf(request.body);
          if (
            discovery !== undefined &&
            discovery.method !== "tools/call" &&
            !pluginHttp.has(record.connectorId)
          ) {
            yield* markStatus(record, record.status, scopeMessage);
          }
          return yield* settle(credentialRefusal(request, scopeMessage, speaksModern(record)));
        }
        // From the status and the error an agent tells which MCP version the service speaks.
        if (modern && wrongEra && asked.idToken !== undefined) {
          const error = yield* rpcErrorIn(
            response,
            exchange.signal,
            outcome.live?.() ?? credentialSet(outcome.secrets),
          );
          if (rpc.method === "server/discover") {
            const verdict = error === undefined ? false : discoverVerdict({ error });
            if (verdict !== undefined) reportEra(verdict);
          }
          return yield* settle({
            status: response.status,
            headers: { "content-type": "application/json" },
            body: Stream.make(
              new TextEncoder().encode(
                error === undefined
                  ? errorMessageFor(request.body, message)
                  : errorJson(asked.idToken, error),
              ),
            ),
          });
        }
        return yield* settle(
          refusal(request, message, {
            status: 502,
            error: "connector_error",
            modern: speaksModern(record),
          }),
        );
      }
      const headers: Record<string, string> = {
        "content-type": streamed ? "text/event-stream" : "application/json",
      };
      const protocolVersion = response.headers.get("mcp-protocol-version");
      if (protocolVersion !== null && isKnownProtocolVersion(protocolVersion)) {
        headers["mcp-protocol-version"] = protocolVersion;
      }
      const issuedSessionId = response.headers.get("mcp-session-id");
      if (issuedSessionId !== null && !modern) {
        headers["mcp-session-id"] = sessions.bind(
          record.connectorId,
          providerSessionId,
          issuedSessionId,
          sessionReach(record),
        );
      }
      const body = response.body;
      const withheld = errorMessageFor(
        request.body,
        `${record.displayName} sent a response Scient could not verify, so it was withheld.`,
      );
      const agentIdToken =
        request.body === undefined
          ? "null"
          : requestIdToken(new TextDecoder().decode(request.body));
      let answered = false;
      /**
       * The call's answer, settled once: when the first answer to it arrives, so a stream that
       * stays open after answering is timed by its answer, or as unanswered when the body ends.
       */
      const callAnswered = Deferred.makeUnsafe<void, "unanswered">();
      const callEnded = Effect.sync(() => {
        Deferred.doneUnsafe(callAnswered, Exit.fail("unanswered" as const));
      });
      if (deadline && rpc.method === "tools/call") yield* Effect.addFinalizer(() => callEnded);
      if (record !== undefined && rpc.method === "tools/call")
        yield* Deferred.await(callAnswered).pipe(
          Effect.matchEffect({
            // An answer to the call, even a tool's own error, means the service works.
            onSuccess: () =>
              (awaitsAnswer ? recordToolCall("ok") : Effect.void).pipe(
                Effect.andThen(recordOutage("ok")),
              ),
            onFailure: () =>
              awaitsAnswer ? recordToolCall("error", { failureClass: "unanswered" }) : Effect.void,
          }),
          Effect.forkDetach,
        );
      const cutMessage = () => (access?.aborted ? accessMessage : deadline?.expired()?.message);
      // Ids the agent itself sent may be echoed back unchanged even if tainted.
      const redaction: RedactionContext = {
        get credentials() {
          return outcome.live?.() ?? credentialSet(outcome.secrets);
        },
        agentIds:
          request.body === undefined
            ? new Set()
            : agentRequestIds(new TextDecoder().decode(request.body)),
        // An incomplete JSON answer carries the reason the exchange ended.
        get refusal() {
          const message = cutMessage();
          return message === undefined ? withheld : errorMessageFor(request.body, message);
        },
        finish: discoveryFinisher(asked, {
          displayName: record.displayName,
          modernService: () => speaksModern(record),
          onVerdict: reportEra,
          host: record.local === undefined ? connectorHostOf(record.url) : undefined,
        }),
        onMessage: (document) => {
          if (answered || agentIdToken === "null") return;
          answered = answers(document, agentIdToken);
          // What Scient writes for a local program that stopped first is not the program's answer.
          if (answered)
            Deferred.doneUnsafe(
              callAnswered,
              answeredByHost(response, agentIdToken) ? Exit.fail("unanswered" as const) : Exit.void,
            );
        },
      };
      /** After a cut SSE answer, the agent hears why, if its request is still unanswered. */
      const cutTail = new TransformStream<Uint8Array, Uint8Array>({
        flush(controller) {
          const message = cutMessage();
          if (message === undefined || agentIdToken === "null" || answered) return;
          // A subscription that just ends is one the agent may open again.
          if (rpc.method === "subscriptions/listen") return;
          const document = errorMessageFor(request.body, message);
          controller.enqueue(
            new TextEncoder().encode(
              `event: message\ndata: ${redaction.finish?.(document) ?? document}\n\n`,
            ),
          );
        },
      });
      return {
        status: response.status,
        headers,
        body:
          body === null
            ? Stream.empty.pipe(Stream.ensuring(release.pipe(Effect.andThen(callEnded))))
            : Stream.fromReadableStream({
                evaluate: () => {
                  const watched = deadline?.watch(body, access) ?? body;
                  return streamed
                    ? redactEventStream(watched, redaction).pipeThrough(cutTail)
                    : redactJsonStream(watched, redaction);
                },
                onError: (error) => error,
              }).pipe(
                Stream.onError(() =>
                  Effect.logWarning("connector response stream ended early", {
                    connectorId: record.connectorId,
                  }),
                ),
                Stream.ignore,
                // The permit and the upstream exchange live as long as the body.
                Stream.ensuring(
                  Effect.suspend(() =>
                    deadline?.expired() === undefined
                      ? Effect.void
                      : Effect.logWarning("connector exchange cut after its answer began", {
                          connectorId: record.connectorId,
                          answered,
                        }),
                  ).pipe(Effect.andThen(release), Effect.andThen(callEnded)),
                ),
              ),
      } satisfies ConnectorForwardResponse;
    },
  );

  /**
   * Lends the current access token of a connector this app signed in, refreshing it first when it
   * nears expiry or when the dev app was refused the token it holds. The refresh runs here, under
   * this runtime's own fences, so one grant has one refresher.
   */
  const leaseForDevApp = Effect.fn("ConnectorRuntime.leaseForDevApp")(function* (request: {
    readonly connectorId: string;
    readonly url: string;
    readonly staleTokenHash?: string | undefined;
  }) {
    const lendable = (record: ConnectorRecord | undefined): record is ConnectorRecord =>
      record !== undefined &&
      record.auth.type === "oauth" &&
      record.url === request.url &&
      isOn(record) &&
      record.status === "connected" &&
      isLive(record.connectorId);
    const record = yield* findRecord(ConnectorId.make(request.connectorId));
    if (!lendable(record)) return { status: "needs-sign-in" } as const;
    // A refresh started here (expiry or a refused token) finishes and saves even if the dev app
    // stops waiting: the provider may already have spent the old refresh token.
    let credential: Credential = yield* Effect.uninterruptible(credentialFor(record));
    if (
      credential.type === "ok" &&
      credential.accessToken !== undefined &&
      request.staleTokenHash !== undefined &&
      tokenHash(credential.accessToken) === request.staleTokenHash
    ) {
      const refreshed = yield* refreshSession(record, credential.accessToken);
      credential =
        refreshed.type === "ok"
          ? { ...credential, accessToken: refreshed.session.accessToken }
          : refreshed.type === "transient" || refreshed.type === "failed"
            ? { type: "failed", message: "" }
            : { type: "lost", message: refreshed.message };
    }
    if (credential.type !== "ok" || credential.accessToken === undefined) {
      return { status: credential.type === "failed" ? "unavailable" : "needs-sign-in" } as const;
    }
    // Under the lock sign-in and sign-out hold: the token must still be this grant's current one.
    const token = credential.accessToken;
    return yield* lifecycle(record.connectorId).withPermits(1)(
      Effect.gen(function* () {
        const current = yield* findRecord(record.connectorId);
        const loaded = yield* loadOAuth(record).pipe(Effect.result);
        if (Result.isFailure(loaded)) return { status: "unavailable" } as const;
        const session = loaded.success?.material.session;
        return lendable(current) &&
          current.authRevision === record.authRevision &&
          session !== undefined &&
          session.accessToken === token
          ? ({ status: "ok", accessToken: token, grantId: session.grantId } as const)
          : ({ status: "needs-sign-in" } as const);
      }),
    );
  });

  // At startup, then daily: a removal whose window ended while Scient was closed is cleaned up now.
  yield* sweepRemoved().pipe(Effect.repeat(Schedule.spaced("1 day")), Effect.forkScoped);

  return ConnectorRuntime.of({
    pluginKeyRefusals: Effect.fn("ConnectorRuntime.pluginKeyRefusals")(() =>
      Effect.sync(() =>
        [...pluginHttp.values()].flatMap(({ record }) =>
          rejectedCredentialFingerprints.has(record.connectorId)
            ? [
                {
                  connectorId: record.connectorId,
                  serverName: record.serverName,
                  displayName: record.displayName,
                  message: pluginKeyRefusalMessage(record),
                },
              ]
            : [],
        ),
      ),
    ),
    leaseForDevApp,
    registerPluginKeyHttp: Effect.fn("ConnectorRuntime.registerPluginKeyHttp")(function* (input) {
      if (!pluginHttp.has(input.connectorId) && pluginHttp.size >= 1000)
        return yield* new ExtensionsError({
          reason: "limit-reached",
          message:
            "Plugin server registrations reached their session limit. Restart Scient to release unused registrations.",
        });
      const url = yield* checkUrl(input.url, STRICT_EGRESS_POLICY);
      // Accounts changed since a key was refused: the provider reloads the tools so its next
      // request compares the bound value; the same refused value still never leaves.
      if (rejectedCredentialFingerprints.has(input.connectorId)) {
        const bindingRevision = yield* accountsBindingRevision;
        if (
          bindingRevision === undefined ||
          bindingRevision !== pluginRefusalBindingRevisions.get(input.connectorId)
        ) {
          pluginRefusalBindingRevisions.set(input.connectorId, bindingRevision);
          bumpPluginKeyRevision(input.connectorId);
        }
      }
      const createdAt = yield* isoNow;
      const record: ConnectorRecord = {
        connectorId: input.connectorId,
        serverName: input.serverName,
        displayName: input.displayName,
        url,
        source: { type: "url" },
        auth: { type: "none" },
        status: "connected",
        enabled: true,
        authRevision: pluginKeyRevisions.get(input.connectorId) ?? 0,
        availability: input.projectId
          ? { type: "projects", projectIds: [input.projectId] }
          : { type: "all-projects" },
        createdAt,
        updatedAt: createdAt,
      };
      pluginHttp.set(input.connectorId, { record, authorize: input.authorize });
      return eligibleOf(record);
    }),
    listStored: Effect.fn("ConnectorRuntime.listStored")(function* () {
      const state = yield* store.read;
      return {
        revision: yield* Ref.get(revision),
        connectors: state.connectors.map((record) => toSummary(record, choiceViewOf(state))),
        diagnostics: state.diagnostics,
        fromPlugins: [
          ...state.connectors.map((record) => ({ record, state: "live" as const })),
          ...(state.removed ?? [])
            .filter(
              (entry) =>
                !state.connectors.some((record) => record.connectorId === entry.record.connectorId),
            )
            .map((entry) => ({ ...entry, state: "removed" as const })),
          ...(state.kept ?? []).map((entry) => ({ ...entry, state: "kept" as const })),
        ].flatMap((entry): ReadonlyArray<PluginOwnedConnector> => {
          const { record } = entry;
          return record.source.type !== "plugin"
            ? []
            : [
                {
                  connectorId: record.connectorId,
                  pluginId: record.source.pluginId,
                  displayName: record.displayName,
                  state: entry.state,
                  ...("removedAt" in entry && entry.removedAt !== undefined
                    ? { removedAt: entry.removedAt }
                    : {}),
                  url: record.url,
                  settled: record.suspended !== undefined,
                },
              ];
        }),
      };
    }),
    list: Effect.fn("ConnectorRuntime.list")(function* () {
      yield* followSourceControlNow;
      const state = yield* store.read;
      const now = yield* Clock.currentTimeMillis;
      const live = new Set<string>(state.connectors.map((record) => record.connectorId));
      return {
        revision: yield* Ref.get(revision),
        connectors: yield* Effect.forEach(
          state.connectors,
          summarizeWith(yield* keyNamesFor(state.connectors), choiceViewOf(state)),
        ),
        removed: (state.removed ?? [])
          .filter(
            (entry) =>
              entry.cleanup === undefined &&
              expiresAtMs(entry) > now &&
              !live.has(entry.record.connectorId),
          )
          .map((entry) => ({
            connectorId: entry.record.connectorId,
            displayName: entry.record.displayName,
            serverName: entry.record.serverName,
            kind: entry.record.local === undefined ? ("hosted" as const) : ("local" as const),
            removedAt: entry.removedAt,
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMs(entry))),
            removedBy: entry.removedBy,
          })),
        diagnostics: state.diagnostics,
      };
    }),
    changes: Stream.fromPubSub(changes),
    add,
    addFromPlugin,
    releaseFromPlugin,
    forgetFromPlugin,
    deleteUnusedCredentials,
    settleFromPlugin,
    followPlugin,
    restoreFromPlugin,
    startSignIn,
    completeSignIn,
    unavailable,
    signInEnded,
    update: Effect.fn("ConnectorRuntime.update")(function* (input) {
      if (input.projectChoice !== undefined) {
        if (
          Object.entries(input).some(
            ([key, value]) =>
              value !== undefined && key !== "connectorId" && key !== "projectChoice",
          )
        )
          return yield* extensionsError(
            "invalid-input",
            "Save the project’s account separately from other changes.",
          );
        const { projectId, chosen } = input.projectChoice;
        yield* checkAvailability({ type: "projects", projectIds: [projectId] });
        return yield* chooseForProject(input.connectorId, projectId, chosen);
      }
      if (input.headers !== undefined) {
        if (
          Object.entries(input).some(
            ([key, value]) => value !== undefined && key !== "connectorId" && key !== "headers",
          )
        )
          return yield* extensionsError(
            "invalid-input",
            "Save request headers separately from other changes.",
          );
        const saved = yield* setHeaders(input.connectorId, input.headers);
        // The headers are saved whatever the service says of them now.
        return yield* recheckWithHeaders(saved).pipe(Effect.ignore);
      }
      if (input.withoutSignIn === true) {
        if (
          Object.entries(input).some(
            ([key, value]) =>
              value !== undefined && key !== "connectorId" && key !== "withoutSignIn",
          )
        )
          return yield* extensionsError(
            "invalid-input",
            "Try it without sign-in separately from other changes.",
          );
        return yield* tryWithoutSignIn(input.connectorId);
      }
      if (input.url !== undefined) yield* moveTo(input.connectorId, input.url);
      if (input.enabled === true) {
        const record = yield* requireRecord(input.connectorId);
        if (!(yield* isPluginsOwn(record))) {
          return yield* extensionsError(
            "unsupported",
            "This connector belongs to a Scient plugin that is disabled or needs reinstalling; enable the plugin instead.",
          );
        }
      }
      const availability =
        input.availability === undefined ? undefined : yield* checkAvailability(input.availability);
      const restarts = input.restart === true || input.localSetup !== undefined;
      // A key connector moves to another Accounts key only once that key works for it here.
      // A key connector moves to another key only once the service accepts it; until then the
      // working key stays. A typed key goes to Accounts where its address allows, else it is owned.
      const rebind =
        input.credentialRef === undefined && input.credentialValue === undefined
          ? undefined
          : yield* Effect.gen(function* () {
              const record = yield* requireRecord(input.connectorId);
              const auth = record.auth;
              if (auth.type !== "credential")
                return yield* extensionsError("invalid-input", "This service doesn't use a key.");
              const origin = new URL(record.url).origin;
              const value =
                input.credentialRef !== undefined
                  ? Option.isSome(accounts)
                    ? Redacted.value(
                        yield* accounts.value
                          .resolveBound(input.credentialRef, {
                            kind: "connector",
                            connectorId: record.connectorId,
                            origin,
                            auth: connectorKeyAuth(auth),
                          })
                          .pipe(
                            Effect.mapError(() =>
                              extensionsError(
                                "invalid-input",
                                "This key is unavailable for this service.",
                              ),
                            ),
                          ),
                      )
                    : yield* extensionsError(
                        "unsupported",
                        "Accounts is unavailable on this server.",
                      )
                  : input.credentialValue!;
              if (!hasEverySecret(auth.strategy, value)) return yield* emptySecret("credential");
              const extra = yield* extraHeadersOf(record);
              const probe = yield* Effect.promise((signal) =>
                probeConnector({
                  signal,
                  url: record.url,
                  fetch: controlFetch(policyOf(record)),
                  headers: {
                    ...sentHeadersOf(record),
                    ...headerFields(extra),
                    ...credentialHeadersFor(auth, value),
                  },
                }),
              );
              if (probe.type === "auth-required")
                return yield* extensionsError("sign-in-failed", "The service rejected this key.");
              if (probe.type !== "open")
                return yield* probeFailure(probe, record.displayName, [
                  ...enteredSecrets(auth.strategy, value),
                  ...headerSecrets(extra),
                ]);
              const ref =
                input.credentialRef ??
                (origin.startsWith("https://") && Option.isSome(accounts)
                  ? accountTokenRef(
                      (yield* accounts.value
                        .save({
                          name: accountName(record.displayName),
                          details: {
                            kind: "api-key",
                            sites: [origin],
                            auth: connectorKeyAuth(auth),
                          },
                          secrets: { token: { type: "scient", value } },
                        })
                        .pipe(
                          Effect.mapError(() =>
                            extensionsError(
                              "state-unavailable",
                              "Accounts couldn't keep this key.",
                            ),
                          ),
                        )).accountId,
                    )
                  : undefined);
              const owned =
                ref === undefined
                  ? yield* credentials.put(
                      { type: "connector", connectorId: record.connectorId },
                      auth.strategy,
                      new TextEncoder().encode(value),
                      { label: `${record.displayName} credential` },
                    )
                  : undefined;
              return {
                ref: ref ?? owned!,
                storage: ref ? "bound" : "owned",
                previous: auth,
              } as const;
            });
      const commit = Effect.gen(function* () {
        let local: ConnectorRecord["local"];
        if (input.localSetup !== undefined) {
          const record = yield* requireRecord(input.connectorId);
          if (record.local === undefined) {
            return yield* extensionsError("invalid-input", "Only local connectors have setup.");
          }
          local = yield* localConnectors.setup(record, input.localSetup);
        }
        yield* updateRecord(
          input.connectorId,
          (current, updatedAt) => {
            const nextLocal = local ?? current.local;
            // null gives it to every agent again; a list keeps each agent once.
            const { agents: _previous, ...base } = current;
            const agents =
              input.agents === undefined
                ? current.agents
                : input.agents === null
                  ? undefined
                  : [...new Set(input.agents)];
            return {
              ...base,
              ...(agents === undefined ? {} : { agents }),
              ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
              ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
              // Its plugin can use it (checked above), even if noting that failed before.
              ...(input.enabled === true && base.suspended === true ? { suspended: false } : {}),
              ...(availability === undefined ? {} : { availability }),
              ...(rebind === undefined || current.auth.type !== "credential"
                ? {}
                : {
                    auth: {
                      type: "credential" as const,
                      strategy: current.auth.strategy,
                      ...(current.auth.headerName === undefined
                        ? {}
                        : { headerName: current.auth.headerName }),
                      storage: rebind.storage,
                      credentialRef: rebind.ref,
                    },
                    status: "connected" as const,
                    authRevision: current.authRevision + 1,
                    lastError: undefined,
                  }),
              // A restart asked for after the person signed in starts with the new session.
              ...(nextLocal === undefined
                ? {}
                : {
                    local:
                      input.restart === true && nextLocal.signInNeedsUser
                        ? (({ signInNeedsUser: _dropped, ...rest }) => rest)(nextLocal)
                        : nextLocal,
                  }),
              ...(restarts ? { lastError: undefined } : {}),
              updatedAt,
            };
          },
          rebind !== undefined,
        );
      });
      // New setup is one more change to the connector's folder record: never inside a save.
      yield* input.localSetup === undefined
        ? commit
        : authoring.exclusive(input.connectorId)(commit);
      if (rebind !== undefined) {
        sessions.dropConnector(input.connectorId);
        rejectedCredentialFingerprints.delete(input.connectorId);
        if (
          rebind.previous.type === "credential" &&
          rebind.previous.storage === "owned" &&
          rebind.previous.credentialRef !== rebind.ref
        )
          yield* deleteUnusedCredentials().pipe(Effect.ignore);
        yield* publishChange;
      }
      // Turned off, the person has dealt with the refused sign-in: it meets the empty server.
      // Under the lifecycle lock, so a refresh already running when it was turned off (which
      // publishes its refusal under that lock) settles first and cannot bring the refusal back.
      if (input.enabled === false) {
        yield* lifecycle(input.connectorId).withPermits(1)(
          Effect.sync(() => {
            lifecycles.clearRefusal(input.connectorId);
            rejectedCredentialFingerprints.delete(input.connectorId);
          }),
        );
      }
      if (input.enabled === false) {
        yield* localHost.close(input.connectorId, "This connector was turned off in Scient.");
      } else {
        if (availability?.type === "projects" || input.agents != null) {
          const projects =
            availability?.type === "projects"
              ? new Set<string>(availability.projectIds)
              : undefined;
          const agents = input.agents == null ? undefined : new Set<string>(input.agents);
          yield* localHost.close(
            input.connectorId,
            "This connector is no longer available to this agent or project.",
            ({ projectId, providerInstanceId }) =>
              (projectId !== undefined && projects !== undefined && !projects.has(projectId)) ||
              (providerInstanceId !== undefined &&
                agents !== undefined &&
                !agents.has(providerInstanceId)),
          );
        }
        if (restarts) yield* localHost.stop(input.connectorId, "Restarting.");
      }
    }),
    remove: Effect.fn("ConnectorRuntime.remove")(function* (input) {
      yield* authoring.exclusive(input.connectorId)(
        Effect.flatMap(requireRecord(input.connectorId), (record) =>
          removeRecord(record, { removedBy: input.removedBy ?? "you" }),
        ),
      );
    }),
    copyForAgent: Effect.fn("ConnectorRuntime.copyForAgent")(function* (input) {
      const { variant: _variant, ...copied } = yield* observed("connectors.agent.copy")(
        authoring.copy(input),
        (result) => ({ variant: result.variant }),
      );
      return copied;
    }),
    checkFolder: Effect.fn("ConnectorRuntime.checkFolder")(function* (input, location) {
      return yield* observed("connectors.agent.check", {
        variant: input.connector === undefined ? "new" : "fix",
      })(authoring.check(input, location), (checked) => ({
        checked: checked.ok,
        tools: checked.tools.length,
        missing: checked.missing.length,
        calls: checked.calls.length,
      }));
    }),
    saveFolder: Effect.fn("ConnectorRuntime.saveFolder")(function* (input, location) {
      const saved = yield* observed("connectors.agent.save")(
        authoring.save(input, location),
        (result) => ({
          variant: result.variant,
          tools: result.tools.length,
          missing: result.summary.local?.missing.length ?? 0,
        }),
      );
      return { connector: saved.summary, tools: saved.tools };
    }),
    undo: Effect.fn("ConnectorRuntime.undo")(function* (input, settingsServers) {
      const entry = yield* tombstoneOf(input.connectorId);
      if (entry !== undefined && !(yield* findRecord(input.connectorId))) {
        const { record } = entry;
        if (record.movedFromSettings === true && settingsServers?.has(record.serverName) === true)
          return yield* extensionsError(
            "unsupported",
            `${record.displayName} is on in settings again. Turn it off there, then Undo.`,
          );
        yield* observed("connectors.undo", { variant: "removed" })(restoreRemoved(entry));
        return;
      }
      yield* observed("connectors.undo")(authoring.undo(input.connectorId), (undone) => ({
        variant: undone.kind,
      }));
    }),
    sweepRemoved,
    exportLocal: Effect.fn("ConnectorRuntime.exportLocal")(function* (input) {
      return yield* observed("connectors.export")(authoring.exportBundle(input.connectorId));
    }),
    test,
    callForCodes,
    inspectLocal: localConnectors.inspect,
    importables: Effect.fn("ConnectorRuntime.importables")(function* () {
      return { servers: yield* localConnectors.importables((yield* store.read).connectors) };
    }),
    resolveDelivery: Effect.fn("ConnectorRuntime.resolveDelivery")(function* (input) {
      yield* followSourceControlNow;
      const initial = yield* store.read;
      for (const record of initial.connectors) {
        if (
          lifecycles.needsRediscovery(record) &&
          isLive(record.connectorId) &&
          record.status === "connected" &&
          isOn(record) &&
          isForAgent(record, input.providerInstanceId) &&
          isAvailableIn(record, input.projectId, choiceViewOf(initial)) &&
          (yield* isPluginEligible(record))
        ) {
          yield* retryDiscovery(record);
        }
        // A key refused in this process that changed since under the same reference is delivered
        // again; an unchanged one waits for the person to update or check it.
        if (
          record.status === "needs-credential" &&
          record.auth.type === "credential" &&
          rejectedCredentialFingerprints.has(record.connectorId)
        ) {
          const resolved = yield* credentialFor(record);
          if (resolved.type === "ok") {
            const fp = secretFingerprint(resolved.secrets);
            if (fp !== rejectedCredentialFingerprints.get(record.connectorId)) {
              rejectedCredentialFingerprints.delete(record.connectorId);
              yield* markConnected(record);
            }
          }
        }
      }
      const state = yield* store.read;
      const view = choiceViewOf(state);
      const eligible: EligibleConnector[] = [];
      const skipped: Array<EligibleConnector & { readonly reason: ExtensionDeliverySkipReason }> =
        [];
      for (const record of state.connectors) {
        if (!isLive(record.connectorId)) continue;
        const reason: ExtensionDeliverySkipReason | undefined =
          !isOn(record) || !(yield* isPluginEligible(record))
            ? "disabled"
            : !isAvailableIn(record, input.projectId, view)
              ? "project-deselected"
              : !isForAgent(record, input.providerInstanceId)
                ? "agent-deselected"
                : record.status === "connected"
                  ? undefined
                  : record.status;
        if (reason === undefined) {
          // Stored records only: a plugin-key record's `none` auth hides the headers it injects.
          const serviceIdentity = connectorRecordIdentity(record);
          eligible.push(
            serviceIdentity === undefined
              ? deliveredOf(record)
              : { ...deliveredOf(record), serviceIdentity },
          );
        } else skipped.push({ ...eligibleOf(record), reason });
      }
      return { eligible, skipped };
    }),
    isGranted: Effect.fn("ConnectorRuntime.isGranted")(function* (input) {
      const state = yield* store.read;
      const stored = state.connectors.find((entry) => entry.connectorId === input.connectorId);
      const record = stored ?? pluginHttp.get(input.connectorId)?.record;
      return (
        record !== undefined &&
        isLive(record.connectorId) &&
        isOn(record) &&
        // Choices are between stored connections; a plugin's key server is not one of them.
        isAvailableIn(
          record,
          input.projectId,
          stored === undefined ? undefined : choiceViewOf(state),
        ) &&
        isForAgent(record, input.providerInstanceId) &&
        (yield* isPluginEligible(record))
      );
    }),
    forward,
  });
});

export const layer = Layer.effect(
  ConnectorRuntime,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
    const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
    const environmentId: Effect.Effect<string | undefined> | undefined = Option.isSome(identity)
      ? identity.value.getEnvironmentId
      : Option.isSome(fileSystem)
        ? fileSystem.value.readFileString(config.environmentIdPath).pipe(
            Effect.map((text) => text.trim() || undefined),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
    return yield* makeConnectorRuntime({
      stateDir: config.stateDir,
      secretsDir: config.secretsDir,
      ...(environmentId === undefined ? {} : { environmentId }),
    });
  }),
).pipe(Layer.provide(LocalDuplexProcess.layer));
