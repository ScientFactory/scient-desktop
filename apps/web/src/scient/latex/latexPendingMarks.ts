import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { isLatexEmptyWrapper } from "./latexBeamer";

/** Transaction meta: positions, in its document, of paragraphs a reprojection keeps pending. */
export const LATEX_PENDING_AT = "scientLatexPendingAt";

const marked = new WeakMap<ProseMirrorNode, ReadonlySet<number>>();

const emptyParagraph = (node: ProseMirrorNode | null | undefined) =>
  node?.type.name === "paragraph" && node.content.size === 0;

/** Positions of the paragraphs Enter made in `doc` that are still empty: the source has none. */
export function latexPendingPositions(doc: ProseMirrorNode): ReadonlySet<number> {
  const positions = new Set<number>();
  for (const pos of marked.get(doc) ?? []) if (emptyParagraph(doc.nodeAt(pos))) positions.add(pos);
  return positions;
}

/**
 * The empty paragraphs `tr` made by Enter, at any depth: a split adds a textblock whose boundary
 * it inserted, and leaving a list lifts an empty item's paragraph out. An empty list item is a
 * real list change, so its paragraph is not one.
 */
function splitOrLifted(tr: Transaction): number[] {
  // Typing cannot split a paragraph or lift a list item. Avoid scanning both
  // documents for these changes, including when a source history step follows.
  if (
    tr.steps.every((step, i) => {
      if (!(step instanceof ReplaceStep) || step.slice.openStart || step.slice.openEnd)
        return false;
      if (step.from === step.to && !step.slice.size) return true;
      const doc = tr.docs[i]!;
      const start = doc.resolve(step.from);
      return start.parent.isTextblock && start.sameParent(doc.resolve(step.to));
    })
  )
    return [];
  const existing = new Set<number>();
  const lifted = new Set<number>();
  let delta = 0;
  tr.before.descendants((node, pos, parent) => {
    if (node.isTextblock) delta--;
    if (emptyParagraph(node)) {
      existing.add(tr.mapping.map(pos));
      if (parent?.type.name === "listItem") lifted.add(tr.mapping.map(pos));
    }
    return !node.isTextblock;
  });
  const candidates: number[] = [];
  tr.doc.descendants((node, pos, parent) => {
    if (node.isTextblock) delta++;
    if (emptyParagraph(node) && parent?.type.name !== "listItem") candidates.push(pos);
    return !node.isTextblock;
  });
  const split = delta > 0;
  if (!candidates.length || (!split && !lifted.size)) return [];
  const inserted: [number, number][] = [];
  if (split)
    tr.mapping.maps.forEach((map, index) =>
      map.forEach((_from, _to, start, end) => {
        const rest = tr.mapping.slice(index + 1);
        if (end > start) inserted.push([rest.map(start, 1), rest.map(end, -1)]);
      }),
    );
  const covered = (from: number, to: number) =>
    inserted.some(([start, end]) => start <= from && end >= to);
  // An empty paragraph inside a container `tr` inserted came with it, as an inserted theorem's
  // body does: the source writes the container whole.
  const insertedContainer = (pos: number) => {
    const $pos = tr.doc.resolve(pos);
    return $pos.depth > 0 && covered($pos.before(), $pos.after());
  };
  return candidates.filter(
    (pos) =>
      lifted.has(pos) ||
      (split &&
        !existing.has(pos) &&
        (covered(pos, pos + 1) || covered(pos + 1, pos + 2)) &&
        !insertedContainer(pos)),
  );
}

function madeByEnter(tr: Transaction): number[] {
  const made = splitOrLifted(tr);
  // A paragraph `tr` empties, that had text, with the caret left in it waits for text too,
  // unless it is all its container holds or an item's first paragraph: emptying those is the
  // change. An empty paragraph a command inserts never had text.
  const $caret = tr.selection.$from;
  if (!tr.selection.empty || !emptyParagraph($caret.parent)) return made;
  const holder = $caret.depth > 0 ? $caret.node(-1) : null;
  const had =
    $caret.depth > 0 ? tr.before.nodeAt(tr.mapping.invert().map($caret.before(), 1)) : null;
  if (
    had?.type.name === "paragraph" &&
    had.content.size > 0 &&
    // Deleting a lone empty wrapper removes its command in place. The writer
    // needs the paragraph to see which piece was selected.
    !(had.childCount === 1 && isLatexEmptyWrapper(had.firstChild!)) &&
    holder &&
    holder.childCount > 1 &&
    !(holder.type.name === "listItem" && $caret.index(-1) === 0) &&
    !made.includes($caret.before())
  )
    made.push($caret.before());
  return made;
}

/**
 * The paragraphs Enter made in `tr.doc`: those of `tr.before`, moved with their node through
 * `tr` and dropped with it, and those `tr` makes. Computed once per document, so a filter that
 * sees `tr` before it applies reads the same marks as everything after.
 */
export function latexPendingMarksAfter(tr: Transaction): ReadonlySet<number> {
  const known = marked.get(tr.doc);
  if (known) return known;
  const positions = new Set<number>();
  if (tr.docChanged) {
    for (const pos of marked.get(tr.before) ?? []) {
      const node = tr.before.nodeAt(pos);
      if (node?.type.name !== "paragraph") continue;
      const from = tr.mapping.mapResult(pos, 1);
      const to = tr.mapping.mapResult(pos + node.nodeSize, -1);
      if (from.deleted) continue;
      // Enter in it splits it: each paragraph its place now holds is one Enter made.
      tr.doc.nodesBetween(from.pos, to.pos, (child, at) => {
        if (child.type.name !== "paragraph") return true;
        if (at >= from.pos && at + child.nodeSize <= to.pos) positions.add(at);
        return false;
      });
    }
    const kept = (tr.getMeta(LATEX_PENDING_AT) as readonly number[] | undefined) ?? [];
    for (const pos of [...kept, ...(tr.getMeta("preventUpdate") ? [] : madeByEnter(tr))])
      if (emptyParagraph(tr.doc.nodeAt(pos))) positions.add(pos);
  } else for (const pos of marked.get(tr.before) ?? []) positions.add(pos);
  marked.set(tr.doc, positions);
  return positions;
}

/** Keeps the marks of the paragraphs Enter made as the document changes. */
export const LatexPendingMarks = Extension.create({
  name: "latexPendingMarks",
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      // Only spaces after the caret (the space before a line comment): Enter there is Enter at
      // the end, so the spaces stay on their line and the new paragraph starts empty.
      Enter: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        if (!empty || $from.parent.type.name !== "paragraph" || $from.parentOffset === 0)
          return false;
        const rest = $from.parent.slice($from.parentOffset).content;
        let spaces = rest.size > 0;
        rest.forEach((child) => {
          if (!child.isText || child.marks.length || child.text!.trim()) spaces = false;
        });
        if (spaces) editor.commands.setTextSelection($from.end());
        return false;
      },
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        state: {
          init: (_, state) => {
            if (!marked.has(state.doc)) marked.set(state.doc, new Set());
            return null;
          },
          apply(tr) {
            latexPendingMarksAfter(tr);
            return null;
          },
        },
      }),
    ];
  },
});
