/**
 * Which agents run which plugins' hooks. Hooks are code an agent runs at its own events, so unlike
 * skills and connectors Scient's layer cannot carry them: a hook runs only in an agent that loads
 * the plugin itself. Agent Plugins packages in Scient's layer reach Scient Agent when its runtime
 * says it runs their hooks; an agent's own plugins' hooks run in that agent.
 */
import type { ScientPluginSummary, ServerProvider } from "@t3tools/contracts";

export interface HookPlugin {
  /** The plugin's portable name: the same plugin from different sources shares it. */
  readonly key: string;
  readonly name: string;
  readonly events: ReadonlyArray<string>;
}

/** A provider plugin row's portable name: Claude's `name@marketplace` ids drop the marketplace. */
const portableName = (name: string) =>
  name.includes("@") ? name.slice(0, name.indexOf("@")) : name;

/** Scient Agent loads Agent Plugins packages of this version and runs their hooks. */
export const runsPortableHooks = (
  provider: Pick<ServerProvider, "driver" | "agentPlugins">,
  specVersion: string,
): boolean =>
  provider.driver === "scient" &&
  (provider.agentPlugins?.components.includes("hooks") ?? false) &&
  (provider.agentPlugins?.versions.includes(specVersion) ?? false);

/** The hook plugins whose hooks run in this agent's sessions. */
export function hookPluginsFor(
  provider: ServerProvider | undefined,
  scientPlugins: ReadonlyArray<ScientPluginSummary>,
): ReadonlyArray<HookPlugin> {
  if (provider === undefined) return [];
  const found = new Map<string, HookPlugin>();
  for (const plugin of provider.plugins ?? []) {
    if (!plugin.enabled || !plugin.hookEvents?.length) continue;
    // Scient Agent lists the plugins it loads, but runs their hooks only when its runtime says so.
    if (provider.driver === "scient" && !provider.agentPlugins?.components.includes("hooks"))
      continue;
    const key = portableName(plugin.name);
    found.set(key, { key, name: plugin.displayName ?? key, events: plugin.hookEvents });
  }
  for (const plugin of scientPlugins) {
    const agentPlugin = plugin.agentPlugin;
    if (!plugin.enabled || !agentPlugin?.hookEvents.length || found.has(plugin.pluginId)) continue;
    if (!runsPortableHooks(provider, agentPlugin.specVersion)) continue;
    found.set(plugin.pluginId, {
      key: plugin.pluginId,
      name: plugin.displayName,
      events: agentPlugin.hookEvents,
    });
  }
  return [...found.values()];
}

/** Hook plugins that ran for the previous agent and will not run for the next one. */
export function hookPluginsLostOnSwitch(
  previous: ServerProvider | undefined,
  next: ServerProvider | undefined,
  scientPlugins: ReadonlyArray<ScientPluginSummary>,
): ReadonlyArray<HookPlugin> {
  if (previous === undefined || next === undefined || previous.instanceId === next.instanceId)
    return [];
  const kept = new Set(hookPluginsFor(next, scientPlugins).map((plugin) => plugin.key));
  return hookPluginsFor(previous, scientPlugins).filter((plugin) => !kept.has(plugin.key));
}

/** The agents here that run a Scient-layer plugin's hooks. */
export function agentsRunningHooks(
  plugin: ScientPluginSummary,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> {
  return providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      hookPluginsFor(provider, [plugin]).some((entry) => entry.key === plugin.pluginId),
  );
}
