import {
  compileScientex,
  createHostedSession,
  createLatexEditorSourceSnapshot,
  createScientexSession,
} from "@scientfactory/scientex";
import { latexVisualLayoutProfile } from "../latexVisualLayout";
import { expect, it } from "vite-plus/test";

function article(preamble: string, body: string) {
  const source = [
    "\\documentclass{article}",
    preamble,
    "\\begin{document}",
    body,
    "Following text.",
    "\\end{document}",
  ].join("\n\n");
  const session = createScientexSession(source);
  const blocks = Array.from({ length: session.paper.length }, (_, j) => session.paper.block(j));
  return { source, session, blocks };
}

it("prints title declarations from the body once and preserves multiline authors and notes", () => {
  const { source, session, blocks } = article(
    "\\date{}",
    [
      "\\nocite{*}",
      "\\title{A result}",
      "\\author{One\\thanks{Grant \\emph{support}.} \\\\ \nFirst university \\\\ City}",
      "\\maketitle",
    ].join("\n\n"),
  );
  expect(blocks.filter((b) => b.title).map((b) => b.title)).toEqual([
    ["A result", "One*\nFirst university\nCity", "* Grant support."],
  ]);
  expect(blocks.slice(0, 3).every((b) => b.spacing && !b.fields.length)).toBe(true);
  expect(blocks.find((b) => b.title)?.titleNoteCount).toBe(1);
  expect(session.source()).toBe(source);
});

it.each([
  ["true", "One\nA\n\nTwo\nB"],
  ["false", "Three\n\nFour"],
])("only uses the active author declarations for a %s flag", (toggle, author) => {
  const { blocks, session, source } = article(
    [
      "\\title{A \\emph{result}}\\date{}",
      "\\newif\\ifalternate",
      "\\alternate" + toggle,
      "\\ifalternate",
      "\\author{\\href{https://example.com}{One}\\\\ A\\\\ % comment\n\\And Two\\\\ B}",
      "\\else",
      "\\author{Three\\and Four}",
      "\\fi",
    ].join("\n"),
    "\\maketitle",
  );
  expect(blocks[0]?.title).toEqual(["A result", author]);
  expect(session.source()).toBe(source);
});

it("edits keywords without replacing the generated label or separators", () => {
  const { source, session, blocks } = article("", "\\keywords{First \\and Second \\and Last}");
  const block = blocks.findIndex((b) => b.fields.some((f) => f.text === "Second"));
  expect(block).toBeGreaterThanOrEqual(0);
  expect(blocks[block]?.fields.map((f) => f.text)).toEqual(["First", "Second", "Last"]);
  expect(session.paper.replace(0, { block, field: 1, caret: 6 }, "Middle")).toBe(true);
  expect(session.source()).toBe(source.replace("Second", "Middle"));
});

it("uses the preprint package layout and lets explicit geometry override it", () => {
  const pre = "\\usepackage{arxiv}\\title{Result}\\author{A\\and B}\\date{}";
  const { blocks, source } = article(pre, "\\maketitle");
  expect(blocks[0]?.titleBand).toEqual({ label: "A Preprint", authors: true });
  expect(latexVisualLayoutProfile(source).marginLeftIn).toBe(1);
  const custom = article(pre + "\\geometry{left=1.5in}", "\\maketitle");
  expect(latexVisualLayoutProfile(custom.source).marginLeftIn).toBe(1.5);
  expect(latexVisualLayoutProfile(custom.source).marginRightIn).toBe(1);
});

it("renders bounded sample text without replacing the original command", () => {
  const { source, session, blocks } = article(
    "\\usepackage{lipsum}",
    "\\lipsum[1]\n\n\\lipsum[2] After.",
  );
  expect(blocks[0]!.display).toBe(false);
  expect(JSON.stringify(blocks[0]!.tree)).toContain("Lorem ipsum dolor");
  expect(JSON.stringify(blocks[1]!.tree)).toContain("Nam dui ligula");
  expect(blocks[1]!.fields.some((field) => field.text.includes("After."))).toBe(true);
  expect(session.source()).toBe(source);
  for (const value of ["\\lipsum[0]", "\\lipsum[1-150]", "\\lipsum[3][2]"]) {
    expect(JSON.stringify(article("\\usepackage{lipsum}", value).blocks[0])).not.toContain(
      "Lorem ipsum dolor",
    );
  }
});

it("preserves the caption and dimensions of a framed rule illustration", () => {
  const body =
    "\\begin{figure}\n\\centering\n\\fbox{\\rule[-.5cm]{4cm}{4cm} \\rule[-.5cm]{4cm}{0cm}}\n\\caption{An example.}\n\\label{fig:test}\n\\end{figure}";
  const { source, session, blocks } = article("", body);
  expect(blocks[0]!.figureLayout?.panels[0]?.framedRules?.width).toBeCloseTo(8 / 2.54);
  expect(blocks[0]!.fields[0]?.text).toBe("An example.");
  expect(session.source()).toBe(source);
});

function hostedTitle(source: string) {
  return createHostedSession(compileScientex(source), createLatexEditorSourceSnapshot(source), {
    reveal: () => {},
    write: () => ({ accepted: false, reason: "Read-only title" }),
  });
}

it("anchors author artwork to normalized names across linked author columns and notes", () => {
  const { blocks, source, session } = article(
    [
      "\\usepackage{arxiv}\\title{Report}\\date{}",
      "\\author{\\href{https://example.org}{\\includegraphics[scale=.06]{a_id.pdf}\\hspace{1mm}One}\\thanks{Grant}\\\\Lab\\And ",
      "\\href{https://example.org}{\\includegraphics[width=6pt]{b.pdf}Two}}",
    ].join("\n"),
    "\\maketitle",
  );
  expect(blocks[0]?.title).toEqual(["Report", "One*\nLab\n\nTwo", "* Grant"]);
  expect(blocks[0]?.titleArtworks).toEqual([
    { id: "title0", line: 1, offset: 0, gapInches: expect.closeTo(1 / 25.4, 6) },
    { id: "title1", line: 1, offset: 10, gapInches: 0 },
  ]);
  const hosted = hostedTitle(source);
  expect(hosted.artwork(0, "title0")).toMatchObject({
    kind: "image",
    path: "a_id.pdf",
    options: "scale=.06",
  });
  expect(hosted.artwork(0, "title1")).toMatchObject({
    kind: "image",
    path: "b.pdf",
    options: "width=6pt",
  });
  expect(session.source()).toBe(source);
});

it("never requests external or absolute title artwork", () => {
  const { session } = article(
    "\\title{Report}\\author{\\includegraphics{https://example.org/a.pdf}One\\and \\includegraphics{/tmp/a.pdf}Two}\\date{}",
    "\\maketitle",
  );
  expect(hostedTitle(session.source()).artwork(0, "title0")).toBeNull();
  expect(session.paper.block(0).titleArtworks).toBeUndefined();
});

function titleIn(documentClass: string, preamble: string, body = "") {
  const source = [
    "\\documentclass{" + documentClass + "}",
    preamble,
    "\\begin{document}",
    body,
    "\\maketitle",
    "Text.",
    "\\end{document}",
  ].join("\n");
  const session = createScientexSession(source);
  expect(session.source()).toBe(source);
  const blocks = Array.from({ length: session.paper.length }, (_, j) => session.paper.block(j));
  return blocks.find((block) => block.title)?.title;
}

it.each([
  [
    "every author, affiliation and contact line of a journal package",
    "article",
    "\\usepackage{jheppub}\\title{T}\\author[a]{Ada}\\author[b]{Bo}\\affiliation[a]{Lab}\\affiliation[b]{Inst}\\emailAdd{ada@example.org}\\abstract{We show $x$.}",
    "",
    ["T", "Ada[a]", "Bo[b]", "[a]Lab", "[b]Inst", "ada@example.org", "We show $x$."],
  ],
  [
    "the conference author line",
    "article",
    "\\usepackage{spconf}\\title{T}\\name{Ada, Bo}\\address{Lab}",
    "",
    ["T", "Ada, Bo", "Lab"],
  ],
  [
    "the older affiliation command",
    "revtex4",
    "",
    "\\title{T}\n\\author{Ada}\n\\address{Lab}\n\\author{Bo}\n\\address{Inst}",
    ["T", "Ada", "Lab", "Bo", "Inst"],
  ],
  [
    "a contact command inside an affiliation",
    "svjour3",
    "",
    "\\title{T}\n\\author{Ada}\n\\institute{Lab \\email{ada@example.org}}",
    ["T", "Ada", "Lab \\email{ada@example.org}"],
  ],
  [
    "a contact command the document defines",
    "revtex4-2",
    "\\newcommand{\\email}[1]{\\texttt{#1}}\\title{T}\\author{Ada \\email{ada@example.org}}",
    "",
    ["T", "Ada \\email{ada@example.org}"],
  ],
  [
    "a title beside a condition about something else",
    "revtex4-2",
    "\\ifpdf\\usepackage{graphicx}\\else\\usepackage{epsfig}\\fi\\title{T}\\author{Ada}\\affiliation{Lab}",
    "",
    ["T", "Ada", "Lab"],
  ],
  [
    "a title without its running form",
    "revtex4-2",
    "\\title[Short]{T}\\author{Ada}\\affiliation{Lab}",
    "",
    ["T", "Ada", "Lab"],
  ],
])("shows %s", (_, documentClass, preamble, body, lines) => {
  expect(titleIn(documentClass, preamble, body)).toEqual(lines);
});

it.each([
  ["an author only a macro declares", "\\title{T}\\newcommand{\\me}{\\author{Ada}}\\me"],
  ["an author under an undecided condition", "\\title{T}\\ifblind\\author{Ada}\\fi"],
  [
    "a flag an undecided condition may set",
    "\\newif\\ifa\\ifpdf\\atrue\\fi\\title{T}\\ifa\\author{Ada}\\else\\author{Bo}\\fi",
  ],
  ["a condition inside a field", "\\title{T\\ifdraft{} (draft)\\fi}\\author{Ada}"],
  ["an author line no known class prints", "\\title{T}\\name{Ada}"],
  ["an affiliation no known class prints", "\\title{T}\\author{Ada}\\affiliation{Lab}"],
  ["an affiliation on another line", "\\title{T}\\author{Ada}%\n  {Lab}"],
  ["arguments after the author's name", "\\title{T}\\author{Ada}{Lab}{ada@example.org}{}{}"],
  [
    "conference authors under an undecided condition",
    "\\usepackage{spconf}\\title{T}\\ifblind\\name{Anon}\\else\\name{Ada}\\fi\\address{Lab}",
  ],
])("keeps the source of a title with %s", (_, preamble) => {
  expect(titleIn("article", preamble)).toBeUndefined();
});

it("never points a title line at another block after an earlier paragraph splits", () => {
  const declarations = ["\\title{T}", "\\author{Ada}", "\\affiliation{Lab}"];
  const open = (lead: string) =>
    createScientexSession(
      [
        "\\documentclass{revtex4-2}",
        "\\begin{document}",
        lead,
        ...declarations,
        "\\maketitle",
        "",
        "Text.",
        "\\end{document}",
      ].join("\n"),
    );
  const targets = ({ paper, blockSource }: ReturnType<typeof open>) =>
    Array.from({ length: paper.length }, (_, j) => paper.block(j))
      .find((block) => block.title)!
      .titleTargets!.map((target) => target !== undefined && blockSource(target)?.source);
  expect(targets(open(""))).toEqual(declarations);
  const session = open("Hello there.\n");
  const at = { block: 0, field: 0, caret: 5 };
  expect(session.paper.transform!(session.paper.revision, at, 5, "split")).toBe(true);
  for (const [line, target] of targets(session).entries())
    expect([false, declarations[line]]).toContain(target);
});
