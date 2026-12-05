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

/** How wide a font draws a list marker's characters, in `ch`. */
export interface MarkerFont {
  /** A digit's or lowercase letter's width. */
  readonly width: (character: string) => number;
  /** The width of the `. ` after a marker, or `null` when only an upper bound (2) is known. */
  readonly suffix: number | null;
}

/** Typical proportional fonts: digits 1ch, `i` and `l` about half, `m` and `w` one and a half. */
export const PROPORTIONAL_MARKER_FONT: MarkerFont = {
  width: (character) => ("il".includes(character) ? 0.5 : "mw".includes(character) ? 1.5 : 1),
  suffix: null,
};

/** Every character one `ch` wide. */
export const MONOSPACE_MARKER_FONT: MarkerFont = { width: () => 1, suffix: 2 };

function charactersWidth(characters: string, font: MarkerFont): number {
  return [...characters].reduce((width, character) => width + font.width(character), 0);
}

/** A marker's characters, without its `. `. */
function markerText(number: number, style: OrderedListMarkerStyle): string {
  if (style === "lower-alpha" && number >= 1) {
    let letters = "";
    for (let rest = number; rest > 0; rest = Math.floor((rest - 1) / 26)) {
      letters = String.fromCharCode(97 + ((rest - 1) % 26)) + letters;
    }
    return letters;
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
    return roman;
  }
  return String(number);
}

/** Rounded up to a tenth, so a measured width still fits. */
function chs(width: number): string {
  return `${Math.ceil(width * 10 - 1e-9) / 10}ch`;
}

/**
 * An ordered list's `--list-gutter`. With two-character markers, T3's chat gutter: the widest marker
 * plus 2ch, the most a `. ` takes. With one-character markers, their exact width when the font's
 * `. ` is known, else none (each surface's indent is wider). A `null` item value continues the count.
 */
export function orderedListGutter(
  start: number,
  itemValues: ReadonlyArray<number | null>,
  style: OrderedListMarkerStyle = "decimal",
  font: MarkerFont = PROPORTIONAL_MARKER_FONT,
): string | null {
  let number = Number.isFinite(start) ? Math.trunc(start) : 1;
  let widest = 0;
  let longest = 0;
  for (const value of itemValues) {
    if (value !== null && Number.isFinite(value)) number = Math.trunc(value);
    const text = markerText(number, style);
    widest = Math.max(widest, charactersWidth(text, font));
    longest = Math.max(longest, text.length);
    number += 1;
  }
  if (longest >= 2) return chs(widest + 2);
  return longest === 0 || font.suffix === null ? null : chs(widest + font.suffix);
}
