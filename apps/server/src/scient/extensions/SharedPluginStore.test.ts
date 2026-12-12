import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { makeSharedPluginStore } from "./SharedPluginStore.ts";
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const services = Layer.merge(
  NodeServices.layer,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }))),
    ),
  ),
);

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const home = path.join(root, "claude");
  const clone = path.join(root, "official");
  const agent = path.join(root, "agent");
  const write = Effect.fn("fixture.write")(function* (name: string, value: unknown) {
    yield* fs.makeDirectory(path.dirname(name), { recursive: true });
    yield* fs.writeFileString(name, encode(value));
  });
  yield* write(path.join(home, "plugins", "known_marketplaces.json"), {
    "claude-plugins-official": {
      installLocation: clone,
      source: { source: "github", repo: "anthropics/claude-plugins-official" },
    },
  });
  yield* write(path.join(clone, ".claude-plugin", "marketplace.json"), {
    name: "claude-plugins-official",
    plugins: [
      {
        name: "review",
        category: "development",
        description: "Reviews code",
        source: "./plugins/review",
      },
      { name: "other", source: "./plugins/other" },
      { name: "-unsafe", source: "./plugins/unsafe" },
    ],
  });
  yield* write(path.join(clone, "plugins", "review", ".claude-plugin", "plugin.json"), {
    hooks: {},
    mcpServers: {},
  });
  yield* fs.makeDirectory(path.join(clone, "plugins", "review", "skills"));
  yield* write(path.join(home, "plugins", "plugin-directory-cache-v2.json"), {
    listings: [
      {
        name: "review",
        source: {
          repository: {
            url: "https://github.com/anthropics/claude-plugins-official",
            path: "plugins/review",
          },
        },
        checks: { review: { state: "done", by: { type: "anthropic" } } },
      },
    ],
  });
  return { home, clone, agent, path, write };
});
describe("shared marketplace store", () => {
  it.effect("separates Claude install counts from shelf picks, search and other sources", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { home, clone, write, path } = yield* fixture;
        const names = ["alpha", "code-review", "duckdb-skills", "math-proof"];
        yield* write(path.join(clone, ".claude-plugin", "marketplace.json"), {
          name: "claude-plugins-official",
          plugins: names.map((name) => ({
            name,
            source: "./plugins/" + name,
            description: "common",
          })),
        });
        const requests: string[] = [];
        let installs = 900;
        const http = HttpClient.make((request) => {
          requests.push(request.url);
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                plugins: {
                  "math-proof@claude-plugins-official": { unique_installs: installs },
                  "duckdb-skills@claude-plugins-official": { unique_installs: 200 },
                  "alpha@other": { unique_installs: 999 },
                  "code-review@claude-plugins-official": {},
                },
              }),
            ),
          );
        });
        const open = () =>
          makeSharedPluginStore({
            kind: "claude",
            claudeHome: home,
            installed: () =>
              Effect.succeed({
                sequence: 1,
                plugins: [
                  {
                    id: "duckdb-skills",
                    name: "duckdb-skills@claude-plugins-official",
                    source: "local",
                    enabled: true,
                  },
                ],
              }),
            run: () => Effect.die("read only"),
          });
        const store = yield* open().pipe(Effect.provideService(HttpClient.HttpClient, http));
        expect((yield* store.search({ preview: true, limit: 1 })).entries[0]?.name).toBe(
          "code-review",
        );
        expect((yield* store.search({ query: "common" })).entries.map((x) => x.name)).toEqual(
          names,
        );
        expect(requests).toHaveLength(0);
        const first = yield* store.search({ limit: 1 });
        installs = 100;
        yield* TestClock.adjust("61 minutes");
        const secondWindow = yield* store.search({ limit: 1 });
        expect(secondWindow.entries[0]?.name).toBe("duckdb-skills");
        const next = yield* store.search({ cursor: first.nextCursor! });
        expect([...first.entries, ...next.entries].map((x) => x.name)).toEqual([
          "math-proof",
          "duckdb-skills",
          "alpha",
          "code-review",
        ]);
        expect(next.entries[0]?.displayName).toBe("DuckDB Skills");
        expect(requests).toHaveLength(2);
        expect((yield* store.search({ query: "common" })).entries.map((x) => x.name)).toEqual(
          names,
        );
        yield* store.search({});
        expect(requests).toHaveLength(2);
        // A restarted server can recover the same ranking. Never silently
        // append a slice of a different ranking to an already opened page.
        const restarted = yield* open().pipe(Effect.provideService(HttpClient.HttpClient, http));
        const recovered = yield* restarted.search({ cursor: secondWindow.nextCursor! });
        expect(recovered.entries[0]?.name).toBe("math-proof");
        const stale = yield* restarted.search({ cursor: first.nextCursor! });
        expect(stale.entries).toEqual([]);
        expect(stale.message).toContain("Refresh");
        expect(requests).toHaveLength(3);
        const unavailable = yield* (yield* open()).search({ cursor: first.nextCursor! });
        expect(unavailable.entries).toEqual([]);
        expect(unavailable.message).toContain("Refresh");
        expect(unavailable.message).not.toContain("changed");
        // An offline store keeps its manifest order.
        expect((yield* (yield* open()).search({})).entries.map((x) => x.name)).toEqual(names);
        yield* write(path.join(home, "plugins", "known_marketplaces.json"), {
          "claude-plugins-official": {
            installLocation: clone,
            source: { source: "github", repo: "other/mirror" },
          },
        });
        const mirror = yield* open().pipe(Effect.provideService(HttpClient.HttpClient, http));
        expect((yield* mirror.search({})).entries.map((x) => x.name)).toEqual(names);
        expect((yield* mirror.search({ preview: true })).entries[0]?.name).toBe("alpha");
        expect(requests).toHaveLength(3);
      }).pipe(Effect.provide(services)),
    ),
  );
  it.effect("retries failed counts soon and keeps each window in its original order", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { home } = yield* fixture;
        const started = yield* Deferred.make<void>();
        let calls = 0;
        const http = HttpClient.make((request) => {
          calls++;
          if (calls === 1)
            return Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
          const response =
            calls === 2
              ? Response.json({
                  plugins: { "other@claude-plugins-official": { unique_installs: 7 } },
                })
              : new Response(null, { status: 503 });
          return Effect.succeed(HttpClientResponse.fromWeb(request, response));
        });
        const store = yield* makeSharedPluginStore({
          kind: "claude",
          claudeHome: home,
          installed: () => Effect.succeed({ sequence: 1, plugins: [] }),
          run: () => Effect.die("read only"),
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));
        const pending = yield* store.search({ limit: 1 }).pipe(Effect.forkChild());
        yield* Deferred.await(started);
        yield* TestClock.adjust("3 seconds");
        const offline = yield* Fiber.join(pending);
        expect(offline.entries[0]?.name).toBe("review");
        yield* store.search({});
        expect(calls).toBe(1);
        yield* TestClock.adjust("31 seconds");
        expect((yield* store.search({})).entries[0]?.name).toBe("other");
        const continuation = yield* store.search({ cursor: offline.nextCursor! });
        expect(continuation.entries[0]?.name).toBe("other");
        yield* TestClock.adjust("61 minutes");
        expect((yield* store.search({})).entries[0]?.name).toBe("other");
        expect(calls).toBe(3);
      }).pipe(Effect.provide(services)),
    ),
  );

  it.effect("preserves manifest categories and filters before paging", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { home } = yield* fixture;
        const store = yield* makeSharedPluginStore({
          kind: "claude",
          claudeHome: home,
          installed: () => Effect.succeed({ sequence: 1, plugins: [] }),
          run: () => Effect.die("read only"),
        });
        const page = yield* store.search({ category: "code", limit: 1 });
        expect(page.total).toBe(1);
        expect(page.entries[0]).toMatchObject({ name: "review", category: "development" });
        expect((yield* store.search({ category: "biology" })).entries).toEqual([]);
      }),
    ).pipe(Effect.provide(services)),
  );

  it.effect("keeps healthy marketplaces usable and names a failed source", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { home, clone, path, write } = yield* fixture;
        yield* write(path.join(home, "plugins", "known_marketplaces.json"), {
          "claude-plugins-official": { installLocation: clone },
          broken: { installLocation: path.join(home, "missing") },
        });
        const store = yield* makeSharedPluginStore({
          kind: "claude",
          claudeHome: home,
          installed: () => Effect.succeed({ sequence: 1, plugins: [] }),
          run: () => Effect.die("read only"),
        });
        const page = yield* store.search({});
        expect(page.entries).toHaveLength(2);
        expect(page.sourceFailures).toEqual(["broken"]);
        expect((yield* store.entry("review@claude-plugins-official")).name).toBe("review");
      }),
    ).pipe(Effect.provide(services)),
  );

  it.effect(
    "pages local catalogs without executing plugins, and reads includes and matched review provenance",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { home, clone, path, write } = yield* fixture;
          const calls: ReadonlyArray<string>[] = [];
          let installed = false;
          const store = yield* makeSharedPluginStore({
            kind: "claude",
            claudeHome: home,
            installed: () =>
              Effect.succeed({
                sequence: 1,
                plugins: installed
                  ? [
                      {
                        id: "review",
                        name: "review@claude-plugins-official",
                        source: "local",
                        enabled: true,
                      },
                    ]
                  : [],
              }),
            run: (args) =>
              Effect.sync(() => {
                calls.push(args);
                installed = true;
                return "";
              }),
          });
          const page = yield* store.search({ limit: 1 });
          expect(page.entries.map((entry) => entry.name)).toEqual(["review"]);
          expect(page.nextCursor).toBe("1");
          expect((yield* store.search({ cursor: "1", limit: 1 })).entries[0]?.name).toBe("other");
          expect(calls).toHaveLength(0);
          const detail = yield* store.entry("review@claude-plugins-official");
          expect(detail.includes).toEqual(["Skills", "Hooks", "MCP servers"]);
          expect(detail.review).toBe("anthropic");
          yield* store.install(detail.id);
          expect(calls).toEqual([["plugin", "install", "--scope", "user", detail.id]]);
          expect((yield* store.entry(detail.id)).installed).toBe(true);
          yield* write(path.join(home, "plugins", "plugin-directory-cache-v2.json"), {
            listings: [
              {
                name: "review",
                source: {
                  repository: { url: "https://github.com/someone/else", path: "plugins/review" },
                },
                checks: { review: { state: "done", by: { type: "anthropic" } } },
              },
            ],
          });
          expect((yield* store.entry(detail.id)).review).toBeUndefined();
          yield* write(path.join(clone, ".claude-plugin", "marketplace.json"), {
            name: "claude-plugins-official",
            plugins: [{ name: "review", source: "../../outside" }],
          });
          expect((yield* store.entry(detail.id)).includes).toEqual([]);
        }),
      ).pipe(Effect.provide(services)),
  );
  it.effect("offers the official store explicitly and verifies the agent's own registry", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { home, clone, agent, path, write } = yield* fixture;
        const commands: ReadonlyArray<string>[] = [];
        const store = yield* makeSharedPluginStore({
          kind: "scient",
          claudeHome: home,
          agentRoot: agent,
          installed: () => Effect.succeed({ sequence: 1, plugins: [] }),
          run: (args) =>
            Effect.gen(function* () {
              commands.push(args);
              yield* write(path.join(agent, "marketplaces.json"), {
                version: 1,
                marketplaces: [
                  {
                    name: "claude-plugins-official",
                    catalogPath: path.join(clone, ".claude-plugin", "marketplace.json"),
                    sourceUri: "anthropics/claude-plugins-official",
                  },
                ],
              });
              return "";
            }),
        });
        expect((yield* store.search({})).canAddOfficialStore).toBe(true);
        expect(
          (yield* store.install("review@claude-plugins-official").pipe(Effect.result))._tag,
        ).toBe("Failure");
        expect(commands).toEqual([]);
        yield* store.addOfficialStore!();
        expect(commands).toEqual([
          ["plugin", "marketplace", "add", "anthropics/claude-plugins-official"],
        ]);
        expect((yield* store.search({})).canAddOfficialStore).toBe(false);
        expect(
          (yield* store.entry("review@claude-plugins-official")).disabledReason,
        ).toBeUndefined();
      }),
    ).pipe(Effect.provide(services)),
  );
});

it.effect("builds the listing once per input revision and rebuilds when an input changes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { home, clone, path, write } = yield* fixture;
      const fs = yield* FileSystem.FileSystem;
      const catalog = path.join(clone, ".claude-plugin", "marketplace.json");
      let catalogReads = 0;
      let installed: ReadonlyArray<{
        id: string;
        name: string;
        source: "local";
        enabled: boolean;
      }> = [];
      const store = yield* makeSharedPluginStore({
        kind: "claude",
        claudeHome: home,
        installed: () => Effect.sync(() => ({ sequence: 1, plugins: installed })),
        run: () => Effect.die("read only"),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          exists: (file) => {
            if (file === catalog) catalogReads++;
            return fs.exists(file);
          },
        }),
      );
      yield* Effect.all(
        [store.search({ preview: true }), store.search({ category: "code" }), store.search({})],
        { concurrency: "unbounded" },
      );
      yield* store.entry("review@claude-plugins-official");
      expect(catalogReads).toBe(1);

      installed = [
        { id: "review", name: "review@claude-plugins-official", source: "local", enabled: true },
      ];
      expect((yield* store.search({ limit: 1 })).entries[0]).toMatchObject({ installed: true });
      expect(catalogReads).toBe(2);

      yield* write(catalog, {
        name: "claude-plugins-official",
        plugins: [{ name: "fresh-plugin", source: "./plugins/fresh" }],
      });
      expect((yield* store.search({})).entries.map((entry) => entry.name)).toEqual([
        "fresh-plugin",
      ]);
      expect(catalogReads).toBe(3);
    }),
  ).pipe(Effect.provide(services)),
);

it.effect(
  "adds an explicitly chosen source through Claude and refuses a conflicting marketplace name",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { home, clone, path, write } = yield* fixture;
        const commands: ReadonlyArray<string>[] = [];
        const store = yield* makeSharedPluginStore({
          kind: "claude",
          claudeHome: home,
          installed: () => Effect.succeed({ sequence: 1, plugins: [] }),
          run: (args) =>
            Effect.gen(function* () {
              commands.push(args);
              yield* write(path.join(home, "plugins", "known_marketplaces.json"), {
                lab: { installLocation: clone, source: { source: "github", repo: "org/lab" } },
              });
              return "";
            }),
        });
        expect(
          (yield* store.ensureMarketplace!({
            name: "claude-plugins-official",
            source: "someone/else",
          }).pipe(Effect.result))._tag,
        ).toBe("Failure");
        expect(commands).toEqual([]);
        yield* store.ensureMarketplace!({ name: "lab", source: "org/lab" });
        expect(commands).toEqual([["plugin", "marketplace", "add", "org/lab"]]);
        yield* store.ensureMarketplace!({ name: "lab", source: "https://github.com/org/lab.git" });
        expect(commands).toHaveLength(1);
      }),
    ).pipe(Effect.provide(services)),
);

it.effect(
  "shows only declared inline contents until an external marketplace source is installed",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { home, clone, path, write } = yield* fixture;
        yield* write(path.join(clone, ".claude-plugin", "marketplace.json"), {
          name: "claude-plugins-official",
          plugins: [
            {
              name: "remote",
              source: { source: "github", repo: "example/plugin" },
              mcpServers: { search: { command: "never-run" } },
              skills: { research: {} },
              commands: { inspect: {} },
            },
            { name: "unknown", source: { source: "url", url: "https://example.com/plugin.git" } },
          ],
        });
        const store = yield* makeSharedPluginStore({
          kind: "claude",
          claudeHome: home,
          installed: () => Effect.succeed({ plugins: [], sequence: 1 }),
          run: () => Effect.fail({ message: "Read only" }),
        });
        expect(yield* store.contents!("remote@claude-plugins-official")).toMatchObject({
          deferred: true,
          mcpServers: [{ name: "search" }],
          skills: [{ name: "research", documentAvailable: false, enabled: false }],
          commands: ["inspect"],
        });
        expect(yield* store.contents!("unknown@claude-plugins-official")).toMatchObject({
          deferred: true,
          skills: [],
          mcpServers: [],
          commands: [],
        });
      }),
    ).pipe(Effect.provide(services)),
);

it.effect("does not advertise key requirements until a local marketplace plugin is installed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { home, clone, path, write } = yield* fixture;
      yield* write(path.join(clone, "plugins/review/.mcp.json"), {
        mcpServers: { review: { headers: { Authorization: "Bearer ${REVIEW_TOKEN}" } } },
      });
      let installed = false;
      const store = yield* makeSharedPluginStore({
        kind: "claude",
        claudeHome: home,
        installed: () =>
          Effect.succeed({
            sequence: 1,
            plugins: installed
              ? [
                  {
                    id: "review",
                    name: "review@claude-plugins-official",
                    source: "local",
                    enabled: true,
                  },
                ]
              : [],
          }),
        run: () => Effect.fail({ message: "Read only" }),
      });
      expect(
        (yield* store.contents!("review@claude-plugins-official")).requiredKeys,
      ).toBeUndefined();
      installed = true;
      expect((yield* store.contents!("review@claude-plugins-official")).requiredKeys).toEqual([
        "REVIEW_TOKEN",
      ]);
    }),
  ).pipe(Effect.provide(services)),
);
