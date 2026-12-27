import { describe, expect, it } from "vite-plus/test";
import { mermaidMarkdownCopySource } from "./mermaidExport";

describe("diagram export names and copied Markdown", () => {
  it("uses a longer fence when the diagram source contains triple backticks", () => {
    expect(mermaidMarkdownCopySource("flowchart LR\n  A[```]", "mermaid", undefined)).toBe(
      "````mermaid\nflowchart LR\n  A[```]\n````\n\n",
    );
  });
});
