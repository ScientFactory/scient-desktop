/**
 * What an agent learns when it asks a connector what it offers. A connector that stopped working
 * answers discovery as a server with no tools that says why (some agents end the whole turn when
 * one server fails to initialize); a hosted connector's tools name their host.
 */
import {
  discoverVerdict,
  isModernParams,
  MODERN_ERROR_CODES,
  MODERN_PROTOCOL_VERSION,
  SERVER_INFO_META,
} from "./ConnectorModern.ts";
import { requestIdToken } from "./ConnectorRedaction.ts";

/** Versions a session can start with. */
export const HANDSHAKE_VERSIONS: Readonly<Record<string, true>> = {
  "2024-11-05": true,
  "2025-03-26": true,
  "2025-06-18": true,
  "2025-11-25": true,
};
const LATEST_PROTOCOL_VERSION = "2025-11-25";

/** The only protocol versions passed back to the agent; anything else is dropped. */
export const isKnownProtocolVersion = (version: string) =>
  version === MODERN_PROTOCOL_VERSION || HANDSHAKE_VERSIONS[version] === true;

/** Who runs a hosted connector, and so sees what passes through it. */
export const connectorHostOf = (url: string): string | undefined =>
  URL.canParse(url) ? new URL(url).host : undefined;

/** The one JSON-RPC message an agent sent: its method, raw id text, and requested version. */
export interface DiscoveryRequest {
  readonly method: string;
  /** The id exactly as the agent wrote it; undefined for a notification. */
  readonly idToken: string | undefined;
  readonly protocolVersion?: string;
  /** Speaks MCP 2026-07-28 (`ConnectorModern.ts`). */
  readonly modern: boolean;
}

/** The single request or notification in a POST body; undefined for batches and non-JSON. */
export const discoveryRequestOf = (body: Uint8Array | undefined): DiscoveryRequest | undefined => {
  if (body === undefined) return undefined;
  const text = new TextDecoder().decode(body);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  if (!("method" in parsed) || typeof parsed.method !== "string") return undefined;
  const params = "params" in parsed ? parsed.params : undefined;
  const protocolVersion =
    typeof params === "object" &&
    params !== null &&
    "protocolVersion" in params &&
    typeof params.protocolVersion === "string"
      ? params.protocolVersion
      : undefined;
  return {
    method: parsed.method,
    idToken: "id" in parsed ? requestIdToken(text) : undefined,
    modern: isModernParams(params),
    ...(protocolVersion === undefined ? {} : { protocolVersion }),
  };
};

const EMPTY_LISTS: Readonly<Record<string, string>> = {
  "tools/list": `{"tools":[]}`,
  "resources/list": `{"resources":[]}`,
  "resources/templates/list": `{"resourceTemplates":[]}`,
  "prompts/list": `{"prompts":[]}`,
  ping: `{}`,
};

const SERVER_INFO = { name: "scient-connector-unavailable", version: "1" };
const NO_TOOLS = "It offers no tools in this chat.";
const MODERN_UNCACHED = `"resultType":"complete","ttlMs":0,"cacheScope":"private"`;

const discoverResult = (reason: string) =>
  JSON.stringify({
    resultType: "complete",
    ttlMs: 0,
    cacheScope: "private",
    supportedVersions: [MODERN_PROTOCOL_VERSION],
    capabilities: { tools: {} },
    instructions: `${reason} ${NO_TOOLS}`,
    _meta: { [SERVER_INFO_META]: SERVER_INFO },
  });

const initializeResult = (request: DiscoveryRequest, reason: string) =>
  JSON.stringify({
    protocolVersion:
      request.protocolVersion !== undefined && HANDSHAKE_VERSIONS[request.protocolVersion]
        ? request.protocolVersion
        : LATEST_PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: false } },
    serverInfo: SERVER_INFO,
    instructions: `${reason} ${NO_TOOLS}`,
  });

/** The empty server's answer to a discovery or list request; undefined for other methods. */
const emptyServerJson = (
  request: DiscoveryRequest & { readonly idToken: string },
  reason: string,
) => {
  const list = EMPTY_LISTS[request.method];
  const result = request.modern
    ? request.method === "server/discover"
      ? discoverResult(reason)
      : request.method === "ping"
        ? undefined // Modern MCP has none.
        : list?.replace("{", `{${MODERN_UNCACHED},`)
    : request.method === "initialize"
      ? initializeResult(request, reason)
      : list;
  return result === undefined
    ? undefined
    : `{"jsonrpc":"2.0","id":${request.idToken},"result":${result}}`;
};

const METHOD_NOT_FOUND = -32601;
/** JSON-RPC server-error code for a connector the agent can no longer use. */
const LEGACY_UNAVAILABLE = -32001;
/** The same for a modern request, where MCP reserves -32000 to -32099 for its own meanings. */
const MODERN_UNAVAILABLE = -31001;

export const errorJson = (
  idToken: string,
  error: { readonly code: number; readonly message: string; readonly data?: unknown },
) => `{"jsonrpc":"2.0","id":${idToken},"error":${JSON.stringify(error)}}`;

/** A Scient JSON-RPC error. `idToken` is the agent's own id text, never a re-serialized number. */
export const agentErrorJson = (
  request: { readonly idToken: string; readonly modern: boolean },
  message: string,
  code = request.modern ? MODERN_UNAVAILABLE : LEGACY_UNAVAILABLE,
) => errorJson(request.idToken, { code, message });

/**
 * How an unavailable connector answers a discovery message: 202 for a notification, an empty
 * server for initialize, discover and list calls; undefined for anything else (a tool call stays
 * refused). Agents remember what a server speaks from `server/discover`, so only a service known
 * to be modern claims it: any other says the method is missing, and the agent then initializes.
 */
export const unavailableDiscoveryAnswer = (
  request: DiscoveryRequest | undefined,
  reason: string,
  modernService: boolean,
): { readonly status: 202 } | { readonly status: 200 | 404; readonly json: string } | undefined => {
  if (request === undefined) return undefined;
  const { idToken } = request;
  if (idToken === undefined) return { status: 202 };
  if (request.modern && request.method === "server/discover" && !modernService)
    return {
      status: 404,
      json: agentErrorJson({ idToken, modern: true }, reason, METHOD_NOT_FOUND),
    };
  const json = emptyServerJson({ ...request, idToken }, reason);
  return json === undefined ? undefined : { status: 200, json };
};

const hostNote = (host: string) => `Hosted by ${host}.`;

const withHost = (tools: unknown, host: string): unknown =>
  Array.isArray(tools)
    ? tools.map((tool) => {
        if (typeof tool !== "object" || tool === null) return tool;
        const description =
          "description" in tool && typeof tool.description === "string" ? tool.description : "";
        if (description.includes(hostNote(host))) return tool;
        return {
          ...tool,
          description: description === "" ? hostNote(host) : `${description} (${hostNote(host)})`,
        };
      })
    : tools;

/**
 * Finishes each redacted answer to a discovery request: an error becomes the empty server, and a
 * hosted connector's tools name their host. An error that tells an agent which version the service
 * speaks passes unchanged.
 */
export const discoveryFinisher = (
  request: DiscoveryRequest | undefined,
  options: {
    readonly displayName: string;
    readonly host?: string | undefined;
    /** Whether the service is known to speak MCP 2026-07-28. */
    readonly modernService: () => boolean;
    /** The service's own answer to `server/discover` said whether it does. */
    readonly onVerdict: (modern: boolean) => void;
  },
): ((document: string) => string) | undefined => {
  if (request?.idToken === undefined) return undefined;
  const discover = request.modern && request.method === "server/discover";
  if (!discover && request.method !== "initialize" && !(request.method in EMPTY_LISTS))
    return undefined;
  const { idToken } = request;
  return (document) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(document);
    } catch {
      return document;
    }
    if (typeof parsed !== "object" || parsed === null || !("id" in parsed)) return document;
    if (discover) {
      const verdict = discoverVerdict(parsed);
      if (verdict !== undefined) options.onVerdict(verdict);
      return document;
    }
    if ("error" in parsed && !("result" in parsed)) {
      const error = parsed.error;
      if (
        request.modern &&
        (!options.modernService() ||
          (typeof error === "object" &&
            error !== null &&
            "code" in error &&
            MODERN_ERROR_CODES.has(error.code)))
      )
        return document;
      const reason =
        typeof error === "object" && error !== null && "message" in error
          ? String(error.message)
          : `${options.displayName} did not answer.`;
      return emptyServerJson({ ...request, idToken }, reason) ?? document;
    }
    if (
      request.method !== "tools/list" ||
      options.host === undefined ||
      !("result" in parsed) ||
      typeof parsed.result !== "object" ||
      parsed.result === null ||
      !("tools" in parsed.result)
    )
      return document;
    const result = { ...parsed.result, tools: withHost(parsed.result.tools, options.host) };
    return `{"jsonrpc":"2.0","id":${idToken},"result":${JSON.stringify(result)}}`;
  };
};
