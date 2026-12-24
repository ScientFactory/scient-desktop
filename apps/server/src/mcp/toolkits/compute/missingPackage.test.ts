import { describe, expect, it } from "@effect/vitest";

import { missingModuleInText, missingPackage } from "./missingPackage.ts";

describe("a run that stopped on a missing Python module", () => {
  it("names the package pip installs, the Python that lacked it and the one call that adds it", () => {
    expect(
      missingPackage({
        module: "fitz",
        python: "C:\\Python313\\python.exe (Python 3.13.1)",
        session: "agent-1",
      }),
    ).toEqual({
      module: "fitz",
      package: "pymupdf",
      python: "C:\\Python313\\python.exe (Python 3.13.1)",
      fix: 'If fitz is not a module of this project, call scient_compute_setup with package "pymupdf" and session "agent-1", then run the code again.',
    });
    expect(
      [
        ["yaml", "pyyaml"],
        ["bs4", "beautifulsoup4"],
        ["docx", "python-docx"],
        ["sklearn", "scikit-learn"],
      ].map(([module]) => missingPackage({ module: module!, python: "p", session: null }).package),
    ).toEqual(["pyyaml", "beautifulsoup4", "python-docx", "scikit-learn"]);
  });

  it("asks for the name when the import is not one Scient knows, which may be the project's own", () => {
    expect(missingPackage({ module: "helpers", python: "p", session: null })).toEqual({
      module: "helpers",
      package: null,
      python: "p",
      fix: 'If helpers is not a module of this project, call scient_compute_setup with package "<the name pip installs>", then run the code again. The package name can differ from the import name.',
    });
  });

  it("reads the last missing top-level module from a script's output", () => {
    const output = [
      "Traceback (most recent call last):",
      '  File "analysis.py", line 3, in <module>',
      "    import fitz",
      "ModuleNotFoundError: No module named 'fitz'",
    ].join("\n");
    expect(missingModuleInText(output)).toBe("fitz");
    // A missing submodule means the package is there; it is not a package to add.
    expect(missingModuleInText("ModuleNotFoundError: No module named 'yaml.cyaml'")).toBeNull();
    expect(missingModuleInText("ImportError: cannot import name 'x'")).toBeNull();
  });
});
