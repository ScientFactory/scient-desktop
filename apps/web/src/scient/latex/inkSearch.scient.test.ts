import { createSearch } from "@scientfactory/ink/ink/search";
import { createScientexSession } from "@scientfactory/scientex";
import { describe, expect, it } from "vite-plus/test";

function open(body: string) {
  const session = createScientexSession(
    `\\documentclass{article}\n\\usepackage{amsmath,amsthm,hyperref,xcolor,tcolorbox}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n${body}\n\\end{document}\n`,
  );
  const { paper } = session;
  const search = createSearch();
  const find = (query: string, options?: { caseSensitive?: boolean; wholeWord?: boolean }) => {
    search.configure(query, options);
    search.refresh(paper, false);
    return search.total;
  };
  /** The highlighted text of each block, one entry per field. */
  const marked = () =>
    Array.from({ length: paper.length }, (_, i) =>
      search.matchesInBlock(i).map((m) => paper.block(i).fields[m.field]!.text.slice(m.from, m.to)),
    ).flat();
  const replace = (text: string, all: boolean) => {
    const updates = search.replacements(paper, text, all);
    return updates.length > 0 && paper.replaceFields!(paper.revision, updates);
  };
  return { session, paper, search, find, marked, replace };
}

describe("phrases a reader sees as continuous", () => {
  it.each([
    ["a style", "Alpha \\emph{beta} gamma", "alpha beta gamma", ["Alpha ", "beta", " gamma"]],
    ["nested styles", "a \\emph{b \\textbf{c} d} e", "b c d e", ["b ", "c", " d", " e"]],
    ["a style inside a word", "Al\\textbf{ph}a", "alpha", ["Al", "ph", "a"]],
    ["color and size", "x \\textcolor{red}{red} {\\small tiny}", "red tiny", ["red", " ", "tiny"]],
    ["a link", "see \\href{http://a.b}{the site} now", "the site now", ["the site", " now"]],
    ["a wrapped line", "one two\nthree four", "two three", ["two", "three"]],
    ["an indented line", "one two \n   three four", "two three", ["two ", "   three"]],
    ["a comment", "one % note\ntwo", "one two", ["one ", "two"]],
    ["a tie and a thin space", "Fig~two\\,cm", "fig two cm", ["Fig", "two", "cm"]],
    ["a line break", "first \\\\ second", "first second", ["first ", " second"]],
    ["an accent", 'a na\\"ive idea', "naïve", ["na", "ve"]],
    ["an escaped sign", "AT\\&T", "at&t", ["AT", "T"]],
    ["an invisible label", "left\\label{x} right", "left right", ["left", " right"]],
    ["Hebrew with English", "שלום \\emph{beta} עולם", "שלום beta עולם", ["שלום ", "beta", " עולם"]],
    ["a heading", "\\section{A \\emph{b}\nc}", "a b c", ["A ", "b", "c"]],
    [
      "a list item",
      "\\begin{itemize}\n\\item one \\emph{two}\n\\end{itemize}",
      "one two",
      ["one ", "two"],
    ],
    ["a theorem", "\\begin{theorem}One\ntwo\\end{theorem}", "one two", ["One", "two"]],
    [
      "a table caption",
      "\\begin{table}\\caption{Cap \\emph{it}}\\begin{tabular}{l}a\\end{tabular}\\end{table}",
      "cap it",
      ["Cap ", "it"],
    ],
    ["a box", "\\begin{tcolorbox}a \\emph{b}\\end{tcolorbox}", "a b", ["a ", "b"]],
    ["a note", "x\\footnote{n \\emph{m}} y", "n m", ["n ", "m"]],
  ])("finds one across %s", (_, body, query, fields) => {
    const { find, marked } = open(body);
    expect(find(query)).toBe(1);
    expect(marked()).toEqual(fields);
  });
});

describe("text that is not continuous", () => {
  it.each([
    ["a formula", "before $x$ after", "before after"],
    ["a formula's own text", "if $x$", "if x"],
    ["a reference", "see \\ref{x} there", "see ? there"],
    ["a citation", "see \\cite{x} there", "see [x] there"],
    ["a note's mark", "left\\footnote{note} right", "left right"],
    ["a note's text", "left\\footnote{note} right", "leftnote"],
    ["protected source", "left \\unknown{foo} right", "left \u2b1a right"],
    ["table cells", "\\begin{tabular}{ll}a & b\\\\ c & d\\end{tabular}", "ab"],
    ["list items", "\\begin{itemize}\n\\item one\n\\item two\n\\end{itemize}", "onetwo"],
    ["an item's paragraphs", "\\begin{itemize}\n\\item one\n\n two\n\\end{itemize}", "onetwo"],
    [
      "nested items",
      "\\begin{itemize}\\item a\\begin{itemize}\\item b\\end{itemize}\\end{itemize}",
      "ab",
    ],
    ["theorem paragraphs", "\\begin{theorem}one\n\ntwo\\end{theorem}", "one two"],
    ["code lines", "\\begin{verbatim}\none\ntwo\n\\end{verbatim}", "onetwo"],
    ["paragraphs", "one\n\ntwo", "one two"],
  ])("does not match across %s", (_, body, query) => {
    expect(open(body).find(query)).toBe(0);
  });
});

it("still finds text in formulas, cells, code and descriptions", () => {
  const body =
    "$foo+1$\n\n\\begin{tabular}{l}foo\\end{tabular}\n\n\\begin{verbatim}\nfoo\n\\end{verbatim}\n\n\\begin{description}\\item[foo] foo\\end{description}";
  expect(open(body).find("foo")).toBe(5);
});

it("counts text in columns once", () => {
  const { find } = open(
    "\\begin{minipage}{.4\\textwidth}one \\emph{two}\\end{minipage}\\hfill\\begin{minipage}{.4\\textwidth}two\\end{minipage}",
  );
  expect(find("two")).toBe(2);
  expect(find("one two")).toBe(1);
});

it("folds case, and reads a whole word across its styles and accents", () => {
  const { find } = open('Al\\textbf{ph}a na\\"ive ΣΑΣ שָׁלוֹם');
  expect(find("ALPHA")).toBe(1);
  expect(find("ALPHA", { caseSensitive: true })).toBe(0);
  expect(find("σας")).toBe(1);
  expect(find("alpha", { wholeWord: true })).toBe(1);
  expect(find("ph", { wholeWord: true })).toBe(0);
  expect(find("na", { wholeWord: true })).toBe(0);
  expect(find("שָׁלוֹם", { wholeWord: true })).toBe(1);
  expect(find("ש", { wholeWord: true })).toBe(0);
});

it("keeps typed spaces and pattern characters literal", () => {
  const { find } = open("a  b a b (c.*) [d]");
  expect(find("a  b")).toBe(1);
  expect(find("a b")).toBe(1);
  expect(find("(c.*) [d]")).toBe(1);
  expect(find("c.")).toBe(1);
  expect(find("c..")).toBe(0);
});

it("counts and steps through one hit per phrase, in document order", () => {
  const { search, find } = open("a \\emph{b} a b\n\na\nb");
  expect(find("a b")).toBe(3);
  const active = () =>
    [0, 1].map((i) =>
      search
        .matchesInBlock(i)
        .map((m) => (m.active ? "x" : "."))
        .join(""),
    );
  expect(active()).toEqual(["xx.", ".."]);
  search.navigate(1);
  expect(active()).toEqual(["..x", ".."]);
  search.navigate(1);
  expect(active()).toEqual(["...", "xx"]);
  search.navigate(1);
  expect(search.currentSearchState()).toMatchObject({ activeIndex: 0, total: 3 });
});

it("replaces inside one field and leaves a phrase across markup alone", () => {
  const { session, search, find, replace } = open("a b \\emph{a} b a b");
  expect(find("a b")).toBe(3);
  search.navigate(1);
  const before = session.source();
  expect(replace("X", false)).toBe(false);
  expect(session.source()).toBe(before);
  expect(replace("X", true)).toBe(true);
  expect(session.source()).toBe(before.replace("a b \\emph{a} b a b", "X \\emph{a} b X"));
});

it("never replaces only the editable half of an accented word", () => {
  const { session, find, replace } = open('na\\"ive');
  const before = session.source();
  expect(find("naï")).toBe(1);
  expect(replace("X", true)).toBe(false);
  expect(session.source()).toBe(before);
});

it("refreshes one edited block and keeps the active phrase", () => {
  const { paper, search, find, marked } = open("a \\emph{b}\n\na \\emph{b}\n\na \\emph{b}");
  expect(find("a b")).toBe(3);
  search.navigate(1);
  search.refresh(paper, true, 2);
  expect(search.active?.block).toBe(1);
  search.navigate(1);
  expect(paper.replace(paper.revision, { block: 0, field: 1, caret: 1 }, "c")).toBe(true);
  search.refresh(paper, true, 0);
  expect(search.currentSearchState()).toMatchObject({ activeIndex: 1, total: 2 });
  expect(search.active).toMatchObject({ block: 2, field: 0 });
  expect(marked()).toEqual(["a ", "b", "a ", "b"]);
});
