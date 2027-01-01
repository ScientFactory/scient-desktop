import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";

import { customClaudeApiEndpointHost } from "../../provider/Drivers/ClaudeSkills.ts";

/** Where the `ANTHROPIC_BASE_URL` that redirects Claude was set. */
export type ClaudeApiEndpointSource = "claude-settings" | "environment";

export interface ClaudeApiEndpoint {
  /** Scheme, host and port only: what Scient records and shows. */
  readonly origin: string;
  /** Origin and path, without credentials or query; used only to scrub echoed text. */
  readonly base: string;
  readonly source: ClaudeApiEndpointSource;
}

/**
 * The non-Anthropic server Claude sends its requests to, if any. Claude's own
 * settings file wins over the process environment, as it does for the CLI.
 */
export function resolveClaudeApiEndpoint(
  settingsEnv: { readonly ANTHROPIC_BASE_URL?: string | undefined },
  environment: NodeJS.ProcessEnv,
): ClaudeApiEndpoint | undefined {
  const fromSettings = settingsEnv.ANTHROPIC_BASE_URL;
  const baseUrl = fromSettings ?? environment.ANTHROPIC_BASE_URL;
  if (customClaudeApiEndpointHost(baseUrl) === undefined) return undefined;
  const url = URL.parse(baseUrl?.trim() ?? "");
  if (url === null) return undefined;
  return {
    origin: url.origin,
    base: `${url.origin}${url.pathname.replace(/\/+$/u, "")}`,
    source: fromSettings === undefined ? "environment" : "claude-settings",
  };
}

/** Account kinds that redirect or replace Claude sign-in; seeing one proves no sign-in finished. */
export const EXTERNAL_PROVIDER_AUTH_TYPES: ReadonlySet<string> = new Set([
  "apiKey",
  "customEndpoint",
  "bedrock",
]);

// Match the whole diagnostic. A gateway can quote a refused upstream
// connection. Accept a socket target or URL without echoing it.
const SOCKET_REFUSAL = /^(?:connect )?ECONNREFUSED(?: (?:https?:\/\/\S+|\S+:\d+))?\.?$/iu;
const CLI_REFUSAL =
  /^(?:Connection refused(?: — a firewall or proxy may be blocking it)?|Unable to connect to (?:the )?API) \((?:ConnectionRefused|ECONNREFUSED)\)\.?$/iu;

export function claudeConnectionRefusalMessage(
  message: string,
  platform: NodeJS.Platform,
): string | undefined {
  const detail = message.replace(/^(?:Claude Code: )?(?:API Error: )?/iu, "");
  if (
    !/^Connection refused\.?$/iu.test(detail) &&
    !SOCKET_REFUSAL.test(detail) &&
    !CLI_REFUSAL.test(detail)
  )
    return undefined;
  const host =
    platform === "win32"
      ? "Windows PC"
      : platform === "darwin"
        ? "Mac"
        : platform === "linux"
          ? "Linux computer"
          : "computer";
  return `Connection refused. Check the API address, proxy and firewall on the ${host} running Claude Code.`;
}

/**
 * Names the configured custom endpoint beside a failed API attempt, even for a connection
 * error. An endpoint path can hold a tenant or key, so an echo of it in the text keeps its origin.
 */
export function withClaudeApiEndpoint(
  failure: OrchestrationV2ProviderFailure | null,
  endpoint: ClaudeApiEndpoint | undefined,
): OrchestrationV2ProviderFailure | null {
  if (failure === null || endpoint === undefined) return failure;
  const path = endpoint.base.slice(endpoint.origin.length);
  const withOrigin =
    path === "" ? failure.message : failure.message.replaceAll(endpoint.base, endpoint.origin);
  // A gateway may quote only the request path. A single segment such as /v1 names no tenant,
  // so only a longer prefix is elided, and only where it stands as its own path.
  const message =
    path.split("/").filter(Boolean).length < 2
      ? withOrigin
      : withOrigin.replace(
          new RegExp(
            `(?<=^|[\\s"'(=>])${path.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?=[/\\s"'?#)<]|$)`,
            "gu",
          ),
          "/…",
        );
  return {
    ...failure,
    message,
    customEndpoint: { origin: endpoint.origin, source: endpoint.source },
  };
}
