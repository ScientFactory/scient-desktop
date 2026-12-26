import type { McpServerFailure } from "@t3tools/client-runtime/tools-settings";

/**
 * How many servers need attention, as a person counts them. A failure names the project whose
 * thread reported it, so one server that failed in two projects has two rows on the Tools page,
 * each with its own sign-in, and is still one server. What makes a server its own is who defines
 * it: an agent, a project, or the environment's settings for every agent.
 */
export function mcpFailureServerCount(failures: ReadonlyArray<McpServerFailure>): number {
  return new Set(
    failures.map(({ name, definedBy, projectId, instanceId }) =>
      JSON.stringify([
        definedBy,
        name,
        definedBy === "agent" ? instanceId : definedBy === "project" ? projectId : null,
      ]),
    ),
  ).size;
}
