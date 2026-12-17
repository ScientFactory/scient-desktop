import type { EditorState } from "@tiptap/pm/state";

// Text here is not inside another command's argument: a list item or quote is an environment.
const TOP_LEVEL_TEXT = new Set([
  "doc",
  "paragraph",
  "bulletList",
  "orderedList",
  "listItem",
  "blockquote",
]);

/**
 * Whether `\url{address}` at the selection reads the address as typed. url and hyperref take
 * `%` and `#` as address characters only outside any other argument or style.
 */
export function latexUrlAddressFits(state: EditorState, address: string): boolean {
  if (!address || /[\\{}\s]/u.test(address)) return false;
  if (!/[%#]/u.test(address)) return true;
  const { $from } = state.selection;
  if ((state.storedMarks ?? $from.marks()).length) return false;
  for (let depth = $from.depth; depth >= 0; depth--)
    if (!TOP_LEVEL_TEXT.has($from.node(depth).type.name)) return false;
  return true;
}
