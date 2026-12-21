import { describe, expect, it } from "vite-plus/test";

import { rowLiteralsOf, type RowLiteral } from "./ledgerRowLiterals.ts";

/** Classification of each `$` run start of a one-line source. */
function classes(line: string): Array<[number, RowLiteral]> {
  const row = rowLiteralsOf(`q\n${line}\nz`, 2, 2 + line.length);
  const out: Array<[number, RowLiteral]> = [];
  for (let offset = line.indexOf("$"); offset >= 0; offset = line.indexOf("$", offset + 1)) {
    if (line[offset - 1] !== "$") out.push([offset, row.classify(offset + 2)]);
  }
  return out;
}

// Expected classes agree with the literal ranges micromark's own inline parse gives each line:
// "literal" and "plain" exactly, "maybe" where the line is not read exactly.
describe("row literal ranges", () => {
  it.each([
    ["math before and after a link", "$x$ [a](u) $y$", ["plain", "plain", "plain", "plain"]],
    ["math after a link", "[a](u) $y$", ["plain", "plain"]],
    ["math between code spans", "`c` $y$ `d`", ["plain", "plain"]],
    ["math inside code", "Text `$a$` x", ["literal", "literal"]],
    ["code after an escaped backtick", "\\``a $x$ `", ["literal", "literal"]],
    ["math hiding a backtick", "$`$ `$x$`", ["plain", "plain", "literal", "literal"]],
    ["an email before code", "a@b.co `$x$`", ["literal", "literal"]],
    ["a bracket without a label", "] $x$ [a]", ["plain", "plain"]],
  ])("reads %s exactly", (_name, line, expected) => {
    expect(classes(line).map(([, literal]) => literal)).toEqual(expected);
  });

  it.each([
    // An escaped first backtick still opens code past the tag.
    ["code after a tag", "<a> \\``a $x$ `"],
    // A defined footnote call would hide the backtick that opens code.
    ["a footnote call", "[^a`] $x$ `"],
    // An autolink literal hides the backtick.
    ["an autolink literal", "www.e.com/` $x$ `"],
    ["math before a later parenthesis", "[a](b) $x$ (c)"],
  ])("assumes literals could hold math after %s", (_name, line) => {
    expect(classes(line).map(([, literal]) => literal)).toEqual(["maybe", "maybe"]);
  });

  it("assumes a tag only between its angle brackets", () => {
    expect(classes("$x$<$>$d$")).toEqual([
      [0, "plain"],
      [2, "plain"],
      [4, "maybe"],
      [6, "plain"],
      [8, "plain"],
    ]);
  });
});
