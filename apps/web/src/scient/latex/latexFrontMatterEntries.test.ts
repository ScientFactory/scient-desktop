import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { invertLatexSourcePatches } from "./latexSourceEditPlan";
import { latexFieldPrintedText } from "./latexFieldPieces";
import {
  applyLatexVisualDocumentChange,
  latexFrontMatterPieceRange,
  projectLatexVisualDocument,
  type LatexVisualDocument,
} from "./latexVisualDocument";
import { titleEntries, typeInTitleField } from "./latexTitleBlock.testkit";

// Every declaration of the title block is one entry, read and written as its own argument: the
// same writer edits it, clears it and fills it again, and it stays the same entry throughout.

function nodes(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(nodes)];
}
const titleNode = (content: JSONContent) =>
  nodes(content).find((node) => node.attrs?.kind === "title")!;
/** Each entry as its name and the text it prints. */
const shown = (projection: LatexVisualDocument) =>
  titleEntries(titleNode(projection.content)).map(
    (entry) => `${entry.name}:${latexFieldPrintedText(entry.pieces)}`,
  );

/** Applies one typing change to a projection; the change's source, or null when refused. */
function type(
  source: string,
  projection: LatexVisualDocument,
  name: string,
  text: string,
  nth: number,
) {
  const content = structuredClone(projection.content);
  typeInTitleField(titleNode(content), name, text, { nth });
  const change = applyLatexVisualDocumentChange(source, projection, content);
  if (change) expect(applyDocumentSourcePatches(source, change.edit.patches)).toBe(change.source);
  return change;
}

/** One input to a projection's entry: it showed `base`, and kept the runs `same` of it. */
function input(
  source: string,
  projection: LatexVisualDocument,
  name: string,
  nth: number,
  base: string,
  next: string,
  same: readonly (readonly [number, number, number])[],
) {
  const content = structuredClone(projection.content);
  typeInTitleField(titleNode(content), name, next, { nth, edit: { base, same } });
  return applyLatexVisualDocumentChange(source, projection, content);
}

/** The source with the `nth` occurrence of `from` replaced. */
function replaceNth(source: string, from: string, to: string, nth: number) {
  let at = -1;
  for (let count = 0; count <= nth; count++) at = source.indexOf(from, at + 1);
  expect(at, `${from} #${nth}`).toBeGreaterThanOrEqual(0);
  return source.slice(0, at) + to + source.slice(at + from.length);
}

// The affiliation each class declares, where it has one.
const AFFILIATION: Record<string, string | undefined> = {
  amsart: "address",
  "revtex4-2": "affiliation",
  elsarticle: "address",
  acmart: "affiliation",
  llncs: "institute",
  "sn-jnl": "affil",
  beamer: "institute",
};
const CLASSES = [
  "article",
  "amsart",
  "revtex4-2",
  "elsarticle",
  "IEEEtran",
  "acmart",
  "llncs",
  "sn-jnl",
  "beamer",
  "scrartcl",
];
const FORMS = ["single", "repeated", "empty", "preamble and body equal"] as const;

/**
 * A document of `documentClass` declaring `name` in `form`, beside a title or an author, and
 * the place of the declaration the test changes among those of its name.
 */
function sample(documentClass: string, name: string, form: (typeof FORMS)[number]) {
  const declare = (text: string) => `\\${name}{${text}}`;
  const other = name === "title" ? "\\author{Ann}" : "\\title{Paper}";
  const own = {
    single: [other, declare("Bob")],
    repeated: [other, declare("Cy"), declare("Bob")],
    empty: [other, declare("")],
    "preamble and body equal": [other, declare("Bob")],
  }[form];
  const preamble = form === "preamble and body equal" ? declare("Bob") : "";
  const elsevier = documentClass === "elsarticle";
  const body = elsevier
    ? `\\begin{frontmatter}\n${own.join("\n")}\n\\end{frontmatter}\nBody.`
    : `${own.join("\n")}\n\\maketitle\nBody.`;
  const source = `\\documentclass{${documentClass}}\n${preamble ? `${preamble}\n` : ""}\\begin{document}\n${body}\n\\end{document}\n`;
  const nth = form === "repeated" ? 1 : form === "preamble and body equal" ? 1 : 0;
  const text = form === "empty" ? "" : "Bob";
  return {
    source,
    nth,
    text,
    declaration: declare(text),
    other: name === "title" ? "author" : "title",
  };
}

const CASES = CLASSES.flatMap((documentClass) =>
  ["title", "author", "date", AFFILIATION[documentClass]]
    .filter((name): name is string => name !== undefined)
    .flatMap((name) => FORMS.map((form) => [documentClass, name, form] as const)),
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
      const change = type(source, projection, name, typed, nth);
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
      expect(at(projectLatexVisualDocument(undone))).toBe(`${name}:${text}`);
      // Leaving the field after Undo writes nothing.
      const restored = projectLatexVisualDocument(undone);
      expect(
        applyLatexVisualDocumentChange(undone, restored, restored.content)?.edit.patches,
      ).toEqual([]);
      // A second field edited after the first is checked against the bytes the first saved.
      const second = type(change!.source, change!.projection, other, "Other", 0);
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
    const kept = (length: number) => (length ? [[0, 0, length] as const] : []);
    const both = input(source, projection, name, nth, text, `X${text}Y`, text ? [[0, 1, 3]] : []);
    expect(both?.source, "two changes").toBe(write(`X${text}Y`));
    // A space saved at the end, then typing after it: the space is written once.
    const spaced = input(source, projection, name, nth, text, `${text} `, kept(text.length));
    expect(spaced?.source, "a space").toBe(write(`${text} `));
    const typedOn = input(
      spaced!.source,
      spaced!.projection,
      name,
      nth,
      `${text} `,
      `${text} Lee`,
      kept(text.length + 1),
    );
    expect(typedOn?.source, "after the space").toBe(write(`${text} Lee`));
    // Filling a cleared or empty declaration: the same entry again.
    if (form === "empty") return;
    const cleared = type(source, projection, name, "", nth)!;
    const refilled = type(cleared.source, cleared.projection, name, "Bob", nth);
    expect(refilled?.source).toBe(source);
  });
});

// Round 7, decision 2: text typed after a bare command saves, in every class and declaration.
describe("typing after a bare command", () => {
  const SINGLE = CASES.filter(([, , form]) => form === "single");
  it.each(SINGLE)("%s %s", (documentClass, name) => {
    const { source, declaration } = sample(documentClass, name, "single");
    const declared = source.replace(declaration, `\\${name}{A \\LaTeX}`);
    const type = (text: string) => {
      const projection = projectLatexVisualDocument(declared);
      const content = structuredClone(projection.content);
      typeInTitleField(titleNode(content), name, (current) => current + text, { piece: "last" });
      return applyLatexVisualDocumentChange(declared, projection, content)?.source;
    };
    expect(type(" Guide")).toBe(declared.replace("\\LaTeX}", "\\LaTeX{} Guide}"));
    expect(type("X")).toBe(declared.replace("\\LaTeX}", "\\LaTeX{}X}"));
    expect(type(", 2e")).toBe(declared.replace("\\LaTeX}", "\\LaTeX, 2e}"));
  });
});

// Round 7, decision 4: a typed line break is `\\\\` in a title, an author or an address.
describe("typing a line break", () => {
  const SINGLE = CASES.filter(([, name, form]) => form === "single" && name !== "date");
  it.each(SINGLE)("%s %s", (documentClass, name) => {
    const { source, declaration } = sample(documentClass, name, "single");
    const declared = source.replace(declaration, `\\${name}{BobLee}`);
    const projection = projectLatexVisualDocument(declared);
    const content = structuredClone(projection.content);
    typeInTitleField(titleNode(content), name, "Bob\nLee");
    const change = applyLatexVisualDocumentChange(declared, projection, content);
    expect(change?.source).toBe(declared.replace("{BobLee}", "{Bob\\\\Lee}"));
  });
});

describe("the title block's entries", () => {
  const document = (documentClass: string, preamble: string, body: string) =>
    `\\documentclass{${documentClass}}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

  it("draws every title where it is declared and edits each one", () => {
    const source = document(
      "article",
      "",
      "\\title{First}\n\\author{Ann}\n\\title{Second}\n\\maketitle\nBody.",
    );
    const projection = projectLatexVisualDocument(source);
    expect(shown(projection)).toEqual(["title:First", "author:Ann", "title:Second"]);
    expect(type(source, projection, "title", "Early", 0)?.source).toBe(
      source.replace("{First}", "{Early}"),
    );
    expect(type(source, projection, "title", "Late", 1)?.source).toBe(
      source.replace("{Second}", "{Late}"),
    );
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
    expect(type(source, projection, "author", "BobX", 0)?.source).toBe(
      source.replace("{Bob}", "{BobX}"),
    );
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
    expect(type(source, projection, "institute", "College", 0)?.source).toBe(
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
    expect(type(added.source, added.projection, "author", "", 0)?.source).toBe(
      added.source.replace("{Ann}", "{}"),
    );
  });
});
