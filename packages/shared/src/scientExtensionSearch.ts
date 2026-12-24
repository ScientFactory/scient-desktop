import { normalizeSearchText } from "./searchRanking.ts";

/** What one extension says about itself, best first. */
export interface ExtensionSearchText {
  readonly name: string;
  /** Scient's own one-line summary, as telling as the name. Never a publisher's text. */
  readonly tagline?: string | undefined;
  readonly description?: string | undefined;
}

/** Punctuation separates words as spaces do: "google-drive" is two. "C++" and "C#" stay whole. */
const searchWords = (text: string) =>
  normalizeSearchText(text)
    .replace(/[^\p{L}\p{M}\p{N}+#]+/gu, " ")
    .trim();

export const extensionSearchTerms = (query: string): ReadonlyArray<string> =>
  searchWords(query).split(" ").filter(Boolean);

/** Whole word (either number), start of a word, or inside one: "papers" is inside "Wallpapers". */
const wordMatch = (words: string, term: string): "word" | "start" | "inside" | undefined => {
  const padded = ` ${words} `;
  const singular = term.length > 4 && term.endsWith("s") ? term.slice(0, -1) : term;
  if ([term, singular, `${term}s`].some((form) => padded.includes(` ${form} `))) return "word";
  if (padded.includes(` ${term}`)) return "start";
  return words.includes(term) ? "inside" : undefined;
};

const TITLE_SCORE = { word: 8, start: 6, inside: 2 } as const;
const TEXT_SCORE = { word: 4, start: 3, inside: 1 } as const;

/** How well an extension answers a search, higher first; undefined when a term is nowhere in it. */
export function scoreExtension(
  terms: ReadonlyArray<string>,
  text: ExtensionSearchText,
): number | undefined {
  const name = searchWords(text.name);
  const tagline = searchWords(text.tagline ?? "");
  const description = searchWords(text.description ?? "");
  let score = 0;
  for (const term of terms) {
    const titled = [wordMatch(name, term), wordMatch(tagline, term)].map((match) =>
      match ? TITLE_SCORE[match] : 0,
    );
    const described = wordMatch(description, term);
    const best = Math.max(...titled, described ? TEXT_SCORE[described] : 0);
    if (best === 0) return undefined;
    score += best;
  }
  const phrase = terms.join(" ");
  if (phrase === "") return score;
  if (name === phrase) return score + 20;
  return name.startsWith(`${phrase} `) ? score + 3 : score;
}

/** The items a search finds, best first. `tie` orders equal ones; without it they keep their order. */
export function rankExtensions<T>(
  items: Iterable<T>,
  terms: ReadonlyArray<string>,
  textOf: (item: T) => ExtensionSearchText,
  tie?: (left: T, right: T) => number,
): T[] {
  if (terms.length === 0) return [...items];
  const found: Array<{ readonly item: T; readonly score: number }> = [];
  for (const item of items) {
    const score = scoreExtension(terms, textOf(item));
    if (score !== undefined) found.push({ item, score });
  }
  return found
    .sort((left, right) => right.score - left.score || (tie?.(left.item, right.item) ?? 0))
    .map(({ item }) => item);
}
