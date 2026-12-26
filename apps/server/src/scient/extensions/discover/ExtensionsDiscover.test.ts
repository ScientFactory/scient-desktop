import {
  ConnectorId,
  ConnectorSummary,
  DiscoverCatalog,
  DiscoverEntry,
  DiscoverPage,
  ExtensionCategory,
} from "@t3tools/contracts/scient/extensions";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  ConnectorRuntime,
  ExtensionsDiscover,
  type ConnectorRuntimeShape,
} from "../ExtensionsServices.ts";
import { CURATED_SERVERS, curatedServerForUrl, type CuratedServer } from "./curatedCatalog.ts";
import { forClientCategories, requestKnownCategories } from "./clientCategories.ts";
import * as Discover from "./ExtensionsDiscover.ts";
import recordedPage from "./fixtures/registry-servers-page.json" with { type: "json" };

const connector = (
  overrides: Pick<ConnectorSummary, "connectorId" | "url" | "source">,
): ConnectorSummary => ({
  serverName: "connector",
  displayName: "Connector",
  auth: { type: "none" },
  status: "connected",
  enabled: true,
  authRevision: 0,
  availability: { type: "all-projects" },
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  ...overrides,
});

const installedConnector = connector({
  connectorId: ConnectorId.make("con_inference0001"),
  url: "https://api.inference.sh/mcp",
  source: { type: "registry", name: "ac.inference.sh/mcp", version: "2.0.1" },
});

const isDiscoverPage = Schema.is(DiscoverPage);
const isDiscoverCatalog = Schema.is(DiscoverCatalog);
const isDiscoverEntry = Schema.is(DiscoverEntry);
const isConnectorSummary = Schema.is(ConnectorSummary);

const unused = Effect.die("not used by Discover");
const listOnlyConnectorRuntime = (
  installed: () => ReadonlyArray<ConnectorSummary>,
): ConnectorRuntimeShape =>
  ({
    listStored: () =>
      Effect.sync(() => ({ revision: 1, connectors: installed(), diagnostics: [] })),
    changes: unused,
    add: () => unused,
    addFromPlugin: () => unused,
    removeByPlugin: () => unused,
    startSignIn: () => unused,
    completeSignIn: () => unused,
    update: () => unused,
    remove: () => unused,
    test: () => unused,
    resolveDelivery: () => unused,
    isGranted: () => unused,
    forward: () => unused,
  }) as unknown as ConnectorRuntimeShape;

/** Stand-in bundled icons for test catalogs. */
const ICON_URIS = {
  semantic: "data:image/png;base64,c2Vt",
  hub: "data:image/svg+xml;base64,aGY=",
  other: "data:image/png;base64,b3RoZXI=",
};

const harness = (respond: (url: URL) => Response, servers?: ReadonlyArray<CuratedServer>) => {
  const requests: URL[] = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      requests.push(url);
      return HttpClientResponse.fromWeb(request, respond(url));
    }),
  );
  return {
    requests,
    layer: (installed?: () => ReadonlyArray<ConnectorSummary>) =>
      Layer.effect(
        ExtensionsDiscover,
        Discover.makeWith(servers === undefined ? {} : { servers }),
      ).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(
          installed === undefined
            ? Layer.empty
            : Layer.succeed(ConnectorRuntime, listOnlyConnectorRuntime(installed)),
        ),
      ),
  };
};

describe("MCP Registry discover", () => {
  it.effect(
    "maps installable, configuration-bound and local-only servers and drops inactive ones",
    () => {
      const http = harness(() => Response.json(recordedPage));
      return Effect.gen(function* () {
        const discover = yield* ExtensionsDiscover;
        const page = yield* discover.search({
          scope: "registry",
          query: "  github ",
          limit: 500,
          cursor: "abc:1.0.0",
        });

        const [request] = http.requests;
        expect(request?.origin + request!.pathname).toBe(Discover.MCP_REGISTRY_SERVERS_URL);
        expect(Object.fromEntries(request!.searchParams)).toEqual({
          search: "github",
          limit: "100",
          cursor: "abc:1.0.0",
          version: "latest",
        });

        const byName = Object.fromEntries(page.entries.map((entry) => [entry.name, entry]));
        // A name or title hit ranks first; the rest keep the registry's order.
        expect(Object.keys(byName)).toEqual([
          "com.mcparmory/github",
          "io.github.0Xflacko/justclip",
          "ac.inference.sh/mcp",
          "academy.apexai/apex-ai-academy",
          "ae.easyvoice/tts",
          "agency.kesey/pretrip",
          "ai.autorfp/mcp",
          "ai.agentrapay/agentra",
        ]);
        expect(page.nextCursor).toBe("io.github.0Xflacko/justclip:0.3.0");

        expect(byName["ac.inference.sh/mcp"]).toMatchObject({
          installable: true,
          remotes: [
            { type: "streamable-http", url: "https://api.inference.sh/mcp", requiresInput: false },
          ],
          installedConnectorId: installedConnector.connectorId,
          publishedAt: "2026-07-27T10:44:51.359634Z",
        });
        expect(byName["ac.inference.sh/mcp"]?.unsupportedReason).toBeUndefined();
        // An optional Authorization header does not block one-click install.
        expect(byName["academy.apexai/apex-ai-academy"]).toMatchObject({
          installable: true,
          remotes: [{ requiresInput: false }],
          repositoryUrl: "https://github.com/ApexAI-Academy/sample-agents",
        });
        expect(byName["academy.apexai/apex-ai-academy"]?.installedConnectorId).toBeUndefined();
        expect(byName["ae.easyvoice/tts"]).toMatchObject({
          installable: false,
          remotes: [{ url: "https://easyvoice.ae/api/mcp", requiresInput: true }],
          unsupportedReason: Discover.UNSUPPORTED_REQUIRES_CONFIGURATION,
        });
        expect(byName["ai.autorfp/mcp"]).toMatchObject({
          installable: false,
          remotes: [{ url: "https://{api_host}/mcp", requiresInput: true }],
          unsupportedReason: Discover.UNSUPPORTED_REQUIRES_CONFIGURATION,
        });
        // npm and PyPI stdio packages run locally through npx and uvx.
        expect(byName["agency.kesey/pretrip"]).toMatchObject({
          installable: true,
          remotes: [],
          localPackage: { runner: "npx", identifier: "pretrip-mcp", version: "1.0.1", args: [] },
        });
        expect(byName["com.mcparmory/github"]).toMatchObject({
          installable: true,
          localPackage: { runner: "uvx", identifier: "mcparmory-github", version: "1.0.6" },
        });
        expect(byName["ai.agentrapay/agentra"]).toMatchObject({
          installable: false,
          remotes: [],
          unsupportedReason: Discover.UNSUPPORTED_TRANSPORT,
        });
        // A remote plus a local package is still installable through its remote.
        expect(byName["io.github.0Xflacko/justclip"]?.installable).toBe(true);
      }).pipe(Effect.provide(http.layer(() => [installedConnector])));
    },
  );

  it("resolves fixed values and defaults before classifying the URL", () => {
    const entry = (remote: object) =>
      Discover.parseRegistryPage(
        JSON.stringify({
          servers: [
            {
              server: { name: "example/x", version: "1.0.0", remotes: [remote] },
              _meta: { "io.modelcontextprotocol.registry/official": { status: "active" } },
            },
          ],
        }),
      )!.entries[0]!;
    expect(
      entry({
        type: "streamable-http",
        url: "https://{region}.example.com/mcp",
        variables: { region: { isRequired: true, default: "eu" } },
      }),
    ).toMatchObject({
      installable: true,
      remotes: [{ url: "https://eu.example.com/mcp", requiresInput: false }],
    });
    // A template whose scheme comes from a variable default.
    expect(
      entry({
        type: "streamable-http",
        url: "{baseUrl}/mcp",
        variables: { baseUrl: { isRequired: true, default: "https://example.com" } },
      }),
    ).toMatchObject({
      installable: true,
      remotes: [{ url: "https://example.com/mcp", requiresInput: false }],
    });
    // A fixed value is used as is and needs no input.
    expect(
      entry({
        type: "streamable-http",
        url: "https://{host}/mcp",
        variables: { host: { value: "fixed.example.com" } },
      }),
    ).toMatchObject({
      installable: true,
      remotes: [{ url: "https://fixed.example.com/mcp", requiresInput: false }],
    });
    // Unresolved templates are listed as needing configuration, not as non-https.
    for (const url of ["{baseUrl}/mcp", "https://{tenant}.example.com/mcp"]) {
      expect(
        entry({ type: "streamable-http", url, variables: { baseUrl: {}, tenant: {} } }),
      ).toMatchObject({
        installable: false,
        remotes: [{ url, requiresInput: true }],
        unsupportedReason: Discover.UNSUPPORTED_REQUIRES_CONFIGURATION,
      });
    }
    // Substitution that yields plain http, a literal http template, or credentials is rejected.
    for (const remote of [
      {
        type: "streamable-http",
        url: "{baseUrl}/mcp",
        variables: { baseUrl: { default: "http://example.com" } },
      },
      { type: "streamable-http", url: "http://{host}/mcp", variables: { host: {} } },
      { type: "streamable-http", url: "http://example.com/mcp" },
      { type: "streamable-http", url: "https://user:secret@example.com/mcp" },
    ]) {
      expect(entry(remote)).toMatchObject({
        installable: false,
        remotes: [],
        unsupportedReason: Discover.UNSUPPORTED_NOT_HTTPS,
      });
    }
    expect(Discover.parseRegistryPage("<html>")).toBeUndefined();
  });

  it("runs the packages it can and says why it can't run the rest", () => {
    const entry = (...packages: ReadonlyArray<object>) =>
      Discover.parseRegistryPage(
        JSON.stringify({
          servers: [
            {
              server: { name: "example/local", version: "1.0.0", packages },
              _meta: { "io.modelcontextprotocol.registry/official": { status: "active" } },
            },
          ],
        }),
      )!.entries[0]!;
    const npm = { registryType: "npm", identifier: "@acme/mcp", version: "2.3.3" };
    // npx -y is what Scient runs already, so it is not passed again.
    expect(entry({ ...npm, runtimeArguments: [{ type: "named", name: "-y" }] })).toMatchObject({
      installable: true,
      localPackage: { runner: "npx", identifier: "@acme/mcp", args: [] },
    });
    const sha256 = "a".repeat(64);
    expect(
      entry({ registryType: "mcpb", identifier: "https://example.com/a.mcpb", fileSha256: sha256 }),
    ).toMatchObject({
      installable: true,
      localBundle: { url: "https://example.com/a.mcpb", sha256 },
    });
    // The first package's reason is shown when none of them can run.
    for (const [packages, reason] of [
      [[{ registryType: "oci", identifier: "acme/mcp" }, npm], undefined],
      [[{ registryType: "oci", identifier: "acme/mcp" }], "Runs in Docker"],
      [[{ registryType: "nuget", identifier: "Acme.Mcp" }], "Runs from .NET (NuGet) packages"],
      [[{ ...npm, transport: { type: "sse" } }], "Runs here as a sse server"],
      [
        [{ ...npm, runtimeArguments: [{ type: "named", name: "--package" }] }],
        "Needs runner options Scient doesn't pass (--package)",
      ],
      // regression: an option that did not decode skipped the package: "Publishes no remote endpoint".
      [
        [{ ...npm, runtimeArguments: [{ type: "named", name: "--registry", isRequired: "yes" }] }],
        "Needs runner options Scient doesn't pass (an option it can't read)",
      ],
      [[{ registryType: "npm" }], "listed in a form Scient can't read"],
      [
        [{ ...npm, packageArguments: [{ type: "named", name: "--root", isRequired: true }] }],
        "Needs a value for --root",
      ],
      [[{ registryType: "mcpb", identifier: "http://example.com/a.mcpb" }], "checksum"],
    ] as const) {
      const shown = entry(...packages);
      if (reason === undefined) expect(shown.installable).toBe(true);
      else
        expect(shown).toMatchObject({
          installable: false,
          unsupportedReason: expect.stringContaining(reason),
        });
    }
  });

  it.effect("finds every word of a query, not only the phrase, and ranks name hits first", () => {
    const server = (name: string, title: string, description: string) => ({
      server: {
        name,
        title,
        description,
        version: "1.0.0",
        remotes: [{ type: "streamable-http", url: `https://${name.replaceAll("/", ".")}/mcp` }],
      },
      _meta: { "io.modelcontextprotocol.registry/official": { status: "active", isLatest: true } },
    });
    const pages: Record<string, unknown[]> = {
      // The registry matches the text as one phrase: "google drive" finds nothing.
      "google drive": [],
      "google-drive": [server("io.example/gdrive", "Google Drive", "Files in Drive.")],
      google: [
        server("io.example/rent", "Rent a car", "Drive away today, found on Google Maps."),
        server("io.example/gdrive", "Google Drive", "Files in Drive."),
        server("io.example/gmail", "Gmail", "Google mail."),
      ],
    };
    const http = harness((url) =>
      Response.json({
        servers: pages[url.searchParams.get("search") ?? ""] ?? [],
        metadata: { count: 0 },
      }),
    );
    return Effect.gen(function* () {
      const discover = yield* ExtensionsDiscover;
      const page = yield* discover.search({ scope: "registry", query: "Google Drive" });
      expect(http.requests.map((url) => url.searchParams.get("search")).toSorted()).toEqual([
        "Google Drive",
        "google",
        "google-drive",
      ]);
      expect(page.entries.map((entry) => entry.name)).toEqual([
        "io.example/gdrive",
        "io.example/rent",
      ]);
      expect(page.nextCursor).toBeUndefined();
      expect(page.message).toBeUndefined();
    }).pipe(Effect.provide(http.layer()));
  });
});

it.effect("keeps paging a search whose word holds other punctuation", () => {
  const http = harness(() =>
    Response.json({ servers: [], metadata: { count: 0, nextCursor: "second" } }),
  );
  return Effect.gen(function* () {
    const discover = yield* ExtensionsDiscover;
    const page = yield* discover.search({ scope: "registry", query: "AT&T" });
    expect(page.nextCursor).toBe("second");
    expect(http.requests.map((url) => url.searchParams.get("search"))).toEqual(["AT&T"]);
  }).pipe(Effect.provide(http.layer()));
});

it.effect("ranks Registry servers by their own name, not by where they were published", () => {
  const server = (name: string, title?: string, url = `https://${name}/mcp`) => ({
    server: {
      name,
      ...(title === undefined ? {} : { title }),
      description: "A server.",
      version: "1.0.0",
      remotes: [{ type: "streamable-http", url }],
    },
    _meta: { "io.modelcontextprotocol.registry/official": { status: "active", isLatest: true } },
  });
  const http = harness(() =>
    Response.json({
      servers: [
        server("io.github.someone/justclip"),
        server("com.bulk/one", "GitHub one"),
        server("com.bulk/two", "GitHub two"),
        server("com.local/app", "GitHub app", "http://localhost/mcp"),
        server("com.other/three", "GitHub three"),
      ],
      metadata: { count: 5 },
    }),
  );
  return Effect.gen(function* () {
    const discover = yield* ExtensionsDiscover;
    const page = yield* discover.search({ scope: "registry", query: "github" });
    expect(page.entries.map((entry) => entry.name)).toEqual([
      "com.bulk/one",
      "com.other/three",
      "com.bulk/two",
      "com.local/app",
      "io.github.someone/justclip",
    ]);
  }).pipe(Effect.provide(http.layer()));
});

const curated = (
  id: string,
  categories: CuratedServer["categories"],
  extra: Partial<CuratedServer> = {},
): CuratedServer => ({
  id,
  displayName: id,
  tagline: `${id} tagline`,
  description: `${id} description.`,
  url: `https://${id}.example/mcp`,
  categories,
  websiteUrl: `https://${id}.example`,
  icon: ICON_URIS.other,
  ...extra,
});

const CURATED_FIXTURE: ReadonlyArray<CuratedServer> = [
  // Declared in an order that differs from the section order.
  curated("figure", ["figures"]),
  curated("semantic", ["most-used", "papers"], {
    tagline: "Search papers and citations",
    icon: ICON_URIS.semantic,
  }),
  curated("warehouse", ["data", "papers"]),
  ...Array.from({ length: 7 }, (_, index) => curated(`paper-${index}`, ["papers"])),
  curated("hub", ["most-used", "data"], {
    url: "https://hub.example/mcp/",
    registry: { name: "ac.inference.sh/mcp", version: "2.0.1" },
    icon: ICON_URIS.hub,
  }),
  curated("lab", ["data"]),
];

describe("curated Discover catalog", () => {
  it.effect("resolves installation live by registry name or canonical URL", () => {
    const http = harness(() => Response.json(recordedPage), CURATED_FIXTURE);
    let installed: ReadonlyArray<ConnectorSummary> = [];
    return Effect.gen(function* () {
      const discover = yield* ExtensionsDiscover;
      const before = yield* discover.catalog();
      expect(
        before.sections
          .flatMap((section) => section.entries)
          .some((entry) => entry.installedConnectorId !== undefined),
      ).toBe(false);
      installed = [
        // Added by URL: matched although the stored URL has a trailing slash.
        connector({
          connectorId: ConnectorId.make("con_semantic0001"),
          url: "https://semantic.example/mcp/",
          source: { type: "url" },
        }),
        // Added from the registry under another URL: matched by name.
        connector({
          connectorId: ConnectorId.make("con_hubregistry1"),
          url: "https://elsewhere.example/mcp",
          source: { type: "registry", name: "ac.inference.sh/mcp", version: "2.0.1" },
        }),
      ];
      const after = yield* discover.catalog();
      const featured = after.sections[0]!.entries;
      expect(featured.map((entry) => entry.installedConnectorId)).toEqual([
        "con_semantic0001",
        "con_hubregistry1",
      ]);
      const search = yield* discover.search({
        scope: "curated",
        category: "papers",
        query: "SEMANTIC",
      });
      expect(search.entries.map((entry) => entry.installedConnectorId)).toEqual([
        "con_semantic0001",
      ]);
    }).pipe(Effect.provide(http.layer(() => installed)));
  });

  it.effect(
    "names and browses only categories the client decodes; older clients get the old ones",
    () =>
      Effect.gen(function* () {
        const discover = yield* ExtensionsDiscover;
        const catalog = yield* discover.catalog();
        // What clients decoded before they sent `knownCategories`.
        const OlderCategory = Schema.Literals([
          "most-used",
          "papers",
          "biology",
          "code",
          "data",
          "physics-math",
          "files",
          "communication",
          "projects",
          "figures",
          "chemistry",
          "earth",
          "social-science",
        ]);
        const decodesForOlder = Schema.is(Schema.Array(OlderCategory));
        const named = (value: DiscoverCatalog) =>
          value.sections.flatMap((section) => [
            section.category,
            ...section.entries.flatMap((entry) => entry.categories),
          ]);
        expect(decodesForOlder(named(catalog))).toBe(false);
        // A request without the field, as the RPC handlers answer it.
        const knownCategories = requestKnownCategories(undefined);
        const older = forClientCategories(knownCategories);
        const olderCatalog = older.catalog(yield* discover.catalog({ knownCategories }));
        expect(decodesForOlder(named(olderCatalog))).toBe(true);
        const huggingFace = olderCatalog.sections[0]?.entries.find(
          (entry) => entry.title === "Hugging Face",
        );
        expect(huggingFace?.categories).toEqual(["most-used", "code", "data"]);
        // Every category an entry names lists that entry, so details and browsing agree.
        for (const section of olderCatalog.sections) {
          const browsed = older.page(
            yield* discover.search({
              scope: "curated",
              category: section.category,
              knownCategories,
            }),
          );
          expect(browsed.entries.length).toBe(section.total);
          expect(
            browsed.entries.every((entry) => entry.categories.includes(section.category)),
          ).toBe(true);
          for (const entry of olderCatalog.sections.flatMap((other) => other.entries))
            if (entry.categories.includes(section.category))
              expect(browsed.entries.map((listed) => listed.name)).toContain(entry.name);
        }
        // Kaggle (Data, AI & ML) is named under Code for an older client, so Code lists it.
        const olderCode = yield* discover.search({
          scope: "curated",
          category: "code",
          knownCategories,
        });
        expect(olderCode.entries.map((entry) => entry.title)).toContain("Kaggle");
        const page = yield* discover.search({ scope: "curated", query: "Vercel", knownCategories });
        const olderPage = older.page(page);
        expect(olderPage.entries.length).toBeGreaterThan(0);
        expect(decodesForOlder(olderPage.entries.flatMap((entry) => entry.categories))).toBe(true);
        expect(
          forClientCategories(ExtensionCategory.literals).catalog(
            yield* discover.catalog({ knownCategories: ExtensionCategory.literals }),
          ),
        ).toEqual(catalog);
      }).pipe(
        Effect.provide(
          harness(() => {
            throw new Error("No registry expected");
          }).layer(),
        ),
      ),
  );

  it.effect("recognises an installed tenant without treating foreign hosts as that service", () => {
    const http = harness(() => {
      throw new Error("No registry expected");
    });
    return Effect.gen(function* () {
      const discover = yield* ExtensionsDiscover;
      const found = yield* discover.search({ scope: "curated", query: "Benchling lab" });
      expect(found.entries[0]?.installedConnectorId).toBe("con_benchling0001");
      const icons = yield* discover.connectorIcons([
        "https://lab.mcp.benchling.com/mcp",
        "https://lab.mcp.benchling.com.evil/mcp",
      ]);
      expect(icons.has("https://lab.mcp.benchling.com/mcp")).toBe(true);
      expect(icons.has("https://lab.mcp.benchling.com.evil/mcp")).toBe(false);
    }).pipe(
      Effect.provide(
        http.layer(() => [
          connector({
            connectorId: ConnectorId.make("con_benchling0001"),
            url: "https://lab.mcp.benchling.com/mcp",
            source: { type: "url" },
          }),
        ]),
      ),
    );
  });
});

describe("bundled curated icons", () => {
  it.effect("reach every shipped entry and connector immediately, without the network", () => {
    const http = harness(() => Response.json(recordedPage));
    return Effect.gen(function* () {
      const discover = yield* ExtensionsDiscover;
      const catalog = yield* discover.catalog();
      expect(isDiscoverCatalog(catalog)).toBe(true);
      const all = yield* discover.search({ scope: "curated" });
      expect(all.entries).toHaveLength(CURATED_SERVERS.length);
      expect(all.entries.filter((entry) => entry.iconUrl === undefined)).toEqual([]);
      const deepwiki = yield* discover.entry({ name: "scient.curated/deepwiki" });
      expect(isDiscoverEntry(deepwiki)).toBe(true);
      // The inventory decorates connectors from this map, keyed by the given URL.
      const url = "https://MCP.deepwiki.com/mcp/";
      const icons = yield* discover.connectorIcons([url, "https://unknown.example/mcp"]);
      expect([...icons.keys()]).toEqual([url]);
      const summary = connector({
        connectorId: ConnectorId.make("con_deepwiki0001"),
        url,
        source: { type: "url" },
      });
      expect(isConnectorSummary({ ...summary, iconUrl: icons.get(url) })).toBe(true);
      expect(icons.get(url)).toBe(deepwiki.iconUrl);
      expect(http.requests).toHaveLength(0);
    }).pipe(Effect.provide(http.layer()));
  });
});

describe("curated names for connectors", () => {
  it("finds the curated server for a connector URL, compared canonically", () => {
    expect(curatedServerForUrl("https://MCP.deepwiki.com/mcp/")?.displayName).toBe("DeepWiki");
    expect(curatedServerForUrl("https://mcp.deepwiki.com/mcp#tools")?.displayName).toBe("DeepWiki");
    expect(curatedServerForUrl("https://mcp.deepwiki.com/other")).toBeUndefined();
    expect(curatedServerForUrl("https://pubmed.mcp.claude.com/mcp")?.id).toBe("pubmed");
    expect(curatedServerForUrl("https://unknown.example/mcp")).toBeUndefined();
    expect(curatedServerForUrl("https://my-lab.mcp.benchling.com/mcp")?.id).toBe("benchling-lab");
    expect(curatedServerForUrl("https://my-lab.mcp.benchling.com.evil/mcp")).toBeUndefined();
  });
});

/** The registry answers search pages, one known server by name, and 404 otherwise. */
const registryRoutes = (url: URL) => {
  const byName = url.pathname.match(/^\/v0\.1\/servers\/([^/]+)\/versions\/latest$/u);
  if (byName === null) return Response.json(recordedPage);
  const known = recordedPage.servers.find(
    (entry) => entry.server.name === decodeURIComponent(byName[1]!),
  );
  return known === undefined
    ? Response.json({ error: "not found" }, { status: 404 })
    : Response.json(known);
};

describe("Discover entry lookup and global search", () => {
  it.effect("resolves registry entries by exact name, with curated presentation", () => {
    const http = harness(registryRoutes, CURATED_FIXTURE);
    return Effect.gen(function* () {
      const discover = yield* ExtensionsDiscover;
      // Curated and registry-listed: answered from the curated catalog.
      expect(yield* discover.entry({ name: "ac.inference.sh/mcp" })).toMatchObject({
        title: "hub",
        tagline: "hub tagline",
        installedConnectorId: installedConnector.connectorId,
      });
      expect(http.requests).toHaveLength(0);
      const registryOnly = yield* discover.entry({ name: "ae.easyvoice/tts" });
      expect(registryOnly).toMatchObject({
        name: "ae.easyvoice/tts",
        categories: [],
        installable: false,
      });
      expect(http.requests.map((url) => url.pathname)).toEqual([
        "/v0.1/servers/ae.easyvoice%2Ftts/versions/latest",
      ]);
    }).pipe(Effect.provide(http.layer(() => [installedConnector])));
  });
});

it.effect("finds a subject's picks when no server names it, and the most used first", () => {
  const http = harness(() => Response.json({ servers: [] }));
  return Effect.gen(function* () {
    const discover = yield* ExtensionsDiscover;
    const names = (query: string) =>
      discover
        .search({ scope: "curated", query })
        .pipe(Effect.map((page) => page.entries.map((entry) => entry.title)));
    const papers = yield* names("articles");
    expect(papers[0]).toBe("PubMed");
    expect(papers).not.toContain("Slack");
    expect(yield* names("chemistry")).toContain("ChEMBL");
    expect((yield* names("github"))[0]).toBe("GitHub");
    // Known by its id: the name shown is Weights & Biases.
    expect(yield* names("wandb")).toEqual(["Weights & Biases"]);
    const subject = yield* discover.search({ scope: "curated", query: "chemistry" });
    expect(subject.bySubject).toBe(true);
    expect(
      (yield* discover.search({ scope: "curated", query: "pubmed" })).bySubject,
    ).toBeUndefined();
    expect(yield* names("zzzz")).toEqual([]);
    // Letters inside another word name no subject: "hemist" is in "chemistry".
    expect(yield* names("hemist")).toEqual([]);
  }).pipe(Effect.provide(http.layer()));
});

describe("split Discover search", () => {
  /** A registry that never answers: any registry access would hang the call. */
  const hangingRegistry = () => {
    const requests: URL[] = [];
    const layer = Layer.effect(
      ExtensionsDiscover,
      Discover.makeWith({ servers: CURATED_FIXTURE }),
    ).pipe(
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => requests.push(new URL(request.url))).pipe(
              Effect.andThen(Effect.never),
            ),
          ),
        ),
      ),
      Layer.provide(
        Layer.succeed(
          ConnectorRuntime,
          listOnlyConnectorRuntime(() => []),
        ),
      ),
    );
    return { requests, layer };
  };

  it.effect("answers curated searches locally, even while the registry hangs", () => {
    const registry = hangingRegistry();
    return Effect.gen(function* () {
      const discover = yield* ExtensionsDiscover;
      // Curated-only and outside every preview, matched across all categories.
      const outside = yield* discover.search({ scope: "curated", query: "paper-6" });
      expect(outside.entries.map((entry) => entry.name)).toEqual(["scient.curated/paper-6"]);
      expect(outside.nextCursor).toBeUndefined();
      // The papers, by name, then a preview entry matched by its tagline, with its icon.
      const papers = yield* discover.search({ scope: "curated", query: "paper" });
      expect(papers.entries.map((entry) => entry.name)).toEqual([
        ...Array.from({ length: 7 }, (_, index) => `scient.curated/paper-${index}`),
        "scient.curated/semantic",
      ]);
      expect(papers.entries.at(-1)?.iconUrl).toBe("data:image/png;base64,c2Vt");
      // An empty query is the whole catalog, in catalog order.
      const all = yield* discover.search({ scope: "curated" });
      expect(all.entries.map((entry) => entry.title)).toEqual(
        CURATED_FIXTURE.map((server) => server.id),
      );
      expect(isDiscoverPage(papers)).toBe(true);
      expect(registry.requests).toHaveLength(0);
    }).pipe(Effect.provide(registry.layer));
  });
});
