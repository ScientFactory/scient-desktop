// oxlint-disable effecttsgo/node-builtin-import -- builds a real profile directory to read.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "@effect/vitest";

import { readAntigravityUserToolServers } from "./AntigravityHarnessFailure.ts";

const roots: Array<string> = [];
const profile = async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "antigravity-profile-"));
  roots.push(root);
  return root;
};

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

describe("readAntigravityUserToolServers", () => {
  it("reads the servers the user configured, and none when there is no file", async () => {
    const root = await profile();
    expect(await readAntigravityUserToolServers(root)).toEqual(new Set());
    await NodeFSP.mkdir(NodePath.join(root, "config"));
    await NodeFSP.writeFile(
      NodePath.join(root, "config", "mcp_config.json"),
      JSON.stringify({ mcpServers: { "my-tools": {} } }),
    );
    expect(await readAntigravityUserToolServers(root)).toEqual(new Set(["my-tools"]));
  });
});
