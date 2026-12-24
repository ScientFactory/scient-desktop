import type { AgentPluginIdentity, ConnectorId } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/** An enabled, verified Agent Plugins package in Scient's layer. */
export interface ActiveAgentPlugin {
  readonly pluginId: string;
  /** What the package says it is, to tell it from another plugin with its name. */
  readonly identity: AgentPluginIdentity;
  /** The current manifest's server names, independent of each retained connector's label. */
  readonly connectorByServer: ReadonlyMap<string, ConnectorId>;
  readonly root: string;
  readonly data: string;
  readonly digest: string;
  readonly hookEvents: ReadonlyArray<string>;
}

interface HookPlan {
  readonly dataDirs: Readonly<Record<string, string>>;
  readonly changed: Effect.Effect<boolean>;
}

export interface AgentPluginRoutingShape {
  readonly active: Effect.Effect<ReadonlyArray<ActiveAgentPlugin>>;
  /** Called only by the plugin registry, after every commit. */
  readonly publish: (plugins: ReadonlyArray<ActiveAgentPlugin>) => Effect.Effect<void>;
  readonly plan: (provider: ServerProvider | undefined) => Effect.Effect<HookPlan | undefined>;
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
      const support = provider?.agentPlugins;
      if (provider?.driver !== "scient" || !support?.components.includes("hooks")) return undefined;
      // Keep a check even for an empty launch. The first install changes it too.
      const current = Ref.get(active).pipe(
        Effect.map((plugins) =>
          plugins.filter(
            (plugin) =>
              plugin.hookEvents.length && support.versions.includes(plugin.identity.specVersion),
          ),
        ),
      );
      const launched = yield* current;
      return {
        dataDirs: Object.fromEntries(launched.map((plugin) => [plugin.root, plugin.data])),
        changed: Effect.map(
          current,
          (next) =>
            next.length !== launched.length ||
            next.some(
              (item, index) =>
                item.root !== launched[index]?.root ||
                item.digest !== launched[index]?.digest ||
                item.data !== launched[index]?.data,
            ),
        ),
      };
    }),
  });
});

/** Provide once, beneath `ScientPluginRegistry` and the session owners that read it. */
export const layer = Layer.effect(AgentPluginRouting, make);
