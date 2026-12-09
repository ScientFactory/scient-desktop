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
const SPLIT_FROM_ITS_NUMBER = /[#$]⁨|(?<![\p{L}\p{N}])\+⁨|⁩%|⁩\+(?!\p{L})|⁩[:/.@_-]⁨/u;

it.each([
  ["web", web],
  ["desktop", desktop],
] as const)("the %s Hebrew catalog keeps signs inside their number's isolate", (_app, catalog) => {
  const found = Object.entries(catalog)
    .filter(([, value]) => texts(value).some((text) => SPLIT_FROM_ITS_NUMBER.test(text)))
    .map(([id]) => id);
  expect(found).toEqual([]);
});

/** A catalog entry's text in reading order, each variable standing as an object replacement mark. */
function flatText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const isVariable = value.length === 1 && typeof value[0] === "string";
    return isVariable ? "\uFFFC" : value.map(flatText).join("");
  }
  if (value && typeof value === "object") {
    return Object.entries(value)
      .filter(([key]) => !NOT_TEXT.has(key))
      .map(([, inner]) => flatText(inner))
      .join("\n");
  }
  return "";
}

const LATIN_LETTER = /[A-Za-z]/;
const ISOLATE_MARK = /[\u2066-\u2069]/g;

/** Whether the arrow at `index` sits inside a left-to-right isolate (LRI not yet closed). */
function insideLeftToRightIsolate(text: string, index: number) {
  const marks = [...text.slice(0, index).matchAll(ISOLATE_MARK)].map((match) => match[0]);
  return marks.at(-1) === "\u2066";
}

// "→" points from old to new only in a left-to-right run: between two Latin words, or in one LRI
// holding both sides ("4,000 → 12,000"). "←" is the Hebrew menu path ("הגדרות ← קול"); between two
// Latin words it is drawn left to right and points backwards ("Xcode Settings ← Components").
it.each([
  ["web", web],
  ["desktop", desktop],
] as const)("the %s Hebrew catalog draws arrows in their reading direction", (_app, catalog) => {
  const found: string[] = [];
  for (const [id, value] of Object.entries(catalog)) {
    const text = flatText(value);
    for (const match of text.matchAll(/→|←/g)) {
      const before = text.slice(0, match.index).trimEnd().at(-1) ?? "";
      const after = text.slice(match.index + 1).trimStart()[0] ?? "";
      const betweenLatin = LATIN_LETTER.test(before) && LATIN_LETTER.test(after);
      const wrong =
        match[0] === "←"
          ? betweenLatin
          : !betweenLatin && !insideLeftToRightIsolate(text, match.index);
      if (wrong) found.push(`${id}: ${match[0]}`);
    }
  }
  expect(found).toEqual([]);
});

// A name the user chooses (a machine, an agent, an account, a drawing's file) can start in Hebrew
// and contain Latin words: a first-strong isolate gives it its own direction, where a left-to-right
// one would draw "פרויקט Scient" as "Scient פרויקט" for a Hebrew reader.
const USER_NAMES = new Set(["name", "agent", "account"]);

it.each([
  ["web", web],
  ["desktop", desktop],
] as const)("the %s Hebrew catalog isolates user names by their first letter", (_app, catalog) => {
  const found: string[] = [];
  const visit = (value: unknown, id: string) => {
    if (!Array.isArray(value)) {
      if (value && typeof value === "object")
        for (const inner of Object.values(value)) visit(inner, id);
      return;
    }
    value.forEach((node, index) => {
      const variable = value[index + 1];
      const opensLeftToRight = typeof node === "string" && node.endsWith("\u2066");
      const isUserName =
        Array.isArray(variable) && variable.length === 1 && USER_NAMES.has(variable[0]);
      if (opensLeftToRight && isUserName) found.push(`${id}: ${variable[0]}`);
      visit(node, id);
    });
  };
  for (const [id, value] of Object.entries(catalog)) visit(value, id);
  expect(found).toEqual([]);
});
