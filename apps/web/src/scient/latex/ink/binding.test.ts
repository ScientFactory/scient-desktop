import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { expect, it, vi } from "vite-plus/test";
import {
  createLatexEditorSourceSnapshot as snapshot,
  invertLatexSourcePatches,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "../latexSourceEditPlan";
import { projectLatexVisualDocument } from "../latexVisualDocument";
import { bindInk } from "./binding";

const document = (body: string) =>
  "\\documentclass{article}\r\n\\begin{document}\n" + body + "\n\\end{document}\r\n";

function accept({ snapshot: base, edit }: LatexVisualEditRequest): LatexVisualEditOutcome {
  expect(edit.source).toBe(base.source);
  expect(edit.patches).toHaveLength(1);
  const source = applyDocumentSourcePatches(edit.source, edit.patches);
  return {
    accepted: true,
    snapshot: snapshot(source),
    inverseEdit: { source, patches: invertLatexSourcePatches(edit.source, edit.patches) },
  };
}

it("does not keep a stale block across a new paragraph boundary", () => {
  const source = document("A\nB\nC");
  const submit = vi.fn(accept);
  const binding = bindInk(snapshot(source), projectLatexVisualDocument(source), submit);
  expect(binding.apply(source.indexOf("\nB") + 1, "B", " ")).not.toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

it("updates only the second physical occurrence, rebases following blocks and undoes exactly", () => {
  const line = "Twin $\\frac{x}{2}$ and $\\frac{x}{2}$.";
  const changed = line.replace("{2}$.", "{27}$.");
  const source = document(line + "\r\n\r\n" + line + "\n\nAfter.");
  const submit = vi.fn(accept);
  const b = bindInk(snapshot(source), projectLatexVisualDocument(source), submit);
  const at = source.lastIndexOf(line);
  expect(b.apply(at, line, changed)).toBeNull();
  expect(submit.mock.calls[0]![0].edit.patches[0]).toMatchObject({
    start: source.lastIndexOf("{2}") + 2,
    expected: "",
    replacement: "7",
  });
  const next = b.current();
  const after = next.source.indexOf("After.");
  expect(b.apply(after, "After.", "Later.")).toBeNull();
  expect(submit.mock.calls[1]![0].snapshot).toBe(next);
  expect(b.apply(after, "Later.", "After.")).toBeNull();
  expect(b.apply(at, changed, line)).toBeNull();
  expect(b.current().source).toBe(source);
});

it("does not advance on refusal or allow another edit after a divergent acceptance", () => {
  const source = document("Text.");
  const base = snapshot(source);
  const submit = vi
    .fn(accept)
    .mockReturnValueOnce({ accepted: false, reason: "conflict" })
    .mockReturnValueOnce({
      ...accept({
        snapshot: base,
        edit: {
          source,
          patches: [{ start: 0, end: 0, replacement: "wrong" }],
        },
      }),
    });
  const b = bindInk(base, projectLatexVisualDocument(source), submit);
  const change = () => b.apply(source.indexOf("Text."), "Text.", "Next.");
  expect(change()).toBe("conflict");
  expect(change()).toBeTruthy();
  expect(change()).toBeTruthy();
  expect(b.current()).toBe(base);
  expect(submit).toHaveBeenCalledTimes(2);
});

it.each([
  ["Text.", "Text% hidden."],
  ["Text.", "Text.\nMore"],
  ["$\\frac{x}{2}$", "$\\frac{x}{2}$%"],
  ["$\\frac{x}{2}$", "$\\Frac{x}{2}$"],
  ["$\\frac{x}{2}$", "$\\frac{x}{a}$"],
  ["$\\alpha$", "$\\alphax$"],
  ["See \\label{a1}", "See \\label{a2}"],
  ["Plain % 12", "Plain % 13"],
  ["A\nB", "A\nC"],
])("rejects structural and unowned edits to %s", (line, replacement) => {
  const source = document(line);
  const submit = vi.fn(accept);
  const b = bindInk(snapshot(source), projectLatexVisualDocument(source), submit);
  expect(b.apply(source.indexOf(line), line, replacement)).toBeTruthy();
  expect(submit).not.toHaveBeenCalled();
});

it("requires current bytes, whole lines, setup, real editable blocks and one physical file", () => {
  const source = document("Plain.");
  const base = snapshot(source);
  const projection = projectLatexVisualDocument(source);
  const submit = vi.fn(accept);
  const start = source.indexOf("Plain.");
  const b = bindInk(base, projection, submit);
  expect(b.apply(start, "Other.", "Test.")).toBeTruthy();
  expect(b.apply(start + 1, "lain.", "Test.")).toBeTruthy();
  expect(b.apply(start, "Plain", "Test")).toBeTruthy();
  for (const changed of [
    { ...projection, source: source + " " },
    { ...projection, generated: {} as NonNullable<typeof projection.generated> },
    projectLatexVisualDocument(source, 0, source.replace("article", "book")),
    { ...projection, blocks: projection.blocks.map((block) => ({ ...block, editable: false })) },
    {
      ...projection,
      blocks: projection.blocks.map((block) => ({ ...block, from: block.from + 1 })),
    },
  ]) {
    expect(bindInk(base, changed, submit).apply(start, "Plain.", "Test.")).toBeTruthy();
  }
  for (const changed of [snapshot(source, "other"), snapshot(source, null, "other")]) {
    expect(bindInk(changed, projection, submit).apply(start, "Plain.", "Test.")).toBeTruthy();
  }
  expect(submit).not.toHaveBeenCalled();
});
