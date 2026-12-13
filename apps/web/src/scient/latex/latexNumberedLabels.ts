import type { JSONContent } from "@tiptap/core";
import { latexLabelInventory } from "./latexLabelAuthoring";
import type { LatexVisualDocument } from "./latexVisualDocument";

type Numbering = "heading" | "item";
const numbered = new WeakMap<LatexVisualDocument, ReadonlyMap<string, Numbering>>();

const isLabel = (node: JSONContent) =>
  node.type === "latexInlineCommand" && node.attrs?.name === "label";

/**
 * Each label a heading or a numbered item gives its number, by key: one inside the heading or
 * the numbered list, or one standing alone right after a heading.
 */
function numberedLabels(projection: LatexVisualDocument): ReadonlyMap<string, Numbering> {
  const cached = numbered.get(projection);
  if (cached) return cached;
  const { source, blocks } = projection;
  const result = new Map<string, Numbering>();
  for (const target of latexLabelInventory(source).targets) {
    const index = blocks.findIndex((block) => block.from <= target.from && target.to <= block.to);
    const block = blocks[index];
    const previous = blocks[index - 1];
    if (block?.node.type === "heading") result.set(target.key, "heading");
    else if (block?.node.type === "orderedList") result.set(target.key, "item");
    else if (
      block?.node.type === "paragraph" &&
      previous?.node.type === "heading" &&
      !source.slice(previous.to, block.from).trim() &&
      (block.node.content ?? []).every(
        (node) => isLabel(node) || (node.type === "text" && !node.text?.trim()),
      )
    )
      result.set(target.key, "heading");
  }
  numbered.set(projection, result);
  return result;
}

/**
 * Whether `after` keeps a label of `before` but no longer in the heading or numbered item that
 * numbered it, while a reference may print that number: one in this file, or any when other
 * files of the project can hold one.
 */
export function latexStrandsReferencedLabel(
  before: LatexVisualDocument,
  after: LatexVisualDocument,
): boolean {
  const was = numberedLabels(before);
  if (!was.size) return false;
  const referenced = referencedLabels(before.source);
  const now = numberedLabels(after);
  const kept = new Set(latexLabelInventory(after.source).targets.map((target) => target.key));
  return [...was].some(
    ([key, numbering]) => kept.has(key) && now.get(key) !== numbering && referenced(key),
  );
}

/** Inline content without its labels, as the text around them reads. */
export function latexWithoutLabels(content: readonly JSONContent[]): JSONContent[] {
  return content.filter((node) => !isLabel(node));
}

/** Whether top-level block `index` numbers a label that a reference may print. */
export function latexNumbersReferencedLabel(
  projection: LatexVisualDocument,
  index: number,
): boolean {
  const block = projection.blocks[index];
  if (!block) return false;
  const numbered = numberedLabels(projection);
  const referenced = referencedLabels(projection.source);
  return latexLabelInventory(projection.source).targets.some(
    (target) =>
      block.from <= target.from &&
      target.to <= block.to &&
      numbered.has(target.key) &&
      referenced(target.key),
  );
}

/** Whether a reference may print a label's number: one in `source`, or any when other files of
 * its project can hold one. */
function referencedLabels(source: string): (key: string) => boolean {
  const { targets, incomplete } = latexLabelInventory(source);
  if (incomplete || !/\\begin\s*\{document\}/u.test(source)) return () => true;
  const used = new Set(targets.flatMap((target) => (target.uses ? [target.key] : [])));
  return (key) => used.has(key);
}
