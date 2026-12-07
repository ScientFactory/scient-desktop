import {
  ConnectorId,
  ConnectorServerName,
  McpServerName,
  ProviderDriverKind,
  VaultSecretRef,
  type ResolvedMcpServer,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  connectionIdentityForConnectorRecord,
  connectionIdentityForPluginKeyHttp,
  connectionIdentityForSettingsServer,
  normalizeHttpEndpoint,
  settingsMcpServersSupportedByDriver,
} from "./ConnectorIdentity.ts";
import type { ConnectorRecord } from "./connectors/ConnectorStateStore.ts";

const makeHttpConnector = (overrides: Partial<ConnectorRecord> = {}): ConnectorRecord => ({
  connectorId: ConnectorId.make("con_a1b2c3d4e5"),
  serverName: ConnectorServerName.make("docs"),
  displayName: "Docs",
  url: "https://mcp.example.com/v1",
  source: { type: "url" },
  auth: { type: "none" },
  status: "connected",
  enabled: true,
  authRevision: 0,
  availability: { type: "all-projects" },
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
  ...overrides,
});

const makeSettingsHttp = (
  url: string,
  headers: ReadonlyArray<{
    readonly name: string;
    readonly value: string;
    readonly sensitive?: boolean;
  }> = [],
  oauth?: { readonly clientId: string },
): ResolvedMcpServer => ({
  name: McpServerName.make("settings-docs"),
  transport: {
    type: "http",
    url,
    headers: headers.map((h) => ({
      name: h.name,
      value: h.value,
      sensitive: h.sensitive ?? false,
    })),
    ...(oauth === undefined ? {} : { oauth }),
  },
});

const makeSettingsStdio = (
  command: string,
  args: ReadonlyArray<string>,
  env: ReadonlyArray<{ readonly name: string; readonly value: string }> = [],
): ResolvedMcpServer => ({
  name: McpServerName.make("settings-stdio"),
  transport: {
    type: "stdio",
    command,
    args: [...args],
    env: env.map((e) => ({ name: e.name, value: e.value, sensitive: false })),
  },
});

describe("ConnectorIdentity", () => {
  it("normalizes HTTP scheme, host, and default port while preserving pathname slashes and query strings", () => {
    expect(normalizeHttpEndpoint("HTTPS://MCP.Example.com:443/v1")).toBe(
      "https://mcp.example.com/v1",
    );
    expect(normalizeHttpEndpoint("HTTPS://MCP.Example.com:443/v1/")).toBe(
      "https://mcp.example.com/v1/",
    );
    expect(normalizeHttpEndpoint("https://mcp.example.com/v1")).not.toBe(
      normalizeHttpEndpoint("https://mcp.example.com/v1/"),
    );
    expect(normalizeHttpEndpoint("http://localhost:80/mcp")).toBe("http://localhost/mcp");
    expect(normalizeHttpEndpoint("https://mcp.example.com:8443/v1/")).toBe(
      "https://mcp.example.com:8443/v1/",
    );
    expect(normalizeHttpEndpoint("https://mcp.example.com/v1?tenant=a")).not.toBe(
      normalizeHttpEndpoint("https://mcp.example.com/v1?tenant=b"),
    );
    expect(normalizeHttpEndpoint("https://user:pass@mcp.example.com/v1")).toBeUndefined();
  });

  it("matches proven-equivalent unauthenticated HTTP connections and separates distinct paths, tenants, queries, and credentials", () => {
    const connector = makeHttpConnector({ url: "https://mcp.example.com/v1" });
    const equivalentSettings = makeSettingsHttp("HTTPS://MCP.EXAMPLE.COM:443/v1");
    expect(connectionIdentityForConnectorRecord(connector)).toBe(
      connectionIdentityForSettingsServer(equivalentSettings),
    );
    expect(connectionIdentityForConnectorRecord(connector)).not.toBe(
      connectionIdentityForSettingsServer(makeSettingsHttp("https://mcp.example.com/v1/")),
    );

    // Query difference -> distinct
    expect(
      connectionIdentityForSettingsServer(makeSettingsHttp("https://mcp.example.com/v1?tenant=a")),
    ).not.toBe(
      connectionIdentityForSettingsServer(makeSettingsHttp("https://mcp.example.com/v1?tenant=b")),
    );

    // Authenticated settings server never matches unauthenticated connector; secrets never appear in identity
    const secretToken = "sk-live-very-secret-token-12345";
    const authedSettingsId = connectionIdentityForSettingsServer(
      makeSettingsHttp("https://mcp.example.com/v1", [
        { name: "Authorization", value: `Bearer ${secretToken}`, sensitive: true },
      ]),
    );
    expect(authedSettingsId).toBeDefined();
    expect(authedSettingsId).not.toContain(secretToken);
    expect(authedSettingsId).not.toBe(connectionIdentityForConnectorRecord(connector));

    // Two distinct accounts at the same endpoint stay distinct
    const accountA = makeHttpConnector({
      auth: {
        type: "credential",
        strategy: "bearer",
        storage: "bound",
        credentialRef: VaultSecretRef.make("account:acc-a:token"),
      },
    });
    const accountB = makeHttpConnector({
      auth: {
        type: "credential",
        strategy: "bearer",
        storage: "bound",
        credentialRef: VaultSecretRef.make("account:acc-b:token"),
      },
    });
    expect(connectionIdentityForConnectorRecord(accountA)).not.toBe(
      connectionIdentityForConnectorRecord(accountB),
    );

    const ghAlice = makeHttpConnector({
      auth: { type: "source-control", host: "github.com", account: "alice" },
    });
    const ghBob = makeHttpConnector({
      auth: { type: "source-control", host: "github.com", account: "bob" },
    });
    expect(connectionIdentityForConnectorRecord(ghAlice)).not.toBe(
      connectionIdentityForConnectorRecord(ghBob),
    );

    // Plugin-key HTTP identities separate distinct bindings, static header values, and key templates
    const pkA = connectionIdentityForPluginKeyHttp({
      url: "https://mcp.example.com/v1",
      bindingIdentity: "binding-a",
      headers: { Authorization: "Bearer ${API_KEY}", "X-Tenant": "tenant-a" },
      referencedBindings: [["API_KEY", "account:acc-a"]],
    });
    const pkEquivalent = connectionIdentityForPluginKeyHttp({
      url: "HTTPS://MCP.EXAMPLE.COM:443/v1",
      bindingIdentity: "binding-a",
      headers: { "x-tenant": "tenant-a", authorization: "Bearer ${API_KEY}" },
      referencedBindings: [["API_KEY", "account:acc-a"]],
    });
    const pkDifferentTenant = connectionIdentityForPluginKeyHttp({
      url: "https://mcp.example.com/v1",
      bindingIdentity: "binding-a",
      headers: { Authorization: "Bearer ${API_KEY}", "X-Tenant": "tenant-b" },
      referencedBindings: [["API_KEY", "account:acc-a"]],
    });
    const pkDifferentTemplate = connectionIdentityForPluginKeyHttp({
      url: "https://mcp.example.com/v1",
      bindingIdentity: "binding-a",
      headers: { Authorization: "Bearer ${OTHER_KEY}", "X-Tenant": "tenant-a" },
      referencedBindings: [["OTHER_KEY", "account:acc-b"]],
    });
    const pkDifferentBinding = connectionIdentityForPluginKeyHttp({
      url: "https://mcp.example.com/v1",
      bindingIdentity: "binding-b",
      headers: { Authorization: "Bearer ${API_KEY}", "X-Tenant": "tenant-a" },
      referencedBindings: [["API_KEY", "account:acc-b"]],
    });
    expect(pkA).toBeDefined();
    expect(pkA).toBe(pkEquivalent);
    expect(pkA).not.toBe(pkDifferentTenant);
    expect(pkA).not.toBe(pkDifferentTemplate);
    expect(pkA).not.toBe(pkDifferentBinding);
  });

  it("keeps Windows npx.cmd, POSIX npx, relative executables, different args, and different cwds distinct", () => {
    const posixNpx = connectionIdentityForSettingsServer(
      makeSettingsStdio("npx", ["-y", "@modelcontextprotocol/server-fs", "/a"]),
      "/repo",
    );
    const windowsNpx = connectionIdentityForSettingsServer(
      makeSettingsStdio("npx.cmd", ["-y", "@modelcontextprotocol/server-fs", "/a"]),
      "/repo",
    );
    const relativeBin = connectionIdentityForSettingsServer(
      makeSettingsStdio("./bin/npx", ["-y", "@modelcontextprotocol/server-fs", "/a"]),
      "/repo",
    );
    const differentArgs = connectionIdentityForSettingsServer(
      makeSettingsStdio("npx", ["-y", "@modelcontextprotocol/server-fs", "/b"]),
      "/repo",
    );
    const differentCwd = connectionIdentityForSettingsServer(
      makeSettingsStdio("npx", ["-y", "@modelcontextprotocol/server-fs", "/a"]),
      "/other-repo",
    );
    const identical = connectionIdentityForSettingsServer(
      makeSettingsStdio("npx", ["-y", "@modelcontextprotocol/server-fs", "/a"]),
      "/repo/",
    );

    expect(posixNpx).toBe(identical);
    expect(posixNpx).not.toBe(windowsNpx);
    expect(posixNpx).not.toBe(relativeBin);
    expect(posixNpx).not.toBe(differentArgs);
    expect(posixNpx).not.toBe(differentCwd);
  });

  it("filters settings servers by what each driver can actually consume", () => {
    const servers = [
      makeSettingsHttp("https://mcp.example.com/v1"),
      makeSettingsStdio("npx", ["-y", "fixture"]),
    ];
    const signIn = makeSettingsHttp("https://mail.example.com/mcp", [], { clientId: "client" });
    expect(
      settingsMcpServersSupportedByDriver(ProviderDriverKind.make("codex"), servers),
    ).toHaveLength(2);
    expect(
      settingsMcpServersSupportedByDriver(ProviderDriverKind.make("opencode"), servers),
    ).toHaveLength(2);
    expect(
      settingsMcpServersSupportedByDriver(ProviderDriverKind.make("grok"), servers).map(
        (s) => s.transport.type,
      ),
    ).toEqual(["stdio"]);
    expect(
      settingsMcpServersSupportedByDriver(ProviderDriverKind.make("grok"), servers, {
        acpSupportsHttp: true,
      }),
    ).toHaveLength(2);
    // Scient Agent's and Pi's extensions send headers and start commands, but cannot sign in.
    for (const driver of ["scient", "omp", "pi"]) {
      expect(
        settingsMcpServersSupportedByDriver(ProviderDriverKind.make(driver), [...servers, signIn]),
      ).toEqual(servers);
    }
    // Muse reaches an HTTP server itself; it neither signs in nor takes commands from Scient.
    expect(
      settingsMcpServersSupportedByDriver(ProviderDriverKind.make("muse"), [...servers, signIn]),
    ).toEqual([servers[0]]);
  });
});
