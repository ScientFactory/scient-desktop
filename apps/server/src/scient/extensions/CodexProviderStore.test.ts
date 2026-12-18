// oxlint-disable effecttsgo/node-builtin-import -- Real local plugin document fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { ServerProviderPlugin } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type * as CodexClient from "effect-codex-app-server/client";
import { CodexAppServerRequestError } from "effect-codex-app-server/errors";
import type * as CodexSchema from "effect-codex-app-server/schema";
import type { ProviderNativeInventory } from "../../provider/ScientProviderInstanceSeams.ts";
import { makeCodexNativeInventory } from "../../provider/CodexPluginInventory.ts";
import {
  codexAppInstallUrl,
  codexStoreDisabledReason,
  makeCodexProviderStore,
} from "./CodexProviderStore.ts";
import { requestKnownCategories } from "./discover/clientCategories.ts";
const decodeInstall = Schema.decodeUnknownEffect(Schema.Struct({ pluginName: Schema.String }));
const encode = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
type Plugin = CodexSchema.V2PluginListResponse__PluginSummary;
const plugin = (id: string, overrides: Partial<Plugin> = {}): Plugin => ({
  id,
  name: id,
  installed: false,
  enabled: true,
  authPolicy: "ON_INSTALL",
  installPolicy: "AVAILABLE",
  source: { type: "remote" },
  interface: {
    displayName: id,
    shortDescription: `Plugin ${id}`,
    logoUrl: `https://files.openai.com/${id}`,
    capabilities: [],
    screenshots: [],
    screenshotUrls: [],
  },
  ...overrides,
});
function clientFixture(plugins: ReadonlyArray<Plugin>) {
  const state = {
    plugins,
    featured: ["featured", "notion"],
    marketplace: "remote",
    account: {
      type: "chatgpt",
      email: "test@example.com",
      planType: "plus",
    } as CodexSchema.V2GetAccountResponse__Account | null,
    installed: new Set<string>(),
    installedRemoteId: undefined as string | undefined,
    app: {
      id: "app",
      name: "Sample",
      isAccessible: false,
      isEnabled: true,
      installUrl: "https://chatgpt.com/apps/sample/app",
      pluginDisplayNames: ["sample"],
      toolSummaries: [
        {
          name: "search",
          title: "Search pages",
          description: "Find pages",
          isReadOnly: true,
          isEnabled: true,
        },
        { name: "create", description: "Create pages", isReadOnly: false, isEnabled: false },
      ],
    },
    remoteContents: "---\nname: search\n---\n# Remote instructions" as string | null,
    localPlugins: [] as Plugin[],
    reportApps: true,
    skills: [{ name: "search" }] as Array<{ name: string; path?: string; description?: string }>,
    summary: undefined as Plugin | undefined,
    repeatCursor: false,
    incomplete: false,
  };
  const calls: Array<{ method: string; params: unknown }> = [];
  const notifications = new Map<string, (input: unknown) => Effect.Effect<void>>();
  const client = {
    request: (method: string, params: unknown) =>
      Effect.suspend<unknown, { readonly message: string }, never>(() => {
        calls.push({ method, params });
        switch (method) {
          case "account/read":
            return Effect.succeed({ account: state.account, requiresOpenaiAuth: true });
          case "plugin/list":
            return Effect.succeed({
              featuredPluginIds: state.featured,
              marketplaces: [{ name: state.marketplace, plugins: state.plugins }],
              marketplaceLoadErrors: state.incomplete
                ? [{ marketplacePath: "/bad", message: "bad" }]
                : [],
            });
          case "plugin/installed":
            return Effect.succeed({
              marketplaces: [
                {
                  name: "remote",
                  plugins: [...state.plugins, ...state.localPlugins]
                    .filter(
                      (plugin) =>
                        state.installed.has(plugin.id) &&
                        (!state.installedRemoteId ||
                          state.installedRemoteId === plugin.remotePluginId),
                    )
                    .map((plugin) => ({ ...plugin, installed: true })),
                },
              ],
            });
          case "plugin/read":
            return Effect.succeed({
              plugin: {
                summary: state.summary,
                apps: state.reportApps
                  ? [{ id: "app", name: "Sample", installUrl: state.app.installUrl }]
                  : [],
                skills: state.skills,
                mcpServers: ["sample"],
                hooks: [],
              },
            });
          case "plugin/skill/read":
            return Effect.succeed({ contents: state.remoteContents });
          case "app/installed":
            return Effect.succeed({
              apps: state.app.isAccessible
                ? [{ id: state.app.id, enabled: state.app.isEnabled, callable: true }]
                : [],
            });
          case "app/read":
            return Effect.succeed({ apps: [state.app], missingAppIds: [] });
          case "plugin/install": {
            return decodeInstall(params).pipe(
              Effect.mapError(() => ({ message: "Invalid install parameters" })),
              // A remote marketplace's plugin is installed by its catalog id, not its name.
              Effect.tap(({ pluginName }) =>
                Effect.sync(() =>
                  state.installed.add(
                    state.plugins.find((plugin) => plugin.remotePluginId === pluginName)?.id ??
                      pluginName,
                  ),
                ),
              ),
              Effect.as({
                authPolicy: "ON_INSTALL",
                appsNeedingAuth: [{ id: "app", name: "Sample", installUrl: state.app.installUrl }],
              }),
            );
          }
          default:
            return Effect.fail({ message: `Unexpected ${method}` });
        }
      }),
    handleServerNotification: (method: string, handler: (input: unknown) => Effect.Effect<void>) =>
      Effect.sync(() => {
        notifications.set(method, handler);
      }),
  } as unknown as CodexClient.CodexAppServerClient["Service"];
  const notify = (method: string, input: unknown) =>
    Effect.suspend(() => notifications.get(method)?.(input) ?? Effect.undefined);
  return { client, calls, state, notify };
}
describe("Codex provider store", () => {
  it.effect("keeps first-party artwork on the exact Codex listing, even for generic names", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const remotePluginId = "Plugin_fc9843a6fb34819195d6c7802398a8a7";
        const id = "data-analytics@openai-curated-remote";
        const listing = (remotePluginId: string) =>
          plugin(id, {
            remotePluginId,
            name: "data-analytics",
            interface: { ...plugin(id).interface!, displayName: "Data", logoUrl: null },
          });
        const fixture = clientFixture([listing("other"), listing(remotePluginId)]);
        fixture.state.marketplace = "openai-curated-remote";
        const store = yield* makeCodexProviderStore(
          () => Effect.succeed(fixture.client),
          () => Effect.undefined,
        );
        const { entries } = yield* store.search({ query: "Data" });
        expect(entries).toHaveLength(2);
        expect(entries[0]?.iconUrl).toBeUndefined();
        expect(entries[1]?.iconUrl).toMatch(/^data:image\/webp;base64,/);

        fixture.state.marketplace = "other";
        const other = yield* store.search({ query: "Data", refresh: true });
        expect(other.entries).toHaveLength(2);
        expect(other.entries[1]?.iconUrl).toBeUndefined();
      }),
    ),
  );

  it.effect(
    "pins exact remote picks only on Discover and keeps ambiguous features out of the lead",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const id = "granola@openai-curated-remote";
          const remotePluginId = "plugin_asdk_app_697761cab6f48191b5ed345919a3ce8b";
          const fixture = clientFixture([
            plugin("featured"),
            plugin(id, { remotePluginId: "other" }),
            plugin("airtable@openai-curated-remote", {
              remotePluginId: "plugin_asdk_app_693ca6ce2db08191bb52d66743c65184",
              availability: "DISABLED_BY_ADMIN",
            }),
            plugin(id, { remotePluginId }),
          ]);
          fixture.state.marketplace = "openai-curated-remote";
          fixture.state.featured = [
            id,
            "airtable@openai-curated-remote",
            "missing",
            "featured",
            "featured",
          ];
          const store = yield* makeCodexProviderStore(
            () => Effect.succeed(fixture.client),
            () => Effect.undefined,
          );
          const picked = "codex:" + remotePluginId + ":" + id;
          const ids = (page: { entries: readonly { id: string }[] }) =>
            page.entries.map((x) => x.id);
          expect(ids(yield* store.search({ preview: true }))).toEqual([picked, "featured"]);
          const first = yield* store.search({ limit: 1 });
          expect(ids(first)).toEqual(["featured"]);
          expect(ids(yield* store.search({ cursor: first.nextCursor! }))).toEqual([
            "codex:other:" + id,
            "airtable@openai-curated-remote",
            picked,
          ]);
          expect(ids(yield* store.search({ query: "granola" }))).toEqual([
            "codex:other:" + id,
            picked,
          ]);
          fixture.state.installed.add(id);
          fixture.state.installedRemoteId = remotePluginId;
          yield* TestClock.adjust("31 seconds");
          expect(ids(yield* store.search({ preview: true }))).toEqual(["featured"]);
          expect((yield* store.search({})).entries.at(-1)).toMatchObject({ id, installed: true });
          expect(fixture.calls.some((c) => c.method === "plugin/read")).toBe(false);
        }),
      ),
  );

  it.effect("uses Codex featured order before paging without changing text search", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = clientFixture([plugin("app-a"), plugin("app-b"), plugin("app-c")]);
        fixture.state.featured = ["app-c", "app-a", "app-c"];
        const store = yield* makeCodexProviderStore(
          () => Effect.succeed(fixture.client),
          () => Effect.undefined,
        );
        const first = yield* store.search({ limit: 1 });
        expect(first.entries[0]?.id).toBe("app-c");
        expect(
          (yield* store.search({ cursor: first.nextCursor! })).entries.map((x) => x.id),
        ).toEqual(["app-a", "app-b"]);
        expect((yield* store.search({ preview: true })).entries.map((x) => x.id)).toEqual([
          "app-c",
          "app-a",
        ]);
        expect((yield* store.search({ query: "app" })).entries.map((x) => x.id)).toEqual([
          "app-a",
          "app-b",
          "app-c",
        ]);
        fixture.state.installed.add("app-c");
        yield* TestClock.adjust("31 seconds");
        expect((yield* store.search({ limit: 1 })).entries[0]).toMatchObject({
          id: "app-c",
          installed: true,
        });
        expect((yield* store.search({ preview: true })).entries.map((x) => x.id)).toEqual([
          "app-a",
        ]);
      }),
    ),
  );

  it.effect("pages and searches a large store through the last featured and installed rows", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = clientFixture([
          ...Array.from({ length: 20_000 }, (_, i) => plugin(`row-${i}`)),
          plugin("featured"),
          plugin("tail", { remotePluginId: "remote-tail" }),
        ]);
        fixture.state.installed.add("tail");
        const store = yield* makeCodexProviderStore(
          () => Effect.succeed(fixture.client),
          () => Effect.undefined,
        );
        const preview = yield* store.search({ preview: true });
        expect(preview.entries.map((entry) => entry.id)).toEqual(["featured"]);
        expect((yield* store.search({ limit: 1 })).entries[0]?.id).toBe("featured");
        const page = yield* store.search({ cursor: "19999", limit: 1 });
        expect(page).toMatchObject({ total: 20_002, nextCursor: "20000" });
        const last = yield* store.search({ cursor: page.nextCursor! });
        expect(last.entries.map((entry) => entry.id)).toEqual(["row-19999", "tail"]);
        expect(last.nextCursor).toBeUndefined();
        expect((yield* store.search({ query: "tail" })).entries).toMatchObject([
          { id: "tail", installed: true },
        ]);
        expect(fixture.calls.filter((c) => c.method === "plugin/list")).toHaveLength(1);
        expect(fixture.calls.some((c) => c.method === "plugin/read")).toBe(false);
        yield* store.entry("tail");
        expect(fixture.calls.find((c) => c.method === "plugin/read")?.params).toEqual({
          pluginName: "remote-tail",
          remoteMarketplaceName: "remote",
        });
      }),
    ),
  );

  it.effect(
    "keeps distinct remote plugins with the same native id addressable after reordering",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const first = plugin("shared@remote", { name: "shared", remotePluginId: "one" });
          const second = plugin("shared@remote", { name: "shared", remotePluginId: "two" });
          const fixture = clientFixture([first, second]);
          const store = yield* makeCodexProviderStore(
            () => Effect.succeed(fixture.client),
            () => Effect.undefined,
          );
          const page = yield* store.search({});
          const [a, b] = page.entries;
          expect(a!.id).not.toBe(b!.id);
          fixture.state.plugins = [second];
          yield* store.search({ refresh: true });
          expect((yield* store.entry(b!.id)).id).toBe(second.id);
          fixture.state.plugins = [second, first];
          yield* store.search({ refresh: true });
          yield* store.entry(b!.id);
          expect(fixture.calls.find((c) => c.method === "plugin/read")?.params).toMatchObject({
            pluginName: "two",
          });
          expect((yield* store.install(first.id).pipe(Effect.result))._tag).toBe("Failure");
          yield* store.install(b!.id);
          expect(
            fixture.calls.filter((c) => c.method === "plugin/install").map((c) => c.params),
          ).toEqual([{ pluginName: "two", remoteMarketplaceName: "remote" }]);
          // The installed response reports only the selected remote plugin under its native id.
          fixture.state.installedRemoteId = "two";
          expect((yield* store.entry(b!.id)).installed).toBe(true);
          fixture.state.plugins = [first, second];
          const refreshed = yield* store.search({});
          expect(refreshed.entries.map((e) => [e.id, e.installed])).toEqual([
            [a!.id, false],
            [second.id, true],
          ]);
        }),
      ),
  );

  it.effect("accepts a unique installed id without a remote id and drops removed local rows", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = clientFixture([plugin("one", { remotePluginId: "remote-one" })]);
        fixture.state.localPlugins = [plugin("local")];
        fixture.state.installed.add("local");
        const store = yield* makeCodexProviderStore(
          () => Effect.succeed(fixture.client),
          () => Effect.undefined,
        );
        expect((yield* store.search({})).total).toBe(2);
        fixture.state.plugins = [];
        fixture.state.localPlugins = [plugin("one")];
        fixture.state.installed = new Set(["one"]);
        yield* TestClock.adjust("31 seconds");
        expect((yield* store.search({})).entries).toMatchObject([{ id: "one", installed: true }]);
        yield* store.entry("one");
        expect(fixture.calls.find((c) => c.method === "plugin/read")?.params).toMatchObject({
          pluginName: "remote-one",
        });
      }),
    ),
  );

  it.effect("carries store categories and filters before pagination with subject overrides", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const research = plugin("zotero", {
          interface: { ...plugin("zotero").interface!, category: "Education & Research" },
        });
        const data = plugin("warehouse", {
          interface: { ...plugin("warehouse").interface!, category: "Data & Analytics" },
        });
        const fixture = clientFixture([research, data]);
        const store = yield* makeCodexProviderStore(() => Effect.succeed(fixture.client));
        const page = yield* store.search({ category: "data", limit: 1 });
        expect(page.total).toBe(1);
        expect(page.entries[0]).toMatchObject({ name: "warehouse", category: "Data & Analytics" });
        expect(
          (yield* store.search({ category: "papers" })).entries.map((entry) => entry.name),
        ).toEqual(["zotero"]);
      }),
    ),
  );

  it.effect("lists a newer category's plugins under the earlier ones an older client browses", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = clientFixture([plugin("circleci")]);
        const store = yield* makeCodexProviderStore(() => Effect.succeed(fixture.client));
        expect((yield* store.search({ category: "cloud" })).entries.map((e) => e.name)).toEqual([
          "circleci",
        ]);
        expect((yield* store.search({ category: "code" })).entries).toEqual([]);
        // An older client knows no Cloud, so its Code still lists CircleCI.
        const older = yield* store.search({
          category: "code",
          knownCategories: requestKnownCategories(undefined),
        });
        expect(older.entries.map((entry) => entry.name)).toEqual(["circleci"]);
      }),
    ),
  );

  it.effect("resolves curated cross-store names to a unique canonical plugin id", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = clientFixture([plugin("notion@curated", { name: "notion" })]);
        const store = yield* makeCodexProviderStore(() => Effect.succeed(fixture.client));
        expect((yield* store.entry("notion")).id).toBe("notion@curated");
      }),
    ),
  );

  it.effect(
    "installs from the displayed catalog without a second forced refresh and preserves provider errors",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = clientFixture([plugin("latex")]);
          const original = fixture.client.request;
          let failInstall = false;
          const client = {
            ...fixture.client,
            request: ((method: string, params: unknown) =>
              method === "plugin/install" && failInstall
                ? Effect.fail({ message: "The plugin download was rejected" })
                : original(
                    method as Parameters<typeof original>[0],
                    params as never,
                  )) as typeof original,
          };
          const store = yield* makeCodexProviderStore(() => Effect.succeed(client));
          yield* store.entry("latex");
          yield* store.install("latex");
          expect((yield* store.entry("latex")).installed).toBe(true);
          expect(fixture.calls.filter((call) => call.method === "plugin/list")).toHaveLength(1);
          failInstall = true;
          expect((yield* store.install("latex").pipe(Effect.flip)).message).toBe(
            "The plugin download was rejected",
          );
        }),
      ),
  );

  it.effect(
    "installs a remote plugin by its catalog id and re-reads app connection state on notifications",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = clientFixture([plugin("sample", { remotePluginId: "plugin_sample" })]);
          const store = yield* makeCodexProviderStore(
            () => Effect.succeed(fixture.client),
            () => Effect.undefined,
          );
          expect((yield* store.entry("sample")).installed).toBe(false);
          const installed = yield* store.install("sample");
          expect(installed).toMatchObject({
            authPolicy: "ON_INSTALL",
            appsNeedingAuth: [{ name: "Sample", installUrl: fixture.state.app.installUrl }],
          });
          expect(fixture.calls.find((call) => call.method === "plugin/install")?.params).toEqual({
            pluginName: "plugin_sample",
            remoteMarketplaceName: "remote",
          });
          expect((yield* store.entry("sample")).apps).toEqual([
            {
              id: "app",
              name: "Sample",
              connected: false,
              enabled: true,
              installUrl: fixture.state.app.installUrl,
            },
          ]);
          const announced = yield* store.changes.pipe(
            Stream.take(1),
            Stream.runDrain,
            Effect.forkChild({ startImmediately: true }),
          );
          fixture.state.app.isAccessible = true;
          yield* fixture.notify("app/list/updated", { data: [fixture.state.app] });
          yield* Fiber.join(announced);
          const entry = yield* store.entry("sample");
          expect(entry.apps[0]?.connected).toBe(true);
          expect(entry.includes).toEqual(["Skill: search", "MCP server: sample"]);
          expect(fixture.calls.some((call) => call.method === "app/list")).toBe(false);
          expect(
            fixture.calls
              .filter((call) => call.method === "app/read")
              .every(
                (call) =>
                  JSON.stringify(call.params) ===
                  JSON.stringify({ appIds: ["app"], includeTools: false }),
              ),
          ).toBe(true);
        }),
      ),
  );
  it.effect(
    "keeps a healthy client through local errors, discards failed refreshes and retries transport failures",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = clientFixture([plugin("one")]);
          fixture.state.installed.add("one");
          let openings = 0;
          let disconnected = false;
          const store = yield* makeCodexProviderStore(
            () =>
              Effect.sync(() => {
                openings++;
                return {
                  ...fixture.client,
                  request: (method: string, params: unknown) =>
                    disconnected
                      ? Effect.fail({ message: "closed" })
                      : fixture.client.request(method as never, params as never),
                } as typeof fixture.client;
              }),
            () => Effect.undefined,
          );
          yield* store.search({});
          expect((yield* store.entry("missing").pipe(Effect.result))._tag).toBe("Failure");
          yield* store.search({});
          expect(fixture.calls.filter((c) => c.method === "plugin/list")).toHaveLength(1);
          fixture.state.incomplete = true;
          expect((yield* store.search({ refresh: true }).pipe(Effect.result))._tag).toBe("Failure");
          expect((yield* store.entry("one")).installed).toBe(true);
          expect(openings).toBe(2); // The shared client and one dedicated refetch.
          fixture.state.incomplete = false;
          fixture.state.plugins = [plugin("one"), plugin("two")];
          expect((yield* store.search({})).total).toBe(1); // Keep the last complete result.
          expect((yield* store.search({ refresh: true })).total).toBe(2);
          expect(openings).toBe(3);
          disconnected = true;
          expect((yield* store.search({}).pipe(Effect.result))._tag).toBe("Failure");
          disconnected = false;
          yield* store.search({});
          expect(openings).toBe(4);
        }),
      ),
  );

  it.effect(
    "keeps pending sign-in for an older installed reply but not another remote listing",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = clientFixture([plugin("sample", { remotePluginId: "one" })]);
          fixture.state.reportApps = false;
          const store = yield* makeCodexProviderStore(
            () => Effect.succeed(fixture.client),
            () => Effect.undefined,
          );
          yield* store.install("sample");
          fixture.state.plugins = [plugin("sample")];
          expect((yield* store.entry("sample")).apps).toMatchObject([
            { name: "Sample", connected: false },
          ]);
          fixture.state.plugins = [plugin("sample", { remotePluginId: "two" })];
          yield* TestClock.adjust("31 seconds");
          expect((yield* store.entry("sample")).apps).toEqual([]);
        }),
      ),
  );

  it.effect(
    "shares a long forced download without blocking browsing or installed plugin reads",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const shared = clientFixture([plugin("old")]);
          shared.state.installed.add("old");
          const remote = clientFixture([plugin("new")]);
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          let openings = 0;
          let live = 0;
          const download = {
            ...remote.client,
            request: (method: string, params: unknown) =>
              Effect.gen(function* () {
                if (method === "plugin/list") {
                  yield* Deferred.succeed(started, undefined);
                  yield* Deferred.await(release);
                }
                return yield* remote.client.request(method as never, params as never);
              }),
          } as typeof remote.client;
          const store = yield* makeCodexProviderStore(
            () =>
              Effect.acquireRelease(
                Effect.sync(() => {
                  live++;
                  return ++openings === 1 ? shared.client : download;
                }),
                () =>
                  Effect.sync(() => {
                    live--;
                  }),
              ),
            () => Effect.undefined,
          );
          yield* store.search({});
          const first = yield* store.refreshCatalog().pipe(Effect.forkChild());
          yield* Deferred.await(started);
          const second = yield* store.refreshCatalog().pipe(Effect.forkChild());
          yield* TestClock.adjust("115 seconds");
          expect(live).toBe(2);
          expect((yield* store.search({})).entries.map((e) => e.id)).toEqual(["old"]);
          expect((yield* store.entry("old")).installed).toBe(true);
          // The browsing client can announce its initial account mid-download.
          yield* shared.notify("account/updated", {});
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(first);
          yield* Fiber.join(second);
          expect(live).toBe(1);
          expect(openings).toBe(2);
          expect(remote.calls.filter((c) => c.method === "plugin/list")).toEqual([
            { method: "plugin/list", params: { forceRefetch: true } },
          ]);
          expect((yield* store.search({})).entries.map((e) => e.id)).toEqual(["new", "old"]);
          // A different account on the next child must never replace the working directory.
          remote.state.account = {
            type: "chatgpt",
            email: "different@example.com",
            planType: "plus",
          };
          remote.state.plugins = [plugin("foreign")];
          expect((yield* store.refreshCatalog().pipe(Effect.result))._tag).toBe("Failure");
          expect((yield* store.search({})).entries.map((e) => e.id)).toEqual(["new", "old"]);
          expect(live).toBe(1);
        }),
      ),
  );

  it.effect("refreshes details and skill documents even when Codex reports no version change", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = clientFixture([plugin("one", { remotePluginId: "remote-one" })]);
        const store = yield* makeCodexProviderStore(
          () => Effect.succeed(fixture.client),
          () => Effect.undefined,
        );
        yield* store.skillDocument("one", "search");
        fixture.state.remoteContents = "New instructions";
        yield* store.search({ refresh: true });
        expect((yield* store.skillDocument("one", "search")).instructions).toBe("New instructions");
        expect(fixture.calls.filter((c) => c.method === "plugin/read")).toHaveLength(2);
      }),
    ),
  );

  it.effect.each(["plugin/install", "plugin/read"] as const)(
    "checks the actual account when Codex announces startup during %s",
    (methodToInterrupt) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = clientFixture([plugin("sample")]);
          let switchAccount = false;
          const client = {
            ...fixture.client,
            request: (method: string, params: unknown) =>
              Effect.gen(function* () {
                const response = yield* fixture.client.request(method as never, params as never);
                if (method === methodToInterrupt) {
                  if (switchAccount)
                    fixture.state.account = {
                      type: "chatgpt",
                      email: "other@example.com",
                      planType: "plus",
                    };
                  yield* fixture.notify("account/updated", {});
                }
                return response;
              }),
          } as typeof fixture.client;
          const store = yield* makeCodexProviderStore(
            () => Effect.succeed(client),
            () => Effect.undefined,
          );
          if (methodToInterrupt === "plugin/install") {
            fixture.state.reportApps = false;
            yield* store.install("sample");
            expect((yield* store.entry("sample")).apps).toHaveLength(1);
            switchAccount = true;
            expect((yield* store.install("sample").pipe(Effect.flip)).message).toContain(
              "account changed",
            );
            expect((yield* store.entry("sample")).apps).toHaveLength(0);
            expect(fixture.calls.filter((c) => c.method === "plugin/install")).toHaveLength(2);
          } else {
            fixture.state.installed.add("sample");
            const installed = [
              { id: "sample", name: "sample", source: "remote", enabled: true },
            ] as const;
            expect((yield* store.enrichInstalled(installed))[0]?.apps).toHaveLength(1);
            switchAccount = true;
            expect((yield* store.enrichInstalled(installed).pipe(Effect.flip)).message).toContain(
              "account changed",
            );
          }
        }),
      ),
  );

  it.effect("drops a directory reply invalidated by an account change before it arrived", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = clientFixture([plugin("old")]);
        let changed = false;
        const client = {
          ...fixture.client,
          request: (method: string, params: unknown) =>
            Effect.gen(function* () {
              const response = yield* fixture.client.request(method as never, params as never);
              if (method === "plugin/list" && !changed) {
                changed = true;
                fixture.state.plugins = [plugin("new")];
                yield* fixture.notify("account/updated", {});
              }
              return response;
            }),
        } as typeof fixture.client;
        const store = yield* makeCodexProviderStore(
          () => Effect.succeed(client),
          () => Effect.undefined,
        );
        expect((yield* store.search({})).entries.map((e) => e.id)).toEqual(["new"]);
        expect(fixture.calls.filter((c) => c.method === "plugin/list")).toHaveLength(2);
      }),
    ),
  );

  it.effect("drops account-specific caches and rejects partial stores without paging apps", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = clientFixture([plugin("sample")]);
        const store = yield* makeCodexProviderStore(
          () => Effect.succeed(fixture.client),
          () => Effect.undefined,
        );
        yield* store.search({});
        fixture.state.account = { type: "apiKey" };
        expect(yield* store.search({})).toMatchObject({
          entries: [],
          message: expect.stringContaining("ChatGPT"),
        });
        fixture.state.account = { type: "chatgpt", email: "other@example.com", planType: "plus" };
        fixture.state.incomplete = true;
        expect((yield* store.search({}).pipe(Effect.result))._tag).toBe("Failure");
        fixture.state.incomplete = false;
        yield* store.entry("sample");
        expect(fixture.calls.some((call) => call.method === "app/list")).toBe(false);
      }),
    ),
  );
  it.effect(
    "never submits a policy-disabled install and closes the child lease with its scope",
    () =>
      Effect.gen(function* () {
        const fixture = clientFixture([plugin("sample", { availability: "DISABLED_BY_ADMIN" })]);
        let live = 0;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const store = yield* makeCodexProviderStore(
              () =>
                Effect.acquireRelease(
                  Effect.sync(() => {
                    live++;
                    return fixture.client;
                  }),
                  () =>
                    Effect.sync(() => {
                      live--;
                    }),
                ),
              () => Effect.undefined,
            );
            expect((yield* store.install("sample").pipe(Effect.result))._tag).toBe("Failure");
            expect(fixture.calls.some((call) => call.method === "plugin/install")).toBe(false);
          }),
        );
        expect(live).toBe(0);
      }),
  );
  it("honors policy and plan restrictions and accepts only the provider's app sign-in pages", () => {
    expect(
      codexStoreDisabledReason(plugin("x", { installPolicy: "NOT_AVAILABLE" }), "plus"),
    ).toContain("Not available");
    expect(
      codexStoreDisabledReason(plugin("x", { eligiblePlanTypes: ["enterprise"] }), "plus"),
    ).toBe("Requires enterprise");
    expect(codexAppInstallUrl("https://chatgpt.com/apps/sample/app")).toBe(
      "https://chatgpt.com/apps/sample/app",
    );
    expect(
      [
        "http://chatgpt.com/apps/x",
        "https://elsewhere.com/apps/x",
        "https://chatgpt.com/login",
      ].map(codexAppInstallUrl),
    ).toEqual([undefined, undefined, undefined]);
  });
});

it.effect("publishes the machine list before bounded parallel app lookups finish", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const plugins = Array.from({ length: 9 }, (_, i) => plugin(`item-${i}`));
      const fixture = clientFixture(plugins);
      fixture.state.installed = new Set(plugins.map((p) => p.id));
      fixture.state.app.isAccessible = true;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let active = 0;
      let peak = 0;
      const client = {
        ...fixture.client,
        request: (method: string, params: unknown) =>
          Effect.gen(function* () {
            if (method === "plugin/read") {
              peak = Math.max(peak, ++active);
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              active--;
            }
            return yield* fixture.client.request(method as never, params as never);
          }),
      } as typeof fixture.client;
      const inventory = yield* makeCodexNativeInventory(() => Effect.succeed(client));
      const reports: ProviderNativeInventory[] = [];
      yield* inventory.reports.pipe(
        Stream.runForEach((report) =>
          Effect.sync(() => {
            if (report.plugins) reports.push(report);
          }),
        ),
        Effect.forkChild({ startImmediately: true }),
      );
      const reading = yield* inventory.actions.refreshInventory!({ force: false }).pipe(
        Effect.forkChild(),
      );
      yield* Deferred.await(started);
      yield* TestClock.adjust("1 second");
      const before = reports.slice();
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(reading);
      yield* TestClock.adjust("1 second");
      expect(before[0]?.plugins).toHaveLength(9);
      expect(before[0]?.plugins?.[0]?.apps).toBeUndefined();
      expect(peak).toBe(4);
      expect(reports.at(-1)?.sequence).toBeGreaterThan(before[0]!.sequence!);
      expect(reports.at(-1)?.plugins?.map((p) => p.id)).toEqual(plugins.map((p) => p.id));
      expect(reports.at(-1)?.plugins?.[0]?.apps?.[0]?.connected).toBe(true);
      expect(fixture.calls.filter((c) => c.method === "app/installed")).toHaveLength(2);
      expect(fixture.calls.some((c) => c.method === "plugin/list")).toBe(false);
    }),
  ),
);

it.effect("refreshes installed app summaries without reloading or publishing the full store", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = clientFixture([plugin("sample"), plugin("uninstalled")]);
      fixture.state.installed.add("sample");
      fixture.state.app.isAccessible = true;
      fixture.state.app.pluginDisplayNames = [];
      const inventory = yield* makeCodexNativeInventory(() => Effect.succeed(fixture.client));
      yield* inventory.actions.refreshInventory!({ force: true, connectionsOnly: true });
      const report = yield* inventory.reports.pipe(Stream.runHead);
      expect(report._tag).toBe("Some");
      if (report._tag === "Some") {
        expect(report.value.plugins).toMatchObject([
          { id: "sample", apps: [{ name: "Sample", connected: true }] },
        ]);
        expect(encode(report.value).length).toBeLessThan(5000);
      }
      expect(fixture.calls.some((call) => call.method === "plugin/list")).toBe(false);
      expect(
        fixture.calls.filter((call) => call.method === "app/installed").at(-1)?.params,
      ).toEqual({ forceRefresh: true });
    }),
  ),
);

it.effect("publishes installed plugins from one installed read, without the marketplace", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = clientFixture([plugin("sample"), plugin("uninstalled")]);
      fixture.state.installed.add("sample");
      fixture.state.app.isAccessible = true;
      fixture.state.app.pluginDisplayNames = [];
      const inventory = yield* makeCodexNativeInventory(() => Effect.succeed(fixture.client));
      yield* inventory.actions.refreshInventory!({ force: false });
      const report = yield* inventory.reports.pipe(Stream.runHead);
      expect(report._tag === "Some" ? report.value.plugins : undefined).toMatchObject([
        { id: "sample", apps: [{ name: "Sample", connected: true }] },
      ]);
      const count = (method: string) =>
        fixture.calls.filter((call) => call.method === method).length;
      expect(count("plugin/list")).toBe(0);
      expect(count("plugin/installed")).toBe(1);

      // An explicit refresh still refetches the marketplace, after the listing is published.
      yield* inventory.actions.refreshInventory!({ force: true });
      expect(count("plugin/list")).toBe(1);
      expect(fixture.calls.findLast((call) => call.method === "plugin/list")?.params).toEqual({
        forceRefetch: true,
      });
    }),
  ),
);

it.effect(
  "reads cached skills for installed plugins absent from the marketplace and rejects foreign paths",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cache = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-codex-contents-")),
          ),
          (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
        );
        const root = NodePath.join(cache, "plugin");
        const directory = NodePath.join(root, "skills", "search");
        const path = NodePath.join(directory, "SKILL.md");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(directory, { recursive: true });
          await NodeFSP.writeFile(path, "---\nname: search\n---\n# Search locally");
          await NodeFSP.writeFile(
            NodePath.join(root, "mcp.json"),
            JSON.stringify({
              mcpServers: {
                sample: { headers: { Authorization: "Bearer ${SYNTHETIC_KEY}" } },
              },
            }),
          );
        });
        const fixture = clientFixture([]);
        fixture.state.localPlugins = [plugin("local")];
        fixture.state.installed.add("local");
        fixture.state.summary = plugin("local", { source: { type: "local", path: root } });
        fixture.state.skills = [{ name: "search", path, description: "Search locally" }];
        const store = yield* makeCodexProviderStore(
          () => Effect.succeed(fixture.client),
          () => Effect.undefined,
          cache,
        );
        expect((yield* store.contents("local")).requiredKeys).toEqual(["SYNTHETIC_KEY"]);
        expect((yield* store.contents("local")).skills).toMatchObject([
          { name: "search", documentAvailable: true, enabled: true },
        ]);
        expect(yield* store.skillDocument("local", "search")).toEqual({
          instructions: "# Search locally",
        });
        yield* store.contents("local");
        expect(fixture.calls.filter((call) => call.method === "plugin/read")).toHaveLength(1);
        expect(fixture.calls.some((call) => call.method === "plugin/list")).toBe(false);
        expect(fixture.calls.filter((call) => call.method === "plugin/installed")).toHaveLength(1);

        fixture.state.summary = plugin("local", { source: { type: "remote" } });
        fixture.state.localPlugins = [plugin("local", { version: "cached-remote" })];
        yield* store.search({ refresh: true });
        expect((yield* store.contents("local")).requiredKeys).toEqual(["SYNTHETIC_KEY"]);

        fixture.state.skills = [
          { name: "search", path: NodePath.join(NodeOS.tmpdir(), "outside/SKILL.md") },
        ];
        fixture.state.localPlugins = [plugin("local", { version: "2" })];
        yield* store.search({ refresh: true });
        expect((yield* store.contents("local")).skills[0]?.documentAvailable).toBe(false);
        expect((yield* store.skillDocument("local", "search").pipe(Effect.result))._tag).toBe(
          "Failure",
        );
      }),
    ),
);

it.effect("keeps the shared client when one operation fails while another is in flight", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = clientFixture([plugin("sample")]);
      fixture.state.installed.add("sample");
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let openings = 0;
      let live = 0;
      const store = yield* makeCodexProviderStore(
        () =>
          Effect.acquireRelease(
            Effect.sync(() => {
              openings++;
              live++;
              return fixture.client;
            }),
            () =>
              Effect.sync(() => {
                live--;
              }),
          ),
        (url) =>
          url
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as(undefined),
              )
            : Effect.undefined,
      );
      const page = yield* store
        .search({ limit: 1 })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(started);
      expect((yield* store.entry("missing").pipe(Effect.result))._tag).toBe("Failure");
      expect(live).toBe(1);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(page);
      expect((yield* store.contents("sample")).skills).toHaveLength(1);
      expect(openings).toBe(1);
    }),
  ),
);

it.effect(
  "reads uninstalled remote skills, strips front matter, bounds bytes and preserves app tool metadata",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = clientFixture([
          plugin("notion@remote", { remotePluginId: "remote-notion" }),
        ]);
        const store = yield* makeCodexProviderStore(
          () => Effect.succeed(fixture.client),
          () => Effect.undefined,
        );
        const contents = yield* store.contents("notion@remote");
        expect(contents.skills[0]).toMatchObject({ documentAvailable: true, enabled: false });
        expect(contents.apps[0]?.toolSummaries).toEqual(fixture.state.app.toolSummaries);
        expect(contents.apps[0]?.toolCounts).toEqual({ read: 1, write: 1 });
        expect(fixture.calls.find((call) => call.method === "app/read")?.params).toMatchObject({
          includeTools: true,
        });
        expect(yield* store.skillDocument("notion@remote", "search")).toEqual({
          instructions: "# Remote instructions",
        });
        expect(fixture.calls.find((call) => call.method === "plugin/skill/read")?.params).toEqual({
          remoteMarketplaceName: "remote",
          remotePluginId: "remote-notion",
          skillName: "search",
        });
        const reads = fixture.calls.length;
        yield* TestClock.adjust("61 minutes");
        expect(yield* store.skillDocument("notion@remote", "search")).toEqual({
          instructions: "# Remote instructions",
        });
        expect(fixture.calls).toHaveLength(reads);
        fixture.state.plugins = [
          plugin("notion@remote", { remotePluginId: "remote-notion", version: "2" }),
        ];
        yield* store.search({ refresh: true });
        fixture.state.remoteContents = "# Updated version";
        expect(yield* store.skillDocument("notion@remote", "search")).toEqual({
          instructions: "# Updated version",
        });
        expect(fixture.calls.filter((call) => call.method === "plugin/read")).toHaveLength(2);
        yield* fixture.notify("account/updated", {});
        fixture.state.remoteContents = "é".repeat(128 * 1024 + 1);
        expect(
          (yield* store.skillDocument("notion@remote", "search").pipe(Effect.result))._tag,
        ).toBe("Failure");
        fixture.state.remoteContents = null;
        expect(
          (yield* store.skillDocument("notion@remote", "search").pipe(Effect.result))._tag,
        ).toBe("Failure");
      }),
    ),
);

it.effect("keeps the client and other plugins' apps when the catalog no longer has a plugin", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = clientFixture([plugin("sample"), plugin("removed")]);
      fixture.state.installed.add("sample");
      fixture.state.installed.add("removed");
      const request = fixture.client.request;
      const client = {
        ...fixture.client,
        request: (method: string, params: unknown) =>
          method === "plugin/read" && (params as { pluginName: string }).pluginName === "removed"
            ? Effect.fail(
                new CodexAppServerRequestError({
                  code: -32603,
                  errorMessage: "remote plugin catalog request failed with status 404",
                }),
              )
            : request(method as never, params as never),
      } as typeof fixture.client;
      let openings = 0;
      const store = yield* makeCodexProviderStore(() =>
        Effect.sync(() => {
          openings++;
          return client;
        }),
      );
      const installed = ["sample", "removed"].map((id): ServerProviderPlugin => ({
        id,
        name: id,
        source: "remote",
        enabled: true,
      }));
      const enriched = yield* store.enrichInstalled(installed);
      expect(enriched.map((item) => [item.id, item.apps?.length ?? 0])).toEqual([
        ["sample", 1],
        ["removed", 0],
      ]);
      expect(openings).toBe(1);
    }),
  ),
);
