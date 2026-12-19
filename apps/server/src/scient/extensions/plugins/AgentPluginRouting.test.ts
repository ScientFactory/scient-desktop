import { ConnectorId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  agentPluginRoute,
  planAgentPluginRouting,
  type ActiveAgentPlugin,
} from "./AgentPluginRouting.ts";

const plugin = (overrides: Partial<ActiveAgentPlugin> = {}): ActiveAgentPlugin => ({
  pluginId: "lab-tools",
  specVersion: "1.1.0",
  root: "/state/scient-plugins/lab-tools",
  hasSkills: true,
  hasServers: true,
  hookEvents: [],
  connectorIds: [ConnectorId.make("con_labtools0001")],
  skillNames: ["notes"],
  ...overrides,
});

/** The routing reads only these fields; the rest of a provider snapshot is irrelevant here. */
const provider = (overrides: Record<string, unknown>): ServerProvider =>
  ({
    instanceId: "agent",
    driver: "codex",
    plugins: [],
    ...overrides,
  }) as unknown as ServerProvider;

describe("Agent Plugins routing", () => {
  it("carries a package through Scient's layer to an agent without it", () => {
    const codex = provider({ driver: "codex" });
    expect(agentPluginRoute(codex, plugin())).toBe("scient");
    expect(planAgentPluginRouting([plugin()], codex)).toEqual({
      pluginDirs: [],
      withheldConnectorIds: new Set(),
      withheldSkillNames: [],
    });
  });

  it("leaves an agent's own enabled copy to deliver it, by plugin name across marketplaces", () => {
    const claude = provider({
      driver: "claudeAgent",
      plugins: [
        {
          id: "claude:user:lab-tools@acme:0",
          name: "lab-tools@acme",
          source: "local",
          enabled: true,
        },
      ],
    });
    expect(agentPluginRoute(claude, plugin())).toBe("agent-copy");
    expect(planAgentPluginRouting([plugin()], claude)).toEqual({
      pluginDirs: [],
      withheldConnectorIds: new Set([ConnectorId.make("con_labtools0001")]),
      withheldSkillNames: ["notes"],
    });
    // A copy that is turned off does not deliver anything.
    const off = provider({
      driver: "claudeAgent",
      plugins: [{ id: "x", name: "lab-tools@acme", source: "local", enabled: false }],
    });
    expect(agentPluginRoute(off, plugin())).toBe("scient");
  });

  it("has Scient Agent load the whole package when it reads that version and its components", () => {
    const scient = provider({
      driver: "scient",
      agentPlugins: { versions: ["1.0.0", "1.1.0"], components: ["skills", "mcp", "hooks"] },
    });
    expect(planAgentPluginRouting([plugin()], scient)).toEqual({
      pluginDirs: ["/state/scient-plugins/lab-tools"],
      withheldConnectorIds: new Set([ConnectorId.make("con_labtools0001")]),
      withheldSkillNames: ["notes"],
    });
  });

  it("keeps Scient's layer when Scient Agent cannot load the package's version or parts", () => {
    // A build that predates the runtime-info field loads 1.0.0 skills and MCP only.
    const older = provider({
      driver: "scient",
      agentPlugins: { versions: ["1.0.0"], components: ["skills", "mcp"] },
    });
    expect(agentPluginRoute(older, plugin())).toBe("scient");
    expect(agentPluginRoute(older, plugin({ specVersion: "1.0.0" }))).toBe("agent-loads");
    const skillsOnly = provider({
      driver: "scient",
      agentPlugins: { versions: ["1.1.0"], components: ["skills"] },
    });
    expect(agentPluginRoute(skillsOnly, plugin())).toBe("scient");
    expect(agentPluginRoute(skillsOnly, plugin({ hasServers: false }))).toBe("agent-loads");
    // Another driver never loads packages from a folder, whatever it reports.
    expect(
      agentPluginRoute(
        provider({ driver: "codex", agentPlugins: { versions: ["1.1.0"], components: ["mcp"] } }),
        plugin(),
      ),
    ).toBe("scient");
  });
});
