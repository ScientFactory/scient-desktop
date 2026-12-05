import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

import { orderedListGutter, type OrderedListMarkerStyle } from "../../markdown/orderedListGutter";

const listGutterKey = new PluginKey<DecorationSet>("scientMarkdownListGutters");

/** The marker style scient-markdown-editor.css gives an ordered list inside `depth` others. */
const MARKER_STYLES: ReadonlyArray<OrderedListMarkerStyle> = [
  "decimal",
  "lower-alpha",
  "lower-roman",
];

function addListGutters(
  node: ProseMirrorNode,
  position: number,
  orderedDepth: number,
  decorations: Decoration[],
): void {
  if (node.isTextblock || node.isLeaf) return;
  let childDepth = orderedDepth;
  if (node.type.name === "ordered_list") {
    const gutter = orderedListGutter(
      Number(node.attrs.order),
      Array.from({ length: node.childCount }, () => null),
      MARKER_STYLES[Math.min(orderedDepth, MARKER_STYLES.length - 1)],
    );
    if (gutter !== null) {
      decorations.push(
        Decoration.node(position, position + node.nodeSize, { style: `--list-gutter: ${gutter}` }),
      );
    }
    childDepth += 1;
  }
  node.forEach((child, offset) =>
    addListGutters(child, position + 1 + offset, childDepth, decorations),
  );
}

function buildListGutters(document: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  document.forEach((child, offset) => addListGutters(child, offset, 0, decorations));
  return DecorationSet.create(document, decorations);
}

/**
 * Widens an ordered list once its markers are two characters wide. A decoration, because
 * ProseMirror keeps a list's DOM when only its items change, so the list's own markup would not
 * follow its length. Rebuilt on every edit: it reads only block nodes, never their text.
 */
export function scientMarkdownListGutterPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: listGutterKey,
    state: {
      init: (_config, state) => buildListGutters(state.doc),
      apply: (transaction, current, _oldState, newState) =>
        transaction.docChanged ? buildListGutters(newState.doc) : current,
    },
    props: {
      decorations: (state) => listGutterKey.getState(state) ?? DecorationSet.empty,
    },
  });
}
