/**
 * One delivery path per plugin per agent: Scient's layer carries a package to every agent except
 * one that has its own copy (by plugin name) or a Scient Agent that loads the package folder.
 * The registry publishes active packages here; session preparation reads them, lock-free.
 */
import type { ConnectorId, ServerProvider } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/** An enabled, verified Agent Plugins package in Scient's layer. */
export interface ActiveAgentPlugin {
  readonly pluginId: string;
  readonly specVersion: string;
  /** The installed copy: what Scient Agent loads with `--plugin-dir`. */
  readonly root: string;
  readonly hasSkills: boolean;
  readonly hasServers: boolean;
  readonly hookEvents: ReadonlyArray<string>;
  /** The connectors Scient made for its MCP servers. */
  readonly connectorIds: ReadonlyArray<ConnectorId>;
  /** The names of its skills in Scient's skill catalog. */
  readonly skillNames: ReadonlyArray<string>;
}

export type AgentPluginRoute = "scient" | "agent-copy" | "agent-loads";

export interface AgentPluginRoutingPlan {
  /** Package folders the agent loads itself (`--plugin-dir`, Scient Agent only). */
  readonly pluginDirs: ReadonlyArray<string>;
  /** Connectors Scient's layer withholds because the agent has the plugin another way. */
  readonly withheldConnectorIds: ReadonlySet<ConnectorId>;
  /** Skill names likewise withheld. */
  readonly withheldSkillNames: ReadonlyArray<string>;
}

/** A provider plugin row's portable name: Claude's `name@marketplace` ids drop the marketplace. */
const baseName = (name: string) => (name.includes("@") ? name.slice(0, name.indexOf("@")) : name);

/** The agent has this plugin installed and on in its own plugin system. */
export const agentHasOwnCopy = (provider: ServerProvider | undefined, pluginId: string): boolean =>
  (provider?.plugins ?? []).some(
    (plugin) => plugin.enabled && (baseName(plugin.name) === pluginId || plugin.id === pluginId),
  );

/** Scient Agent loads this package's version and every component Scient's layer would carry. */
export const agentLoadsPackage = (
  provider: ServerProvider | undefined,
  plugin: Pick<ActiveAgentPlugin, "specVersion" | "hasSkills" | "hasServers">,
): boolean => {
  const loads = provider?.driver === "scient" ? provider.agentPlugins : undefined;
  return (
    loads !== undefined &&
    loads.versions.includes(plugin.specVersion) &&
    (!plugin.hasSkills || loads.components.includes("skills")) &&
    (!plugin.hasServers || loads.components.includes("mcp"))
  );
};

export const agentPluginRoute = (
  provider: ServerProvider | undefined,
  plugin: Pick<ActiveAgentPlugin, "pluginId" | "specVersion" | "hasSkills" | "hasServers">,
): AgentPluginRoute =>
  agentHasOwnCopy(provider, plugin.pluginId)
    ? "agent-copy"
    : agentLoadsPackage(provider, plugin)
      ? "agent-loads"
      : "scient";

export const planAgentPluginRouting = (
  plugins: ReadonlyArray<ActiveAgentPlugin>,
  provider: ServerProvider | undefined,
): AgentPluginRoutingPlan => {
  const pluginDirs: string[] = [];
  const withheldConnectorIds = new Set<ConnectorId>();
  const withheldSkillNames: string[] = [];
  for (const plugin of plugins) {
    const route = agentPluginRoute(provider, plugin);
    if (route === "scient") continue;
    if (route === "agent-loads") pluginDirs.push(plugin.root);
    for (const connectorId of plugin.connectorIds) withheldConnectorIds.add(connectorId);
    withheldSkillNames.push(...plugin.skillNames);
  }
  return { pluginDirs, withheldConnectorIds, withheldSkillNames };
};

export const NO_AGENT_PLUGIN_ROUTING: AgentPluginRoutingPlan = {
  pluginDirs: [],
  withheldConnectorIds: new Set(),
  withheldSkillNames: [],
};

export interface AgentPluginRoutingShape {
  readonly active: Effect.Effect<ReadonlyArray<ActiveAgentPlugin>>;
  /** Called only by the plugin registry, after every commit. */
  readonly publish: (plugins: ReadonlyArray<ActiveAgentPlugin>) => Effect.Effect<void>;
  readonly plan: (provider: ServerProvider | undefined) => Effect.Effect<AgentPluginRoutingPlan>;
}

export class AgentPluginRouting extends Context.Service<
  AgentPluginRouting,
  AgentPluginRoutingShape
>()("t3/scient/extensions/plugins/AgentPluginRouting") {}

const make = Effect.gen(function* () {
  const active = yield* Ref.make<ReadonlyArray<ActiveAgentPlugin>>([]);
  return AgentPluginRouting.of({
    active: Ref.get(active),
    publish: Effect.fn("AgentPluginRouting.publish")(function* (plugins) {
      yield* Ref.set(active, plugins);
    }),
    plan: Effect.fn("AgentPluginRouting.plan")(function* (provider) {
      return planAgentPluginRouting(yield* Ref.get(active), provider);
    }),
  });
});

/** Provide once, beneath `ScientPluginRegistry` and the session owners that read it. */
export const layer = Layer.effect(AgentPluginRouting, make);

/**
 * Like `planFor`, but reads the agent's snapshot only when Scient's layer holds an Agent Plugins
 * package to route: most sessions never pay for the read.
 */
export const planForLazy = <E, R>(provider: Effect.Effect<ServerProvider | undefined, E, R>) =>
  Effect.serviceOption(AgentPluginRouting).pipe(
    Effect.flatMap((routing) =>
      routing._tag === "None"
        ? Effect.succeed(NO_AGENT_PLUGIN_ROUTING)
        : routing.value.active.pipe(
            Effect.flatMap((active) =>
              active.length === 0
                ? Effect.succeed(NO_AGENT_PLUGIN_ROUTING)
                : Effect.map(provider, (snapshot) => planAgentPluginRouting(active, snapshot)),
            ),
          ),
    ),
  );

/** Reads the routing when the server composes it; sessions without it get Scient's layer. */
export const planFor = (provider: ServerProvider | undefined) =>
  Effect.serviceOption(AgentPluginRouting).pipe(
    Effect.flatMap((routing) =>
      routing._tag === "Some"
        ? routing.value.plan(provider)
        : Effect.succeed(NO_AGENT_PLUGIN_ROUTING),
    ),
  );
