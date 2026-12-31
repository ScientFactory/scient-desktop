import { expect, it } from "vite-plus/test";
import { invertLatexSourcePatches } from "./latexSourceEditPlan";
import {
  applyLatexVisualDocumentChange,
  projectLatexSourceEdit,
  projectLatexVisualDocument as parse,
  visualDefinitionAt as lookup,
} from "./latexVisualDocument";

const document = (body: string) =>
  "\\documentclass{article}\r\n\\newcommand{\\animal}{base}\n" +
  "\\begin{document}\r\n" +
  body +
  "\n\\end{document}";
const meaning = (doc: ReturnType<typeof parse>, text: string) =>
  lookup(doc, doc.source.indexOf(text), "animal");
const definition = (body: string) => ({ kind: "defined", definition: { body } });

it("agrees with fresh reads and undo after prose and definition edits", () => {
  const src = document(
    "First paragraph.\n\n\\renewcommand{\\animal}{new}\r\n\r\n" +
      "Now \\animal{} here.\n\nLast paragraph.\r\n\r\nEnd.",
  );
  const original = parse(src);
  expect(meaning(original, "First")).toMatchObject(definition("base"));
  const prior = meaning(original, "Last");
  expect(prior).toMatchObject(definition("new"));
  for (const needle of ["Last paragraph.", "First paragraph."]) {
    const items = original.content.content!.slice();
    const i = original.blocks.findIndex((b) => b.source === needle);
    const node = items[i]!;
    items[i] = { ...node, content: [{ ...node.content![0]!, text: needle + "x" }] };
    const change = applyLatexVisualDocumentChange(src, original, {
      ...original.content,
      content: items,
    })!;
    expect(change.source).toBe(src.replace(needle, needle + "x"));
    const after = meaning(change.projection, "Last");
    const fresh = parse(change.source);
    expect(after).toEqual(meaning(fresh, "Last"));
    expect(change.projection.blocks.map((b) => [b.from, b.to, b.source, b.editable])).toEqual(
      fresh.blocks.map((b) => [b.from, b.to, b.source, b.editable]),
    );
    const undo = projectLatexSourceEdit(
      {
        source: change.source,
        patches: invertLatexSourcePatches(src, change.edit.patches),
      },
      original.content,
      change.source,
      change.projection,
    )!;
    expect(undo.source).toBe(src);
    expect(meaning(undo.projection, "Last")).toEqual(prior);
  }
  const changedSource = src.replace("{new}", "{red}");
  const start = src.indexOf("{new}") + 1;
  const updated = projectLatexSourceEdit(
    { source: src, patches: [{ start, end: start + 3, replacement: "red", expected: "new" }] },
    parse(changedSource).content,
    src,
    original,
  )!.projection;
  expect(updated.source).toBe(changedSource);
  expect(meaning(updated, "Last")).toEqual(meaning(parse(changedSource), "Last"));
  expect(meaning(updated, "Last")).toMatchObject(definition("red"));
  expect(meaning(original, "Last")).toEqual(prior);

  // A macro that reads \animal finds the binding of each place it is used in.
  const relayed = document(
    "\\newcommand{\\relay}{\\animal+1}\n\nLead.\n\n$\\relay$.\n\n" +
      "{\\def\\animal{fox}Local $\\relay$.}\n\nAfter $\\relay$.",
  );
  for (const value of ["base", "dog", "base"]) {
    const source = relayed.replace("{base}", "{" + value + "}");
    const before = parse(source);
    const items = structuredClone(before.content.content!);
    const lead = items.flatMap((n) => n.content ?? []).find((n) => n.text?.includes("Lead."))!;
    lead.text = lead.text!.replace("Lead.", "Leadx.");
    const change = applyLatexVisualDocumentChange(source, before, {
      ...before.content,
      content: items,
    })!;
    expect(change.source).toBe(source.replace("Lead.", "Leadx."));
    const uses = [...change.source.matchAll(/\\relay\$/gu)].map((use) => use.index);
    for (const reading of [change.projection, parse(change.source)])
      expect(uses.map((at) => lookup(reading, at, "animal"))).toMatchObject(
        [value, "fox", value].map(definition),
      );
  }
});

it("respects exact local shadowing and exit, refusing unbounded effects", () => {
  const doc = parse(
    document(
      "Before.\n\n{\\def\\animal{inner}Inside. {\\def\\animal{deep}Deep.} Again.}\n\nAfter.",
    ),
  );
  for (const [where, body] of [
    ["Before", "base"],
    ["Inside", "inner"],
    ["Deep", "deep"],
    ["Again", "inner"],
    ["After", "base"],
  ] as const)
    expect(meaning(doc, where), where).toMatchObject(definition(body));
  expect(meaning(parse(document("\\input{unresolved}\nAfter.")), "After")).toEqual({
    kind: "unknown",
  });
  expect(
    meaning(parse(document("\\ifx\\a\\b\\def\\animal{ambiguous}\\fi After.")), "After"),
  ).toEqual({ kind: "unknown" });
  expect(lookup(doc, -1, "animal")).toBeNull();
  // The same spelling after a definition in the body is not the formula the preamble defines.
  const body = "Before $\\animal$.\n\n\\renewcommand{\\animal}{b}\n\nAfter $\\animal$.";
  const shown = parse(document(body)).content.content!.map((block) =>
    block.content?.flatMap(({ type, attrs }) => (attrs ? [[type, attrs.tex ?? attrs.raw]] : [])),
  );
  expect(shown.at(0)).toEqual([["latexInlineMath", "\\animal"]]);
  expect(shown.at(-1)).toEqual([["latexInlineCommand", "$\\animal$"]]);
});

it("widens when a binding enters or leaves a group and restores the original bytes", () => {
  const before = document("Top.\n\n\\def\\animal{red}Here.\n\nAfter.");
  const open = before.indexOf("\\def");
  const close = before.indexOf("Here.") + 5;
  const scoped =
    before.slice(0, open) + "{" + before.slice(open, close) + "}" + before.slice(close);
  const patches = [
    { start: open, end: open, expected: "", replacement: "{" },
    { start: close, end: close, expected: "", replacement: "}" },
  ];
  const original = parse(before);
  expect(meaning(original, "After.")).toMatchObject(definition("red"));
  const grouped = projectLatexSourceEdit(
    { source: before, patches },
    parse(scoped).content,
    before,
    original,
  )!.projection;
  expect(grouped.source).toBe(scoped);
  expect(meaning(grouped, "Here.")).toMatchObject(definition("red"));
  expect(meaning(grouped, "After.")).toMatchObject(definition("base"));
  const undone = projectLatexSourceEdit(
    { source: scoped, patches: invertLatexSourcePatches(before, patches) },
    original.content,
    scoped,
    grouped,
  )!.projection;
  expect(undone.source).toBe(before);
  expect(meaning(undone, "After.")).toEqual(meaning(original, "After."));
});
