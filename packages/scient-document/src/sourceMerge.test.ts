import { expect, it } from "vite-plus/test";

import { mergeSourceText } from "./sourceMerge.ts";

const base = "First line. More here.\n\nSecond abc line.\n\nThird line.\n";
/** The base with pieces of its text replaced. */
const changed = (...changes: [string, string][]) =>
  changes.reduce((text, [from, to]) => text.replace(from, () => to), base);

it.each<[string, [string, string], [string, string], boolean]>([
  ["different lines", ["Third line.", "Third line. MINE"], ["Second", "The FILE second"], true],
  ["one line, apart", ["abc line.", "abc line. MINE"], ["Second", "The FILE second"], true],
  ["a word wrapped around the change", ["abc", "a\u4f60bc"], ["abc", "\\textbf{abc}"], true],
  ["one point", ["Third line.", "Third line. MINE"], ["Third line.", "Third line. FILE"], false],
  [
    "one point, either side of a space",
    ["line. More", "line. MINE More"],
    ["line. More", "line, More"],
    false,
  ],
  [
    "one point, more of what the file has",
    ["Third line.", "Third line. foobar"],
    ["Third line.", "Third line. foo"],
    false,
  ],
  ["next to each other", ["Second ", ""], ["abc", "FILE"], false],
  ["the same word", ["Third", "Mine"], ["Third", "File"], false],
  [
    "a line the file no longer has",
    ["Third line.", "Third line. MINE"],
    ["Third line.\n", ""],
    false,
  ],
])("merges %s: %#", (_name, mine, theirs, merges) => {
  const merged = merges ? changed(theirs, mine) : null;
  expect(mergeSourceText(base, changed(mine), changed(theirs))).toBe(merged);
  const crlf = (text: string) => text.replaceAll("\n", "\r\n");
  expect(mergeSourceText(crlf(base), crlf(changed(mine)), crlf(changed(theirs)))).toBe(
    merged && crlf(merged),
  );
});
