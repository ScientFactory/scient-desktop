import { expect, it } from "vite-plus/test";
import { latexVisualLayoutProfile } from "./latexVisualLayout";
const setup = String.raw`\documentclass[12pt]{article}
\usepackage[margin=2.9cm]{geometry}
\parskip=6pt
\setlength{\topmargin}{0.25cm}
\setlength{\oddsidemargin}{0.25cm}
\setlength{\textwidth}{16cm}
\setlength{\textheight}{21cm}`;
const profile = (extra = "") =>
  latexVisualLayoutProfile(setup + extra + "\n\\begin{document}X\\end{document}");
it("uses the mesh body measure after geometry, retaining local group scope", () => {
  const p = profile("\n{\\setlength{\\textwidth}{6cm}}\n% \\parskip=10pt");
  expect(p.marginLeftIn).toBeCloseTo(1 + 0.25 / 2.54);
  expect(p.marginTopIn * 72.27).toBeCloseTo(116.38316, 3);
  expect(p.paperWidthIn - p.marginRightIn - p.marginLeftIn).toBeCloseTo(16 / 2.54);
  expect(p.paragraphGapEm).toBeCloseTo(0.5);
  expect(p.paperHeightIn - p.marginTopIn - p.marginBottomIn).toBeCloseTo(21 / 2.54);
});
it("lets later geometry and explicit paragraph settings take precedence", () => {
  const p = profile("\n\\geometry{margin=1in}\n\\setlength{\\parskip}{0pt}");
  expect(p.marginLeftIn).toBe(1);
  expect(p.marginTopIn).toBe(1);
  expect(p.marginRightIn).toBe(1);
  expect(p.paragraphGapEm).toBe(0);
});
