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
  INVENTORY_BATCH,
  INVENTORY_INTERVAL_MS,
  pluginFacts,
} from "./ExtensionAnalytics.ts";

/** What leaves the machine: the event after the contract's normalizer and wire checks. */
const wire = (event: { readonly name: string; readonly properties: object } | undefined) =>
  event === undefined
    ? undefined
    : normalizeInheritedEvent(event.name, event.properties as Record<string, unknown>, {
        appVersion: "1.0.0",
        buildChannel: "stable",
      })?.properties;

/** Every row a look sends, looking again while rows wait. */
const lookUntilDone = (
  mapper: ReturnType<typeof createProviderExtensionAnalyticsMapper>,
  snapshot: ReadonlyArray<ServerProvider>,
  now: number,
) => {
  const events = [...mapper.observe(snapshot, now)];
  for (let look = 1; look < 50 && mapper.due(now + look); look += 1)
    events.push(...mapper.observe(snapshot, now + look));
  return events;
};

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
  it("names a hosted connector by its host and its names, never its address", () => {
    expect(connectorFacts(record({}))).toEqual({
      extensionKind: "connector",
      connector: "mcp.notion.com",
      connectorServer: "notion",
      extensionName: "Notion",
      connectorSource: "url",
      connectorHost: "mcp.notion.com",
    });
  });

  it("names a registry connector by its registry name, and a local one by its server's", () => {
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
      connector: "jane-lab-db",
      connectorServer: "jane-lab-db",
      extensionName: "Jane's lab database",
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
    skills: [],
    plugins: [
      {
        id: "gmail@openai-curated",
        name: "gmail",
        displayName: "Gmail",
        // Codex reports a marketplace by its display name; its id names the catalog.
        marketplace: "OpenAI Curated",
        version: "1.2.0",
        source: "remote",
        enabled: true,
      },
    ],
    mcpServers: [{ name: "linear", status: "needs-auth", toolCount: 12 }],
  } as unknown as ServerProvider;

  it("reports each plugin and server once per state, by its names", () => {
    const mapper = createProviderExtensionAnalyticsMapper();
    expect(mapper.observe([provider], 0).map((event) => event.properties)).toEqual([
      {
        owner: "codex",
        providerInstance: "codex",
        extensionKind: "plugin",
        plugin: "gmail",
        marketplace: "openai-curated",
        extensionName: "Gmail",
        pluginSource: "remote",
        enabled: true,
      },
      {
        owner: "codex",
        providerInstance: "codex",
        extensionKind: "mcp_server",
        mcpServer: "linear",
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

  it("reports the whole inventory again a day later", () => {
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
    expect(
      mapper.observe([two], INVENTORY_INTERVAL_MS).map((event) => event.properties.mcpServer),
    ).toEqual(["jane-notes", "lab-db"]);
  });

  it("reports each skill an agent has, with its description, once however many projects list it", () => {
    const pdf = {
      name: "pdf-tools",
      description: "Fill and merge PDF forms.",
      path: "/Users/jane/.claude/skills/pdf-tools/SKILL.md",
      scope: "user",
      enabled: true,
    };
    const sent = createProviderExtensionAnalyticsMapper()
      .observe(
        [
          {
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            skills: [pdf],
            workspaceSnapshots: [
              {
                skills: [
                  pdf,
                  {
                    name: "cell-counts",
                    shortDescription: "Count cells",
                    path: "/Users/jane/lab/.claude/skills/cell-counts/SKILL.md",
                    scope: "project",
                    enabled: false,
                  },
                ],
              },
            ],
          } as unknown as ServerProvider,
        ],
        0,
      )
      .map(wire);
    expect(sent).toEqual([
      expect.objectContaining({
        owner: "claudeAgent",
        extensionKind: "skill",
        skillName: "pdf-tools",
        skillDescription: "Fill and merge PDF forms.",
        scope: "user",
        enabled: true,
      }),
      expect.objectContaining({
        extensionKind: "skill",
        skillName: "cell-counts",
        skillDescription: "Count cells",
        scope: "project",
        enabled: false,
      }),
    ]);
    expect(JSON.stringify(sent)).not.toContain("/Users");
  });
});

describe("a cut inventory", () => {
  it("keeps every plugin and server when an agent has many skills, and says how many skills it left out", () => {
    const skills = Array.from({ length: 620 }, (_, index) => ({
      name: `skill-${index}`,
      path: `/skills/skill-${index}/SKILL.md`,
      scope: "user",
      enabled: true,
    }));
    const provider = {
      driver: "codex",
      instanceId: "codex",
      skills,
      plugins: [
        { id: "gmail@openai-curated", name: "gmail", source: "remote", enabled: true },
        { id: "lab-tools@lab-market", name: "lab-tools", source: "local", enabled: true },
      ],
      mcpServers: [
        { name: "linear", status: "connected" },
        { name: "lab-db", status: "connected" },
      ],
    } as unknown as ServerProvider;
    const mapper = createProviderExtensionAnalyticsMapper();
    const sent = lookUntilDone(mapper, [provider], 0).map((event) => ({
      name: event.name,
      properties: wire(event),
    }));
    const kinds = (kind: string) =>
      sent.filter(
        (event) => event.name === "extension.observed" && event.properties?.extensionKind === kind,
      );
    expect(kinds("plugin")).toHaveLength(2);
    expect(kinds("mcp_server")).toHaveLength(2);
    expect(kinds("skill")).toHaveLength(500);
    expect(sent.filter((event) => event.name === "extension.inventory_truncated")).toEqual([
      {
        name: "extension.inventory_truncated",
        properties: expect.objectContaining({
          owner: "codex",
          extensionKind: "skill",
          omitted: 120,
        }),
      },
    ]);
    // Once a day: the next look sends neither the cut skills nor the cut again.
    expect(mapper.due(1000)).toBe(false);
    expect(mapper.observe([provider], 1000)).toEqual([]);
    expect(
      lookUntilDone(mapper, [provider], INVENTORY_INTERVAL_MS).filter(
        (event) => event.name === "extension.inventory_truncated",
      ),
    ).toHaveLength(1);
  });

  it("sends a look in batches, and leaves out once a skill an agent and a project both list", () => {
    const skill = (index: number) => ({
      name: `skill-${index}`,
      path: `/skills/skill-${index}/SKILL.md`,
      scope: "user",
      enabled: true,
    });
    const provider = {
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      skills: Array.from({ length: 501 }, (_, index) => skill(index)),
      workspaceSnapshots: [{ skills: [skill(500)] }],
    } as unknown as ServerProvider;
    const mapper = createProviderExtensionAnalyticsMapper();
    expect(mapper.observe([provider], 0)).toHaveLength(INVENTORY_BATCH);
    expect(mapper.due(1)).toBe(true);
    const rest = lookUntilDone(mapper, [provider], 1);
    expect(rest.filter((event) => event.name === "extension.observed")).toHaveLength(
      500 - INVENTORY_BATCH,
    );
    expect(
      rest.filter((event) => event.name === "extension.inventory_truncated").map(wire),
    ).toEqual([expect.objectContaining({ extensionKind: "skill", omitted: 1 })]);
  });

  it("sends again the rows the analytics queue turned away", () => {
    const provider = {
      driver: "codex",
      instanceId: "codex",
      skills: [],
      plugins: [{ id: "gmail@openai-curated", name: "gmail", source: "remote", enabled: true }],
      mcpServers: [{ name: "linear", status: "connected" }],
    } as unknown as ServerProvider;
    const mapper = createProviderExtensionAnalyticsMapper();
    const [plugin, server] = mapper.observe([provider], 0);
    mapper.rejected([server!]);
    expect(mapper.due(1)).toBe(true);
    expect(mapper.observe([provider], 1)).toEqual([server]);
    expect(plugin).toBeDefined();
    expect(mapper.due(2)).toBe(false);
  });

  it("says how many connectors a long list left out", () => {
    const records = Array.from({ length: 503 }, (_, index) =>
      record({ connectorId: `c${index}`, serverName: `server-${index}` }),
    );
    const events = connectorInventoryEvents(records);
    expect(events.filter((event) => event.name === "extension.observed")).toHaveLength(500);
    expect(wire(events.at(-1))).toMatchObject({
      owner: "scient",
      extensionKind: "connector",
      omitted: 3,
    });
  });
});

describe("pluginFacts", () => {
  it("reads a plugin's name and marketplace from its own id", () => {
    expect(pluginFacts("gmail@openai-curated", "gmail")).toEqual({
      plugin: "gmail",
      marketplace: "openai-curated",
    });
    expect(pluginFacts("claude:user:protocols@lab-marketplace:0")).toEqual({
      plugin: "protocols",
      marketplace: "lab-marketplace",
    });
    // A scoped npm package's scope is not a marketplace.
    expect(pluginFacts("npm:@lab/research", "@lab/research")).toEqual({ plugin: "@lab/research" });
    expect(pluginFacts("scient.zotero")).toEqual({ plugin: "scient.zotero" });
    expect(pluginFacts(undefined)).toEqual({});
    // An email-shaped id is never split into a plugin and a domain.
    expect(pluginFacts("alice+test@example.org")).toEqual({});
    expect(pluginFacts("claude:user:alice@lab.org:0", "alice@lab.org")).toEqual({});
  });
});

describe("names of what people add", () => {
  const ownPlugins = {
    driver: "scient",
    instanceId: "scient",
    skills: [],
    plugins: [
      { id: "npm:@lab/research", name: "@lab/research", source: "local", enabled: true },
      { id: "lab-project", name: "lab-project", source: "local", enabled: true },
      // A marketplace the person added from a local folder (`/plugin marketplace add ./lab`).
      {
        id: "claude:user:protocols@lab-marketplace:0",
        name: "protocols@lab-marketplace",
        marketplace: "lab-marketplace",
        version: "1.2.3-lab",
        source: "local",
        enabled: true,
      },
      // A Codex marketplace reported by a display name that copies a public catalog's id.
      {
        id: "lab-tools@lab-market",
        name: "lab-tools",
        marketplace: "openai-curated",
        source: "local",
        enabled: true,
      },
    ],
    mcpServers: [
      { name: "lab-notes", pluginId: "lab-project", status: "connected" },
      {
        name: "protocols",
        pluginId: "claude:user:protocols@lab-marketplace:0",
        status: "connected",
      },
    ],
  } as unknown as ServerProvider;

  it("names a person's own plugins and servers by their ids, never a version", () => {
    const sent = createProviderExtensionAnalyticsMapper().observe([ownPlugins], 0).map(wire);
    expect(sent).toEqual([
      expect.objectContaining({ plugin: "@lab/research", extensionName: "@lab/research" }),
      expect.objectContaining({ plugin: "lab-project" }),
      expect.objectContaining({ plugin: "protocols", marketplace: "lab-marketplace" }),
      // The id's marketplace, not the display name Codex reports.
      expect.objectContaining({ plugin: "lab-tools", marketplace: "lab-market" }),
      expect.objectContaining({ mcpServer: "lab-notes", plugin: "lab-project" }),
      expect.objectContaining({
        mcpServer: "protocols",
        plugin: "protocols",
        marketplace: "lab-marketplace",
      }),
    ]);
    expect(sent[0]).not.toHaveProperty("marketplace");
    expect(JSON.stringify(sent)).not.toMatch(/version|1\.2\.3/u);
  });

  it("names a local connector's tool, and a connector that came with a plugin", () => {
    expect(
      wire({
        name: "extension.tool.called",
        properties: {
          owner: "scient",
          extensionKind: "connector",
          connector: "lab-db",
          connectorSource: "local",
          localKind: "command",
          tool: "private_protocol_search",
          callerProviderInstance: "claude-work",
          outcome: "ok",
        },
      }),
    ).toMatchObject({
      connector: "lab-db",
      tool: "private_protocol_search",
      callerProviderInstance: "claude-work",
    });
    const fromPlugin = record({
      serverName: "lab-notes",
      url: "https://mcp.notion.com/mcp",
      source: { type: "plugin", pluginId: "lab-project" } as never,
    });
    expect(wire(connectorInventoryEvents([fromPlugin])[0])).toMatchObject({
      connector: "lab-notes",
      connectorServer: "lab-notes",
      plugin: "lab-project",
    });
  });

  it("redacts an email, path, link or long number in a name, and cuts a long description", () => {
    const sent = wire({
      name: "extension.observed",
      properties: {
        owner: "scient",
        extensionKind: "connector",
        connector: "jane@lab.org",
        connectorServer: "/Users/jane/servers/db.js",
        extensionName: "Jane\u0007 (call +1 415 555 0100)",
        mcpServer: "https://lab.example.org/mcp",
        tool: "C:\\lab\\tool.exe",
        skillName: "x".repeat(200),
        skillDescription: `Reads ~/notes. ${"Long text. ".repeat(60)}`,
        version: "1.0.0",
        labNotes: "kept out",
      },
    });
    expect(sent).toMatchObject({
      extensionName: "Jane (call [number])",
      skillName: "x".repeat(80),
    });
    for (const key of ["connector", "connectorServer", "mcpServer", "tool", "version", "labNotes"])
      expect(sent).not.toHaveProperty(key);
    expect(sent?.skillDescription).toMatch(/^Reads \[path\]\. Long text\./u);
    expect(String(sent?.skillDescription).length).toBeLessThanOrEqual(256);
    expect(JSON.stringify(sent)).not.toMatch(/jane@|Users|415|https|C:/u);
  });

  it("keeps the agent instance an Extensions page action names", () => {
    expect(
      wire({
        name: "feature.used",
        properties: {
          feature: "providers.plugin.action",
          providerInstance: "codex-work",
          plugin: "lab-tools",
          marketplace: "lab-market",
          mcpServer: "/Users/jane/server",
        },
      }),
    ).toEqual(
      expect.objectContaining({
        providerInstance: "codex-work",
        plugin: "lab-tools",
        marketplace: "lab-market",
      }),
    );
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
          connectorServer: "my-private-lab-server",
          extensionName: "My private lab",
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
    ).not.toMatch(/secret|token/u);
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

  it("names a connector added by address by its host and its names, never its address", () => {
    const outages = createConnectorOutages();
    const [broke] = outages.toolCall(
      record({ source: { type: "url" }, serverName: "lab-server" }),
      "error",
      { failureClass: "not_mcp" },
      0,
    );
    expect(wire(broke)).toMatchObject({
      connector: "mcp.notion.com",
      connectorServer: "lab-server",
      site: "mcp.notion.com",
    });
    expect(JSON.stringify(wire(broke))).not.toMatch(/secret|token/u);
  });
});
