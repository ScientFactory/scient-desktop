import { expect, it } from "vite-plus/test";

import { mergeSourceText } from "./sourceMerge.ts";

const base = "First line. More here.\n\nSecond abc line, 100.\n\nThird line.\n";
/** `text` with one piece of it replaced. */
const changed = ([from, to]: readonly [string, string], text = base) =>
  text.replace(from, () => to);

it("merges changes in different words and asks about the rest", () => {
  // What it is, my change, the file's change, and whether both are kept.
  const inBase: [string, [string, string], [string, string], boolean][] = [
    ["different lines", ["Third line.", "Third line. MINE"], ["Second", "The FILE second"], true],
    ["one line, apart", ["abc line,", "abc line, MINE"], ["Second", "The FILE second"], true],
    ["neighbouring words", ["Second", "Mine"], ["abc", "FILE"], true],
    ["one point", ["Third line.", "Third line. MINE"], ["Third line.", "Third line. FILE"], false],
    ["either side of a space", ["line. More", "line. MINE More"], ["line.", "line,"], false],
    [
      "more of the same",
      ["Third line.", "Third line. ab"],
      ["Third line.", "Third line. a"],
      false,
    ],
    ["next to each other", ["Second ", ""], ["abc", "FILE"], false],
    ["the same word", ["Third", "Mine"], ["Third", "File"], false],
    ["two digits of a number", ["100", "200"], ["100", "101"], false],
    ["a line that is gone", ["Third line.", "Third line. MINE"], ["Third line.\n", ""], false],
  ];
  const rows = inBase.map(
    ([name, mine, theirs, kept]): [string, string, string, string, unknown] => [
      name,
      base,
      changed(mine),
      changed(theirs),
      kept ? changed(theirs, changed(mine)) : null,
    ],
  );
  // Which of the equal lines I removed cannot be told, so the file's change may be to that one.
  rows.push(
    ["equal lines", "red\nred\nred\n", "red\nred\n", "blue\nred\n", null],
    ["equal lines, middle", "red\nred\nred\n", "red\nred\n", "red\nblue\nred\n", null],
    ["equal lines, one changed", "red\nred\nred\n", "red\nRED\n", "blue\nred\nred\n", null],
    [
      "equal paragraphs",
      "Red.\n\nRed.\n\nEnd.\n",
      "Red.\n\nEnd.\n",
      "Blue.\n\nRed.\n\nEnd.\n",
      null,
    ],
    [
      "after equal lines",
      "red\nred\nan end\n",
      "red\nan end\n",
      "red\nred\nan END\n",
      "red\nan END\n",
    ],
  );
  const crlf = (text: unknown) => (typeof text === "string" ? text.replaceAll("\n", "\r\n") : text);
  for (const [name, from, mine, theirs, merged] of rows) {
    expect(mergeSourceText(from, mine, theirs), name).toBe(merged);
    expect(mergeSourceText(from, theirs, mine), `${name}, the other way`).toBe(merged);
    expect(
      mergeSourceText(crlf(from) as string, crlf(mine) as string, crlf(theirs) as string),
      `${name}, CRLF`,
    ).toBe(crlf(merged));
  }
});

it("places a change inside a word that the file wraps, when asked to", () => {
  const wrapped = base.replace("abc", "\\textbf{abc}");
  const typed = base.replace("abc", "a\u4f60bc");
  expect(mergeSourceText(base, typed, wrapped)).toBeNull();
  expect(mergeSourceText(base, typed, wrapped, { insideWords: true })).toBe(
    base.replace("abc", "\\textbf{a\u4f60bc}"),
  );
});
