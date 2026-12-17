import { describe, expect, it } from "vite-plus/test";
import { latexOpensConditional } from "./latexDocumentOwnCommands";

describe("which \\if… names open a condition", () => {
  const none = () => "";
  /** Whether `\name` opens a condition where `following` comes after it. */
  const opens = (name: string, following: string, own: () => string) =>
    latexOpensConditional(name, `\\${name}${following}`, name.length + 1, own);

  it("reads an argument test before a brace group as a command, every other \\if… as a condition", () => {
    expect(opens("ifthenelse", "{\\boolean{x}}{a}{b}", none)).toBe(false);
    expect(opens("ifdef", " \n {\\foo}{a}{b}", none)).toBe(false);
    // `\ifdefined` is TeX's own condition, whatever follows it.
    expect(opens("ifdefined", "{\\foo}", none)).toBe(true);
    expect(opens("ifdefined", "\\foo a\\fi", none)).toBe(true);
    // Not followed by a brace group where it stands, an argument test reads as a condition.
    expect(opens("ifdef", "\\foo{a}{b}", none)).toBe(true);
    expect(opens("ifthenelse", "\n\n{x}{a}{b}", none)).toBe(true);
    // Neither a manual's test nor a condition.
    expect(opens("ifnotbool", "{x}{a}{b}", none)).toBe(true);
    expect(opens("iff", "", none)).toBe(false);
  });

  it("reads past comments to the brace group, never past a blank line", () => {
    // The re-check's probes: a comment line between the test and its arguments, and a comment
    // longer than any fixed window.
    expect(opens("ifthenelse", "\n% comment\n{1=1}{}{}", none)).toBe(false);
    expect(opens("ifthenelse", ` % ${"x".repeat(65)}\n{1=1}{}{}`, none)).toBe(false);
    expect(opens("ifthenelse", "% one\n% two\n  {1=1}{}{}", none)).toBe(false);
    // A comment's line end and then a blank line: TeX's paragraph break comes first.
    expect(opens("ifthenelse", "% comment\n\n{1=1}{}{}", none)).toBe(true);
    expect(opens("ifthenelse", "\n\n% comment\n{1=1}{}{}", none)).toBe(true);
  });

  it("reads an argument test the document declares, defines or lets as a condition", () => {
    for (const own of [
      "\\newif\\ifblank",
      "\\def\\ifblank#1{\\iftrue}",
      "\\let\\ifblank\\iffalse",
      "\\renewcommand{\\ifblank}[1]{\\iftrue}",
      // A comment between `\newif` and the name it declares.
      "\\newif% flag\n\\ifblank",
      "\\newif % flag\n  \\ifblank",
    ])
      expect(opens("ifblank", "{x}", () => own)).toBe(true);
    // Only the name itself, and only where TeX reads it.
    expect(opens("ifblank", "{x}", () => "\\newif\\ifblanks")).toBe(false);
    expect(opens("ifblank", "{x}", () => "% \\newif\\ifblank")).toBe(false);
  });
});
