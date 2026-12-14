import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { invertLatexSourcePatches } from "./latexSourceEditPlan";
import {
  adoptLatexVisualContent,
  applyLatexVisualDocumentChange,
  projectLatexSourceEdit,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

const document = (body: string) =>
  `\\documentclass{article}\r\n% untouched setup\r\n\\begin{document}\r\n${body}\r\n\\end{document}\r\n% untouched trailer`;
const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

describe("bounded structural source validation", () => {
  it("splits two spaces separately only when the live paragraph has both caret stops", () => {
    const source = document("Alpha  Beta");
    const opened = projectLatexVisualDocument(source);
    const typed = adoptLatexVisualContent(
      source,
      { type: "doc", content: [paragraph("Alpha  Beta")] },
      opened,
    );
    const split = { type: "doc", content: [paragraph("Alpha "), paragraph("Beta")] };
    expect(applyLatexVisualDocumentChange(source, opened, split)?.source).toBe(
      document("Alpha  \r\n\r\nBeta"),
    );
    expect(applyLatexVisualDocumentChange(source, typed, split)?.source).toBe(
      document("Alpha \r\n\r\nBeta"),
    );
  });

  it("keeps authored boundary spaces owned after a split so later edits and undo cannot strand them", () => {
    const source = document("Before.\r\n\r\nMiddle.\r\n\r\nAfter.");
    const projection = projectLatexVisualDocument(source),
      original = projection.content.content![1]!;
    const block = projection.blocks[1]!;
    const content = {
      ...projection.content,
      content: [
        projection.content.content![0]!,
        { ...original, content: [{ type: "text", text: " Middle " }] },
        paragraph("Continuation."),
        projection.content.content![2]!,
      ],
    };
    const edit = {
      source,
      patches: [
        {
          start: block.from,
          end: block.to,
          expected: block.source,
          replacement: " Middle \r\n\r\nContinuation.",
        },
      ],
    };
    const changed = projectLatexSourceEdit(edit, content, source, projection)!;
    expect(changed).not.toBeNull();
    const next = {
      ...changed.projection.content,
      content: changed.projection.content.content!.map((node, index) =>
        index === 1 ? { ...node, content: [{ type: "text", text: "Rewritten." }] } : node,
      ),
    };
    const rewritten = applyLatexVisualDocumentChange(changed.source, changed.projection, next)!;
    expect(rewritten.source).toContain("\r\n\r\nRewritten.\r\n\r\nContinuation.");
    expect(
      projectLatexSourceEdit(
        { source: changed.source, patches: invertLatexSourcePatches(source, edit.patches) },
        projection.content,
        changed.source,
        changed.projection,
      )?.source,
    ).toBe(source);
  });
  it("validates a split locally beside a paragraph whose spaces sit inside a wrapper", () => {
    const source = document(
      "\\textbf{ Lead} start.\r\n\r\nMiddle words.\r\n\r\nAfter \\emph{end }\r\n\r\nFar.",
    );
    const projection = projectLatexVisualDocument(source);
    const [lead, middle, after, far] = projection.content.content!;
    const block = projection.blocks[1]!;
    const content = {
      ...projection.content,
      content: [lead!, paragraph("Middle"), paragraph("words."), after!, far!],
    };
    const edit = {
      source,
      patches: [
        {
          start: block.from,
          end: block.to,
          expected: block.source,
          replacement: "Middle\r\n\r\nwords.",
        },
      ],
    };
    expect(middle).toBeDefined();
    const changed = projectLatexSourceEdit(edit, content, source, projection)!;
    expect(changed.source).toBe(
      document(
        "\\textbf{ Lead} start.\r\n\r\nMiddle\r\n\r\nwords.\r\n\r\nAfter \\emph{end }\r\n\r\nFar.",
      ),
    );
    // Validated in its window: the untouched far block keeps its owner instead
    // of being renumbered by a whole-document parse.
    expect(changed.projection.blocks.at(-1)!.id).toBe(projection.blocks.at(-1)!.id);
  });
  it("splits formatted prose, keeps untouched source bytes and distinct block owners, and undoes exactly", () => {
    const source = document(
      "Before~this.\r\n\r\n\\textbf{One~two three~four.}\r\n\r\nAfter~this.\r\n\r\nKeep~last.",
    );
    const projection = projectLatexVisualDocument(source);
    const original = projection.content.content![1]!,
      run = original.content![0]!;
    const content = {
      ...projection.content,
      content: [
        projection.content.content![0]!,
        { ...original, content: [{ ...run, text: "One\u00a0two" }] },
        { ...original, content: [{ ...run, text: "three\u00a0four." }] },
        ...projection.content.content!.slice(2),
      ],
    };
    const changed = applyLatexVisualDocumentChange(source, projection, content)!;
    expect(changed).not.toBeNull();
    expect(changed.source).toContain("One~two");
    expect(changed.source).toContain("three~four.");
    expect(changed.source.startsWith(source.slice(0, projection.blocks[1]!.from))).toBe(true);
    expect(changed.source.endsWith(source.slice(projection.blocks[2]!.from))).toBe(true);
    expect(new Set(changed.projection.blocks.map((block) => block.id)).size).toBe(
      changed.projection.blocks.length,
    );
    const inverse = invertLatexSourcePatches(source, changed.edit.patches);
    const undone = projectLatexSourceEdit(
      { source: changed.source, patches: inverse },
      projection.content,
      changed.source,
      changed.projection,
    )!;
    expect(undone.source).toBe(source);
    expect(applyDocumentSourcePatches(changed.source, inverse)).toBe(source);
    const redone = projectLatexSourceEdit(
      changed.edit,
      changed.projection.content,
      source,
      undone.projection,
    )!;
    expect(redone.source).toBe(changed.source);
  });
  it("joins paragraphs and preserves a source-only block outside the local edit window", () => {
    const source = document(
      "First~words.\r\n\r\nSecond~words.\r\n\r\nThird.\r\n\r\nFourth.\r\n\r\n\\unknown{keep these exact bytes}",
    );
    const projection = projectLatexVisualDocument(source);
    const content = {
      ...projection.content,
      content: [
        paragraph("First\u00a0words.Second\u00a0words."),
        ...projection.content.content!.slice(2),
      ],
    };
    const changed = applyLatexVisualDocumentChange(source, projection, content)!;
    expect(changed).not.toBeNull();
    expect(changed.source).toContain("First~words.Second~words.");
    expect(changed.source.endsWith(source.slice(projection.blocks[2]!.from))).toBe(true);
    expect(
      projectLatexSourceEdit(
        { source: changed.source, patches: invertLatexSourcePatches(source, changed.edit.patches) },
        projection.content,
        changed.source,
        changed.projection,
      )?.source,
    ).toBe(source);
  });
  it.each([
    ["inside a word", "lo", "\n"],
    ["at a source line break", "Urban soils are a", "\n"],
    ["inside a word", "lo", "\r\n"],
    ["at a source line break", "Urban soils are a", "\r\n"],
  ])("a split %s and the join after it give back the file's bytes (%j)", (_where, before, eol) => {
    const source = [
      "\\documentclass{article}",
      "\\begin{document}",
      "\\section{Intro}\\label{sec:intro}",
      "Urban soils are a",
      "poorly constrained part  of the long % kept",
      "cycle.",
      "",
      "Next.",
      "\\end{document}",
      "",
    ].join(eol);
    const projection = projectLatexVisualDocument(source);
    const text = (node: JSONContent): string =>
      node.text ?? (node.content ?? []).map(text).join("");
    const paragraph = projection.content.content![1]!;
    const at = text(paragraph).indexOf(before === "lo" ? "long" : before) + before.length;
    const content = {
      ...projection.content,
      content: [
        projection.content.content![0]!,
        { ...paragraph, content: [{ type: "text", text: text(paragraph).slice(0, at) }] },
        { ...paragraph, content: [{ type: "text", text: text(paragraph).slice(at) }] },
        ...projection.content.content!.slice(2),
      ],
    };
    const split = applyLatexVisualDocumentChange(source, projection, content)!;
    // The heading keeps its line; only the break Enter made is new.
    expect(split.source).toContain(`\\label{sec:intro}${eol}Urban soils are a`);
    expect(split.source.replace(before + eol + eol, before)).toBe(source);
    const parts = split.projection.content.content!;
    const joined = applyLatexVisualDocumentChange(split.source, split.projection, {
      ...split.projection.content,
      content: [
        parts[0]!,
        { ...parts[1]!, content: [...parts[1]!.content!, ...parts[2]!.content!] },
        ...parts.slice(3),
      ],
    })!;
    expect(joined.source).toBe(source);
  });
  it("joins paragraphs a blank line or more apart with nothing between them", () => {
    const source = document("First.\r\n\r\n\r\nSecond.\r\n\r\nThird.");
    const projection = projectLatexVisualDocument(source);
    const changed = applyLatexVisualDocumentChange(source, projection, {
      ...projection.content,
      content: [paragraph("First.Second."), projection.content.content![2]!],
    })!;
    expect(changed.source).toBe(document("First.Second.\r\n\r\nThird."));
  });
  it("rejects an inverse whose content does not match its source edit even with a supplied projection", () => {
    const source = document("Before.\r\n\r\nMiddle.\r\n\r\nAfter.");
    const projection = projectLatexVisualDocument(source),
      block = projection.blocks[1]!;
    expect(
      projectLatexSourceEdit(
        {
          source,
          patches: [
            { start: block.from, end: block.to, expected: block.source, replacement: "Changed." },
          ],
        },
        projection.content,
        source,
        projection,
      ),
    ).toBeNull();
    expect(
      projectLatexSourceEdit(
        {
          source,
          patches: [
            { start: block.from, end: block.to, expected: "Wrong owner", replacement: "Changed." },
          ],
        },
        projection.content,
        source,
        projection,
      ),
    ).toBeNull();
  });
});
