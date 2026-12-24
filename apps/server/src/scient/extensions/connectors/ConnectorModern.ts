/**
 * MCP 2026-07-28 ("modern"): no handshake and no session. Every request names its protocol version
 * in `_meta` and repeats its method and target in headers. Earlier versions start with `initialize`.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export const MODERN_PROTOCOL_VERSION = "2026-07-28";
const META = "io.modelcontextprotocol/";
export const SERVER_INFO_META = `${META}serverInfo`;

/** Errors only a modern server sends: header mismatch, missing client capability, version. */
export const MODERN_ERROR_CODES: ReadonlySet<unknown> = new Set([-32020, -32021, -32022]);

/** HTTP statuses a server uses for a request of an era it does not speak. */
export const WRONG_ERA_STATUSES: ReadonlySet<number> = new Set([400, 404, 405, 415, 422]);

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isModernParams = (params: unknown): boolean =>
  isObject(params) &&
  isObject(params._meta) &&
  typeof params._meta[`${META}protocolVersion`] === "string";

/** Whether a `server/discover` result offers the modern version. */
export const offersModern = (result: unknown): result is Readonly<Record<string, unknown>> =>
  isObject(result) &&
  Array.isArray(result.supportedVersions) &&
  result.supportedVersions.includes(MODERN_PROTOCOL_VERSION);

const headerValue = (value: string) =>
  /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/u.test(value) && !/^=\?base64\?.*\?=$/u.test(value)
    ? value
    : `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;

export interface ClientMessage {
  readonly id?: unknown;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

/** The headers and body of one modern request Scient sends itself. */
export const modernRequest = (
  message: ClientMessage,
  paramHeaders: Readonly<Record<string, string>> = {},
) => {
  const target = message.params?.name ?? message.params?.uri;
  return {
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
      "mcp-method": message.method,
      ...(typeof target === "string" ? { "mcp-name": headerValue(target) } : {}),
      ...paramHeaders,
    } as Record<string, string>,
    body: JSON.stringify({
      jsonrpc: "2.0",
      ...message,
      params: {
        ...message.params,
        _meta: {
          ...(isObject(message.params?._meta) ? message.params._meta : {}),
          [`${META}protocolVersion`]: MODERN_PROTOCOL_VERSION,
          [`${META}clientInfo`]: { name: "Scient", version: "1" },
          [`${META}clientCapabilities`]: {},
        },
      },
    }),
  };
};

/** The arguments a tool's schema asks for as `mcp-param-*` headers (`x-mcp-header`). */
export const modernParamHeaders = (
  tool: Pick<Tool, "inputSchema"> | undefined,
  args: unknown,
): Record<string, string> => {
  const headers: Record<string, string> = {};
  const visit = (schema: unknown, value: unknown) => {
    if (!isObject(schema) || value === undefined || value === null) return;
    const name = schema["x-mcp-header"];
    if (
      typeof name === "string" &&
      /^[\w!#$%&'*+.^`|~-]+$/u.test(name) &&
      ["string", "number", "boolean"].includes(typeof value)
    )
      headers[`mcp-param-${name.toLowerCase()}`] = headerValue(String(value));
    if (!isObject(schema.properties) || !isObject(value)) return;
    for (const [key, property] of Object.entries(schema.properties))
      if (Object.hasOwn(value, key)) visit(property, value[key]);
  };
  visit(tool?.inputSchema, args);
  return headers;
};
