import { afterAll, describe, expect, it } from "vite-plus/test";

import {
  adoptMarkdownSourceLedgerSnapshot,
  markdownSourceLedgerSnapshot,
  updateMarkdownSourceLedger,
} from "./incrementalLedger.ts";
import { dollarLookaheadOf, insideDollarLookahead, lineStartOf } from "./ledgerWindow.ts";
import {
  applyMarkdownSourcePatches,
  createMarkdownSourceLedger,
  createMarkdownSourceLedgerInOnePass as onePass,
  markdownSourceLedgerSteps,
  type MarkdownSourceLedger,
  type MarkdownSourcePatch,
} from "./sourceLedger.ts";

/** Everything a fresh parse decides, except ids (unique per ledger lineage only). */
function comparable(ledger: MarkdownSourceLedger) {
  return {
    source: ledger.source,
    prefix: ledger.prefix,
    lineEnding: ledger.lineEnding,
    hasFinalLineEnding: ledger.hasFinalLineEnding,
    hasReferenceDefinitions: ledger.hasReferenceDefinitions,
    contextSources: [...ledger.contextSources],
    blocks: ledger.blocks.map((block) => ({
      kind: block.kind,
      start: block.start,
      contentEnd: block.contentEnd,
      end: block.end,
      source: block.source,
      trailing: block.trailing,
      logicalText: block.logicalText,
      textSpans: block.textSpans.map((span) => ({ ...span })),
      nestedBlockKinds: [...block.nestedBlockKinds],
      styleTags: block.styleTags === "unreadable" ? "unreadable" : [...block.styleTags],
      directionWrappedKind: block.directionWrappedKind ?? null,
    })),
  };
}

function random(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

const SEGMENTS = [
  "# Results ניסוי\n",
  "## Methods and שיטות 😀\n",
  "Plain paragraph with **bold**, *italic* and `code` text.\n",
  "פסקה בעברית עם English words ו־[a link][ref] באמצע.\n",
  "A footnote call[^1] and another[^note] plus [missing][nope].\n",
  "Inline math $x^2 + y$ and \\(a\\) in text.\n",
  "$$\nE = mc^2\n$$\n",
  "\\[\n\\int_0^1 f\n\\]\n",
  "- one\n- two **2**\n  - nested\n",
  "1. first\n2. second\n",
  "> quoted [ref] text\n> more\n",
  "| שם | Value |\n| :--- | ---: |\n| א | 1 |\n| B | 😀 |\n",
  "```js\nconst x = 1;\n```\n",
  "~~~\nunclosed tilde fence?\n~~~\n",
  '<section data-x="1">raw html</section>\n',
  '<div dir="rtl">\n\nשלום עולם\n\n</div>\n',
  "Setext heading\n===\n",
  "---\n",
  "    indented code\n",
  'Text <u>under</u> and <span style="font-size: 1.2em">big</span>.\n',
  "Wiki [[Page Name]] link.\n",
];

const TAIL = [
  '[ref]: https://example.com "Title"\n',
  "[^1]: First note.\n",
  "[^note]: Second note with **bold**.\n",
];

const FIXTURE_VARIANTS = [
  { crlf: false, bom: false, front: false },
  { crlf: true, bom: false, front: true },
  { crlf: false, bom: true, front: true },
  { crlf: true, bom: true, front: false },
];

function fixture(
  seed: number,
  options = FIXTURE_VARIANTS[seed % FIXTURE_VARIANTS.length]!,
): string {
  const next = random(seed);
  const parts: string[] = [];
  if (options.front) parts.push("---\ntitle: ניסוי\n---\n");
  const count = 14 + Math.floor(next() * 14);
  for (let index = 0; index < count; index += 1) {
    parts.push(SEGMENTS[Math.floor(next() * SEGMENTS.length)]!);
  }
  parts.push(...TAIL);
  let text = parts.join("\n");
  if (options.crlf) {
    // Mixed line endings: convert roughly half the lines.
    text = text
      .split("\n")
      .map((line, index) => (index % 2 === 0 ? `${line}\r` : line))
      .join("\n")
      .replace(/\r$/u, "");
  }
  return (options.bom ? "\uFEFF" : "") + text;
}

const INSERTIONS = [
  "x",
  "word ",
  "שלום",
  "😀",
  "\n",
  "\n\n",
  "\r\n",
  "```",
  "```\n",
  "$$",
  "\n$$\n",
  "# ",
  "- ",
  "> ",
  "1. ",
  "    ",
  "|",
  "| - |\n",
  "---",
  "===",
  "**",
  "[",
  "]",
  "[ref]",
  "[^1]",
  "[new]: https://n\n",
  "\n[^fresh]: note\n",
  '<div dir="rtl">\n',
  "</div>\n",
  "<!-- ",
  " -->",
  "\\[",
];

function safeOffset(source: string, offset: number): number {
  let value = Math.max(0, Math.min(source.length, offset));
  const code = source.charCodeAt(value);
  const previous = source.charCodeAt(value - 1);
  if (previous >= 0xd800 && previous <= 0xdbff && code >= 0xdc00 && code <= 0xdfff) value -= 1;
  if (source[value - 1] === "\r" && source[value] === "\n") value -= 1;
  return value;
}

function randomPatches(source: string, next: () => number): MarkdownSourcePatch[] {
  const patchCount = next() < 0.8 ? 1 : 2;
  const patches: MarkdownSourcePatch[] = [];
  let floor = 0;
  for (let index = 0; index < patchCount; index += 1) {
    const span = source.length - floor;
    if (span <= 0) break;
    const start = safeOffset(source, floor + Math.floor(next() * span));
    if (start < floor) continue;
    const length = next() < 0.5 ? 0 : Math.floor(next() * 12);
    const end = Math.max(start, safeOffset(source, start + length));
    const replacement = next() < 0.25 ? "" : INSERTIONS[Math.floor(next() * INSERTIONS.length)]!;
    patches.push({ start, end, replacement });
    floor = end + 1;
  }
  return patches;
}

describe("updateMarkdownSourceLedger", () => {
  describe.each([1, 7, 13, 19])("randomized edits starting at seed %i", (first) => {
    const seeds = Array.from({ length: 6 }, (_, index) => first + index);
    const results = new Map<number, { incremental: number; global: number }>();

    it.each(seeds)("matches a fresh parse after every randomized edit, seed %i", (seed) => {
      let incremental = 0;
      let global = 0;
      let source = fixture(seed);
      let ledger = createMarkdownSourceLedger(source);
      const next = random(seed * 7919);
      for (let step = 0; step < 60; step += 1) {
        const patches = randomPatches(source, next);
        let updated: string;
        try {
          updated = applyMarkdownSourcePatches(source, patches);
        } catch {
          continue;
        }
        const fresh = onePass(updated);
        const result = updateMarkdownSourceLedger(ledger, patches, updated);
        if (result.status === "incremental") {
          incremental += 1;
          const parsed = comparable(result.ledger);
          expect(parsed, `seed ${seed} step ${step} ${JSON.stringify(patches)}`).toEqual(
            comparable(fresh),
          );
          expect(new Set(result.ledger.blocks.map((block) => block.id)).size).toBe(
            result.ledger.blocks.length,
          );
          const { from, removed, inserted } = result.change;
          expect(ledger.blocks.length - removed + inserted).toBe(result.ledger.blocks.length);
          // The unchanged prefix retains every field, including its original ids.
          expect(parsed.blocks.slice(0, from)).toEqual(comparable(ledger).blocks.slice(0, from));
          expect(result.ledger.blocks.slice(0, from).map((block) => block.id)).toEqual(
            ledger.blocks.slice(0, from).map((block) => block.id),
          );
          ledger = result.ledger;
        } else {
          global += 1;
          ledger = fresh;
        }
        source = updated;
      }
      results.set(seed, { incremental, global });
    });

    // The ratio describes six seeds together. A single seed selected with -t
    // may open a fence early and require a full parse for most of its edits.
    afterAll(() => {
      if (results.size !== seeds.length) return;
      let incremental = 0;
      let global = 0;
      for (const result of results.values()) {
        incremental += result.incremental;
        global += result.global;
      }
      expect(incremental).toBeGreaterThan(global * 3);
    });
  });

  it("re-parses only a small window for an edit in a long document", () => {
    // Keep 9,000 blocks and a formatted section at the edit. Lists occur periodically
    // because the independent one-pass parser splices its event array for every item.
    const blocks = Array.from({ length: 3000 }, (_, index) =>
      index % 50 === 0
        ? `## Heading ${index}\n\nParagraph **${index}** with *text*.\n\n- a\n- b\n`
        : `Plain paragraph ${index} with some unformatted text.\n\n***\n\n    Section ${index}\n`,
    );
    const source = blocks.join("\n");
    const ledger = createMarkdownSourceLedger(source);
    expect(ledger.blocks).toHaveLength(9000);
    const offset = source.indexOf("Paragraph **1500**");
    const patches = [{ start: offset, end: offset, replacement: "New " }];
    const next = applyMarkdownSourcePatches(source, patches);
    const result = updateMarkdownSourceLedger(ledger, patches, next);
    expect(result.status).toBe("incremental");
    if (result.status !== "incremental") return;
    expect(result.parsedLength).toBeLessThan(400);
    expect(result.change.removed).toBeLessThanOrEqual(4);
    expect(comparable(result.ledger)).toEqual(comparable(onePass(next)));
    // Untouched blocks keep their identity; moved blocks keep their id.
    expect(result.ledger.blocks[10]).toBe(ledger.blocks[10]);
    expect(result.ledger.blocks.at(-1)!.id).toBe(ledger.blocks.at(-1)!.id);
  });

  it("extends the window to the end when a fence opens", () => {
    const source = "Intro\n\n```\ncode\n```\n\nAfter\n\nMore text\n";
    const ledger = createMarkdownSourceLedger(source);
    const patches = [{ start: 0, end: 0, replacement: "```\n" }];
    const next = applyMarkdownSourcePatches(source, patches);
    const result = updateMarkdownSourceLedger(ledger, patches, next);
    expect(result.status).toBe("incremental");
    if (result.status === "incremental") {
      expect(comparable(result.ledger)).toEqual(comparable(onePass(next)));
    }
  });

  it("reports a global change when a definition label appears or disappears", () => {
    const source = "Use [ref] here.\n\nOther text.\n\n[other]: https://o\n";
    const ledger = createMarkdownSourceLedger(source);
    const offset = source.length;
    const patches = [{ start: offset, end: offset, replacement: "\n[ref]: https://r\n" }];
    const next = applyMarkdownSourcePatches(source, patches);
    expect(updateMarkdownSourceLedger(ledger, patches, next)).toEqual({
      status: "global",
      reason: "definitions",
    });
  });

  it("keeps references resolved by definitions outside the window", () => {
    const middle = Array.from({ length: 20 }, (_, index) => `Para ${index}.\n`).join("\n");
    const source = `Para [ref] one.\n\n${middle}\n[ref]: https://r\n`;
    const ledger = createMarkdownSourceLedger(source);
    const offset = source.indexOf("one");
    const patches = [{ start: offset, end: offset + 3, replacement: "uno" }];
    const next = applyMarkdownSourcePatches(source, patches);
    const result = updateMarkdownSourceLedger(ledger, patches, next);
    expect(result.status).toBe("incremental");
    if (result.status === "incremental") {
      expect(comparable(result.ledger)).toEqual(comparable(onePass(next)));
      expect(result.parsedLength).toBeLessThan(next.length);
    }
  });

  it("does not read a later thematic-break pair as front matter", () => {
    const source = "Intro\n\n---\ntitle: no\n---\n\nEnd\n";
    const ledger = createMarkdownSourceLedger(source);
    const offset = source.indexOf("End");
    const patches = [{ start: offset, end: offset, replacement: "The " }];
    const next = applyMarkdownSourcePatches(source, patches);
    const result = updateMarkdownSourceLedger(ledger, patches, next);
    expect(result.status).toBe("incremental");
    if (result.status === "incremental") {
      expect(comparable(result.ledger)).toEqual(comparable(onePass(next)));
    }
  });

  // Reduced from QA's differential fuzz: [prefix, removed, replacement, suffix]. Each is a
  // place where micromark carries state from earlier text into a later block.
  it.each([
    ["front matter opener left unclosed", ["---\n", "---", "", "\n~~~\n~~~\n*"]],
    ["interior U+FEFF at the window start", ["2\n\n\uFEFF#\n\n", "", "t", "ח"]],
    ["indented code before an empty list item", ["\tt\n\n-\n\n-", "\n", "", ""]],
    ["CR line endings after indented code", ["    e\r\t\n-\r>", "", "\t", ""]],
    ["front matter closing edited", ["---\nl", "\n", "", "---\n\nt\r-\n1."]],
    ["unbalanced dollar before an empty item", ["", "$", "", "\n\rt\n\n-"]],
    ["interior U+FEFF paragraph", ["2\n\n\uFEFFt\n\nn", "\n", "", ""]],
    ["indented code then quote", ["\t-\n\n-\n>", "a", "", ""]],
    ["front matter fence pieces", ["---\n--", "-\n", "", "t\n\n#\r-"]],
    ["front matter becomes valid", ["---\n--", "", "-", "\n\r/\n\n>"]],
    ["dollar lookahead closes a fence early", ["$\n\n~~~\n>", "", "\u05D0", ""]],
    ["dollar lookahead across paragraphs", ["", "$", "", "\n\r=\n\n\u05D0\n~~~\n>"]],
    ["empty list item before indented code", ["*\n\n\tB\n\t", "i", "", ""]],
    ["container closes on indented code", ["2.\n\n    i\n*", "#", "", ""]],
    ["indentation before an unchanged line", ["\n ", "", "\n", "2. \t#\r>\n\u05D0\n\rv"]],
  ])("matches a fresh parse: %s", (_name, [prefix, removed, replacement, suffix]) => {
    const before = prefix! + removed! + suffix!;
    const after = prefix! + replacement! + suffix!;
    const patches = [
      { start: prefix!.length, end: prefix!.length + removed!.length, replacement: replacement! },
    ];
    const result = updateMarkdownSourceLedger(createMarkdownSourceLedger(before), patches, after);
    if (result.status === "incremental") {
      expect(comparable(result.ledger)).toEqual(comparable(onePass(after)));
    }
  });

  // The parser once refused this text; it was the only text found that did.
  it("reads a setext heading under link definitions after any one-character edit", () => {
    const texts = [
      "[a]:k\nt\n-",
      "Intro.\n\n[a]: https://a.org\nSetext\n===\n\nTail.\n",
      '[a]:k\n[b]: /b "t"\n  t\n-\n',
      "> [a]:k\n> t\n> ===\n\n- [b]:k\n  u\n  -\n",
      "[a]:k\n\tt\r\n---\r\n",
    ];
    for (const text of texts) {
      const ledger = createMarkdownSourceLedger(text);
      expect(comparable(ledger)).toEqual(comparable(onePass(text)));
      for (let offset = 0; offset <= text.length; offset += 1) {
        for (const [end, replacement] of [
          [offset, "\n"],
          [offset, "-"],
          [Math.min(offset + 1, text.length), ""],
        ] as const) {
          const splitsCrlf = (at: number) => text[at - 1] === "\r" && text[at] === "\n";
          if (splitsCrlf(offset) || splitsCrlf(end)) continue;
          const patches = [{ start: offset, end, replacement }];
          const next = applyMarkdownSourcePatches(text, patches);
          const fresh = onePass(next);
          const result = updateMarkdownSourceLedger(ledger, patches, next);
          if (result.status === "incremental") {
            expect(comparable(result.ledger), JSON.stringify(next)).toEqual(comparable(fresh));
          }
        }
      }
    }
    const before = "[a]:k\n\nt\n-";
    const after = "[a]:k\nt\n-";
    const result = updateMarkdownSourceLedger(
      createMarkdownSourceLedger(before),
      [{ start: 5, end: 6, replacement: "" }],
      after,
    );
    expect(result.status).toBe("incremental");
    if (result.status === "incremental") {
      expect(comparable(result.ledger)).toEqual(comparable(onePass(after)));
      expect(result.ledger.blocks.map((block) => [block.kind, block.start])).toEqual([
        ["definition", 0],
        ["heading", 6],
      ]);
    }
  });

  it("refuses patches that do not produce the next source", () => {
    const ledger = createMarkdownSourceLedger("a\n");
    expect(
      updateMarkdownSourceLedger(ledger, [{ start: 0, end: 1, replacement: "b" }], "c\n"),
    ).toEqual({ status: "global", reason: "patch" });
    expect(
      updateMarkdownSourceLedger({ ...ledger }, [{ start: 0, end: 1, replacement: "b" }], "b\n"),
    ).toEqual({ status: "global", reason: "unknown-ledger" });
  });

  it("round-trips a ledger snapshot through structured cloning", () => {
    const source = fixture(3, { crlf: true, bom: true, front: true });
    const ledger = createMarkdownSourceLedger(source);
    const adopted = adoptMarkdownSourceLedgerSnapshot(
      structuredClone(markdownSourceLedgerSnapshot(ledger)),
    );
    expect(comparable(adopted)).toEqual(comparable(ledger));
    const offset = source.indexOf("Plain");
    if (offset < 0) return;
    const patches = [{ start: offset, end: offset, replacement: "x" }];
    const next = applyMarkdownSourcePatches(source, patches);
    const result = updateMarkdownSourceLedger(adopted, patches, next);
    expect(result.status).toBe("incremental");
    expect(() =>
      adoptMarkdownSourceLedgerSnapshot({ ...markdownSourceLedgerSnapshot(ledger), source: "x" }),
    ).toThrow();
  });

  it("redeclares only the definitions a window may reference", () => {
    const notes = Array.from({ length: 2000 }, (_, index) => `[^n${index}]: Note ${index}.\n`);
    const body = Array.from({ length: 200 }, (_, index) => `Para ${index} cites [^n${index}].\n`);
    const source = `${body.join("\n")}\n${notes.join("\n")}`;
    const ledger = createMarkdownSourceLedger(source);
    const offset = source.indexOf("Para 100 ");
    const patches = [{ start: offset, end: offset, replacement: "New " }];
    const next = applyMarkdownSourcePatches(source, patches);
    const result = updateMarkdownSourceLedger(ledger, patches, next);
    expect(result.status).toBe("incremental");
    if (result.status !== "incremental") return;
    expect(result.parsedLength).toBeLessThan(200);
    expect(comparable(result.ledger)).toEqual(comparable(onePass(next)));
  });

  it("refuses a synchronous window larger than its budget", () => {
    const fence = `\`\`\`\n${"code line\n".repeat(2000)}\`\`\`\n`;
    const source = `Intro\n\n${fence}\nAfter\n`;
    const ledger = createMarkdownSourceLedger(source);
    const offset = source.indexOf("code line");
    const patches = [{ start: offset, end: offset, replacement: "x" }];
    const next = applyMarkdownSourcePatches(source, patches);
    expect(updateMarkdownSourceLedger(ledger, patches, next)).toEqual({
      status: "global",
      reason: "window",
    });
    const wide = updateMarkdownSourceLedger(ledger, patches, next, { maxWindowLength: 64_000 });
    expect(wide.status).toBe("incremental");
    if (wide.status === "incremental") {
      expect(comparable(wide.ledger)).toEqual(comparable(onePass(next)));
    }
  });
});

describe("line and dollar scans", () => {
  it("finds the start of the first line", () => {
    expect(lineStartOf("\nabc", 0)).toBe(0);
    expect(lineStartOf("\nabc", 1)).toBe(1);
    expect(lineStartOf("ab\r\ncd", 5)).toBe(4);
    expect(lineStartOf("ab\rcd", 4)).toBe(3);
  });

  it("preserves an unclosed run after many same-line dollar pairs", () => {
    const line = "Cost $x$ and $$y$$ or $ alone ".repeat(40_000);
    const lookahead = dollarLookaheadOf(`${line}\n\n${line} $ open`);
    // Runs closed on their own line leave nothing pending; the last one stays open.
    expect(lookahead.from.length).toBe(1);
  });

  it("marks lines after an unclosed run as pending", () => {
    const source = "| $a |\n\n- item\n\nend $ and $ here\n\nlater\n";
    const lookahead = dollarLookaheadOf(source);
    expect(insideDollarLookahead(lookahead, source, source.indexOf("- item"))).toBe(true);
    expect(insideDollarLookahead(lookahead, source, source.indexOf("later"))).toBe(false);
  });

  it("starts no lookahead at display math fences", () => {
    const display = "$$\n\\int_0^1 f\n$$\n\n   $$$\nx\n$$$ \t\n\n  $$\r\ny\r\n  $$\r\n\r\n";
    const source = `${display.repeat(3)}Inline $x$ and $y$.\n\nlater\n`;
    expect(dollarLookaheadOf(source).from).toEqual([]);
  });

  it.each([
    ["indented as code", "    $$\nx\n\nlater\n"],
    ["after a list marker", "2. $$\nx\n\nlater\n"],
    ["with text after the run", "$$ x\nx\n\nlater\n"],
  ])("keeps a lookahead from a fence-like line %s", (_name, source) => {
    const lookahead = dollarLookaheadOf(source);
    expect(insideDollarLookahead(lookahead, source, source.indexOf("later"))).toBe(true);
  });

  // A table row's math check accepts a same-line pair only outside link destinations, code,
  // autolinks and tags; inside one, the closing run starts its own check.
  it.each([
    ["link destination", "[f]($y$)"],
    ["code", "Text `$a$` x"],
    ["autolink", "<http://h/$x$>"],
    ["code and a bare dollar", "a `$` b $"],
  ])("keeps the close of a dollar pair in a %s pending", (_name, line) => {
    const source = `${line}\n\nlater\n`;
    const lookahead = dollarLookaheadOf(source);
    expect(insideDollarLookahead(lookahead, source, source.indexOf("later"))).toBe(true);
    const plain = "Math $x$ and $y$ here\n\nlater\n";
    expect(insideDollarLookahead(dollarLookaheadOf(plain), plain, plain.indexOf("later"))).toBe(
      false,
    );
  });

  // Reduced from differential fuzz: a dollar pair in a literal let a later fence close early.
  it.each([
    ["link destination", "[f]($y$)\n\n~~~\n>", 14, "\n"],
    ["link destination, later block", "[f]($y$)\n\nx\n\n~~~\n>\n\ny", 13, "\n"],
    ["code", "Text `$a$` x\n\n~~~\n>", 18, "\n"],
    ["autolink", "<http://h/$x$>\n\n~~~\n>", 20, "\n"],
    ["code and a bare dollar", "a `$` b $\n\nx\n\n~~~\n>\n\ny", 14, "\n"],
    // `<$>` is no tag, so the last `$` stays open; a later fence must not close early.
    ["math that may sit in a tag", "$x$<$>$d$\n\nm\n$$\n>\n$", 2, "\n\n"],
  ])("matches a fresh parse after a literal dollar pair: %s", (_name, before, offset, text) => {
    const patches = [{ start: offset, end: offset, replacement: text }];
    const after = applyMarkdownSourcePatches(before, patches);
    for (const maxWindowLength of [40, undefined]) {
      const result = updateMarkdownSourceLedger(
        onePass(before),
        patches,
        after,
        maxWindowLength === undefined ? {} : { maxWindowLength },
      );
      if (result.status === "incremental") {
        expect(comparable(result.ledger)).toEqual(comparable(onePass(after)));
      }
    }
  });
});

describe("dollar lookahead beside links and code", () => {
  it.each([
    ["math before a link", "Paragraph $x_1$ has [a link](https://e.com/) and `code`."],
    ["math after a link", "Paragraph [a link](https://e.com/) then `code` and $x_1$."],
    ["math between code spans", "Paragraph `a` and $x_1$ and `b`."],
    ["math beside an autolink", "Paragraph <https://e.com/> and $x_1$."],
  ])("leaves nothing pending after %s", (_name, line) => {
    const source = `${line}\n\n${line}\n\nlater\n`;
    expect(dollarLookaheadOf(source).from).toEqual([]);
  });

  /** Characters the scan reads: deterministic work, linear when doubling input doubles it. */
  function scanWork(source: string): number {
    const { charCodeAt, indexOf } = String.prototype;
    let work = 0;
    String.prototype.charCodeAt = function (this: string, index: number) {
      work++;
      return charCodeAt.call(this, index);
    };
    String.prototype.indexOf = function (this: string, search: string, from = 0) {
      const found = indexOf.call(this, search, from);
      work += Math.max(0, (found < 0 ? this.length : found) - from);
      return found;
    };
    try {
      dollarLookaheadOf(source);
    } finally {
      Object.assign(String.prototype, { charCodeAt, indexOf });
    }
    return work;
  }

  it.each([
    ["Hebrew lines with math", (count: number) => "נתונים $x$\n".repeat(count)],
    ["lines with tags", (count: number) => "<b>x</b> $x$\n".repeat(count)],
    ["lines with links", (count: number) => "[ref](u) and $x$\n".repeat(count)],
    [
      "nested link openers",
      (count: number) => `${"[".repeat(count)}${"[a](u)".repeat(count)} $x$\n`,
    ],
  ])("scans %s in linear work", (_name, build) => {
    const single = scanWork(build(2_000));
    const double = scanWork(build(4_000));
    expect(double).toBeLessThan(single * 2.5);
  });
});

describe("display math", () => {
  const equation = (index: number) => `$$\n\\int_0^{${index}} f(x)\\,dx = ${index}\n$$\n\n`;
  const paragraph = (index: number) => `Paragraph ${index} with $x_${index}$ and words.\n\n`;
  const source = Array.from({ length: 300 }, (_, index) => equation(index) + paragraph(index)).join(
    "",
  );

  it("edits a document of many equations locally and as a fresh parse would", () => {
    expect(source.length).toBeGreaterThan(20_000);
    const ledger = onePass(source);
    for (const fraction of [0.1, 0.5, 0.9]) {
      const offset = source.indexOf("words", Math.floor(source.length * fraction));
      for (const replacement of ["q", "$", "$$", "\n$$\n"]) {
        const patches = [{ start: offset, end: offset, replacement }];
        const next = applyMarkdownSourcePatches(source, patches);
        const result = updateMarkdownSourceLedger(ledger, patches, next);
        if (replacement === "q") expect(result.status).toBe("incremental");
        if (result.status === "incremental") {
          expect(comparable(result.ledger)).toEqual(comparable(onePass(next)));
        }
      }
    }
  });

  it("does not search back past the window for a restart", () => {
    // An unclosed dollar keeps every later block from restarting a parse.
    const pending = `Price $5\n\n${"Words and more words.\n\n".repeat(2000)}`;
    const offset = pending.length - 10;
    const patches = [{ start: offset, end: offset, replacement: "q" }];
    const result = updateMarkdownSourceLedger(
      onePass(pending),
      patches,
      applyMarkdownSourcePatches(pending, patches),
    );
    expect(result).toEqual({ status: "global", reason: "window" });
  });
});

describe("chunked full parse", () => {
  function withIds(ledger: MarkdownSourceLedger) {
    return { ...comparable(ledger), ids: ledger.blocks.map((block) => block.id) };
  }

  function chunked(source: string, chunkLength: number): MarkdownSourceLedger {
    const steps = markdownSourceLedgerSteps(source, chunkLength);
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
    }
  }

  it.each(Array.from({ length: 16 }, (_, index) => index + 1))(
    "equals one parse of the whole text for every piece length, seed %i",
    (seed) => {
      let source = fixture(seed);
      const next = random(seed * 104_729);
      for (let step = 0; step < 12; step += 1) {
        let expected: ReturnType<typeof withIds> | null = null;
        try {
          expected = withIds(onePass(source));
        } catch {
          expected = null;
        }
        for (const length of [1, 24, 160, 1024]) {
          if (expected === null) {
            expect(() => chunked(source, length)).toThrow();
          } else {
            expect(
              withIds(chunked(source, length)),
              `seed ${seed} step ${step} length ${length}`,
            ).toEqual(expected);
          }
        }
        source = applyMarkdownSourcePatches(source, randomPatches(source, next));
      }
    },
  );

  it.each([
    ["unclosed front matter", "---\ntitle: x\n\n- a\n\n> b\n\n- c\n"],
    ["long front matter", `---\n${"key: value\n".repeat(50)}---\n\n- a\n\n- b\n`],
    [
      "forward reference",
      "See [later] and [^n].\n\nMiddle.\n\nMore.\n\n[later]: /x\n\n[^n]: note\n",
    ],
    ["indented code then list", "    code\n\n- a\n\n-\n\n1.\n"],
    ["dollar lookahead", "| $a |\n| - |\n\n- item\n\n-\n\nend $\n"],
    ["dollar pair in a link destination", "\n[f]($y$)\n\n\n*\n\n[\n"],
    ["display math fences", "$$\nx\n$$\n\n- a\n\n$$\ny\n$$\n\n> q\n\n$$\n\n- b\n"],
    ["interior byte order mark", "One\n\n\uFEFF# Two\n\nThree\n"],
    // A piece ending inside "-|-\n-k" reads as a setext heading under the definition.
    ["piece ending in a setext heading", "[a]:k\n-|-\n-k"],
    ["piece ending in a setext heading after text", "Text.\n\n[a]:k\n-|-\n-k\n\nMore.\n"],
    ["setext heading under a definition", "[a]:k\nt\n-"],
    [
      "setext heading under definitions in containers",
      "> [a]:k\n> t\n> ===\n\n- [b]:k\n  u\n  -\n",
    ],
  ])("equals one parse: %s", (_name, source) => {
    const expected = withIds(onePass(source));
    for (const length of [1, 5, 11, 13, 40]) {
      expect(withIds(chunked(source, length))).toEqual(expected);
    }
  });

  it("ends a piece inside a setext heading under a definition at the default length", () => {
    // 16,385 characters: the first 16 KiB piece ends just before the final "k".
    const source = "a".repeat(16371) + "\n\n[a]:k\n-|-\n-k";
    expect(source.length).toBe(16385);
    expect(withIds(createMarkdownSourceLedger(source))).toEqual(withIds(onePass(source)));
  });
});

describe("windows ending in a setext heading under a definition", () => {
  it("never lets such a window refuse or change an edit", () => {
    // Every one-character insertion into texts holding the reduced case agrees with a fresh
    // parse, or defers to one; none throws.
    for (const reduced of ["[a]:k\n-|-\n-k", "Intro.\n\n[a]:k\n-|-\n-k\n\nTail.\n"]) {
      const base = onePass(reduced);
      for (let offset = 0; offset <= reduced.length; offset += 1) {
        const next = applyMarkdownSourcePatches(reduced, [
          { start: offset, end: offset, replacement: "x" },
        ]);
        let fresh: MarkdownSourceLedger | null;
        try {
          fresh = onePass(next);
        } catch {
          fresh = null;
        }
        const update = updateMarkdownSourceLedger(
          base,
          [{ start: offset, end: offset, replacement: "x" }],
          next,
        );
        if (update.status === "incremental") {
          expect(fresh).not.toBeNull();
          expect(comparable(update.ledger)).toEqual(comparable(fresh!));
        }
      }
    }
  });
});
