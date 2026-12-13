import { describe, expect, it } from "vite-plus/test";
import { latexOpensConditional } from "./latexDocumentOwnCommands";

describe("which \\if… names open a condition", () => {
  const none = () => "";

  it("reads an argument test before a brace group as a command, every other \\if… as a condition", () => {
    expect(latexOpensConditional("ifthenelse", "{\\boolean{x}}{a}{b}", none)).toBe(false);
    expect(latexOpensConditional("ifdef", " \n {\\foo}{a}{b}", none)).toBe(false);
    // `\ifdefined` is TeX's own condition, whatever follows it.
    expect(latexOpensConditional("ifdefined", "{\\foo}", none)).toBe(true);
    expect(latexOpensConditional("ifdefined", "\\foo a\\fi", none)).toBe(true);
    // Not followed by a brace group where it stands, an argument test reads as a condition.
    expect(latexOpensConditional("ifdef", "\\foo{a}{b}", none)).toBe(true);
    expect(latexOpensConditional("ifthenelse", "\n\n{x}{a}{b}", none)).toBe(true);
    // Neither a manual's test nor a condition.
    expect(latexOpensConditional("ifnotbool", "{x}{a}{b}", none)).toBe(true);
    expect(latexOpensConditional("iff", "", none)).toBe(false);
  });

  it("reads an argument test the document declares, defines or lets as a condition", () => {
    for (const own of [
      "\\newif\\ifblank",
      "\\def\\ifblank#1{\\iftrue}",
      "\\let\\ifblank\\iffalse",
      "\\renewcommand{\\ifblank}[1]{\\iftrue}",
    ])
      expect(latexOpensConditional("ifblank", "{x}", () => own)).toBe(true);
    // Only the name itself.
    expect(latexOpensConditional("ifblank", "{x}", () => "\\newif\\ifblanks")).toBe(false);
  });
});
