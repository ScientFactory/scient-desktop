import {
  type BookmarkPosition as Point,
  commentAnchorsOfStory,
  findNode,
  hasCommentPart,
  isContentRevisionKind,
  listBookmarks,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
  paragraphOffsetIndex,
  paragraphOrderOfPart,
  paragraphTextOf,
  walkParagraphInline,
} from "@docx-editor.dev/core/store";
import { attributeOf, childNamed } from "../word/props.ts";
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

interface Drop extends Span {
  readonly drop: Point;
  readonly split: boolean;
}

const same = (a: Point, b: Point) => a.paragraphId === b.paragraphId && a.offset === b.offset;
const changed = "The document or selection changed. Drag the text again.";
const comment = "This move would remove a comment or leave it behind.";
const revision = "Drag outside the pending change, or accept or reject it first.";

function paragraphIn(part: OoxmlPart, id: string) {
  const node = findNode(part, id);
  return node?.kind === "paragraph" ? node : undefined;
}

// A point comment can have just a reference, with no range markers.
// The editor leaves that reference at the cut instead of moving it.
function hasPointComment(
  p: OoxmlParagraphNode,
  start: number,
  end: number,
  ranged: ReadonlySet<string>,
) {
  let found = false;
  walkParagraphInline(
    p.children,
    0,
    (node) => {
      if (node.kind !== "run") return;
      for (const child of node.children) {
        if (child.kind !== "commentReference" || ranged.has(attributeOf(child, "id") ?? ""))
          continue;
        const pos = paragraphOffsetIndex(p).spanOf(child);
        if (!pos || (pos.start >= start && pos.start <= end)) found = true;
      }
    },
    { descendRevisions: true },
  );
  return found;
}

// The editor includes move range markers from the entire paragraph, even
// outside the selection. Reusing a move name breaks the paste. In Suggesting,
// an untrackable fragment can instead be pasted as plain text, losing fields.
function hasTrackedMove(node: OoxmlNode): boolean {
  return (
    node.kind !== "textValue" &&
    (/^move(?:From|To)(?:Range(?:Start|End))?$/u.test(node.localName) ||
      node.children.some(hasTrackedMove))
  );
}

// An edit can take a pending change anywhere in the same word or number.
// In Suggesting it can instead leave just the deletion as a draft. An
// ordinary move may carry an intact revision, but must not cut one in two.
function touchesRevision(
  part: OoxmlPart,
  p: OoxmlParagraphNode,
  start: number,
  end: number,
  carries?: (mark: Span) => boolean,
) {
  let found = false;
  let text: string | undefined;
  walkParagraphInline(p.children, 0, (node) => {
    if (found || !isContentRevisionKind(node.kind)) return;
    const pos = paragraphOffsetIndex(p).spanOf(node);
    if (!pos) {
      found = true;
      return;
    }
    if (pos.start < end && start < pos.end) {
      const point = (offset: number) => ({ paragraphId: p.id, offset });
      found = !carries?.({ start: point(pos.start), end: point(pos.end) });
      return;
    }
    // Only a separator that survives between the edit and the revision
    // keeps them in different words (suggestions.ts). A cut can take the
    // space with it, and a paste can insert text before an existing space,
    // even at the end of a paragraph. Don't rely on automatic spacing.
    text ??= paragraphTextOf(part, p.id) ?? "";
    const [left, right] = pos.end <= start ? [pos.end, start] : [end, pos.start];
    // A field is a single object here, but the room reads its result as
    // letters. Only actual whitespace reliably separates a pending suffix.
    found = !/\s/u.test(text.slice(left, right));
  });
  return found;
}

// Rich insertion can split a run, but falls back to plain text inside
// an inline container. By then a move has already deleted the source.
function insideContainer(p: OoxmlParagraphNode, offset: number) {
  const index = paragraphOffsetIndex(p);
  return p.children.some((child) => {
    if (child.kind === "run") return false;
    const span = index.spanOf(child);
    return span && span.start < offset && offset < span.end;
  });
}

// A field that crosses a paragraph break has no atomic span in either
// paragraph. Moving its result can leave an empty bibliography, or put
// new text where the next refresh will overwrite it. Pair only complete
// fields so an unmatched marker won't block the rest of the document.
type ParagraphRange = readonly [start: number, end: number];
const knownFields = new WeakMap<OoxmlPart, readonly ParagraphRange[]>();
function longFieldsOf(part: OoxmlPart): readonly ParagraphRange[] {
  const known = knownFields.get(part);
  if (known) return known;
  const fields: ParagraphRange[] = [];
  const starts: number[] = [];
  const order = paragraphOrderOfPart(part);
  for (const [id, rank] of order) {
    const p = paragraphIn(part, id);
    if (!p) continue;
    walkParagraphInline(
      p.children,
      0,
      (node) => {
        if (node.kind !== "run") return;
        for (const child of node.children) {
          if (child.kind !== "fldChar") continue;
          const edge = attributeOf(child, "fldCharType");
          if (edge === "begin") starts.push(rank);
          if (edge !== "end") continue;
          const start = starts.pop();
          if (start !== undefined && start !== rank) fields.push([start, rank]);
        }
      },
      { descendRevisions: true },
    );
  }
  knownFields.set(part, fields);
  return fields;
}

/** Check both the transferred selection and the editor's actual deletion,
 * which can also take an adjacent space or paragraph break. */
export function textDrag(turn: Turn, before: WordPackage, selection: DragSelection) {
  return (
    pkg: WordPackage,
    now: DragSelection,
    span: Drop,
    copy: boolean,
    suggest: boolean,
    keepsFields = false,
  ) => {
    const part = pkg.parts.get(pkg.mainDocumentPart);
    if (
      !part ||
      pkg !== before ||
      !same(selection.anchor, now.anchor) ||
      !same(selection.head, now.head)
    )
      return changed;
    if (!turn.isMine) return "You don't have the turn to edit yet. Try dragging again in a moment.";
    const order = paragraphOrderOfPart(part);
    if (
      ![span.start, span.end, span.drop, now.anchor, now.head].every((p) =>
        order.has(p.paragraphId),
      )
    )
      return changed;
    const compare = (a: Point, b: Point) =>
      a.paragraphId === b.paragraphId
        ? a.offset - b.offset
        : order.get(a.paragraphId)! - order.get(b.paragraphId)!;
    const contains = (outer: Span, inner: Span) =>
      compare(outer.start, inner.start) <= 0 && compare(inner.end, outer.end) <= 0;

    // Fragments omit comments. Deleting a whole range also deletes its replies.
    const anchors =
      !copy && hasCommentPart(pkg, pkg.mainDocumentPart) ? commentAnchorsOfStory(part) : null;
    if (anchors?.some((mark) => contains(span, mark))) return comment;
    const ranged = anchors && new Set(anchors.map((mark) => mark.commentId));
    const [start, end] =
      compare(now.anchor, now.head) < 0 ? [now.anchor, now.head] : [now.head, now.anchor];

    // Pasting a duplicate name relocates the original bookmark. Copies
    // include a point bookmark exactly at either edge of the selection.
    for (const mark of listBookmarks(part, { includeDuplicates: true })) {
      if (mark.name === "_GoBack" && same(mark.start, mark.end)) continue;
      const overlaps = compare(span.start, mark.end) < 0 && compare(mark.start, span.end) < 0;
      const whole = contains({ start, end }, mark);
      if (!overlaps && !whole) continue;
      if (mark.copies > 1) return "This selection touches a duplicate bookmark name.";
      const what = mark.hidden ? "a hidden bookmark" : "a bookmark";
      if (copy) return `Copying this text would move ${what}.`;
      // The pair would follow the tracked insertion. Rejecting it restores
      // the original text but loses the bookmark and breaks links to it.
      if (suggest) return `Rejecting this move would remove ${what}. Move it in Editing mode.`;
      // A marker between paragraphs resolves to the nearest paragraph edge
      // but the editor only transfers markers inside the paragraph.
      const inline = (p: Point, id: string) => {
        const paragraph = paragraphIn(part, p.paragraphId);
        return paragraph && paragraphOffsetIndex(paragraph).spanOf(id)?.start === p.offset;
      };
      if (!inline(mark.start, mark.startNodeId) || !inline(mark.end, mark.endNodeId))
        return `This move would remove ${what} at a paragraph break.`;
      if (!whole)
        return mark.hidden
          ? "This move would split a hidden bookmark."
          : "Select the entire bookmark to move it.";
    }

    const dest = paragraphIn(part, span.drop.paragraphId);
    if (!dest) return changed;
    if (touchesRevision(part, dest, span.drop.offset, span.drop.offset)) return revision;
    if (insideContainer(dest, span.drop.offset))
      return "Drop outside this link or embedded item to keep the content and formatting.";
    const carries = suggest ? undefined : (mark: Span) => contains({ start, end }, mark);
    const first = order.get(span.start.paragraphId)!;
    const last = order.get(span.end.paragraphId)!;
    const target = order.get(span.drop.paragraphId)!;
    if (
      longFieldsOf(part).some(([a, b]) => (a <= last && first <= b) || (a <= target && target <= b))
    )
      return "Drag outside the Word field that spans these paragraphs.";
    for (const [id, rank] of order) {
      if (rank < first || rank > last) continue;
      const p = paragraphIn(part, id);
      if (!p) return changed;
      const index = paragraphOffsetIndex(p);
      const a = rank === first ? span.start.offset : 0;
      const b = rank === last ? span.end.offset : index.length;
      if (ranged && hasPointComment(p, a, b, ranged)) return comment;
      if (hasTrackedMove(p))
        return "This paragraph contains a tracked move. Accept or reject the move first.";
      // A normal copy leaves the source intact. A suggested copy must also
      // wrap the fragment in a fresh insertion, which can't nest a deletion.
      if ((!copy || suggest) && touchesRevision(part, p, a, b, carries)) return revision;
      if (
        !keepsFields &&
        index.segments.some(
          (s) =>
            (s.node.kind === "fldChar" || s.node.kind === "fldSimple") && s.start < b && a < s.end,
        )
      )
        return "This drag could turn a citation or another Word field into plain text.";
      const properties = childNamed(p, "pPr");
      if (!copy && rank < last && properties) {
        if (childNamed(properties, "sectPr")) return "This move would remove a section break.";
        const mark = childNamed(properties, "rPr");
        if (mark && ["ins", "del", "moveFrom", "moveTo"].some((name) => childNamed(mark, name)))
          return revision;
      }
      // Inserting a whole paragraph inside another can restyle the existing
      // text, move a section boundary or leave an empty paragraph behind.
      if (
        id === start.paragraphId &&
        start.offset === 0 &&
        (end.paragraphId !== id || end.offset === index.length) &&
        (span.split || span.drop.offset > 0) &&
        (end.offset === 0 || properties || childNamed(dest, "pPr"))
      )
        return "Drop at the start of a paragraph to keep the paragraphs and their formatting separate.";
    }
    return null;
  };
}
