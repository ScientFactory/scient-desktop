import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ScientLatexArtworkRequest } from "./scientLatex.ts";

describe("Scient LaTeX artwork execution admission contract", () => {
  const decodeArtwork = Schema.decodeUnknownSync(ScientLatexArtworkRequest);
  const source = {
    workspaceRoot: "/workspace/project",
    relativePath: "main.tex",
    preamble: "\\usepackage{tikz}",
    source: "\\begin{tikzpicture}\\draw(0,0)--(1,1);\\end{tikzpicture}",
    widthInches: 4,
  };

  it("rejects requests without the explicit host execution declaration", () => {
    for (const request of [
      source,
      { ...source, authorization: false },
      { ...source, authorization: true },
      { ...source, authorization: "installed-toolchain" },
      { ...source, authorization: "no-shell-escape" },
    ])
      expect(() => decodeArtwork(request)).toThrow();
  });
});
