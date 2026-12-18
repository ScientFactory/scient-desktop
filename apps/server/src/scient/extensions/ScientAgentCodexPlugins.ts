/**
 * Codex keeps plugins from OpenAI's online catalogs out of the `config.toml` Scient Agent reads,
 * and only Codex can read the account's list, so Scient asks the Codex instance on the agent's
 * Codex home and hands the agent the installed, turned-on ones unpacked in Codex's cache.
 */
import { isCodexRemoteCatalogPlugin, type ProviderInstanceId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type { ProviderRegistryShape } from "../../provider/ProviderRegistry.ts";
import * as AgentPluginRouting from "./plugins/AgentPluginRouting.ts";

/** Codex answers from its last listing in moments; a first listing starts its app-server. */
const LISTING_TIMEOUT = "10 seconds";

/** The installed, turned-on, unpacked online-catalog plugins one Codex instance lists. */
const listedBy = Effect.fn("ScientAgentCodexPlugins.listedBy")(
  function* (providers: ProviderRegistryShape, instanceId: ProviderInstanceId) {
    const actions = yield* providers.getProviderPluginActionsForInstance(instanceId);
    if (!actions?.listPluginRoots || (yield* actions.isRetired)) return [];
    const plugins = yield* actions.listPluginRoots({ fresh: false });
    return plugins
      .filter(
        (plugin) =>
          plugin.enabled && plugin.root !== undefined && isCodexRemoteCatalogPlugin(plugin.id),
      )
      .map((plugin) => plugin.id);
  },
  Effect.timeout(LISTING_TIMEOUT),
  (effect, _providers, instanceId) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause as Cause.Cause<never>)
          : Effect.logWarning(
              "Starting Scient Agent without one Codex account's online-catalog plugins: Codex could not list them.",
              { instanceId, cause },
            ).pipe(Effect.as([] as ReadonlyArray<string>)),
      ),
    ),
);

/**
 * The ids for Scient Agent `instanceId`, sorted and each once; none for another agent or a build
 * that ignores the list. Every Codex instance on the agent's Codex home is asked, since each
 * account installs into the same cache, and one that cannot list them in time is left out (logged).
 * Like plugin keys at session start, it may use Codex's last listing.
 */
export const scientAgentCodexRemotePlugins = Effect.fn("ScientAgentCodexPlugins.remote")(function* (
  providers: ProviderRegistryShape,
  instanceId: ProviderInstanceId,
) {
  const all = yield* providers.getProviders;
  const agent = all.find((provider) => provider.instanceId === instanceId);
  const home = agent?.pluginHomes?.codex;
  if (agent?.driver !== "scient" || agent.usesCodexRemotePlugins !== true || !home) return [];
  const lists = yield* Effect.forEach(
    all.filter(
      (codex) => codex.driver === "codex" && codex.enabled && codex.pluginHomes?.codex === home,
    ),
    (codex) => listedBy(providers, codex.instanceId),
    { concurrency: "unbounded" },
  );
  return [...new Set(lists.flat())].toSorted();
});

/**
 * The Agent Plugins packages in Scient's layer that Scient Agent `instanceId` loads itself
 * (`--plugin-dir`): their skills, MCP servers and hooks then run in the agent, and Scient's layer
 * leaves them out of its session. None for another agent.
 */
export const scientAgentPluginDirs = Effect.fn("ScientAgentCodexPlugins.pluginDirs")(function* (
  providers: ProviderRegistryShape,
  instanceId: ProviderInstanceId,
) {
  const agent = (yield* providers.getProviders).find(
    (provider) => provider.instanceId === instanceId,
  );
  if (agent?.driver !== "scient") return [];
  return (yield* AgentPluginRouting.planFor(agent)).pluginDirs;
});
