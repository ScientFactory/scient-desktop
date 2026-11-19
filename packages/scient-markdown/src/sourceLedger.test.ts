import { describe, expect, it } from "vite-plus/test";

import {
  applyMarkdownSourcePatches,
  createMarkdownSourceLedger,
  type MarkdownSourceLedger,
} from "./sourceLedger.ts";

/** The ledger's pieces in order; the editor relies on them reproducing the source exactly. */
const rebuild = (ledger: MarkdownSourceLedger) =>
  ledger.prefix + ledger.blocks.map((block) => block.source + block.trailing).join("");

const SCIENTIFIC_FIXTURE = [
  "---\r",
  "title: ניסוי\r",
  "---\r",
  "\r",
  "# Results\r",
  "\r",
  "- parent\r",
  "  - nested **item**\r",
  "\r",
  "| Group | Mean |\r",
  "| :--- | ---: |\r",
  "| A | 2.4 |\r",
  "\r",
  "$$\r",
  "E = mc^2\r",
  "$$\r",
  "\r",
  '<section data-scient="raw">keep me</section>\r',
  "",
].join("\n");

function deterministicRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

const FUZZ_TEXT = [
  "alpha",
  "תוצאות",
  "نتائج",
  "😀",
  "e\u0301",
  "x_y",
  "A&B",
  "<tag>",
  "[link]",
  "\u2067RTL\u2069",
  "\u200fבידוד\u200e",
] as const;

function fuzzWord(random: () => number): string {
  return FUZZ_TEXT[Math.floor(random() * FUZZ_TEXT.length)] ?? "text";
}

function fuzzMarkdown(seed: number): string {
  const random = deterministicRandom(seed);
  const lineEnding = random() < 0.5 ? "\n" : "\r\n";
  const blocks: string[] = [];
  const count = 1 + Math.floor(random() * 9);
  for (let index = 0; index < count; index += 1) {
    const left = fuzzWord(random);
    const right = fuzzWord(random);
    switch (Math.floor(random() * 8)) {
      case 0:
        blocks.push(`${"#".repeat(1 + Math.floor(random() * 6))} ${left} ${right}`);
        break;
      case 1:
        blocks.push(`${left}  ${right} **${fuzzWord(random)}**`);
        break;
      case 2:
        blocks.push(`- ${left}${lineEnding}  * ${right}${lineEnding}  * __${fuzzWord(random)}__`);
        break;
      case 3:
        blocks.push(`| ${left} | ${right} |${lineEnding}| :-- | --: |${lineEnding}| 1 | 2 |`);
        break;
      case 4:
        blocks.push(`\`\`\`\`text meta=${index}${lineEnding}${left} ${right}${lineEnding}\`\`\`\``);
        break;
      case 5:
        blocks.push(`$$${lineEnding}${left}_${index} + ${right}${lineEnding}$$`);
        break;
      case 6:
        blocks.push(`<!-- ${left} -- broken > ${right} -->`);
        break;
      default:
        blocks.push(`> ${left}${lineEnding}> ## ${right}`);
        break;
    }
  }
  const separator = `${lineEnding}${lineEnding.repeat(1 + Math.floor(random() * 2))}`;
  const prefix = random() < 0.2 ? `${lineEnding}${lineEnding}` : "";
  const suffix = random() < 0.65 ? lineEnding : "";
  return `${prefix}${blocks.join(separator)}${suffix}`;
}

describe("createMarkdownSourceLedger", () => {
  it.each(["\uFEFF", "\uFEFF\r\n", `\uFEFF${SCIENTIFIC_FIXTURE}`, "\uFEFF\uFEFF"])(
    "round-trips BOM-prefixed source without edits: %j",
    (source) => {
      const ledger = createMarkdownSourceLedger(source);

      expect(rebuild(ledger)).toBe(source);
      expect(ledger.prefix.startsWith("\uFEFF")).toBe(true);
    },
  );

  it("keeps the BOM and CRLF trivia apart from the first heading", () => {
    const source = "\uFEFF# Title\r\n\r\nBody\r\n";
    const ledger = createMarkdownSourceLedger(source);
    const heading = ledger.blocks[0]!;

    expect(ledger.prefix).toBe("\uFEFF");
    expect(heading.source).toBe("# Title");
    expect(heading.trailing).toBe("\r\n\r\n");
    expect(heading.textSpans).toEqual([
      { textStart: 0, textEnd: 5, sourceStart: 3, sourceEnd: 8, direct: true },
    ]);
    const body = ledger.blocks[1]!;
    const span = body.textSpans[0]!;
    expect(
      applyMarkdownSourcePatches(source, [
        { start: span.sourceStart, end: span.sourceEnd, replacement: "תוצאות 😀" },
      ]),
    ).toBe("\uFEFF# Title\r\n\r\nתוצאות 😀\r\n");
  });

  it("preserves BOM-prefixed nested text offsets around CRLF hard wraps", () => {
    const source = "\uFEFF> **first line**\r\n> **second line**\r\n";
    const block = createMarkdownSourceLedger(source).blocks[0]!;
    const lastSpan = block.textSpans.at(-1)!;

    expect(lastSpan.direct).toBe(true);
    expect(source.slice(lastSpan.sourceStart, lastSpan.sourceEnd)).toBe("second line");
    expect(
      applyMarkdownSourcePatches(source, [
        { start: lastSpan.sourceStart, end: lastSpan.sourceEnd, replacement: "updated line" },
      ]),
    ).toBe("\uFEFF> **first line**\r\n> **updated line**\r\n");
  });

  it("treats only the first BOM as prefix and leaves a second BOM in parsed content", () => {
    const source = "\uFEFF\uFEFF# Title\r\n\r\nBody\r\n";
    const ledger = createMarkdownSourceLedger(source);
    const block = ledger.blocks[0]!;

    expect(ledger.prefix).toBe("\uFEFF");
    expect(block.kind).toBe("paragraph");
    expect(block.source).toBe("\uFEFF# Title");
    expect(block.logicalText).toBe("\uFEFF# Title");
    expect(block.textSpans[0]).toEqual({
      textStart: 0,
      textEnd: 8,
      sourceStart: 1,
      sourceEnd: 9,
      direct: true,
    });
    expect(rebuild(ledger)).toBe(source);
    expect(applyMarkdownSourcePatches(source, [{ start: 4, end: 9, replacement: "Updated" }])).toBe(
      "\uFEFF\uFEFF# Updated\r\n\r\nBody\r\n",
    );
  });

  it("round-trips a mixed scientific document byte-for-byte", () => {
    const ledger = createMarkdownSourceLedger(SCIENTIFIC_FIXTURE);

    expect(ledger.lineEnding).toBe("\r\n");
    expect(ledger.hasFinalLineEnding).toBe(true);
    expect(ledger.blocks.map((block) => block.kind)).toEqual([
      "yaml",
      "heading",
      "list",
      "table",
      "math",
      "html",
    ]);
    expect(rebuild(ledger)).toBe(SCIENTIFIC_FIXTURE);
    expect(ledger.blocks.find((block) => block.kind === "list")?.logicalText).toBe(
      "parentnested item",
    );
    expect(
      ledger.blocks.find((block) => block.kind === "list")?.textSpans.filter((span) => span.direct),
    ).not.toHaveLength(0);
  });

  it("marks only exact plain-text spans as directly patchable", () => {
    const source = "Text **bold** and `code` and &copy;.\n";
    const block = createMarkdownSourceLedger(source).blocks[0]!;

    expect(block.logicalText).toBe("Text bold and code and ©.");
    expect(block.textSpans.some((span) => span.direct)).toBe(true);
    expect(block.textSpans.some((span) => !span.direct)).toBe(true);
  });

  it("keeps CRLF hard-wrap offsets aligned around directly patchable text", () => {
    const source = "first line\r\nsecond line\r\n";
    const block = createMarkdownSourceLedger(source).blocks[0]!;

    expect(block.logicalText).toBe("first line\nsecond line");
    expect(
      block.textSpans.map((span) => ({
        direct: span.direct,
        logical: block.logicalText.slice(span.textStart, span.textEnd),
        source: source.slice(span.sourceStart, span.sourceEnd),
      })),
    ).toEqual([
      { direct: true, logical: "first line", source: "first line" },
      { direct: false, logical: "\n", source: "\r\n" },
      { direct: true, logical: "second line", source: "second line" },
    ]);
  });

  it("retains whitespace-only documents as prefix source", () => {
    const source = " \t\r\n\r\n";
    const ledger = createMarkdownSourceLedger(source);
    expect(ledger.blocks).toEqual([]);
    expect(ledger.prefix).toBe(source);
    expect(rebuild(ledger)).toBe(source);
  });

  // 500 parses can outlast the default 5 s on a busy CI runner.
  it("partitions and reconstructs 500 deterministic malformed Unicode documents", () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const source = fuzzMarkdown(seed);
      const ledger = createMarkdownSourceLedger(source);
      expect(rebuild(ledger)).toBe(source);
      expect(
        ledger.prefix + ledger.blocks.map((block) => block.source + block.trailing).join(""),
      ).toBe(source);
      let previousEnd = ledger.prefix.length;
      for (const block of ledger.blocks) {
        expect(block.start).toBe(previousEnd);
        expect(block.start).toBeLessThanOrEqual(block.contentEnd);
        expect(block.contentEnd).toBeLessThanOrEqual(block.end);
        expect(block.source).toBe(source.slice(block.start, block.contentEnd));
        expect(block.trailing).toBe(source.slice(block.contentEnd, block.end));
        for (const span of block.textSpans) {
          expect(span.textStart).toBeLessThanOrEqual(span.textEnd);
          expect(span.sourceStart).toBeGreaterThanOrEqual(block.start);
          expect(span.sourceEnd).toBeLessThanOrEqual(block.contentEnd);
          if (span.direct) {
            expect(source.slice(span.sourceStart, span.sourceEnd)).toBe(
              block.logicalText.slice(span.textStart, span.textEnd),
            );
          }
        }
        previousEnd = block.end;
      }
      expect(previousEnd).toBe(source.length);
    }
  });
});

describe("nested block kinds", () => {
  it("lists the blocks nested inside quotes and lists, and nothing for inline-only blocks", () => {
    const ledger = createMarkdownSourceLedger(
      "Plain <b>inline</b> text.\n\n> [r]: https://example.org\n>\n> Body.\n\n- Item\n\n  $$\n  x\n  $$\n",
    );

    expect(ledger.blocks.map((block) => block.nestedBlockKinds)).toEqual([
      [],
      ["definition", "paragraph"],
      ["listItem", "paragraph", "math"],
    ]);
  });

  it("reports a paired direction wrapper inside a quote as direction, not HTML", () => {
    const paired = createMarkdownSourceLedger('> <div dir="rtl">\n>\n> Text\n>\n> </div>\n');
    const unpaired = createMarkdownSourceLedger("> <!-- note -->\n>\n> Text\n");

    expect(paired.blocks[0]?.nestedBlockKinds).toEqual(["directionWrapper", "paragraph"]);
    expect(unpaired.blocks[0]?.nestedBlockKinds).toEqual(["html", "paragraph"]);
  });

  it("reports inline HTML inside a quote or list, but not in a top-level paragraph", () => {
    const ledger = createMarkdownSourceLedger(
      "> Keep <!-- note --> here\n\n- Item *with <b>bold</b>*\n\nPlain <!-- note --> text.\n",
    );

    expect(ledger.blocks.map((block) => block.nestedBlockKinds)).toEqual([
      ["paragraph", "html"],
      ["listItem", "paragraph", "html"],
      [],
    ]);
  });

  it("names the block a top-level direction region encloses", () => {
    const ledger = createMarkdownSourceLedger('<div dir="auto">\n\n## Title\n\n</div>\n');

    expect(ledger.blocks[0]?.kind).toBe("paragraph");
    expect(ledger.blocks[0]?.directionWrappedKind).toBe("heading");
  });
});

describe("font spans inside containers", () => {
  it("do not make a list or quote source-only, other inline HTML still does", () => {
    const kinds = (source: string) =>
      createMarkdownSourceLedger(source).blocks.map((block) => block.nestedBlockKinds);
    expect(kinds('- a <span style="font-size:14pt">b</span>\n')[0]).not.toContain("html");
    expect(kinds("> a <span style=\"font-family:'Arial'\">b</span>\n")[0]).not.toContain("html");
    expect(kinds('- a <span style="color:red">b</span>\n')[0]).toContain("html");
    expect(kinds('- a <span style="font-size:14pt">b\n')[0]).toContain("html");
    expect(kinds('- a <span style="font-size:1.2em">b</span>\n')[0]).toContain("html");
    expect(kinds("- a <span style=\"font-family:'Unknown'\">b</span>\n")[0]).toContain("html");
    expect(kinds("- a </span>\n")[0]).toContain("html");
  });
});

describe("style tags inside containers", () => {
  const kinds = (source: string) =>
    createMarkdownSourceLedger(source).blocks.map((block) => block.nestedBlockKinds)[0];

  it("do not make a list or quote source-only", () => {
    expect(kinds("- a <u>b</u>\n")).not.toContain("html");
    expect(kinds("- H<sub>2</sub>O and 10<sup>3</sup>\n")).not.toContain("html");
    expect(kinds('> a <span style="font-variant:small-caps">b</span>\n')).not.toContain("html");
    expect(kinds('- <u>a <span style="font-size:14pt">b</span></u>\n')).not.toContain("html");
  });

  it("leave other forms and unbalanced tags as HTML", () => {
    expect(kinds("- a <u>b\n")).toContain("html");
    expect(kinds('- a <u class="x">b</u>\n')).toContain("html");
    expect(kinds("- a <ins>b</ins>\n")).toContain("html");
    expect(kinds('- a <span style="font-variant:small-caps;color:red">b</span>\n')).toContain(
      "html",
    );
    expect(kinds("- a </sub>\n")).toContain("html");
  });
});

describe("style tags the editor leaves as source", () => {
  const kinds = (source: string) =>
    createMarkdownSourceLedger(source).blocks.map((block) => block.nestedBlockKinds)[0];

  it.each([
    "- <u>a `c` b</u>\n",
    "- <u>a <u>b</u> c</u>\n",
    "- <sup>a<sub>b</sub>c</sup>\n",
    '- <span style="font-size:12pt">a <span style="font-size:14pt">b</span></span>\n',
  ])("keep the block source-only like other HTML: %s", (source) => {
    expect(kinds(source)).toContain("html");
  });
});
