import { describe, expect, it } from "vite-plus/test";

import { isSubstantiveAnswer } from "./answerVisibility.ts";

describe("isSubstantiveAnswer", () => {
  it("folds short progress notes, including several short sentences", () => {
    expect(isSubstantiveAnswer("Pushed. Next is a short final Codex re-review.")).toBe(false);
    expect(isSubstantiveAnswer("Let me check the tests…")).toBe(false);
    expect(
      isSubstantiveAnswer("Tests pass. The build is still running. I'm checking the lint next."),
    ).toBe(false);
    expect(isSubstantiveAnswer("")).toBe(false);
  });

  it("keeps headings", () => {
    expect(isSubstantiveAnswer("## Diagnosis\nThe cache is stale.")).toBe(true);
    expect(isSubstantiveAnswer("Diagnosis\n=========\nThe cache is stale.")).toBe(true);
    expect(isSubstantiveAnswer("Diagnosis\n---------\nThe cache is stale.")).toBe(true);
    // A hash tag or an empty heading is not a heading.
    expect(isSubstantiveAnswer("#478 is merged.")).toBe(false);
    expect(isSubstantiveAnswer("#\nDone.")).toBe(false);
  });

  it("keeps a list of two or more items, not a single item", () => {
    expect(isSubstantiveAnswer("Found two issues:\n- the cache\n- the retry")).toBe(true);
    expect(isSubstantiveAnswer("Steps:\n1. Build\n2. Test")).toBe(true);
    expect(isSubstantiveAnswer("Checklist\n1. Confirm the deploy.")).toBe(false);
    // Items or a heading made of inline code still count.
    expect(isSubstantiveAnswer("- `foo`\n- `bar`")).toBe(true);
    expect(isSubstantiveAnswer("## `parse()`")).toBe(true);
  });

  it("keeps tables, fenced code, display math and images", () => {
    expect(isSubstantiveAnswer("| a | b |\n| --- | --- |\n| 1 | 2 |")).toBe(true);
    expect(isSubstantiveAnswer("Run:\n```sh\npnpm test\n```")).toBe(true);
    expect(isSubstantiveAnswer("~~~mermaid\ngraph TD; A-->B\n~~~")).toBe(true);
    expect(isSubstantiveAnswer("The energy is\n$$E = mc^2$$")).toBe(true);
    expect(isSubstantiveAnswer("\\[\nx^2\n\\]")).toBe(true);
    expect(isSubstantiveAnswer("Consider \\[E = mc^2\\] within a sentence.")).toBe(true);
    // A standalone block may hold blank lines.
    expect(isSubstantiveAnswer("$$\nx + y\n\n$$")).toBe(true);
    expect(isSubstantiveAnswer("\\[\nx + y\n\n\\]")).toBe(true);
    expect(isSubstantiveAnswer("\\begin{align*}\nx &= 1\n\\end{align*}")).toBe(true);
    expect(isSubstantiveAnswer("Here: ![plot](plot.png)")).toBe(true);
    expect(isSubstantiveAnswer("![plot][chart]\n\n[chart]: ./plot.png")).toBe(true);
    expect(isSubstantiveAnswer("![chart]\n\n[chart]: ./plot.png")).toBe(true);
    // Labels match as CommonMark normalises them; a destination may sit on the next line.
    expect(isSubstantiveAnswer("![build  chart]\n\n[Build chart]: ./plot.png")).toBe(true);
    expect(isSubstantiveAnswer("![chart]\n\n[chart]:\n  ./plot.png")).toBe(true);
    expect(isSubstantiveAnswer("![chart][]\n\n[chart]: ./plot.png")).toBe(true);
    expect(isSubstantiveAnswer("Done.", { hasImages: true })).toBe(true);
  });
});
