import type { McpServerFailure } from "@t3tools/client-runtime/tools-settings";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { mcpFailureServerCount } from "./mcpFailureServerCount";

it("counts a server once, however many projects reported it, and apart from another owner's", () => {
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
  expect(
    mcpFailureServerCount([
      // Two agents' own servers are two, even under one name and in one project.
      failure("db", "agent", "project-a"),
      failure("db", "agent", "project-a", "codex"),
      // So are two projects' own servers.
      failure("db", "project", "project-a"),
      failure("db", "project", "project-b"),
      // The environment's server is one for every agent that failed to start it.
      failure("docs", "settings", null),
      failure("docs", "settings", null, "codex"),
    ]),
  ).toBe(5);
});
