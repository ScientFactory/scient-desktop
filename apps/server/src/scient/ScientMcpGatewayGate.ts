/**
 * Decision A in UPSTREAM.md keeps the Labs MCP gateway off. Scient's Extensions handle
 * sign-in and delivery to agents. Settings can still show MCP startup failures.
 */
import type { AgentFeedbackMode } from "@t3tools/contracts";

import { withScientAgentFeedbackOff } from "./ScientAgentFeedbackGate.ts";

const withScientMcpGatewayOff = <S extends { readonly mcpGatewayEnabled: boolean }>(
  settings: S,
): S => (settings.mcpGatewayEnabled ? { ...settings, mcpGatewayEnabled: false } : settings);

/** Every Labs feature Scient keeps off, whatever is saved or locked. */
export const withScientLabsOff = <
  S extends {
    readonly agentFeedback: { readonly mode: AgentFeedbackMode };
    readonly mcpGatewayEnabled: boolean;
  },
>(
  settings: S,
): S => withScientMcpGatewayOff(withScientAgentFeedbackOff(settings));
