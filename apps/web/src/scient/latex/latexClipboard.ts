import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import {
  isSupportedLatexInlineCommand,
  latexAuthoredHeadingSource,
  latexVisualMathSource,
  parseLatexVisualDisplayMath,
  parseLatexVisualMathSource,
  parseStructuredMathEnvironment,
  serializeLatexVisualBlock,
  type LatexVisualMathAttributes,
} from "./latexVisualDocument";

/** A copied formula carries its whole source: wrapper arguments, labels and comments. */
export function latexMathNodeSource(
  attributes: Readonly<Record<string, unknown>>,
  display: boolean,
): string {
  return latexVisualMathSource(
    { ...attributes, tex: String(attributes.tex ?? "") } as LatexVisualMathAttributes,
    display,
  );
}

export function latexMathClipboardSource(
  source: string,
): { readonly display: boolean; readonly attributes: LatexVisualMathAttributes } | null {
  const inline = parseLatexVisualMathSource(source, false);
  if (inline) return { display: false, attributes: inline };
  const display = parseLatexVisualDisplayMath(source);
  if (display) return { display: true, attributes: display };
  const structured = parseStructuredMathEnvironment(source);
  return structured ? { display: true, attributes: { tex: structured, wrapper: "bracket" } } : null;
}

/** A box, a declaration group or an exact-source piece: its wrapper or bytes are protected. */
function protectedSource(node: ProseMirrorNode): boolean {
  const name = node.type.name;
  return (
    name === "latexRawBlock" ||
    (name === "latexRichPreview" && ["switch", "spacing"].includes(String(node.attrs.kind))) ||
    (name === "latexScientific" &&
      ["environment", "contentGroup"].includes(String(node.attrs.layout?.kind)))
  );
}

/**
 * Whether the selection holds protected source. Visual never inserts such source, so a Cut
 * of it could not be pasted back and is refused.
 */
export function latexSelectionHoldsProtectedSource(content: Slice): boolean {
  let found = false;
  content.content.descendants((node) => {
    if (protectedSource(node)) found = true;
    return !found;
  });
  return found;
}

export function latexSelectionClipboard(content: Slice): string {
  const fallback = () => content.content.textBetween(0, content.content.size, "\n\n");
  let containsStructuredContent = false;
  content.content.forEach((node, _offset, index) => {
    // A whole code block, algorithm, box or piece copies as its exact source; one cut open
    // at an edge is just text.
    const complete =
      !(index === 0 && content.openStart > 0) &&
      !(index === content.content.childCount - 1 && content.openEnd > 0);
    if (
      complete &&
      ((node.type.name === "latexRichPreview" && node.attrs.sourceMeta?.literal === true) ||
        (node.type.name === "latexScientific" && node.attrs.layout?.kind === "algorithm") ||
        protectedSource(node))
    )
      containsStructuredContent = true;
    if (node.type.name === "latexInlineMath" || node.type.name === "latexDisplayMath")
      containsStructuredContent = true;
    if (
      node.type.name === "latexInlineCommand" &&
      isSupportedLatexInlineCommand(String(node.attrs.name ?? ""))
    )
      containsStructuredContent = true;
    if (node.type.name === "latexRichPreview" && node.attrs.kind === "table")
      containsStructuredContent = true;
    if (node.type.name === "heading" && typeof node.attrs.latexSource === "string")
      containsStructuredContent = true;
    node.descendants((child) => {
      if (child.type.name === "latexInlineMath" || child.type.name === "latexDisplayMath")
        containsStructuredContent = true;
      if (
        child.type.name === "latexInlineCommand" &&
        isSupportedLatexInlineCommand(String(child.attrs.name ?? ""))
      )
        containsStructuredContent = true;
      if (child.type.name === "latexRichPreview" && child.attrs.kind === "table")
        containsStructuredContent = true;
    });
  });
  if (!containsStructuredContent) return fallback();
  const blocks: string[] = [];
  let inline: JSONContent[] = [];
  const flushInline = () => {
    if (!inline.length) return true;
    const serialized = serializeLatexVisualBlock({ type: "paragraph", content: inline });
    inline = [];
    if (serialized === null) return false;
    blocks.push(serialized);
    return true;
  };
  let supported = true;
  content.content.forEach((node) => {
    if (!supported) return;
    if (node.isInline) {
      inline.push(node.toJSON());
      return;
    }
    if (!flushInline()) {
      supported = false;
      return;
    }
    const serialized =
      node.type.name === "heading"
        ? latexAuthoredHeadingSource(node.toJSON())
        : serializeLatexVisualBlock(node.toJSON());
    if (serialized === null) supported = false;
    else blocks.push(serialized);
  });
  if (!supported || !flushInline()) return fallback();
  return blocks.join("\n\n");
}
