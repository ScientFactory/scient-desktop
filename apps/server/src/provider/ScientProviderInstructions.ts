import {
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  t3CodeOrchestrationSections,
  type T3CodeOrchestrationOptions,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
  type T3AcpInstructionState,
  type T3AcpPromptWithInstructionsInput,
} from "@t3tools/provider-core/server/orchestrationInstructions";

import { scientAgentCopy } from "./ScientAgentCopy.ts";

/** Upstream's orchestration rules in Scient's copy; one Codex entry each. */
export const scientOrchestrationSections = (
  nativeSubagents?: boolean,
  options?: T3CodeOrchestrationOptions,
): ReadonlyArray<string> =>
  t3CodeOrchestrationSections(nativeSubagents, options).map(scientAgentCopy);

/** Upstream's orchestration block in Scient's copy; `widgetRouting` follows the server's flag. */
export const scientOrchestrationInstructions = (options?: T3CodeOrchestrationOptions) => `

${scientOrchestrationSections(true, options).join("\n\n")}
`;

export const SCIENT_ORCHESTRATION_INSTRUCTIONS = scientOrchestrationInstructions();

/** Upstream's device rules in Scient's copy, for sessions holding the `device` capability. */
export const SCIENT_DEVICE_TOOL_INSTRUCTIONS = scientAgentCopy(T3_CODE_DEVICE_TOOL_INSTRUCTIONS);

/** Claude Code defers MCP tools behind ToolSearch, so Claude's copy says how to load them. */
export const SCIENT_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = scientAgentCopy(
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
);

// Upstream keeps this note private in ClaudeAdapter.ts (CLAUDE_BACKGROUND_WAIT_INSTRUCTIONS).
// Unlike upstream, it says when the ID exists: Claude batched the wait with the start and guessed.
const CLAUDE_BACKGROUND_WAIT_INSTRUCTIONS = `

### Background work you wait on

To wait for a background command or Monitor you started (tests, a build), call \`t3_background_wait\` with \`taskIds: [id]\` in a later response, once the start result shows the ID, before you end your turn. If only the user can end it (a sign-in), add \`needsUserAction: true\`. Do not mark work you leave running, or PRs. T3 MCP tools are deferred: load one with ToolSearch before you call it.
`;

export const SCIENT_CLAUDE_BACKGROUND_WAIT_INSTRUCTIONS = scientAgentCopy(
  CLAUDE_BACKGROUND_WAIT_INSTRUCTIONS,
);

// Claude Code words every `Query.backgroundTasks` move as the user's, and only Scient calls it.
export const SCIENT_CLAUDE_BACKGROUND_MOVE_INSTRUCTIONS = `

"Manually backgrounded by user" means Scient moved it to deliver a message, not the user.`;

/** Scient's awareness carries the browser text, gated on the browser grant. */
const withoutBrowserTools = (state: T3AcpInstructionState): T3AcpInstructionState => ({
  ...state,
  hasBrowserTools: false,
});

/** Prompt-delivered awareness goes first, inside the instructions block. */
const withAwareness = (awareness: string | undefined, nativeSubagents = true) => {
  const instructions = nativeSubagents
    ? SCIENT_ORCHESTRATION_INSTRUCTIONS
    : scientOrchestrationSections(false).join("\n\n");
  return awareness === undefined ? instructions : `\n\n${awareness}\n\n${instructions.trim()}`;
};

/**
 * ACP has no system/developer prompt field, so send Scient's copy of the shared
 * context in the first user prompt and whenever the tools or interaction mode change.
 * Pass `awareness` only for providers with no private seam that already carries it.
 */
export function buildScientAcpPromptWithInstructions(
  input: T3AcpPromptWithInstructionsInput,
  awareness?: string,
): string {
  return t3AcpPromptWithInstructions({
    ...input,
    state: withoutBrowserTools(input.state),
    ...(input.previousState === undefined
      ? {}
      : { previousState: withoutBrowserTools(input.previousState) }),
    content: {
      wrapperElement: "scient_instructions",
      rewrite: scientAgentCopy,
      orchestration: withAwareness(awareness),
    },
  });
}

/**
 * Providers without a system/developer-instruction channel receive this
 * context in the prompt until it is delivered, and again after compaction.
 * Keep the wrapper explicit so it cannot be mistaken for text authored by the user.
 */
export function buildScientOrchestrationPrompt(
  input: {
    readonly prompt: string;
    readonly hasT3Mcp: boolean;
    readonly hasDeviceTools: boolean;
    readonly hasBrowserTools: boolean;
    readonly orchestrationDelivered: boolean;
    readonly deviceInstructionsDelivered: boolean;
    readonly browserInstructionsDelivered: boolean;
    readonly awareness?: string;
    /** A provider's own tool guidance, in upstream's words. */
    readonly providerInstructions?: string;
    readonly providerInstructionsDelivered?: boolean;
    readonly nativeSubagents?: boolean;
  },
  render: typeof t3OrchestrationPrompt = t3OrchestrationPrompt,
): string {
  return render({
    ...input,
    ...(input.providerInstructions === undefined
      ? {}
      : { providerInstructions: scientAgentCopy(input.providerInstructions) }),
    // Scient's awareness carries the browser text.
    hasBrowserTools: false,
    instructions: withAwareness(input.awareness, input.nativeSubagents),
    deviceInstructions: SCIENT_DEVICE_TOOL_INSTRUCTIONS,
    wrapperElement: "scient_orchestration_instructions",
  });
}

/**
 * OpenCode's per-message Scient awareness already carries the device and browser
 * blocks for sessions holding them, so this system text stays orchestration only.
 */
export const buildScientOrchestrationSystemPrompt = (hasT3Mcp: boolean): string | undefined =>
  t3OrchestrationSystemPrompt(hasT3Mcp, false, false) === undefined
    ? undefined
    : SCIENT_ORCHESTRATION_INSTRUCTIONS;
