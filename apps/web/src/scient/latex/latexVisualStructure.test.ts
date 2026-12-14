import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { titleEntries, typeInTitleField } from "./latexTitleBlock.testkit";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import {
  applyLatexVisualDocumentChange,
  latexFootnoteSource,
  latexInlineFieldContent,
  latexInlineFieldEdges,
  patchLatexInlineSource,
  prepareLatexDocumentTitle,
  projectLatexVisualDocument,
} from "./latexVisualDocument";
import { renameLatexLabel } from "./latexLabelAuthoring";
import { latexDisplayWithoutComments } from "./latexFrontMatter";
import { latexSelectionClipboard } from "./latexClipboard";

// Document structure (headings, lists, notes, front and back matter) renders
// in Visual, and an accepted edit changes only the bytes the person changed.

const r = String.raw;
const document = (body: string, preamble = "", documentClass = "article") =>
  `\\documentclass{${documentClass}}\n${preamble ? `${preamble}\n` : ""}\\begin{document}\n${body}\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\r?\n/gu, "\r\n");

function nodes(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(nodes)];
}

function blocks(source: string): JSONContent[] {
  return projectLatexVisualDocument(source).content.content!;
}

/** Applies `action` to the projection and returns the accepted source, or null when refused. */
function edit(source: string, action: (doc: JSONContent) => void, index = 0) {
  const projection = projectLatexVisualDocument(source);
  // The editor's document shares no objects with the projection's retained source.
  const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
  // A no-change save is byte-identical.
  expect(applyLatexVisualDocumentChange(source, projection, structuredClone(doc))?.source).toBe(
    source,
  );
  action(doc.content![index]!);
  const change = applyLatexVisualDocumentChange(source, projection, doc);
  if (change) expect(applyDocumentSourcePatches(source, change.edit.patches)).toBe(change.source);
  return change?.source ?? null;
}

/** Inserts `suffix` after `text` in the first text run that contains it. */
const append = (text: string, suffix: string) => (node: JSONContent) => {
  const run = nodes(node).find((item) => item.text?.includes(text));
  if (!run) throw new Error(`no text run containing ${text}`);
  run.text = run.text!.replace(text, text + suffix);
};

/** Each case runs with LF and with CRLF line endings. */
function bothEndings(body: string, run: (body: string, eol: string) => void) {
  run(body, "\n");
  run(crlf(body), "\r\n");
}

it.each([
  "newpage",
  "clearpage",
  "par",
  "smallskip",
  "medskip",
  "bigskip",
  "hfill",
  "vfill",
  "appendix",
])("keeps a bare \\%s separate when punctuation before prose is deleted", (name) => {
  bothEndings(document(`\\${name}.Body.`), (source) => {
    const changed = edit(
      source,
      (paragraph) => {
        const run = nodes(paragraph).find((item) => item.text === ".Body.");
        expect(run).toBeDefined();
        run!.text = "Body.";
      },
      1,
    );
    expect(changed).toBe(source.replace(".Body.", "{}Body."));
    expect(blocks(changed!)[1]?.content?.[0]?.text).toBe("Body.");
  });
});

describe("headings", () => {
  it("opens headings with short titles, spacing and labels as editable headings", () => {
    for (const body of [
      r`\section[Short]{Long title}`,
      r`\chapter[Short {a} title]{Long title}`,
      "\\section {Long title} \\label{abc}",
      "\\section\n{Long title}\n\\label{abc}",
      "\\subsection [Short]\n  {Long title}",
      r`\section{Long title $x$ and \cite{k}, \ref{a} \emph{e}~3--5}`,
    ]) {
      const source = document(body, "", "report");
      const [heading] = blocks(source);
      expect(heading?.type, body).toBe("heading");
      bothEndings(body, (body) => {
        const source = document(body, "", "report");
        expect(edit(source, append("Long title", "X"))).toBe(
          document(body.replace("Long title", "Long titleX"), "", "report"),
        );
      });
    }
  });

  it("keeps the short title and label when the long title changes", () => {
    const body = "\\section[Short]{Beta~3--5}\n\\label{sec:beta}";
    const source = document(body);
    expect(blocks(source)[0]?.attrs?.referenceLabel).toBe("sec:beta");
    expect(edit(source, append("5", " more"))).toBe(
      document("\\section[Short]{Beta~3--5 more}\n\\label{sec:beta}"),
    );
  });

  it("changes a heading's level without touching its title or the line before its label", () => {
    bothEndings("\\chapter[Short]{Beta~3--5  {a% keep\nb}}\n\\label{chap:methods}", (body) => {
      const source = document(body, "", "report");
      expect(
        edit(source, (heading) => {
          heading.attrs!.level = 2;
        }),
      ).toBe(document(body.replace("\\chapter", "\\subsection"), "", "report"));
    });
  });

  it("toggles the number and changes the label in place", () => {
    const body = "\\section{Methods}\n\\label{sec:m}";
    const source = document(body);
    expect(
      edit(source, (heading) => {
        heading.attrs!.unnumbered = true;
      }),
    ).toBe(document("\\section*{Methods}\n\\label{sec:m}"));
    expect(
      edit(document("\\section*{Methods}"), (heading) => {
        heading.attrs!.unnumbered = false;
      }),
    ).toBe(document("\\section{Methods}"));
    expect(
      edit(source, (heading) => {
        heading.attrs!.referenceLabel = "sec:new";
      }),
    ).toBe(document("\\section{Methods}\n\\label{sec:new}"));
    expect(
      edit(source, (heading) => {
        heading.attrs!.referenceLabel = null;
      }),
    ).toBe(document("\\section{Methods}\n"));
    expect(
      edit(document("\\section[S]{Methods}"), (heading) => {
        heading.attrs!.referenceLabel = "sec:m";
        heading.attrs!.level = 2;
      }),
    ).toBe(document("\\subsection[S]{Methods}\\label{sec:m}"));
  });

  it("changes the level and the title in one edit", () => {
    const body = "\\section[Short]{Methods~A}\n\\label{sec:m}";
    expect(
      edit(document(body), (heading) => {
        heading.attrs!.level = 3;
        append("A", "B")(heading);
      }),
    ).toBe(document("\\subsubsection[Short]{Methods~AB}\n\\label{sec:m}"));
  });

  it("leaves a heading byte-identical when the next paragraph changes", () => {
    bothEndings("\\section [Short] {Beta~3--5}  \\label{a}\n\nNext text.", (body) => {
      const source = document(body);
      expect(edit(source, append("Next text.", "X"), 1)).toBe(
        document(body.replace("Next text.", "Next text.X")),
      );
    });
  });
});

describe("lists", () => {
  it("opens itemize and enumerate items with their own labels and keeps the labels", () => {
    for (const environment of ["itemize", "enumerate"]) {
      bothEndings(
        `\\begin{${environment}}\n\\item[(a)] Alpha\n\\item[\\textbf{!}]  Beta~3--5\n\\item Gamma\n\\end{${environment}}`,
        (body) => {
          const source = document(body);
          const [list] = blocks(source);
          expect(list?.type).toBe(environment === "itemize" ? "bulletList" : "orderedList");
          expect(list?.content?.map((item) => item.attrs?.sourceMeta?.itemLabel ?? null)).toEqual([
            "(a)",
            "!",
            null,
          ]);
          expect(edit(source, append("Beta", "X"))).toBe(document(body.replace("Beta", "BetaX")));
          expect(edit(source, append("Alpha", "X"))).toBe(
            document(body.replace("Alpha", "AlphaX")),
          );
        },
      );
    }
  });

  it("keeps comments after, between and before items where they are", () => {
    for (const body of [
      "\\begin{itemize}\n\\item Alpha % original\n\\item Beta\n\\end{itemize}",
      "\\begin{itemize}\n\\item Alpha\n% between\n\\item Beta\n\\end{itemize}",
      "\\begin{itemize}\n% \\item hidden\n\\item Alpha\n\\item Beta % last\n\\end{itemize}",
      "\\begin{enumerate}\n\n  \\item Alpha\n\n    \\item[b)] Beta\n% \\item Fake\n\\end{enumerate}",
    ]) {
      bothEndings(body, (body) => {
        const source = document(body);
        const [list] = blocks(source);
        expect(list?.type, body).toMatch(/List$/u);
        expect(list?.content).toHaveLength(2);
        expect(edit(source, append("Beta", "X"))).toBe(document(body.replace("Beta", "BetaX")));
        expect(edit(source, append("Alpha", "X"))).toBe(document(body.replace("Alpha", "AlphaX")));
      });
    }
  });

  it("opens lists inside list items, quotes and theorem bodies", () => {
    const theorem = "\\usepackage{amsthm}\n\\newtheorem{theorem}{Theorem}";
    for (const [body, preamble] of [
      [
        "\\begin{itemize}\n\\item Alpha\n\\begin{enumerate}\n\\item[i.] Beta\n\\end{enumerate}\n\\end{itemize}",
        "",
      ],
      ["\\begin{quote}\n\\begin{itemize}\n\\item[--] Beta % c\n\\end{itemize}\n\\end{quote}", ""],
      [
        "\\begin{theorem}\nT\n\\begin{itemize}\n\\item Beta\n\\end{itemize}\n\\end{theorem}",
        theorem,
      ],
    ] as const) {
      const source = document(body, preamble);
      expect(blocks(source)[0]?.type, body).not.toBe("latexRawBlock");
      expect(edit(source, append("Beta", "X"))).toBe(
        document(body.replace("Beta", "BetaX"), preamble),
      );
    }
  });

  it("leaves a labelled, commented list byte-identical when the next paragraph changes", () => {
    const body = "\\begin{itemize}\n\\item[a)] Alpha % c\n\\end{itemize}\n\nNext.";
    expect(edit(document(body), append("Next.", "X"), 1)).toBe(
      document(body.replace("Next.", "Next.X")),
    );
  });
});

describe("back matter", () => {
  const biblatex = "\\usepackage{biblatex}\n\\addbibresource{refs.bib}";

  it("shows a plain \\printbibliography as the bibliography without entries", () => {
    bothEndings("Text.\n\n\\printbibliography\n\nAfter.", (body) => {
      const source = document(body, biblatex);
      const [, bibliography] = blocks(source);
      expect(bibliography?.attrs?.kind).toBe("bibliography");
      expect(bibliography?.attrs?.sourceMeta?.biblatex).toBe(true);
      expect(edit(source, append("After.", "X"), 2)).toBe(
        document(body.replace("After.", "After.X"), biblatex),
      );
    });
  });

  it("keeps \\printbibliography with options whole as a generated list", () => {
    // Visual cannot apply biblatex options, so it shows no heading that could be wrong.
    for (const command of [
      "\\printbibliography[title={References}]",
      "\\printbibliography [heading=bibintoc]",
      "\\printbibliography[heading=none]",
      "\\printbibliography[title={Books [A]}]",
    ]) {
      bothEndings(`Text.\n\n${command}\n\nAfter.`, (body) => {
        const source = document(body, biblatex);
        const kinds = blocks(source).map((node) => node.attrs?.kind ?? node.type);
        expect(kinds, command).toEqual(["paragraph", "documentCommand", "paragraph"]);
        expect(edit(source, append("Text.", "X"))).toBe(
          document(body.replace("Text.", "Text.X"), biblatex),
        );
        expect(edit(source, append("After.", "X"), 2)).toBe(
          document(body.replace("After.", "After.X"), biblatex),
        );
      });
    }
  });

  it("never turns a bibliography option into editable prose", () => {
    const source = document(
      "Text.\n\n\\printbibliography[title={Books},\n  heading=bibintoc]\n\nAfter.",
      biblatex,
    );
    expect(blocks(source).map((node) => node.type)).toEqual([
      "paragraph",
      "latexRawBlock",
      "paragraph",
    ]);
  });

  it("treats \\bibliography and \\bibliographystyle alike in either order", () => {
    for (const body of [
      "\\bibliographystyle{plain}\n\\bibliography{refs}",
      "\\bibliography{refs}\n\\bibliographystyle{plain}",
    ]) {
      const kinds = blocks(document(body)).map((node) => node.attrs?.kind);
      expect(kinds.toSorted()).toEqual(["bibliography", "documentCommand"]);
    }
  });

  it("keeps generated lists and the appendix as compact document commands", () => {
    for (const command of [
      "\\appendix",
      "\\printindex",
      "\\printindex[names]",
      "\\printglossary",
      "\\printglossary[type=main, title={Terms}]",
      "\\printglossaries",
      "\\printacronyms",
    ]) {
      bothEndings(`Text.\n\n${command}\n\nAfter.`, (body) => {
        const source = document(body);
        const [, generated] = blocks(source);
        expect(generated?.attrs?.kind, command).toBe("documentCommand");
        expect(edit(source, append("After.", "X"), 2)).toBe(
          document(body.replace("After.", "After.X")),
        );
      });
    }
    for (const command of ["\\tableofcontents", "\\listoffigures", "\\listoftables"])
      expect(blocks(document(command))[0]?.attrs?.kind).toBe("toc");
  });

  it("renders a manual reference list with editable plain entries", () => {
    const body =
      "\\begin{thebibliography}{9}\n\\bibitem{a} A. Author, Title.\n\\bibitem[B99]{b} B. Author, Other.\n\\end{thebibliography}";
    const [list] = blocks(document(body));
    expect(list?.attrs?.kind).toBe("bibliography");
    expect(list?.attrs?.editable).toBe(true);
    expect(list?.attrs?.items.map((item: { label: string }) => item.label)).toEqual(["a", "b"]);
  });
});

describe("notes", () => {
  const note = (node: JSONContent, name: string) =>
    nodes(node).find((item) => item.type === "latexInlineCommand" && item.attrs?.name === name)!;

  it("keeps a numbered footnote's number when its text or the paragraph changes", () => {
    bothEndings("Beta\\footnote[2]{Note~3--5} end.", (body) => {
      const source = document(body);
      const [paragraph] = blocks(source);
      expect(paragraph?.type).toBe("paragraph");
      expect(note(paragraph!, "footnote").attrs?.argument).toBe("Note~3--5");
      expect(edit(source, append("Beta", "X"))).toBe(document(body.replace("Beta", "BetaX")));
      expect(
        edit(source, (paragraph) => {
          note(paragraph, "footnote").attrs!.argument = "Note~3--5 more";
        }),
      ).toBe(document(body.replace("3--5", "3--5 more")));
    });
  });

  it("inserts only the typed text into a footnote whose text starts or ends a line", () => {
    for (const text of ["\nHello world.", "\nHello world.\n", "  Hello world.\n  "])
      bothEndings(`A\\footnote{${text}} B`, (body) => {
        expect(
          edit(document(body), (paragraph) => {
            const attrs = note(paragraph, "footnote").attrs!;
            // What the footnote's field shows and sends: the typed text patched into its source.
            const content = latexInlineFieldContent(attrs.argument)!;
            expect(content).toEqual([{ type: "text", text: "Hello world." }]);
            const value = patchLatexInlineSource(attrs.argument, {
              type: "paragraph",
              content: [{ type: "text", text: "Hello world.Z" }],
            })!;
            attrs.raw = latexFootnoteSource(attrs.raw, value);
            attrs.argument = value;
          }),
        ).toBe(document(body.replace("world.", "world.Z")));
      });
  });

  it("saves typing in a numbered footnote's text field and keeps its number", () => {
    bothEndings("A\\footnote[2]{Hello world.} B", (body) => {
      expect(
        edit(document(body), (paragraph) => {
          const attrs = note(paragraph, "footnote").attrs!;
          const value = patchLatexInlineSource(attrs.argument, {
            type: "paragraph",
            content: [{ type: "text", text: "Hello world.Z" }],
          })!;
          attrs.raw = latexFootnoteSource(attrs.raw, value);
          expect(attrs.raw).toBe("\\footnote[2]{Hello world.Z}");
          attrs.argument = value;
        }),
      ).toBe(document(body.replace("world.", "world.Z")));
    });
  });

  /**
   * Types into a footnote's field as the editor does: each step is the field's whole text,
   * patched over the source it last published, then written into the note.
   */
  const typeIntoNote = (body: string, steps: readonly string[]) => {
    let source = document(body);
    let hidden: ReturnType<typeof latexInlineFieldEdges> | undefined;
    for (const text of steps) {
      const next = edit(source, (paragraph) => {
        const attrs = note(paragraph, "footnote").attrs!;
        // The field hides the whitespace at the edges of the source it opened with.
        hidden ??= latexInlineFieldEdges(attrs.argument);
        const value = patchLatexInlineSource(
          attrs.argument,
          { type: "paragraph", content: text ? [{ type: "text", text }] : [] },
          hidden,
        );
        if (value === null) throw new Error(`the field refused ${JSON.stringify(text)}`);
        attrs.raw = latexFootnoteSource(attrs.raw, value);
        attrs.argument = value;
      });
      if (next === null) throw new Error(`the note refused ${JSON.stringify(text)}`);
      source = next;
    }
    return source;
  };

  it("keeps a control space when the number after it is retyped", () => {
    // The review's probe: delete 1, publish, type 2.
    expect(typeIntoNote(r`A\footnote{See Fig.\ 1}.`, ["See Fig. ", "See Fig. 2"])).toBe(
      document(r`A\footnote{See Fig.\ 2}.`),
    );
  });

  it("writes a typed space once, whether or not the note's source hides one", () => {
    // The review's probes: a pause after Space, then w; a space after a hidden line break.
    expect(typeIntoNote(r`A\footnote{Hello}.`, ["Hello ", "Hello w"])).toBe(
      document(r`A\footnote{Hello w}.`),
    );
    expect(typeIntoNote("A\\footnote{Hello\n}.", ["Hello "])).toBe(
      document("A\\footnote{Hello \n}."),
    );
    // The hidden line break stays where it was, around later typing too.
    expect(typeIntoNote("A\\footnote{\nHello\n}.", ["Hello ", "Hello w"])).toBe(
      document("A\\footnote{\nHello w\n}."),
    );
  });

  it("keeps note marks, separate note texts and margin notes in editable prose", () => {
    for (const body of [
      "Beta\\footnotemark{} end.\n\\footnotetext{The note $x$.}",
      "Beta\\footnotemark[5] end. \\footnotetext[5]{The note.}",
      "Beta\\marginpar{Margin $x$} end.",
      "Beta\\marginpar[Left]{Right} end.",
    ]) {
      bothEndings(body, (body) => {
        const source = document(body);
        const [paragraph] = blocks(source);
        expect(paragraph?.type, body).toBe("paragraph");
        expect(edit(source, append("Beta", "X"))).toBe(document(body.replace("Beta", "BetaX")));
        expect(edit(source, append("end.", "X"))).toBe(document(body.replace("end.", "end.X")));
      });
    }
    const [paragraph] = blocks(document("Beta\\footnotemark[5] end."));
    expect(note(paragraph!, "footnotemark").attrs?.argument).toBe("5");
  });
});

describe("captions", () => {
  const graphicx = "\\usepackage{graphicx}";
  const floats = {
    figure:
      "\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=0.5\\linewidth]{a}\nCAPTION\n\\label{f:a}\n\\end{figure}",
    table:
      "\\begin{table}[htbp]\n\\centering\nCAPTION\n\\label{t:a}\n\\begin{tabular}{ll}\na & b\\\\\n\\end{tabular}\n\\end{table}",
  };

  it("edits the long caption and keeps the short caption's bytes", () => {
    for (const [kind, template] of Object.entries(floats))
      for (const caption of ["\\caption[Short]{Long~3--5}", "\\caption [Short {x}] {Long~3--5}"])
        bothEndings(template.replace("CAPTION", caption), (body) => {
          const source = document(body, graphicx);
          const [float] = blocks(source);
          expect(float?.attrs?.kind, `${kind} ${caption}`).toBe(kind);
          expect(float?.attrs?.editable).toBe(true);
          expect(float?.attrs?.caption).toBe("Long\u00a03\u20135");
          expect(
            edit(source, (float) => {
              float.attrs!.caption = "Long\u00a03\u20135 more";
            }),
          ).toBe(document(body.replace("3--5", "3--5 more"), graphicx));
        });
  });

  it("leaves a float with a short caption byte-identical when the next paragraph changes", () => {
    for (const template of Object.values(floats)) {
      const body = `${template.replace("CAPTION", "\\caption[S]{Long}")}\n\nNext.`;
      const source = document(body, graphicx);
      expect(blocks(source)[0]?.type).not.toBe("latexRawBlock");
      expect(edit(source, append("Next.", "X"), 1)).toBe(
        document(body.replace("Next.", "Next.X"), graphicx),
      );
    }
  });
});

interface Entry {
  name: string;
  pieces: { text: string; editable: boolean }[];
  mark?: string;
  markAfter?: boolean;
}

/** The title block's lines, an affiliation mark written ^mark where it prints. */
const printedAuthors = (block: JSONContent) => {
  // The title is an entry too; these are the lines under it.
  const entries = (block.attrs?.frontMatter as Entry[] | undefined)?.filter(
    (entry) => entry.name !== "title",
  );
  return entries?.length
    ? entries
        .map(({ pieces, mark, markAfter }) => {
          const text = pieces.map((piece) => piece.text).join("");
          const printed = mark ? `^${mark}` : "";
          return markAfter ? text + printed : printed + text;
        })
        .join("\n")
    : block.attrs?.author;
};

/** Types into one piece of one declaration, as the title view does. */
const editEntry = (entry: number, piece: number, text: string) => (block: JSONContent) => {
  const entries = structuredClone(block.attrs!.frontMatter as Entry[]);
  // Counted under the titles, which are entries too.
  entries.filter((item) => item.name !== "title")[entry]!.pieces[piece]!.text = text;
  block.attrs!.frontMatter = entries;
};

describe("front matter", () => {
  const title = (source: string) => blocks(source).find((node) => node.attrs?.kind === "title")!;

  it("shows real author blocks with their commands as written and edits the names", () => {
    for (const [body, preamble, author, piece, name] of [
      [
        "\\title{T}\n\\author{Ann Lee\\thanks{Funded.} \\and Bo Chen\\\\ Uni~A}\n\\maketitle",
        "",
        "Ann Lee\\thanks{Funded.}\nBo Chen\nUni\u00a0A",
        0,
        "Ann Lee",
      ],
      [
        "\\title{T}\n\\author[1]{Ann}\n\\author[2]{Bo}\n\\affil[1]{Uni A}\n\\affil[2]{Uni B}\n\\maketitle",
        "\\usepackage{authblk}",
        "Ann^1\nBo^2\n^1Uni A\n^2Uni B",
        0,
        "Ann",
      ],
      [
        "\\title{T}\n\\author{\\IEEEauthorblockN{Ann Lee}\n\\IEEEauthorblockA{Uni A\\\\ ann@a.org}}\n\\maketitle",
        "",
        "\\IEEEauthorblockN{Ann Lee} \\IEEEauthorblockA{Uni A\nann@a.org}",
        2,
        "Ann Lee",
      ],
    ] as const) {
      bothEndings(`${body}\n\nNext.`, (body) => {
        const source = document(body, preamble);
        expect(
          blocks(source).some((node) => node.type === "latexRawBlock"),
          body,
        ).toBe(false);
        const block = title(source);
        expect(printedAuthors(block)).toBe(author);
        const at = blocks(source).findIndex((node) => node.attrs?.kind === "title");
        expect(edit(source, editEntry(0, piece, `${name}x`), at)).toBe(
          document(body.replace(name, `${name}x`), preamble),
        );
        const index = blocks(source).findIndex((node) => node.type === "paragraph");
        expect(edit(source, append("Next.", "X"), index)).toBe(
          document(body.replace("Next.", "Next.X"), preamble),
        );
      });
    }
  });

  it("edits a plain title beside a locked author block byte-exactly", () => {
    bothEndings(
      "\\title[Short]{Long~title}\n\\author[1]{Ann}\n\\affil[1]{Uni}\n\\maketitle",
      (body) => {
        const source = document(body, "\\usepackage{authblk}");
        const index = blocks(source).findIndex((node) => node.attrs?.kind === "title");
        expect(
          edit(source, (node) => typeInTitleField(node, "title", (text) => `${text} more`), index),
        ).toBe(document(body.replace("Long~title", "Long~title more"), "\\usepackage{authblk}"));
      },
    );
  });

  it("shows maths and marks in a title as written and edits the words beside them", () => {
    const source = document("\\title{Beta $x$ and \\emph{y}}\n\\maketitle");
    const block = title(source);
    expect(titleEntries(block)[0]!.pieces).toEqual([
      { text: "Beta ", editable: true },
      { text: "$x$", editable: false },
      { text: " and ", editable: true },
      { text: "\\emph{y}", editable: false },
      { text: "", editable: true },
    ]);
    const and = (node: JSONContent) => typeInTitleField(node, "title", " or ", { piece: 2 });
    expect(edit(source, and)).toBe(document("\\title{Beta $x$ or \\emph{y}}\n\\maketitle"));
  });
});

describe("adding a title", () => {
  it("keeps every existing declaration byte for byte and only adds what is missing", () => {
    const authblk = String.raw`\documentclass{article}
\usepackage{authblk}
\title{T}
\author[1]{Ann}
\author[2]{Bo}
\affil[1]{Lab}
\affil[2]{Uni}
\date{}
\begin{document}
Text.
\end{document}
`;
    const short = String.raw`\documentclass{article}
\title[S]{Beta--one \ae{} two}
\begin{document}
Text.
\end{document}
`;
    for (const eol of ["\n", "\r\n"]) {
      const source = authblk.replace(/\n/gu, eol);
      const prepared = prepareLatexDocumentTitle(source);
      expect(prepared?.source).toBe(
        source.replace(`\\begin{document}${eol}`, `\\begin{document}${eol}\\maketitle${eol}${eol}`),
      );
      expect(applyDocumentSourcePatches(source, prepared!.edit.patches)).toBe(prepared!.source);
      const titled = prepareLatexDocumentTitle(short.replace(/\n/gu, eol))?.source;
      expect(titled).toContain(String.raw`\title[S]{Beta--one \ae{} two}`);
      expect(titled).toContain(`\\author{}${eol}\\date{}${eol}`);
    }
  });

  it("refuses when a declaration exists that it cannot read", () => {
    const source =
      "\\documentclass{article}\n\\author[1]\n\n{Ann}\n\\begin{document}\nText.\n\\end{document}\n";
    expect(prepareLatexDocumentTitle(source)).toBeNull();
  });
});

describe("unnumbered headings with a short title", () => {
  it("refuses to drop the number of a heading with a short title", () => {
    bothEndings("\\section[Short]{Long}\n\\label{s}", (body) => {
      expect(
        edit(document(body), (heading) => {
          heading.attrs!.unnumbered = true;
        }),
      ).toBeNull();
    });
  });

  it("keeps an imported starred heading with a short title as source", () => {
    const source = document(r`\section*[Short]{Long}`);
    expect(blocks(source)[0]?.type).toBe("latexRawBlock");
    expect(edit(source, () => {})).toBe(source);
  });
});

describe("heading label removal and formatting", () => {
  it("removes exactly the label command and keeps the gap before it", () => {
    bothEndings("\\section[S]{Beta}\n  \\label{s}\n\nNext.", (body) => {
      expect(
        edit(document(body), (heading) => {
          heading.attrs!.referenceLabel = null;
        }),
      ).toBe(document(body.replace("\\label{s}", "")));
    });
  });

  it("refuses to format a title across a comment instead of moving the comment", () => {
    bothEndings("\\section[S]{Abc %keep\nXyz}\n\\label{s}", (body) => {
      expect(
        edit(document(body), (heading) => {
          for (const run of nodes(heading).filter((node) => node.type === "text"))
            run.marks = [{ type: "bold" }];
        }),
      ).toBeNull();
    });
  });
});

describe("label rename", () => {
  it("refuses a rename that would write inside a locked note or title block", () => {
    for (const body of [
      "\\section[S]{Long}\n\\label{s}\nA\\marginpar[L]{See \\ref{s}} B\\footnotetext{Note \\ref{s}}",
      "\\section{Long}\n\\label{s}\nA\\footnotetext[2]{Note \\ref{s}}",
      "\\section{A}\\label{s}\nA\\marginpar\n{See \\ref{s}} B",
      "\\section{A}\\label{s}\nA\\footnotetext\n{See \\ref{s}} B",
      "\\section{A}\\label{s}\nA\\marginpar % side\n[L]\n{See \\ref{s}} B",
    ]) {
      const source = document(body);
      expect(renameLatexLabel(source, "s", "new")).toHaveProperty("error");
    }
    const title = document("\\section{Long}\n\\label{s}", "\\title{About \\ref{s}}");
    expect(renameLatexLabel(title, "s", "new")).toHaveProperty("error");
  });

  it("still renames references in editable notes and prose", () => {
    const body = "\\section{Long}\n\\label{s}\nA\\footnote{See \\ref{s}} B \\ref{s}.";
    const result = renameLatexLabel(document(body), "s", "new");
    expect("source" in result && result.source).toBe(document(body.replaceAll("{s}", "{new}")));
  });
});

describe("author blocks as printed", () => {
  const title = (source: string) => blocks(source).find((node) => node.attrs?.kind === "title")!;

  it("shows every repeated author declaration where it stands", () => {
    const repeated = document("\\title{T}\n\\author{Old}\n\\author{New}\n\\maketitle");
    expect(printedAuthors(title(repeated))).toBe("Old\nNew");
    expect(edit(repeated, editEntry(1, 0, "Newer"))).toBe(
      document("\\title{T}\n\\author{Old}\n\\author{Newer}\n\\maketitle"),
    );
    const authblk = title(
      document(
        "\\title{T}\n\\author[1]{A}\n\\author[1]{A}\n\\affil[1]{Lab}\n\\maketitle",
        "\\usepackage{authblk}",
      ),
    );
    expect(printedAuthors(authblk)).toBe("A^1\nA^1\n^1Lab");
  });

  it("never shows commented text in an author block", () => {
    bothEndings("\\title{T}\n\\author{A\\\\% secret\nB}\n\\maketitle", (body) => {
      expect(printedAuthors(title(document(body)))).toBe("A\nB");
    });
    bothEndings(
      "\\title{T}\n\\author[1]{Ann % private\n Lee}\n\\affil[1]{Lab}\n\\maketitle",
      (body) => {
        expect(printedAuthors(title(document(body, "\\usepackage{authblk}")))).toBe(
          "Ann Lee^1\n^1Lab",
        );
      },
    );
  });

  it("shows note texts and margin notes without their comments", () => {
    for (const eol of ["\n", "\r\n"]) {
      expect(latexDisplayWithoutComments(`Text% private${eol}here`)).toBe("Texthere");
      expect(latexDisplayWithoutComments(`C% secret${eol}  D \\% kept`)).toBe("CD \\% kept");
    }
  });
});

describe("table captions with a short caption", () => {
  const table = (caption: string) =>
    `\\begin{table}\n${caption}\n\\label{t}\n\\begin{tabular}{l}a\\\\\\end{tabular}\n\\end{table}`;

  it("reads a short caption with an escaped percent or nested braces", () => {
    for (const caption of [r`\caption[Cost 5\%]{Long}`, r`\caption[\textbf{A {B}}]{Long}`])
      bothEndings(table(caption), (body) => {
        const source = document(body);
        const [float] = blocks(source);
        expect(float?.attrs?.caption, caption).toBe("Long");
        expect(
          edit(source, (float) => {
            float.attrs!.caption = "New";
          }),
        ).toBe(document(body.replace("{Long}", "{New}")));
      });
  });

  it("never adds a second caption beside one it cannot read", () => {
    const body = table("\\caption[Cost % note\n]{Long}");
    const source = document(body);
    const [float] = blocks(source);
    expect(float?.attrs?.editable).toBe(true);
    expect(
      edit(source, (float) => {
        float.attrs!.caption = "New";
      }),
    ).toBeNull();
  });

  it("edits a cell beside a caption Visual shows but cannot edit", () => {
    for (const caption of [r`\caption{A \texttt{wide} table.}`, r`\caption{(\ref{eq:mean})}`]) {
      const body = table(caption);
      const source = document(body);
      expect(
        edit(source, (float) => {
          float.attrs!.rows[0][0] = "b";
        }),
        caption,
      ).toBe(document(body.replace("{l}a", "{l}b")));
      expect(
        edit(source, (float) => {
          float.attrs!.caption = "New";
        }),
        caption,
      ).toBeNull();
    }
  });
});

describe("title beside authors Visual cannot edit", () => {
  const source = (title: string, date: string) =>
    document(r`\maketitle`, `\\title{${title}}\n\\author{A. One \\and B. Two}\n\\date{${date}}`);
  const change = (before: string, update: (title: JSONContent) => void) => {
    const projected = projectLatexVisualDocument(before);
    const next = structuredClone(projected.content);
    update(next.content!.find((node) => node.attrs?.kind === "title")!);
    return applyLatexVisualDocumentChange(before, projected, next)?.source ?? null;
  };

  it("edits the title, the date and each author name in its own declaration", () => {
    const before = source("Soil", "May 2026");
    const title = (node: JSONContent) => typeInTitleField(node, "title", (text) => `${text}x`);
    expect(change(before, title)).toBe(source("Soilx", "May 2026"));
    expect(change(before, editEntry(1, 0, "May 2026x"))).toBe(source("Soil", "May 2026x"));
    expect(change(before, editEntry(0, 2, "B. Twox"))).toBe(
      source("Soil", "May 2026").replace("B. Two", "B. Twox"),
    );
  });
});

describe("figure appearance", () => {
  const graphicx = "\\usepackage{graphicx}";
  const figure =
    "\\begin{figure}[ht]\n\\centering\n\\includegraphics[width=0.5\\linewidth, angle=0]{a}\n\\caption[Short]{Long--text}\n\\label{f}\n\\end{figure}";
  const change = (attrs: Record<string, unknown>) => (node: JSONContent) => {
    Object.assign(node.attrs!, attrs);
  };

  it("changes only the bytes of width, placement, alignment, star and label", () => {
    bothEndings(figure, (body, eol) => {
      const source = document(body, graphicx);
      const expected = (next: string) => document(next, graphicx);
      expect(edit(source, change({ figureWidth: "0.7\\linewidth" }))).toBe(
        expected(body.replace("0.5", "0.7")),
      );
      expect(edit(source, change({ figureWidth: "" }))).toBe(
        expected(body.replace("width=0.5\\linewidth, ", "")),
      );
      expect(edit(source, change({ figurePlacement: "p" }))).toBe(
        expected(body.replace("[ht]", "[p]")),
      );
      expect(edit(source, change({ figurePlacement: "" }))).toBe(
        expected(body.replace("[ht]", "")),
      );
      expect(edit(source, change({ figureAlignment: "left" }))).toBe(
        expected(body.replace("\\centering", "\\raggedright")),
      );
      expect(edit(source, change({ figureStarred: true }))).toBe(
        expected(body.replaceAll("{figure}", "{figure*}")),
      );
      expect(edit(source, change({ label: "" }))).toBe(
        expected(body.replace(`\\label{f}${eol}`, "")),
      );
      expect(edit(source, change({ figureWidth: "3cm", caption: "Long\u2013text more" }))).toBe(
        expected(body.replace("0.5\\linewidth", "3cm").replace("Long--text", "Long--text more")),
      );
    });
    const unlabelled = figure.replace("\n\\label{f}", "");
    expect(edit(document(unlabelled, graphicx), change({ label: "f:new" }))).toBe(
      document(unlabelled.replace("{Long--text}", "{Long--text}\\label{f:new}"), graphicx),
    );
  });

  it("refuses a change that would rebuild the figure from display text", () => {
    bothEndings(figure, (body) => {
      const source = document(body, graphicx);
      expect(edit(source, change({ figureCaptionPosition: "above" }))).toBeNull();
    });
  });
});

describe("heading splits and moves", () => {
  it("refuses a split that would give the short title or label to two headings", () => {
    for (const body of [
      "\\section[S]{Long}\n\\label{s}",
      "\\section[S]{Long}",
      "\\section{Long}\n\\label{s}",
    ])
      bothEndings(body, (body) => {
        const source = document(body);
        const projection = projectLatexVisualDocument(source);
        const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
        const heading = doc.content![0]!;
        const second = structuredClone(heading);
        heading.content = [{ type: "text", text: "Lo" }];
        second.content = [{ type: "text", text: "ng" }];
        doc.content!.splice(1, 0, second);
        expect(applyLatexVisualDocumentChange(source, projection, doc), body).toBeNull();
      });
    // A plain heading still splits.
    const plain = document("\\section{Long}");
    const projection = projectLatexVisualDocument(plain);
    const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
    const second = structuredClone(doc.content![0]!);
    doc.content![0]!.content = [{ type: "text", text: "Lo" }];
    second.content = [{ type: "text", text: "ng" }];
    doc.content!.splice(1, 0, second);
    expect(applyLatexVisualDocumentChange(plain, projection, doc)?.source).toBe(
      document("\\section{Lo}\n\n\\section{ng}"),
    );
  });

  it("keeps each heading's short title with its own heading when headings swap", () => {
    bothEndings("\\section[S]{A}\n\n\\section[T]{B}\n\\label{b}", (body, eol) => {
      const source = document(body);
      const projection = projectLatexVisualDocument(source);
      const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
      doc.content!.splice(0, 2, doc.content![1]!, doc.content![0]!);
      expect(applyLatexVisualDocumentChange(source, projection, doc)?.source).toBe(
        document(`\\section[T]{B}${eol}\\label{b}${eol}${eol}\\section[S]{A}`),
      );
    });
  });
});

describe("a quote inside a list item", () => {
  const retype = (from: string, to: string) => (list: JSONContent) => {
    const run = nodes(list).find((node) => node.text?.includes(from))!;
    run.text = run.text!.replace(from, to);
  };

  it("patches the changed paragraph inside its quote and keeps both line breaks", () => {
    for (const [quote, word] of [
      ["\\begin{quote}\nfirst line\nsecond line\n\\end{quote}", "second"],
      [
        "\\begin{quote}\nDiscusses how actions behave.\nGeneralizes $\\Delta$-collections.\n\\end{quote}",
        "Generalizes",
      ],
    ])
      bothEndings(
        `\\begin{itemize}\n\\item Romagny: \\emph{Actions}\n\\cite{r}\n${quote}\n\\item Next\n\\end{itemize}`,
        (body) => {
          const source = document(body);
          const typed = word!.replace(/^(...)/u, "$1X");
          const once = edit(source, retype(word!, typed));
          expect(once).toBe(document(body.replace(word!, typed)));
          expect(edit(once!, retype(typed, `${typed}Y`))).toBe(
            document(body.replace(word!, `${typed}Y`)),
          );
        },
      );
  });
});

describe("list item splits", () => {
  /** Splits the item containing `text` after `at` characters, as Enter does. */
  const split = (text: string, at: number) => (list: JSONContent) => {
    const index = list.content!.findIndex((item) =>
      nodes(item).some((node) => node.text?.includes(text)),
    );
    const item = list.content![index]!;
    const second = structuredClone(item);
    const run = nodes(item).find((node) => node.text?.includes(text))!;
    const runCopy = nodes(second).find((node) => node.text?.includes(text))!;
    const offset = run.text!.indexOf(text) + at;
    runCopy.text = run.text!.slice(offset);
    run.text = run.text!.slice(0, offset);
    list.content!.splice(index + 1, 0, second);
  };

  it("refuses a split that would move the item's comment outside the list", () => {
    const body = "\\begin{enumerate}\n\\item[X] Beta\n% \\item Hidden\n\\end{enumerate}";
    bothEndings(body, (body) => {
      expect(edit(document(body), split("Beta", 2)), body).toBeNull();
    });
  });

  it("splits an item at the caret and keeps a comment after its text once, on the last part", () => {
    const body = "\\begin{itemize}\n\\item Alpha\n\\item Beta % keep\n\\item Gamma\n\\end{itemize}";
    bothEndings(body, (body) => {
      const eol = body.includes("\r\n") ? "\r\n" : "\n";
      expect(edit(document(body), split("Beta", 2)), body).toBe(
        document(body.replace("\\item Beta % keep", `\\item Be${eol}\\item ta % keep`)),
      );
    });
  });

  it("still splits an item without comments", () => {
    const body = "\\begin{itemize}\n\\item Alpha\n\\item Beta\n\\end{itemize}";
    expect(edit(document(body), split("Beta", 2))).toBe(
      document("\\begin{itemize}\n\\item Alpha\n\\item Be\n\\item ta\n\\end{itemize}"),
    );
  });
});

describe("a comment after a nested list", () => {
  it("saves typing in the next item and keeps the comment", () => {
    const body =
      "\\begin{itemize}\n\\item A\n\\begin{itemize}\n\\item Hi\n\\end{itemize}\n% next\n\\item Beta\n\\end{itemize}";
    bothEndings(body, (body) => {
      expect(edit(document(body), append("Beta", ""), 0)).toBe(document(body));
      const prepend = (node: JSONContent) => {
        nodes(node).find((item) => item.text === "Beta")!.text = "ZBeta";
      };
      expect(edit(document(body), prepend)).toBe(document(body.replace("Beta", "ZBeta")));
      expect(edit(document(body), append("Hi", "Z"))).toBe(document(body.replace("Hi", "HiZ")));
      expect(edit(document(body), append("A", "Z"))).toBe(
        document(body.replace("item A", "item AZ")),
      );
    });
  });
});

describe("list item order", () => {
  it("saves a reorder of items with equal text but different markers", () => {
    bothEndings(
      "\\begin{enumerate}\n\\item Beta\n\\item[X] Beta\n\\item Gamma\n\\end{enumerate}",
      (body, eol) => {
        expect(
          edit(document(body), (list) => {
            list.content!.splice(0, 2, list.content![1]!, list.content![0]!);
          }),
        ).toBe(
          document(
            body.replace(`\\item Beta${eol}\\item[X] Beta`, `\\item[X] Beta${eol}\\item Beta`),
          ),
        );
      },
    );
  });
});

describe("items with their own markers across lists", () => {
  const enumitem = "\\usepackage{enumitem}";
  const body = "\\begin{enumerate}\n\\item Alpha\n\\item[X] Beta\n\\item Gamma\n\\end{enumerate}";

  it("keeps the marker when part of a list becomes another kind of list", () => {
    const source = document(body, enumitem);
    const projection = projectLatexVisualDocument(source);
    const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
    const list = doc.content![0]!;
    const [alpha, beta, gamma] = list.content!;
    // What the list control builds: the list before, the converted items, and
    // the rest continuing at the next automatic number.
    doc.content!.splice(
      0,
      1,
      { ...list, content: [alpha!] },
      { type: "bulletList", content: [beta!] },
      { ...list, attrs: { ...list.attrs, sourceId: null, start: 2 }, content: [gamma!] },
    );
    expect(applyLatexVisualDocumentChange(source, projection, doc)?.source).toBe(
      document(
        "\\begin{enumerate}\n\\item Alpha\n\\end{enumerate}\n\n\\begin{itemize}\n\\item[X] Beta\n\\end{itemize}\n\n\\begin{enumerate}[start=2]\n\\item Gamma\n\\end{enumerate}",
        enumitem,
      ),
    );
  });

  it("keeps an item's own bytes and comment when part of a list changes kind", () => {
    for (const [item, kept] of [
      ["\\item Beta--one % keep", "\\item Beta--one % keep"],
      ["\\item[X] \\ae{} word", "\\item[X] \\ae{} word"],
    ])
      bothEndings(`\\begin{itemize}\n\\item A\n${item}\n\\end{itemize}`, (body, eol) => {
        const source = document(body);
        const projection = projectLatexVisualDocument(source);
        const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
        const list = doc.content![0]!;
        const [alpha, beta] = list.content!;
        doc.content!.splice(
          0,
          1,
          { ...list, content: [alpha!] },
          { type: "orderedList", content: [beta!] },
        );
        expect(applyLatexVisualDocumentChange(source, projection, doc)?.source ?? null).toBe(
          document(
            `\\begin{itemize}\n\\item A\n\\end{itemize}\n\n\\begin{enumerate}\n${kept}\n\\end{enumerate}`.replace(
              /\n/gu,
              eol,
            ),
          ),
        );
      });
  });

  it("keeps the marker when the item is indented into a new list", () => {
    const source = document(body);
    expect(
      edit(source, (list) => {
        const [alpha, beta, gamma] = list.content!;
        alpha!.content!.push({ type: "orderedList", content: [beta!] });
        list.content = [alpha!, gamma!];
      }),
    ).toBe(
      document(
        "\\begin{enumerate}\n\\item Alpha\n\n\\begin{enumerate}\n\\item[X] Beta\n\\end{enumerate}\n\\item Gamma\n\\end{enumerate}",
      ),
    );
  });

  it("refuses a split of an item with its own marker", () => {
    expect(
      edit(document(body), (list) => {
        const beta = list.content![1]!;
        const second = structuredClone(beta);
        nodes(beta).find((node) => node.text === "Beta")!.text = "Be";
        nodes(second).find((node) => node.text === "Beta")!.text = "ta";
        list.content!.splice(2, 0, second);
      }),
    ).toBeNull();
  });
});

describe("item markers after a comment", () => {
  it("keeps a list source-owned when a comment separates \\item from its marker", () => {
    const source = document(
      "\\begin{enumerate}\n\\item% hide\n[x] Hi\n\\item Second\n\\end{enumerate}",
    );
    expect(blocks(source)[0]?.type).toBe("latexRawBlock");
    expect(edit(source, () => {})).toBe(source);
    const comment = "\\begin{itemize}\n\\item % note\nAlpha\n\\end{itemize}";
    expect(blocks(document(comment))[0]?.type).toBe("bulletList");
  });
});

describe("locked note pieces", () => {
  const pieces = ["\\marginpar[L]{R}", "\\footnotemark[3]", "\\footnotetext[2]{Txt}"];
  const locked = (paragraph: JSONContent) =>
    paragraph.content!.findIndex((node) => node.type === "latexInlineCommand");

  it("removes a locked piece whole by a cut or a paste over it", () => {
    for (const piece of pieces)
      bothEndings(`A${piece} B`, (body) => {
        const source = document(body);
        // Cut: the piece goes, the text around it stays.
        expect(
          edit(source, (paragraph) => {
            paragraph.content!.splice(locked(paragraph), 1);
          }),
          piece,
        ).toBe(document(body.replace(piece, "")));
        // Paste over it.
        expect(
          edit(source, (paragraph) => {
            paragraph.content!.splice(locked(paragraph), 1, { type: "text", text: "Hello" });
          }),
        ).toBe(document(body.replace(piece, "Hello")));
      });
  });

  it("refuses formatting across a locked piece", () => {
    const source = document("A\\marginpar[L]{R} B");
    expect(
      edit(source, (paragraph) => {
        for (const node of paragraph.content!) node.marks = [{ type: "bold" }];
      }),
    ).toBeNull();
  });

  it("refuses a reorder of locked pieces, and moves one whole", () => {
    const source = document("A\\footnotemark[3] B\\footnotemark[4] C");
    const paste = (paragraph: JSONContent) => {
      const marks = paragraph.content!.filter((node) => node.type === "latexInlineCommand");
      paragraph.content = [
        { type: "text", text: "A" },
        marks[1]!,
        { type: "text", text: " B" },
        marks[0]!,
        { type: "text", text: " C" },
      ];
    };
    expect(edit(source, paste)).toBeNull();
    const margin = document("A\\marginpar{R} B C");
    expect(
      edit(margin, (paragraph) => {
        const note = paragraph.content!.find((node) => node.type === "latexInlineCommand")!;
        paragraph.content = [{ type: "text", text: "A B" }, note, { type: "text", text: " C" }];
      }),
    ).toBe(document("A B\\marginpar{R} C"));
  });

  it("still accepts typing beside a locked piece", () => {
    for (const piece of pieces) {
      const source = document(`A${piece} B`);
      expect(edit(source, append(" B", "X"))).toBe(document(`A${piece} BX`));
    }
  });
});

describe("copying and pasting headings", () => {
  /** What the editor inserts for pasted LaTeX: its blocks without source owners. */
  const pasted = (text: string) =>
    projectLatexVisualDocument(text).content.content!.map((node) => ({
      ...node,
      attrs: { ...node.attrs, sourceId: null },
    }));

  it("pastes a heading with its short title and label separator byte for byte", () => {
    for (const eol of ["\n", "\r\n"]) {
      const source = document("End.").replace(/\n/gu, eol);
      const projection = projectLatexVisualDocument(source);
      const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
      doc.content!.push(...pasted("\\section[ABC]{Long}\n\\label{s}"));
      expect(applyLatexVisualDocumentChange(source, projection, doc)?.source).toBe(
        document("End.\n\n\\section[ABC]{Long}\n\\label{s}").replace(/\n/gu, eol),
      );
    }
  });

  it("copies a heading with its authored source", async () => {
    const { Schema, Slice, Fragment } = await import("@tiptap/pm/model");
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        text: { group: "inline" },
        heading: {
          group: "block",
          content: "inline*",
          attrs: {
            level: { default: 2 },
            latexSource: { default: null },
            referenceLabel: { default: null },
            unnumbered: { default: false },
          },
        },
      },
    });
    const [heading] = blocks(document("\\section[S]{Long}\n\\label{s}"));
    const node = schema.nodeFromJSON({ ...heading, attrs: { ...heading!.attrs } });
    expect(latexSelectionClipboard(new Slice(Fragment.from(node), 0, 0))).toBe(
      "\\section[S]{Long}\n\\label{s}",
    );
  });
});

describe("titles and markers with maths", () => {
  it("shows a title's commands as written and maths symbols in item labels", () => {
    const [title] = blocks(
      document(
        "\\title{$\\alpha$ and \\texorpdfstring{TeX}{PDF}}\n\\maketitle",
        "\\usepackage{hyperref}",
      ),
    ).filter((node) => node.attrs?.kind === "title");
    expect(
      titleEntries(title!)[0]!
        .pieces.map((piece) => piece.text)
        .join(""),
    ).toBe("$\\alpha$ and \\texorpdfstring{TeX}{PDF}");
    const [list] = blocks(
      document("\\begin{enumerate}\n\\item[$\\alpha$] Hi\n\\item Second\n\\end{enumerate}"),
    );
    expect(list?.content?.[0]?.attrs?.sourceMeta?.itemLabel).toBe("α");
  });
});
