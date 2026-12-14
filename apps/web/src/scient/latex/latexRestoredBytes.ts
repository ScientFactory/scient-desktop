import {
  applyDocumentSourcePatches,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";
import {
  latexVisualNodeSignature,
  type LatexVisualDocument,
  type LatexVisualDocumentChange,
} from "./latexVisualDocument";

/** One range an earlier write replaced: where it stands now, what it wrote, what it took out. */
interface Piece {
  readonly from: number;
  readonly to: number;
  readonly inserted: string;
  readonly removed: string;
}

const LIMIT = 16;

const sorted = (patches: readonly DocumentSourcePatch[]) =>
  patches.toSorted((a, b) => a.start - b.start || a.end - b.end);

/** The pieces a write of `patches` makes, at their places in the source it leaves. */
function written(source: string, patches: readonly DocumentSourcePatch[]): Piece[] {
  let shift = 0;
  return sorted(patches).map((patch) => {
    const from = patch.start + shift;
    shift += patch.replacement.length - (patch.end - patch.start);
    return {
      from,
      to: from + patch.replacement.length,
      inserted: patch.replacement,
      removed: source.slice(patch.start, patch.end),
    };
  });
}

/** `record` after `patches`, or null when one of them changed a byte it wrote. */
function mapped(record: readonly Piece[], patches: readonly DocumentSourcePatch[]) {
  const pieces: Piece[] = [];
  for (const piece of record) {
    let shift = 0;
    for (const patch of patches) {
      if (patch.end <= piece.from) shift += patch.replacement.length - (patch.end - patch.start);
      else if (patch.start < piece.to) return null;
    }
    pieces.push({ ...piece, from: piece.from + shift, to: piece.to + shift });
  }
  return pieces;
}

/** Taking out all that a piece wrote. */
const whole = (piece: Piece): DocumentSourcePatch => ({
  start: piece.from,
  end: piece.to,
  replacement: "",
});

/** Taking out what a piece wrote beyond the bytes it kept at either end. */
function net(piece: Piece): DocumentSourcePatch {
  const { inserted, removed } = piece;
  let head = 0;
  while (head < inserted.length && head < removed.length && inserted[head] === removed[head])
    head++;
  let tail = 0;
  while (
    tail < inserted.length - head &&
    tail < removed.length - head &&
    inserted[inserted.length - 1 - tail] === removed[removed.length - 1 - tail]
  )
    tail++;
  return { start: piece.from + head, end: piece.to - tail, replacement: "" };
}

/** A split within formatting inserts the break and closes and reopens the
 * groups around it. A plain join takes out the break alone. Only when all
 * those delimiters came from this split may we take them back out too. */
function joinedSplit(piece: Piece): DocumentSourcePatch {
  const patch = net(piece);
  if (patch.end - patch.start !== piece.inserted.length - piece.removed.length) return patch;
  const added = piece.inserted.slice(patch.start - piece.from, patch.end - piece.from);
  const split = /^(\}+)(\r?\n\r?\n)((?:\\[a-zA-Z@]+\{)+)$/u.exec(added);
  if (!split || split[1]!.length !== split[3]!.split("{").length - 1) return patch;
  const start = patch.start + split[1]!.length;
  return { start, end: start + split[2]!.length, replacement: "" };
}

/**
 * The editor's own recent writes, so an edit that takes out exactly what one of them wrote
 * writes back the bytes it replaced. Only those records are kept: no document. An outside
 * change, Undo or Redo forgets them all.
 */
export function createLatexRestoredBytes() {
  let records: (readonly Piece[])[] = [];
  let produced: string | null = null;
  const restored = (
    base: LatexVisualDocument,
    change: LatexVisualDocumentChange | null,
    project: (source: string) => LatexVisualDocument,
  ): LatexVisualDocumentChange | null => {
    if (base.source !== produced) records = [];
    if (!change || change.edit.source !== base.source) {
      produced = change?.source ?? null;
      return change;
    }
    const patches = sorted(change.edit.patches);
    if (!patches.length) return change;
    let result = change;
    let undone = -1;
    // Only an edit that takes text out can undo a write; typing never does.
    if (
      patches.some((patch) => patch.end > patch.start) &&
      !change.edit.root?.patches.length &&
      !change.edit.physical?.length
    )
      for (let index = records.length - 1; index >= 0 && undone < 0; index--) {
        const record = records[index]!;
        // The edit is inside what that write wrote, and shows what was there before it.
        if (
          !patches.every((patch) =>
            record.some((piece) => piece.from <= patch.start && patch.end <= piece.to),
          ) ||
          !record.some((piece) => piece.inserted)
        )
          continue;
        const inverse = record.map((piece) => ({
          start: piece.from,
          end: piece.to,
          replacement: piece.removed,
        }));
        const source = applyDocumentSourcePatches(base.source, inverse);
        if (source === change.source) {
          undone = index;
          break;
        }
        // Only the write's own bytes are gone, in every piece, and nothing else changed.
        const exact = [whole, net, joinedSplit].some(
          (removal) =>
            applyDocumentSourcePatches(base.source, record.map(removal)) === change.source,
        );
        if (!exact) continue;
        const projection = source === base.source ? base : project(source);
        // Erasing a replacement is not Undo. Never bring back visible text the
        // user replaced, even if they erased every byte of the replacement.
        if (
          latexVisualNodeSignature(projection.content) !==
          latexVisualNodeSignature(change.projection.content)
        )
          continue;
        undone = index;
        result = { ...change, source, edit: { ...change.edit, patches: inverse }, projection };
      }
    const applied = sorted(result.edit.patches);
    records = records.flatMap((record, index) => {
      if (index === undone) return [];
      const next = mapped(record, applied);
      return next ? [next] : [];
    });
    if (undone < 0) records = [...records, written(base.source, applied)].slice(-LIMIT);
    produced = result.source;
    return result;
  };
  return {
    /** `change`, planned from `base`, with what an edit undone by hand had written back. */
    restore: restored,
    /** `plan`, with what an edit undone by hand had written back. */
    around:
      <Rest extends unknown[]>(
        plan: (
          source: string,
          document: LatexVisualDocument,
          ...rest: Rest
        ) => LatexVisualDocumentChange | null,
        project: (source: string) => LatexVisualDocument,
      ) =>
      (source: string, document: LatexVisualDocument, ...rest: Rest) =>
        restored(document, plan(source, document, ...rest), project),
    /** Forgets every write: the source changed from outside, or history moved. */
    forget: () => {
      records = [];
      produced = null;
    },
  };
}
