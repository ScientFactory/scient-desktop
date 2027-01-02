import { describe, expect, it } from "vite-plus/test";
import { latexDocumentColors } from "./latexColorBoxes";
import { projectLatexVisualDocument, projectLatexSourceEdit } from "./latexVisualDocument";

const preamble = String.raw`\documentclass{article}
\usepackage{amsmath,xcolor,amsthm}
\newcommand{\localSetupMacro}{x}
\definecolor{setupAccent}{HTML}{245A81}
\newtheorem{setupLemma}{Lemma}
`;
const document = (body: string, setup = preamble) =>
  `${setup}\\begin{document}\n${body}\n\\end{document}`;

describe("Visual declaration setup", () => {
  it("refreshes macros, colors, and environment titles after a preamble edit", () => {
    const first = projectLatexVisualDocument(document("Paragraph."));
    const changed = preamble
      .replace("{x}", "{y}")
      .replace("245A81", "B85B16")
      .replace("{Lemma}", "{Claim}")
      .replace("amsmath,xcolor,amsthm", "xcolor,amsthm");
    const next = projectLatexVisualDocument(document("Paragraph.", changed));
    const edited = projectLatexSourceEdit(
      {
        source: first.source,
        patches: [{ start: 0, end: preamble.length, expected: preamble, replacement: changed }],
      },
      first.content,
      first.source,
      first,
    )!.projection;
    expect(edited.setup).toEqual(next.setup);
    expect(edited.setup).not.toBe(first.setup);
    expect(next.setup?.math.macros.localSetupMacro?.def).toBe("y");
    expect(next.setup?.colors.setupAccent).toBe("#B85B16");
    expect(next.setup?.declarations.environments.get("setupLemma")?.title).toBe("Claim");
    expect(first.setup?.math.macros.localSetupMacro?.def).toBe("x");
    expect(first.setup?.colors.setupAccent).toBe("#245A81");
    expect(next.setup?.math.packages.loaded.has("amsmath")).toBe(false);
    expect(first.setup?.math.packages.loaded.has("amsmath")).toBe(true);
  });

  it("resolves named colors only in their palette, up to a local redefinition", () => {
    const base = String.raw`\usepackage[dvipsnames]{xcolor}`;
    expect(latexDocumentColors(String.raw`\usepackage{xcolor}`).ForestGreen).toBeUndefined();
    expect(
      latexDocumentColors(String.raw`\newcommand{\unused}{${base}}`).ForestGreen,
    ).toBeUndefined();
    const colors = latexDocumentColors(String.raw`${base}
\colorlet{first}{ForestGreen}
\definecolor{ForestGreen}{HTML}{123456}
\definecolor{CornflowerBlue}{unknown}{42}`);
    expect(colors).toMatchObject({
      first: "#00E000",
      ForestGreen: "#123456",
      Periwinkle: "#6E73FF",
    });
    expect(colors.CornflowerBlue).toBeUndefined();
    expect(colors.forestgreen).toBeUndefined();
  });

  it("does not stop colors at a document marker in a comment or macro body", () => {
    const source = String.raw`% \begin{document}
\newcommand{\exampleMarker}{\begin{document}}
\definecolor{setupAccent}{HTML}{245A81}
\begin{document}
Body.
\end{document}`;
    expect(latexDocumentColors(source).setupAccent).toBe("#245A81");
  });
});
