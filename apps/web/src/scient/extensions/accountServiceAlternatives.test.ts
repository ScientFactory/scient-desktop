import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it } from "vitest";

import {
  ACCOUNT_SERVICES,
  TELEGRAM_BOT_SERVER,
  accountServiceAlternatives,
  accountServiceRoutes as routesWith,
  isAccountServiceStoreEntry,
} from "./accountServices";

const accountServiceRoutes = (
  service: Parameters<typeof routesWith>[0],
  providers: Parameters<typeof routesWith>[1],
) => routesWith(service, providers, () => true, mSource);

const service = (id: string) => ACCOUNT_SERVICES.find((candidate) => candidate.id === id)!;
const telegram = service("telegram");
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

const codex = provider("codex", {
  auth: { status: "authenticated", type: "chatgpt", email: "person@example.com" },
});
const claude = (overrides: Partial<ServerProvider> = {}) =>
  provider("claudeAgent", { accountAppsAvailable: true, mcpServers: [], ...overrides });

describe("account service alternatives", () => {
  it("offers GhostPaw's Telegram bot from the curated catalog to someone without Claude", () => {
    // Without Claude no agent reaches Telegram through its plugin, but the bot still does.
    expect(accountServiceRoutes(telegram, [codex])).toEqual([]);
    expect(accountServiceAlternatives(telegram, [codex])).toEqual([
      { kind: "server", name: "scient.curated/telegram", label: "Telegram bot by GhostPaw" },
    ]);
    expect(accountServiceAlternatives(telegram, [])).toEqual([
      expect.objectContaining({ kind: "server", name: TELEGRAM_BOT_SERVER }),
    ]);
    // Claude's own Telegram plugin stays its route; the bot sits beside it, not in its place.
    const withClaude = [claude()];
    expect(accountServiceRoutes(telegram, withClaude).map((route) => route.family)).toEqual([
      "claude-store",
    ]);
    expect(accountServiceAlternatives(telegram, withClaude)).toHaveLength(1);
  });

  it("offers Figma's Claude Code plugin through an agent that can add it, beside the claude.ai connector", () => {
    const routes = accountServiceRoutes(figma, [claude()]);
    expect(routes.map((route) => route.family)).toEqual(["claude"]);
    expect(accountServiceAlternatives(figma, [codex, claude()])).toEqual([
      {
        kind: "store",
        instanceId: claude().instanceId,
        entryId: FIGMA_PLUGIN,
        label: "Figma for Claude Code",
      },
    ]);
  });

  it("links straight to Figma's Claude Code plugin once an agent has it installed", () => {
    const installed = claude({
      plugins: [
        {
          id: "claude:user:figma@claude-plugins-official:0",
          name: FIGMA_PLUGIN,
          source: "local",
          enabled: false,
        },
      ],
    });
    expect(accountServiceAlternatives(figma, [installed])).toEqual([
      {
        kind: "provider-plugin",
        instanceId: installed.instanceId,
        pluginId: "claude:user:figma@claude-plugins-official:0",
        label: "Figma for Claude Code",
      },
    ]);
  });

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

  it("offers no Claude Code plugin where no agent can add one", () => {
    const unavailable = claude({ status: "error" });
    const oldScient = provider("scient", { version: "0.1.0", usesClaudePlugins: true });
    expect(accountServiceAlternatives(figma, [codex, unavailable, oldScient])).toEqual([]);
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

  it("lists Figma's Claude Code plugin on Figma's page rather than as a second Figma in Discover", () => {
    const entry = {
      id: FIGMA_PLUGIN,
      name: "figma",
      displayName: "Figma",
      kind: "shared" as const,
      apps: [],
    };
    expect(isAccountServiceStoreEntry(entry, [{ ...figma, claude: undefined }])).toBe(true);
  });
});
