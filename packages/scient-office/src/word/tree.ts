import type { OoxmlNode, OoxmlPackage } from "@docx-editor.dev/core/store";

/**
 * The engine's document tree, seen loosely. Its own types split every Word element into a separate
 * kind; sharing treats them all alike.
 */
export interface WordText {
  readonly id: string;
  readonly kind: "textValue";
  readonly value: string;
}
export interface WordAttribute {
  readonly kind: string;
  readonly namespaceUri: string;
  readonly localName: string;
  readonly prefix?: string;
  readonly value: string;
}
export interface WordShell {
  readonly kind: string;
  readonly namespaceUri: string;
  readonly localName: string;
  readonly prefix?: string | undefined;
  readonly namespaceBindings: ReadonlyArray<{
    readonly prefix: string;
    readonly namespaceUri: string;
  }>;
  readonly attributes: ReadonlyArray<WordAttribute>;
}
export interface WordElement extends WordShell {
  readonly id: string;
  readonly children: ReadonlyArray<WordNode>;
}
export type WordNode = WordText | WordElement;
export type WordPackage = OoxmlPackage;

export const isText = (node: WordNode): node is WordText => node.kind === "textValue";
export const toEngine = (node: WordNode) => node as unknown as OoxmlNode;
export const fromEngine = (node: unknown) => node as WordElement;

export const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const XML = "http://www.w3.org/XML/1998/namespace";

/** A plain Word element, with the prefix the document around it uses. */
export const wordShell = (kind: string, localName: string, beside?: WordShell): WordShell => ({
  kind,
  namespaceUri: beside?.namespaceUri ?? WORD,
  localName,
  ...(beside === undefined ? { prefix: "w" } : "prefix" in beside ? { prefix: beside.prefix } : {}),
  namespaceBindings: [],
  attributes: [],
});
export const KEEP_SPACES: WordAttribute = {
  kind: "xmlSpace",
  namespaceUri: XML,
  localName: "space",
  prefix: "xml",
  value: "preserve",
};

/** An element without its id and children: what stays the same in every copy. */
export function shellOf(node: WordElement): WordShell {
  const { kind, namespaceUri, localName, prefix, namespaceBindings, attributes } = node;
  return {
    kind,
    namespaceUri,
    localName,
    ...(prefix === undefined ? {} : { prefix }),
    namespaceBindings,
    attributes,
  };
}

/** Lists whose entries are independent: two people may each add one. */
const LISTS = new Set([
  "comments",
  "commentsEx",
  "commentsIds",
  "footnotes",
  "endnotes",
  "numbering",
  "styles",
  "people",
  "tblGrid",
]);
/** Children there is one of, which belong to their holder and not to its content. */
const LEADING: Record<string, ReadonlyArray<string>> = {
  p: ["pPr"],
  tbl: ["tblPr", "tblGrid"],
  tr: ["tblPrEx", "trPr"],
  tc: ["tcPr"],
};
const TRAILING: Record<string, ReadonlyArray<string>> = { body: ["sectPr"] };
const NONE: ReadonlyArray<string> = [];
export const leadingOf = (localName: string) => LEADING[localName] ?? NONE;
export const trailingOf = (localName: string) => TRAILING[localName] ?? NONE;

/** An element's own text form: a string, a reference to a story, or a shell and its children. */
export type Packed = string | { readonly s: string } | readonly [WordShell, ...Packed[]];

export const isParagraph = (node: WordNode) => node.kind === "paragraph";
const isBlock = (node: WordNode) => node.kind === "paragraph" || node.kind === "table";
/** What holds paragraphs even while all of them are deleted. */
export const HOLDS_PARAGRAPHS = new Set([
  "body",
  "tc",
  "hdr",
  "ftr",
  "footnote",
  "endnote",
  "comment",
  "txbxContent",
]);
const stories = new WeakMap<WordElement, boolean>();

/**
 * A story is shared as one sequence. The body, a cell, a note or a comment is a sequence of
 * paragraphs; a table of rows; a row of cells; a list of its entries.
 */
export function isStory(node: WordNode): boolean {
  if (isText(node) || node.kind === "paragraph") return false;
  let known = stories.get(node);
  if (known === undefined) {
    known =
      node.kind === "table" ||
      node.kind === "tableRow" ||
      HOLDS_PARAGRAPHS.has(node.localName) ||
      node.localName === "document" ||
      LISTS.has(node.localName) ||
      node.children.some(isBlock);
    stories.set(node, known);
  }
  return known;
}

/** The stories a packed node refers to. */
export function storiesIn(packed: Packed | undefined): string[] {
  if (packed === undefined || typeof packed === "string") return [];
  if ("s" in packed) return [packed.s];
  return (packed.slice(1) as Packed[]).flatMap(storiesIn);
}

/** The node with this id, wherever it is. */
export function nodeIn(pkg: WordPackage, id: string): WordNode | null {
  const find = (node: WordNode): WordNode | null => {
    if (node.id === id) return node;
    if (isText(node)) return null;
    for (const child of node.children) {
      const found = find(child);
      if (found !== null) return found;
    }
    return null;
  };
  for (const { root } of pkg.parts.values()) {
    const found = find(root as unknown as WordNode);
    if (found !== null) return found;
  }
  return null;
}
