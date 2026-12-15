import { describe, expect, it } from "vite-plus/test";

import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import { scientAgentToolCopy } from "./ScientAgentCopy.ts";

describe("scientAgentToolCopy", () => {
  // An upstream rewording silently stops a replacement from matching; agents then read T3's name.
  it("leaves no T3 product name in an orchestrator tool description agents read", () => {
    for (const [name, tool] of Object.entries(OrchestratorToolkit.tools)) {
      const description = scientAgentToolCopy({ description: tool.description ?? "" }).description;
      expect({ name, description }).not.toEqual({
        name,
        description: expect.stringMatching(/(?<![\w./@-])T3(?!\w)/),
      });
    }
  });

  it("tells agents a scheduled webhook needs this environment's public URL", () => {
    const description = scientAgentToolCopy({
      description: OrchestratorToolkit.tools.schedule_task.description ?? "",
    }).description;
    expect(description).toContain(
      "given run permission and a public URL for this environment, such as through Tailscale",
    );
  });
});
