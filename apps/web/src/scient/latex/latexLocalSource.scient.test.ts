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
  "\\ifdefined\\x Alpha\\fi",
  "\\begin{verbatim}Alpha\\end{verbatim}",
  "\\verb|Alpha|",
  "\\newcommand{\\a}{Alpha}",
])("locks literal and definition source in the local panel for %s", (raw) => {
  expect(localReadOnly(raw)).toBe(true);
  expect(raw).toContain("Alpha");
  for (const word of ["Alpha", "sample"])
    if (raw.includes(word)) expect(localReplacement(raw, raw.replace(word, "Beta"))).toBe(false);
});

type Swap = readonly [from: string, to: string];
const swap = (raw: string, changes: readonly Swap[]) =>
  changes.reduce((text, [from, to]) => {
    expect(text).toContain(from);
    return text.replace(from, to);
  }, raw);
const equation = "\\begin{equation}\r\nx=1 % keep\n\\label{eq:x}\\end{equation}\r\n";
it.each<{ raw: string; accepts: Swap[][]; refuses: Swap[][] }>([
  ...[
    "\\subref{target}",
    "\\hyperref[target]{display}",
    "\\hyperref{url}{category}{target}{display}",
    "\\crefrange{start}{target}",
    "\\multicolumn{2}{target}{display}",
    "\\multirow[t]{2}[1]{target}[2pt]{display}",
    "\\lstinline|target|",
  ].map((call) => ({
    raw: "Alpha " + call,
    accepts: [
      [["Alpha", "Beta"]] as Swap[],
      ...(call.includes("display") ? [[["display", "shown"]] as Swap[]] : []),
    ],
    refuses: [[["target", "other"]] as Swap[]],
  })),
  ...[
    "% keep x \\le y",
    "5\\% % keep x \\le y",
    "\\\\% keep x \\le y",
    "\\tag{$x \\le y$}",
    "\\tag*{$x \\le y$}",
    "\\citep[see][also $x \\le y$]{key}",
    "\\label{key:{x \\le y}}",
    "\\cite[see $x \\le y$]{key}",
    "\\href{key\\le y}{text}",
    "\\lstinline|x \\le y|",
  ].map((part) => ({
    raw: "\\[\r\na \\approx b " + part + "\n\\]",
    accepts: [[["\\approx", "\\sim"]] as Swap[]],
    refuses: [
      [["\\le", "\\ge"]],
      [
        ["\\le", "\\ge"],
        ["\\approx", "\\sim"],
      ],
      [["\\le", "="]],
    ] as Swap[][],
  })),
  {
    raw: "\\begin{alignat}{2}a&=b&c&=d\\end{alignat}",
    accepts: [[["=b", "=z"]]],
    refuses: [[["{2}", "{1}"]], [["{2}", ""]]],
  },
  {
    raw: equation,
    accepts: [[["1", "2"]]],
    refuses: [
      [[equation, ""]],
      [[equation, equation.trim()]],
      [["keep", "gone"]],
      [["eq:x", "eq:y"]],
      [["1", "\\input{other}"]],
      [["equation", "align"]],
    ],
  },
])("replaces only the writable part of $raw", ({ raw, accepts, refuses }) => {
  for (const changes of accepts) expect(localReplacement(raw, swap(raw, changes))).toBe(true);
  for (const changes of refuses) expect(localReplacement(raw, swap(raw, changes))).toBe(false);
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

it.each<{
  name: string;
  define: string;
  raw: string;
  slots: [number, string][];
  edits: Swap[];
  moved: [number, string][];
  lost: Swap[];
  locked: Swap[];
  unreadable: Swap[];
}>([
  {
    name: "each occurrence of a repeated call",
    define: "\\newcommand{\\pt}[2]{(#1,#2)}",
    raw: "\\pt{x}{y} \\pt{x}{y}",
    slots: [
      [4, "x"],
      [7, "y"],
      [14, "x"],
      [17, "y"],
    ],
    edits: [["{x}", "{long}"]],
    moved: [
      [4, "long"],
      [10, "y"],
      [17, "x"],
      [20, "y"],
    ],
    lost: [["pt", "xx"]],
    locked: [],
    unreadable: [
      ["#2", "#1"],
      ["newcommand", "unknown"],
      ["(#1,#2)", "\\ifx#1#2\\fi"],
    ],
  },
  {
    name: "independent fields beside a protected expression",
    define: "\\newcommand{\\pair}[2]{(#1,#2)}",
    raw: "\\pair {\\alpha+\\pair{x}{y}}{Long, plain text!}",
    slots: [
      [20, "x"],
      [23, "y"],
      [27, "Long, plain text!"],
    ],
    edits: [
      ["{x}", "{extra}"],
      ["plain", "new"],
    ],
    moved: [
      [20, "extra"],
      [27, "y"],
      [31, "Long, new text!"],
    ],
    lost: [
      ["alpha", "beta"],
      ["extra", "\\input{a}"],
    ],
    locked: [],
    unreadable: [],
  },
  {
    name: "arguments outside protected targets",
    define: "\\newcommand{\\key}[1]{(#1)}",
    raw: String.raw`\label{\key{hidden}} \citep[see \key{note}][p. 2]{ref} \href{url}{\key{shown}}`,
    slots: [[71, "shown"]],
    edits: [["shown", "changed"]],
    moved: [[71, "changed"]],
    lost: [],
    locked: [
      ["note", "changed"],
      ["hidden", "changed"],
    ],
    unreadable: [],
  },
])(
  "binds $name without expanding macros",
  ({ define, raw, slots, edits, moved, lost, locked, unreadable }) => {
    const read = (definition: string, offset = 0) => {
      const source =
        "\\documentclass{article}\n" +
        definition +
        "\n\\begin{document}\n" +
        raw +
        "\n\\end{document}";
      return literalParameters(
        projectLatexVisualDocument(source),
        source.indexOf(raw) + offset,
        raw,
      );
    };
    const found = read(define);
    expect(found.map(({ from, to }) => [from, raw.slice(from, to)])).toEqual(slots);
    expect(read(define, 1)).toEqual([]);
    const next = swap(raw, edits);
    expect(
      relocateParameters(found, raw, next).map(({ from, to }) => [from, next.slice(from, to)]),
    ).toEqual(moved);
    expect(localReplacement(raw, next)).toBe(true);
    for (const change of lost)
      expect(relocateParameters(found, raw, swap(next, [change]))).toEqual([]);
    for (const change of locked) expect(localReplacement(raw, swap(raw, [change]))).toBe(false);
    for (const change of unreadable) expect(read(swap(define, [change]))).toEqual([]);
  },
);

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

const relation = "\\[\r\n5\\% \\le y % keep x \\le y\n\\tag{$x \\le y$}\r\n\\]";
it.each<{ raw: string; accepts: Swap[]; refuses: Swap[] }>([
  { raw: equation, accepts: [["1", "2"]], refuses: [["\r\n", "\n"]] },
  {
    raw: relation,
    accepts: [
      ["\\le", "\\ge"],
      ["\\le", "="],
    ],
    refuses: [
      ["\r\n", "\n"],
      ["keep x \\le", "keep x \\ge"],
      ["tag{$x \\le", "tag{$x \\ge"],
    ],
  },
])("keeps the mixed line endings of $raw through an edit and its inverse", (row) => {
  const { raw } = row;
  expect(restoreLines(raw, raw.replaceAll("\r", ""))).toBe(raw);
  for (const change of row.accepts) {
    const next = swap(raw, [change]);
    expect(restoreLines(raw, next.replaceAll("\r", ""))).toBe(next);
    expect(localReplacement(raw, next)).toBe(true);
    expect(localReplacement(next, raw)).toBe(true);
    for (const bad of row.refuses) expect(localReplacement(raw, swap(next, [bad]))).toBe(false);
  }
});
