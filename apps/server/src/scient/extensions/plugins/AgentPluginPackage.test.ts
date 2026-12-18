import { ExtensionsError } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  agentPluginIdentity,
  expandPluginPlaceholders,
  readAgentPluginPackage,
  type AgentPluginPackage,
} from "./AgentPluginPackage.ts";
import type { BundleFile } from "./BundleSnapshot.ts";

const SCHEMAS = "https://agent-plugins.org/schemas";
const encoder = new TextEncoder();

const isExtensionsError = Schema.is(ExtensionsError);

const files = (entries: Record<string, unknown>): ReadonlyArray<BundleFile> =>
  Object.entries(entries).map(([relativePath, value]) => ({
    relativePath,
    bytes: encoder.encode(typeof value === "string" ? value : JSON.stringify(value)),
  }));

const manifest = (version = "1.1.0", extra: Record<string, unknown> = {}) => ({
  $schema: `${SCHEMAS}/${version}/plugin.schema.json`,
  name: "lab-tools",
  ...extra,
});

const read = (entries: Record<string, unknown>): AgentPluginPackage => {
  const result = readAgentPluginPackage(files(entries));
  if (isExtensionsError(result)) throw result;
  return result;
};

const refusal = (entries: Record<string, unknown>) => {
  const result = readAgentPluginPackage(files(entries));
  expect(result).toBeInstanceOf(ExtensionsError);
  return (result as ExtensionsError).message;
};

describe("Agent Plugins packages", () => {
  it("reads a 1.1.0 package's skills, servers and hook events", () => {
    const pkg = read({
      "plugin.json": manifest("1.1.0", {
        displayName: "Lab tools",
        version: "2.1.0",
        description: "  Tools for the lab.  ",
        author: { name: "Acme" },
      }),
      "skills/notes/SKILL.md": "---\nname: notes\n---\n",
      "skills/notes/references/a.md": "A",
      "skills/empty/README.md": "no skill here",
      "mcp.json": {
        $schema: `${SCHEMAS}/1.1.0/mcp.schema.json`,
        mcpServers: {
          local: { type: "stdio", command: "./bin/server", args: ["${PLUGIN_DATA}/db"] },
          hosted: { type: "streamable-http", url: "https://mcp.example/mcp" },
          events: { type: "sse", url: "http://127.0.0.1:4000/sse" },
        },
      },
      "hooks.json": {
        $schema: `${SCHEMAS}/1.1.0/hooks.schema.json`,
        hooks: { SessionStart: [{ command: "./bin/start" }], Stop: [{ command: "notify" }] },
      },
    });
    expect(pkg.manifest).toEqual({
      specVersion: "1.1.0",
      name: "lab-tools",
      displayName: "Lab tools",
      version: "2.1.0",
      description: "Tools for the lab.",
      author: { name: "Acme" },
    });
    expect(pkg.skillDirectories).toEqual(["skills/notes"]);
    expect(pkg.servers.map((server) => [server.name, server.type])).toEqual([
      ["local", "stdio"],
      ["hosted", "streamable-http"],
      ["events", "sse"],
    ]);
    expect(pkg.hookEvents).toEqual(["SessionStart", "Stop"]);
    expect(pkg.problems).toEqual([]);
  });

  it("rejects the plugin only for plugin.json problems", () => {
    expect(refusal({ "README.md": "x" })).toContain("no plugin.json");
    expect(refusal({ "plugin.json": { name: "lab-tools" } })).toContain("$schema");
    expect(refusal({ "plugin.json": manifest("2.0.0") })).toContain("2.0.0");
    expect(refusal({ "plugin.json": manifest("1.1.0", { name: "Lab Tools" }) })).toContain("name");
    expect(refusal({ "plugin.json": manifest("1.1.0", { name: "a".repeat(65) }) })).toContain(
      "name",
    );
    expect(refusal({ "plugin.json": manifest("1.1.0", { version: 2 }) })).toContain("version");
    expect(refusal({ "plugin.json": manifest("1.1.0", { extensions: { acme: 1 } }) })).toContain(
      "extensions",
    );
  });

  it("reports and ignores unknown fields, including 1.1.0 fields in a 1.0.0 package", () => {
    const pkg = read({
      "plugin.json": manifest("1.0.0", { displayName: "Lab", homepage: "https://x.example", x: 1 }),
    });
    expect(pkg.manifest).not.toHaveProperty("displayName");
    expect(pkg.manifest.homepage).toBe("https://x.example");
    expect(pkg.problems).toEqual([
      "plugin.json field 'displayName' is not standard; ignored.",
      "plugin.json field 'x' is not standard; ignored.",
    ]);
    // 1.0.0 reports a malformed extensions field rather than rejecting the plugin.
    expect(read({ "plugin.json": manifest("1.0.0", { extensions: 1 }) }).problems).toEqual([
      "plugin.json field 'extensions' is not an object; ignored.",
    ]);
  });

  it("turns off only the component whose $schema version differs from plugin.json's", () => {
    const pkg = read({
      "plugin.json": manifest("1.1.0"),
      "skills/notes/SKILL.md": "---\nname: notes\n---\n",
      "mcp.json": {
        $schema: `${SCHEMAS}/1.0.0/mcp.schema.json`,
        mcpServers: { hosted: { type: "streamable-http", url: "https://mcp.example/mcp" } },
      },
      "hooks.json": { hooks: { Stop: [{ command: "notify" }] } },
    });
    expect(pkg.skillDirectories).toEqual(["skills/notes"]);
    expect(pkg.servers).toEqual([]);
    expect(pkg.hookEvents).toEqual([]);
    expect(pkg.problems).toEqual([
      "mcp.json targets Agent Plugins 1.0.0, not 1.1.0 like plugin.json; MCP is off.",
      "hooks.json has no Agent Plugins $schema; hooks are off.",
    ]);
  });

  it("has no hooks component in 1.0.0", () => {
    const pkg = read({
      "plugin.json": manifest("1.0.0"),
      "hooks.json": {
        $schema: `${SCHEMAS}/1.0.0/hooks.schema.json`,
        hooks: { Stop: [{ command: "notify" }] },
      },
    });
    expect(pkg.hookEvents).toEqual([]);
    expect(pkg.problems).toEqual([]);
  });

  it("skips servers and hook handlers the spec does not allow, and says why", () => {
    const pkg = read({
      "plugin.json": manifest("1.1.0"),
      "mcp.json": {
        $schema: `${SCHEMAS}/1.1.0/mcp.schema.json`,
        mcpServers: {
          sets_root: { type: "stdio", command: "server", env: { plugin_root: "/tmp" } },
          escapes: { type: "stdio", command: "../server" },
          spaced: { type: "stdio", command: "npx -y server" },
          away_cwd: { type: "stdio", command: "server", cwd: "/etc" },
          plain_http: { type: "streamable-http", url: "http://mcp.example/mcp" },
          with_user: { type: "streamable-http", url: "https://me@mcp.example/mcp" },
          repeated: {
            type: "streamable-http",
            url: "https://mcp.example/mcp",
            headers: { "X-Key": "a", "x-key": "b" },
          },
          ok: { type: "stdio", command: "server", cwd: "${PLUGIN_DATA}/work" },
        },
      },
      "hooks.json": {
        $schema: `${SCHEMAS}/1.1.0/hooks.schema.json`,
        hooks: {
          BeforeAnything: [{ command: "x" }],
          PreToolUse: [{ command: "/usr/bin/x" }, { command: "./bin/check" }],
          PostToolUse: [],
        },
      },
    });
    expect(pkg.servers.map((server) => server.name)).toEqual(["ok"]);
    expect(pkg.hookEvents).toEqual(["PreToolUse"]);
    expect(pkg.problems).toHaveLength(10);
    expect(pkg.problems).toContain(
      "MCP server 'sets_root' sets PLUGIN_ROOT or PLUGIN_DATA, which the client provides.",
    );
    expect(pkg.problems).toContain(
      "Hook event 'BeforeAnything' is not an Agent Plugins event; it is skipped.",
    );
  });

  it("names a package before it is validated, and nothing else", () => {
    expect(
      agentPluginIdentity(encoder.encode(JSON.stringify(manifest("1.1.0", { displayName: "L" })))),
    ).toEqual({ specVersion: "1.1.0", name: "lab-tools", displayName: "L" });
    expect(agentPluginIdentity(encoder.encode('{"name":"claude-plugin"}'))).toBeUndefined();
    expect(agentPluginIdentity(encoder.encode("not json"))).toBeUndefined();
  });

  it("expands PLUGIN_ROOT and PLUGIN_DATA once, without rescanning what it put in", () => {
    expect(
      expandPluginPlaceholders("${PLUGIN_ROOT}/a:${PLUGIN_DATA}/b", {
        root: "/r/${PLUGIN_DATA}",
        data: "/d",
      }),
    ).toBe("/r/${PLUGIN_DATA}/a:/d/b");
  });
});
