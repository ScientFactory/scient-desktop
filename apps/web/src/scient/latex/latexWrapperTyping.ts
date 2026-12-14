import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { isLatexEmptyWrapper, latexEmptyWrapperNode } from "./latexBeamer";
import { latexVisualCopyHtml } from "./latexPasteAdmission";

/**
 * Typing that continues where text inside wrappers was deleted or replaced: the caret's place,
 * the wrapper marks that text shared, which the next key gets, and the empty piece the editor
 * made when the deletion emptied a wrapper. It holds until the caret moves.
 */
type WrapperRun = {
  readonly pos: number;
  readonly marks: readonly Mark[];
  readonly made: number | null;
} | null;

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

/** Whether some inline node in `from`..`to` carries one of the wrapper marks `names`. */
function touchesWrapper(doc: ProseMirrorNode, from: number, to: number, names: readonly string[]) {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline && node.marks.some((mark) => names.includes(mark.type.name))) found = true;
    return !found && !node.isInline;
  });
  return found;
}

/**
 * The marks of the piece a deletion of `from`..`to` leaves when it empties a wrapper: every mark
 * the deleted text shares, when no neighbour carries one of its wrappers. Null otherwise.
 */
function emptiedMarks(doc: ProseMirrorNode, from: number, to: number, names: readonly string[]) {
  const wrappers = wrapperMarks(doc, from, to, names);
  const nodes: ProseMirrorNode[] = [];
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline) nodes.push(node);
    return !node.isInline;
  });
  // Deleting only empty pieces removes the wrapper itself.
  if (nodes.every((node) => isLatexEmptyWrapper(node))) return null;
  const beside = [doc.resolve(from).nodeBefore, doc.resolve(to).nodeAfter];
  if (!wrappers.some((mark) => !beside.some((node) => node && mark.isInSet(node.marks))))
    return null;
  return nodes[0]!.marks.filter((mark) => nodes.every((node) => mark.isInSet(node.marks)));
}

/** The range one pure deletion removed, in the document before it; null for any other change. */
function deletion(tr: Transaction): { from: number; to: number } | null {
  const empty = (step: unknown) => step instanceof ReplaceStep && step.slice.size === 0;
  const [step, ...others] = tr.steps.filter(
    (one) => !(empty(one) && (one as ReplaceStep).from === (one as ReplaceStep).to),
  );
  return step instanceof ReplaceStep && !others.length && empty(step)
    ? { from: step.from, to: step.to }
    : null;
}

/** Where the piece made at `made` before `transactions` stands after them; null once gone. */
function mappedThrough(made: number, transactions: readonly Transaction[]): number | null {
  let at: number | null = made;
  for (const tr of transactions) {
    if (at === null) return null;
    const mapped = tr.mapping.mapResult(at, 1);
    at = mapped.deleted ? null : mapped.pos;
  }
  return at;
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
  view.dispatch(tr.setMeta(key, { pos: from + text.length, marks, made: null }));
}

/**
 * Whether the piece at `at` is an empty wrapper whose bytes alone can go: alone in its paragraph,
 * removing it would leave an empty paragraph, which no narrow patch writes, so it stays.
 */
function removable(doc: ProseMirrorNode, at: number) {
  const node = doc.nodeAt(at);
  return !!node && isLatexEmptyWrapper(node) && doc.resolve(at).parent.childCount > 1;
}

/** Types `text` over `from`..`to` where a wrapper decides its place; false leaves it to the editor. */
function typeText(
  view: EditorView,
  from: number,
  to: number,
  text: string,
  names: readonly string[],
) {
  if (!view.editable) return false;
  const { state } = view;
  const run = key.getState(state);
  if (from === to && run?.pos === from) {
    const piece = run.made === null ? null : state.doc.nodeAt(run.made);
    // Typing into the wrapper the deletion emptied replaces its piece.
    const start = piece && isLatexEmptyWrapper(piece) ? run.made! : from;
    replaceInside(view, state, start, to, text, run.marks);
    return true;
  }
  if (from === to) return false;
  const marks = wrapperMarks(state.doc, from, to, names);
  if (marks.length) {
    replaceInside(view, state, from, to, text, marks);
    return true;
  }
  if (!touchesWrapper(state.doc, from, to, names)) return false;
  // Across a wrapper's edge: the selection deleted, then the key typed as after that deletion,
  // so the wrapper keeps its text outside the selection.
  view.dispatch(state.tr.delete(from, to).insertText(text, from).setMeta(key, null));
  return true;
}

/**
 * A wrapper (colour, background, overlay) keeps its place while its text is retyped or deleted:
 * a deletion that empties it leaves its empty piece, a key typed there goes in it until the
 * caret moves, and the editor removes the piece it made if the caret leaves it still empty.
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
        const made = run.made === null ? null : mappedThrough(run.made, [tr]);
        return state.selection.empty && state.selection.from === pos ? { ...run, pos, made } : null;
      },
    },
    appendTransaction(transactions, oldState, newState) {
      const run = key.getState(newState);
      const before = key.getState(oldState);
      // The caret left a wrapper the editor emptied, still empty: its piece goes too.
      if (before?.made != null && run?.made == null) {
        const at = mappedThrough(before.made, transactions);
        return at !== null && removable(newState.doc, at)
          ? newState.tr.delete(at, at + 1).setMeta(key, null)
          : null;
      }
      return null;
    },
    // Any deletion that empties a wrapper (a key, a word, a cut) leaves its piece in the same
    // edit, the caret after it: the source keeps the empty command, and typing goes into it.
    filterTransaction(tr) {
      const removed = tr.getMeta(key) === undefined ? deletion(tr) : null;
      const marks = removed && emptiedMarks(tr.before, removed.from, removed.to, names);
      if (!removed || !marks) return true;
      const piece = tr.doc.type.schema.nodeFromJSON(
        latexEmptyWrapperNode(marks.map((mark) => mark.toJSON() as { type: string })),
      );
      tr.insert(removed.from, piece).setSelection(TextSelection.create(tr.doc, removed.from + 1));
      tr.setMeta(key, { pos: removed.from + 1, marks, made: removed.from });
      return true;
    },
    props: {
      handleTextInput: (view, from, to, text) => typeText(view, from, to, text, names),
      handleDOMEvents: {
        // A key is typed here before the browser edits the page, which would lose the marks.
        beforeinput(view, event) {
          if (event.inputType !== "insertText" || event.isComposing || !event.data) return false;
          const { from, to } = view.state.selection;
          if (!typeText(view, from, to, event.data, names)) return false;
          event.preventDefault();
          return true;
        },
        // Focus leaving a wrapper the editor emptied removes its piece.
        blur(view) {
          const run = key.getState(view.state);
          if (run?.made != null && removable(view.state.doc, run.made))
            view.dispatch(view.state.tr.delete(run.made, run.made + 1).setMeta(key, null));
          return false;
        },
      },
    },
  });
}

/**
 * Pastes plain text from another app over a selection inside wrappers, in them. A trailing line
 * ending of the copied text is not content; a line break inside it would split the wrapper,
 * so that paste is refused.
 */
export function pasteInsideLatexWrapper(
  view: EditorView,
  event: ClipboardEvent,
  names: readonly string[],
) {
  const data = event.clipboardData;
  if (!data || data.getData("application/x-latex")) return false;
  if (latexVisualCopyHtml(data.getData("text/html"))) return false;
  const copied = data.getData("text/plain");
  if (!copied) return false;
  const { state } = view;
  const { from, to } = state.selection;
  const marks = wrapperMarks(state.doc, from, to, names);
  if (!marks.length) return false;
  event.preventDefault();
  const text = copied.replace(/\r?\n$|\r$/u, "");
  if (!text || /[\r\n]/u.test(text)) return true;
  replaceInside(view, state, from, to, text, marks);
  return true;
}
