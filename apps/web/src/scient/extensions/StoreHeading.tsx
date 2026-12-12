import type { ProviderStoreEntry, ServerProvider } from "@t3tools/contracts";
import { supportsScientClaudePlugins } from "@t3tools/contracts";
import { msg, useGT } from "gt-react";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import type { MessageResolver } from "../../i18n/messages";
import { useExtensionsEnvironment } from "./ExtensionsPage";
import { storeEntryAudience } from "./accountServices";
import { audienceReaches, providerAvailable } from "./extensionsView";

type Kind = ProviderStoreEntry["kind"];
type Row = { readonly provider: ServerProvider; readonly entry: ProviderStoreEntry };

export function storeTitle(kind: Kind, resolve: MessageResolver) {
  switch (kind) {
    case "shared":
      return resolve(msg("Claude Code Marketplace"));
    case "codex":
      return resolve(msg("Codex Store"));
    case "antigravity":
      return resolve(msg("Antigravity Marketplace"));
  }
}

// A store's installer and the agents that can load its plugins can differ.
// On shelves and category pages, check the entries that survived deduplication.
// The full directory can also contain plugins beyond the currently loaded page.
function storeAgents(
  kind: Kind,
  sources: readonly ServerProvider[],
  providers: readonly ServerProvider[],
  rows?: readonly Row[],
) {
  const available = providers.filter(providerAvailable);
  const owners = rows?.length ? rows.map((row) => row.provider) : sources;
  const isOwner = (agent: ServerProvider) =>
    owners.some((owner) => owner.instanceId === agent.instanceId);
  return available.filter((agent) => {
    if (kind === "antigravity") return agent.driver === "antigravity" && isOwner(agent);
    if (kind === "shared") {
      const loadsClaude =
        agent.driver === "claudeAgent" ||
        (agent.driver === "scient" &&
          agent.usesClaudePlugins === true &&
          supportsScientClaudePlugins(agent.version));
      return (
        loadsClaude &&
        (isOwner(agent) ||
          owners.some(
            (owner) =>
              owner.pluginHomes?.claude && owner.pluginHomes.claude === agent.pluginHomes?.claude,
          ))
      );
    }
    if (agent.driver === "codex") return isOwner(agent);
    if (agent.driver !== "scient") return false;
    const sameHome = (owner: ServerProvider) =>
      !!owner.pluginHomes?.codex && owner.pluginHomes.codex === agent.pluginHomes?.codex;
    if (rows === undefined)
      return (
        agent.usesCodexPlugins === true &&
        agent.usesCodexRemotePlugins === true &&
        owners.some(sameHome)
      );
    return rows.some(({ provider, entry }) => {
      const audience = storeEntryAudience(provider, entry, available);
      return (
        (audience.layer === "account" || sameHome(provider)) && audienceReaches(audience, agent)
      );
    });
  });
}

export function StoreCompatibility({
  kind,
  sources,
  rows,
}: {
  readonly kind: Kind;
  readonly sources: readonly ServerProvider[];
  readonly rows?: readonly Row[];
}) {
  const { providers } = useExtensionsEnvironment();
  const gt = useGT();
  const agents = storeAgents(kind, sources, providers, rows);
  if (!agents.length) return null;
  const labels = {
    claudeAgent: "Claude",
    codex: "Codex",
    antigravity: "Antigravity",
    scient: kind === "codex" ? gt`Scient Agent (some plugins)` : "Scient Agent",
  };
  return (
    <span
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
      aria-label={gt`Works with`}
      role="group"
    >
      {Object.entries(labels).map(([driver, name]) => {
        const agent = agents.find((a) => a.driver === driver);
        if (!agent) return null;
        return (
          <span key={driver} className="inline-flex items-center gap-1.5">
            <ProviderInstanceIcon driverKind={agent.driver} displayName={name} size="compact" />
            {name}
          </span>
        );
      })}
    </span>
  );
}
