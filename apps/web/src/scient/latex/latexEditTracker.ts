import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import {
  AddMarkStep,
  AddNodeMarkStep,
  AttrStep,
  Mapping,
  RemoveMarkStep,
  RemoveNodeMarkStep,
} from "@tiptap/pm/transform";
import {
  latexKeptThrough,
  withLatexEdit,
  type LatexCodeEdit,
  type LatexKeptRuns,
  type LatexProseEdit,
} from "./latexEditRanges";
import { latexVisualNodeSignature } from "./latexVisualDocument";

/** A code field's change from `base` to `text`, published with the node's new body. */
export interface LatexFieldEdit {
  readonly base: string;
  readonly text: string;
  readonly same: LatexKeptRuns;
}
/** Transaction meta for a field's change to the node at `pos`. */
export const LATEX_FIELD_EDIT = "scientLatexFieldEdit";

/**
 * The edits since the source was last accepted: `base` is the document then (null when the
 * edits since are unknown), `mapping` maps it to `doc`, `changed` holds every range of `doc`
 * an edit wrote, and `fields` the code fields' changes, by node position.
 */
export interface LatexEditTracker {
  readonly base: ProseMirrorNode | null;
  readonly doc: ProseMirrorNode;
  readonly mapping: Mapping;
  readonly changed: readonly (readonly [number, number])[];
  readonly fields: readonly (LatexFieldEdit & { readonly pos: number })[];
}

/** No edits yet: the source of `doc` was just accepted. */
export function latexEditsAccepted(doc: ProseMirrorNode): LatexEditTracker {
  return { base: doc, doc, mapping: new Mapping(), changed: [], fields: [] };
}

const unknown = (doc: ProseMirrorNode): LatexEditTracker => ({
  ...latexEditsAccepted(doc),
  base: null,
});

/** `tracker` after `transactions`, applied in order; null starts from the first one's document. */
export function latexEditsAfter(
  tracker: LatexEditTracker | null,
  transactions: readonly Transaction[],
): LatexEditTracker | null {
  let state = tracker;
  for (const tr of transactions) {
    if (!tr.docChanged) continue;
    if (state?.base === tr.doc) {
      state = latexEditsAccepted(tr.doc);
      continue;
    }
    state ??= latexEditsAccepted(tr.before);
    if (state.doc !== tr.before || !state.base) {
      state = unknown(tr.doc);
      continue;
    }
    const mapping = new Mapping();
    mapping.appendMapping(state.mapping);
    mapping.appendMapping(tr.mapping);
    const changed = state.changed.map(
      ([from, to]) => [tr.mapping.map(from, -1), tr.mapping.map(to, 1)] as const,
    );
    tr.steps.forEach((step, index) => {
      const after = tr.mapping.slice(index + 1);
      const doc = tr.docs[index + 1] ?? tr.doc;
      const add = (from: number, to: number) =>
        changed.push([after.map(from, -1), after.map(to, 1)]);
      if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) add(step.from, step.to);
      else if (
        step instanceof AttrStep ||
        step instanceof AddNodeMarkStep ||
        step instanceof RemoveNodeMarkStep
      )
        add(step.pos, step.pos + (doc.nodeAt(step.pos)?.nodeSize ?? 0));
      else {
        let mapped = false;
        step.getMap().forEach((_from, _to, start, end) => {
          mapped = true;
          add(start, end);
        });
        // A step that changed the document without saying where changed all of it.
        if (!mapped && !tr.docs[index]!.eq(doc)) add(0, doc.content.size);
      }
    });
    const field = tr.getMeta(LATEX_FIELD_EDIT) as (LatexFieldEdit & { pos: number }) | undefined;
    const fields = state.fields.flatMap((entry) => {
      const pos = tr.mapping.mapResult(entry.pos, 1);
      return pos.deleted || pos.pos === field?.pos ? [] : [{ ...entry, pos: pos.pos }];
    });
    if (field) {
      // Several publications of one field before its source is accepted add up.
      const earlier = state.fields.find(
        (entry) => tr.mapping.map(entry.pos, 1) === field.pos && entry.text === field.base,
      );
      fields.push(
        earlier
          ? { ...field, base: earlier.base, same: latexKeptThrough(earlier.same, field.same) }
          : field,
      );
    }
    state = { base: state.base, doc: tr.doc, mapping, changed, fields };
  }
  return state;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Offsets in `block`'s content where its units start, and its end: the writer's units. */
function unitStarts(block: ProseMirrorNode): Map<number, number> {
  const starts = new Map<number, number>();
  let offset = 0;
  block.forEach((child) => {
    if (child.isText)
      for (const { segment } of graphemes.segment(child.text ?? "")) {
        starts.set(offset, starts.size);
        offset += segment.length;
      }
    else {
      starts.set(offset, starts.size);
      offset += child.nodeSize;
    }
  });
  starts.set(offset, starts.size);
  return starts;
}

const contentSignature = (block: ProseMirrorNode) =>
  latexVisualNodeSignature({ content: (block.toJSON() as JSONContent).content ?? [] });

/** The prose edit of the text block whose content starts at `start`, or null if it has none. */
function proseEdit(
  tracker: LatexEditTracker & { base: ProseMirrorNode },
  inverse: Mapping,
  block: ProseMirrorNode,
  start: number,
): LatexProseEdit | null {
  const end = start + block.content.size;
  const ranges = tracker.changed
    .filter(([from, to]) => from <= end && to >= start)
    .map(([from, to]) => [Math.max(from, start), Math.min(to, end)] as const)
    .toSorted(([a], [b]) => a - b);
  if (!ranges.length) return null;
  const unchanged: [number, number][] = [];
  let cursor = start;
  for (const [from, to] of ranges) {
    if (from > cursor) unchanged.push([cursor, from]);
    cursor = Math.max(cursor, to);
  }
  if (end > cursor) unchanged.push([cursor, end]);
  if (!unchanged.length) return null;
  const newStarts = unitStarts(block);
  let baseBlock: ProseMirrorNode | null = null;
  let baseStart = 0;
  let oldStarts = new Map<number, number>();
  const same: [number, number, number][] = [];
  for (const [from, to] of unchanged) {
    const baseFrom = inverse.map(from, 1);
    const baseTo = inverse.map(to, -1);
    if (baseTo - baseFrom !== to - from) return null;
    const $from = tracker.base.resolve(baseFrom);
    if (!baseBlock) {
      if (!$from.parent.isTextblock) return null;
      baseBlock = $from.parent;
      baseStart = $from.start();
      oldStarts = unitStarts(baseBlock);
    } else if ($from.parent !== baseBlock || $from.start() !== baseStart) return null;
    if (!tracker.base.slice(baseFrom, baseTo).eq(tracker.doc.slice(from, to))) return null;
    const position = newStarts.get(from - start);
    const positionEnd = newStarts.get(to - start);
    const old = oldStarts.get(baseFrom - baseStart);
    const oldEnd = oldStarts.get(baseTo - baseStart);
    if (position === undefined || positionEnd === undefined) return null;
    if (old === undefined || oldEnd === undefined || oldEnd - old !== positionEnd - position)
      return null;
    if (positionEnd > position) same.push([old, position, positionEnd - position]);
  }
  return baseBlock ? { kind: "prose", base: contentSignature(baseBlock), same } : null;
}

/**
 * `content`, the JSON of `doc`, with each changed text block and code field carrying what the
 * editor changed in it since the source was accepted; unchanged when that is unknown.
 */
export function latexEditedContent(
  tracker: LatexEditTracker | null,
  doc: ProseMirrorNode,
  content: JSONContent,
): JSONContent {
  if (!tracker?.base || tracker.doc !== doc) return content;
  if (!tracker.changed.length && !tracker.fields.length) return content;
  const known = { ...tracker, base: tracker.base };
  const inverse = tracker.mapping.invert();
  const touches = (from: number, to: number) =>
    tracker.changed.some(([start, end]) => start <= to && end >= from) ||
    tracker.fields.some((field) => field.pos >= from && field.pos < to);
  const visit = (node: ProseMirrorNode, json: JSONContent, start: number): JSONContent => {
    if (json.content?.length !== node.childCount) return json;
    let children: JSONContent[] | null = null;
    node.forEach((child, offset, index) => {
      const pos = start + offset;
      const original = json.content![index]!;
      let next = original;
      const field = tracker.fields.find((entry) => entry.pos === pos);
      if (field && child.attrs.body === field.text) {
        const edit: LatexCodeEdit = { kind: "code", base: field.base, same: field.same };
        next = withLatexEdit(original, edit);
      } else if (child.isTextblock) {
        const edit = proseEdit(known, inverse, child, pos + 1);
        if (edit) next = withLatexEdit(original, edit);
      } else if (child.childCount && touches(pos, pos + child.nodeSize))
        next = visit(child, original, pos + 1);
      if (next === original) return;
      children ??= [...json.content!];
      children[index] = next;
    });
    return children ? { ...json, content: children } : json;
  };
  return visit(doc, content, 0);
}

/** A document queued for publication: the edits that made it and those made since. */
export interface LatexQueuedEdits {
  readonly doc: ProseMirrorNode;
  readonly ranges: LatexEditTracker | null;
  readonly since: LatexEditTracker | null;
}

/** `doc` queued after `queue`: its edits count from the last queued document, else `tracker`'s. */
export function latexEditsQueued(
  queue: readonly LatexQueuedEdits[],
  tracker: LatexEditTracker | null,
  doc: ProseMirrorNode,
): LatexQueuedEdits {
  const from = queue.length ? queue.at(-1)!.since : tracker;
  return { doc, ranges: from?.doc === doc ? from : null, since: latexEditsAccepted(doc) };
}

/** `queue` with what each document's later edits are after `transactions`. */
export function latexQueuedEditsAfter(
  queue: readonly LatexQueuedEdits[],
  transactions: readonly Transaction[],
): LatexQueuedEdits[] {
  return queue.map((entry) => ({ ...entry, since: latexEditsAfter(entry.since, transactions) }));
}
