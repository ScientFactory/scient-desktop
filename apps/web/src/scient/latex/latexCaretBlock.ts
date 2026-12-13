import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * Marks the top-level block holding the caret, so CSS keeps it rendered. The
 * browser skips a new `content-visibility: auto` block until its next frame,
 * and a key typed into a skipped block leaves the caret before that letter.
 */
const latexCaretBlockKey = new PluginKey<DecorationSet>("latexCaretBlock");

function caretBlock(state: EditorState, previous: DecorationSet | null): DecorationSet {
  const { $head } = state.selection;
  if ($head.depth < 1) return DecorationSet.empty;
  const from = $head.before(1);
  const to = from + $head.node(1).nodeSize;
  const [marked] = previous?.find() ?? [];
  if (previous && marked?.from === from && marked.to === to) return previous;
  return DecorationSet.create(state.doc, [Decoration.node(from, to, { "data-latex-caret": "" })]);
}

export function latexCaretBlockPlugin() {
  return new Plugin<DecorationSet>({
    key: latexCaretBlockKey,
    state: {
      init: (_, state) => caretBlock(state, null),
      apply: (transaction, previous, _, state) =>
        transaction.docChanged || transaction.selectionSet
          ? caretBlock(state, previous.map(transaction.mapping, transaction.doc))
          : previous,
    },
    props: { decorations: (state) => latexCaretBlockKey.getState(state) },
  });
}
