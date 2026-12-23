import { expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { assembleVisualProject, planVisualProjectEdit } from "./latexProjectVisual";
import { createLatexEditorSourceSnapshot, invertLatexSourcePatches } from "./latexSourceEditPlan";
import { projectSelectionRange } from "./latexProjectRanges";

const root =
  "\\documentclass{article}\n\\newcommand{\\tagged}[1]{\\textit{#1}}\n\\begin{document}\n\\input{a}\n\\end{document}";
const body = "Prose. $\\frac{1}{27}$ and \\tagged{argument}. % keep\n";
const file = (contents: string, documentId: string, editVersion = 1) => ({
  contents,
  owner: { documentId, editVersion },
  revision: "r",
  truncated: false,
});
it.each(["Prose", "27", "argument"])(
  "binds %s to the live chapter and inverts only that patch",
  (expected) => {
    const files = new Map([
      ["root.tex", file(root, "main")],
      ["a.tex", file(body, "a")],
    ]);
    const document = assembleVisualProject("root.tex", files);
    const editorSnapshot = createLatexEditorSourceSnapshot(document.source);
    const start = document.source.indexOf(expected),
      end = start + expected.length;
    const target = projectSelectionRange({ document, files, editorSnapshot }, editorSnapshot.id, {
      from: start,
      to: end,
    })!;
    expect(target.physical).toMatchObject({
      path: "a.tex",
      occurrence: 2,
      revision: "r",
      from: body.indexOf(expected),
      owner: { editVersion: 1 },
    });
    const plan = planVisualProjectEdit(
      document,
      { source: document.source, patches: [{ start, end, expected, replacement: "9" }] },
      files,
      "root.tex",
    );
    expect([...plan.edits.keys()]).toEqual(["a.tex"]);
    const patch = plan.edits.get("a.tex")!;
    const next = applyDocumentSourcePatches(body, patch.patches);
    expect(next).toBe(body.replace(expected, "9"));
    files.set("a.tex", file(next, "a", 2));
    const changed = assembleVisualProject("root.tex", files);
    const edit = {
      source: changed.source,
      patches: [],
      physical: [
        {
          path: "a.tex",
          documentId: "a",
          source: next,
          patches: invertLatexSourcePatches(body, patch.patches),
        },
      ],
    };
    const undo = planVisualProjectEdit(changed, edit, files, "root.tex");
    expect(applyDocumentSourcePatches(next, undo.edits.get("a.tex")!.patches)).toBe(body);
    files.set("root.tex", file(root, "a"));
    expect(planVisualProjectEdit(changed, edit, files, "root.tex").error).not.toBeNull();
  },
);
