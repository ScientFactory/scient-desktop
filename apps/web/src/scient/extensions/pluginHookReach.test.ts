import type { ScientPluginSummary, ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { agentsRunningHooks, hookPluginsFor, hookPluginsLostOnSwitch } from "./pluginHookReach";

/** Hook reach reads only these fields; the rest of a provider snapshot is irrelevant here. */
const provider = (overrides: Record<string, unknown>): ServerProvider =>
  ({
    instanceId: "agent",
    driver: "codex",
    enabled: true,
    installed: true,
    plugins: [],
    ...overrides,
  }) as unknown as ServerProvider;

const scientPlugin = (overrides: Partial<ScientPluginSummary> = {}): ScientPluginSummary =>
  ({
    pluginId: "lab-tools",
    displayName: "Lab tools",
    enabled: true,
    origin: "bundle",
    agentPlugin: {
      specVersion: "1.1.0",
      hasSkills: true,
      hasServers: false,
      hookEvents: ["SessionStart"],
      notes: [],
    },
    ...overrides,
  }) as ScientPluginSummary;

const runsHooks = provider({
  instanceId: "scient",
  driver: "scient",
  displayName: "Scient Agent",
  agentPlugins: { versions: ["1.1.0"], components: ["skills", "mcp", "hooks"] },
});
const claude = provider({
  instanceId: "claude",
  driver: "claudeAgent",
  displayName: "Claude",
  plugins: [
    {
      id: "claude:user:formatter@acme:0",
      name: "formatter@acme",
      displayName: "Formatter",
      source: "local",
      enabled: true,
      hookEvents: ["PostToolUse"],
    },
  ],
});
const codex = provider({ instanceId: "codex", driver: "codex", displayName: "Codex" });

describe("plugin hook reach", () => {
  it("counts a Scient-layer package's hooks only where Scient Agent runs them", () => {
    expect(hookPluginsFor(runsHooks, [scientPlugin()]).map((plugin) => plugin.key)).toEqual([
      "lab-tools",
    ]);
    expect(hookPluginsFor(codex, [scientPlugin()])).toEqual([]);
    const noHooks = provider({
      driver: "scient",
      agentPlugins: { versions: ["1.1.0"], components: ["skills", "mcp"] },
    });
    expect(hookPluginsFor(noHooks, [scientPlugin()])).toEqual([]);
    expect(hookPluginsFor(runsHooks, [scientPlugin({ enabled: false })])).toEqual([]);
    expect(agentsRunningHooks(scientPlugin(), [runsHooks, claude, codex])).toEqual([runsHooks]);
  });

  it("counts an agent's own plugin hooks in that agent", () => {
    expect(hookPluginsFor(claude, [])).toEqual([
      { key: "formatter", name: "Formatter", events: ["PostToolUse"] },
    ]);
  });

  it("names the hook plugins a switch leaves behind, and nothing when none are lost", () => {
    expect(
      hookPluginsLostOnSwitch(claude, codex, [scientPlugin()]).map((plugin) => plugin.name),
    ).toEqual(["Formatter"]);
    expect(
      hookPluginsLostOnSwitch(runsHooks, claude, [scientPlugin()]).map((plugin) => plugin.name),
    ).toEqual(["Lab tools"]);
    // The same plugin, by name, running in the next agent too is not lost.
    const claudeWithLab = provider({
      ...claude,
      plugins: [
        {
          id: "claude:user:lab-tools@acme:0",
          name: "lab-tools@acme",
          source: "local",
          enabled: true,
          hookEvents: ["SessionStart"],
        },
      ],
    });
    expect(hookPluginsLostOnSwitch(runsHooks, claudeWithLab, [scientPlugin()])).toEqual([]);
    expect(hookPluginsLostOnSwitch(codex, runsHooks, [scientPlugin()])).toEqual([]);
    expect(hookPluginsLostOnSwitch(claude, claude, [])).toEqual([]);
    expect(hookPluginsLostOnSwitch(undefined, codex, [])).toEqual([]);
  });
});
