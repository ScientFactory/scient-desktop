import { describe, expect, it } from "vite-plus/test";

import { isInlineEdit } from "./writebackInline";

describe("in-line edits", () => {
  const row = "| sample 1x |  בדיקה **2.40** |";
  const at = row.indexOf("x");

  it("accepts plain typing on a line without line syntax", () => {
    expect(isInlineEdit(`| A |\n${row}\n`, 6 + at, 7 + at, "")).toBe(true);
  });

  it.each([
    ["adds a cell separator", "| sample 1| |", "|"],
    ["adds a dollar", "| sample 1$ |", "$"],
    ["breaks the line", "| sample 1\n |", "\n"],
  ])("refuses an edit that %s", (_name, line, inserted) => {
    const start = 6 + line.indexOf(inserted);
    expect(isInlineEdit(`| A |\n${line}\n`, start, start + inserted.length, "")).toBe(false);
  });

  it("refuses typing on a line holding raw HTML or a line of markers", () => {
    expect(isInlineEdit("a <b>x</b> y\n", 11, 12, "")).toBe(false);
    expect(isInlineEdit("---\n", 1, 2, "")).toBe(false);
  });

  it.each([
    ["an unclosed `$`", "\\$ open\n\n", false],
    ["math closed on a later line", "a $b\nc$ d\n\n", false],
    ["math closed on its line", "שלום $x+y$\n\n", true],
    ["math beside a link", "[l](u) $x$ y\n\n", true],
    ["math closed on the next line, closed again there", "a $b\nc$ d$\n\n", true],
  ])("checks typing after %s against the `$` lookahead", (_name, before, inline) => {
    const source = `${before}${row}\n`;
    const start = source.indexOf("1x") + 1;
    expect(isInlineEdit(source, start, start + 1, "")).toBe(inline);
  });
});
