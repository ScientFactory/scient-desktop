import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  McpServerName,
  ProviderInstanceId,
  ThreadId,
  type ResolvedMcpServer,
} from "@t3tools/contracts";

import { T3_MCP_SETTINGS_SERVERS_ENV } from "./mcpExtensionSource.ts";
import { buildPiRpcLaunch } from "./mcpInjection.ts";

const servers: ReadonlyArray<ResolvedMcpServer> = [
  {
    name: McpServerName.make("lab"),
    transport: {
      type: "http",
      url: "http://10.0.4.20:8000/mcp",
      headers: [{ name: "X-Lab-Key", value: "lab-secret", sensitive: true }],
    },
  },
  {
    name: McpServerName.make("mail"),
    transport: {
      type: "http",
      url: "https://mail.example/mcp",
      headers: [],
      oauth: { clientId: "mail-client" },
    },
  },
  {
    name: McpServerName.make("papers"),
    transport: {
      type: "stdio",
      command: "/usr/local/bin/papers",
      args: ["--serve"],
      env: [{ name: "PAPERS_KEY", value: "papers-secret", sensitive: true }],
    },
  },
];

const mcpSession = {
  environmentId: EnvironmentId.make("environment-pi-settings"),
  threadId: ThreadId.make("thread-pi-settings"),
  providerSessionId: "mcp-session-pi",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: "Bearer secret-pi-token",
  capabilities: new Set(["preview"] as const),
  connectors: [],
  tools: { servers, disabledSkills: [], fingerprint: "fixture" },
};

const stale = { [T3_MCP_SETTINGS_SERVERS_ENV]: '[{"type":"http","serverName":"stale"}]' };

describe("pi settings servers", () => {
  it("passes the session's settings servers with their own keys, never the bearer", () => {
    const launch = buildPiRpcLaunch({
      launchArgs: [],
      environment: stale,
      mcpSession,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
    });
    const json = launch.env[T3_MCP_SETTINGS_SERVERS_ENV];
    assert.isDefined(json);
    // A server that signs in is left out: the extension cannot sign in.
    assert.deepEqual(JSON.parse(json!), [
      {
        type: "http",
        serverName: "lab",
        url: "http://10.0.4.20:8000/mcp",
        headers: { "X-Lab-Key": "lab-secret" },
      },
      {
        type: "stdio",
        serverName: "papers",
        command: "/usr/local/bin/papers",
        args: ["--serve"],
        env: { PAPERS_KEY: "papers-secret" },
      },
    ]);
    assert.notInclude(json!, "secret-pi-token");
    assert.notInclude(launch.args.join(" "), "lab-secret");
  });

  it("drops an inherited list without MCP or the extension", () => {
    for (const launch of [
      buildPiRpcLaunch({
        launchArgs: [],
        environment: stale,
        mcpSession: undefined,
        extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      }),
      buildPiRpcLaunch({
        launchArgs: [],
        environment: stale,
        mcpSession,
        extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
        disableExtensions: true,
      }),
    ]) {
      assert.notProperty(launch.env, T3_MCP_SETTINGS_SERVERS_ENV);
    }
  });
});
