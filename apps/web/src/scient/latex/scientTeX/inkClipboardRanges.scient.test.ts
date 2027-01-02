import { historyFixture } from "../inkMultiOwnerFixture";
import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

function source(body: string) {
  return "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}";
}
const session = (body: string) => createScientexSession(source(body));
const point = (field: number, caret = 0, block = 0) => ({ block, field, caret });
const replacement = { plain: "r", markup: "$r$" };

it.each([
  ["$x+y$", 1, "\n\n"],
  ["\\[xy\\]", 1, "foo\r\n \r\nbar"],
  ["\\[\nxy\n\\]", 0, "\n"],
])("rejects a paragraph break pasted into %s", (body, caret, text) => {
  const edit = session(body);
  const { paper } = edit;
  const at = point(
    paper.block(0).fields.findIndex((f) => f.math),
    caret,
  );
  expect(at.field).toBeGreaterThanOrEqual(0);
  expect(paper.replaceSelection!(paper.revision, at, at, text)).toBe(false);
  expect(paper.paste!(paper.revision, at, at, { plain: text })).toBe(false);
  expect(paper.paste!(paper.revision, at, at, { plain: text, markup: text })).toBe(false);
  expect(edit.source()).toBe(source(body));
  expect(paper.canUndo).toBe(false);
});

it.each(["theorem", "abstract", "proof"])("keeps a leading bracket in the body of a %s", (name) => {
  const body = `\\begin{${name}}Word\\end{${name}}`;
  const original = source(body).replace(
    "\\begin{document}",
    "\\usepackage{amsthm}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}",
  );
  const edit = createScientexSession(original);
  const { paper } = edit;
  const text = "[1] x";
  expect(paper.block(0).fields.map((f) => f.text)).toEqual(["Word"]);
  for (const apply of [
    () => paper.replace(paper.revision, point(0, text.length), text),
    () => paper.replaceSelection!(paper.revision, point(0), point(0, 4), text),
    () => paper.paste!(paper.revision, point(0), point(0, 4), { plain: text }),
  ]) {
    expect(apply()).toBe(true);
    const reopened = createScientexSession(edit.source()).paper.block(0);
    expect(reopened).toEqual(paper.block(0));
    expect(reopened.fields.map((field) => field.text)).toEqual([text]);
    expect(paper.history(false)).toBe(true);
    expect(edit.source()).toBe(original);
  }
});

function verify(edit: ReturnType<typeof session>, before: string, after: string) {
  expect(edit.source()).toBe(source(after));
  const reopened = createScientexSession(edit.source());
  expect(edit.paper.length).toBe(reopened.paper.length);
  for (let i = 0; i < reopened.paper.length; i++)
    expect(edit.paper.block(i).fields).toEqual(reopened.paper.block(i).fields);
  expect(edit.paper.history(false)).toBe(true);
  expect(edit.source()).toBe(source(before));
}

it.each([
  "A $a+\\frac{1}{2}+b$ B",
  "A \\(a+\\frac{1}{2}+b\\) B",
  "\\[a+\\frac{1}{2}+b\\]",
  "\\begin{tabular}{ll}A & $\\frac{1}{2}$ \\\\ B & test \\end{tabular}",
])("replaces a fraction without closing its surrounding math in %s", (body) => {
  const edit = session(body);
  const i = edit.paper.block(0).fields.findIndex((f) => f.text === "1");
  const { from, to, unit } = edit.paper.selectionSteps!(point(i))[1]!;
  expect(edit.paper.paste!(0, from, to, replacement, unit)).toBe(true);
  expect(edit.paper.paste!(0, from, to, replacement, unit)).toBe(false);
  verify(edit, body, body.replace("\\frac{1}{2}", "r"));
});

it.each([
  "\\hat x",
  "\\sqrt x",
  "\\frac12",
  "\\vec{r}",
  "\\hat{x}",
  "\\mathbf k",
  "\\bar\\hat x",
  "\\overline x",
  "\\underline x",
  "\\overset12",
  "\\text{foo}",
  "\\sqrt{\\hat{k}}",
  "\\frac{\\vec x}{\\hat y}",
  "{\\cal L}",
  "{\\color{red}x}",
  "{\\bf x}",
  "{x^2}",
  "{\\frac12}",
  "x^2",
  "x^a_b",
])("a range touching %s keeps the entire neighbouring atom", (atom) => {
  const body = `Let $a${atom}+c$ end.`;
  for (const before of [true, false]) {
    const edit = session(body);
    const { paper } = edit;
    const fields = paper.block(0).fields;
    const i = fields.findIndex((f) => f.text === "+c");
    expect(i).toBeGreaterThan(2);
    const from = before ? point(1) : point(i - 1, fields[i - 1]!.text.length);
    const to = before ? point(2) : point(i, 2);
    const selected = before ? "a" : "+c";
    expect(paper.clipboard!(0, from, to)?.markup).toBe(`$${selected}$`);
    expect(paper.selectionBounds!(from, to)).toMatchObject({ from, to });
    expect(paper.replaceSelection!(0, from, to, "")).toBe(true);
    verify(edit, body, before ? body.replace("$a", "$") : body.replace("+c$", "$"));
    expect(paper.paste!(paper.revision, from, to, replacement)).toBe(true);
    verify(edit, body, before ? body.replace("$a", "$r") : body.replace("+c$", "r$"));
  }
});

it("keeps a command intact when replacing a dragged group in a table formula", () => {
  const body = "\\begin{tabular}{ll}$\\bar\\alpha{+xy}c$ & 8\\\\\\end{tabular}";
  const edit = session(body);
  const { paper } = edit;
  const from = point(0),
    to = point(1);
  expect(paper.selection!(0, from, to)).toBe("+xy");
  expect(paper.replaceSelection!(0, from, to, "z")).toBe(true);
  verify(edit, body, body.replace("{+xy}", " z"));
  expect(paper.paste!(paper.revision, from, to, replacement)).toBe(true);
  verify(edit, body, body.replace("{+xy}", " r"));
});

it("includes the fixed edge of a formula in what is copied, deleted and replaced", () => {
  for (const [atom, printed, leading] of [
    ["\\alpha_i", "αi", true],
    ["\\sum_{i}^n", "∑in", true],
    ["\\nabla^2", "∇2", true],
    ["\\mathbf{x\\beta}", "xβ", false],
    ["\\left\\langle x\\right\\rangle", "⟨ x⟩", true],
    ["\\pmod{n}", "(mod\u2003n)", false],
  ] as const) {
    const body = `שלום $a${atom}+c$ end.`;
    const edit = session(body);
    const { paper } = edit;
    const fields = paper.block(0).fields;
    const i = fields.findIndex((field) => field.text === "+c");
    const a = leading ? point(1, 1) : point(i - 1, fields[i - 1]!.text.length);
    const b = leading ? point(2) : point(i);
    // The low-level edit API may refuse an unexpanded range. It must never
    // insert beside the symbol or edit just the editable part of its command.
    expect(paper.replaceSelection!(0, a, b, "z"), atom).toBe(false);
    expect(paper.paste!(0, a, b, replacement), atom).toBe(false);
    expect(edit.source()).toBe(source(body));
    const { from, to } = paper.selectionBounds!(a, b);
    const clip = paper.clipboard!(0, from, to)!;
    expect(clip, atom).toMatchObject({ plain: printed, markup: `$${atom}$` });
    expect(clip.html, atom).toContain(printed);
    for (const text of ["", "z", "r"]) {
      const ok =
        text === "r"
          ? paper.paste!(paper.revision, from, to, replacement)
          : paper.replaceSelection!(paper.revision, from, to, text);
      expect(ok, atom).toBe(true);
      verify(edit, body, body.replace(atom, text));
    }
  }
});

it("keeps the annotation separate from the body of a brace", () => {
  for (const atom of ["\\underbrace{x}_{y}", "\\overbrace{x}^{y}"]) {
    const body = `Let $a${atom}+c$ end.`;
    const edit = session(body);
    const { paper } = edit;
    expect(paper.replaceSelection!(0, point(2), point(3), "")).toBe(false);
    const { from, to } = paper.selectionBounds!(point(2), point(3));
    expect(paper.clipboard!(0, from, to)?.markup).toBe(`$${atom}$`);
    expect(paper.replaceSelection!(0, from, to, "")).toBe(true);
    verify(edit, body, body.replace(atom, ""));
  }
});

it("inserts after the last bare argument when replacing the gap between fields", () => {
  const body = "Let $a\\alpha_i+c$ end.";
  const edit = session(body);
  expect(edit.paper.replaceSelection!(0, point(2, 1), point(3), "z")).toBe(true);
  verify(edit, body, "Let $a\\alpha_iz+c$ end.");
});

it("refuses an unnormalized cut through half of a bare fraction", () => {
  const body = "Let $a\\frac12+b$ stand.";
  const edit = session(body);
  const { paper } = edit;
  const from = point(1),
    to = point(2, 1);
  expect(paper.clipboard!(0, from, to)?.markup).toBeUndefined();
  expect(paper.replaceSelection!(0, from, to, "")).toBe(false);
  expect(paper.paste!(0, from, to, replacement)).toBe(false);
  expect(edit.source()).toBe(source(body));
  expect(paper.canUndo).toBe(false);
  const range = paper.selectionBounds!(from, to);
  expect(paper.clipboard!(0, range.from, range.to)?.markup).toBe("$a\\frac12$");
});

it("distinguishes two complete formulas from the runs of a single formula", () => {
  const body = "A $x$ and $y$ B";
  const edit = session(body);
  const from = point(1),
    to = point(3, 1);
  expect(edit.paper.clipboard!(0, from, to)?.markup).toBe("$x$ and $y$");
  expect(edit.paper.paste!(0, from, to, replacement)).toBe(true);
  verify(edit, body, "A $r$ B");
});

it("refuses a mixture of prose and inline math inside a formula", () => {
  const body = "A $x+y$ B";
  const edit = session(body);
  expect(
    edit.paper.paste!(0, point(1), point(1, 1), { plain: "x and y", markup: "$x$ and $y$" }),
  ).toBe(false);
  expect(edit.source()).toBe(source(body));
});

it.each([
  ["x^2", 1, "{a+b}^2"],
  ["x^2", 2, "x^{a+b}"],
  ["x_n", 2, "x_{a+b}"],
  ["\\frac12", 2, "\\frac{a+b}2"],
  ["\\frac12", 3, "\\frac1{a+b}"],
] as const)(
  "preserves the full bare argument in %s at field %i as %s",
  (formula, index, result) => {
    const body = "A $" + formula + "$ B";
    const edit = session(body);
    expect(
      edit.paper.paste!(
        0,
        point(index),
        point(index, 1),
        { plain: "a+b", markup: "$a+b$" },
        "field",
      ),
    ).toBe(true);
    verify(edit, body, "A $" + result + "$ B");
  },
);

it("keeps a bare script slot writable after cutting", () => {
  const body = "A $x^2$ B";
  const edit = session(body);
  expect(edit.paper.replaceSelection!(0, point(2), point(2, 1), "", "field")).toBe(true);
  verify(edit, body, "A $x^{}$ B");
});

it("cuts a complete math object in a padded table cell and pastes back into the same slot", () => {
  const formula = "$\\frac{1}{2}$";
  const body = "\\begin{tabular}{ll}A & " + formula + " \\\\ B & test \\end{tabular}";
  const edit = session(body);
  const { from, to, unit } = edit.paper.selectionSteps!(point(2))[2]!;
  const clip = edit.paper.clipboard!(0, from, to, unit)!;
  expect(clip.markup).toBe(formula);
  expect(edit.paper.replaceSelection!(0, from, to, "", unit)).toBe(true);
  expect(edit.source()).toBe(source(body.replace(formula, "")));
  expect(edit.paper.block(0).fields[1]).toMatchObject({ text: "", cell: { row: 0, column: 1 } });
  expect(edit.paper.paste!(edit.paper.revision, point(1), point(1), clip)).toBe(true);
  expect(edit.paper.block(0).fields.map((f) => f.text)).toEqual([
    "A",
    "",
    "1",
    "2",
    "",
    "B",
    "test",
  ]);
  expect(edit.paper.history(false)).toBe(true);
  expect(edit.paper.history(false)).toBe(true);
  expect(edit.source()).toBe(source(body));
});

it.each([" and $x$ ", " and $x$\n\nnext "])(
  "keeps both unselected styles when clipping across %j",
  (gap) => {
    const body = "A \\textbf{bold}" + gap + "\\emph{italic} B";
    const edit = session(body);
    const block = edit.paper.length - 1;
    const from = point(1, 2),
      to = point(
        edit.paper.block(block).fields.findIndex((f) => f.text === "italic"),
        3,
        block,
      );
    const clip = edit.paper.clipboard!(0, from, to)!;
    expect(clip.markup).toBe("\\textbf{ld}" + gap + "\\emph{ita}");
    expect(edit.paper.paste!(0, from, to, replacement)).toBe(true);
    verify(edit, body, "A \\textbf{bo}$r$\\emph{lic} B");
    expect(edit.paper.replaceSelection!(edit.paper.revision, from, to, "")).toBe(true);
    verify(edit, body, "A \\textbf{bo}\\emph{lic} B");
  },
);

it("inserts at the end of math without mistaking the closing dollar for an opening one", () => {
  const body = "Before $x$ after";
  const edit = session(body);
  const end = point(1, 1);
  expect(edit.paper.paste!(0, end, end, replacement)).toBe(true);
  verify(edit, body, "Before $xr$ after");
});

it.each([
  "\\section{Model}\\label{sec:model}",
  "\\begin{proof}\nBy induction.\n\\end{proof}",
  "\\begin{equation}x+y\\label{eq:sum}\\end{equation}",
])("pastes a section on either side of %s without splicing the wrapper", (body) => {
  const section = "\\section{Results}\\label{sec:results}\n\nWe get $x=2$.";
  const copy = session(section).paper;
  const payload = copy.clipboard!(0, point(0), point(2, 1, 1))!;
  expect(payload.markup).toBe(section);
  for (const before of [true, false]) {
    const edit = session(body);
    const fields = edit.paper.block(0).fields;
    const caret = before ? point(0) : point(fields.length - 1, fields.at(-1)!.text.length);
    expect(edit.paper.paste!(0, caret, caret, payload)).toBe(true);
    verify(edit, body, before ? section + "\n\n" + body : body + "\n\n" + section);
  }
});

it("rejects a structural paste inside a heading and over a partial selection", () => {
  const body = "\\section{Methods}\\label{sec:m}";
  const edit = session(body);
  const payload = { plain: "Results", markup: "\\section{Results}" };
  expect(edit.paper.paste!(0, point(0, 3), point(0, 3), payload)).toBe(false);
  expect(edit.paper.paste!(0, point(0, 3), point(0, 7), payload)).toBe(false);
  expect(edit.source()).toBe(source(body));
});

it("moves a whole section with unresolved citations and math, then undoes both operations", () => {
  const part = "\\section{Model}\\label{sec:model}\n\nSee \\cite{pending} and $x$.";
  const rest = "\\section{Next}\\label{sec:next}";
  const body = part + "\n\n" + rest;
  const edit = session(body),
    p = edit.paper;
  const a = point(0),
    fields = p.block(1).fields;
  const z = point(fields.length - 1, fields.at(-1)!.text.length, 1);
  const clip = p.clipboard!(0, a, z)!;
  expect(clip.markup).toBe(part);
  expect(p.replaceSelection!(0, a, z, "")).toBe(true);
  const dest = point(0, 4);
  expect(p.paste!(p.revision, dest, dest, clip)).toBe(true);
  expect(edit.source()).toContain(rest + "\n\n" + part);
  expect(p.history(false)).toBe(true);
  expect(p.history(false)).toBe(true);
  expect(edit.source()).toBe(source(body));
});
it.each(["See \\unknown{private} now.", "See % comment\nalso."])(
  "protects opaque or hidden source on a whole-section cut of %s",
  (text) => {
    const body = "\\section{A}\n\n" + text + "\n\nEnd";
    const edit = session(body),
      p = edit.paper;
    expect(p.replaceSelection!(0, point(0), point(0, 3, p.length - 1), "")).toBe(false);
    expect(edit.source()).toBe(source(body));
  },
);
it.each([
  "\\begin{proof}Let X.\\end{proof}",
  "\\section{Let X.}",
  "\\begin{itemize}\\item Let X.\\end{itemize}",
])("pastes an inline formula into %s", (body) => {
  const edit = session(body),
    p = edit.paper;
  const fields = p.block(0).fields;
  const k = fields.findIndex((f) => f.text.includes("X"));
  const at = fields[k]!.text.indexOf("X");
  expect(p.paste!(0, point(k, at), point(k, at + 1), { plain: "x", markup: "$x$" })).toBe(true);
  verify(edit, body, body.replace("X", "$x$"));
});

it.each(["otherlanguage", "otherlanguage*"])(
  "keeps the %s language out of editable fields",
  (env) => {
    const body = "\\begin{" + env + "}{hebrew}\n\u05e9\u05dc\u05d5\u05dd $x$\n\\end{" + env + "}";
    const edit = session(body);
    expect(edit.paper.block(0).fields[0]?.text).toContain("\u05e9\u05dc\u05d5\u05dd");
    expect(edit.paper.replaceSelection!(0, point(0), point(0), "\u05d0")).toBe(true);
    verify(edit, body, body.replace("\u05e9", "\u05d0\u05e9"));
  },
);

it.each(["$x+y$", "\\(x+y\\)"])(
  "pastes a copied literal inside %s beside opaque source",
  (formula) => {
    const body = "Before " + formula + " and \\unknown{hidden} after.";
    const edit = session(body);
    const paper = edit.paper;
    const i = paper.block(0).fields.findIndex((f) => f.math && f.text.startsWith("x"));
    const payload = paper.clipboard!(0, point(i), point(i, 1))!;
    expect(payload.markup).toBe("$x$");
    expect(paper.paste!(0, point(i), point(i), payload)).toBe(true);
    expect(paper.paste!(0, point(i), point(i), payload)).toBe(false);
    verify(edit, body, body.replace("x+y", "xx+y"));
  },
);

it("keeps source padding and cell ownership after deleting a leading word", () => {
  const body =
    "\\begin{tabular}{|l|l|}\n\\hline\nLeft & First word\\tabularnewline\n\\hline\n\\end{tabular}";
  const edit = session(body);
  const i = edit.paper.block(0).fields.findIndex((f) => f.text === "First word");
  expect(edit.paper.replaceSelection!(0, point(i), point(i, 5), "")).toBe(true);
  expect(edit.paper.block(0).fields[i]?.text).toBe("word");
  verify(edit, body, body.replace("First", ""));
});

it("pastes and clears text inside a math subscript in a table", () => {
  const body = "\\begin{tabular}{ll}Left & log$_{\\text{2}}$m\\tabularnewline\n\\end{tabular}";
  const edit = session(body),
    paper = edit.paper;
  const i = paper.block(0).fields.findIndex((f) => f.math && f.text === "2");
  const copy = paper.clipboard!(0, point(i), point(i, 1))!;
  expect(paper.paste!(0, point(i), point(i), copy)).toBe(true);
  verify(edit, body, body.replace("2", "22"));
  expect(paper.replaceSelection!(paper.revision, point(i), point(i, 1), "")).toBe(true);
  verify(edit, body, body.replace("2", ""));
});

it("pastes an intact expression beside protected prose without flattening a different payload", () => {
  const body = "Before $x+y$ and \\unknown{hidden} after.";
  const edit = session(body),
    paper = edit.paper;
  const i = paper.block(0).fields.findIndex((f) => f.math);
  const payload = paper.clipboard!(0, point(i), point(i, 3))!;
  expect(payload.markup).toBe("$x+y$");
  expect(paper.paste!(0, point(i, 3), point(i, 3), payload)).toBe(true);
  verify(edit, body, body.replace("x+y", "x+yx+y"));
  expect(
    paper.paste!(paper.revision, point(i), point(i), {
      plain: "x+y",
      markup: "$x+y$ and $z$",
    }),
  ).toBe(false);
  expect(edit.source()).toBe(source(body));
});

it.each(["\\emph{blue}", "\\cite{inside}", "\\emph{blue} $x+1$ and \\cite{inside}"])(
  "replaces exactly the selected prose across %s while preserving adjacent references",
  (middle) => {
    const selected = "first " + middle + " last";
    const body = "See \\ref{before} Begin " + selected + " end \\cite[2]{after}.";
    const edit = session(body);
    const fields = edit.paper.block(0).fields;
    const a = fields.findIndex((f) => f.text.includes("first"));
    const b = fields.findIndex((f) => f.text.includes("last"));
    const from = point(a, fields[a]!.text.indexOf("first"));
    const to = point(b, fields[b]!.text.indexOf("last") + 4);
    expect(edit.paper.replaceSelection!(0, from, to, "q")).toBe(true);
    expect(edit.paper.replaceSelection!(0, from, to, "stale")).toBe(false);
    verify(edit, body, body.replace(selected, "q"));
  },
);

it("keeps unknown commands protected when a paragraph also contains a citation", () => {
  const body = "Begin first \\unknown{hidden} last end \\cite{outside}.";
  const edit = session(body);
  const fields = edit.paper.block(0).fields;
  const last = fields.findIndex((f) => f.text.includes("last"));
  expect(last).toBeGreaterThan(0);
  expect(
    edit.paper.replaceSelection!(
      0,
      point(0, 6),
      point(last, fields[last]!.text.indexOf("last") + 4),
      "q",
    ),
  ).toBe(false);
  expect(edit.source()).toBe(source(body));
});

function selectWords(edit: ReturnType<typeof session>, first: string, last: string) {
  let start: ReturnType<typeof point> | undefined;
  let end: ReturnType<typeof point> | undefined;
  for (let block = 0; block < edit.paper.length; block++) {
    for (const [field, { text }] of edit.paper.block(block).fields.entries()) {
      if (text.includes(first)) start ??= point(field, text.indexOf(first), block);
      if (text.includes(last)) end = point(field, text.lastIndexOf(last) + last.length, block);
    }
  }
  if (!start || !end) throw new Error("Missing editable words " + first + " or " + last);
  if (start.block === end.block) expect(end.field).toBeGreaterThan(start.field);
  return [start, end] as const;
}

it("does not cut through title declarations that print somewhere else", () => {
  for (const declaration of [
    "\\author{Ada}\n\nSecond words.\n\n\\title{Title}\n\n\\date{}",
    "\\title{Title}\n\n\\date{}\n\nSecond words.",
  ]) {
    const body = "First words.\n\n" + declaration + "\n\n\\maketitle\n\nAfter words.";
    const edit = session(body);
    const [from, to] = selectWords(edit, "First", "Second");
    const [start, end] = selectWords(edit, "First", "After");
    for (const [a, z] of [
      [from, to],
      [start, end],
    ] as const) {
      expect(edit.paper.replaceSelection!(0, a, z, "X"), declaration).toBe(false);
      expect(edit.paper.paste!(0, a, z, { plain: "X", markup: "\\emph{X}" })).toBe(false);
      expect(edit.source()).toBe(source(body));
    }
  }
});

it("protects hidden anchors during rich paste, cut and replacement across containers", () => {
  for (const body of [
    "One \\textbf{two\\label{x}} three.",
    "One two\\label{x} tail.\n\nThree four.",
    "One two.\n\n\\nocite{key}\n\nThree four.",
    "One two\\index{topic} tail.\n\nThree four.",
    "\\section{One \\textbf{two}\\label{x} three}",
    "\\begin{abstract}One \\textit{two}\\index{topic} three.\\end{abstract}",
    "\\begin{itemize}\\item One \\emph{two}\\label{x} three.\\end{itemize}",
    "\\begin{tabular}{ll}One \\textbf{two}\\label{x} three & Four\\end{tabular}",
  ]) {
    const edit = session(body);
    const [from, to] = selectWords(edit, "One", body.includes("\n\n") ? "Three" : "three");
    expect(edit.paper.paste!(0, from, to, { plain: "X", markup: "\\emph{X}" }), body).toBe(false);
    expect(edit.paper.replaceSelection!(0, from, to, "X"), body).toBe(false);
    if (edit.paper.block(0).table) {
      const [, next] = selectWords(edit, "One", "Four");
      expect(edit.paper.selectionBounds!(from, next).cells).toBeDefined();
      expect(edit.paper.replaceCells!(0, from, next, "")).toBe(false);
    }
    expect(edit.source()).toBe(source(body));
  }
});

it("a table cannot hide the surrounding list or authorize deleting an opaque container", () => {
  const table = "\\begin{tabular}{cc}aa&bb\\end{tabular}";
  const list =
    "\\begin{enumerate}\n\\item Alpha\n" + table + "\n\\item Beta \\foo{hid}\n\\end{enumerate}";
  for (const block of [list, "\\begin{unknown}Alpha " + table + " Beta\\end{unknown}"]) {
    const body = "Before\n\n" + block + "\n\nAfter";
    const edit = session(body);
    const view = edit.paper.block(1);
    expect(view.table).toBeUndefined();
    if (block === list) {
      expect(view.list).toBe("ordered");
      expect(view.fields.map(({ text }) => text).join(" ")).toMatch(/Alpha.*aa.*bb.*Beta/su);
    }
    const [from, to] = selectWords(edit, "Before", "After");
    expect(edit.paper.replaceSelection!(0, from, to, "")).toBe(false);
    expect(edit.source()).toBe(source(body));
    expect(edit.paper.canUndo).toBe(false);
  }
});

it("never splices across a nested display, environment or table cell", () => {
  for (const [child, first, last] of [
    ["\\[x=1\\]", "have", "x"],
    ["\\[x=1\\]", "x", "holds"],
    ["\\begin{quote}quoted\\end{quote}", "have", "quoted"],
    ["\\begin{tabular}{ll}apple & pear \\\\ peach & plum\\end{tabular}", "have", "pear"],
    ["\\begin{tabular}{ll}apple & pear \\\\ peach & plum\\end{tabular}", "pear", "peach"],
  ] as const) {
    const body =
      "\\begin{itemize}\n\\item We have\n" + child + "\nso it holds.\n\\item Last\n\\end{itemize}";
    const edit = session(body);
    const [from, to] = selectWords(edit, first, last);
    const end = { ...to, caret: to.caret - last.length + 1 };
    expect(edit.paper.replaceSelection!(0, from, end, ""), child).toBe(false);
    expect(edit.paper.replaceSelection!(0, from, end, "z"), child).toBe(false);
    expect(edit.paper.paste!(0, from, end, { plain: "z", markup: "\\emph{z}" }), child).toBe(false);
    expect(edit.source()).toBe(source(body));
    expect(edit.paper.history(false)).toBe(false);
  }
});

it("allows a selection between styled runs of one item", () => {
  const body = "\\begin{itemize}\\item First \\textbf{two} words.\\item Next\\end{itemize}";
  const edit = session(body);
  const [from, to] = selectWords(edit, "two", "words");
  expect(edit.paper.replaceSelection!(0, from, to, "part")).toBe(true);
  verify(edit, body, body.replace("\\textbf{two} words", "part"));
});

it.each([
  ["Alpha beta\ngamma delta.\n% a note\nFinal words.", "beta\ngamma"],
  ["Alpha beta\r\ngamma delta.\r\n% open { $\r\nEnd.", "beta\r\ngamma"],
  ["Alpha \\emph{beta} gamma delta. \\simba{} End.", "\\emph{beta} gamma"],
  [
    "\\simba{k} \u05d0\u05dc\u05e4\u05d0 beta \\textbf{5\\% $x$ gamma} delta. % b",
    "beta \\textbf{5\\% $x$ gamma}",
  ],
])("edits a selection beside hidden or protected source in %j", (body, range) => {
  const edit = session(body);
  const p = edit.paper;
  const [from, to] = selectWords(edit, "beta", "gamma");
  expect(p.clipboard!(0, from, to)?.markup).toBe(range);
  for (const [text, written] of [
    ["", ""],
    ["5% x", "5\\% x"],
  ] as const) {
    expect(p.replaceSelection!(p.revision, from, to, text)).toBe(true);
    const after = p.block(0);
    verify(edit, body, body.replace(range, written));
    expect(p.history(true)).toBe(true);
    expect(edit.source()).toBe(source(body.replace(range, written)));
    expect(p.block(0)).toEqual(after);
    expect(p.history(false)).toBe(true);
    expect(p.block(0)).toEqual(session(body).paper.block(0));
  }
});

it.each([
  ["a comment", "Alpha beta % note\ngamma delta."],
  ["an unknown command", "Alpha \\emph{beta} \\simba{k} gamma delta."],
  ["a label", "Alpha \\emph{beta}\\label{k} gamma delta."],
  ["an index entry in a style", "Alpha \\emph{beta\\index{topic}} gamma delta."],
  // Joining these would hand the following group to the command.
  ["a neighbor's argument", "Alpha \\simba\\emph{beta} gamma{ delta}."],
  // The paragraph would end in a comment and reopen as locked source.
  ["the text after a comment", "Alpha.\n% note\n\\emph{beta} gamma"],
])("never deletes or hides %s with a selection", (_, body) => {
  const edit = session(body + "\n\nNext.");
  const [from, to] = selectWords(edit, "beta", "gamma");
  expect(edit.paper.replaceSelection!(0, from, to, "")).toBe(false);
  expect(edit.source()).toBe(source(body + "\n\nNext."));
});

const theorems = (body: string) => source(body).replace("\n", "\n\\newtheorem{theorem}{Theorem}\n");
const wholeList = "\\begin{itemize}\n\\item One\n\\item Two\n\\end{itemize}";
const wholeTheorem = "\\begin{theorem}\nBody $q$ here.\n\\end{theorem}";

it.each([
  ["into a list", wholeList, [0, 0, 6], [1, 0, 0]],
  ["into a list item", wholeList, [0, 0, 6], [1, 1, 2]],
  ["out of a list item", wholeList, [1, 1, 1], [2, 0, 4]],
  ["into a theorem", wholeTheorem, [0, 0, 6], [1, 0, 4]],
  ["out of a theorem", wholeTheorem, [1, 0, 2], [2, 0, 4]],
] as const)("copies a selection that runs %s as text alone", (_, object, a, z) => {
  const original = theorems("Intro text.\n\n" + object + "\n\nTail text.\n\nEnd here.");
  const edit = createScientexSession(original);
  const { paper } = edit;
  const from = point(a[1], a[2], a[0]);
  const to = point(z[1], z[2], z[0]);
  const copied = paper.clipboard!(0, from, to)!;
  expect(copied.plain).toBe(paper.selection!(0, from, to));
  expect(copied.markup).toBeUndefined();
  using f = historyFixture(original);
  expect(f.session.selectedRange({ from, to })).toBeNull();
  const start = point(0, 0, 3);
  expect(paper.paste!(0, start, start, copied)).toBe(true);
  expect(edit.source()).toBe(original.replace("End here.", copied.plain + "End here."));
  const reopened = createScientexSession(edit.source()).paper;
  expect(reopened.length).toBe(paper.length);
  for (let i = 0; i < reopened.length; i++) {
    expect(reopened.block(i).protectedBlock).toBeUndefined();
    expect(paper.block(i).fields).toEqual(reopened.block(i).fields);
  }
  expect(paper.history(false)).toBe(true);
  expect(edit.source()).toBe(original);
});

it.each([wholeList, wholeTheorem])(
  "keeps the source of a range that covers all of %s",
  (object) => {
    const original = theorems("Intro text.\n\n" + object + "\n\nTail text.\n\nEnd here.");
    const edit = createScientexSession(original);
    const { paper } = edit;
    const copied = paper.clipboard!(0, point(0, 6), point(0, 4, 2))!;
    expect(copied.markup).toBe("text.\n\n" + object + "\n\nTail");
    const end = point(0, 9, 3);
    expect(paper.paste!(0, end, end, copied)).toBe(true);
    expect(edit.source()).toBe(original.replace("End here.", "End here.\n\n" + copied.markup));
    expect(paper.history(false)).toBe(true);
    expect(edit.source()).toBe(original);
  },
);

it.each([
  "text.\n\n\\begin{itemize}\n\\item ",
  "Two\n\\end{itemize}\n\nTail",
  "\\begin{itemize}\n\\item One\n\\end{itemize}\n\n\\begin{theorem}\nBody",
])("pastes the visible text when another window sent the incomplete source %j", (markup) => {
  const original = theorems("End here.");
  const edit = createScientexSession(original);
  const at = point(0, 9);
  expect(edit.paper.paste!(0, at, at, { plain: " One two.", markup })).toBe(true);
  expect(edit.source()).toBe(original.replace("End here.", "End here. One two."));
  // Text that LaTeX would read as commands has no safe literal form here.
  expect(edit.paper.paste!(1, at, at, { plain: markup, markup })).toBe(false);
  expect(edit.source()).toBe(original.replace("End here.", "End here. One two."));
});

it("keeps the source of a range that only prints the name of an environment", () => {
  const body = "Use \\verb|\\begin{itemize}| now.\n\nNext words.";
  const { paper } = session(body);
  const copied = paper.clipboard!(0, point(0), point(0, 4, 1))!;
  expect(copied.markup).toBe("Use \\verb|\\begin{itemize}| now.\n\nNext");
});

const captioned =
  "\\begin{table}\n\\caption{Cap words}\n\\begin{tabular}{ll}\nLeft & Right\n\\end{tabular}\n\\end{table}";
it.each([
  ["a heading", "\\section{Methods used}\n\nText.", "Methods used", 7],
  ["the end of a heading", "\\section{Methods used}\n\nText.", "Methods used", 12],
  ["a heading with a short form", "\\section[Short]{Methods used}\n\nText.", "Methods used", 7],
  ["a style in a heading", "\\section{Our \\emph{Methods used} x}", "Methods used", 7],
  ["a caption", captioned, "Cap words", 3],
  [
    "a style in a list item",
    "\\begin{itemize}\n\\item A \\emph{one two} b\n\\end{itemize}",
    "one two",
    3,
  ],
])("joins pasted paragraphs in %s", (_, body, words, caret) => {
  for (const clip of [
    "First para.\n\nSecond para.",
    "First para.\r\n \r\n\r\nSecond para.\r\n\r\n",
  ]) {
    const edit = session(body);
    const { paper } = edit;
    const field = paper.block(0).fields.findIndex((f) => f.text === words);
    expect(field).toBeGreaterThanOrEqual(0);
    const at = point(field, caret);
    expect(paper.paste!(0, at, at, { plain: clip })).toBe(true);
    const next = words.slice(0, caret) + "First para. Second para." + words.slice(caret);
    expect(paper.block(0).fields[field]!.text).toBe(next);
    verify(edit, body, body.replace(words, next));
  }
});

it.each([
  ["a paragraph", "One two.", "two."],
  ["a list item", "\\begin{itemize}\n\\item One two.\n\\item B\n\\end{itemize}", "two."],
  ["a quotation", "\\begin{quote}\nOne two.\n\\end{quote}", "two."],
])("keeps pasted paragraphs apart in %s", (_, body, rest) => {
  const edit = session(body);
  const at = point(0, 4);
  expect(edit.paper.paste!(0, at, at, { plain: "First.\n\nSecond. " })).toBe(true);
  verify(edit, body, body.replace(rest, "First.\n\nSecond. " + rest));
});

it.each(["$x\\in[0,1)$", "\\(x\\in[0,1)\\)"])(
  "keeps pasted paragraphs after a half-open interval %s",
  (interval) => {
    const body = "\\begin{itemize}\\item For " + interval + " we have.\\end{itemize}";
    const edit = session(body);
    const { fields } = edit.paper.block(0);
    const field = fields.findIndex((f) => f.text.includes("have"));
    const at = point(field, fields[field]!.text.indexOf("have"));
    const plain = "First.\n\nSecond. ";
    expect(edit.paper.paste!(0, at, at, { plain })).toBe(true);
    verify(edit, body, body.replace("have", plain + "have"));
  },
);

it("does not break a heading or a caption with an empty paragraph", () => {
  for (const body of ["\\section{Methods used}", captioned]) {
    const edit = session(body);
    expect(edit.paper.replaceSelection!(0, point(0, 3), point(0, 3), "\n\n")).toBe(false);
    expect(edit.source()).toBe(source(body));
  }
});

it("refuses deletion that would create a paragraph inside a heading", () => {
  const body = "\\section{Cap\nmid\nwords}";
  const edit = session(body);
  const { paper } = edit;
  expect(paper.block(0).fields[1]!.text).toBe("mid");
  expect(paper.replaceSelection!(0, point(1), point(1, 3), "")).toBe(false);
  expect(edit.source()).toBe(source(body));
});
