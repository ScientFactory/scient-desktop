import {
  type BookmarkPosition as Point,
  commentAnchorsOfStory,
  findNode,
  hasCommentPart,
  listBookmarks,
  type OoxmlPart,
  paragraphOffsetIndex,
  paragraphOrderOfPart,
  walkParagraphInline,
} from "@docx-editor.dev/core/store";
import { attributeOf } from "../word/props.ts";
import type { WordPackage } from "../word/tree.ts";
import type { Turn } from "./turn.ts";

export interface DragSelection {
  readonly anchor: Point;
  readonly head: Point;
}

interface Span {
  readonly start: Point;
  readonly end: Point;
}

const same = (a: Point, b: Point) => a.paragraphId === b.paragraphId && a.offset === b.offset;
const changed = "The document or selection changed. Drag the text again.";

// A point comment in a Word file can have just a reference, with no range
// markers. The editor leaves that reference at the cut instead of moving it.
function hasPointComment(
  part: OoxmlPart,
  span: Span,
  order: ReadonlyMap<string, number>,
  ranged: ReadonlySet<string>,
) {
  const first = order.get(span.start.paragraphId)!;
  const last = order.get(span.end.paragraphId)!;
  for (const [id, rank] of order) {
    if (rank < first || rank > last) continue;
    const paragraph = findNode(part, id);
    if (paragraph?.kind !== "paragraph") continue;
    let found = false;
    walkParagraphInline(
      paragraph.children,
      0,
      (node) => {
        if (node.kind !== "run") return;
        for (const child of node.children) {
          if (child.kind !== "commentReference" || ranged.has(attributeOf(child, "id") ?? ""))
            continue;
          const pos = paragraphOffsetIndex(paragraph).spanOf(child);
          if (
            !pos ||
            ((rank !== first || pos.start >= span.start.offset) &&
              (rank !== last || pos.start <= span.end.offset))
          )
            found = true;
        }
      },
      { descendRevisions: true },
    );
    if (found) return true;
  }
  return false;
}

/** Check both the transferred selection and the editor's actual deletion,
 * which can also take an adjacent space or paragraph break. */
export function textDrag(
  turn: Turn,
  before: WordPackage,
  selection: DragSelection,
  finish: () => void,
) {
  return {
    // A click inside the selection should not interrupt another writer.
    begin: () => turn.do({ run: () => {} }),
    // Record the grouped move before the final selection refreshes Undo.
    finish,
    problem(pkg: WordPackage, now: DragSelection, span: Span, copy: boolean, suggest: boolean) {
      const part = pkg.parts.get(pkg.mainDocumentPart);
      if (
        !part ||
        pkg !== before ||
        !same(selection.anchor, now.anchor) ||
        !same(selection.head, now.head)
      )
        return changed;
      if (!turn.isMine) return "Waiting for a turn to edit. Try dragging again in a moment.";
      const order = paragraphOrderOfPart(part);
      if (![span.start, span.end, now.anchor, now.head].every((p) => order.has(p.paragraphId)))
        return changed;
      const compare = (a: Point, b: Point) =>
        a.paragraphId === b.paragraphId
          ? a.offset - b.offset
          : order.get(a.paragraphId)! - order.get(b.paragraphId)!;
      const contains = (outer: Span, inner: Span) =>
        compare(outer.start, inner.start) <= 0 && compare(inner.end, outer.end) <= 0;

      // Fragments omit comments. Deleting a whole range also deletes its replies.
      if (!copy && hasCommentPart(pkg, pkg.mainDocumentPart)) {
        const anchors = commentAnchorsOfStory(part);
        if (
          anchors.some((mark) => contains(span, mark)) ||
          hasPointComment(part, span, order, new Set(anchors.map((mark) => mark.commentId)))
        )
          return "This move would remove a comment or leave it behind.";
      }
      const [start, end] =
        compare(now.anchor, now.head) < 0 ? [now.anchor, now.head] : [now.head, now.anchor];
      // Pasting a duplicate name relocates the original bookmark. Copies
      // include a point bookmark exactly at either edge of the selection.
      for (const mark of listBookmarks(part)) {
        if (mark.copies > 1) return "Duplicate bookmark names make this drag unsafe.";
        const overlaps = compare(span.start, mark.end) < 0 && compare(mark.start, span.end) < 0;
        const whole = contains({ start, end }, mark);
        if (!overlaps && !whole) continue;
        if (copy) return "Copying this text would move a bookmark.";
        // The pair would follow the tracked insertion. Rejecting it restores
        // the original text but loses the bookmark and breaks links to it.
        if (suggest) return "Rejecting this move would remove a bookmark. Move it in Editing mode.";
        if (!whole) return "Select the entire bookmark to move it.";
      }
      return null;
    },
  };
}
