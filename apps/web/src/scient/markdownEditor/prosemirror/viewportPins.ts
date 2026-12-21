import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

/**
 * Class of a top-level block the writer is working in. The stylesheet lets the browser skip
 * rendering offscreen top-level blocks (`content-visibility: auto`); a pinned block is always
 * fully rendered and painted, so its caret, composition, popups and nested fields never sit in
 * skipped or clipped content.
 */
export const SCIENT_MARKDOWN_PINNED_BLOCK_CLASS = "is-scient-pinned";

/**
 * Class of an editor whose document is long enough for skipped rendering to pay. Shorter ones
 * (notebook cells, ordinary notes) keep plain layout. The class changes only when the length
 * crosses a threshold, with a margin so editing near it does not restyle the document back and
 * forth.
 */
export const SCIENT_MARKDOWN_LONG_DOCUMENT_CLASS = "is-scient-long-document";
const LONG_DOCUMENT_BLOCKS = 200;
const SHORT_DOCUMENT_BLOCKS = 150;

interface ViewportPinsState {
  readonly pins: DecorationSet;
  readonly long: boolean;
}

const viewportPinsKey = new PluginKey<ViewportPinsState>("scientMarkdownViewportPins");

function isLong(doc: ProseMirrorNode, wasLong: boolean): boolean {
  return doc.childCount >= (wasLong ? SHORT_DOCUMENT_BLOCKS : LONG_DOCUMENT_BLOCKS);
}

function topLevelBlockAt(
  doc: ProseMirrorNode,
  position: number,
): { readonly from: number; readonly to: number } | null {
  if (doc.childCount === 0) return null;
  const $position = doc.resolve(Math.max(0, Math.min(position, doc.content.size)));
  // A position between two top-level blocks (gap cursor, node selection) pins the one after it.
  const index =
    $position.depth === 0 ? Math.min($position.index(0), doc.childCount - 1) : $position.index(0);
  const node = doc.child(index);
  const from = $position.depth === 0 ? $position.posAtIndex(index, 0) : $position.before(1);
  return { from, to: from + node.nodeSize };
}

function pins(state: EditorState): DecorationSet {
  const { doc, selection } = state;
  const blocks = new Map<number, number>();
  for (const position of [selection.anchor, selection.head]) {
    const block = topLevelBlockAt(doc, position);
    if (block) blocks.set(block.from, block.to);
  }
  return DecorationSet.create(
    doc,
    [...blocks].map(([from, to]) =>
      Decoration.node(from, to, { class: SCIENT_MARKDOWN_PINNED_BLOCK_CLASS }),
    ),
  );
}

function sameSelectionBlocks(left: EditorState, right: EditorState): boolean {
  return (
    left.doc === right.doc &&
    left.selection.anchor === right.selection.anchor &&
    left.selection.head === right.selection.head
  );
}

/**
 * Pins the top-level blocks holding the selection's ends and marks long documents; O(depth) per
 * transaction.
 */
export function scientMarkdownViewportPinsPlugin(): Plugin<ViewportPinsState> {
  return new Plugin<ViewportPinsState>({
    key: viewportPinsKey,
    state: {
      init: (_config, state) => ({ pins: pins(state), long: isLong(state.doc, false) }),
      apply: (_transaction, previous, oldState, newState) => {
        const long = isLong(newState.doc, previous.long);
        if (sameSelectionBlocks(oldState, newState) && long === previous.long) return previous;
        return {
          pins: sameSelectionBlocks(oldState, newState) ? previous.pins : pins(newState),
          long,
        };
      },
    },
    props: {
      decorations: (state) => viewportPinsKey.getState(state)?.pins ?? DecorationSet.empty,
      attributes: (state): Record<string, string> =>
        viewportPinsKey.getState(state)?.long ? { class: SCIENT_MARKDOWN_LONG_DOCUMENT_CLASS } : {},
    },
  });
}
