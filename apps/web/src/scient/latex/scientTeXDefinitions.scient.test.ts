import { expect, it, vi } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import { createLatexEditorSourceSnapshot, invertLatexSourcePatches } from "./latexSourceEditPlan";
import { LiveIndex } from "./scientTeXLive";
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

it("reuses an accepted prose context, widens before definitions and agrees with fresh reads and undo", () => {
  vi.stubGlobal("localStorage", { getItem: () => "on" });
  try {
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
      if (needle.startsWith("Last") && after?.kind === "defined" && prior?.kind === "defined")
        expect(after.definition).toBe(prior.definition);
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
  } finally {
    vi.unstubAllGlobals();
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

it("keeps the occurrence with the snapshot and refuses stale or incomplete project evidence", () => {
  const root = document("\\input{piece}\n\n\\renewcommand{\\animal}{next}\n\n\\input{piece}");
  const chapter = "Use \\animal{} now.";
  const files = new Map([
    ["main.tex", { contents: root, revision: "1", truncated: false }],
    ["piece.tex", { contents: chapter, revision: "2", truncated: false }],
  ]);
  const { document: assembled, context } = assembleLatexProject("main.tex", files, {
    absent: { has: (p) => !files.has(p) },
  });
  const editorSnapshot = createLatexEditorSourceSnapshot(assembled.source, context.setupSource);
  const project = { document: assembled, files, editorSnapshot };
  const index = new LiveIndex();
  const doc = parse(assembled.source, 0, context.setupSource);
  expect(index.install(doc, project)).toBeTruthy();
  const uses = assembled.spans.filter((s) => s.path === "piece.tex");
  expect(uses).toHaveLength(2);
  for (const [i, span] of uses.entries()) {
    const result = index.definitionAt(project, index.revision, span.from, "animal");
    expect(result?.meaning).toMatchObject(definition(i ? "next" : "base"));
    expect(result?.physical.occurrence).toBe(span.occurrence);
    expect(index.definitionAt(project, "older", span.from, "animal")).toBeNull();
    expect(
      index.definitionAt(
        { ...project, document: { ...assembled, incomplete: true } },
        index.revision,
        span.from,
        "animal",
      ),
    ).toBeNull();
    const changed = new Map(files);
    changed.set("piece.tex", { contents: chapter, revision: "3", truncated: false });
    expect(
      index.definitionAt({ ...project, files: changed }, index.revision, span.from, "animal"),
    ).toBeNull();
  }
  const before = index.revision;
  const updatedFiles = new Map(files);
  updatedFiles.set("main.tex", {
    contents: root.replace("{next}", "{last}"),
    revision: "3",
    truncated: false,
  });
  const rebuilt = assembleLatexProject("main.tex", updatedFiles, {
    absent: { has: (p) => !updatedFiles.has(p) },
  });
  const next = {
    document: rebuilt.document,
    files: updatedFiles,
    editorSnapshot: createLatexEditorSourceSnapshot(
      rebuilt.document.source,
      rebuilt.context.setupSource,
    ),
  };
  const parsed = parse(next.document.source, 0, rebuilt.context.setupSource);
  expect(index.install(parsed, next)).toBeTruthy();
  expect(index.definitionAt(project, before, uses[1]!.from, "animal")).toBeNull();
  expect(index.definitionAt(next, index.revision, uses[1]!.from, "animal")?.meaning).toMatchObject(
    definition("last"),
  );
  expect(index.definitionAt(next, index.revision, uses[0]!.from, "animal")?.meaning).toMatchObject(
    definition("base"),
  );
  updatedFiles.set("piece.tex", { contents: chapter, revision: "4", truncated: false });
  expect(index.definitionAt(next, index.revision, uses[0]!.from, "animal")).toBeNull();
  expect(files.get("main.tex")?.contents).toBe(root);
  expect(files.get("piece.tex")?.contents).toBe(chapter);
});
