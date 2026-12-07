import type { McpServerTransport } from "@t3tools/contracts";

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
const EXTENSION_CLIENT_DRIVERS: ReadonlySet<string> = new Set(["omp", "scient"]);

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
  return false;
}

export const isAcpSettingsDriver = (driver: string): boolean => ACP_DRIVERS.has(driver);
