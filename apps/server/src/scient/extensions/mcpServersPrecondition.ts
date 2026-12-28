import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import {
  type ServerSettings,
  ServerSettingsError,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";

import { redactMcpServerSecrets } from "../../mcpServerSecrets.ts";

/** Whether the server named is still as a client read it, secrets redacted. */
export const mcpServerUnchanged = (
  current: ServerSettings,
  name: string,
  expected: McpServerConfig | undefined,
): boolean => Equal.equals(redactMcpServerSecrets(current).mcpServers[name], expected);

/**
 * Runs inside the settings write lock. Refuses a patch when a server in it changed since the
 * client read it: a whole-entry write from an old copy could pair a new key with an old address.
 * Compared as clients see it, so a key replaced on its own is kept and is no conflict.
 */
export function applyMcpServersPrecondition(
  current: ServerSettings,
  patch: ServerSettingsPatch,
  settingsPath: string,
): Effect.Effect<ServerSettingsPatch, ServerSettingsError> {
  const { mcpServersExpected: expected, ...rest } = patch;
  if (expected === undefined) return Effect.succeed(rest);
  return Object.keys(rest.mcpServers ?? {}).every((name) =>
    mcpServerUnchanged(current, name, expected[name]),
  )
    ? Effect.succeed(rest)
    : Effect.fail(new ServerSettingsError({ settingsPath, operation: "mcp-server-changed" }));
}
