import { compileScientex, createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";
import { multiOwnerFixture } from "../inkMultiOwnerFixture";
import { createInkSession } from "./inkDocument";

type Session = ReturnType<typeof createScientexSession>;

function open(preamble: string, body = "\\maketitle", documentClass = "article") {
  const source = [
    `\\documentclass{${documentClass}}`,
    preamble,
    "\\begin{document}",
    body,
    "First paragraph.",
    "Second paragraph.",
    "\\end{document}",
  ].join("\n\n");
  return { source, session: createScientexSession(source) };
}
const blocks = ({ paper }: Session) =>
  Array.from({ length: paper.length }, (_, i) => paper.block(i));
const titleAt = (session: Session) => blocks(session).findIndex((b) => b.title);
const words = (session: Session) =>
  blocks(session)[titleAt(session)]!.fields.map((field) => field.text);
const bodyAt = (session: Session, text: string) =>
  blocks(session).findIndex((b) => b.fields.some((field) => field.text.includes(text)));
const type = (
  { paper }: Session,
  block: number,
  field: number,
  caret: number,
  text: string,
  group?: object,
) =>
  paper.replace(
    paper.revision,
    { block, field, caret: caret + text.length },
    paper.block(block).fields[field]!.text.slice(0, caret) +
      text +
      paper.block(block).fields[field]!.text.slice(caret),
    group,
  );
/** What is on the page after an edit must be what opening the same file shows. */
function expectFreshPage(session: Session) {
  const fresh = createScientexSession(session.source());
  const page = (value: Session) =>
    blocks(value).map(({ fields, title, titleParts }) => ({
      fields: fields.map((field) => field.text),
      title,
      titleParts,
    }));
  expect(page(session)).toEqual(page(fresh));
  for (const [block, { fields }] of blocks(session).entries())
    for (const [field, { text }] of fields.entries()) {
      const at = session.offsetOfPoint({ block, field, caret: 0 });
      if (at) expect(session.source().slice(at.from, at.from + text.length)).toBe(text);
    }
}

it.each([
  ["in the preamble", "\\title{A result}\\author{One}\\date{}", "\\maketitle"],
  ["in the body", "\\author{One}\\date{}", "\\title{A result}\n\n\\maketitle"],
  [
    "in the chosen branch of a condition",
    "\\newif\\iflong\\longtrue\n\\iflong\\title{A result}\\else\\title{Short}\\fi\\author{One}\\date{}",
    "\\maketitle",
  ],
])("types, spaces and deletes in a title declared %s", (_, preamble, body) => {
  const { source, session } = open(preamble, body);
  const block = titleAt(session);
  expect(words(session)).toEqual(["A result"]);
  for (const [i, letter] of [..." today"].entries())
    expect(type(session, block, 0, "A result".length + i, letter)).toBe(true);
  expect(session.source()).toBe(source.replace("{A result}", "{A result today}"));
  expect(blocks(session)[block]!.title?.[0]).toBe("A result today");
  expectFreshPage(session);

  const { paper } = session;
  expect(paper.replace(paper.revision, { block, field: 0, caret: 1 }, "A")).toBe(true);
  expect(session.source()).toBe(source.replace("{A result}", "{A}"));
  while (paper.history(false));
  expect(session.source()).toBe(source);
  expect(words(session)).toEqual(["A result"]);
  while (paper.history(true));
  expect(session.source()).toBe(source.replace("{A result}", "{A}"));
  expectFreshPage(session);
});

it.each([
  ["\\title{A}\\author{One}\\date{}", "\\maketitle"],
  ["\\author{One}\\date{}", "\\title{A}\n\n\\maketitle"],
])("undoes one burst of typing in one step, apart from other edits (%s)", (preamble, body) => {
  const { source, session } = open(preamble, body);
  const { paper } = session;
  const block = titleAt(session);
  const first = bodyAt(session, "First paragraph");
  const burst = (text: string) => {
    const group = {};
    for (const letter of text)
      expect(type(session, block, 0, words(session)[0]!.length, letter, group)).toBe(true);
    return session.source();
  };
  const states = [source, burst(" new")];
  expect(type(session, first, 0, 0, "x")).toBe(true);
  states.push(session.source(), burst(" title"), burst("s"));
  for (let round = 0; round < 2; round++) {
    for (const state of states.slice(0, -1).toReversed()) {
      expect(paper.history(false)).toBe(true);
      expect(session.source()).toBe(state);
      expectFreshPage(session);
    }
    expect(paper.canUndo).toBe(false);
    for (const state of states.slice(1)) {
      expect(paper.history(true)).toBe(true);
      expect(session.source()).toBe(state);
      expectFreshPage(session);
    }
  }
});

it.each([
  [
    "the main file",
    "\\documentclass{article}\r\n\\title{A}\\author{One}\\date{}\r\n\\begin{document}\r\n\\maketitle\r\n\r\n\\input{chapter}\r\n\\end{document}",
    "Body.",
  ],
  [
    "a file the preamble includes",
    "\\documentclass{article}\n\\input{chapter}\n\\begin{document}\n\\maketitle\n\nBody.\n\\end{document}",
    "\\title{A}\\author{One}\\date{}\n",
  ],
  [
    "a file the body includes",
    "\\documentclass{article}\n\\author{One}\\date{}\n\\begin{document}\n\\input{chapter}\n\n\\maketitle\n\nBody.\n\\end{document}",
    "\\title{A}",
  ],
])("types, undoes and redoes a title declared in %s", (_, root, chapter) => {
  using f = multiOwnerFixture(root, chapter);
  const { editorSnapshot } = f.read();
  const session = createInkSession(
    compileScientex(editorSnapshot.source, 0, editorSnapshot.setupSource),
    editorSnapshot,
    { read: f.read, write: f.write, reveal: () => {} },
  );
  const { paper } = session;
  const block = Array.from({ length: paper.length }, (_, i) => i).find(
    (i) => paper.block(i).title,
  )!;
  const files = () => [f.root.getSnapshot().draftSource, f.chapter.getSnapshot().draftSource];
  const group = {};
  for (const text of ["A ", "A n", "A ne", "A new"])
    expect(
      paper.replace(paper.revision, { block, field: 0, caret: text.length }, text, group),
    ).toBe(true);
  const typed = [root, chapter].map((file) => file.replace("\\title{A}", "\\title{A new}"));
  for (let round = 0; round < 2; round++) {
    expect(files()).toEqual(typed);
    expect(session.current().source).toBe(f.read().editorSnapshot.source);
    expect(paper.history(false)).toBe(true);
    expect(files()).toEqual([root, chapter]);
    expect(paper.canUndo).toBe(false);
    expect(paper.history(true)).toBe(true);
  }
});

it("keeps the page layout when the title names a layout option", () => {
  const { source, session } = open("\\title{On }\\author{One}\\date{}");
  const { paper } = session;
  const { page } = paper;
  const block = titleAt(session);
  for (const word of ["geometry", "landscape", "twocolumn", "12pt"]) {
    const next = "On " + word;
    expect(paper.replace(paper.revision, { block, field: 0, caret: next.length }, next)).toBe(true);
    expect(paper.page).toEqual(page);
    const fresh = createScientexSession(session.source());
    expect(fresh.eligible).toBe(true);
    expect(fresh.paper.page).toEqual(page);
  }
  while (paper.history(false));
  expect(session.source()).toBe(source);
});

it("keeps a space typed at the end and can clear and retype the title", () => {
  const { source, session } = open("\\title{Word}\\author{One}\\date{}");
  const { paper } = session;
  const block = titleAt(session);
  expect(type(session, block, 0, 4, " ")).toBe(true);
  expect(words(session)).toEqual(["Word "]);
  expect(paper.replace(paper.revision, { block, field: 0, caret: 0 }, "")).toBe(true);
  expect(session.source()).toBe(source.replace("{Word}", "{}"));
  expect(words(session)).toEqual([""]);
  expect(type(session, block, 0, 0, "N")).toBe(true);
  expect(session.source()).toBe(source.replace("{Word}", "{N}"));
  expectFreshPage(session);
});

it.each([
  ["a note", "On \\textbf{bold} sets \\\\ of size\\thanks{Grant one.}\n  and more", "* Grant one."],
  ["a size and math", "{\\Large On \\textbf{bold} sets} \\\\ of size $n$\n  and more", "One"],
])("edits around formatting, a line break and %s without rewriting them", (_, title, line) => {
  const { source, session } = open(`\\title{${title}}\\author{One}\\date{}`);
  const block = titleAt(session);
  expect(blocks(session)[block]!.title).toContain(line);
  for (const word of ["On", "bold", "sets", "size", "more"]) {
    const field = words(session).findIndex((text) => text.includes(word));
    expect(field, word).toBeGreaterThanOrEqual(0);
    const caret = words(session)[field]!.indexOf(word) + word.length;
    expect(type(session, block, field, caret, "x"), word).toBe(true);
    const at = source.indexOf(word, source.indexOf("\\title{") + 7) + word.length;
    expect(session.source()).toBe(source.slice(0, at) + "x" + source.slice(at));
    expectFreshPage(session);
    expect(session.paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
  expect(blocks(session)[block]!.title).toContain(line);
});

it("escapes what LaTeX would read as a command", () => {
  const { source, session } = open("\\title{Cats dogs}\\author{One}\\date{}");
  const { paper } = session;
  const block = titleAt(session);
  for (const mark of ["&", "%", "#", "_", "{", "}", "\\"]) {
    const point = { block, field: 0, caret: 4 };
    expect(paper.replaceSelection!(paper.revision, point, point, mark), mark).toBe(true);
    expect(createScientexSession(session.source()).paper.length, mark).toBe(paper.length);
    expectFreshPage(session);
    expect(session.source().endsWith(source.slice(source.indexOf(" dogs")))).toBe(true);
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
});

it.each([
  ["\\title{A result}\\author{One}\\date{}", "\\maketitle"],
  ["\\author{One}\\date{}", "\\title{A result}\n\n\\maketitle"],
])("never loses the title to a formula it cannot print (%s)", (preamble, body) => {
  const { source, session } = open(preamble, body);
  const { paper } = session;
  const block = titleAt(session);
  const done = paper.typeText!(paper.revision, { block, field: 0, caret: 2 }, "$");
  if (!done) expect(session.source()).toBe(source);
  expect(blocks(session)[block]!.fields.length).toBeGreaterThan(0);
  expectFreshPage(session);
});

it("keeps body and title edits in one history with exact addresses", () => {
  const { source, session } = open("\\title{A result}\\author{One}\\date{}");
  const block = titleAt(session);
  const first = bodyAt(session, "First paragraph");
  const second = bodyAt(session, "Second paragraph");
  const seen = [source];
  const step = (index: number, text: string) => {
    expect(type(session, index, 0, 1, text)).toBe(true);
    seen.push(session.source());
  };
  step(first, "aa");
  step(block, "bbb");
  step(second, "c");
  step(block, "d");
  expectFreshPage(session);
  const last = seen.at(-1)!;
  while (session.paper.history(false)) expect(seen).toContain(session.source());
  expect(session.source()).toBe(source);
  while (session.paper.history(true)) expect(seen).toContain(session.source());
  expect(session.source()).toBe(last);
  expectFreshPage(session);
});

it("replaces inside the title but never across it, and keeps it on one line", () => {
  const { source, session } = open("\\title{A \\emph{new} result}\\author{One}\\date{}");
  const { paper } = session;
  const block = titleAt(session);
  const first = bodyAt(session, "First paragraph");
  const start = { block, field: 0, caret: 0 };
  const end = { block: first, field: 0, caret: 3 };
  expect(paper.replaceSelection!(paper.revision, start, end, "x")).toBe(false);
  expect(paper.replaceSelection!(paper.revision, start, start, "x\ny")).toBe(false);
  expect(paper.paste!(paper.revision, start, end, { plain: "x" })).toBe(false);
  expect(session.source()).toBe(source);
  expect(paper.paste!(paper.revision, start, start, { plain: "One\ntwo & three" })).toBe(true);
  expect(session.source()).toBe(source.replace("{A ", "{One two \\& threeA "));
});

it("inserts a block from the title into the body, and nothing inline into the title", () => {
  const { source, session } = open("\\title{A result}\\author{One}\\date{}");
  const { paper } = session;
  const point = { block: titleAt(session), field: 0, caret: 2 };
  expect(paper.command!(paper.revision, point, 2, { kind: "insertFootnote", text: "x" })).toBe(
    false,
  );
  expect(session.source()).toBe(source);
  for (const cmd of [
    { kind: "insertBlock", block: "contents" },
    { kind: "insertTable", rows: 2, columns: 2 },
  ] as const) {
    expect(paper.command!(paper.revision, point, 2, cmd)).toBe(true);
    const body = session.source().slice(source.indexOf("\\maketitle"));
    expect(session.source().startsWith(source.slice(0, source.indexOf("\\maketitle")))).toBe(true);
    expect(body).toMatch(/\\tableofcontents|\\begin\{tabular\}/u);
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
});

it("replaces a word in the title and the body as one step", () => {
  const { source, session } = open("\\title{A paragraph}\\author{One}\\date{}");
  const { paper } = session;
  const block = titleAt(session);
  const first = bodyAt(session, "First paragraph");
  expect(
    paper.replaceFields!(paper.revision, [
      { point: { block, field: 0, caret: 0 }, text: "A section" },
      { point: { block: first, field: 0, caret: 0 }, text: "First section." },
    ]),
  ).toBe(true);
  expect(session.source()).toBe(
    source.replace("A paragraph", "A section").replace("First paragraph", "First section"),
  );
  expectFreshPage(session);
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it.each([
  ["in the preamble", (title: string) => [title, "\\maketitle"]],
  ["in the body", (title: string) => ["", title + "\n\\maketitle"]],
])("types in a journal title declared %s and leaves its authors", (_, place) => {
  const [preamble, body] = place(
    "\\title[Short]{A journal result}\n\\author{Ada}\n\\affiliation{Lab}",
  );
  const { source, session } = open(preamble!, body, "revtex4-2");
  const block = titleAt(session);
  expect(words(session)).toEqual(["A journal result"]);
  expect(type(session, block, 0, 1, "n")).toBe(true);
  expect(session.source()).toBe(source.replace("{A journal", "{An journal"));
  expect(blocks(session)[block]!.title).toEqual(["An journal result", "Ada", "Lab"]);
  expectFreshPage(session);
});

it.each([
  [
    "a macro that makes the title",
    "\\newcommand{\\mine}{\\title{A result}}\\mine\\author{One}\\date{}",
  ],
  [
    "a command that adds words",
    "\\newcommand{\\sys}[1]{Foo#1}\\title{\\sys{X}: tool}\\author{One}\\date{}",
  ],
  ["a title that is only a macro", "\\newcommand{\\name}{X}\\title{\\name}\\author{One}\\date{}"],
])("does not offer typing for %s", (_, preamble) => {
  const { source, session } = open(preamble);
  for (const block of blocks(session)) if (block.title) expect(block.fields).toEqual([]);
  expect(session.source()).toBe(source);
});
