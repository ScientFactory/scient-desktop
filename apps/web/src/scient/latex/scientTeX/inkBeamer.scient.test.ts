import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

function deck(body: string, setup = "") {
  return ["\\documentclass{beamer}", setup, "\\begin{document}", body, "\\end{document}"].join(
    "\n",
  );
}

function editSlide(source: string, word: string, replacement: string) {
  const edit = createScientexSession(source);
  const { paper } = edit;
  for (let block = 0; block < paper.length; block++) {
    const slide = paper.block(block);
    if (!slide.slide) continue;
    const field = slide.fields.findIndex((f) => f.text.includes(word));
    if (field < 0) continue;
    const caret = slide.fields[field]!.text.indexOf(word);
    const from = { block, field, caret };
    const to = { ...from, caret: caret + word.length };
    expect(paper.clipboard!(paper.revision, from, to)?.plain).toBe(word);
    expect(paper.replaceSelection!(paper.revision, from, to, replacement)).toBe(true);
    const expected = source.replace(word, replacement);
    expect(edit.source()).toBe(expected);
    expect(createScientexSession(expected).paper.block(block).fields).toEqual(
      paper.block(block).fields,
    );
    expect(paper.history(false)).toBe(true);
    expect(edit.source()).toBe(source);
    expect(paper.history(true)).toBe(true);
    expect(edit.source()).toBe(expected);
    return;
  }
  throw new Error("No editable slide field for " + word);
}

it("keeps an unused environment definition separate from later Hebrew slides", () => {
  const source = deck(
    [
      "\\newenvironment{choice}[1]{\\renewcommand{\\pick}{#1}}{}",
      "\\newcommand{\\shade}[1]{\\begin{choice}{#1}test\\end{choice}}",
      "\\renewcommand{\\thefootnote}{\\alph{footnote}}",
      "\\begin{frame}[plain,t]{\u05db\u05d5\u05ea\u05e8\u05ea}",
      "\u05e9\u05dc\u05d5\u05dd $x$",
      "\\end{frame}",
    ].join("\n"),
    "\\newcommand{\\pick}{default}",
  );
  editSlide(
    source,
    "\u05e9\u05dc\u05d5\u05dd",
    "\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd",
  );
});

it.each([
  "\\newenvironment{frame}{}{}",
  "\\newenvironment{broken}[2]{missing end}",
  "\\newenvironment{custom}{\\global\\def\\frame{bad}}{}\n\\begin{custom}x\\end{custom}",
])("keeps unproved definitions and active syntax changes protected for %s", (declaration) => {
  const source = deck(declaration + "\n\n\\begin{frame}{Title}\nBody\n\\end{frame}");
  const { paper } = createScientexSession(source);
  expect(paper.block(paper.length - 1).slide).toBeUndefined();
});

it("retains sibling fields around a protected drawing", () => {
  const source = deck(
    [
      "\\begin{frame}{Title}",
      "Before.",
      "",
      "\\begin{tikzpicture}\\draw (0,0)--(1,1);\\end{tikzpicture}",
      "",
      "After $x$.",
      "\\end{frame}",
    ].join("\n"),
  );
  editSlide(source, "After", "Updated");
});

it.each(["First", "Second", "Third"])(
  "maps the body of overlay item %s to its own bytes",
  (word) => {
    const source = deck(
      [
        "\\begin{frame}{Topic}",
        "\\begin{itemize}",
        "\\item<2-> First",
        "\\uncover<3->{\\item Second}",
        "\\only<4>{\\item Third}",
        "\\end{itemize}",
        "\\end{frame}",
      ].join("\n"),
    );
    editSlide(source, word, "Edited");
  },
);

it("edits legacy frame titles without changing seminar dimensions", () => {
  const source = deck(
    [
      "\\frame{",
      "\\begin{slide}[7.3in,5.5in]",
      "\\centerslidesfalse",
      "\\frametitle{Old title}",
      "",
      "Details.",
      "\\end{slide}",
      "}",
    ].join("\n"),
    "\\usepackage{beamerseminar}",
  );
  editSlide(source, "Old title", "New title");
});

it("projects the generated title page from its Beamer metadata", () => {
  const source = deck(
    "\\begin{frame}\n\\titlepage\n\\end{frame}",
    "\\title{My Talk}\n\\author{Jane}",
  );
  const { paper } = createScientexSession(source);
  const title = paper.block(0).slide?.items[0];
  expect(title?.kind === "block" && title.block.title).toContain("My Talk");
});

it("pastes rich math inside slide prose and restores the original frame", () => {
  const source = deck("\\begin{frame}{Topic}\nSome text.\n\\end{frame}");
  const edit = createScientexSession(source),
    { paper } = edit;
  const field = paper.block(0).fields.findIndex((f) => f.text.startsWith("Some"));
  const start = { block: 0, field, caret: 5 };
  expect(paper.paste!(0, start, { ...start, caret: 9 }, { plain: "x", markup: "$x$" })).toBe(true);
  expect(edit.source()).toBe(source.replace("Some text.", "Some $x$."));
  expect(paper.block(0).fields.some((f) => f.math && f.text === "x")).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(edit.source()).toBe(source);
});

it.each(["First label", "Second label", "First body", "Second body"])(
  "keeps TeXPower steps intact when changing %s",
  (word) => {
    const source = deck(
      [
        "\\frame{",
        "\\begin{slide}",
        "\\frametitle{A list}",
        "",
        "\\stepwise{%",
        "\\begin{description}",
        "\\item[First label] \\step{First body}",
        "\\step{\\item[Second label]} \\step{Second body}",
        "\\end{description}",
        "}",
        "\\end{slide}",
        "}",
      ].join("\n"),
      "\\usepackage{beamerseminar}\n\\usepackage{beamertexpower}",
    );
    editSlide(source, word, "Edited");
  },
);

it.each(["Title One", "Title Two"])(
  "preserves bibliography keys and icon commands around %s",
  (word) => {
    const source = deck(
      [
        "\\begin{frame}[allowframebreaks]",
        "\\frametitle{Reading}",
        "\\begin{thebibliography}{10}",
        "\\beamertemplatebookbibitems",
        "% \\bibitem{ignore}",
        "\\bibitem{first} A. Author. \\newblock {\\em Title One}.",
        "\\beamertemplatearticlebibitems",
        "\\bibitem{second} B. Author. \\newblock Title Two.",
        "\\end{thebibliography}",
        "\\end{frame}",
      ].join("\n"),
    );
    editSlide(source, word, "Updated");
  },
);

it.each(["\n", "\r\n"])("can fill and clear an empty frame with %j line endings", (eol) => {
  const source = deck(["\\begin{frame}{Topic}", "  ", "\\end{frame}"].join(eol));
  const edit = createScientexSession(source);
  const { paper } = edit;
  const field = paper.block(0).fields.findIndex((f) => !f.math && !f.text);
  expect(field).toBeGreaterThanOrEqual(0);
  const start = { block: 0, field, caret: 0 };
  expect(paper.replaceSelection!(paper.revision, start, start, "Hello")).toBe(true);
  expect(edit.source()).toBe(source.replace("  " + eol, "  Hello" + eol));
  expect(paper.replaceSelection!(paper.revision, start, { ...start, caret: 5 }, "")).toBe(true);
  expect(edit.source()).toBe(source);
});

it.each(["Line one", "inner", "outside"])("edits seminar text %s at its original depth", (word) => {
  const source = deck(
    [
      "\\frame{",
      "\\begin{slide}",
      "\\begin{verse} \\bf\\tt",
      "Line one\\\\",
      "Line two",
      "\\end{verse}",
      "",
      "\\begin{itemize}",
      "{\\overlay2\\item First {\\overlay1 inner}} outside",
      "\\item Second",
      "\\end{itemize}",
      "\\end{slide}",
      "}",
    ].join("\n"),
    "\\usepackage{beamerseminar}",
  );
  editSlide(source, word, "Edited");
});

const power = "\\usepackage{beamertexpower}";
function powerSlide(...lines: string[]) {
  return deck(
    ["\\begin{frame}{Demo}", "\\stepwise{%", ...lines, "}", "\\end{frame}"].join("\n"),
    power,
  );
}

it.each(["slope", "offset"])("preserves nested animation commands around %s", (word) => {
  const source = powerSlide(
    "\\begin{eqnarray}",
    "y & \\step{=} & \\restep{\\frac{\\step{slope}}{2}} \\\\",
    "  & \\step{=} & \\switch{hidden}{offset}",
    "\\end{eqnarray}",
  );
  const { paper } = createScientexSession(source);
  expect(paper.block(0).fields.some((f) => f.text.includes("hidden"))).toBe(false);
  editSlide(source, word, "newvalue");
});

it.each(["alpha", "beta", "delta"])("edits %s without swallowing the next cell or row", (word) => {
  const source = powerSlide(
    "\\begin{displaymath}",
    "\\begin{array}{rr}",
    "\\step{alpha & \\lefteqn{beta}\\phantom{hidden} \\\\ \\hline}%",
    "\\step{gamma &} \\step{delta}",
    "\\end{array}",
    "\\end{displaymath}",
  );
  expect(
    createScientexSession(source)
      .paper.block(0)
      .fields.some((f) => f.text.includes("hidden")),
  ).toBe(false);
  editSlide(source, word, "edited");
});

it("edits the argument of an inline reveal without changing overlay timing", () => {
  editSlide(
    deck("\\begin{frame}{Demo}\nRead $x+\\uncover<2->{visible}$.\n\\end{frame}"),
    "visible",
    "updated",
  );
});

it("does not interpret a redefined switch as a TeXPower alternate", () => {
  const source = deck(
    "\\begin{frame}{Demo}\n\\[\\switch{first}{second}\\]\n\\end{frame}",
    power + "\n\\renewcommand{\\switch}[2]{#1}",
  );
  const { paper } = createScientexSession(source);
  expect(paper.block(0).fields.some((f) => f.text === "second")).toBe(false);
});

it("keeps the actual drawing commands intact while pasting math next to a drawing", () => {
  const drawing = "\\begin{tikzpicture}\\draw (0,0)--(1,1);\\end{tikzpicture}";
  const source = deck(
    ["\\begin{frame}{Topic}", drawing, "", "Some text.", "\\end{frame}"].join("\n"),
  );
  const edit = createScientexSession(source);
  const { paper } = edit;
  const field = paper.block(0).fields.findIndex((f) => f.text === "Some text.");
  const from = { block: 0, field, caret: 5 };
  const to = { ...from, caret: 9 };
  expect(paper.paste!(paper.revision, from, to, { plain: "x", markup: "$x$" })).toBe(true);
  expect(edit.source()).toBe(source.replace("Some text.", "Some $x$."));
  expect(paper.history(false)).toBe(true);
  expect(edit.source()).toBe(source);
  expect(
    paper.paste!(paper.revision, from, to, { plain: "raw", markup: "\\unknownWrapper{raw}" }),
  ).toBe(false);
  expect(edit.source()).toBe(source);
});

it("keeps the labels, caption and float wrapper when editing an algorithm on a slide", () => {
  const source = deck(
    [
      "\\begin{frame}{Demo}",
      "\\begin{figure}[T]",
      "\\scalebox{0.7}{",
      "\\begin{minipage}{1.5\\linewidth}",
      "\\begin{algorithm}[H]",
      "\\caption*{\\text{Traversal}}\\label{alg:walk}",
      "\\begin{algorithmic}[1]",
      "\\State Create empty list $L$.",
      "\\State Add $v$ to the tail of $L$.",
      "\\end{algorithmic}",
      "\\end{algorithm}",
      "\\end{minipage}",
      "}",
      "\\end{figure}",
      "\\end{frame}",
    ].join("\n"),
    "\\usepackage{algorithm}\n\\usepackage{algpseudocode}",
  );
  editSlide(source, "empty", "new");
  editSlide(source, "Traversal", "Search");
});

it("copies the visible symbols and exact formula independently of protected slide artwork", () => {
  const source = deck(
    [
      "\\begin{frame}{Topic}",
      "\\begin{tikzpicture}\\draw (0,0)--(1,1);\\end{tikzpicture}",
      "",
      "Given $x+\\alpha+y$ here.",
      "\\end{frame}",
    ].join("\n"),
  );
  const { paper } = createScientexSession(source);
  const fields = paper.block(0).fields;
  const first = fields.findIndex((f) => f.math && f.text.includes("x"));
  const last = fields.findIndex((f) => f.math && f.text.includes("y"));
  expect(first).toBeGreaterThanOrEqual(0);
  expect(last).toBeGreaterThan(first);
  const copied = paper.clipboard!(
    paper.revision,
    { block: 0, field: first, caret: 0 },
    { block: 0, field: last, caret: fields[last]!.text.length },
  );
  expect(copied?.plain).toContain("\u03b1");
  expect(copied?.markup).toBe("$x+\\alpha+y$");
});

it("copies a lone slide field without turning the selection into a frame", () => {
  const { paper } = createScientexSession(deck("\\begin{frame}\nHello\n\\end{frame}"));
  const copied = paper.clipboard!(
    paper.revision,
    { block: 0, field: 0, caret: 0 },
    { block: 0, field: 0, caret: 5 },
  );
  expect(copied?.plain).toBe("Hello");
  expect(copied?.markup).toBe("Hello");
});
