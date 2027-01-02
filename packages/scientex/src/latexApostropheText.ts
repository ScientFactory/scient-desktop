/** The apostrophe prose shows: what TeX prints for a typed `'`. */
export const LATEX_APOSTROPHE = "’";

/** Text the user enters into prose: a straight `'` is the apostrophe TeX prints for it. */
export function latexTypedProse(text: string): string {
  return text.replaceAll("'", LATEX_APOSTROPHE);
}

/** Whether `text` ends with a `'` TeX reads as a quote, not as an accent command's. */
const endsWithQuote = (text: string) => /(?:^|[^\\])(?:\\\\)*'$/u.test(text);

/**
 * Each apostrophe prose writes as `'`. Beside another `'`, where two would print a closing
 * double quote, `{}` separates them: `'{}'` prints and reads as two apostrophes.
 */
export function latexWrittenApostrophes(escaped: string): string {
  let written = "";
  for (let at = 0; at < escaped.length; at++) {
    if (escaped[at] !== LATEX_APOSTROPHE) {
      written += escaped[at];
      continue;
    }
    written += (endsWithQuote(written) ? "{}" : "") + "'";
    if (escaped[at + 1] === "'") written += "{}";
  }
  return written;
}

/**
 * `middle` written between `left` and `right` without making a closing double quote with
 * them: a `'` it puts beside a `'` there gets `{}` between, and so do two it brings together.
 */
export function latexApostropheSeparated(left: string, middle: string, right: string): string {
  const joins = (before: string, after: string) => endsWithQuote(before) && after.startsWith("'");
  if (!middle) return joins(left, right) ? "{}" : "";
  return (joins(left, middle) ? "{}" : "") + middle + (joins(middle, right) ? "{}" : "");
}
