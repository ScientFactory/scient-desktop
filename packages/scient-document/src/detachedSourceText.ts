/**
 * A copy of `text` that keeps no reference to the larger string it was sliced
 * from. V8 slices of 13 or more code units point into their parent, so a short
 * piece kept long-term can hold a whole old document alive. Code units, lone
 * surrogates included, are kept as they are.
 */
export function detachedSourceText(text: string): string {
  if (text.length === 0) return text;
  // Concatenation flattens into a new string of text.length + 1; the slice then
  // points into that copy only.
  return (" " + text).slice(1);
}
