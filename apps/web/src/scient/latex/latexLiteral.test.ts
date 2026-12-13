import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string, preamble = "\\usepackage{minted,listings,fancyvrb}") =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\nAfter text.\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\n/gu, "\r\n");

function walk(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(walk)];
}
function project(source: string) {
  const projection = projectLatexVisualDocument(source);
  return { projection, content: structuredClone(projection.content) };
}
/** The first top-level node, which every case places before the trailing paragraph. */
function first(source: string) {
  return project(source).content.content![0]!;
}
function save(source: string, change: (content: JSONContent) => void) {
  const { projection, content } = project(source);
  change(content);
  return applyLatexVisualDocumentChange(source, projection, content)?.source ?? null;
}
const codeBlock = (content: JSONContent) => content.content![0]!;
const editNeighbour = (content: JSONContent) => {
  const after = walk(content).find((node) => node.text?.includes("After text."))!;
  after.text = after.text!.replace("After", "Later");
};
const noRaw = (source: string) =>
  expect(walk(project(source).content).some((node) => node.type === "latexRawBlock")).toBe(false);

/** Shared fidelity cases: no-change save, a one-byte body edit and a neighbouring edit. */
function fidelity(source: string, from: string, to: string) {
  noRaw(source);
  expect(save(source, () => {})).toBe(source);
  expect(
    save(source, (content) => {
      const block = codeBlock(content);
      block.attrs!.body = String(block.attrs!.body).replace(from, to);
    }),
  ).toBe(source.replace(from, to));
  expect(save(source, editNeighbour)).toBe(source.replace("After text.", "Later text."));
}

const hostile = "x = 1 % not a comment\n\\section{no} {} $y$ & #z\n  \\end{verbatim}x\n\tprint(1)";

describe("minted", () => {
  it("opens as an editable code block whose options and language survive body edits", () => {
    const source = document(
      `\\begin{minted}[linenos, frame=lines, fontsize=\\small]{python}\n${hostile}\n\\end{minted}`,
    );
    const node = first(source);
    expect(node.attrs).toMatchObject({
      kind: "simple",
      environment: "minted",
      editable: true,
      body: hostile,
    });
    expect(node.attrs!.sourceMeta.listingPresentation).toMatchObject({
      language: "python",
      numbers: "left",
      frame: "lines",
      basic: { size: "small" },
    });
    fidelity(source, "print(1)", "print(2)");
  });

  it("keeps CRLF, tabs and an option bracket on the next line", () => {
    const source = crlf(document("\\begin{minted}\n[autogobble]{c++}\n\tint x;\n\\end{minted}"));
    expect(first(source).attrs!.body).toBe("\tint x;");
    fidelity(source, "int x;", "int y;");
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.body = "\tint x;\n\tint y;";
      }),
    ).toBe(source.replace("\tint x;", "\tint x;\r\n\tint y;"));
  });

  it("refuses a body line that would close the environment", () => {
    const source = document("\\begin{minted}{python}\nx\n\\end{minted}");
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.body = "x\n\\end{minted}\ny";
      }),
    ).toBeNull();
  });

  it("shows a listing float caption and patches only edited caption, label or body bytes", () => {
    const source = document(
      "\\begin{listing}[H]\n\\begin{minted}{python}\nprint(1)\n\\end{minted}\n\\caption{Hello world}\n\\label{lst:hello}\n\\end{listing}",
    );
    const node = first(source);
    expect(node.attrs).toMatchObject({
      environment: "minted",
      caption: "Hello world",
      label: "lst:hello",
      sourceMeta: { float: true, listingPresentation: { captionPosition: "b" } },
    });
    fidelity(source, "print(1)", "print(2)");
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.caption = "Hello planet";
      }),
    ).toBe(source.replace("world", "planet"));
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.label = "lst:greeting";
      }),
    ).toBe(source.replace("lst:hello", "lst:greeting"));
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.caption = null;
      }),
    ).toBeNull();
  });

  it("keeps a caption the text mapper cannot edit visible and locked", () => {
    const source = document(
      "\\begin{listing}\n\\caption{Cost $O(n)$}\n\\begin{minted}{python}\nprint(1)\n\\end{minted}\n\\end{listing}",
    );
    expect(first(source).attrs).toMatchObject({
      caption: "Cost $O(n)$",
      sourceMeta: { captionLocked: true, listingPresentation: { captionPosition: "t" } },
    });
    fidelity(source, "print(1)", "print(2)");
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.caption = "Cost";
      }),
    ).toBeNull();
  });

  it("renders an included minted file as a locked file reference", () => {
    const source = document("\\inputminted[linenos]{python}{code/solver.py}");
    const node = first(source);
    expect(node.attrs).toMatchObject({
      kind: "simple",
      environment: "inputminted",
      editable: true,
      sourceMeta: { literal: true, file: { path: "code/solver.py", language: "python" } },
    });
    expect(save(source, () => {})).toBe(source);
    expect(save(source, editNeighbour)).toBe(source.replace("After text.", "Later text."));
  });
});

describe("verbatim-like blocks", () => {
  it.each([
    ["verbatim", ""],
    ["verbatim*", ""],
    ["Verbatim", "[numbers=left, frame=single, commandchars=\\\\\\{\\}]"],
    ["Verbatim*", ""],
    ["lstlisting", "[language=Python, numbers=left]"],
  ])("%s opens editable and edits only its body bytes", (environment, options) => {
    const source = document(`\\begin{${environment}}${options}\n${hostile}\n\\end{${environment}}`);
    expect(first(source).attrs).toMatchObject({ environment, editable: true, body: hostile });
    fidelity(source, "print(1)", "print(2)");
    fidelity(crlf(source), "print(1)", "print(2)");
  });

  it("reads Verbatim layout options", () => {
    const source = document("\\begin{Verbatim}[numbers=left,frame=lines]\nx\n\\end{Verbatim}");
    expect(first(source).attrs!.sourceMeta.listingPresentation).toMatchObject({
      numbers: "left",
      frame: "lines",
    });
  });

  it("reads an lstlisting option bracket on the next line as options", () => {
    const source = document("\\begin{lstlisting}\n[language=Python]\nprint(1)\n\\end{lstlisting}");
    const node = first(source);
    expect(node.attrs!.body).toBe("print(1)");
    expect(node.attrs!.sourceMeta.listingPresentation.language).toBe("Python");
    fidelity(source, "print(1)", "print(2)");
  });

  it("keeps a next-line bracket that is not options as code", () => {
    const source = document("\\begin{lstlisting}\n[1, 2]\n\\end{lstlisting}");
    expect(first(source).attrs!.body).toBe("[1, 2]");
    fidelity(source, "[1, 2]", "[1, 3]");
  });

  it("renders \\lstinputlisting as a locked file reference", () => {
    const source = document("\\lstinputlisting[language=Python, caption={Solver}]{src/a.py}");
    expect(first(source).attrs).toMatchObject({
      environment: "lstinputlisting",
      sourceMeta: { file: { path: "src/a.py", language: "Python" } },
    });
    expect(save(source, () => {})).toBe(source);
    expect(save(source, editNeighbour)).toBe(source.replace("After text.", "Later text."));
  });
});

describe("listings Visual does not fully model", () => {
  it("renders with an approximate style and edits only the body", () => {
    const source = document(
      "\\begin{lstlisting}[language=C,escapeinside={(*@}{@*)},firstnumber=10]\nsum += a[i]; (*@\\label{ln:dot}@*)\n\\end{lstlisting}",
      "\\usepackage{listings}\n\\lstdefinestyle{mine}{basicstyle=\\ttfamily}\n\\lstset{style=mine}",
    );
    expect(first(source).attrs!.sourceMeta.listingPresentation).toMatchObject({
      language: "C",
      firstNumber: 10,
    });
    fidelity(source, "sum +=", "sum -=");
  });

  it("splits a code file reference on its own line from the paragraph before it", () => {
    const source = document(
      "The settings file is included verbatim:\n\\lstinputlisting[language={},firstline=1]{settings.cfg}",
    );
    const blocks = project(source).content.content!;
    expect(blocks[0]!.type).toBe("paragraph");
    expect(blocks[1]!.attrs).toMatchObject({ environment: "lstinputlisting" });
    expect(save(source, () => {})).toBe(source);
    expect(
      save(source, (content) => {
        const text = walk(content).find((node) => node.text?.includes("included"))!;
        text.text = text.text!.replace("included", "read");
      }),
    ).toBe(source.replace("included", "read"));
  });
});

describe("inline code", () => {
  const paragraph = (body: string) => document(`${body}\n`);
  const literals = (content: JSONContent) =>
    walk(content).filter(
      (node) => node.type === "latexInlineCommand" && node.attrs?.name === "verb",
    );
  const editLiteral = (source: string, index: number, change: (text: string) => string) =>
    save(source, (content) => {
      const node = literals(content)[index]!;
      node.attrs!.argument = change(String(node.attrs!.argument));
    });

  it.each([
    ["\\verb!a%b{!", "a%b{"],
    ["\\verb*|a b|", "a b"],
    ["\\verb+\\end{x}$&#+", "\\end{x}$&#"],
    ["\\lstinline|x%y|", "x%y"],
    ["\\lstinline[language=C]{a{b}c}", "a{b}c"],
    ["\\mintinline{python}|x%y|", "x%y"],
    ["\\mintinline[style=bw]{c}{int{}x}", "int{}x"],
  ])("%s is inline code inside an editable paragraph", (piece, text) => {
    const source = paragraph(`Run ${piece} now.`);
    noRaw(source);
    expect(literals(project(source).content).map((node) => node.attrs!.argument)).toEqual([text]);
    expect(save(source, () => {})).toBe(source);
    expect(editLiteral(source, 0, (value) => `${value}Q`)).toBe(
      source.replace(piece, () => `${piece.slice(0, -1)}Q${piece.at(-1)}`),
    );
    expect(
      save(source, (content) => {
        const now = walk(content).find((node) => node.text?.includes("now."))!;
        now.text = now.text!.replace("now.", "later.");
      }),
    ).toBe(source.replace("now.", "later."));
  });

  it("chooses an unused delimiter only when the edit needs one", () => {
    const source = paragraph("Run \\lstinline|x| now.");
    expect(editLiteral(source, 0, () => "a|b")).toBe(
      source.replace("\\lstinline|x|", "\\lstinline!a|b!"),
    );
    const braces = paragraph("Run \\mintinline{c}{x} now.");
    expect(editLiteral(braces, 0, () => "a{b}")).toBe(braces.replace("{x}", "{a{b}}"));
    expect(editLiteral(braces, 0, () => "a}b")).toBe(braces.replace("{x}", "|a}b|"));
  });

  it("edits \\texttt with escaped characters byte-exactly", () => {
    const source = paragraph("Use \\texttt{a\\_b \\% c \\{d\\} \\#e \\$f \\&g} now.");
    noRaw(source);
    expect(save(source, () => {})).toBe(source);
    expect(
      save(source, (content) => {
        const code = walk(content).find((node) =>
          node.marks?.some((mark) => mark.type === "code"),
        )!;
        code.text = code.text!.replace("a_b", "a_c");
      }),
    ).toBe(source.replace("a\\_b", "a\\_c"));
  });
});
