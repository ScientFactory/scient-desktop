import { ExtensionsError } from "@t3tools/contracts/scient/extensions";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  agentPluginIdentity,
  expandPluginPlaceholders,
  isAgentPluginName,
  packageIdentityOf,
  pluginRelativePath,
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

  it("names a package before validating it, and rejects it only for plugin.json problems", () => {
    expect(
      agentPluginIdentity(encoder.encode(JSON.stringify(manifest("1.1.0", { displayName: "L" })))),
    ).toEqual({ specVersion: "1.1.0", name: "lab-tools", displayName: "L" });
    expect(
      agentPluginIdentity(encoder.encode(JSON.stringify(manifest("2.0.0"))))?.unsupported,
    ).toBe("This plugin targets Agent Plugins 2.0.0; Scient reads 1.0.0 and 1.1.0.");
    expect(agentPluginIdentity(encoder.encode('{"name":"claude-plugin"}'))).toBeUndefined();
    expect(agentPluginIdentity(encoder.encode("not json"))).toBeUndefined();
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

  it("reports and ignores unknown fields, and leaves 1.1.0 parts out of a 1.0.0 package", () => {
    const pkg = read({
      "plugin.json": manifest("1.0.0", { displayName: "Lab", homepage: "https://x.example", x: 1 }),
      "hooks.json": {
        $schema: `${SCHEMAS}/1.0.0/hooks.schema.json`,
        hooks: { Stop: [{ command: "notify" }] },
      },
    });
    expect(pkg.hookEvents).toEqual([]);
    expect(pkg.manifest).not.toHaveProperty("displayName");
    expect(pkg.manifest.homepage).toBe("https://x.example");
    expect(pkg.problems).toEqual([
      { kind: "field-ignored", field: "displayName" },
      { kind: "field-ignored", field: "x" },
    ]);
    // 1.0.0 reports a malformed extensions field rather than rejecting the plugin.
    expect(read({ "plugin.json": manifest("1.0.0", { extensions: 1 }) }).problems).toEqual([
      { kind: "field-ignored", field: "extensions" },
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
      { kind: "component-off", component: "mcp", reason: "other-version", version: "1.0.0" },
      { kind: "component-off", component: "hooks", reason: "no-schema" },
    ]);
  });

  it("skips servers and hook handlers the spec does not allow, and says why", () => {
    const pkg = read({
      "plugin.json": manifest("1.1.0"),
      "mcp.json": {
        $schema: `${SCHEMAS}/1.1.0/mcp.schema.json`,
        mcpServers: {
          sets_root: { type: "stdio", command: "server", env: { PLUGIN_ROOT: "/tmp" } },
          // Only the exact names are reserved (§9.2).
          near_miss: { type: "stdio", command: "server", env: { plugin_root: "/tmp" } },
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
          " ": { type: "stdio", command: "server" },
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
    expect(pkg.servers.map((server) => server.name)).toEqual(["near_miss", "ok"]);
    expect(pkg.hookEvents).toEqual(["PreToolUse"]);
    expect(pkg.problems).toEqual([
      { kind: "server-skipped", server: "sets_root", reason: "reserved-env" },
      { kind: "server-skipped", server: "escapes", reason: "command" },
      { kind: "server-skipped", server: "spaced", reason: "command" },
      { kind: "server-skipped", server: "away_cwd", reason: "cwd" },
      { kind: "server-skipped", server: "plain_http", reason: "url" },
      { kind: "server-skipped", server: "with_user", reason: "url" },
      { kind: "server-skipped", server: "repeated", reason: "headers" },
      { kind: "server-skipped", server: " ", reason: "name" },
      { kind: "hook-skipped", event: "BeforeAnything", reason: "unknown-event" },
      { kind: "hook-skipped", event: "PreToolUse", reason: "invalid-handler" },
      { kind: "hook-skipped", event: "PostToolUse", reason: "no-handlers" },
    ]);
  });

  it("resolves dot segments in package paths before deciding whether they escape (§4.1)", () => {
    const paths = {
      inner: { command: "./lib/../bin/server", cwd: "./lib/../work" },
      root: { command: "./bin/server", cwd: "${PLUGIN_ROOT}/lib/.." },
      data: { command: "./bin/server", cwd: "${PLUGIN_DATA}/a/../b" },
      command_escapes: { command: "./lib/../../server" },
      command_is_root: { command: "./lib/.." },
      cwd_escapes: { command: "server", cwd: "./lib/../.." },
      data_escapes: { command: "server", cwd: "${PLUGIN_DATA}/a/../../b" },
    };
    const pkg = read({
      "plugin.json": manifest("1.1.0"),
      "mcp.json": {
        $schema: `${SCHEMAS}/1.1.0/mcp.schema.json`,
        mcpServers: Object.fromEntries(
          Object.entries(paths).map(([name, server]) => [name, { type: "stdio", ...server }]),
        ),
      },
      "hooks.json": {
        $schema: `${SCHEMAS}/1.1.0/hooks.schema.json`,
        hooks: {
          SessionStart: [{ command: "./lib/../hooks/start" }],
          Stop: [{ command: "./hooks/../../stop" }],
        },
      },
    });
    expect(pkg.servers.map((server) => server.name)).toEqual(["inner", "root", "data"]);
    expect(pkg.hookEvents).toEqual(["SessionStart"]);
    expect(pkg.problems).toEqual([
      { kind: "server-skipped", server: "command_escapes", reason: "command" },
      { kind: "server-skipped", server: "command_is_root", reason: "command" },
      { kind: "server-skipped", server: "cwd_escapes", reason: "cwd" },
      { kind: "server-skipped", server: "data_escapes", reason: "cwd" },
      { kind: "hook-skipped", event: "Stop", reason: "invalid-handler" },
    ]);
    expect(pluginRelativePath("./lib/../bin/server")).toBe("bin/server");
  });

  it("tells packages apart by the author's email when the name is blank", () => {
    const identity = (author: object) =>
      packageIdentityOf(read({ "plugin.json": manifest("1.1.0", { author }) }).manifest).author;
    expect(identity({ name: "  ", email: " one@example.test " })).toBe("one@example.test");
    expect(identity({ name: " Acme ", email: "one@example.test" })).toBe("Acme");
    expect(identity({ name: " ", email: " " })).toBeUndefined();
  });

  it("takes plugin names exactly as the format defines them (§5.5)", () => {
    for (const name of ["a", "a-.b", "a.-b", "lab-tools", "acme.lab", "a1", "0", "a".repeat(64)])
      expect(isAgentPluginName(name), name).toBe(true);
    for (const name of ["", "-a", "a-", ".a", "a.", "a--b", "a..b", "A", "a_b", "a".repeat(65)])
      expect(isAgentPluginName(name), name).toBe(false);
  });

  it("adds no limit of its own to plugin.json's size or the server count", () => {
    const servers = Object.fromEntries(
      Array.from({ length: 120 }, (_, index) => [
        `s${index}`,
        { type: "streamable-http", url: `https://mcp${index}.example/mcp` },
      ]),
    );
    const pkg = read({
      "plugin.json": manifest("1.1.0", { description: "x".repeat(100 * 1024) }),
      "mcp.json": { $schema: `${SCHEMAS}/1.1.0/mcp.schema.json`, mcpServers: servers },
    });
    expect(pkg.servers).toHaveLength(120);
    expect(pkg.problems).toEqual([]);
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
