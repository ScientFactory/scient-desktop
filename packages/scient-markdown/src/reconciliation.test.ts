import { describe, expect, it } from "vite-plus/test";
import type { Nodes } from "mdast";

import {
  markdownBlockHunks,
  markdownProvenCuts,
  reconcileMarkdown,
  reconciliationWork,
} from "./reconciliation.ts";
import {
  applyMarkdownSourcePatches,
  createMarkdownSourceLedgerInOnePass,
  parseMarkdownRoot,
} from "./sourceLedger.ts";

/** Every node of a syntax tree, with document offsets, as one comparable string. */
function treeShape(node: Nodes, shift: number): string {
  const { type, position, ...rest } = node;
  const children = "children" in node ? node.children : [];
  const fields = Object.entries(rest)
    .filter(([name]) => name !== "children" && name !== "data" && name !== "value")
    .map(([name, value]) => `${name}=${JSON.stringify(value)}`);
  const at = `${(position?.start.offset ?? 0) + shift}-${(position?.end.offset ?? 0) + shift}`;
  return `${type}@${at}[${fields.join(",")}](${children.map((child) => treeShape(child, shift)).join(";")})`;
}

/** Every link and footnote definition label of a parsed document, nested ones included. */
function definitionLabels(node: Nodes, labels: string[] = []): string[] {
  if (node.type === "definition") labels.push(`[${node.label}]: /`);
  if (node.type === "footnoteDefinition") labels.push(`[^${node.label}]: .`);
  if ("children" in node) for (const child of node.children) definitionLabels(child, labels);
  return labels;
}

/**
 * Top-level trees of a piece parsed alone with the document's definition labels supplied,
 * since a reference's node depends only on whether its label is defined. The labels go
 * after a comment, before the piece, or after the first piece (front matter, BOM).
 */
function pieceTrees(doc: string, start: number, end: number, labels: readonly string[]): string[] {
  const piece = doc.slice(start, end);
  const bom = start === 0 && doc.startsWith("\uFEFF") ? 1 : 0;
  if (labels.length === 0 || (start === 0 && end === doc.length))
    return parseMarkdownRoot(piece, start === 0).children.map((node) =>
      treeShape(node, start === 0 ? bom : start),
    );
  const definitions = `<!-- definitions -->\n\n${labels.join("\n\n")}\n`;
  if (start === 0) {
    const root = parseMarkdownRoot(`${piece}${definitions}`, true);
    return root.children
      .filter((node) => node.position!.start.offset! + bom < piece.length)
      .map((node) => treeShape(node, bom));
  }
  const prefix = `${definitions}\n`;
  const root = parseMarkdownRoot(`${prefix}${piece}`, false);
  return root.children
    .filter((node) => node.position!.start.offset! >= prefix.length)
    .map((node) => treeShape(node, start - prefix.length));
}

describe("conservative Markdown reconciliation", () => {
  const base = "First paragraph.\n\nSecond paragraph.\n";
  it("combines independent edits and returns exact local-to-merged patches", () => {
    const local = base.replace("First", "My first");
    const disk = base.replace("Second", "Their second");
    const result = reconcileMarkdown(base, local, disk)!;
    expect(result.source).toBe("My first paragraph.\n\nTheir second paragraph.\n");
    expect(applyMarkdownSourcePatches(local, result.patches)).toBe(result.source);
  });
  it("returns minimal exact patches beside local typing", () => {
    const local = "My " + base;
    const result = reconcileMarkdown(base, local, base + "\n## Agent appendix\n")!;
    expect(result.patches).toEqual([
      { start: local.length, end: local.length, replacement: "\n## Agent appendix\n" },
    ]);
    const figure = '![Plot](plot.png "Caption")\n\nIndependent paragraph.\n';
    const typed = 'Local text![Plot](plot.png "Caption")\n\nIndependent paragraph.\n';
    expectMerged(
      figure,
      typed,
      figure.replace("Independent", "Agent"),
      typed.replace("Independent", "Agent"),
    );
  });
  it("accepts an independent appendix without duplicating identical edits", () => {
    const local = base.replace("First", "My first");
    const disk = local + "\n## Agent appendix\n\nNew content.\n";
    expect(reconcileMarkdown(base, local, disk)?.source).toBe(disk);
  });
  it("combines an edit to the last block with a separated appendix", () => {
    const original = base + "\n";
    const local = original.replace("Second", "My second");
    const disk = original + "## Appendix\n";
    expect(reconcileMarkdown(original, local, disk)?.source).toBe(local + "## Appendix\n");
  });
  it("keeps same-block, delete/edit and same-position insertions unresolved", () => {
    expect(
      reconcileMarkdown(base, base.replace("First", "Mine"), base.replace("paragraph.", "theirs.")),
    ).toBeNull();
    expect(
      reconcileMarkdown(base, "Second paragraph.\n", base.replace("First", "Theirs")),
    ).toBeNull();
    expect(reconcileMarkdown(base, base + "\nMine\n", base + "\nTheirs\n")).toBeNull();
  });
  it("does not guess repeated block identities or changing global definitions", () => {
    const repeated = "Same\n\nSame\n\nLast\n";
    expect(
      reconcileMarkdown(repeated, repeated.replace("Last", "Local"), repeated + "\nRemote\n"),
    ).toBeNull();
    const references = base + "\n[ref]: /old\n";
    expect(
      reconcileMarkdown(
        references,
        references.replace("First", "Mine"),
        references.replace("/old", "/new"),
      ),
    ).toBeNull();
  });
  it("preserves BOM, CRLF, mixed direction, emoji and exact punctuation", () => {
    const original = "\uFEFFשלום 😀\r\n\r\nمرحبا **world**\r\n";
    const local = original.replace("שלום", "שלום!");
    const disk = original.replace("world", "earth");
    const result = reconcileMarkdown(original, local, disk)!;
    expect(result.source).toBe(local.replace("world", "earth"));
    expect(applyMarkdownSourcePatches(local, result.patches)).toBe(result.source);
  });
  it("recognizes nested reference context without blocking unchanged definitions", () => {
    for (const definitions of [
      "> [ref]: /old\n",
      "- Item\n\n  [ref]: /old\n",
      "[^note]: Old note\n",
    ]) {
      const original = base + "\n" + definitions;
      const local = original.replace("First", "Mine");
      expect(reconcileMarkdown(original, local, original.replace(/old|Old/u, "new"))).toBeNull();
      expect(reconcileMarkdown(original, local, original.replace("Second", "Theirs"))?.source).toBe(
        local.replace("Second", "Theirs"),
      );
    }
  });
  it("preserves exact slices for every disjoint pair of compound-block edits", () => {
    const blocks = [
      "# Heading\n\n",
      "Paragraph 😀 with **bold** and שלום.\n\n",
      "- [ ] Task one\n- [ ] Task two\n\n",
      "| Left | Right |\n| :--- | ---: |\n| One | Two |\n\n",
      "````ts\nconst value = 1;\n````\n\n",
      "$$\na^2 + b^2 = c^2\n$$\n\n",
      "> Quoted words.\n\n",
    ];
    const original = blocks.join("");
    for (let localIndex = 0; localIndex < blocks.length; localIndex++) {
      for (let remoteIndex = 0; remoteIndex < blocks.length; remoteIndex++) {
        if (localIndex === remoteIndex) continue;
        const localBlocks = [...blocks];
        const remoteBlocks = [...blocks];
        localBlocks[localIndex] = blocks[localIndex]!.replace(/[A-Za-z]/u, "Local");
        remoteBlocks[remoteIndex] = blocks[remoteIndex]!.replace(/[A-Za-z]/u, "Remote");
        const expected = [...localBlocks];
        expected[remoteIndex] = remoteBlocks[remoteIndex]!;
        const result = reconcileMarkdown(original, localBlocks.join(""), remoteBlocks.join(""))!;
        expect(result?.source).toBe(expected.join(""));
        expect(applyMarkdownSourcePatches(localBlocks.join(""), result.patches)).toBe(
          result.source,
        );
      }
    }
  });
  it("treats compound tables, lists and code blocks as indivisible", () => {
    for (const source of [
      "- One\n- Two\n",
      "| One | Two |\n| --- | --- |\n| A | B |\n",
      "```\nOne\nTwo\n```\n",
    ]) {
      expect(
        reconcileMarkdown(source, source.replace("One", "Mine"), source.replace("Two", "Theirs")),
      ).toBeNull();
    }
  });
  it("bounds work instead of freezing on an oversized draft", () => {
    const source = "a".repeat(256_001);
    expect(reconcileMarkdown(source, source + "b", source + "c")).toBeNull();
  });
  it("keeps a conflict when the merge would parse a kept block unlike either side", () => {
    // Disk's `---` is an unclosed front matter opener, so its `- item` is a paragraph;
    // local's `-->` turns `---` into a heading underline, which would make it a list.
    expect(
      reconcileMarkdown(
        "---\n\n- item\n- item\n\n",
        "-->\n---\n\n- item\n- item\n\n",
        "---\n\n- item\n\n",
      ),
    ).toBeNull();
    // A `$$` line joins a list item on one side; the other turns the quote into `$` text.
    expect(
      reconcileMarkdown(
        "1. $a\n\n> quote\nlazy\n\n",
        "1. $a\n$$\n> quote\nlazy\n\n",
        "1. $a\n\n$\nlazy\n\n",
      ),
    ).toBeNull();
  });
  it("never duplicates an insertion that a wider change on the other side also holds", () => {
    const cases = [
      [
        "Note\n\nNote\n\nEnd\n",
        "Note\n\nNote\n\nMine\n\nEnd\n",
        "Mine\n\nNote\n\nNote\n\nMine\n\nEnd\n",
      ],
      [
        "TODO\n\nTODO\n\nEnd\n",
        "TODO\n\nTODO\n\nSummary.\n\nEnd\n",
        "Intro.\n\nTODO\n\nTODO\n\nSummary.\n\nEnd\n",
      ],
      [
        "TODO\n\nTODO\n\nEnd\n",
        "Summary.\n\nTODO\n\nTODO\n\nEnd\n",
        "Summary.\n\nTODO\n\nTODO\n\nMore.\n\nEnd\n",
      ],
    ] as const;
    for (const [base, local, disk] of cases) {
      expect(reconcileMarkdown(base, local, disk)).toBeNull();
      expect(reconcileMarkdown(base, disk, local)).toBeNull();
    }
    // With unique blocks the shared insertion is identified and taken once.
    expectMerged(
      "A\n\nB\n\nEnd\n",
      "A\n\nB\n\nSummary.\n\nEnd\n",
      "Intro.\n\nA\n\nB\n\nSummary.\n\nEnd\n",
      "Intro.\n\nA\n\nB\n\nSummary.\n\nEnd\n",
    );
  });
  it("never moves an edit to an identical passage that the other side's change frees", () => {
    // Disk removes a closing `$$` or turns a `<div dir>` opener into `$$`: the first copy
    // joins a new math block, and an identical passage that was inside math becomes the
    // only top-level copy. Matching by text would move the local edit onto it.
    const cases = [
      [
        "Another paragraph\n\nSame\n\n<div>\nhtml\n</div>\n\n$$\nx\n$$\n\n* star\n\nText with ``` inline\n\na | $x$\n\n$$\n\n1. one\n2. two\n\na | $x$\n\n$$\n\n",
        (text: string) => text.replace("a | $x$\n\n$$\n\n1.", "a | $x$\n edited\n$$\n\n1."),
        (text: string) => text.replace("$$\nx\n$$\n", "$$\nx\n"),
      ],
      [
        '<!--\nmulti\n\nline\n-->\n\n<div dir="rtl">\n\nשלום\n\n</div>\n\nמילה עברית\n\n$$\n\n<div dir="rtl">\n\nשלום\n\n</div>\n\n$x$\n\n',
        (text: string) => text.replace("שלום", "שלום edited"),
        (text: string) => text.replace('<div dir="rtl">', "$$"),
      ],
    ] as const;
    for (const [base, edit, outside] of cases) {
      const local = edit(base);
      const disk = outside(base);
      expect(local).not.toBe(base);
      expect(disk).not.toBe(base);
      expect(reconcileMarkdown(base, local, disk)).toBeNull();
      expect(reconcileMarkdown(base, disk, local)).toBeNull();
      // The same edits far apart in a large document, merged in windows.
      const filler = "Filler paragraph.\n\n".repeat(16_000);
      const large = (text: string) => filler + text + filler;
      expect(reconcileMarkdown(large(base), large(local), large(disk))).toBeNull();
      expect(reconcileMarkdown(large(base), large(disk), large(local))).toBeNull();
    }
    // An identical passage elsewhere does not block an edit that stays in place.
    const twice = "Same\n\nMiddle\n\nSame\n\nEnd\n";
    expectMerged(
      twice,
      twice.replace("Middle", "Middle edited"),
      twice.replace("End", "End edited"),
      "Same\n\nMiddle edited\n\nSame\n\nEnd edited\n",
    );
  });
  it("resolves a reference in one window against its definition in another", () => {
    const doc = "- a\n- b [ref] c\n\nMiddle\n\n[ref]: /url\n";
    const cuts = markdownProvenCuts(doc);
    // The reference and its definition fall in different pieces.
    expect(
      cuts.filter((cut) => cut > doc.indexOf("[ref] c") && cut <= doc.indexOf("[ref]:")),
    ).not.toHaveLength(0);
    const whole = parseMarkdownRoot(doc, true).children.map((node) => treeShape(node, 0));
    expect(whole.join()).toContain("linkReference");
    const bounds = [...cuts, doc.length];
    const pieces = (labels: readonly string[]) =>
      bounds
        .slice(0, -1)
        .flatMap((start, index) => pieceTrees(doc, start, bounds[index + 1]!, labels));
    expect(pieces(definitionLabels(parseMarkdownRoot(doc, true)))).toEqual(whole);
    // Without the document's definitions the piece is plain text: the oracle needs them.
    expect(pieces([])).not.toEqual(whole);

    // Merges: unchanged definitions keep the reference resolved; a definition that appears,
    // goes or changes elsewhere changes how the reference parses, so it stays a conflict.
    // Keep the definition 280,000 characters away, beyond the whole-file fallback. Use
    // longer paragraphs so the independent full parse need not build 32,000 nodes.
    const filler = ("Filler".repeat(120) + "\n\n").repeat(200);
    for (const pad of ["", filler]) {
      const base = `See [ref] here.\n\n${pad}Middle.\n\n${pad}[ref]: /url\n`;
      const local = base.replace("See [ref] here.", "See [ref] there.");
      const merged = reconcileMarkdown(base, local, base.replace("Middle.", "Middle!"));
      expect(merged?.source).toBe(local.replace("Middle.", "Middle!"));
      expectExactPatches(local, merged!);
      const tree = parseMarkdownRoot(merged!.source, true).children[0]!;
      expect(treeShape(tree, 0)).toContain('linkReference@4-9[label="ref"');
      expect(reconcileMarkdown(base, local, base.replace("[ref]: /url\n", ""))).toBeNull();
      expect(reconcileMarkdown(base, local, base.replace("/url", "/other"))).toBeNull();
      const unresolved = base.replace("[ref]: /url\n", "Last.\n");
      expect(
        reconcileMarkdown(
          unresolved,
          unresolved.replace("here", "there"),
          `${unresolved}\n[ref]: /url\n`,
        ),
      ).toBeNull();
      expect(
        reconcileMarkdown(
          unresolved,
          unresolved.replace("Middle.", "Middle [ref]."),
          `${unresolved}\n[ref]: /url\n`,
        ),
      ).toBeNull();
    }
  });
  it("keeps a conflict when an unpaired `$` after a tag swallows a definition", () => {
    // `$` inside the href pairs with nothing the table extension accepts, so the closing
    // `$` looks ahead and disk's emptied list item lets it take the footnote definition.
    const base =
      '<a href="$">x</a> $\n\n<!-- comment -->\n\nParagraph text here\n\n$$\n\n$$\n\n```\n```\n\n$$\n\n- $$\n\n$ $ $\n\n[^n]: note\n\n';
    const local = base
      .replace("Paragraph text here\n\n", "```\n```\nParagraph text here\n\n")
      .replace("```\n```\n\n$$", "$$");
    const disk = base.replace("- $$\n\n", "\n\n\n");
    expect(reconcileMarkdown(base, local, disk)).toBeNull();
  });
  it("keeps insertions where the other side changed both neighbouring blocks", () => {
    // Both sides replaced the blank line under the heading; their order would be a guess.
    expect(
      reconcileMarkdown(
        "Setext\n===\n\n> quote\n",
        "Setext\n===\n- \n> quote\n",
        "Setext\n===\n```\n> quote\n",
      ),
    ).toBeNull();
  });
});

/** Deterministic 32-bit generator (mulberry32). */
function random(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/** Patches are minimal and exact: ordered, disjoint, and never split a surrogate pair or CRLF. */
function expectExactPatches(
  local: string,
  result: NonNullable<ReturnType<typeof reconcileMarkdown>>,
) {
  expect(applyMarkdownSourcePatches(local, result.patches)).toBe(result.source);
  let previousEnd = 0;
  for (const patch of result.patches) {
    expect(patch.start).toBeGreaterThanOrEqual(previousEnd);
    expect(patch.end).toBeGreaterThanOrEqual(patch.start);
    expect(patch.end > patch.start || patch.replacement !== "").toBe(true);
    for (const offset of [patch.start, patch.end]) {
      const before = local.charCodeAt(offset - 1);
      const after = local.charCodeAt(offset);
      const splitsPair = before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
      expect(splitsPair || (before === 0x0d && after === 0x0a)).toBe(false);
    }
    previousEnd = patch.end;
  }
}

function expectMerged(base: string, local: string, disk: string, expected: string) {
  const result = reconcileMarkdown(base, local, disk);
  expect(result?.source).toBe(expected);
  expectExactPatches(local, result!);
}

/** Every maximal common subsequence of `before` and `after`, as sets of "i,j" pairs. */
function longestAlignments(before: readonly string[], after: readonly string[]) {
  const n = before.length;
  const m = after.length;
  const table = Array.from({ length: n + 1 }, () => Array.from<number>({ length: m + 1 }).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i]![j] =
        before[i] === after[j]
          ? 1 + table[i + 1]![j + 1]!
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const result: Set<string>[] = [];
  const walk = (i: number, j: number, pairs: string[]) => {
    if (i >= n || j >= m || table[i]![j] === 0) {
      result.push(new Set(pairs));
      return;
    }
    for (let x = i; x < n; x++)
      for (let y = j; y < m; y++)
        if (
          before[x] === after[y] &&
          table[x]![y] === table[i]![j] &&
          table[i]![j] === 1 + table[x + 1]![y + 1]!
        )
          walk(x + 1, y + 1, [...pairs, `${x},${y}`]);
  };
  walk(0, 0, []);
  return result;
}

describe("block correspondence", () => {
  const sequences = (alphabet: string, max: number) => {
    const all: string[][] = [[]];
    for (let length = 1; length <= max; length++) {
      const next: string[][] = [[]];
      for (let index = 0; index < length; index++)
        next.splice(
          0,
          next.length,
          ...next.flatMap((items) => [...alphabet].map((c) => [...items, c])),
        );
      all.push(...next);
    }
    return all;
  };

  it("never credits a kept block to an ambiguous copy (exhaustive, all longest alignments)", () => {
    for (const [alphabet, max] of [
      ["ab", 4],
      ["abc", 3],
    ] as const) {
      const all = sequences(alphabet, max);
      for (const before of all)
        for (const after of all) {
          const hunks = markdownBlockHunks(before, after);
          const output: string[] = [];
          const kept: Array<[number, number]> = [];
          let at = 0;
          for (const hunk of hunks) {
            for (; at < hunk.start; at++) kept.push([at, output.push(before[at]!) - 1]);
            output.push(...hunk.inserted);
            at = hunk.end;
          }
          for (; at < before.length; at++) kept.push([at, output.push(before[at]!) - 1]);
          expect(output).toEqual(after);
          // Anchors (unique in both, uncrossed) are identities by definition; every other kept
          // block must be matched the same way by every longest alignment of its segment.
          const unique = (items: readonly string[], item: string) =>
            items.filter((other) => other === item).length === 1;
          const pairs = before.flatMap((item, index) =>
            unique(before, item) && unique(after, item)
              ? [[index, after.indexOf(item)] as const]
              : [],
          );
          const anchors = pairs.filter(([i, j]) =>
            pairs.every(([k, l]) => k === i || k < i === l < j),
          );
          const bounds = [[-1, -1] as const, ...anchors, [before.length, after.length] as const];
          for (let segment = 0; segment + 1 < bounds.length; segment++) {
            const [i0, j0] = bounds[segment]!;
            const [i1, j1] = bounds[segment + 1]!;
            const alignments = longestAlignments(before.slice(i0 + 1, i1), after.slice(j0 + 1, j1));
            for (const [i, j] of kept) {
              if (i <= i0 || i >= i1) continue;
              expect(j > j0 && j < j1).toBe(true);
              for (const alignment of alignments)
                expect(alignment.has(`${i - i0 - 1},${j - j0 - 1}`)).toBe(true);
            }
          }
        }
    }
  });

  it("keeps edits beside repeated paragraphs independent when anchors prove it", () => {
    const base = "Intro.\n\nSame\n\nFirst.\n\nSame\n\nMiddle.\n\nSame\n\nLast.\n";
    expectMerged(
      base,
      base.replace("First.", "My first."),
      base.replace("Last.", "Their last."),
      base.replace("First.", "My first.").replace("Last.", "Their last."),
    );
    // Deleting one of two adjacent copies is ambiguous: an edit to either copy conflicts.
    const twins = "Intro.\n\nSame\n\nSame\n\nLast.\n";
    expect(
      reconcileMarkdown(
        twins,
        twins.replace("Same\n\nSame", "Same"),
        twins.replace("Same\n\nLast", "Other\n\nLast"),
      ),
    ).toBeNull();
  });

  it("treats moved blocks as changed instead of guessing an order", () => {
    const base = "A.\n\nB.\n\nC.\n\nD.\n";
    const moved = "B.\n\nA.\n\nC.\n\nD.\n";
    expect(reconcileMarkdown(base, moved, base.replace("A.", "A2."))).toBeNull();
    expectMerged(base, moved, base.replace("D.", "D2."), moved.replace("D.", "D2."));
  });
});

const FRAGMENTS = [
  "# Heading",
  "Paragraph text",
  "Setext\n---",
  "Setext\n===",
  "```\ncode\n```",
  "```js\nx\n\ny\n```",
  "````\n```\n\n````",
  "```",
  "~~~\na\n\n~~~",
  "  ```\nindented fence\n\n  ```",
  "- ```\n  in list\n\n  ```",
  "> ```\n> q\n\n```",
  "$$\nx\n\n$$",
  "$$ meta\nx\n$$",
  "$$x$$ inline",
  "$$",
  "$",
  "a | $",
  "a $b | c",
  "| t |",
  "-|-",
  "x\n$",
  "<!-- comment -->",
  "<!--\nmulti\n\nline\n-->",
  "<!--",
  "<div>\nhtml\n</div>",
  "<details>\n```",
  "<script>\nx\n\n</script>",
  "<?php\n\n?>",
  "- item\n- item",
  "1. one\n2. two",
  "> quote\nlazy",
  "    indented code",
  "| a | b |\n| - | - |\n| 1 | 2 |",
  "[ref]: /url",
  "[^n]: note\n\n    continued",
  '<div dir="rtl">',
  "</div>",
  "---",
  "+++",
  "Text with ``` inline",
  "***",
  "\tTabbed",
  "  - indented list",
  "  <!--\nx",
  "- a\n\n  b",
  "Para\n```\nfence after para\n```",
  "* star",
  "**Bold** start",
  "2024 is a year",
  "1) not para",
  "*emph* start",
  "123456789012. long",
  "שלום 😀",
  // Math the table extension rejects inside a link destination, code span or tag.
  "[f]($y$)",
  "[x]($x) $",
  "`$x`end$",
  '<a href="$">x</a> $',
  "See [ref](u) and $x$.",
  "`code` then $y$",
  '[l](u "t)") $m$',
  "`` $a` `` $",
  "`` $a ` b$ $$ c $",
  "a | <$> $ $$ $",
  "a | `x` $a$ `y` $$",
  "a | www.x$y.com $ $$ $",
];

/**
 * Checks the documents `[from, to)` of one seeded sequence of 1,500: pieces parsed alone
 * give the whole document's blocks, definitions and trees. Returns the cuts checked.
 */
function checkCutProof(from: number, to: number): number {
  const next = random(20261221);
  let cuts = 0;
  for (let iteration = 0; iteration < to; iteration++) {
    let doc = "";
    const count = 3 + next(12);
    for (let index = 0; index < count; index++)
      doc += `${FRAGMENTS[next(FRAGMENTS.length)]}${["\n", "\n\n", "\n\n\n"][next(3)]}`;
    if (next(5) === 0) doc = doc.replaceAll("\n", "\r\n");
    if (next(7) === 0) doc = "\uFEFF" + doc;
    if (next(6) === 0) doc = "---\ntitle: x\n---\n\n" + doc;
    if (iteration < from) continue;
    let full;
    try {
      full = createMarkdownSourceLedgerInOnePass(doc);
    } catch {
      continue;
    }
    const bounds = [...new Set([...markdownProvenCuts(doc), doc.length])].toSorted((a, b) => a - b);
    cuts += bounds.length;
    const pieces: Array<[string, string]> = [];
    const context: string[] = [];
    const trees: string[] = [];
    const bom = doc.startsWith("\uFEFF") ? 1 : 0;
    const whole = parseMarkdownRoot(doc, true);
    const labels = definitionLabels(whole);
    for (let index = 0; index + 1 < bounds.length; index++) {
      const [start, end] = [bounds[index]!, bounds[index + 1]!];
      const ledger = createMarkdownSourceLedgerInOnePass(doc.slice(start, end));
      if (start > 0) expect(ledger.prefix).toBe("");
      // A piece after the start parses as body text, as merge windows do.
      trees.push(...pieceTrees(doc, start, end, labels));
      pieces.push(
        ...ledger.blocks.map((block): [string, string] => [
          block.kind,
          doc.slice(start + block.start, start + block.end),
        ]),
      );
      context.push(...ledger.contextSources);
    }
    expect(pieces).toEqual(
      full.blocks.map((block) => [block.kind, doc.slice(block.start, block.end)]),
    );
    expect(context).toEqual(full.contextSources);
    expect(trees).toEqual(whole.children.map((node) => treeShape(node, bom)));
  }
  return cuts;
}

describe("proven cut points", () => {
  it.each(Array.from({ length: 12 }, (_, batch) => batch * 125))(
    "cuts only where pieces parse as the whole document (125 documents starting at %i)",
    (start) => {
      expect(checkCutProof(start, start + 125)).toBeGreaterThan(250);
    },
  );

  it("does not cut while a top-level fence, math block, comment or `$` lookahead is open", () => {
    for (const open of [
      "```\n\nA\n\n",
      "$$\n\nA\n\n",
      "<!--\n\nA\n\n",
      "a | $x\n\nA\n\n",
      '<div dir="rtl">\n\nA\n\n',
    ]) {
      const doc = `${open}B\n\nC\n`;
      // Only the document start and its end.
      expect(markdownProvenCuts(doc)).toEqual([0, doc.length]);
    }
    expect(markdownProvenCuts("A\n\nB $x$ c\n\nC\n")).toEqual([0, 3, 12, 14]);
  });

  it("keeps a `$` lookahead open when its pair may sit inside a link, code span or tag", () => {
    // The table extension rejects math starting inside a literal range on its row, and the
    // closing run then looks ahead on its own, here to the end of the file.
    for (const line of ["[x]($x) $", "`$x`end$", '<a href="$">x</a> $']) {
      // The `$$` line is read while that lookahead is pending, so the proof stops there.
      expect(markdownProvenCuts(`${line}\n\nA\n\n$$\n\nB\n`)).toEqual([0]);
    }
    // A literal that ends before the math leaves the pair closed on its line.
    for (const line of ["See [ref](u) and $x$.", "`code` then $y$", "<b>bold</b> $z$"]) {
      const doc = `${line}\n\nA\n`;
      expect(markdownProvenCuts(doc)).toEqual([0, line.length + 2, doc.length]);
    }
    // Where the row may or may not hold a literal, both readings are followed: one pairs the
    // first `$` and leaves `$$` looking ahead past the blank line, which keeps the cut back.
    for (const [doc, cuts] of [
      ["* x\na | <$> $ $$ $\n\n$$\n", [0]],
      ["* x\n`` $a ` b$ $$ c $\n\n\nText\n", [0, 29]],
    ] as const) {
      expect(markdownProvenCuts(doc)).toEqual(cuts);
      const bounds = [...cuts, doc.length];
      expect(
        bounds
          .slice(0, -1)
          .flatMap((start, index) =>
            createMarkdownSourceLedgerInOnePass(doc.slice(start, bounds[index + 1])).blocks.map(
              (block) => doc.slice(start + block.start, start + block.end),
            ),
          ),
      ).toEqual(
        createMarkdownSourceLedgerInOnePass(doc).blocks.map((block) =>
          doc.slice(block.start, block.end),
        ),
      );
    }
  });
});

describe("large documents", () => {
  const dense = (target: number, newline = "\n") => {
    let source = "# Dense\n\n";
    for (let index = 1; source.length < target; index++)
      source += `## Heading ${index}\n\nShort paragraph ${index} with **bold** text.\n\n- bullet one\n- bullet two\n\n`;
    return (source + "Last paragraph.\n").replaceAll("\n", newline);
  };
  const scientific = (target: number) => {
    let source = "";
    for (let index = 1; source.length < target; index++)
      source += `Paragraph ${index} with $x_${index}$ inline.\n\n$$\n\\sum_{k=1}^{${index}} k\n$$\n\n\`\`\`py\nprint(${index})\n\n# blank inside\n\`\`\`\n\n<!-- note ${index} -->\n\nRepeated paragraph.\n\n`;
    return source + "[ref]: /end\n";
  };
  const insertAt = (source: string, fraction: number, needle: string, text: string) => {
    const at = source.indexOf(needle, Math.floor(source.length * fraction));
    return source.slice(0, at) + text + source.slice(at);
  };

  it.each([
    ["dense 300 KiB", dense(300 * 1024), "Short paragraph"],
    ["CRLF + BOM 300 KiB", "\uFEFF" + dense(300 * 1024, "\r\n"), "Short paragraph"],
    ["math, code and comments 300 KiB", scientific(300 * 1024), "Paragraph"],
  ] as const)(
    "merges independent outside changes in %s without a whole-document parse",
    (_name, base, needle) => {
      expect(
        createMarkdownSourceLedgerInOnePass(base.slice(0, 4096)).blocks.length,
      ).toBeGreaterThan(10);
      const local = insertAt(base, 0.1, needle, "Mine ");
      const nl = base.includes("\r\n") ? "\r\n" : "\n";
      const appendix = `${nl}## Agent appendix${nl}${nl}New.${nl}`;
      expectMerged(
        base,
        local,
        insertAt(base, 0.9, needle, "Theirs "),
        insertAt(local, 0.9, needle, "Theirs "),
      );
      expectMerged(base, local, base + appendix, local + appendix);
      // Several separate disk changes stay separate windows.
      const twice = insertAt(insertAt(base, 0.9, needle, "D "), 0.5, needle, "C ");
      const merged = reconcileMarkdown(base, local, twice)!;
      expect(merged.patches).toHaveLength(2);
      expect(applyMarkdownSourcePatches(local, merged.patches)).toBe(merged.source);
      // Same block, a changed definition, or a fence that swallows the rest stay conflicts.
      expect(reconcileMarkdown(base, local, insertAt(base, 0.1, needle, "Theirs "))).toBeNull();
      expect(reconcileMarkdown(base, local, base + `${nl}[new]: /x${nl}`)).toBeNull();
    },
  );

  it("merges beside repeated display equations, links and code spans in 300 KiB", () => {
    let base = "";
    for (let index = 1; base.length < 300 * 1024; index++)
      base += `Paragraph ${index}: see [ref](https://x.org/${index}) and $x_{${index}}$, \`code\` then $y$.\n\n$$\n\\sum_{k=1}^{${index}} k^2\n$$\n\nNote <b>${index}</b> then $z$.\n\n`;
    const local = insertAt(base, 0.1, "Paragraph", "Mine ");
    reconciliationWork.parsedCharacters = 0;
    expectMerged(
      base,
      local,
      insertAt(base, 0.9, "Paragraph", "Theirs "),
      insertAt(local, 0.9, "Paragraph", "Theirs "),
    );
    expect(reconciliationWork.parsedCharacters).toBeLessThan(16 * 1024);
  });

  it("keeps a local fence that swallows the rest of a large document in conflict", () => {
    const base = dense(600 * 1024);
    const local = insertAt(base, 0.1, "Short paragraph", "```\n\n");
    expect(
      reconcileMarkdown(base, local, insertAt(base, 0.9, "Short paragraph", "Theirs ")),
    ).toBeNull();
  });

  it("rejects many scattered outside edits with linear, bounded work", () => {
    const work = (kib: number) => {
      let base = "# Doc\n\n";
      for (let index = 1; base.length < kib * 1024; index++)
        base += `Paragraph number ${index} with some words.\n\n`;
      const local = base.replace("Paragraph number 1 ", "Mine 1 ");
      let count = 0;
      const disk = base.replace(/Paragraph number (\d+) with/gu, (match, digits: string) =>
        count++ % 2 === 0 && digits !== "1" ? `Paragraph number ${digits} WITH` : match,
      );
      const lines = (base.split("\n").length + local.split("\n").length) * 2;
      reconciliationWork.scannedLines = 0;
      reconciliationWork.parsedCharacters = 0;
      expect(reconcileMarkdown(base, local, disk)).toBeNull();
      return { ...reconciliationWork, lines };
    };
    const [smaller, larger] = [work(300), work(600)];
    for (const { scannedLines, parsedCharacters, lines } of [smaller, larger]) {
      // Four context attempts, each reading a line of base and side at most once per
      // window pass, and parsing at most the window budget.
      expect(scannedLines).toBeLessThanOrEqual(4 * lines);
      expect(parsedCharacters).toBeLessThanOrEqual(4 * 64 * 1024);
    }
    // The scan stops at the parse budget, so twice the document is no more work.
    expect(larger.scannedLines).toBeLessThanOrEqual(smaller.scannedLines);
    // The same edits on a smaller file fall back to the whole-document parse it always had.
    expect(work(200).parsedCharacters).toBeLessThanOrEqual(4 * 64 * 1024 + 3 * 256_000);
  });

  it("merges in a 2 MiB document (more than 60,000 blocks)", () => {
    const base = dense(2 * 1024 * 1024);
    const local = insertAt(base, 0.05, "Short paragraph", "Mine ");
    expectMerged(
      base,
      local,
      insertAt(base, 0.95, "Short paragraph", "Theirs "),
      insertAt(local, 0.95, "Short paragraph", "Theirs "),
    );
  });

  it("uses exact local patches from the session and ignores stale ones", () => {
    const base = dense(600 * 1024);
    const first = base.indexOf("Short paragraph", base.length * 0.1);
    const second = base.indexOf("Short paragraph", base.length * 0.5);
    const local =
      base.slice(0, first) + "A " + base.slice(first, second) + "B " + base.slice(second);
    const disk = insertAt(base, 0.9, "Short paragraph", "Theirs ");
    const expected = insertAt(local, 0.9, "Short paragraph", "Theirs ");
    const exact = [
      { start: first, end: first, replacement: "A " },
      { start: second, end: second, replacement: "B " },
    ];
    expect(
      reconcileMarkdown(base, local, disk, {
        localPatches: exact.map((patch) => ({ ...patch, removed: "" })),
      })?.source,
    ).toBe(expected);
    const stale = [{ start: 0, end: 1, replacement: "x", removed: "#" }];
    expect(reconcileMarkdown(base, local, disk, { localPatches: stale })?.source).toBe(expected);
  });
});

describe("randomized merges against whole-document parses", () => {
  it.each([0, 100, 200, 300, 400, 500])(
    "merges only provably independent changes, exactly (100 cases starting at %i)",
    (start) => {
      const next = random(7);
      const pool = FRAGMENTS.filter(
        (fragment) => !fragment.startsWith("<script") && !fragment.startsWith("<?"),
      );
      const edits = [
        "```",
        "$$",
        "<!--",
        "- ",
        "> ",
        "---",
        "",
        "Changed words",
        "[x]: /y",
        "😀",
        "$",
        "a | $",
      ];
      const edit = (doc: string) => {
        const lines = doc.split("\n");
        const at = next(lines.length);
        const kind = next(4);
        if (kind === 0) lines[at] = edits[next(edits.length)]!;
        else if (kind === 1) lines.splice(at, 0, edits[next(edits.length)]!);
        else if (kind === 2) lines.splice(at, 1);
        else lines[at] += " edited";
        return lines.join("\n");
      };
      const tokens = (text: string) => {
        const ledger = createMarkdownSourceLedgerInOnePass(text);
        return { ledger, tokens: ledger.blocks.map((block) => text.slice(block.start, block.end)) };
      };
      let merged = 0;
      // Replay the generator up to this batch so each case keeps the same inputs.
      for (let iteration = 0; iteration < start + 100; iteration++) {
        let base = "";
        for (let index = 4 + next(10); index > 0; index--) base += `${pool[next(pool.length)]}\n\n`;
        if (next(4) === 0) base = base.replaceAll("\n", "\r\n");
        const local = edit(base);
        const disk = edit(base);
        if (iteration < start || disk === base || disk === local) continue;
        const result = reconcileMarkdown(base, local, disk);
        if (!result) continue;
        merged += 1;
        expectExactPatches(local, result);
        let whole;
        try {
          whole = [tokens(base), tokens(local), tokens(disk), tokens(result.source)] as const;
        } catch {
          continue;
        }
        const [original, mine, theirs, combined] = whole;
        const context = (item: (typeof whole)[number]) =>
          JSON.stringify(item.ledger.contextSources);
        // No merge across a definition, footnote, front matter or HTML change.
        expect(context(mine)).toBe(context(original));
        expect(context(theirs)).toBe(context(original));
        expect(context(combined)).toBe(context(original));
        // No merge of two different changes to one block, judged on whole-document parses.
        const mineHunks = markdownBlockHunks(original.tokens, mine.tokens);
        const theirHunks = markdownBlockHunks(original.tokens, theirs.tokens);
        const equal = (a: (typeof mineHunks)[number], b: (typeof mineHunks)[number]) =>
          a.start === b.start && a.end === b.end && a.inserted.join("") === b.inserted.join("");
        const touch = (a: (typeof mineHunks)[number], b: (typeof mineHunks)[number]) =>
          a.start === a.end && b.start === b.end
            ? a.start === b.start
            : a.start < b.end && b.start < a.end;
        for (const theirs of theirHunks)
          for (const own of mineHunks)
            if (touch(own, theirs)) expect(equal(own, theirs)).toBe(true);
      }
      expect(merged).toBeGreaterThan(8);
    },
  );
});
