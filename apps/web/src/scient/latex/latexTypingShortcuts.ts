import {
  BULLET_LIST_TYPING_PREFIX,
  HEADING_TYPING_PREFIX,
  NUMBERED_LIST_TYPING_PREFIX,
  QUOTE_TYPING_PREFIX,
} from "../writing/typingPrefixes";
import { LATEX_HEADING_STYLES } from "./latexVisualDocument";

/** The heading levels the Text menu offers for a document class, in menu order. Part is separate. */
export function latexDocumentHeadingStyles(documentClass: string) {
  return LATEX_HEADING_STYLES.filter(
    (style) =>
      style.command !== "chapter" ||
      /^(?:report|book|memoir|scrreprt|scrbook)$/u.test(documentClass),
  );
}

export type LatexTypingShortcut =
  | { readonly kind: "heading"; readonly level: number }
  | { readonly kind: "quote" }
  | { readonly kind: "list"; readonly list: "bulletList" | "orderedList" };

// `#` to `###` follow the first three menu levels. A deeper prefix, or a list that would not
// start at 1, stays literal text: LaTeX has no direct equivalent the menu would produce.
const HEADING_SHORTCUT_DEPTH = 3;

/** The block a paragraph becomes when `typed` completes `before` at the paragraph's start. */
export function latexTypingShortcut(
  before: string,
  documentClass: string,
): LatexTypingShortcut | null {
  const heading = HEADING_TYPING_PREFIX.exec(before);
  if (heading) {
    const depth = heading[1]!.length;
    const style =
      depth <= HEADING_SHORTCUT_DEPTH ? latexDocumentHeadingStyles(documentClass)[depth - 1] : null;
    return style ? { kind: "heading", level: style.level } : null;
  }
  if (QUOTE_TYPING_PREFIX.test(before)) return { kind: "quote" };
  if (BULLET_LIST_TYPING_PREFIX.test(before)) return { kind: "list", list: "bulletList" };
  const numbered = NUMBERED_LIST_TYPING_PREFIX.exec(before);
  return numbered && Number(numbered[1]) === 1 ? { kind: "list", list: "orderedList" } : null;
}
