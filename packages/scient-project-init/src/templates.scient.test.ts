import { describe, expect, it } from "@effect/vitest";
import {
  renderAgentsTemplate,
  renderProgressTemplate,
  renderProjectTemplate,
} from "./templates.ts";

describe("project starter documents", () => {
  it("uses ordinary Markdown for editable guidance and prompts", () => {
    const project = renderProjectTemplate("New project");
    const agents = renderAgentsTemplate();
    const progress = renderProgressTemplate();
    for (const document of [project, agents, progress]) {
      expect(document).not.toContain("<!--");
      expect(document).not.toContain("-->");
    }
    expect(project).toContain("# New project\n");
    expect(progress).toContain("## Current focus");
    expect(agents).toContain("PROJECT.md");
    expect(agents).toContain("PROGRESS.md");
    expect(agents).toContain("Preserve user-authored context and instructions");
    expect(agents).toContain("Actively develop");
  });
});
