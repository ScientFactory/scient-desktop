import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

const table = (row: string, before = "") =>
  `\\begin{table}\n\\centering${before}\n\\begin{tabular}{lrc}\n\\hline\n${row} \\\\\n\\hline\nLast & 2 & z \\\\\n\\end{tabular}\n\\end{table}`;
const captioned = (caption: string) => table("A & 1 & y", `\n\\caption{${caption}}`);
const figure = (caption: string) =>
  `\\begin{figure}\n\\includegraphics{a.png}\n\\caption{${caption}}\n\\end{figure}`;

function open(body: string, eol = "\n", type = "article") {
  const source =
    `\\documentclass{${type}}\n\\usepackage{booktabs,multirow,longtable,graphicx}\n\\begin{document}\n${body}\n\\end{document}`.replaceAll(
      "\n",
      eol,
    );
  const session = createScientexSession(source);
  const { paper } = session;
  const point = (word: string) => {
    for (let block = 0; block < paper.length; block++) {
      const fields = paper.block(block).fields;
      const field = fields.findIndex((f) => f.text.includes(word));
      if (field >= 0) return { block, field, caret: fields[field]!.text.indexOf(word) };
    }
    throw new Error("No field shows " + word);
  };
  // One replacement per key, as the page sends them.
  const keys = (at: ReturnType<typeof point>, text: string) => {
    let { caret } = at;
    for (const key of text) {
      const old = paper.block(at.block).fields[at.field]!.text;
      const next = old.slice(0, caret) + key + old.slice(caret);
      expect(paper.replace(paper.revision, { ...at, caret: ++caret }, next), key).toBe(true);
      expect(paper.block(at.block).fields[at.field]!.text).toBe(next);
    }
    return { ...at, caret };
  };
  const after = (word: string) => {
    const at = point(word);
    return { ...at, caret: at.caret + word.length };
  };
  return { source, session, paper, point, after, keys };
}

it.each([
  [
    "bibliography entry",
    "\\begin{thebibliography}{9}\n\\bibitem{k} Target\n\\end{thebibliography}",
  ],
  [
    "minipage table",
    "\\begin{minipage}{5cm}\n\\begin{tabular}{ll}\nTarget & b\n\\end{tabular}\n\\end{minipage}",
  ],
  [
    "boxed table",
    "\\begin{tcolorbox}\n\\begin{tabular}{ll}\nTarget & b\n\\end{tabular}\n\\end{tcolorbox}",
  ],
  ["padded cell", table("Target & 1 & y")],
  ["cell without padding", table("Target&1&y")],
  ["last cell", table("A & 1 & Target")],
  ["cell that ends on another line", table("Target\n  & 1 & y")],
  ["cell after a rule", table("A & 1 & y \\\\ \\hline\nTarget & 1 & y")],
  ["cell under a partial rule", table("A & 1 & y \\\\ \\cmidrule{1-2}\nTarget & 1 & y")],
  ["cell across columns", table("\\multicolumn{2}{c}{Target} & y")],
  ["cell across rows", table("\\multirow{2}{*}{Target} & 1 & y")],
  ["cell after a formula", table("$x$ Target & 1 & y")],
  ["cell after bold text", table("\\textbf{No} Target & 1 & y")],
  ["cell after a citation", table("\\cite{k} Target & 1 & y")],
  ["middle of a cell", table("Target one & 1 & y")],
  ["cell before a formula", table("Target $x$ & 1 & y")],
  ["cell before a citation", table("Target \\cite{k} & 1 & y")],
  [
    "long table",
    "\\begin{longtable}{ll}\nH & I \\\\\n\\endhead\nTarget & b \\\\\n\\end{longtable}",
  ],
  ["table caption", captioned("Plain Target")],
  ["table caption on its own line", captioned("\n  Plain Target\n")],
  ["middle of a table caption", captioned("Plain Target one")],
  ["table caption before a citation", captioned("Plain Target \\cite{k}")],
  ["table caption with a label", captioned("Plain Target\\label{t}")],
  ["figure caption", figure("Plain Target")],
  ["figure caption before a line break", figure("Plain Target\n")],
])("types a space and a word in a %s, key by key, and takes each key back", (_name, body) => {
  for (const eol of ["\n", "\r\n"]) {
    const f = open(body, eol);
    f.keys(f.after("Target"), " word");
    const typed = f.source.replace("Target", "Target word");
    expect(f.session.source()).toBe(typed);
    for (const text of [" wor", " wo", " w", " ", ""]) {
      expect(f.paper.history(false)).toBe(true);
      expect(f.session.source()).toBe(f.source.replace("Target", "Target" + text));
    }
    for (let i = 0; i < 5; i++) expect(f.paper.history(true)).toBe(true);
    expect(f.session.source()).toBe(typed);
  }
});

it("types in a table on a slide", () => {
  const f = open(
    "\\begin{frame}\n\\begin{tabular}{ll}\nTarget & b \\\\\nc & d\n\\end{tabular}\n\\end{frame}",
    "\n",
    "beamer",
  );
  f.keys(f.after("Target"), " word");
  expect(f.session.source()).toBe(f.source.replace("Target", "Target word"));
});

it("leaves the table's own padding out of the text", () => {
  const f = open(table("Target    & 1 & y"));
  expect(f.paper.block(0).fields[0]!.text).toBe("Target");
  f.keys(f.after("Target"), " ");
  expect(f.paper.block(0).fields[0]!.text).toBe("Target ");
  // Deleting the space must not take in the padding in its place.
  const at = { block: 0, field: 0, caret: 6 };
  expect(f.paper.replace(f.paper.revision, at, "Target")).toBe(true);
  expect(f.paper.block(0).fields[0]!.text).toBe("Target");
  expect(f.session.source()).toBe(f.source);
});

it("types before the first word and in an empty cell", () => {
  const f = open(table("Target &  & y"));
  const start = f.keys(f.point("Target"), " ");
  f.keys({ ...start, caret: 0 }, "New");
  expect(f.session.source()).toBe(f.source.replace("Target", "New Target"));
  f.keys({ block: 0, field: 1, caret: 0 }, " a b");
  expect(f.paper.block(0).fields[1]!.text).toBe(" a b");
  for (let i = 0; i < 8; i++) expect(f.paper.history(false)).toBe(true);
  expect(f.session.source()).toBe(f.source);
});

it("keeps a space while other cells and the caption change", () => {
  const f = open(table("First & Target & y", "\n\\caption{Plain}"));
  f.keys(f.after("Plain"), " ");
  f.keys(f.after("Target"), " ");
  f.keys(f.after("First"), " cell");
  f.keys(f.after("Last"), " ");
  f.keys(f.after("Target "), "word");
  f.keys(f.after("Plain "), "text");
  expect(f.session.source()).toBe(
    f.source
      .replace("First", "First cell")
      .replace("Target", "Target word")
      .replace("Plain", "Plain text")
      .replace("Last", "Last "),
  );
  const typed = f.session.source();
  let steps = 0;
  while (f.paper.history(false)) steps++;
  expect(steps).toBe(16);
  expect(f.session.source()).toBe(f.source);
  while (f.paper.history(true)) steps--;
  expect(steps).toBe(0);
  expect(f.session.source()).toBe(typed);
});

it("edits a cell whose source holds several spaces or a line break", () => {
  const f = open(table("Two  spaces & 1 & a\n  Target"));
  f.keys(f.after("spaces"), " more");
  expect(f.session.source()).toBe(f.source.replace("spaces", "spaces more"));
  f.keys(f.after("Target"), " word");
  expect(f.session.source()).toContain("a\n  Target word \\\\");
});
