import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { typeInTitleField } from "./latexTitleBlock.testkit";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { latexBlockSwitchEnd } from "./latexBlockSwitches";

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

const walk = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(walk)];

function editText(content: JSONContent, from: string, to: string): JSONContent {
  const next = structuredClone(content);
  const target = walk(next).find((node) => node.type === "text" && node.text?.includes(from));
  if (!target) throw new Error(`no text ${from}`);
  target.text = target.text!.replace(from, to);
  return next;
}

function expectNarrow(source: string, from: string, to: string) {
  const projection = projectLatexVisualDocument(source);
  const changed = applyLatexVisualDocumentChange(
    source,
    projection,
    editText(projection.content, from, to),
  );
  expect(changed?.source).toBe(source.replace(from, to));
}

describe("block-level switches", () => {
  it("reads a run of switches with their arguments and nothing after them", () => {
    expect(latexBlockSwitchEnd("\\footnotesize\\raggedright\nText")).toBe(25);
    const spacing = "\\vspace*{-1ex} % tight\n\\setlength\\parindent{0pt}";
    expect(latexBlockSwitchEnd(`${spacing}\nText`)).toBe(spacing.length);
    expect(latexBlockSwitchEnd("\\vskip 2pt plus 1fil\nText")).toBe(20);
    expect(latexBlockSwitchEnd("\\color[rgb]{1,0,0}Text")).toBe(18);
    // Neutral commands alone, unknown commands and broken arguments are not switches.
    expect(latexBlockSwitchEnd("\\noindent Text")).toBeNull();
    expect(latexBlockSwitchEnd("\\mymacro Text")).toBeNull();
    expect(latexBlockSwitchEnd("\\vspace{1ex")).toBeNull();
    expect(latexBlockSwitchEnd("\\smallskip\n\n\\bigskip")).toBe(10);
    // Following groups are not bound greedily.
    expect(latexBlockSwitchEnd("\\centering{Title}")).toBe(10);
  });

  it("shows a declaration running to the end of the document at its size", () => {
    const source = document("\\footnotesize\nSmall words here.\n\nMore words.");
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.content.content![0]!.attrs?.layout).toMatchObject({ size: "footnotesize" });
    const same = applyLatexVisualDocumentChange(
      source,
      projection,
      structuredClone(projection.content),
    );
    expect(same?.source).toBe(source);
    expectNarrow(source, "Small words", "Tiny words");
    expectNarrow(source, "More words", "Most words");
  });

  it("keeps a paper's title and headings apart from a layout declaration in front of them", () => {
    const paper = (declaration: string) =>
      `\\documentclass{article}\n\\title{Old}\n\\author{Ann}\n\\date{May}\n\\begin{document}\n${declaration}\n\\maketitle\n\n\\section{One}\nText  here.\n\\end{document}\n`;
    for (const declaration of [
      "\\setlength{\\parskip}{1em} % gaps",
      "\\small",
      "\\setlength{\\parskip}{1em}\n\\footnotesize",
    ])
      for (const source of [paper(declaration), paper(declaration).replaceAll("\n", "\r\n")]) {
        const projection = projectLatexVisualDocument(source);
        expect(
          projection.content.content!.map((node) => node.attrs?.kind ?? node.type),
          declaration,
        ).toEqual(["switch", "title", "heading", "paragraph"]);
        expect(projection.blocks[0]!.source.replaceAll("\r\n", "\n")).toBe(
          declaration.replace(" % gaps", ""),
        );
        expect(
          applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))
            ?.source,
        ).toBe(source);
        // Front matter edits change one field.
        const content = structuredClone(projection.content);
        typeInTitleField(content.content![1]!, "author", "Bo");
        expect(applyLatexVisualDocumentChange(source, projection, content)?.source).toBe(
          source.replace("{Ann}", "{Bo}"),
        );
        expectNarrow(source, "here.", "there.");
      }
  });

  it("keeps a shape declaration over the headings, so emphasis is never shown inverted", () => {
    // \emph turns upright inside \itshape: text drawn upright around an italic \emph would
    // show the emphasis backwards, so the declaration's group keeps the paper italic.
    const source = document("\\itshape\n\\section{A}\nPlain \\emph{Secret.}");
    const projection = projectLatexVisualDocument(source);
    expect(projection.content.content!.map((node) => node.attrs?.kind ?? node.type)).not.toContain(
      "switch",
    );
    expect(JSON.stringify(projection.content)).toContain('"fontStyle":"italic"');
    expect(
      applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))
        ?.source,
    ).toBe(source);
  });

  it("keeps headings after a size declaration in a two-column body editable", () => {
    const source = document(
      "\\begin{multicols}{2}\n\\subsection{Spaces}\nFirst words. % kept\n\\small{\\[\nx^2\n\\]}\r\nAfter.\n\\subsection{Operators}\nLast words.\n\\end{multicols}",
    );
    const projection = projectLatexVisualDocument(source);
    expect(
      applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))?.edit
        .patches,
    ).toEqual([]);
    expectNarrow(source, "Spaces", "Vector spaces");
    expectNarrow(source, "Operators", "Linear operators");
    expectNarrow(source, "Last words", "Final words");
  });

  it("keeps a switch apart when a definition follows in the body", () => {
    const source = document("\\footnotesize\nSmall words.\n\n\\newcommand{\\x}{y}\nMore words.");
    const projection = projectLatexVisualDocument(source);
    const kinds = projection.content.content!.map((node) => node.attrs?.kind ?? node.type);
    expect(kinds).toEqual(["switch", "paragraph", "documentCommand", "paragraph"]);
    expect(projection.content.content![0]!.attrs?.raw).toBe("\\footnotesize");
    expectNarrow(source, "Small words", "Tiny words");
  });

  it("keeps switches standing alone between paragraphs", () => {
    const source = document(
      "First.\n\n\\vspace{2ex}\\centering\n\nSecond.\r\n\r\n\\newpage\n\nThird.",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expectNarrow(source, "Second", "Next");
    expectNarrow(source, "Third", "Last");
  });

  it("opens switches inside an environment body and keeps them in place", () => {
    const source = document(
      "\\begin{notebox}\n\\small\\raggedright\nInside words.\n\n\\medskip\nLater words.\n\\end{notebox}",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expectNarrow(source, "Inside words", "Inner words");
    expectNarrow(source, "Later words", "Last words");
  });

  it("shows a size only where its scope is certain", () => {
    const layout = (body: string) => {
      const found = walk(projectLatexVisualDocument(document(body)).content).find(
        (node) => node.attrs?.layout?.kind === "environment",
      )?.attrs?.layout;
      return found && { kind: found.kind, ...(found.size ? { size: found.size } : {}) };
    };
    expect(
      layout("\\begin{notebox}\n\\footnotesize\nWords.\n\n\\medskip\nMore.\n\\end{notebox}"),
    ).toEqual({
      kind: "environment",
      size: "footnotesize",
    });
    // A later size change, or a switch that does not open the body, leaves normal size.
    expect(
      layout("\\begin{notebox}\n\\small\nWords.\n\n\\normalsize\nMore.\n\\end{notebox}"),
    ).toEqual({ kind: "environment" });
    expect(layout("\\begin{notebox}\nWords.\n\n\\small\nMore.\n\\end{notebox}")).toEqual({
      kind: "environment",
    });
    // A switch whose scope ends at an unknown point shows the text at normal size.
    const cut = projectLatexVisualDocument(
      document("\\footnotesize\nWords.\n\n\\newcommand{\\x}{y}\nMore."),
    ).content.content!;
    expect(cut[1]).toMatchObject({ type: "paragraph" });
    expect(walk(cut[1]!).some((node) => node.attrs?.layout?.size)).toBe(false);
  });

  it("refuses an edit that deletes a switch or reorders switches", () => {
    const source = document(
      "\\begin{notebox}\nFirst.\n\n\\setlength{\\parindent}{0pt}\n\nSecond.\n\n\\pagestyle{empty}\n\nThird.\n\\end{notebox}",
    );
    const projection = projectLatexVisualDocument(source);
    const container = projection.content.content![0]!;
    const body = container.content!;
    expect(body.map((node) => node.attrs?.kind ?? node.type)).toEqual([
      "paragraph",
      "switch",
      "paragraph",
      "switch",
      "paragraph",
    ]);
    const change = (content: JSONContent[]) =>
      applyLatexVisualDocumentChange(source, projection, {
        type: "doc",
        content: [{ ...container, content }],
      });
    expect(change(body.filter((node) => node.attrs?.kind !== "switch"))).toBeNull();
    expect(change([body[0]!, body[3]!, body[2]!, body[1]!, body[4]!])).toBeNull();
    // Moving a paragraph past a switch would change what applies to it.
    expect(change([body[0]!, body[1]!, body[3]!, body[2]!, body[4]!])).toBeNull();
  });

  it("leaves page breaks and front matter to their own pieces", () => {
    const source = document("Text.\n\n\\newpage\n\nAfter.");
    const kinds = projectLatexVisualDocument(source).content.content!.map(
      (node) => node.attrs?.kind ?? node.type,
    );
    expect(kinds).toEqual(["paragraph", "pagebreak", "paragraph"]);
  });
});

describe("switch boundaries", () => {
  it("keeps typed text out of the command before it", () => {
    const source = document("\\raggedright{}Outside.");
    const kinds = projectLatexVisualDocument(source).content.content!.map(
      (node) => node.attrs?.raw ?? node.type,
    );
    expect(kinds).toEqual(["\\raggedright{}", "paragraph"]);
    expectNarrow(source, "Outside.", "XOutside.");
    expectNarrow(document("\\raggedright Outside."), "Outside.", "XOutside.");
    expectNarrow(document("\\raggedright{}Text."), "Text.", "XText.");
    // A reopened edit is the same switch and paragraph.
    const reopened = projectLatexVisualDocument(document("\\raggedright{}XText."));
    expect(reopened.rawBlocks).toBe(0);
  });

  it("refuses text that would extend a skip", () => {
    const source = document("\\vskip 1pt Text.");
    for (const typed of ["plus 2pt Text.", "minus 1pt Text.", "plusText.", "PLUS 1fil Text."])
      expect(
        applyLatexVisualDocumentChange(
          source,
          projectLatexVisualDocument(source),
          editText(projectLatexVisualDocument(source).content, "Text.", typed),
        ),
        typed,
      ).toBeNull();
    // A word that only starts like a keyword is ordinary text after the skip.
    expectNarrow(source, "Text.", "pretty Text.");
  });

  it("reads the whole glue of a skip, across a line break and in any unit", () => {
    expect(latexBlockSwitchEnd("\\vskip 1pt\nplus 2pt\nText")).toBe("\\vskip 1pt\nplus 2pt".length);
    expect(latexBlockSwitchEnd("\\vskip 1pt plus 2sp Text")).toBe("\\vskip 1pt plus 2sp".length);
    expect(latexBlockSwitchEnd("\\vskip 1pt plus 1fill minus 2bp Text")).toBe(
      "\\vskip 1pt plus 1fill minus 2bp".length,
    );
    expect(latexBlockSwitchEnd("\\hskip 1 true cm Text")).toBe("\\hskip 1 true cm".length);
    // Glue TeX would keep reading, or reads differently, stays source.
    for (const uncertain of [
      "\\vskip 1pt plus Text",
      "\\vskip 1pt pluses",
      "\\vskip 1pt plus 1fil l Text",
      "\\vskip 1,5pt Text",
      "\\vskip 2\\baselineskip Text",
    ])
      expect(latexBlockSwitchEnd(uncertain), uncertain).toBeNull();
    const projection = projectLatexVisualDocument(document("\\vskip 1pt\nplus 2pt\nText."));
    expect(projection.content.content!.map((node) => node.attrs?.raw ?? node.type)).toEqual([
      "\\vskip 1pt\nplus 2pt",
      "paragraph",
    ]);
    expectNarrow(document("\\vskip 1pt\nplus 2pt\nText."), "Text.", "Words.");
  });

  it("reads a skip's glue across a comment as TeX does", () => {
    expect(latexBlockSwitchEnd("\\vskip 1pt%\nplus 2pt X")).toBe("\\vskip 1pt%\nplus 2pt".length);
    const commented = document("\\vskip 1pt%\nplus 2pt X");
    expect(
      projectLatexVisualDocument(commented).content.content!.map(
        (node) => node.attrs?.raw ?? node.type,
      ),
    ).toEqual(["\\vskip 1pt%\nplus 2pt", "paragraph"]);
    expectNarrow(commented, "X", "Y");
    const source = document("\\vskip 1pt %x\nText.");
    expect(
      applyLatexVisualDocumentChange(
        source,
        projectLatexVisualDocument(source),
        editText(projectLatexVisualDocument(source).content, "Text.", "plus 2pt Text."),
      ),
    ).toBeNull();
    expectNarrow(source, "Text.", "Words.");
    // A line end after a comment line is a blank line: the paragraph after it is text.
    expect(latexBlockSwitchEnd("\\vskip 1pt %x\n\nplus 2pt")).toBe("\\vskip 1pt".length);
  });
});

describe("sizes in a switch run", () => {
  const size = (body: string) =>
    walk(
      projectLatexVisualDocument(document(`\\begin{notebox}\n${body}\n\\end{notebox}`)).content,
    ).find((node) => node.attrs?.layout?.kind === "environment")?.attrs?.layout?.size;

  it("reads only the run's commands, never a size in a comment", () => {
    expect(
      size("\\setlength{\\parindent}{0pt} % \\Huge\n\\pagestyle{empty}\nText."),
    ).toBeUndefined();
    expect(size("\\small % \\Huge\nText.")).toBe("small");
    expect(size("\\small\nText.\n% \\Huge in a note\nMore.")).toBe("small");
    expect(size("\\small\nText.\n\n\\Huge\n\nMore.")).toBeUndefined();
  });
});

describe("a declaration declared again", () => {
  const styled = (body: string) =>
    walk(projectLatexVisualDocument(document(body)).content)
      .filter(
        (node) =>
          node.attrs?.layout?.alignment ||
          (node.attrs?.layout?.size && node.attrs.layout.size !== "normalsize"),
      )
      .map((node) =>
        walk(node)
          .flatMap((child) => (child.text ? [child.text] : []))
          .join(" "),
      );

  it("does not carry centering past a later alignment switch", () => {
    for (const body of [
      "\\begin{widget}\n\\centering\nCentered.\n\n\\raggedright\nLeft.\n\\end{widget}",
      "\\centering\nCentered.\n\n\\raggedright\nLeft.",
      "\\small\nSmall.\n\n\\normalsize\nNormal.",
    ]) {
      expect(styled(body).join(" "), body).not.toContain("Left.");
      expect(styled(body).join(" "), body).not.toContain("Normal.");
    }
    const source = document(
      "\\begin{widget}\n\\centering\nCentered.\n\n\\raggedright\nLeft.\n\\end{widget}",
    );
    expectNarrow(source, "Left.", "Right.");
    expectNarrow(source, "Centered.", "Middle.");
    // With nothing declared again, the group still shows its alignment to the end.
    expect(styled("\\centering\nCentered.\n\nAlso.")).toEqual(["Centered. Also."]);
  });

  it("ends the paragraph at an explicit \\par as at a blank line", () => {
    for (const body of [
      "\\centering\nCentered.\\par\n\\raggedright\nLeft.",
      "\\begin{widget}\n\\centering\nCentered.\\par\n\\raggedright\nLeft.\n\\end{widget}",
    ]) {
      expect(styled(body).join(" "), body).not.toContain("Left.");
      expectNarrow(document(body), "Left.", "Right.");
      expectNarrow(document(body), "Centered.", "Middle.");
    }
    expect(styled("\\centering\nCentered.\\par\nAlso.")).toEqual(["Centered. Also."]);
  });
});

describe("commands that print nothing", () => {
  it.each([
    "\\linenumbers",
    "\\FloatBarrier",
    "\\nobreak",
    "\\medbreak",
    "\\selectlanguage{english}",
    "\\definecolor{mine}{rgb}{1,0,0}",
    "\\hypersetup{hidelinks}",
    "\\nocite{*}",
    "\\pdfbookmark[0]{Title}{title}",
    "\\backmatter",
    "\\allowdisplaybreaks[1]",
  ])("keeps %s a small piece between editable paragraphs", (command) => {
    const source = document(`First.\r\n\r\n${command} % kept\r\n\r\nSecond.`);
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.content.content!.map((node) => node.attrs?.kind ?? node.type)).toEqual([
      "paragraph",
      "switch",
      "paragraph",
    ]);
    expect(
      applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))
        ?.source,
    ).toBe(source);
    expectNarrow(source, "Second", "Next");
  });

  it("keeps lineno's star and starting number in the piece and never lets typing fill them", () => {
    // The review's probes: [10] showed as prose, and typed [99] became the line number.
    const pieceAndText = (body: string) =>
      projectLatexVisualDocument(document(body)).content.content!.map((node) =>
        node.attrs?.kind === "switch" ? node.attrs.raw : walk(node).find((n) => n.text)?.text,
      );
    expect(pieceAndText("\\linenumbers[10] Hello")).toEqual(["\\linenumbers[10]", "Hello"]);
    expect(pieceAndText("\\linenumbers*\r\n[5] Hello")).toEqual(["\\linenumbers*\r\n[5]", "Hello"]);
    // After a blank line the bracket is the next paragraph's text.
    expect(pieceAndText("\\linenumbers\n\n[5] Hello")).toEqual(["\\linenumbers", "[5] Hello"]);
    const open = document("\\linenumbers Hello");
    expectNarrow(open, "Hello", "Hello there");
    expectNarrow(document("\\linenumbers[10] Hello"), "Hello", "[99]Hello");
  });

  it("keeps a typed [ or * after \\linenumbers as prose with {}, at the first keystroke", () => {
    // The re-check's probes: a lone [ was saved as the option's start, a comment line was
    // taken for a paragraph break, and * after a space became the star.
    const pieceAndText = (source: string) =>
      projectLatexVisualDocument(source).content.content!.map((node) =>
        node.attrs?.kind === "switch" ? node.attrs.raw : walk(node).find((n) => n.text)?.text,
      );
    expect(pieceAndText(document("\\linenumbers\n% review\n[5] Hello"))).toEqual([
      "\\linenumbers\n% review\n[5]",
      "Hello",
    ]);
    expect(pieceAndText(document("\\linenumbers *Hello"))).toEqual(["\\linenumbers *", "Hello"]);
    for (const [body, typed, saved] of [
      ["\\linenumbers Hello", "[Hello", "\\linenumbers{} [Hello"],
      ["\\linenumbers Hello", "[99]Hello", "\\linenumbers{} [99]Hello"],
      ["\\linenumbers Hello", "*Hello", "\\linenumbers{} *Hello"],
      ["\\linenumbers\n% review\nHello", "[99]Hello", "\\linenumbers{}\n% review\n[99]Hello"],
    ] as const) {
      const source = document(body);
      const projection = projectLatexVisualDocument(source);
      const changed = applyLatexVisualDocumentChange(
        source,
        projection,
        editText(projection.content, "Hello", typed),
      )?.source;
      expect(changed, typed).toBe(document(saved));
      // Reopened, the switch is unchanged and the typed text is prose.
      expect(pieceAndText(changed!).at(-1)).toBe(typed);
    }
  });

  it("keeps the gap and comment lines after \\linenumbers{} through the next edits", () => {
    // The re-check's probes: after the first save, typing 9 or a Backspace removed the space,
    // and joined a % note line to the command; the edit is chained on the returned projection.
    for (const [body, first, saved] of [
      ["\\linenumbers Hello", "\\linenumbers{} [Hello", "\\linenumbers{} "],
      [
        "\\linenumbers\n% note\nHello",
        "\\linenumbers{}\n% note\n[Hello",
        "\\linenumbers{}\n% note\n",
      ],
    ] as const) {
      const source = document(body);
      const opened = projectLatexVisualDocument(source);
      const typed = applyLatexVisualDocumentChange(
        source,
        opened,
        editText(opened.content, "Hello", "[Hello"),
      )!;
      expect(typed.source).toBe(document(first));
      for (const [next, written] of [
        ["[9Hello", "[9Hello"],
        ["Hello", "Hello"],
      ] as const) {
        const again = applyLatexVisualDocumentChange(
          typed.source,
          typed.projection,
          editText(typed.projection.content, "[Hello", next),
        );
        expect(again?.source, `${body} ${next}`).toBe(document(saved + written));
      }
    }
  });

  it("reads \\cleardoublepage as a page break", () => {
    const kinds = projectLatexVisualDocument(
      document("Text.\n\n\\cleardoublepage\n\nAfter."),
    ).content.content!.map((node) => node.attrs?.kind ?? node.type);
    expect(kinds).toEqual(["paragraph", "pagebreak", "paragraph"]);
  });

  it("folds a comment environment into a piece only where it prints nothing", () => {
    const body = "Text.\n\n\\begin{comment}\nHidden $x$ and \\mystery.\n\\end{comment}\n\nAfter.";
    const withPackage = (preamble: string) =>
      projectLatexVisualDocument(
        `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`,
      );
    const folded = withPackage("\\usepackage{comment}");
    expect(folded.rawBlocks).toBe(0);
    expect(folded.content.content!.map((node) => node.attrs?.kind ?? node.type)).toEqual([
      "paragraph",
      "switch",
      "paragraph",
    ]);
    // Unknown without the package; printed when the preamble includes it.
    expect(withPackage("").rawBlocks).toBe(1);
    expect(withPackage("\\usepackage{comment}\\includecomment{comment}").rawBlocks).toBe(1);
  });

  it("protects the rest of a verbatim.sty comment's closing line", () => {
    // The re-check's probe: verbatim.sty discards what follows \end{comment} on its line, so
    // "dropped" is never shown as prose; "After." stays editable.
    const body = "\\begin{comment}\nignored\n  \\end{comment} dropped\n\nAfter.";
    const source = `\\documentclass{article}\n\\usepackage{verbatim}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const projection = projectLatexVisualDocument(source);
    expect(projection.content.content!.map((node) => node.attrs?.kind ?? node.type)).toEqual([
      "switch",
      "paragraph",
    ]);
    expect(projection.blocks.map((block) => block.source)).toEqual([
      "\\begin{comment}\nignored\n  \\end{comment} dropped",
      "After.",
    ]);
    expect(
      applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))
        ?.source,
    ).toBe(source);
  });

  it("ends a verbatim.sty comment at its first close, indented or not", () => {
    // The re-check's probe: with verbatim alone an indented close ends the environment,
    // so "After." stays an editable paragraph instead of source to the end of the body.
    const body = "\\begin{comment}\nignored\n  \\end{comment}\n\nAfter.";
    const source = (packages: string) =>
      `\\documentclass{article}\n${packages}\\begin{document}\n${body}\n\\end{document}\n`;
    const verbatim = projectLatexVisualDocument(source("\\usepackage{verbatim}\n"));
    expect(verbatim.content.content!.map((node) => node.attrs?.kind ?? node.type)).toEqual([
      "switch",
      "paragraph",
    ]);
    expect(verbatim.blocks.map((block) => block.source)).toEqual([
      "\\begin{comment}\nignored\n  \\end{comment}",
      "After.",
    ]);
    // With comment.sty loaded too, the indented line does not close it.
    const both = projectLatexVisualDocument(
      source("\\usepackage{verbatim}\n\\usepackage{comment}\n"),
    );
    expect(both.blocks).toHaveLength(1);
    expect(both.rawBlocks).toBe(1);
  });

  it("keeps a comment environment protected through its real end", () => {
    // The review's probe: comment.sty ends only at a line of its own, so "fake" and "Hidden"
    // never print; an earlier \\end{comment} with text after it must not expose them.
    const body =
      "\\begin{comment}\nignored\n\\end{comment} fake\n\nHidden\n\n\\end{comment}\n\nAfter.";
    const source = `\\documentclass{article}\n\\usepackage{comment}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const projection = projectLatexVisualDocument(source);
    const kinds = projection.content.content!.map((node) => node.attrs?.kind ?? node.type);
    expect(kinds).toEqual(["latexRawBlock", "paragraph"]);
    expect(projection.blocks[0]!.source).toBe(body.slice(0, body.lastIndexOf("\n\nAfter")));
    expect(
      applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))
        ?.source,
    ).toBe(source);
    // An empty one, and one closed on its own line, fold as before.
    const folded = projectLatexVisualDocument(
      source.replace(body, "\\begin{comment}\n\\end{comment}\n\nAfter."),
    );
    expect(folded.content.content!.map((node) => node.attrs?.kind ?? node.type)).toEqual([
      "switch",
      "paragraph",
    ]);
  });
});
