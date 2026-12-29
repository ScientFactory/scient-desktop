import { addPackageComment } from "@docx-editor.dev/core/store";
import { assert, describe, it } from "vite-plus/test";

import { textHunks } from "./merge.ts";
import { OfficeDocument } from "./officeDocument.ts";
import type { TestWindow } from "./ordered/testRoom.ts";
import { Shared, textOf } from "./testDocument.ts";
import { citationXml, partOf, runXml, smallFile } from "./testPeers.ts";
import { valuesOf } from "./word/values.ts";

// Rules M1 to M9 in RULES.md. `|` is between paragraphs.
const paragraphs = (text: string) => (text === "" ? [] : text.split("|"));
const fileOf = (text: string) => smallFile(paragraphs(text));

async function merge(base: Uint8Array, mine: Uint8Array, theirs: Uint8Array) {
  const document = new OfficeDocument(mine);
  const { conflicts } = await document.merge(base, theirs);
  const { bytes, faults } = document.save();
  assert.deepEqual(faults, []);
  const text = textOf(document.read().filter(({ story }) => story === "body"));
  document.destroy();
  return { text, conflicts, xml: partOf(bytes) };
}
async function merged(base: string, mine: string, theirs: string) {
  const { text, conflicts } = await merge(fileOf(base), fileOf(mine), fileOf(theirs));
  return [
    text,
    conflicts.map(({ base, mine, theirs }) => `${base} / ${mine} / ${theirs}`),
  ] as const;
}

describe("what is one value (M4)", () => {
  it.each([
    ["Dose 1.5 mg daily", "Dose| |1.5 mg| |daily"],
    ["p < 0.05, n=12", "p| |< 0.05|,| |n|=12"],
    ["a −5.2×10^−3 mol/L b", "a| |−5.2×10^−3 mol/L| |b"],
    ["1 000.50 mg", "1 000.50 mg"],
    ["a 10^-3 g b", "a| |10^-3 g| |b"],
    ["10⁻³ mol, 10^6 cells", "10⁻³ mol|,| |10^6 cells"],
    ["1,000,000 cells/mL", "1,000,000 cells/mL"],
    ["in 2020 100 patients", "in| |2020| |100| |patients"],
    ["(-5)", "(|-5|)"],
    ["5 ± 2 s", "5 ± 2 s"],
    ["3 to 5 days", "3 to 5 days"],
    ["10 mg/kg/day x", "10 mg/kg/day| |x"],
    ["37 °C.", "37 °C|."],
    ["95% CI", "95%| |CI"],
    ["COVID-19 and IL-6", "COVID-19| |and| |IL-6"],
    ["מינון 1.5 מ״ג ביום", "מינון| |1.5 מ״ג| |ביום"],
    ["e\u0301f 5\u0302", "e\u0301f| |5\u0302"],
    ["A😀👨‍👩‍👧B 👍🏽", "A|😀|👨‍👩‍👧|B| |👍🏽"],
  ])("%s", async (text, values) => {
    assert.equal(valuesOf(text).join("|"), values);
  });
  it("an agent changes the number and leaves its unit", async () => {
    assert.deepEqual(textHunks("Dose 1.5 mg", "Dose 1.0 mg"), [{ start: 5, end: 8, text: "1.0" }]);
  });
});

describe("a returned copy", () => {
  it.each([
    ["M1: words here and there", "a b c d e", "X b c d e", "a b c d Y", "X b c d Y"],
    [
      "M1: two paragraphs",
      "One|Two words",
      "One 1|Two words",
      "One|Two other words",
      "One 1|Two other words",
    ],
    [
      "M1: a value and a word",
      "Dose 1.5 mg daily",
      "Dose 2.5 mg daily",
      "Dose 1.5 mg weekly",
      "Dose 2.5 mg weekly",
    ],
    [
      "M1: Hebrew",
      "מינון 1.5 מ״ג ביום",
      "מינון 2.5 מ״ג ביום",
      "מינון 1.5 מ״ג בשבוע",
      "מינון 2.5 מ״ג בשבוע",
    ],
    ["M1: emoji", "A 😀 b c", "A 😀 b X", "A 😃 b c", "A 😃 b X"],
    ["M1: a combining mark", "cafe b c", "cafe b X", "cafe\u0301 b c", "cafe\u0301 b X"],
    ["M1: an empty paragraph filled", "A||B", "A x||B", "A|new|B", "A x|new|B"],
    ["M2: the same value", "Dose 1 mg", "Dose 2 mg", "Dose 2 mg", "Dose 2 mg"],
    [
      "M2: the same new paragraph",
      "First|Last",
      "First|Methods|Last",
      "First|Methods|Last",
      "First|Methods|Last",
    ],
    ["M2: the same paragraph deleted", "A|B|C", "A|C", "A|C", "A|C"],
    [
      "M5: one in both and one only in theirs",
      "First|Last",
      "First|Methods|Last",
      "First|Methods|Results|Last",
      "First|Methods|Results|Last",
    ],
    [
      "M5: before the one in both",
      "First|Last",
      "First|Results|Last",
      "First|Methods|Results|Last",
      "First|Methods|Results|Last",
    ],
    [
      "M5: both added others",
      "First|Last",
      "First|Mine|Last",
      "First|One|Two|Last",
      "First|Mine|One|Two|Last",
    ],
    ["M5: two paragraphs changed places", "Intro|A|B", "Intro|A|B", "Intro|B|A", "Intro|B|A"],
    [
      "M7: one of two equal paragraphs each",
      "Dose 100|Dose 100",
      "Dose 200|Dose 100",
      "Dose 100|Dose 300",
      "Dose 200|Dose 300",
    ],
    [
      "M7: one of two equal ones, which I left alone",
      "X|A|A|Y",
      "X new|A|A|Y",
      "X|A|Y",
      "X new|A|Y",
    ],
    [
      "a paragraph split, and another changed",
      "One two. Three four.|End",
      "One two. Three four.|The end",
      "One two.|Three four.|End",
      "One two.|Three four.|The end",
    ],
  ])("goes in: %s", async (_, base, mine, theirs, result) => {
    assert.deepEqual(await merged(base, mine, theirs), [result, []]);
  });

  it.each([
    [
      "M4: one value in two ways",
      "Dose 1.5 mg",
      "Dose 2.5 mg",
      "Dose 1.0 mg",
      ["1.5 mg / 2.5 mg / 1.0 mg"],
    ],
    [
      "M4: digits added to both ends",
      "Dose 1.5 mg",
      "Dose 10.5 mg",
      "Dose 1.25 mg",
      ["1.5 mg / 10.5 mg / 1.25 mg"],
    ],
    ["M4: a sign and a digit", "x = 5", "x = -5", "x = 6", ["= 5 / = -5 / = 6"]],
    ["M4: the number and the unit", "Dose 5 mg", "Dose 6 mg", "Dose 5 µg", ["5 mg / 6 mg / 5 µg"]],
    [
      "M4: both ends of a range",
      "3–5 days",
      "2–5 days",
      "3–7 days",
      ["3–5 days / 2–5 days / 3–7 days"],
    ],
    [
      "M4: an exponent",
      "2×10^6 cells",
      "3×10^6 cells",
      "2×10^7 cells",
      ["2×10^6 cells / 3×10^6 cells / 2×10^7 cells"],
    ],
    [
      "M4: in Hebrew",
      "מינון 1.5 מ״ג",
      "מינון 2.5 מ״ג",
      "מינון 1.0 מ״ג",
      ["1.5 מ״ג / 2.5 מ״ג / 1.0 מ״ג"],
    ],
    [
      "M4: two halves that would make one value",
      "Ratio x/y here",
      "Ratio 5/y here",
      "Ratio x/3 here",
      ["y / Ratio 5/y here / 3"],
    ],
    [
      "M3: two words at one place",
      "is effective",
      "is not effective",
      "is highly effective",
      ["  /  not  /  highly "],
    ],
    ["M6: a paragraph replaced twice", "A|B|C", "A|100|C", "A|200|C", ["B / 100 / 200"]],
    [
      "M6: two paragraphs replaced twice",
      "A|B|C",
      "A|one|two|C",
      "A|three|four|C",
      ["B / one\ntwo / three\nfour"],
    ],
    [
      "M3: they deleted what I changed",
      "A|Dose 1 mg|C",
      "A|Dose 2 mg|C",
      "A|C",
      ["Dose 1 mg / Dose 2 mg / "],
    ],
    [
      "M3: they changed what I deleted",
      "A|Dose 1 mg|C",
      "A|C",
      "A|Dose 2 mg|C",
      ["Dose 1 mg /  / Dose 2 mg"],
    ],
    [
      "M7: which of two equal ones",
      "Dose 100|Dose 100",
      "Dose 200|Dose 100",
      "Dose 100",
      ["Dose 100 / Dose 100 / "],
    ],
  ])("is reported, and mine stays: %s", async (_, base, mine, theirs, conflicts) => {
    assert.deepEqual(await merged(base, mine, theirs), [mine, conflicts]);
  });

  it.each([
    [
      "moved",
      "Intro|Dose 1 mg a day|End",
      "Intro|Dose 2 mg a day|End",
      "Intro|End|Dose 1 mg a day",
    ],
    [
      "split off",
      "Dose 1 mg. It works well in all of them|End",
      "Dose 2 mg. It works well in all of them|End",
      "Dose 1 mg.|It works well in all of them|End",
    ],
    [
      "joined on",
      "It works well in all of them.|Dose 1 mg|End",
      "It works well in all of them.|Dose 2 mg|End",
      "It works well in all of them. Dose 1 mg|End",
    ],
  ])("does not double words I changed that they %s", async (_, base, mine, theirs) => {
    const [text, conflicts] = await merged(base, mine, theirs);
    assert.equal(text, mine);
    assert.isAtLeast(conflicts.length, 2);
  });
  it.each([
    [
      "split",
      "It works. Dose 1 mg a day|End",
      "It works. Dose 2 mg a day|End",
      "It works.|Dose 1 mg a day|End",
      "It works.|Dose 2 mg a day|End",
    ],
    [
      "join",
      "It works.|Dose 1 mg a day|End",
      "It works.|Dose 2 mg a day|End",
      "It works. Dose 1 mg a day|End",
      "It works. Dose 2 mg a day|End",
    ],
  ])("takes in a %s beside my change", async (_, base, mine, theirs, result) => {
    assert.deepEqual(await merged(base, mine, theirs), [result, []]);
  });
});

const cell = (text: string) =>
  `<w:tc>${
    paragraphs(text)
      .map((p) => `<w:p>${runXml(p)}</w:p>`)
      .join("") || "<w:p/>"
  }</w:tc>`;
const table = (rows: string) => {
  const cells = rows.split(" // ").map((row) => row.split(" & "));
  return `<w:tbl><w:tblPr/><w:tblGrid>${cells[0]!.map(() => '<w:gridCol w:w="99"/>').join("")}</w:tblGrid>${cells
    .map((row) => `<w:tr>${row.map(cell).join("")}</w:tr>`)
    .join("")}</w:tbl>`;
};
/** The rows of the first table in a file, as `table` takes them. */
const rowsOf = (xml: string) =>
  [...xml.matchAll(/<w:tr\b.*?<\/w:tr>/gsu)]
    .map(([row]) =>
      [...row.matchAll(/<w:tc>.*?<\/w:tc>/gsu)]
        .map(([each]) =>
          [...each.matchAll(/<w:p\b.*?(?:<\/w:p>|\/>)/gsu)]
            .map(([p]) => [...p.matchAll(/<w:t\b[^>]*>([^<]*)</gu)].map((t) => t[1]).join(""))
            .join("|"),
        )
        .join(" & "),
    )
    .join(" // ");

describe("a table in a returned copy (M8)", () => {
  const start = "Drug & Dose // Aspirin & 100 // Placebo & 0";
  const run = async (base: string, mine: string, theirs: string) => {
    const [b, m, t] = [base, mine, theirs].map((rows) => smallFile([table(rows), "end"]));
    const { conflicts, xml } = await merge(b!, m!, t!);
    return [
      rowsOf(xml),
      conflicts.map(({ base, mine, theirs }) => `${base} / ${mine} / ${theirs}`),
    ];
  };
  it.each([
    ["one cell", start, start, "Drug & Dose // Aspirin & 200 // Placebo & 0"],
    ["a cell with one letter", "A & 1 // B & 2", "A & 1 // B & 2", "A & 10 // B & 2"],
    ["a cell of two paragraphs", "A & 1|2 // B & 2", "A & 1|2 // B & 2", "A & 1|3 // B & 2"],
    ["an empty cell", "A &  // B & 2", "A &  // B & 2", "A & 7 // B & 2"],
  ])("takes in %s", async (_, base, mine, theirs) => {
    assert.deepEqual(await run(base, mine, theirs), [theirs, []]);
  });
  it("takes in one cell beside mine", async () => {
    assert.deepEqual(
      await run(
        start,
        "Drug & Dose // Aspirin & 200 // Placebo & 0",
        "Drug & Dose // Aspirin & 100 // Placebo & 5",
      ),
      ["Drug & Dose // Aspirin & 200 // Placebo & 5", []],
    );
  });
  it.each([
    ["a new row", start, `${start} // Statin & 5`, [" /  / Statin\t5"]],
    [
      "a new row in the middle",
      start,
      "Drug & Dose // Aspirin & 100 // Statin & 5 // Placebo & 0",
      [" /  / Statin\t5"],
    ],
    ["a row that went", start, "Drug & Dose // Placebo & 0", ["Aspirin\t100 / Aspirin\t100 / "]],
    [
      "a new column",
      "A & 1 // B & 2",
      "A & x & 1 // B & y & 2",
      ["A\t1\nB\t2 / A\t1\nB\t2 / A\tx\t1\nB\ty\t2"],
    ],
    [
      "columns that changed places",
      "A & 1 // B & 2",
      "1 & A // 2 & B",
      ["A\t1\nB\t2 / A\t1\nB\t2 / 1\tA\n2\tB"],
    ],
    [
      "one row in place of another",
      "A & 1 // B & 2",
      "A & 1 // C & 5",
      ["B\t2 / B\t2 / ", " /  / C\t5"],
    ],
  ])("reports %s, and pours nothing into other cells", async (_, base, theirs, conflicts) => {
    const [rows, told] = await run(base, base, theirs);
    assert.equal(rows, base);
    assert.sameMembers(told as string[], conflicts);
  });
  it("reports a cell both changed", async () => {
    const mine = start.replace("100", "200");
    assert.deepEqual(await run(start, mine, start.replace("100", "300")), [
      mine,
      ["100 / 200 / 300"],
    ]);
  });
});

describe("what does not go in with a returned copy is said (M9)", () => {
  const kinds = async (base: Uint8Array, theirs: Uint8Array, mine = base) =>
    (await merge(base, mine, theirs)).conflicts.map(({ kind, theirs }) => `${kind}: ${theirs}`);
  const changed = (file: Uint8Array, change: (window: TestWindow) => void) => {
    const window = new Shared(file).person("ada");
    change(window);
    return window.port.save();
  };
  const comment = (window: TestWindow) =>
    window.act(
      () =>
        addPackageComment(
          window.store,
          {
            anchor: { paragraphId: window.place(0), start: 5, end: 6 },
            author: "Ada",
            date: "2026-12-24T12:00:00Z",
            text: "Is this right?",
            actorId: window.by,
          },
          { kind: "body" },
        ).ok,
    );
  const base = fileOf("Dose 1 mg|End");

  it("a comment", async () => {
    const theirs = changed(base, comment);
    assert.deepEqual(await kinds(base, theirs), ["comment: Ada: Is this right?"]);
  });
  it("a comment they deleted", async () => {
    const file = changed(base, comment);
    const { conflicts } = await merge(file, file, base);
    assert.deepEqual(
      conflicts.map(({ kind, base }) => `${kind}: ${base}`),
      ["comment: Ada: Is this right?"],
    );
  });
  it("a note", async () => {
    const theirs = changed(base, (window) => window.footnote(0, 5));
    assert.includeMembers(
      (await kinds(base, theirs)).map((each) => each.split(":")[0]!),
      ["object-changed"],
    );
  });
  it("formatting", async () => {
    const theirs = changed(base, (window) =>
      window.op({
        op: "setRunProperties",
        paragraphId: window.place(0),
        start: 0,
        end: 4,
        properties: [{ localName: "b" }],
      } as never),
    );
    assert.deepEqual(await kinds(base, theirs), ["format-changed: Dose"]);
  });
  it("the settings of a paragraph", async () => {
    const theirs = smallFile([
      `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${runXml("Dose 1 mg")}</w:p>`,
      "End",
    ]);
    assert.deepEqual(await kinds(base, theirs), ["format-changed: jc val=center"]);
  });
  it("new words that look different", async () => {
    const theirs = smallFile([
      `<w:p>${runXml("Dose 1 mg ")}<w:r><w:rPr><w:i/></w:rPr><w:t>daily</w:t></w:r></w:p>`,
      "End",
    ]);
    const { text, conflicts } = await merge(base, base, theirs);
    assert.equal(text, "Dose 1 mg daily|End");
    assert.deepEqual(
      conflicts.map(({ kind, theirs }) => [kind, theirs]),
      [["format-changed", "daily"]],
    );
  });
  it("the code of a citation that shows the same", async () => {
    const cite = (item: number) =>
      smallFile([
        `<w:p>${runXml("See ")}${citationXml("[1]").replace("{}", `{"item":${item}}`)}</w:p>`,
      ]);
    assert.deepEqual(await kinds(cite(1), cite(2)), [
      'citation-changed: ADDIN ZOTERO_ITEM CSL_CITATION {"item":2}',
    ]);
  });
  it("another link under the same words", async () => {
    const link = (anchor: string) =>
      smallFile([`<w:p><w:hyperlink w:anchor="${anchor}">${runXml("here")}</w:hyperlink></w:p>`]);
    assert.deepEqual(await kinds(link("a"), link("b")), ["format-changed: here"]);
  });
  it("a page setting and a new style of text", async () => {
    const page = (width: number) =>
      smallFile(["Text", `<w:sectPr><w:pgSz w:w="${width}"/></w:sectPr>`]);
    assert.deepEqual(await kinds(page(1), page(2)), ["format-changed: sectPr pgSz w=2"]);
  });
  it("nothing when I made the same change", async () => {
    const theirs = changed(base, comment);
    assert.deepEqual(await kinds(base, theirs, theirs), []);
  });

  const by = (name: string, tag: string, text: string) =>
    `<w:${tag} w:id="9" w:author="${name}" w:date="2026-12-24T12:00:00Z"><w:r><w:${tag === "del" ? "delText" : "t"} xml:space="preserve">${text}</w:${tag === "del" ? "delText" : "t"}></w:r></w:${tag}>`;
  it("keeps a suggestion a suggestion of the person who made it", async () => {
    const theirs = smallFile([
      `<w:p>${runXml("Dose ")}${by("Noa", "del", "1")}${by("Noa", "ins", "2")}${runXml(" mg")}</w:p>`,
      "End",
    ]);
    const { text, conflicts, xml } = await merge(base, base, theirs);
    assert.deepEqual([text, conflicts], ["Dose 2 mg|End", []]);
    assert.match(xml, /<w:del [^>]*w:author="Noa"[^>]*>.*?<w:delText[^>]*>1</u);
    assert.match(xml, /<w:ins [^>]*w:author="Noa"[^>]*>.*?<w:t[^>]*>2</u);
  });
  it("a value two people suggested parts of", async () => {
    const theirs = smallFile([
      `<w:p>${runXml("Dose ")}${by("Noa", "del", "1")}${by("Dan", "ins", "2")}${runXml(" mg")}</w:p>`,
      "End",
    ]);
    const { text, conflicts } = await merge(base, base, theirs);
    assert.deepEqual([text, conflicts.map(({ kind }) => kind)], ["Dose 1 mg|End", ["suggestion"]]);
  });
  it("a suggestion of mine that they accepted", async () => {
    const mine = smallFile([
      `<w:p>${runXml("Dose ")}${by("Noa", "ins", "1")}${runXml(" mg")}</w:p>`,
    ]);
    assert.deepEqual(
      (await merge(mine, mine, fileOf("Dose 1 mg"))).conflicts.map(({ kind }) => kind),
      ["suggestion"],
    );
  });
});

/** Repeatable random numbers. */
function dice(seed: number) {
  let state = seed * 2654435761 + 1;
  return (n: number) => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 374761393) | 0;
    return ((state ^ (state >>> 13)) >>> 0) % n;
  };
}

describe("a returned copy, by chance", () => {
  // Places apart from each other: whoever changes one alone gets their change, and where both
  // did, the result follows from the rules and not from the code.
  const VALUES = [
    ["1.5 mg", "2.5 mg", "1.0 mg"],
    ["100 mg", "10 mg", "300 mg"],
    ["-3.2", "3.2", "-3.7"],
    ["< 0.05", "> 0.05", "< 0.01"],
    ["2×10^6", "3×10^6", "2×10^7"],
    ["1,250", "1,350", "2,250"],
    ["1.5 מ״ג", "2.5 מ״ג", "1.0 מ״ג"],
    ["שלום", "שלוֹם", "שלומי"],
    ["cafe", "cafe\u0301", "caf"],
    ["👍", "👍🏽", "👎"],
    ["word", "words", "sword"],
  ];
  const run = async (seed: number) => {
    const roll = dice(seed);
    const kinds = Array.from({ length: 2 + roll(5) }, () => roll(3));
    const [base, mine, theirs, result]: string[][] = [[], [], [], []];
    const [cells, told]: [boolean[], string[]] = [[], []];
    kinds.forEach((kind, n) => {
      // A line of its own words, so that nobody can take one paragraph for another.
      const parts = [base, mine, theirs, result].map(() => [`p${n}x`, `q${n}x`]);
      for (let i = 1 + roll(3); i > 0; i -= 1) {
        const [was, one, two] = VALUES[roll(VALUES.length)]!;
        const [my, their] = [roll(3) === 0 ? one! : was!, [was!, one!, two!][roll(3)]!];
        const both = my !== was && their !== was;
        if (both && my !== their) told.push(their);
        [was!, my, their, both ? my : their === was ? my : their].forEach((text, side) =>
          parts[side]!.push(text, `r${n}${i}x`, ";"),
        );
      }
      parts.forEach((words, side) => [base, mine, theirs, result][side]!.push(words.join(" ")));
      cells.push(kind === 0);
      // New paragraphs of either, between those.
      const [my, their] = [roll(5) === 0, roll(5) === 0];
      if (kind !== 0 && my) for (const lines of [mine, result]) lines!.push(`mine ${n}`);
      if (kind !== 0 && their) for (const lines of [theirs, result]) lines!.push(`theirs ${n}`);
    });
    // Lines that begin with a cell of a table are there as a row of it.
    const body = (lines: string[]) =>
      lines.map((line) => {
        const n = /^p(\d+)x/u.exec(line)?.[1];
        return n !== undefined && cells[Number(n)] ? table(`${line} & 7 // last ${n} & 8`) : line;
      });
    const shownBody = (lines: string[]) =>
      lines
        .flatMap((line) => {
          const n = /^p(\d+)x/u.exec(line)?.[1];
          return n !== undefined && cells[Number(n)] ? [line, "7", `last ${n}`, "8"] : [line];
        })
        .join("|");
    const files = [base, mine, theirs].map((lines) => smallFile([...body(lines!), "End"]));
    const { text, conflicts } = await merge(files[0]!, files[1]!, files[2]!);
    return {
      now: [text, conflicts.map(({ theirs }) => theirs).sort()],
      wanted: [`${shownBody(result!)}|End`, told.sort()],
    };
  };
  it("changes one place as the rules say", async () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const { now, wanted } = await run(seed);
      assert.deepEqual(now, wanted, `seed ${seed}`);
    }
  });
});
