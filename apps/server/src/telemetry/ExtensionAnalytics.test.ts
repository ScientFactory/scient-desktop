import { normalizeInheritedEvent } from "@scientfactory/analytics";
import type { ServerProvider } from "@t3tools/contracts";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import type { ConnectorRecord } from "../scient/extensions/connectors/ConnectorStateStore.ts";
import {
  connectorChangeEvents,
  connectorInventoryEvents,
  connectorCredentialChanges,
  connectorFacts,
  createConnectorCredentialCauses,
  createConnectorOutages,
  createProviderExtensionAnalyticsMapper,
  INVENTORY_INTERVAL_MS,
  storeEntryFacts,
} from "./ExtensionAnalytics.ts";

/** What leaves the machine: the event after the contract's normalizer and wire checks. */
const wire = (event: { readonly name: string; readonly properties: object } | undefined) =>
  event === undefined
    ? undefined
    : normalizeInheritedEvent(event.name, event.properties as Record<string, unknown>, {
        appVersion: "1.0.0",
        buildChannel: "stable",
      })?.properties;

const record = (
  overrides: Omit<Partial<ConnectorRecord>, "connectorId"> & { readonly connectorId?: string },
): ConnectorRecord =>
  ({
    connectorId: "c1",
    serverName: "notion",
    displayName: "Notion",
    url: "https://mcp.notion.com/mcp?token=secret",
    source: { type: "url" },
    auth: { type: "oauth" },
    status: "needs-auth",
    enabled: true,
    authRevision: 0,
    availability: { type: "all-projects" },
    createdAt: "2026-11-17T00:00:00.000Z",
    updatedAt: "2026-11-17T00:00:00.000Z",
    ...overrides,
  }) as ConnectorRecord;

describe("connectorFacts", () => {
  it("names a hosted connector by its host, never its address or the names a person chose", () => {
    expect(connectorFacts(record({}))).toEqual({
      extensionKind: "connector",
      connector: "mcp.notion.com",
      connectorSource: "url",
      connectorHost: "mcp.notion.com",
    });
  });

  it("names a registry or catalog connector by that name, and a local one by none", () => {
    expect(
      connectorFacts(
        record({ source: { type: "registry", name: "io.github.example/papers" } as never }),
      ),
    ).toMatchObject({ connector: "io.github.example/papers", connectorSource: "registry" });
    const local = connectorFacts(
      record({
        serverName: "jane-lab-db",
        displayName: "Jane's lab database",
        source: { type: "local" } as never,
        local: { kind: "command" } as never,
      }),
    );
    expect(local).toEqual({
      extensionKind: "connector",
      connectorSource: "local",
      localKind: "command",
    });
  });
});

describe("connectorChangeEvents", () => {
  it("reports adds, sign-ins, switches and removals", () => {
    const notion = record({});
    const github = record({ connectorId: "c2", serverName: "github", displayName: "GitHub" });
    const changes = connectorChangeEvents(
      [notion, github],
      [
        { ...notion, status: "connected", authRevision: 1, enabled: false },
        record({ connectorId: "c3", serverName: "gmail", displayName: "Gmail" }),
      ],
    ).map((event) => event.properties.change);
    expect(changes).toEqual(["connected", "disabled", "added", "removed"]);
  });

  it("tells a lost sign-in from a replaced one", () => {
    const connected = record({ status: "connected", authRevision: 1 });
    expect(
      connectorChangeEvents([connected], [{ ...connected, status: "needs-auth" }])[0]?.properties,
    ).toMatchObject({ change: "needs_sign_in", previousStatus: "connected" });
    expect(
      connectorChangeEvents([connected], [{ ...connected, authRevision: 2 }])[0]?.properties.change,
    ).toBe("credential_replaced");
  });
});

describe("connectorCredentialChanges", () => {
  const notion = { kind: "connector", id: "c1", site: "mcp.notion.com" };
  it("counts sign-ins, new credentials, losses while connected and removals", () => {
    const connected = record({ status: "connected", authRevision: 1 });
    const keyed = record({
      connectorId: "c2",
      auth: { type: "credential" } as ConnectorRecord["auth"],
      status: "connected",
    });
    const open = record({ connectorId: "c3", auth: { type: "none" }, status: "connected" });
    expect(connectorCredentialChanges([record({})], [connected])).toEqual([
      { change: "signed_in", credential: notion },
    ]);
    expect(connectorCredentialChanges([connected], [{ ...connected, authRevision: 2 }])).toEqual([
      { change: "signed_in", credential: notion },
    ]);
    expect(
      connectorCredentialChanges([connected, keyed], [{ ...connected, status: "needs-auth" }]),
    ).toEqual([
      { change: "broke", credential: notion },
      { change: "removed", credential: { kind: "connector", id: "c2", site: "mcp.notion.com" } },
    ]);
    // Still waiting for its first sign-in, or holding no credential: nothing to count.
    expect(connectorCredentialChanges([record({})], [record({ enabled: false })])).toEqual([]);
    expect(connectorCredentialChanges([open], [{ ...open, status: "needs-auth" }])).toEqual([]);
  });
});

describe("createConnectorCredentialCauses", () => {
  const connected = record({ status: "connected", authRevision: 1 });
  const lost = { ...connected, status: "needs-auth" as const, authRevision: 2 };

  effectIt.effect("names the cause the code around the write gave, and a check's otherwise", () =>
    Effect.gen(function* () {
      const causes = createConnectorCredentialCauses();
      const seen = yield* Effect.sync(() => causes.actions([connected], [lost])).pipe(
        causes.around("c1", { type: "broke", detectedBy: "connector_call", state: "revoked" }),
      );
      expect(seen).toMatchObject([
        { type: "broke", detectedBy: "connector_call", state: "revoked" },
      ]);
      // The cause ends with its write.
      expect(causes.actions([connected], [lost])).toMatchObject([
        { type: "broke", detectedBy: "status_probe", state: "unknown" },
      ]);
    }),
  );

  effectIt.effect(
    "ends a sign-in the person's move dropped, and signs nothing in for one it kept",
    () =>
      Effect.gen(function* () {
        const causes = createConnectorCredentialCauses();
        const moved = (after: typeof connected) =>
          Effect.sync(() => causes.actions([connected], [after])).pipe(
            causes.around("c1", { type: "moved" }),
          );
        expect(yield* moved(lost)).toMatchObject([{ type: "forget" }]);
        expect(yield* moved({ ...connected, authRevision: 2 })).toEqual([]);
      }),
  );
});

describe("createProviderExtensionAnalyticsMapper", () => {
  const provider = {
    driver: "codex",
    instanceId: "codex",
    plugins: [
      {
        id: "gmail@openai-curated",
        name: "gmail",
        displayName: "Gmail",
        // Codex reports a marketplace by its display name; its id names the catalog.
        marketplace: "OpenAI Curated",
        source: "remote",
        enabled: true,
      },
    ],
    mcpServers: [{ name: "linear", status: "needs-auth", toolCount: 12 }],
  } as unknown as ServerProvider;

  it("reports each plugin and server once per state, a server by no name of the person's", () => {
    const mapper = createProviderExtensionAnalyticsMapper();
    expect(mapper.observe([provider], 0).map((event) => event.properties)).toEqual([
      {
        owner: "codex",
        providerInstanceKind: "default",
        extensionKind: "plugin",
        plugin: "gmail",
        marketplace: "openai-curated",
        pluginSource: "remote",
        enabled: true,
      },
      {
        owner: "codex",
        providerInstanceKind: "default",
        extensionKind: "mcp_server",
        status: "needs-auth",
        toolCount: 12,
      },
    ]);
    expect(mapper.observe([provider], 1000)).toEqual([]);
    const signedIn = {
      ...provider,
      mcpServers: [{ name: "linear", status: "connected", toolCount: 12 }],
    } as unknown as ServerProvider;
    expect(mapper.observe([signedIn], 2000).map((event) => event.properties.status)).toEqual([
      "connected",
    ]);
  });

  it("counts two unnamed servers apart, and reports the whole inventory again a day later", () => {
    const mapper = createProviderExtensionAnalyticsMapper();
    const two = {
      ...provider,
      plugins: [],
      mcpServers: [
        { name: "jane-notes", status: "connected", toolCount: 3 },
        { name: "lab-db", status: "connected", toolCount: 3 },
      ],
    } as unknown as ServerProvider;
    expect(mapper.observe([two], 0)).toHaveLength(2);
    expect(mapper.observe([two], INVENTORY_INTERVAL_MS - 1)).toEqual([]);
    expect(mapper.observe([two], INVENTORY_INTERVAL_MS)).toHaveLength(2);
    expect(JSON.stringify(mapper.observe([two], 3 * INVENTORY_INTERVAL_MS))).not.toContain(
      "lab-db",
    );
  });
});

describe("storeEntryFacts", () => {
  it("names a store entry only from a public marketplace", () => {
    expect(storeEntryFacts("notion@claude-plugins-official")).toEqual({
      plugin: "notion",
      marketplace: "claude-plugins-official",
    });
    // A marketplace the person added is listed by the store too; its name and plugins are theirs.
    expect(storeEntryFacts("private-protocols@lab-marketplace")).toEqual({});
    expect(storeEntryFacts("scient.zotero")).toEqual({});
    expect(storeEntryFacts("npm:@lab/private-research")).toEqual({});
    expect(storeEntryFacts(undefined)).toEqual({});
  });
});

describe("a person's own plugins", () => {
  const ownPlugins = {
    driver: "scient",
    instanceId: "scient",
    plugins: [
      // A Scient Agent npm package: its scope is not a marketplace.
      {
        id: "npm:@lab/private-research",
        name: "@lab/private-research",
        source: "local",
        enabled: true,
      },
      { id: "private-lab-project", name: "private-lab-project", source: "local", enabled: true },
      // A marketplace the person added from a local folder (`/plugin marketplace add ./lab`).
      {
        id: "claude:user:private-protocols@lab-marketplace:0",
        name: "private-protocols@lab-marketplace",
        marketplace: "lab-marketplace",
        source: "local",
        enabled: true,
      },
      // A Codex marketplace of the person's own, reported by its display name.
      {
        id: "lab-tools@lab-marketplace",
        name: "lab-tools",
        marketplace: "Lab Marketplace",
        source: "local",
        enabled: true,
      },
      {
        id: "claude:user:notion@claude-plugins-official:0",
        name: "notion@claude-plugins-official",
        marketplace: "claude-plugins-official",
        source: "local",
        enabled: true,
      },
    ],
    mcpServers: [
      { name: "lab-notes", pluginId: "private-lab-project", status: "connected" },
      {
        name: "protocols",
        pluginId: "claude:user:private-protocols@lab-marketplace:0",
        status: "connected",
      },
      {
        name: "notion",
        pluginId: "claude:user:notion@claude-plugins-official:0",
        status: "connected",
      },
    ],
  } as unknown as ServerProvider;
  const fromPlugin = record({
    serverName: "private-lab-project",
    url: "https://mcp.notion.com/mcp",
    source: { type: "plugin", pluginId: "private-lab-project" } as never,
  });

  it("never leave the machine by name; only a public marketplace's plugin is named", () => {
    const sent = [
      ...createProviderExtensionAnalyticsMapper().observe([ownPlugins], 0),
      ...connectorInventoryEvents([fromPlugin]),
      ...createConnectorOutages().toolCall(fromPlugin, "error", { failureClass: "failed" }, 0),
    ].map(wire);
    expect(JSON.stringify(sent)).not.toMatch(/private|lab|npm|protocols/iu);
    expect(sent.filter((event) => event?.plugin !== undefined)).toEqual([
      expect.objectContaining({
        extensionKind: "plugin",
        plugin: "notion",
        marketplace: "claude-plugins-official",
      }),
      expect.objectContaining({
        extensionKind: "mcp_server",
        plugin: "notion",
        marketplace: "claude-plugins-official",
      }),
    ]);
    // The person's own plugins still count, by where they come from.
    expect(sent.filter((event) => event?.extensionKind === "plugin")).toHaveLength(5);
    expect(sent).toContainEqual(
      expect.objectContaining({ extensionKind: "plugin", pluginSource: "local" }),
    );
  });

  it("are dropped by the contract even when a producer sends one", () => {
    expect(
      wire({
        name: "extension.observed",
        properties: { extensionKind: "plugin", plugin: "private-lab-project" },
      }),
    ).not.toHaveProperty("plugin");
    expect(
      wire({
        name: "extension.broke",
        properties: { connectorSource: "plugin", plugin: "private-lab-project" },
      }),
    ).not.toHaveProperty("plugin");
    expect(
      wire({ name: "feature.used", properties: { feature: "x", plugin: "private-lab-project" } }),
    ).not.toHaveProperty("plugin");
    // Nor with a marketplace whose name is not a public catalog's.
    const own = wire({
      name: "extension.observed",
      properties: {
        extensionKind: "plugin",
        plugin: "private-protocols",
        marketplace: "lab-marketplace",
      },
    });
    expect(own).not.toHaveProperty("plugin");
    expect(own).not.toHaveProperty("marketplace");
  });
});

describe("what an extension event never carries", () => {
  it("names a plugin only when every marketplace it gives is the same public catalog", () => {
    const sent = createProviderExtensionAnalyticsMapper()
      .observe(
        [
          {
            driver: "codex",
            instanceId: "codex",
            plugins: [
              // A person's own marketplace whose display name copies a public catalog's id.
              {
                id: "private-notes@lab-market",
                name: "private-notes",
                marketplace: "openai-curated",
                source: "local",
                enabled: true,
              },
              // A public catalog's id under another marketplace's display name.
              {
                id: "private-notes@openai-curated",
                name: "private-notes",
                marketplace: "Lab Market",
                source: "local",
                enabled: true,
              },
            ],
          } as unknown as ServerProvider,
        ],
        0,
      )
      .map(wire);
    expect(JSON.stringify(sent)).not.toMatch(/private|lab/iu);
    expect(sent).toEqual([
      expect.objectContaining({ extensionKind: "plugin", pluginSource: "local" }),
      expect.objectContaining({ extensionKind: "plugin", pluginSource: "local" }),
    ]);
    expect(sent.some((event) => event?.plugin !== undefined)).toBe(false);
  });

  it("drops instance ids, a private plugin's version and scope, local tool names and stray fields", () => {
    const observed = createProviderExtensionAnalyticsMapper()
      .observe(
        [
          {
            driver: "claudeAgent",
            instanceId: "jane-private-lab-claude",
            plugins: [
              {
                id: "claude:user:protocols@lab-marketplace:0",
                name: "protocols@lab-marketplace",
                marketplace: "lab-marketplace",
                version: "1.2.3-private-lab",
                scope: "private-lab-scope",
                source: "local",
                enabled: true,
              },
              {
                id: "claude:user:notion@claude-plugins-official:0",
                name: "notion@claude-plugins-official",
                marketplace: "claude-plugins-official",
                version: "2.0.1-private-lab",
                scope: "user",
                source: "local",
                enabled: true,
              },
            ],
          } as unknown as ServerProvider,
        ],
        0,
      )
      .map(wire);
    expect(JSON.stringify(observed)).not.toMatch(/private|lab|jane/iu);
    expect(observed).toEqual([
      expect.objectContaining({ owner: "claudeAgent", providerInstanceKind: "custom" }),
      expect.objectContaining({ plugin: "notion", scope: "user" }),
    ]);
    // A producer that still sends them is cut at the contract.
    const forged = [
      wire({
        name: "extension.tool.called",
        properties: {
          owner: "scient",
          extensionKind: "connector",
          connectorSource: "local",
          localKind: "command",
          tool: "private_protocol_search",
          callerProviderInstance: "jane-private-lab-claude",
          callerProvider: "jane-private-lab-claude",
          outcome: "ok",
        },
      }),
      wire({
        name: "extension.observed",
        properties: {
          owner: "codex",
          providerInstance: "jane-private-lab-codex",
          extensionKind: "plugin",
          pluginSource: "private-lab-source",
          version: "1.2.3-private-lab",
          labNotes: "private",
        },
      }),
      wire({
        name: "feature.used",
        properties: { feature: "providers.plugin.action", providerInstance: "jane-private-lab" },
      }),
    ];
    expect(JSON.stringify(forged)).not.toMatch(/private|lab|jane/iu);
    expect(forged[0]).toMatchObject({ owner: "scient", outcome: "ok", connectorSource: "local" });
    // A registry connector's tools are public, and named.
    expect(
      wire({
        name: "extension.tool.called",
        properties: {
          owner: "scient",
          connector: "io.github.example/papers",
          connectorSource: "registry",
          tool: "search_papers",
          callerProvider: "codex",
          outcome: "ok",
        },
      }),
    ).toMatchObject({ tool: "search_papers", callerProvider: "codex" });
  });
});

describe("createConnectorOutages", () => {
  const registry = record({
    serverName: "my-private-lab-server",
    displayName: "My private lab",
    url: "https://papers.example.org/mcp?token=secret",
    source: { type: "registry", name: "io.github.example/papers", version: "1.0.0" },
  });

  it("reports one break per spell and its end with how long it lasted", () => {
    const outages = createConnectorOutages();
    expect(outages.toolCall(registry, "ok", {}, 0)).toEqual([]);
    expect(outages.toolCall(registry, "error", { failureClass: "failed" }, 1_000)).toEqual([
      {
        name: "extension.broke",
        properties: {
          owner: "scient",
          extensionKind: "connector",
          connector: "io.github.example/papers",
          connectorSource: "registry",
          site: "papers.example.org",
          failureClass: "failed",
        },
      },
    ]);
    expect(
      outages.toolCall(registry, "error", { failureClass: "http", httpStatus: 502 }, 2_000),
    ).toEqual([]);
    expect(outages.toolCall(registry, "ok", {}, 61_000)).toMatchObject([
      { name: "extension.restored", properties: { sinceBrokeMs: 60_000, failedCalls: 2 } },
    ]);
    expect(outages.toolCall(registry, "ok", {}, 62_000)).toEqual([]);
    expect(
      JSON.stringify(outages.toolCall(registry, "error", { failureClass: "failed" }, 0)),
    ).not.toMatch(/private|secret|token/u);
  });

  it("does not count a refused key, a busy connector or a tool's own client error as a break", () => {
    const outages = createConnectorOutages();
    for (const detail of [
      // A lost sign-in is the person's to renew; the service may be fine.
      { failureClass: "lost" },
      { failureClass: "rejected" },
      { failureClass: "busy" },
      { failureClass: "session_gone" },
      { failureClass: "http", httpStatus: 404 },
    ])
      expect(outages.toolCall(registry, "error", detail, 0)).toEqual([]);
    expect(outages.toolCall(registry, "denied", { failureClass: "needs-auth" }, 0)).toEqual([]);
  });

  it("leaves out a name the person chose", () => {
    const outages = createConnectorOutages();
    const [broke] = outages.toolCall(
      record({ source: { type: "url" }, serverName: "my-private-lab-server" }),
      "error",
      { failureClass: "not_mcp" },
      0,
    );
    expect(broke?.properties).not.toHaveProperty("connector");
    expect(JSON.stringify(broke)).not.toContain("private");
  });
});
