/** Words, values, pictures and spaces: what a change is made of. */

const GROUPED = String.raw`\d{1,3}(?:[ \u00A0\u2009\u202F'’]\d{3})+(?!\d)`;
const POWER = String.raw`(?:\s?[×x·*⋅]\s?10(?!\d)(?:\s?\^)?\s?[-−–+]?\d*[⁺⁻⁰¹²³⁴-⁹]*)?`;
/** Of a number that is a power itself: 10^6, 10⁻³. */
const RAISED = String.raw`(?:\^[-−–+]?\d+|[⁺⁻⁰¹²³⁴-⁹]+)?`;
const NUMBER = String.raw`(?:${GROUPED}|\d+|\.\d+)(?:[.,٫·]\d+)*(?:[eE][+\-−]?\d+)?${POWER}${RAISED}`;
const SIGN = String.raw`(?:[<>≤≥≈~≃=±∓]\s?)*[+\-−–]?`;
const LONG_DASH = "\\u2014";
const RANGE = String.raw`(?:\s?(?:±|\+/[-−]|[-−–${LONG_DASH}/:×x*]|to|עד)\s?[+\-−]?${NUMBER})*`;
/** Units that may stand a space away. Letters right after a number always belong to it. */
const UNITS = [
  "[kcmµμnpf]?(?:g|m|mol|M|l|L|s|V|A|W|J|Pa|Hz|Gy|Sv|Bq|cal|Da)|dl|dL|mcg|kg|kDa|MDa|MHz|GHz|MPa|GPa",
  "mmHg|bar|min|h|hr|hrs|hours?|d|days?|weeks?|wk|months?|years?|yrs?|y|sec|minutes?|seconds?",
  "K|N|Ω|IU|U|mU|µU|bp|kb|kbp|Mb|Gb|MB|GB|rpm|ppm|ppb|dB|eV|keV|MeV|CFU|cells|percent",
  'מ[״"]?ק?ג|מק[״"]ג|ק[״"]ג|מ[״"]ל|מ[״"]מ|ס[״"]מ|ק[״"]מ|יח[״"]ל|ג[\'׳]|גרם|ליטר|מטר|אחוזים|אחוז',
  "שעות|שעה|דקות|דקה|שניות|ימים|יום|שבועות|שבוע|חודשים|חודש|שנים|שנה",
].join("|");
const EXPONENT = String.raw`(?:[⁺⁻⁰¹²³⁴-⁹]+|\^?[-−]?\d+)?`;
const UNIT = String.raw`(?:\s?(?:%|‰)|\s?°\s?[CFK]?(?![\p{L}])|\s?(?:${UNITS})${EXPONENT}(?![\p{L}\p{M}\p{N}])|[\p{L}\p{M}\p{N}]+)`;
const PER = String.raw`(?:\s?[/·⋅]\s?[\p{L}][\p{L}\p{M}]*${EXPONENT}(?![\p{L}\p{M}\p{N}]))*`;
const WORD = String.raw`[\p{L}\p{N}\p{M}]+(?:['’"״׳\-‐‑][\p{L}\p{N}\p{M}]+)*`;
const PICTURE = String.raw`\p{RI}\p{RI}|\p{Extended_Pictographic}(?:[\uFE0F\u20E3]|\p{EMod}|\u200D\p{Extended_Pictographic})*`;
const REST = String.raw`${WORD}|${PICTURE}|\s+|[^\p{L}\p{N}\s]\p{M}*`;

const WHOLE = new RegExp(`${SIGN}${NUMBER}${RANGE}\\p{M}*(?:${UNIT}${PER})?|${REST}`, "gu");
const BARE = new RegExp(`${SIGN}${NUMBER}\\p{M}*|${REST}`, "gu");

/**
 * A number with its sign, comparison, separators, decimals, exponent, range and unit is one value:
 * changed in two ways, it is two different values, whichever digits changed.
 */
export const valuesOf = (text: string): string[] => text.match(WHOLE) ?? [];
/** The same, with a number apart from its unit and from the other end of a range. */
export const wordsOf = (text: string): string[] => text.match(BARE) ?? [];

/** From one letter to another. */
export type Stretch = readonly [start: number, end: number];
/** A dash after a word or number is no sign, and a full stop there is none of the number. */
const ALONE = new RegExp(
  String.raw`(?:(?<![\p{L}\p{M}\p{N}])[+\-−–])?(?!(?<=[\p{L}\p{M}\p{N})\]"”])\.)${NUMBER}|${PICTURE}`,
  "gu",
);
/** With the digits of other scripts as 0 to 9. Those blocks have ten each, from their zero on. */
const plain = (text: string) =>
  text.replace(/[^\P{Nd}\d]/gu, (digit) => {
    let value = 0;
    const before = () => String.fromCharCode(digit.charCodeAt(0) - value - 1);
    while (value < 9 && /\p{Nd}/u.test(before())) value += 1;
    return digit.length === 1 ? `${value}` : digit;
  });
/** Where the numbers are, without comparison and unit, and the pictures of more than one letter. */
export const numbersIn = (text: string): Stretch[] =>
  [...plain(text).matchAll(ALONE)].map(({ 0: { length }, index }) => [index, index + length]);
/** Where the values with a number in them are. */
export const valuesIn = (text: string): Stretch[] =>
  [...plain(text).matchAll(WHOLE)].flatMap(({ 0: value, index }) =>
    /\p{Nd}/u.test(value) ? [[index, index + value.length]] : [],
  );
