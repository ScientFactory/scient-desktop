import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  BULLET_LIST_TYPING_PREFIX,
  HEADING_TYPING_PREFIX,
  NUMBERED_LIST_TYPING_PREFIX,
  QUOTE_TYPING_PREFIX,
} from "../writing/typingPrefixes";
import type { LatexParagraphFormat } from "./latexBlockConversion";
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

/**
 * The block a paragraph becomes when `before`, its text up to and including a typed space, is
 * exactly a prefix. Markdown's patterns allow leading and other whitespace; LaTeX takes only the
 * prefix characters and one ordinary space, since anything else is authored text or spacing.
 */
export function latexTypingShortcut(
  before: string,
  documentClass: string,
): LatexTypingShortcut | null {
  if (!/^\S+ $/u.test(before)) return null;
  const heading = HEADING_TYPING_PREFIX.exec(before);
  if (heading) {
    const depth = heading[1]!.length;
    const style =
      depth <= HEADING_SHORTCUT_DEPTH ? latexDocumentHeadingStyles(documentClass)[depth - 1] : null;
    return style ? { kind: "heading", level: style.level } : null;
  }
  if (QUOTE_TYPING_PREFIX.test(before)) return { kind: "quote" };
  if (BULLET_LIST_TYPING_PREFIX.test(before)) return { kind: "list", list: "bulletList" };
  // The digits as typed: `01. ` is not a list starting at 1.
  return NUMBERED_LIST_TYPING_PREFIX.exec(before)?.[1] === "1"
    ? { kind: "list", list: "orderedList" }
    : null;
}

/** The paragraph format a shortcut makes: the Text or Lists menu item's. */
export function latexTypingShortcutFormat(
  shortcut: LatexTypingShortcut,
  unnumbered: boolean,
): LatexParagraphFormat {
  return shortcut.kind === "heading" ? { ...shortcut, unnumbered } : shortcut;
}

/** Marks the conversion made by a typed paragraph prefix, until anything else changes. */
export const latexTypingShortcutKey = new PluginKey<boolean>("latexTypingShortcut");

export interface LatexTypingShortcutHost {
  /** The document class headings follow, or null while the document cannot take a conversion. */
  readonly documentClass: () => string | null;
  /**
   * Publishes the typed prefix, then converts top-level block `index` with only the prefix
   * removed, or leaves the typing as it is. Returns whether the conversion was accepted.
   */
  readonly convert: (index: number, shortcut: LatexTypingShortcut, prefix: string) => boolean;
  /** Undoes the conversion, returning the typed prefix. */
  readonly undo: () => boolean;
}

/**
 * `# `, `- `, `1. ` and `> ` typed at the start of a top-level paragraph. The space is ordinary
 * typing first; the conversion is its own history event, so Backspace or Undo straight after
 * gives the prefix back. A conversion that cannot be written exactly leaves only the typing.
 */
export function latexTypingShortcutPlugin(host: () => LatexTypingShortcutHost | null) {
  return new Plugin<boolean>({
    key: latexTypingShortcutKey,
    state: {
      init: () => false,
      apply: (transaction, armed) =>
        transaction.getMeta(latexTypingShortcutKey) === true ||
        (armed &&
          ((!transaction.docChanged && !transaction.selectionSet) ||
            transaction.getMeta("scientLatexAcceptedProjection") !== undefined)),
    },
    props: {
      handleTextInput: (view, from, to, text) => {
        if (text !== " " || from !== to || view.composing || !view.editable) return false;
        const $caret = view.state.doc.resolve(from);
        const paragraph = $caret.parent;
        if ($caret.depth !== 1 || paragraph.type.name !== "paragraph") return false;
        // The prefix is unformatted text, and the space would not join code or another mark.
        const head = paragraph.firstChild;
        if (
          !head?.isText ||
          head.marks.length ||
          head.nodeSize < $caret.parentOffset ||
          (view.state.storedMarks ?? $caret.marks()).length
        )
          return false;
        const current = host();
        const documentClass = current?.documentClass() ?? null;
        const prefix = `${paragraph.textBetween(0, $caret.parentOffset)}${text}`;
        const shortcut = documentClass === null ? null : latexTypingShortcut(prefix, documentClass);
        if (!current || !shortcut) return false;
        const before = view.state.doc;
        view.dispatch(view.state.tr.insertText(text, from, to));
        if (view.state.doc !== before) current.convert($caret.index(0), shortcut, prefix);
        return true;
      },
      handleKeyDown: (view, event) =>
        event.key === "Backspace" &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        view.state.selection.empty &&
        latexTypingShortcutKey.getState(view.state) === true &&
        (host()?.undo() ?? false),
    },
  });
}
