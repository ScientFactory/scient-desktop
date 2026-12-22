import { expect, test } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { assembleLatexProject } from "./latexProjectContext";
import { planVisualProjectEdit } from "./latexProjectVisual";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import {
  bindScientTeXSample,
  decodeScientTeX,
  encodeScientTeX,
  projectScientTeXSample,
} from "./scientTeX";
const sample =
  "\\documentclass[11pt]{article}\n\\usepackage{amsmath}\n\n\\title{A Visual Editor Sample}\n\\author{}\n\\date{}\n\n\\begin{document}\n\\maketitle\n\n\\section{Try editing on the page}\nChange a word in this paragraph, add an item to the list, or click inside the equation and edit an exponent.\n\n\\begin{itemize}\n  \\item Try bold or italic text.\n  \\item Add another item.\n\\end{itemize}\n\n\\section{Math and a table}\nThe first three triangular numbers come from the sum\n\\[\n  T_n = \\frac{n(n+1)}{2}.\n\\]\n\n\\begin{center}\n\\begin{tabular}{c|ccc}\n$n$ & 1 & 2 & 3 \\\\\n\\hline\n$T_n$ & 1 & 3 & 6 \\\\\n\\end{tabular}\n\\end{center}\n\n\\end{document}\r\n";
const record =
  "SCIENTTEX 1\nprofile sample1" +
  '\nroot f0\nfile f0 "Visual sample.tex" utf8 607 d78bd0a3f16fcb66f7fe01b846c6ebe1811505bfe5d1ea3a4d5a7d4c6ccab639\nocc o0 f0 - -\nnode doc - root document o0 0 607 container\nnode before doc body defer o0 0 392 reparse\nnode p1 doc body paragraph o0 392 444 container\nnode text1 p1 run text o0 392 444 direct\nnode eq1 doc body display-math o0 445 476 container\nnode lhs eq1 body math-run o0 450 456 field\nnode frac1 eq1 body fraction o0 456 472 container\nnode num frac1 numerator math-run o0 462 468 field\nnode den frac1 denominator math-run o0 470 471 field\nnode dot eq1 body math-run o0 472 473 field\nnode after doc body defer o0 476 607 reparse' +
  "\nend\n";

const path = "Visual sample.tex";
const doc = projectLatexVisualDocument(sample);
const bytes = (s: string) => new TextEncoder().encode(s);
test("matches all fixture records, access and exact physical slices", async () => {
  const expected = await projectScientTeXSample(doc, path, sample);
  expect(expected).toBeTruthy();
  expect(encodeScientTeX(expected!)).toBe(record);
  const decoded = decodeScientTeX(bytes(record), expected!);
  expect(decoded).toEqual(expected);
  expect(decoded?.nodes.slice(3, 10).map((n) => sample.slice(n.from, n.to))).toEqual([
    "The first three triangular numbers come from the sum",
    "\\[\n  T_n = \\frac{n(n+1)}{2}.\n\\]",
    "T_n = ",
    "\\frac{n(n+1)}{2}",
    "n(n+1)",
    "2",
    ".",
  ]);
});
test("rejects stale, synthetic and unowned projections", async () => {
  expect(await projectScientTeXSample(doc, "../" + path, sample)).toBeNull();
  expect(await projectScientTeXSample(doc, path, sample + "\n")).toBeNull();
  const altered = sample.replace("{2}.", "{9}.");
  expect(await projectScientTeXSample({ ...doc, source: altered }, path, altered)).toBeNull();
  expect(
    await projectScientTeXSample(
      { ...doc, blocks: doc.blocks.map((b) => ({ ...b, editable: false })) },
      path,
      sample,
    ),
  ).toBeNull();
  const changed = sample.slice(0, 471) + "7" + sample.slice(471);
  const next = await projectScientTeXSample(projectLatexVisualDocument(changed), path, changed);
  expect(next?.nodes[8]).toMatchObject({ from: 470, to: 472 });
  expect(decodeScientTeX(bytes(record), next!)).toBeNull();
});
test("rejects corrupt, excessive and noncanonical input before binding", async () => {
  const expected = (await projectScientTeXSample(doc, path, sample))!;
  for (const bad of [
    record.slice(0, -1),
    record + "end\n",
    "\ufeff" + record,
    "x".repeat(2049),
    record.replace("SCIENTTEX 1", "SCIENTTEX 2"),
    record.replace("sample1", "sample2"),
    record.replace("Visual", "../Visual"),
    record.replace("470", "469"),
    record.replace("470", "0470"),
    record.replace("470", "9007199254740993"),
    record.replace("den frac1", "den den"),
    record.replace("den frac1", "num frac1"),
    record.replace("direct", "field"),
    record.replace("o0", "o1"),
  ]) {
    expect(decodeScientTeX(bytes(bad), expected)).toBeNull();
  }
  expect(decodeScientTeX(new Uint8Array([0xff]), expected)).toBeNull();
});
test("desktop assembly", async () => {
  const files = new Map([
    [
      path,
      {
        contents: sample,
        revision: "1",
        truncated: false,
        owner: { documentId: path, editVersion: 0 },
      },
    ],
  ]);
  const { document, context } = assembleLatexProject(path, files, {
    absent: { has: (p) => !files.has(p) },
  });
  expect(document.source).toEqual(sample.slice(0, -2));
  expect(context.setupSource).toEqual(document.source);
  const model = await projectScientTeXSample(
    projectLatexVisualDocument(document.source, 0, context.setupSource),
    path,
    context.setupSource,
    sample,
  );
  expect(encodeScientTeX(model!)).toBe(record);
});

test("only the verified two nodes are replaced, the session plans physical edits", async () => {
  const files = new Map([
    [
      path,
      {
        contents: sample,
        revision: "1",
        truncated: false,
        owner: { documentId: path, editVersion: 0 },
      },
    ],
  ]);
  const { document, context } = assembleLatexProject(path, files, {
    absent: { has: (p) => !files.has(p) },
  });
  const fresh = projectLatexVisualDocument(document.source, 0, context.setupSource);
  const expected = (await projectScientTeXSample(fresh, path, context.setupSource, sample))!;
  const projection = bindScientTeXSample(fresh, decodeScientTeX(bytes(record), expected)!)!;
  expect(projection).toEqual(fresh);
  expect(projection.blocks.filter((b, i) => b !== fresh.blocks[i]).map((b) => b.from)).toEqual([
    392, 445,
  ]);
  for (const math of [true, false]) {
    const edited = structuredClone(projection.content);
    const block = edited.content!.find(
      (n) => n.attrs?.sourceId === (math ? "latex-block-6" : "latex-block-5"),
    )!;
    if (math) block.attrs!.tex = block.attrs!.tex.replace("{2}.", "{27}.");
    else block.content![0]!.text = "A" + block.content![0]!.text;
    const change = applyLatexVisualDocumentChange(document.source, projection, edited, {
      setupSource: context.setupSource,
      rootSource: sample,
    })!;
    const plan = planVisualProjectEdit(document, change.edit, files, path);
    expect(plan.error).toBeNull();
    const patches = plan.edits.get(path)!.patches;
    const at = math ? 471 : 392,
      added = math ? "7" : "A";
    expect(applyDocumentSourcePatches(sample, patches)).toBe(
      sample.slice(0, at) + added + sample.slice(at),
    );
    if (math)
      expect(patches).toMatchObject([{ start: 471, end: 471, expected: "", replacement: "7" }]);
  }
});
