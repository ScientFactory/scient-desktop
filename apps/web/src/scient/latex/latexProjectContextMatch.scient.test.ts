import { expect, it } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import { sameLatexProjectContext } from "./latexProjectContextMatch";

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
