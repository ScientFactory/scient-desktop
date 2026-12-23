import { expect, it } from "vite-plus/test";
import { latexSourceCommands, latexCommentRanges, maskLatexSource } from "./latexSourceSyntax";

it("does not share mutable scan results across readers or literal settings", () => {
  const text = "\\alpha %hidden\n" + "x".repeat(12000) + "\\begin{alltt}%code\n\\end{alltt}";
  latexSourceCommands(text)[0]!.name = "other";
  latexCommentRanges(text)[0]!.from = 0;
  expect(latexSourceCommands(text)[0]!.name).toBe("alpha");
  expect(maskLatexSource(text)).toMatch(/^\\alpha /u);
  expect(latexCommentRanges(text, true)).toHaveLength(1);
  expect(latexCommentRanges(text)).toHaveLength(2);
});
