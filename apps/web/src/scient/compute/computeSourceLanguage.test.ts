import { describe, expect, it } from "vite-plus/test";

import { computeRunLanguageFor, computeSourceLanguageForPath } from "./computeSourceLanguage";

describe("the language that really runs a file", () => {
  const installed = (...languages: ReadonlyArray<string>) => ({
    isAvailable: (id: string) => languages.includes(id),
  });
  const run = (
    path: string,
    available: { readonly isAvailable: (id: string) => boolean | null },
    sqliteScript = false,
  ) =>
    computeRunLanguageFor({
      language: computeSourceLanguageForPath(path)!,
      relativePath: path,
      sqliteScript,
      ...available,
    }).languageId;

  it("gives a shared file type to the language on this computer", () => {
    expect(run("plot.gp", installed("gnuplot"))).toBe("gnuplot");
    expect(run("calc.gp", installed("gp"))).toBe("gp");
    expect(run("a.v", installed("verilog"))).toBe("verilog");
    expect(run("a.pro", installed("prolog"))).toBe("prolog");
  });

  it("runs a .m file with Octave only when MATLAB is absent", () => {
    expect(run("a.m", installed("matlab", "octave"))).toBe("matlab");
    expect(run("a.m", installed("octave"))).toBe("octave");
  });

  it("runs a sqlite3 script with sqlite3 when it is here", () => {
    expect(run("a.sql", installed("sqlite"), true)).toBe("sqlite");
    expect(run("a.sql", installed(), true)).toBe("sql");
    expect(run("a.sql", installed("sqlite"), false)).toBe("sql");
  });
});
