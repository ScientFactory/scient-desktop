import { describe, expect, it } from "@effect/vitest";
import { renderAgentsTemplate, renderProjectTemplate } from "./templates.ts";

describe("project starter documents", () => {
  it("uses ordinary Markdown for editable guidance and prompts", () => {
    const project = renderProjectTemplate("New project");
    const agents = renderAgentsTemplate();
    for (const document of [project, agents]) {
      expect(document).not.toContain("<!--");
      expect(document).not.toContain("-->");
    }
    expect(project).toContain("# New project\n");
    expect(project).toContain("## Open questions");
    expect(agents).toContain("PROJECT.md");
    expect(agents).toContain("Preserve user-authored context and instructions");
    expect(agents).toContain("Actively develop");
  });
});
