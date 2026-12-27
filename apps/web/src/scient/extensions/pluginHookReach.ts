/**
 * Which agents run which plugins' hooks. Scient Agent runs an Agent Plugins package's `hooks.json`,
 * its own and Scient's, when its runtime says so. Other agents run their own plugins' hooks in
 * Claude Code's format (`hooks/hooks.json`), which Scient Agent does not.
 */
import {
  isSameAgentPlugin,
  type AgentPluginIdentity,
  type ScientPluginSummary,
} from "@t3tools/contracts/scient/extensions";
import type { ServerProvider, ServerProviderPlugin } from "@t3tools/contracts/server";

export interface HookPlugin {
  /** The agent's own id (`name@marketplace` for Claude's), or Scient's plugin id. */
  readonly key: string;
  readonly name: string;
  readonly events: ReadonlyArray<string>;
  /** What the package says it is; absent for a plugin that is not an Agent Plugins package. */
  readonly identity?: AgentPluginIdentity;
}

/** Names repeat across marketplaces, so a package counts by identity and any other by full name. */
const isSamePlugin = (left: HookPlugin, right: HookPlugin): boolean =>
  left.identity === undefined && right.identity === undefined
    ? left.key === right.key
    : isSameAgentPlugin(left.identity, right.identity);

/** Scient Agent loads Agent Plugins packages of this version and runs their hooks. */
const runsPortableHooks = (
  provider: Pick<ServerProvider, "driver" | "agentPlugins">,
  specVersion: string,
): boolean =>
  provider.driver === "scient" &&
  (provider.agentPlugins?.components.includes("hooks") ?? false) &&
  (provider.agentPlugins?.versions.includes(specVersion) ?? false);

/** The hook events of one of the agent's own plugins that this agent runs. */
const ownHookEvents = (
  provider: ServerProvider,
  plugin: ServerProviderPlugin,
): ReadonlyArray<string> => {
  if (!plugin.enabled) return [];
  if (provider.driver !== "scient") return plugin.hookEvents ?? [];
  const portable = plugin.agentPlugin;
  return portable !== undefined && runsPortableHooks(provider, portable.specVersion)
    ? portable.hookEvents
    : [];
};

/** The hook plugins whose hooks run in this agent's sessions. */
export function hookPluginsFor(
  provider: ServerProvider | undefined,
  scientPlugins: ReadonlyArray<ScientPluginSummary>,
): ReadonlyArray<HookPlugin> {
  if (provider === undefined) return [];
  const found: HookPlugin[] = [];
  const add = (plugin: HookPlugin) => {
    if (!found.some((other) => isSamePlugin(other, plugin))) found.push(plugin);
  };
  for (const plugin of provider.plugins ?? []) {
    const events = ownHookEvents(provider, plugin);
    if (events.length === 0) continue;
    add({
      key: plugin.name,
      name: plugin.displayName ?? plugin.name.split("@", 1)[0]!,
      events,
      ...(plugin.agentPlugin === undefined ? {} : { identity: plugin.agentPlugin }),
    });
  }
  for (const plugin of scientPlugins) {
    const agentPlugin = plugin.agentPlugin;
    if (!plugin.enabled || !agentPlugin?.hookEvents.length) continue;
    if (!runsPortableHooks(provider, agentPlugin.specVersion)) continue;
    add({
      key: plugin.pluginId,
      name: plugin.displayName,
      events: agentPlugin.hookEvents,
      identity: agentPlugin,
    });
  }
  return found;
}

/** Hook plugins with an event the previous agent runs and the next one does not. */
export function hookPluginsLostOnSwitch(
  previous: ServerProvider | undefined,
  next: ServerProvider | undefined,
  scientPlugins: ReadonlyArray<ScientPluginSummary>,
): ReadonlyArray<HookPlugin> {
  if (previous === undefined || next === undefined || previous.instanceId === next.instanceId)
    return [];
  const kept = hookPluginsFor(next, scientPlugins);
  return hookPluginsFor(previous, scientPlugins).flatMap((plugin) => {
    // One plugin may give each agent different events: Claude Code's file and a package's own.
    const still = kept.find((other) => isSamePlugin(other, plugin))?.events ?? [];
    const events = plugin.events.filter((event) => !still.includes(event));
    return events.length === 0 ? [] : [{ ...plugin, events }];
  });
}

/** Enabled installations advertising support for this Scient package's hooks. */
export function agentsSupportingHooks(
  plugin: ScientPluginSummary,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> {
  const pkg = plugin.agentPlugin;
  if (!plugin.enabled || !pkg?.hookEvents.length) return [];
  return providers.filter(
    (provider) =>
      provider.enabled && provider.installed && runsPortableHooks(provider, pkg.specVersion),
  );
}
