import type { ProviderStoreEntry, ServerProvider } from "@t3tools/contracts";
import { supportsScientClaudePlugins } from "@t3tools/contracts";
import { msg, useGT } from "gt-react";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import type { MessageResolver } from "../../i18n/messages";
import { useExtensionsEnvironment } from "./ExtensionsPage";
import { storeEntryAudience } from "./accountServices";
import { audienceReaches, providerAvailable, providerStoreAudience } from "./extensionsView";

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
  const audiences = rows
    ? rows.map(({ provider, entry }) => storeEntryAudience(provider, entry, providers))
    : sources.map((provider) => providerStoreAudience(provider, kind, providers));
  return providers.filter((agent) => {
    if (!providerAvailable(agent)) return false;
    // A Scient instance can list the Claude marketplace even on a build that
    // cannot load plugins. An owner match alone would count that instance.
    if (
      kind === "shared" &&
      agent.driver === "scient" &&
      !(agent.usesClaudePlugins && supportsScientClaudePlugins(agent.version))
    )
      return false;
    // A connected app can be available through other stores, too. Keep each
    // native agent on its own store and show Scient Agent where it can join.
    if (kind === "codex" && agent.driver !== "scient")
      return (
        agent.driver === "codex" &&
        audiences.length > 0 &&
        sources.some((provider) => provider.instanceId === agent.instanceId)
      );
    return audiences.some((audience) => audienceReaches(audience, agent));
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
