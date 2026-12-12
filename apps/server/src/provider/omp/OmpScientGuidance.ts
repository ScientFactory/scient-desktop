import type { McpCapability } from "../../mcp/McpInvocationContext.ts";
import { buildScientAwareness } from "../ScientAwareness.ts";
import { SCIENT_ORCHESTRATION_INSTRUCTIONS } from "../ScientProviderInstructions.ts";
import { buildScientRuntimeInstructions } from "../ScientRuntimeInstructions.ts";
import type { OmpTarget } from "./OmpTarget.ts";

// Per-role models apply even when the native tool offers no per-call override.
const OMP_NATIVE_SUBAGENT_INSTRUCTIONS = `### Your native subagents

Native \`task\` uses the selected agent's configured model, which may differ from yours. For a requested model, use \`task\` only if you can select or confirm it. Otherwise use \`delegate_task\`.`;

/**
 * What Scient appends to an OMP session's system prompt: the same awareness,
 * runtime and, where the session may delegate, orchestration rules Claude's carries.
 */
export function buildOmpScientGuidance(input: {
  readonly target: Pick<OmpTarget, "name">;
  /** Absent when the session has no Scient tool session. */
  readonly capabilities: ReadonlySet<McpCapability> | undefined;
}): string {
  return [
    buildScientAwareness(input.capabilities),
    buildScientRuntimeInstructions({
      harness: input.target.name,
      pullRequestLinking: input.capabilities?.has("pull-requests") === true,
    }),
    ...(input.capabilities?.has("orchestration") === true
      ? [SCIENT_ORCHESTRATION_INSTRUCTIONS.trim(), OMP_NATIVE_SUBAGENT_INSTRUCTIONS]
      : []),
  ].join("\n\n");
}
