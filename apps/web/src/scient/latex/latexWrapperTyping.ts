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

/**
 * Typing that continues where text inside wrappers was deleted or replaced: the caret's place,
 * the wrapper marks that text shared, which the next key gets, and the empty piece the editor
 * made when the deletion emptied a wrapper. It holds until the caret moves.
 */
type WrapperRun = {
  readonly pos: number;
  readonly marks: readonly Mark[];
  readonly made: number | null;
  /** Set by a deletion: whether it emptied a wrapper is read once the document settles. */
  readonly deleted?: true;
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

/** What Backspace (-1) or Delete (1) removes: the selection, or the character beside the caret. */
function keyDeletion(state: EditorState, direction: -1 | 1) {
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return null;
  if (!selection.empty) return { from: selection.from, to: selection.to };
  const $at = selection.$from;
  const node = direction < 0 ? $at.nodeBefore : $at.nodeAfter;
  if (!node?.isText) return null;
  const characters = Array.from(node.text!);
  const size = (direction < 0 ? characters.at(-1)! : characters[0]!).length;
  return direction < 0
    ? { from: $at.pos - size, to: $at.pos }
    : { from: $at.pos, to: $at.pos + size };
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
        const removed = deletion(tr);
        if (removed && state.selection.empty) {
          const marks = emptiedMarks(tr.before, removed.from, removed.to, names);
          return marks ? { pos: state.selection.from, marks, made: null, deleted: true } : null;
        }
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
      if (!run?.deleted) return null;
      // A wrapper the deletion emptied keeps its place as its empty piece, the caret after it.
      const piece = newState.schema.nodeFromJSON(
        latexEmptyWrapperNode(run.marks.map((mark) => mark.toJSON() as { type: string })),
      );
      return newState.tr
        .insert(run.pos, piece)
        .setMeta(key, { pos: run.pos + 1, marks: run.marks, made: run.pos });
    },
    props: {
      // Backspace or Delete that empties a wrapper leaves its piece in the same edit.
      handleKeyDown(view, event) {
        if (event.key !== "Backspace" && event.key !== "Delete") return false;
        if (!view.editable || event.isComposing || event.ctrlKey || event.metaKey || event.altKey)
          return false;
        const { state } = view;
        const range = keyDeletion(state, event.key === "Backspace" ? -1 : 1);
        const marks = range && emptiedMarks(state.doc, range.from, range.to, names);
        if (!range || !marks) return false;
        const piece = state.schema.nodeFromJSON(
          latexEmptyWrapperNode(marks.map((mark) => mark.toJSON() as { type: string })),
        );
        const tr = state.tr.replaceWith(range.from, range.to, piece);
        tr.setSelection(TextSelection.create(tr.doc, range.from + 1));
        view.dispatch(tr.setMeta(key, { pos: range.from + 1, marks, made: range.from }));
        return true;
      },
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
  if (data.getData("text/html").includes("data-pm-slice")) return false;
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
