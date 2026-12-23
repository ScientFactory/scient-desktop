import { it, expect } from "vite-plus/test";
import {
  literalParameters,
  localMetadataLocked,
  localReadOnly,
  localReplacement,
  physicalLocalRange,
  relocateParameters,
  restoreLines,
} from "./latexLocalSource";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { assembleVisualProject } from "./latexProjectVisual";
import { createLatexEditorSourceSnapshot } from "./latexSourceEditPlan";
import { examAnswerReplacement } from "./latexExamBody";

it("allows only the answer switches in a recognized conditional exam setting to change", () => {
  const raw = "\\ifkey\\printanswers % \\printanswers\r\n\\else\\noprintanswers\\fi";
  const changed = raw.replace("\\printanswers", "\\noprintanswers");
  expect(localReadOnly(raw)).toBe(true);
  expect(examAnswerReplacement(raw, changed)).toBe(true);
  expect(examAnswerReplacement(raw, raw.replace("\\noprintanswers", "\\printanswerstrue"))).toBe(
    true,
  );
  for (const draft of [
    changed.replace("ifkey", "ifother"),
    changed.replace("% \\printanswers", "% changed"),
    changed.replace("\r\n", "\n"),
    changed.replace("\\fi", "\\input{file}\\fi"),
    changed.replace("\\else\\noprintanswers", ""),
  ])
    expect(examAnswerReplacement(raw, draft)).toBe(false);
});

it.each([
  "\\begin{SaveVerbatim}{sample}\nAlpha\n\\end{SaveVerbatim}",
  "Before \\begin{Verbatim}\nAlpha\n\\end{Verbatim} after",
  "\\begin{tcblisting}{}\nAlpha\n\\end{tcblisting}",
  "\\lstinline|Alpha|",
  "\\mintinline{js}{Alpha}",
  "Before \\lstinline|Alpha",
  "\\gdef\\word{Alpha}",
  "\\xdef\\word{Alpha}",
  "\\globaldefs=1\\relax Alpha",
  "\\newenvironment{sample}{Alpha}{}",
])("locks literal and definition source in the local panel for %s", (raw) => {
  expect(localReadOnly(raw)).toBe(true);
  expect(localReplacement(raw, raw.replace("Alpha", "Beta"))).toBe(false);
  expect(localReplacement(raw, raw.replace("sample", "other"))).toBe(false);
});

it.each([
  "\\subref{target}",
  "\\hyperref[target]{display}",
  "\\hyperref{url}{category}{target}{display}",
  "\\crefrange{start}{target}",
  "\\multicolumn{2}{target}{display}",
  "\\multirow[t]{2}[1]{target}[2pt]{display}",
  "\\lstinline|target|",
])("preserves %s while editing adjacent prose", (raw) => {
  const text = "Alpha " + raw;
  expect(localReplacement(text, text.replace("target", "other"))).toBe(false);
  expect(localReplacement(text, text.replace("Alpha", "Beta"))).toBe(true);
  if (text.includes("display"))
    expect(localReplacement(text, text.replace("display", "shown"))).toBe(true);
});

it("respects locks on whole objects, descendants and individual cells", () => {
  const table = { attrs: { sourceMeta: { lockedCells: [["", null]] } } };
  expect(localMetadataLocked(table)).toBe(true);
  expect(localMetadataLocked(table, [0, 0])).toBe(true);
  expect(localMetadataLocked(table, [0, 1])).toBe(false);
  for (const attrs of [
    { locked: true },
    { lockedSource: "saved" },
    { sourceMeta: { codeLocked: true } },
    { sourceMeta: { captionLocked: true } },
  ]) {
    expect(localMetadataLocked({ attrs })).toBe(true);
    expect(localMetadataLocked({ content: [{ attrs }] })).toBe(true);
  }
});

it("binds literal arguments by spelling and occurrence without expanding macros", () => {
  const raw = "\\pt{x}{y} \\pt{x}{y}";
  const source =
    "\\documentclass{article}\n\\newcommand{\\pt}[2]{(#1,#2)}\n\\begin{document}\n" +
    raw +
    "\n\\end{document}";
  const doc = projectLatexVisualDocument(source),
    at = source.indexOf(raw);
  const slots = literalParameters(doc, at, raw);
  expect(slots.map((s) => s.from)).toEqual([4, 7, 14, 17]);
  expect(literalParameters(doc, at + 1, raw)).toEqual([]);
  const next = raw.replace("{x}", "{long}");
  expect(relocateParameters(slots, raw, next).map((s) => s.from)).toEqual([4, 10, 17, 20]);
  expect(relocateParameters(slots, raw, next.replace("pt", "xx"))).toEqual([]);
  for (const wrong of [
    source.replace("#2", "#1"),
    source.replace("newcommand", "unknown"),
    source.replace("(#1,#2)", "\\ifx#1#2\\fi"),
  ])
    expect(literalParameters(projectLatexVisualDocument(wrong), wrong.indexOf(raw), raw)).toEqual(
      [],
    );
});
it("keeps independent macro fields editable beside protected expressions", () => {
  const raw = "\\pair {\\alpha+\\pair{x}{y}}{Long, plain text!}";
  const source =
    "\\documentclass{article}\n\\newcommand{\\pair}[2]{(#1,#2)}\n\\begin{document}\n" +
    raw +
    "\n\\end{document}";
  const slots = literalParameters(projectLatexVisualDocument(source), source.indexOf(raw), raw);
  expect(slots.map(({ from, to }) => raw.slice(from, to))).toEqual(["x", "y", "Long, plain text!"]);
  const next = raw.replace("{x}", "{extra}").replace("plain", "new");
  expect(relocateParameters(slots, raw, next).map(({ from, to }) => next.slice(from, to))).toEqual([
    "extra",
    "y",
    "Long, new text!",
  ]);
  expect(localReplacement(raw, next)).toBe(true);
  expect(relocateParameters(slots, raw, next.replace("alpha", "beta"))).toEqual([]);
  expect(relocateParameters(slots, raw, next.replace("extra", "\\input{a}"))).toEqual([]);
});
it("offers only writable macro arguments outside protected targets", () => {
  const raw = String.raw`\label{\key{hidden}} \citep[see \key{note}][p. 2]{ref} \href{url}{\key{shown}}`;
  const source =
    "\\documentclass{article}\n\\newcommand{\\key}[1]{(#1)}\n\\begin{document}\n" +
    raw +
    "\n\\end{document}";
  const slots = literalParameters(projectLatexVisualDocument(source), source.indexOf(raw), raw);
  expect(slots.map(({ from, to }) => raw.slice(from, to))).toEqual(["shown"]);
  expect(localReplacement(raw, raw.replace("shown", "changed"))).toBe(true);
  expect(localReplacement(raw, raw.replace("note", "changed"))).toBe(false);
  expect(localReplacement(raw, raw.replace("hidden", "changed"))).toBe(false);
});

it("maps only literal plot coordinates, including repeated values", () => {
  const raw =
    "\\begin{tikzpicture}\n\\addplot+[blue] coordinates {(1,1) (-2, 3e-2)};\n\\end{tikzpicture}";
  const read = (body: string) => {
    const source = "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}";
    return literalParameters(projectLatexVisualDocument(source), source.indexOf(body), body);
  };
  const slots = read(raw);
  expect(slots.map((s) => raw.slice(s.from, s.to))).toEqual(["1", "1", "-2", "3e-2"]);
  const next = raw.replace("1,1", "1,100");
  expect(relocateParameters(slots, raw, next)).toEqual(read(next));
  expect(localReplacement(raw, next)).toBe(true);
  expect(read(raw.replace("3e-2", "\\value"))).toEqual([]);
  expect(read(raw.replace("3e-2", "3+2"))).toEqual([]);
  const spaced = raw.replace("1,1", "1, 100");
  expect(localReplacement(raw, spaced)).toBe(true);
  for (const malformed of ["3e-", "", "3+2", "1,2"])
    expect(localReplacement(raw, spaced.replace("3e-2", malformed))).toBe(false);
  expect(localReplacement(raw, spaced.replace("(-2, 3e-2)", ""))).toBe(false);
});
it("preserves wrappers, notes, comments and endings, refusing control flow or literal clients", () => {
  const raw = "\\begin{equation}\r\nx=1 % keep\n\\label{eq:x}\\end{equation}\r\n";
  expect(restoreLines(raw, raw.replaceAll("\r", ""))).toBe(raw);
  expect(localReplacement(raw, raw.replace("1", "2"))).toBe(true);
  for (const bad of [
    "",
    raw.trim(),
    raw.replace("keep", "gone"),
    raw.replace("eq:x", "eq:y"),
    raw.replace("1", "\\input{other}"),
    raw.replace("equation", "align"),
  ])
    expect(localReplacement(raw, bad)).toBe(false);
  for (const raw of [
    "\\ifdefined\\x ok\\fi",
    "\\begin{verbatim}hello\\end{verbatim}",
    "\\verb|code|",
    "\\newcommand{\\a}{b}",
  ])
    expect(localReadOnly(raw)).toBe(true);
});
it("requires complete, versioned, non-repeated physical ownership for local Apply", () => {
  const child = "Unique body.";
  for (const repeated of [false, true]) {
    const root =
      "\\documentclass{article}\n\\begin{document}\n\\input{child}\n" +
      (repeated ? "\\input{child}\n" : "") +
      "\\end{document}";
    const files = new Map(
      [
        ["main.tex", root],
        ["child.tex", child],
      ].map(([path, contents]) => [
        path!,
        {
          contents: contents!,
          truncated: false,
          owner: { documentId: path!, editVersion: 1 },
          revision: "r1",
        },
      ]),
    );
    const document = assembleVisualProject("main.tex", files, {
      absent: { has: (path) => !files.has(path) },
    });
    const editorSnapshot = createLatexEditorSourceSnapshot(document.source, root, root);
    const from = document.source.indexOf(child);
    expect(from).toBeGreaterThan(0);
    const select = (id = editorSnapshot.id) =>
      physicalLocalRange({ document, files, editorSnapshot }, id, from, from + child.length);
    if (repeated) expect(select()).toBeNull();
    else expect(select()?.path).toBe("child.tex");
    expect(select("stale")).toBeNull();
    files.get("child.tex")!.truncated = true;
    expect(select()).toBeNull();
  }
});

it.each([
  ["comment", "% keep x \\le y"],
  ["comment after escaped percent", "5\\% % keep x \\le y"],
  ["comment after row break", "\\\\% keep x \\le y"],
  ["nested display tag", "\\tag{$x \\le y$}"],
  ["starred display tag", "\\tag*{$x \\le y$}"],
  ["second citation note", "\\citep[see][also $x \\le y$]{key}"],
  ["label", "\\label{key:{x \\le y}}"],
  ["citation option", "\\cite[see $x \\le y$]{key}"],
  ["link target", "\\href{key\\le y}{text}"],
  ["inline literal", "\\lstinline|x \\le y|"],
] as const)("protects exact %s spelling even alongside a valid body edit", (_name, part) => {
  const raw = "\\[\r\na \\approx b " + part + "\n\\]";
  const changed = raw.replace("\\le", "\\ge");
  expect(localReplacement(raw, changed)).toBe(false);
  expect(localReplacement(raw, changed.replace("\\approx", "\\sim"))).toBe(false);
  expect(localReplacement(raw, raw.replace("\\le", "="))).toBe(false);
  expect(localReplacement(raw, raw.replace("\\approx", "\\sim"))).toBe(true);
});

it("permits relation edits after escaped percent and keeps mixed endings through the inverse", () => {
  const raw = "\\[\r\n5\\% \\le y % keep x \\le y\n\\tag{$x \\le y$}\r\n\\]";
  const next = raw.replace("\\le", "\\ge");
  expect(restoreLines(raw, next.replaceAll("\r", ""))).toBe(next);
  expect(localReplacement(raw, next)).toBe(true);
  expect(localReplacement(next, raw)).toBe(true);
  expect(localReplacement(raw, raw.replace("\\le", "="))).toBe(true);
  expect(localReplacement(raw, next.replace("\r\n", "\n"))).toBe(false);
  expect(localReplacement(raw, next.replace("keep x \\le", "keep x \\ge"))).toBe(false);
  expect(localReplacement(raw, next.replace("tag{$x \\le", "tag{$x \\ge"))).toBe(false);
});

it.each(["alignat", "alignat*"])("protects the %s count while editing cells", (env) => {
  const grid = "\\begin{" + env + "}{2}a&=b&c&=d\\end{" + env + "}";
  expect(localReplacement(grid, grid.replace("{2}", "{1}"))).toBe(false);
  expect(localReplacement(grid, grid.replace("{2}", ""))).toBe(false);
  expect(localReplacement(grid, grid.replace("=b", "=z"))).toBe(true);
});
