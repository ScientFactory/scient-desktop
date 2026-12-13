import { Extension } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * `18--65` prints left to right in the PDF in either direction, but Unicode bidi puts an en
 * dash between numbers on the right-to-left side, so a Hebrew line would read "65–18". The
 * drawing isolates such ranges left to right; the text itself is unchanged.
 */
const NUMBER_RANGE = /\d+(?:[.,]\d+)*[\u2013\u2014]\d+(?:[.,]\d+)*/gu;
const isolate = { dir: "ltr", "data-latex-number-range": "" };

function blockRanges(block: DocumentNode, start: number): Decoration[] {
  // ProseMirror merges neighbouring text with the same marks, so a range split by a mark
  // change spans two nodes; it is left to the browser rather than drawn as two isolates.
  const found: Decoration[] = [];
  block.forEach((child, offset) => {
    if (!child.isText) return;
    for (const match of child.text!.matchAll(NUMBER_RANGE)) {
      const from = start + offset + match.index;
      found.push(Decoration.inline(from, from + match[0].length, isolate));
    }
  });
  return found;
}

function textblocks(doc: DocumentNode, from: number, to: number) {
  const found: Array<[DocumentNode, number]> = [];
  doc.nodesBetween(from, to, (node, position) => {
    if (!node.isTextblock) return true;
    found.push([node, position]);
    return false;
  });
  return found;
}

const key = new PluginKey<DecorationSet>("latexNumberRanges");

export const LatexNumberRanges = Extension.create({
  name: "latexNumberRanges",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_config, state) =>
            DecorationSet.create(
              state.doc,
              textblocks(state.doc, 0, state.doc.content.size).flatMap(([node, position]) =>
                blockRanges(node, position + 1),
              ),
            ),
          apply(transaction, set) {
            if (!transaction.docChanged) return set;
            let next = set.map(transaction.mapping, transaction.doc);
            const changed: Array<[number, number]> = [];
            transaction.mapping.maps.forEach((map, index) => {
              const after = transaction.mapping.slice(index + 1);
              map.forEach((_oldFrom, _oldTo, from, to) => {
                changed.push([after.map(from, -1), after.map(to, 1)]);
              });
            });
            for (const [from, to] of changed) {
              for (const [node, position] of textblocks(transaction.doc, from, to)) {
                const end = position + node.nodeSize;
                next = next
                  .remove(next.find(position, end))
                  .add(transaction.doc, blockRanges(node, position + 1));
              }
            }
            return next;
          },
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});
