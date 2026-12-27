import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { describe, expect, it } from "vite-plus/test";
import { LATEX_VISUAL_LOADING } from "./latexProgressiveLoading";
import { bibtexEntries } from "./latexBibliographyModel";
import {
  latexEquationReferences,
  latexEquationReferencesKey,
  latexReferenceRevision,
} from "./latexEquationReferences";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block" },
    text: { group: "inline" },
    latexInlineCommand: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { name: { default: "label" }, argument: { default: "" }, raw: { default: "" } },
    },
    latexRawBlock: { group: "block", atom: true, attrs: { raw: { default: "" } } },
    latexScientific: {
      group: "block",
      content: "block+",
      attrs: { environment: { default: "theorem" }, layout: { default: null } },
    },
    heading: {
      content: "inline*",
      group: "block",
      attrs: {
        level: { default: 1 },
        unnumbered: { default: false },
        referenceLabel: { default: null },
        latexSource: { default: null },
      },
    },
    latexDisplayMath: {
      group: "block",
      atom: true,
      attrs: {
        tex: { default: "x" },
        environment: { default: "equation" },
        numbering: { default: null },
      },
    },
    latexRichPreview: {
      group: "block",
      atom: true,
      attrs: {
        kind: { default: "table" },
        environment: { default: null },
        raw: { default: "" },
        caption: { default: "" },
        label: { default: "" },
        tableCanonical: { default: true },
        captionRemoved: { default: false },
        sourceMeta: { default: null },
        rows: { default: [] },
      },
    },
  },
});
const paragraph = (text: string) => schema.node("paragraph", null, schema.text(text));
const source = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;

describe("reference counter dependencies", () => {
  it("reuses the whole count only when the last slice and setup match", () => {
    const heading = (title: string) => schema.node("heading", null, schema.text(title));
    const first = heading("A");
    const full = schema.node("doc", null, [first, heading("B")]);
    for (const change of ["none", "source", "node", "prepend"]) {
      let setup = source("\\section{A}\\section{B}");
      const start = change === "prepend" ? 1 : 0;
      const state = EditorState.create({
        doc: schema.node("doc", null, full.child(start)),
        plugins: [
          latexEquationReferences(
            () => setup,
            () => null,
            () => ({
              document: full.toJSON(),
              start,
            }),
          ),
        ],
      });
      const initial = latexEquationReferencesKey.getState(state)!;
      if (change === "source") setup = setup.replace("\\begin", "\\setcounter{section}{5}\\begin");
      const final = state.apply(
        state.tr
          .insert(
            start ? 0 : first.nodeSize,
            start ? first : change === "node" ? paragraph("x") : full.lastChild!,
          )
          .setMeta(LATEX_VISUAL_LOADING, "done"),
      );
      const counted = latexEquationReferencesKey.getState(final)!;
      if (change === "none") expect(counted).toBe(initial);
      const control = EditorState.create({
        doc: final.doc,
        plugins: [latexEquationReferences(() => setup)],
      });
      expect(counted.headings).toEqual(latexEquationReferencesKey.getState(control)!.headings);
    }
  });

  it("numbers no heading after a body definition that changes a counter", () => {
    const definition = String.raw`\renewcommand*{\thesection}{S\arabic{section}}`;
    const heading = (text: string) => schema.node("heading", null, schema.text(text));
    const numbers = (raw: string) => {
      const state = EditorState.create({
        schema,
        doc: schema.node("doc", null, [
          heading("A"),
          schema.node("latexRichPreview", {
            kind: "documentCommand",
            environment: "definition",
            raw,
          }),
          heading("B"),
        ]),
        plugins: [latexEquationReferences(() => source(`\\section{A}\n\n${raw}\n\n\\section{B}`))],
      });
      return [...latexEquationReferencesKey.getState(state)!.headings.values()].map(
        (entry) => entry.number,
      );
    };
    expect(numbers(definition)).toEqual(["1", null]);
    expect(numbers("\\renewcommand*%\n{\\thesection}{S\\arabic{section}}")).toEqual(["1", null]);
    expect(numbers(String.raw`\renewcommand{\abstractname}{Summary}`)).toEqual(["1", "2"]);
    // A later reset leaves the number before it known.
    expect(numbers(String.raw`\setcounter{section}{5}`)).toEqual(["1", null]);
  });

  it("numbers no statement whose counter a \\stepcounter moves", () => {
    // The review's probe: `\stepcounter{claim}` makes the first claim 2, not 1.
    const number = (preamble: string) => {
      const label = schema.node("latexInlineCommand", { name: "label", argument: "c:one" });
      const native = `\\documentclass{article}\n\\newtheorem{claim}{Claim}\n${preamble}\n\\begin{document}\n\\begin{claim}\\label{c:one}\\end{claim}\n\\end{document}`;
      const state = EditorState.create({
        schema,
        doc: schema.node("doc", null, [
          schema.node("latexScientific", { environment: "claim" }, [
            schema.node("paragraph", null, [label]),
          ]),
        ]),
        plugins: [latexEquationReferences(() => native)],
      });
      return latexEquationReferencesKey.getState(state)?.labels.get("c:one")?.number;
    };
    expect(number("")).toBe("1");
    expect(number("\\stepcounter{claim}")).toBeNull();
    expect(number("\\refstepcounter{claim}")).toBeNull();
    expect(number("\\setcounter{claim}{8}")).toBeNull();
  });

  // The shipped editor does not do this: only a removed experiment did.
  it.fails("counts a cited raw theorem across a drawing and stops at an unknown command", () => {
    const raw = (value: string) => schema.node("latexRawBlock", { raw: value });
    const first = "\\begin{thm}[{\\cite[p.3]{book}}]\\label{one}X\\end{thm}";
    const picture =
      "\\begin{figure}\\begin{tikzpicture}\\draw (0,0);\\end{tikzpicture}\\end{figure}";
    const second = schema.node("latexScientific", { environment: "thm" }, [
      schema.node("paragraph", null, [schema.node("latexInlineCommand", { argument: "two" })]),
    ]);
    for (const [middle, expected] of [
      [picture, "2"],
      ["\\unknown", null],
    ] as const) {
      const native =
        "\\documentclass{article}\\newtheorem{thm}{Theorem}\\begin{document}" +
        first +
        middle +
        "\\begin{thm}\\label{two}\\end{thm}\\end{document}";
      const state = EditorState.create({
        schema,
        doc: schema.node("doc", null, [raw(first), raw(middle), second]),
        plugins: [latexEquationReferences(() => native)],
      });
      const refs = latexEquationReferencesKey.getState(state);
      expect(refs?.labels.get("one")?.number).toBe("1");
      expect(refs?.labels.get("two")?.number).toBe(expected);
    }
  });

  it("rechecks label ownership when a label moves out of its statement", () => {
    const native = source(String.raw`\begin{theorem}\label{thm:one}\end{theorem}`);
    const label = schema.node("latexInlineCommand", { name: "label", argument: "thm:one" });
    const statement = schema.node("latexScientific", null, [
      schema.node("paragraph", null, [label]),
    ]);
    let state = EditorState.create({
      schema,
      doc: schema.node("doc", null, [statement, schema.node("paragraph")]),
      plugins: [latexEquationReferences(() => native)],
    });
    expect(latexEquationReferencesKey.getState(state)?.labels.has("thm:one")).toBe(true);
    const transaction = state.tr.replaceWith(1, statement.nodeSize - 1, schema.node("paragraph"));
    transaction.insert(transaction.doc.child(0).nodeSize + 1, label);
    state = state.apply(transaction);
    expect(latexEquationReferencesKey.getState(state)?.labels.has("thm:one")).toBe(false);
  });
  it("maps split/join positions and formula-body edits without invalidating counter views", () => {
    let native = source("First words\n\n\\begin{equation}x\\end{equation}");
    const first = paragraph("First words");
    let state = EditorState.create({
      schema,
      doc: schema.node("doc", null, [first, schema.node("latexDisplayMath")]),
      plugins: [latexEquationReferences(() => native)],
    });
    const counted = latexReferenceRevision(state);
    state = state.apply(
      state.tr.replaceWith(0, first.nodeSize, [paragraph("First"), paragraph("words")]),
    );
    const at = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize;
    expect(latexReferenceRevision(state)).toBe(counted);
    expect(latexEquationReferencesKey.getState(state)?.equations.get(at)?.[0]?.number).toBe("1");
    state = state.apply(
      state.tr.setNodeMarkup(at, undefined, { ...state.doc.nodeAt(at)!.attrs, tex: "x+y" }),
    );
    expect(latexReferenceRevision(state)).toBe(counted);
    native = source("First\n\nwords\n\n\\begin{equation}x+y\\end{equation}");
    state = state.apply(state.tr.setMeta(latexEquationReferencesKey, true));
    expect(latexReferenceRevision(state)).toBe(counted);
    state = state.apply(state.tr.replaceWith(0, at, first));
    expect(
      latexEquationReferencesKey.getState(state)?.equations.get(first.nodeSize)?.[0]?.number,
    ).toBe("1");
    // A display inserted above the surviving one takes its number.
    native = source(
      "\\begin{equation}y=7\\end{equation}\n\nFirst words\n\n\\begin{equation}x+y\\end{equation}",
    );
    state = state.apply(state.tr.insert(0, schema.node("latexDisplayMath", { tex: "y=7" })));
    const { equations } = latexEquationReferencesKey.getState(state)!;
    expect(equations.get(0)?.[0]?.number).toBe("1");
    expect(equations.get(1 + first.nodeSize)?.[0]?.number).toBe("2");
  });
  it("recounts row/label changes and source-wide counter controls", () => {
    let native = source("\\begin{align}x\\end{align}");
    let state = EditorState.create({
      schema,
      doc: schema.node("doc", null, [
        schema.node("latexDisplayMath", { environment: "align", tex: "x" }),
      ]),
      plugins: [latexEquationReferences(() => native)],
    });
    const counted = latexReferenceRevision(state);
    state = state.apply(
      state.tr.setNodeMarkup(0, undefined, {
        environment: "align",
        tex: String.raw`x\\y\label{eq:y}`,
        numbering: null,
      }),
    );
    expect(latexReferenceRevision(state)).not.toBe(counted);
    expect(latexEquationReferencesKey.getState(state)?.labels.get("eq:y")?.number).toBe("2");
    native = source(String.raw`\setcounter{equation}{8}\begin{align}x\\y\label{eq:y}\end{align}`);
    state = state.apply(state.tr.setMeta(latexEquationReferencesKey, true));
    expect(latexEquationReferencesKey.getState(state)?.labels.get("eq:y")?.number).toBeNull();
  });
  it("does not recount table-cell writing, but does recount caption removal", () => {
    const native = source(
      String.raw`\begin{table}\caption{Values}\label{tab:values}\begin{tabular}{c}A\end{tabular}\end{table}`,
    );
    let state = EditorState.create({
      schema,
      doc: schema.node("doc", null, [
        schema.node("latexRichPreview", {
          raw: native,
          caption: "Values",
          label: "tab:values",
          rows: [["A"]],
        }),
      ]),
      plugins: [latexEquationReferences(() => native)],
    });
    const counted = latexReferenceRevision(state);
    state = state.apply(
      state.tr.setNodeMarkup(0, undefined, { ...state.doc.child(0).attrs, rows: [["B"]] }),
    );
    expect(latexReferenceRevision(state)).toBe(counted);
    expect(latexEquationReferencesKey.getState(state)?.labels.get("tab:values")?.number).toBe("1");
    state = state.apply(
      state.tr.setNodeMarkup(0, undefined, {
        ...state.doc.child(0).attrs,
        caption: "",
        captionRemoved: true,
        label: "",
      }),
    );
    expect(latexReferenceRevision(state)).not.toBe(counted);
    expect(latexEquationReferencesKey.getState(state)?.labels.has("tab:values")).toBe(false);
  });
});

describe("footnote numbers", () => {
  it("shows an explicit value as printed and never steps the counter for it", () => {
    const note = (raw: string) =>
      schema.node("latexInlineCommand", { name: "footnote", argument: "N", raw });
    const raws = ["\\footnote[02]{N}", "\\footnote[\\value{footnote}]{S}", "\\footnote{T}"];
    const native = source(`A${raws[0]} B${raws[1]} C${raws[2]}`);
    const state = EditorState.create({
      schema,
      doc: schema.node("doc", null, [
        schema.node("paragraph", null, [
          schema.text("A"),
          note(raws[0]!),
          schema.text(" B"),
          note(raws[1]!),
          schema.text(" C"),
          note(raws[2]!),
        ]),
      ]),
      plugins: [latexEquationReferences(() => native)],
    });
    const footnotes = latexEquationReferencesKey.getState(state)?.footnotes;
    // LaTeX prints 2, 0 and 1; the computed value is not shown.
    expect([...footnotes!.values()].map((footnote) => footnote.number)).toEqual(["2", null, "1"]);
  });
});

describe("linked bibliography presentation", () => {
  const records = (bib: string) => bibtexEntries(bib).entries.map((bibtex) => ({ bibtex }));
  const first = records("@article{a, author={A. Able}, title={A title}, year=2000}");
  const second = records("@book{b, author={B. Baker}, title={B title}, year=2001}");
  const make = (body: string, compiled: string | null = null) => {
    let catalog = [...first, ...second];
    let text = source(body);
    let state = EditorState.create({
      schema,
      doc: schema.node("doc", null, [
        schema.node("latexRichPreview", {
          kind: "bibliography",
          raw: "\\bibliography{first,second}",
          sourceMeta: { externalBibliography: true },
        }),
      ]),
      plugins: [
        latexEquationReferences(
          () => text,
          () => compiled,
          undefined,
          undefined,
          () => catalog,
        ),
      ],
    });
    return (next = body, files = catalog) => {
      text = source(next);
      catalog = files;
      state = state.apply(state.tr.setMeta(latexEquationReferencesKey, true));
      const result = latexEquationReferencesKey.getState(state)!;
      return { citations: result.citations, items: result.bibliographies.get(0)?.items };
    };
  };

  const list = (...items: string[]) =>
    `\\begin{thebibliography}{${items.length}}\n${items.map((item) => `\\bibitem{${item}`).join("\n")}\n\\end{thebibliography}`;
  const ieee = "\\bibliographystyle{IEEEtran}\\bibliography{first,second}";
  const plain = "\\cite{b,a}\\bibliographystyle{plain}\\bibliography{first,second}";
  const unsrt = "\\bibliographystyle{unsrt}\\bibliography{first,second}";
  it.each<{
    name: string;
    body: string;
    before?: string;
    files?: typeof first;
    compiled?: string;
    numbers?: Record<string, string | undefined>;
    labels?: string[];
    text?: string;
  }>([
    {
      name: "no commented, literal or missing citation",
      body: "% \\cite{a}\n\\verb|\\cite{a}| \\cite[p. 4]{b,b,missing}" + ieee,
      numbers: { missing: undefined },
      labels: ["b"],
    },
    {
      name: "the first citation order across files",
      before: "\\cite{b}" + ieee,
      body: "\\cite{b,a}\\cite{b}" + ieee,
      numbers: { b: "1", a: "2" },
      text: "B title",
    },
    { name: "every entry of \\nocite{*}", body: "\\nocite{*}" + ieee, labels: ["a", "b"] },
    { name: "plain sorted by author", body: plain, numbers: { a: "1" } },
    {
      name: "no key that two entries claim",
      body: plain,
      files: [...first, ...first, ...second],
      numbers: { a: undefined },
    },
    {
      name: "metadata updated since",
      body: plain,
      files: records("@article{a,author={A. Able},title={A title},year=2026}"),
      text: "2026",
    },
    {
      name: "the compiler's printed list while it covers the cited keys",
      body: "\\cite{a}" + unsrt,
      compiled: list("a} Printed text."),
      text: "Printed text.",
    },
    {
      name: "its own numbers once the printed list misses a cited key",
      before: "\\cite{a}" + unsrt,
      body: "\\cite{b}" + unsrt,
      compiled: list("a} Printed text."),
      numbers: { a: undefined, b: "1" },
    },
    {
      // The build also numbers what the text does not show: a citation made
      // through the author's macro, or a cross-referenced parent.
      name: "the compiler's number of an entry after one the text does not cite",
      body: "\\cite{b}" + unsrt,
      compiled: list("a} First.", "b} Second."),
      numbers: { b: "2" },
    },
  ])("shows $name", ({ body, before = body, files, compiled, numbers = {}, labels, text }) => {
    const read = make(before, compiled);
    read();
    const { citations, items } = read(body, files);
    for (const [key, number] of Object.entries(numbers))
      expect(citations.get(key)?.number, key).toBe(number);
    if (labels) expect(items?.map((item) => item.label)).toEqual(labels);
    if (text) expect(items?.[0]?.body).toContain(text);
  });
});

describe("biblatex bibliographies", () => {
  it("never shows a compiled thebibliography list as biblatex entries", () => {
    const native = source("\\printbibliography");
    const compiled = "\\begin{thebibliography}{1}\n\\bibitem{k} Old entry.\n\\end{thebibliography}";
    const state = EditorState.create({
      schema,
      doc: schema.node("doc", null, [
        schema.node("latexRichPreview", {
          kind: "bibliography",
          raw: "\\printbibliography",
          sourceMeta: { externalBibliography: true, biblatex: true },
        }),
      ]),
      plugins: [
        latexEquationReferences(
          () => native,
          () => compiled,
        ),
      ],
    });
    const references = latexEquationReferencesKey.getState(state)!;
    expect([...references.bibliographies.values()][0]?.items).toEqual([]);
    expect(references.citations.has("k")).toBe(false);
  });
});

describe("generated contents entries", () => {
  it("use the short title and the short caption LaTeX prints there", () => {
    const table =
      "\\begin{table}\n\\caption[Short]{Long}\n\\label{t}\n\\begin{tabular}{l}a\\\\\\end{tabular}\n\\end{table}";
    const native = source(
      `\\tableofcontents\n\\section[Contents]{Long Title}\n\\listoftables\n${table}`,
    );
    const state = EditorState.create({
      schema,
      doc: schema.node("doc", null, [
        schema.node(
          "heading",
          { level: 1, latexSource: "\\section[Contents]{Long Title}" },
          schema.text("Long Title"),
        ),
        schema.node("latexRichPreview", { kind: "table", raw: table, caption: "Long", label: "t" }),
      ]),
      plugins: [latexEquationReferences(() => native)],
    });
    const references = latexEquationReferencesKey.getState(state)!;
    expect(references.contents.map((entry) => entry.title)).toEqual(["Contents"]);
    expect(references.floatContents.map((entry) => entry.title)).toEqual(["Short"]);
  });
});
