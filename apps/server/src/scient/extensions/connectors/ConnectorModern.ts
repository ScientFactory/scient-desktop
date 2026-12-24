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

/**
 * What a `server/discover` answer says about the service: whether it speaks the modern version, or
 * undefined when it does not say (a passing failure, or a request to correct).
 */
export const discoverVerdict = (answer: unknown): boolean | undefined => {
  if (!isObject(answer)) return undefined;
  if ("result" in answer) return offersModern(answer.result);
  const error = isObject(answer.error) ? answer.error : {};
  if (error.code === -32022) {
    const supported = isObject(error.data) ? error.data.supported : undefined;
    return Array.isArray(supported) && supported.length > 0
      ? supported.includes(MODERN_PROTOCOL_VERSION)
      : undefined;
  }
  // Not found, not a request, bad parameters, and what older servers use for "no session".
  return [-32601, -32600, -32602, -32000].includes(error.code as number) ? false : undefined;
};

const HEADER_TYPES: Readonly<Record<string, (value: unknown) => boolean>> = {
  string: (value) => typeof value === "string",
  boolean: (value) => typeof value === "boolean",
  integer: Number.isSafeInteger,
};

/**
 * Where a tool's schema asks for arguments as `mcp-param-*` headers (`x-mcp-header`), or undefined
 * when it does so in a way the specification calls invalid: such a tool is not offered.
 */
const headerParams = (schema: unknown) => {
  const found: Array<{ readonly path: ReadonlyArray<string>; readonly name: string }> = [];
  /** `path` is undefined below anything but plain `properties`, where no annotation may be. */
  const visit = (node: unknown, path: ReadonlyArray<string> | undefined): boolean => {
    if (Array.isArray(node)) return node.every((each) => visit(each, undefined));
    if (!isObject(node)) return true;
    const name = node["x-mcp-header"];
    if (name !== undefined) {
      if (
        path === undefined ||
        path.length === 0 ||
        typeof name !== "string" ||
        !/^[\w!#$%&'*+.^`|~-]+$/u.test(name) ||
        !Object.hasOwn(HEADER_TYPES, String(node.type)) ||
        found.some((other) => other.name === name.toLowerCase())
      )
        return false;
      found.push({ path, name: name.toLowerCase() });
    }
    return Object.entries(node).every(([key, value]) =>
      key === "properties" && isObject(value)
        ? Object.entries(value).every(([property, child]) =>
            visit(child, path === undefined ? undefined : [...path, property]),
          )
        : ["default", "const", "enum", "examples", "x-mcp-header"].includes(key) ||
          visit(value, undefined),
    );
  };
  return visit(schema, []) ? found : undefined;
};

export const hasValidHeaderParams = (tool: Pick<Tool, "inputSchema">) =>
  headerParams(tool.inputSchema) !== undefined;

/** A call's arguments as the headers its tool's schema asks for. */
export const modernParamHeaders = (
  tool: Pick<Tool, "inputSchema"> | undefined,
  args: unknown,
): Record<string, string> =>
  Object.fromEntries(
    (headerParams(tool?.inputSchema) ?? []).flatMap(({ path, name }) => {
      let value = args;
      for (const key of path)
        value = isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
      return Object.values(HEADER_TYPES).some((fits) => fits(value))
        ? [[`mcp-param-${name}`, headerValue(String(value))]]
        : [];
    }),
  );
