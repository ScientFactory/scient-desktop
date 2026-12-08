import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import type {
  ProviderPluginActions,
  ProviderPluginRoot,
} from "../../provider/ScientProviderInstanceSeams.ts";
import { scientAgentCodexRemotePlugins } from "./ScientAgentCodexPlugins.ts";

const agentId = ProviderInstanceId.make("scient-agent");
const codexId = ProviderInstanceId.make("codex");
const provider = (
  driver: string,
  instanceId: ProviderInstanceId,
  extra: Partial<ServerProvider>,
): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  version: null,
  models: [],
  slashCommands: [],
  skills: [],
  checkedAt: "2026-12-08T00:00:00.000Z",
  ...extra,
});
const agent = (extra: Partial<ServerProvider> = {}) =>
  provider("scient", agentId, {
    usesCodexPlugins: true,
    usesCodexRemotePlugins: true,
    pluginHomes: { codex: "/home/.codex" },
    ...extra,
  });
const codex = (home = "/home/.codex") =>
  provider("codex", codexId, { pluginHomes: { codex: home } });

const listing: ReadonlyArray<ProviderPluginRoot> = [
  { id: "zotero@openai-curated", name: "zotero", enabled: true, root: "/cache/zotero" },
  { id: "linear@openai-curated-remote", name: "linear", enabled: true, root: "/cache/linear" },
  { id: "capture@openai-curated-remote", name: "capture", enabled: true, root: "/cache/capture" },
  { id: "off@openai-curated-remote", name: "off", enabled: false, root: "/cache/off" },
  // Installed, but Codex has not unpacked its bundle yet.
  { id: "pending@workspace-directory", name: "pending", enabled: true },
];

const read = (
  providers: ReadonlyArray<ServerProvider>,
  listPluginRoots: NonNullable<ProviderPluginActions["listPluginRoots"]>,
) =>
  Effect.gen(function* () {
    const calls: Array<Parameters<typeof listPluginRoots>[0]> = [];
    const actions = {
      listPlugins: () => Effect.fail({ message: "Not used" }),
      listPluginRoots: (input) => {
        calls.push(input);
        return listPluginRoots(input);
      },
      readMcpServer: () => Effect.never,
      uninstall: () => Effect.void,
      startMcpSignIn: () => Effect.fail({ message: "Not used" }),
      isRetired: Effect.succeed(false),
      whenRetired: Effect.never,
    } satisfies ProviderPluginActions;
    const registry = Context.get(
      yield* Layer.build(
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed(providers),
          getProviderPluginActionsForInstance: (instanceId) =>
            Effect.succeed(instanceId === codexId ? actions : undefined),
        }),
      ),
      ProviderRegistry,
    );
    return { plugins: yield* scientAgentCodexRemotePlugins(registry, agentId), calls };
  });

it.effect("lists Codex's turned-on online-catalog plugins for a Scient Agent on its home", () =>
  Effect.gen(function* () {
    const { plugins, calls } = yield* read([agent(), codex()], () => Effect.succeed(listing));
    expect(plugins).toEqual(["capture@openai-curated-remote", "linear@openai-curated-remote"]);
    // Session start may use Codex's last listing, as plugin keys do.
    expect(calls).toEqual([{ fresh: false }]);
  }).pipe(Effect.scoped),
);

it.effect("lists none for an agent that cannot load them or reads another Codex home", () =>
  Effect.gen(function* () {
    const list = () => Effect.succeed(listing);
    for (const providers of [
      [agent({ usesCodexRemotePlugins: false }), codex()],
      [agent(), codex("/elsewhere/.codex")],
      [agent({ driver: ProviderDriverKind.make("codex") }), codex()],
    ])
      expect((yield* read(providers, list)).plugins).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("starts without them when Codex cannot list its plugins", () =>
  Effect.gen(function* () {
    const failed = yield* read([agent(), codex()], () =>
      Effect.fail({ message: "Codex could not list its plugins." }),
    );
    expect(failed.plugins).toEqual([]);
  }).pipe(Effect.scoped),
);
