import { describe, expect, it } from "vitest";
import { accountServiceAlternatives, ACCOUNT_SERVICES } from "./accountServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

const service = (id: string) => ACCOUNT_SERVICES.find((candidate) => candidate.id === id)!;

const figma = service("figma");

const FIGMA_PLUGIN = "figma@claude-plugins-official";

const provider = (driver: string, overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make(`synthetic-${driver}`),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-13T00:00:00.000Z",
  version: null,
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const claude = (overrides: Partial<ServerProvider> = {}) =>
  provider("claudeAgent", { accountAppsAvailable: true, mcpServers: [], ...overrides });

describe("account service alternatives", () => {
  it("matches the Figma plugin by its exact id, never by a plugin that is only named Figma", () => {
    const lookalike = claude({
      plugins: [
        {
          id: "claude:user:figma@someone-else:0",
          name: "figma@someone-else",
          displayName: "Figma",
          source: "local",
          enabled: true,
        },
      ],
    });
    expect(accountServiceAlternatives(figma, [lookalike])).toEqual([
      expect.objectContaining({ kind: "store", entryId: FIGMA_PLUGIN }),
    ]);
  });

  it("reaches the plugin through Claude's store for a Scient Agent that loads Claude's plugins", () => {
    const scientAgent = provider("scient", { version: "0.1.3", usesClaudePlugins: true });
    expect(accountServiceAlternatives(figma, [scientAgent])).toEqual([
      expect.objectContaining({ kind: "store", instanceId: scientAgent.instanceId }),
    ]);
    const claudeAgent = claude();
    expect(accountServiceAlternatives(figma, [scientAgent, claudeAgent])).toEqual([
      expect.objectContaining({ kind: "store", instanceId: claudeAgent.instanceId }),
    ]);
  });
});
