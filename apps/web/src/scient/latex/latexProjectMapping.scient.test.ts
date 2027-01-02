import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { expect, it } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import { insertionSpan } from "./latexProjectRanges";
import { planVisualProjectEdit as plan, scanLatexProjectFile } from "./latexProjectVisual";
import { createLatexEditorSourceSnapshot as snapshot } from "./latexSourceEditPlan";

it.each(["verb", "lstinline", "mintinline{tex}"])(
  "distinguishes complete and truncated %s literals when checking project inputs",
  (command) => {
    const open = `\\${command}|\\input{hidden}`;
    const scan = scanLatexProjectFile(open + "|\r\n\\input{seen}");
    expect(scan.uncertain).toBe(false);
    expect(scan.masked).not.toContain("hidden");
    expect(scan.masked.endsWith("\r\n\\input{seen}")).toBe(true);
    expect(scanLatexProjectFile(open).uncertain).toBe(true);
  },
);

const main = "root.tex";
const twin = "Twin $\\frac{1}{2}$ here.";
const text = "% keep \u{1f331} e\u0301\r\n\r\n" + twin + "\r\n\r\n" + twin + "\r\n";
function fixture(n = 1) {
  const file = (contents: string, documentId: string) => ({
    contents,
    revision: "a",
    truncated: false,
    owner: { documentId, editVersion: 3 },
  });
  const names = Array.from({ length: n }, (_, i) => "part" + i);
  const body = names.map((k) => "\\input{" + k + "}\r\n\r\nBetween.\r\n\r\n").join("");
  const root =
    "\\documentclass{article}\r\n\\begin{document}\r\n" +
    "Lead.\r\n\r\n" +
    body +
    "End.\r\n\\end{document}\r\n";
  const files = new Map([[main, file(root, main)]]);
  for (const name of names) files.set(name + ".tex", file(text, name));
  const { document, context } = assembleLatexProject(main, files, {
    absent: { has: (path) => !files.has(path) },
  });
  const editorSnapshot = snapshot(document.source, root, context.setupSource);
  return { document, files, editorSnapshot };
}
const insert = (source: string, start: number) => ({
  source,
  patches: [{ start, end: start, expected: "", replacement: "7" }],
});
const denominator = text.lastIndexOf("2}") + 1;
const changed = (name: string, contents: string) => (p: ReturnType<typeof fixture>) => {
  p.files.set(name, { ...p.files.get(name)!, contents });
};
it.each<{
  name: string;
  args?: Parameters<typeof fixture>;
  /** The edited file, or null for an edit that must reach no file. */
  file: string | null;
  at: number;
  prepare?: (p: ReturnType<typeof fixture>) => void;
}>([
  { name: "the root of a paper without inputs", args: [0], file: main, at: 3 },
  { name: "the root of a large paper", args: [40], file: main, at: 3 },
  { name: "the second equal formula of an input", file: "part0.tex", at: denominator },
  {
    name: "an input whose bytes changed",
    file: null,
    at: denominator,
    prepare: changed("part0.tex", "X" + text.slice(1)),
  },
  {
    name: "an input two paths share",
    args: [2],
    file: null,
    at: denominator,
    prepare: (p) => p.files.set("part1.tex", p.files.get("part0.tex")!),
  },
])("routes an edit of $name to its own file or nowhere", ({ args = [], file, at, prepare }) => {
  const p = fixture(...args);
  const { source } = p.document;
  prepare?.(p);
  const start = file === main ? at : source.indexOf(text) + at;
  const routed = plan(p.document, insert(source, start), p.files, main);
  expect([...routed.edits.keys()]).toEqual(file ? [file] : []);
  expect(routed.error === null).toBe(file !== null);
  if (!file) return;
  const { contents } = p.files.get(file)!;
  expect(applyDocumentSourcePatches(contents, routed.edits.get(file)!.patches)).toBe(
    contents.slice(0, at) + "7" + contents.slice(at),
  );
});

it("rejects ambiguous interiors, gaps, synthetic positions and multiple empty seam owners", () => {
  const p = fixture(),
    doc = p.document;
  const span = doc.spans.find((s) => s.path === "part0.tex")!,
    at = span.from + 3;
  for (const path of [null, span.path]) {
    const duplicate = { ...span, path, occurrence: 10 };
    const overlap = { ...doc, spans: [...doc.spans, duplicate] };
    expect(plan(overlap, insert(doc.source, at), p.files, main).edits.size).toBe(0);
  }
  const empty = { ...span, from: at, to: at };
  expect(
    insertionSpan({ ...doc, spans: [empty, { ...empty, occurrence: 4 }] }, at, "before"),
  ).toBeUndefined();
  expect(insertionSpan({ ...doc, spans: [{ ...span, path: null }] }, at, "after")).toBeUndefined();
  expect(insertionSpan({ ...doc, spans: [] }, at, "after")).toBeUndefined();
  const left = { ...span, to: at },
    right = { ...span, from: at, sourceFrom: 3, occurrence: 5 };
  const seam = { ...doc, spans: [left, right] };
  expect(insertionSpan(seam, at, "before")).toBe(left);
  expect(insertionSpan(seam, at, "after")).toBe(right);
  expect(insertionSpan(seam, at, undefined)).toBeUndefined();
});

it("maps docmute lecture bodies past their own preambles and keeps later chapters", () => {
  const { files } = fixture(2);
  const root = files.get(main)!;
  root.contents = root.contents.replace(
    "\\begin{document}",
    "\\usepackage{docmute}\n\\begin{document}",
  );
  const prefix =
    "% lecture\n\\nonstopmode\n\\documentclass{article}\n\\input{ignored}\n\\begin{document}\n";
  const suffix = "\n\\end{document}\nIgnored trailer";
  const first = files.get("part0.tex")!;
  first.contents = prefix + "First lecture" + suffix;
  files.get("part1.tex")!.contents = prefix + "Second lecture" + suffix;
  const { document } = assembleLatexProject(main, files, {
    absent: { has: (path) => !files.has(path) },
  });
  expect(document.source).toMatch(
    /First lecture[\s\S]+Between\.[\s\S]+Second lecture[\s\S]+End\./u,
  );
  expect(document.source).not.toMatch(/ignored|Ignored|nonstopmode/u);
  const routed = plan(
    document,
    insert(document.source, document.source.indexOf("First") + 2),
    files,
    main,
  );
  expect([...routed.edits.keys()]).toEqual(["part0.tex"]);
  expect(applyDocumentSourcePatches(first.contents, routed.edits.get("part0.tex")!.patches)).toBe(
    prefix + "Fi7rst lecture" + suffix,
  );
});

it.each([
  "% \\usepackage{docmute}",
  "\\iffalse\\usepackage{docmute}\\fi",
  "\\def\\later{\\usepackage{docmute}}",
])("does not assume docmute from %s", (declaration) => {
  const { files } = fixture();
  const root = files.get(main)!;
  root.contents = root.contents.replace("\\begin{document}", declaration + "\n\\begin{document}");
  files.get("part0.tex")!.contents =
    "\\documentclass{book}\n\\begin{document}\nInside\n\\end{document}";
  const { document } = assembleLatexProject(main, files, {
    absent: { has: (path) => !files.has(path) },
  });
  expect(document.source).toContain("\\documentclass{book}");
  expect(document.source).not.toContain("Between.");
});
