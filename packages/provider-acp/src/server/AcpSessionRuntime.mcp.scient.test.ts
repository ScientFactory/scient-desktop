// oxlint-disable effecttsgo/node-builtin-import -- Runs a synthetic ACP agent with Node.
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as AcpSessionRuntime from "./AcpSessionRuntime.ts";

/** Starts a synthetic agent and returns the MCP servers it received and the withheld reports. */
const startAgent = (
  http: boolean,
  options: Pick<
    AcpSessionRuntime.AcpSessionRuntimeOptions,
    "mcpServers" | "connectorMcpServers" | "httpSettingsSameServiceConnectors"
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-acp-mcp-" });
    const source = NodePath.join(cwd, "agent.mjs");
    const captured = NodePath.join(cwd, "mcp.json");
    yield* fs.writeFileString(
      source,
      `
import * as fs from "node:fs";
import * as readline from "node:readline";
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  if (message.method === "session/new") {
    fs.writeFileSync(${JSON.stringify(captured)}, JSON.stringify(message.params.mcpServers));
  }
  const result = message.method === "initialize"
    ? { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: ${http} } } }
    : { sessionId: "fixture" };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
});
`,
    );
    const reports: Array<unknown> = [];
    const runtime = yield* AcpSessionRuntime.make({
      spawn: { command: process.execPath, args: [source] },
      cwd,
      clientInfo: { name: "mcp-test", version: "0.0.0" },
      ...options,
      reportMcpWithheld: ({ withheld }) => Effect.sync(() => void reports.push(withheld)),
    });
    const session = yield* runtime.start();
    return {
      connectorServerNames: session.connectorServerNames,
      sent: JSON.parse(yield* fs.readFileString(captured)) as unknown,
      reports,
    };
  });

const connector = { name: "github", command: "connector", args: [], env: [] } as const;

it.live.each([false, true])(
  "selects one MCP server after negotiating ACP HTTP support (%s)",
  (http) =>
    Effect.gen(function* () {
      const settings = {
        name: "github",
        type: "http",
        url: "https://fixture.invalid/mcp",
        headers: [],
      } as const;
      const result = yield* startAgent(http, {
        mcpServers: [connector, settings],
        connectorMcpServers: [connector],
      });
      expect(result.connectorServerNames).toEqual(new Set(http ? [] : ["github"]));
      expect(result.sent).toEqual([http ? settings : connector]);
      expect(result.reports).toEqual([
        http ? [{ serverName: "github", reason: "name-collision" }] : [],
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live.each([false, true])(
  "withholds a connector equivalent to an HTTP settings server only when ACP negotiates HTTP (%s)",
  (http) =>
    Effect.gen(function* () {
      const settings = {
        name: "my-github",
        type: "http",
        url: "https://fixture.invalid/mcp",
        headers: [],
      } as const;
      const result = yield* startAgent(http, {
        mcpServers: [connector, settings],
        connectorMcpServers: [connector],
        httpSettingsSameServiceConnectors: ["github"],
      });
      expect(result.connectorServerNames).toEqual(new Set(http ? [] : ["github"]));
      expect(result.sent).toEqual([http ? settings : connector]);
      expect(result.reports).toEqual([
        http ? [{ serverName: "github", reason: "same-service" }] : [],
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
