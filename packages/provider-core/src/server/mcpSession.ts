import type { ResolvedMcpServer, ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ExtensionDeliverySkipReason } from "@t3tools/contracts/scient/extensions";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import * as Effect from "effect/Effect";

// SCIENT-FORK:START Scient Extensions connectors
/**
 * A Scient connector delivered to one provider session. `url` is the Scient
 * connector proxy endpoint for this connector; the agent authenticates to it
 * with the session's own `authorizationHeader`. Vendor credentials never
 * appear here: the server applies them behind the proxy.
 */
export interface McpProviderSessionConnector {
  readonly connectorId: string;
  /** Unique, provider-safe MCP server name (`[a-z0-9_-]{1,48}`, never `scient`). */
  readonly serverName: string;
  readonly displayName: string;
  readonly url: string;
  readonly authRevision?: number;
}

/**
 * Reports one connector registration's settled outcome: the delivered
 * connectors the adapter did not get registered (empty when all were).
 */
export type McpConnectorRegistrationReporter = (input: {
  readonly withheld: ReadonlyArray<{
    readonly serverName: string;
    readonly reason: ExtensionDeliverySkipReason;
  }>;
}) => Effect.Effect<void>;
// SCIENT-FORK:END

// SCIENT-FORK:START — native plugin startup policy carries names and paths, never key values.
export interface McpPluginKeyPolicy {
  readonly pluginId: string;
  readonly bindingPluginId: string;
  readonly requiredKeys: ReadonlyArray<string>;
  readonly pluginName: string;
  readonly path?: string;
  readonly serverNames: ReadonlyArray<string>;
}
// SCIENT-FORK:END

/**
 * Sent by MCP clients that cannot defer tools themselves. `"deferred"` lists a core set plus
 * `tool_search` (for clients that reload on `notifications/tools/list_changed`); `"deferred-proxy"`
 * keeps a fixed core set plus `tool_search` (with schemas) and `tool_call` (for clients that
 * freeze their toolbox per turn).
 */
export const MCP_TOOL_EXPOSURE_HEADER = "t3-tool-exposure";
/** Sent on Codex's direct-only MCP registration so `tools/list` returns only its direct pair. */
export const MCP_DIRECT_TOOLS_HEADER = "t3-direct-tools";
/** @public SCIENT-FORK: upstream's Codex adapter imports it; Scient's uses its own tool names. */
export const CODEX_DIRECT_ONLY_T3_TOOLS = ["t3_thread_wait", "delegate_task"] as const;
export const CODEX_DIRECT_ONLY_T3_TOOL_SET: ReadonlySet<string> = new Set(
  CODEX_DIRECT_ONLY_T3_TOOLS,
);

export type McpToolExposureMode = "deferred" | "deferred-proxy";

export function parseMcpToolExposureMode(
  value: string | undefined,
): McpToolExposureMode | undefined {
  const trimmed = value?.trim();
  return trimmed === "deferred" || trimmed === "deferred-proxy" ? trimmed : undefined;
}

/**
 * The user's tools for one thread, resolved from settings and the thread's overrides when the
 * session is prepared. Adapters add the servers next to `t3-code` and hide
 * the skills where their provider can.
 */
export interface McpProviderSessionTools {
  /** Enabled servers with secrets materialized, sorted by name. */
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
  /** Skill names hidden from the agent, sorted. */
  readonly disabledSkills: ReadonlyArray<string>;
  /** Servers of the agent's own config the session skips, sorted; absent means none. */
  readonly disabledAgentMcpServers?: ReadonlyArray<string>;
  /**
   * Changes whenever `servers` or `disabledSkills` do, without exposing a
   * secret. Adapters compare it to decide when a live process is stale.
   */
  readonly fingerprint: string;
}

export const EMPTY_MCP_PROVIDER_SESSION_TOOLS: McpProviderSessionTools = {
  servers: [],
  disabledSkills: [],
  fingerprint: "",
};

/** Where an agent runs and what it would pass to a command server it starts itself. T3 adds the thread. */
export interface McpCommandHost {
  readonly agent: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
}

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly subagent?: boolean;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  readonly capabilities: ReadonlySet<string>;
  // SCIENT-FORK:START Scient Extensions connectors
  /** Connectors delivered with this credential, in a stable order. Empty when none. */
  readonly connectors: ReadonlyArray<McpProviderSessionConnector>;
  /** Connectors equivalent to an HTTP settings server: ACP agents that accept HTTP MCP withhold them. */
  readonly httpSettingsSameServiceConnectors?: ReadonlyArray<string>;
  /** Private envelope contents never enter provider config. */
  readonly pluginKeyStdioServers?: ReadonlyArray<{
    readonly serverName: string;
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env: Readonly<Record<string, string>>;
  }>;
  readonly pluginKeyPolicies?: ReadonlyArray<McpPluginKeyPolicy>;
  readonly pluginKeyServerNames?: Readonly<Record<string, string>>;
  /**
   * Receipts retain the outcome of the query that started last across sessions sharing this credential.
   * The issuing server binds the reporter to its own receipt store before connector registration.
   */
  readonly beginConnectorRegistration?: Effect.Effect<McpConnectorRegistrationReporter>;
  /**
   * Scient Agent: the Codex plugins from OpenAI's online catalogs that Codex reports installed and
   * turned on, as `<name>@<marketplace>` ids. Codex keeps them out of the `config.toml` the agent
   * reads, so the adapter hands them to the agent process it starts.
   */
  readonly codexRemotePlugins?: ReadonlyArray<string>;
  /** The host supplies hooks only. Check the launch snapshot before reusing an idle process. */
  readonly agentPluginHooks?:
    | {
        readonly dataDirs: Readonly<Record<string, string>>;
        readonly changed: Effect.Effect<boolean>;
      }
    | undefined;
  // SCIENT-FORK:END
  /**
   * Set when the session may drive devices. Adapters spread this into the
   * provider subprocess environment so the `agent-device` CLI is on PATH and
   * already pointed at the server's daemon; the agent never handles a token.
   */
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task, or a pull request watch the current goal asked for, will wake this thread. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** Recheck gateway routes before deciding whether a live process can serve this turn. */
  readonly refreshGatewayTools?: (
    thread: OrchestrationV2AppThread,
  ) => Effect.Effect<McpProviderSessionConfig | undefined>;
  /** Set while T3 can start command servers itself; see `withCommandsOnFirstUse`. */
  readonly relayCommands?: (
    session: McpProviderSessionConfig,
    host: McpCommandHost,
  ) => Effect.Effect<McpProviderSessionConfig>;
  /** The user's servers and skill switches; absent means none. */
  readonly tools?: McpProviderSessionTools;
  readonly mcpProject?:
    | {
        readonly id: ProjectId;
        readonly servers: ReadonlySet<string>;
        readonly toolOverrides?: ThreadToolOverrides | undefined;
      }
    | undefined;
  /**
   * MCP gateway: whether T3 must sign this routed server in again before it can serve it.
   * Only then should Settings offer sign-in for a failed startup.
   */
  readonly gatewaySignInRequired?: (server: string) => Effect.Effect<boolean>;
}

// SCIENT-FORK: resolve managed connectors only for the lifetime of their session credential.
export function connectorMcpServers(
  session: McpProviderSessionConfig,
  /** How the provider writes a plugin's own server name, which may hold dots or colons. */
  pluginServerKey: (name: string) => string = (name) => name,
): ResolvedMcpServer[] {
  return session.connectors.map((connector) => {
    const pluginServer = session.pluginKeyServerNames?.[connector.serverName];
    return {
      name: pluginServer === undefined ? connector.serverName : pluginServerKey(pluginServer),
      transport: {
        type: "http",
        url: connector.url,
        headers: [{ name: "Authorization", value: session.authorizationHeader, sensitive: true }],
      },
    };
  });
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}

/**
 * The session to give an agent: its command servers become T3 addresses that start the command on
 * the first call. Read other things, such as which servers the user added, from the original.
 */
export const withCommandsOnFirstUse = (
  session: McpProviderSessionConfig | undefined,
  host: McpCommandHost,
): Effect.Effect<McpProviderSessionConfig | undefined> =>
  session?.relayCommands?.(session, host) ?? Effect.succeed(session);
