import type {
  ExtensionPluginContents,
  ProviderStoreEntry,
  ProviderStoreApp,
} from "@t3tools/contracts/scient/extensions";
import type { ServerProviderMcpServer, ServerProviderPlugin } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import { storeCategories } from "@t3tools/contracts/scient/extensions";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  type ExtensionSearchText,
  extensionSearchTerms,
  rankExtensions,
} from "@t3tools/shared/scientExtensionSearch";
import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";
import type { ProviderPluginActions } from "../../provider/ScientProviderInstanceSeams.ts";
import {
  codexSkillRoot,
  readLocalPluginContents,
  readLocalPluginRequiredKeys,
  readContainedPluginText,
  readContainedPluginIcon,
} from "./LocalPluginContents.ts";
import { sharedPluginDisplayName } from "./SharedPluginStore.ts";
import { tryLocalPluginRead } from "./LocalPluginFiles.ts";
import { resolveBrandIcon, resolveCodexPluginIcon } from "./BrandIcons.ts";
import { makeCodexStoreIcons } from "./CodexStoreIcons.ts";
import { categoriesForClient } from "./discover/clientCategories.ts";

type Client = CodexClient.CodexAppServerClient["Service"];
type Plugin = CodexSchema.V2PluginSummary;
type App = CodexSchema.V2AppInfo;
// plugin/list returns the whole directory in one response. Retain only what the list,
// install policy and plugin/read need, never the screenshots, prompts or full summaries.
function compactPlugin(
  plugin: Plugin,
  marketplace: string,
  path: string | null | undefined,
  plan: string,
) {
  const info = plugin.interface;
  return {
    marketplace,
    marketplacePath: path,
    disabledReason: codexStoreDisabledReason(plugin, plan),
    plugin: {
      id: plugin.id,
      name: plugin.name,
      remotePluginId: plugin.remotePluginId,
      source: plugin.source,
      version: plugin.version,
      localVersion: plugin.localVersion,
      authPolicy: plugin.authPolicy,
      enabled: plugin.enabled,
      installed: plugin.installed,
      interface: info && {
        displayName: info.displayName,
        category: info.category,
        shortDescription: info.shortDescription,
        longDescription: info.shortDescription?.trim() ? undefined : info.longDescription,
        developerName: info.developerName,
        websiteUrl: info.websiteUrl,
        logo: info.logo,
        composerIcon: info.composerIcon,
        logoUrl: info.logoUrl,
      },
    },
  };
}
type Summary = ReturnType<typeof compactPlugin>;
type CachedPlugin = Summary & { readonly id: string; readonly installed: boolean };

// Distinct directory listings can share name@marketplace. Keep the marketplace suffix
// for audience checks and use the provider's remote identity, never the page offset.
const remoteKey = ({ plugin }: Summary) =>
  plugin.remotePluginId
    ? `codex:${encodeURIComponent(plugin.remotePluginId)}:${plugin.id}`
    : plugin.id;

function indexPlugins(
  catalog: readonly Summary[],
  installed: CodexSchema.V2PluginInstalledResponse,
  plan: string,
) {
  const local = new Map<string, Summary>();
  for (const market of installed.marketplaces) {
    for (const plugin of market.plugins) {
      if (plugin.installed)
        local.set(plugin.id, compactPlugin(plugin, market.name, market.path, plan));
    }
  }
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { plugin } of catalog) {
    if (seen.has(plugin.id)) duplicates.add(plugin.id);
    seen.add(plugin.id);
  }
  const entries = new Map<string, CachedPlugin>();
  const add = (item: Summary, installed: boolean) => {
    const { plugin } = item;
    const id =
      !installed && plugin.remotePluginId && (duplicates.has(plugin.id) || local.has(plugin.id))
        ? remoteKey(item)
        : plugin.id;
    const entry = { ...item, id, installed };
    entries.set(id, entry);
  };
  for (const item of catalog) {
    const copy = local.get(item.plugin.id);
    // Older installed responses may omit the remote id. Only an unambiguous
    // native id is enough evidence then.
    const matches =
      copy !== undefined &&
      (copy.plugin.remotePluginId && item.plugin.remotePluginId
        ? copy.plugin.remotePluginId === item.plugin.remotePluginId
        : !duplicates.has(item.plugin.id));
    add(item, matches);
    if (matches) local.delete(item.plugin.id);
  }
  for (const item of local.values()) add(item, true);
  return entries;
}
type Index = ReturnType<typeof indexPlugins>;
function lookup(index: Index, id: string) {
  const exact = index.get(id);
  if (exact || !id.startsWith("codex:")) return exact;
  // A directory link can outlive the collision, including during installation.
  // Resolve its native id only if the same remote listing still owns it.
  const item = index.get(id.slice(id.indexOf(":", "codex:".length) + 1));
  return item && remoteKey(item) === id ? item : undefined;
}

// Resolve the featured list through the existing index. No second full catalog or
// whole-directory sort on each keystroke. It and the remainder share a cursor.
function* browsePlugins(index: Index, featured: readonly Summary[], preview: boolean) {
  const promoted = new Set<CachedPlugin>();
  for (const listing of featured) {
    const item = lookup(index, remoteKey(listing));
    // The installed copy may have claimed the native ID since the directory read.
    if (item?.plugin === listing.plugin && !item.disabledReason) promoted.add(item);
  }
  yield* promoted;
  if (!preview) {
    for (const item of index.values()) if (!promoted.has(item)) yield item;
  }
}

// Kept with each plugin: preparing the whole store's text again for every search takes longest.
const searchTexts = new WeakMap<Summary["plugin"], ExtensionSearchText>();
const searchText = ({ plugin }: { readonly plugin: Summary["plugin"] }) => {
  let text = searchTexts.get(plugin);
  if (!text) {
    text = {
      name: plugin.interface?.displayName?.trim() || sharedPluginDisplayName(plugin.name),
      description: `${plugin.name} ${plugin.interface?.shortDescription ?? ""}`,
    };
    searchTexts.set(plugin, text);
  }
  return text;
};

/** Of two equal matches, the one this account can add comes first. */
const addableFirst = (left: CachedPlugin, right: CachedPlugin) =>
  Number(Boolean(left.disabledReason)) - Number(Boolean(right.disabledReason));

const encodeKey = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const pluginVersionKey = (item: CachedPlugin) =>
  encodeKey([
    item.marketplace,
    item.plugin.id,
    item.plugin.version,
    item.plugin.localVersion,
    item.plugin.remotePluginId,
    item.plugin.source,
  ]);
/** Where `plugin/read` and `plugin/install` find a plugin: a remote one by its catalog id. */
const pluginLocation = (item: CachedPlugin) =>
  item.marketplacePath
    ? { pluginName: item.plugin.name, marketplacePath: item.marketplacePath }
    : {
        pluginName: item.plugin.remotePluginId ?? item.plugin.name,
        remoteMarketplaceName: item.marketplace,
      };
const storeError = (message: string) => ({ _tag: "CodexStoreError" as const, message });
const fail = (message: string) => Effect.fail(storeError(message));
const keepsConnection = (cause: Cause.Cause<unknown>) =>
  !Cause.hasDies(cause) &&
  !Cause.hasInterrupts(cause) &&
  Option.exists(
    Cause.findErrorOption(cause),
    (error) =>
      Predicate.isTagged(error, "CodexAppServerRequestError") ||
      Predicate.isTagged(error, "CodexStoreError"),
  );

export function codexStoreDisabledReason(plugin: Plugin, plan: string): string | undefined {
  if (plugin.availability === "DISABLED_BY_ADMIN" || plugin.disabledReason === "disabled_by_admin")
    return "Disabled by your administrator";
  if (
    plugin.disabledReason === "plan_not_eligible" ||
    (plugin.eligiblePlanTypes?.length && !plugin.eligiblePlanTypes.includes(plan))
  )
    return plugin.eligiblePlanTypes?.length
      ? `Requires ${plugin.eligiblePlanTypes.join(" or ")}`
      : "Not available on your ChatGPT plan";
  if (plugin.disabledReason === "required_app_unavailable") return "A required app is unavailable";
  if (plugin.installPolicy === "NOT_AVAILABLE") return "Not available for this account";
  return undefined;
}
export function codexAppInstallUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.hostname === "chatgpt.com" &&
      !url.port &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith("/apps/")
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
const toStoreApp = (app: App): ProviderStoreApp => {
  const installUrl = codexAppInstallUrl(app.installUrl);
  return {
    name: app.name,
    connected: app.isAccessible === true,
    enabled: app.isEnabled !== false,
    ...(installUrl ? { installUrl } : {}),
  };
};

export const makeCodexProviderStore = Effect.fn("makeCodexProviderStore")(function* <E>(
  open: (cwd: string | undefined) => Effect.Effect<Client, E, Scope.Scope>,
  icon = makeCodexStoreIcons(),
  pluginCacheRoot?: string,
) {
  const lifetime = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const stateLock = yield* Semaphore.make(1);
  const detailLocks = yield* KeyedLock.make<string>();
  const changes = yield* Effect.acquireRelease(PubSub.unbounded<void>(), PubSub.shutdown);
  const connection = yield* Ref.make<
    { readonly client: Client; readonly scope: Scope.Closeable } | undefined
  >(undefined);
  const activeOperations = yield* Ref.make(0);
  const cache = yield* Ref.make<
    | {
        readonly key: string;
        readonly details: Map<string, CodexSchema.V2PluginDetail>;
        readonly documents: Map<string, string>;
        readonly at: number;
        readonly catalog: readonly Summary[];
        readonly index: Index;
        readonly featured: readonly Summary[];
        readonly installedAt: number;
        readonly complete: boolean;
      }
    | undefined
  >(undefined);
  const pendingAuth = new Map<
    string,
    {
      readonly key: string;
      readonly remotePluginId: Plugin["remotePluginId"];
      readonly apps: ReadonlyArray<CodexSchema.V2AppSummary>;
    }
  >();
  let appsFingerprint = "";
  let accountRevision = 0;
  const changed = storeError("The Codex account changed. Refresh to try again.");
  const accountChanged = () => Effect.fail(changed);
  // Startup can announce the same account while an operation is in flight.
  // Verify the identity before accepting a result that cannot be replayed.
  const verifyAccount = Effect.fn("CodexProviderStore.verifyAccount")(function* (
    client: Client,
    revision: number,
    key: string,
  ) {
    if (revision === accountRevision) return;
    const before = accountRevision;
    const account = (yield* client.request("account/read", { refreshToken: false })).account;
    if (
      before !== accountRevision ||
      account?.type !== "chatgpt" ||
      encodeKey([account.email, account.planType]) !== key
    )
      return yield* accountChanged();
  });
  const readApps = Effect.fn("CodexProviderStore.readApps")(function* (
    client: Client,
    references: ReadonlyArray<{ readonly id: string }>,
    refresh = false,
    includeTools = false,
    given?: CodexSchema.V2AppsInstalledResponse,
  ) {
    const ids = [...new Set(references.map((app) => app.id))];
    if (!ids.length) return [];
    const installed = given ?? (yield* client.request("app/installed", { forceRefresh: refresh }));
    const states = new Map(installed.apps.map((app) => [app.id, app]));
    const apps: Array<App & Pick<CodexSchema.V2ConnectorMetadata, "toolSummaries">> = [];
    for (let offset = 0; offset < ids.length; offset += 100) {
      const page = yield* client.request("app/read", {
        appIds: ids.slice(offset, offset + 100),
        includeTools,
      });
      apps.push(
        ...page.apps.map((app) => ({
          ...app,
          ...(app.iconUrl ? { logoUrl: app.iconUrl } : {}),
          isAccessible: states.has(app.id),
          isEnabled: states.get(app.id)?.enabled ?? true,
        })),
      );
    }
    return apps;
  });
  const projectApps = Effect.fn("CodexProviderStore.projectApps")(function* (
    client: Client,
    references: ReadonlyArray<CodexSchema.V2AppSummary>,
    includeTools = false,
  ) {
    const selected = references.slice(0, 200);
    const apps = new Map(
      (yield* readApps(client, selected, false, includeTools)).map((app) => [app.id, app]),
    );
    return yield* Effect.forEach(
      selected,
      Effect.fn("CodexProviderStore.app")(function* (reference) {
        const app = apps.get(reference.id);
        const url = codexAppInstallUrl(app?.installUrl ?? reference.installUrl);
        const iconUrl =
          resolveBrandIcon(app?.name ?? reference.name) ??
          (yield* icon(app?.logoUrl).pipe(
            Effect.timeoutOption("1 second"),
            Effect.map(Option.getOrUndefined),
          ));
        return {
          id: reference.id,
          name: app?.name ?? reference.name,
          ...(app?.description || reference.description
            ? { description: app?.description ?? reference.description! }
            : {}),
          ...(includeTools && app?.toolSummaries
            ? {
                toolCounts: {
                  read: app.toolSummaries.filter((tool) => tool.isReadOnly === true).length,
                  write: app.toolSummaries.filter((tool) => tool.isReadOnly !== true).length,
                },
                toolSummaries: app.toolSummaries.slice(0, 200).map((tool) => ({
                  name: tool.name.slice(0, 500),
                  ...(tool.title ? { title: tool.title.slice(0, 500) } : {}),
                  description: tool.description.slice(0, 4000),
                  isReadOnly: tool.isReadOnly === true,
                  isEnabled: tool.isEnabled !== false,
                })),
              }
            : {}),
          connected: app?.isAccessible === true,
          enabled: app?.isEnabled !== false,
          ...(iconUrl ? { iconUrl } : {}),
          ...(url ? { installUrl: url } : {}),
        };
      }),
      { concurrency: 4 },
    );
  });
  const getClient = Effect.fn("CodexProviderStore.getClient")(function* () {
    const current = yield* Ref.get(connection);
    if (current) return current.client;
    const scope = yield* Scope.fork(lifetime, "sequential");
    const client = yield* open(undefined).pipe(
      Scope.provide(scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    yield* client.handleServerNotification("app/list/updated", (notification) =>
      Effect.gen(function* () {
        const key = encodeKey(
          notification.data
            .map((app) => [app.id, app.isAccessible, app.isEnabled, app.installUrl])
            .sort(),
        );
        if (key === appsFingerprint) return;
        appsFingerprint = key;
        yield* PubSub.publish(changes, undefined);
      }),
    );
    yield* client.handleServerNotification("account/updated", () =>
      Ref.set(cache, undefined).pipe(
        Effect.andThen(
          Effect.sync(() => {
            accountRevision++;
            pendingAuth.clear();
          }),
        ),
        Effect.andThen(PubSub.publish(changes, undefined)),
        Effect.asVoid,
      ),
    );
    yield* Ref.set(connection, { client, scope });
    return client;
  });
  const withClient = Effect.fn("CodexProviderStore.withClient")(
    function* <A, Err>(run: (client: Client) => Effect.Effect<A, Err>, retryRead = true) {
      const client = yield* lock.withPermits(1)(getClient());
      yield* Ref.update(activeOperations, (count) => count + 1);
      // Ordinary reads can start over on notification. Installs and supplied
      // inventories verify their own account instead of replaying the operation.
      return yield* Effect.suspend(() => {
        if (!retryRead) return run(client);
        const revision = accountRevision;
        return run(client).pipe(
          Effect.filterOrElse(() => revision === accountRevision, accountChanged),
        );
      }).pipe(
        Effect.retry({ times: 1, while: (error) => retryRead && error === changed }),
        Effect.onError((cause) =>
          Effect.gen(function* () {
            // Provider rejections and local validation failures leave the transport healthy.
            if (keepsConnection(cause)) return;
            // One failed or slow operation must not tear down the shared
            // client while other operations are still using it; the last
            // failing operation resets it.
            if ((yield* Ref.get(activeOperations)) > 1) return;
            yield* lock.withPermits(1)(
              Effect.gen(function* () {
                if ((yield* Ref.get(connection))?.client !== client) return;
                const previous = yield* Ref.getAndSet(connection, undefined);
                yield* Ref.set(cache, undefined);
                if (previous) yield* Scope.close(previous.scope, Exit.void);
              }),
            );
          }),
        ),
        Effect.ensuring(Ref.update(activeOperations, (count) => count - 1)),
      );
    },
    // A cold app-server's first catalog reads can take well over 15 seconds
    // in the real server; the budget must outlast them or every retry starts
    // cold again.
    Effect.timeout("35 seconds"),
    Effect.mapError((cause) => ({
      message:
        cause instanceof Error
          ? cause.message
          : typeof cause === "object" &&
              cause !== null &&
              "message" in cause &&
              typeof cause.message === "string"
            ? cause.message
            : "Codex could not finish the store request. Refresh to check its current state.",
    })),
  );
  const state = Effect.fn("CodexProviderStore.state")(function* (
    client: Client,
    refreshed?: { readonly key: string; readonly response: CodexSchema.V2PluginListResponse },
    localOnly = false,
    /** A `plugin/installed` answer the caller just read, used instead of reading it again. */
    given?: CodexSchema.V2PluginInstalledResponse,
  ) {
    return yield* stateLock.withPermits(1)(
      Effect.gen(function* () {
        const revision = accountRevision;
        const account = (yield* client.request("account/read", { refreshToken: false })).account;
        if (account?.type !== "chatgpt") {
          yield* Ref.set(cache, undefined);
          pendingAuth.clear();
          if (refreshed) return yield* accountChanged();
          return undefined;
        }
        const now = yield* Clock.currentTimeMillis;
        const key = encodeKey([account.email, account.planType]);
        let store = yield* Ref.get(cache);
        if (store && (store.key !== key || now - store.at >= 3_600_000)) {
          store = undefined;
          yield* Ref.set(cache, undefined);
          pendingAuth.clear();
        }
        if (refreshed && refreshed.key !== key) return yield* accountChanged();
        // Keep the last complete snapshot until the new installed list also succeeds.
        if (refreshed) store = undefined;
        if (!store || (!localOnly && !store.complete)) {
          const response = localOnly
            ? undefined
            : (refreshed?.response ??
              (yield* client.request("plugin/list", { forceRefetch: false })));
          if (response?.marketplaceLoadErrors?.length)
            return yield* fail("Codex could not read all its marketplaces.");
          const catalog: Summary[] = [];
          // Preserve Codex's order. A native ID shared by several publishers
          // does not say which listing Codex featured.
          const highlights = new Map<string, Summary | null | undefined>();
          for (const id of response?.featuredPluginIds ?? []) highlights.set(id, undefined);
          for (const market of response?.marketplaces ?? []) {
            for (const plugin of market.plugins) {
              const listing = compactPlugin(plugin, market.name, market.path, account.planType);
              catalog.push(listing);
              if (highlights.has(plugin.id))
                highlights.set(plugin.id, highlights.get(plugin.id) === undefined ? listing : null);
            }
          }
          store = {
            key,
            details: store?.details ?? new Map(),
            documents: store?.documents ?? new Map(),
            at: now,
            catalog,
            index: new Map(),
            featured: [...highlights.values()].filter((listing) => listing != null),
            installedAt: -Infinity,
            complete: !localOnly,
          };
        }
        if (given || now - store.installedAt >= 30_000) {
          const installed = given ?? (yield* client.request("plugin/installed", {}));
          if (installed.marketplaceLoadErrors?.length)
            return yield* fail("Codex did not list all installed plugins.");
          store = {
            ...store,
            index: indexPlugins(store.catalog, installed, account.planType),
            installedAt: now,
          };
        }
        // A notification can invalidate the account while plugin/list is in flight.
        if (revision !== accountRevision) {
          yield* verifyAccount(client, revision, key);
          // Leave invalidated caches empty for the next ordinary read.
          if (!refreshed) return store;
        }
        yield* Ref.set(cache, store);
        return store;
      }),
    );
  });
  // Forced remote downloads can take minutes and occupy the entire Codex process.
  // Share only the in-flight download. Keep the browsing client and state lock free
  // until a complete replacement is available for the same account.
  const refreshCatalog = yield* Effect.cachedWithTTL(
    Effect.gen(function* () {
      const client = yield* open(undefined);
      const account = (yield* client.request("account/read", { refreshToken: false })).account;
      if (account?.type !== "chatgpt") return;
      const key = encodeKey([account.email, account.planType]);
      const response = yield* client.request("plugin/list", { forceRefetch: true });
      if (response.marketplaceLoadErrors?.length)
        return yield* fail("Codex could not read all its marketplaces.");
      // state compares the download's key with the browsing client's live account.
      yield* withClient((shared) => state(shared, { key, response }).pipe(Effect.asVoid), false);
    }).pipe(
      Effect.scoped,
      Effect.timeout("3 minutes"),
      Effect.mapError(() => storeError("Codex could not refresh its store.")),
    ),
    0,
  );
  const readDetail = Effect.fn("CodexProviderStore.readDetail")(function* (
    client: Client,
    item: CachedPlugin,
    generation: Map<string, CodexSchema.V2PluginDetail>,
  ) {
    const versionKey = encodeKey([
      pluginVersionKey(item),
      item.plugin.enabled,
      item.plugin.installed,
    ]);
    return yield* detailLocks.withLock(
      versionKey,
      Effect.gen(function* () {
        const cached = generation.get(versionKey);
        if (cached) return cached;
        const detail = (yield* client.request("plugin/read", pluginLocation(item))).plugin;
        if (generation.size >= 256) generation.delete(generation.keys().next().value!);
        generation.set(versionKey, detail);
        return detail;
      }),
    );
  });
  const project = Effect.fn("CodexProviderStore.project")(function* (
    item: CachedPlugin,
    fetchIcon = true,
  ) {
    const plugin = item.plugin;
    const info = plugin.interface;
    const root = plugin.source.type === "local" ? plugin.source.path : undefined;
    // The timeout fallback skips I/O but still has every bundled tile.
    const bundledIcon =
      (item.marketplace === "openai-curated-remote" && plugin.remotePluginId
        ? resolveCodexPluginIcon(plugin.remotePluginId)
        : undefined) ??
      resolveBrandIcon(info?.displayName ?? "") ??
      resolveBrandIcon(plugin.name);
    const localIcon =
      !bundledIcon && root && (info?.logo || info?.composerIcon) && fetchIcon
        ? yield* tryLocalPluginRead(() =>
            readContainedPluginIcon(root, (info?.logo || info?.composerIcon)!),
          ).pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
    const iconUrl =
      bundledIcon ??
      localIcon ??
      (fetchIcon
        ? yield* icon(info?.logoUrl).pipe(
            Effect.timeoutOption("1 second"),
            Effect.map(Option.getOrUndefined),
          )
        : undefined);
    const { disabledReason, installed } = item;
    return {
      id: item.id,
      name: plugin.name,
      marketplace: item.marketplace,
      displayName: info?.displayName?.trim() || sharedPluginDisplayName(plugin.name),
      description: info?.shortDescription?.trim() || info?.longDescription?.trim() || "",
      kind: "codex",
      ...(info?.category ? { category: info.category } : {}),
      installed,
      includes: [],
      apps: [],
      authPolicy: plugin.authPolicy,
      ...(plugin.version ? { version: plugin.version } : {}),
      ...(info?.developerName ? { publisher: info.developerName } : {}),
      ...(info?.websiteUrl ? { website: info.websiteUrl } : {}),
      ...(iconUrl ? { iconUrl } : {}),
      ...(disabledReason ? { disabledReason } : {}),
    } satisfies ProviderStoreEntry;
  });
  const searchPage: NonNullable<ProviderPluginActions["store"]>["search"] = (input) =>
    withClient(
      Effect.fn("CodexProviderStore.search")(function* (client: Client) {
        const current = yield* state(client);
        if (!current)
          return {
            entries: [],
            total: 0,
            message: "Sign in to Codex with ChatGPT to browse its apps.",
          };
        const terms = extensionSearchTerms(input.query ?? "");
        const shown = categoriesForClient(input.knownCategories);
        const cursor = input.cursor ? Number(input.cursor) : 0;
        if (!Number.isSafeInteger(cursor) || cursor < 0)
          return yield* fail("Invalid store cursor.");
        const limit = Math.min(input.limit ?? 30, 50);
        const page: CachedPlugin[] = [];
        let total = 0;
        // Featured plugins lead both, so they also come first among equal matches.
        const browsing = terms.length === 0;
        const listings = rankExtensions(
          browsePlugins(current.index, current.featured, browsing && input.preview === true),
          terms,
          searchText,
          // Many plugins are named for a common search; OpenAI's own order orders equal words.
          { tie: addableFirst, names: "exact" },
        );
        for (const item of listings) {
          const { plugin } = item;
          if (input.preview && item.installed) continue;
          if (
            input.category &&
            !shown(storeCategories(plugin.name, plugin.interface?.category ?? undefined)).some(
              (category) => category === input.category,
            )
          )
            continue;
          if (total >= cursor && page.length < limit) page.push(item);
          total++;
        }
        return {
          entries: yield* Effect.forEach(page, (item) => project(item), { concurrency: 4 }).pipe(
            Effect.timeoutOption("5 seconds"),
            Effect.flatMap(
              Option.match({
                onSome: Effect.succeed,
                onNone: () => Effect.forEach(page, (item) => project(item, false)),
              }),
            ),
          ),
          total,
          ...(browsing && current.featured.some((listing) => listing.plugin === page[0]?.plugin)
            ? { order: "featured" as const }
            : {}),
          ...(cursor + limit < total ? { nextCursor: String(cursor + limit) } : {}),
        };
      }),
    );
  const search: NonNullable<ProviderPluginActions["store"]>["search"] = (input) =>
    input.refresh ? refreshCatalog.pipe(Effect.andThen(searchPage(input))) : searchPage(input);
  const entry: NonNullable<ProviderPluginActions["store"]>["entry"] = (id) =>
    withClient(
      Effect.fn("CodexProviderStore.entry")(function* (client: Client) {
        const findEntry = (index: Index | undefined) => {
          if (!index) return undefined;
          const exact = lookup(index, id);
          if (exact) return exact;
          let named: CachedPlugin | undefined;
          for (const candidate of index.values()) {
            if (candidate.plugin.name !== id) continue;
            if (named) return undefined;
            named = candidate;
          }
          return named;
        };
        let current = yield* state(client, undefined, true);
        let item = findEntry(current?.index);
        if (!item) {
          current = yield* state(client);
          item = findEntry(current?.index);
        }
        if (!current || !item) return yield* fail("This Codex plugin is no longer available.");
        const detail = yield* readDetail(client, item, current.details);
        const pending = pendingAuth.get(item.plugin.id);
        const pendingApps =
          item.installed &&
          pending?.key === current.key &&
          (!item.plugin.remotePluginId || item.plugin.remotePluginId === pending.remotePluginId)
            ? pending.apps
            : [];
        const references = new Map([...detail.apps, ...pendingApps].map((app) => [app.id, app]));
        const summary = yield* project(item);
        return {
          ...summary,
          tagline: summary.description,
          description: detail.description ?? summary.description,
          includes: [
            ...detail.skills.map((skill) => `Skill: ${skill.name}`),
            ...detail.mcpServers.map((server) => `MCP server: ${server}`),
            ...(detail.hooks.length ? ["Hooks"] : []),
          ],
          apps: yield* projectApps(client, [...references.values()]),
        };
      }),
    );
  const install: NonNullable<ProviderPluginActions["store"]>["install"] = (id) =>
    withClient(
      Effect.fn("CodexProviderStore.install")(function* (client: Client) {
        const revision = accountRevision;
        const current = yield* state(client);
        const item = current && lookup(current.index, id);
        if (!current || !item) return yield* fail("This Codex plugin is no longer available.");
        const reason = item.disabledReason;
        if (reason) return yield* fail(reason);
        yield* verifyAccount(client, revision, current.key);
        const installing = accountRevision;
        const response = yield* client.request("plugin/install", pluginLocation(item));
        yield* verifyAccount(client, installing, current.key);
        yield* Ref.set(cache, undefined);
        pendingAuth.set(item.plugin.id, {
          key: current.key,
          remotePluginId: item.plugin.remotePluginId,
          apps: response.appsNeedingAuth,
        });
        yield* PubSub.publish(changes, undefined);
        return {
          authPolicy: response.authPolicy,
          appsNeedingAuth: response.appsNeedingAuth.map((app): ProviderStoreApp => {
            const url = codexAppInstallUrl(app.installUrl);
            return {
              name: app.name,
              connected: false,
              enabled: true,
              ...(url ? { installUrl: url } : {}),
            };
          }),
        };
      }),
      false,
    );
  const detailFor = Effect.fn("CodexProviderStore.detailFor")(function* (
    client: Client,
    id: string,
  ) {
    const cached = yield* Ref.get(cache);
    const cachedItem = cached && lookup(cached.index, id);
    if (cached && cachedItem)
      return {
        detail: yield* readDetail(client, cachedItem, cached.details),
        item: cachedItem,
        installed: cachedItem.installed,
        documents: cached.documents,
      };
    let current = yield* state(client, undefined, true);
    let item = current && lookup(current.index, id);
    if (!item) {
      current = yield* state(client);
      item = current && lookup(current.index, id);
    }
    if (!current || !item) return yield* fail("This plugin is no longer available.");
    const detail = yield* readDetail(client, item, current.details);
    return {
      detail,
      item,
      installed: item.installed,
      documents: current.documents,
    };
  });
  const skillRoot = (detail: CodexSchema.V2PluginDetail, file: string) => {
    const source = detail.summary?.source;
    const root =
      source && (source.type === "local" || source.type === "git")
        ? (source.path ?? undefined)
        : undefined;
    return tryLocalPluginRead(() => codexSkillRoot(root, pluginCacheRoot, file)).pipe(
      Effect.orElseSucceed(() => undefined),
    );
  };
  const localKeyRoot = Effect.fn("CodexProviderStore.localKeyRoot")(function* (
    detail: CodexSchema.V2PluginDetail,
    item: CachedPlugin,
    installed: boolean,
  ) {
    if (!installed) return undefined;
    const source = detail.summary?.source ?? item.plugin.source;
    if ((source.type === "local" || source.type === "git") && source.path) return source.path;
    for (const skill of detail.skills.slice(0, 200)) {
      const root = skill.path ? yield* skillRoot(detail, skill.path) : undefined;
      if (root) return root;
    }
    return undefined;
  });
  const contents = (id: string) =>
    withClient(
      Effect.fn("CodexProviderStore.contents")(function* (client: Client) {
        const { detail, item, installed } = yield* detailFor(client, id);
        const root = yield* localKeyRoot(detail, item, installed);
        const requiredKeys =
          installed && root
            ? yield* tryLocalPluginRead(() => readLocalPluginRequiredKeys(root)).pipe(
                Effect.orElseSucceed(() => undefined),
              )
            : undefined;
        // Codex's own reply says nothing of the folder's format, and Add to Scient needs it.
        const agentPlugin =
          installed && root
            ? yield* tryLocalPluginRead(() => readLocalPluginContents(root)).pipe(
                Effect.map((local) => local.agentPlugin),
                Effect.orElseSucceed(() => undefined),
              )
            : undefined;
        return {
          ...(requiredKeys === undefined ? {} : { requiredKeys }),
          ...(agentPlugin === undefined ? {} : { agentPlugin }),
          apps: yield* projectApps(client, detail.apps, true),
          mcpServers: detail.mcpServers.slice(0, 200).map((name) => ({ name })),
          skills: yield* Effect.forEach(
            detail.skills.slice(0, 200),
            Effect.fn("CodexProviderStore.skillSummary")(function* (skill) {
              const root = skill.path ? yield* skillRoot(detail, skill.path) : undefined;
              return {
                id: skill.name,
                name: skill.name,
                displayName:
                  skill.interface?.displayName?.trim() ||
                  sharedPluginDisplayName(skill.name.split(":").at(-1) ?? skill.name),
                ...(skill.path ? { path: skill.path } : {}),
                description:
                  skill.interface?.shortDescription ??
                  skill.shortDescription ??
                  skill.description ??
                  "",
                enabled: installed && detail.summary?.enabled !== false && skill.enabled !== false,
                documentAvailable: root !== undefined || Boolean(item.plugin.remotePluginId),
              };
            }),
          ),
          hooks: detail.hooks.slice(0, 200).map((hook) => hook.eventName),
          commands: [],
          agents: [],
        } satisfies ExtensionPluginContents;
      }),
    );
  const skillDocument = (id: string, skillId: string) =>
    withClient(
      Effect.fn("CodexProviderStore.skillDocument")(function* (client: Client) {
        const { detail, item, documents } = yield* detailFor(client, id);
        const skill = detail.skills.slice(0, 200).find((skill) => skill.name === skillId);
        const documentKey = encodeKey([pluginVersionKey(item), skillId]);
        const cached = documents.get(documentKey);
        if (cached !== undefined) return { instructions: cached };
        const root = skill?.path ? yield* skillRoot(detail, skill.path) : undefined;
        if (!skill) return yield* fail("This skill is no longer available.");
        const remotePluginId = item.plugin.remotePluginId;
        const text =
          root && skill.path
            ? yield* tryLocalPluginRead(() => readContainedPluginText(root, skill.path!)).pipe(
                Effect.mapError(() =>
                  storeError("This skill must stay within its plugin and be at most 256 KB."),
                ),
              )
            : remotePluginId
              ? (yield* client.request("plugin/skill/read", {
                  remoteMarketplaceName: item.marketplace,
                  remotePluginId,
                  skillName: skill.name,
                })).contents
              : undefined;
        if (text == null) return yield* fail("Install this plugin to read its skill documents.");
        if (new TextEncoder().encode(text).length > 256 * 1024)
          return yield* fail("This skill must be at most 256 KB.");
        const instructions = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim();
        if (documents.size >= 128) documents.delete(documents.keys().next().value!);
        documents.set(documentKey, instructions);
        return { instructions };
      }),
    );
  const enrichInstalled = (
    plugins: ReadonlyArray<ServerProviderPlugin>,
    refresh = false,
    installed?: CodexSchema.V2PluginInstalledResponse,
  ) =>
    withClient(
      Effect.fn("CodexProviderStore.enrichInstalled")(function* (client: Client) {
        const revision = accountRevision;
        const cached = yield* Ref.get(cache);
        if (cached && !installed) yield* Ref.set(cache, { ...cached, installedAt: -Infinity });
        const current = yield* state(client, undefined, true, installed);
        if (!current) return plugins;
        const references = yield* Effect.forEach(
          plugins,
          Effect.fn("CodexProviderStore.installedApps")(function* (plugin) {
            const item = current.index.get(plugin.id);
            if (!item) return [];
            // One plugin the catalog no longer has must not hide every other plugin's apps.
            return yield* readDetail(client, item, current.details).pipe(
              Effect.map((detail) => detail.apps),
              Effect.orElseSucceed(() => []),
            );
          }),
          // Each uncached plugin requires a separate RPC. Preserve input order for the app join.
          { concurrency: 4 },
        );
        const apps = yield* readApps(client, references.flat(), refresh);
        yield* verifyAccount(client, revision, current.key);
        return plugins.map((plugin, index) => ({
          ...plugin,
          apps: apps
            .filter((app) => references[index]?.some((reference) => reference.id === app.id))
            .map((app): ProviderStoreApp => ({ id: app.id, ...toStoreApp(app) })),
        }));
      }),
      false,
    );
  /**
   * The ChatGPT apps Codex's own ChatGPT account has connected, whatever plugin brought them:
   * Codex reaches every one of them, not only its plugins' apps. ChatGPT's own
   * `connector_openai_*` features are left out, as Scient Agent leaves them out.
   */
  const accountApps = (refresh = false) =>
    withClient(
      Effect.fn("CodexProviderStore.accountApps")(function* (client: Client) {
        const installed = yield* client.request("app/installed", { forceRefresh: refresh });
        const references = installed.apps.filter((app) => !app.id.startsWith("connector_openai_"));
        const apps = yield* readApps(client, references, refresh, false, installed);
        return apps.map((app): ServerProviderMcpServer => ({
          name: app.name,
          scope: "chatgpt",
          status: app.isEnabled === false ? "disabled" : "connected",
          signedIn: true,
          ...(codexAppInstallUrl(app.installUrl)
            ? { connectUrl: codexAppInstallUrl(app.installUrl) }
            : {}),
        }));
      }),
    );
  return {
    contents,
    skillDocument,
    search,
    refreshCatalog: () => refreshCatalog,
    entry,
    install,
    changes: Stream.fromPubSub(changes),
    enrichInstalled,
    accountApps,
  };
});
