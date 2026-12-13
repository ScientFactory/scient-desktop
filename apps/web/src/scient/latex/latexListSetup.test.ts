import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import {
  latexListBullet,
  latexListLabelPresentation,
  latexListLead,
  parseLatexListOptions,
} from "./latexListOptions";

// enumitem labels with text around the counter, itemize marks, and setup written before
// a list's first \item draw as the list; typing in an item changes only its bytes.

const document = (body: string) =>
  `\\documentclass{article}\n\\usepackage{enumitem}\n\\begin{document}\n${body}\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\r?\n/gu, "\r\n");
const first = (source: string) => projectLatexVisualDocument(source).content.content![0]!;

function nodes(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(nodes)];
}

function edit(source: string, action: (doc: JSONContent) => void) {
  const projection = projectLatexVisualDocument(source);
  const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
  expect(applyLatexVisualDocumentChange(source, projection, structuredClone(doc))?.source).toBe(
    source,
  );
  action(doc);
  const change = applyLatexVisualDocumentChange(source, projection, doc);
  if (change) expect(applyDocumentSourcePatches(source, change.edit.patches)).toBe(change.source);
  return change?.source ?? null;
}

const append = (text: string, added: string) => (doc: JSONContent) => {
  const run = nodes(doc).find((node) => node.text?.includes(text))!;
  run.text = run.text!.replace(text, text + added);
};

function bothEndings(body: string, run: (body: string) => void) {
  run(body);
  run(crlf(body));
}

describe("list labels", () => {
  it("reads counters with text and a font around them", () => {
    expect(latexListLabelPresentation("\\textbf{Aim \\arabic*.}")).toEqual({
      style: "decimal",
      prefix: "Aim ",
      suffix: ".",
      font: "textbf",
    });
    expect(latexListLabelPresentation("\\roman*.")).toMatchObject({
      style: "lower-roman",
      prefix: "",
      suffix: ".",
    });
    expect(latexListLabelPresentation("\\arabic*)")).toMatchObject({ suffix: ")" });
    expect(latexListLabelPresentation("(\\alph*)")).toMatchObject({ prefix: "(", suffix: ")" });
    for (const label of ["\\ref{x}\\arabic*", "\\arabic*\\quad", "\\textcolor{red}{\\arabic*}"])
      expect(latexListLabelPresentation(label), label).toBeNull();
  });

  it("draws a formatted enumerate label and keeps its options when an item changes", () => {
    bothEndings(
      "\\begin{enumerate}[label=\\textbf{A\\arabic*},start=4]\n  \\item bounded support.\n\\end{enumerate}",
      (body) => {
        const source = document(body);
        const list = first(source);
        expect(list.type).toBe("orderedList");
        expect(list.attrs?.start).toBe(4);
        expect(edit(source, append("support", "s"))).toBe(
          document(body.replace("support", "supports")),
        );
      },
    );
  });

  it("draws an itemize mark and keeps other labels as source", () => {
    expect(latexListBullet("--")).toBe("–");
    expect(latexListBullet("$\\bullet$")).toBe("•");
    expect(latexListBullet("\\textbf{x}")).toBeNull();
    const source = document("\\begin{itemize}[label=--]\n\\item red\n\\end{itemize}");
    expect(first(source).type).toBe("bulletList");
    expect(edit(source, append("red", "s"))).toBe(source.replace("red", "reds"));
    expect(
      first(document("\\begin{itemize}[label=\\ding{43}]\n\\item a\n\\end{itemize}")).type,
    ).toBe("latexRawBlock");
  });
});

describe("enumerate package labels", () => {
  it("draws a label template as the label it prints", () => {
    for (const [template, label] of [
      ["(a)", "(\\alph*)"],
      ["a)", "\\alph*)"],
      ["(i)", "(\\roman*)"],
      ["(1)", "(\\arabic*)"],
      ["I.", "\\Roman*."],
      ["A:", "\\Alph*:"],
    ])
      bothEndings(`\\begin{enumerate}[${template}]\n\\item first\n\\end{enumerate}`, (body) => {
        const source = document(body);
        const list = first(source);
        expect(list.type, template).toBe("orderedList");
        expect(parseLatexListOptions(list.attrs?.latexListOptions)?.label, template).toBe(label);
        expect(edit(source, append("first", "!"))).toBe(source.replace("first", "first!"));
      });
  });

  it("refuses a numbering change the template cannot hold", () => {
    const source = document("\\begin{enumerate}[(a)]\n\\item first\n\\end{enumerate}");
    expect(
      edit(source, (doc) => {
        doc.content![0]!.attrs!.start = 3;
      }),
    ).toBeNull();
  });

  it("keeps a template with words or two counters as source", () => {
    for (const template of ["Step 1", "(a1)", "toString"])
      expect(
        first(document(`\\begin{enumerate}[${template}]\n\\item A.\n\\end{enumerate}`)).type,
        template,
      ).toBe("latexRawBlock");
  });

  it("draws enumitem's computed margin and widest label options", () => {
    const source = document(
      "\\begin{enumerate}[label=(\\roman*), leftmargin=*, widest=iii, labelsep=0.5em]\n\\item A.\n\\end{enumerate}",
    );
    expect(first(source).type).toBe("orderedList");
    expect(edit(source, append("A.", "B"))).toBe(source.replace("A.", "A.B"));
  });
});

describe("Beamer lists", () => {
  const deck = (body: string) =>
    `\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}{Why}\n${body}\n\\end{frame}\n\\end{document}\n`;

  it("draws a list revealed item by item and keeps its overlay option", () => {
    for (const option of ["<+->", "<+-| alert@+>", "<2->"])
      bothEndings(
        `  \\begin{itemize}[${option}]\n    \\item Reads outnumber writes.\n    \\item<3-> Latency.\n  \\end{itemize}`,
        (body) => {
          const source = deck(body);
          const all = projectLatexVisualDocument(source).content.content!.flatMap(nodes);
          expect(
            all.some((node) => node.type === "bulletList"),
            option,
          ).toBe(true);
          expect(
            all.some((node) => node.type === "latexRawBlock"),
            option,
          ).toBe(false);
          expect(edit(source, append("Latency", "!"))).toBe(
            deck(body.replace("Latency", "Latency!")),
          );
        },
      );
  });

  it("keeps a list in source when its default overlay leaves the items out of the slides", () => {
    for (const option of ["<article>", "<beamer:0>", "<0>", "<beamer:1| article>"]) {
      const source = deck(`\\begin{enumerate}[${option}]\n\\item hidden\n\\end{enumerate}`);
      const all = projectLatexVisualDocument(source).content.content!.flatMap(nodes);
      expect(
        all.some((node) => node.type === "orderedList"),
        option,
      ).toBe(false);
      const projection = projectLatexVisualDocument(source);
      expect(applyLatexVisualDocumentChange(source, projection, projection.content)?.source).toBe(
        source,
      );
    }
    // A specification for another mode only leaves the slides' items in place.
    const handout = deck("\\begin{enumerate}[<handout:0>]\n\\item shown\n\\end{enumerate}");
    expect(
      projectLatexVisualDocument(handout)
        .content.content!.flatMap(nodes)
        .some((node) => node.type === "orderedList"),
    ).toBe(true);
    // Outside a Beamer document an overlay is not a list option.
    const article = `\\documentclass{article}\n\\begin{document}\n\\begin{itemize}[<+->]\n\\item A.\n\\end{itemize}\n\\end{document}\n`;
    expect(
      projectLatexVisualDocument(article)
        .content.content!.flatMap(nodes)
        .some((node) => node.type === "bulletList"),
    ).toBe(false);
  });

  it("refuses a numbering change to an overlay option", () => {
    const source = deck("\\begin{enumerate}[<+->]\n\\item A.\n\\end{enumerate}");
    expect(
      edit(source, (doc) => {
        nodes(doc).find((node) => node.type === "orderedList")!.attrs!.start = 2;
      }),
    ).toBeNull();
  });
});

describe("list setup before the first item", () => {
  it("draws the list and keeps the setup's bytes when an item changes", () => {
    for (const lead of [
      "\\setlength{\\itemsep}{2pt}",
      "\\setlength\\itemsep{0pt} % tight\n\\setlength{\\parskip}{0pt}",
      "\\itemsep0pt",
      "\\itemsep=-2pt\\parsep 1ex",
      "\\setcounter{enumi}{6}",
      "\\addtolength{\\itemsep}{-1ex}",
    ])
      bothEndings(
        `\\begin{enumerate}\n${lead}\n\\item An online algorithm.\n\\item A proof.\n\\end{enumerate}`,
        (body) => {
          const source = document(body);
          const list = first(source);
          expect(list.type, lead).toBe("orderedList");
          expect(list.attrs?.latexListLead, lead).toContain(lead.split("\n")[0]);
          expect(edit(source, append("proof", "s"))).toBe(
            document(body.replace("proof", "proofs")),
          );
        },
      );
  });

  it("reads the spacing and counter the items use", () => {
    expect(latexListLead("\\setlength{\\itemsep}{2pt}\n\\setcounter{enumi}{6}")).toEqual({
      layout: { itemsep: "2pt" },
      counter: 6,
    });
    // A negative or relative change keeps the class spacing in the drawing.
    expect(latexListLead("\\itemsep=-2pt\\addtolength{\\parsep}{1pt}")).toEqual({
      layout: {},
      counter: null,
    });
  });

  it("keeps a list whose setup does anything else as source", () => {
    for (const lead of [
      "\\vspace{1em}",
      "\\setlength{\\baselineskip}{2pt}",
      "\\setcounter{page}{2}",
      "\\renewcommand{\\labelenumi}{x}",
      "Text",
    ])
      expect(
        first(document(`\\begin{enumerate}\n${lead}\n\\item A.\n\\end{enumerate}`)).type,
        lead,
      ).toBe("latexRawBlock");
  });
});
