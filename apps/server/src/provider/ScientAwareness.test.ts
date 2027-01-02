import { describe, expect, it } from "vite-plus/test";

import { CLAUDE_SCIENT_TOOL_PROJECTION } from "./ScientToolProjection.ts";
import { toMcpCapabilities } from "../mcp/McpInvocationContext.ts";
import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";
import { buildScientAwareness, SCIENT_CORE_AWARENESS } from "./ScientAwareness.ts";

/**
 * How each built-in provider receives Scient's awareness. Adding a provider
 * fails the coverage test until its delivery is decided here.
 */
const SCIENT_AWARENESS_DELIVERY = {
  acpRegistry: "first-prompt",
  antigravity: "first-prompt",
  claudeAgent: "system-preset-append",
  codex: "developer-instructions",
  cursor: "first-prompt",
  droid: "system-prompt-append",
  fx: "first-prompt",
  githubCopilot: "session-system-append",
  kiro: "first-prompt",
  // Muse has no system seam: the first turn carries it, and a changed one again.
  muse: "first-turn-and-on-change",
  opencode: "managed-server-per-message-system",
  omp: "before-agent-start-system-append",
  pi: "before-agent-start-system-append",
  scient: "before-agent-start-system-append",
} as const;

/** The blocks a session with these grants is sent, core first, each starting with its heading. */
const blocksFor = (capabilities: Iterable<string>): ReadonlyArray<string> => {
  const granted = new Set(capabilities);
  const known = toMcpCapabilities(granted);
  expect(known.size, "every capability is a real grant").toBe(granted.size);
  return buildScientAwareness(known).split(/\n\n(?=## )/u);
};

const headingsFor = (capabilities: Iterable<string>) =>
  blocksFor(capabilities).map((block) => block.slice(0, block.indexOf("\n")));

describe("Scient awareness", () => {
  it.each([
    [[], []],
    [["preview"], ["## Scient browser"]],
    [["accounts"], ["## Scient papers", "## Scient connectors"]],
  ])("with %j sends only the core and %j", (capabilities, headings) => {
    expect(headingsFor(capabilities)).toEqual(["## Scient", ...headings]);
    expect(blocksFor(capabilities)[0]).toBe(SCIENT_CORE_AWARENESS);
  });

  it("routes user-requested file opening through the provider's actual project tool", () => {
    expect(buildScientAwareness(new Set())).not.toContain("scient_file_open");
    const prompt = buildScientAwareness(
      new Set(["documents:build"]),
      CLAUDE_SCIENT_TOOL_PROJECTION,
    );
    expect(prompt).toContain("mcp__scient__scient_file_open");
    expect(prompt).toContain("ToolSearch");
    expect(prompt).toContain("external app or OS open command only if explicitly requested");
  });

  it("directs shell Python to the checkout through the available inventory tool", () => {
    const grants = toMcpCapabilities(new Set(["compute"]));
    expect(buildScientAwareness(grants, CLAUDE_SCIENT_TOOL_PROJECTION)).toContain(
      "mcp__scient__scient_compute_inventory` with pythonOnly: true",
    );
    expect(buildScientAwareness(grants)).toContain(
      "`scient_compute_inventory` with pythonOnly: true",
    );
    expect(buildScientAwareness(new Set())).not.toContain("pythonOnly");
  });

  it("names the live Word tools as exposed by the provider", () => {
    const grants = toMcpCapabilities(new Set(["documents:build"]));
    for (const name of [
      "scient_word_context",
      "scient_word_view",
      "scient_word_read",
      "scient_word_edit",
      "scient_word_undo",
    ]) {
      expect(buildScientAwareness(grants)).toContain("`" + name + "`");
      expect(buildScientAwareness(grants, CLAUDE_SCIENT_TOOL_PROJECTION)).toContain(
        "mcp__scient__" + name,
      );
      expect(buildScientAwareness(new Set())).not.toContain(name);
    }
  });

  it("requires an explicit delivery decision for every built-in provider", () => {
    const builtInKinds = BUILT_IN_DRIVERS.map((driver) => String(driver.driverKind)).toSorted();
    expect(Object.keys(SCIENT_AWARENESS_DELIVERY).toSorted()).toEqual(builtInKinds);
    // Oh My Pi uses Pi's session-local extension hook, appended to its string[] prompt.
    expect(SCIENT_AWARENESS_DELIVERY.omp).toBe(SCIENT_AWARENESS_DELIVERY.pi);
  });
});
