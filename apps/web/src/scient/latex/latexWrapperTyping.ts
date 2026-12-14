import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { isLatexEmptyWrapper, latexEmptyWrapperNode, latexInnermostWrapper } from "./latexBeamer";
import { latexVisualCopyHtml } from "./latexPasteAdmission";

/**
 * Typing that continues where text inside wrappers was deleted or replaced: where it began, the
 * caret's place, the wrapper marks that text shared, which the next key gets, and the empty
 * piece the editor made when the deletion emptied a wrapper. It holds until the caret moves.
 */
type WrapperRun = {
  readonly start: number;
  readonly pos: number;
  readonly marks: readonly Mark[];
  readonly made: number | null;
} | null;

const key = new PluginKey<WrapperRun>("latexWrapperTyping");

/** Set on an edit across a wrapper's edge or that empties one: it is checked before it shows. */
export const LATEX_WRAPPER_EDIT = "latexWrapperEdit";

/** The inline nodes in `from`..`to`, when both are in one text block. */
function inlineNodes(doc: ProseMirrorNode, from: number, to: number) {
  const nodes: ProseMirrorNode[] = [];
  if (from < to && doc.resolve(from).sameParent(doc.resolve(to)))
    doc.nodesBetween(from, to, (node) => {
      if (node.isInline) nodes.push(node);
      return !node.isInline;
    });
  return nodes;
}

/** The marks every node in `nodes` carries; with `names`, only those wrapper marks. */
function sharedMarks(nodes: readonly ProseMirrorNode[], names?: readonly string[]) {
  return (
    nodes[0]?.marks.filter(
      (mark) =>
        (!names || names.includes(mark.type.name)) &&
        nodes.every((node) => mark.isInSet(node.marks)),
    ) ?? []
  );
}

const wrapperCount = (node: ProseMirrorNode | null | undefined, names: readonly string[]) =>
  node?.marks.filter((mark) => names.includes(mark.type.name)).length ?? 0;

/** The marks a key gets at a place, with `added`. */
function withMarks(marks: readonly Mark[], added: readonly Mark[]) {
  let set = marks;
  for (const mark of added) set = mark.addToSet(set);
  return set;
}

/** Whether a wrapper stands in `from`..`to`, or beside it. */
function nearWrapper(doc: ProseMirrorNode, from: number, to: number, names: readonly string[]) {
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  const nodes = [...inlineNodes(doc, from, to), $from.nodeBefore, $to.nodeAfter];
  return nodes.some((node) => wrapperCount(node, names) > 0);
}

/**
 * What deleting `from`..`to` leaves of its wrappers: those the deleted text shared, which the
 * next key continues, and the empty piece of the innermost one it emptied, null when it
 * emptied none. Deleting only empty pieces removes their wrappers.
 */
function deletedWrappers(doc: ProseMirrorNode, from: number, to: number, names: readonly string[]) {
  const nodes = inlineNodes(doc, from, to);
  const wrappers = sharedMarks(nodes, names);
  const beside = [doc.resolve(from).nodeBefore, doc.resolve(to).nodeAfter];
  const emptied = nodes.every((node) => isLatexEmptyWrapper(node))
    ? []
    : wrappers.filter((mark) => !beside.some((node) => node && mark.isInSet(node.marks)));
  const inner = latexInnermostWrapper(
    emptied.map((mark) => ({ type: mark.type.name, mark })),
  )?.mark;
  const crossed = nodes.some((node) => wrapperCount(node, names) !== wrappers.length);
  if (!inner) return { wrappers, piece: null, crossed };
  const json = (mark: Mark) => mark.toJSON() as { type: string };
  const others = sharedMarks(nodes).filter((mark) => mark !== inner);
  const piece = doc.type.schema.nodeFromJSON(latexEmptyWrapperNode(json(inner), others.map(json)));
  return { wrappers, piece, crossed };
}

/**
 * After `tr` deleted what stood at `from`..`to` in `before`, puts the piece of a wrapper it
 * emptied where it stood, the caret after it. Returns the run the next key continues.
 */
function leaveWrappers(
  tr: Transaction,
  before: ProseMirrorNode,
  from: number,
  to: number,
  names: readonly string[],
): WrapperRun {
  const { wrappers, piece, crossed } = deletedWrappers(before, from, to, names);
  const at = tr.mapping.map(from);
  if (crossed || piece) tr.setMeta(LATEX_WRAPPER_EDIT, true);
  if (!piece) return wrappers.length ? { start: at, pos: at, marks: wrappers, made: null } : null;
  tr.insert(at, piece).setSelection(TextSelection.create(tr.doc, at + 1));
  return { start: at + 1, pos: at + 1, marks: wrappers, made: at };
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

/** Whether the node at `at` is an empty wrapper's piece. */
function pieceAt(doc: ProseMirrorNode, at: number | null): at is number {
  const node = at === null ? null : doc.nodeAt(at);
  return !!node && isLatexEmptyWrapper(node);
}

/** Whether text in all the wrappers of the piece at `at` now stands right after it. */
function filled(doc: ProseMirrorNode, at: number) {
  const after = doc.resolve(at + 1).nodeAfter;
  const marks = doc.nodeAt(at)?.marks ?? [];
  return !!after?.isText && marks.every((mark) => mark.isInSet(after.marks));
}

/**
 * Enters `text` over `from`..`to` as that range deleted (Backspace) and then the text typed at
 * the caret that leaves: it gets the marks a key gets there and the wrapper marks the deleted
 * text shared, filling a wrapper the deletion emptied. Keys, a plain paste and a drop all use
 * it. False when no wrapper is near: the editor enters the text its own way.
 */
function enterText(
  view: EditorView,
  from: number,
  to: number,
  text: string,
  names: readonly string[],
) {
  if (!view.editable || view.composing) return false;
  const { state } = view;
  const current = key.getState(state);
  const continued = from === to && current?.pos === from ? current : null;
  if (!continued && !nearWrapper(state.doc, from, to, names)) return false;
  const tr = state.tr;
  if (from < to) tr.delete(from, to);
  const run = from < to ? leaveWrappers(tr, state.doc, from, to, names) : continued;
  const at = run?.pos ?? tr.mapping.map(from);
  const marks = withMarks(tr.doc.resolve(at).marks(), run?.marks ?? []);
  tr.insert(at, state.schema.text(text, marks));
  let [start, end] = [run?.start ?? at, at + text.length];
  if (run?.made != null && pieceAt(tr.doc, run.made) && filled(tr.doc, run.made)) {
    tr.delete(run.made, run.made + 1);
    [start, end] = [start - 1, end - 1];
  }
  const next = run?.marks.length ? { start, pos: end, marks: run.marks, made: null } : null;
  tr.setSelection(TextSelection.create(tr.doc, end)).setMeta(key, next);
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * A wrapper (colour, background, overlay) keeps its place while its text is retyped or deleted:
 * a deletion that empties it leaves its empty piece, text entered there goes in it, and the
 * piece the editor made goes when the caret or focus leaves it still empty, in the same undo.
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
        const [start, pos] = [tr.mapping.map(run.start, -1), tr.mapping.map(run.pos)];
        const made = run.made === null ? null : mappedThrough(run.made, [tr]);
        return state.selection.empty && state.selection.from === pos
          ? { ...run, start, pos, made }
          : null;
      },
    },
    appendTransaction(transactions, oldState, newState) {
      const run = key.getState(newState);
      const before = key.getState(oldState);
      // The caret left a wrapper the editor emptied, still empty: exactly its command goes.
      if (before?.made == null || run?.made != null) return null;
      const at = mappedThrough(before.made, transactions);
      return pieceAt(newState.doc, at) ? newState.tr.delete(at, at + 1).setMeta(key, null) : null;
    },
    filterTransaction(tr, state) {
      if (!tr.docChanged || tr.getMeta(key) !== undefined || tr.getMeta("history$")) return true;
      if (tr.getMeta("addToHistory") === false) return true;
      // Any deletion near a wrapper (a key, a word, a cut) leaves what deleting it as text would.
      const removed = deletion(tr);
      if (removed && nearWrapper(tr.before, removed.from, removed.to, names)) {
        tr.setMeta(key, leaveWrappers(tr, tr.before, removed.from, removed.to, names));
        return true;
      }
      // Text the page rewrote in what was typed there (an input method does) keeps its wrappers.
      const run = key.getState(state);
      const [step, ...others] = tr.steps;
      if (
        run?.marks.length &&
        !others.length &&
        step instanceof ReplaceStep &&
        step.from >= run.start &&
        step.to <= run.pos &&
        step.slice.content.childCount &&
        step.slice.content.content.every((node) => node.isText)
      )
        for (const mark of run.marks) tr.addMark(step.from, step.from + step.slice.size, mark);
      // Text composed after a piece the editor made fills its wrapper: the piece goes with it.
      const made = run?.made;
      const at = made == null ? null : mappedThrough(made, [tr]);
      if (pieceAt(tr.doc, at) && filled(tr.doc, at)) tr.delete(at, at + 1);
      return true;
    },
    props: {
      handleTextInput: (view, from, to, text) => enterText(view, from, to, text, names),
      handleDrop(view, event, _slice, moved) {
        const data = event.dataTransfer;
        const text = !moved && data && !data.files.length ? foreignText(data) : null;
        const place = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (!place || !text || /[\r\n]/u.test(text)) return false;
        if (!enterText(view, place.pos, place.pos, text, names)) return false;
        event.preventDefault();
        return true;
      },
      handleDOMEvents: {
        // A key is typed here before the browser edits the page, which would lose the marks.
        beforeinput(view, event) {
          if (event.inputType !== "insertText" || event.isComposing || !event.data) return false;
          const { from, to } = view.state.selection;
          if (!enterText(view, from, to, event.data, names)) return false;
          event.preventDefault();
          return true;
        },
        // Composition is typing: the selection is deleted as Backspace would before the
        // browser writes, and the composed text gets the marks a key would.
        compositionstart(view) {
          const { state } = view;
          const { from, to, empty } = state.selection;
          const current = key.getState(state);
          const continued = empty && current?.pos === from ? current : null;
          if (!continued && (empty || !nearWrapper(state.doc, from, to, names))) return false;
          const tr = state.tr;
          if (!empty) tr.delete(from, to);
          const run = empty ? continued : leaveWrappers(tr, state.doc, from, to, names);
          const at = run?.pos ?? tr.mapping.map(from);
          const marks = withMarks(tr.doc.resolve(at).marks(), run?.marks ?? []);
          view.dispatch(tr.setStoredMarks(marks).setMeta(key, run));
          return false;
        },
        // Focus leaving a wrapper the editor emptied removes its piece, in the edit's undo step.
        blur(view) {
          const { state } = view;
          const made = key.getState(state)?.made ?? null;
          if (!pieceAt(state.doc, made)) return false;
          const tr = state.tr.delete(made, made + 1).setMeta(key, null);
          view.dispatch(tr.setMeta("appendedTransaction", state.tr));
          return false;
        },
      },
    },
  });
}

/** Plain text from another app, a trailing line ending dropped; null for any other content. */
function foreignText(data: DataTransfer) {
  if (data.getData("application/x-latex")) return null;
  if (latexVisualCopyHtml(data.getData("text/html"))) return null;
  const copied = data.getData("text/plain");
  return copied ? copied.replace(/\r?\n$|\r$/u, "") : null;
}

/**
 * Pastes plain text from another app where the same text typed would land. A line break in it
 * would split a wrapper the selection is inside, so that paste is refused there.
 */
export function pasteInsideLatexWrapper(
  view: EditorView,
  event: ClipboardEvent,
  names: readonly string[],
) {
  const text = event.clipboardData ? foreignText(event.clipboardData) : null;
  if (text === null) return false;
  const { from, to } = view.state.selection;
  if (!text || /[\r\n]/u.test(text)) {
    if (!sharedMarks(inlineNodes(view.state.doc, from, to), names).length) return false;
    event.preventDefault();
    return true;
  }
  if (!enterText(view, from, to, text, names)) return false;
  event.preventDefault();
  return true;
}
