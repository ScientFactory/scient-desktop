import type { JSONContent } from "@tiptap/core";
import {
  walk as nodes,
  project,
  edit as editDocument,
  expectReversible,
} from "./latexVisualDocument.testkit";
import { describe, expect, it } from "vite-plus/test";
import { titleEntries, typeInTitleField } from "./latexTitleBlock.testkit";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { renameLatexLabel } from "./latexLabelAuthoring";
import { withLatexFieldEdits } from "./latexEditRanges";
import { latexListOptionsWith, parseLatexListOptions } from "./latexListOptions";
import {
  applyLatexVisualDocumentChange,
  latexCitationParts,
  latexCitationSource,
  latexFootnoteSource,
  latexInlineCommandSource,
  latexReferenceRetargetable,
  latexSourceEditKeepsLocks,
  latexProseEditBase,
  latexTableInlineContent,
  projectLatexVisualDocument,
  serializeLatexVisualBlock,
} from "./latexVisualDocument";

// An accepted Visual edit changes only the bytes the person changed. Where a
// field cannot guarantee that, it opens locked instead.

const r = String.raw;
const document = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble ? `${preamble}\n` : ""}\\begin{document}\n${body}\n\\end{document}`;

/** Applies `action` to the first block and returns the accepted source, or null when refused. */
const edit = (source: string, action: (block: JSONContent, doc: JSONContent) => void) =>
  editDocument(source, (doc) => action(doc.content![0]!, doc));

function firstBlock(source: string): JSONContent {
  return projectLatexVisualDocument(source).content.content![0]!;
}

/** Locked: exact source, or a preview whose fields are not editable. */
function locked(block: JSONContent): boolean {
  return block.type === "latexRawBlock" || block.attrs?.editable === false;
}

/** What a nested rich field writes back after `update` changes its first text run. */
function fieldValue(source: string, update: (text: string) => string): string {
  const content = latexTableInlineContent(source);
  if (!content) throw new Error(`not an inline field: ${source}`);
  const paragraph = structuredClone({ type: "paragraph", content });
  const run = nodes(paragraph).find((node) => node.text !== undefined)!;
  run.text = update(run.text!);
  return serializeLatexVisualBlock(paragraph)!;
}

function editCell(source: string, row: number, column: number, update: (text: string) => string) {
  return edit(source, (node) => {
    const cells = node.attrs!.rows[row] as string[];
    cells[column] = fieldValue(cells[column]!, update);
  });
}

const graphicx = "\\usepackage{graphicx}";
const appendCaption = (node: JSONContent) => {
  node.attrs!.caption += "X";
};

const appendToItem = (index: number) => (node: JSONContent) => {
  node.attrs!.items[index].body += "X";
};
const appendX = (text: string) => `${text}X`;

describe("comments inside nested fields", () => {
  it("never treats a commented-out description item as an item", () => {
    const body = r`\begin{description}
\item[A] Beta
% \item[Fake] hidden
\item[B] Next
\end{description}`;
    const source = document(body);
    const block = firstBlock(source);
    expect(block.attrs?.items.map((item: { label: string }) => item.label)).toEqual(["A", "B"]);
    expect(block.attrs?.editable).toBe(true);
    expect(edit(source, appendToItem(0))).toBe(document(body.replace("Beta", "BetaX")));
    expect(edit(source, appendToItem(1))).toBe(document(body.replace("Next", "NextX")));
  });

  it("keeps a comment before the first description item in place", () => {
    const body =
      "\\begin{description}\n% \\item[Old] outdated\n\\item[New] latest\n\\end{description}";
    const source = document(body);
    expect(firstBlock(source).attrs?.items).toEqual([{ label: "New", body: "latest" }]);
    expect(edit(source, appendToItem(0))).toBe(document(body.replace("latest", "latestX")));
  });

  it("locks a description whose item text contains a comment", () => {
    const source = document(
      "\\begin{description}\n\\item[A] Beta % note\nnext\n\\end{description}",
    );
    expect(locked(firstBlock(source))).toBe(true);
  });

  it("locks only the table cell that continues after a comment", () => {
    for (const cell of [
      "Beta% note\nnext $x$",
      "Beta% note\n\\textbf{next}",
      "Beta% note\nnext% note2\nmore",
    ]) {
      const source = document(`\\begin{tabular}{ll}${cell} & B\\\\\\end{tabular}`);
      const block = firstBlock(source);
      expect(block.attrs?.editable).toBe(true);
      expect(block.attrs?.cellRanges[0][0]).toBeNull();
      expect(block.attrs?.sourceMeta.lockedCells[0][0]).toBe(cell);
      expect(editCell(source, 0, 1, appendX)).toBe(source.replace("B\\\\", "BX\\\\"));
      expect(
        edit(source, (node) => {
          node.attrs!.rows[0][0] = "Beta";
        }),
      ).toBeNull();
    }
  });

  it("keeps a comment after a row break with its row and edits the next row's cell", () => {
    for (const ending of ["\n", "\r\n"]) {
      const body = `\\begin{tabular}{ll}${ending}A & B\\\\ % keep${ending}C & D\\\\${ending}\\end{tabular}`;
      const source = document(body);
      const block = firstBlock(source);
      expect(block.attrs?.editable).toBe(true);
      expect(block.attrs?.rows).toEqual([
        ["A", "B"],
        ["C", "D"],
      ]);
      expect(editCell(source, 1, 0, appendX)).toBe(document(body.replace("C &", "CX &")));
    }
  });

  it("keeps a comment at the end of a cell outside the edited text", () => {
    const body = "\\begin{tabular}{ll}\nA & B % note\n\\\\\nC & D\\\\\n\\end{tabular}";
    const source = document(body);
    expect(editCell(source, 0, 1, appendX)).toBe(document(body.replace("B %", "BX %")));
  });

  it("treats an escaped percent sign as cell text", () => {
    const body = "\\begin{tabular}{ll}\n50\\% & B\\\\\n\\end{tabular}";
    const source = document(body);
    expect(firstBlock(source).attrs?.editable).toBe(true);
    expect(editCell(source, 0, 1, appendX)).toBe(document(body.replace("B\\\\", "BX\\\\")));
  });

  it("locks the comment in a title, author or date and edits the text beside it", () => {
    for (const key of ["title", "author", "date"]) {
      const preamble = `\\title{Title}\n\\author{Author}\n\\date{Date}`.replace(
        `{${key[0]!.toUpperCase()}${key.slice(1)}}`,
        "{Alpha% secret\nBeta}",
      );
      const source = document("\\maketitle", preamble);
      const entry = titleEntries(firstBlock(source)).find((item) => item.name === key)!;
      // The comment is a locked piece that shows nothing.
      expect(entry.pieces).toEqual([
        { text: "Alpha", editable: true },
        { text: "", editable: false },
        { text: "Beta", editable: true },
      ]);
      expect(
        edit(source, (node) => typeInTitleField(node, key, (text) => `${text}X`, { piece: 0 })),
      ).toBe(document("\\maketitle", preamble.replace("Alpha%", "AlphaX%")));
    }
  });

  it("locks a figure or table caption that contains a comment", () => {
    const figure = document(
      "\\begin{figure}\n\\centering\n\\includegraphics{f}\n\\caption{Beta% SECRET\nnext}\n\\end{figure}",
      "\\usepackage{graphicx}",
    );
    const table = document(
      "\\begin{table}\n\\caption{Beta% SECRET\nnext}\n\\begin{tabular}{ll}A & B\\\\\n\\end{tabular}\n\\end{table}",
    );
    expect(firstBlock(figure).attrs?.sourceMeta?.captionLocked).toBe(true);
    for (const source of [figure, table]) {
      const changed = edit(source, appendCaption);
      expect(changed).toBeNull();
    }
  });

  it("locks a footnote whose text contains a comment", () => {
    const source = document("Note\\footnote{Beta% keep\nnext}.");
    const footnote = nodes(firstBlock(source)).find((node) => node.attrs?.name === "footnote");
    expect(footnote).toBeDefined();
    expect(latexTableInlineContent(String(footnote!.attrs!.argument))).toBeNull();
  });

  it("still edits a footnote without comments in place", () => {
    const source = document("Note\\footnote{Beta one}.");
    expect(
      edit(source, (block) => {
        const attrs = nodes(block).find((node) => node.attrs?.name === "footnote")!.attrs!;
        attrs.argument = fieldValue(attrs.argument, (text) => `${text}X`);
        attrs.raw = latexInlineCommandSource("footnote", attrs.argument, "", attrs.raw);
      }),
    ).toBe(document("Note\\footnote{Beta oneX}."));
  });
});

describe("caption edits", () => {
  it.each([
    [
      "a bold figure caption",
      "\\begin{figure}\n\\centering\n\\includegraphics{f}\n\\caption{\\textbf{Beta}}\n\\end{figure}",
      graphicx,
    ],
    [
      "an unaligned figure",
      "\\begin{figure}\n\\includegraphics{f}\n\\caption{Beta}\n\\end{figure}",
      graphicx,
    ],
    [
      "an indented figure",
      "\\begin{figure}\n  \\includegraphics{f}\n  \\caption{Beta}\n\\end{figure}",
      graphicx,
    ],
    [
      "a centred CRLF figure with a label",
      "\\begin{figure}[htbp]\r\n\\centering\r\n  \\includegraphics[width=.5\\linewidth]{f}\r\n\\caption{Beta}\\label{fig:a}\r\n\\end{figure}",
      graphicx,
    ],
    [
      "a caption before its image",
      "\\begin{figure}\n\\caption{Beta}\n\\includegraphics{f}\n\\end{figure}",
      graphicx,
    ],
    [
      "a bold table caption",
      "\\begin{table}\n  \\caption{\\textbf{Beta}}\n  \\begin{tabular}{ll}A & B\\\\\n  \\end{tabular}\n\\end{table}",
      "",
    ],
  ])("changes only the caption text in %s", (_name, body, preamble) => {
    expect(edit(document(body, preamble), appendCaption)).toBe(
      document(body.replace("{Beta}", "{BetaX}"), preamble),
    );
  });

  it("changes only a figure's label text", () => {
    const body =
      "\\begin{figure}\n  \\includegraphics{f}\n  \\caption{Beta}\\label{fig:a}\n\\end{figure}";
    expect(editFigure(document(body, graphicx), { label: "fig:b" })).toBe(
      document(body.replace("fig:a", "fig:b"), graphicx),
    );
  });

  it("locks a figure caption that mixes text and formatting", () => {
    const source = document(
      "\\begin{figure}\n\\includegraphics{f}\n\\caption{See \\textbf{Beta} here}\n\\end{figure}",
      graphicx,
    );
    const changed = edit(source, appendCaption);
    expect(changed === null || changed.includes("\\textbf{Beta}")).toBe(true);
  });
});

describe("source spelling in edited fields", () => {
  const spellings = ["Beta~one", "Beta--one", "Beta---one", "Beta \\ae{} one", "Beta~3--5"];

  it("keeps the spelling of unchanged text in a table cell", () => {
    for (const cell of spellings) {
      const body = `\\begin{tabular}{ll}\n${cell} & B\\\\\n\\end{tabular}`;
      expect(editCell(document(body), 0, 0, appendX)).toBe(
        document(body.replace(`${cell} &`, `${cell}X &`)),
      );
    }
  });

  it("keeps the spelling of unchanged text in a description item", () => {
    for (const text of spellings) {
      const body = `\\begin{description}\n\\item[A] ${text}\n\\end{description}`;
      expect(edit(document(body), appendToItem(0))).toBe(document(body.replace(text, `${text}X`)));
    }
  });

  it("keeps the spelling of unchanged text in figure and table captions", () => {
    for (const text of spellings) {
      for (const [body, preamble] of [
        [
          `\\begin{figure}\n\\centering\n\\includegraphics{f}\n\\caption{${text}}\n\\end{figure}`,
          "\\usepackage{graphicx}",
        ],
        [
          `\\begin{table}\n\\caption{${text}}\n\\begin{tabular}{ll}A & B\\\\\n\\end{tabular}\n\\end{table}`,
          "",
        ],
      ] as const) {
        expect(edit(document(body, preamble), appendCaption)).toBe(
          document(body.replace(`{${text}}`, `{${text}X}`), preamble),
        );
      }
    }
  });

  it("keeps the spelling of unchanged text in a footnote", () => {
    for (const text of spellings) {
      const source = document(`Note\\footnote{${text}}.`);
      expect(
        edit(source, (block) => {
          const attrs = nodes(block).find((node) => node.attrs?.name === "footnote")!.attrs!;
          attrs.argument = fieldValue(attrs.argument, appendX);
          attrs.raw = latexInlineCommandSource("footnote", attrs.argument, "", attrs.raw);
        }),
      ).toBe(document(`Note\\footnote{${text}X}.`));
    }
  });

  it("keeps the spelling of unchanged text in a title, author or explicit date", () => {
    for (const text of spellings) {
      for (const key of ["title", "author", "date"]) {
        const preamble = `\\title{Paper}\n\\author{A}\n\\date{2026}`.replace(
          { title: "{Paper}", author: "{A}", date: "{2026}" }[key]!,
          `{${text}}`,
        );
        expect(
          edit(document("\\maketitle", preamble), (node) =>
            typeInTitleField(node, key, appendX, { piece: "last" }),
          ),
        ).toBe(document("\\maketitle", preamble.replace(`{${text}}`, `{${text}X}`)));
      }
    }
  });
});

describe("field edits that change more than an append", () => {
  it("replaces a word between a nonbreaking space and a dash", () => {
    const body = "\\begin{tabular}{ll}\nBeta~one--two & B\\\\\n\\end{tabular}";
    expect(editCell(document(body), 0, 0, (text) => text.replace("one", "three"))).toBe(
      document(body.replace("one", "three")),
    );
  });

  it("escapes a typed percent sign and keeps a formula in the cell", () => {
    const body = "\\begin{tabular}{ll}\nBeta $x$ & B\\\\\n\\end{tabular}";
    expect(editCell(document(body), 0, 0, (text) => `${text}5%`)).toBe(
      document(body.replace("Beta $x$", "Beta 5\\%$x$")),
    );
  });
});

describe("text next to a control word", () => {
  const twoMacros = "\\newcommand{\\foo}{Foo}\\newcommand{\\footest}{Other}";

  function editAfterMacro(source: string, from: string, to: string) {
    return edit(source, (block) => {
      const text = block.content![1]!;
      expect(text.text).toBe(from);
      text.text = to;
    });
  }

  it("draws a macro and the word after it as TeX prints them", () => {
    for (const preamble of ["\\newcommand{\\foo}{Foo}", twoMacros]) {
      // TeX skips the space after \foo and prints "Footest"; the space is part of the atom.
      for (const [body, typed] of [
        ["\\foo test", "\\foo Xtest"],
        ["\\foo\ttest", "\\foo\tXtest"],
        ["\\LaTeX test", "\\LaTeX Xtest"],
      ] as const) {
        const source = document(body, preamble);
        const changed = editAfterMacro(source, "test", "Xtest");
        expect(changed).toBe(document(typed, preamble));
      }
      // The review's probe: a space typed after the skipped one is saved so that it prints,
      // keeping the bytes already there.
      for (const [body, typed, atom] of [
        ["A \\foo test.", "A \\foo {} andtest.", "\\foo "],
        ["A \\LaTeX test.", "A \\LaTeX {} andtest.", "\\LaTeX "],
        ["A \\LaTeX\ttest.", "A \\LaTeX\t{} andtest.", "\\LaTeX\t"],
        // Deleting the word before a space leaves that space printing.
        ["A \\LaTeX and test.", "A \\LaTeX {} test.", "\\LaTeX "],
      ] as const) {
        const source = document(body, preamble);
        const changed = edit(source, (block) => {
          block.content![2]!.text = block.content![2]!.text!.replace(/^(?:and )?test/u, (word) =>
            word === "test" ? " andtest" : " test",
          );
        });
        expect(changed, body).toBe(document(typed, preamble));
        // Reopened, the typed space is shown after the drawn macro.
        expect(firstBlock(changed!).content!.map((node) => node.text ?? node.attrs?.raw)).toEqual([
          "A ",
          atom,
          typed.slice(typed.indexOf("{}") + 2),
        ]);
      }
      expect(firstBlock(document("\\foo\\ test", preamble)).content![1]!.text).toBe(" test");
      const changed = editAfterMacro(document("\\foo{} test", preamble), " test", "test");
      expect(changed).toBe(document("\\foo{}test", preamble));
      const macro = nodes(projectLatexVisualDocument(changed!).content).find(
        (node) => node.attrs?.name === "proseMacro",
      );
      expect(macro?.attrs?.argument).toBe("foo");
      // Deleting a visible separator creates the one TeX needs: "Foo.test" to "Footest".
      const joined = editAfterMacro(document("\\foo.test", preamble), ".test", "test");
      expect(joined).toBe(document("\\foo{}test", preamble));
      expect(firstBlock(joined!).content!.map((node) => node.attrs?.argument ?? node.text)).toEqual(
        ["foo", "test"],
      );
    }
  });

  it("keeps a macro separate when the text between it and a word is deleted", () => {
    const source = document("\\foo{} and test", twoMacros);
    const changed = edit(source, (block) => {
      block.content![1]!.text = block.content![1]!.text!.replace(" and ", "");
    });
    expect(changed).toBe(document("\\foo{}test", twoMacros));
  });

  it("keeps a typed letter out of a preceding control word", () => {
    for (const letter of ["X", "é", "א"]) {
      const source = document("\\foo{} test", twoMacros);
      const changed = edit(source, (block) => {
        block.content![1]!.text = `${letter}${block.content![1]!.text}`;
      });
      expect(changed).toBe(document(`\\foo{}${letter} test`, twoMacros));
    }
  });

  it("keeps a macro separate from a following Unicode letter", () => {
    for (const word of ["א", "éclair", "α"]) {
      const preamble = `\\newcommand{\\foo}{Foo}\\newcommand{\\foo${word[0]}}{Other}`;
      expect(firstBlock(document(`\\foo ${word}`, preamble)).content![1]!.text).toBe(word);
      const source = document(`\\foo{} ${word}`, preamble);
      const changed = editAfterMacro(source, ` ${word}`, word);
      expect(changed).toBe(document(`\\foo{}${word}`, preamble));
      const reopened = nodes(projectLatexVisualDocument(changed!).content);
      expect(reopened.find((node) => node.attrs?.name === "proseMacro")?.attrs?.argument).toBe(
        "foo",
      );
      // Deleting a visible separator creates the one TeX needs.
      const joined = editAfterMacro(document(`\\foo.${word}`, preamble), `.${word}`, word);
      expect(joined).toBe(document(`\\foo{}${word}`, preamble));
      expect(firstBlock(joined!).content!.map((node) => node.attrs?.argument ?? node.text)).toEqual(
        ["foo", word],
      );
    }
  });

  it("never reads a control word followed by a Unicode letter as the shorter macro", () => {
    const source = document("\\fooא", "\\newcommand{\\foo}{Foo}");
    expect(firstBlock(source).type).toBe("latexRawBlock");
  });

  it("keeps a drawn macro that ends its line inside the paragraph", () => {
    const preamble = [
      "\\newcommand{\\foo}{Foo}",
      "\\newcommand{\\en}[1]{\\textbf{#1}}",
      "\\newcommand{\\sep}{\\par\\medskip}",
      "\\newcommand{\\myhead}[1]{{\\large\\bfseries #1}}",
    ].join("\n");
    const inline = (body: string) =>
      projectLatexVisualDocument(document(body, preamble)).blocks.map((block) =>
        (block.node.content ?? []).map((node) => node.text ?? node.attrs?.raw),
      );
    // The review's probe: one line end is a space, so TeX prints one paragraph, "A Footest."
    expect(inline("A \\foo\ntest.")).toEqual([["A ", "\\foo\n", "test."]]);
    expect(inline("Text\n\\foo\nmore.")).toEqual([["Text ", "\\foo\n", "more."]]);
    expect(inline("Text\n\\en{x}\nmore.")).toEqual([["Text ", "\\en{x}", " more."]]);
    const source = document("A \\foo\ntest.", preamble);
    expect(
      edit(source, (block) => {
        block.content![2]!.text = "test now.";
      }),
    ).toBe(document("A \\foo\ntest now.", preamble));
    // A macro that ends the paragraph or styles a heading still starts its own block.
    expect(inline("Text\n\\sep\nmore.")).toHaveLength(3);
    expect(inline("Text\n\\myhead{Title}\nmore.")).toHaveLength(3);
  });

  it("deletes the gap between a macro and a number", () => {
    const preamble = "\\newcommand{\\foo}{Foo}";
    expect(firstBlock(document("\\foo 123", preamble)).content![1]!.text).toBe("123");
    const changed = editAfterMacro(document("\\foo{} 123", preamble), " 123", "123");
    expect(changed).toBe(document("\\foo{}123", preamble));
    const reopened = firstBlock(changed!);
    expect(reopened.type).toBe("paragraph");
    expect(reopened.content?.map((node) => node.attrs?.argument ?? node.text)).toEqual([
      "foo",
      "123",
    ]);
    // Deleting a visible separator before a number needs none: a digit ends the name.
    const joined = editAfterMacro(document("\\foo.123", preamble), ".123", "123");
    expect(joined).toBe(document("\\foo123", preamble));
    expect(firstBlock(joined!).content?.map((node) => node.attrs?.argument ?? node.text)).toEqual([
      "foo",
      "123",
    ]);
  });
});

describe("packages for inserted content", () => {
  /** Inserts the last inline node of `Start <content>` after Alpha. */
  const insertInline = (content: string, preamble = "") =>
    edit(document("Alpha", preamble), (block) => {
      block.content!.push(firstBlock(`Start ${content}`).content!.at(-1)!);
    });
  const insertBlock = (source: string) =>
    edit(document("Alpha"), (_, doc) => {
      const block = structuredClone(firstBlock(source));
      block.attrs!.sourceId = null;
      doc.content!.push(block);
    });

  it("adds no package for base LaTeX math", () => {
    for (const math of ["$\\frac{a}{b}$", "$\\mathbf{a}$", "$\\mathrm{a}$", "$\\hat{a}$"]) {
      const changed = insertInline(math);
      expect(changed).toContain(math);
      expect(changed).not.toContain("\\usepackage");
    }
    for (const display of ["\\[\n\\frac{a}{b}\n\\]", "\\[\n\\mathbf{a}\n\\]"]) {
      const changed = insertBlock(display);
      expect(changed).toContain(display);
      expect(changed).not.toContain("\\usepackage");
    }
  });

  it("adds no package for an unstarred equation", () => {
    const changed = insertBlock("\\begin{equation}x=1\\end{equation}");
    expect(changed).toContain("x=1");
    expect(changed).not.toContain("\\usepackage");
  });

  it("still adds amsmath where amsmath is needed", () => {
    expect(insertInline("$\\dfrac{a}{b}$")).toContain("\\usepackage{amsmath}");
    expect(insertInline("$\\binom{a}{b}$")).toContain("\\usepackage{amsmath}");
    expect(insertBlock("\\begin{equation*}x=1\\end{equation*}")).toContain("\\usepackage{amsmath}");
    expect(insertBlock("\\begin{align}x&=1\\end{align}")).toContain("\\usepackage{amsmath}");
  });

  it("adds nothing for a link address when url or hyperref is loaded", () => {
    for (const preamble of ["\\usepackage{url}", "\\usepackage{hyperref}"]) {
      const changed = insertInline("\\url{https://example.org}", preamble);
      expect(changed).toBe(document("Alpha\\url{https://example.org}", preamble));
    }
  });

  it("adds only url for a link address in a document without either", () => {
    const changed = insertInline("\\url{https://example.org}");
    expect(changed).toContain("\\usepackage{url}");
    expect(changed).not.toContain("hyperref");
  });
});

describe("display formula edits", () => {
  it("replaces a formula that also occurs inside its own wrapper", () => {
    for (const tex of ["a", "b", "e", "g", "i", "n", "o", "q", "t", "u", "x", "a+b", "\\alpha"]) {
      for (const [open, close] of [
        ["\\begin{equation}", "\\end{equation}"],
        ["\\begin{equation}\n  ", "\n\\end{equation}"],
        ["\\[ ", " \\]"],
        ["$$", "$$"],
      ]) {
        const source = document(`${open}${tex}${close}`, "\\usepackage{amsmath}");
        expect(
          edit(source, (node) => {
            node.attrs!.tex = "z+1";
          }),
        ).toBe(document(`${open}z+1${close}`, "\\usepackage{amsmath}"));
      }
    }
  });
});

/** Types `X` after the first text run's `Beta`, and after the paragraph's last run. */
function typeAround(source: string) {
  const projection = projectLatexVisualDocument(source);
  const block = projection.content.content![0]!;
  expect(block.type).toBe("paragraph");
  return [
    edit(source, (node) => {
      const run = node.content!.find((child) => child.text?.includes("Beta"))!;
      run.text = run.text!.replace("Beta", "BetaX");
    }),
    edit(source, (node) => {
      const last = node.content!.at(-1)!;
      if (last.type === "text") last.text += "X";
      else node.content!.push({ type: "text", text: "X" });
    }),
  ];
}

describe("cleveref references", () => {
  const preamble = "\\usepackage{hyperref}\n\\usepackage{cleveref}";

  it("keeps \\cref and \\Cref as protected pieces in an editable paragraph", () => {
    for (const reference of ["\\cref{fig:test}", "\\Cref{fig:test}", "\\cref{fig:a,fig:b}"]) {
      const source = document(`Beta ${reference} and more.`, preamble);
      const atom = nodes(firstBlock(source)).find((node) => node.type === "latexInlineCommand");
      expect(atom?.attrs?.raw).toBe(reference);
      expect(typeAround(source)).toEqual([
        document(`BetaX ${reference} and more.`, preamble),
        document(`Beta ${reference} and more.X`, preamble),
      ]);
    }
  });

  it("types directly after a reference without changing it", () => {
    const source = document("Beta \\cref{fig:test}", preamble);
    expect(typeAround(source)[1]).toBe(document("Beta \\cref{fig:test}X", preamble));
  });
});

describe("citation forms", () => {
  const natbib = "\\usepackage{natbib}";
  const biblatex = "\\usepackage{biblatex}";

  it("keeps each citation form as a protected piece in an editable paragraph", () => {
    for (const [citation, preamble] of [
      ["\\cite[see][p. 2]{key}", natbib],
      ["\\cite[see][p.~2]{key}", biblatex],
      ["\\cite[p. 2]{key}", ""],
      ["\\autocite[see][p. 2]{key}", biblatex],
      ["\\autocite{key,other}", biblatex],
      ["\\footcite[p. 2]{key}", biblatex],
      ["\\citealp{key}", natbib],
      ["\\citealt[see][]{key}", natbib],
      ["\\citenum{key}", natbib],
      ["\\citep*{key}", natbib],
      ["\\citet*[p. 2]{key}", natbib],
      ["\\citep*[see][p. 2]{key}", natbib],
      ["\\parencite*{key}", biblatex],
    ] as const) {
      const source = document(`Beta ${citation} and more.`, preamble);
      const atom = nodes(firstBlock(source)).find((node) => node.type === "latexInlineCommand");
      expect(atom?.attrs?.raw).toBe(citation);
      expect(typeAround(source)).toEqual([
        document(`BetaX ${citation} and more.`, preamble),
        document(`Beta ${citation} and more.X`, preamble),
      ]);
    }
  });

  it("changes a starred citation's keys without dropping its star or notes", () => {
    const source = document("Beta \\citep*[see][p. 2]{key}.", natbib);
    expect(
      edit(source, (block) => {
        const atom = nodes(block).find((node) => node.type === "latexInlineCommand")!;
        atom.attrs!.argument = "key,other";
        atom.attrs!.raw = latexInlineCommandSource(
          atom.attrs!.name,
          "key,other",
          "",
          atom.attrs!.raw,
        );
      }),
    ).toBe(document("Beta \\citep*[see][p. 2]{key,other}.", natbib));
  });
});

describe("citation controls", () => {
  const natbib = "\\usepackage{natbib}";
  /** The atom of the first citation, changed as the controls change it. */
  const citationEdit = (body: string, change: (attrs: Record<string, any>) => void) =>
    edit(document(body, natbib), (block) => {
      change(nodes(block).find((node) => node.type === "latexInlineCommand")!.attrs!);
    });
  /** Note → Apply: the form's fields start from the decoded notes and are re-encoded. */
  const applyNotes = (attrs: Record<string, any>, before: string | null, after: string | null) => {
    const notes = latexCitationParts(attrs.raw)!.notes;
    const decoded = (note: string | undefined) =>
      note === undefined ? "" : (firstBlock(document(note)).content?.[0]?.text ?? "");
    const prefix = before ?? decoded(notes.length === 2 ? notes[0] : undefined);
    const suffix = after ?? decoded(notes.at(-1));
    const next = prefix ? [prefix, suffix] : suffix ? [suffix] : [];
    attrs.raw = latexCitationSource(attrs.raw, { name: attrs.name, notes: next });
  };
  /** Add reference / remove reference. */
  const setKeys = (attrs: Record<string, any>, keys: string[]) => {
    attrs.raw = latexInlineCommandSource(attrs.name, keys.join(","), "", attrs.raw);
    attrs.argument = latexCitationParts(attrs.raw)!.argument;
  };

  it("changes only the page note and keeps the star, gaps and other note", () => {
    for (const [before, after] of [
      ["Beta \\citep*[see][p. 2]{key}.", "Beta \\citep*[see][p. 3]{key}."],
      ["Beta \\citep* [see--also] [p. 2] {key}.", "Beta \\citep* [see--also] [p. 3] {key}."],
      ["Beta \\citep*[see][p.~2]{key}.", "Beta \\citep*[see][p.~3]{key}."],
    ]) {
      const page = before!.includes("~") ? "p.\u00a03" : "p. 3";
      expect(citationEdit(before!, (attrs) => applyNotes(attrs, null, page))).toBe(
        document(after!, natbib),
      );
    }
  });

  it("adds or removes a prenote without touching the rest", () => {
    expect(
      citationEdit("Beta \\citep* [see] [p. 2] {key}.", (attrs) => applyNotes(attrs, "", null)),
    ).toBe(document("Beta \\citep* [p. 2] {key}.", natbib));
    expect(
      citationEdit("Beta \\citep* [p. 2] {key}.", (attrs) => applyNotes(attrs, "see", null)),
    ).toBe(document("Beta \\citep* [see][p. 2] {key}.", natbib));
    expect(citationEdit("Beta \\citep* [p. 2] {key}.", (attrs) => applyNotes(attrs, "", ""))).toBe(
      document("Beta \\citep* {key}.", natbib),
    );
  });

  it("changes the form and keeps the notes and keys as written", () => {
    expect(
      citationEdit("Beta \\citep [see--also][p. 2]{a, b}.", (attrs) => {
        attrs.raw = latexCitationSource(attrs.raw, {
          name: "citet",
          notes: latexCitationParts(attrs.raw)!.notes,
        });
        attrs.name = "citet";
      }),
    ).toBe(document("Beta \\citet [see--also][p. 2]{a, b}.", natbib));
  });

  it("changes a starred form's command word alone, or refuses a form with no star", () => {
    // The review's probe: In text wrote \citet, which can shorten the author list.
    expect(latexCitationSource("\\citep* [p. 2] {a, b}", { name: "citet", notes: ["p. 2"] })).toBe(
      "\\citet* [p. 2] {a, b}",
    );
    expect(latexCitationSource("\\citep*{a}", { name: "citeyear" })).toBeNull();
    expect(latexCitationSource("\\parencite*{a}", { name: "textcite" })).toBeNull();
  });

  it("adds and removes keys with the existing separator", () => {
    expect(citationEdit("Beta \\citep*{a, b}.", (attrs) => setKeys(attrs, ["a", "b", "c"]))).toBe(
      document("Beta \\citep*{a, b, c}.", natbib),
    );
    expect(citationEdit("Beta \\citep*{a, b, c}.", (attrs) => setKeys(attrs, ["a", "c"]))).toBe(
      document("Beta \\citep*{a, c}.", natbib),
    );
    expect(citationEdit("Beta \\citep*{a, b}.", (attrs) => setKeys(attrs, ["a"]))).toBe(
      document("Beta \\citep*{a}.", natbib),
    );
  });

  it("moves a key earlier by swapping only the two keys", () => {
    // The review's probe: Move earlier wrote \citep{b,a,c}.
    expect(
      citationEdit("Beta \\citep{a, b,  c}.", (attrs) => setKeys(attrs, ["b", "a", "c"])),
    ).toBe(document("Beta \\citep{b, a,  c}.", natbib));
    expect(latexInlineCommandSource("citep", "a,a", "", "\\citep{a, b}")).toBe("\\citep{a, b}");
  });
});

describe("reference targets", () => {
  const preamble = "\\usepackage{hyperref}\n\\usepackage{cleveref}";
  const retarget = (body: string, target: string) =>
    edit(document(body, preamble), (block) => {
      const attrs = nodes(block).find((node) => node.type === "latexInlineCommand")!.attrs!;
      expect(latexReferenceRetargetable(attrs.raw)).toBe(true);
      attrs.argument = target;
      attrs.raw = latexInlineCommandSource(attrs.name, target, attrs.linkText ?? "", attrs.raw);
    });

  it("replaces only the key of a single-target reference", () => {
    expect(retarget("Beta \\cref  {a}.\n\n\\section{C}\\label{c}", "c")).toBe(
      document("Beta \\cref  {c}.\n\n\\section{C}\\label{c}", preamble),
    );
    expect(retarget("Beta \\ref{a}.", "c")).toBe(document("Beta \\ref{c}.", preamble));
  });

  it("keeps a reference with several targets or a comment protected", () => {
    for (const reference of ["\\cref{a%secret\n,b}", "\\cref{a,b}", "\\cref{a, b}"]) {
      const source = document(`Beta ${reference}.\n\n\\section{C}\\label{c}`, preamble);
      const atom = nodes(firstBlock(source)).find((node) => node.type === "latexInlineCommand");
      expect(atom?.attrs?.raw).toBe(reference);
      expect(latexReferenceRetargetable(reference)).toBe(false);
      expect(
        edit(source, (block) => {
          block.content![0]!.text = "BetaX ";
        }),
      ).toBe(document(`BetaX ${reference}.\n\n\\section{C}\\label{c}`, preamble));
    }
  });
});

describe("enumitem spacing options", () => {
  const enumitem = "\\usepackage{enumitem}";

  it("opens lists with spacing options editable and keeps the options", () => {
    for (const [environment, options] of [
      ["enumerate", "[label=(\\alph*),nosep]"],
      ["enumerate", "[nosep]"],
      ["itemize", "[nosep]"],
      ["itemize", "[noitemsep]"],
      ["itemize", "[nolistsep]"],
      ["itemize", "[topsep=2pt, itemsep=1pt,parsep=0pt]"],
      ["enumerate", "[noitemsep,topsep=3pt,start=2]"],
    ] as const) {
      const body = `\\begin{${environment}}${options}\n\\item Alpha\n\\item Beta\n\\end{${environment}}`;
      const source = document(body, enumitem);
      expect(firstBlock(source).type).toBe(
        environment === "itemize" ? "bulletList" : "orderedList",
      );
      expect(
        edit(source, (list) => {
          const run = nodes(list).find((node) => node.text === "Beta")!;
          run.text = "BetaX";
        }),
      ).toBe(document(body.replace("Beta", "BetaX"), enumitem));
    }
  });

  it("keeps spacing options when the numbering changes", () => {
    const body = "\\begin{enumerate}[label=(\\alph*),nosep]\n\\item Alpha\n\\end{enumerate}";
    const changed = edit(document(body, enumitem), (list) => {
      list.attrs!.start = 3;
    });
    expect(changed).toBe(
      document(
        body.replace("[label=(\\alph*),nosep]", "[start=3,label=(\\alph*),nosep]"),
        enumitem,
      ),
    );
  });

  it("opens a list with an option named after an object property as exact source", () => {
    for (const option of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      expect(parseLatexListOptions(option)).toBeNull();
      const source = document(
        `\\begin{enumerate}[${option}]\n\\item Beta\n\\end{enumerate}`,
        enumitem,
      );
      expect(firstBlock(source).type).toBe("latexRawBlock");
    }
  });

  // What the Numbering controls send for the list's option text.
  const numbering = (list: JSONContent, next: Parameters<typeof latexListOptionsWith>[1]) => {
    list.attrs!.start = next.start;
    list.attrs!.resume = next.resume;
    list.attrs!.latexListOptions =
      latexListOptionsWith(String(list.attrs!.latexListOptions ?? ""), next) || null;
  };

  it("changes only the start number's digits", () => {
    for (const eol of ["\n", "\r\n"]) {
      const body = `\\begin{enumerate}[nosep,  leftmargin=2em,${eol} start = 2, label={(\\alph*)}]${eol}\\item Beta${eol}\\end{enumerate}`;
      expect(
        edit(document(body, enumitem), (list) => {
          numbering(list, { start: 3, resume: false, label: "(\\alph*)" });
        }),
      ).toBe(document(body.replace("start = 2", "start = 3"), enumitem));
    }
  });

  it("adds or removes one numbering option and one separator", () => {
    const cases: [string, Parameters<typeof latexListOptionsWith>[1], string][] = [
      [
        "[nosep,  leftmargin=2em]",
        { start: 3, resume: false, label: null },
        "[start=3,nosep,  leftmargin=2em]",
      ],
      ["[nosep,  start=2]", { start: 1, resume: false, label: null }, "[nosep]"],
      ["[start=2,  nosep]", { start: 1, resume: false, label: null }, "[nosep]"],
      ["[nosep, label=(\\alph*)]", { start: 1, resume: false, label: null }, "[nosep]"],
      [
        "[nosep, label=(\\alph*)]",
        { start: 1, resume: false, label: "\\roman*." },
        "[nosep, label=\\roman*.]",
      ],
      ["[start=2]", { start: 1, resume: false, label: null }, ""],
      ["", { start: 4, resume: false, label: null }, "[start=4]"],
    ];
    for (const [options, next, expected] of cases) {
      const body = `\\begin{enumerate}${options}\n\\item Beta\n\\end{enumerate}`;
      expect(
        edit(document(body, enumitem), (list) => {
          numbering(list, next);
        }),
      ).toBe(document(body.replace(`{enumerate}${options}`, `{enumerate}${expected}`), enumitem));
    }
  });
});

/** Two accepted edits in a row, the second applied to the first's result as the editor does. */
function editTwice(
  source: string,
  first: (block: JSONContent) => void,
  second: (block: JSONContent) => void,
) {
  const { projection, content: doc } = project(source);
  first(doc.content![0]!);
  const change = applyLatexVisualDocumentChange(source, projection, doc);
  if (!change) return null;
  const next = structuredClone(change.projection.content);
  second(next.content![0]!);
  const again = applyLatexVisualDocumentChange(change.source, change.projection, next);
  if (again)
    expect(applyDocumentSourcePatches(change.source, again.edit.patches)).toBe(again.source);
  return again?.source ?? null;
}

const simpleFigure = (caption: string) =>
  `\\begin{figure}\n\\centering\n\\includegraphics{f}\n\\caption{${caption}}\n\\end{figure}`;
const descriptionItem = (body: string) =>
  `\\begin{description}\n\\item[A] ${body}\n\\end{description}`;
const oneCellTable = (cell: string) => `\\begin{tabular}{ll}\n${cell} & B\\\\\n\\end{tabular}`;

describe("literal text, spacing and references inside fields", () => {
  it("keeps spacing commands at a field's edges", () => {
    for (const text of ["Beta\\quad{}", "Beta\\,", "~Beta", "Beta~"]) {
      const typed = text.replace("Beta", "BetaX");
      expect(
        edit(document(simpleFigure(text), graphicx), (node) => {
          node.attrs!.caption = node.attrs!.caption.replace("Beta", "BetaX");
        }),
      ).toBe(document(simpleFigure(typed), graphicx));
      expect(
        edit(document(descriptionItem(text)), (node) => {
          node.attrs!.items[0].body = node.attrs!.items[0].body.replace("Beta", "BetaX");
        }),
      ).toBe(document(descriptionItem(typed)));
    }
  });

  it("shows literal text in a cell with its spaces and never edits that cell", () => {
    const body = oneCellTable("Beta \\verb|a  b|");
    expect(firstBlock(document(body)).attrs?.rows[0][0]).toBe("Beta \\verb|a  b|");
    expect(editCell(document(body), 0, 0, (text) => `X${text}`)).toBeNull();
  });

  it("keeps a reference or citation beside the typed text as written", () => {
    const cleveref = "\\usepackage{hyperref}\n\\usepackage{cleveref}";
    const natbib = "\\usepackage{natbib}";
    for (const [cell, preamble] of [
      ["Beta--one \\cref {a}", cleveref],
      ["Beta--one \\citep* [see]  {key}", natbib],
    ] as const) {
      const body = oneCellTable(cell);
      expect(
        edit(document(body, preamble), (node) => {
          node.attrs!.rows[0][0] = fieldValue(node.attrs!.rows[0][0], (text) => `X${text}`);
        }),
      ).toBe(document(body.replace("Beta", "XBeta"), preamble));
      const note = document(`Note\\footnote{${cell}}.`, preamble);
      expect(
        edit(note, (block) => {
          const attrs = nodes(block).find((node) => node.attrs?.name === "footnote")!.attrs!;
          attrs.argument = fieldValue(attrs.argument, (text) => `X${text}`);
          attrs.raw = latexFootnoteSource(attrs.raw, attrs.argument);
        }),
      ).toBe(document(`Note\\footnote{X${cell}}.`, preamble));
    }
  });
});

describe("fields whose source shows nothing", () => {
  it("keeps an empty formatting command when text is typed beside it", () => {
    const note = document("Note\\footnote{\\textbf{}}.");
    expect(
      edit(note, (block) => {
        const attrs = nodes(block).find((node) => node.attrs?.name === "footnote")!.attrs!;
        attrs.argument = "X";
        attrs.raw = latexFootnoteSource(attrs.raw, "X");
      }),
    ).toBe(document("Note\\footnote{X\\textbf{}}."));
    for (const wrapper of ["\\textbf{}", "\\emph{}"]) {
      expect(
        edit(document(oneCellTable(wrapper)), (node) => {
          node.attrs!.rows[0][0] = "X";
        }),
      ).toBe(document(oneCellTable(`X${wrapper}`)));
    }
  });

  it("fills an empty formatting command with text in the same format", () => {
    expect(
      edit(document(oneCellTable("\\textbf{}")), (node) => {
        node.attrs!.rows[0][0] = "\\textbf{X}";
      }),
    ).toBe(document(oneCellTable("\\textbf{X}")));
  });

  it("clears a field whose text is all deleted", () => {
    const cell = "Before \\(y^2\\) after \\textbf{bold}";
    expect(
      edit(document(oneCellTable(cell)), (node) => {
        node.attrs!.rows[0][0] = "";
      }),
    ).toBe(document(oneCellTable("")));
  });
});

describe("multiline titles", () => {
  it("changes only the edited line and keeps the breaks", () => {
    for (const eol of ["\n", "\r\n"]) {
      for (const title of [
        "Beta--one\\\\Two",
        `Beta--one\\\\${eol}Two`,
        `Beta--one\\\\${eol}  Two`,
      ]) {
        const source = `\\documentclass{article}${eol}\\title{${title}}${eol}\\begin{document}${eol}\\maketitle${eol}\\end{document}`;
        // Each line is a field; the break between them is a locked piece.
        const lineEdit = (line: number, change: (text: string) => string) =>
          edit(source, (node) => {
            const [entry] = titleEntries(node);
            expect(entry!.pieces.map((piece) => piece.editable)).toEqual([true, false, true]);
            typeInTitleField(node, "title", change, { piece: line * 2 });
          });
        expect(lineEdit(1, (text) => `${text}X`)).toBe(source.replace("Two}", "TwoX}"));
        expect(lineEdit(0, (text) => text.replace("one", "onX"))).toBe(
          source.replace("one", "onX"),
        );
        // Round 7, decision 4: a typed break is written as a new break of its own.
        expect(lineEdit(1, (text) => `${text}\nThree`)).toBe(
          source.replace("Two}", "Two\\\\Three}"),
        );
      }
    }
  });
});

describe("a second edit to the same field", () => {
  const text = "Beta--one \\ae{} two";
  const prepend = (value: string) => `X${value}`;

  it("changes only the second edit's text", () => {
    expect(
      editTwice(
        document(simpleFigure(text), graphicx),
        (node) => {
          node.attrs!.caption = prepend(node.attrs!.caption);
        },
        (node) => {
          node.attrs!.caption += "Y";
        },
      ),
    ).toBe(document(simpleFigure(`X${text}Y`), graphicx));
    expect(
      editTwice(
        document(descriptionItem(text)),
        (node) => {
          node.attrs!.items[0].body = prepend(node.attrs!.items[0].body);
        },
        (node) => {
          node.attrs!.items[0].body += "Y";
        },
      ),
    ).toBe(document(descriptionItem(`X${text}Y`)));
    expect(
      editTwice(
        document(oneCellTable(text)),
        (node) => {
          node.attrs!.rows[0][0] = fieldValue(node.attrs!.rows[0][0], prepend);
        },
        (node) => {
          node.attrs!.rows[0][0] = fieldValue(node.attrs!.rows[0][0], (value) => `${value}Y`);
        },
      ),
    ).toBe(document(oneCellTable(`X${text}Y`)));
  });
});

describe("edits that touch part of a block", () => {
  const bold = (node: JSONContent): JSONContent => ({
    ...node,
    marks: [...(node.marks ?? []), { type: "bold" }],
  });
  /** Bolds the first two runs of the first paragraph inside the first block. */
  const boldAB = (body: string, preamble = "") =>
    edit(document(body, preamble), (block) => {
      const paragraph = block.content![0]!;
      paragraph.content = paragraph.content!.map((node, index) => (index < 2 ? bold(node) : node));
    });

  it("formats across a command in a quote or box and keeps the rest of the line", () => {
    // The review's probe: the comment and the two spaces after B stayed in place only in prose.
    expect(boldAB("\\begin{quote}\nA \\emph{B}  %note\nC\n\\end{quote}")).toBe(
      document("\\begin{quote}\n\\textbf{A }\\emph{\\textbf{B}}  %note\nC\n\\end{quote}"),
    );
    const widget = "\\newenvironment{widget}{\\begin{center}}{\\end{center}}";
    expect(boldAB("\\begin{widget}\nA \\emph{B}  %note\nC\n\\end{widget}", widget)).toBe(
      document("\\begin{widget}\n\\textbf{A }\\emph{\\textbf{B}}  %note\nC\n\\end{widget}", widget),
    );
  });

  it("joins paragraphs by removing only the break between them", () => {
    // The review's probe: untouched `A{}   line.` became `A line.`.
    const join = (paragraphs: JSONContent[]) => [
      { ...paragraphs[0]!, content: paragraphs.flatMap((node) => node.content ?? []) },
    ];
    expect(
      edit(document("A{}   line.\n\nB."), (_, doc) => {
        doc.content = join(doc.content!);
      }),
    ).toBe(document("A{}   line.B."));
    expect(
      edit(document("\\begin{quote}\nA{}   line.\n\nB.\n\\end{quote}"), (quote) => {
        quote.content = join(quote.content!);
      }),
    ).toBe(document("\\begin{quote}\nA{}   line.B.\n\\end{quote}"));
  });

  it("keeps the untouched text around paragraphs pasted into a paragraph", () => {
    expect(
      edit(document("A{}   one \\textit{two} three."), (paragraph, doc) => {
        const [head, italic, tail] = paragraph.content!;
        doc.content = [
          { type: "paragraph", content: [head!, { type: "text", text: "X" }] },
          { type: "paragraph", content: [{ type: "text", text: "Y" }, italic!, tail!] },
        ];
      }),
    ).toBe(document("A{}   one X\n\nY\\textit{two} three."));
  });

  it("refuses an edit it could save only by writing a block anew", () => {
    // A heading made a paragraph through typing would lose its label.
    expect(
      edit(document("\\section{Alpha}\\label{sec:a}\n\nSee \\ref{sec:a}."), (heading, doc) => {
        doc.content![0] = { type: "paragraph", content: heading.content! };
      }),
    ).toBeNull();
    // A quote lifted through typing would move its comment.
    expect(
      edit(document("\\begin{quote}\nAlpha % note\nBeta\n\\end{quote}"), (quote, doc) => {
        doc.content = quote.content!;
      }),
    ).toBeNull();
  });
});

describe("list items lifted to paragraphs", () => {
  /** Lifts every item of the first list to top-level paragraphs, as List > None does. */
  const lift = (body: string) =>
    edit(document(body), (list, doc) => {
      doc.content!.splice(0, 1, ...(list.content ?? []).flatMap((item) => item.content ?? []));
    });

  it("gives each paragraph its own item's bytes", () => {
    // The review's probe: the second paragraph took the first item's two spaces.
    expect(lift("\\begin{itemize}\n\\item A  B\n\\item A B\n\\end{itemize}")).toBe(
      document("A  B\n\nA B"),
    );
  });

  it("refuses a lift that would drop an item's marker or move its comment", () => {
    expect(lift("\\begin{itemize}\n\\item[Proof] Alpha\n\\end{itemize}")).toBeNull();
    expect(lift("\\begin{itemize}\n\\item Alpha % c\n\\item Beta\n\\end{itemize}")).toBeNull();
  });
});

describe("formulas and prose inside lists and quotes", () => {
  const amsmath = "\\usepackage{amsmath}\n\\usepackage{enumitem}";
  const changeFormula = (source: string) =>
    edit(source, (_, doc) => {
      nodes(doc).find((node) => node.type === "latexDisplayMath")!.attrs!.tex = "z";
    });

  it("replaces only a nested formula's text", () => {
    for (const body of [
      "\\begin{enumerate}[nosep]\n\\item Beta\n\n\\begin{equation}e\\end{equation}\n\\end{enumerate}",
      "\\begin{itemize}\n\\item Beta\n\n\\begin{equation}e\\end{equation}\n\\end{itemize}",
      "\\begin{quote}\nBeta\n\n\\begin{equation}e\\end{equation}\n\\end{quote}",
      "\\begin{itemize}\r\n\\item Beta\r\n\r\n\\begin{equation}\r\n\te\r\n\\end{equation}\r\n\\end{itemize}",
      "\\begin{quote}\r\n  Beta\r\n\r\n  \\[\r\n\te\r\n  \\]\r\n\\end{quote}",
    ]) {
      expect(changeFormula(document(body, amsmath))).toBe(
        document(body.replace(/(\t|\})e(\\|\r)/u, "$1z$2"), amsmath),
      );
    }
  });

  it("keeps a quote's other blocks when typing in it", () => {
    const body = "\\begin{quote}\n  Beta--one\n\n\\begin{equation}e\\end{equation}\n\\end{quote}";
    expect(
      edit(document(body, amsmath), (quote) => {
        quote.content![0]!.content![0]!.text += "X";
      }),
    ).toBe(document(body.replace("Beta--one", "Beta--oneX"), amsmath));
  });
});

describe("commented-out float captions", () => {
  it("edits the live caption, not one in a comment", () => {
    const body =
      "\\begin{table}\n% \\caption{Fake}\n\\caption{Real}\n\\begin{tabular}{ll}A & B\\\\\\end{tabular}\n\\end{table}";
    const source = document(body);
    expect(firstBlock(source).attrs?.caption).toBe("Real");
    expect(edit(source, appendCaption)).toBe(document(body.replace("{Real}", "{RealX}")));
  });
});

function editFigure(source: string, fields: Record<string, string | boolean>) {
  return edit(source, (node) => {
    Object.assign(node.attrs!, fields);
  });
}

describe("figure caption removal and read-only captions", () => {
  const body =
    "\\begin{figure}\n  \\includegraphics{f}\n  \\caption{A}\\label{fig:a}\n\\end{figure}";

  it("keeps an empty caption when its text is deleted", () => {
    expect(editFigure(document(body, graphicx), { caption: "" })).toBe(
      document(body.replace("{A}", "{}"), graphicx),
    );
  });

  it("removes only the caption and label commands when the caption is removed", () => {
    for (const eol of ["\n", "\r\n"]) {
      const source = document(body.replaceAll("\n", eol), graphicx);
      expect(editFigure(source, { caption: "", captionRemoved: true, label: "" })).toBe(
        document(`\\begin{figure}${eol}  \\includegraphics{f}${eol}\\end{figure}`, graphicx),
      );
    }
  });

  it("removes only the label command when the label is cleared", () => {
    expect(editFigure(document(body, graphicx), { label: "" })).toBe(
      document(body.replace("\\label{fig:a}", ""), graphicx),
    );
  });

  it("keeps a comment at a caption's end when editing or removing the caption", () => {
    const figure = body.replace("{A}", "{A% secret\n}");
    const source = document(figure, graphicx);
    expect(edit(source, appendCaption)).toBe(document(figure.replace("{A%", "{AX%"), graphicx));
    expect(editFigure(source, { caption: "", captionRemoved: true, label: "" })).toBeNull();
  });

  it("keeps a caption with a comment read-only and the rest of the figure editable", () => {
    const caption = "Beta% note\nnext";
    const figure = body.replace("{A}", `{${caption}}`);
    const source = document(figure, graphicx);
    const block = firstBlock(source);
    expect(block.type).toBe("latexRichPreview");
    expect(block.attrs?.editable).toBe(true);
    expect(block.attrs?.sourceMeta?.captionLocked).toBe(true);
    expect(editFigure(source, { label: "fig:b" })).toBe(
      document(figure.replace("fig:a", "fig:b"), graphicx),
    );
    expect(editFigure(source, { path: "g" })).toBe(
      document(figure.replace("{f}", "{g}"), graphicx),
    );
    // The width is spliced into the image's own options, around the caption.
    expect(editFigure(source, { figureWidth: "0.5\\linewidth" })).toBe(
      document(
        figure.replace("\\includegraphics{f}", "\\includegraphics[width=0.5\\linewidth]{f}"),
        graphicx,
      ),
    );
    for (const change of [
      { caption: "", captionRemoved: true, label: "" },
      { caption: "Other" },
      { caption: "Other", figureWidth: "0.5\\linewidth" },
    ])
      expect(editFigure(source, change)).toBeNull();
  });
});

describe("figures whose label Visual would not write", () => {
  // Corpus shape (2612.17249): `\label{fig: a}` is valid LaTeX. A key is its bytes: `~`, `_`
  // and `^` are not text there.
  const figure = (label: string, environment = "figure") =>
    `\\begin{${environment}}[h]\n\\centering\n\\includegraphics[width=.4\\textwidth]{f}\n\\caption{Radial velocities.}\n\\label{${label}}\n\\end{${environment}}`;
  const change = (source: string, apply: (attrs: Record<string, unknown>) => void) => {
    const { projection, content } = project(source);
    apply(nodes(content).find((node) => node.attrs?.kind === "figure")!.attrs!);
    const changed = applyLatexVisualDocumentChange(source, projection, content);
    if (changed) expectReversible(source, changed);
    return changed?.source ?? null;
  };

  it("keeps it as written while the caption, image or appearance changes", () => {
    for (const label of ["fig: a", "fig:a~b", "fig:v_r", "fig:a^2"]) {
      const source = document(`${figure(label)}\n\nSee~\\ref{${label}}.`, graphicx);
      // The toolbar renames the key the figure shows.
      expect(firstBlock(source).attrs?.label).toBe(label);
      const renamed = renameLatexLabel(source, label, "fig:w_1");
      if ("error" in renamed) throw new Error(renamed.error);
      expect(renamed.source).toBe(source.replaceAll(`{${label}}`, "{fig:w_1}"));
      expect(firstBlock(renamed.source).attrs?.label).toBe("fig:w_1");
      expect(change(source, (attrs) => void (attrs.caption += "Ж"))).toBe(
        source.replace("velocities.}", "velocities.Ж}"),
      );
      expect(change(source, (attrs) => void (attrs.path = "g"))).toBe(
        source.replace("]{f}", "]{g}"),
      );
      expect(change(source, (attrs) => void (attrs.figureWidth = "3cm"))).toBe(
        source.replace(".4\\textwidth", "3cm"),
      );
      expect(change(source, (attrs) => void (attrs.figurePlacement = "t"))).toBe(
        source.replace("[h]", "[t]"),
      );
      expect(change(source, (attrs) => void (attrs.figureAlignment = "left"))).toBe(
        source.replace("\\centering", "\\raggedright"),
      );
      const columns = document(figure(label, "figure*"), graphicx).replace(
        "{article}",
        "[twocolumn]{article}",
      );
      expect(change(columns, (attrs) => void (attrs.caption += "Ж"))).toBe(
        columns.replace("velocities.}", "velocities.Ж}"),
      );
      const inside = document(
        figure(label).replace(`.}\n\\label{${label}}`, `.\\label{${label}}}`),
        graphicx,
      );
      expect(
        change(inside, (attrs) => {
          attrs.caption = String(attrs.caption).replace("Radial", "RadialЖ");
        }),
      ).toBe(inside.replace("Radial", "RadialЖ"));
    }
  });

  it("never writes one itself", () => {
    const source = document(figure("fig: a"), graphicx);
    expect(change(source, (attrs) => void (attrs.label = "fig: b"))).toBeNull();
    expect(
      change(source, (attrs) => {
        attrs.caption += "Ж";
        attrs.label = "fig:x}";
      }),
    ).toBeNull();
    // Moving the caption rebuilds the float, which writes the label as read only when that
    // gives back its exact bytes: `~` would become a space.
    const lines = "\\caption{Radial velocities.}\n\\label{fig: a}";
    const graphic = "\\includegraphics[width=.4\\textwidth]{f}";
    expect(change(source, (attrs) => void (attrs.figureCaptionPosition = "above"))).toBe(
      source.replace(`${graphic}\n${lines}`, `${lines}\n${graphic}`),
    );
    expect(
      change(source, (attrs) => {
        attrs.figureCaptionPosition = "above";
        attrs.label = "fig: b";
      }),
    ).toBeNull();
    const tilde = document(figure("fig:a~b"), graphicx);
    const tildeLines = lines.replace("fig: a", "fig:a~b");
    expect(change(tilde, (attrs) => void (attrs.figureCaptionPosition = "above"))).toBe(
      tilde.replace(`${graphic}\n${tildeLines}`, `${tildeLines}\n${graphic}`),
    );
    const bare = document(figure("x").replace("\n\\label{x}", ""), graphicx);
    expect(change(bare, (attrs) => void (attrs.label = "fig:v_r"))).toBe(
      bare.replace("velocities.}", "velocities.}\\label{fig:v_r}"),
    );
    // A key with TeX in it keeps its text reading; one TeX would expand stays source.
    const escaped = document(figure("fig:\\_a"), graphicx);
    expect(change(escaped, (attrs) => void (attrs.caption += "Ж"))).toBe(
      escaped.replace("velocities.}", "velocities.Ж}"),
    );
    for (const label of ["fig:$x$", "fig:a#b"])
      expect(firstBlock(document(figure(label), graphicx)).type).toBe("latexRawBlock");
  });

  it("reads a panel's key the same way", () => {
    const panel = (name: string) =>
      `\\begin{subfigure}{.48\\linewidth}\\centering\n\\includegraphics[width=\\linewidth]{${name}}\n\\caption{P}\\label{fig:${name}_1}\\end{subfigure}`;
    const source = document(
      `\\begin{figure}\\centering\n${panel("a")}\n${panel("b")}\n\\caption{G}\\end{figure}`,
      `${graphicx}\\usepackage{subcaption}`,
    );
    const { projection, content } = project(source);
    const layout = nodes(content).find((node) => node.attrs?.kind === "figureLayout")!;
    expect(layout.attrs?.items.map((item: { label: string }) => item.label)).toEqual([
      "fig:a_1",
      "fig:b_1",
    ]);
    layout.attrs!.items[1].label = "fig:b_2";
    const changed = applyLatexVisualDocumentChange(source, projection, content)!;
    expectReversible(source, changed);
    expect(changed.source).toBe(source.replace("fig:b_1", "fig:b_2"));
  });
});

describe("figures whose caption has maths, references or citations", () => {
  const figure = (caption: string, tail = "\\label{fig:a}") =>
    `\\begin{figure}[t]\n\\centering\n\\includegraphics{f} % art\n\\caption{${caption}}\n${tail}\n\\end{figure}`;

  it.each([
    ["maths", "Rate $N=1000$ and $\\mu=0.5$."],
    ["a reference", "As in Figure~\\ref{fig:b}."],
    ["a citation", "Data from \\cite{key}."],
  ])("draws the figure with %s and edits only the typed caption bytes", (_name, caption) => {
    for (const eol of ["\n", "\r\n"]) {
      const body = figure(caption).replaceAll("\n", eol);
      const source = document(body, graphicx);
      const block = firstBlock(source);
      expect(block.attrs?.kind).toBe("figure");
      expect(block.attrs?.editable).toBe(true);
      expect(block.attrs?.sourceMeta?.captionRich).toBe(true);
      expect(block.attrs?.caption).toBe(caption);
      expect(editFigure(source, { caption: `${caption} More` })).toBe(
        document(body.replace(`${caption}}`, `${caption} More}`), graphicx),
      );
      expect(editFigure(source, { label: "fig:z" })).toBe(
        document(body.replace("fig:a}", "fig:z}"), graphicx),
      );
    }
  });

  it("keeps the source spelling the caption edit leaves alone", () => {
    const body = figure("Rate  $N$\\,and~more.");
    const source = document(body, graphicx);
    expect(
      edit(source, (node) => {
        node.attrs!.caption = String(node.attrs!.caption).replace("more", "less");
      }),
    ).toBe(document(body.replace("more.", "less."), graphicx));
  });

  it("keeps a label written inside the caption with the caption", () => {
    const body = figure("Rate $N$.\\label{fig:a}", "");
    const source = document(body, graphicx);
    const block = firstBlock(source);
    expect(block.attrs?.editable).toBe(true);
    expect(block.attrs?.label).toBe("fig:a");
    expect(
      edit(source, (node) => {
        node.attrs!.caption = String(node.attrs!.caption).replace("Rate", "Speed");
      }),
    ).toBe(document(body.replace("Rate", "Speed"), graphicx));
    // Renaming it is a source edit (the label rename), not a field patch.
    expect(editFigure(source, { label: "fig:z" })).toBeNull();
  });

  it("never takes a commented-out image for the figure's image", () => {
    // The review's probe: the only image is in a comment, so there is nothing to replace.
    const commented =
      "\\begin{figure}\n% \\includegraphics{old}\n\\caption{Test $x$.}\n\\end{figure}";
    const source = document(commented, graphicx);
    const block = firstBlock(source);
    expect(block.attrs?.kind === "figure" && block.attrs.editable).toBeFalsy();
    expect(
      edit(source, (node) => {
        if (node.attrs?.path !== undefined) node.attrs.path = "g";
      }) ?? source,
    ).toBe(source);
    // A live image beside a commented one is the figure's; the comment stays as written.
    const body =
      "\\begin{figure}\n% \\includegraphics[width=1cm]{old}\n\\includegraphics{new}\n\\caption{Test $x$.}\n\\end{figure}";
    const live = document(body, graphicx);
    expect(firstBlock(live).attrs?.path).toBe("new");
    expect(editFigure(live, { path: "g" })).toBe(document(body.replace("{new}", "{g}"), graphicx));
    expect(editFigure(live, { figureWidth: "3cm" })).toBe(
      document(
        body.replace("\\includegraphics{new}", "\\includegraphics[width=3cm]{new}"),
        graphicx,
      ),
    );
  });

  it.each(["at top level", "inside center"])(
    "refuses a rename through a locked caption and allows one through an editable caption %s",
    (location) => {
      const body =
        "\\begin{figure}\n\\includegraphics{f}\n\\caption{\\mystery{x} and \\ref{a}.}\n\\end{figure}";
      const container =
        location === "inside center" ? "\\begin{center}\n" + body + "\n\\end{center}" : body;
      const original = document("\\section{T}\\label{a}\n\n" + container, graphicx);
      const renamed = renameLatexLabel(original, "a", "b");
      if ("error" in renamed) throw new Error(renamed.error);
      expect(renamed.edit.patches).toHaveLength(2);
      expect(latexSourceEditKeepsLocks(projectLatexVisualDocument(original), renamed.edit)).toBe(
        false,
      );
      // An editable caption's reference is renamed with the label.
      const editable = original.replace("\\mystery{x}", "$x$");
      const allowed = renameLatexLabel(editable, "a", "b");
      if ("error" in allowed) throw new Error(allowed.error);
      expect(latexSourceEditKeepsLocks(projectLatexVisualDocument(editable), allowed.edit)).toBe(
        true,
      );
    },
  );

  it("draws a caption Visual cannot edit exactly read-only", () => {
    const source = document(figure("A \\mystery{x}."), graphicx);
    const block = firstBlock(source);
    expect(block.attrs?.editable).toBe(true);
    expect(block.attrs?.sourceMeta?.captionLocked).toBe(true);
    expect(editFigure(source, { caption: "Other" })).toBeNull();
    expect(editFigure(source, { label: "fig:z" })).toBe(source.replace("fig:a}", "fig:z}"));
  });

  it("changes a figure's width, placement, alignment and star around a read-only caption", () => {
    // The review's probe: the locked caption made the width change fail.
    const source = document(
      "\\begin{figure}\\includegraphics{f}\\caption{\\mystery{x}}\\end{figure}",
      graphicx,
    );
    expect(firstBlock(source).attrs?.sourceMeta?.captionLocked).toBe(true);
    expect(editFigure(source, { figureWidth: "3cm" })).toBe(
      source.replace("\\includegraphics{f}", "\\includegraphics[width=3cm]{f}"),
    );
    expect(editFigure(source, { figurePlacement: "t", figureStarred: true })).toBe(
      source
        .replace("\\begin{figure}", "\\begin{figure*}[t]")
        .replace("\\end{figure}", "\\end{figure*}"),
    );
    const centred = source.replace("\\includegraphics", "\\centering\n\\includegraphics");
    expect(editFigure(centred, { figureAlignment: "left", figureWidth: "3cm" })).toBe(
      centred
        .replace("\\centering", "\\raggedright")
        .replace("\\includegraphics{f}", "\\includegraphics[width=3cm]{f}"),
    );
    // The caption itself stays read-only, alone or with a width change.
    expect(editFigure(source, { figureWidth: "3cm", caption: "Other" })).toBeNull();
    const labelled = source.replace("\\mystery{x}}", "\\mystery{x}\\label{a}}");
    expect(editFigure(labelled, { figureWidth: "3cm", label: "" })).toBeNull();
  });

  it("appends to a rich caption that ends in a brace group", () => {
    // Corpus shape (2612.17340): the field shows `{..}`, typing at its end lands inside the
    // group, which typesets the same; the round trip compares the caption's inline content.
    const source = document(
      "\\begin{figure}\n\\includegraphics{f}\n\\caption{{\\bf Accurate.} {\n\\textbf{(a)} Density data}\n}\n\\end{figure}",
      graphicx,
    );
    expect(
      edit(source, (node) => {
        node.attrs!.caption += "Ж";
      }),
    ).toBe(source.replace("Density data}", "Density dataЖ}"));
    // Text that would change what the caption shows is still refused.
    expect(
      edit(source, (node) => {
        node.attrs!.caption += "%x";
      }),
    ).toBeNull();
  });

  it("keeps a caption edit that leaves it without formatting or maths", () => {
    // Deleting the maths, or every letter, turns a rich caption into a plain one; both
    // readings must still compare equal, or an emptied caption can never be removed. Where the
    // field's edit is known it is written there: only the maths goes, both spaces stay.
    const source = document(
      "\\begin{figure}\\includegraphics{f}\\caption[short]{Rate $x$ end.}\\label{a}\\end{figure}",
      graphicx,
    );
    const edited = {
      edit: {
        kind: "prose" as const,
        base: latexProseEditBase(latexTableInlineContent("Rate $x$ end.")!),
        same: [
          [0, 0, 5],
          [6, 5, 5],
        ] as const,
      },
      content: [{ type: "text", text: "Rate  end." }],
    };
    expect(
      edit(source, (node) => {
        node.attrs!.caption = "Rate  end.";
        Object.assign(node, withLatexFieldEdits(node, [[["caption"], edited]]));
      }),
    ).toBe(source.replace("Rate $x$ end.", "Rate  end."));
    expect(editFigure(source, { caption: "Rate  end." })).toBe(
      source.replace("Rate $x$ end.", "Rate  end."),
    );
    expect(editFigure(source, { caption: "" })).toBe(source.replace("Rate $x$ end.", ""));
  });

  it("changes a width whose value holds a space", () => {
    // The re-check's probe: the value runs to the next comma or the options' end.
    for (const value of ["2 cm", "0.8 \\textwidth"]) {
      const source = document(
        `\\begin{figure}\n\\includegraphics[width=${value}, angle=0]{f}\n\\caption{A \\mystery{x}}\n\\end{figure}`,
        graphicx,
      );
      expect(editFigure(source, { figureWidth: "3cm" }), value).toBe(
        source.replace(`width=${value},`, "width=3cm,"),
      );
    }
    const plain = document(
      "\\begin{figure}\n\\includegraphics[width=2 cm]{f}\n\\end{figure}",
      graphicx,
    );
    expect(editFigure(plain, { figureWidth: "3cm" })).toBe(
      plain.replace("width=2 cm", "width=3cm"),
    );
  });

  it("changes a width with spaces beside the equals sign, keeping them", () => {
    // The re-check's probe: `width= 2 cm` showed " 2 cm" and `width = 2 cm` no width, so the
    // reprojected field never matched and the toolbar's change was refused.
    for (const [written, value] of [
      ["width= 2 cm", "2 cm"],
      ["width = 2 cm", "2 cm"],
      ["width= 2cm", "2cm"],
      ["width= 0.8 \\textwidth", "0.8 \\textwidth"],
    ] as const)
      for (const caption of ["", "\n\\caption{A plain one.}", "\n\\caption{A \\mystery{x}}"]) {
        const source = document(
          `\\begin{figure}\n\\includegraphics[${written}]{f}${caption}\n\\end{figure}`,
          graphicx,
        );
        const figure = projectLatexVisualDocument(source).content.content!.find(
          (node) => node.attrs?.kind === "figure",
        );
        expect(figure?.attrs?.figureWidth, written + caption).toBe(value);
        expect(editFigure(source, { figureWidth: "3cm" }), written + caption).toBe(
          source.replace(written, written.replace(value, "3cm")),
        );
      }
  });

  it("changes only the width's own bytes when the image options hold a comment", () => {
    // The re-check's probes: the comment moved after \end{figure}, or a second width appeared.
    const after = document(
      "\\begin{figure}\n\\includegraphics[width=2cm% keep this\n]{f}\n\\caption{\\mystery{x}}\n\\end{figure}",
      graphicx,
    );
    const before = after.replace("[width=2cm% keep this\n]", "[% keep this\nwidth=2cm]");
    for (const source of [after, before])
      expect(editFigure(source, { figureWidth: "3cm" })).toBe(
        source.replace("width=2cm", "width=3cm"),
      );
    // A value with a comment inside is refused, and removing the key never cuts a comment.
    const split = after.replace("width=2cm% keep this\n", "width=2% split\ncm");
    expect(editFigure(split, { figureWidth: "3cm" })).toBeNull();
    expect(editFigure(before, { figureWidth: "" })).toBeNull();
  });

  it("keeps a figure with unknown material beside the image as source", () => {
    const source = document(figure("A $x$.", "\\mysterybox{y}"), graphicx);
    expect(firstBlock(source).type).toBe("latexRawBlock");
  });
});

// Re-check B7/B8 class: a text field publishes several edits at once after a pause.
describe("several prose edits published together", () => {
  it.each([
    ["Alpha \\& beta -- gamma ``q'' x~y delta."],
    [r`Alpha\ beta \textit{it}  gamma delta.`],
  ])("keep the source between them: %s", (body) => {
    const source = document(body);
    expect(
      edit(source, (block) => {
        const texts = nodes(block).filter((node) => node.type === "text");
        texts[0]!.text = `X${texts[0]!.text}`;
        texts.at(-1)!.text = texts.at(-1)!.text!.replace("delta", "deltaY");
      }),
    ).toBe(document(body.replace("Alpha", "XAlpha").replace("delta", "deltaY")));
  });
});
