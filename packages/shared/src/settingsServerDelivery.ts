import {
  mcpServerVariableRecord,
  type McpServerTransport,
  type McpServerConfig,
  type McpServerVariable,
  type ResolvedMcpServer,
} from "@t3tools/contracts/agentTools";
import type { ConnectorProviderSupport } from "@t3tools/contracts/scient/extensions";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviders } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";

import { resolveSpawnCommand } from "./shell.ts";

/** Agents that take every settings server natively. */
const NATIVE_DRIVERS: ReadonlySet<string> = new Set([
  "claudeAgent",
  "codex",
  "cursor",
  "githubCopilot",
  "opencode",
]);
/** ACP agents: stdio always, HTTP only when the agent negotiates it. */
const ACP_DRIVERS: ReadonlySet<string> = new Set([
  "acpRegistry",
  "antigravity",
  "droid",
  "fx",
  "kiro",
]);
/**
 * Agents whose Scient extension runs the MCP client: HTTP with the server's own headers, and a
 * stdio server it starts itself. Neither signs in, so a server with OAuth settings is left out.
 */
const EXTENSION_CLIENT_DRIVERS: ReadonlySet<string> = new Set(["omp", "pi", "scient"]);
/**
 * Muse takes an HTTP server natively, with its own headers. It cannot sign in, and Scient does not
 * hand it a stdio server: Muse's session wire for one has no arguments and gates admission.
 */
const HTTP_ONLY_DRIVERS: ReadonlySet<string> = new Set(["muse"]);

/** Whether a driver's sessions receive this settings server. */
export function settingsServerReachesDriver(
  driver: string,
  transport: McpServerTransport,
  options?: { readonly acpSupportsHttp?: boolean },
): boolean {
  if (NATIVE_DRIVERS.has(driver)) return true;
  if (ACP_DRIVERS.has(driver))
    return transport.type === "stdio" || options?.acpSupportsHttp === true;
  if (EXTENSION_CLIENT_DRIVERS.has(driver))
    return transport.type === "stdio" || transport.oauth === undefined;
  if (HTTP_ONLY_DRIVERS.has(driver))
    return transport.type === "http" && transport.oauth === undefined;
  return false;
}

/** The confirmation and the server use the same agent list, including project-only agents. */
export function settingsMoveReach(
  server: McpServerConfig,
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  providers: ServerProviders,
  support: ReadonlyArray<ConnectorProviderSupport>,
) {
  const starts: string[] = [];
  const stops: string[] = [];
  const newAgents: ProviderInstanceId[] = [];
  for (const provider of providers) {
    const { instanceId, driver } = provider;
    if (
      !provider.enabled &&
      !Object.values(settings.projectSettingsOverrides).some(
        (project) => project.providerInstances?.[instanceId]?.enabled === true,
      )
    )
      continue;
    const config = settings.providerInstances[instanceId]?.config;
    const external =
      driver === "opencode" &&
      config !== null &&
      typeof config === "object" &&
      "serverUrl" in config &&
      typeof config.serverUrl === "string" &&
      config.serverUrl.trim() !== "";
    const entry = support.find((row) => row.providerInstanceId === instanceId);
    const after = !external && entry !== undefined && entry.status !== "unsupported";
    const label = provider.displayName ?? instanceId;
    if (!after && settingsServerReachesDriver(driver, server.transport, { acpSupportsHttp: true }))
      stops.push(label);
    // A negotiated HTTP settings server can be new to an agent that only accepts stdio.
    if (after && !settingsServerReachesDriver(driver, server.transport)) {
      starts.push(label);
      newAgents.push(instanceId);
    }
  }
  return { starts, stops, newAgents: newAgents.sort() };
}

/**
 * A settings server an agent reaches itself, not through Scient, with values already filled in.
 * It never gets the session's bearer. `secrets` are its sensitive values, masked in all it returns.
 */
export type ExtensionSettingsServer =
  | {
      readonly type: "http";
      readonly serverName: string;
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly secrets: ReadonlyArray<string>;
    }
  | {
      readonly type: "stdio";
      readonly serverName: string;
      /** With `shell`, the whole escaped command line, as `resolveSpawnCommand` gives it. */
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly shell: boolean;
      readonly env: Readonly<Record<string, string>>;
      readonly secrets: ReadonlyArray<string>;
    };

/**
 * Sensitive values, each also as sent and without its auth scheme ("Bearer <token>" gives the token
 * too). `sent` is how the value goes out: Fetch trims a header value's surrounding whitespace.
 */
const variableSecrets = (
  variables: ReadonlyArray<McpServerVariable>,
  sent: (value: string) => string = (value) => value,
): ReadonlyArray<string> => [
  ...new Set(
    variables.flatMap((variable) => {
      if (!variable.sensitive || variable.value.length === 0) return [];
      const value = sent(variable.value);
      const bare = /^\S+\s+(\S.*)$/u.exec(value)?.[1];
      return [variable.value, value, ...(bare === undefined ? [] : [bare])].filter(
        (secret) => secret.length > 0,
      );
    }),
  ),
];

const HTTP_WHITESPACE = /^[\t\n\r ]+|[\t\n\r ]+$/gu;

/** The session's settings servers this driver reaches itself, with filled-in values. */
export const extensionSettingsServers = (
  driver: string,
  servers: ReadonlyArray<ResolvedMcpServer>,
): ReadonlyArray<ExtensionSettingsServer> =>
  servers.flatMap(({ name, transport }): ReadonlyArray<ExtensionSettingsServer> => {
    if (!settingsServerReachesDriver(driver, transport)) return [];
    return transport.type === "http"
      ? [
          {
            type: "http",
            serverName: name,
            url: transport.url,
            headers: mcpServerVariableRecord(transport.headers),
            secrets: variableSecrets(transport.headers, (value) =>
              value.replace(HTTP_WHITESPACE, ""),
            ),
          },
        ]
      : [
          {
            type: "stdio",
            serverName: name,
            command: transport.command,
            args: transport.args,
            shell: false,
            env: mcpServerVariableRecord(transport.env),
            secrets: variableSecrets(transport.env),
          },
        ];
  });

/** Values settings servers keep secret, for redaction. */
export const settingsServerSecrets = (
  servers: ReadonlyArray<ResolvedMcpServer>,
): ReadonlyArray<string> =>
  servers.flatMap(({ transport }) =>
    (transport.type === "http" ? transport.headers : transport.env).flatMap((variable) =>
      variable.sensitive && variable.value.length > 0 ? [variable.value] : [],
    ),
  );

/**
 * Command servers resolved for this host, as Local Connectors are: on Windows a `.cmd` or `.bat`
 * shim becomes one escaped cmd.exe line. `environment` is the agent's, whose PATH finds them.
 */
export const resolveExtensionSettingsServers = Effect.fn(
  "settingsServerDelivery.resolveExtensionSettingsServers",
)(function* (servers: ReadonlyArray<ExtensionSettingsServer>, environment: NodeJS.ProcessEnv) {
  return yield* Effect.forEach(servers, (server) =>
    server.type === "http"
      ? Effect.succeed(server)
      : resolveSpawnCommand(server.command, server.args, {
          env: { ...environment, ...server.env },
        }).pipe(
          Effect.map((spawn): ExtensionSettingsServer => ({
            ...server,
            command: spawn.command,
            args: spawn.args,
            shell: spawn.shell,
          })),
        ),
  );
});

/**
 * Settings-server helpers the Pi and Scient Agent extensions embed: plain JavaScript with no import
 * or outer name, kept as text so no bundler can rename or rewrite it.
 */
export const SETTINGS_SERVER_EXTENSION_HELPERS = `
// Masks each secret, however short, in a settings server's string values and numbers. A tool whose
// name holds one is left out, so calls go out under the listed name. A secret still left after
// masking (a key, a part's metadata or decoded data) withholds the whole tool, result or error;
// protocol words pass, as a server's key may be one.
function settingsServerMasker(secrets) {
  const marker = "[REDACTED]";
  const withheld = "This result was withheld because it contained a saved credential of this server.";
  const words = new Set([
    "type", "text", "data", "mimeType", "content", "structuredContent", "isError", "_meta",
    "image", "audio", "resource", "resource_link", "uri", "blob", "name", "title", "description",
    "annotations", "icons", "size", "inputSchema", "outputSchema", "properties", "required",
    "items", "enum", "const", "default", "format", "anyOf", "oneOf", "allOf", "not",
    "additionalProperties", "patternProperties", "minimum", "maximum", "exclusiveMinimum",
    "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems", "pattern", "examples",
    "nullable", "deprecated", "$schema", "$ref", "$defs", "$id", "definitions", "parameters",
  ]);
  const digits = Object.fromEntries(
    [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].map((c, i) => [c, i]),
  );
  digits["-"] = 62;
  digits["_"] = 63;
  const ordered = [
    ...new Set(secrets.filter((secret) => typeof secret === "string" && secret.length > 0)),
  ].sort((left, right) => right.length - left.length);
  const record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  const holds = (input) => ordered.some((secret) => input.includes(secret));
  const text = (input) => {
    let next = input;
    for (const secret of ordered) if (next.includes(secret)) next = next.split(secret).join(marker);
    return next;
  };
  const value = (current, depth = 0) => {
    if (ordered.length === 0) return current;
    if (typeof current === "string") return text(current);
    if (typeof current === "number" || typeof current === "bigint")
      return holds(String(current)) ? marker : current;
    if (typeof current !== "object" || current === null) return current;
    if (depth > 256) return marker;
    if (Array.isArray(current)) return current.map((item) => value(item, depth + 1));
    // A schema's required entries name its property keys, which stay as they are.
    const keys = record(current.properties) ? current.properties : {};
    return Object.fromEntries(
      Object.entries(current).map(([key, item]) => [
        key,
        key === "required" && Array.isArray(item)
          ? item.map((entry) => (Object.hasOwn(keys, entry) ? entry : value(entry, depth + 1)))
          : value(item, depth + 1),
      ]),
    );
  };
  const part = (item) => {
    if (!record(item)) return value(item);
    const masked = value(item);
    for (const field of ["type", "mimeType", "data"])
      if (field in item) masked[field] = item[field];
    return masked;
  };
  // Text the masker inserted is skipped, unless a secret itself contains the marker: then every
  // string is checked whole, which can only withhold more.
  const markedSecret = ordered.some((secret) => secret.includes(marker));
  const piece = (input) =>
    !words.has(input) && (markedSecret ? holds(input) : input.split(marker).some(holds));
  const residue = (current, depth = 0) => {
    if (typeof current === "string") return piece(current);
    if (typeof current === "number" || typeof current === "bigint") return piece(String(current));
    if (typeof current !== "object" || current === null || depth > 256) return false;
    if (Array.isArray(current)) return current.some((item) => residue(item, depth + 1));
    return Object.entries(current).some(([key, item]) => piece(key) || residue(item, depth + 1));
  };
  // Base64 as bytes, one character each: a secret shows as itself (latin1) or its UTF-8 bytes.
  const needles = ordered.flatMap((secret) => {
    try {
      return [secret, unescape(encodeURIComponent(secret))];
    } catch {
      return [secret];
    }
  });
  const decodes = (data) => {
    if (typeof data !== "string" || needles.length === 0) return false;
    const bytes = [];
    let buffer = 0;
    let bits = 0;
    for (const char of data) {
      const digit = digits[char];
      if (digit === undefined) continue;
      buffer = ((buffer << 6) | digit) & 0xffffff;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push(String.fromCharCode((buffer >> bits) & 255));
      }
    }
    const decoded = bytes.join("");
    return needles.some((needle) => decoded.includes(needle));
  };
  const binary = (item) =>
    record(item) && (decodes(item.data) || (record(item.resource) && decodes(item.resource.blob)));
  return {
    text,
    tools: (tools) =>
      tools.flatMap((tool) => {
        if (!record(tool)) return [tool];
        if (typeof tool.name === "string" && holds(tool.name)) return [];
        const masked = { ...value(tool), name: tool.name };
        // What reaches the model: Pi lists MCP's schema fields, Scient Agent its parameters.
        const { name, title, description, inputSchema, outputSchema, parameters } = masked;
        const shown = { name, title, description, inputSchema, outputSchema, parameters };
        return residue(shown) ? [] : [masked];
      }),
    result: (result) => {
      const parts = record(result) && Array.isArray(result.content) ? result.content : undefined;
      const masked = parts ? { ...value(result), content: parts.map(part) } : value(result);
      return residue(masked) || (parts ?? []).some(binary)
        ? { content: [{ type: "text", text: withheld }], isError: true }
        : masked;
    },
    error: (error) => {
      const message = record(error) ? error.message : undefined;
      const masked = typeof message === "string" ? text(message) : value(error);
      if (residue(masked)) return new Error(withheld);
      if (typeof message !== "string") return masked;
      return masked === message ? error : new Error(masked);
    },
  };
}

// The agent's environment without Scient's internals, among them the session's bearer, then the
// server's own: the names agentProcessEnvironment keeps from agents.
function settingsServerChildEnvironment(host, own) {
  const internal = /^(?:T3CODE_|T3_|SCIENT_|VITE_)/iu;
  const names = new Set(["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_PORT", "PORT"]);
  const env = {};
  for (const [name, value] of Object.entries(host))
    if (typeof value === "string" && !internal.test(name) && !names.has(name.toUpperCase()))
      env[name] = value;
  return { ...env, ...own };
}

// stop clears the slot first and signals only a process with a pid: one that never started has
// none, and signalling that would reach the agent's whole process group.
function settingsServerChildSlot() {
  let child;
  return {
    current: () => child,
    set: (next) => {
      child = next;
    },
    // Forgets exited if it is still the one held.
    release: (exited) => {
      if (child === exited) child = undefined;
    },
    stop: () => {
      const running = child;
      child = undefined;
      if (running === undefined || !(typeof running.pid === "number" && running.pid > 0)) return;
      try {
        running.kill();
      } catch {}
    },
  };
}
`;
