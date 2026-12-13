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

  it.each([
    ["\\usepackage[draft]{hyperref}"],
    ["\\usepackage[pdfborder = {0 0 0}]{hyperref}"],
    ["\\usepackage[pdfborder={0 0 0} ]{hyperref}"],
    ["\\usepackage[hidelinks]{hyperref}\\hypersetup{colorlinks=false}"],
    ["\\usepackage[ocgcolorlinks]{hyperref}"],
    ["\\usepackage[pdfborderstyle={/S/U/W 1}]{hyperref}"],
    ["\\usepackage[colorlinks=maybe]{hyperref}"],
  ])("draws neither frame nor colour for %s", (preamble) => {
    expect(latexDocumentLinkColors(doc(preamble))).toEqual({
      link: undefined,
      citation: undefined,
      url: undefined,
      linkFrame: undefined,
      citationFrame: undefined,
      urlFrame: undefined,
      frameWidth: undefined,
    });
  });

  it.each([
    ["\\usepackage{hyperref}", "1px"],
    ["\\usepackage[pdfborder={0 0 4}]{hyperref}", "4px"],
    ["\\usepackage{hyperref}\\hypersetup{pdfborder={0 0 0.5}}", "0.5px"],
  ])("draws the frame as wide as pdfborder asks for %s", (preamble, width) => {
    expect(latexDocumentLinkColors(doc(preamble)).frameWidth).toBe(width);
  });

  it("colours every link with allcolors, after the defaults colorlinks would give", () => {
    const colors = latexDocumentLinkColors(
      doc("\\usepackage[colorlinks,allcolors=blue]{hyperref}"),
    );
    expect([colors.link, colors.citation, colors.url]).toEqual([
      colors.link,
      colors.link,
      colors.link,
    ]);
    expect(colors.link).toBeDefined();
    expect(colors.link).not.toBe(
      latexDocumentLinkColors(doc("\\usepackage[colorlinks]{hyperref}")).link,
    );
  });

  it("applies options in order, keeping commas inside braces in their value", () => {
    const later = latexDocumentLinkColors(
      doc("\\usepackage[pdftitle={A, B},hidelinks]{hyperref}\\hypersetup{pdfborder={0 0 1}}"),
    );
    expect(later.linkFrame).toBe("rgb(255, 0, 0)");
    expect(later.citationFrame).toBe("rgb(0, 255, 0)");
    const final = latexDocumentLinkColors(
      "\\documentclass[draft]{article}\n\\usepackage[final]{hyperref}\n\\begin{document}\n\\end{document}",
    );
    expect(final.linkFrame).toBe("rgb(255, 0, 0)");
    const draft = latexDocumentLinkColors(
      "\\documentclass[draft]{article}\n\\usepackage{hyperref}\n\\begin{document}\n\\end{document}",
    );
    expect(draft.linkFrame).toBeUndefined();
  });
});
