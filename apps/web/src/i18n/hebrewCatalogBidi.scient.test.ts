// Latin tokens inside Hebrew sentences keep their signs in place: a token that starts with a neutral
// sign (.md, /side, ~/path, --flag) or ends with one (myapp://, Ctrl+) is wrapped in an isolate,
// otherwise the right-to-left sentence draws the sign on the wrong side of the word.
import { expect, it } from "vite-plus/test";

import desktop from "../../../desktop/src/i18n/translations/he.json";
import web from "./translations/he.json";

const HEBREW = /[\u0590-\u05FF]/;
const ISOLATE_OPEN = /[\u2066-\u2068]$/;
// A Latin token with a leading sign, or a Latin word ending in a sign that belongs to it.
const LEADING_SIGN = /(?<![\w\u2066-\u2068/.~$@#⌘-])(?:\.|\/|~|--|\$|@|#|⌘)[A-Za-z][\w./:-]*/g;
// A key combination glued to a Hebrew word (Ctrl+גלילה) is fine: the + lands between the two words.
const TRAILING_SIGN = /[A-Za-z][\w.-]*(?::\/\/|\/|\+)(?=\s|$)/g;
// After a Latin word the token is already in a left-to-right run (LaTeX (.tex), pi --mode rpc).
const AFTER_LATIN = /[A-Za-z0-9][\s(]*$/;

// A JSX entry's element ids, kinds and variable names are not text.
const NOT_TEXT = new Set(["i", "t", "v", "k"]);

/** The text of a catalog entry: message tree text and branches, JSX children and branches. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, inner]) => (NOT_TEXT.has(key) ? [] : texts(inner)));
  }
  return [];
}

function unisolatedTokens(catalog: Record<string, unknown>): string[] {
  const found: string[] = [];
  for (const [id, value] of Object.entries(catalog)) {
    for (const text of texts(value)) {
      if (!HEBREW.test(text)) continue;
      for (const pattern of [LEADING_SIGN, TRAILING_SIGN]) {
        for (const match of text.matchAll(pattern)) {
          const before = text.slice(0, match.index);
          if (ISOLATE_OPEN.test(before) || AFTER_LATIN.test(before)) continue;
          found.push(`${id}: ${match[0]}`);
        }
      }
    }
  }
  return found;
}

it.each([
  ["web", web],
  ["desktop", desktop],
] as const)("the %s Hebrew catalog isolates Latin tokens that carry signs", (_app, catalog) => {
  expect(unisolatedTokens(catalog)).toEqual([]);
});

// A sign bound to a number (a leading "#", "50%", "100+") or a separator between two variables ("3/10")
// left outside the isolate is drawn on the wrong side of the number right to left
// (`scient/bidi/isolatedNumbers.browser.test.ts`). A plus that joins a key to a word stays out.
const SPLIT_FROM_ITS_NUMBER = /[#$]⁨|⁩%|⁩\+(?!\p{L})|⁩[:/.@_-]⁨/u;

it.each([
  ["web", web],
  ["desktop", desktop],
] as const)("the %s Hebrew catalog keeps signs inside their number's isolate", (_app, catalog) => {
  const found = Object.entries(catalog)
    .filter(([, value]) => texts(value).some((text) => SPLIT_FROM_ITS_NUMBER.test(text)))
    .map(([id]) => id);
  expect(found).toEqual([]);
});
