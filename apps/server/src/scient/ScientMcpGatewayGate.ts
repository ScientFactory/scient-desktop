/**
 * Keeps T3's Labs MCP gateway off: Scient's Extensions already sign in to remote MCP servers and
 * deliver them to every agent, so the gateway would be a second, competing route. T3 shows
 * Settings → Tools only while the gateway is on, so that page stays hidden too.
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
