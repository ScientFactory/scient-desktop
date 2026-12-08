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

/** Sensitive values, each also without its auth scheme ("Bearer <token>" gives the token too). */
const variableSecrets = (variables: ReadonlyArray<McpServerVariable>): ReadonlyArray<string> => [
  ...new Set(
    variables.flatMap((variable) => {
      if (!variable.sensitive || variable.value.length === 0) return [];
      const bare = /^\S+\s+(\S.*)$/u.exec(variable.value)?.[1];
      return bare === undefined ? [variable.value] : [variable.value, bare];
    }),
  ),
];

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
            secrets: variableSecrets(transport.headers),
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

// The functions below run inside the agents' extensions, which embed their source: each is
// self-contained, with no import or outer name.

/**
 * `value` with each secret, however short, replaced wherever it appears: in strings, object keys,
 * and numbers (which become the marker string).
 */
export function maskSettingsServerSecrets<A>(value: A, secrets: ReadonlyArray<string>): A {
  const marker = "[REDACTED]";
  const ordered = [
    ...new Set(secrets.filter((secret) => typeof secret === "string" && secret.length > 0)),
  ].sort((left, right) => right.length - left.length);
  if (ordered.length === 0) return value;
  const text = (input: string) => {
    let next = input;
    for (const secret of ordered) if (next.includes(secret)) next = next.split(secret).join(marker);
    return next;
  };
  const visit = (current: unknown, depth: number): unknown => {
    if (typeof current === "string") return text(current);
    if (typeof current === "number" || typeof current === "bigint") {
      const digits = String(current);
      return ordered.some((secret) => digits.includes(secret)) ? marker : current;
    }
    if (typeof current !== "object" || current === null) return current;
    if (depth > 256) return marker;
    if (Array.isArray(current)) return current.map((item) => visit(item, depth + 1));
    return Object.fromEntries(
      Object.entries(current).map(([key, item]) => [text(key), visit(item, depth + 1)]),
    );
  };
  return visit(value, 0) as A;
}

/**
 * A command server's environment: the agent's without Scient's internals (T3, Scient and Vite
 * variables, among them the session's bearer), then the server's own. The same names
 * `agentProcessEnvironment` keeps from agents.
 */
export function settingsServerChildEnvironment(
  host: Readonly<Record<string, string | undefined>>,
  own: Readonly<Record<string, string>>,
): Record<string, string> {
  const internal = /^(?:T3CODE_|T3_|SCIENT_|VITE_)/iu;
  const names = new Set(["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_PORT", "PORT"]);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(host))
    if (typeof value === "string" && !internal.test(name) && !names.has(name.toUpperCase()))
      env[name] = value;
  return { ...env, ...own };
}

/**
 * Holds one command server's process. `stop` clears it first, so a second stop does nothing, and
 * signals only a process with a pid: one that never started has none, and signalling that would
 * reach the agent's whole process group.
 */
export function settingsServerChildSlot<
  Child extends { readonly pid?: number | undefined; kill(): unknown },
>() {
  let child: Child | undefined;
  return {
    current: () => child,
    set: (next: Child) => {
      child = next;
    },
    /** Forgets `exited` if it is still the one held. */
    release: (exited: Child) => {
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
