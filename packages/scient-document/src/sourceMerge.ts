import { applyExactSourcePatches, diffSourceWords, type ExactSourcePatch } from "./sourceChange.ts";

/**
 * Where on its line a change may have been made: a word added after a space reads the same as
 * that word and its space added before it.
 */
function placesOf(base: string, { start, end, removed, replacement }: ExactSourcePatch) {
  if (removed !== "" && replacement !== "") return { start, end };
  const text = removed || replacement;
  const onLine = (char: string | undefined) => char !== undefined && !/[\r\n]/u.test(char);
  let left = 0;
  while (
    onLine(base[start - left - 1]) &&
    base[start - left - 1] === text.at(-1 - (left % text.length))
  )
    left += 1;
  let right = 0;
  while (onLine(base[end + right]) && base[end + right] === text[right % text.length]) right += 1;
  return { start: start - left, end: end + right };
}

/**
 * Both changes to `base`. Null when any of them touch: only unchanged text between two changes
 * says where each belongs, and which of two texts stands is not for a merge to say.
 */
export function mergeSourceText(base: string, local: string, disk: string): string | null {
  const mine = diffSourceWords(base, local);
  const theirs = diffSourceWords(base, disk);
  const taken = theirs.map((patch) => placesOf(base, patch));
  for (const patch of mine) {
    const own = placesOf(base, patch);
    if (taken.some((other) => own.start <= other.end && other.start <= own.end)) return null;
  }
  return applyExactSourcePatches(
    base,
    [...mine, ...theirs].toSorted((a, b) => a.start - b.start),
  );
}
