import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useMessages } from "gt-react";

import { toastManager } from "../../components/ui/toast";
import { useScratchAgentChat } from "../chat/useScratchAgentChat";

/** Scient's built-in guide for making connectors, selected by name in the first message. */
const AUTHORING = "$connector-authoring";

/** Why a chat about a connector was opened. */
export type ConnectorChatPurpose = "make" | "fix" | "improve";

/** Opens a scratch chat about a connector; tells the user when it could not open. */
export function useConnectorAgentChat(environmentId: EnvironmentId) {
  const m = useMessages();
  const start = useScratchAgentChat<ConnectorChatPurpose>(environmentId, "connectors.agent_chat");
  if (!start) return undefined;
  return async (prompt: string, purpose: ConnectorChatPurpose) => {
    const opened = await start(prompt, purpose).catch(() => false);
    if (!opened) toastManager.add({ type: "error", title: m(msg("Could not open a new chat")) });
    return opened;
  };
}

/** The user finishes the sentence: what to connect to. */
export const MAKE_CONNECTOR_PROMPT = `${AUTHORING} Make a connector for `;

const named = (name: string, serverName: string) => `“${name}” (${serverName})`;

/** Repair a connector that stopped with an error. */
export const fixConnectorPrompt = (name: string, serverName: string, problem: string) =>
  `${AUTHORING} My connector ${named(name, serverName)} stopped working. Scient says: ${problem} Fix it, starting with scient_connector_copy {"connector":"${serverName}"}.`;

/** Improve one of the user's connectors. */
export const improveConnectorPrompt = (name: string, serverName: string) =>
  `${AUTHORING} Help me improve my connector ${named(name, serverName)}. Ask me what I want changed if I have not said, then start with scient_connector_copy {"connector":"${serverName}"}.`;

/** Build a connector for a Discover entry Scient can't add as it is. */
export const makeFromEntryPrompt = (entry: {
  readonly title: string;
  readonly registryName: string;
  readonly repositoryUrl?: string | undefined;
  readonly reason?: string | undefined;
}) => {
  const where = [
    entry.title === entry.registryName ? undefined : `MCP Registry: ${entry.registryName}`,
    entry.repositoryUrl === undefined ? undefined : `code: ${entry.repositoryUrl}`,
  ].filter((part) => part !== undefined);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- first message sent to the agent
  return `${AUTHORING} Make a connector for “${entry.title}”${where.length > 0 ? ` (${where.join(", ")})` : ""}. Scient can't add it as it is${entry.reason ? `: ${entry.reason}` : ""}.`;
};
