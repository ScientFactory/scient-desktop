import { attributeOf } from "./props.ts";
import { paragraphsIn } from "./read.ts";
import { isParagraph, isText, type WordElement, type WordNode, type WordPackage } from "./tree.ts";

/** Everything in some paragraphs, by their ids. Null for one that is gone. */
export type ParagraphMarks = ReadonlyMap<string, string | null>;

function paragraphs(pkg: WordPackage): Map<string, WordElement> {
  const found = new Map<string, WordElement>();
  const walk = (node: WordNode) => {
    if (isText(node)) return;
    if (isParagraph(node)) found.set(attributeOf(node, "paraId") ?? node.id, node);
    for (const each of node.children) walk(each);
  };
  for (const { root } of pkg.parts.values()) walk(root as unknown as WordNode);
  return found;
}
/** The engine's own ids say nothing about the document, nor do marks of how it is written down. */
export const markOf = (node: WordElement | undefined) =>
  node === undefined
    ? null
    : JSON.stringify(node, (key, value: unknown) =>
        key === "id"
          ? undefined
          : key === "attributes"
            ? (value as WordElement["attributes"]).filter(
                ({ kind, localName }) => kind !== "xmlSpace" && localName !== "textId",
              )
            : value,
      );

/** What a step from one state to the next left in the paragraphs it changed. */
export function marksBetween(before: WordPackage, after: WordPackage): ParagraphMarks {
  const marks = new Map<string, string | null>();
  if (before === after) return marks;
  const [was, is] = [paragraphs(before), paragraphs(after)];
  for (const [id, node] of is)
    if (was.get(id) !== node && markOf(was.get(id)) !== markOf(node)) marks.set(id, markOf(node));
  for (const id of was.keys()) if (!is.has(id)) marks.set(id, null);
  return marks;
}

/** Those that are not like that any more, with their text now, or null when they are gone. */
export function changedSince(marks: ParagraphMarks, pkg: WordPackage) {
  const is = paragraphs(pkg);
  const other = [...marks].filter(([id, mark]) => markOf(is.get(id)) !== mark);
  if (other.length === 0) return [];
  const texts = new Map(paragraphsIn(pkg).map(({ id, text }) => [id, text]));
  return other.map(([id]) => ({ id, text: texts.get(id) ?? null }));
}
