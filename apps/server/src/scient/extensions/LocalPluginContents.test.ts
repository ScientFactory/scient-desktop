// oxlint-disable effecttsgo/node-builtin-import -- Real filesystem boundaries for plugin document reads.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import {
  codexSkillRoot,
  readContainedPluginText,
  readContainedPluginIcon,
  readAgentPluginRow,
  readLocalPluginContents,
  readLocalPluginSkill,
} from "./LocalPluginContents.ts";

it("contains skill reads after symlink resolution and rejects oversized documents", async () => {
  await using cleanup = new AsyncDisposableStack();
  const temporary = await NodeFSP.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), "scient-plugin-contents-"),
  );
  cleanup.defer(() => NodeFSP.rm(temporary, { recursive: true, force: true }));
  const root = NodePath.join(temporary, "plugin");
  await NodeFSP.mkdir(NodePath.join(root, "skills", "safe"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(root, "skills", "safe", "SKILL.md"),
    "---\nname: safe\ndescription: A contained skill\n---\n# Instructions\nRead the project.",
  );
  await NodeFSP.writeFile(
    NodePath.join(root, ".mcp.json"),
    '{"mcpServers":{"search":{"command":"unused"}}}',
  );
  await NodeFSP.writeFile(NodePath.join(temporary, "outside.md"), "outside");
  await NodeFSP.symlink(
    NodePath.join(temporary, "outside.md"),
    NodePath.join(root, "outside-link"),
  );
  await NodeFSP.symlink(
    NodePath.join(root, "skills", "safe", "SKILL.md"),
    NodePath.join(root, "inside-link"),
  );
  expect(await readContainedPluginText(root, "inside-link")).toContain("# Instructions");
  await expect(readContainedPluginText(root, "../outside.md")).rejects.toThrow(
    "outside this plugin",
  );
  await expect(readContainedPluginText(root, "outside-link")).rejects.toThrow(
    "outside this plugin",
  );
  await expect(readLocalPluginSkill(root, "../outside.md")).rejects.toThrow();
  expect(await readLocalPluginSkill(root, "skills/safe/SKILL.md")).toEqual({
    instructions: "# Instructions\nRead the project.",
  });
  expect(await readLocalPluginContents(root)).toMatchObject({
    skills: [{ name: "safe", description: "A contained skill" }],
    mcpServers: [{ name: "search" }],
  });
  await NodeFSP.writeFile(NodePath.join(root, "large.md"), Buffer.alloc(256 * 1024 + 1));
  await expect(readContainedPluginText(root, "large.md")).rejects.toThrow("256 KB");
  const file = NodePath.join(root, "skills", "safe", "SKILL.md");
  expect(await codexSkillRoot(root, undefined, file)).toBe(await NodeFSP.realpath(root));
  expect(await codexSkillRoot(undefined, NodePath.join(root, "skills"), file)).toBeUndefined();
  expect(await codexSkillRoot(undefined, temporary, file)).toBe(await NodeFSP.realpath(root));
  await NodeFSP.symlink(temporary, NodePath.join(root, "skills", "escape"));
  expect((await readLocalPluginContents(root)).skills).toHaveLength(1);
});

it("inlines contained, sniffed plugin images while rejecting symlink escapes and oversized files", async () => {
  await using cleanup = new AsyncDisposableStack();
  const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-plugin-icon-"));
  cleanup.defer(() => NodeFSP.rm(temporary, { recursive: true, force: true }));
  const root = NodePath.join(temporary, "plugin");
  await NodeFSP.mkdir(root);
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.alloc(80 * 1024),
  ]);
  await NodeFSP.writeFile(NodePath.join(root, "icon.bin"), png);
  expect(await readContainedPluginIcon(root, "icon.bin")).toBe(
    `data:image/png;base64,${png.toString("base64")}`,
  );
  await NodeFSP.writeFile(
    NodePath.join(temporary, "outside.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg"/>',
  );
  await NodeFSP.symlink(NodePath.join(temporary, "outside.svg"), NodePath.join(root, "escape.svg"));
  await expect(readContainedPluginIcon(root, "escape.svg")).rejects.toThrow("outside this plugin");
  await NodeFSP.writeFile(NodePath.join(root, "large.png"), Buffer.alloc(256 * 1024 + 1));
  await expect(readContainedPluginIcon(root, "large.png")).rejects.toThrow("256 KB");
  await NodeFSP.writeFile(NodePath.join(root, "fake.png"), "not an image");
  expect(await readContainedPluginIcon(root, "fake.png")).toBeUndefined();
});

it("detects keys in contained inline and referenced manifests without returning secret settings", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-plugin-keys-"));
  cleanup.defer(() => NodeFSP.rm(root, { recursive: true, force: true }));
  await NodeFSP.mkdir(NodePath.join(root, ".claude-plugin"));
  await NodeFSP.writeFile(
    NodePath.join(root, ".claude-plugin/plugin.json"),
    JSON.stringify({
      userConfig: { api_token: { sensitive: true, default: "synthetic-private-value" } },
      mcpServers: ["./servers.json", { local: { env: { LOCAL_KEY: "" }, args: ["${ARG_KEY}"] } }],
    }),
  );
  await NodeFSP.writeFile(
    NodePath.join(root, "servers.json"),
    JSON.stringify({
      mcpServers: {
        remote: {
          url: "https://example.com/mcp",
          headers: { Authorization: "Bearer ${HTTP_KEY}" },
        },
      },
    }),
  );
  const contents = await readLocalPluginContents(root);
  expect(contents.requiredKeys).toEqual(["ARG_KEY", "HTTP_KEY", "LOCAL_KEY", "api_token"]);
  expect(JSON.stringify(contents)).not.toContain("synthetic-private-value");
  expect(JSON.stringify(contents)).not.toContain("Bearer");
});

it("keeps requirements unknown when a manifest is invalid, escapes containment, or exceeds the key bound", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-plugin-key-bounds-"));
  cleanup.defer(() => NodeFSP.rm(root, { recursive: true, force: true }));
  const manifest = NodePath.join(root, ".mcp.json");
  await NodeFSP.writeFile(manifest, "{invalid");
  expect((await readLocalPluginContents(root)).requiredKeys).toBeUndefined();
  await NodeFSP.writeFile(manifest, JSON.stringify({ mcpServers: "../escape.json" }));
  expect((await readLocalPluginContents(root)).requiredKeys).toBeUndefined();
  await NodeFSP.writeFile(
    manifest,
    JSON.stringify({
      mcpServers: {
        local: {
          env: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`KEY_${i}`, ""])),
        },
      },
    }),
  );
  expect((await readLocalPluginContents(root)).requiredKeys).toBeUndefined();
  await NodeFSP.rm(manifest);
  expect((await readLocalPluginContents(root)).requiredKeys).toEqual([]);
});

it("lists the MCP servers an Antigravity plugin declares in mcp_config.json", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-agy-plugin-"));
  cleanup.defer(() => NodeFSP.rm(root, { recursive: true, force: true }));
  await NodeFSP.writeFile(NodePath.join(root, "plugin.json"), '{"name":"canva"}');
  await NodeFSP.writeFile(
    NodePath.join(root, "mcp_config.json"),
    '{"mcpServers":{"canva":{"serverUrl":"https://mcp.canva.com/mcp"}}}',
  );
  expect((await readLocalPluginContents(root)).mcpServers).toEqual([{ name: "canva" }]);
});

it("sees a package whose manifest, servers and hooks are larger than a skill may be", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-plugin-large-"));
  cleanup.defer(() => NodeFSP.rm(root, { recursive: true, force: true }));
  const schema = (component: string) =>
    `https://agent-plugins.org/schemas/1.1.0/${component}.schema.json`;
  const long = "x".repeat(263_000);
  const write = (file: string, value: unknown) =>
    NodeFSP.writeFile(NodePath.join(root, file), JSON.stringify(value));
  await write("plugin.json", {
    $schema: schema("plugin"),
    name: "large-lab",
    author: { name: "Acme" },
    description: long,
  });
  await write("mcp.json", {
    $schema: schema("mcp"),
    mcpServers: { lab: { type: "stdio", command: "server", args: [long] } },
  });
  await write("hooks.json", {
    $schema: schema("hooks"),
    hooks: { SessionStart: [{ command: "notify", args: [long] }] },
  });
  expect(await readAgentPluginRow(root)).toEqual({
    name: "large-lab",
    specVersion: "1.1.0",
    author: "Acme",
    hookEvents: ["SessionStart"],
  });
  expect(await readLocalPluginContents(root)).toMatchObject({
    agentPlugin: { name: "large-lab", author: "Acme" },
    mcpServers: [{ name: "lab" }],
    hooks: ["SessionStart"],
  });
});
