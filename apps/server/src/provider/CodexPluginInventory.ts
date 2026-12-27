/**
 * Codex-native plugins and MCP servers, read and changed through the Codex
 * app-server. Codex owns this inventory; Scient lists it in provider snapshots
 * and dispatches the mutations Codex exposes. See
 * docs/internals/scient-extensions.md.
 */
// oxlint-disable effecttsgo/node-builtin-import -- plugin key roots are plain paths checked with stat.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { isCodexRemoteCatalogPlugin } from "@t3tools/contracts/scient/extensions";
import type {
  ServerProviderMcpServer,
  ServerProviderMcpServerStatus,
  ServerProviderPlugin,
} from "@t3tools/contracts/server";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";

import { sharedPluginDisplayName } from "../scient/extensions/SharedPluginStore.ts";
import { makeCodexProviderStore } from "../scient/extensions/CodexProviderStore.ts";
import { readAgentPluginRow } from "../scient/extensions/LocalPluginContents.ts";
import { nextInventoryReadSequence, nonEmptyText, uniqueBy } from "./ProviderNativeInventory.ts";
import type {
  ProviderMcpSignInAttempt,
  ProviderNativeInventory,
  ProviderPluginActionFailure,
  ProviderPluginActions,
  ProviderPluginRoot,
  ProviderWorkspaceInventory,
} from "./ScientProviderInstanceSeams.ts";

type CodexAppServerClient = CodexClient.CodexAppServerClient["Service"];
type CodexMcpServerStatus = CodexSchema.V2McpServerStatus;

/** Inventory enrichment runs off the probe's and the workspace scan's path. */
const CODEX_INVENTORY_ENRICHMENT_TIMEOUT = Duration.seconds(20);
const CODEX_MCP_SERVER_PAGE_LIMIT = 100;
/** Bounds starting the app-server and one mutation request. */
const CODEX_ACTION_TIMEOUT = Duration.seconds(30);
/** Workspace plugin listings that may run at once per instance, each with its own app-server. */
const CODEX_WORKSPACE_LISTING_CONCURRENCY = 2;
/** Bounds a misbehaving cursor; 1000 configured servers is far past any real setup. */
const CODEX_MCP_SERVER_MAX_PAGES = 10;
/** How long Codex keeps its sign-in callback listener open. */
const CODEX_MCP_SIGN_IN_TIMEOUT_SECONDS = 300;
/** Codex reports a timed-out sign-in itself; this only bounds a silent app-server. */
const CODEX_MCP_SIGN_IN_WAIT = Duration.seconds(CODEX_MCP_SIGN_IN_TIMEOUT_SECONDS + 30);

const CODEX_PLUGIN_SOURCE: Readonly<
  Record<CodexSchema.V2PluginSummary["source"]["type"], ServerProviderPlugin["source"]>
> = {
  local: "local",
  remote: "remote",
  git: "remote",
  npm: "remote",
};

/** Plugin sources `plugin/uninstall` removes; git and npm installs are managed outside it. */
const CODEX_UNINSTALLABLE_PLUGIN_SOURCES: Readonly<Record<string, true>> = {
  local: true,
  remote: true,
};

const CODEX_MCP_RUNTIME_STATUS: Readonly<
  Record<NonNullable<CodexMcpServerStatus["runtimeStatus"]>, ServerProviderMcpServerStatus>
> = {
  notStarted: "pending",
  starting: "pending",
  connected: "connected",
  authenticationRequired: "needs-auth",
  failed: "failed",
  cancelled: "failed",
  disabled: "disabled",
};

/** Installed plugins from a `plugin/installed` response, across every marketplace that loaded. */
export function parseCodexInstalledPlugins(
  response: CodexSchema.V2PluginInstalledResponse,
): ReadonlyArray<ServerProviderPlugin> {
  return uniqueBy(
    response.marketplaces.flatMap((marketplace) => {
      const marketplaceName =
        nonEmptyText(marketplace.interface?.displayName) ?? nonEmptyText(marketplace.name);
      return marketplace.plugins.flatMap((plugin): ReadonlyArray<ServerProviderPlugin> => {
        const id = nonEmptyText(plugin.id);
        const name = nonEmptyText(plugin.name);
        if (!plugin.installed || !id || !name) return [];
        const displayName =
          nonEmptyText(plugin.interface?.displayName) ?? sharedPluginDisplayName(name);
        const description =
          nonEmptyText(plugin.interface?.shortDescription) ??
          nonEmptyText(plugin.interface?.longDescription);
        const version = nonEmptyText(plugin.localVersion) ?? nonEmptyText(plugin.version);
        return [
          {
            id,
            name,
            ...(displayName && { displayName }),
            ...(description && { description }),
            ...(version && { version }),
            ...(marketplaceName && { marketplace: marketplaceName }),
            source: CODEX_PLUGIN_SOURCE[plugin.source.type],
            enabled: plugin.enabled,
            // Default-installed and admin-disabled plugins are managed outside the user's choice.
            canUninstall:
              CODEX_UNINSTALLABLE_PLUGIN_SOURCES[plugin.source.type] === true &&
              plugin.installPolicy === "AVAILABLE" &&
              plugin.availability !== "DISABLED_BY_ADMIN",
          },
        ];
      });
    }),
    (plugin) => plugin.id,
  );
}

function codexMcpServerStatus(server: CodexMcpServerStatus): ServerProviderMcpServerStatus {
  if (server.authStatus === "notLoggedIn") return "needs-auth";
  if (server.runtimeStatus) return CODEX_MCP_RUNTIME_STATUS[server.runtimeStatus];
  // Outside a thread Codex reports no runtime state; listing tools proves the server answered.
  if (nonEmptyText(server.toolsError)) return "failed";
  return Object.keys(server.tools).length > 0 ? "connected" : "unknown";
}

/** MCP servers from `mcpServerStatus/list` pages. */
export function parseCodexMcpServers(
  statuses: ReadonlyArray<CodexMcpServerStatus>,
): ReadonlyArray<ServerProviderMcpServer> {
  return uniqueBy(
    statuses.flatMap((server): ReadonlyArray<ServerProviderMcpServer> => {
      const name = nonEmptyText(server.name);
      if (!name) return [];
      const status = codexMcpServerStatus(server);
      const pluginId = nonEmptyText(server.pluginId);
      const error = nonEmptyText(server.toolsError);
      const toolCount = Object.keys(server.tools).length;
      // Bearer-token and unsupported servers are not signed in through Codex's OAuth flow.
      const canStartSignIn =
        status === "needs-auth" &&
        server.authStatus !== "bearerToken" &&
        server.authStatus !== "unsupported";
      return [
        {
          name,
          status,
          ...(pluginId && { pluginId }),
          ...(toolCount > 0 && { toolCount }),
          ...(error && { error }),
          ...(canStartSignIn && { canStartSignIn }),
        },
      ];
    }),
    (server) => server.name,
  );
}

/**
 * A listing Codex answered only in part. Treated like a failed listing, so
 * a subset never replaces the last complete inventory.
 */
export class CodexInventoryIncomplete extends Schema.TaggedError<CodexInventoryIncomplete>()(
  "CodexInventoryIncomplete",
  { message: Schema.String },
) {}

/** `plugin/installed`; omit `cwds` for the plugins every workspace sees. */
const requestCodexInstalled = Effect.fn("requestCodexInstalled")(function* (
  client: CodexAppServerClient,
  cwds?: ReadonlyArray<string>,
) {
  const response = yield* client.request("plugin/installed", cwds ? { cwds } : {});
  const loadErrors = response.marketplaceLoadErrors ?? [];
  if (loadErrors.length > 0) {
    return yield* new CodexInventoryIncomplete({
      message: `Codex could not load ${loadErrors.length === 1 ? "a plugin marketplace" : `${loadErrors.length} plugin marketplaces`}: ${loadErrors.map((failure) => `${failure.marketplacePath} (${failure.message})`).join("; ")}`,
    });
  }
  return response;
});

/** Installed plugins, saying which are Agent Plugins packages from the folders Codex keeps. */
const withAgentPlugins = Effect.fn("withAgentPlugins")(function* (
  plugins: ReadonlyArray<ServerProviderPlugin>,
  roots: ReadonlyArray<ProviderPluginRoot>,
) {
  return yield* Effect.forEach(
    plugins,
    (plugin) => {
      const root = roots.find((entry) => entry.id === plugin.id)?.root;
      return root === undefined
        ? Effect.succeed(plugin)
        : Effect.promise(() => readAgentPluginRow(root)).pipe(
            Effect.map((agentPlugin) =>
              agentPlugin === undefined ? plugin : { ...plugin, agentPlugin },
            ),
          );
    },
    { concurrency: 8 },
  );
});

const requestCodexInstalledPlugins = Effect.fn("requestCodexInstalledPlugins")(function* (
  client: CodexAppServerClient,
  pluginCacheRoot: string | undefined,
  cwds?: ReadonlyArray<string>,
) {
  const response = yield* requestCodexInstalled(client, cwds);
  return yield* withAgentPlugins(
    parseCodexInstalledPlugins(response),
    yield* codexInstalledPluginRoots(response, pluginCacheRoot),
  );
});

/** A single path segment: never a separator, `.` or `..`, so a cache path cannot leave its slot. */
const pathSegment = (value: string) =>
  !/[\\/]/.test(value) && value !== "." && value !== ".." ? value : undefined;

const directoryRealPath = (path: string) =>
  NodeFSP.realpath(path).then(
    (real) => NodeFSP.stat(real).then((info) => (info.isDirectory() ? real : undefined)),
    () => undefined,
  );

/**
 * A plugin's own folder in the cache, spelled as the disk spells it. The marketplace's folder and
 * the plugin's must be ordinary folders: a link there could lead to another plugin's folder. The
 * listing's spelling is not compared, since a disk may ignore case.
 */
const ownCacheFolder = async (cacheRoot: string, store: string, folder: string) => {
  const marketplace = NodePath.join(cacheRoot, store);
  const slot = NodePath.join(marketplace, folder);
  for (const path of [marketplace, slot]) {
    const info = await NodeFSP.lstat(path).catch(() => undefined);
    if (!info?.isDirectory()) return undefined;
  }
  return directoryRealPath(slot);
};

/**
 * Each installed plugin's own folder: a local plugin's source, or the version Codex unpacked into
 * its plugin cache as `<marketplace>/<plugin>/<version>`, from Codex's own names and contained in
 * that cache. A remote plugin Codex has not unpacked has no folder, so it declares no keys.
 */
export const codexInstalledPluginRoots = Effect.fn("codexInstalledPluginRoots")(function* (
  response: CodexSchema.V2PluginInstalledResponse,
  pluginCacheRoot: string | undefined,
) {
  const realCacheRoot = pluginCacheRoot
    ? yield* Effect.promise(() => directoryRealPath(pluginCacheRoot))
    : undefined;
  const candidates = response.marketplaces.flatMap((marketplace) =>
    marketplace.plugins.flatMap((plugin) => {
      const id = nonEmptyText(plugin.id);
      const name = nonEmptyText(plugin.name);
      if (!plugin.installed || !id || !name) return [];
      const version = nonEmptyText(plugin.localVersion) ?? nonEmptyText(plugin.version);
      const segments = [marketplace.name, name, version ?? ""].map(pathSegment);
      const [store, folder, unpacked] = segments;
      // The plugin's own folder in the cache, which holds one folder per version.
      const slot =
        plugin.source.type !== "local" && realCacheRoot && store && folder && unpacked
          ? { cacheRoot: realCacheRoot, store, folder }
          : undefined;
      const root =
        plugin.source.type === "local"
          ? plugin.source.path
          : slot && unpacked && NodePath.join(slot.cacheRoot, slot.store, slot.folder, unpacked);
      return [{ id, name, enabled: plugin.enabled, root, slot }];
    }),
  );
  return yield* Effect.forEach(
    uniqueBy(candidates, (plugin) => plugin.id),
    ({ root, slot, ...plugin }) =>
      Effect.promise(async () => {
        if (!root || !NodePath.isAbsolute(root)) return undefined;
        const real = await directoryRealPath(root);
        if (!real || !slot) return real;
        // A cache entry must still resolve inside its own plugin's folder, through any links: one
        // that leads to another plugin's folder would pass that plugin off under this one's name.
        const own = await ownCacheFolder(slot.cacheRoot, slot.store, slot.folder);
        return own && real.startsWith(`${own}${NodePath.sep}`) ? real : undefined;
      }).pipe(
        Effect.map((found): ProviderPluginRoot => (found ? { ...plugin, root: found } : plugin)),
      ),
    { concurrency: 16 },
  );
});

/** `mcpServerStatus/list`, every page; `serverName` asks for one server. */
export const requestCodexMcpServers = Effect.fn("requestCodexMcpServers")(function* (
  client: CodexAppServerClient,
  serverName?: string,
) {
  const statuses: CodexMcpServerStatus[] = [];
  let cursor: string | null | undefined = undefined;
  let pages = 0;
  do {
    const response: CodexSchema.V2ListMcpServerStatusResponse = yield* client.request(
      "mcpServerStatus/list",
      {
        detail: "toolsAndAuthOnly",
        limit: CODEX_MCP_SERVER_PAGE_LIMIT,
        ...(serverName === undefined ? {} : { serverName }),
        ...(cursor ? { cursor } : {}),
      },
    );
    statuses.push(...response.data);
    cursor = response.nextCursor;
    pages += 1;
  } while (cursor && pages < CODEX_MCP_SERVER_MAX_PAGES);
  if (cursor) {
    return yield* new CodexInventoryIncomplete({
      message: `Codex listed more than ${pages} pages of MCP servers; Scient stopped reading.`,
    });
  }
  return parseCodexMcpServers(statuses);
});

/**
 * Runs one inventory request, bounded, without letting it fail. `undefined`
 * means "not listed completely this time", which keeps the last inventory.
 */
const optionalCodexInventory = <A, E, R>(
  label: string,
  request: Effect.Effect<A, E, R>,
): Effect.Effect<A | undefined, never, R> =>
  request.pipe(
    Effect.timeoutOption(CODEX_INVENTORY_ENRICHMENT_TIMEOUT),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.logDebug(`Codex did not answer ${label} in time.`).pipe(Effect.as(undefined)),
        onSome: (value) => Effect.succeed<A | undefined>(value),
      }),
    ),
    Effect.catch((cause) =>
      Effect.logDebug(`Codex ${label} failed.`, { cause }).pipe(Effect.as(undefined)),
    ),
  );

/**
 * Starts Codex's own OAuth sign-in for one configured MCP server. Codex
 * listens for the browser callback inside the app-server process, so the
 * client's scope must stay open until `waitForCompletion` settles.
 */
const startCodexMcpSignIn = Effect.fn("startCodexMcpSignIn")(function* (
  client: CodexAppServerClient,
  serverName: string,
) {
  const completions =
    yield* Queue.unbounded<CodexSchema.V2McpServerOauthLoginCompletedNotification>();
  yield* client.handleServerNotification("mcpServer/oauthLogin/completed", (notification) =>
    Queue.offer(completions, notification).pipe(Effect.asVoid),
  );
  const response = yield* client.request("mcpServer/oauth/login", {
    name: serverName,
    timeoutSecs: CODEX_MCP_SIGN_IN_TIMEOUT_SECONDS,
  });
  const waitForCompletion = Effect.gen(function* () {
    while (true) {
      const completed = yield* Queue.take(completions);
      if (completed.name !== serverName) continue;
      if (completed.success) return;
      return yield* Effect.fail<ProviderPluginActionFailure>({
        message:
          nonEmptyText(completed.error) ?? `Codex did not finish signing in to '${serverName}'.`,
      });
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: CODEX_MCP_SIGN_IN_WAIT,
      orElse: () =>
        Effect.fail<ProviderPluginActionFailure>({
          message: `Codex did not report the sign-in to '${serverName}' finishing in time.`,
        }),
    }),
  );
  return {
    authorizationUrl: response.authorizationUrl,
    waitForCompletion,
  } satisfies ProviderMcpSignInAttempt;
});

const isCodexInventoryIncomplete = Schema.is(CodexInventoryIncomplete);

const listingFailure = (fallback: string) => (cause: unknown) => ({
  message: isCodexInventoryIncomplete(cause) ? cause.message : fallback,
  cause,
});

/**
 * Inventory and action seams belong to one instance generation. Closing its scope must retire
 * actions and pending work so a replacement cannot inherit stale authority.
 */
export const makeCodexNativeInventory = Effect.fn("makeCodexNativeInventory")(function* <E>(
  open: (cwd: string | undefined) => Effect.Effect<CodexAppServerClient, E, Scope.Scope>,
  pluginCacheRoot?: string,
) {
  const reportsPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<ProviderNativeInventory>(),
    PubSub.shutdown,
  );
  /**
   * The latest report of each machine field, with that field's own read
   * order. A registry that subscribes late gets both, not only whichever
   * field happened to finish last.
   */
  const latestMachineRef = yield* Ref.make<{
    readonly plugins?: ProviderNativeInventory;
    readonly mcpServers?: ProviderNativeInventory;
  }>({});
  // SCIENT-FORK:START — the ChatGPT apps of Codex's account join its MCP server listing.
  const accountAppRows = yield* Ref.make<ReadonlyArray<ServerProviderMcpServer>>([]);
  const withAccountApps = (report: ProviderNativeInventory) =>
    report.mcpServers === undefined
      ? Effect.succeed(report)
      : Ref.get(accountAppRows).pipe(
          Effect.map((apps) => ({
            ...report,
            mcpServers: [
              ...report.mcpServers!.filter((server) => server.scope !== "chatgpt"),
              ...apps,
            ],
          })),
        );
  // SCIENT-FORK:END
  const publishMachine = (field: "plugins" | "mcpServers", given: ProviderNativeInventory) =>
    withAccountApps(given).pipe(
      Effect.flatMap((report) =>
        Ref.modify(latestMachineRef, (latest) => {
          const prior = latest[field]?.sequence;
          if (prior !== undefined && report.sequence !== undefined && prior >= report.sequence)
            return [false, latest] as const;
          return [true, { ...latest, [field]: report }] as const;
        }).pipe(
          Effect.flatMap((accepted) =>
            accepted ? PubSub.publish(reportsPubSub, report) : Effect.void,
          ),
        ),
      ),
      Effect.asVoid,
    );
  // Subscribing before reading the latest values means none is missed; a
  // report seen twice carries the same sequence and applies once.
  const reports = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(reportsPubSub);
      const latest = yield* Ref.get(latestMachineRef);
      return Stream.concat(
        Stream.fromIterable(
          [latest.plugins, latest.mcpServers].filter((report) => report !== undefined),
        ),
        Stream.fromSubscription(subscription),
      );
    }),
  );
  const retired = yield* Deferred.make<void>();
  yield* Effect.addFinalizer(() => Deferred.succeed(retired, undefined));
  const instanceScope = yield* Effect.scope;

  /** Runs one bounded listing with its own app-server; failures are logged and dropped. */
  const enrichment = (
    cwd: string | undefined,
    list: (client: CodexAppServerClient) => Effect.Effect<void>,
  ) =>
    open(cwd).pipe(
      Effect.flatMap(list),
      Effect.scoped,
      Effect.timeoutOption(CODEX_ACTION_TIMEOUT),
      Effect.catch((cause) =>
        Effect.logDebug("Codex inventory enrichment could not start Codex.", { cause }),
      ),
      Effect.asVoid,
    );

  /**
   * Lists the machine inventory and publishes each field Codex listed
   * completely as soon as it has it. Runs off the health probe's path, as
   * snapshot enrichment that the next probe interrupts.
   */
  const refresh = enrichment(undefined, (client) =>
    Effect.gen(function* () {
      const sequence = yield* nextInventoryReadSequence;
      yield* Effect.all(
        [
          optionalCodexInventory(
            "plugin listing",
            requestCodexInstalledPlugins(client, pluginCacheRoot),
          ).pipe(
            Effect.flatMap((plugins) =>
              plugins ? publishMachine("plugins", { plugins, sequence }) : Effect.void,
            ),
          ),
          optionalCodexInventory("MCP server listing", requestCodexMcpServers(client)).pipe(
            Effect.flatMap((mcpServers) =>
              mcpServers ? publishMachine("mcpServers", { mcpServers, sequence }) : Effect.void,
            ),
          ),
        ],
        { concurrency: "unbounded", discard: true },
      );
    }),
  );

  // One background listing per workspace, owned by this instance's scope. At
  // most CODEX_WORKSPACE_LISTING_CONCURRENCY run at once; the rest wait, and
  // waiting ones are cancelled like running ones.
  const workspacePermits = yield* Semaphore.make(CODEX_WORKSPACE_LISTING_CONCURRENCY);
  const workspaceListingsRef = yield* Ref.make<
    ReadonlyMap<string, { readonly token: object; readonly fiber: Fiber.Fiber<void> }>
  >(new Map());
  const workspaceLock = yield* Semaphore.make(1);
  /** The listing's own exit removes its entry, unless a newer listing replaced it. */
  const forgetWorkspaceListing = (cwd: string, token: object) =>
    Ref.update(workspaceListingsRef, (current) => {
      if (current.get(cwd)?.token !== token) return current;
      const next = new Map(current);
      next.delete(cwd);
      return next;
    });
  /**
   * Remove listing ownership and hand interruption to an instance fiber atomically; otherwise
   * cancellation can lose cleanup or let a queued app-server start. Only waiting for teardown may
   * be interrupted.
   */
  const stopWorkspaceListings = (stale: (cwd: string) => boolean) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const fibers = yield* Ref.modify(workspaceListingsRef, (listings) => {
          const next = new Map(listings);
          const picked: Array<Fiber.Fiber<void>> = [];
          for (const [cwd, listing] of listings) {
            if (!stale(cwd)) continue;
            next.delete(cwd);
            picked.push(listing.fiber);
          }
          return [picked, picked.length === 0 ? listings : next] as const;
        });
        if (fibers.length > 0) {
          yield* Fiber.interruptAll(fibers).pipe(Effect.forkIn(instanceScope));
        }
        return fibers;
      }),
    ).pipe(Effect.flatMap(Fiber.awaitAll), Effect.asVoid);
  const workspace: ProviderWorkspaceInventory = {
    awaitCurrent: (cwd) =>
      Ref.get(workspaceListingsRef).pipe(
        Effect.flatMap((listings) => {
          const listing = listings.get(cwd);
          return listing ? Fiber.await(listing.fiber).pipe(Effect.asVoid) : Effect.void;
        }),
      ),
    cancel: (cwd) =>
      workspaceLock.withPermits(1)(stopWorkspaceListings((candidate) => candidate === cwd)),
    retain: (current) =>
      workspaceLock.withPermits(1)(
        Effect.gen(function* () {
          // Read under the lock that starts listings, so a listing started
          // for a workspace published after this read is never stopped.
          const keep = yield* current;
          yield* stopWorkspaceListings((cwd) => !keep.has(cwd));
        }),
      ),
    refresh: (cwd, publish) =>
      workspaceLock.withPermits(1)(
        Effect.gen(function* () {
          // Waiting for the replaced listing to exit is interruptible: a
          // cancelled refresh leaves that teardown to the instance-owned
          // fiber and registers nothing.
          yield* stopWorkspaceListings((candidate) => candidate === cwd);
          // Only registering the new listing is masked, so it is always found.
          yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const token = {};
              // The listing starts only once it is registered.
              const registered = yield* Deferred.make<void>();
              const fiber = yield* Deferred.await(registered).pipe(
                Effect.andThen(
                  workspacePermits.withPermits(1)(
                    enrichment(cwd, (client) =>
                      Effect.gen(function* () {
                        const sequence = yield* nextInventoryReadSequence;
                        const plugins = yield* optionalCodexInventory(
                          "workspace plugin listing",
                          requestCodexInstalledPlugins(client, pluginCacheRoot, [cwd]),
                        );
                        if (plugins) {
                          yield* publish({ cwd, plugins, sequence });
                        }
                      }),
                    ),
                  ),
                ),
                Effect.ensuring(forgetWorkspaceListing(cwd, token)),
                Effect.interruptible,
                Effect.forkIn(instanceScope),
              );
              yield* Ref.update(workspaceListingsRef, (current) =>
                new Map(current).set(cwd, { token, fiber }),
              );
              yield* Deferred.succeed(registered, undefined);
            }),
          );
        }),
      ),
  };

  const store = yield* makeCodexProviderStore(open, undefined, pluginCacheRoot);
  // SCIENT-FORK:START — plugin keys read installed plugins' own folders, never the catalog.
  /**
   * The last plain listing per workspace. `plugin/installed` alone takes Codex 0.7-3 seconds, so
   * a session start answers from it and refreshes it behind. Scient's own installs and removals
   * clear it; one installed outside Scient is seen from the session after next.
   */
  const pluginRootsRef = yield* Ref.make({
    generation: 0,
    byCwd: new Map<string | undefined, ReadonlyArray<ProviderPluginRoot>>(),
  });
  const refreshingPluginRoots = new Set<string | undefined>();
  /** A listing that began before Scient changed plugins is returned but not kept. */
  const rememberPluginRoots = (
    cwd: string | undefined,
    generation: number,
    response: CodexSchema.V2PluginInstalledResponse,
  ) =>
    codexInstalledPluginRoots(response, pluginCacheRoot).pipe(
      Effect.tap((roots) =>
        Ref.update(pluginRootsRef, (current) =>
          current.generation === generation
            ? { generation, byCwd: new Map(current.byCwd).set(cwd, roots) }
            : current,
        ),
      ),
    );
  const pluginRootsGeneration = Ref.get(pluginRootsRef).pipe(
    Effect.map((current) => current.generation),
  );
  const forgetPluginRoots = Ref.update(pluginRootsRef, (current) => ({
    generation: current.generation + 1,
    byCwd: new Map(),
  }));
  const readPluginRoots = Effect.fn("CodexPluginInventory.readPluginRoots")(
    function* (cwd: string | undefined) {
      const generation = yield* pluginRootsGeneration;
      const client = yield* open(cwd);
      const response = yield* requestCodexInstalled(client, cwd === undefined ? undefined : [cwd]);
      return yield* rememberPluginRoots(cwd, generation, response);
    },
    Effect.timeout(CODEX_ACTION_TIMEOUT),
    Effect.scoped,
    Effect.mapError(listingFailure("Codex could not list its plugins.")),
  );
  const listPluginRoots = (cwd: string | undefined, fresh: boolean) =>
    Ref.get(pluginRootsRef).pipe(
      Effect.flatMap((current) => {
        const last = current.byCwd.get(cwd);
        if (!last || fresh) return readPluginRoots(cwd);
        if (refreshingPluginRoots.has(cwd)) return Effect.succeed(last);
        refreshingPluginRoots.add(cwd);
        return readPluginRoots(cwd).pipe(
          Effect.ignore,
          Effect.ensuring(Effect.sync(() => refreshingPluginRoots.delete(cwd))),
          Effect.forkIn(instanceScope),
          Effect.as(last),
        );
      }),
    );
  // SCIENT-FORK:END
  const listPlugins = (cwd: string | undefined, refresh = false, publishFirst = false) =>
    open(cwd).pipe(
      Effect.flatMap((client) =>
        Effect.gen(function* () {
          // Reserve both reports before asking Codex. A later read must win even if
          // these app lookups finish after that read has already published.
          const first = publishFirst ? yield* nextInventoryReadSequence : undefined;
          const sequence = yield* nextInventoryReadSequence;
          const generation = yield* pluginRootsGeneration;
          const response = yield* requestCodexInstalled(
            client,
            cwd === undefined ? undefined : [cwd],
          );
          const roots = yield* rememberPluginRoots(cwd, generation, response);
          const plugins = yield* withAgentPlugins(parseCodexInstalledPlugins(response), roots);
          if (first !== undefined && plugins.length && !(yield* Ref.get(latestMachineRef)).plugins)
            yield* publishMachine("plugins", { plugins, sequence: first });
          // The machine listing's own answer stands in for the store's installed read.
          const enriched = yield* store
            .enrichInstalled(plugins, refresh, cwd === undefined ? response : undefined)
            .pipe(Effect.orElseSucceed(() => plugins));
          return { plugins: enriched, sequence };
        }),
      ),
      Effect.timeout(CODEX_ACTION_TIMEOUT),
      Effect.scoped,
      Effect.mapError(listingFailure("Codex could not list its plugins.")),
    );
  const actions: ProviderPluginActions = {
    store,
    refreshInventory: Effect.fn("CodexPluginInventory.refreshInventory")(function* ({
      force,
      connectionsOnly,
    }: {
      readonly force: boolean;
      readonly connectionsOnly?: boolean | undefined;
    }) {
      // SCIENT-FORK:START — Codex reaches every app its ChatGPT account connected, not only its plugins'.
      // Read beside the plugin listing, which can take most of its time limit on a cold Codex.
      const accountApps = store.accountApps(force || connectionsOnly === true).pipe(
        Effect.flatMap((apps) =>
          Effect.gen(function* () {
            yield* Ref.set(accountAppRows, apps);
            // Before the first server listing the apps wait for it; it carries them.
            const latest = (yield* Ref.get(latestMachineRef)).mcpServers?.mcpServers;
            if (latest !== undefined)
              yield* publishMachine("mcpServers", {
                mcpServers: latest,
                sequence: yield* nextInventoryReadSequence,
              });
          }),
        ),
        Effect.ignore,
      );
      // Installed plugins never wait for the marketplace; only an explicit refresh refetches it.
      const plugins = Effect.gen(function* () {
        const listing = yield* listPlugins(undefined, force || connectionsOnly === true, true);
        yield* publishMachine("plugins", listing);
        if (force && !connectionsOnly) yield* store.refreshCatalog();
      });
      yield* Effect.all([plugins, accountApps], { concurrency: "unbounded", discard: true });
      // SCIENT-FORK:END
    }),
    listPlugins: ({ cwd }) => listPlugins(cwd),
    listPluginRoots: ({ cwd, fresh }) => listPluginRoots(cwd, fresh === true),
    readMcpServer: ({ serverName }) =>
      open(undefined).pipe(
        Effect.flatMap((client) => requestCodexMcpServers(client, serverName)),
        Effect.map((servers) => servers.find((server) => server.name === serverName)),
        Effect.timeout(CODEX_ACTION_TIMEOUT),
        Effect.scoped,
        Effect.mapError(listingFailure(`Codex could not read the MCP server '${serverName}'.`)),
      ),
    uninstall: ({ pluginId, cwd }) =>
      open(cwd).pipe(
        Effect.flatMap((client) =>
          requestCodexInstalled(client, cwd === undefined ? undefined : [cwd]).pipe(
            // A remote marketplace's plugin leaves by its catalog id; `name@marketplace` would
            // drop only Codex's local copy and Codex would report it installed again.
            Effect.flatMap((installed) => {
              const remoteId = installed.marketplaces
                .flatMap((marketplace) => marketplace.plugins)
                .find((plugin) => plugin.id === pluginId)?.remotePluginId;
              if (remoteId) return Effect.succeed(remoteId);
              return isCodexRemoteCatalogPlugin(pluginId)
                ? Effect.fail(
                    new CodexInventoryIncomplete({
                      message: `Codex did not list the catalog id of '${pluginId}'.`,
                    }),
                  )
                : Effect.succeed(pluginId);
            }),
            Effect.flatMap((id) => client.request("plugin/uninstall", { pluginId: id })),
          ),
        ),
        Effect.timeout(CODEX_ACTION_TIMEOUT),
        Effect.scoped,
        Effect.ensuring(forgetPluginRoots),
        Effect.asVoid,
        Effect.mapError((cause) => ({
          message: `Codex could not uninstall '${pluginId}'.`,
          cause,
        })),
      ),
    // The app-server stays in the caller's scope: it receives the browser callback.
    startMcpSignIn: ({ serverName }) =>
      open(undefined).pipe(
        Effect.flatMap((client) => startCodexMcpSignIn(client, serverName)),
        Effect.timeout(CODEX_ACTION_TIMEOUT),
        Effect.mapError((cause) => ({
          message: `Codex could not start signing in to '${serverName}'.`,
          cause,
        })),
      ),
    isRetired: Deferred.isDone(retired),
    whenRetired: Deferred.await(retired),
  };

  yield* store.changes.pipe(
    Stream.runForEach(() =>
      forgetPluginRoots.pipe(
        Effect.andThen(actions.refreshInventory!({ force: false, connectionsOnly: true })),
        Effect.ignore,
      ),
    ),
    Effect.forkScoped,
  );
  return { actions, refresh, workspace, reports };
});
