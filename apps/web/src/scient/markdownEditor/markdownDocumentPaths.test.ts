import { describe, expect, it } from "vite-plus/test";

import { shouldUseScientMarkdownEditor } from "./markdownDocumentPaths";

describe("Scient Markdown document paths", () => {
  it("uses the rich controller only for complete, editable, rendered plain Markdown", () => {
    const eligible = {
      path: "notes.markdown",
      readOnly: false,
      renderMarkdown: true,
      truncated: false,
    } as const;
    expect(shouldUseScientMarkdownEditor(eligible)).toBe(true);
    expect(shouldUseScientMarkdownEditor({ ...eligible, path: "notes.mdx" })).toBe(false);
    expect(shouldUseScientMarkdownEditor({ ...eligible, readOnly: true })).toBe(false);
    expect(shouldUseScientMarkdownEditor({ ...eligible, truncated: true })).toBe(false);
    expect(shouldUseScientMarkdownEditor({ ...eligible, renderMarkdown: false })).toBe(false);
  });
});
