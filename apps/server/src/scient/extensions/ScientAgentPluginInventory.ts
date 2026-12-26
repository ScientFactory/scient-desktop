import type { ServerProviderPlugin, ServerProviderMcpServer } from "@t3tools/contracts/server";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { nextInventoryReadSequence } from "../../provider/ProviderNativeInventory.ts";
import type {
  ProviderPluginActions,
  ProviderNativeInventory,
} from "../../provider/ScientProviderInstanceSeams.ts";
import { runScientAgentPluginCommand } from "./ProviderPluginCommand.ts";
import { scientAgentMcpRows, scientAgentMcpSignIn } from "./ScientAgentMcpInventory.ts";
import { pluginRowHooks } from "./ClaudeInstalledPlugins.ts";
import { readPluginJson } from "./LocalPluginFiles.ts";

const Installed = Schema.Struct({
  npm: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      version: Schema.String,
      path: Schema.String,
      enabled: Schema.Boolean,
      manifest: Schema.Struct({ description: Schema.optional(Schema.String) }),
    }),
  ),
  marketplace: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      scope: Schema.Literals(["user", "project"]),
      entries: Schema.Array(
        Schema.Struct({
          installPath: Schema.String,
          version: Schema.String,
          enabled: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
  ),
});
const decodeInstalled = Schema.decodeUnknownEffect(Schema.fromJsonString(Installed));

function scientAgentInstalledPlugins(
  data: typeof Installed.Type,
): ReadonlyArray<ServerProviderPlugin & { readonly path: string }> {
  return [
    ...data.npm.map((plugin) => ({
      id: `npm:${plugin.name}`,
      name: plugin.name,
      version: plugin.version,
      path: plugin.path,
      enabled: plugin.enabled,
      description: plugin.manifest.description,
      source: "local" as const,
      sourceLabel: "npm/git",
      canUninstall: true,
      canSetEnabled: true,
    })),
    ...data.marketplace.flatMap((plugin) => {
      const entry = plugin.entries[0];
      return entry
        ? [
            {
              id: `${plugin.scope}:${plugin.id}`,
              name: plugin.id,
              version: entry.version,
              path: entry.installPath,
              enabled: entry.enabled !== false,
              marketplace: plugin.id.split("@")[1],
              scope: plugin.scope,
              source: "local" as const,
              sourceLabel: "Marketplace",
              canUninstall: true,
              canSetEnabled: true,
            },
          ]
        : [];
    }),
  ];
}

const SIGN_IN_ELSEWHERE = "Manage this MCP server's sign-in in Scient Agent.";

/** The agent's `mcp` host command; each answers `undefined` when this build does not offer it. */
export interface ScientAgentMcpHost {
  readonly list: (
    serverName?: string,
  ) => Effect.Effect<string | undefined, { readonly message: string }>;
  /** Stdout lines of `mcp login <name>`, whose process lives in the caller's scope. */
  readonly login: (
    serverName: string,
  ) => Effect.Effect<
    Stream.Stream<string, { readonly message: string }> | undefined,
    { readonly message: string },
    Scope.Scope
  >;
}

const McpFile = Schema.Record(Schema.String, Schema.Unknown);
const decodeMcp = Schema.decodeUnknownOption(McpFile);
const pluginMcpServers = Effect.fn("pluginMcpServers")(function* (
  plugin: ServerProviderPlugin & { readonly path: string },
) {
  const path = yield* Path.Path;
  for (const name of [".mcp.json", "mcp.json"]) {
    const result = yield* readPluginJson(path.join(plugin.path, name)).pipe(Effect.option);
    if (result._tag === "None") continue;
    const root = decodeMcp(result.value);
    if (root._tag === "None") continue;
    const nested = decodeMcp(root.value.mcpServers);
    const servers = nested._tag === "Some" ? nested.value : root.value;
    return Object.keys(servers)
      .slice(0, 1000)
      .map((name): ServerProviderMcpServer => ({
        name,
        pluginId: plugin.id,
        scope: plugin.scope ?? "user",
        status: plugin.enabled ? "unknown" : "disabled",
      }));
  }
  return [];
});

export const makeScientAgentPluginInventory = Effect.fn("makeScientAgentPluginInventory")(
  function* (
    run: (
      cwd: string | undefined,
      args: ReadonlyArray<string>,
    ) => Effect.Effect<string, { readonly message: string }>,
    foreign: (
      cwd: string | undefined,
    ) => Effect.Effect<
      ReadonlyArray<ServerProviderPlugin & { readonly path: string }>,
      { readonly message: string }
    > = () => Effect.succeed([]),
    standalone: () => Effect.Effect<
      ReadonlyArray<ServerProviderMcpServer>,
      { readonly message: string }
    > = () => Effect.succeed([]),
    mcp?: ScientAgentMcpHost,
  ) {
    const reports = yield* Effect.acquireRelease(
      PubSub.unbounded<ProviderNativeInventory>({ replay: 1 }),
      PubSub.shutdown,
    );
    const retired = yield* Deferred.make<void>();
    yield* Effect.addFinalizer(() => Deferred.succeed(retired, undefined));
    const lock = yield* Semaphore.make(1);
    const lastRead = yield* Ref.make<number | undefined>(undefined);
    // The last configured servers and apps read, for a refresh whose live listing succeeds while
    // that read fails (the agent skips a config file it cannot parse).
    const lastStandalone = yield* Ref.make<ReadonlyArray<ServerProviderMcpServer>>([]);
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const scope = yield* Effect.scope;
    const list = Effect.fn("ScientAgentPluginInventory.list")(
      function* (cwd: string | undefined) {
        const sequence = yield* nextInventoryReadSequence;
        const [data, foreignPlugins] = yield* Effect.all(
          [
            run(cwd, ["plugin", "list", "--json"]).pipe(Effect.flatMap(decodeInstalled)),
            foreign(cwd).pipe(Effect.orElseSucceed(() => [])),
          ],
          { concurrency: "unbounded" },
        );
        const own = yield* Effect.forEach(
          scientAgentInstalledPlugins(data),
          (plugin) =>
            pluginRowHooks(plugin.path).pipe(
              Effect.map((hooks) => ({ ...plugin, ...hooks })),
              Effect.provideService(Path.Path, path),
              Effect.provideService(FileSystem.FileSystem, fileSystem),
            ),
          { concurrency: 8 },
        );
        const ownNames = new Set(own.map((plugin) => plugin.name));
        return {
          plugins: [...own, ...foreignPlugins.filter((plugin) => !ownNames.has(plugin.name))],
          sequence,
        };
      },
      Effect.mapError(() => ({ message: "Scient Agent could not list all its plugins." })),
    );
    const mutate = Effect.fn("ScientAgentPluginInventory.mutate")(function* (
      input: { readonly pluginId: string; readonly cwd?: string | undefined },
      action: string,
    ) {
      const listing = yield* list(input.cwd);
      const plugin = listing.plugins.find((plugin) => plugin.id === input.pluginId);
      if (!plugin || !plugin.canUninstall)
        return yield* Effect.fail({ message: "This plugin is no longer installed." });
      yield* run(input.cwd, [
        "plugin",
        action,
        ...(plugin.scope ? ["--scope", plugin.scope] : []),
        plugin.name,
      ]);
    });
    const listAgentMcp = (serverName?: string) =>
      mcp
        ? mcp
            .list(serverName)
            .pipe(
              Effect.flatMap((stdout) =>
                stdout === undefined ? Effect.undefined : scientAgentMcpRows(stdout),
              ),
            )
        : Effect.undefined;
    const refreshInventory = ({ force }: { readonly force: boolean }) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const previous = yield* Ref.get(lastRead);
          if (!force && previous !== undefined && now - previous < 600_000) return;
          const [listing, standaloneRead, agentServers] = yield* Effect.all(
            [
              list(undefined),
              Effect.result(standalone()),
              // A failed live listing leaves the configured servers in place.
              listAgentMcp().pipe(Effect.orElseSucceed(() => undefined)),
            ],
            { concurrency: "unbounded" },
          );
          // Without a live listing the read is all there is, so its failure fails the refresh.
          if (standaloneRead._tag === "Failure" && agentServers === undefined)
            return yield* Effect.fail(standaloneRead.failure);
          const configured =
            standaloneRead._tag === "Success"
              ? standaloneRead.success
              : yield* Ref.get(lastStandalone);
          if (standaloneRead._tag === "Success") yield* Ref.set(lastStandalone, configured);
          const pluginServers = (yield* Effect.forEach(listing.plugins, (plugin) =>
            pluginMcpServers(plugin).pipe(Effect.provideService(Path.Path, path)),
          )).flat();
          const names = new Set(configured.map((server) => server.name));
          const fileServers = [
            ...configured,
            ...pluginServers.filter((server) => !names.has(server.name)),
          ];
          const agentNames = new Set(agentServers?.map((server) => server.name));
          // The agent names every server it loads; it omits disabled ones, and other live
          // sources (ChatGPT apps) report rows it does not.
          const mcpServers = agentServers
            ? [
                ...agentServers,
                ...fileServers.filter(
                  (server) => !agentNames.has(server.name) && server.status !== "unknown",
                ),
              ]
            : fileServers;
          yield* PubSub.publish(reports, {
            plugins: listing.plugins,
            mcpServers,
            sequence: listing.sequence,
          });
          yield* Ref.set(lastRead, now);
        }),
      );
    const actions: ProviderPluginActions = {
      listPlugins: ({ cwd }) => list(cwd),
      uninstall: (input) => mutate(input, "uninstall"),
      setEnabled: (input) => mutate(input, input.enabled ? "enable" : "disable"),
      readMcpServer: ({ serverName }) =>
        listAgentMcp(serverName).pipe(
          Effect.map((rows) => rows?.find((server) => server.name === serverName)),
        ),
      startMcpSignIn: Effect.fn("ScientAgentPluginInventory.startMcpSignIn")(function* ({
        serverName,
      }: {
        readonly serverName: string;
      }) {
        const lines = mcp ? yield* mcp.login(serverName) : undefined;
        if (!lines) return yield* Effect.fail({ message: SIGN_IN_ELSEWHERE });
        const attempt = yield* scientAgentMcpSignIn(lines, serverName);
        return {
          authorizationUrl: attempt.authorizationUrl,
          // The agent stores the credential itself; its listing then shows the server connected.
          waitForCompletion: attempt.waitForCompletion.pipe(
            Effect.tap(() =>
              refreshInventory({ force: true }).pipe(Effect.ignore, Effect.forkIn(scope)),
            ),
          ),
        };
      }),
      isRetired: Deferred.isDone(retired),
      whenRetired: Deferred.await(retired),
      refreshInventory,
    };
    return { actions, reports: Stream.fromPubSub(reports) };
  },
);

export { runScientAgentPluginCommand };
