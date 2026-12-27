import { normalizeSearchText } from "./searchRanking.ts";

/** What one extension says about itself, best first. */
export interface ExtensionSearchText {
  readonly name: string;
  /** Scient's own one-line summary, as telling as the name. Never a publisher's text. */
  readonly tagline?: string | undefined;
  readonly description?: string | undefined;
}

/** Punctuation separates words as spaces do: "google-drive" is two. "C++", "C#" and "AT&T" are one. */
const searchWords = (text: string) =>
  normalizeSearchText(text)
    .replace(
      /[^\p{L}\p{M}\p{N}+#&]+|[+#]+(?=[\p{L}\p{N}])|(?<![\p{L}\p{N}])&|&(?![\p{L}\p{N}])/gu,
      " ",
    )
    .replace(/ +/g, " ")
    .trim();

/** Empty only for a blank query: one of punctuation alone keeps it, so it finds nothing. */
export const extensionSearchTerms = (query: string): ReadonlyArray<string> =>
  (searchWords(query) || query.trim()).split(/\s+/).filter(Boolean);

/**
 * Whole word, start of a word, or inside one: "papers" is inside "Wallpapers". A plural finds its
 * singular as weakly as a start does, so "papers" prefers papers to paper trading.
 */
const wordMatch = (words: string, term: string): "word" | "start" | "inside" | undefined => {
  const padded = ` ${words} `;
  if (padded.includes(` ${term} `) || padded.includes(` ${term}s `)) return "word";
  if (padded.includes(` ${term}`)) return "start";
  if (term.length > 4 && term.endsWith("s") && padded.includes(` ${term.slice(0, -1)} `))
    return "start";
  // One or two Latin letters are inside nearly everything.
  return !/^[a-z0-9]{1,2}$/.test(term) && words.includes(term) ? "inside" : undefined;
};

const TITLE_SCORE = { word: 8, start: 6, inside: 2 } as const;
const TEXT_SCORE = { word: 4, start: 3, inside: 1 } as const;

interface PreparedText {
  readonly name: string;
  readonly tagline: string;
  readonly description: string;
}
// A caller that keeps an item's text between searches also keeps this work.
const prepared = new WeakMap<ExtensionSearchText, PreparedText>();
const prepare = (text: ExtensionSearchText): PreparedText => {
  const known = prepared.get(text);
  if (known) return known;
  const ready = {
    name: searchWords(text.name),
    tagline: searchWords(text.tagline ?? ""),
    description: searchWords(`${text.name} ${text.description ?? ""}`),
  };
  prepared.set(text, ready);
  return ready;
};

/** How well an extension answers a search, higher first; undefined when a term is nowhere in it. */
function scoreExtension(
  terms: ReadonlyArray<string>,
  text: ExtensionSearchText,
  names: "first" | "exact",
): number | undefined {
  const phrase = terms.join(" ");
  const { name: fullName, tagline, description } = prepare(text);
  const name = names === "first" || fullName === phrase ? fullName : "";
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
  if (name === phrase) return score + 20;
  return name.startsWith(`${phrase} `) ? score + 3 : score;
}

/**
 * The items a search finds, best first. `tie` orders equal ones; without it they keep their order.
 * With `names: "exact"`, only the very name searched for counts for more than a description: in a
 * huge store many names are picked to match common searches, and its own order says more.
 */
export function rankExtensions<T>(
  items: Iterable<T>,
  terms: ReadonlyArray<string>,
  textOf: (item: T) => ExtensionSearchText,
  options: {
    readonly tie?: (left: T, right: T) => number;
    readonly names?: "first" | "exact";
  } = {},
): T[] {
  if (terms.length === 0) return [...items];
  const found: Array<{ readonly item: T; readonly score: number }> = [];
  for (const item of items) {
    const score = scoreExtension(terms, textOf(item), options.names ?? "first");
    if (score !== undefined) found.push({ item, score });
  }
  return found
    .sort((left, right) => right.score - left.score || (options.tie?.(left.item, right.item) ?? 0))
    .map(({ item }) => item);
}
