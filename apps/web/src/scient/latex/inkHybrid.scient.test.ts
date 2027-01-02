import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { advanceInkHistory } from "./scientTeX/inkSavedHistory";
import { advanceProjectHistory } from "./scientTeX/inkProjectHistory";
import { expect, it } from "vite-plus/test";
import { createScientexSession } from "@scientfactory/scientex";
import { compileScientex, openTitleField } from "./latexVisualDocument";
import { createInkSession } from "./scientTeX/inkDocument";
import { multiOwnerFixture } from "./inkMultiOwnerFixture";

function open(text: string) {
  return createScientexSession(
    "\\documentclass{article}\n\\begin{document}\n" + text + "\n\\end{document}",
  );
}

it("re-reads both paragraph edges when a selection removes a display", () => {
  const original = "Alpha one.\n\\[y=z\\]\nBeta two.";
  const point = (block: number, caret = 0) => ({ block, field: 0, caret });
  for (const [from, to, value, expected, focus] of [
    [point(1), point(2, 4), "ZZ", "Alpha one.\nZZ two.", { ...point(0, 2), field: 1 }],
    [point(0, 6), point(1, 3), "theta", "Alpha theta\nBeta two.", point(0, 11)],
  ] as const) {
    const doc = open(original);
    const p = doc.paper;
    let caret;
    p.subscribe((at) => {
      caret = at;
    });
    expect(p.replaceSelection!(p.revision, from, to, value)).toBe(true);
    const fresh = open(expected);
    expect(doc.source()).toBe(fresh.source());
    expect(p.length).toBe(1);
    expect(p.block(0)).toEqual(fresh.paper.block(0));
    expect(caret).toEqual(focus);
    expect(p.history(false)).toBe(true);
    expect(doc.source()).toBe(open(original).source());
    expect(p.history(true)).toBe(true);
    expect(p.block(0)).toEqual(fresh.paper.block(0));
  }
});

it("updates the preceding row when deleting a display joins two line ends", () => {
  const doc = open("Text.\n\\[y=z\\]\nNext.");
  const p = doc.paper;
  const invalidated = new Set<number>();
  p.subscribe((point, start = point.block, count = 1, dirty = []) => {
    for (let i = start; i < start + count; i++) invalidated.add(i);
    for (const i of dirty) invalidated.add(i);
  });
  expect(p.command!(p.revision, { block: 1, field: 0, caret: 0 }, 0, { kind: "deleteBlock" })).toBe(
    true,
  );
  expect(doc.source()).toBe(open("Text.\n\nNext.").source());
  expect(p.block(0).paragraphBreak).toBe(true);
  expect(invalidated.has(0)).toBe(true);
  invalidated.clear();
  expect(p.history(false)).toBe(true);
  expect(p.block(0).paragraphBreak).toBeUndefined();
  expect(invalidated.has(0)).toBe(true);
});

it("keeps the physical chapter line ending across Enter, another edit and Undo", () => {
  const body = "Alpha beta.\n\nGamma delta.\n";
  using fixture = multiOwnerFixture(undefined, body);
  const old = fixture.read().editorSnapshot;
  const session = createInkSession(compileScientex(old.source, 0, old.setupSource), old, {
    write: fixture.write,
    read: fixture.read,
    reveal: () => {},
  });
  const p = session.paper;
  const point = { block: 1, field: 0, caret: 5 };
  expect(p.transform!(p.revision, point, 5, "split")).toBe(true);
  expect(fixture.chapter.getSnapshot().draftSource).toBe("Alpha\n\n beta.\n\nGamma delta.\n");
  expect(session.canOpen).toBe(true);
  expect(p.replace(p.revision, { ...point, caret: 6 }, "AlphaZ")).toBe(true);
  expect(p.history(false)).toBe(true);
  expect(p.history(false)).toBe(true);
  expect(fixture.chapter.getSnapshot().draftSource).toBe(body);
});
it("separates the local splice from the distant reference", () => {
  const session = open(
    [
      "Alpha beta.",
      ...Array<string>(100).fill("Paragraph."),
      "\\section{Methods}\\label{m}",
      ...Array<string>(70).fill("See \\ref{m}."),
    ].join("\n\n"),
  );
  const p = session.paper;
  let observed;
  p.subscribe((_, at, count, dirty) => {
    observed = { at, count, dirty };
  });
  expect(p.transform!(0, { block: 0, field: 0, caret: 5 }, 5, "split")).toBe(true);
  expect(observed).toEqual({
    at: 0,
    count: 2,
    dirty: Array.from({ length: 70 }, (_, i) => 103 + i),
  });
});
it("groups contiguous insertions but preserves the next independent edit", () => {
  const session = open("Text.");
  const p = session.paper;
  const group = {};
  for (const [i, prefix] of ["A", "AB", "ABC"].entries())
    expect(
      p.replace(p.revision, { block: 0, field: 0, caret: i + 1 }, prefix + "Text.", group),
    ).toBe(true);
  expect(p.replace(p.revision, { block: 0, field: 0, caret: 4 }, "ABCDText.", {})).toBe(true);
  for (const [redo, text] of [
    [false, "ABCText."],
    [false, "Text."],
    [true, "ABCText."],
    [true, "ABCDText."],
  ] as const) {
    expect(p.history(redo)).toBe(true);
    expect(p.block(0).fields[0]!.text).toBe(text);
  }
});

it("preserves the spelling of title text outside the dialog edit", () => {
  const source =
    "\\title{Methods in Alzheimer’s research}\n\\begin{document}\\maketitle\\end{document}";
  const dialog = openTitleField(source, "title")!;
  const edit = dialog.edit(source, dialog.value.replace("Methods", "Methods applied"))!;
  expect(applyDocumentSourcePatches(source, edit.patches)).toBe(
    source.replace("Methods", "Methods applied"),
  );
});

it("keeps complex declarations intact and escapes literal edits without losing punctuation", () => {
  const source =
    "\\documentclass{article}\n\\title{Research}\n\\author{A\\thanks{Grant}\\and B}\n\\begin{document}\n\\maketitle\n\\end{document}";
  expect(openTitleField(source, "author")).toBeNull();
  const title = openTitleField(source, "title")!;
  expect(title.edit(source, title.value)?.patches).toEqual([]);
  expect(title.edit(source + " ", "Edited")).toBeNull();
  const edited = title.edit(source, "R&D at 95%")!;
  expect(edited.patches).toHaveLength(1);
  const patch = edited.patches[0]!;
  expect(source.slice(0, patch.start) + patch.replacement + source.slice(patch.end)).toBe(
    source.replace("Research", "R\\&D at 95\\%"),
  );
});

it("keeps older edits in both saved histories when a typing burst is undone", () => {
  using f = multiOwnerFixture(undefined, "Alpha.");
  const old = f.read().editorSnapshot;
  const session = createInkSession(compileScientex(old.source, 0, old.setupSource), old, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const p = session.paper;
  const one = { undo: [], redo: [] },
    project = { undo: [], redo: [] };
  p.subscribe(() => {
    const delta = session.historyDelta()!;
    const prefix = session.mergedTypingPrefix();
    advanceInkHistory(one, session.historyChange(), delta, prefix);
    advanceProjectHistory(
      project,
      session.historyChange(),
      [{ ...delta, path: "chapter.tex" }],
      prefix,
    );
  });
  const group = {};
  for (const [i, text] of ["O", "Ol", "Old", "Old!"].entries()) {
    expect(
      p.replace(p.revision, { block: 1, field: 0, caret: i + 1 }, text + "Alpha.", i ? group : {}),
    ).toBe(true);
  }
  expect(p.history(false)).toBe(true);
  expect(one).toMatchObject({ undo: [{ inserted: "O" }], redo: [{ inserted: "ld!" }] });
  expect(project).toMatchObject({ undo: [[{ inserted: "O" }]], redo: [[{ inserted: "ld!" }]] });
  expect(p.history(true)).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe("Old!Alpha.");
});

it("does not draw a superseded preamble meaning through an indirect macro", () => {
  const source = String.raw`\documentclass{article}
\newcommand{\av}{a}
\newcommand{\w}{\av c}
\begin{document}
\renewcommand{\av}{b}

Value $\w$.
\end{document}`;
  const session = createScientexSession(source);
  const p = session.paper;
  const protectedCall = { chip: true, text: "$\\w$" };
  expect(p.block(1).tree).toMatchObject({
    items: [{ text: "Value " }, protectedCall, { text: "." }],
  });
  expect(p.replace(p.revision, { block: 1, field: 0, caret: 6 }, "Value! ")).toBe(true);
  expect(session.source()).toBe(source.replace("Value", "Value!"));
  expect(p.block(1).tree).toMatchObject({
    items: [{ text: "Value! " }, protectedCall, { text: "." }],
  });
  expect(p.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("preserves generated content around nested styled arguments", () => {
  function project(definition: string) {
    const source = String.raw`\documentclass{article}
\newcommand{\sample}[1]{${definition}}
\begin{document}
Measure $\sample{x}$.
\end{document}`;
    return createScientexSession(source).paper.block(0);
  }
  const styled = project(String.raw`\textsf{\textcolor{blue}{#1}}`);
  expect(styled.fields.some((field) => field.text === "x")).toBe(true);
  expect(project(String.raw`\textcolor{unknown}{#1}`).tree).toMatchObject({
    items: [{ text: "Measure " }, { chip: true, text: "$\\sample{x}$" }, { text: "." }],
  });
  const unsupported = project(String.raw`\textsf{\mathrm{d}#1}`);
  expect(unsupported.tree).toMatchObject({
    items: [{ text: "Measure " }, { chip: true, text: "$\\sample{x}$" }, { text: "." }],
  });
  expect(unsupported.fields.map((field) => field.text)).toEqual(["Measure ", "."]);
  const scripted = project(String.raw`\textbf{#1}_i`);
  expect(scripted.tree).toMatchObject({
    items: [
      { text: "Measure " },
      {
        kind: "script",
        base: { mathGroup: "bold", items: [{ kind: "run", text: "x" }] },
        sub: { kind: "symbol", text: "i" },
      },
      { text: "." },
    ],
  });
  expect(scripted.fields.map((field) => field.text)).toEqual(["Measure ", "x", "."]);
});

it("edits and restores a guided reviewer quotation without touching the environment", () => {
  const body = "\\begin{quote}\r\n% Guide: Paste the comment.\r\n\\end{quote}";
  const doc = open(body);
  const paper = doc.paper;
  expect(paper.block(0).placeholder).toBe("Paste the comment.");
  expect(paper.replace(0, { block: 0, field: 0, caret: 5 }, "Reply")).toBe(true);
  expect(doc.source()).toContain(body.replace("% Guide: Paste the comment.", "Reply"));
  expect(paper.history(false)).toBe(true);
  expect(doc.source()).toContain(body);
  expect(open(body.replace("Guide: ", "")).paper.block(0).placeholder).toBeUndefined();
});

it("saves the original rich selection when typing continues after replacement", () => {
  const original = "Start old $x$ end.";
  using f = multiOwnerFixture(undefined, original);
  const old = f.read().editorSnapshot;
  const session = createInkSession(compileScientex(old.source, 0, old.setupSource), old, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const p = session.paper,
    group = {};
  const one = { undo: [], redo: [] },
    project = { undo: [], redo: [] };
  p.subscribe(() => {
    const delta = session.historyDelta()!;
    const prefix = session.mergedTypingPrefix();
    advanceInkHistory(one, session.historyChange(), delta, prefix);
    advanceProjectHistory(
      project,
      session.historyChange(),
      [{ ...delta, path: "chapter.tex" }],
      prefix,
    );
  });
  expect(
    p.replaceSelection!(
      p.revision,
      { block: 1, field: 0, caret: 6 },
      { block: 1, field: 2, caret: 4 },
      "a",
      undefined,
      group,
    ),
  ).toBe(true);
  expect(p.replace(p.revision, { block: 1, field: 0, caret: 8 }, "Start ab.", group)).toBe(true);
  const change = { removed: "old $x$ end", inserted: "ab" };
  expect(one.undo).toMatchObject([change]);
  expect(project.undo).toMatchObject([[change]]);
  expect(p.history(false)).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe(original);
  expect(p.history(true)).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe("Start ab.");
});

it("keeps ties in math outside editable runs through edits and undo", () => {
  const doc = open(String.raw`\[x~+~y\]`);
  const before = doc.source();
  const fields = doc.paper.block(0).fields;
  const field = fields.findIndex((f) => f.math && f.text === "y");
  expect(field).toBeGreaterThan(0);
  expect(doc.paper.replace(0, { block: 0, field, caret: 1 }, "z")).toBe(true);
  expect(doc.source()).toBe(before.replace("~y", "~z"));
  expect(doc.paper.history(false)).toBe(true);
  expect(doc.source()).toBe(before);
});

it("does not join a paragraph inside a group or across an opaque command", () => {
  for (const left of [
    "See \\emph{this}",
    "One \\unknowncmd{k}",
    "One \\unknowncmd{k} % trailing comment",
  ]) {
    const doc = open(left + "\n\nNext sentence.");
    const before = doc.source();
    expect(doc.paper.transform!(0, { block: 1, field: 0, caret: 0 }, 0, "joinPrevious")).toBe(
      false,
    );
    expect(doc.source()).toBe(before);
  }
});

it("uses the same source transaction for a raw paragraph split and a native break", () => {
  const body = "One ordinary word near \\unknowncmd{a} here.";
  for (const native of [true, false]) {
    const doc = open(body);
    const original = doc.source();
    const p = doc.paper;
    const point = { block: 0, field: 0, caret: 4 };
    expect(p.actions!(point)).toContain("split");
    expect(
      native
        ? p.replaceSelection!(p.revision, point, point, "\n\n")
        : p.transform!(p.revision, point, point.caret, "split"),
    ).toBe(true);
    expect(doc.source()).toBe(original.replace("ordinary", "\n\nordinary"));
    const fresh = createScientexSession(doc.source()).paper;
    expect(p.length).toBe(2);
    for (let i = 0; i < p.length; i++) expect(p.block(i)).toEqual(fresh.block(i));
    expect(p.history(false)).toBe(true);
    expect(doc.source()).toBe(original);
    expect(p.history(true)).toBe(true);
    expect(doc.source()).toBe(original.replace("ordinary", "\n\nordinary"));
  }
});

it("types literal TeX punctuation into prose without changing the following math", () => {
  const doc = open("Before after $x^2$.");
  const before = doc.source();
  const p = doc.paper;
  let point = { block: 0, field: 0, caret: 7 };
  p.subscribe((next) => {
    point = next;
  });
  for (const c of "^{}~") expect(p.typeText!(p.revision, point, c)).toBe("inserted");
  expect(doc.source()).toBe(
    before.replace("after", "\\textasciicircum{}\\{\\}\\textasciitilde{}after"),
  );
  for (let i = 0; i < 4; i++) expect(p.eraseSymbol!(p.revision, point, true)).toBe(true);
  expect(doc.source()).toBe(before);
});

it("keeps existing long prose editable without allowing unbounded single edits", () => {
  const text = "word ".repeat(3200) + "end";
  for (const tail of ["", " $x$.", " \\unknown{protected}."]) {
    const doc = open(text + tail);
    const p = doc.paper;
    const before = doc.source();
    const point = { block: 0, field: 0, caret: 1 };
    const field = p.block(0).fields[0]!.text;
    expect(p.replace(p.revision, point, "!" + field)).toBe(true);
    expect(doc.source()).toBe(before.replace(text, "!" + text));
    expect(p.typeText!(p.revision, point, "%")).toBe("inserted");
    expect(doc.source()).toBe(before.replace(text, "!\\%" + text));
    expect(p.block(0)).toEqual(createScientexSession(doc.source()).paper.block(0));
    expect(p.history(false)).toBe(true);
    expect(p.history(false)).toBe(true);
    expect(doc.source()).toBe(before);
    expect(p.replace(p.revision, point, "a".repeat(25000))).toBe(false);
    expect(doc.source()).toBe(before);
  }
});

it("preserves the column layout when escaping and erasing a symbol inside a paragraph", () => {
  const source =
    "\\documentclass[twocolumn]{article}\n\\begin{document}\n\\section{Intro}\n\nFirst paragraph.\n\nEnd.\n\\end{document}";
  const doc = createScientexSession(source);
  const p = doc.paper;
  let point = { block: 0, field: 1, caret: 5 };
  p.subscribe((next) => {
    point = next;
  });
  expect(p.typeText!(p.revision, point, "%")).toBe("inserted");
  const edited = source.replace("First", "First\\%");
  expect(doc.source()).toBe(edited);
  expect(p.block(0)).toEqual(createScientexSession(edited).paper.block(0));
  expect(p.eraseSymbol!(p.revision, point, true)).toBe(true);
  expect(doc.source()).toBe(source);
  expect(p.history(false)).toBe(true);
  expect(doc.source()).toBe(edited);
});

it("joins across literal edges in opaque prose and undoes without losing either command", () => {
  const doc = open("First \\unknown{one} end.\n\nNext \\unknown{two} line.");
  const p = doc.paper,
    original = doc.source();
  const point = { block: 1, field: 0, caret: 0 };
  expect(p.transform!(p.revision, point, 0, "joinPrevious")).toBe(true);
  expect(doc.source()).toBe(original.replace("end.\n\nNext", "end.Next"));
  expect(p.history(false)).toBe(true);
  expect(doc.source()).toBe(original);
});

it("keeps an opaque command when joining at a distant literal edge", () => {
  const doc = open("One \\unknowncmd{k} here.\n\nNext sentence.");
  const before = doc.source();
  expect(doc.paper.transform!(0, { block: 1, field: 0, caret: 0 }, 0, "joinPrevious")).toBe(true);
  expect(doc.source()).toBe(before.replace("here.\n\nNext", "here.Next"));
  expect(doc.paper.history(false)).toBe(true);
  expect(doc.source()).toBe(before);
});

it("keeps ambiguous front matter locked and preserves declared author labels", () => {
  function projected(cls: string, before: string, body = "") {
    const source = [
      "\\documentclass{" + cls + "}",
      before,
      "\\begin{document}",
      body,
      "\\maketitle",
      "Text.",
      "\\end{document}",
    ].join("\n");
    const session = createScientexSession(source);
    const blocks = Array.from({ length: session.paper.length }, (_, i) => session.paper.block(i));
    expect(session.source()).toBe(source);
    return blocks.find((block) => block.title)?.title;
  }
  expect(projected("aa", "\\title{T}\\subtitle{Sub}\\author{A}\\institute{Lab}")).toEqual([
    "T",
    "Sub",
    "A",
    "Lab",
  ]);
  expect(projected("article", "\\title{T $x$}\\newcommand{\\me}{\\author{A}}\\me")).toBeUndefined();
  // LaTeX prints the last author and date declared.
  expect(projected("article", "\\title{T}\\author{Old}\\author{New}")).toEqual([
    "T",
    "New",
    expect.any(String),
  ]);
  expect(projected("article", "\\title{T}\\date{2020}\\date{2021}")).toEqual(["T", "2021"]);
  expect(
    projected("article", "\\title{T}", "\\ifx\\a\\b \\author{A} \\else \\author{B} \\fi"),
  ).toBeUndefined();
  expect(
    projected("revtex4-2", "", "\\title{T}\\author{A}\\altaffiliation[Also at ]{Lab}"),
  ).toEqual(["T", "A", "[Also at ]Lab"]);
  expect(projected("elsarticle", "", "\\title{T}\\author[a]{Ada}\\affiliation[a]{Lab A}")).toEqual([
    "T",
    "Ada[a]",
    "[a]Lab A",
  ]);
});

it("retains the typing position after punctuation before a line break or tie", () => {
  for (const boundary of ["\n", "\r\n", "~"]) {
    const doc = open("Cost 50" + boundary + "more $x$.");
    const before = doc.source();
    const p = doc.paper;
    let point = { block: 0, field: 0, caret: 7 };
    p.subscribe((next) => {
      point = next;
    });
    expect(p.typeText!(p.revision, point, "%")).toBe("inserted");
    expect(p.replace(p.revision, { ...point, caret: 1 }, "!")).toBe(true);
    expect(doc.source()).toBe(before.replace("50", "50\\%!"));
    expect(p.history(false)).toBe(true);
    expect(p.history(false)).toBe(true);
    expect(doc.source()).toBe(before);
  }
});

it("replaces across paragraphs without moving or dropping references outside the selection", () => {
  const selected = "beta gamma.\n\ndelta eps";
  const doc = open("See \\cite{k} alpha " + selected + " zeta \\ref{r}.");
  const before = doc.source();
  const p = doc.paper;
  const from = { block: 0, field: 1, caret: 7 };
  const to = { block: 1, field: 0, caret: 9 };
  for (const [input, expected] of [
    ["", ""],
    ["Z", "Z"],
    ["50%\r\nnext_a", "50\\%\n\nnext\\_a"],
  ] as const) {
    expect(p.replaceSelection!(p.revision, from, to, input)).toBe(true);
    expect(doc.source()).toBe(before.replace(selected, expected));
    const fresh = createScientexSession(doc.source()).paper;
    expect(p.length).toBe(fresh.length);
    for (let i = 0; i < p.length; i++) expect(p.block(i)).toEqual(fresh.block(i));
    expect(p.history(false)).toBe(true);
    expect(doc.source()).toBe(before);
  }
});

it("keeps opaque commands protected during cross-paragraph replacement", () => {
  const doc = open("First \\unknown{keep} alpha.\n\nSecond paragraph.");
  const before = doc.source();
  expect(
    doc.paper.replaceSelection!(
      0,
      { block: 0, field: 0, caret: 3 },
      { block: 1, field: 0, caret: 3 },
      "50%",
    ),
  ).toBe(false);
  expect(doc.source()).toBe(before);
});

it("keeps incomplete inline math visible while editing only the surrounding text", () => {
  for (const expression of ["$\\frac{x}$", "\\(x_\\)"]) {
    const doc = open("Before " + expression + " after.");
    const p = doc.paper;
    const source = doc.source();
    expect(p.block(0).fields.map((field) => field.text)).toEqual(["Before ", " after."]);
    expect(p.block(0).tree).toMatchObject({
      kind: "row",
      items: [{ kind: "run" }, { kind: "symbol", chip: true, text: expression }, { kind: "run" }],
    });
    const start = { block: 0, field: 0, caret: 1 };
    const end = { block: 0, field: 1, caret: 2 };
    expect(p.replaceSelection!(p.revision, start, end, "Z")).toBe(false);
    expect(p.replace(p.revision, end, " next.")).toBe(true);
    expect(doc.source()).toBe(source.replace(" after.", " next."));
    expect(p.history(false)).toBe(true);
    expect(doc.source()).toBe(source);
  }
  expect(open("Before $\\frac{x$ after.").paper.block(0).protectedBlock).toBeDefined();
});

it.each([
  ["A \\ldots, b \\emph{c} d.", 0, 3, 1, "", "A \\ldots{}d."],
  ["A \\ldots, b.\n\nFoo bar.", 1, 0, 4, "", "A \\ldots{}bar."],
  ["A \\ldots, b.\n\nFoo bar.", 1, 0, 4, "z 5%", "A \\ldots{}z 5\\%bar."],
  ["Use \\LaTeX, then \\textbf{bold} more.", 0, 2, 2, "s", "Use \\LaTeX{}s\\textbf{ld} more."],
  ["Use \\LaTeX, then.", 0, 1, 0, "a\n\nb", "Use \\LaTeX{}a\n\nb, then."],
  ["A\\\\ b \\emph{q} [x] c", 0, 3, 1, "", "A\\\\{}[x] c"],
  ["A\\\\ b \\emph{q} * c", 0, 3, 1, "", "A\\\\{}* c"],
  ["A \\ldots, b \\emph{c} d.", 0, 3, 1, "!", "A \\ldots!d."],
] as const)(
  "preserves adjacent commands in %s through a selection splice",
  (body, block, field, caret, text, expected) => {
    const doc = open(body);
    const before = doc.source();
    const p = doc.paper;
    const from = { block: 0, field: 1, caret: 0 };
    expect(p.replaceSelection!(p.revision, from, { block, field, caret }, text)).toBe(true);
    expect(doc.source()).toBe(before.replace(body, expected));
    const fresh = open(expected).paper;
    expect(p.length).toBe(fresh.length);
    for (let i = 0; i < p.length; i++) expect(p.block(i)).toEqual(fresh.block(i));
    expect(p.history(false)).toBe(true);
    expect(doc.source()).toBe(before);
  },
);

it("splits literal prose while preserving opaque commands and references on both sides", () => {
  const lead = "See \\ref{a} and \\cref{left} before ";
  const tail = "after $\\frac{a}$ and \\cite{b}.";
  const doc = open(lead + tail);
  const before = doc.source();
  const p = doc.paper;
  const field = p.block(0).fields.findIndex((f) => f.text.includes("before after"));
  expect(field).toBeGreaterThanOrEqual(0);
  const point = { block: 0, field, caret: p.block(0).fields[field]!.text.indexOf("after") };
  expect(p.replaceSelection!(p.revision, point, point, "\n\n")).toBe(true);
  expect(doc.source()).toBe(before.replace(lead + tail, lead + "\n\n" + tail));
  const fresh = createScientexSession(doc.source()).paper;
  expect(p.length).toBe(2);
  for (let i = 0; i < p.length; i++) expect(p.block(i)).toEqual(fresh.block(i));
  expect(p.history(false)).toBe(true);
  expect(doc.source()).toBe(before);
});

it.each(["\\cite{k}", "\\footnote{A note.}", "$x$", "\\textit{term}"])(
  "leaves a caret between escaped punctuation and %s",
  (suffix) => {
    const doc = open("50" + suffix + ".");
    const before = doc.source();
    const p = doc.paper;
    let point = { block: 0, field: 0, caret: 2 };
    p.subscribe((next) => {
      if (next) point = next;
    });
    expect(p.typeText!(p.revision, point, "%")).toBe("inserted");
    const field = p.block(0).fields[point.field]!;
    expect(field.text).toBe("");
    expect(p.replace(p.revision, { ...point, caret: 5 }, " more")).toBe(true);
    expect(doc.source()).toBe(before.replace("50", "50\\% more"));
    while (p.canUndo) expect(p.history(false)).toBe(true);
    expect(doc.source()).toBe(before);
  },
);

it("splits unindented prose after formatted text without breaking the group", () => {
  const doc = open("\\noindent {\\bf Heading} ordinary words.");
  const p = doc.paper;
  const before = doc.source();
  const field = p.block(0).fields.findIndex((f) => f.text.includes("ordinary words"));
  const point = { block: 0, field, caret: p.block(0).fields[field]!.text.indexOf("words") };
  expect(p.replaceSelection!(p.revision, point, point, "\n\n")).toBe(true);
  expect(doc.source()).toBe(before.replace("words", "\n\nwords"));
  expect(p.history(false)).toBe(true);
  expect(doc.source()).toBe(before);
});

it("edits prose before a display whose closing command lies outside the block", () => {
  const source = [
    "\\documentclass{article}",
    "\\newcommand{\\be}{\\begin{equation}}",
    "\\newcommand{\\ee}{\\end{equation}}",
    "\\begin{document}",
    "The result follows from",
    "\\be\\label{eq:open}",
    "x=y",
    "\\ee",
    "and the definition.",
    "\\end{document}",
  ].join("\n");
  const doc = createScientexSession(source);
  const p = doc.paper;
  const first = p.block(0);
  expect(first.fields.map((f) => f.text)).toContain("The result follows from");
  expect(first.fields.some((f) => f.text.includes("x=y"))).toBe(false);
  const field = first.fields.findIndex((f) => f.text.includes("result"));
  expect(p.replace(p.revision, { block: 0, field, caret: 9 }, "The proof follows from")).toBe(true);
  expect(doc.source()).toBe(source.replace("result", "proof"));
  expect(p.history(false)).toBe(true);
  expect(doc.source()).toBe(source);
});

it("replaces across runs as a reopened file shows it when a definition makes the paragraph raw", () => {
  const doc = open(
    "\\def\\sp#1{#1} \\sp{1}\n\nAlpha \\emph{beta} gamma delta.\n% a note\nEnd.\n\nNext.",
  );
  const p = doc.paper;
  const before = doc.source();
  const block = Array.from({ length: p.length }, (_, i) => p.block(i)).findIndex(
    ({ fields }) => fields[0]?.text === "Alpha ",
  );
  const from = { block, field: 1, caret: 0 };
  const to = { block, field: 2, caret: 6 };
  for (const text of ["", "Q"]) {
    expect(p.replaceSelection!(p.revision, from, to, text)).toBe(true);
    expect(doc.source()).toBe(before.replace("\\emph{beta} gamma", text));
    expect(p.block(block)).toEqual(createScientexSession(doc.source()).paper.block(block));
    expect(p.history(false)).toBe(true);
    expect(doc.source()).toBe(before);
  }
});
