import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

/**
 * Marks the block typing goes to (the caret's, or that of a focused nested field), so CSS
 * keeps it rendered: a key typed into a `content-visibility: auto` block the browser skipped
 * until its next frame leaves the caret before that letter.
 */
const latexCaretBlockKey = new PluginKey<CaretBlockState>("latexCaretBlock");

interface CaretBlockState {
  readonly marks: DecorationSet;
  /** Start of the block whose nested field has focus, or null while the caret types. */
  readonly field: number | null;
}

function typingBlock(state: EditorState, field: number | null) {
  const node = field === null ? null : state.doc.nodeAt(field);
  if (field !== null && node) return { from: field, to: field + node.nodeSize };
  const { $head } = state.selection;
  if ($head.depth < 1) return null;
  const from = $head.before(1);
  return { from, to: from + $head.node(1).nodeSize };
}

function mark(state: EditorState, field: number | null, previous: DecorationSet | null) {
  const block = typingBlock(state, field);
  if (!block) return { marks: DecorationSet.empty, field };
  const [marked] = previous?.find() ?? [];
  if (previous && marked?.from === block.from && marked.to === block.to)
    return { marks: previous, field };
  return {
    marks: DecorationSet.create(state.doc, [
      Decoration.node(block.from, block.to, { "data-latex-caret": "" }),
    ]),
    field,
  };
}

function apply(transaction: Transaction, previous: CaretBlockState, state: EditorState) {
  const focused = transaction.getMeta(latexCaretBlockKey) as { field: number | null } | undefined;
  if (!focused && !transaction.docChanged && !transaction.selectionSet) return previous;
  const mapped = previous.field === null ? null : transaction.mapping.mapResult(previous.field, 1);
  const field = focused ? focused.field : mapped && !mapped.deleted ? mapped.pos : null;
  return mark(state, field, previous.marks.map(transaction.mapping, transaction.doc));
}

/** The start of the top-level block holding `target`, a field nested in that block. */
function nestedBlock(view: EditorView, target: EventTarget | null) {
  if (!(target instanceof Node) || target === view.dom || !view.dom.contains(target)) return null;
  let child: Node = target;
  while (child.parentNode && child.parentNode !== view.dom) child = child.parentNode;
  if (child.parentNode !== view.dom) return null;
  const inside = view.posAtDOM(child, 0);
  const $inside = view.state.doc.resolve(inside);
  if ($inside.depth >= 1) return $inside.before(1);
  for (const at of [inside, inside - 1]) if (at >= 0 && view.nodeDOM(at) === child) return at;
  return null;
}

/** Sets a block's own content-visibility without ProseMirror reading it as an edit. */
function setVisibility(view: EditorView, block: HTMLElement, value: "visible" | "") {
  const { domObserver } = view as EditorView & { domObserver: { stop(): void; start(): void } };
  domObserver.stop();
  block.style.contentVisibility = value;
  domObserver.start();
}

/** Keeps `block` rendered until the next frame, which decides again whether it is skipped. */
function renderUntilFrame(view: EditorView, block: HTMLElement) {
  setVisibility(view, block, "visible");
  requestAnimationFrame(() => {
    if (!view.isDestroyed) setVisibility(view, block, "");
  });
}

/**
 * Renders the block under a drop before its position is read. A block just drawn anew has no text
 * to hit until the browser's next frame, so the drop would land at its start.
 */
function renderDropBlock(view: EditorView, event: DragEvent) {
  let block = view.dom.ownerDocument.elementFromPoint(event.clientX, event.clientY);
  if (!block || !view.dom.contains(block)) return;
  while (block !== view.dom && getComputedStyle(block).contentVisibility !== "auto")
    block = block.parentElement!;
  if (block === view.dom || !(block instanceof HTMLElement)) return;
  renderUntilFrame(view, block);
}

export function latexCaretBlockPlugin() {
  return new Plugin<CaretBlockState>({
    key: latexCaretBlockKey,
    state: {
      init: (_, state) => mark(state, null, null),
      apply: (transaction, previous, _, state) => apply(transaction, previous, state),
    },
    props: { decorations: (state) => latexCaretBlockKey.getState(state)?.marks },
    view(view) {
      // Focus moves without a transaction; one marks the block typing now goes to.
      const focusin = (event: FocusEvent) => {
        const target = event.target;
        const field = target === view.dom ? null : nestedBlock(view, target);
        if (field === null && target !== view.dom) return;
        if (latexCaretBlockKey.getState(view.state)?.field === field) return;
        view.dispatch(
          view.state.tr.setMeta(latexCaretBlockKey, { field }).setMeta("addToHistory", false),
        );
      };
      // Captured, so it runs before any listener that reads the position.
      const drop = (event: DragEvent) => renderDropBlock(view, event);
      const markedBlock = () => {
        const from = latexCaretBlockKey.getState(view.state)?.marks.find()[0]?.from;
        const block = from === undefined ? null : view.nodeDOM(from);
        return block instanceof HTMLElement ? block : null;
      };
      let marked = markedBlock();
      view.dom.addEventListener("focusin", focusin);
      view.dom.addEventListener("drop", drop, { capture: true });
      return {
        // The browser skips the block the caret just left until its next frame. A click there
        // before that would miss its text and formulas, and type at its start.
        update: () => {
          const left = marked;
          marked = markedBlock();
          if (left && left !== marked && left.isConnected) renderUntilFrame(view, left);
        },
        destroy: () => {
          view.dom.removeEventListener("focusin", focusin);
          view.dom.removeEventListener("drop", drop, { capture: true });
        },
      };
    },
  });
}
