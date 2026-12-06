import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ControlledLatexPresentRequest, ScientLatexPdfBuildInput } from "./latexPdfBuild.ts";

const decodeInput = Schema.decodeUnknownSync(ScientLatexPdfBuildInput);
const decodePresentation = Schema.decodeUnknownSync(ControlledLatexPresentRequest);

describe("Scient LaTeX PDF build contract", () => {
  it("keeps the public request to one project source and one project output", () => {
    expect(decodeInput({ sourcePath: "paper/main.tex", outputPath: "outputs/paper.pdf" })).toEqual({
      sourcePath: "paper/main.tex",
      outputPath: "outputs/paper.pdf",
    });
    expect(() => decodeInput({ sourcePath: "", outputPath: "paper.pdf" })).toThrow();
    expect(() =>
      decodeInput({ sourcePath: "paper.tex\0ignored", outputPath: "paper.pdf" }),
    ).toThrow();
  });

  it("hands the desktop only the resolved project-relative LaTeX root", () => {
    expect(
      decodePresentation({ sourcePath: "paper/chapter.tex", rootSourcePath: "paper/main.tex" }),
    ).toEqual({
      sourcePath: "paper/chapter.tex",
      rootSourcePath: "paper/main.tex",
    });
    expect(() => decodePresentation({ sourcePath: "paper.tex", rootSourcePath: "" })).toThrow();
    expect(() =>
      decodePresentation({ sourcePath: "paper.tex", rootSourcePath: "paper.tex\0ignored" }),
    ).toThrow();
  });
});
