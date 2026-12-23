import { expect, it } from "vite-plus/test";
import { dependencies, LiveIndex, liveOrigin, partsOf, scientificParts } from "./scientTeXLive";
import {
  applyLatexVisualDocumentChange,
  projectLatexVisualDocument as parse,
} from "./latexVisualDocument";
import { assembleLatexProject } from "./latexProjectContext";
import { createLatexEditorSourceSnapshot as snapshot } from "./latexSourceEditPlan";
import { narrowMathFieldEdit } from "./latexMathFieldEdit";
import { planPagedFlow, type PagedUnit, type PagedPlan } from "./latexPagedFlow";
import { inputBudget } from "./scientTeXSchedule";
import { compareScientTeX } from "./scientTeXStorage";

function project(source: string, path = "renamed.tex") {
  const files = new Map([
    [
      path,
      {
        contents: source,
        revision: "v1",
        truncated: false,
        owner: { documentId: "a", editVersion: 1 },
      },
    ],
  ]);
  const { document } = assembleLatexProject(path, files);
  return { document: document!, files, editorSnapshot: snapshot(document!.source, source) };
}
it.each([
  ["alpha.tex", "New text here.\r\n\r\n\\[x=\\frac{a}{2}.\\]"],
  ["beta.tex", "Title before.\n\nA $\\frac{3}{\\frac{7}{2}}$ again."],
  ["gamma.tex", "Longer text \\(\\tfrac {n} {2}\\) here."],
] as const)("binds a denominator in %s", (name, source) => {
  const p = project(source, name),
    doc = parse(p.document.source);
  const parts = doc.blocks.flatMap((b) => partsOf(b).map((x) => ({ b, x })));
  expect(parts.some(({ x }) => x.role === "paragraph")).toBe(true);
  const { b, x } = parts.find(
    ({ x, b }) => x.role === "denominator" && b.source.slice(x.from, x.to) === "2",
  )!;
  const binding = liveOrigin(p, p.editorSnapshot, b, x)!;
  expect(binding.access).toBe("field");
  expect(binding.physical.path).toBe(name);
  expect(source.slice(binding.physical.from, binding.physical.to)).toBe("2");
  expect(source.slice(0, binding.physical.to) + "7" + source.slice(binding.physical.to)).toBe(
    source.replace("{2}", "{27}"),
  );
  expect(liveOrigin(p, snapshot(source), b, x)).toBeNull();
});
it("does not invent a missing argument", () => {
  expect(
    parse("\\[\\frac{n}\\]")
      .blocks.flatMap(partsOf)
      .some((x) => x.role === "denominator"),
  ).toBe(false);
});
it("keeps nested braces and a single physical digit edit", () => {
  const source = "Earlier.\n\nThe text\n\\[\n  T_n = \\frac{n}{\\frac{3}{2}}.\n\\]\n\nLater.";
  const doc = parse(source);
  const next = structuredClone(doc.content);
  const math = next.content!.find((n) => n.type === "latexDisplayMath")!;
  const before = "T_{n}=\\frac{n}{\\frac{3}{2}}.";
  math.attrs!.tex = narrowMathFieldEdit(math.attrs!.tex, before, before.replace("{2}", "{27}"));
  expect(math.attrs!.tex).toContain("{27}");
  expect(applyLatexVisualDocumentChange(source, doc, next)?.source).toBe(
    source.replace("{2}", "{27}"),
  );
});
it("recognizes MathLive compact nested digits without changing other spellings", () => {
  const a = "T_n = \\frac{n}{\\frac{3}{2}}.";
  const b = "T_{n}=\\frac{n}{\\frac32}.";
  const c = "T_{n}=\\frac{n}{\\frac{3}{27}}.";
  expect(narrowMathFieldEdit(a, b, c, null, true)).toBe(a.replace("{2}", "{27}"));
  expect(narrowMathFieldEdit(a, b, c)).toBeNull();
  expect(narrowMathFieldEdit(a, b.replace("32", "42"), c, null, true)).toBeNull();
});
it("consumes the real local projection, compares outside update, widens and rejects stale work", () => {
  const first = project("Earlier.\n\nThe text\n\\[\n  T_n = \\frac{n}{2}.\n\\]\n\nLater.");
  const doc = parse(first.document.source),
    live = new LiveIndex();
  const start = live.install(doc, first)!;
  const next = structuredClone(doc.content);
  const math = next.content!.find((n) => n.type === "latexDisplayMath")!;
  math.attrs!.tex = math.attrs!.tex.replace("{2}", "{27}");
  const edit = applyLatexVisualDocumentChange(doc.source, doc, next)!;
  const p = project(edit.source),
    target = live.target(first, edit.edit)!;
  live.accepted(start.revision, p.editorSnapshot.id, edit.edit);
  const delta = live.install(edit.projection, p, start.revision)!;
  expect(delta.updated).toContain(target.origin.id);
  expect(delta.local).toBe(true);
  expect(delta.updated.some((x) => x.endsWith("/denominator"))).toBe(true);
  expect(delta.reused).toBe(doc.blocks.length - 1);
  expect(live.entries.map((e) => e.parts)).toEqual(parse(edit.source).blocks.map(partsOf));
  expect(live.install(doc, first, start.revision)).toBeNull();
  const wide = project("\\newcommand{\\foo}{Bar}\n" + edit.source);
  const reset = live.install(parse(wide.document.source), wide)!;
  expect(reset.local).toBe(false);
  expect(reset.removed.length).toBeGreaterThan(0);
});
it("binds a logical digit offset only for the current exact owner", () => {
  const source = "Some text.\r\n\r\n\\[x=\\frac{4}{2}.\\]\r\n% keep\n";
  const p = project(source),
    live = new LiveIndex(),
    doc = parse(p.document.source);
  live.install(doc, p);
  const start = source.indexOf("2}") + 1;
  const patch = { start, end: start, expected: "", replacement: "7" };
  const edit = { source: doc.source, patches: [patch] };
  expect(live.target(p, edit)).toMatchObject({ role: "denominator", offset: 1, start, end: start });
  expect(live.target(project(source), edit)).toBeNull();
  expect(live.target(p, { ...edit, patches: [{ ...patch, expected: "x" }] })).toBeNull();
  expect(
    live.target(p, { ...edit, patches: [{ ...patch, end: start + 1, expected: "}" }] }),
  ).toBeNull();
});
it("retains placements for unchanged geometry and matches fresh flow after wrapping", () => {
  const units = Array.from({ length: 42 }, () => ({ height: 22, key: {}, gap: 0 }));
  function flow(items: PagedUnit[], previous?: PagedPlan) {
    const iter = planPagedFlow(
      items,
      { height: 110, top: 10, bottom: 10, gap: 10 },
      previous,
      true,
    );
    let v = iter.next();
    while (!v.done) v = iter.next();
    return v.value;
  }
  const before = flow(units);
  expect(flow(units.slice(), before).placements).toBe(before.placements);
  const replacement = units.with(1, { height: 22, key: {}, gap: 0 });
  expect(flow(replacement, before).placements).toBe(before.placements);
  expect(flow(replacement, before).units[1]).toBe(replacement[1]);
  const wrap = units.with(1, { height: 51, key: {}, gap: 0 });
  expect(flow(wrap, before).placements).toEqual(flow(wrap).placements);
});
it("defers for input without starving background flow", () => {
  const b = inputBudget();
  b.notify(100);
  expect(b.defer(116)).toBe(true);
  for (let t = 120; t <= 180; t += 10) b.notify(t);
  expect(b.defer(181)).toBe(false);
  b.notify(190);
  expect(b.defer(200)).toBe(true);
  expect(b.defer(223)).toBe(false);
});
it("binds a deferred late argument to the full file", () => {
  const source = Array.from({ length: 202 }, (_, i) => "Text " + i + " $\\frac{1}{2}$.").join(
    "\n\n",
  );
  const p = project(source),
    live = new LiveIndex();
  live.install(parse(p.document.source), p);
  const start = source.lastIndexOf("{2}") + 2;
  expect(live.entries.at(-1)?.deferred).toBe(true);
  expect(
    live.target(p, { source, patches: [{ start, end: start, expected: "", replacement: "7" }] }),
  ).toMatchObject({ start, role: "denominator" });
});
it("tracks grouped and optional dependencies but skips comments", () => {
  const deps = dependencies(
    "{\\label{a}} \\cite[p.1]{x} \\includegraphics[width=1in]{pic} \\setcounter{a}{1} % \\ref{ignored}",
  );
  expect(deps.map((d) => [d.depth, d.argument])).toEqual([
    [1, "a"],
    [0, "x"],
    [0, "pic"],
    [0, "a"],
  ]);
});
it("widens through all equations when the definition changes", () => {
  const make = (letter: string) =>
    project(
      "\\newcommand{\\xx}{" +
        letter +
        "}\n\n" +
        Array.from({ length: 25 }, () => "\\[\\xx + 1\\]").join("\n\n"),
    );
  const prev = make("a"),
    next = make("b"),
    index = new LiveIndex();
  index.install(parse(prev.document.source), prev);
  const delta = index.install(parse(next.document.source), next)!;
  expect(delta.local).toBe(false);
  expect(delta.region.to).toBe(next.document.source.length);
  expect(delta.reused).toBe(0);
});

it.each([
  ["align*", "alignment"],
  ["pmatrix", "matrix"],
  ["cases", "cases"],
  ["tabular", "table"],
  ["thm", "statement"],
  ["proof", "proof"],
  ["figure", "figure"],
  ["tikzpicture", "drawing"],
  ["verbatim", "verbatim"],
] as const)("keeps %s in its own source range", (env, role) => {
  const body = "\\begin{" + env + "}\nx\n\\end{" + env + "}";
  const source = "lead\n" + body + "\ntail";
  const part = scientificParts(source).find((p) => p.role === role)!;
  expect(part?.access).toBe("source");
  expect(source.slice(part.from, part.to)).toBe(body);
});
it("keeps nested captions and refuses mismatched environments", () => {
  const source = "\\begin{figure}\\subcaption{A}\\caption[short]{Full {B}}\\end{figure}";
  expect(
    scientificParts(source)
      .filter((p) => p.role === "caption")
      .map((p) => source.slice(p.from, p.to)),
  ).toEqual(["A", "Full {B}"]);
  expect(scientificParts(source.replace("end{figure}", "end{table}"))).toEqual([]);
});

it("does not consult storage for a live draft or unsupported source", async () => {
  const source = "Uncommitted $\\frac{1}{2}$",
    doc = parse(source);
  const request = {
    key: "test",
    path: "Visual sample.tex",
    physical: source,
    confirmed: false,
    mode: "restore" as const,
  };
  expect(await compareScientTeX(doc, source, request)).toBe("unconfirmed");
  expect(await compareScientTeX(doc, source, { ...request, confirmed: true })).toBe(
    "outside-profile",
  );
});

it("keeps every repeated mixed-delimiter fraction at its own physical occurrence", () => {
  const source = "One $\\frac{1}{2}$ then \\(\\frac{1}{2}\\) again $\\frac{1}{2}$.";
  const p = project(source),
    index = new LiveIndex();
  index.install(parse(source), p);
  const starts = Array.from(source.matchAll(/\{2\}/g), (m) => m.index + 2);
  expect(index.entries[0]!.parts.filter((x) => x.role === "denominator").map((x) => x.to)).toEqual(
    starts,
  );
  for (const start of starts) {
    const target = index.target(p, {
      source,
      patches: [{ start, end: start, expected: "", replacement: "7" }],
    });
    expect(target).toMatchObject({ start, end: start, offset: 1, role: "denominator" });
  }
});
