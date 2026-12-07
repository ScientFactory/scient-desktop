import {
  mcpServerVariableRecord,
  type McpServerTransport,
  type ResolvedMcpServer,
} from "@t3tools/contracts";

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

export const isAcpSettingsDriver = (driver: string): boolean => ACP_DRIVERS.has(driver);

/**
 * A settings server an agent reaches itself, not through Scient, with values already filled in.
 * It never gets the session's bearer.
 */
export type ExtensionSettingsServer =
  | {
      readonly type: "http";
      readonly serverName: string;
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    }
  | {
      readonly type: "stdio";
      readonly serverName: string;
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Readonly<Record<string, string>>;
    };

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
          },
        ]
      : [
          {
            type: "stdio",
            serverName: name,
            command: transport.command,
            args: transport.args,
            env: mcpServerVariableRecord(transport.env),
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
