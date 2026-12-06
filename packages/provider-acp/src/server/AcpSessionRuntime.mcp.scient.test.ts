// @effect-diagnostics nodeBuiltinImport:off -- Runs a synthetic ACP agent with Node.
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as AcpSessionRuntime from "./AcpSessionRuntime.ts";

it.live.each([false, true])(
  "selects one MCP server after negotiating ACP HTTP support (%s)",
  (http) =>
    Effect.scoped(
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
        const connector = { name: "github", command: "connector", args: [], env: [] } as const;
        const settings = {
          name: "github",
          type: "http",
          url: "https://fixture.invalid/mcp",
          headers: [],
        } as const;
        const reports: Array<ReadonlyArray<string>> = [];
        const runtime = yield* AcpSessionRuntime.make({
          spawn: { command: process.execPath, args: [source] },
          cwd,
          clientInfo: { name: "mcp-name-test", version: "0.0.0" },
          mcpServers: [connector, settings],
          connectorMcpServers: [connector],
          reportMcpNameCollisions: (names) =>
            Effect.sync(() => {
              reports.push(names);
            }),
        });
        const session = yield* runtime.start();
        expect(session.connectorServerNames).toEqual(new Set(http ? [] : ["github"]));
        expect(JSON.parse(yield* fs.readFileString(captured))).toEqual([
          http ? settings : connector,
        ]);
        expect(reports).toEqual([http ? ["github"] : []]);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live.each([false, true])(
  "withholds an HTTP-equivalent connector bridge as same-service only when ACP negotiates HTTP (%s)",
  (http) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-acp-same-service-" });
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
        const connector = { name: "scient_docs", command: "connector", args: [], env: [] } as const;
        const settings = {
          name: "my-docs",
          type: "http",
          url: "https://docs.example.com/mcp",
          headers: [],
        } as const;
        const withheldReports: Array<
          ReadonlyArray<{ readonly serverName: string; readonly reason: string }>
        > = [];
        const runtime = yield* AcpSessionRuntime.make({
          spawn: { command: process.execPath, args: [source] },
          cwd,
          clientInfo: { name: "mcp-same-service-test", version: "0.0.0" },
          mcpServers: [connector, settings],
          connectorMcpServers: [connector],
          httpSettingsSameServiceConnectors: ["scient_docs"],
          reportMcpWithheld: (withheld) =>
            Effect.sync(() => {
              withheldReports.push(withheld);
            }),
        });
        const session = yield* runtime.start();
        expect(session.connectorServerNames).toEqual(new Set(http ? [] : ["scient_docs"]));
        expect(JSON.parse(yield* fs.readFileString(captured))).toEqual([
          http ? settings : connector,
        ]);
        expect(withheldReports).toEqual([
          http ? [{ serverName: "scient_docs", reason: "same-service" }] : [],
        ]);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
