import { makeCopilotDriver } from "@t3tools/provider-copilot/server";
import { toMcpCapabilities } from "../mcp/McpInvocationContext.ts";
import { scientAgentCopy } from "./ScientAgentCopy.ts";
import { buildScientAwareness } from "./ScientAwareness.ts";
import { buildScientOrchestrationSystemPrompt } from "./ScientProviderInstructions.ts";
import { buildScientRuntimeInstructions } from "./ScientRuntimeInstructions.ts";

/** The production registration: upstream's Copilot driver with Scient's agent text. */
export const CopilotDriver = makeCopilotDriver({
  runtimeGuidance: (capabilities) =>
    buildScientAwareness(capabilities === undefined ? undefined : toMcpCapabilities(capabilities)),
  orchestrationSystemPrompt: buildScientOrchestrationSystemPrompt,
  runtimeInstructions: buildScientRuntimeInstructions,
  agentCopy: scientAgentCopy,
});
