import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { assembleLatexProject } from "../latexProjectContext";
import { planVisualProjectEdit, type VisualProjectFile } from "../latexProjectVisual";
import {
  createLatexEditorSourceSnapshot,
  invertLatexSourcePatches,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "../latexSourceEditPlan";

export const values = [
  "% Made by Scient from fit.py, run r1 (2027-01-01).",
  "\\newcommand{\\resultFitHr}{0.72}",
  "",
].join("\n");
const table = [
  "% Made by Scient from fit.py, run r1 (2027-01-01).",
  "\\begin{tabular}{lr}",
  "\\toprule",
  "Arm & N \\\\",
  "\\midrule",
  "Drug & 41 \\\\",
  "\\bottomrule",
  "\\end{tabular}",
  "",
].join("\n");
const placed = { "results/fit/values.tex": values, "results/fit/table1.tex": table };

export const article = (body: string, preamble = "") =>
  "\\documentclass{article}\n" + preamble + "\\begin{document}\n" + body + "\n\\end{document}\n";

/** Every file has its own owner, and the host returns physical inverses, as the project does. */
export function resultProject(sources: Record<string, string>) {
  const texts = new Map(Object.entries({ ...placed, ...sources }));
  const versions = new Map<string, number>();
  const writes: string[][] = [];
  const refusals: string[] = [];
  const assemble = (source = texts) => {
    const files = new Map<string, VisualProjectFile>(
      [...source].map(([path, contents]) => [
        path,
        {
          contents,
          revision: "r" + (versions.get(path) ?? 0),
          truncated: false,
          owner: { documentId: path, editVersion: versions.get(path) ?? 0 },
        },
      ]),
    );
    const { document, context } = assembleLatexProject("main.tex", files, {
      absent: { has: (path) => !files.has(path) },
    });
    return {
      document,
      files,
      editorSnapshot: createLatexEditorSourceSnapshot(
        document.source,
        source.get("main.tex"),
        context.setupSource,
      ),
    };
  };
  let current = assemble();
  function write({
    snapshot,
    edit,
    expectedTarget,
    acceptsProjection,
  }: LatexVisualEditRequest): LatexVisualEditOutcome {
    if (snapshot !== current.editorSnapshot) return { accepted: false, reason: "Stale project" };
    const plan = planVisualProjectEdit(
      current.document,
      edit,
      current.files,
      "main.tex",
      expectedTarget,
    );
    if (plan.error) {
      refusals.push(plan.error);
      return { accepted: false, reason: plan.error };
    }
    if (acceptsProjection) {
      const proposed = new Map(texts);
      for (const [path, { patches }] of plan.edits)
        proposed.set(path, applyDocumentSourcePatches(texts.get(path)!, patches));
      const { source, setupSource } = assemble(proposed).editorSnapshot;
      if (!acceptsProjection(source, setupSource))
        return { accepted: false, reason: "Cannot show the value" };
    }
    writes.push([...plan.edits.keys()].sort());
    const physical = [...plan.edits].map(([path, { documentId, patches }]) => {
      const before = texts.get(path)!;
      const source = applyDocumentSourcePatches(before, patches);
      texts.set(path, source);
      versions.set(path, (versions.get(path) ?? 0) + 1);
      return { path, documentId, source, patches: invertLatexSourcePatches(before, patches) };
    });
    current = assemble();
    return {
      accepted: true,
      snapshot: current.editorSnapshot,
      inverseEdit: { source: current.document.source, patches: [], physical },
    };
  }
  /** Another writer's change, which the page has not shown yet. */
  function outside(path: string, text: string) {
    texts.set(path, text);
    versions.set(path, (versions.get(path) ?? 0) + 1);
    current = assemble();
  }
  const pathAt = (offset: number) =>
    current.document.spans.find((span) => span.from <= offset && offset < span.to)?.path;
  return { texts, writes, refusals, read: () => current, write, outside, pathAt };
}
