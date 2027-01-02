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
  [
    "front matter the body includes",
    "\\documentclass{elsarticle}\n\\begin{document}\n\\input{chapter}\n\nBody.\n\\end{document}",
    "\\begin{frontmatter}\n\\title{A}\n\\author{One}\n\\end{frontmatter}\n",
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

const elsevier = [
  "\\begin{frontmatter}",
  "\\title{A result}",
  "\\author[1]{Ada}",
  "\\affiliation[1]{organization={Lab}}",
  "",
  "Dated words.",
  "",
  "\\begin{abstract}",
  "Abstract words.",
  "\\end{abstract}",
  "\\end{frontmatter}",
].join("\n");

it("inserts a table requested on the title after the complete front matter", () => {
  const { source, session } = open("", elsevier, "elsarticle");
  const { paper } = session;
  const point = { block: titleAt(session), field: 0, caret: 2 };
  expect(
    paper.command!(paper.revision, point, 2, { kind: "insertTable", rows: 2, columns: 2 }),
  ).toBe(true);
  const result = session.source();
  expect(result).toContain(elsevier);
  expect(result.indexOf("\\begin{tabular}")).toBeGreaterThan(result.indexOf("\\end{frontmatter}"));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("gives each part of Elsevier's front matter its own place, and types in them", () => {
  const { source, session } = open("", elsevier, "elsarticle");
  for (let i = 0; i < session.paper.length; i++) {
    const { from, to, source: text } = session.blockSource(i)!;
    expect(source.slice(from, to)).toBe(text);
  }
  expect(words(session)).toEqual(["A result"]);
  expect(blocks(session)[titleAt(session)]!.title!.slice(0, 2)).toEqual(["A result", "Ada[1]"]);
  expect(titleAt(session)).toBeLessThan(bodyAt(session, "Abstract words"));

  expect(type(session, titleAt(session), 0, 1, "n old")).toBe(true);
  expect(type(session, bodyAt(session, "Abstract words"), 0, 0, "New ")).toBe(true);
  expect(type(session, bodyAt(session, "First paragraph"), 0, 0, "The ")).toBe(true);
  expect(session.source()).toBe(
    source
      .replace("{A result}", "{An old result}")
      .replace("Abstract words", "New Abstract words")
      .replace("First paragraph", "The First paragraph"),
  );
  expectFreshPage(session);
  while (session.paper.canUndo) expect(session.paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expectFreshPage(session);
});

it("never removes one end of the front matter without the other", () => {
  const { source, session } = open("", "Before.\n\n" + elsevier, "elsarticle");
  const { paper } = session;
  const at = (text: string) => ({ block: bodyAt(session, text), field: 0, caret: 2 });
  for (const [from, to] of [
    [at("Before"), at("Dated words")],
    [at("Dated words"), at("First paragraph")],
  ] as const) {
    expect(paper.replaceSelection!(paper.revision, from, to, "")).toBe(false);
    expect(paper.paste!(paper.revision, from, to, { plain: "x\n\ny" })).toBe(false);
    expect(session.source()).toBe(source);
  }
});

it.each([
  ["an unlisted class", "\\title{A result}\n\\author{Ada}\n\\institute{Lab}", "", "unlisted"],
  [
    "authors with more than one argument",
    "\\title{A result}\n\\author{Ada}{Lab}",
    "",
    "lipics-v2021",
  ],
  [
    "a starred title and affiliation",
    "\\title*{A result}\n\\author{Ada}\n\\affil*[1]{Lab}",
    "",
    "sn-jnl",
  ],
  [
    "a repeated title",
    "\\title{Old}\n\\title{A result}\n\\author{Ada}\n\\institute{Lab}",
    "",
    "llncs",
  ],
  [
    "a disabled template",
    "\\iffalse\n\\title{Template}\n\\author{Someone}\n\\fi\n\\title{A result}\n\\author{Ada}\n\\affiliation{Lab}",
    "",
    "revtex4-2",
  ],
  [
    "a macro named like a condition",
    "\\def\\ifb{fb}\n\\title{A result}\n\\author{Ada}\n\\affiliation{Lab}",
    "",
    "revtex4-2",
  ],
  [
    "an abstract before the title prints",
    "",
    "\\title{A result}\n\n\\author{Ada}\n\n\\institute{Lab}\n\n\\begin{abstract}\nAbstract words.\n\\end{abstract}\n\n",
    "unlisted",
  ],
])("shows and edits a title beside %s", (_, preamble, body, documentClass) => {
  const { source, session } = open(preamble, body + "\\maketitle", documentClass);
  const block = titleAt(session);
  const { title } = blocks(session)[block]!;
  expect(title![0]).toBe("A result");
  expect(title!.join(" ")).toContain("Ada");
  expect(title!.join(" ")).toContain("Lab");
  expect(title!.join(" ")).not.toMatch(/Old|Template|Someone/u);
  const abstract = bodyAt(session, "Abstract words");
  if (abstract >= 0) expect(block).toBeLessThan(abstract);

  expect(type(session, block, 0, 1, "n old")).toBe(true);
  expect(session.source()).toBe(source.replace("{A result}", "{An old result}"));
  expectFreshPage(session);
  expect(session.paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it.each([
  [
    "an undecided author",
    "\\title{A result}\n\\ifnum\\mode=1\\author{Ada}\\else\\author{Anon}\\fi",
  ],
  ["an undecided title", "\\ifnum\\mode=1\\title{A result}\\else\\title{Other}\\fi\n\\author{Ada}"],
  ["a class that redefines the title", "\\renewcommand{\\title}[1]{}\n\\title{A result}"],
])("keeps the source of a title with %s", (_, preamble) => {
  const { source, session } = open(preamble, "\\maketitle", "unlisted");
  expect(titleAt(session)).toBe(-1);
  expect(session.source()).toBe(source);
});

const flag = "\\newif\\ifblind\n";
const either = "\\ifblind\\author{Anon}\\else\\author{Secret}\\fi";

it("keeps uncertain author choices out of the page, including indirect changes to a flag", () => {
  for (const setup of [
    flag + "\\usepackage[blind]{venue}",
    flag + "\\RequirePackage[blind]{venue}",
    "\\newcommand{\\loadcfg}{\\input{cfg}}" + flag + "\\loadcfg",
    "\\AtBeginDocument{\\input{cfg}}" + flag + "\\begin{document}",
    flag + "\\def\\f{d}\\csname blin\\f true\\endcsname",
    flag + "\\setmode[blind]",
    flag + "\\setmode{blind=true}",
    flag + "\\usepackage{local}\\anonymous",
  ]) {
    const source =
      "\\documentclass{article}\n\\title{Title}\n" +
      setup +
      "\n" +
      (setup.includes("\\begin{document}") ? "" : "\\begin{document}\n") +
      either +
      "\n\\maketitle\n\\end{document}";
    const session = createScientexSession(source);
    expect(JSON.stringify(blocks(session)), setup).not.toContain("Secret");
    expect(session.source()).toBe(source);
  }
});

it("never prints a declaration the document consumes or replaces", () => {
  for (const declarations of [
    "\\def\\gob#1#2{}\\author{Anon}\\gob\\author{Secret}",
    "\\long\\def\\hide#1\\endhide{}\\author{Anon}\\hide\\author{Secret}\\endhide",
    "\\author{Secret}\\makeatletter\\renewcommand{\\@author}{Anon}\\makeatother",
    "\\author{Secret}\\makeatletter\\gdef\\@maketitle{Anon}\\makeatother",
    "\\renewcommand{\\thanks}[1]{}\\author{Anon\\thanks{Secret grant}}",
    "\\renewcommand{\\textbf}[1]{}\\author{Anon\\textbf{Secret}}",
  ]) {
    const { session, source } = open("\\title{Test}" + declarations);
    expect(JSON.stringify(blocks(session)), declarations).not.toContain("Secret");
    expect(session.source()).toBe(source);
  }
});

it("prints title notes before author notes in either declaration order", () => {
  for (const contents of [
    "\\title{Result\\thanks{Grant}}\\author{Ada\\thanks{Lab}}",
    "\\author{Ada\\thanks{Lab}}\\title{Result\\thanks{Grant}}",
  ]) {
    const { session } = open(contents + "\\date{}");
    const at = titleAt(session);
    expect(blocks(session)[at]?.title).toEqual(["Result*", "Ada**", "* Grant", "** Lab"]);
    expect(type(session, at, 0, 6, "s")).toBe(true);
    expectFreshPage(session);
  }
});

it("keeps the title editable in anonymous submissions without exposing authors or affiliations", () => {
  for (const setup of [
    "\\documentclass[anonymous,review]{acmart}",
    "\\documentclass{article}\\usepackage[review]{acl}",
    "\\documentclass{article}\\usepackage{neurips_2026}",
    "\\documentclass{article}\\usepackage{iclr2026_conference}",
    "\\documentclass{article}\\usepackage[review]{cvpr}",
  ]) {
    const source =
      setup +
      "\n\\title{Title}\n\\begin{document}\n\\author{Secret\\thanks{Hidden}}\n\\maketitle\n\\end{document}";
    const session = createScientexSession(source);
    const at = titleAt(session);
    expect(at, setup).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(blocks(session)), setup).not.toMatch(/Secret|Hidden/u);
    expect(type(session, at, 0, 0, "New ")).toBe(true);
    expect(session.source()).toBe(source.replace("{Title}", "{New Title}"));
    expectFreshPage(session);
    expect(session.paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
  const { session } = open("\\usepackage[final]{neurips_2026}\\title{Public}\\author{Ada}");
  expect(blocks(session)[titleAt(session)]?.title).toContain("Ada");
});

it.each([
  ["a macro sets", "\\newcommand{\\anonymize}{\\blindtrue}\\anonymize"],
  ["a macro without braces sets", "\\newcommand{\\anonymize}\\blindtrue\\anonymize"],
  ["a copied name sets", "\\let\\anonymize=\\blindtrue\\anonymize"],
  ["a copy replaces", "\\let\\ifblind\\iftrue"],
  ["a macro copies", "\\def\\anonymize{\\let\\ifblind\\iftrue}\\anonymize"],
  ["a hook sets", "\\AtBeginDocument{\\blindtrue}"],
  ["a hook without braces sets", "\\AtBeginDocument\\blindtrue"],
  ["a file test sets", "\\IfFileExists{anon.cfg}{\\blindtrue}{}"],
  ["an argument test sets", "\\ifthenelse{\\equal{\\jobname}{anon}}{\\blindtrue}{}"],
  ["a built name sets", "\\csname blindtrue\\endcsname"],
  ["a partly built name sets", "\\csname blind\\mode\\endcsname"],
  ["a boolean sets", "\\setbool{blind}{true}"],
  ["a boolean command sets", "\\booltrue{blind}"],
  ["a macro given its name sets", "\\def\\on#1{\\csname #1true\\endcsname}\\on{blind}"],
  ["an unknown condition sets", "\\ifdefined\\anon\\blindtrue\\fi"],
  ["a file that is not read may set", "\\input{settings}"],
  ["a group sets for itself", "\\begingroup\\blindtrue\\endgroup"],
  ["discarded text sets", "\\excludecomment{private}\\begin{private}\\blindtrue\\end{private}"],
])("never chooses an author by a flag that %s", (_, change) => {
  for (const preamble of [
    flag + change + "\\title{T}" + either,
    // A change written before the flag can still run after it.
    change.replace(/\\anonymize$/u, "") + "\\blindfalse\n" + flag + change + "\\title{T}" + either,
  ]) {
    const { source, session } = open(preamble);
    expect(titleAt(session)).toBe(-1);
    expect(session.source()).toBe(source);
  }
});

it.each([
  ["\\unless\\ifblind\\author{Secret}\\else\\author{Anon}\\fi"],
  ["\\ifdefined\\blind\\name{Anon}\\else\\name{Secret}\\fi"],
  ["\\ifthenelse{\\boolean{blind}}{\\name{Anon}}{\\name{Secret}}"],
  ["\\ifblind\\begin{private}\\else\\end{private}\\author{Secret}\\fi\\author{Anon}"],
])("never chooses an author by a condition it does not decide (%s)", (authors) => {
  const { source, session } = open(flag + "\\title{T}" + authors, "\\maketitle", "unlisted");
  expect(titleAt(session)).toBe(-1);
  expect(session.source()).toBe(source);
});

it.each([
  ["excluded", "\\usepackage{comment}\\excludecomment{private}", "private"],
  ["collected", "\\usepackage{environ}\\NewEnviron{private}{}", "private"],
  ["boxed", "\\newenvironment{private}{\\setbox0\\vbox\\bgroup}{\\egroup}", "private"],
  ["unknown", "\\usepackage{local}", "private"],
  ["redefined", "\\usepackage{comment}\\excludecomment{titlepage}", "titlepage"],
])("never shows or edits what stands in an %s environment", (_, declaration, name) => {
  const hidden = `\\begin{${name}}\n\\author{Secret}\\title{Old}\n\\end{${name}}`;
  for (const [preamble, body] of [
    [declaration + "\\title{T}\\author{Anon}\n" + hidden, "\\maketitle"],
    [declaration + "\\title{T}\\author{Anon}", hidden + "\n\n\\maketitle"],
  ] as const) {
    const { source, session } = open(preamble, body);
    expect(titleAt(session)).toBe(-1);
    expect(session.source()).toBe(source);
  }
});

it.each([
  ["set plainly", flag + "\\blindtrue"],
  ["set twice", flag + "\\blindfalse\n\\blindtrue"],
  ["set by another flag", flag + "\\newif\\ifreview\\reviewtrue\\ifreview\\blindtrue\\fi"],
  ["set after a file", flag + "\\input{macros}\n\\blindtrue"],
  ["set globally between catcodes", flag + "\\makeatletter\\global\\blindtrue\\makeatother"],
  ["read in a macro", flag + "\\blindtrue\\newcommand{\\who}{\\ifblind we\\else I\\fi}"],
  ["named like a package", "\\usepackage{blind}\n" + flag + "\\blindtrue"],
  ["changed only in a comment", flag + "\\blindtrue % \\AtBeginDocument{\\blindfalse}\n"],
  ["changed only in a skipped branch", flag + "\\blindtrue\\iffalse\\setbool{blind}{false}\\fi"],
  ["beside an unrelated condition", flag + "\\blindtrue\\ifdefined\\x\\def\\y{z}\\fi"],
])("edits the title of a document whose flag is %s", (_, preamble) => {
  const { source, session } = open(
    preamble + "\\title{A blind result}" + either + "\\date{}",
    "\\maketitle",
  );
  const block = titleAt(session);
  expect(blocks(session)[block]!.title).toEqual(["A blind result", "Anon"]);
  expect(type(session, block, 0, 1, "n old")).toBe(true);
  expect(session.source()).toBe(source.replace("{A blind", "{An old blind"));
  expectFreshPage(session);
});
