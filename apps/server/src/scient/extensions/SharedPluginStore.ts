import type {
  ExtensionPluginContents,
  ProviderStoreEntry,
  ProviderStorePage,
  ProviderStoreSearchInput,
} from "@t3tools/contracts/scient/extensions";
import type { ServerProviderPlugin } from "@t3tools/contracts/server";
import { storeCategories } from "@t3tools/contracts/scient/extensions";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Hash from "effect/Hash";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { ProviderPluginActions } from "../../provider/ScientProviderInstanceSeams.ts";
import {
  readContainedPluginIcon,
  readLocalPluginContents,
  readLocalPluginSkill,
} from "./LocalPluginContents.ts";
import { readBoundedBody } from "./MarketplaceBody.ts";
import { resolveBrandIcon } from "./BrandIcons.ts";
import { readPluginJson, tryLocalPluginRead } from "./LocalPluginFiles.ts";
import { categoriesForClient } from "./discover/clientCategories.ts";
import { extensionSearchTerms, rankExtensions } from "@t3tools/shared/scientExtensionSearch";

const Name = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,62}[a-zA-Z0-9])?$/),
);
const Known = Schema.Record(
  Name,
  Schema.Struct({
    installLocation: Schema.String,
    source: Schema.optional(
      Schema.Struct({
        source: Schema.String,
        repo: Schema.optional(Schema.String),
        url: Schema.optional(Schema.String),
        path: Schema.optional(Schema.String),
      }),
    ),
  }),
);
const AgentMarkets = Schema.Struct({
  version: Schema.Literal(1),
  marketplaces: Schema.Array(
    Schema.Struct({ name: Name, catalogPath: Schema.String, sourceUri: Schema.String }),
  ),
});
const Catalog = Schema.Struct({
  name: Name,
  metadata: Schema.optional(Schema.Struct({ pluginRoot: Schema.optional(Schema.String) })),
  plugins: Schema.Array(Schema.Unknown),
});
const Plugin = Schema.Struct({
  category: Schema.optional(Schema.String),
  name: Name,
  source: Schema.Union([
    Schema.String,
    Schema.Struct({
      source: Schema.String,
      repo: Schema.optional(Schema.String),
      url: Schema.optional(Schema.String),
    }),
  ]),
  displayName: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  homepage: Schema.optional(Schema.String),
  mcpServers: Schema.optional(Schema.Unknown),
  skills: Schema.optional(Schema.Unknown),
  commands: Schema.optional(Schema.Unknown),
  author: Schema.optional(Schema.Struct({ name: Schema.String })),
  logo: Schema.optional(Schema.String),
});
const Review = Schema.Struct({
  name: Schema.String,
  id: Schema.optional(Schema.String),
  source: Schema.optional(
    Schema.Struct({
      repository: Schema.optional(
        Schema.Struct({ url: Schema.String, path: Schema.optional(Schema.String) }),
      ),
    }),
  ),
  checks: Schema.optional(
    Schema.Struct({
      review: Schema.optional(
        Schema.Struct({
          state: Schema.String,
          by: Schema.optional(Schema.Struct({ type: Schema.String })),
        }),
      ),
    }),
  ),
});
const Reviews = Schema.Struct({ listings: Schema.Array(Schema.Unknown) });
const decodeReview = Schema.decodeUnknownOption(Review);
const decodeKnown = Schema.decodeUnknownEffect(Known);
const decodeMarkets = Schema.decodeUnknownEffect(AgentMarkets);
const decodeCatalog = Schema.decodeUnknownEffect(Catalog);
const decodePlugin = Schema.decodeUnknownOption(Plugin);
const decodeReviews = Schema.decodeUnknownEffect(Reviews);
const decodeInstalledPath = Schema.decodeUnknownOption(
  Schema.Struct({ name: Schema.String, path: Schema.String }),
);
const decodeRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));
const OFFICIAL = "claude-plugins-official";
const OFFICIAL_CLAUDE_STORE = "anthropics/claude-plugins-official";

const marketplaceRepo = (value: string) =>
  value
    .replace(/^https:\/\/github\.com\//, "")
    .replace(/^git@github\.com:/, "")
    .replace(/\.git\/?$/, "")
    .replace(/\/$/, "");

const officialListing = ({ entry, uri }: { entry: ProviderStoreEntry; uri: string }) =>
  entry.marketplace === OFFICIAL && marketplaceRepo(uri).toLowerCase() === OFFICIAL_CLAUDE_STORE;

// Only the public, aggregate counts influence ordering. The local manifest
// remains authoritative for every listing, including its source and contents.
const statsUrl =
  "https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/plugin-stats/plugin-details.json";
const decodeStats = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      plugins: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
);
const decodeCount = Schema.decodeUnknownOption(
  Schema.Struct({ unique_installs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
);
const readInstallCounts = Effect.fn("SharedPluginStore.readInstallCounts")(function* (
  http: HttpClient.HttpClient,
) {
  const response = yield* http.get(statsUrl).pipe(
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(FetchHttpClient.RequestInit, {
      redirect: "error",
      credentials: "omit",
    }),
  );
  if (response.status !== 200) return yield* Effect.fail("unavailable" as const);
  const body = yield* readBoundedBody(response.stream, 2 * 1024 * 1024);
  const text = body.toString("utf8");
  const { plugins } = yield* decodeStats(text);
  const counts = new Map<string, number>();
  for (const [id, raw] of Object.entries(plugins)) {
    const count = decodeCount(raw);
    if (Option.isSome(count)) counts.set(id, count.value.unique_installs);
  }
  if (!counts.size) return yield* Effect.fail("empty" as const);
  return { version: Hash.string(text).toString(36), counts };
});

const pluginNameKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const BRANDS: Readonly<Record<string, string>> = {
  duckdb: "DuckDB",
  huggingface: "Hugging Face",
  fiftyone: "FiftyOne",
  mlflow: "MLflow",
  bigquery: "BigQuery",
  github: "GitHub",
  gitlab: "GitLab",
  slack: "Slack",
  notion: "Notion",
  figma: "Figma",
  linear: "Linear",
  sentry: "Sentry",
  vercel: "Vercel",
  supabase: "Supabase",
  playwright: "Playwright",
  context7: "Context7",
  adobe: "Adobe",
  atlassian: "Atlassian",
  stripe: "Stripe",
  google: "Google",
  microsoft: "Microsoft",
  salesforce: "Salesforce",
  openai: "OpenAI",
  anthropic: "Anthropic",
};
export function sharedPluginDisplayName(slug: string): string {
  return slug
    .split(/[-_]+/)
    .map(
      (part) =>
        BRANDS[part.toLowerCase()] ??
        (/^(api|ai|mcp|sql|pdf|csv|html|css|sdk|ui|ux|aws)$/i.test(part)
          ? part.toUpperCase()
          : part.charAt(0).toUpperCase() + part.slice(1)),
    )
    .join(" ");
}
function sharedPluginIcon(
  name: string,
  logo: string | undefined,
  marketplace: string,
  author: string | undefined,
) {
  return (
    resolveBrandIcon(name) ??
    logo ??
    (marketplace === OFFICIAL && author?.trim().toLowerCase() === "anthropic"
      ? resolveBrandIcon("Claude")
      : undefined)
  );
}

function inlinePluginContents(plugin: typeof Plugin.Type): ExtensionPluginContents {
  const names = (value: unknown): string[] => {
    if (Array.isArray(value))
      return value.slice(0, 200).flatMap((item) => {
        if (typeof item === "string") {
          const name = item.split(/[\\/]/).filter(Boolean).at(-1)?.replace(/\.md$/i, "").trim();
          return name ? [name] : [];
        }
        const parsed = decodeRecord(item);
        return parsed._tag === "Some" &&
          typeof parsed.value.name === "string" &&
          parsed.value.name.trim()
          ? [parsed.value.name.trim()]
          : [];
      });
    const record = decodeRecord(value);
    return record._tag === "Some"
      ? Object.keys(record.value)
          .filter((name) => name.trim())
          .slice(0, 200)
      : [];
  };
  return {
    deferred: true,
    apps: [],
    agents: [],
    mcpServers: names(plugin.mcpServers).map((name) => ({ name })),
    skills: names(plugin.skills).map((name) => ({
      id: name,
      name,
      description: "",
      enabled: false,
      documentAvailable: false,
    })),
    commands: names(plugin.commands),
  };
}

export const makeSharedPluginStore = Effect.fn("makeSharedPluginStore")(function* (options: {
  readonly kind: "claude" | "scient";
  readonly claudeHome: string;
  readonly agentRoot?: string;
  readonly run: (
    args: ReadonlyArray<string>,
  ) => Effect.Effect<string, { readonly message: string }>;
  readonly installed: () => ReturnType<ProviderPluginActions["listPlugins"]>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  // Keep recent rankings for windows already paging through an older directory.
  // A numeric cursor alone means that the first page used manifest order.
  const snapshots = new Map<string, ReadonlyMap<string, number>>();
  let latest: string | undefined;
  const counts = yield* Cache.makeWith(
    (_key: string) =>
      readInstallCounts(http).pipe(
        Effect.timeout("3 seconds"),
        Effect.map(({ version, counts }) => {
          snapshots.delete(version);
          snapshots.set(version, counts);
          if (snapshots.size > 4) snapshots.delete(snapshots.keys().next().value!);
          latest = version;
          return version;
        }),
      ),
    { capacity: 1, timeToLive: (exit) => (Exit.isSuccess(exit) ? "1 hour" : "30 seconds") },
  );
  const optionalJson = Effect.fn("SharedPluginStore.optionalJson")(function* (file: string) {
    return (yield* fs.exists(file)) ? yield* readPluginJson(file) : undefined;
  });
  const knownFile = path.join(options.claudeHome, "plugins", "known_marketplaces.json");
  const reviewsFile = path.join(options.claudeHome, "plugins", "plugin-directory-cache-v2.json");
  const agentMarketsFile = options.agentRoot
    ? path.join(options.agentRoot, "marketplaces.json")
    : undefined;
  const readReviews = () =>
    optionalJson(reviewsFile).pipe(
      Effect.flatMap((raw) =>
        raw === undefined
          ? Effect.succeed([])
          : decodeReviews(raw).pipe(
              Effect.map((value) =>
                value.listings.flatMap((entry) => {
                  const parsed = decodeReview(entry);
                  return parsed._tag === "Some" ? [parsed.value] : [];
                }),
              ),
            ),
      ),
      Effect.orElseSucceed(() => []),
    );
  const sources = Effect.fn("SharedPluginStore.sources")(function* () {
    const knownRaw = yield* optionalJson(knownFile);
    const known = knownRaw === undefined ? {} : yield* decodeKnown(knownRaw);
    const roots = Object.entries(known)
      .filter(([name]) => options.kind === "claude" || name === OFFICIAL)
      .slice(0, 64)
      .map(([name, entry]) => ({
        name,
        root: entry.installLocation,
        catalog: path.join(entry.installLocation, ".claude-plugin", "marketplace.json"),
        repo: entry.source?.repo ? `https://github.com/${entry.source.repo}` : undefined,
        configured: options.kind === "claude",
        uri: entry.source?.repo ?? entry.source?.url ?? entry.source?.path ?? entry.installLocation,
      }));
    if (options.agentRoot) {
      const raw = yield* optionalJson(path.join(options.agentRoot, "marketplaces.json"));
      const registry = raw === undefined ? { marketplaces: [] } : yield* decodeMarkets(raw);
      for (const entry of registry.marketplaces.slice(0, 64)) {
        const root = [".claude-plugin", ".omp-plugin"].includes(
          path.basename(path.dirname(entry.catalogPath)),
        )
          ? path.dirname(path.dirname(entry.catalogPath))
          : path.dirname(entry.catalogPath);
        const existing = roots.findIndex((item) => item.name === entry.name);
        const source = {
          name: entry.name,
          root,
          catalog: entry.catalogPath,
          repo: entry.sourceUri.startsWith("https://")
            ? entry.sourceUri
            : `https://github.com/${entry.sourceUri}`,
          configured: true,
          uri: entry.sourceUri,
        };
        if (existing >= 0) roots[existing] = source;
        else roots.push(source);
      }
    }
    return roots;
  });
  type Sources = Effect.Success<ReturnType<typeof sources>>;
  const build = Effect.fn("SharedPluginStore.build")(function* (
    roots: Sources,
    native: ReadonlyArray<ServerProviderPlugin>,
  ) {
    const reviews = yield* readReviews();
    const reviewsByName = new Map<string, typeof Review.Type>();
    for (const review of reviews) {
      const key = pluginNameKey(review.name);
      if (!reviewsByName.has(key)) reviewsByName.set(key, review);
    }
    const installed = new Set(native.map((item) => item.name));
    const installedPaths = new Map(
      native.flatMap((item): Array<readonly [string, string]> => {
        const parsed = decodeInstalledPath(item);
        return parsed._tag === "Some" && path.isAbsolute(parsed.value.path)
          ? [[parsed.value.name, parsed.value.path]]
          : [];
      }),
    );
    const entries: Array<{
      entry: ProviderStoreEntry;
      root: string;
      pluginDir?: string;
      repo?: string;
      uri: string;
      relative?: string | undefined;
      logoFile?: string | undefined;
      inline: ExtensionPluginContents;
    }> = [];
    const sourceFailures: string[] = [];
    for (const source of roots) {
      const result = yield* optionalJson(source.catalog).pipe(
        Effect.flatMap((raw) =>
          raw === undefined ? Effect.fail({ message: "Catalog missing" }) : decodeCatalog(raw),
        ),
        Effect.result,
      );
      if (result._tag === "Failure") {
        sourceFailures.push(source.name);
        continue;
      }
      const catalog = result.success;
      if (catalog.name !== source.name) continue;
      if (catalog.plugins.length > 10_000 || entries.length + catalog.plugins.length > 20_000)
        return yield* Effect.fail({ message: "The shared store exceeded its entry limit." });
      for (const rawPlugin of catalog.plugins.slice(0, 10_000)) {
        const parsed = decodePlugin(rawPlugin);
        if (parsed._tag === "None") continue;
        const plugin = parsed.value;
        const id = `${plugin.name}@${source.name}`;
        const relative =
          typeof plugin.source === "string" && plugin.source.startsWith("./")
            ? path.join(catalog.metadata?.pluginRoot ?? "", plugin.source)
            : undefined;
        const candidate = relative === undefined ? undefined : path.resolve(source.root, relative);
        const relativeDir =
          candidate &&
          (candidate === path.resolve(source.root) ||
            candidate.startsWith(`${path.resolve(source.root)}${path.sep}`))
            ? candidate
            : undefined;
        const pluginDir = relativeDir ?? installedPaths.get(id);
        const pluginRoot = relativeDir ? source.root : (installedPaths.get(id) ?? source.root);
        const repo =
          typeof plugin.source === "string"
            ? source.repo
            : plugin.source.repo
              ? `https://github.com/${plugin.source.repo}`
              : plugin.source.url;
        const directory = reviewsByName.get(pluginNameKey(plugin.name));
        // The plugin's own logo is read later, only for entries a caller returns (`withIcon`).
        const iconUrl = sharedPluginIcon(plugin.name, undefined, source.name, plugin.author?.name);
        const logoFile =
          plugin.logo && pluginDir && !resolveBrandIcon(plugin.name)
            ? path.resolve(pluginDir, plugin.logo)
            : undefined;
        entries.push({
          inline: inlinePluginContents(plugin),
          root: pluginRoot,
          logoFile,
          uri: source.uri,
          ...(pluginDir ? { pluginDir, relative } : {}),
          ...(repo ? { repo } : {}),
          entry: {
            id,
            name: plugin.name,
            ...(plugin.category ? { category: plugin.category } : {}),
            marketplace: source.name,
            displayName:
              plugin.displayName?.trim() ||
              (directory?.name.includes(" ")
                ? directory.name
                : sharedPluginDisplayName(directory?.name ?? plugin.name)),
            description: plugin.description ?? "",
            kind: "shared",
            installed: installed.has(id),
            includes: [],
            apps: [],
            ...(iconUrl ? { iconUrl } : {}),
            ...(plugin.version ? { version: plugin.version } : {}),
            ...(plugin.author?.name ? { publisher: plugin.author.name } : {}),
            ...(plugin.homepage ? { website: plugin.homepage } : {}),
            ...(!source.configured
              ? { disabledReason: "Add Claude Code's store to Scient Agent first." }
              : typeof plugin.source !== "string" && plugin.source.source === "npm"
                ? { disabledReason: "This agent does not support npm marketplace sources yet." }
                : {}),
          },
        });
      }
    }
    return {
      entries,
      reviews,
      sourceFailures,
      officialStoreConfigured: roots.some(
        (source) => source.name === OFFICIAL && source.configured,
      ),
      canAddOfficialStore:
        options.kind === "scient" &&
        !roots.some((source) => source.name === OFFICIAL && source.configured),
      /** Logos read for this listing, by file. */
      icons: new Map<string, string | undefined>(),
    };
  });
  /** Each file's change time and size, so a listing is rebuilt only when one of them changed. */
  const stamp = Effect.fn("SharedPluginStore.stamp")(function* (files: ReadonlyArray<string>) {
    const stamps = yield* Effect.forEach(
      files,
      (file) =>
        fs.stat(file).pipe(
          Effect.map((info) => `${Option.getOrUndefined(info.mtime)?.getTime()}:${info.size}`),
          Effect.orElseSucceed(() => "missing"),
        ),
      { concurrency: "unbounded" },
    );
    // NUL separates fields: no path contains it.
    return files.map((file, index) => `${file}\0${stamps[index]}`).join("\n");
  });
  const configFiles = [knownFile, reviewsFile, ...(agentMarketsFile ? [agentMarketsFile] : [])];
  const built = yield* Ref.make<
    | {
        readonly key: string;
        readonly configKey: string;
        readonly roots: Sources;
        readonly value: Effect.Success<ReturnType<typeof build>>;
      }
    | undefined
  >(undefined);
  const buildLock = yield* Semaphore.make(1);
  /**
   * The listing for the current configuration, catalogs and installed plugins. Files are stamped
   * before they are read, so a change during a build only makes the next call rebuild.
   */
  const listing = Effect.fn("SharedPluginStore.listing")(function* () {
    const configKey = yield* stamp(configFiles);
    const last = yield* Ref.get(built);
    const roots = last?.configKey === configKey ? last.roots : yield* sources();
    const native = (yield* options.installed()).plugins;
    // Only membership and folders reach the listing.
    const installedKey = native
      .map((item) => {
        const parsed = decodeInstalledPath(item);
        return `${item.name}\0${parsed._tag === "Some" ? parsed.value.path : ""}`;
      })
      .join("\n");
    const catalogKey = yield* stamp(roots.map((source) => source.catalog));
    const key = [configKey, catalogKey, installedKey].join("\0\0");
    // Concurrent searches share one build.
    return yield* buildLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(built);
        if (current?.key === key) return current.value;
        const value = yield* build(roots, native);
        yield* Ref.set(built, { key, configKey, roots, value });
        return value;
      }),
    );
  });
  /** A brand icon still wins over the logo; an unreadable logo keeps the fallback icon. */
  const withIcon =
    (icons: Map<string, string | undefined>) =>
    (item: { entry: ProviderStoreEntry; root: string; logoFile?: string | undefined }) => {
      const { entry, root, logoFile } = item;
      if (logoFile === undefined) return Effect.succeed(entry);
      const icon = icons.has(logoFile)
        ? Effect.succeed(icons.get(logoFile))
        : tryLocalPluginRead(() => readContainedPluginIcon(root, logoFile)).pipe(
            Effect.orElseSucceed(() => undefined),
            Effect.tap((logo) =>
              Effect.sync(() => {
                icons.set(logoFile, logo);
              }),
            ),
          );
      return icon.pipe(
        Effect.map((logo): ProviderStoreEntry => (logo ? { ...entry, iconUrl: logo } : entry)),
      );
    };
  const search: NonNullable<ProviderPluginActions["store"]>["search"] = Effect.fn(
    "SharedPluginStore.search",
  )(
    function* (input: Omit<ProviderStoreSearchInput, "instanceId">) {
      const result = yield* listing();
      const terms = extensionSearchTerms(input.query ?? "");
      const shown = categoriesForClient(input.knownCategories);
      const [start, snapshot, extra] = (input.cursor || "0").split(":");
      const offset = Number(start);
      const searching = terms.length > 0;
      const directory = !searching && !input.category;
      if (
        !start ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        extra !== undefined ||
        (snapshot !== undefined && (!(directory || searching) || !/^-?[a-z0-9]+$/.test(snapshot)))
      )
        return yield* Effect.fail({ message: "Invalid store cursor." });
      const listed = result.entries.filter(
        ({ entry }) =>
          !input.category ||
          shown(storeCategories(entry.name, entry.category)).some(
            (category) => category === input.category,
          ),
      );
      const lost = snapshot !== undefined && !snapshots.has(snapshot);
      // A search ranks with the counts at hand, and its later pages with the same ones or none.
      let version = searching && !input.cursor ? latest : snapshot;
      // After a restart, a continuation may arrive before the first page
      // is refreshed. Recover its ranking when the public file is unchanged.
      if (lost || (directory && !input.cursor && listed.some(officialListing)))
        version = yield* Cache.get(counts, OFFICIAL).pipe(Effect.orElseSucceed(() => latest));
      const installs = version === undefined ? undefined : snapshots.get(version);
      const installed = ({ entry }: (typeof listed)[number]) => installs?.get(entry.id) ?? 0;
      const matching = rankExtensions(
        listed,
        terms,
        ({ entry }) => ({
          name: entry.displayName,
          description: `${entry.name} ${entry.marketplace} ${entry.description}`,
        }),
        {
          tie: (left, right) =>
            Number(Boolean(left.entry.disabledReason)) -
              Number(Boolean(right.entry.disabledReason)) || installed(right) - installed(left),
        },
      );
      if (snapshot !== undefined && !snapshots.has(snapshot)) {
        return {
          entries: [],
          total: matching.length,
          message: "Refresh the store to load the remaining plugins.",
        };
      }
      if (directory && installs) {
        // Other configured marketplaces keep their positions.
        const official = matching.filter(officialListing);
        const rank = (item: (typeof official)[number]) => installs.get(item.entry.id) ?? -1;
        official.sort((a, b) => rank(b) - rank(a));
        let index = 0;
        for (const [i, item] of matching.entries())
          if (officialListing(item)) matching[i] = official[index++]!;
      }
      // A shelf offers what can be added now, the ranked store first.
      if (directory && input.preview) {
        const last = ({ entry }: (typeof matching)[number]) =>
          entry.installed || entry.disabledReason ? 2 : 0;
        matching.sort(
          (a, b) => last(a) + (officialListing(a) ? 0 : 1) - last(b) - (officialListing(b) ? 0 : 1),
        );
      }
      const limit = Math.min(input.limit ?? (input.preview ? 6 : 30), 50);
      return {
        entries: yield* Effect.forEach(
          matching.slice(offset, offset + limit),
          withIcon(result.icons),
          { concurrency: 8 },
        ),
        total: matching.length,
        ...(result.sourceFailures.length ? { sourceFailures: result.sourceFailures } : {}),
        ...(offset + limit < matching.length
          ? { nextCursor: String(offset + limit) + (version ? ":" + version : "") }
          : {}),
        // Only a page that starts with counted plugins is led by them.
        ...(directory && matching[0] && installs?.has(matching[0].entry.id)
          ? { order: "installs" as const }
          : {}),
        canAddOfficialStore: result.canAddOfficialStore,
        officialStoreConfigured: result.officialStoreConfigured,
      } satisfies ProviderStorePage;
    },
    Effect.timeout("8 seconds"),
    Effect.mapError(() => ({ message: "Could not read the configured plugin marketplaces." })),
  );
  const entry: NonNullable<ProviderPluginActions["store"]>["entry"] = Effect.fn(
    "SharedPluginStore.entry",
  )(
    function* (id: string) {
      const { entries, reviews, icons } = yield* listing();
      const item = entries.find((item) => item.entry.id === id);
      if (!item) return yield* Effect.fail({ message: "This plugin is no longer in the store." });
      const includes: string[] = [];
      if (item.pluginDir) {
        const realRoot = yield* fs.realPath(item.root);
        const realPlugin = yield* fs.realPath(item.pluginDir).pipe(Effect.option);
        if (
          realPlugin._tag === "Some" &&
          (realPlugin.value === realRoot || realPlugin.value.startsWith(`${realRoot}${path.sep}`))
        ) {
          for (const [dir, label] of [
            ["skills", "Skills"],
            ["commands", "Commands"],
            ["agents", "Agents"],
            ["hooks", "Hooks"],
          ] as const) {
            if (yield* fs.exists(path.join(realPlugin.value, dir))) includes.push(label);
          }
          for (const file of [".mcp.json", "mcp.json"])
            if (yield* fs.exists(path.join(realPlugin.value, file))) {
              includes.push("MCP servers");
              break;
            }
          const manifest = yield* optionalJson(
            path.join(realPlugin.value, ".claude-plugin", "plugin.json"),
          );
          const record = decodeRecord(manifest);
          if (record._tag === "Some")
            for (const [key, label] of [
              ["skills", "Skills"],
              ["commands", "Commands"],
              ["agents", "Agents"],
              ["hooks", "Hooks"],
              ["mcpServers", "MCP servers"],
            ] as const)
              if (record.value[key] !== undefined && !includes.includes(label))
                includes.push(label);
          const pkg = decodeRecord(
            yield* optionalJson(path.join(realPlugin.value, "package.json")),
          );
          if (pkg._tag === "Some") {
            const omp = decodeRecord(pkg.value.omp);
            if (omp._tag === "Some" && omp.value.extensions) includes.push("Extension modules");
          }
        }
      }
      const normalizeRepo = (url: string) =>
        url
          .replace(/\.git$/, "")
          .replace(/\/$/, "")
          .toLowerCase();
      const review = reviews.find(
        (listing) =>
          listing.name.toLowerCase() === item.entry.name.toLowerCase() &&
          item.repo &&
          listing.source?.repository &&
          normalizeRepo(listing.source.repository.url) === normalizeRepo(item.repo) &&
          (listing.source.repository.path ?? "").replace(/^\.\//, "") ===
            (item.relative ?? "").replace(/^\.\//, ""),
      )?.checks?.review;
      const reviewer =
        review?.state !== "done"
          ? undefined
          : review.by?.type === "anthropic"
            ? ("anthropic" as const)
            : review.by?.type === "partner"
              ? ("partner" as const)
              : undefined;
      return {
        ...(yield* withIcon(icons)(item)),
        includes,
        ...(reviewer ? { review: reviewer } : {}),
      };
    },
    Effect.mapError(() => ({ message: "Could not read this plugin's details." })),
  );
  const pluginRoot = Effect.fn("SharedPluginStore.pluginRoot")(
    function* (id: string) {
      const item = (yield* listing()).entries.find((item) => item.entry.id === id);
      if (!item?.pluginDir)
        return yield* Effect.fail({ message: "This plugin has not been cloned locally." });
      const root = yield* fs.realPath(item.root);
      const plugin = yield* fs.realPath(item.pluginDir);
      if (plugin !== root && !plugin.startsWith(`${root}${path.sep}`))
        return yield* Effect.fail({ message: "This plugin is outside its marketplace." });
      return plugin;
    },
    Effect.mapError(() => ({ message: "Could not read this plugin's local contents." })),
  );
  return {
    contents: Effect.fn("SharedPluginStore.contents")(function* (id: string) {
      const item = (yield* listing()).entries.find((item) => item.entry.id === id);
      if (!item) return yield* Effect.fail({ message: "This plugin is no longer in the store." });
      if (!item.pluginDir || !(yield* fs.exists(item.pluginDir))) return item.inline;
      const root = yield* pluginRoot(id);
      const contents = yield* Effect.tryPromise({
        try: () => readLocalPluginContents(root),
        catch: () => ({ message: "Could not read this plugin's contents." }),
      });
      return item.entry.installed ? contents : { ...contents, requiredKeys: undefined };
    }),
    skillDocument: (id, skillId) =>
      pluginRoot(id).pipe(
        Effect.flatMap((root) =>
          Effect.tryPromise({
            try: () => readLocalPluginSkill(root, skillId),
            catch: () => ({ message: "Could not read this skill document." }),
          }),
        ),
      ),
    search,
    entry,
    marketplaceSource: (id) =>
      listing().pipe(
        Effect.flatMap((value) => {
          const item = value.entries.find((item) => item.entry.id === id);
          return item
            ? Effect.succeed(item.uri)
            : Effect.fail({ message: "This marketplace is no longer configured." });
        }),
        Effect.mapError(() => ({ message: "Could not read the plugin's marketplace source." })),
      ),
    ...(options.kind === "claude"
      ? {
          ensureMarketplace: Effect.fn("SharedPluginStore.ensureMarketplace")(
            function* ({ name, source }: { readonly name: string; readonly source: string }) {
              const existing = (yield* sources()).find(
                (item) => item.name === name && item.configured,
              );
              if (existing) {
                if (marketplaceRepo(existing.uri) !== marketplaceRepo(source))
                  return yield* Effect.fail({
                    message: "Claude Code has a different marketplace with this name.",
                  });
                return;
              }
              yield* options.run(["plugin", "marketplace", "add", source]);
              if (!(yield* sources()).some((item) => item.name === name && item.configured))
                return yield* Effect.fail({
                  message: "Claude Code did not confirm the marketplace.",
                });
            },
            Effect.mapError(() => ({ message: "Could not add this marketplace to Claude Code." })),
          ),
        }
      : {}),
    install: (id) =>
      entry(id).pipe(
        Effect.flatMap((plugin) =>
          plugin.disabledReason
            ? Effect.fail({ message: plugin.disabledReason })
            : options.run(["plugin", "install", "--scope", "user", plugin.id]),
        ),
        Effect.asVoid,
      ),
    ...(options.kind === "scient"
      ? {
          addOfficialStore: () =>
            options
              .run(["plugin", "marketplace", "add", OFFICIAL_CLAUDE_STORE])
              .pipe(Effect.asVoid),
        }
      : {}),
  } satisfies NonNullable<ProviderPluginActions["store"]>;
});
