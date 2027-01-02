import { describe, expect, it } from "@effect/vitest";

import { parseLatexAuxiliary } from "./latexPrintedPages.ts";

describe("parseLatexAuxiliary", () => {
  it("reads records beside the commands hyperref and microtype add", () => {
    const record = parseLatexAuxiliary(
      [
        "\\global\\let\\oldnewlabel\\newlabel",
        "\\gdef\\newlabel#1#2{\\newlabelxx{#1}#2}",
        "\\newlabel{fig:one}{{1}{iv}{A \\{ title}{figure.1}{}}",
        "\\MT@newlabel{fig:one}",
        "\\newlabel{__proto__}{{1}{2}}",
        "\\newlabel{tocindent0}{0pt}",
        "\\newlabel{eq:f^{[n]}}{{2}{3}}",
      ].join("\n"),
    );
    expect(record).toEqual({
      children: [],
      labels: [
        ["fig:one", "iv"],
        ["__proto__", "2"],
        ["tocindent0", null],
        ["eq:f^{[n]}", null],
      ],
    });
  });

  // Skipping any of these could hide a second definition of a key that was read.
  it.each([
    "\\newlabel{a}{{1}{2}",
    "\\newlabel{a}{{1}{2}}\\newlabel{b}{{1}{3}}",
    "\\ifx\\x\\y\\newlabel{a}{{1}{2}}\\fi",
    "\\newlabel{a}{{1}{2}{50% of it}{}{}}",
    "\\@input{a.aux}\\relax",
  ])("gives up on a file with %s", (line) => {
    expect(parseLatexAuxiliary(line)).toBeNull();
  });
});
