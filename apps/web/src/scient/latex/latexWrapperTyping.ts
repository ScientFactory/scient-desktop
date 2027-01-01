import { Fragment, type Mark, type Node as ProseMirrorNode, type Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import {
  isLatexEmptyWrapper,
  LATEX_WRAPPER_MARK_NAMES,
  latexEmptyWrapperNode,
  latexInnermostWrapper,
} from "./latexBeamer";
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

/** What a paste or drop did here: not ours to enter, entered, or refused (nothing changed). */
type LatexWrapperEntry = "none" | "inserted" | "refused";

/** Set on an edit across a wrapper's edge or that empties one: it is checked before it shows. */
export const LATEX_WRAPPER_EDIT = "latexWrapperEdit";

/**
 * Set on the deletion a composition starts with: it is typing, written with the text composed,
 * or taken back with it when that cannot be written.
 */
export const LATEX_WRAPPER_COMPOSITION = "latexWrapperComposition";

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

// Chromium can include spaces in the following plain run in a forward word
// deletion. Preserve that separator and the wrapper's next typing position.
// Keep native behavior for ranges, composition and every other target shape.
function deleteToWrapperEdge(view: EditorView, event: InputEvent, names: readonly string[]) {
  if (
    !event.cancelable ||
    event.defaultPrevented ||
    event.isComposing ||
    view.composing ||
    !view.editable ||
    !view.hasFocus() ||
    !view.state.selection.empty
  )
    return false;
  const { $from } = view.state.selection;
  const word = $from.nodeAfter;
  if (!word?.isText || !wrapperCount(word, names)) return false;
  const end = $from.pos + word.nodeSize;
  const next = view.state.doc.resolve(end).nodeAfter;
  if (!next?.isText || next.marks.length || !next.text?.startsWith(" ")) return false;
  const ranges = event.getTargetRanges?.();
  const target = ranges?.length === 1 ? ranges[0] : undefined;
  if (
    !target ||
    !view.dom.contains(target.startContainer) ||
    !view.dom.contains(target.endContainer)
  )
    return false;
  let stop: number;
  try {
    if (view.posAtDOM(target.startContainer, target.startOffset) !== $from.pos) return false;
    stop = view.posAtDOM(target.endContainer, target.endOffset);
  } catch {
    return false;
  }
  if (stop <= end || stop > end + next.nodeSize || !/^ +$/u.test(next.text.slice(0, stop - end)))
    return false;
  event.preventDefault();
  view.dispatch(view.state.tr.delete($from.pos, end).scrollIntoView());
  return true;
}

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
  return (
    !!after?.isInline &&
    !isLatexEmptyWrapper(after) &&
    marks.every((mark) => mark.isInSet(after.marks))
  );
}

/**
 * Replace as Backspace followed by typing at the resulting caret. Rich content keeps its
 * admitted marks inside the wrappers that survive the deletion.
 */
function enterText(
  view: EditorView,
  from: number,
  to: number,
  content: string | Fragment,
  names: readonly string[],
  input?: InputEvent | "drop",
): LatexWrapperEntry {
  if (!view.editable || view.composing) return "none";
  const drop = input === "drop";
  const { state } = view;
  const current = key.getState(state);
  const continued = from === to && current?.pos === from ? current : null;
  const dropOnText =
    drop &&
    from < to &&
    state.doc.resolve(from).sameParent(state.doc.resolve(to)) &&
    inlineNodes(state.doc, from, to).every((node) => node.isText);
  if (!continued && !dropOnText && !nearWrapper(state.doc, from, to, names)) return "none";
  // A click can beat selectionchange. Compare blocks because a wrapper
  // placeholder can move the native offset within the same block.
  const target = !drop && input?.getTargetRanges?.()[0];
  if (target) {
    const { $from, $to } = state.selection;
    if (
      (target.collapsed && from !== to) ||
      !$from.depth ||
      !$to.depth ||
      !view.nodeDOM($from.before())?.contains(target.startContainer) ||
      !view.nodeDOM($to.before())?.contains(target.endContainer)
    )
      return "none";
  }
  const tr = state.tr;
  if (from < to) tr.delete(from, to);
  const run = from < to ? leaveWrappers(tr, state.doc, from, to, names) : continued;
  const at = run?.pos ?? tr.mapping.map(from);
  const caret = tr.doc.resolve(at).marks();
  const nodes: ProseMirrorNode[] = [];
  if (typeof content === "string")
    nodes.push(state.schema.text(content, withMarks(caret, run?.marks ?? [])));
  else {
    const wrappers = [
      ...caret.filter((mark) => names.includes(mark.type.name)),
      ...(run?.marks ?? []),
    ];
    content.forEach((node) => nodes.push(node.mark(withMarks(node.marks, wrappers))));
  }
  const inserted = Fragment.from(nodes);
  tr.insert(at, inserted);
  let [start, end] = [run?.start ?? at, at + inserted.size];
  if (run?.made != null && pieceAt(tr.doc, run.made) && filled(tr.doc, run.made)) {
    tr.delete(run.made, run.made + 1);
    [start, end] = [start - 1, end - 1];
  }
  const next = run?.marks.length ? { start, pos: end, marks: run.marks, made: null } : null;
  tr.setSelection(TextSelection.create(tr.doc, end)).setMeta(key, next);
  if (typeof content !== "string")
    tr.setMeta(LATEX_WRAPPER_EDIT, true).setMeta("uiEvent", drop ? "drop" : "paste");
  view.dispatch(tr.scrollIntoView());
  // A guard that refused the edit left the document as it was.
  return view.state.doc === state.doc ? "refused" : "inserted";
}

/**
 * Discard only a placeholder made by this edit, in the same undo step. Save calls this to end
 * wrapper typing as leaving focus would, with the caret kept in place.
 */
export function finishLatexWrapperTyping(view: EditorView) {
  const { state } = view;
  const made = key.getState(state)?.made ?? null;
  if (!pieceAt(state.doc, made)) return;
  const tr = state.tr.delete(made, made + 1).setMeta(key, null);
  view.dispatch(tr.setMeta("appendedTransaction", state.tr));
}

/**
 * A wrapper (colour, background, overlay) keeps its place while its text is retyped or deleted:
 * a deletion that empties it leaves its empty piece, text entered there goes in it, and the
 * piece the editor made goes when the caret or focus leaves it still empty, in the same undo.
 */
export function latexWrapperTypingPlugin(names: readonly string[] = LATEX_WRAPPER_MARK_NAMES) {
  // The first browser replacement belongs to the deletion, even after history's delay.
  let compositionStart: WeakRef<ProseMirrorNode> | null = null;
  let composing = false;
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
      return pieceAt(newState.doc, at)
        ? newState.tr
            .delete(at, at + 1)
            .setMeta(key, null)
            .setMeta("appendedTransaction", transactions[0])
        : null;
    },
    filterTransaction(tr, state) {
      if (!tr.docChanged || tr.getMeta(key) !== undefined || tr.getMeta("history$")) return true;
      if (tr.getMeta("addToHistory") === false) return true;
      if (compositionStart?.deref() === tr.before && (composing || tr.getMeta("composition"))) {
        tr.setMeta("appendedTransaction", state.tr);
        compositionStart = null;
      }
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
      // During repagination Chromium can leave the caret beside the inline
      // placeholder without sending a selection change. End the run first,
      // then let the browser navigate the remaining text in its own direction.
      handleKeyDown(view, event) {
        if (
          (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
          !event.shiftKey &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.isComposing &&
          !view.composing &&
          view.editable
        )
          finishLatexWrapperTyping(view);
        return false;
      },
      handleTextInput: (view, from, to, text) => enterText(view, from, to, text, names) !== "none",
      handleDOMEvents: {
        // A key is typed here before the browser edits the page, which would lose the marks.
        beforeinput(view, event) {
          if (event.inputType === "deleteWordForward")
            return deleteToWrapperEdge(view, event, names);
          if (event.inputType !== "insertText" || event.isComposing || !event.data) return false;
          const { from, to } = view.state.selection;
          if (enterText(view, from, to, event.data, names, event) === "none") return false;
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
          if (!state.doc.resolve(from).sameParent(state.doc.resolve(to))) return false;
          const tr = state.tr;
          if (!empty) tr.delete(from, to);
          const run = empty ? continued : leaveWrappers(tr, state.doc, from, to, names);
          const at = run?.pos ?? tr.mapping.map(from);
          const marks = withMarks(tr.doc.resolve(at).marks(), run?.marks ?? []);
          tr.setMeta(LATEX_WRAPPER_EDIT, false).setMeta(LATEX_WRAPPER_COMPOSITION, true);
          view.dispatch(tr.setStoredMarks(marks).setMeta(key, run));
          composing = true;
          compositionStart =
            !empty && view.state.doc !== state.doc ? new WeakRef(view.state.doc) : null;
          return false;
        },
        compositionend() {
          composing = false;
          return false;
        },
        blur(view) {
          finishLatexWrapperTyping(view);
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
  return copied || data.getData("text/html") ? copied.replace(/\r?\n$|\r$/u, "") : null;
}

/** The wrappers `from`..`to` stands inside: those its text shares, or a caret's both sides. */
function insideWrappers(doc: ProseMirrorNode, from: number, to: number, names: readonly string[]) {
  if (from < to) return sharedMarks(inlineNodes(doc, from, to), names);
  const $at = doc.resolve(from);
  const sides = [$at.nodeBefore, $at.nodeAfter].filter((node) => node !== null);
  return sides.length === 2 ? sharedMarks(sides, names) : [];
}

/** The inline content of a pasted slice that is one text block's, or null. */
function inlineContent(slice: Slice): Fragment | null {
  const { content } = slice;
  if (content.childCount === 1 && content.firstChild!.isTextblock)
    return content.firstChild!.content;
  let inline = true;
  content.forEach((node) => {
    if (!node.isInline) inline = false;
  });
  return inline ? content : null;
}

/**
 * Pastes another app's content where the same text typed would land: plain text, or the rich
 * content the editor admitted from its HTML (a link keeps its address). Content that would split
 * a wrapper the selection is inside, a line break or a second paragraph, is refused there.
 */
export function pasteInsideLatexWrapper(
  view: EditorView,
  event: ClipboardEvent | DragEvent,
  slice: Slice,
): LatexWrapperEntry {
  const names = LATEX_WRAPPER_MARK_NAMES;
  const drop = event instanceof DragEvent;
  const data = drop ? event.dataTransfer : event.clipboardData;
  if (!data || data.files.length || (drop && view.dragging)) return "none";
  const text = foreignText(data);
  if (text === null) return "none";
  let { from, to } = view.state.selection;
  if (drop) {
    const place = view.posAtCoords({ left: event.clientX, top: event.clientY });
    if (!place) return "none";
    // Dropping on a selection replaces it. Elsewhere the selection does not move the drop.
    if (place.pos < from || place.pos > to) from = to = place.pos;
  }
  const html = !!data.getData("text/html");
  const inline = html ? inlineContent(slice) : null;
  // Rich content is entered as admitted; plain text as copied, its spaces at either end too.
  let plain = true;
  inline?.forEach((node) => {
    if (!node.isText || node.marks.length) plain = false;
  });
  const rich = inline && !plain ? inline : null;
  if ((!text && !rich) || /[\r\n]/u.test(text) || (html && !inline)) {
    if (!insideWrappers(view.state.doc, from, to, names).length) return "none";
    event.preventDefault();
    return "refused";
  }
  const entered = enterText(view, from, to, rich ?? text, names, drop ? "drop" : undefined);
  if (entered !== "none") event.preventDefault();
  return entered;
}
