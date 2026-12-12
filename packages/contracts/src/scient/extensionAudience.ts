import * as Schema from "effect/Schema";

import { ProviderDriverKind, ProviderInstanceId } from "../providerInstance.ts";
import { TrimmedNonEmptyString } from "../baseSchemas.ts";

export const ExtensionAudience = Schema.Union([
  /** Scient's own connectors and plugins: every agent, or only the agents the person chose. */
  Schema.Struct({
    layer: Schema.Literal("scient"),
    agents: Schema.optional(Schema.Array(ProviderInstanceId)),
  }),
  /**
   * A Claude Code plugin: the Claude instances and Scient Agents that read the Claude home it is
   * in (`pluginHome`, when known), and the agent that listed it.
   */
  Schema.Struct({
    layer: Schema.Literal("shared"),
    ownerInstanceId: Schema.optional(ProviderInstanceId),
    pluginHome: Schema.optional(TrimmedNonEmptyString),
  }),
  /**
   * A Codex plugin: its Codex instance, and Scient Agents that load Codex's installed plugins
   * from the same Codex home (`pluginHome`, when known). One from Codex's online catalogs
   * (`remoteCatalog`) reaches only the Scient Agents that load those too.
   */
  Schema.Struct({
    layer: Schema.Literal("codex"),
    ownerInstanceId: Schema.optional(ProviderInstanceId),
    pluginHome: Schema.optional(TrimmedNonEmptyString),
    remoteCatalog: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    layer: Schema.Literal("agent"),
    driver: ProviderDriverKind,
    instanceId: ProviderInstanceId,
    label: TrimmedNonEmptyString,
    reason: TrimmedNonEmptyString,
  }),
  /** A service each agent reaches through its own account: a ChatGPT app or claude.ai connector. */
  Schema.Struct({
    layer: Schema.Literal("account"),
    /** Agents whose own account has the service connected. */
    connected: Schema.Array(
      Schema.Struct({ instanceId: ProviderInstanceId, label: TrimmedNonEmptyString }),
    ),
    /** Agents that can have it after a step, and the step. */
    pending: Schema.Array(
      Schema.Struct({ instanceId: ProviderInstanceId, reason: TrimmedNonEmptyString }),
    ),
  }),
]);
export type ExtensionAudience = typeof ExtensionAudience.Type;

export const ExtensionAgentStores = Schema.Struct({
  /** Claude Code's official store entry, `<plugin>@claude-plugins-official`. */
  claude: Schema.optional(TrimmedNonEmptyString),
  codex: Schema.optional(TrimmedNonEmptyString),
  /** The Antigravity Marketplace entry id, `<plugin>@<catalog>`. */
  antigravity: Schema.optional(TrimmedNonEmptyString),
});

export function supportsScientClaudePlugins(version: string | null | undefined): boolean {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version ?? "");
  return (
    match !== null &&
    (Number(match[1]) > 0 ||
      Number(match[2]) > 1 ||
      (Number(match[2]) === 1 && Number(match[3]) >= 3))
  );
}

/**
 * The marketplaces Codex installs plugins into from OpenAI's online catalogs. Codex keeps those
 * installs with the ChatGPT account rather than in its `config.toml`.
 */
const CODEX_REMOTE_CATALOG_MARKETPLACES: Readonly<Record<string, true>> = {
  "openai-curated-remote": true,
  "created-by-me-remote": true,
  "workspace-directory": true,
  "workspace-shared-with-me": true,
  "workspace-shared-with-me-private": true,
  "workspace-shared-with-me-unlisted": true,
};

/** Whether a Codex plugin id (`<name>@<marketplace>`) is from one of Codex's online catalogs. */
export function isCodexRemoteCatalogPlugin(id: string): boolean {
  const at = id.lastIndexOf("@");
  return at > 0 && Object.hasOwn(CODEX_REMOTE_CATALOG_MARKETPLACES, id.slice(at + 1));
}
