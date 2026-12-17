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
      view.dom.addEventListener("focusin", focusin);
      return { destroy: () => view.dom.removeEventListener("focusin", focusin) };
    },
  });
}
