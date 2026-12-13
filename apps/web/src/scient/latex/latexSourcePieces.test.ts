import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { renameLatexLabel } from "./latexLabelAuthoring";
import { latexRecoveryEdit } from "./latexRecoveryEdit";
import {
  applyLatexVisualDocumentChange,
  latexSourceEditKeepsLocks,
  latexSourcePieceEdit,
  projectLatexVisualDocument,
  serializeLatexVisualBlock,
} from "./latexVisualDocument";

const packages = String.raw`\usepackage{siunitx}
\usepackage{todonotes}
\usepackage{glossaries}
\usepackage{acronym}
\usepackage{soul}
\usepackage{changes}
\usepackage{cleveref}
\newcommand{\note}[1]{\emph{#1}}
\newcommand{\foo}{foo}
\newcommand{\footest}{other}
`;
const document = (body: string, preamble = packages) =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

const pieces = (node: JSONContent): string[] =>
  node.type === "latexInlineCommand" && ["source", "proseMacro"].includes(String(node.attrs?.name))
    ? [String(node.attrs?.raw)]
    : (node.content ?? []).flatMap(pieces);

/** Replaces the first text node's matching text, keeping every atom in place. */
const editText = (content: JSONContent, from: string, to: string): JSONContent => {
  let done = false;
  const visit = (node: JSONContent): JSONContent => {
    if (!done && node.type === "text" && node.text?.includes(from)) {
      done = true;
      return { ...node, text: node.text.replace(from, to) };
    }
    return node.content ? { ...node, content: node.content.map(visit) } : node;
  };
  return visit(content);
};

const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const text = (value: string): JSONContent => ({ type: "text", text: value });

describe("source pieces", () => {
  const body = String.raw`We measured \SI{3}{\metre} and \qty[mode=text]{4}{\second}.\todo{check} See \gls{api}, \ac*{NASA}, \hl{this}, \added[id=A]{new} and \note{x}.`;
  const source = document(body);

  it("keeps calls with a known grammar as exact pieces inside an editable paragraph", () => {
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.blocks).toHaveLength(1);
    expect(pieces(projection.blocks[0]!.node)).toEqual([
      String.raw`\SI{3}{\metre}`,
      String.raw`\qty[mode=text]{4}{\second}`,
      String.raw`\todo{check}`,
      String.raw`\gls{api}`,
      String.raw`\ac*{NASA}`,
      String.raw`\hl{this}`,
      String.raw`\added[id=A]{new}`,
      String.raw`\note{x}`,
    ]);
    expect(
      applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
    ).toEqual([]);
  });

  it("changes only the edited bytes around pieces", () => {
    const projection = projectLatexVisualDocument(source);
    for (const [from, to] of [
      ["We measured ", "We weighed "],
      [" and ", " plus "],
      [". See ", ". Read "],
    ] as const) {
      const changed = applyLatexVisualDocumentChange(
        source,
        projection,
        editText(projection.content, from, to),
      );
      expect(changed?.source, from).toBe(source.replace(from, to));
    }
  });

  it("keeps the whole-paragraph fallback when the grammar is unknown or unproved", () => {
    for (const [paragraphSource, preamble] of [
      // The package is not loaded.
      [String.raw`A \todo{x}.`, ""],
      // Another preamble definition shadows the package grammar.
      [
        String.raw`A \todo{x}.`,
        String.raw`\usepackage{todonotes}\NewDocumentCommand{\todo}{m}{}` + "\n",
      ],
      // A required argument without braces.
      [String.raw`A \hl x.`, packages],
      // A comment inside an argument.
      ["A \\todo{x % y\n}.", packages],
      // A preamble macro whose replacement reaches past its call.
      [String.raw`A \loud{x} b.`, String.raw`\newcommand{\loud}[1]{#1\color{red}}` + "\n"],
      // An unknown command.
      [String.raw`A \mystery{x}.`, packages],
    ] as const) {
      const projection = projectLatexVisualDocument(document(paragraphSource, preamble));
      expect(projection.blocks[0]!.node.type, paragraphSource).toBe("latexRawBlock");
    }
    // Native commands stay native.
    const native = projectLatexVisualDocument(document(String.raw`A \textbf{b} \cite{c}.`));
    expect(pieces(native.blocks[0]!.node)).toEqual([]);
    expect(native.rawBlocks).toBe(0);
  });

  it("leaves a move it is not carried to the editor, which knows the piece's range", () => {
    // Read from the paragraph alone, A \foo. B. -> A . B\foo. is a guess: nothing is written.
    for (const atom of [String.raw`\foo`, String.raw`\todo{x}`]) {
      const original = document(`A ${atom}. B.`);
      const projection = projectLatexVisualDocument(original);
      const content = projection.blocks[0]!.node.content!;
      const piece = content.find((node) => node.type === "latexInlineCommand")!;
      expect(
        applyLatexVisualDocumentChange(original, projection, {
          type: "doc",
          content: [paragraph(text("A . B"), piece, text("."))],
        }),
        atom,
      ).toBeNull();
    }
  });

  it("never lets text join a control word into another command", () => {
    // The review's probe: with \foo and \footest defined, deleting the space in \foo test.
    const original = document(String.raw`A \foo{} test.`);
    const projection = projectLatexVisualDocument(original);
    const changed = applyLatexVisualDocumentChange(
      original,
      projection,
      editText(projection.content, " test", "test"),
    );
    expect(changed?.source).toBe(document(String.raw`A \foo{}test.`));
    // A visible separator deleted between the macro and a word: "foo.test" to "footest".
    const dotted = document(String.raw`A \foo.test.`);
    const dottedProjection = projectLatexVisualDocument(dotted);
    const joined = applyLatexVisualDocumentChange(
      dotted,
      dottedProjection,
      editText(dottedProjection.content, ".test", "test"),
    )?.source;
    expect(joined).toBe(document(String.raw`A \foo{}test.`));
    // Reopened, it is still \foo followed by the word, never \footest.
    const reopened = projectLatexVisualDocument(joined!).blocks[0]!.node.content!;
    expect(
      reopened.map((node) => (node.type === "text" ? node.text : String(node.attrs?.raw))),
    ).toEqual(["A ", String.raw`\foo`, "test."]);
  });

  it("refuses a rename that would write inside locked source", () => {
    for (const reference of [
      // A locked paragraph, as in the review.
      String.raw`See \cref{sec:a} \mystery.`,
      // A source piece.
      String.raw`See \todo{\cref{sec:a}}.`,
    ]) {
      const original = document(`\\section{Target}\\label{sec:a}\n\n${reference}`);
      const renamed = renameLatexLabel(original, "sec:a", "sec:b");
      if ("error" in renamed) throw new Error(renamed.error);
      expect(renamed.edit.patches.length, reference).toBe(2);
      expect(latexSourceEditKeepsLocks(projectLatexVisualDocument(original), renamed.edit)).toBe(
        false,
      );
    }
    const editable = document(String.raw`\section{Target}\label{sec:a}

See \cref{sec:a} and \todo{x}.`);
    const renamed = renameLatexLabel(editable, "sec:a", "sec:b");
    if ("error" in renamed) throw new Error(renamed.error);
    expect(latexSourceEditKeepsLocks(projectLatexVisualDocument(editable), renamed.edit)).toBe(
      true,
    );
  });

  it("never lets a whole-file edit swap or change a locked note", () => {
    /** The one patch recovered work writes: from the first to the last changed byte. */
    const keeps = (body: string, changed: string) => {
      const original = document(body);
      const next = document(changed);
      let start = 0;
      while (original[start] === next[start]) start++;
      let end = 0;
      while (end < original.length - start && original.at(-1 - end) === next.at(-1 - end)) end++;
      const patch = {
        start,
        end: original.length - end,
        expected: original.slice(start, original.length - end),
        replacement: next.slice(start, next.length - end),
      };
      return latexSourceEditKeepsLocks(projectLatexVisualDocument(original), {
        source: original,
        patches: [patch],
      });
    };
    // The review's probes.
    const marks = String.raw`A\footnotemark[3] B\footnotemark[4] C`;
    expect(keeps(marks, String.raw`A\footnotemark[4] B\footnotemark[3] C`)).toBe(false);
    expect(keeps(String.raw`A\marginpar{R} B`, String.raw`A\marginpar{S} B`)).toBe(false);
    expect(keeps(String.raw`A\footnotetext{R} B`, String.raw`A\footnotetext{S} B`)).toBe(false);
    // Text around a note is ordinary.
    expect(keeps(String.raw`A\marginpar{R} B`, String.raw`ZA\marginpar{R} B`)).toBe(true);
    expect(keeps(marks, String.raw`A\footnotemark[3] Bee\footnotemark[4] C`)).toBe(true);
  });

  it("recovers edits on both sides of an untouched note as separate edits", () => {
    const recover = (body: string, changed: string) => {
      const original = document(body);
      const projection = projectLatexVisualDocument(original);
      const edit = latexRecoveryEdit(projection, original, document(changed));
      expect(applyDocumentSourcePatches(edit.source, edit.patches)).toBe(document(changed));
      return latexSourceEditKeepsLocks(projection, edit);
    };
    // The review's probe, a note mark and a note text: one edit spanning them was refused.
    expect(recover(String.raw`A\marginpar{R} B`, String.raw`ZA\marginpar{R} BY`)).toBe(true);
    expect(recover(String.raw`A\footnotemark[3] B`, String.raw`ZA\footnotemark[3] BY`)).toBe(true);
    expect(recover(String.raw`A\footnotetext{N} B`, String.raw`ZA\footnotetext{N} BY`)).toBe(true);
    // A changed note, or two the same that cannot be told apart, keep Compare and Copy.
    expect(recover(String.raw`A\marginpar{R} B`, String.raw`ZA\marginpar{S} BY`)).toBe(false);
    expect(
      recover(
        String.raw`A\marginpar{R} B\marginpar{R} C`,
        String.raw`ZA\marginpar{R} B\marginpar{R} CY`,
      ),
    ).toBe(false);
  });

  it("saves edits on both sides of a note in one change, and never moves the note", () => {
    /** Replaces the paragraph's text runs, in order, keeping every other node. */
    const retype = (body: string, texts: readonly string[]) => {
      const original = document(body);
      const projection = projectLatexVisualDocument(original);
      const content = structuredClone(projection.content);
      const nodes = content.content![0]!.content!;
      let at = 0;
      for (const node of nodes) if (node.type === "text") node.text = texts[at++]!;
      return applyLatexVisualDocumentChange(original, projection, content)?.source ?? null;
    };
    // The review's probe: ZA and BY in one snapshot.
    expect(retype(String.raw`A\marginpar{R} B`, ["ZA", " BY"])).toBe(
      document(String.raw`ZA\marginpar{R} BY`),
    );
    expect(retype(String.raw`A\footnotemark[3] B\footnotetext[3]{N} C`, ["ZA", " B", " CY"])).toBe(
      document(String.raw`ZA\footnotemark[3] B\footnotetext[3]{N} CY`),
    );
    // Notes that change places are still refused.
    const original = document(String.raw`A\marginpar{R} B\marginpar{S} C`);
    const projection = projectLatexVisualDocument(original);
    const content = structuredClone(projection.content);
    const nodes = content.content![0]!.content!;
    const notes = nodes.flatMap((node, index) => (node.type === "text" ? [] : [index]));
    [nodes[notes[0]!], nodes[notes[1]!]] = [nodes[notes[1]!]!, nodes[notes[0]!]!];
    nodes[0]!.text = "ZA";
    expect(applyLatexVisualDocumentChange(original, projection, content)).toBeNull();
  });

  it("gives a moved note the same answer in both directions", () => {
    const retype = (body: string, texts: readonly string[]) => {
      const original = document(body);
      const projection = projectLatexVisualDocument(original);
      const content = structuredClone(projection.content);
      let at = 0;
      for (const node of content.content![0]!.content!)
        if (node.type === "text") node.text = texts[at++]!;
      return applyLatexVisualDocumentChange(original, projection, content)?.source ?? null;
    };
    // The review's probe: the mark moved before the period, but not back.
    for (const note of [
      String.raw`\footnotemark[3]`,
      String.raw`\marginpar{R}`,
      String.raw`\footnotetext[3]{N}`,
    ]) {
      expect(retype(`One.${note} Two.`, ["One", ". Two."]), note).toBe(
        document(`One${note}. Two.`),
      );
      expect(retype(`One${note}. Two.`, ["One.", " Two."]), note).toBe(
        document(`One.${note} Two.`),
      );
      // Past more text than itself, the same note, bytes intact, both ways.
      expect(retype(`One${note} two. Three.`, ["One two.", " Three."]), note).toBe(
        document(`One two.${note} Three.`),
      );
      expect(retype(`One two.${note} Three.`, ["One", " two. Three."]), note).toBe(
        document(`One${note} two. Three.`),
      );
    }
  });

  it("moves a locked note whole across any text, and never changes one inside", () => {
    /** The paragraph's nodes rebuilt by `edit`, planned as a drop when `pasted`. */
    const change = (
      body: string,
      edit: (nodes: JSONContent[]) => JSONContent[],
      pasted = false,
    ) => {
      const original = document(body);
      const projection = projectLatexVisualDocument(original);
      const content = structuredClone(projection.content);
      const paragraph = content.content![0]!;
      paragraph.content = edit(paragraph.content!);
      return applyLatexVisualDocumentChange(original, projection, content, { pasted })?.source;
    };
    const text = (value: string): JSONContent => ({ type: "text", text: value });
    // The review's probe: the note before the final period, and back after One.
    for (const note of [
      String.raw`\marginpar{R}`,
      String.raw`\footnotemark`,
      String.raw`\footnotemark[3]`,
      String.raw`\footnotetext{N}`,
      String.raw`\footnotetext[3]{N}`,
    ]) {
      expect(
        change(`One${note} word end.`, ([, piece]) => [text("One word end"), piece!, text(".")]),
        note,
      ).toBe(document(`One word end${note}.`));
      expect(
        change(`One word end${note}.`, ([, piece]) => [text("One"), piece!, text(" word end.")]),
        note,
      ).toBe(document(`One${note} word end.`));
      // Removed whole, as a cut or a deletion does.
      expect(
        change(`One${note} word end.`, ([one, , rest]) => [one!, rest!]),
        note,
      ).toBe(document("One word end."));
      // A second copy comes only from a paste or a drop.
      const twice = ([one, piece]: JSONContent[]) => [
        one!,
        piece!,
        text(" word"),
        piece!,
        text(" end."),
      ];
      expect(change(`One${note} word end.`, twice), note).toBeUndefined();
      expect(change(`One${note} word end.`, twice, true), note).toBe(
        document(`One${note} word${note} end.`),
      );
      // Formatting one changes it inside.
      expect(
        change(`One${note} word end.`, ([one, piece, rest]) => [
          one!,
          { ...piece!, marks: [{ type: "bold" }] },
          rest!,
        ]),
        note,
      ).toBeUndefined();
    }
  });

  it("still moves, deletes and types around an ordinary footnote", () => {
    const original = document(String.raw`One\footnote{Body} word end.`);
    const projection = projectLatexVisualDocument(original);
    const plan = (edit: (nodes: JSONContent[]) => JSONContent[]) => {
      const content = structuredClone(projection.content);
      content.content![0]!.content = edit(content.content![0]!.content!);
      return applyLatexVisualDocumentChange(original, projection, content)?.source;
    };
    const text = (value: string): JSONContent => ({ type: "text", text: value });
    expect(plan(([, note]) => [text("One word end"), note!, text(".")])).toBe(
      document(String.raw`One word end\footnote{Body}.`),
    );
    expect(plan(([one, , rest]) => [one!, rest!])).toBe(document("One word end."));
    expect(plan(([, note]) => [text("ZOne"), note!, text(" word endY.")])).toBe(
      document(String.raw`ZOne\footnote{Body} word endY.`),
    );
  });

  it("never takes the second slash of a line break for a piece", () => {
    // The review's probe: \\data is a line break, then text; it is no copy of \data.
    const original = document(
      String.raw`The \data{} are ready. \\data follow.

Later.`,
      String.raw`\newcommand{\data}{D}
`,
    );
    const projection = projectLatexVisualDocument(original);
    const content = structuredClone(projection.content);
    const later = content.content![1]!.content![0]!;
    later.text = `${later.text}X`;
    expect(applyLatexVisualDocumentChange(original, projection, content)?.source).toBe(
      original.replace("Later.", "Later.X"),
    );
  });

  it("tells identical pieces apart by position", () => {
    const original = document(String.raw`One \todo{x} two \todo{x} three.`);
    const projection = projectLatexVisualDocument(original);
    const content = projection.blocks[0]!.node.content!;
    const [first, second] = content.filter((node) => node.type === "latexInlineCommand");
    // Editing between them changes only those bytes.
    expect(
      applyLatexVisualDocumentChange(
        original,
        projection,
        editText(projection.content, " two ", " 2 "),
      )?.source,
    ).toBe(document(String.raw`One \todo{x} 2 \todo{x} three.`));
    // Deleting the first one (and its neighbour text) removes it whole.
    expect(
      applyLatexVisualDocumentChange(original, projection, {
        type: "doc",
        content: [paragraph(text("One two "), second!, text(" three."))],
      })?.source,
    ).toBe(document(String.raw`One two \todo{x} three.`));
    // So does typing over a selection that holds one.
    expect(
      applyLatexVisualDocumentChange(original, projection, {
        type: "doc",
        content: [paragraph(text("One X"), second!, text(" three."))],
      })?.source,
    ).toBe(document(String.raw`One X\todo{x} three.`));
    expect(first).toEqual(second);
  });

  it("refuses formatting across a piece and allows formatting beside it", () => {
    const original = document(String.raw`Alpha \hl{x} beta.`);
    const projection = projectLatexVisualDocument(original);
    const [before, piece, after] = projection.blocks[0]!.node.content!;
    const bold = (node: JSONContent): JSONContent => ({ ...node, marks: [{ type: "bold" }] });
    expect(
      applyLatexVisualDocumentChange(original, projection, {
        type: "doc",
        content: [paragraph(bold(before!), bold(piece!), bold(after!))],
      }),
    ).toBeNull();
    expect(
      applyLatexVisualDocumentChange(original, projection, {
        type: "doc",
        content: [paragraph(text("Alpha "), piece!, text(" "), bold(text("beta")), text("."))],
      })?.source,
    ).toBe(document(String.raw`Alpha \hl{x} \textbf{beta}.`));
  });

  it("splits and joins paragraphs beside a piece", () => {
    const original = document(String.raw`Alpha \todo{x} beta.`);
    const projection = projectLatexVisualDocument(original);
    const [, piece] = projection.blocks[0]!.node.content!;
    const split = applyLatexVisualDocumentChange(original, projection, {
      type: "doc",
      content: [paragraph(text("Alpha "), piece!), paragraph(text("beta."))],
    });
    expect(split?.source).toBe(
      document(String.raw`Alpha \todo{x}

beta.`),
    );
  });

  it("keeps a following star or bracket from filling an empty optional argument", () => {
    const original = document(String.raw`Note\footnotemark{} here.`);
    const projection = projectLatexVisualDocument(original);
    const changed = applyLatexVisualDocumentChange(
      original,
      projection,
      editText(projection.content, " here.", "[1] here."),
    );
    const reopened = changed && projectLatexVisualDocument(changed.source);
    // The mark is a native note here; the typed bracket still must not become its argument.
    expect(
      reopened &&
        reopened.blocks[0]!.node.content!.flatMap((node) =>
          node.type === "latexInlineCommand" ? [node.attrs?.raw] : [],
        ),
    ).toEqual(changed ? [String.raw`\footnotemark{}`] : null);
  });

  it("copies a piece as its exact source", () => {
    const projection = projectLatexVisualDocument(source);
    expect(serializeLatexVisualBlock(projection.blocks[0]!.node)).toBe(body);
  });

  it("keeps every piece byte for byte under random text edits", () => {
    const fixtures = [
      String.raw`A \SI{3}{\metre} b \todo[inline]{c d} e.`,
      String.raw`\hl{x} start and end \gls{y}`,
      String.raw`Mid \foo and \foo{} twice \note{z}.`,
      String.raw`Text with $x$ and \ac{A} and \cite{k}.`,
    ];
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % limit;
    };
    for (const fixture of fixtures) {
      const original = document(fixture);
      const projection = projectLatexVisualDocument(original);
      const before = pieces(projection.blocks[0]!.node);
      let accepted = 0;
      for (let round = 0; round < 40; round++) {
        const content = structuredClone(projection.blocks[0]!.node.content!);
        const texts = content.flatMap((node, index) =>
          node.type === "text" && node.text ? [index] : [],
        );
        const index = texts[random(texts.length)]!;
        const value = content[index]!.text!;
        const at = random(value.length + 1);
        const inserted = ["", "x", " ", "[", "*", "q r"][random(6)]!;
        const removed = random(3);
        content[index] = {
          ...content[index]!,
          text: value.slice(0, at) + inserted + value.slice(Math.min(value.length, at + removed)),
        };
        const next = {
          type: "doc",
          content: [
            {
              ...projection.blocks[0]!.node,
              content: content.filter((node) => node.type !== "text" || node.text),
            },
          ],
        };
        const changed = applyLatexVisualDocumentChange(original, projection, next);
        if (!changed) continue;
        accepted++;
        // Every accepted edit reopens with the same pieces, in order, byte for byte.
        const reopened = projectLatexVisualDocument(changed.source);
        expect(pieces(reopened.content), `${fixture} / ${changed.source}`).toEqual(before);
      }
      expect(accepted, fixture).toBeGreaterThan(20);
    }
  });
});

describe("kernel and package commands inside a paragraph", () => {
  const preamble = String.raw`\usepackage{natbib}
\usepackage{biblatex}
\usepackage{cleveref}
\usepackage{varioref}
\usepackage{hyperref}
`;
  const atoms = (node: JSONContent): JSONContent[] =>
    node.type === "latexInlineCommand" ? [node] : (node.content ?? []).flatMap(atoms);

  it.each([
    String.raw`See \Citet{a}, \citeyearpar{b} and \Textcite[p.~3]{c} now.`,
    String.raw`See \cpageref{a}, \crefrange{a}{b}, \vref{c} and \Autoref{d} now.`,
    String.raw`As \figurename~\ref{f} and \tablename~2 show now.`,
    String.raw`We use \TeX{} and \LaTeX\ and \LaTeXe{} now.`,
    String.raw`NASA\@. Then hy\-phen and \textit{it\/} now.`,
    String.raw`Visit \url|http://x.org/a_b| now.`,
    String.raw`Break\linebreak[3] here and \makebox[2em][l]{x} and \raisebox{1pt}{y} now.`,
    String.raw`A \dag{} and \ddag{} and \slash{} now.`,
    // The same command inside and outside a font group.
    String.raw`Old {\it italic\/} and It\/ plain, \textbf{a \LaTeX} b \LaTeX{} now.`,
    String.raw`Unprinted entries\nocite{a,b} stay listed now.`,
  ])("keeps %s an editable paragraph", (body) => {
    const source = document(body, preamble);
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.blocks[0]!.node.type).toBe("paragraph");
    expect(
      applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
    ).toEqual([]);
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      editText(projection.content, " now", " today"),
    );
    expect(changed?.source).toBe(source.replace(" now.", " today."));
  });

  it("draws kernel names and logos as locked text", () => {
    const drawn = (body: string, setup = preamble) =>
      atoms(projectLatexVisualDocument(document(body, setup)).blocks[0]!.node).map((node) => [
        node.attrs?.name,
        node.attrs?.raw,
        node.attrs?.linkText,
      ]);
    expect(drawn(String.raw`\figurename~1, \LaTeX{} and \@.`)).toEqual([
      ["proseMacro", String.raw`\figurename`, "Figure"],
      ["proseMacro", String.raw`\LaTeX`, "LaTeX"],
      ["proseMacro", String.raw`\@`, ""],
    ]);
    // The document's own name wins; another language keeps the name as source.
    expect(drawn(String.raw`\figurename~1.`, String.raw`\renewcommand{\figurename}{Fig.}`)).toEqual(
      [["proseMacro", String.raw`\figurename`, "Fig."]],
    );
    expect(drawn(String.raw`\figurename~1.`, String.raw`\usepackage[french]{babel}`)).toEqual([
      ["source", String.raw`\figurename`, ""],
    ]);
    // The review's probe: English is the main language, but the document can switch to German.
    const switched = projectLatexVisualDocument(
      document(
        String.raw`\selectlanguage{german}` + "\n\n" + String.raw`A \figurename~1.`,
        String.raw`\usepackage[german,english]{babel}`,
      ),
    );
    expect(
      switched.blocks.flatMap((block) => atoms(block.node)).map((node) => node.attrs?.name),
    ).toEqual(["source"]);
  });

  it("keeps package commands inside a project macro inert", () => {
    const source = document(
      String.raw`Check \dana{this} and go on.`,
      String.raw`\usepackage{todonotes}\newcommand{\dana}[1]{\todo[color=blue]{Dana: #1}}`,
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(pieces(projection.blocks[0]!.node)).toEqual([String.raw`\dana{this}`]);
  });

  it("keeps comments and CRLF line ends around the pieces", () => {
    const source = document(
      "A \\LaTeX{} line % note\r\nand \\Citet{k} b\\@. end",
      preamble,
    ).replaceAll(/(?<!\r)\n/gu, "\r\n");
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(
      applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
    ).toEqual([]);
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      editText(projection.content, " end", " fin"),
    );
    expect(changed?.source).toBe(source.replace(" end", " fin"));
  });

  it("leaves a paragraph source when the grammar is not proved", () => {
    for (const [body, setup] of [
      // \fillin belongs to the exam class.
      [String.raw`Name: \fillin.`, preamble],
      // \url needs the url package.
      [String.raw`See \url|x|.`, ""],
      // The document's own name runs a declaration that reaches past the call.
      [String.raw`\figurename~1.`, String.raw`\def\figurename{\bfseries Fig}`],
      // An optional slot left open at the end of a replacement reads the next text.
      [String.raw`A \mark{x}[2] b.`, String.raw`\newcommand{\mark}[1]{#1\footnotemark}`],
    ] as const) {
      const projection = projectLatexVisualDocument(document(body, setup));
      expect(projection.blocks[0]!.node.type, body).toBe("latexRawBlock");
    }
    const exam = projectLatexVisualDocument(
      String.raw`\documentclass{exam}\begin{document}Name: \fillin[x][2in] and \fillin.\end{document}`,
    );
    expect(exam.rawBlocks).toBe(0);
  });
});

describe("a project's own text macros", () => {
  const preamble = String.raw`\usepackage{xepersian}
\newcommand{\cmd}[1]{\lr{\texttt{#1}}}
\newcommand{\en}[1]{\lr{#1}}
\newcommand{\q}[1]{«#1»}
\newcommand{\odd}[1]{\mystery{#1}}
`;
  const drawn = (node: JSONContent): string[][] =>
    node.type === "latexInlineCommand"
      ? [[String(node.attrs?.name), String(node.attrs?.raw), String(node.attrs?.linkText)]]
      : (node.content ?? []).flatMap(drawn);

  it("draws a call from its replacement inside an editable paragraph", () => {
    const source = document(String.raw`متن \en{Linux} و \cmd{ls -l} و \q{نقل} پایان.`, preamble);
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(drawn(projection.blocks[0]!.node)).toEqual([
      ["proseMacro", String.raw`\en{Linux}`, String.raw`\lr{Linux}`],
      ["proseMacro", String.raw`\cmd{ls -l}`, String.raw`\lr{\texttt{ls -l}}`],
      ["proseMacro", String.raw`\q{نقل}`, "«نقل»"],
    ]);
    expect(
      applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
    ).toEqual([]);
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      editText(projection.content, " پایان", " تمام"),
    );
    expect(changed?.source).toBe(source.replace(" پایان", " تمام"));
  });

  it("keeps comments and CRLF line ends around a drawn call", () => {
    const source = document("A \\en{B} c % note\r\nd \\cmd{e} f.", preamble).replaceAll(
      /(?<!\r)\n/gu,
      "\r\n",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(
      applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
    ).toEqual([]);
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      editText(projection.content, " f.", " g."),
    );
    expect(changed?.source).toBe(source.replace(" f.", " g."));
  });

  it("edits xepersian's \\lr text in place", () => {
    const source = document(String.raw`متن \lr{English text} پایان.`, preamble);
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      editText(projection.content, "English", "Plain"),
    );
    expect(changed?.source).toBe(source.replace("English", "Plain"));
  });

  it("puts a letter typed with the direction mark into the existing \\lr group", () => {
    // The review's probe: Z typed before "hello" with its mark made a second \\lr{Z}.
    const source = document(String.raw`\lr{hello} end.`, "\\usepackage{xepersian}\n");
    const projection = projectLatexVisualDocument(source);
    const paragraph = projection.blocks[0]!.node;
    const marked = paragraph.content![0]!;
    expect(marked.marks?.length).toBe(1);
    const typed = (content: JSONContent[]) =>
      applyLatexVisualDocumentChange(source, projection, {
        type: "doc",
        content: [{ ...paragraph, content }],
      })?.source;
    expect(typed([{ ...marked, text: "Zhello" }, ...paragraph.content!.slice(1)])).toBe(
      source.replace("{hello}", "{Zhello}"),
    );
    // Without the mark the letter goes before the group.
    expect(typed([text("Z"), ...paragraph.content!])).toBe(source.replace("\\lr", "Z\\lr"));
  });

  it("keeps a call as a source piece or source when its replacement cannot be drawn", () => {
    // The replacement uses a command Visual does not know: the paragraph stays source.
    expect(
      projectLatexVisualDocument(document(String.raw`A \odd{x} b.`, preamble)).blocks[0]!.node.type,
    ).toBe("latexRawBlock");
    // An argument Visual cannot draw keeps the call as an exact piece.
    const piece = projectLatexVisualDocument(
      document(String.raw`A \en{\todo{x}} b.`, `\\usepackage{todonotes}${preamble}`),
    );
    expect(drawn(piece.blocks[0]!.node)).toEqual([["source", String.raw`\en{\todo{x}}`, "m"]]);
  });
});

describe("csquotes \\textquote", () => {
  const preamble = "\\usepackage{csquotes}\n";

  it("reads the citation and punctuation before the quote and leaves the prose after it", () => {
    // The review's probe: deleting the piece took "[outside]" with it.
    const source = document(String.raw`A \textquote{X} [outside] beta.`, preamble);
    const projection = projectLatexVisualDocument(source);
    expect(pieces(projection.blocks[0]!.node)).toEqual([String.raw`\textquote{X}`]);
    const deleted = latexSourcePieceEdit(source, projection, 0, 0, String.raw`\textquote{X}`, "");
    expect(deleted && applyDocumentSourcePatches(deleted.source, deleted.patches)).toBe(
      document(String.raw`A  [outside] beta.`, preamble),
    );
    expect(
      pieces(
        projectLatexVisualDocument(document(String.raw`A \textquote*[Doe][.]{X} b.`, preamble))
          .blocks[0]!.node,
      ),
    ).toEqual([String.raw`\textquote*[Doe][.]{X}`]);
  });
});

describe("a document's own definitions win over built-in readers", () => {
  const atomsOf = (source: string) =>
    projectLatexVisualDocument(source)
      .blocks.flatMap((block) => {
        const all = (node: JSONContent): JSONContent[] => [
          node,
          ...(node.content ?? []).flatMap(all),
        ];
        return all(block.node);
      })
      .filter((node) => node.type === "latexInlineCommand" || node.type === "text")
      .map((node) => (node.type === "text" ? node.text : [node.attrs?.raw, node.attrs?.linkText]));

  it("draws a redefined \\lr or \\Citet from the document's definition, never the built-in", () => {
    // The review's probes: both calls print the document's replacement, not their argument.
    const lr = document(
      String.raw`A \lr{hello} now.`,
      String.raw`\newcommand{\lr}[1]{Hidden}` + "\n",
    );
    expect(atomsOf(lr)).toEqual(["A ", [String.raw`\lr{hello}`, "Hidden"], " now."]);
    const typed = projectLatexVisualDocument(lr);
    expect(
      applyLatexVisualDocumentChange(lr, typed, editText(typed.content, " now", " today"))?.source,
    ).toBe(lr.replace(" now.", " today."));
    const citet = document(
      String.raw`A \Citet{one}{two} end.`,
      "\\usepackage{natbib}\n" + String.raw`\renewcommand{\Citet}[2]{#2#1}` + "\n",
    );
    expect(atomsOf(citet)).toEqual(["A ", [String.raw`\Citet{one}{two}`, "twoone"], " end."]);
  });

  it("never reads a redefined command as a layout switch", () => {
    const source = document(
      "\\linenumbers\n\nHello.",
      "\\usepackage{lineno}\n" + String.raw`\renewcommand{\linenumbers}{Printed}` + "\n",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks[0]!.node.attrs?.kind).not.toBe("switch");
    expect(atomsOf(source)[0]).toEqual([String.raw`\linenumbers`, "Printed"]);
  });

  it("reads a redefined wrapper and a body-redefined name only by the document's definition", () => {
    // The re-check's probe: both calls print "Hidden", so "hello" is never editable text.
    const colour = document(
      String.raw`A \textcolor{red}{hello} now.`,
      "\\usepackage{xcolor}\n" + String.raw`\renewcommand{\textcolor}[2]{Hidden}` + "\n",
    );
    expect(atomsOf(colour)).toEqual([
      "A ",
      [String.raw`\textcolor{red}{hello}`, "Hidden"],
      " now.",
    ]);
    // A kernel name the body redefines is a piece before and after its definition, not source.
    const names = projectLatexVisualDocument(
      document(String.raw`See \figurename~1 here.

\renewcommand{\figurename}{Supplementary Fig.}

And \figurename~2.`),
    );
    expect(names.rawBlocks).toBe(0);
    expect([0, 2].map((index) => pieces(names.blocks[index]!.node))).toEqual([
      [String.raw`\figurename`],
      [String.raw`\figurename`],
    ]);
  });

  it("honours a definition in the body, before or after the call", () => {
    const marks = (source: string) =>
      projectLatexVisualDocument(source).blocks.flatMap((block) =>
        (block.node.content ?? []).flatMap((node) => (node.marks ?? []).map((mark) => mark.type)),
      );
    // The direction reader never draws a \lr the document redefines further down.
    const later = String.raw`A \lr{hello} now.

\renewcommand{\lr}[1]{Hidden}`;
    expect(marks(document(String.raw`A \lr{hello} now.`))).toContain("latexLr");
    expect(marks(document(later))).not.toContain("latexLr");
    expect(atomsOf(document(later))).not.toContain("hello");
    // Nor is a redefined \linenumbers read as a layout switch, wherever it is redefined.
    for (const body of [
      "\\renewcommand{\\linenumbers}{Printed}\n\n\\linenumbers\n\nHello.",
      "\\linenumbers\n\nHello.\n\n\\renewcommand{\\linenumbers}{Printed}",
    ]) {
      const projection = projectLatexVisualDocument(document(body, "\\usepackage{lineno}\n"));
      expect(
        projection.blocks.map((block) => block.node.attrs?.kind),
        body,
      ).not.toContain("switch");
    }
  });
});

describe("a name the document overrides, wherever a built-in reader would read it", () => {
  const texts = (node: JSONContent): string[] =>
    node.type === "text" ? [node.text ?? ""] : (node.content ?? []).flatMap(texts);
  const kinds = (source: string) =>
    projectLatexVisualDocument(source).blocks.map((block) =>
      String(block.node.attrs?.kind ?? block.node.type),
    );

  it("keeps a caption or heading that calls an overridden name as source", () => {
    // The re-check's probes: the caption reader stripped \textbf and the heading reader took
    // \section, so "hello" was shown editable although both calls print "Hidden".
    const figure =
      "\\begin{figure}\n\\includegraphics{f}\n\\caption{\\textbf{hello}}\n\\end{figure}";
    expect(
      kinds(document(figure, "\\usepackage{graphicx}\n\\renewcommand{\\textbf}[1]{Hidden}\n")),
    ).toEqual(["latexRawBlock"]);
    expect(kinds(document("\\section{hello}", "\\renewcommand{\\section}[1]{Hidden}\n"))).toEqual([
      "latexRawBlock",
    ]);
    // Defined in the body after the call, it means the built-in there: the definition comes later.
    expect(kinds(document("\\section{hello}\n\n\\renewcommand{\\section}[1]{Hidden}", ""))[0]).toBe(
      "heading",
    );
    // A command the document adds, and a setting inside a table, read as before.
    expect(
      kinds(
        document(
          figure.replace("\\textbf{hello}", "Ours: \\sys{}"),
          "\\usepackage{graphicx}\n\\newcommand{\\sys}{Sys}\n",
        ),
      ),
    ).toEqual(["figure"]);
    // A command \def or \DeclareRobustCommand makes new is no reader's built-in either.
    for (const definition of ["\\def\\sys{Sys}", "\\DeclareRobustCommand{\\sys}{Sys}"])
      expect(
        kinds(
          document(
            figure.replace("\\textbf{hello}", "Ours: \\sys{}"),
            `\\usepackage{graphicx}\n${definition}\n`,
          ),
        ),
        definition,
      ).toEqual(["figure"]);
    expect(
      kinds(
        document(
          "\\begin{table}\n\\renewcommand{\\arraystretch}{1.2}\n\\begin{tabular}{l}\nA\\\\\n\\end{tabular}\n\\end{table}",
          "",
        ),
      ),
    ).not.toContain("latexRawBlock");
  });

  it("reads etoolbox's literal names as definitions", () => {
    // The re-check's probe: \csdef{textcolor} replaces both arguments, so "hello" never prints.
    const paragraph = "A \\textcolor{red}{hello} now.";
    for (const definition of [
      "\\csdef{textcolor}#1#2{Hidden}",
      "\\csgdef{textcolor}#1#2{Hidden}",
      "\\csletcs{textcolor}{relax}",
      "\\cslet{textcolor}\\relax",
      "\\expandafter\\def\\csname textcolor\\endcsname#1#2{Hidden}",
    ]) {
      const preamble = "\\usepackage{xcolor}\n\\usepackage{etoolbox}\n";
      for (const source of [
        document(paragraph, `${preamble}${definition}\n`),
        document(`${definition}\n\n${paragraph}`, preamble),
      ]) {
        const blocks = projectLatexVisualDocument(source).blocks;
        const last = blocks.at(-1)!;
        expect(texts(last.node).join(""), definition).not.toContain("hello");
      }
    }
  });
});

describe("a project's text macro drawn with TeX's token boundaries", () => {
  const preview = (preamble: string, body: string) =>
    projectLatexVisualDocument(document(body, preamble)).blocks[0]!.node.content?.find(
      (node) => node.type === "latexInlineCommand",
    )?.attrs;

  it("keeps a call as a piece when a join would change TeX's tokens", () => {
    // The review's probes: \alpha and x must not become \alphax, nor \sin and h \sinh.
    for (const [preamble, body, raw] of [
      [
        String.raw`\newcommand{\foo}[1]{$#1x$}`,
        String.raw`A \foo{\alpha} now.`,
        String.raw`\foo{\alpha}`,
      ],
      [
        String.raw`\newcommand{\pair}[2]{$#1#2$}`,
        String.raw`A \pair{\sin}{h}.`,
        String.raw`\pair{\sin}{h}`,
      ],
      [String.raw`\newcommand{\pre}[1]{$\sin#1$}`, String.raw`A \pre{h}.`, String.raw`\pre{h}`],
    ] as const) {
      const attrs = preview(`${preamble}\n`, body);
      expect([attrs?.name, attrs?.raw], body).toEqual(["source", raw]);
    }
    // Joins that keep the tokens are drawn as written, with no separator added.
    const kept = preview(
      String.raw`\newcommand{\pair}[2]{$#1#2$}` + "\n",
      String.raw`A \pair{\sin}{2}.`,
    );
    expect([kept?.name, kept?.linkText]).toEqual(["proseMacro", String.raw`$\sin2$`]);
    // A space after the argument is a token TeX keeps, which text substitution would lose.
    expect(
      preview(String.raw`\newcommand{\spaced}[1]{#1 x}` + "\n", String.raw`A \spaced{\ldots} now.`)
        ?.name,
    ).toBe("source");
  });

  it("keeps a call as a piece when a comment in the definition joins its lines", () => {
    // The review's probe: % ends "Hello" with no space before the argument.
    const attrs = preview(
      String.raw`\newcommand{\en}[1]{Hello%` + "\n" + String.raw`#1}` + "\n",
      String.raw`A \en{x} now.`,
    );
    expect([attrs?.name, attrs?.raw]).toEqual(["source", String.raw`\en{x}`]);
  });
});
