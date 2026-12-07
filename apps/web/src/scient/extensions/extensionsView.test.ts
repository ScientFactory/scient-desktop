import {
  type McpServerTransport,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";
import {
  audienceLabel,
  audienceReaches,
  connectorActions,
  connectorFacts,
  providerServerDisplayName,
  audienceSupport,
  collectProviderExtensionGroups,
  providerExtensionAudience,
  providerStoreAudience,
  worksWithCardAgents,
  validateConnectorUrl,
  validateHeaderName,
  entryAddTarget,
  validateCuratedAddress,
  canEditSettingsServer,
  editedServerTransport,
  serverTransportText,
  settingsServerHasStoredKey,
} from "./extensionsView";

const provider = (driver: string, id = driver) =>
  ({
    driver: ProviderDriverKind.make(driver),
    instanceId: ProviderInstanceId.make(id),
  }) as ServerProvider;
const claude = provider("claudeAgent");
const scient = { ...provider("scient"), version: "0.1.3", usesClaudePlugins: true };
const codex = provider("codex");
const plugin = { id: "test", name: "test", enabled: true, source: "local" as const };

describe("extension audiences", () => {
  it("keeps account apps with their owning instance and explains other agents", () => {
    const audience = providerExtensionAudience(codex, { ...plugin, source: "remote" }, [
      codex,
      claude,
    ]);
    expect(audienceReaches(audience, codex)).toBe(true);
    expect(audienceReaches(audience, provider("codex", "second"))).toBe(false);
    expect(audienceSupport(audience, [codex, claude], [])[1]).toMatchObject({
      status: "unsupported",
      reason: "Uses Codex's own ChatGPT account",
    });
    expect(
      providerExtensionAudience(
        claude,
        { name: "mail", status: "needs-auth", scope: "claudeai" },
        [],
      ).layer,
    ).toBe("agent");
    // "Codex only" lists Codex alone; Scient connectors still explain every agent.
    const support = audienceSupport(audience, [codex, claude], []);
    expect(worksWithCardAgents(audience, support).map((entry) => entry.driver)).toEqual(["codex"]);
    expect(worksWithCardAgents({ layer: "scient" }, support)).toHaveLength(2);
  });
  it("shows shared plugins under the Scient filter while hiding Claude account connectors", () => {
    const groups = collectProviderExtensionGroups(
      [
        {
          ...claude,
          plugins: [plugin],
          mcpServers: [{ name: "mail", status: "needs-auth", scope: "claudeai" }],
        },
        scient,
      ],
      scient.instanceId,
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]?.plugins).toHaveLength(1);
    expect(groups[0]?.mcpServers).toEqual([]);
    expect(audienceReaches(providerExtensionAudience(claude, plugin, []), codex)).toBe(false);
  });

  it("lets a Scient Agent that loads Codex's plugins reach them, except OpenAI's host-coupled ones", () => {
    const loads = { ...scient, usesCodexPlugins: true };
    const installed = { ...plugin, id: "linear@openai-curated", marketplace: "OpenAI Curated" };
    const bundled = { ...plugin, id: "browser@openai-bundled", marketplace: "OpenAI Bundled" };

    const reached = providerExtensionAudience(codex, installed, [codex, loads]);
    expect(reached).toEqual({ layer: "codex", ownerInstanceId: codex.instanceId });
    expect(audienceLabel(reached)).toBe("Works with Codex and Scient Agent");
    expect(
      [codex, provider("codex", "second"), loads, scient, claude].map((agent) =>
        audienceReaches(reached, agent),
      ),
    ).toEqual([true, false, true, false, false]);
    expect(audienceSupport(reached, [loads, scient], [])[1]).toMatchObject({
      status: "unsupported",
      reason: "Uses Codex’s plugin format",
    });

    // OpenAI's bundled plugins, and every plugin while no Scient Agent loads Codex's, stay Codex's.
    for (const audience of [
      providerExtensionAudience(codex, bundled, [codex, loads]),
      providerExtensionAudience(codex, installed, [codex, scient]),
      providerStoreAudience(codex, "codex", [codex, loads], "messages@openai-bundled"),
      providerStoreAudience(codex, "codex", [codex, scient], "linear@openai-curated"),
    ]) {
      expect(audienceLabel(audience)).toBe("Codex only");
      expect(audienceReaches(audience, loads)).toBe(false);
    }
    expect(providerStoreAudience(codex, "codex", [codex, loads], "linear@openai-curated")).toEqual(
      reached,
    );
  });
});

it("keeps standalone Claude MCP servers private and retains a Scient-owned shared plugin when source sharing is off", () => {
  const manual = providerExtensionAudience(
    claude,
    {
      name: "private",
      scope: "user",
      status: "unknown",
    },
    [],
  );
  expect(manual.layer).toBe("agent");
  expect(audienceReaches(manual, scient)).toBe(false);
  const own = { ...scient, usesClaudePlugins: false, version: "0.1.2" };
  const shared = providerExtensionAudience(own, { ...plugin, marketplace: "official" }, []);
  expect(audienceReaches(shared, own)).toBe(true);
  expect(audienceReaches(providerExtensionAudience(claude, plugin, []), own)).toBe(false);
});

it("offers sign-in only when the grant is needed and keeps account connector identity intact", () => {
  const connector = { status: "connected", auth: { type: "oauth" } } as Parameters<
    typeof connectorActions
  >[0];
  expect(connectorActions(connector)).toEqual({ signIn: null, canTest: true });
  expect(connectorActions({ ...connector, status: "needs-auth" })).toEqual({
    signIn: "sign-in",
    canTest: false,
  });
  expect(connectorActions({ ...connector, status: "needs-credential" })).toEqual({
    signIn: null,
    canTest: false,
  });
  const server = { name: "claude.ai Gmail", scope: "claudeai" };
  expect(providerServerDisplayName(server)).toBe("Gmail");
  expect(server.name).toBe("claude.ai Gmail");
  expect(providerServerDisplayName({ ...server, scope: "user" })).toBe(server.name);
});

it("drops the catalog's access words from a connector once its sign-in works", () => {
  const entry = {
    name: "io.github.github/github-mcp-server",
    version: "2.0.2",
    hosting: "Official",
    accountRequired: true,
    remotes: [],
    installable: true,
    categories: [],
  } satisfies Parameters<typeof connectorFacts>[0];
  const borrowed = { type: "source-control", host: "github.com", account: "octo" } as const;
  const url = "https://api.githubcopilot.com/mcp/";
  expect(connectorFacts(entry, { status: "connected", auth: borrowed, url })).toEqual([
    ["Host", "api.githubcopilot.com"],
    ["Hosting", "Official"],
    ["Access", "Signed in as octo"],
  ]);
  expect(
    connectorFacts(entry, {
      status: "connected",
      auth: { type: "oauth", usesOwnClient: false },
      url,
    }),
  ).toEqual([
    ["Host", "api.githubcopilot.com"],
    ["Hosting", "Official"],
  ]);
  // A connector that runs here has no host to name.
  expect(
    connectorFacts(entry, { status: "needs-credential", auth: borrowed, url, local: {} }),
  ).toEqual([
    ["Hosting", "Official"],
    ["Access", "Account needed"],
  ]);
});

it("validates typed server URLs and HTTP header names", () => {
  expect(validateConnectorUrl("")).toBe("Enter the server URL.");
  expect(validateConnectorUrl("mcp.example.com")).toBe(
    "Enter a full URL, for example https://mcp.example.com/mcp.",
  );
  // The environment server decides which hosts may use plain http.
  expect(validateConnectorUrl("http://192.168.1.20:8080/mcp")).toBeNull();
  expect(validateConnectorUrl("ftp://mcp.example.com/mcp")).toBe(
    "Use an https:// URL, or http:// for a server on this computer or network.",
  );
  expect(validateHeaderName("")).toBe("Enter the header name.");
  expect(validateHeaderName("X API Key")).toBe("Header names use letters, digits and dashes.");
  expect(validateHeaderName("X-API-Key")).toBeNull();
});

// Tenant endpoints must never accept an alternate host, credentials or query parameters.
describe("curated tenant addresses", () => {
  it("accepts one tenant label and refuses URL components outside the template", () => {
    const template = "https://<tenant>.mcp.benchling.com/mcp";
    expect(validateCuratedAddress("https://my-lab.mcp.benchling.com/mcp", template)).toBeNull();
    for (const url of [
      "http://lab.mcp.benchling.com/mcp",
      "https://a.b.mcp.benchling.com/mcp",
      "https://lab.mcp.benchling.com.evil.example/mcp",
      "https://user@lab.mcp.benchling.com/mcp",
      "https://lab.mcp.benchling.com/mcp?key=x",
      "https://lab.mcp.benchling.com/other",
      "invalid",
    ]) {
      expect(validateCuratedAddress(url, template), url).not.toBeNull();
    }
  });
});

describe("settings servers", () => {
  it("reads back every command it shows for editing unchanged", () => {
    const transport = {
      type: "stdio" as const,
      command: "C:\\Program Files\\mcp.exe",
      args: ["", "it's", 'say "hi"', "C:\\data\\", '\\"', "--flag=a b", "--root=C:\\x"],
      env: [],
    };
    expect(editedServerTransport(transport, serverTransportText(transport))).toEqual(transport);
  });

  it("refuses a URL or command that agents cannot use", () => {
    const http = { type: "http" as const, url: "https://old.example/mcp", headers: [] };
    const stdio = { type: "stdio" as const, command: "uvx", args: [], env: [] };
    expect(editedServerTransport(http, " https://new.example/mcp ")).toEqual({
      ...http,
      url: "https://new.example/mcp",
    });
    expect(typeof editedServerTransport(http, "https://lab example/mcp")).toBe("string");
    expect(typeof editedServerTransport(http, "ftp://new.example")).toBe("string");
    expect(typeof editedServerTransport(stdio, "uvx 'open")).toBe("string");
    expect(typeof editedServerTransport(stdio, "''")).toBe("string");
  });

  it("edits a connection only when no key would follow it and its text fits one line", () => {
    const http = { type: "http" as const, url: "https://docs.example/mcp", headers: [] };
    const stdio = { type: "stdio" as const, command: "uvx", args: ["docs"], env: [] };
    const variable = { name: "TOKEN", value: "", sensitive: true, valueRedacted: true };
    const canEdit = (transport: McpServerTransport) =>
      canEditSettingsServer({ enabled: true, transport });
    expect([http, stdio].map(canEdit)).toEqual([true, true]);
    expect(
      [
        { ...http, headers: [variable] },
        { ...http, oauth: { clientId: "client" } },
        { ...http, url: "https://docs.example/mcp?key=${DOCS_KEY}" },
        { ...stdio, env: [variable] },
        { ...stdio, args: ["--key=${env:DOCS_KEY}"] },
        { ...stdio, args: ["first\nsecond"] },
      ].map(canEdit),
    ).toEqual([false, false, false, false, false, false]);
  });

  it("warns of a deleted key only when Scient stores one", () => {
    const http = { type: "http" as const, url: "https://docs.example/mcp" };
    const hasStoredKey = (transport: McpServerTransport) =>
      settingsServerHasStoredKey({ enabled: true, transport });
    const reference = { name: "Authorization", value: "Bearer ${TOKEN}", sensitive: false };
    expect(hasStoredKey({ ...http, headers: [reference] })).toBe(false);
    const clientSecret = { value: "", sensitive: true, valueRedacted: true };
    expect(
      hasStoredKey({ ...http, headers: [], oauth: { clientId: "client", clientSecret } }),
    ).toBe(true);
  });
});

it("adds a catalog-only entry by its catalog name, never as a typed address", () => {
  const entry = {
    name: "scient.curated/lab",
    version: "2026-12-07",
    remotes: [
      { type: "streamable-http" as const, url: "https://lab.example/mcp", requiresInput: false },
    ],
    categories: [],
    installable: true,
  };
  expect(entryAddTarget(entry, "https://lab.example/mcp")).toEqual({
    type: "catalog",
    name: "scient.curated/lab",
    url: "https://lab.example/mcp",
  });
});
