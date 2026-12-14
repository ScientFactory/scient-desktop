import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { inlineLatexLiteralOutsideArguments, inlineLatexLiteralSource } from "./latexLiteral";
import { renameLatexLabel } from "./latexLabelAuthoring";
import { assembleVisualProject } from "./latexProjectVisual";
import { latexKeptEnds, type LatexKeptRuns } from "./latexEditRanges";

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
    ["Verbatim", "[numbers=left, frame=single, label={x}]"],
    ["Verbatim*", ""],
    ["lstlisting", "[language=Python, numbers=left]"],
  ])("%s opens editable and edits only its body bytes", (environment, options) => {
    // Another environment's closing text is code; this one's would end the body.
    const body = environment.startsWith("verbatim")
      ? hostile.replace("\\end{verbatim}", "\\end{minted}")
      : hostile;
    const source = document(`\\begin{${environment}}${options}\n${body}\n\\end{${environment}}`);
    expect(first(source).attrs).toMatchObject({ environment, editable: true, body });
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

  it.each(["lstlisting", "Verbatim"])(
    "shows a %s option bracket on the next line as the code TeX prints",
    (environment) => {
      const source = document(
        `\\begin{${environment}}\n[language=Python]\nhello\n\\end{${environment}}`,
      );
      const node = first(source);
      expect(node.attrs!.body).toBe("[language=Python]\nhello");
      expect(node.attrs!.sourceMeta.listingPresentation.language).toBe("");
      fidelity(source, "hello", "bye");
      fidelity(source, "[language=Python]", "[x]");
    },
  );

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
      "\\begin{lstlisting}[language=C,firstnumber=10,literate={->}{$\\to$}2]\nsum += a[i];\n\\end{lstlisting}",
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
  /** As the inline field does in running text: it writes the source only when it can. */
  const editLiteral = (source: string, index: number, change: (text: string) => string) =>
    save(source, (content) => {
      const node = literals(content)[index]!;
      const text = change(String(node.attrs!.argument));
      const raw = inlineLatexLiteralSource(text, String(node.attrs!.raw), true);
      if (raw !== null) node.attrs = { ...node.attrs, argument: text, raw };
    });

  it.each([
    ["\\verb!a%b{!", "a%b{"],
    ["\\verb*|a b|", "a b"],
    ["\\verb+\\end{x}$&#+", "\\end{x}$&#"],
    ["\\lstinline|x%y|", "x%y"],
    ["\\lstinline[language=C]{a{b}", "a{b"],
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

describe("review findings", () => {
  const raw = (source: string) =>
    walk(project(source).content).some((node) => node.type === "latexRawBlock");
  const setBody = (source: string, body: string) =>
    save(source, (content) => {
      codeBlock(content).attrs!.body = body;
    });

  // Finding 2: the package ends the body at its closing text anywhere in a line.
  it.each([
    ["Verbatim", "\\end{Verbatim}oops"],
    ["minted", "\\end{minted}oops"],
    ["verbatim", "hi\\end{verbatim}bad"],
    ["lstlisting", "hi\\end{lstlisting}bad"],
    ["Verbatim", "hi\\end{Verbatim}"],
  ])("refuses a %s body containing its own closing text: %s", (environment, body) => {
    const opening =
      environment === "minted" ? "\\begin{minted}{python}" : `\\begin{${environment}}`;
    const source = document(`${opening}\nhi\n\\end{${environment}}`);
    expect(setBody(source, body)).toBeNull();
    expect(setBody(source, body.replace(environment, "other"))).toBe(
      source.replace("\nhi\n", `\n${body.replace(environment, "other")}\n`),
    );
  });

  it("opens as source a block whose closing text stands inside a line", () => {
    expect(raw(document("\\begin{verbatim}\nhi\\end{verbatim}bad\n\\end{verbatim}"))).toBe(true);
  });

  // Finding 3: active TeX in code, from options, defaults or styles, keeps the block as source.
  it.each([
    ["\\begin{lstlisting}[escapeinside={(*@}{@*)}]\na (*@\\textbf{hi}@*)\n\\end{lstlisting}", ""],
    ["\\begin{Verbatim}[commandchars=\\\\\\{\\}]\na \\textbf{hi}\n\\end{Verbatim}", ""],
    ["\\begin{lstlisting}\na $x$\n\\end{lstlisting}", "\\lstset{mathescape=true}"],
    [
      "\\begin{lstlisting}[style=esc]\na `\\textbf{x}`\n\\end{lstlisting}",
      "\\lstdefinestyle{esc}{escapechar=`}",
    ],
    ["\\begin{lstlisting}[style=missing]\na\n\\end{lstlisting}", ""],
    [
      "\\begin{lstlisting}[language=Lisp]\na\n\\end{lstlisting}",
      "\\lstdefinelanguage{Lisp}{texcl}",
    ],
    ["\\begin{Verbatim}\na \\textbf{hi}\n\\end{Verbatim}", "\\fvset{commandchars=\\\\\\{\\}}"],
    ["\\begin{minted}{python}\n# $x$\n\\end{minted}", "\\setminted{mathescape}"],
    ["\\begin{minted}[escapeinside=||]{python}\n|\\textbf{x}|\n\\end{minted}", ""],
  ])("shows %s locked", (body, settings) => {
    const source = document(body, `\\usepackage{minted,listings,fancyvrb}\n${settings}`);
    lockedCode(source);
  });

  /** Drawn as code, never as raw source; the body cannot change, the rest still edits. */
  function lockedCode(source: string, block = codeBlock) {
    const node = block(project(source).content);
    expect(node.attrs!.sourceMeta).toMatchObject({ literal: true, codeLocked: true });
    expect(save(source, () => {})).toBe(source);
    expect(
      save(source, (content) => {
        const code = block(content);
        code.attrs!.body = `${String(code.attrs!.body)}x`;
      }),
    ).toBeNull();
    expect(save(source, editNeighbour)).toBe(source.replace("After text.", "Later text."));
  }

  // Re-check B1: settings in the body hold for the code, minted settings by language.
  it.each([
    ["\\lstset{escapechar=@}\n\n\\begin{lstlisting}\n@\\textbf{hi}@\n\\end{lstlisting}"],
    ["\\setminted{escapeinside=@@}\n\n\\begin{minted}{python}\n@\\textbf{hi}@\n\\end{minted}"],
  ])("locks code after a body setting: %s", (body) => {
    const blocks = (content: JSONContent) =>
      walk(content).find((node) => node.attrs?.sourceMeta?.literal === true)!;
    lockedCode(document(body), blocks);
  });

  // Re-check BD1: a style selected in the body is resolved like one in the preamble.
  it("locks code whose style is selected in the body", () => {
    const preamble = "\\usepackage{listings}\n\\lstdefinestyle{demo}{escapechar=@}";
    const blocks = (content: JSONContent) =>
      walk(content).find((node) => node.attrs?.sourceMeta?.literal === true)!;
    lockedCode(
      document(
        "\\lstset{style=demo}\n\n\\begin{lstlisting}\n@\\textbf{hi}@\n\\end{lstlisting}",
        preamble,
      ),
      blocks,
    );
    const inline = document("\\lstset{style=demo}\n\nA \\lstinline|@\\textbf{hi}@| B.", preamble);
    expect(
      save(inline, (content) => {
        walk(content).find((node) => node.attrs?.name === "verb")!.attrs!.argument =
          "@\\textbf{hi@";
      }),
    ).toBeNull();
    // A style defined in the body counts too.
    lockedCode(
      document(
        "\\lstdefinestyle{body}{mathescape}\\lstset{style=body}\n\n\\begin{lstlisting}\n$x$\n\\end{lstlisting}",
        "\\usepackage{listings}",
      ),
      blocks,
    );
  });

  // Re-check BD7: a line filter in the body keeps the code as source, as in the preamble.
  it.each([
    ["\\lstset{firstline=2}", "lstlisting", ""],
    ["\\lstset{style=cut}", "lstlisting", "\\lstdefinestyle{cut}{firstline=2}"],
    ["\\setminted{firstline=2}", "minted}{python", ""],
    ["\\fvset{firstline=2}", "Verbatim", ""],
    ["", "Verbatim", "\\newcommand\\cut{\\fvset{firstline=2}}"],
  ])("opens as source code filtered by %s %s %s", (setting, environment, preamble) => {
    const source = document(
      `${setting}\n\n\\begin{${environment}}\nhidden\nshown\n\\end{${environment.split("}")[0]}}`,
      `\\usepackage{minted,listings,fancyvrb}\n${preamble}`,
    );
    const nodes = walk(project(source).content);
    expect(nodes.some((node) => node.attrs?.sourceMeta?.literal === true)).toBe(false);
    expect(
      nodes.some(
        (node) => node.type === "latexRawBlock" && /hidden/u.test(String(node.attrs?.raw)),
      ),
    ).toBe(true);
    expect(save(source, () => {})).toBe(source);
  });

  // Re-check BD12: a body setting holds for the code after it, not before it.
  it("scopes a body setting to the code after it", () => {
    const source = document(
      "\\begin{lstlisting}\nhello\n\\end{lstlisting}\n\n\\lstset{escapechar=@}\n\n\\begin{lstlisting}\n@\\textbf{hi}@\n\\end{lstlisting}",
      "\\usepackage{listings}",
    );
    expect(codeBlock(project(source).content).attrs!.sourceMeta.codeLocked).toBeUndefined();
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.body = "bye";
      }),
    ).toBe(source.replace("hello", "bye"));
    lockedCode(source, (content) => content.content![2]!);
  });

  // Re-check R12: identical listings on either side of a setting are read where each stands.
  it.each([
    ["\\lstset{escapechar=@}", ""],
    ["\\lstset{style=demo}", "\\lstdefinestyle{demo}{escapechar=@}"],
  ])("scopes %s to the identical listing after it", (setting, preamble) => {
    const code = "\\begin{lstlisting}\n@\\textbf{hi}@\n\\end{lstlisting}";
    const source = document(
      `${code}\n\n${setting}\n\n${code}`,
      `\\usepackage{listings}\n${preamble}`,
    );
    expect(codeBlock(project(source).content).attrs!.sourceMeta.codeLocked).toBeUndefined();
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.body = "bye";
      }),
    ).toBe(source.replace("@\\textbf{hi}@", "bye"));
    lockedCode(source, (content) => content.content![2]!);
  });

  // Re-check R7: a macro that sets options or selects a style, through another macro too.
  it.each([
    ["\\newcommand{\\activate}{\\lstset{style=demo}}", "\\activate"],
    ["\\newcommand{\\inner}{\\lstset{style=demo}}\\newcommand{\\activate}{\\inner}", "\\activate"],
    ["\\newcommand{\\activate}{\\lstset{escapechar=@}}", "\\activate"],
  ])("follows code settings in %s called as %s", (preamble, call) => {
    const settings = `\\usepackage{listings}\n\\lstdefinestyle{demo}{escapechar=@}\n\\lstdefinestyle{cut}{firstline=2}\n${preamble}`;
    const code = "\\begin{lstlisting}\n@\\textbf{hi}@\nshown\n\\end{lstlisting}";
    lockedCode(document(`${call}\n\n${code}`, settings), (content) =>
      walk(content).find((node) => node.attrs?.sourceMeta?.literal === true)!,
    );
    expect(
      save(document(`${call}\n\nA \\lstinline|@\\textbf{hi}@| B.`, settings), (content) => {
        walk(content).find((node) => node.attrs?.name === "verb")!.attrs!.argument =
          "@\\textbf{hi@";
      }),
    ).toBeNull();
    // A style with a line filter opens the code as source.
    const filtered = document(
      `${call.replace("demo", "cut")}\n\n${code}`,
      settings.replace("{style=demo}", "{style=cut}").replace("{escapechar=@}}", "{firstline=2}}"),
    );
    expect(walk(project(filtered).content).some((node) => node.attrs?.sourceMeta?.literal)).toBe(
      false,
    );
    expect(save(filtered, () => {})).toBe(filtered);
  });

  // Re-check R8: styles resolve as defined where they are used, and a cycle cannot stop opening.
  it("resolves redefined styles in order and opens a cycle as source", () => {
    const redefined = document(
      "\\lstdefinestyle{a}{basicstyle=\\small}\n\\lstdefinestyle{b}{style=a}\n\\lstdefinestyle{b}{basicstyle=\\large}\n\\lstdefinestyle{a}{style=b}\n\\lstset{style=a}\n\n\\begin{lstlisting}\nhello\n\\end{lstlisting}",
      "\\usepackage{listings}",
    );
    const code = walk(project(redefined).content).find((node) => node.attrs?.sourceMeta?.literal)!;
    expect(code.attrs!.sourceMeta.codeLocked).toBeUndefined();
    expect(
      save(redefined, (content) => {
        walk(content).find((node) => node.attrs?.sourceMeta?.literal)!.attrs!.body = "bye";
      }),
    ).toBe(redefined.replace("hello", "bye"));
    const cycle = document(
      "\\lstdefinestyle{a}{style=b}\\lstdefinestyle{b}{style=a}\\lstset{style=a}\n\n\\begin{lstlisting}\nhello\n\\end{lstlisting}",
      "\\usepackage{listings}",
    );
    expect(walk(project(cycle).content).some((node) => node.attrs?.sourceMeta?.literal)).toBe(
      false,
    );
    expect(save(cycle, () => {})).toBe(cycle);
  });

  // Round 4 rule: a setting proves itself only where it stands as a statement.
  const listing = "\\begin{lstlisting}\n$x$\nshown\n\\end{lstlisting}";
  const literal = (content: JSONContent) =>
    walk(content).find((node) => node.attrs?.sourceMeta?.literal === true)!;
  it.for([
    // Re-check R19 as written: a group and an uncalled body definition.
    ["{\\lstset{mathescape=false}Plain.}"],
    ["\\newcommand{\\plain}{\\lstset{mathescape=false}}"],
    ["\\begingroup\\lstset{mathescape=false}\\endgroup"],
    ["\\def\\plain{\\lstset{mathescape=false}}"],
    ["\\begin{minipage}{3cm}\\lstset{mathescape=false}\\end{minipage}"],
    ["\\textbf{\\lstset{mathescape=false}}"],
    ["{\\lstdefinestyle{esc}{mathescape=false}}\\lstset{style=esc}"],
    ["\\begingroup\\lstdefinestyle{esc}{mathescape=false}\\endgroup\\lstset{style=esc}"],
  ])("keeps a proved active setting despite %s", ([local]) => {
    const preamble =
      "\\usepackage{listings}\\lstdefinestyle{esc}{mathescape=true}\\lstset{mathescape=true}";
    lockedCode(document(`${local}\n\n${listing}`, preamble), literal);
  });

  it.for([
    ["{\\lstset{escapechar=@}}", "locked"],
    ["\\newcommand{\\cut}{\\lstset{firstline=2}}", "source"],
    ["{\\lstdefinestyle{plain}{mathescape}}\\lstset{style=plain}", "locked"],
    ["{\\lstset{language=Python}}", null],
  ])("lets an unproved %s only make the code stricter", ([local, state]) => {
    const preamble = "\\usepackage{listings}\\lstdefinestyle{plain}{basicstyle=\\small}";
    const source = document(`${local}\n\n${listing}`, preamble);
    if (state === "locked") return lockedCode(source, literal);
    if (state === "source") {
      expect(walk(project(source).content).some((node) => node.attrs?.sourceMeta?.literal)).toBe(
        false,
      );
      return expect(save(source, () => {})).toBe(source);
    }
    expect(literal(project(source).content).attrs!.sourceMeta.codeLocked).toBeUndefined();
    expect(
      save(source, (content) => {
        literal(content).attrs!.body = "$y$\nshown";
      }),
    ).toBe(source.replace("$x$", "$y$"));
  });

  // Re-check R20 as written: a macro's style is the one in force where the macro is used.
  it.for([
    ["firstline=2", "source"],
    ["mathescape=true", "locked"],
  ])("resolves a macro's style redefined before its call as %s", ([setting, state]) => {
    const source = document(
      `\\lstdefinestyle{demo}{${setting}}\n\\activate\n\n${listing}`,
      "\\usepackage{listings}\n\\lstdefinestyle{demo}{basicstyle=\\small}\n\\newcommand{\\activate}{\\lstset{style=demo}}",
    );
    if (state === "locked") return lockedCode(source, literal);
    const nodes = walk(project(source).content);
    expect(nodes.some((node) => node.attrs?.sourceMeta?.literal)).toBe(false);
    expect(
      nodes.some((node) => node.type === "latexRawBlock" && /shown/u.test(String(node.attrs?.raw))),
    ).toBe(true);
    expect(save(source, () => {})).toBe(source);
  });

  // A style defined more than once whose order of use cannot be read: the strictest holds.
  it("takes the strictest definition of a style a macro names", () => {
    // The macro may run between the two definitions: the active one counts.
    const source = document(
      `\\lstdefinestyle{demo}{mathescape=true}\n\\activate\n\n\\lstdefinestyle{demo}{basicstyle=\\large}\n\n${listing}`,
      "\\usepackage{listings}\n\\lstdefinestyle{demo}{basicstyle=\\small}\n\\newcommand{\\activate}{\\lstset{style=demo}}",
    );
    lockedCode(source, literal);
  });

  // Round 5 rule (R29): a setting counts only where TeX certainly runs it, in the preamble and
  // the body alike; one in a condition, a group or a definition can only tighten.
  const scopes = [
    (setting: string) => `\\iffalse${setting}\\fi`,
    (setting: string) => `\\ifdefined\\undefinedthing${setting}\\fi`,
    (setting: string) => `{${setting}}`,
    (setting: string) => `\\begingroup${setting}\\endgroup`,
    (setting: string) => `\\newcommand{\\later}{${setting}}`,
  ];
  const codes = {
    listings: "\\begin{lstlisting}[style=demo]\n$x$\nshown\n\\end{lstlisting}",
    minted: "\\begin{minted}{python}\n# $x$\nshown\n\\end{minted}",
    fancyvrb: "\\begin{Verbatim}\n$x$\nshown\n\\end{Verbatim}",
  };
  const kinds = [
    // A proved setting the unproved one would loosen: it stays in force.
    ["listings", "\\lstset{mathescape=true}", "\\lstset{mathescape=false}", "locked"],
    [
      "listings",
      "\\lstdefinestyle{demo}{firstline=2}",
      "\\lstdefinestyle{demo}{basicstyle=\\small}",
      "source",
    ],
    [
      "listings",
      "\\lstdefinestyle{demo}{mathescape=true}",
      "\\lstdefinestyle{demo}{mathescape=false}",
      "locked",
    ],
    ["minted", "\\setminted{mathescape=true}", "\\setminted{mathescape=false}", "locked"],
    ["fancyvrb", "\\fvset{firstline=2}", "\\fvset{firstline=}", "source"],
    // No proved setting: the unproved one may hold, so it tightens.
    ["listings", "", "\\lstset{mathescape=true}", "locked"],
    ["listings", "", "\\lstset{firstline=2}", "source"],
    ["listings", "", "\\lstdefinestyle{demo}{firstline=2}", "source"],
    ["minted", "", "\\setminted{mathescape=true}", "locked"],
    ["fancyvrb", "", "\\fvset{firstline=2}", "source"],
  ] as const;
  it.for(
    kinds.flatMap(([family, proved, unproved, state]) =>
      ["preamble", "body"].flatMap((region) =>
        scopes.map((scope) => [family, proved, scope(unproved), region, state] as const),
      ),
    ),
  )("keeps %s code after %s with %s in the %s %s", ([family, proved, unproved, region, state]) => {
    const packages = "\\usepackage{listings,minted,fancyvrb}\\lstdefinestyle{demo}{}";
    const source = document(
      `${region === "body" ? unproved : ""}\n\n${codes[family]}`,
      `${packages}${proved}${region === "preamble" ? unproved : ""}`,
    );
    if (state === "locked") return lockedCode(source, literal);
    expect(walk(project(source).content).some((node) => node.attrs?.sourceMeta?.literal)).toBe(
      false,
    );
    expect(save(source, () => {})).toBe(source);
  });

  it("resolves minted settings for the code's own language", () => {
    const settings =
      "\\usepackage{minted}\n\\setminted[python]{mathescape=true}\\setminted[ruby]{mathescape=false}";
    lockedCode(document("\\begin{minted}{python}\n# $x$ {}\n\\end{minted}", settings));
    fidelity(document("\\begin{minted}{ruby}\n# $x$\n\\end{minted}", settings), "$x$", "$y$");
    // A language's setting overrides the global one.
    fidelity(
      document(
        "\\begin{minted}{ruby}\n# $x$\n\\end{minted}",
        "\\usepackage{minted}\n\\setminted{mathescape}\\setminted[Ruby]{mathescape=false}",
      ),
      "$x$",
      "$y$",
    );
  });

  it("still edits a listing whose style is resolved and cosmetic", () => {
    const source = document(
      "\\begin{lstlisting}[style=plain,escapeinside={}]\nhello\n\\end{lstlisting}",
      "\\usepackage{listings}\n\\lstdefinestyle{plain}{basicstyle=\\small,mathescape=false}",
    );
    fidelity(source, "hello", "bye");
  });

  // Re-check B2: inline code whose escapes are active is shown locked.
  it.each([
    ["\\lstset{escapechar=@}", "\\lstinline|@\\textbf{hi}@|"],
    ["\\setminted{escapeinside=@@}", "\\mintinline{python}|@\\textbf{hi}@|"],
    ["\\setmintedinline[python]{escapeinside=@@}", "\\mintinline{python}|@\\textbf{hi}@|"],
    ["", "\\lstinline[escapechar=@]|@\\textbf{hi}@|"],
    ["", "\\mintinline[escapeinside=@@]{python}|@\\textbf{hi}@|"],
  ])("locks inline code with %s %s", (settings, code) => {
    const source = document(`A ${code} B.`, `\\usepackage{minted,listings}\n${settings}`);
    const verb = (content: JSONContent) =>
      walk(content).find((node) => node.attrs?.name === "verb")!;
    expect(verb(project(source).content).attrs).toMatchObject({ linkText: "locked" });
    expect(save(source, () => {})).toBe(source);
    expect(
      save(source, (content) => {
        verb(content).attrs!.argument = "@\\textbf{hi@";
      }),
    ).toBeNull();
    expect(save(source, editNeighbour)).toBe(source.replace("After text.", "Later text."));
  });

  it("still edits inline code whose escapes are off", () => {
    const source = document(
      "A \\lstinline|a@b| and \\mintinline{ruby}|c@d| B.",
      "\\usepackage{minted,listings}\n\\lstset{escapechar=}\\setminted[python]{escapeinside=@@}",
    );
    expect(
      save(source, (content) => {
        for (const node of walk(content).filter((item) => item.attrs?.name === "verb"))
          node.attrs!.argument = String(node.attrs!.argument).replace("@", "!");
      }),
    ).toBe(source.replace("a@b", "a!b").replace("c@d", "c!d"));
  });

  // Re-check B3: protected inline code keeps its protection, command, options and language.
  it.each([
    "\\protect\\mintinline{python}|hi|",
    "\\protect \\lstinline[basicstyle=\\ttfamily]|hi|",
    "\\protect\\verb|hi|",
  ])("edits %s in place", (code) => {
    const source = document(`A ${code} B.`);
    expect(
      save(source, (content) => {
        walk(content).find((node) => node.attrs?.name === "verb")!.attrs!.argument = "ho";
      }),
    ).toBe(source.replace("|hi|", "|ho|"));
    expect(inlineLatexLiteralSource("h|o", code)).toBe(code.replace("|hi|", "!h|o!"));
    expect(inlineLatexLiteralSource("ho", "\\protect\\unknown|hi|")).toBeNull();
  });

  // Finding 4: listings ends a brace form at the first `}`.
  it("never writes nested braces into a brace-delimited \\lstinline", () => {
    const original = "\\lstinline{abc}";
    expect(inlineLatexLiteralSource("a{b}c", original, true)).toBe("\\lstinline|a{b}c|");
    expect(inlineLatexLiteralSource("a{b}c", original, false)).toBeNull();
    expect(inlineLatexLiteralSource("a{b", original, false)).toBe("\\lstinline{a{b}");
    const heading = document("\\section{Use \\lstinline{abc}}\n");
    const edited = save(heading, (content) => {
      const node = walk(content).find((item) => item.attrs?.name === "verb")!;
      node.attrs!.argument = "a{b}c";
    });
    expect(edited).toBeNull();
  });

  it("changes a delimiter only in running text", () => {
    const at = (...types: string[]) => ({
      depth: types.length - 1,
      node: (depth: number) => ({ type: { name: types[depth]! } }),
    });
    expect(inlineLatexLiteralOutsideArguments(at("doc", "paragraph"), { marks: [] })).toBe(true);
    expect(
      inlineLatexLiteralOutsideArguments(at("doc", "bulletList", "listItem", "paragraph"), {
        marks: [],
      }),
    ).toBe(true);
    expect(inlineLatexLiteralOutsideArguments(at("doc", "heading"), { marks: [] })).toBe(false);
    expect(inlineLatexLiteralOutsideArguments(at("doc", "paragraph"), { marks: [{}] })).toBe(false);
  });

  // Finding 5: minted reads spaces before the delimiter.
  it("renames a reference after spaced inline minted code and follows its includes", () => {
    const source =
      "\\documentclass{article}\n\\usepackage[draft]{minted}\n\\begin{document}\n\\section{Sec}\\label{old}\n\\mintinline{python} {x} \\ref{old} % note\n\\end{document}\n";
    const renamed = renameLatexLabel(source, "old", "new");
    expect("source" in renamed && renamed.source).toBe(source.replaceAll("{old}", "{new}"));
    const project = assembleVisualProject(
      "main.tex",
      new Map([
        [
          "main.tex",
          {
            contents: source.replace("\\ref{old}", "\\input{other}"),
            revision: "1",
            truncated: false,
          },
        ],
        ["other.tex", { contents: "chapter", revision: "1", truncated: false }],
      ]),
    );
    expect(project.paths).toContain("other.tex");
    expect(project.errors).toEqual([]);
  });

  it("refuses a rename when inline code cannot be bounded", () => {
    const source =
      "\\documentclass{article}\n\\begin{document}\n\\section{Sec}\\label{old}\n\\mintinline{python}\n{x} \\ref{old}\n\\end{document}\n";
    expect(renameLatexLabel(source, "old", "new")).toHaveProperty("error");
  });

  // Finding 8: one changed character changes only its own bytes.
  it("keeps each line's own ending when one line changes", () => {
    const source = document("\\begin{minted}{python}\none\r\ntwo\nthree\n\\end{minted}");
    expect(setBody(source, "one\ntwo\nthree4")).toBe(source.replace("three", "three4"));
    expect(setBody(source, "one\nnew\ntwo\nthree")).toBe(
      source.replace("one\r\ntwo", "one\r\nnew\r\ntwo"),
    );
    expect(setBody(source, "one\ntwo\nthree\nfour")).toBe(source.replace("three", "three\nfour"));
    // Re-check B8: two edits published together keep the endings of the lines between them.
    expect(setBody(source, "1one\ntwo\nthree4")).toBe(
      source.replace("one\r\ntwo\nthree", "1one\r\ntwo\nthree4"),
    );
    expect(setBody(source, "1one\ntwo\nnew\nthree4")).toBe(
      source.replace("one\r\ntwo\nthree", "1one\r\ntwo\nnew\r\nthree4"),
    );
    // Which of two equal lines was removed decides the endings left behind: refused.
    const twins = document("\\begin{minted}{python}\nq\nx\r\nx\nz\n\\end{minted}");
    expect(setBody(twins, "Q\nx\nZ")).toBeNull();
    // Re-check BD5: so is deleting one of them alone, which could keep either ending.
    expect(setBody(twins, "q\nx\nz")).toBeNull();
    expect(setBody(twins, "q\nx\nx\nz!")).toBe(twins.replace("z\n", "z!\n"));
    // With equal endings either place gives the same bytes and saves.
    const same = document("\\begin{minted}{python}\nq\r\nx\r\nx\r\nz\r\n\\end{minted}");
    expect(setBody(same, "q\nx\nz")).toBe(same.replace("x\r\nx\r\n", "x\r\n"));
  });

  // Re-check BD5, R6, R13: the field's own ranges say which line changed.
  it("saves line deletions where the code field made them", () => {
    const setKept = (source: string, body: string, same: LatexKeptRuns) =>
      save(source, (content) => {
        const node = codeBlock(content);
        Object.assign(node, {
          latexEdit: { kind: "code", base: String(node.attrs!.body), same },
        });
        node.attrs!.body = body;
      });
    const twins = document("\\begin{minted}{python}\nq\nx\r\nx\nz\n\\end{minted}");
    expect(setKept(twins, "q\nx\nz", latexKeptEnds(2, 3, 7, 5))).toBe(
      twins.replace("x\r\nx\n", "x\n"),
    );
    expect(setKept(twins, "q\nx\nz", latexKeptEnds(4, 1, 7, 5))).toBe(
      twins.replace("x\r\nx\n", "x\r\n"),
    );
    // Then ! after z, before publication: the deletion stays where it was made.
    expect(setKept(twins, "q\nx\nz!", latexKeptEnds(2, 3, 7, 5))).toBe(
      twins.replace("x\r\nx\nz", "x\nz!"),
    );
    expect(
      setKept(twins, "Q\nx\nZ", [
        [1, 1, 1],
        [4, 2, 2],
      ]),
    ).toBe(twins.replace("q\nx\r\nx\nz", "Q\nx\nZ"));
    const unique = document("\\begin{minted}{python}\nq\nx\r\nz\n\\end{minted}");
    expect(setBody(unique, "q\nz")).toBeNull();
    expect(setKept(unique, "q\nz", latexKeptEnds(2, 1, 5, 3))).toBe(unique.replace("x\r\n", ""));
    // Ranges that do not hold for the text fall back to comparing it.
    expect(setKept(twins, "q\nx\nz", latexKeptEnds(3, 3, 7, 5))).toBeNull();
    // Re-check R15: a field whose runs an Undo lost keeps none; every line matching must agree.
    expect(setKept(twins, "q\nx\nz?", [])).toBeNull();
    expect(setKept(twins, "q\nx\nx\nz?", [])).toBe(twins.replace("z\n", "z?\n"));
  });

  // Finding 9: rendering shows exactly the lines TeX prints.
  it.each([
    "\\begin{lstlisting}[firstline=2]\nhidden\nshown\n\\end{lstlisting}",
    "\\begin{lstlisting}[linerange={2-2}]\nhidden\nshown\n\\end{lstlisting}",
    "\\begin{Verbatim}[lastline=1]\nshown\nhidden\n\\end{Verbatim}",
    "\\begin{minted}[firstline=2]{python}\nhidden\nshown\n\\end{minted}",
  ])("keeps %s as source", (body) => {
    expect(raw(document(body))).toBe(true);
  });

  // Finding 10: minted's `label` key is frame text, not the float's reference.
  it("uses the listing float's own label for a minted block", () => {
    const source = document(
      "\\begin{listing}\n\\begin{minted}[label={Python},frame=single]{python}\nhello\n\\end{minted}\n\\caption{Cost}\\label{lst:real}\n\\end{listing}\nSee \\ref{lst:real}.",
    );
    expect(first(source).attrs).toMatchObject({ caption: "Cost", label: "lst:real" });
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.label = "lst:new";
      }),
    ).toBe(source.replace("\\label{lst:real}", "\\label{lst:new}"));
  });

  // Finding 11: an included listing's caption and label number it.
  it("carries an included listing's caption and label", () => {
    const source = document("\\lstinputlisting[caption={First},label={lst:a}]{a.py}");
    expect(first(source).attrs).toMatchObject({
      environment: "lstinputlisting",
      caption: "First",
      label: "lst:a",
    });
    expect(save(source, () => {})).toBe(source);
  });

  // Finding 16: the first line of an empty block gets a line of its own.
  it.each([
    ["\\begin{Verbatim}", "Verbatim"],
    ["\\begin{minted}{python}", "minted"],
    ["\\begin{lstlisting}", "lstlisting"],
    ["\\begin{verbatim}", "verbatim"],
  ])("writes the first line of an empty %s", (opening, environment) => {
    const source = document(`${opening}\n\\end{${environment}}`);
    expect(setBody(source, "hello")).toBe(source.replace(`${opening}\n`, `${opening}\nhello\n`));
    expect(crlf(source).length).toBeGreaterThan(0);
    const crlfSource = crlf(source);
    expect(setBody(crlfSource, "hello")).toBe(
      crlfSource.replace(`${opening}\r\n`, `${opening}\r\nhello\r\n`),
    );
    const indented = document(`${opening}\n  \\end{${environment}}`);
    expect(setBody(indented, "hello")).toBe(
      indented.replace(`${opening}\n`, `${opening}\nhello\n`),
    );
  });

  // Finding 17: `\verb` keeps a `{` delimiter while the text allows it.
  it("keeps a legal \\verb brace delimiter", () => {
    const source = document("Hello \\verb{abc{ now.\n");
    expect(
      save(source, (content) => {
        const node = walk(content).find((item) => item.attrs?.name === "verb")!;
        const text = "xyz";
        node.attrs = {
          ...node.attrs,
          argument: text,
          raw: inlineLatexLiteralSource(text, String(node.attrs!.raw), true),
        };
      }),
    ).toBe(source.replace("\\verb{abc{", "\\verb{xyz{"));
    expect(inlineLatexLiteralSource("x{y", "\\verb{abc{", true)).toBe("\\verb|x{y|");
  });
});
