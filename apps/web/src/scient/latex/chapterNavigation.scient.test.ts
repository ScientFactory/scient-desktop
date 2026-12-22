import { expect, it } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import { createLatexEditorSourceSnapshot } from "./latexSourceEditPlan";
import { projectVisualNavigation } from "./latexSourceNavigation";

it("locates the included line only in the exact file with a unique occurrence", () => {
  const source = "First.\r\nSecond.\r\n";
  const target = { requestId: 1, path: "chapter.tex", source, line: 2 };
  const locate = (count: number) => {
    const root =
      "\\documentclass{article}\n\\begin{document}\n" +
      "\\input{chapter}\n\n".repeat(count) +
      "\\end{document}";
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
    const project = { document, files, editorSnapshot };
    expect(projectVisualNavigation(project, { ...target, source: "Edited." })).toBeNull();
    return projectVisualNavigation(project, target);
  };
  const selected = locate(1)!;
  expect(selected.source.slice(selected.from, selected.to)).toBe("Second.");
  expect(locate(2)).toBeNull();
});
