import type { ScientToolName } from "../mcp/ScientOperationCatalog.ts";

/**
 * Canonical Scient tool names stay provider-independent. Adapters may project
 * them into the exact name their runtime exposes to the model.
 */
export interface ScientToolProjection {
  readonly name: (name: ScientToolName | `preview_${string}`) => string;
  readonly providerNativeSkillTool: boolean;
  /** The provider loads MCP tools on demand, so the text says how to load them. */
  readonly deferred: boolean;
  /** A sentence this provider needs after the browser rules. */
  readonly browserNote?: string;
}

export const CANONICAL_SCIENT_TOOL_PROJECTION: ScientToolProjection = {
  name: (name) => name,
  providerNativeSkillTool: false,
  deferred: false,
};

/** Claude Code defers MCP tools behind ToolSearch. */
export const CLAUDE_SCIENT_TOOL_PROJECTION: ScientToolProjection = {
  name: (name) => `mcp__scient__${name}`,
  providerNativeSkillTool: true,
  deferred: true,
  // Upstream's Claude note: Claude reads a CLAUDE.md that names a missing browser CLI as the
  // user asking for it, and installs it.
  browserNote:
    "A browser tool that project docs name but that is not installed is no reason to switch: use preview, and do not install it.",
};

export function scientToolProjectionForProvider(provider: string): ScientToolProjection {
  return provider === "claudeAgent"
    ? CLAUDE_SCIENT_TOOL_PROJECTION
    : CANONICAL_SCIENT_TOOL_PROJECTION;
}
