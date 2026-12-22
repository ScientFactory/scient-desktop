import type { Node as ProseMirrorNode } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import {
  createMarkdownSourceLedger,
  INCREMENTAL_WINDOW_LENGTH,
} from "@scientfactory/scient-markdown";
import { describe, expect, it } from "vite-plus/test";

import {
  inlineAnchorParseInput,
  inlineDocumentPositionForSourceOffset,
  inlineDocumentSelectionForSourceSelection,
  inlineSourceOffsetForDocumentPosition,
  inlineSourceSelectionForDocumentSelection,
  type ScientInlineAnchorContext,
} from "./inlineSourceAnchors";
import { createScientMarkdownProjection, projectScientMarkdownSource } from "./projection";

function contextOf(source: string): ScientInlineAnchorContext {
  const projection = createScientMarkdownProjection(source);
  return {
    document: projection.document,
    source,
    blockRanges: projection.ledger.blocks.map((block) => ({ from: block.start, to: block.end })),
    ledger: projection.ledger,
    definitionsLedger: projection.ledger,
  };
}

/** The same context without a ledger of the source: each queried block is parsed alone. */
function withoutLedger(context: ScientInlineAnchorContext): ScientInlineAnchorContext {
  return { ...context, ledger: null };
}

/** Document position before the `occurrence`-th match of `text` inside one text node. */
function positionOf(document: ProseMirrorNode, text: string, occurrence = 0): number {
  let seen = 0;
  let found = -1;
  document.descendants((node, position) => {
    if (found >= 0) return false;
    if (!node.isText) return true;
    let index = node.text!.indexOf(text);
    while (index >= 0) {
      if (seen === occurrence) {
        found = position + index;
        return false;
      }
      seen += 1;
      index = node.text!.indexOf(text, index + 1);
    }
    return false;
  });
  if (found < 0) throw new Error(`No ${occurrence}-th "${text}" in the document.`);
  return found;
}

function nthIndex(source: string, text: string, occurrence = 0): number {
  let index = source.indexOf(text);
  for (let seen = 0; seen < occurrence; seen += 1) index = source.indexOf(text, index + 1);
  if (index < 0) throw new Error(`No ${occurrence}-th "${text}" in the source.`);
  return index;
}

/** Top-level content of a document without session identities. */
function comparable(document: ProseMirrorNode): unknown {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => key !== "sourceId" && key !== "sourceCopyId")
          .map(([key, entry]) => [key, strip(entry)]),
      );
    }
    return value;
  };
  return strip(document.toJSON());
}

/** Every position inside a textblock of the document. */
function textPositions(document: ProseMirrorNode): number[] {
  const positions: number[] = [];
  document.descendants((node, position) => {
    if (!node.isTextblock) return true;
    for (let offset = 0; offset <= node.content.size; offset += 1) {
      const inside = position + 1 + offset;
      const $position = document.resolve(inside);
      const before = $position.nodeBefore?.text;
      const after = $position.nodeAfter?.text;
      const high = before?.charCodeAt(before.length - 1) ?? 0;
      const low = after?.charCodeAt(0) ?? 0;
      // Between the two halves of one emoji is not a caret position.
      if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) continue;
      positions.push(inside);
    }
    return false;
  });
  return positions;
}

/**
 * The property host relies on: typing after switching views means the same thing in both. A
 * key typed at a rich caret and the same key typed at its mapped source offset must produce the
 * same document, marks included, and the mapping must return to the same caret.
 */
function expectTypingAgrees(source: string, options: { readonly skip?: ReadonlySet<number> } = {}) {
  for (const context of [contextOf(source), withoutLedger(contextOf(source))]) {
    const state = EditorState.create({ doc: context.document });
    const failures: string[] = [];
    let checked = 0;
    let skipped = 0;
    for (const position of textPositions(context.document)) {
      if (options.skip?.has(position)) continue;
      const offset = inlineSourceOffsetForDocumentPosition(context, position);
      if (offset === null) {
        failures.push(`${position}: no source offset`);
        continue;
      }
      const back = inlineDocumentPositionForSourceOffset(context, offset);
      if (back !== position) failures.push(`${position} -> ${offset} -> ${back}`);
      const rich = state.tr.insertText("Z", position).doc;
      const expected = JSON.stringify(comparable(rich));
      if (expected !== typedAt(source, offset)) {
        // Sometimes no source caret types the same thing (a letter before `$` math or `**[`
        // stops it opening); the mapping is only wrong when some other caret would.
        let other = -1;
        for (let candidate = 0; candidate <= source.length && other < 0; candidate += 1) {
          if (typedAt(source, candidate) === expected) other = candidate;
        }
        if (other < 0) {
          skipped += 1;
          continue;
        }
        failures.push(
          `${position} -> ${offset} (not ${other}): ${JSON.stringify(source.slice(0, offset))}|${JSON.stringify(
            source.slice(offset),
          )}`,
        );
      }
      checked += 1;
    }
    expect(failures).toEqual([]);
    expect(skipped).toBeLessThanOrEqual(checked / 4);
  }
}

/** The document a key typed at a source offset produces, for comparison. */
function typedAt(source: string, offset: number): string {
  return JSON.stringify(
    comparable(
      createScientMarkdownProjection(`${source.slice(0, offset)}Z${source.slice(offset)}`).document,
    ),
  );
}

describe("inline source anchors", () => {
  it("map every caret of plain and mixed Hebrew text exactly, both ways", () => {
    expectTypingAgrees("Hello world\n\nSecond paragraph here.\n");
    expectTypingAgrees("שלום world עולם\n\nEnglish ואז עברית, then English.\n");
    expectTypingAgrees("# כותרת Heading\n\nטקסט **מודגש** and `code` כאן\n");
  });

  it("keeps a BOM and CRLF line endings exact", () => {
    const source = "\uFEFF# Title\r\n\r\nLine one\r\nline two\r\n";
    expectTypingAgrees(source);
    const context = contextOf(source);
    const two = positionOf(context.document, "two");
    expect(inlineSourceOffsetForDocumentPosition(context, two)).toBe(source.indexOf("two"));
    // The soft break is one space in the rich text and CRLF in the source.
    const space = positionOf(context.document, " line");
    expect(inlineSourceOffsetForDocumentPosition(context, space + 1, "start")).toBe(
      source.indexOf("line two"),
    );
    expect(inlineSourceOffsetForDocumentPosition(context, space, "end")).toBe(
      source.indexOf("\r\nline two"),
    );
  });

  it("follows inline formatting: carets keep their marks, selections drop hidden syntax", () => {
    const source = "a **bold** and *it* and ~~gone~~ then <u>under</u> end\n";
    expectTypingAgrees(source);
    const context = contextOf(source);
    const bold = positionOf(context.document, "bold");
    // A caret before the bold word types plain text: before the `**`.
    expect(inlineSourceOffsetForDocumentPosition(context, bold)).toBe(source.indexOf("**bold"));
    // A caret after it types bold text: before the closing `**`.
    expect(inlineSourceOffsetForDocumentPosition(context, bold + 4)).toBe(source.indexOf("** and"));
    expect(inlineSourceSelectionForDocumentSelection(context, bold, bold + 4)).toEqual({
      anchor: source.indexOf("bold"),
      head: source.indexOf("** and"),
    });
    // The whole delimited source selects the visible word.
    expect(
      inlineDocumentSelectionForSourceSelection(
        context,
        source.indexOf("**bold"),
        source.indexOf(" and"),
      ),
    ).toEqual({ anchor: bold, head: bold + 4 });
    // Inside a delimiter a caret goes to the visible text after it.
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("**bold") + 1)).toBe(bold);
  });

  it("places a caret after a link outside its destination, as typing there does", () => {
    const source =
      'see [the docs](https://example.com/a_(b) "Title") and [ref][r] end\n\n[r]: /x\n';
    expectTypingAgrees(source);
    expectTypingAgrees("x **[a](u)** y *[b](v)* and [c][] z\n\n[c]: /c\n");
    // An autolink's text is its destination in source, so typing differs by nature; its edges
    // still map outside the angle brackets.
    const auto = "go <https://example.com> now\n";
    const autoContext = contextOf(auto);
    const url = positionOf(autoContext.document, "https");
    expect(inlineSourceOffsetForDocumentPosition(autoContext, url)).toBe(auto.indexOf("<"));
    expect(inlineSourceOffsetForDocumentPosition(autoContext, url + 19)).toBe(auto.indexOf(" now"));
    expect(inlineSourceOffsetForDocumentPosition(autoContext, url + 5)).toBe(auto.indexOf("://"));
    const context = contextOf(source);
    const docs = positionOf(context.document, "docs");
    expect(inlineSourceOffsetForDocumentPosition(context, docs + 4)).toBe(source.indexOf(" and"));
    // A selection of the link text stays inside the brackets.
    expect(inlineSourceSelectionForDocumentSelection(context, docs, docs + 4)).toEqual({
      anchor: source.indexOf("docs"),
      head: source.indexOf("](https"),
    });
    // A caret in the destination returns to the end of the link text, never into the URL.
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("example"))).toBe(
      docs + 4,
    );
  });

  it("decodes escapes and entities character by character", () => {
    const source = "x \\*not\\* &amp; &copy; &#x1F600; y\n";
    expectTypingAgrees(source);
    const context = contextOf(source);
    const not = positionOf(context.document, "not");
    expect(inlineSourceOffsetForDocumentPosition(context, not)).toBe(source.indexOf("not"));
    // Between the backslash and the escaped star: a caret goes to the nearest edge.
    const star = source.indexOf("\\*");
    expect(inlineDocumentPositionForSourceOffset(context, star + 1)).toBe(not - 1);
    expect(inlineDocumentPositionForSourceOffset(context, star + 1, "end")).toBe(not);
    // An entity is one unit: a selection touching it covers it.
    const copy = positionOf(context.document, "©");
    expect(
      inlineDocumentSelectionForSourceSelection(
        context,
        source.indexOf("&copy;") + 2,
        source.indexOf("&copy;") + 3,
      ),
    ).toEqual({ anchor: copy, head: copy + 1 });
  });

  it("never splits an emoji", () => {
    const source = "smile 😀 ok 👍🏽 done\n";
    expectTypingAgrees(source);
    const context = contextOf(source);
    const smile = source.indexOf("😀");
    const position = positionOf(context.document, "😀");
    expect(inlineDocumentPositionForSourceOffset(context, smile + 1)).toBe(position);
    expect(inlineDocumentPositionForSourceOffset(context, smile + 1, "end")).toBe(position + 2);
    expect(inlineSourceOffsetForDocumentPosition(context, position + 1)).not.toBe(smile + 1);
  });

  it("maps inline code and code blocks inside their fences", () => {
    const source = [
      "use `code` and `` a`b `` here",
      "",
      "```js",
      "const a = 1;",
      "  let b;",
      "```",
      "",
      "    indented",
      "    code",
      "",
      "- item",
      "",
      "  ```",
      "  nested",
      "  ```",
      "",
    ].join("\n");
    expectTypingAgrees(source);
    const context = contextOf(source);
    const let_ = positionOf(context.document, "let b");
    expect(inlineSourceOffsetForDocumentPosition(context, let_)).toBe(source.indexOf("let b"));
    expect(inlineSourceOffsetForDocumentPosition(context, let_ - 2)).toBe(
      source.indexOf("  let b"),
    );
    // The opening fence line maps to the first code character.
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("```js") + 2)).toBe(
      positionOf(context.document, "const"),
    );
    expect(
      inlineSourceOffsetForDocumentPosition(context, positionOf(context.document, "nested")),
    ).toBe(source.indexOf("nested"));
  });

  it("treats inline math, images and other atoms as units and display math as a block", () => {
    const source = [
      "inline $x^2$ and \\(y\\) then ![img](a.png) and [@key] and [0.5](scient-result:r/v.json#/a) end",
      "",
      "see [[target|label]] and [^1] here",
      "",
      "$$",
      "E=mc^2",
      "$$",
      "",
      "[^1]: note",
      "",
    ].join("\n");
    expectTypingAgrees(source);
    const context = contextOf(source);
    const and = positionOf(context.document, " and");
    // Before and after `$x^2$`.
    expect(inlineSourceOffsetForDocumentPosition(context, and - 1)).toBe(source.indexOf("$x^2$"));
    expect(inlineSourceOffsetForDocumentPosition(context, and)).toBe(source.indexOf(" and"));
    // Inside the math source: the nearest edge, never inside the atom.
    const math = source.indexOf("$x^2$");
    expect(inlineDocumentPositionForSourceOffset(context, math + 1)).toBe(and - 1);
    expect(inlineDocumentPositionForSourceOffset(context, math + 4)).toBe(and);
    expect(inlineSourceSelectionForDocumentSelection(context, and - 1, and)).toEqual({
      anchor: math,
      head: math + 5,
    });
    // A wiki link and a defined footnote reference are units too.
    const wiki = source.indexOf("[[target");
    // "see " then the wiki link atom.
    const after = positionOf(context.document, "see ") + 4 + 1;
    expect(inlineSourceOffsetForDocumentPosition(context, after)).toBe(source.indexOf(" and [^1]"));
    expect(inlineSourceOffsetForDocumentPosition(context, after - 1, "start")).toBe(wiki);
    // Display math is one block: its source maps before it.
    const display = context.document.child(2);
    expect(display.type.name).toBe("display_math");
    let displayPosition = 0;
    for (let index = 0; index < 2; index += 1) {
      displayPosition += context.document.child(index).nodeSize;
    }
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("mc^2"))).toBe(
      displayPosition,
    );
    expect(inlineSourceOffsetForDocumentPosition(context, displayPosition)).toBe(
      source.indexOf("$$\nE"),
    );
    expect(
      inlineSourceSelectionForDocumentSelection(
        context,
        displayPosition,
        displayPosition + display.nodeSize,
      ),
    ).toEqual({ anchor: source.indexOf("$$\nE"), head: source.indexOf("$$\n\n[^1]") + 2 });
  });

  it("maps hard breaks, quotes, lists and tables per textblock", () => {
    expectTypingAgrees("a  \nb\\\nc<br>d\n");
    expectTypingAgrees("> quoted\n> text **b**\n>\n> second\n");
    expectTypingAgrees("- one\n- two **2**\n  continued\n\n1. a\n2. b\n   - nested\n");
    expectTypingAgrees(
      "- [a](u)\n- b [c](v 'T')\n\n| [x](y) | z |\n|---|---|\n| w | [q][r] |\n\n[r]: /s\n",
    );
    expectTypingAgrees("| h1 | h2 |\n|----|:--:|\n| c1 | **c2** |\n| x \\| y | z |\n");
    const source = "- one\n- two\n";
    const context = contextOf(source);
    const two = positionOf(context.document, "two");
    // The list marker between items belongs to the next item.
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("- two"))).toBe(two);
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("- two"), "end")).toBe(
      positionOf(context.document, "one") + 3,
    );
  });

  it("tells repeated words apart by position, never by text", () => {
    const source = "foo foo foo\n\nfoo **foo** foo\n\n| foo | foo |\n|---|---|\n| foo | foo |\n";
    expectTypingAgrees(source);
    const context = contextOf(source);
    for (let occurrence = 0; occurrence < 10; occurrence += 1) {
      const position = positionOf(context.document, "foo", occurrence);
      expect(inlineSourceOffsetForDocumentPosition(context, position + 1)).toBe(
        nthIndex(source, "foo", occurrence) + 1,
      );
      expect(
        inlineDocumentPositionForSourceOffset(context, nthIndex(source, "foo", occurrence) + 2),
      ).toBe(position + 2);
    }
  });

  it("keeps reversed selections reversed", () => {
    const source = "alpha beta gamma\n\nsecond line\n";
    const context = contextOf(source);
    const beta = positionOf(context.document, "beta");
    const line = positionOf(context.document, "line");
    expect(inlineSourceSelectionForDocumentSelection(context, line + 2, beta + 1)).toEqual({
      anchor: source.indexOf("line") + 2,
      head: source.indexOf("beta") + 1,
    });
    expect(
      inlineDocumentSelectionForSourceSelection(
        context,
        source.indexOf("line") + 2,
        source.indexOf("beta") + 1,
      ),
    ).toEqual({ anchor: line + 2, head: beta + 1 });
  });

  it("maps blank lines, front matter, raw HTML and direction wrappers safely", () => {
    const source = [
      "---",
      "title: x",
      "---",
      "",
      "<div>",
      "raw",
      "</div>",
      "",
      "",
      "after",
      "",
      '<div dir="rtl">',
      "",
      "שלום עולם",
      "",
      "</div>",
      "",
    ].join("\n");
    const context = contextOf(source);
    const offsets: number[] = [];
    let offset = 0;
    context.document.forEach((node) => {
      offsets.push(offset);
      offset += node.nodeSize;
    });
    expect(context.document.child(0).isAtom).toBe(true);
    expect(context.document.child(1).isAtom).toBe(true);
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("title"))).toBe(0);
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("raw"))).toBe(offsets[1]);
    // The blank lines after the raw block go forward to the next text.
    const after = positionOf(context.document, "after");
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("\n\n\nafter") + 2)).toBe(
      after,
    );
    expect(
      inlineDocumentPositionForSourceOffset(context, source.indexOf("\n\n\nafter") + 2, "end"),
    ).toBe(offsets[2]);
    const hebrew = positionOf(context.document, "עולם");
    expect(inlineSourceOffsetForDocumentPosition(context, hebrew)).toBe(source.indexOf("עולם"));
    expect(
      inlineDocumentPositionForSourceOffset(context, source.indexOf('<div dir="rtl">') + 3),
    ).toBe(positionOf(context.document, "שלום"));
    // The document end.
    expect(inlineDocumentPositionForSourceOffset(context, source.length)).toBe(hebrew + 4);
    expect(inlineSourceOffsetForDocumentPosition(context, context.document.content.size)).toBe(
      source.indexOf("עולם") + 4,
    );
  });

  it("follows an edit: an edited block is re-read, untouched blocks keep their anchors", () => {
    const source = "First **one** here.\n\nSecond `two` there.\n";
    const projection = createScientMarkdownProjection(source);
    const state = EditorState.create({ doc: projection.document });
    const one = positionOf(projection.document, "one");
    const edited = state.tr.insertText("NEW ", one).doc;
    const projected = projectScientMarkdownSource(projection, edited);
    expect(projected.source).toBe("First NEW **one** here.\n\nSecond `two` there.\n");
    const context: ScientInlineAnchorContext = {
      document: edited,
      source: projected.source,
      blockRanges: projected.blockRanges,
      ledger: null,
      definitionsLedger: projection.ledger,
    };
    const newOne = positionOf(edited, "one");
    // Typing before the bold word is plain text: before its `**`; a selection starts inside.
    expect(inlineSourceOffsetForDocumentPosition(context, newOne)).toBe(
      projected.source.indexOf("**one"),
    );
    expect(inlineSourceOffsetForDocumentPosition(context, newOne, "start")).toBe(
      projected.source.indexOf("one"),
    );
    const two = positionOf(edited, "two");
    expect(inlineSourceOffsetForDocumentPosition(context, two + 1)).toBe(
      projected.source.indexOf("two") + 1,
    );
    expect(
      inlineDocumentPositionForSourceOffset(context, projected.source.indexOf("two") + 1),
    ).toBe(two + 1);
    // A fresh ledger of the new source agrees with the per-block parse.
    const fresh = contextOf(projected.source);
    expect(
      inlineSourceOffsetForDocumentPosition(fresh, positionOf(fresh.document, "one"), "start"),
    ).toBe(projected.source.indexOf("one"));
  });

  it("keeps exact anchors around an atom whose Markdown spelling it cannot reproduce", () => {
    // A single-quoted image title is written back with double quotes, so the image's own source
    // is not found; its neighbours still align from both ends.
    const source = "before ![i](a.png 'T') after\n";
    expectTypingAgrees(source);
    const context = contextOf(source);
    const after = positionOf(context.document, " after");
    expect(inlineSourceOffsetForDocumentPosition(context, after - 1)).toBe(source.indexOf("!["));
    expect(inlineSourceOffsetForDocumentPosition(context, after)).toBe(source.indexOf(" after"));
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("a.png"))).toBe(after - 1);
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("'T')"))).toBe(after);
  });

  it("aligns atoms by their Markdown from either end around an unreadable one", () => {
    // Each side of the unreadable image must pass an atom by its exact Markdown on its own.
    const source = "$a$ before ![i](a.png 'T') after [^1] \\(b\\)\n\n[^1]: n\n";
    expectTypingAgrees(source);
    const context = contextOf(source);
    const before = positionOf(context.document, "before");
    const after = positionOf(context.document, " after");
    expect(inlineSourceOffsetForDocumentPosition(context, before + 3)).toBe(
      source.indexOf("before") + 3,
    );
    expect(inlineSourceOffsetForDocumentPosition(context, after + 3)).toBe(
      source.indexOf(" after") + 3,
    );
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("fore"))).toBe(before + 2);
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("ter"))).toBe(after + 3);
  });

  it("maps a region where rich text and source disagree to its nearest aligned edge", () => {
    // Any disagreement (a parser difference, a stale ledger) stays local to where it is.
    const rich = contextOf("alpha beta gamma\n\nnext block\n");
    const source = "alpha BETA gamma\n\nnext block\n";
    const context = { ...rich, source, ledger: createScientMarkdownProjection(source).ledger };
    const beta = positionOf(rich.document, "beta");
    expect(inlineSourceOffsetForDocumentPosition(context, beta - 1)).toBe(5);
    expect(inlineSourceOffsetForDocumentPosition(context, beta + 4)).toBe(source.indexOf(" gamma"));
    expect(inlineSourceOffsetForDocumentPosition(context, beta + 2, "start")).toBe(6);
    expect(inlineSourceOffsetForDocumentPosition(context, beta + 2, "end")).toBe(10);
    expect(inlineSourceOffsetForDocumentPosition(context, beta + 1)).toBe(6);
    expect(inlineSourceOffsetForDocumentPosition(context, beta + 3)).toBe(10);
    expect(inlineDocumentPositionForSourceOffset(context, 7)).toBe(beta);
    expect(inlineDocumentPositionForSourceOffset(context, 9)).toBe(beta + 4);
    expect(inlineDocumentPositionForSourceOffset(context, source.indexOf("gamma"))).toBe(beta + 5);
    // Other blocks are unaffected.
    const next = positionOf(rich.document, "block");
    expect(inlineSourceOffsetForDocumentPosition(context, next)).toBe(source.indexOf("block"));
  });

  it("stays safe when a draft block does not parse as one block on its own", () => {
    const fragment = "[a]:k\nt\n-";
    expect(createMarkdownSourceLedger(fragment).blocks.map((block) => block.kind)).toEqual([
      "definition",
      "heading",
    ]);
    const rich = contextOf("t\n");
    const source = `${fragment}\n`;
    const context = {
      ...rich,
      source,
      blockRanges: [{ from: 0, to: source.length }],
      ledger: null,
    };
    const offset = inlineSourceOffsetForDocumentPosition(context, 1);
    expect(offset).not.toBeNull();
    expect(offset!).toBeGreaterThanOrEqual(0);
    expect(offset!).toBeLessThanOrEqual(source.length);
    expect(inlineDocumentPositionForSourceOffset(context, 6)).toBe(1);
    expect(inlineDocumentSelectionForSourceSelection(context, 0, source.length)).not.toBeNull();
  });

  it("parses a block alone only within the incremental budget, definitions included", () => {
    const definitions = Array.from({ length: 2000 }, (_, i) => `[label ${i}]: /target-${i}`);
    const source = `See [the text][Label  7] and [^n].\n\n${definitions.join("\n\n")}\n\n[^n]: note\n`;
    const context = withoutLedger(contextOf(source));
    const text = positionOf(context.document, "text");
    expect(inlineSourceOffsetForDocumentPosition(context, text, "start")).toBe(
      source.indexOf("text"),
    );
    // Only the two definitions the paragraph uses go with it.
    const paragraph = source.slice(0, source.indexOf("\n\n"));
    expect(inlineAnchorParseInput(`${paragraph}\n\n`, context.definitionsLedger!)).toBe(
      `${paragraph}\n\n[label 7]: #\n\n[^n]: x\n`,
    );
    expect(inlineAnchorParseInput("No references here.", context.definitionsLedger!)).toBe(
      "No references here.",
    );
    // The budget counts the definitions: a block that fits alone but not with them is not parsed.
    const filler = "x".repeat(INCREMENTAL_WINDOW_LENGTH - paragraph.length - 10);
    expect(inlineAnchorParseInput(`${filler}${paragraph}`, null)).not.toBeNull();
    expect(inlineAnchorParseInput(`${filler}${paragraph}`, context.definitionsLedger!)).toBeNull();
    // After the link, typing goes past `][Label  7]`, which only a defined label explains.
    expect(inlineSourceOffsetForDocumentPosition(context, text + 4)).toBe(source.indexOf(" and"));
  });

  it("keeps long ordinary text exact without parsing it", () => {
    const words = ["שלום", "world", "עולם", "Markdown", "😀", "text", "ok"];
    const lines = Array.from({ length: 400 }, (_, line) =>
      Array.from({ length: 8 }, (_, word) => words[(line + word) % words.length]).join(" "),
    );
    const source = `${lines.join("\n")}\n`;
    expect(source.length).toBeGreaterThan(INCREMENTAL_WINDOW_LENGTH);
    const context = withoutLedger(contextOf(source));
    expect(inlineAnchorParseInput(source, null)).toBeNull();
    // One paragraph; soft breaks are spaces, so every text position is its source offset + 1.
    for (const position of textPositions(context.document)) {
      expect(inlineSourceOffsetForDocumentPosition(context, position)).toBe(position - 1);
      expect(inlineDocumentPositionForSourceOffset(context, position - 1)).toBe(position);
    }

    // Indented continuation lines, CRLF, an escape and hard breaks stay exact too.
    const marked = Array.from(
      { length: 500 },
      (_, line) => `${line % 2 ? "  " : ""}w${line} שלום \\* world${line % 5 === 4 ? "  " : ""}`,
    ).join("\r\n");
    const markedContext = withoutLedger(contextOf(`${marked}\r\n`));
    expect(inlineAnchorParseInput(marked, null)).toBeNull();
    for (let line = 0; line < 500; line += 1) {
      const word = `w${line} `;
      const position = positionOf(markedContext.document, word);
      const offset = marked.indexOf(word);
      expect(inlineSourceOffsetForDocumentPosition(markedContext, position, "start")).toBe(offset);
      expect(inlineSourceOffsetForDocumentPosition(markedContext, position + 1)).toBe(offset + 1);
      expect(inlineDocumentPositionForSourceOffset(markedContext, offset + 1)).toBe(position + 1);
      const star = positionOf(markedContext.document, "* world", line);
      expect(inlineSourceOffsetForDocumentPosition(markedContext, star + 1)).toBe(
        marked.indexOf("\\* world", offset) + 2,
      );
    }
  });

  it("bounds dense syntax past the budget: exact ordinary ends, stable between", () => {
    const dense = Array.from(
      { length: 300 },
      (_, i) => `**b${i}** [l${i}](u${i}) \`c${i}\` $x_${i}$`,
    ).join(" ");
    const source = `plain start ${dense} plain end\n`;
    expect(source.length).toBeGreaterThan(INCREMENTAL_WINDOW_LENGTH);
    const context = withoutLedger(contextOf(source));
    expect(inlineAnchorParseInput(source, null)).toBeNull();
    const start = positionOf(context.document, "start");
    expect(inlineSourceOffsetForDocumentPosition(context, start + 2)).toBe(
      source.indexOf("start") + 2,
    );
    const end = positionOf(context.document, "plain end");
    expect(inlineSourceOffsetForDocumentPosition(context, end + 7)).toBe(
      source.indexOf("plain end") + 7,
    );
    for (const position of textPositions(context.document)) {
      const offset = inlineSourceOffsetForDocumentPosition(context, position)!;
      const back = inlineDocumentPositionForSourceOffset(context, offset)!;
      expect(inlineSourceOffsetForDocumentPosition(context, back)).toBe(offset);
    }
  });

  it("replaces approximate positions when the exact ledger arrives for the same block", () => {
    const padding = "a **bold** b ".repeat(380);
    const source = padding + "**middle** " + padding + "end";
    const exact = contextOf(source);
    const center = positionOf(exact.document, "middle") + 2;
    inlineSourceOffsetForDocumentPosition(withoutLedger(exact), center);
    expect(inlineSourceOffsetForDocumentPosition(exact, center)).toBe(source.indexOf("middle") + 2);
  });

  it("returns null for an inconsistent context", () => {
    const context = contextOf("a\n\nb\n");
    expect(
      inlineSourceOffsetForDocumentPosition({ ...context, blockRanges: [{ from: 0, to: 3 }] }, 1),
    ).toBeNull();
    expect(inlineDocumentPositionForSourceOffset(context, Number.NaN)).toBeNull();
  });
});
