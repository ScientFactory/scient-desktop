// oxlint-disable effecttsgo/node-builtin-import -- Writes other apps' settings files into a scratch home folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  folderServers,
  importableSummary,
  importedRemoteInput,
  isImportedKey,
  isRemote,
  readImportableServers,
} from "./LocalConnectorImport.ts";

const CODEX_CONFIG = `
[mcp_servers.helper]
command = "./Helper.app/Contents/MacOS/helper"
args = ["mcp"]
cwd = "."

[mcp_servers.repl]
command = "/opt/tools/repl"
env_vars = ["APP_PIPE", "NOTES_API_KEY"]

[mcp_servers.off]
command = "/opt/tools/off"
enabled = false

[mcp_servers.hosted]
url = "https://hosted.example/mcp"
bearer_token_env_var = "HOSTED_TOKEN"
http_headers = { "X-Region" = "eu" }
env_http_headers = { "X-Workspace" = "HOSTED_WORKSPACE" }
`;

describe("an imported server's keys", () => {
  it("knows a key by its value when its names say nothing", () => {
    const isKey = (name: string, value: string, names: string[] = []) =>
      isImportedKey(name, { value, names });
    expect(isKey("DATABASE_URL", "postgres://lab:pa55@db.example/lab", ["DB_DSN"])).toBe(true);
    expect(isKey("X-Session", "k3yk3yk3yk3yk3yk3yk3y")).toBe(true);
    expect(isKey("REGION", "eu", ["API_TOKEN"])).toBe(true);
    expect(isKey("X-Org", "ab12", ["SESSION"])).toBe(true);
    expect(isKey("LAB", "a1b2c3d4", ["LAB"])).toBe(true);
    expect(isKey("X-Lab", "3f2a9c1e-7b4d-4e8a-9c3f-1a2b3c4d5e6f")).toBe(true);
    expect(isKey("X-Lab", "dfffcbcc-9ad7-4622-8130-6904283444ae")).toBe(true);
    expect(isKey("X-Lab", "ab12-cd34-ef56-gh78-ij90")).toBe(true);
    expect(isKey("X-Lab", "qJxWbTrLmVkZpYhNcFsDgRtQwXbKvMzP")).toBe(true);
    // Hidden, these would blank out ordinary results.
    expect(isKey("REGION", "us-east-1", ["AWS_REGION"])).toBe(false);
    expect(isKey("ROOT", "/Users/lab/projects/study-2026/data")).toBe(false);
    for (const plain of [
      "study-project-2026-release",
      "eastus2",
      "us-central1",
      "postgres14prod.example",
      "MyLongLaboratoryProjectName",
    ])
      expect(isKey("PLAIN", plain, ["PLAIN"])).toBe(false);
  });

  it("neither lists nor takes along a key in an address", () => {
    const server = (url: string) => ({
      source: { type: "file", path: "/lab" } as const,
      sourceLabel: "lab",
      name: "lab",
      url,
      headers: {},
    });
    const env = {
      LAB_KEY: "k-1",
      LAB_HOST: "cluster1.example",
      SESSION: "ab12",
      ENDPOINT: "https://lab.example/mcp?key=k-1",
    };
    for (const url of [
      "https://lab.example/mcp?key=${LAB_KEY}",
      "https://lab.example/${LAB_KEY}/mcp",
      "https://lab:pa55@lab.example/mcp",
      "https://lab.example/${SESSION}/mcp",
      "${ENDPOINT}",
      "https://lab.example/mcp?api_key=k-1",
      "https://lab.example/mcp?sid=ab12",
      "https://lab.example/mcp?PHPSESSID=ab12",
      "https://lab.example/mcp?auth=Bearer%20ab12",
      "https://lab.example/mcp?lab=3f2a9c1e-7b4d-4e8a-9c3f-1a2b3c4d5e6f",
      "https://lab.example/${LAB:-3f2a9c1e-7b4d-4e8a-9c3f-1a2b3c4d5e6f}/mcp",
    ])
      expect(importedRemoteInput(server(url), env)).toEqual({ keyInAddress: true });
    for (const url of [
      "https://lab.example/mcp?auth=oauth&session_timeout=120",
      "https://lab.example/mcp?tenant_id=dfffcbcc-9ad7-4622-8130-6904283444ae",
      "https://lab.example/mcp?project_ref=qzkxwvtrbpmnhgfdscjl&projectId=k3yk3yk3yk3yk3yk3yk3y",
    ])
      expect(importedRemoteInput(server(url), env)).toEqual({ url });
    expect(importedRemoteInput(server("https://${LAB_HOST}/mcp"), env)).toEqual({
      url: "https://cluster1.example/mcp",
    });
    expect(
      importableSummary(server("https://lab:pa55@lab.example/${LAB:-k-1}/mcp?k=1")).commandLine,
    ).toBe("https://lab.example/${LAB}/mcp");
  });
});

describe("readImportableServers", () => {
  it.live(
    "reads relative paths against the settings folder, skips servers turned off, and keeps passed-through variables",
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-import-")),
        );
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => NodeFSP.rm(home, { recursive: true, force: true })),
        );
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.join(home, ".codex"));
          await NodeFSP.writeFile(NodePath.join(home, ".codex", "config.toml"), CODEX_CONFIG);
          await NodeFSP.writeFile(
            NodePath.join(home, ".claude.json"),
            JSON.stringify({
              mcpServers: {
                quiet: { command: "/opt/tools/quiet", disabled: true },
                tools: { command: "bin/tools", cwd: "work" },
              },
            }),
          );
        });

        const servers = yield* readImportableServers({
          home,
          platform: "darwin",
          appData: undefined,
          projectFolders: [],
        });
        const codex = NodePath.join(home, ".codex");
        const hosted = servers.find(isRemote)!;
        expect(importedRemoteInput(hosted, { HOSTED_TOKEN: "t0ken" })).toEqual({
          missing: ["HOSTED_WORKSPACE"],
        });
        // Codex's bearer variable becomes the connector's key; the rest stay plain headers.
        expect(
          importedRemoteInput(hosted, { HOSTED_TOKEN: "t0ken", HOSTED_WORKSPACE: "lab" }),
        ).toEqual({
          url: "https://hosted.example/mcp",
          credential: { type: "entered", strategy: "bearer", value: "t0ken" },
          headers: [
            { name: "X-Workspace", value: "lab", secret: false },
            { name: "X-Region", value: "eu", secret: false },
          ],
        });
        expect(servers.map((server) => server.name).toSorted()).toEqual([
          "helper",
          "hosted",
          "repl",
          "tools",
        ]);
        expect(servers.find((server) => server.name === "helper")).toMatchObject({
          command: NodePath.join(codex, "Helper.app/Contents/MacOS/helper"),
          cwd: codex,
          passEnv: [],
        });
        expect(servers.find((server) => server.name === "repl")).toMatchObject({
          command: "/opt/tools/repl",
          cwd: undefined,
          passEnv: ["APP_PIPE", "NOTES_API_KEY"],
        });
        expect(servers.find((server) => server.name === "tools")).toMatchObject({
          command: NodePath.join(home, "work", "bin/tools"),
          cwd: NodePath.join(home, "work"),
        });
      }).pipe(Effect.scoped),
  );

  it.live(
    "reads an Antigravity plugin folder's mcp_config.json, after .mcp.json and without variables it cannot expand",
    () =>
      Effect.gen(function* () {
        const folder = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-plugin-")),
        );
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => NodeFSP.rm(folder, { recursive: true, force: true })),
        );
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(
            NodePath.join(folder, ".mcp.json"),
            JSON.stringify({ mcpServers: { shared: { command: "/opt/tools/first" } } }),
          );
          await NodeFSP.writeFile(
            NodePath.join(folder, "mcp_config.json"),
            JSON.stringify({
              mcpServers: {
                shared: { command: "/opt/tools/second" },
                capture: {
                  command: "./bin/capture",
                  env: { CAPTURE_TOKEN: "sk-live-123" },
                  disabledTools: ["delete"],
                },
                rooted: { command: "node", args: ["${extensionPath}/server.js"] },
                remote: { serverUrl: "https://tracker.example/mcp" },
                off: { command: "/opt/tools/off", disabled: true },
              },
            }),
          );
        });

        const servers = yield* folderServers(folder);
        expect(
          servers.map((server) => [server.name, isRemote(server) ? server.url : server.command]),
        ).toEqual([
          ["shared", "/opt/tools/first"],
          ["capture", NodePath.join(folder, "bin/capture")],
          ["remote", "https://tracker.example/mcp"],
        ]);
        expect(servers[1]).toMatchObject({
          source: { type: "file", path: folder },
          cwd: folder,
          env: { CAPTURE_TOKEN: "sk-live-123" },
        });
      }).pipe(Effect.scoped),
  );
});
