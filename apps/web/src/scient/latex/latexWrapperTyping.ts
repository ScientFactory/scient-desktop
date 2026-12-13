import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/** Where typing that replaced text inside a wrapper continues, and that wrapper's marks. */
type WrapperRun = { readonly pos: number; readonly marks: readonly Mark[] } | null;

const key = new PluginKey<WrapperRun>("latexWrapperTyping");

/** The wrapper marks every inline node in `from`..`to` carries, in one text block. */
function wrapperMarks(doc: ProseMirrorNode, from: number, to: number, names: readonly string[]) {
  if (from === to || !doc.resolve(from).sameParent(doc.resolve(to))) return [];
  const nodes: ProseMirrorNode[] = [];
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline) nodes.push(node);
    return !node.isInline;
  });
  return (
    nodes[0]?.marks.filter(
      (mark) => names.includes(mark.type.name) && nodes.every((node) => mark.isInSet(node.marks)),
    ) ?? []
  );
}

/** Writes `text` over `from`..`to` inside `marks`; typing at its end stays inside them. */
function replaceInside(
  view: EditorView,
  state: EditorState,
  from: number,
  to: number,
  text: string,
  marks: readonly Mark[],
) {
  const tr = state.tr.insertText(text, from, to);
  for (const mark of marks) tr.addMark(from, from + text.length, mark);
  view.dispatch(tr.setMeta(key, { pos: from + text.length, marks }));
}

/**
 * Text that replaces a selection wholly inside wrappers (colour, background, overlay) stays
 * inside them, and so does the typing that follows until the caret moves. Their marks end at
 * the wrapper's edge, so ordinary typing there would land outside.
 */
export function latexWrapperTypingPlugin(names: readonly string[]) {
  return new Plugin<WrapperRun>({
    key,
    state: {
      init: () => null,
      apply(tr, run, _old, state) {
        const next = tr.getMeta(key) as WrapperRun | undefined;
        if (next !== undefined) return next;
        // Placing the caret again, even where it was, ends the run.
        if (!run || (tr.selectionSet && !tr.docChanged)) return null;
        const pos = tr.mapping.map(run.pos);
        return state.selection.empty && state.selection.from === pos ? { ...run, pos } : null;
      },
    },
    props: {
      handleTextInput(view, from, to, text) {
        if (!view.editable) return false;
        const { state } = view;
        const run = key.getState(state);
        if (from === to && run?.pos === from) {
          const before = state.doc.resolve(from).nodeBefore;
          if (!before || !run.marks.every((mark) => mark.isInSet(before.marks))) return false;
          replaceInside(view, state, from, to, text, run.marks);
          return true;
        }
        const marks = wrapperMarks(state.doc, from, to, names);
        if (!marks.length) return false;
        replaceInside(view, state, from, to, text, marks);
        return true;
      },
    },
  });
}

/** Pastes one line of plain text from another app over a selection inside wrappers, in them. */
export function pasteInsideLatexWrapper(
  view: EditorView,
  event: ClipboardEvent,
  names: readonly string[],
) {
  const data = event.clipboardData;
  if (!data || data.getData("application/x-latex")) return false;
  if (data.getData("text/html").includes("data-pm-slice")) return false;
  const text = data.getData("text/plain");
  if (!text || /[\r\n]/u.test(text)) return false;
  const { state } = view;
  const { from, to } = state.selection;
  const marks = wrapperMarks(state.doc, from, to, names);
  if (!marks.length) return false;
  event.preventDefault();
  replaceInside(view, state, from, to, text, marks);
  return true;
}
