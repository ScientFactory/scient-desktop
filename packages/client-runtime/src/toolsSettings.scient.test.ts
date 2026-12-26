import { McpServerName, type McpServerConfig } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { McpGatewayServer } from "@t3tools/contracts/provider";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { type McpServerFailure, mcpFailureServerCount, mcpServerNote } from "./toolsSettings.ts";

const server: McpGatewayServer = {
  name: McpServerName.make("logs"),
  summary: "https://logs.example/mcp",
  signIn: "no-sign-in",
};
const config = (headers: ReadonlyArray<{ name: string; value: string; sensitive: boolean }>) =>
  ({
    enabled: true,
    transport: { type: "http", url: "https://logs.example/mcp", headers: [...headers] },
  }) satisfies McpServerConfig;

it("counts an agent's own server once, however many projects reported it", () => {
  const failure = (
    name: string,
    definedBy: McpServerFailure["definedBy"],
    project: string | null,
    instance = "claudeAgent",
  ): McpServerFailure => ({
    name,
    definedBy,
    projectId: project === null ? null : ProjectId.make(project),
    canDisable: true,
    instanceId: ProviderInstanceId.make(instance),
    provider: instance,
  });
  // Three of Claude's own servers, each failing in the two projects that have a thread.
  const seenTwice = ["broken", "slow", "locked"].flatMap((name) => [
    failure(name, "agent", "project-a"),
    failure(name, "agent", "project-b"),
  ]);
  expect(mcpFailureServerCount(seenTwice)).toBe(3);
  // Two projects' own servers are two servers even under one name; two agents share Scient's.
  expect(
    mcpFailureServerCount([
      failure("db", "project", "project-a"),
      failure("db", "project", "project-b"),
      failure("docs", "settings", null),
      failure("docs", "settings", null, "codex"),
    ]),
  ).toBe(3);
});

describe("mcpServerNote", () => {
  it("doesn't say a server needs no sign-in when T3's gateway never asked it", () => {
    const unchecked = { ...server, unavailable: "labs-off" as const };
    expect(mcpServerNote(unchecked, config([]))).toBeNull();
    // Headers come from the saved config, so that note stays true.
    const header = { name: "X-Api-Key", value: "", sensitive: true };
    expect(mcpServerNote(unchecked, config([header]))?.kind).toBe("headers");
    // Another environment that did ask still gets its answer shown.
    expect(mcpServerNote(server, config([]))?.kind).toBe("no-sign-in");
  });
});
