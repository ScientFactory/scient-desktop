import { describe, expect, it } from "vite-plus/test";

import { defaultMacroName, escapeLatexText, parseCsv, uniqueMacroName } from "./latexOutputs.ts";

describe("macro names", () => {
  it("names a value by script and pointer, letters only", () => {
    expect(defaultMacroName("analysis/survival.py", "values.json", "/cohort/n")).toBe(
      "resultSurvivalCohortN",
    );
    expect(defaultMacroName("survival.py", "values.json", "/q1_hr")).toBe("resultSurvivalQOneHr");
    expect(defaultMacroName("fit.R", "stats.json", "/hr")).toBe("resultFitStatsHr");
    expect(defaultMacroName("1.py", "values.json", "/é")).toBe("resultOne");
    expect(defaultMacroName("_.py", "values.json", "/")).toBe("resultValue");
  });

  it("adds letters, never digits, to a taken name", () => {
    expect(uniqueMacroName("resultHr", new Set())).toBe("resultHr");
    expect(uniqueMacroName("resultHr", new Set(["resultHr", "resultHrB"]))).toBe("resultHrC");
  });
});

describe("escaping", () => {
  it("leaves numbers alone and escapes LaTeX specials", () => {
    expect(escapeLatexText("0.73")).toBe("0.73");
    expect(escapeLatexText("1,229")).toBe("1,229");
    expect(escapeLatexText("12% & <0.001")).toBe("12\\% \\& \\textless{}0.001");
    expect(escapeLatexText("a_b {c} ~^\\")).toBe(
      "a\\_b \\{c\\} \\textasciitilde{}\\textasciicircum{}\\textbackslash{}",
    );
    expect(escapeLatexText("\u22120.4")).toBe("\\textminus{}0.4");
  });
});

describe("CSV tables", () => {
  it("reads quoted cells, doubled quotes, CRLF and a BOM", () => {
    expect(parseCsv('\uFEFFarm,n\r\n"Treatment, A",600\r\n"say ""hi""",5\n')).toEqual([
      ["arm", "n"],
      ["Treatment, A", "600"],
      ['say "hi"', "5"],
    ]);
  });

  it("refuses ragged rows and unterminated quotes", () => {
    expect(parseCsv("a,b\n1\n")).toBeNull();
    expect(parseCsv('a,b\n"1,2\n')).toBeNull();
    expect(parseCsv("")).toBeNull();
  });
});

describe("CSV edge cases", () => {
  it("keeps a quoted empty field at the end of a file without a final newline", () => {
    expect(parseCsv('a\n""')).toEqual([["a"], [""]]);
  });
});
