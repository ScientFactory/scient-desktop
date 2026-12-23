import { it, expect } from "vite-plus/test";
import { LiveIndex } from "./scientTeXLive";
import { projectLatexVisualDocument as parse, visualDefinitionAt } from "./latexVisualDocument";
import { assembleLatexProject } from "./latexProjectContext";
import { createLatexEditorSourceSnapshot as snapshot } from "./latexSourceEditPlan";
import type { DependencyQuery } from "./scientTeXDependencies";

const wrap = (body: string, pre = "") =>
  "\\documentclass{article}\r\n" + pre + "\\begin{document}\n" + body + "\r\n\\end{document}";
const globals = "\\newcommand{\\animal}{cat}\n\\newcommand{\\relay}{\\animal+1}\n";
const sample = wrap(
  [
    "Lead.",
    "\\[\\animal+2\\]",
    "\\[\\relay+3\\]",
    "\\[\\relay+3\\]",
    "{\\def\\animal{fox}Local $\\relay$.}",
    "Unrelated.",
    "After $\\animal$.",
  ].join("\n\n"),
  globals,
);
function project(source: string, piece?: string, owner = "owner") {
  const files = new Map([
    [
      "main.tex",
      {
        contents: source,
        truncated: false,
        revision: "disk",
        owner: { documentId: owner, editVersion: 1 },
      },
    ],
  ]);
  if (piece)
    files.set("p.tex", {
      contents: piece,
      truncated: false,
      revision: "p",
      owner: { documentId: "child", editVersion: 1 },
    });
  const { document, context } = assembleLatexProject("main.tex", files, {
    absent: { has: (p) => !files.has(p) },
  });
  return {
    files,
    document,
    editorSnapshot: snapshot(document.source, source, context.setupSource),
  };
}
function start(source: string, piece?: string) {
  const live = new LiveIndex(),
    p = project(source, piece);
  live.install(parse(p.document.source, 0, p.editorSnapshot.setupSource), p);
  live.prepareDependencies(live.revision);
  return { live, p };
}
function hit(index: LiveIndex, q: DependencyQuery) {
  const result = index.affectedBy(index.revision, q);
  if (result.kind !== "known") throw Error(result.reason);
  return result.blocks.map((id) => index.entries.findIndex((e) => e.id === id));
}
function forward(index: LiveIndex, i: number) {
  const row = index.forward(index.revision, index.entries[i]!.id);
  if (row.kind !== "known") throw Error(row.reason);
  expect(row.revision).toBe(index.revision);
  return { path: row.path, occurrence: row.occurrence, edges: row.edges };
}
function update(
  live: LiveIndex,
  src: string,
  from: number,
  length: number,
  replacement: string,
  owner = "owner",
) {
  const next = src.slice(0, from) + replacement + src.slice(from + length);
  const p = project(next, undefined, owner),
    revision = live.revision;
  live.accepted(revision, p.editorSnapshot.id, {
    source: src,
    patches: [
      { start: from, end: from + length, expected: src.slice(from, from + length), replacement },
    ],
  });
  const delta = live.install(
    parse(p.document.source, 0, p.editorSnapshot.setupSource),
    p,
    revision,
  )!;
  return { delta, next };
}

it("finds exact direct, indirect and shadowed uses versus independently changing one body", () => {
  const { live } = start(sample);
  const before = parse(sample),
    after = parse(sample.replace("{cat}", "{dog}"));
  // Independent oracle for this fixture. Ask two fresh readers at the
  // printed calls, without using graph edges or the site lookup.
  const differs = before.blocks.flatMap((b, i) => {
    const at =
      b.source.lastIndexOf("\\relay") >= 0
        ? b.source.lastIndexOf("\\relay")
        : b.source.lastIndexOf("\\animal");
    if (at < 0) return [];
    const read = (doc: typeof before) => {
      const result = visualDefinitionAt(doc, b.from + at, "animal");
      return result?.kind === "defined" ? result.definition?.body : null;
    };
    return read(before) !== read(after) ? [i] : [];
  });
  expect(differs).toEqual([1, 2, 3, 6]);
  expect(hit(live, { kind: "definition", at: sample.indexOf("cat") })).toEqual(differs);
  expect(hit(live, { kind: "definition", at: sample.indexOf("fox") })).toEqual([4]);
  expect(hit(live, { kind: "definition", at: sample.indexOf("\\newcommand{\\relay") })).toEqual([
    2, 3, 4,
  ]);
  expect(forward(live, 2).edges).toContainEqual(
    expect.objectContaining({
      name: "animal",
      via: ["relay"],
      definition: sample.indexOf("\\newcommand"),
    }),
  );
  expect(forward(live, 4).edges).toContainEqual(
    expect.objectContaining({
      name: "animal",
      via: ["relay"],
      definition: sample.indexOf("\\def"),
    }),
  );
  expect(forward(live, 5).edges).toEqual([]);
  expect(live.entries.every((e) => e.deferred)).toBe(true);
});

it("tags old dependents separately on replacement, rejects stale queries and never installs removed IDs", () => {
  const { live } = start(sample),
    rev = live.revision,
    prior = live.entries.map((e) => e.id);
  const { delta, next } = update(live, sample, sample.indexOf("cat"), 3, "dog");
  expect(delta.impact).toMatchObject({
    kind: "wide",
    revision: live.revision,
    previous: { revision: rev, kind: "known", blocks: [1, 2, 3, 6].map((i) => prior[i]) },
  });
  expect(live.forward(rev, prior[1]!)).toMatchObject({ kind: "wide", reason: "stale revision" });
  expect(live.prepareDependencies(rev)).toMatchObject({ kind: "wide" });
  expect(live.affectedBy(live.revision, { kind: "name", name: "animal" })).toMatchObject({
    kind: "wide",
    reason: "not indexed",
  });
  live.prepareDependencies(live.revision);
  expect(hit(live, { kind: "definition", at: next.indexOf("dog") })).toEqual([1, 2, 3, 6]);
  expect(live.forward(live.revision, prior[1]!)).toMatchObject({ kind: "wide" });
  expect(live.entries.some((e) => prior.includes(e.id))).toBe(false);
});

it("tracks unresolved calls through insertion, removal, undo and redo", () => {
  const s = wrap("Use $\\animal$.\n\nUnrelated.\n\nAgain $\\animal$.");
  const { live } = start(s),
    at = s.indexOf("\\begin"),
    decl = "\\newcommand{\\animal}{cat}\n";
  let source = s;
  for (const adding of [true, false, true, false]) {
    expect(hit(live, { kind: "name", name: "animal" })).toEqual([0, 2]);
    const { next, delta } = update(live, source, at, adding ? 0 : decl.length, adding ? decl : "");
    expect(delta.impact.kind).toBe("wide");
    live.prepareDependencies(live.revision);
    const fresh = start(next).live;
    expect(forward(live, 0).edges[0]?.kind).toBe(adding ? "macro" : "unresolved");
    for (let i = 0; i < 3; i++) expect(forward(live, i)).toEqual(forward(fresh, i));
    source = next;
  }
  expect(source).toBe(s);
});

it("rebinds a shifted body declaration and use, including a physical inverse, without materializing parts", () => {
  const s = wrap("Lead.\n\n\\renewcommand{\\animal}{dog}\n\nLater $\\animal$.", globals);
  const { live } = start(s);
  const at = s.indexOf("Lead") + 2;
  const { next, delta } = update(live, s, at, 0, "abc");
  expect(delta.impact).toMatchObject({ kind: "known", blocks: [live.entries[0]!.id], scanned: 1 });
  expect(hit(live, { kind: "definition", at: next.indexOf("dog") })).toEqual([2]);
  const r = update(live, next, next.indexOf("Later") + 1, 0, "x");
  expect(forward(live, 2)).toEqual(forward(start(r.next).live, 2));
  const p = project(next);
  const startAt = next.indexOf("Later") + 1;
  live.accepted(live.revision, p.editorSnapshot.id, {
    source: r.next,
    patches: [],
    physical: [
      {
        path: "main.tex",
        documentId: "owner",
        source: r.next,
        patches: [{ start: startAt, end: startAt + 1, expected: "x", replacement: "" }],
      },
    ],
  });
  expect(live.install(parse(next), p)?.impact.kind).toBe("known");
  expect(forward(live, 2)).toEqual(forward(start(next).live, 2));
  expect(live.entries.every((e) => e.deferred)).toBe(true);
});

it("covers unopened uses, duplicate formulas and references without opening any fields", () => {
  const src = wrap(
    Array.from({ length: 240 }, (_, i) =>
      i === 1
        ? "Target \\label{a}."
        : i === 2
          ? "See \\ref{a} and \\eqref{b}."
          : i >= 238
            ? "\\[\\animal\\]"
            : "Prose.",
    ).join("\n\n"),
    globals,
  );
  const { live } = start(src);
  expect(hit(live, { kind: "label", key: "a" })).toEqual([2]);
  expect(hit(live, { kind: "label", key: "b" })).toEqual([2]);
  expect(forward(live, 2).edges).toMatchObject([
    { name: "a", labelBlock: live.entries[1]!.id },
    { name: "b", labelBlock: null },
  ]);
  expect(hit(live, { kind: "definition", at: src.indexOf("cat") })).toEqual([238, 239]);
  expect(live.entries.every((e) => !e.materialized)).toBe(true);
});

it("binds each included appearance but widens a repeated physical input", () => {
  const src = wrap("Intro.\n\n\\input{p}\n\n\\renewcommand{\\animal}{dog}\n\n\\input{p}", globals);
  const { live, p } = start(src, "Use $\\animal$.");
  const uses = live.entries.flatMap((e, i) => (e.block.source.includes("Use") ? [i] : []));
  expect(uses).toHaveLength(2);
  const first = forward(live, uses[0]!),
    second = forward(live, uses[1]!);
  expect(first.occurrence).not.toBe(second.occurrence);
  expect(hit(live, { kind: "file", path: "p.tex", occurrence: first.occurrence! })).toEqual([
    uses[0],
  ]);
  expect(live.affectedBy(live.revision, { kind: "file", path: "p.tex" })).toMatchObject({
    kind: "wide",
    reason: "repeated file",
  });
  expect(hit(live, { kind: "definition", at: p.document.source.indexOf("cat") })).toEqual([
    uses[0],
  ]);
  expect(hit(live, { kind: "definition", at: p.document.source.indexOf("dog") })).toEqual([
    uses[1],
  ]);
  expect(p.files.get("p.tex")!.contents).toBe("Use $\\animal$.");
});

it.each([
  ["$\\a$", "\\newcommand{\\a}{\\b+1}\n\\newcommand{\\b}{\\a+2}\n"],
  ["\\input{absent}", ""],
  ["$\\" + "a".repeat(256) + "$", ""],
  ["\\cite{article}", ""],
  ["\\stepcounter{page}", ""],
  ["\\ifx\\foo\\bar Maybe.\\fi", ""],
  ["\\label{dup} A \\label{dup}", ""],
] as const)("widens rather than returning an empty set for %s", (body, pre) => {
  const { live } = start(wrap(body, pre));
  const result = live.affectedBy(live.revision, { kind: "name", name: "a" });
  expect(result.kind).toBe("wide");
  if (body === "$\\a$") expect(result).toMatchObject({ reason: "cycle" });
});
it("keeps a name edge for unresolved indirect calls and finds a later declaration", () => {
  const src = wrap(
    "Earlier $\\relay$.\n\nLater $\\relay$.\n\nOther.",
    "\\newcommand{\\relay}{\\future+1}\n",
  );
  const { live } = start(src);
  expect(hit(live, { kind: "name", name: "future" })).toEqual([0, 1]);
  expect(forward(live, 0).edges).toContainEqual(
    expect.objectContaining({ name: "future", kind: "unresolved", via: ["relay"] }),
  );
  const at = src.indexOf("Later");
  const { next, delta } = update(live, src, at, 0, "\\newcommand{\\future}{3}\n\n");
  expect(delta.impact.kind).toBe("wide");
  live.prepareDependencies(live.revision);
  expect(hit(live, { kind: "definition", at })).toEqual([2]);
  expect(forward(live, 0).edges).toContainEqual(
    expect.objectContaining({ name: "future", kind: "unresolved" }),
  );
  expect(forward(live, 2)).toEqual(forward(start(next).live, 2));
});

it("does not infer independence from an unprepared graph, altered setup, unknown literal or incomplete project", () => {
  const p = project(sample);
  const doc = parse(sample);
  const l = new LiveIndex();
  l.install(doc, p);
  expect(l.affectedBy(l.revision, { kind: "name", name: "animal" })).toMatchObject({
    kind: "wide",
    reason: "not indexed",
  });
  for (const project of [
    { ...p, editorSnapshot: { ...p.editorSnapshot, setupSource: "other" } },
    { ...p, document: { ...p.document, incomplete: true } },
    { ...p, document: { ...p.document, missing: ["x.tex"] } },
  ]) {
    const index = new LiveIndex();
    index.install(doc, project);
    index.prepareDependencies(index.revision);
    expect(index.affectedBy(index.revision, { kind: "name", name: "animal" }).kind).toBe("wide");
  }
  const unknown = start(wrap("Bad \\verb|open")).live;
  expect(unknown.affectedBy(unknown.revision, { kind: "name", name: "animal" }).kind).toBe("wide");
});

it("rejects changed owners, missing graph and replaced file revisions", () => {
  const { live, p } = start(sample);
  const file = p.files.get("main.tex")!;
  p.files.set("main.tex", { ...file, owner: { ...file.owner, editVersion: 2 } });
  expect(live.forward(live.revision, live.entries[0]!.id).kind).toBe("wide");
  p.files.set("main.tex", { ...file, owner: { ...file.owner, documentId: "new" } });
  expect(live.forward(live.revision, live.entries[0]!.id).kind).toBe("wide");
  p.files.set("main.tex", { ...file, revision: "changed" });
  expect(live.forward(live.revision, live.entries[0]!.id).kind).toBe("wide");
  const fresh = start(sample).live;
  expect(
    update(fresh, sample, sample.indexOf("Lead"), 0, "x", "another").delta.impact,
  ).toMatchObject({ kind: "wide", reason: "changed owner" });
});
