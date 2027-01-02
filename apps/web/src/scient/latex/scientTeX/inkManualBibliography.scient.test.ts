import { createScientexSession, type InkNode } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

const raw = String.raw;

function article(entries: string, preamble = "\\documentclass{article}") {
  return [
    preamble,
    "\\begin{document}",
    "See \\cite{one,two}.",
    "",
    "\\begin{thebibliography}{99}",
    entries,
    "\\end{thebibliography}",
    "\\end{document}",
  ].join("\n");
}

it("keeps manual labels, citations and editable entry positions in sync", () => {
  const source = article(
    "\\bibitem[Smith(2025)]{one} Smith.\\newblock Title.\n% \\bibitem{ignored}\nJournal.\n\\bibitem{two} Other.",
  );
  const session = createScientexSession(source);
  const p = session.paper;
  expect(p.block(1).listMarkers?.labels).toEqual(["[Smith(2025)]", "[1]"]);
  expect(JSON.stringify(p.block(0).tree)).toContain("[Smith(2025), 1]");
  const field = p.block(1).fields.findIndex((f) => f.text.includes("Journal."));
  expect(field).toBeGreaterThanOrEqual(0);
  const text = p.block(1).fields[field]!.text.replace("Journal.", "Science.");
  expect(p.replace(p.revision, { block: 1, field, caret: text.length }, text)).toBe(true);
  const changed = source.replace("Journal.", "Science.");
  expect(session.source()).toBe(changed);
  expect(p.block(1)).toEqual(createScientexSession(changed).paper.block(1));
  expect(p.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("never assigns a numeric citation to an unreadable custom label", () => {
  const source = article("\\bibitem[\\unknown{X}]{one} First.\n\\bibitem{two} Second.");
  const doc = createScientexSession(source);
  const list = doc.paper.block(1);
  expect(list.listMarkers?.labels).toEqual([raw`[⬚ \unknown{X}]`, "[1]"]);
  // Where it is cited, the unread label shows its key, never a number.
  expect(JSON.stringify(doc.paper.block(0).tree)).toContain("[one, 1]");
  expect(doc.source()).toBe(source);
});

it("reads accented author names with the same text tokens as the source reader", () => {
  const source = article(String.raw`\bibitem{one} {\AA}berg, {\O}ksendal and \k{a}.\newblock Title.
\bibitem{two} Second.`);
  const session = createScientexSession(source);
  const view = session.paper.block(1);
  expect(view.list).toBe("ordered");
  const tree = JSON.stringify(view.tree);
  for (const letter of ["Å", "Ø", "ą"]) expect(tree).toContain(letter);
  expect(session.source()).toBe(source);
});

it.each([
  ["", ["[Smith et\u00a0al., 2025]", "[Doe, 2020]"]],
  ["[numbers]", ["[1]", "[2]"]],
])("interprets pasted natbib metadata in %s mode", (options, markers) => {
  const source = article(
    "\\bibitem[Smith et~al.(2025)Smith, Jones, and Li]{one} First.\n\\bibitem[Doe(2020)]{two} Second.",
  ).replace("\\begin{document}", "\\usepackage" + options + "{natbib}\n\\begin{document}");
  const session = createScientexSession(source);
  expect(session.paper.block(1).listMarkers?.labels).toEqual(markers);
  expect(JSON.stringify(session.paper.block(0).tree)).toContain(
    markers.join(", ").replace("], [", ", "),
  );
  expect(session.source()).toBe(source);
});

/** The list's printed text, entry by entry. */
function printed(source: string) {
  const text = (node: InkNode): string => {
    if (node.kind === "symbol" || node.kind === "run") return node.text;
    if (node.kind === "row") return node.items.map(text).join("");
    throw new Error(`Unexpected bibliography content: ${node.kind}`);
  };
  const tree = createScientexSession(source).paper.block(1).tree;
  if (tree?.kind !== "row") throw new Error("Expected a bibliography list");
  return tree.items.map(text);
}

it.each([
  raw`\verb|\bibitem{ghost}|`,
  raw`\newcommand{\unused}{\bibitem{ghost}}`,
  raw`\iffalse\bibitem{ghost} Hidden\fi`,
  raw`\iftrue\else\bibitem{ghost} Hidden\fi`,
])("keeps stored and skipped items out of the reference count in %s", (example) => {
  const source = article(`\\bibitem{one} First ${example}\n\\bibitem{two} Second`);
  const { paper } = createScientexSession(source);
  expect(paper.block(1).listMarkers?.labels).toEqual(["[1]", "[2]"]);
  expect(JSON.stringify(paper.block(0).tree)).toContain("[1, 2]");
  expect(paper.block(1).fields.some((field) => field.text.includes("Hidden"))).toBe(false);
});

it("keeps uncertain item counts unresolved", () => {
  const source = article(
    raw`\bibitem{one} First \ifdefined\foo\bibitem{ghost}\fi\bibitem{two} Second`,
  );
  const { paper } = createScientexSession(source);
  expect(JSON.stringify(paper.block(0).tree)).toContain("[one, two]");
});

it("does not reinterpret private-use characters as escaped URL punctuation", () => {
  const name = "A\ue000B\ue001C";
  const source = article(
    "\\bibitem{one} " + name + "\n\\bibitem{two} \\url{https://example.com/a_b}",
  );
  expect(printed(source)).toEqual([name, "https://example.com/a_b"]);
});

it.each([
  ["keys with spaces, an empty key", raw`\bibitem{Smith 2020} A.\bibitem{} B.`, "", ["[1]", "[2]"]],
  [
    "layout before the first entry",
    raw`\itemsep=2pt\setlength{\parskip}{0pt plus .3ex}\bibitem{one} A.`,
    "",
    ["[1]"],
  ],
  [
    "a class that numbers its entries",
    raw`\bibitem[Doe(2020)Doe]{one} A.\bibitem{two} B.`,
    raw`\documentclass{revtex4-2}`,
    ["[1]", "[2]"],
  ],
  [
    "entries after a counter change",
    raw`\bibitem{one} A.\setcounter{enumiv}{9}\bibitem{two} B.\skipnum\bibitem{three} C.`,
    raw`\documentclass{article}\newcommand{\skipnum}{\addtocounter{enumiv}{2}}`,
    ["[1]", "[10]", "[⬚]"],
  ],
  [
    "a label style of the document",
    raw`\bibitem{one} A.`,
    raw`\documentclass{article}\makeatletter\renewcommand{\@biblabel}[1]{#1.}\makeatother`,
    ["1."],
  ],
  [
    "\\citeauthoryear",
    raw`\bibitem[\protect\citeauthoryear{Doe, Roe \& Poe}{Doe et~al.}{2020}]{one} A.`,
    raw`\documentclass{article}\usepackage{natbib}`,
    ["[Doe et\u00a0al., 2020]"],
  ],
])("labels %s as LaTeX does", (_, entries, preamble, labels) => {
  const source = article(entries, preamble || undefined);
  const session = createScientexSession(source);
  expect(session.paper.block(1).listMarkers?.labels).toEqual(labels);
  expect(session.source()).toBe(source);
});

it("keeps the whole list as source when an entry or a definition before it is unreadable", () => {
  for (const entries of [
    raw`\bibitem{one} A.\bibitem\key B.\bibitem{two} C.`,
    raw`\renewcommand{\emph}[1]{X}\bibitem{one} \emph{A}.`,
  ]) {
    const { paper } = createScientexSession(article(entries));
    expect(paper.block(1).protectedBlock).toBeDefined();
    expect(JSON.stringify(paper.block(0).tree)).toContain("[one, two]");
  }
});

it.each([
  [
    "document macros with the words they add",
    raw`\arxiv{2001.1}, \pair{A}{B}`,
    raw`\documentclass{article}\newcommand{\arxiv}[1]{arXiv:\textbf{#1}}\newcommand{\pair}[2]{#2 by #1}`,
    "B by A",
  ],
  [
    "journal names of an astronomy class",
    raw`\mnras, 1; \apjl, 2`,
    raw`\documentclass{aastex63}`,
    raw`MNRAS, 1; ⬚ \apjl, 2`,
  ],
  [
    "quotation marks without the spaces that end their names",
    raw`\lq a\rq b, \lq{}c\rq{} d, \lq e\rq\ f`,
    "",
    "\u2018a\u2019b, \u2018c\u2019 d, \u2018e\u2019 f",
  ],
  ["the same names as unknown elsewhere", raw`\mnras, 1`, "", raw`⬚ \mnras, 1`],
  ["a literal address", raw`\url{http://a.b/c_d%20e#f}`, "", "http://a.b/c_d%20e#f"],
  [
    "an unknown command beside known text",
    raw`Known \mystery{X} text`,
    "",
    raw`Known ⬚ \mystery{X} text`,
  ],
  ["an unbalanced entry", raw`Broken {\bf text`, "", raw`⬚ Broken {\bf text`],
])("prints %s", (_, entry, preamble, text) => {
  const source = article(
    raw`\bibitem{one} ${entry}` + "\n\\bibitem{two} Next.",
    preamble || undefined,
  );
  const [first, second] = printed(source);
  expect(first).toContain(text);
  expect(second).toBe("Next.");
});

it("edits around addresses, carried fonts and unknown commands without touching them", () => {
  const source = article(
    raw`\bibitem{one} Alpha, \url{http://a.b/c_d%20e}, \mystery{X}, \it Beta.
\bibitem{two} Gamma {\bf 12}, \^{oh} Delta, \lq Eps\rq Zeta.`,
  );
  const session = createScientexSession(source);
  const p = session.paper;
  for (const word of ["Alpha", "Beta", "Gamma", "12", "Delta", "Eps", "Zeta"]) {
    const field = p.block(1).fields.findIndex((f) => f.text.includes(word));
    const text = p.block(1).fields[field]!.text.replace(word, word + "x");
    expect(p.replace(p.revision, { block: 1, field, caret: text.length }, text)).toBe(true);
    const changed = source.replace(word, word + "x");
    expect(session.source()).toBe(changed);
    expect(p.block(1)).toEqual(createScientexSession(changed).paper.block(1));
    expect(p.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
});
