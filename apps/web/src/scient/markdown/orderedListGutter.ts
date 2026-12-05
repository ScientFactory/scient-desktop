export type OrderedListMarkerStyle = "decimal" | "lower-alpha" | "lower-roman";

const ROMAN: ReadonlyArray<readonly [number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

/** Letter widths in `ch`: `i` and `l` about half, `m` and `w` about one and a half. */
function lettersWidth(letters: string): number {
  return [...letters].reduce(
    (width, letter) => width + ("il".includes(letter) ? 0.5 : "mw".includes(letter) ? 1.5 : 1),
    0,
  );
}

/** A marker's width in `ch`, without its `. `. */
function markerWidth(number: number, style: OrderedListMarkerStyle): number {
  if (style === "lower-alpha" && number >= 1) {
    let letters = "";
    for (let rest = number; rest > 0; rest = Math.floor((rest - 1) / 26)) {
      letters = String.fromCharCode(97 + ((rest - 1) % 26)) + letters;
    }
    return lettersWidth(letters);
  }
  // Browsers fall back to decimal outside the range Roman numerals cover.
  if (style === "lower-roman" && number >= 1 && number <= 3999) {
    let rest = number;
    let roman = "";
    for (const [value, letters] of ROMAN) {
      while (rest >= value) {
        roman += letters;
        rest -= value;
      }
    }
    return lettersWidth(roman);
  }
  return String(number).length;
}

/**
 * The `--list-gutter` an ordered list needs once a marker is two characters wide, as T3's chat
 * sizes decimal lists: the `. ` after a marker is at most two characters wide in any font. Narrower
 * lists keep each surface's own indent. A `null` item value continues the count.
 */
export function orderedListGutter(
  start: number,
  itemValues: ReadonlyArray<number | null>,
  style: OrderedListMarkerStyle = "decimal",
): string | null {
  let number = Number.isFinite(start) ? Math.trunc(start) : 1;
  let widest = 0;
  for (const value of itemValues) {
    if (value !== null && Number.isFinite(value)) number = Math.trunc(value);
    widest = Math.max(widest, markerWidth(number, style));
    number += 1;
  }
  return widest >= 2 ? `${widest + 2}ch` : null;
}
