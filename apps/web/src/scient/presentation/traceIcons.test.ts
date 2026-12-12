import { describe, expect, it } from "vite-plus/test";

import { isScientSkillTool } from "./traceIcons";

describe("trace icons", () => {
  it("recognizes Scient's skill tools in every provider's spelling", () => {
    for (const name of [
      "scient_skills_list",
      "scient_skill_load",
      "mcp__t3-code__scient_skill_read_resource",
      "t3-code · scient_skills_list",
    ]) {
      expect(isScientSkillTool([name])).toBe(true);
    }
    expect(isScientSkillTool(["scient_sources_list", "skill", undefined])).toBe(false);
  });
});
