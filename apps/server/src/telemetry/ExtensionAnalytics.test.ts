import type { ServerProvider } from "@t3tools/contracts";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import type { ConnectorRecord } from "../scient/extensions/connectors/ConnectorStateStore.ts";
import {
  connectorChangeEvents,
  connectorCredentialChanges,
  connectorFacts,
  createConnectorCredentialCauses,
  createConnectorOutages,
  createProviderExtensionAnalyticsMapper,
  INVENTORY_INTERVAL_MS,
  pluginFacts,
} from "./ExtensionAnalytics.ts";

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
        providerInstance: "codex",
        extensionKind: "plugin",
        plugin: "gmail",
        marketplace: "openai-curated",
        pluginSource: "remote",
        enabled: true,
      },
      {
        owner: "codex",
        providerInstance: "codex",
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

describe("pluginFacts", () => {
  it("splits a marketplace id so it never reads as an address", () => {
    expect(pluginFacts("notion@claude-plugins.dev")).toEqual({
      plugin: "notion",
      marketplace: "claude-plugins.dev",
    });
    expect(pluginFacts("scient.zotero")).toEqual({ plugin: "scient.zotero" });
    expect(pluginFacts(undefined)).toEqual({});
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
      JSON.stringify(outages.toolCall(registry, "error", { failureClass: "lost" }, 0)),
    ).not.toMatch(/private|secret|token/u);
  });

  it("does not count a refused key, a busy connector or a tool's own client error as a break", () => {
    const outages = createConnectorOutages();
    for (const detail of [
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
