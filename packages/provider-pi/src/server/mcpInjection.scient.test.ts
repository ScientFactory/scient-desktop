// oxlint-disable effecttsgo/node-builtin-import -- checks the bootstrap file's mode on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { McpServerName, type ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  T3_MCP_BEARER_ENV,
  T3_MCP_CONNECTORS_ENV,
  T3_MCP_SETTINGS_SERVERS_FILE_ENV,
} from "./mcpExtensionSource.ts";
import { buildPiRpcLaunch, writePiSettingsServersBootstrap } from "./mcpInjection.ts";

const mcpSession = {
  environmentId: EnvironmentId.make("environment-pi-t3-mcp"),
  threadId: ThreadId.make("thread-pi-t3-mcp"),
  providerSessionId: "mcp-session-pi",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: "Bearer secret-pi-token",
  capabilities: new Set(["preview"] as const),
  connectors: [],
};

describe("pi Scient Extensions connector injection", () => {
  it("passes delivered connectors as a JSON list authenticated by the session bearer", () => {
    const launch = buildPiRpcLaunch({
      launchArgs: [],
      environment: { [T3_MCP_CONNECTORS_ENV]: '[{"serverName":"stale","url":"http://stale"}]' },
      mcpSession: {
        ...mcpSession,
        connectors: [
          {
            connectorId: "connector-linear",
            serverName: "linear",
            displayName: "Linear",
            url: "http://127.0.0.1:43123/mcp/connectors/connector-linear",
          },
          {
            connectorId: "connector-notion",
            serverName: "notion_2",
            displayName: "Notion",
            url: "http://127.0.0.1:43123/mcp/connectors/connector-notion",
          },
        ],
      },
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
    });
    const connectorsJson = launch.env[T3_MCP_CONNECTORS_ENV];
    assert.isDefined(connectorsJson);
    assert.deepEqual(JSON.parse(connectorsJson!), [
      { serverName: "linear", url: "http://127.0.0.1:43123/mcp/connectors/connector-linear" },
      { serverName: "notion_2", url: "http://127.0.0.1:43123/mcp/connectors/connector-notion" },
    ]);
    assert.notInclude(connectorsJson!, "secret-pi-token");
    assert.notInclude(launch.args.join(" "), "secret-pi-token");
    assert.equal(launch.env[T3_MCP_BEARER_ENV], "secret-pi-token");
  });

  it("omits the connector list without connectors, MCP, or the extension", () => {
    const stale = { [T3_MCP_CONNECTORS_ENV]: '[{"serverName":"stale","url":"http://stale"}]' };
    const withConnectors = {
      ...mcpSession,
      connectors: [
        {
          connectorId: "connector-linear",
          serverName: "linear",
          displayName: "Linear",
          url: "http://127.0.0.1:43123/mcp/connectors/connector-linear",
        },
      ],
    };
    const launches = [
      buildPiRpcLaunch({
        launchArgs: [],
        environment: stale,
        mcpSession,
        extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      }),
      buildPiRpcLaunch({
        launchArgs: [],
        environment: stale,
        mcpSession: undefined,
        extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      }),
      buildPiRpcLaunch({
        launchArgs: [],
        environment: stale,
        mcpSession: withConnectors,
        extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
        disableExtensions: true,
      }),
    ];
    for (const launch of launches) {
      assert.notProperty(launch.env, T3_MCP_CONNECTORS_ENV);
    }
  });
});

describe("pi settings servers", () => {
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
      // The extension cannot sign in, so this one stays with the agents that can.
      name: McpServerName.make("mail"),
      transport: {
        type: "http",
        url: "https://mail.example/mcp",
        headers: [],
        oauth: { clientId: "c" },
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
  const session = { ...mcpSession, tools: { servers, disabledSkills: [], fingerprint: "fixture" } };
  const stale = { [T3_MCP_SETTINGS_SERVERS_FILE_ENV]: "/tmp/stale-settings-servers.json" };
  const launch = (overrides: Partial<Parameters<typeof buildPiRpcLaunch>[0]> = {}) =>
    buildPiRpcLaunch({
      launchArgs: [],
      environment: stale,
      mcpSession: session,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      settingsServersPath: "/tmp/private/settings-servers.json",
      ...overrides,
    });

  it.effect("writes the session's settings servers to a private file, never the bearer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* writePiSettingsServersBootstrap(session, {});
        assert.isDefined(path);
        const json = yield* fs.readFileString(path!);
        assert.deepEqual(JSON.parse(json), [
          {
            type: "http",
            serverName: "lab",
            url: "http://10.0.4.20:8000/mcp",
            headers: { "X-Lab-Key": "lab-secret" },
            secrets: ["lab-secret"],
          },
          {
            type: "stdio",
            serverName: "papers",
            command: "/usr/local/bin/papers",
            args: ["--serve"],
            shell: false,
            env: { PAPERS_KEY: "papers-secret" },
            secrets: ["papers-secret"],
          },
        ]);
        assert.notInclude(json, "secret-pi-token");
        if ((yield* HostProcess.Platform) !== "win32") {
          assert.equal(NodeFS.statSync(path!).mode & 0o777, 0o600);
          assert.equal(NodeFS.statSync(NodePath.dirname(path!)).mode & 0o777, 0o700);
        }
        assert.isUndefined(yield* writePiSettingsServersBootstrap(mcpSession, {}));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it("starts Pi with only the file's path: no settings key in its environment or arguments", () => {
    const built = launch();
    assert.equal(built.env[T3_MCP_SETTINGS_SERVERS_FILE_ENV], "/tmp/private/settings-servers.json");
    const launched = JSON.stringify([built.env, built.args]);
    for (const secret of ["lab-secret", "papers-secret", "X-Lab-Key", "PAPERS_KEY"])
      assert.notInclude(launched, secret);
  });

  it("drops an inherited path without MCP or the extension", () => {
    for (const built of [
      launch({ mcpSession: undefined }),
      launch({ disableExtensions: true }),
      launch({ settingsServersPath: undefined }),
    ])
      assert.notProperty(built.env, T3_MCP_SETTINGS_SERVERS_FILE_ENV);
  });
});
