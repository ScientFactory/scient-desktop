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
  /** Exact manifest names for each server, including previous names of retained servers. */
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
  /**
   * A Scient Agent session's hook roots, and whether they have changed since. `provider` is read
   * again by each check: what the agent supports can be unknown when the session starts.
   */
  readonly plan: (
    provider: Effect.Effect<ServerProvider | undefined>,
  ) => Effect.Effect<HookPlan | undefined>;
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
      if ((yield* provider)?.driver !== "scient") return undefined;
      // Keep a check even for an empty launch. The first install changes it too, and so does the
      // first check of the agent after a restart, which a session can start ahead of.
      const current = Effect.gen(function* () {
        const support = (yield* provider)?.agentPlugins;
        if (!support?.components.includes("hooks")) return [];
        return (yield* Ref.get(active)).filter(
          (plugin) =>
            plugin.hookEvents.length && support.versions.includes(plugin.identity.specVersion),
        );
      });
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
