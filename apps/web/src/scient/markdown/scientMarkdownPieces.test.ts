import { toHtml } from "hast-util-to-html";
import { describe, expect, it } from "vite-plus/test";
import { markdownPieces } from "../../components/files/markdownPieces";

const filler = "The cohort was followed for twelve months. ".repeat(200);

// T3 covers ordinary definitions across pieces. Keep the cases that once required Scient's
// whole-file fallback, alongside a numeric note to check both references share one section.
describe.each([
  ["LF", "\n"],
  ["CRLF", "\r\n"],
])("Markdown file footnotes with %s line endings", (_endings, newline) => {
  it.each([
    ["a quote", "[^a]", "> [^a]: A quoted note."],
    ["a list item", "[^a]", "- [^a]: A listed note."],
    ["an ordered item's continuation", "[^a]", "10. Notes.\n\n    [^a]: A listed note."],
    ["an escaped bracket in its label", "[^a\\]b]", "[^a\\]b]: An escaped note."],
  ])("resolves a footnote defined in %s", (_case, reference, definition) => {
    const text = [
      `Prior work disagrees.[^1] We follow the pilot.${reference}`,
      filler,
      "[^1]: A smaller effect.",
      definition,
    ]
      .join("\n\n")
      .replaceAll("\n", newline);
    const pieces = markdownPieces(text, true);
    expect(pieces.length).toBeGreaterThan(1);
    const html = pieces.map((piece) => toHtml(piece.tree)).join("\n");
    expect(html).not.toContain("[^");
    expect(html.match(/data-footnote-ref/g)).toHaveLength(2);
    expect(html.match(/<section data-footnotes/g)).toHaveLength(1);
    expect(html).toContain("A smaller effect.");
    expect(html).toMatch(/An? \w+ note\./);
  });
});
