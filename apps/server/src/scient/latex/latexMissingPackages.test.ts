import { describe, expect, it } from "vite-plus/test";

import {
  extractMissingLatexInputs,
  missingLatexPackageInputs,
  packageNameForMissingInput,
} from "./latexMissingPackages.ts";

describe("extractMissingLatexInputs", () => {
  it("reads TeX's own prompt and latexmk's summary of it", () => {
    const transcript = [
      "! I can't find file `chapters/intro.tex'.",
      "<*> chapters/intro",
      "Latexmk: Missing input file: 'siunitx.sty' from line",
      "  '! LaTeX Error: File `siunitx.sty' not found.'",
    ].join("\n");

    // The same failure is reported twice; one name comes back.
    expect(extractMissingLatexInputs(transcript)).toEqual(["siunitx.sty", "chapters/intro.tex"]);
  });

  it("reads tectonic's labelled wording", () => {
    const transcript = [
      "error: main.tex:4: file `booktabs.sty' not found",
      "error: unable to open file `unicode-math.sty'",
    ].join("\n");

    expect(extractMissingLatexInputs(transcript)).toEqual(["booktabs.sty", "unicode-math.sty"]);
  });
});

describe("packageNameForMissingInput", () => {
  it("maps the author's own files to nothing at all", () => {
    // No repository has these, and offering to install one would be a lie.
    expect(packageNameForMissingInput("chapters/intro.tex")).toBeNull();
    expect(packageNameForMissingInput("references.bib")).toBeNull();
    expect(packageNameForMissingInput("figures/plot.pdf")).toBeNull();
    expect(packageNameForMissingInput("logo.png")).toBeNull();
    expect(packageNameForMissingInput("intro")).toBeNull();
    expect(packageNameForMissingInput(".sty")).toBeNull();
    // Nothing a package manager would be asked for by that name.
    expect(packageNameForMissingInput("two words.sty")).toBeNull();
  });
});

describe("missingLatexPackageInputs", () => {
  it("keeps the file each package was asked for, extension and all", () => {
    // The package name alone does not say whether to look for a `.sty` or a
    // `.cls` afterwards, and "did the fetch make this file visible" is the
    // only question that closes the gap between tlmgr finishing and the engine
    // being able to see what it placed.
    const transcript = [
      "! LaTeX Error: File `mathtools.sty' not found.",
      "! LaTeX Error: File `revtex4-2.cls' not found.",
      "! I can't find file `chapters/intro.tex'.",
    ].join("\n");

    expect(missingLatexPackageInputs(transcript)).toEqual([
      { fileName: "mathtools.sty", packageName: "mathtools" },
      { fileName: "revtex4-2.cls", packageName: "revtex4-2" },
    ]);
  });
});
