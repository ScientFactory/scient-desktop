import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { invertLatexSourcePatches } from "./latexSourceEditPlan";
import { latexFieldPrintedText } from "./latexFieldPieces";
import {
  applyLatexVisualDocumentChange,
  latexFrontMatterPieceRange,
  projectLatexVisualDocument,
  type LatexVisualDocument,
  type LatexVisualDocumentChange,
} from "./latexVisualDocument";
import { titleNode, titleEntries, typeInTitleField } from "./latexTitleBlock.testkit";

// Every declaration of the title block is one entry, read and written as its own argument: the
// same writer edits it, clears it and fills it again, and it stays the same entry throughout.

/** Each entry as its name and the text it prints. */
const shown = (projection: LatexVisualDocument) =>
  titleEntries(titleNode(projection.content)).map(
    (entry) => `${entry.name}:${latexFieldPrintedText(entry.pieces)}`,
  );

type View = LatexVisualDocument | LatexVisualDocumentChange;

/** Submit the input against the exact projection the editor saw. */
function input(
  view: View,
  name: string,
  text: Parameters<typeof typeInTitleField>[2],
  options?: Parameters<typeof typeInTitleField>[3],
) {
  const projection = "projection" in view ? view.projection : view;
  const content = structuredClone(projection.content);
  typeInTitleField(titleNode(content), name, text, options);
  return applyLatexVisualDocumentChange(view.source, projection, content);
}

function type(view: View, name: string, text: string, nth = 0) {
  const change = input(view, name, text, { nth });
  if (change)
    expect(applyDocumentSourcePatches(view.source, change.edit.patches)).toBe(change.source);
  return change;
}

/** The source with the `nth` occurrence of `from` replaced. */
function replaceNth(source: string, from: string, to: string, nth: number) {
  let at = -1;
  for (let count = 0; count <= nth; count++) at = source.indexOf(from, at + 1);
  expect(at, `${from} #${nth}`).toBeGreaterThanOrEqual(0);
  return source.slice(0, at) + to + source.slice(at + from.length);
}

// Standard fields and the affiliation command each class declares, where it has one.
const CLASSES = {
  article: [],
  amsart: ["address"],
  "revtex4-2": ["affiliation"],
  elsarticle: ["address"],
  IEEEtran: [],
  acmart: ["affiliation"],
  llncs: ["institute"],
  "sn-jnl": ["affil"],
  beamer: ["institute"],
  scrartcl: [],
};
const FIELDS = Object.entries(CLASSES).flatMap(([documentClass, extra]) =>
  ["title", "author", "date", ...extra].map((name) => [documentClass, name] as const),
);
const document = (documentClass: string, preamble: string, body: string) =>
  `\\documentclass{${documentClass}}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;
const FORMS = ["single", "repeated", "empty", "preamble and body equal"] as const;

/**
 * A document of `documentClass` declaring `name` in `form`, beside a title or an author, and
 * the place of the declaration the test changes among those of its name.
 */
function sample(documentClass: string, name: string, form: (typeof FORMS)[number]) {
  const declare = (text: string) => `\\${name}{${text}}`;
  const other = name === "title" ? "\\author{Ann}" : "\\title{Paper}";
  const text = form === "empty" ? "" : "Bob";
  const declaration = declare(text);
  const own = form === "repeated" ? [other, declare("Cy"), declaration] : [other, declaration];
  const preamble = form === "preamble and body equal" ? declaration + "\n" : "";
  const end =
    documentClass === "elsarticle"
      ? `\\begin{frontmatter}\n${own.join("\n")}\n\\end{frontmatter}`
      : `${own.join("\n")}\n\\maketitle`;
  return {
    source: document(documentClass, preamble, `${end}\nBody.`),
    nth: form === "repeated" || form === "preamble and body equal" ? 1 : 0,
    text,
    declaration,
    other: name === "title" ? "author" : "title",
  };
}

const CASES = FIELDS.flatMap(([documentClass, name]) =>
  FORMS.map((form) => [documentClass, name, form] as const),
);

describe("each declaration is one entry, edited in its own argument", () => {
  it.each(CASES)("%s %s, %s", (documentClass, name, form) => {
    const { source, nth, text, declaration, other } = sample(documentClass, name, form);
    const projection = projectLatexVisualDocument(source);
    const entries = shown(projection);
    // Every declaration is drawn, once, the equal and the empty ones too.
    expect(entries.filter((entry) => entry.startsWith(`${name}:`))).toHaveLength(
      form === "single" || form === "empty" ? 1 : 2,
    );
    const at = (projection: LatexVisualDocument) =>
      shown(projection).filter((entry) => entry.startsWith(`${name}:`))[nth];
    expect(at(projection)).toBe(`${name}:${text}`);
    const write = (to: string) =>
      replaceNth(source, declaration, `\\${name}{${to}}`, form === "repeated" ? 0 : nth);

    // Edit, clear and fill: the same entry, patched in its own argument.
    for (const typed of form === "empty" ? ["Zed"] : ["Bob Lee", ""]) {
      const change = type(projection, name, typed, nth);
      expect(change?.source, typed).toBe(write(typed));
      const next = projectLatexVisualDocument(change!.source);
      expect(shown(next).length).toBe(entries.length);
      expect(at(next)).toBe(`${name}:${typed}`);
      // Undo restores the text, and the entry shows it again.
      const undone = applyDocumentSourcePatches(
        change!.source,
        invertLatexSourcePatches(source, change!.edit.patches),
      );
      expect(undone).toBe(source);
      const restored = projectLatexVisualDocument(undone);
      expect(at(restored)).toBe(`${name}:${text}`);
      // Leaving the field after Undo writes nothing.
      expect(
        applyLatexVisualDocumentChange(undone, restored, restored.content)?.edit.patches,
      ).toEqual([]);
      // A second field edited after the first is checked against the bytes the first saved.
      const second = type(change!, other, "Other");
      expect(second?.source, `${typed} then ${other}`).toBe(
        replaceNth(
          change!.source,
          other === "title" ? "\\title{Paper}" : "\\author{Ann}",
          `\\${other}{Other}`,
          0,
        ),
      );
    }
    // Two changes of one input: each is written where it stands.
    const both = input(projection, name, `X${text}Y`, {
      nth,
      edit: { base: text, same: text ? [[0, 1, 3]] : [] },
    });
    expect(both?.source, "two changes").toBe(write(`X${text}Y`));
    // A space saved at the end, then typing after it: the space is written once.
    const append = (current: View, base: string, suffix: string) =>
      input(current, name, base + suffix, {
        nth,
        edit: { base, same: base ? [[0, 0, base.length]] : [] },
      });
    const spaced = append(projection, text, " ");
    expect(spaced?.source, "a space").toBe(write(`${text} `));
    const typedOn = append(spaced!, `${text} `, "Lee");
    expect(typedOn?.source, "after the space").toBe(write(`${text} Lee`));
    // Filling a cleared or empty declaration: the same entry again.
    if (form === "empty") return;
    const cleared = type(projection, name, "", nth)!;
    const refilled = type(cleared, name, "Bob", nth);
    expect(refilled?.source).toBe(source);
  });
});

// Round 7, decision 2: text typed after a bare command saves, in every class and declaration.
describe("typing after a bare command", () => {
  it.each(FIELDS)("%s %s", (documentClass, name) => {
    const { source, declaration } = sample(documentClass, name, "single");
    const declared = source.replace(declaration, `\\${name}{A \\LaTeX}`);
    const projection = projectLatexVisualDocument(declared);
    for (const [suffix, expected] of [
      [" Guide", "\\LaTeX{} Guide}"],
      ["X", "\\LaTeX{}X}"],
      [", 2e", "\\LaTeX, 2e}"],
    ] as const) {
      const change = input(projection, name, (current) => current + suffix, { piece: "last" });
      expect(change?.source).toBe(declared.replace("\\LaTeX}", expected));
    }
  });
});

// Round 7, decision 4: a typed line break is `\\\\` in a title, an author or an address.
describe("typing a line break", () => {
  it.each(FIELDS.filter(([, name]) => name !== "date"))("%s %s", (documentClass, name) => {
    const { source, declaration } = sample(documentClass, name, "single");
    const declared = source.replace(declaration, `\\${name}{BobLee}`);
    const change = input(projectLatexVisualDocument(declared), name, "Bob\nLee");
    expect(change?.source).toBe(declared.replace("{BobLee}", "{Bob\\\\Lee}"));
  });
});

describe("the title block's entries", () => {
  it("draws every title where it is declared and edits each one", () => {
    const source = document(
      "article",
      "",
      "\\title{First}\n\\author{Ann}\n\\title{Second}\n\\maketitle\nBody.",
    );
    const projection = projectLatexVisualDocument(source);
    expect(shown(projection)).toEqual(["title:First", "author:Ann", "title:Second"]);
    expect(type(projection, "title", "Early")?.source).toBe(source.replace("{First}", "{Early}"));
    expect(type(projection, "title", "Late", 1)?.source).toBe(source.replace("{Second}", "{Late}"));
  });

  it("anchors Elsevier's frontmatter by the environment and the declarations in force", () => {
    const source = document(
      "elsarticle",
      "\\title{P}\n",
      "\\begin{frontmatter}\n\\author{Bob}\n\\end{frontmatter}\nBody.",
    );
    const projection = projectLatexVisualDocument(source);
    expect(shown(projection)).toEqual(["title:P", "author:Bob"]);
    const [title, author] = titleEntries(titleNode(projection.content));
    // The preamble's title is drawn, locked: only its own place could be patched.
    expect(title!.pieces.every((piece) => !piece.editable)).toBe(true);
    expect(author!.pieces).toEqual([{ text: "Bob", editable: true }]);
    expect(type(projection, "author", "BobX")?.source).toBe(source.replace("{Bob}", "{BobX}"));
  });

  it("draws Beamer's subtitle, institute and title graphic with a standalone \\maketitle", () => {
    const source = document(
      "beamer",
      "\\title{T}\n\\subtitle{Sub}\n\\author{Ann}\n\\institute{University}\n\\titlegraphic{Logo}\n\\subject{Physics}\n",
      "\\maketitle\nBody.",
    );
    const projection = projectLatexVisualDocument(source);
    // `\subject` is the PDF's metadata and prints nowhere.
    expect(shown(projection)).toEqual([
      "title:T",
      "subtitle:Sub",
      "author:Ann",
      "institute:University",
      "titlegraphic:Logo",
    ]);
    expect(type(projection, "institute", "College")?.source).toBe(
      source.replace("{University}", "{College}"),
    );
  });

  it("keeps source order across body keywords, a teaser and a title after an author", () => {
    const amsart = document(
      "amsart",
      "",
      "\\title{T}\n\\date{May}\n\\author{Ann}\n\\keywords{k}\n\\subjclass{11A11}\n\\maketitle\nBody.",
    );
    expect(shown(projectLatexVisualDocument(amsart))).toEqual([
      "title:T",
      "date:May",
      "author:Ann",
      "keywords:k",
      "subjclass:11A11",
    ]);
    const late = document("article", "", "\\author{Ann}\n\\title{T}\n\\maketitle\nBody.");
    expect(shown(projectLatexVisualDocument(late))).toEqual(["author:Ann", "title:T"]);
    const teaser = projectLatexVisualDocument(
      document(
        "acmart",
        "",
        "\\title{T}\n\\author{Ann}\n\\begin{teaserfigure}\n\\caption{Example}\n\\end{teaserfigure}\n\\begin{abstract}\nSummary.\n\\end{abstract}\n\\maketitle\nBody.",
      ),
    );
    expect(teaser.content.content![0]!.attrs?.kind).toBe("title");
  });

  it("finds a field's source by its declaration's place and its text run", () => {
    const revtex = document(
      "revtex4-2",
      "\\title{T}\n\\author{Ann}\n\\author{Bob}\n",
      "\\maketitle\nBody.",
    );
    const range = latexFrontMatterPieceRange(revtex, 2, 0)!;
    expect(revtex.slice(range.from, range.to)).toBe("Bob");
    const elsevier = document(
      "elsarticle",
      "\\author{Bob}\n",
      "\\begin{frontmatter}\n\\title{T}\n\\author{Bob}\n\\end{frontmatter}\nBody.",
    );
    const local = latexFrontMatterPieceRange(elsevier, 1, 0)!;
    expect(local.from).toBeGreaterThan(elsevier.indexOf("\\begin{frontmatter}"));
    expect(elsevier.slice(local.from, local.to)).toBe("Bob");
  });

  it("adds a missing author or date as a declaration, then edits it as an entry", () => {
    const source = document("article", "\\title{T}\n", "\\maketitle\nBody.");
    const projection = projectLatexVisualDocument(source);
    const block = titleNode(projection.content);
    expect([block.attrs?.title, block.attrs?.author, block.attrs?.date]).toEqual([null, "", ""]);
    const content = structuredClone(projection.content);
    titleNode(content).attrs!.author = "Ann";
    const added = applyLatexVisualDocumentChange(source, projection, content)!;
    expect(added.source).toBe(source.replace("\\title{T}\n", "\\title{T}\n\\author{Ann}\n"));
    // The accepted block is the one the source reads: the author is an entry, not a draft.
    expect(titleNode(added.projection.content).attrs?.author).toBeNull();
    expect(shown(added.projection)).toEqual(["title:T", "author:Ann"]);
    expect(type(added, "author", "")?.source).toBe(added.source.replace("{Ann}", "{}"));
  });
});
