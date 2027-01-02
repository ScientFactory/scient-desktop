import { type Entry, hasBlankLine } from "./inkProjection";
import type { Slice, Step, VisualProjectSource } from "./inkEditContext";
import {
  type LatexEditorSourceSnapshot,
  type LatexOwnedSourcePatch,
  type LatexSourceEdit,
  type LatexVisualEditRequest,
  withFileLineEnds,
} from "../latexSourceEditPlan";
import { currentFile, replayEdit, type BoundChange } from "./inkStructuralHistory";

// A freshly created empty paragraph can sit on an include boundary. Only
// the accepted physical edit tells us which file the user was editing.
type Neighbor = "left" | "right";
type Blank = Pick<BoundChange, "path" | "documentId" | "start"> & {
  version: number;
  neighbor?: Neighbor;
};
const blanks = new WeakMap<Entry, Blank>();

/** Two adjacent characters can belong to different sides of an empty include. */
function boundaryOffset(project: VisualProjectSource, at: number, owner: Blank, side: Neighbor) {
  const from = side === "left" ? at - 1 : at;
  const snapshot = project.editorSnapshot;
  if (from < 0 || from >= snapshot.source.length) return;
  const span = project.map({
    snapshotId: snapshot.id,
    assembled: { from, to: from + 1 },
  })?.physical;
  if (span?.owner?.documentId !== owner.documentId) return;
  return span.from + (at - from);
}

// Keep the physical delta, never the whole file returned with the receipt.
// One local write always has a single replacement in one owner.
export function localInverse(inverse: LatexSourceEdit): BoundChange | undefined {
  if (inverse.physical?.length !== 1) return;
  const file = inverse.physical[0]!;
  if (file.patches.length !== 1) return;
  const patch = file.patches[0]!;
  return {
    path: file.path,
    documentId: file.documentId,
    start: patch.start,
    removed: file.source.slice(patch.start, patch.end),
    inserted: patch.replacement,
  };
}

export function rememberBlanks(
  entries: readonly Entry[],
  change: BoundChange,
  at: number,
  patchStart: number,
  project: VisualProjectSource | null | undefined,
) {
  const { documentId } = change;
  if (!project) return;
  const target = currentFile(project.files, change);
  if (!target?.file.owner) return;
  const path = target.path;
  const owner = target.file.owner;
  // A minimized splice can begin in the middle of the first paragraph.
  for (const entry of entries) {
    // Undoing a join can restore an empty include next to a change
    // owned by its parent. That change cannot transfer ownership.
    if (!entry.source && (!blanks.has(entry) || blanks.get(entry)?.documentId === documentId)) {
      const start = change.start + (at - patchStart);
      const blank: Blank = { path, documentId, version: owner.editVersion, start };
      if (boundaryOffset(project, at, blank, "left") === start) blank.neighbor = "left";
      else if (boundaryOffset(project, at, blank, "right") === start) blank.neighbor = "right";
      blanks.set(entry, blank);
    }
    at += entry.source.length + entry.gap.length;
  }
}

/** New content must have its final line endings before computing fields and gaps. */
export function normalizeLocalInsertion(
  project: VisualProjectSource | null | undefined,
  entry: Entry,
  at: number,
  text: string,
): string {
  if (!project) return text;
  const blank = blanks.get(entry);
  const contents = blank && currentFile(project.files, blank)?.file.contents;
  if (contents !== undefined) return withFileLineEnds(contents, text);
  const { id, source } = project.editorSnapshot;
  const assembled = entry.source.length
    ? { from: at, to: at + entry.source.length }
    : { from: Math.max(0, at - 1), to: Math.min(source.length, at + 1) };
  return project.map({ snapshotId: id, assembled })?.physical.normalizeInsertion?.(text) ?? text;
}

function writeBlank(
  project: VisualProjectSource,
  patch: LatexOwnedSourcePatch,
  owner: Blank,
): LatexVisualEditRequest | null {
  const snapshot = project.editorSnapshot;
  const target = currentFile(project.files, owner);
  if (!target?.file.owner || target.file.truncated) return null;
  const { path } = target;
  const { documentId, neighbor } = owner;
  let start = owner.start;
  if (!target.file.contents) start = 0;
  // At the start of both the file and the paper, an include immediately
  // to the right can leave neither adjacent character in this owner.
  else if (target.file.owner.editVersion !== owner.version && (start !== 0 || patch.start !== 0)) {
    const moved = neighbor && boundaryOffset(project, patch.start, owner, neighbor);
    if (moved === undefined) return null;
    start = moved;
  }
  const change = { path, documentId, start, removed: "", inserted: patch.replacement };
  const edit = replayEdit(snapshot.source, { changes: [change] }, project);
  return edit && { snapshot, edit };
}

/** Bind a local edit to its physical owner before handing it to the host. */
export function localRequest(
  project: VisualProjectSource | null | undefined,
  snapshot: LatexEditorSourceSnapshot,
  step: Step,
  forward: boolean,
  at: number,
  length: number,
  patch: LatexOwnedSourcePatch,
): LatexVisualEditRequest | null {
  const before = forward ? step.before : step.after;
  const after = forward ? step.after : step.before;
  if (step.inverse) {
    const edit = replayEdit(snapshot.source, { changes: [step.inverse] }, project);
    return edit && { snapshot, edit };
  }
  const blank = !length && before.items[0] && blanks.get(before.items[0]);
  if (blank && project?.files) return writeBlank(project, patch, blank);
  let expectedTarget: LatexVisualEditRequest["expectedTarget"];
  if (project) {
    // An empty paragraph has no bytes to prove ownership. Bind both
    // neighbors in one appearance and let the writer check insertion seams.
    let assembled = length
      ? { from: at, to: at + length }
      : { from: Math.max(0, at - 1), to: Math.min(snapshot.source.length, at + 1) };
    let physical = project.map({ snapshotId: snapshot.id, assembled })?.physical;
    // An environment can wrap an included file. Bind a verified field edit
    // to its own source, never a structural change spanning several owners.
    if (!physical && step.fieldRange) {
      const { from, beforeEnd, afterEnd } = step.fieldRange;
      const to = forward ? beforeEnd : afterEnd;
      if (from >= to || patch.start < at + from || patch.end > at + to) return null;
      // Indentation may come from the parent file. Only the bytes being
      // changed (or the adjacent character establishing insertion affinity)
      // need to belong to the same physical file.
      const insertion = patch.start === patch.end;
      const before = insertion && patch.insertionAffinity === "before";
      assembled = {
        from: patch.start - Number(before),
        to: patch.end + Number(insertion && !before),
      };
      if (assembled.from < at + from || assembled.to > at + to) return null;
      physical = project.map({ snapshotId: snapshot.id, assembled })?.physical;
    }
    if (!physical?.owner || physical.occurrence === undefined) return null;
    const delta = physical.from - assembled.from;
    expectedTarget = {
      path: physical.path,
      documentId: physical.owner.documentId,
      editVersion: physical.owner.editVersion,
      revision: physical.revision,
      occurrence: physical.occurrence,
      start: patch.start + delta,
      end: patch.end + delta,
    };
  }
  // Hint only when the entire patch belongs to a literal prose field
  // before and after the edit. A selection across markup needs reassembly.
  const withinProse = (entry: Entry, end: number) =>
    entry.block.node.type === "paragraph" &&
    !entry.view.generatedInvocation &&
    entry.view.fields.some((field, index) => {
      const offset = entry.ranges[index]!;
      return (
        !field.math &&
        !field.cell &&
        offset <= patch.start - at &&
        end <= offset + field.text.length &&
        entry.source.startsWith(field.text, offset)
      );
    });
  return {
    snapshot,
    edit: { source: snapshot.source, patches: [patch] },
    ...(expectedTarget ? { expectedTarget } : {}),
    // Hint only. The project writer still checks the exact patch, active
    // owner, unique span, setup and paragraph boundaries.
    ...(expectedTarget &&
    before.items.length === 1 &&
    after.items.length === 1 &&
    withinProse(before.items[0]!, patch.end - at) &&
    withinProse(after.items[0]!, patch.start - at + patch.replacement.length)
      ? { paragraph: { from: at, to: at + length } }
      : {}),
  };
}

export function samePatchedSource(
  next: string,
  old: string,
  at: number,
  removed: number,
  inserted: string,
): boolean {
  if (next.length !== old.length - removed + inserted.length) return false;
  if (next.slice(at, at + inserted.length) !== inserted) return false;
  if (at > 0 && next.slice(0, at) !== old.slice(0, at)) return false;
  const oldTail = at + removed;
  const nextTail = at + inserted.length;
  return oldTail === old.length || next.slice(nextTail) === old.slice(oldTail);
}

// Only skip recounting if the *entire* patch is one ordinary, still
// nonempty field. Positions alone can't distinguish typing from changing
// a label, a command boundary, an alignment row or a generated argument.
export function changedOnlyWords(before: Entry, after: Entry) {
  const i = before.view.fields.findIndex((f, j) => f.text !== after.view.fields[j]?.text);
  const a = before.view.fields[i];
  const b = after.view.fields[i];
  if (!a || !b || a.address || b.address || a.math !== b.math) return false;
  const at = before.ranges[i];
  if (at === undefined || at !== after.ranges[i] || before.source[at - 1] === "{") return false;
  const words = /^[\p{L}\p{M}\p{N} .,!?+-]+$/u;
  return (
    words.test(a.text) &&
    words.test(b.text) &&
    a.text.trim() !== "" &&
    b.text.trim() !== "" &&
    before.source.startsWith(a.text, at) &&
    samePatchedSource(after.source, before.source, at, a.text.length, b.text)
  );
}

// An equation or heading can interrupt an ordinary paragraph without a
// blank line. Once it disappears, the compiler owns the new paragraph
// boundaries. The isolated replacement cannot tell us where they fall.
export function joinsNeighbor(blocks: readonly Entry[], at: number, before: Slice, after: Slice) {
  const prose = (entry: Entry | undefined) =>
    !!entry?.source && (entry.block.node.type === "paragraph" || entry.view.richParagraph);
  const left = blocks[at - 1];
  const right = blocks[at + before.items.length];
  const first = after.items[0];
  const last = after.items.at(-1);
  if (!first || !last) {
    return (
      !!left &&
      prose(left) &&
      prose(right) &&
      !hasBlankLine(left.gap + (before.items.at(-1)?.gap ?? ""))
    );
  }
  return (
    (!!left && prose(left) && prose(first) && !prose(before.items[0]) && !hasBlankLine(left.gap)) ||
    (prose(right) && prose(last) && !prose(before.items.at(-1)) && !hasBlankLine(last.gap))
  );
}

// TeX ends an unterminated input line at EOF. An edit which adds or
// removes a final newline changes this synthetic separator too. Preserve
// the empty paragraph and caret only if the full surrounding source agrees.
export function reconcileGap(
  old: string,
  next: string,
  at: number,
  removed: number,
  inserted: string,
  before: Slice,
  after: Slice,
) {
  const previous = before.items.at(-1);
  const tail = after.items.at(-1);
  if (!previous || !tail || previous === tail) return false;
  // Newly authored separators are inside the patch. Only the remainder
  // of the old gap can gain or lose an assembler-generated line ending.
  const suffix = previous.gap.slice(before.trailing?.length ?? 0);
  const prefix = after.trailing ?? "";
  if (old[at + removed] === "\n" && samePatchedSource(next, old, at, removed + 1, inserted)) {
    tail.gap = prefix + suffix.slice(1);
    return true;
  }
  if (samePatchedSource(next, old, at, removed, inserted + "\n")) {
    tail.gap = prefix + "\n" + suffix;
    return true;
  }
  return false;
}
