import { detachedSourceText } from "./detachedSourceText.ts";
import {
  DocumentSourcePatchError,
  validateDocumentSourcePatches,
  type DocumentSourcePatch,
} from "./sourcePatch.ts";

/**
 * A source patch that also carries the exact text it replaces, so it can be
 * inverted, composed and checked against the text it is applied to.
 */
export interface ExactSourcePatch {
  /** Inclusive UTF-16 offset in the text before the change. */
  readonly start: number;
  /** Exclusive UTF-16 offset in the text before the change. */
  readonly end: number;
  readonly replacement: string;
  /** The text `[start, end)` held before the change. */
  readonly removed: string;
}

/**
 * One accepted change to a document's working source. Every `editVersion`
 * step has exactly one, so views can follow the source patch by patch.
 */
export interface DocumentSourceChange {
  readonly fromVersion: number;
  readonly toVersion: number;
  /** Ordered and exact, relative to the source at `fromVersion`. May be empty. */
  readonly patches: readonly ExactSourcePatch[];
  /** The view or tool that made it: "source", "rendered", "history", "external", "recovery"… */
  readonly origin: string;
  /** `external` covers merged and adopted disk changes; they are never undo steps. */
  readonly kind: "edit" | "undo" | "redo" | "external";
}

/** The composed change between two versions. */
export interface DocumentSourceChangeSpan {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly patches: readonly ExactSourcePatch[];
}

/** A selection in source offsets, mapped through every later change. */
export interface DocumentSelection {
  readonly anchor: number;
  readonly head: number;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Whether a boundary between `before` and `after` keeps surrogate pairs and
 * CRLF whole. `undefined` is an unknown character, so a boundary next to one is
 * safe only when the known side cannot start or end a pair. `""` is the edge of
 * the text, which is always safe.
 */
function safeBetween(before: string | undefined, after: string | undefined): boolean {
  if (before === "" || after === "") return true;
  if (before === undefined && after === undefined) return false;
  if (before === undefined) {
    const right = after!.charCodeAt(0);
    return !(right === 10 || isLowSurrogate(right));
  }
  const left = before.charCodeAt(before.length - 1);
  if (after === undefined) return !(left === 13 || isHighSurrogate(left));
  const right = after.charCodeAt(0);
  if (isHighSurrogate(left) && isLowSurrogate(right)) return false;
  return !(left === 13 && right === 10);
}

/**
 * Shrink a patch to the text that actually changes, without moving a boundary
 * inside a surrogate pair or a CRLF on either side of the change.
 */
function minimize(
  patch: ExactSourcePatch,
  charBefore: string | undefined,
  charAfter: string | undefined,
): ExactSourcePatch | null {
  const { removed, replacement } = patch;
  if (removed === replacement) return null;
  const limit = Math.min(removed.length, replacement.length);
  let prefix = 0;
  while (prefix < limit && removed.charCodeAt(prefix) === replacement.charCodeAt(prefix))
    prefix += 1;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    removed.charCodeAt(removed.length - 1 - suffix) ===
      replacement.charCodeAt(replacement.length - 1 - suffix)
  )
    suffix += 1;
  // Back off until both boundaries are safe in the old and the new text.
  const startSafe = (count: number) =>
    count === 0 ||
    (safeBetween(removed.slice(count - 1, count), removed.slice(count, count + 1) || charAfter) &&
      safeBetween(
        replacement.slice(count - 1, count),
        replacement.slice(count, count + 1) || charAfter,
      ));
  while (prefix > 0 && !startSafe(prefix)) prefix -= 1;
  const endSafe = (count: number) => {
    if (count === 0) return true;
    const removedAt = removed.length - count;
    const replacementAt = replacement.length - count;
    return (
      safeBetween(
        removed.slice(removedAt - 1, removedAt) || charBefore,
        removed.slice(removedAt, removedAt + 1),
      ) &&
      safeBetween(
        replacement.slice(replacementAt - 1, replacementAt) || charBefore,
        replacement.slice(replacementAt, replacementAt + 1),
      )
    );
  };
  while (suffix > 0 && !endSafe(suffix)) suffix -= 1;
  if (prefix === 0 && suffix === 0) return patch;
  return {
    start: patch.start + prefix,
    end: patch.end - suffix,
    removed: removed.slice(prefix, removed.length - suffix),
    replacement: replacement.slice(prefix, replacement.length - suffix),
  };
}

/**
 * Canonical form: ordered, separated by at least one untouched character,
 * no no-ops, each patch minimal. `context(offset)` returns the character of the
 * text before the change at `offset`, for boundary safety; callers without it
 * get conservative minimization (only inside the patch).
 */
function canonical(
  patches: readonly ExactSourcePatch[],
  context?: (offset: number) => string | undefined,
): ExactSourcePatch[] {
  const merged: ExactSourcePatch[] = [];
  for (const patch of patches) {
    const previous = merged.at(-1);
    if (previous !== undefined && patch.start <= previous.end) {
      merged[merged.length - 1] = {
        start: previous.start,
        end: patch.end,
        removed: previous.removed + patch.removed,
        replacement: previous.replacement + patch.replacement,
      };
    } else merged.push(patch);
  }
  const result: ExactSourcePatch[] = [];
  for (const patch of merged) {
    const small = minimize(patch, context?.(patch.start - 1), context?.(patch.end));
    if (small !== null) result.push(small);
  }
  return result;
}

/** Patches outlive the text they were cut from: keep only their own code units. */
function detachedPatch(patch: ExactSourcePatch): ExactSourcePatch {
  return {
    start: patch.start,
    end: patch.end,
    removed: detachedSourceText(patch.removed),
    replacement: detachedSourceText(patch.replacement),
  };
}

/**
 * Validate planned patches against `source` (all or none) and return their
 * exact canonical form. Throws `DocumentSourcePatchError`.
 */
export function exactSourcePatches(
  source: string,
  patches: ReadonlyArray<DocumentSourcePatch>,
): ExactSourcePatch[] {
  const ordered = validateDocumentSourcePatches(source, patches);
  return canonical(
    ordered.map((patch) => ({
      start: patch.start,
      end: patch.end,
      replacement: patch.replacement,
      removed: source.slice(patch.start, patch.end),
    })),
    (offset) => (offset < 0 || offset >= source.length ? "" : source[offset]),
  ).map(detachedPatch);
}

/** Apply exact patches after checking that each one still describes `source`. */
/** Throws unless `patches` are ordered, in bounds and remove exactly what `source` holds there. */
export function checkExactSourcePatches(
  source: string,
  patches: ReadonlyArray<ExactSourcePatch>,
): void {
  let cursor = 0;
  for (const patch of patches) {
    if (patch.start < cursor || patch.end < patch.start || patch.end > source.length)
      throw new DocumentSourcePatchError("bounds", "Exact source patches are out of order.");
    if (source.slice(patch.start, patch.end) !== patch.removed)
      throw new DocumentSourcePatchError(
        "stale",
        `Source patch [${patch.start}, ${patch.end}) no longer matches the source.`,
      );
    cursor = patch.end;
  }
}

export function applyExactSourcePatches(
  source: string,
  patches: ReadonlyArray<ExactSourcePatch>,
): string {
  checkExactSourcePatches(source, patches);
  if (patches.length === 0) return source;
  let cursor = 0;
  let output = "";
  for (const patch of patches) {
    output += source.slice(cursor, patch.start) + patch.replacement;
    cursor = patch.end;
  }
  return output + source.slice(cursor);
}

/** The patches that undo `patches`, relative to the text they produce. */
export function invertSourcePatches(patches: ReadonlyArray<ExactSourcePatch>): ExactSourcePatch[] {
  let delta = 0;
  return patches.map((patch) => {
    const start = patch.start + delta;
    delta += patch.replacement.length - (patch.end - patch.start);
    return {
      start,
      end: start + patch.replacement.length,
      replacement: patch.removed,
      removed: patch.replacement,
    };
  });
}

/** How much `patches` lengthen the text. */
export function sourcePatchDelta(patches: ReadonlyArray<ExactSourcePatch>): number {
  let delta = 0;
  for (const patch of patches) delta += patch.replacement.length - (patch.end - patch.start);
  return delta;
}

/**
 * Map an offset of the text before `patches` to the text after them. With
 * `assoc` -1 a position inside or at a changed range sticks to its start; with
 * +1 it moves past the inserted text.
 */
export function mapSourceOffset(
  patches: ReadonlyArray<ExactSourcePatch>,
  offset: number,
  assoc: -1 | 1 = 1,
): number {
  let delta = 0;
  for (const patch of patches) {
    const before =
      patch.end < offset || (patch.end === offset && (patch.start < patch.end || assoc > 0));
    if (before) {
      delta += patch.replacement.length - (patch.end - patch.start);
      continue;
    }
    if (patch.start > offset || (patch.start === offset && assoc < 0)) break;
    return patch.start + delta + (assoc < 0 ? 0 : patch.replacement.length);
  }
  return offset + delta;
}

export function mapDocumentSelection(
  patches: ReadonlyArray<ExactSourcePatch>,
  selection: DocumentSelection,
): DocumentSelection {
  if (selection.anchor === selection.head) {
    const caret = mapSourceOffset(patches, selection.head, 1);
    return { anchor: caret, head: caret };
  }
  const from = Math.min(selection.anchor, selection.head);
  const to = Math.max(selection.anchor, selection.head);
  // Text inserted at a range's edges stays outside it; text replacing the
  // range's own start stays inside it.
  const replacedAtStart = patches.some((patch) => patch.start === from && patch.end > patch.start);
  const mappedFrom = mapSourceOffset(patches, from, replacedAtStart ? -1 : 1);
  const mappedTo = Math.max(mappedFrom, mapSourceOffset(patches, to, -1));
  return selection.anchor <= selection.head
    ? { anchor: mappedFrom, head: mappedTo }
    : { anchor: mappedTo, head: mappedFrom };
}

interface Interval {
  readonly from: number;
  readonly to: number;
  readonly first: boolean;
  readonly patch: ExactSourcePatch;
  /** For a first-change interval, how much earlier first changes moved its start. */
  readonly delta: number;
}

/**
 * One set of patches whose effect equals applying `first`, then `second`
 * (which is relative to the text `first` produces). Exact: removed text comes
 * from the original text.
 */
export function composeSourcePatches(
  first: ReadonlyArray<ExactSourcePatch>,
  second: ReadonlyArray<ExactSourcePatch>,
): ExactSourcePatch[] {
  if (second.length === 0) return [...first];
  if (first.length === 0) return [...second];
  return composeAttached(first, second).map(detachedPatch);
}

/**
 * The composition of consecutive changes, each relative to the text the one
 * before it produced. Pairs are composed level by level, so many scattered
 * changes cost about n log n rather than n² for a left-to-right fold.
 */
export function composeSourcePatchSequence(
  changes: ReadonlyArray<ReadonlyArray<ExactSourcePatch>>,
): ExactSourcePatch[] {
  let level = changes.filter((patches) => patches.length > 0);
  if (level.length === 0) return [];
  if (level.length === 1) return [...level[0]!];
  while (level.length > 1) {
    const next: ReadonlyArray<ExactSourcePatch>[] = [];
    for (let index = 0; index < level.length; index += 2) {
      const right = level[index + 1];
      next.push(right === undefined ? level[index]! : composeAttached(level[index]!, right));
    }
    level = next;
  }
  // Intermediate levels share text with their inputs; copy only the result.
  return level[0]!.map(detachedPatch);
}

function byPosition(left: Interval, right: Interval): number {
  return left.from - right.from || left.to - right.to;
}

/** Index of the last interval whose start is at or before `position`, or -1. */
function lastStartingBy(intervals: readonly Interval[], position: number): number {
  let low = 0;
  let high = intervals.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (intervals[middle]!.from <= position) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** Both inputs non-empty and canonical; the result is canonical but shares text with them. */
function composeAttached(
  first: ReadonlyArray<ExactSourcePatch>,
  second: ReadonlyArray<ExactSourcePatch>,
): ExactSourcePatch[] {
  const firstIntervals: Interval[] = [];
  let delta = 0;
  for (const patch of first) {
    const from = patch.start + delta;
    firstIntervals.push({ from, to: from + patch.replacement.length, first: true, patch, delta });
    delta += patch.replacement.length - (patch.end - patch.start);
  }
  const secondIntervals: Interval[] = second.map((patch) => ({
    from: patch.start,
    to: patch.end,
    first: false,
    patch,
    delta: 0,
  }));
  // Each side is already in order: merge them, first-change intervals first on ties.
  const intervals: Interval[] = [];
  let left = 0;
  let right = 0;
  while (left < firstIntervals.length || right < secondIntervals.length) {
    const take =
      right >= secondIntervals.length ||
      (left < firstIntervals.length &&
        byPosition(firstIntervals[left]!, secondIntervals[right]!) <= 0);
    intervals.push(take ? firstIntervals[left++]! : secondIntervals[right++]!);
  }

  const result: ExactSourcePatch[] = [];
  // Net length change of the first-change patches wholly before the current cluster.
  let shift = 0;
  let index = 0;
  while (index < intervals.length) {
    const cluster: Interval[] = [intervals[index]!];
    let clusterEnd = intervals[index]!.to;
    index += 1;
    while (index < intervals.length && intervals[index]!.from <= clusterEnd) {
      cluster.push(intervals[index]!);
      clusterEnd = Math.max(clusterEnd, intervals[index]!.to);
      index += 1;
    }
    const clusterStart = cluster[0]!.from;
    const firsts = cluster.filter((interval) => interval.first);
    const seconds = cluster.filter((interval) => !interval.first);
    // The middle text, as the first change produced it. Each side's intervals
    // are ordered and disjoint, so the one covering a position is found by search.
    const middleText = (from: number, to: number): string => {
      let text = "";
      let position = from;
      while (position < to) {
        const ownerIndex = lastStartingBy(firsts, position);
        const owner = firsts[ownerIndex];
        if (owner !== undefined && position < owner.to) {
          const until = Math.min(to, owner.to);
          text += owner.patch.replacement.slice(position - owner.from, until - owner.from);
          position = until;
          continue;
        }
        const covering = seconds[lastStartingBy(seconds, position)];
        if (covering === undefined || position >= covering.to)
          throw new Error("Composed source patches left an unknown gap.");
        const nextFirst = firsts[ownerIndex + 1];
        const until = Math.min(to, covering.to, nextFirst?.from ?? to);
        text += covering.patch.removed.slice(position - covering.from, until - covering.from);
        position = until;
      }
      return text;
    };
    // The original text: untouched middle pieces plus what the first change removed.
    let removed = "";
    let position = clusterStart;
    for (const interval of firsts) {
      removed += middleText(position, interval.from) + interval.patch.removed;
      position = interval.to;
    }
    removed += middleText(position, clusterEnd);
    let replacement = "";
    position = clusterStart;
    for (const interval of seconds) {
      replacement += middleText(position, interval.from) + interval.patch.replacement;
      position = interval.to;
    }
    replacement += middleText(position, clusterEnd);
    const firstStart = firsts[0];
    const firstEnd = firsts.at(-1);
    const start =
      firstStart !== undefined && firstStart.from === clusterStart
        ? firstStart.patch.start
        : clusterStart - shift;
    for (const interval of firsts)
      shift += interval.patch.replacement.length - (interval.patch.end - interval.patch.start);
    const end =
      firstEnd !== undefined && firstEnd.to === clusterEnd
        ? firstEnd.patch.end
        : clusterEnd - shift;
    result.push({ start, end, removed, replacement });
  }
  return canonical(result);
}

/**
 * `patches` moved over `over`, when both describe the same text. Null when
 * they touch the same text (or insert at the same point), where no order is
 * certainly right. An insertion at the edge of a replaced range stays outside it.
 */
export function rebaseSourcePatches(
  patches: ReadonlyArray<ExactSourcePatch>,
  over: ReadonlyArray<ExactSourcePatch>,
): ExactSourcePatch[] | null {
  if (over.length === 0) return [...patches];
  const result: ExactSourcePatch[] = [];
  let index = 0;
  let delta = 0;
  for (const patch of patches) {
    while (index < over.length) {
      const other = over[index]!;
      const otherBefore =
        other.end < patch.start ||
        (other.end === patch.start &&
          !(other.start === other.end && patch.start === patch.end) &&
          (other.start < other.end || patch.start < patch.end));
      if (!otherBefore) break;
      delta += other.replacement.length - (other.end - other.start);
      index += 1;
    }
    const other = over[index];
    if (other !== undefined) {
      const bothInsert =
        other.start === other.end && patch.start === patch.end && other.start === patch.start;
      const intersects = other.start < patch.end && patch.start < other.end;
      const insertionInside =
        (other.start === other.end && other.start > patch.start && other.start < patch.end) ||
        (patch.start === patch.end && patch.start > other.start && patch.start < other.end);
      if (bothInsert || intersects || insertionInside) return null;
    }
    result.push({ ...patch, start: patch.start + delta, end: patch.end + delta });
  }
  return result;
}

/** Length of the common prefix, compared in native slices rather than per character. */
function commonPrefix(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let low = 0;
  let step = 1024;
  while (low < limit) {
    const size = Math.min(step, limit - low);
    if (left.slice(low, low + size) === right.slice(low, low + size)) {
      low += size;
      step *= 2;
      continue;
    }
    if (size === 1) break;
    step = Math.max(1, Math.floor(size / 2));
  }
  return low;
}

function commonSuffix(left: string, right: string, limit: number): number {
  let low = 0;
  let step = 1024;
  while (low < limit) {
    const size = Math.min(step, limit - low);
    if (
      left.slice(left.length - low - size, left.length - low) ===
      right.slice(right.length - low - size, right.length - low)
    ) {
      low += size;
      step *= 2;
      continue;
    }
    if (size === 1) break;
    step = Math.max(1, Math.floor(size / 2));
  }
  return low;
}

/**
 * Where two texts differ, as one range: `[start, end)` of `before` became `[start, afterEnd)` of
 * `after`. Smallest such range whose edges split no surrogate pair or CRLF on either side; equal
 * texts give an empty range at their end. Offsets only, so callers slice what they keep.
 */
export interface SourceStringChange {
  readonly start: number;
  readonly end: number;
  readonly afterEnd: number;
}

function splitsPair(text: string, offset: number): boolean {
  return offset > 0 && offset < text.length && !safeBetween(text[offset - 1], text[offset]);
}

/** The changed range between two texts; cost is native string comparison, not a char loop. */
export function sourceStringChange(before: string, after: string): SourceStringChange {
  let start = commonPrefix(before, after);
  while (start > 0 && (splitsPair(before, start) || splitsPair(after, start))) start -= 1;
  const suffix = commonSuffix(before, after, Math.min(before.length, after.length) - start);
  let end = before.length - suffix;
  let afterEnd = after.length - suffix;
  while (end < before.length && (splitsPair(before, end) || splitsPair(after, afterEnd))) {
    end += 1;
    afterEnd += 1;
  }
  return { start, end, afterEnd };
}

/**
 * The single smallest patch turning `before` into `after`, by common prefix and suffix. Its
 * text is detached: callers keep it in records that outlive both texts.
 */
export function diffSourceStrings(before: string, after: string): ExactSourcePatch[] {
  if (before === after) return [];
  const { start, end, afterEnd } = sourceStringChange(before, after);
  return [
    detachedPatch({
      start,
      end,
      removed: before.slice(start, end),
      replacement: after.slice(start, afterEnd),
    }),
  ];
}

function sameSpan(
  left: string,
  leftStart: number,
  right: string,
  rightStart: number,
  length: number,
) {
  return (
    length === 0 ||
    left.slice(leftStart, leftStart + length) === right.slice(rightStart, rightStart + length)
  );
}

/**
 * Whether `patches`, ordered against `before`, take it to exactly `after`: each removes what
 * `before` holds there, and every untouched span and replacement lands where `after` has it.
 * Compares spans in place; the patched text is never built.
 */
export function sourcePatchesReach(
  before: string,
  patches: ReadonlyArray<ExactSourcePatch>,
  after: string,
): boolean {
  if (before.length + sourcePatchDelta(patches) !== after.length) return false;
  let cursor = 0;
  let at = 0;
  for (const patch of patches) {
    if (patch.start < cursor || patch.end < patch.start || patch.end > before.length) return false;
    if (patch.removed.length !== patch.end - patch.start) return false;
    if (!sameSpan(before, cursor, after, at, patch.start - cursor)) return false;
    at += patch.start - cursor;
    if (!before.startsWith(patch.removed, patch.start)) return false;
    if (!after.startsWith(patch.replacement, at)) return false;
    at += patch.replacement.length;
    cursor = patch.end;
  }
  return sameSpan(before, cursor, after, at, before.length - cursor);
}

/** Lines with their terminators (CRLF, CR or LF), so joining them gives the text back. */
function splitLines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 10 || code === 13) {
      if (code === 13 && text.charCodeAt(index + 1) === 10) index += 1;
      lines.push(text.slice(start, index + 1));
      start = index + 1;
    }
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

interface LineHunk {
  readonly beforeStart: number;
  readonly beforeEnd: number;
  readonly afterStart: number;
  readonly afterEnd: number;
}

/**
 * Myers' shortest edit script over line ids, giving up after `maxCost`
 * insertions plus deletions. Memory is O(cost²), time O((n + m) · cost).
 */
function lineHunks(before: Int32Array, after: Int32Array, maxCost: number): LineHunk[] | null {
  const n = before.length;
  const m = after.length;
  const max = Math.min(n + m, maxCost);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d += 1) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && before[x] === after[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;
  // Walk back, collecting runs of equal lines; hunks are the gaps between them.
  const matches: LineMatch[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    const window = trace[d]!;
    const at = (k: number) => window[k + d + 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const previousK = down ? k + 1 : k - 1;
    const previousX = at(previousK);
    const previousY = previousX - previousK;
    const middleX = down ? previousX : previousX + 1;
    if (x > middleX) matches.push({ x: middleX, y: middleX - k, length: x - middleX });
    x = previousX;
    y = previousY;
  }
  if (x > 0) matches.push({ x: 0, y: 0, length: x });
  matches.reverse();
  return hunksBetween(matches, n, m);
}

interface LineMatch {
  readonly x: number;
  readonly y: number;
  readonly length: number;
}

/** The changed ranges between ordered runs of equal lines. */
function hunksBetween(matches: readonly LineMatch[], n: number, m: number): LineHunk[] {
  const hunks: LineHunk[] = [];
  let beforeAt = 0;
  let afterAt = 0;
  for (const match of [...matches, { x: n, y: m, length: 0 }]) {
    if (match.x > beforeAt || match.y > afterAt)
      hunks.push({
        beforeStart: beforeAt,
        beforeEnd: match.x,
        afterStart: afterAt,
        afterEnd: match.y,
      });
    beforeAt = match.x + match.length;
    afterAt = match.y + match.length;
  }
  return hunks;
}

/**
 * Past the edit-distance bound: align on lines that occur once on each side,
 * in their longest common order, extended over equal neighbours. Repeated
 * lines never anchor. Null when no line is shared that way.
 */
function anchoredHunks(before: Int32Array, after: Int32Array, idCount: number): LineHunk[] | null {
  const n = before.length;
  const m = after.length;
  const countBefore = new Int32Array(idCount);
  const countAfter = new Int32Array(idCount);
  const afterIndex = new Int32Array(idCount);
  for (const id of before) countBefore[id]! += 1;
  for (let y = 0; y < m; y += 1) {
    countAfter[after[y]!]! += 1;
    afterIndex[after[y]!] = y;
  }
  const xs: number[] = [];
  const ys: number[] = [];
  for (let x = 0; x < n; x += 1) {
    const id = before[x]!;
    if (countBefore[id] === 1 && countAfter[id] === 1) {
      xs.push(x);
      ys.push(afterIndex[id]!);
    }
  }
  if (xs.length === 0) return null;
  // Longest increasing run of after-positions (patience sorting).
  const tails: number[] = [];
  const previous = new Int32Array(xs.length).fill(-1);
  for (let index = 0; index < ys.length; index += 1) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (ys[tails[middle]!]! < ys[index]!) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tails[low - 1]!;
    tails[low] = index;
  }
  const anchors: number[] = [];
  for (let index = tails.at(-1)!; index >= 0; index = previous[index]!) anchors.push(index);
  anchors.reverse();
  const matches: LineMatch[] = [];
  let lowX = 0;
  let lowY = 0;
  for (const anchor of anchors) {
    let x = xs[anchor]!;
    let y = ys[anchor]!;
    // Already inside the previous run: equal lines there pair up the same way.
    if (x < lowX) continue;
    while (x > lowX && y > lowY && before[x - 1] === after[y - 1]) {
      x -= 1;
      y -= 1;
    }
    let endX = xs[anchor]! + 1;
    let endY = ys[anchor]! + 1;
    while (endX < n && endY < m && before[endX] === after[endY]) {
      endX += 1;
      endY += 1;
    }
    matches.push({ x, y, length: endX - x });
    lowX = endX;
    lowY = endY;
  }
  return hunksBetween(matches, n, m);
}

/**
 * Exact patches from `before` to `after` at line granularity, separate places
 * kept separate, within the region between common prefix and suffix. Past
 * `maxCost` it anchors on unique lines; with none, the region is one patch.
 */
export function diffSourceLines(
  before: string,
  after: string,
  options: { readonly maxCost?: number } = {},
): ExactSourcePatch[] {
  const coarse = diffSourceStrings(before, after);
  const patch = coarse[0];
  if (patch === undefined) return [];
  // Widen to whole lines so line ids compare equal lines only.
  const lineStart = (text: string, offset: number) => {
    let start = offset;
    while (start > 0 && text[start - 1] !== "\n" && text[start - 1] !== "\r") start -= 1;
    return start;
  };
  const start = lineStart(before, patch.start);
  const delta = after.length - before.length;
  let end = patch.end;
  while (
    end < before.length &&
    before[end - 1] !== "\n" &&
    !(before[end - 1] === "\r" && before[end] !== "\n")
  )
    end += 1;
  const beforeLines = splitLines(before.slice(start, end));
  const afterLines = splitLines(after.slice(start, end + delta));
  if (beforeLines.length <= 1 || afterLines.length <= 1) return coarse;
  return diffPieces(before, start, beforeLines, afterLines, options.maxCost ?? 1_000) ?? coarse;
}

/** Exact patches from `before` to `after` by word, each narrowed to the characters it changes. */
export function diffSourceWords(before: string, after: string): ExactSourcePatch[] {
  return diffSourceLines(before, after).flatMap((line) => {
    const words = (text: string) => text.match(/\\?[\p{L}\p{M}\p{N}]+|\r\n|./gsu) ?? [];
    const patches = diffPieces(
      before,
      line.start,
      words(line.removed),
      words(line.replacement),
      1_000,
    );
    return (patches ?? [line]).flatMap((word) =>
      diffSourceStrings(word.removed, word.replacement).map((patch) => ({
        ...patch,
        start: patch.start + word.start,
        end: patch.end + word.start,
      })),
    );
  });
}

/** Patches between two runs of pieces, the first of them at `start` in `source`. */
function diffPieces(
  source: string,
  start: number,
  beforePieces: readonly string[],
  afterPieces: readonly string[],
  maxCost: number,
): ExactSourcePatch[] | null {
  const ids = new Map<string, number>();
  const idOf = (piece: string) => {
    let id = ids.get(piece);
    if (id === undefined) ids.set(piece, (id = ids.size));
    return id;
  };
  const beforeIds = Int32Array.from(beforePieces, idOf);
  const afterIds = Int32Array.from(afterPieces, idOf);
  const hunks =
    lineHunks(beforeIds, afterIds, maxCost) ?? anchoredHunks(beforeIds, afterIds, ids.size);
  if (hunks === null) return null;
  const offsets = [start];
  for (const piece of beforePieces) offsets.push(offsets.at(-1)! + piece.length);
  return exactSourcePatches(
    source,
    hunks.map((hunk) => ({
      start: offsets[hunk.beforeStart]!,
      end: offsets[hunk.beforeEnd]!,
      replacement: afterPieces.slice(hunk.afterStart, hunk.afterEnd).join(""),
    })),
  );
}
