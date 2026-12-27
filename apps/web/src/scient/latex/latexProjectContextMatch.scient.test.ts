import { expect, it } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import { planVisualProjectEdit } from "./latexProjectVisual";
import { sameLatexProjectContext } from "./latexProjectContextMatch";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";

function make(chapter = "Alpha", style = "\\newcommand{\\foo}{Foo}", revision = "1") {
  const files = new Map(
    [
      [
        "root.tex",
        "\\documentclass{article}\n\\usepackage{local}\n\\begin{document}\n\\input{one}\n\\input{one}\n\\end{document}",
      ],
      ["one.tex", chapter],
      ["local.sty", style],
    ].map(([path, contents]) => [
      path!,
      {
        contents: contents!,
        revision: path === "local.sty" ? revision : "1",
        truncated: false,
        owner: { documentId: path!, editVersion: 0 },
      },
    ]),
  );
  return {
    ...assembleLatexProject("root.tex", files, { absent: { has: (p) => !files.has(p) } }),
    files,
  };
}
it("invalidates declaration revisions, negative lookups and remapped occurrences", () => {
  const a = make();
  expect(sameLatexProjectContext(a, make())).toBe(true);
  expect(a.context.paths).toContain("local.sty");
  expect(sameLatexProjectContext(a, make(undefined, undefined, "2"))).toBe(false);
  expect(sameLatexProjectContext(a, make(undefined, "\\newcommand{\\foo}{Bar}"))).toBe(false);
  expect(
    sameLatexProjectContext(a, { ...a, context: { ...a.context, absent: ["other.sty"] } }),
  ).toBe(false);
  expect(
    sameLatexProjectContext(a, {
      ...a,
      document: {
        ...a.document,
        spans: a.document.spans.map((s) => ({ ...s, occurrence: s.occurrence + 1 })),
      },
    }),
  ).toBe(false);
});
it("deduplicates agreeing edits and refuses competing appearances", () => {
  const { document, files } = make();
  const patches = document.spans
    .filter((s) => s.path === "one.tex")
    .map((s) => ({ start: s.from, end: s.from + 5, expected: "Alpha", replacement: "Beta" }));
  expect(patches).toHaveLength(2);
  const plan = planVisualProjectEdit(
    document,
    { source: document.source, patches },
    files,
    "root.tex",
  );
  expect(plan.error).toBeNull();
  const next = plan.edits.get("one.tex")!.patches;
  expect(next).toHaveLength(1);
  expect(
    make(applyDocumentSourcePatches("Alpha", next)).document.source.match(/Beta/g),
  ).toHaveLength(2);
  patches[1]!.replacement = "Gamma";
  expect(
    planVisualProjectEdit(document, { source: document.source, patches }, files, "root.tex").edits
      .size,
  ).toBe(0);
});
