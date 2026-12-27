import { expect, it } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import { createLatexEditorSourceSnapshot } from "./latexSourceEditPlan";
import { projectVisualNavigation } from "./latexSourceNavigation";

it("locates the included line only in the exact file with a unique occurrence", () => {
  const source = "First.\r\nSecond.\r\n";
  const target = { requestId: 1, path: "chapter.tex", source, line: 2 };
  const project = (body: string) => {
    const root = "\\documentclass{article}\n\\begin{document}\n" + body + "\\end{document}";
    const files = new Map(
      [
        ["main.tex", root],
        ["chapter.tex", source],
      ].map(([path, contents]) => [
        path!,
        { contents: contents!, revision: "r", truncated: false },
      ]),
    );
    const { document } = assembleLatexProject("main.tex", files, {
      absent: { has: (path) => !files.has(path) },
    });
    const editorSnapshot = createLatexEditorSourceSnapshot(document.source, root);
    return { document, files, editorSnapshot, root };
  };
  const locate = (count: number) => {
    const opened = project("\\input{chapter}\n\n".repeat(count));
    expect(projectVisualNavigation(opened, { ...target, source: "Edited." })).toBeNull();
    return projectVisualNavigation(opened, target);
  };
  const selected = locate(1)!;
  expect(selected.source.slice(selected.from, selected.to)).toBe("Second.");
  expect(locate(2)).toBeNull();
  // A line around an expanded input is not the author's line, so it is not clipped to one.
  const { root, ...around } = project("Before \\input{chapter} after\n");
  expect(around.document.source).toContain("Second.");
  expect(
    projectVisualNavigation(around, { requestId: 7, path: "main.tex", source: root, line: 3 }),
  ).toBeNull();
});
