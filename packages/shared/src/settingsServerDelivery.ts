import {
  mcpServerVariableRecord,
  type McpServerTransport,
  type McpServerVariable,
  type ResolvedMcpServer,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { resolveSpawnCommand } from "./shell.ts";

/** Agents that take every settings server natively. */
const NATIVE_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex", "cursor", "opencode"]);
/** ACP agents: stdio always, HTTP only when the agent negotiates it. */
const ACP_DRIVERS: ReadonlySet<string> = new Set([
  "acpRegistry",
  "antigravity",
  "droid",
  "fx",
  "grok",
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
// Masks each secret, however short, in what a settings server shows the agent: string values and
// numbers, never object keys or the protocol fields read before masking. A tool whose name holds
// a secret is left out, so a call always goes out under the name the server listed.
function settingsServerMasker(secrets) {
  const marker = "[REDACTED]";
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
  return {
    text,
    tools: (tools) =>
      tools.flatMap((tool) => {
        if (!record(tool)) return [tool];
        if (typeof tool.name === "string" && holds(tool.name)) return [];
        return [{ ...value(tool), name: tool.name }];
      }),
    result: (result) =>
      record(result) && Array.isArray(result.content)
        ? { ...value(result), content: result.content.map(part) }
        : value(result),
    error: (error) => {
      const message = record(error) ? error.message : undefined;
      if (typeof message !== "string") return value(error);
      const masked = text(message);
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
