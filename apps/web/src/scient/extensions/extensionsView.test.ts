import type { McpServerTransport } from "@t3tools/contracts/agentTools";
import { ConnectorHeaderInput } from "@t3tools/contracts/scient/extensions";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { settingsMoveReach } from "@t3tools/shared/settingsServerDelivery";
import * as Schema from "effect/Schema";
import { mSource } from "gt-react";
import { describe, expect, it } from "vitest";
import {
  audienceLabel,
  audienceReaches,
  connectorActions,
  providerServerDisplayName,
  audienceSupport,
  providerExtensionAudience,
  providerStoreAudience,
  validateConnectorUrl,
  validateHeaderName,
  validateCuratedAddress,
  canEditSettingsServer,
  editedServerTransport,
  isNewerPackageVersion,
  serverTransportText,
  settingsServerHasStoredKey,
  worksWithCardAgents,
} from "./extensionsView";

const provider = (driver: string, id = driver) =>
  ({
    driver: ProviderDriverKind.make(driver),
    instanceId: ProviderInstanceId.make(id),
  }) as ServerProvider;
const claude = provider("claudeAgent");

it("offers an update to Scient's copy of a plugin only for a version known to be newer", () => {
  expect(isNewerPackageVersion("1.10.0", "1.9.0")).toBe(true);
  for (const offered of ["1.9.0", "1.8.2", "1.9.0-beta.1", "latest", undefined])
    expect(isNewerPackageVersion(offered, "1.9.0")).toBe(false);
  expect(isNewerPackageVersion("2.0.0", "unversioned")).toBe(false);
});
const scient = { ...provider("scient"), version: "0.1.3", usesClaudePlugins: true };
const codex = provider("codex");
const plugin = { id: "test", name: "test", enabled: true, source: "local" as const };

describe("extension audiences", () => {
  it("names who gains a command or sign-in and who loses an external server", () => {
    const providers = ["opencode", "muse", "scient", "codex"].map((driver) => ({
      ...provider(driver),
      enabled: true,
    }));
    const support = providers.map(({ driver, instanceId }) => ({
      driver,
      providerInstanceId: instanceId,
      status: "supported" as const,
      displayName: driver,
    }));
    const settings = {
      providerInstances: {
        [providers[0]!.instanceId]: {
          driver: providers[0]!.driver,
          config: { serverUrl: "https://external.example" },
        },
      },
      projectSettingsOverrides: {},
    };
    const reach = (transport: McpServerTransport) =>
      settingsMoveReach({ enabled: true, transport }, settings, providers, support);
    expect(reach({ type: "stdio", command: "node", args: [], env: [] })).toMatchObject({
      starts: ["muse"],
      stops: ["opencode"],
    });
    expect(
      reach({
        type: "http",
        url: "https://example.org",
        headers: [],
        oauth: { clientId: "client" },
      }),
    ).toMatchObject({ starts: ["muse", "scient"], stops: ["opencode"] });
  });

  it("keeps account apps with their owning instance and explains other agents", () => {
    const audience = providerExtensionAudience(codex, { ...plugin, source: "remote" }, [
      codex,
      claude,
    ]);
    expect(audienceReaches(audience, codex)).toBe(true);
    expect(audienceReaches(audience, provider("codex", "second"))).toBe(false);
    expect(audienceSupport(audience, [codex, claude], [], mSource)[1]).toMatchObject({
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
    const support = audienceSupport(audience, [codex, claude], [], mSource);
    expect(worksWithCardAgents(audience, support).map((entry) => entry.driver)).toEqual(["codex"]);
    expect(worksWithCardAgents({ layer: "scient" }, support)).toHaveLength(2);
  });

  it("lets a Scient Agent that loads Codex's plugins reach them, except host-coupled ones", () => {
    const loads = { ...scient, usesCodexPlugins: true };
    const installed = { ...plugin, id: "linear@openai-curated", marketplace: "OpenAI Curated" };
    const bundled = { ...plugin, id: "browser@openai-bundled", marketplace: "OpenAI Bundled" };

    const reached = providerExtensionAudience(codex, installed, [codex, loads]);
    expect(reached).toEqual({ layer: "codex", ownerInstanceId: codex.instanceId });
    expect(audienceLabel(reached, mSource)).toBe("Works with Codex and Scient Agent");
    expect(
      [codex, provider("codex", "second"), loads, scient, claude].map((agent) =>
        audienceReaches(reached, agent),
      ),
    ).toEqual([true, false, true, false, false]);
    expect(audienceSupport(reached, [loads, scient], [], mSource)[1]).toMatchObject({
      status: "unsupported",
      reason: "Uses Codex’s plugin format",
    });

    // OpenAI's bundled plugins, those from Codex's online catalogs (kept out of its config.toml)
    // for a build that does not read Scient's list of them, and every plugin while no Scient
    // Agent loads Codex's, stay Codex's.
    for (const audience of [
      providerExtensionAudience(codex, bundled, [codex, loads]),
      providerExtensionAudience(codex, installed, [codex, scient]),
      providerStoreAudience(codex, "codex", [codex, loads], "messages@openai-bundled"),
      providerStoreAudience(codex, "codex", [codex, loads], "capture@openai-curated-remote"),
      providerStoreAudience(codex, "codex", [codex, scient], "linear@openai-curated"),
    ]) {
      expect(audienceLabel(audience, mSource)).toBe("Codex only");
      expect(audienceReaches(audience, loads)).toBe(false);
    }
    expect(providerStoreAudience(codex, "codex", [codex, loads], "linear@openai-curated")).toEqual(
      reached,
    );

    // A build that reads Scient's list reaches the online-catalog ones too, and only it does.
    const loadsRemote = {
      ...loads,
      instanceId: ProviderInstanceId.make("scient-remote"),
      usesCodexRemotePlugins: true,
    };
    const remote = providerStoreAudience(
      codex,
      "codex",
      [codex, loads, loadsRemote],
      "capture@openai-curated-remote",
    );
    expect(remote).toEqual({
      layer: "codex",
      ownerInstanceId: codex.instanceId,
      remoteCatalog: true,
    });
    expect(audienceLabel(remote, mSource)).toBe("Works with Codex and Scient Agent");
    expect([codex, loads, loadsRemote].map((agent) => audienceReaches(remote, agent))).toEqual([
      true,
      false,
      true,
    ]);
    expect(
      audienceLabel(
        providerStoreAudience(codex, "codex", [codex, loadsRemote], "messages@openai-bundled"),
        mSource,
      ),
    ).toBe("Codex only");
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
  const tryWithoutSignIn = false;
  expect(connectorActions(connector)).toEqual({ signIn: null, canTest: true, tryWithoutSignIn });
  expect(connectorActions({ ...connector, status: "needs-auth" })).toEqual({
    signIn: "sign-in",
    canTest: false,
    tryWithoutSignIn,
  });
  // A call was refused though the handshake asks for no sign-in: it can be tried without one.
  expect(
    connectorActions({
      status: "needs-auth",
      auth: { type: "oauth", usesOwnClient: false, refusedCall: true },
    }),
  ).toEqual({ signIn: "sign-in", canTest: false, tryWithoutSignIn: true });
  // A refused key is sent once more by Test, which reconnects it when the service answers.
  expect(connectorActions({ ...connector, status: "needs-credential" })).toEqual({
    signIn: null,
    canTest: true,
    tryWithoutSignIn,
  });
  const server = { name: "claude.ai Gmail", scope: "claudeai" };
  expect(providerServerDisplayName(server)).toBe("Gmail");
  expect(server.name).toBe("claude.ai Gmail");
  expect(providerServerDisplayName({ ...server, scope: "user" })).toBe(server.name);
});

it("validates typed server URLs and HTTP header names", () => {
  expect(validateConnectorUrl("", mSource)).toBe("Enter the server URL.");
  expect(validateConnectorUrl("mcp.example.com", mSource)).toBe(
    "Enter a full URL, for example https://mcp.example.com/mcp.",
  );
  // The environment server decides which hosts may use plain http.
  expect(validateConnectorUrl("http://192.168.1.20:8080/mcp", mSource)).toBeNull();
  expect(validateConnectorUrl("ftp://mcp.example.com/mcp", mSource)).toBe(
    "Use an https:// URL, or http:// for a server on this computer or network.",
  );
  expect(validateHeaderName("", mSource)).toBe("Enter the header name.");
  expect(validateHeaderName("X API Key", mSource)).toBe(
    "Header names use letters, digits and dashes.",
  );
  expect(validateHeaderName("X-API-Key", mSource)).toBeNull();
  // The form and the server take the same names: any HTTP token of up to 64 characters.
  const sendable = Schema.is(ConnectorHeaderInput);
  for (const name of ["X_Api.Key", "x~1!", "X:Org", "X Org", "é", "a".repeat(64), "a".repeat(65)])
    expect(validateHeaderName(name, mSource) === null, name).toBe(
      sendable({ name, secret: false }),
    );
  expect(validateHeaderName("X_Api.Key", mSource)).toBeNull();
});

// Tenant endpoints must never accept an alternate host, credentials or query parameters.
describe("curated tenant addresses", () => {
  it("accepts one tenant label and refuses URL components outside the template", () => {
    const template = "https://<tenant>.mcp.benchling.com/mcp";
    expect(
      validateCuratedAddress("https://my-lab.mcp.benchling.com/mcp", template, mSource),
    ).toBeNull();
    for (const url of [
      "http://lab.mcp.benchling.com/mcp",
      "https://a.b.mcp.benchling.com/mcp",
      "https://lab.mcp.benchling.com.evil.example/mcp",
      "https://user@lab.mcp.benchling.com/mcp",
      "https://lab.mcp.benchling.com/mcp?key=x",
      "https://lab.mcp.benchling.com/other",
      "invalid",
    ]) {
      expect(validateCuratedAddress(url, template, mSource), url).not.toBeNull();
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
    expect(editedServerTransport(transport, serverTransportText(transport), mSource)).toEqual(
      transport,
    );
  });

  it("refuses a URL or command that agents cannot use", () => {
    const http = { type: "http" as const, url: "https://old.example/mcp", headers: [] };
    const stdio = { type: "stdio" as const, command: "uvx", args: [], env: [] };
    expect(editedServerTransport(http, " https://new.example/mcp ", mSource)).toEqual({
      ...http,
      url: "https://new.example/mcp",
    });
    expect(typeof editedServerTransport(http, "https://lab example/mcp", mSource)).toBe("string");
    expect(typeof editedServerTransport(http, "ftp://new.example", mSource)).toBe("string");
    expect(typeof editedServerTransport(stdio, "uvx 'open", mSource)).toBe("string");
    expect(typeof editedServerTransport(stdio, "''", mSource)).toBe("string");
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
