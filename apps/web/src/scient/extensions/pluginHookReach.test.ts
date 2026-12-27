import type { ScientPluginSummary } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vitest";

import { agentsSupportingHooks, hookPluginsFor, hookPluginsLostOnSwitch } from "./pluginHookReach";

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
      name: "lab-tools",
      specVersion: "1.1.0",
      author: "Acme",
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
    expect(agentsSupportingHooks(scientPlugin(), [runsHooks, claude, codex])).toEqual([runsHooks]);
    // An agent's own plugin of the same name does not run the Scient copy.
    const native = provider({
      ...claude,
      plugins: [{ ...claude.plugins![0], name: "lab-tools@acme" }],
    });
    expect(agentsSupportingHooks(scientPlugin(), [native])).toEqual([]);
    expect(agentsSupportingHooks(scientPlugin({ enabled: false }), [native, runsHooks])).toEqual(
      [],
    );
  });

  it("counts each agent's hooks only in the format it runs", () => {
    // One folder with both: Claude Code's hooks/hooks.json and a package's own hooks.json.
    const both = {
      id: "row",
      name: "both@acme",
      displayName: "Both",
      source: "local",
      enabled: true,
      hookEvents: ["Notification"],
      agentPlugin: { name: "both", specVersion: "1.1.0", hookEvents: ["SessionStart"] },
    };
    const events = (agent: ServerProvider, row: unknown) =>
      hookPluginsFor(provider({ ...agent, plugins: [row] }), []).map((plugin) => plugin.events);
    expect(events(claude, both)).toEqual([["Notification"]]);
    expect(events(runsHooks, both)).toEqual([["SessionStart"]]);
    // Scient Agent does not run Claude Code's format, so a switch to it loses those hooks.
    expect(events(runsHooks, claude.plugins![0])).toEqual([]);
    const next = provider({ ...runsHooks, plugins: claude.plugins });
    expect(hookPluginsLostOnSwitch(claude, next, []).map((plugin) => plugin.name)).toEqual([
      "Formatter",
    ]);
  });

  it("counts a plugin both agents run as lost when some of its events are", () => {
    const lab = scientPlugin();
    const inClaude = (hookEvents: ReadonlyArray<string>) =>
      provider({
        ...claude,
        plugins: [
          {
            id: "claude:user:lab-tools@acme:0",
            name: "lab-tools@acme",
            source: "local",
            enabled: true,
            hookEvents,
            agentPlugin: { ...lab.agentPlugin, hookEvents: [] },
          },
        ],
      });
    const lost = (from: ServerProvider, to: ServerProvider) =>
      hookPluginsLostOnSwitch(from, to, [lab]).map(({ name, events }) => [name, events]);
    expect(lost(runsHooks, inClaude(["Notification"]))).toEqual([["Lab tools", ["SessionStart"]]]);
    expect(lost(inClaude(["Notification"]), runsHooks)).toEqual([["lab-tools", ["Notification"]]]);
    expect(lost(inClaude(["SessionStart", "Notification"]), runsHooks)).toEqual([
      ["lab-tools", ["Notification"]],
    ]);
    expect(lost(runsHooks, inClaude(["SessionStart", "Notification"]))).toEqual([]);
  });

  it("names the hook plugins a switch leaves behind, and nothing when none are lost", () => {
    expect(hookPluginsFor(claude, [])).toEqual([
      { key: "formatter@acme", name: "Formatter", events: ["PostToolUse"] },
    ]);
    expect(
      hookPluginsLostOnSwitch(claude, codex, [scientPlugin()]).map((plugin) => plugin.name),
    ).toEqual(["Formatter"]);
    expect(
      hookPluginsLostOnSwitch(runsHooks, claude, [scientPlugin()]).map((plugin) => plugin.name),
    ).toEqual(["Lab tools"]);
    // The same package running in the next agent too is not lost; one that only shares its name is.
    const claudeWithLab = (author: string) =>
      provider({
        ...claude,
        plugins: [
          {
            id: "claude:user:lab-tools@acme:0",
            name: "lab-tools@acme",
            source: "local",
            enabled: true,
            hookEvents: ["SessionStart"],
            agentPlugin: { name: "lab-tools", specVersion: "1.1.0", author, hookEvents: [] },
          },
        ],
      });
    expect(hookPluginsLostOnSwitch(runsHooks, claudeWithLab("Acme"), [scientPlugin()])).toEqual([]);
    expect(
      hookPluginsLostOnSwitch(runsHooks, claudeWithLab("Someone"), [scientPlugin()]).map(
        (plugin) => plugin.name,
      ),
    ).toEqual(["Lab tools"]);
    expect(hookPluginsLostOnSwitch(codex, runsHooks, [scientPlugin()])).toEqual([]);
    expect(hookPluginsLostOnSwitch(claude, claude, [])).toEqual([]);
    expect(hookPluginsLostOnSwitch(undefined, codex, [])).toEqual([]);
  });
});
