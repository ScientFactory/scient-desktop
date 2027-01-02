import type { InkBlock, InkNode } from "@scientfactory/scientex/display";

/** Text a reader sees as continuous, with the editable fields inside it. */
export interface SearchText {
  readonly text: string;
  readonly fields: readonly { readonly field: number; readonly at: number; readonly end: number }[];
}

/** A space the page adds: a wrapped source line, a tie, a thin space or a line break. */
export const GENERATED_SPACE = "\n";

const inline: ReadonlySet<string> = new Set([
  "bold",
  "italic",
  "underline",
  "code",
  "strike",
  "superscript",
  "subscript",
  "sans",
  "serif",
  "link",
  "procedureName",
]);
const nodeKinds: ReadonlySet<unknown> = new Set<InkNode["kind"]>([
  "run",
  "symbol",
  "row",
  "grid",
  "frac",
  "root",
  "script",
  "block",
]);
const isNode = (value: object): value is InkNode => "kind" in value && nodeKinds.has(value.kind);

// Paragraphs of a list item arrive as neighbouring rows without any styling.
const isPlainRow = (node?: InkNode) =>
  node?.kind === "row" && !node.presentation && !node.color && node.scale === undefined;

/**
 * Styles, wrapped lines and accents split one sentence into many fields. Join
 * those, and stop at anything that is not continuous prose: formulas, references,
 * protected source, notes, cells, list items and paragraphs.
 */
export function searchTexts(block: InkBlock): SearchText[] {
  if (!block.fields.length) return [];
  if (block.fields.length === 1 && block.paragraph) {
    const { text } = block.fields[0]!;
    return [{ text, fields: [{ field: 0, at: 0, end: text.length }] }];
  }
  const { fields: source, ...content } = block;
  const texts: SearchText[] = [];
  const byOffset = new Map(source.map((field, index) => [field.from, index]));
  const seen = new Set<number>();
  let text = "";
  let fields: { field: number; at: number; end: number }[] = [];

  function close() {
    if (fields.length) texts.push({ text, fields });
    text = "";
    fields = [];
  }
  function add(field: number) {
    seen.add(field);
    const value = source[field]!.text;
    if (!value) return;
    fields.push({ field, at: text.length, end: text.length + value.length });
    text += value;
  }
  function walk(node: InkNode, lines: boolean) {
    if (node.kind === "run") {
      const field = byOffset.get(node.from);
      // Columns also keep their nodes in the block's tree. Use each field once.
      const owned = field !== undefined && !seen.has(field) && source[field]!.text === node.text;
      if (node.math || !owned) close();
      if (owned) add(field);
      if (node.math) close();
    } else if (node.kind === "symbol") {
      const paragraph = node.text.includes("\n") && node.text !== "\n";
      if (!node.prose || node.reference || node.chip || paragraph) close();
      else text += /^\s+$/u.test(node.text) ? GENERATED_SPACE : node.text;
    } else if (node.kind === "row") {
      const joined = !node.presentation || inline.has(node.presentation);
      const apart = lines || node.presentation === "list" || node.presentation === "orderedList";
      if (!joined) close();
      let previous: InkNode | undefined;
      for (const item of node.items) {
        if (apart || (isPlainRow(previous) && isPlainRow(item))) close();
        walk(item, false);
        previous = item;
      }
      visit(node.annotation, false);
      if (!joined) close();
    } else if (node.kind === "block") {
      visit(node.block, !!node.block.listing);
    } else {
      // The cells or arguments of a formula or table.
      visit(Object.values(node), false);
    }
  }
  // Captions, boxes, slides and the like keep their nodes under their own keys.
  // Each one found this way is a text of its own.
  function visit(value: unknown, lines: boolean) {
    if (!value || typeof value !== "object") return;
    if (isNode(value)) {
      close();
      walk(value, lines);
      close();
    } else for (const part of Object.values(value)) visit(part, lines);
  }

  visit(content, !!block.listing);
  // Text the page shows without a node, such as an edited title line.
  for (let field = 0; field < source.length; field++) {
    if (seen.has(field)) continue;
    add(field);
    close();
  }
  return texts;
}
