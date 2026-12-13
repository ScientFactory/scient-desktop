import { describe, expect, it } from "vite-plus/test";

import { latexDocumentLinkColors } from "./latexDocumentLinks";

const doc = (preamble: string) =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\nText\n\\end{document}\n`;

describe("latexDocumentLinkColors", () => {
  it.each([
    ["\\usepackage{hyperref}", "rgb(255, 0, 0)", "rgb(0, 255, 255)"],
    [
      "\\usepackage{hyperref}\\hypersetup{urlbordercolor={0 0 1}}",
      "rgb(255, 0, 0)",
      "rgb(0, 0, 255)",
    ],
    ["\\usepackage[hidelinks]{hyperref}", undefined, undefined],
    ["\\usepackage[pdfborder={0 0 0}]{hyperref}", undefined, undefined],
    ["\\usepackage[colorlinks]{hyperref}", undefined, undefined],
    ["\\usepackage{url}", undefined, undefined],
  ])("frames links as the PDF does for %j", (preamble, linkFrame, urlFrame) => {
    const colors = latexDocumentLinkColors(doc(preamble));
    expect(colors.linkFrame).toBe(linkFrame);
    expect(colors.urlFrame).toBe(urlFrame);
  });
});
