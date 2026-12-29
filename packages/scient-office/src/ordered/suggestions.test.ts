import { revisionItemsOf } from "@docx-editor.dev/core/store";
import { describe, expect, it } from "vite-plus/test";

import { runXml } from "../testPeers.ts";
import type { Change } from "./change.ts";
import { elements, lettersIn, pair, REVISION, type TestWindow } from "./testRoom.ts";

const revisions = ({ pkg }: Pick<TestWindow, "pkg">) =>
  revisionItemsOf(pkg.parts.get(pkg.mainDocumentPart)!).map(({ text }) => text);
const comments = ({ pkg }: Pick<TestWindow, "pkg">) => elements(pkg, "comment").map(lettersIn);
const decide = (w: TestWindow, way: "accept" | "reject") =>
  w.op({ op: way === "accept" ? "acceptAllRevisions" : "rejectAllRevisions" });
const decideOn = (w: TestWindow, texts: ReadonlyArray<string>, way: "accept" | "reject") =>
  w.op(
    revisionItemsOf(w.pkg.parts.get(w.pkg.mainDocumentPart)!)
      .filter(({ text }) => texts.includes(text))
      .map((item) => ({
        op: `${way}Revision` as const,
        revision: item.address,
        localName: item.revisionKind === "delete" ? "del" : "ins",
      })),
  );

it.each([
  ["over it", 2, 4, "30", "20 \u2192 30"],
  ["after it", 4, 4, "0", "20 \u2192 200"],
  ["inside it", 3, 3, "5", "20 \u2192 250"],
])("makes a comment of a suggestion %s", (_, start, end, text, says) => {
  for (const [way, left] of [
    ["accept", "20 mg"],
    ["reject", "10 mg"],
  ] as const) {
    const { a, b, go, apart } = pair(["10 mg"]);
    a.propose(0, 0, 2, "20");
    go();
    b.propose(0, start, end, text, "Ben");
    go();
    expect([revisions(a), comments(a), b.drafts, apart()]).toEqual([["10", "20"], [says], [], []]);
    decide(a, way);
    go();
    expect([a.texts, revisions(a), apart()]).toEqual([[left], [], []]);
  }
});

it("refuses a suggestion about another's suggestion on the server too", () => {
  const { server, a, b, go } = pair(["10 mg"]);
  a.propose(0, 0, 2, "20");
  go();
  // What a window sends that does not look where it puts it.
  b.propose(0, 7, 7, "0", "Ben");
  const [change] = b.window.pending;
  const parent = elements(server.pkg, "ins")[0]!.id;
  const effects = change!.effects.map((each) =>
    each.kind === "splice" && each.after !== null && each.put.length > 0
      ? { ...each, parent, after: null }
      : each,
  );
  expect(server.room.submit({ ...change!, effects } as Change)?.why).toMatch(/suggestion/u);
});

it("decides about nothing but the suggestion someone writes in", () => {
  const { a, b, go, apart } = pair(["10 mg and 5"]);
  a.propose(0, 0, 2, "20");
  a.propose(0, 5, 7, "g", "Ben");
  go();
  expect(revisions(a)).toEqual(["10", "20", "mg", "g"]);
  b.replace(0, 2, 4, "30");
  go();
  expect(revisions(a)).toEqual(["mg", "g"]);
  b.type(0, "x");
  b.type(0, "y", b.texts[0]!.length);
  go();
  expect([revisions(a), apart()]).toEqual([["mg", "g"], []]);
});

it("leaves nothing of a replacement someone wrote over, also with a sign", () => {
  const { a, b, go } = pair(["10 mg"]);
  a.propose(0, 0, 2, "20");
  go();
  b.replace(0, 2, 4, "-30");
  go();
  expect([revisions(a), a.texts]).toEqual([[], ["-30 mg"]]);
});

it("does not take a suggestion that moves what someone else suggested", () => {
  const row = (text: string, more = "") =>
    `<w:tr>${more}<w:tc><w:tcPr/><w:p>${runXml(text)}</w:p></w:tc></w:tr>`;
  const mark = `<w:trPr><w:ins w:id="7" w:author="Eve" w:date="2026-12-01T10:00:00Z"/></w:trPr>`;
  const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${row("A1")}${row("A2", mark)}</w:tbl>`;
  const { a, go } = pair(["Start", table, "End"]);
  const [tableId, rowId] = [elements(a.pkg, "tbl")[0]!.id, elements(a.pkg, "tr")[1]!.id];
  a.op({
    op: "moveTableRowsOut",
    tableId,
    rowIds: [rowId],
    direction: "down",
    revision: { author: "Ada", date: "2026-12-24T12:00:00Z" },
  } as Parameters<TestWindow["op"]>[0]);
  go();
  expect(a.told).toMatchObject([{ why: "it is about someone else's suggestion" }]);
  expect(a.texts).toEqual(["Start", "A1", "A2", "End"]);
});

it("chooses from a list with tracking on, though the engine says one step of it twice", () => {
  const items = ["One", "Two"].map((t, i) => `<w:listItem w:displayText="${t}" w:value="${i}"/>`);
  const control = `<w:p><w:sdt><w:sdtPr><w:id w:val="5"/><w:tag w:val="t"/><w:dropDownList>${items.join("")}</w:dropDownList></w:sdtPr><w:sdtContent>${runXml("One")}</w:sdtContent></w:sdt></w:p>`;
  const { server, a, go, apart } = pair([control]);
  const revision = { author: "Ada", date: "2026-12-24T12:00:00Z" };
  const controlId = elements(a.pkg, "sdt")[0]!.id;
  const value = { kind: "listItem", value: "1" };
  a.op({ op: "setContentControlValue", controlId, value, revision } as never);
  go();
  expect([a.told, apart(), revisions(server)]).toEqual([[], [], ["One", "Two"]]);
  decide(a, "reject");
  go();
  expect([a.texts, apart(), revisions(server)]).toEqual([["One"], [], []]);
});

it("makes a comment of it though they struck something else right before", () => {
  const { a, b, go, apart } = pair(["Give 10 mg", "B"]);
  const paragraphId = b.place(0);
  const revision = { ...REVISION, author: "Ben" };
  b.op({ op: "deleteText", paragraphId, start: 0, end: 5, revision });
  go();
  a.propose(0, 5, 7, "20");
  go();
  b.propose(0, 9, 9, "5", "Ben");
  go();
  expect([revisions(a), comments(a), apart()]).toEqual([
    ["Give ", "10", "20"],
    ["20 \u2192 205"],
    [],
  ]);
});

it("takes a proposal when the digit typed against it was in the struck text too", () => {
  const { a, b, go, apart } = pair(["Give 1021 mg", "B"]);
  const more = { paragraphId: a.place(0), revision: { ...REVISION, author: a.by } };
  a.op([
    { op: "insertText", text: "2000", offset: 5, ...more },
    { op: "deleteText", start: 9, end: 13, ...more },
  ]);
  go();
  // The first struck digit becomes a 2, with suggestions off.
  a.replace(0, 9, 10, "2");
  go();
  decide(b, "reject");
  go();
  expect([a.texts[0], b.texts[0], apart()]).toEqual(["Give 20002 mg", "Give 20002 mg", []]);
});

describe("correcting one's own suggestion", () => {
  const line = "Give 10 mg now";
  type Edit = readonly [start: number, end: number, text?: string];
  const cases: ReadonlyArray<readonly [string, Edit, Edit, string]> = [
    ["another number", [5, 7, "20"], [7, 9, "30"], "Give 30 mg now"],
    ["no new text", [5, 7, "20"], [7, 9], "Give  mg now"],
    ["one digit less", [5, 7, "20"], [8, 9], "Give 2 mg now"],
    ["all of it and more struck", [5, 7, "20"], [4, 12], "Give now"],
    ["written over both halves", [5, 7, "20"], [4, 12, " 5 g"], "Give 5 g now"],
  ];
  const edit = (a: TestWindow, [start, end, text]: Edit) => {
    const more = { paragraphId: a.place(0), revision: { ...REVISION, author: a.by } };
    a.op([
      { op: "deleteText", start, end, ...more },
      // The struck letters stay, one's own new ones do not.
      ...(text === undefined
        ? []
        : [{ op: "insertText", text, offset: start === 5 ? end : start, ...more } as const]),
    ]);
  };
  it.each(cases)("%s", (_, first, then, yes) => {
    for (const isSlow of [false, true])
      for (const way of ["accept", "reject"] as const) {
        const { a, b, go, apart } = pair([line, "B"]);
        edit(a, first);
        if (isSlow) go();
        edit(a, then);
        go();
        decide(b, way);
        go();
        expect([a.texts[0], b.texts[0], apart()]).toEqual(
          way === "accept" ? [yes, yes, []] : [line, line, []],
        );
      }
  });
  it("is one replacement when the new text was written first", () => {
    for (const [text, way] of [
      ["20", "reject"],
      ["10", "accept"],
    ] as const) {
      const { a, b, go, apart } = pair([line, "B"]);
      const more = { paragraphId: a.place(0), revision: { ...REVISION, author: a.by } };
      a.op([
        { op: "insertText", text: "20", offset: 5, ...more },
        { op: "deleteText", start: 7, end: 9, ...more },
      ]);
      go();
      decideOn(b, [text], way);
      go();
      const now = way === "accept" ? "Give 20 mg now" : line;
      expect([a.texts[0], b.texts[0], b.window.drafts, apart()]).toEqual([now, now, [], []]);
    }
  });
  it("puts new text in after taking the first away, and makes no comment of it", () => {
    const { a, b, go } = pair([line, "B"]);
    const more = { paragraphId: a.place(0), revision: { ...REVISION, author: a.by } };
    a.op([
      { op: "insertText", text: "20", offset: 5, ...more },
      { op: "deleteText", start: 7, end: 9, ...more },
    ]);
    a.op({ op: "deleteText", start: 5, end: 7, ...more });
    a.op({ op: "insertText", text: "30", offset: 5, ...more });
    go();
    expect([revisions(b), comments(b)]).toEqual([["30", "10"], []]);
  });
});

it.each([
  ["over the new text", [[2, 4, "30"]], "30 mg"],
  [
    "over it, in two keys",
    [
      [2, 4, ""],
      [0, 0, "30"],
    ],
    "30 mg",
  ],
  ["right after it", [[4, 4, "0"]], "200 mg"],
  ["a word after it", [[4, 4, " or"]], null],
] as const)("settles a suggested replacement someone types %s", (_, edits, end) => {
  const { a, b, go, apart } = pair(["10 mg"]);
  a.propose(0, 0, 2, "20");
  go();
  for (const [start, to, text] of edits)
    if (text === "") b.erase(0, start, to);
    else if (start === to) b.type(0, text, start);
    else b.replace(0, start, to, text);
  go();
  const left = () =>
    revisionItemsOf(a.pkg.parts.get(a.pkg.mainDocumentPart)!).map(({ text }) => text);
  expect(apart()).toEqual([]);
  if (end === null) return void expect(left()).toEqual(["10", "20"]);
  expect([left(), a.texts]).toEqual([[], [end]]);
  while (b.step("undo"));
  go();
  expect([left(), apart()]).toEqual([["10", "20"], []]);
});

/** What yes to all and no to all give, of the first paragraph. */
const says = (room: ReturnType<typeof pair>) =>
  (["accept", "reject"] as const).map((way) => {
    decide(room.a, way);
    room.go();
    const text = room.a.texts.join("|");
    room.a.step("undo");
    room.go();
    return text;
  });
/** Ada suggests 20 for 10; then Ben edits the text itself. Neither answer gives a number nobody had. */
it.each([
  ["deletes the new number", ["Give 10 mg"], (b) => b.erase(0, 7, 9), "Give  mg", "Give  mg"],
  ["deletes a digit of it", ["Give 10 mg"], (b) => b.erase(0, 8, 9), "Give 2 mg", "Give 2 mg"],
  ["deletes the struck one", ["Give 10 mg"], (b) => b.erase(0, 5, 7), "Give 20 mg", "Give 20 mg"],
  ["writes in it", ["Give 10 mg"], (b) => b.type(0, "5", 8), "Give 250 mg", "Give 250 mg"],
  [
    "writes a digit before it",
    ["Give 10 mg"],
    (b) => b.type(0, "1", 5),
    "Give 120 mg",
    "Give 120 mg",
  ],
  [
    "deletes the blank after it",
    ["Give 10 30 mg"],
    (b) => b.erase(0, 9, 10),
    "Give 2030 mg",
    "Give 2030 mg",
  ],
  [
    "puts Enter between its halves",
    ["Give 10 mg"],
    (b) => b.split(0, 7),
    "Give |20 mg",
    "Give |20 mg",
  ],
  ["puts Enter after it", ["Give 10 mg"], (b) => b.split(0, 9), "Give 20| mg", "Give 10| mg"],
  [
    "drags the struck half away",
    ["Give 10 mg", "End"],
    (b) => b.drag(0, 7, 1),
    "20 mg|Give End",
    "20 mg|Give End",
  ],
  [
    "writes a word after it",
    ["Give 10 mg"],
    (b) => b.type(0, " or", 9),
    "Give 20 or mg",
    "Give 10 or mg",
  ],
  ["writes elsewhere", ["Give 10 mg"], (b) => b.type(0, "!", 12), "Give 20 mg!", "Give 10 mg!"],
] satisfies ReadonlyArray<
  readonly [string, ReadonlyArray<string>, (b: TestWindow) => unknown, string, string]
>)("leaves whole texts to decide about when someone %s", (_, lines, edit, yes, no) => {
  const room = pair(lines);
  room.a.propose(0, 5, 7, "20");
  room.go();
  edit(room.b);
  room.go();
  expect([says(room), room.b.told, room.apart()]).toEqual([[yes, no], [], []]);
});

it("does not let someone who suggests part the halves of a replacement", () => {
  const { a, b, go, apart } = pair(["Give 10 mg"]);
  a.propose(0, 5, 7, "20");
  go();
  b.propose(0, 7, 7, " or ", "Ben");
  go();
  expect([revisions(a), b.drafts, apart()]).toEqual([["10", "20"], ["Give  or 20 mg"], []]);
});

it("takes the whole of a replacement with an empty run between its halves", () => {
  const by = 'w:author="Ada" w:date="2026-01-01T00:00:00Z"';
  const { b, go, apart } = pair([
    `<w:p><w:del w:id="1" ${by}><w:r><w:delText>10</w:delText></w:r></w:del><w:r/><w:ins w:id="2" ${by}>${runXml("20")}</w:ins>${runXml(" mg")}</w:p>`,
  ]);
  b.type(0, "0", 4);
  go();
  expect([b.texts, revisions(b), apart()]).toEqual([["200 mg"], [], []]);
});

it("takes no suggestion that only changed places with what was dragged", () => {
  const { a, b, go, apart } = pair(["Give 10 mg a day", " 20 ml 3 x"]);
  a.propose(1, 2, 2, "7 ");
  go();
  b.drag(0, 16, 1, 9);
  go();
  expect([a.texts, revisions(a), apart()]).toEqual([
    ["", " 27 0 ml Give 10 mg a day3 x"],
    ["7 "],
    [],
  ]);
});

it("decides about what it was asked about, and leaves what came after", () => {
  const { a, b, go, apart } = pair(["10 mg", "30 mg"]);
  a.propose(0, 0, 2, "20");
  go();
  b.propose(1, 0, 2, "40", "Ben");
  go();
  decideOn(a, ["10", "20"], "accept");
  go();
  expect([a.texts, revisions(b), apart()]).toEqual([["20 mg", "3040 mg"], ["30", "40"], []]);
});

describe("in the middle of another's suggestion", () => {
  const WAYS = ["accept", "reject"] as const;
  const INSIDE = [
    ["a blank", " ", "bi rd"],
    ["words", " NEW ", "bi NEW rd"],
    ["a dash", "\u2013", "bi\u2013rd"],
    ["a digit", "9", "bi9rd"],
  ] as const;
  it.each(WAYS.flatMap((way) => INSIDE.map((each) => [way, ...each] as const)))(
    "%s: %s is a comment on it",
    (way, _, text, says) => {
      const { server, a, b, go, apart } = pair(["cat here"]);
      a.propose(0, 0, 3, "bird", "Ada");
      go();
      b.propose(0, 5, 5, text, "Ben");
      go();
      expect([revisions(a), comments(a), b.drafts, apart()]).toEqual([
        ["cat", "bird"],
        [`bird \u2192 ${says}`],
        [],
        [],
      ]);
      decide(a, way);
      go();
      server.restart();
      expect(elements(server.pkg, "p").map(lettersIn)[0]).toBe(
        way === "accept" ? "bird here" : "cat here",
      );
    },
  );
  it.each(WAYS)("%s: between its struck and new text it stays a draft", (way) => {
    const { server, a, b, go, apart } = pair(["cat here"]);
    a.propose(0, 0, 3, "bird", "Ada");
    go();
    b.propose(0, 3, 3, " x ", "Ben");
    go();
    decide(a, way);
    go();
    expect([comments(a), revisions(a), b.drafts, apart()]).toEqual([[], [], [" x bird here"], []]);
    server.restart();
    expect(elements(server.pkg, "p").map(lettersIn)[0]).toBe(
      way === "accept" ? "bird here" : "cat here",
    );
  });
});
