import type { JSONContent } from "@tiptap/core";
import type { LatexOwnedSourcePatch } from "./latexSourceEditPlan";

interface PieceUnit {
  readonly key: string;
  readonly node: JSONContent;
  readonly from: number;
  readonly to: number;
}

const raw = (node: JSONContent) => String(node.attrs?.raw ?? "");

/** The longest common subsequence of two key lists, as index pairs. */
function commonPairs(a: readonly string[], b: readonly string[]): [number, number][] {
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lengths[i]![j] =
        a[i] === b[j]
          ? lengths[i + 1]![j + 1]! + 1
          : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/**
 * A paragraph change that only removes, adds or moves whole pieces, written from their own
 * bytes: a removed piece's range goes, an added piece's source goes in at its place, and
 * nothing else changes. Undefined when other content changed too; null when unproved.
 */
export function latexPieceOnlySource(
  source: string,
  range: { readonly from: number; readonly to: number },
  old: readonly PieceUnit[],
  next: readonly JSONContent[],
  keys: readonly string[],
  piece: (node: JSONContent) => boolean,
  reads: (candidate: string) => boolean,
): string | null | undefined {
  const plain = (units: readonly { key: string; piece: boolean }[]) =>
    units.flatMap((unit) => (unit.piece ? [] : [unit.key]));
  const was = old.map((unit) => ({ key: unit.key, piece: piece(unit.node) }));
  const now = next.map((node, index) => ({ key: keys[index]!, piece: piece(node) }));
  if (!was.some((unit) => unit.piece) && !now.some((unit) => unit.piece)) return undefined;
  if (plain(was).join("\u0000") !== plain(now).join("\u0000")) return undefined;
  // A piece stays when its key and the plain units before it are the same.
  const slotted = (units: typeof was) => {
    let slot = 0;
    return units.flatMap((unit, index) => {
      if (unit.piece) return [{ index, key: `${slot}\u0000${unit.key}` }];
      slot += 1;
      return [];
    });
  };
  const before = slotted(was);
  const after = slotted(now);
  const pairs = commonPairs(
    before.map((entry) => entry.key),
    after.map((entry) => entry.key),
  );
  if (pairs.length === before.length && pairs.length === after.length) return undefined;
  // Each unit of the new paragraph that was already there, by its old index.
  const oldOf = new Map<number, number>();
  for (const [i, j] of pairs) oldOf.set(after[j]!.index, before[i]!.index);
  let oldAt = 0;
  for (const [index, unit] of now.entries()) {
    if (unit.piece) continue;
    while (was[oldAt]!.piece) oldAt++;
    oldOf.set(index, oldAt++);
  }
  const kept = new Set(pairs.map(([i]) => before[i]!.index));
  const removed = before
    .filter((entry) => !kept.has(entry.index))
    .map((entry) => old[entry.index]!);
  if (
    removed.some((unit) => !raw(unit.node) || source.slice(unit.from, unit.to) !== raw(unit.node))
  )
    return null;
  // Added pieces between the same two kept units go in together, in order.
  const groups: { text: string; places: number[] }[] = [];
  let last = -1;
  for (const [index, node] of next.entries()) {
    if (oldOf.has(index)) continue;
    if (!raw(node)) return null;
    if (last === index - 1 && groups.length) {
      groups.at(-1)!.text += raw(node);
      last = index;
      continue;
    }
    let left = index - 1;
    while (left >= 0 && !oldOf.has(left)) left--;
    let right = index + 1;
    while (right < next.length && !oldOf.has(right)) right++;
    const start = left < 0 ? range.from : old[oldOf.get(left)!]!.to;
    const end = right >= next.length ? range.to : old[oldOf.get(right)!]!.from;
    groups.push({ text: raw(node), places: start === end ? [start] : [start, end] });
    last = index;
  }
  if (groups.length > 4) return null;
  const write = (choice: readonly number[]) => {
    const edits = [
      ...removed.map((unit) => ({ at: unit.from, end: unit.to, text: "" })),
      ...groups.map((group, index) => ({
        at: choice[index]!,
        end: choice[index]!,
        text: group.text,
      })),
    ].sort((a, b) => a.at - b.at || a.end - b.end);
    let result = "";
    let cursor = 0;
    for (const edit of edits) {
      if (edit.at < cursor) return null;
      result += source.slice(cursor, edit.at) + edit.text;
      cursor = edit.end;
    }
    return result + source.slice(cursor);
  };
  const choices = groups.reduce<number[][]>(
    (all, group) => all.flatMap((choice) => group.places.map((place) => [...choice, place])),
    [[]],
  );
  for (const choice of choices) {
    const candidate = write(choice);
    if (candidate !== null && reads(candidate)) return candidate;
  }
  return null;
}

/**
 * A changed range in which one piece moved, as two writes: its bytes leave their place and
 * go in at the new one, and the text between keeps its bytes. Null for any other change.
 */
export function latexPieceMovePatches(
  source: string,
  from: number,
  to: number,
  replacement: string,
  pieces: readonly string[],
): LatexOwnedSourcePatch[] | null {
  const original = source.slice(from, to);
  if (original.length !== replacement.length || original === replacement) return null;
  const places = (text: string, value: string) => {
    const found: number[] = [];
    for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + 1)) found.push(at);
    return found;
  };
  for (const piece of new Set(pieces)) {
    if (!piece) continue;
    for (const at of places(original, piece)) {
      const rest = original.slice(0, at) + original.slice(at + piece.length);
      for (const place of places(replacement, piece)) {
        if (replacement.slice(0, place) + replacement.slice(place + piece.length) !== rest)
          continue;
        const insert = from + (place <= at ? place : place + piece.length);
        const removal = {
          start: from + at,
          end: from + at + piece.length,
          expected: piece,
          replacement: "",
        };
        const insertion = {
          start: insert,
          end: insert,
          expected: "",
          replacement: piece,
          insertionAffinity: "before" as const,
        };
        return insert < removal.start ? [insertion, removal] : [removal, insertion];
      }
    }
  }
  return null;
}

/**
 * Patches whose edges fall inside a piece, written at its edges instead: the same result,
 * with the piece's bytes left whole. Unchanged when that would make two patches overlap.
 */
export function latexPatchesBesidePieces<Patch extends LatexOwnedSourcePatch>(
  source: string,
  patches: readonly Patch[],
  pieces: readonly { readonly from: number; readonly to: number }[],
): readonly LatexOwnedSourcePatch[] {
  const inside = (at: number) => pieces.find((piece) => piece.from < at && at < piece.to);
  const moved = patches.map((patch): LatexOwnedSourcePatch => {
    const first = inside(patch.start);
    const last = inside(patch.end);
    if (!first && !last) return patch;
    const start = Math.min(patch.start, first?.from ?? patch.start);
    const end = Math.max(patch.end, last?.to ?? patch.end);
    const original = source.slice(start, end);
    const replacement =
      source.slice(start, patch.start) + patch.replacement + source.slice(patch.end, end);
    let prefix = 0;
    while (
      prefix < original.length &&
      prefix < replacement.length &&
      original[prefix] === replacement[prefix]
    )
      prefix++;
    while (prefix > 0 && inside(start + prefix)) prefix--;
    let suffix = 0;
    while (
      suffix < original.length - prefix &&
      suffix < replacement.length - prefix &&
      original[original.length - 1 - suffix] === replacement[replacement.length - 1 - suffix]
    )
      suffix++;
    while (suffix > 0 && inside(end - suffix)) suffix--;
    return {
      ...patch,
      start: start + prefix,
      end: end - suffix,
      expected: original.slice(prefix, original.length - suffix),
      replacement: replacement.slice(prefix, replacement.length - suffix),
    };
  });
  return moved.every((patch, index) => !index || moved[index - 1]!.end <= patch.start)
    ? moved
    : patches;
}
