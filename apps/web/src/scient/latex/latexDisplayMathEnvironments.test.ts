/**
 * Display maths beyond equation, align and gather: `multline`, `flalign` and `displaymath` edit
 * like the others. A single alignment can keep its subequations wrapper, while
 * alignat and eqnarray keep their authored column counts.
 */
import type { JSONContent } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { describe, expect, it } from "vite-plus/test";
import { edited, openWhole } from "./latexVisualDocument.testkit";
import { latexMathClipboardSource, latexMathNodeSource } from "./latexClipboard";
import { mathPlacementAttributes } from "./latexMathLayout";
import { mathRowSourceRange } from "./latexMathNumbering";
import { latexEquationReferences, latexEquationReferencesKey } from "./latexEquationReferences";
import { latexVisualMathSource, projectLatexVisualDocument } from "./latexVisualDocument";

const r = String.raw;
const document = (body: string) =>
  `\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n${body}\n\\end{document}\n`;

const math = (content: JSONContent) =>
  content.content!.find((node) => node.type === "latexDisplayMath")!;

const square = document(r`\[
  \begin{tikzcd}[row sep=large]
    A \ar[r, "f"] \ar[d, "p"] & B \ar[d, "q"]\\
    C \ar[r, "g"] & D
  \end{tikzcd}
\]`);
const bent = square.replace('r, "f"', 'r, bend left, "f"');
const diagonal = document(r`\[\begin{tikzcd}
    & B \ar[d, "p"]\\
    A \ar[ur, "f"] \ar[r, "g"'] & C
  \end{tikzcd}\]`);
type Pair = readonly [from: string, to: string];
it.each<{
  name: string;
  source: string;
  drawn: string;
  /** What changes in the drawn matrix, and in the authored diagram. */
  edits: (readonly [Pair, Pair])[];
  refused: Pair[];
  locked: string[];
}>([
  {
    name: "rectangular",
    source: square,
    drawn: "\\begin{matrix}",
    edits: [
      [
        ["A", "A_1"],
        ["A ", "A_1 "],
      ],
      [
        ["{f}", "{h}"],
        ['"f"', '"h"'],
      ],
      [
        ["^{p}", "^{p_2}"],
        ['"p"', '"p_2"'],
      ],
    ],
    refused: [
      ["\\rightarrow", "\\leftarrow"],
      ["A", "A & X"],
    ],
    locked: [bent, bent.replace("\\end{tikzcd}", "\\end{tikzcd}%\\qedhere")],
  },
  {
    name: "diagonal",
    source: diagonal,
    drawn: "\\nearrow",
    // Past the empty first cell.
    edits: [
      [
        ["{f}", "{f_1}"],
        ['"f"', '"f_1"'],
      ],
      [
        ["B", "B_2"],
        ["B", "B_2"],
      ],
    ],
    refused: [],
    // A missing endpoint, then two arrows that cross.
    locked: [diagonal.replace("ur,", "u,"), diagonal.replace("& B", "D \\ar[dr] & B")],
  },
])(
  "patches objects and labels in a $name diagram without rewriting its arrows",
  ({ source, drawn, edits, refused, locked }) => {
    const replace = (from: string, to: string) =>
      edited(source, (content) => {
        const attrs = math(content).attrs!;
        expect(attrs.lockedSource).toBeFalsy();
        expect(attrs.tex).toContain(drawn);
        expect(attrs.tex).toContain(from);
        // The editor schema fills in a null environment for bracketed displays.
        attrs.environment = null;
        attrs.tex = attrs.tex.replace(from, to);
      });
    for (const [[from, to], [authored, saved]] of edits)
      expect(replace(from, to)).toBe(source.replace(authored, saved));
    for (const [from, to] of refused) expect(replace(from, to)).toBeNull();
    for (const other of locked) {
      const kept = math(projectLatexVisualDocument(other).content).attrs?.lockedSource;
      expect(kept).toBeTruthy();
      if (other.includes("%\\qedhere")) expect(kept).toContain("%\\qedhere");
    }
  },
);

const multline = r`\begin{multline}\label{eq:long}
a + b + c \\
  + d + e
\end{multline}`;
const flalign = r`\begin{flalign*}
x &= 1 & y &= 2
\end{flalign*}`;
const displaymath = r`\begin{displaymath}
  \int_0^1 f(x)\, dx
\end{displaymath}`;
const alignat = r`\begin{alignat}{2}
x &= 1 &\qquad y &= 2 \nonumber\\
z &= 3 & w &= 4 \label{eq:w}
\end{alignat}`;
const eqnarray = r`\begin{eqnarray}
x &=& 1 \nonumber \\
y &=& 2 \label{eq:y}
\end{eqnarray}`;
// From the RevTeX sample in the review corpus.
const subequations = r`\begin{subequations}\label{eq:spin}
\begin{align}
\omega_0(\bm{q}) &= 0, \label{eq:w0}\\
\omega_\pm(\bm{q}) &= JS\sqrt{3 \pm \sqrt{1+8\cos q_1 \cos q_2 \cos q_3}}. \label{eq:wpm}
\end{align}
\end{subequations}`;

describe("more display maths environments", () => {
  const all = { multline, flalign, displaymath, alignat, eqnarray, subequations };

  const cases = Object.entries(all).flatMap(([name, body]) => {
    const starred = body.replace(/\{(alignat|eqnarray|multline)\}/gu, "{$1*}");
    return starred === body
      ? [{ name, variant: body }]
      : [
          { name, variant: body },
          { name: `${name} (starred)`, variant: starred },
        ];
  });

  it.each(cases)("opens $name without raw source and saves it unchanged", ({ variant }) => {
    const source = document(`Before.\n\n${variant}\n\nAfter.`);
    const projection = openWhole(source);
    expect(math(projection.content).attrs?.tex).not.toMatch(
      /\\(?:label|nonumber|begin\{(?:multline|alignat|eqnarray|subequations))/u,
    );
    expect(edited(source, () => {})).toBe(source);
    // A neighbouring paragraph edit leaves the display byte for byte.
    expect(
      edited(source, (content) => {
        content.content!.at(-1)!.content![0]!.text = "After that.";
      }),
    ).toBe(source.replace("After.", "After that."));
  });

  it("edits multline, flalign, displaymath and split bodies, changing only the edited bytes", () => {
    for (const [body, from, to] of [
      [multline, "+ d + e", "+ d + f"],
      [flalign, "y &= 2", "y &= 3"],
      [displaymath, "f(x)", "g(x)"],
      [
        r`\begin{equation}\begin{split}T&=\frac{n}{2}\\ U&=v\end{split}\end{equation}`,
        "{2}",
        "{27}",
      ],
    ] as const) {
      const source = document(body);
      expect(
        edited(source, (content) => {
          const node = math(content);
          node.attrs!.tex = String(node.attrs!.tex).replace(from, to);
        }),
      ).toBe(source.replace(from, to));
    }
  });

  it("keeps a multline label and starred form outside the editable body", () => {
    const node = math(projectLatexVisualDocument(document(multline)).content);
    expect(node.attrs).toMatchObject({
      environment: "multline",
      numbering: [["\\label{eq:long}"], []],
    });
    expect(node.attrs?.lockedSource ?? null).toBeNull();
    expect(math(projectLatexVisualDocument(document(flalign)).content).attrs?.environment).toBe(
      "flalign*",
    );
  });

  const grouped = (display: string) =>
    "\\begin{subequations}\\label{parent}\n" + display + "\n\\end{subequations}";
  const twoRows = (env: string, row: string) =>
    grouped(`\\begin{${env}}\n` + row + "\\label{child}\\\\[3pt]\n" + row + `\n\\end{${env}}`);
  const fixed = { edit: [" 2", " 27"] as Pair, refused: [{ tex: "changed" }] };
  it.each<{ name: string; body: string; edit: Pair; refused: object[]; cell?: string }>([
    { name: "alignat", body: alignat, ...fixed },
    { name: "eqnarray", body: eqnarray, ...fixed },
    { name: "grouped alignat", body: grouped(alignat), ...fixed },
    { name: "grouped eqnarray", body: grouped(eqnarray), ...fixed },
    {
      name: "align under two levels of labels",
      body: subequations,
      edit: ["8\\cos", "9\\cos"],
      refused: [{ groupLabel: "other" }, { environment: "align*" }, { tex: "x&=1" }],
      cell: "\\omega_\\pm(\\bm{q})",
    },
    {
      name: "grouped gather with both labels",
      body: twoRows("gather", "x=1"),
      edit: ["=1", "=12"],
      refused: [],
    },
    {
      name: "grouped flalign* with both labels",
      body: twoRows("flalign*", "x&=1&&"),
      edit: ["=1", "=12"],
      refused: [],
    },
    {
      name: "grouped align* with authored spacing",
      body: "\\begin{subequations}\n  \\begin{align*}\n a &= 1 \\\\[3pt]\n b &= 2\n \\end{align*}\n\\end{subequations}",
      edit: ["b &= 2", "b &= 23"],
      refused: [],
    },
    {
      name: "the row after a comment",
      body: "\\begin{align}\n x &= 1 \\\\\n% keep\n y &= \\frac{1}{2}\\label{eq:second}\n\\end{align}",
      edit: ["{2}", "{27}"],
      refused: [],
    },
    {
      name: "align beside a stacked limit",
      body: "\\begin{align} T&=\\sum_{\\substack{i\\\\\\cdot\\vspace{-2pt}\\\\j}}\\frac{n}{2}\\\\ U&=v\\end{align}",
      edit: ["{2}", "{27}"],
      // Changing the limit would drop its print-only spacing.
      refused: [{ tex: "T&=\\sum_{\\substack{i\\\\k}}\\frac{n}{2}\\\\ U&=v" }],
    },
  ])(
    "changes one cell of $name and keeps its structure",
    ({ body, edit: [from, to], refused, cell }) => {
      const source = document(body);
      const { attrs } = math(projectLatexVisualDocument(source).content);
      expect(attrs?.lockedSource).toBeFalsy();
      expect(attrs?.numberingSource).toBe(body);
      expect(latexVisualMathSource(attrs as never, true)).toBe(body);
      expect(
        edited(source, (content) => {
          const a = math(content).attrs!;
          expect(a.tex).toContain(from);
          a.tex = a.tex.replace(from, to);
        }),
      ).toBe(source.replace(from, to));
      if (cell) {
        const range = mathRowSourceRange(body, 1, 2, "aligned", { column: 0, columns: 2 });
        expect(body.slice(range!.from, range!.to)).toBe(cell);
      }
      for (const change of refused)
        expect(edited(source, (content) => Object.assign(math(content).attrs!, change))).toBeNull();
    },
  );

  it("keeps displays with unknown wrappers or a missing column count as source", () => {
    for (const body of [
      r`\begin{alignat}x&=1\end{alignat}`,
      r`\begin{subequations}Text\end{subequations}`,
    ])
      expect(projectLatexVisualDocument(document(body)).rawBlocks).toBe(1);
  });
});

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block" },
    text: { group: "inline" },
    latexDisplayMath: {
      group: "block",
      atom: true,
      attrs: {
        tex: { default: "" },
        environment: { default: null },
        numbering: { default: null },
        lockedSource: { default: null },
        numberingSource: { default: null },
        groupLabel: { default: null },
      },
    },
  },
});

function numbers(body: string) {
  const source = document(body);
  const projection = projectLatexVisualDocument(source);
  const nodes = projection.content.content!.map((node) =>
    node.type === "latexDisplayMath"
      ? schema.node("latexDisplayMath", {
          tex: node.attrs?.tex,
          environment: node.attrs?.environment ?? null,
          numbering: node.attrs?.numbering ?? null,
          lockedSource: node.attrs?.lockedSource ?? null,
          numberingSource: node.attrs?.numberingSource ?? null,
          groupLabel: node.attrs?.groupLabel ?? null,
        })
      : schema.node("paragraph"),
  );
  const state = EditorState.create({
    schema,
    doc: schema.node("doc", null, nodes),
    plugins: [latexEquationReferences(() => source)],
  });
  const references = latexEquationReferencesKey.getState(state)!;
  return {
    rows: [...references.equations.values()].map((rows) => rows.map((row) => row.number)),
    labels: Object.fromEntries(
      [...references.labels].map(([label, target]) => [label, target.number]),
    ),
  };
}

describe("numbering of the new environments", () => {
  it("numbers multline once on its last row and per row elsewhere", () => {
    expect(numbers(`${multline}\n\n${flalign}\n\n${alignat}\n\n${eqnarray}`)).toEqual({
      rows: [[null, "1"], [null], [null, "2"], [null, "3"]],
      labels: { "eq:long": "1", "eq:w": "2", "eq:y": "3" },
    });
  });

  it("letters subequation rows under one shared number", () => {
    expect(
      numbers(
        r`\begin{equation}a\end{equation}` +
          `\n\n${subequations}\n\n` +
          r`\begin{equation}b\end{equation}`,
      ),
    ).toEqual({
      rows: [["1"], ["2a", "2b"], ["3"]],
      labels: { "eq:spin": "2", "eq:w0": "2a", "eq:wpm": "2b" },
    });
  });

  it("leaves starred forms and displaymath unnumbered", () => {
    expect(
      numbers(
        `${multline.replaceAll("{multline}", "{multline*}").replace("\\label{eq:long}", "")}\n\n${displaymath}`,
      ).rows,
    ).toEqual([[null, null], [null]]);
  });
});

describe("interjected text", () => {
  it("numbers rows on both sides of \\intertext and draws the prose on its own row", () => {
    const align = r`\begin{align}a &=b \intertext{and} c &=d\label{c}\end{align}`;
    const body = `${align}\n\n${r`\begin{equation}g\label{last}\end{equation}`}`;
    expect(numbers(body)).toEqual({
      rows: [["1", null, "2"], ["3"]],
      labels: { c: "2", last: "3" },
    });
    expect(math(projectLatexVisualDocument(document(body)).content).attrs).toMatchObject({
      tex: "a &=b \\\\\n\\text{and} \\\\\nc &=d",
      numbering: [[], [r`\notag`], [r`\label{c}`]],
      numberingSource: align,
    });
  });

  // Re-check B9: the display inside subequations follows the same rule.
  it("letters the rows around \\intertext inside subequations", () => {
    const group = r`\begin{subequations}\label{p}\begin{align}a&=b \intertext{and} c&=d\label{c}\end{align}\end{subequations}`;
    expect(numbers(group)).toEqual({
      rows: [["1a", null, "1b"]],
      labels: { p: "1", c: "1b" },
    });
    expect(math(projectLatexVisualDocument(document(group)).content).attrs).toMatchObject({
      tex: "a&=b \\\\\n\\text{and} \\\\\nc&=d",
      numberingSource: group,
      groupLabel: "p",
    });
    expect(edited(document(group), () => {})).toBe(document(group));
  });

  it("keeps an explicit break before \\intertext and saves the display unchanged", () => {
    const align = r`\begin{align}
a &= b \tag{A}\\
\intertext{and}
c &= d
\end{align}`;
    const source = document(align);
    expect(projectLatexVisualDocument(source).rawBlocks).toBe(0);
    expect(numbers(align).rows).toEqual([["A", null, "1"]]);
    expect(edited(source, () => {})).toBe(source);
    expect(
      edited(source, (content) => {
        const node = math(content);
        node.attrs!.tex = String(node.attrs!.tex).replace("c &= d", "c &= e");
      }),
    ).toBe(source.replace("c &= d", "c &= e"));
    expect(
      edited(source, (content) => {
        const a = math(content).attrs!;
        a.tex = a.tex.replace("and", "or");
      }),
    ).toBeNull();
  });
});

describe("comments inside a display", () => {
  const firstMath = (body: string) => math(projectLatexVisualDocument(document(body)).content);

  it("edits beside a comment and keeps later numbers", () => {
    const commented = "\\begin{equation}a % note\n+ b + c\\end{equation}";
    const body = `${commented}\n\n${r`\begin{equation}g\label{last}\end{equation}`}`;
    expect(firstMath(body).attrs).toMatchObject({
      tex: "a + b + c",
      environment: "equation",
      numberingSource: commented,
    });
    expect(edited(document(body), () => {})).toBe(document(body));
    expect(
      edited(document(body), (content) => {
        math(content).attrs!.tex = "a + b + d";
      }),
    ).toBe(document(body.replace("+ c", "+ d")));
    expect(
      edited(document(body), (content) => {
        math(content).attrs!.tex = "z";
      }),
    ).toBeNull();
    expect(numbers(body)).toEqual({ rows: [["1"], ["2"]], labels: { last: "2" } });
    const array = "\\begin{eqnarray}x&=&1 % note\n\\end{eqnarray}";
    expect(firstMath(array).attrs).toMatchObject({
      tex: "x&=&1",
      environment: "eqnarray",
      numberingSource: array,
    });
    expect(edited(document(array), () => {})).toBe(document(array));
  });

  it("draws a comment after a control word without joining it to the next letter", () => {
    const commented = "\\begin{equation}\\alpha% note\nx\\label{x}\\end{equation}";
    expect(firstMath(commented).attrs).toMatchObject({
      tex: r`\alpha x`,
      numbering: [[r`\label{x}`]],
      numberingSource: commented,
    });
    expect(numbers(commented).labels).toEqual({ x: "1" });
  });

  it("reads an escaped percent sign as maths, not a comment", () => {
    const body = r`\begin{alignat}{1}x&=10\%\label{x}\end{alignat}`;
    const source = document(body);
    expect(projectLatexVisualDocument(source).rawBlocks).toBe(0);
    expect(firstMath(body).attrs).toMatchObject({
      tex: r`x&=10\%`,
      environment: "alignat",
      numbering: [[r`\label{x}`]],
      numberingSource: body,
    });
    expect(edited(source, () => {})).toBe(source);
    expect(numbers(body).labels).toEqual({ x: "1" });
  });

  it("maps through a comment and short interjection without moving the proof mark", () => {
    const source = document(
      "\\begin{align*}\r\n a&=1\\\\[2pt]% keep\r\n  \\shortintertext{next}\r\n b&=2\\qedhere\r\n\\end{align*}",
    );
    for (const digit of ["1", "2"]) {
      expect(
        edited(source, (content) => {
          const a = math(content).attrs!;
          expect(a.lockedSource).toBeFalsy();
          expect(a.tex).not.toContain("qedhere");
          a.tex = a.tex.replace("=" + digit, "=" + digit + "7");
        }),
      ).toBe(source.replace("=" + digit, "=" + digit + "7"));
    }
  });
});

describe("copying a display and pasting it back", () => {
  it.each([
    [
      "subequations",
      r`\begin{subequations}\label{p}\begin{align}x&=y\label{a}\\z&=t\label{b}\end{align}\end{subequations}`,
    ],
    ["alignat", r`\begin{alignat}{1}x&=1\label{x}\end{alignat}`],
    ["a commented equation", "\\begin{equation}E = mc^2 % rest energy\n\\label{e}\\end{equation}"],
    ["a labelled align", r`\begin{align}a&=b\label{r1}\\c&=d\nonumber\end{align}`],
  ])("copies %s with all of its source and pastes it back unchanged", (_name, body) => {
    const source = document(`Before.\n\n${body}\n\nAfter.`);
    const node = math(projectLatexVisualDocument(source).content);
    // The copy handler writes this to both text/plain and application/x-latex.
    const copied = latexMathNodeSource(node.attrs!, true);
    expect(copied).toBe(body);
    const pasted = latexMathClipboardSource(copied);
    expect(pasted?.display).toBe(true);
    expect(
      edited(source, (content) => {
        const at = content.content!.findIndex((block) => block.type === "latexDisplayMath");
        content.content![at] = { type: "latexDisplayMath", attrs: { ...pasted!.attributes } };
      }),
    ).toBe(source);
  });
});

describe("changing where a multline sits", () => {
  const rows = r`x+y\\=z`;

  it("only toggles its star; every other placement is refused", () => {
    expect(mathPlacementAttributes(rows, "multline", "environment:multline*")).toEqual({
      tex: rows,
      environment: "multline*",
      wrapper: "bracket",
    });
    expect(mathPlacementAttributes(rows, "multline*", "environment:multline")?.environment).toBe(
      "multline",
    );
    for (const placement of [
      "inline-paren",
      "inline-dollar",
      "display-bracket",
      "display-dollar",
      "aligned-equations",
      "environment:equation",
    ])
      expect(mathPlacementAttributes(rows, "multline", placement)).toBeNull();
  });

  it("still moves align rows inline inside aligned", () => {
    expect(mathPlacementAttributes(r`a&=b\\c&=d`, "align*", "inline-paren")).toEqual({
      tex: r`\begin{aligned}a&=b\\c&=d\end{aligned}`,
      environment: null,
      wrapper: "paren",
    });
  });

  it("never saves a formula that nests an outer display", () => {
    const source = document(`A.\n\n${r`\begin{multline}x+y\\=z\end{multline}`}\n\nB.`);
    const nested = r`\begin{multline}x+y\\=z\end{multline}`;
    expect(
      edited(source, (content) => {
        const at = content.content!.findIndex((block) => block.type === "latexDisplayMath");
        content.content![at] = {
          type: "paragraph",
          content: [{ type: "latexInlineMath", attrs: { tex: nested, wrapper: "paren" } }],
        };
      }),
    ).toBeNull();
    expect(
      edited(source, (content) => {
        math(content).attrs = { tex: nested, environment: null, wrapper: "bracket" };
      }),
    ).toBeNull();
    expect(
      edited(source, (content) => {
        math(content).attrs = { tex: rows, environment: "multline*", wrapper: "bracket" };
      }),
    ).toBe(
      // Re-check B6: a star toggle changes only the two stars.
      source.replace(
        r`\begin{multline}x+y\\=z\end{multline}`,
        r`\begin{multline*}x+y\\=z\end{multline*}`,
      ),
    );
  });
});

describe("a locked display outside statements", () => {
  const body = r`\begin{alignat}{1}x&=1&y&=2\label{x}\end{alignat}`;
  const source = document(`Before.\n\n${body}\n\nAfter.`);
  const at = (content: JSONContent) =>
    content.content!.findIndex((block) => block.type === "latexDisplayMath");

  it("refuses other maths pasted over it", () => {
    expect(
      edited(source, (content) => {
        content.content![at(content)] = {
          type: "latexDisplayMath",
          attrs: { tex: "z", wrapper: "bracket" },
        };
      }),
    ).toBeNull();
  });

  it("refuses an attribute change that keeps its source", () => {
    for (const change of [{ wrapper: "double-dollar" }, { environment: "align" }])
      expect(
        edited(source, (content) => {
          Object.assign(math(content).attrs!, change);
        }),
      ).toBeNull();
  });

  it("can be deleted or replaced by text", () => {
    expect(
      edited(source, (content) => {
        content.content!.splice(at(content), 1);
      }),
    ).toBe(document("Before.\n\nAfter."));
    expect(
      edited(source, (content) => {
        content.content![at(content)] = {
          type: "paragraph",
          content: [{ type: "text", text: "Gone." }],
        };
      }),
    ).toBe(document("Before.\n\nGone.\n\nAfter."));
  });
});

describe("two displays in one group", () => {
  it("keeps two equations in one subequations group as source", () => {
    const body = r`\begin{subequations}\begin{equation}a\end{equation}\begin{equation}b\end{equation}\end{subequations}`;
    const source = document(`${body}\n\n${r`\begin{equation}c\label{c}\end{equation}`}`);
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(1);
    expect(
      projection.content
        .content!.filter((node) => node.type === "latexDisplayMath")
        .map((node) => node.attrs?.tex),
    ).toEqual(["c"]);
    expect(edited(source, () => {})).toBe(source);
  });
});

describe("numbering edge cases", () => {
  it("puts a starred multline's tag and label on its one equation", () => {
    expect(numbers(r`\begin{multline*}\tag{Z}a\\b\label{star}\end{multline*}`)).toEqual({
      rows: [[null, "Z"]],
      labels: { star: "Z" },
    });
  });

  it("finds a subequations label after a comment", () => {
    const group =
      "\\begin{subequations}% group\n\\label{parent}\\begin{align}x&=y\\label{a}\\\\z&=t\\label{b}\\end{align}\\end{subequations}";
    const body = `${r`\begin{equation}p\end{equation}`}\n\n${r`\begin{equation}q\end{equation}`}\n\n${group}`;
    expect(numbers(body)).toEqual({
      rows: [["1"], ["2"], ["3a", "3b"]],
      labels: { parent: "3", a: "3a", b: "3b" },
    });
  });
});
