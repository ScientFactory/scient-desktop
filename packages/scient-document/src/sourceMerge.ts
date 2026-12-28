import { applyExactSourcePatches, diffSourceWords, type ExactSourcePatch } from "./sourceChange.ts";

const inWord = (char: string | undefined) => char !== undefined && /\S/u.test(char);

/**
 * The part of `base` a change may belong to: every word it touches, whole, because half of one
 * author's number is no number. Which of three equal lines was removed cannot be told from the
 * result, so the change also takes in the words beside it that it has itself.
 */
function placeOf(base: string, { start, end, removed, replacement }: ExactSourcePatch) {
  const wordStart = (at: number) => {
    while (inWord(base[at - 1])) at -= 1;
    return at;
  };
  const wordEnd = (at: number) => {
    while (inWord(base[at])) at += 1;
    return at;
  };
  const changesWord = (at: number) => inWord(removed.at(at)) || inWord(replacement.at(at));
  const from = changesWord(0) ? wordStart(start) : start;
  const to = changesWord(-1) ? wordEnd(end) : end;
  const after = base.slice(from, start) + replacement + base.slice(end, to);
  const words = new Set(`${base.slice(from, to)} ${after}`.split(/\s+/u));
  words.delete("");
  if (removed === "" || replacement === "") {
    // A word added after a space reads the same as that word and its space added before it.
    const text = removed || replacement;
    for (let at = 1; start > 0 && base[start - 1] === text.at(-at); at = (at % text.length) + 1)
      start -= 1;
    for (let at = 0; end < base.length && base[end] === text[at]; at = (at + 1) % text.length)
      end += 1;
  }
  start = Math.min(start, from);
  end = Math.max(end, to);
  for (;;) {
    let last = start;
    while (last > 0 && !inWord(base[last - 1])) last -= 1;
    const first = wordStart(last);
    if (!words.has(base.slice(first, last))) break;
    start = first;
  }
  for (;;) {
    let first = end;
    while (first < base.length && !inWord(base[first])) first += 1;
    const last = wordEnd(first);
    if (!words.has(base.slice(first, last))) break;
    end = last;
  }
  return { start: wordStart(start), end: wordEnd(end) };
}

/**
 * Both changes to `base`. Null when they may touch: only unchanged text between two changes says
 * where each belongs, and which of two texts stands is not for a merge to say. Changes to one word
 * touch, except with `insideWords`, for a caller that has to place its text somewhere.
 */
export function mergeSourceText(
  base: string,
  local: string,
  disk: string,
  { insideWords = false } = {},
): string | null {
  const mine = diffSourceWords(base, local);
  const theirs = diffSourceWords(base, disk);
  const place = (patch: ExactSourcePatch) => (insideWords ? patch : placeOf(base, patch));
  const taken = theirs.map(place);
  for (const own of mine.map(place))
    if (taken.some((other) => own.start <= other.end && other.start <= own.end)) return null;
  return applyExactSourcePatches(
    base,
    [...mine, ...theirs].toSorted((a, b) => a.start - b.start),
  );
}
