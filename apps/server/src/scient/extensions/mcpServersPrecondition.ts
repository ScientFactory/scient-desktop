import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts";
import * as Equal from "effect/Equal";

import { redactMcpServerSecrets } from "../../mcpServerSecrets.ts";

/**
 * Runs inside the settings write lock. Drops each MCP server that changed since the client read
 * it: a whole-entry write from an old copy could pair a new key with an old address. Compared as
 * clients see it, so a key replaced on its own is kept and is no conflict.
 */
export function applyMcpServersPrecondition(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): ServerSettingsPatch {
  const { mcpServersExpected: expected, ...rest } = patch;
  if (expected === undefined || rest.mcpServers === undefined) return rest;
  const seen = redactMcpServerSecrets(current).mcpServers;
  return {
    ...rest,
    mcpServers: Object.fromEntries(
      Object.entries(rest.mcpServers).filter(([name]) => Equal.equals(seen[name], expected[name])),
    ),
  };
}
