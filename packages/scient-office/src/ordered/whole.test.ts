import { revisionItemsOf, writeOoxmlPackage } from "@docx-editor.dev/core/store";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { expect, it } from "vite-plus/test";

import { citationXml, runXml, smallFile } from "../testPeers.ts";
import { attributeOf } from "../word/props.ts";
import { WORD, type WordElement } from "../word/tree.ts";
import { type Change, type Effect, OPENING } from "./change.ts";
import { leftovers } from "./leftovers.ts";
import { seriesOf } from "./names.ts";
import {
  elements,
  lettersIn,
  pair,
  reopened,
  REVISION,
  TestServer,
  TestWindow,
  valueOf,
} from "./testRoom.ts";
import { WordTree } from "./tree.ts";

const revisions = ({ pkg }: Pick<TestWindow, "pkg">) =>
  revisionItemsOf(pkg.parts.get(pkg.mainDocumentPart)!).map(({ text }) => text);
const decide = (w: TestWindow, way: "accept" | "reject") =>
  w.op({ op: way === "accept" ? "acceptAllRevisions" : "rejectAllRevisions" });
const field = (kind: string) => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
const formula = `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>1012</m:t></m:r></m:oMath>`;

const range = (id: number, name: string) => [
  `<w:bookmarkStart w:id="${id}" w:name="${name}"/>`,
  `<w:bookmarkEnd w:id="${id}"/>`,
];
it("takes the other end of a range or field with the paragraph that held one", () => {
  const [start, end] = range(9, "Dose");
  const { server, a, go, apart } = pair([
    `<w:p>${start}${runXml("10")}</w:p>`,
    `<w:p>${runXml("20")}${end}</w:p>`,
    "End",
  ]);
  a.op({ op: "deleteBlock", blockId: a.place(0) });
  go();
  expect(elements(server.pkg, "bookmarkEnd")).toHaveLength(0);
  expect([a.texts, apart()]).toEqual([["20", "End"], []]);

  const half = pair([
    `<w:p>${runXml("10")}${field("begin")}<w:r><w:instrText> SEQ Figure </w:instrText></w:r>${field("separate")}</w:p>`,
    `<w:p>${runXml("20")}${field("end")}</w:p>`,
    "End",
  ]);
  half.a.op({ op: "deleteBlock", blockId: half.a.place(0) });
  half.go();
  const kinds = elements(half.server.pkg, "fldChar").map((each) => valueOf(each, "fldCharType"));
  expect(kinds.length === 0 || kinds.join() === "begin,separate,end").toBe(true);
});

it("refuses a duplicate bookmark name even with different capitalization", () => {
  const [start, end] = range(1, "Dose");
  const { server, a } = pair([`<w:p>${start}${runXml("10")}${end}</w:p>`, "B"]);
  const put = (localName: string, name: string): Effect[] => [
    {
      kind: "putNode",
      descriptor: {
        logicalId: `${a.by}~${localName}`,
        kind: "generic",
        qname: {
          namespaceUri: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
          localName,
          prefix: "w",
        },
      },
    } as unknown as Effect,
    ...(["id", "name"] as const).flatMap((attribute): Effect[] =>
      attribute === "name" && localName === "bookmarkEnd"
        ? []
        : [
            {
              kind: "setAttribute",
              logicalId: `${a.by}~${localName}`,
              qname: {
                namespaceUri: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
                localName: attribute,
                prefix: "w",
              },
              value: attribute === "id" ? "77" : name,
            } as unknown as Effect,
          ],
    ),
  ];
  const paragraph = elements(server.pkg, "p")[1]!.id;
  const send = (id: string, name: string) => {
    const effects: Effect[] = [
      ...put("bookmarkStart", name),
      ...put("bookmarkEnd", name),
      {
        kind: "splice",
        parent: paragraph,
        after: null,
        gone: [],
        put: [`${a.by}~bookmarkStart`, `${a.by}~bookmarkEnd`],
      },
    ];
    a.take();
    return server.room.submit({ id, by: a.by, turn: a.turn!, seen: OPENING, effects });
  };
  expect(send(`${a.by}:1`, "dose")?.why).toMatch(/dose/iu);
  expect(send(`${a.by}:2`, "Other")).toBe(null);
});

it("takes a control away with all its text, and brings it back", () => {
  const control = `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent>${runXml("(Cohen 2020)")}</w:sdtContent></w:sdt>`;
  const { server, a, go, apart } = pair([`<w:p>${runXml("Seen ")}${control}${runXml(".")}</w:p>`]);
  a.erase(0, 4, 17);
  go();
  expect([a.texts, a.told, elements(server.pkg, "sdt").length]).toEqual([["Seen."], [], 0]);
  a.step("undo");
  go();
  expect([a.texts, elements(server.pkg, "sdt").length]).toEqual([["Seen (Cohen 2020)."], 1]);
  expect(apart()).toEqual([]);
});

it("brings back a field whose bookmark is gone by now", () => {
  const code = `<w:r><w:instrText xml:space="preserve"> REF here </w:instrText></w:r>`;
  const { a, go, apart } = pair([
    `<w:p><w:bookmarkStart w:id="1" w:name="here"/>${runXml("mark")}<w:bookmarkEnd w:id="1"/></w:p>`,
    `<w:p>${field("begin")}${code}${field("separate")}${runXml("7")}${field("end")}</w:p>`,
    "End",
  ]);
  a.op({ op: "deleteBlock", blockId: a.place(0) } as never);
  a.op({ op: "deleteBlock", blockId: a.place(0) } as never);
  expect(a.texts).toEqual(["End"]);
  expect(a.step("undo")).toBe(true);
  go();
  expect([a.texts.length, a.told, apart()]).toEqual([2, [], []]);
});

it("refuses what would stand in two places", () => {
  const { server, a } = pair(["one", "two"]);
  const [one, two] = elements(server.pkg, "p");
  const [run] = elements(one!, "r");
  const effects: Effect[] = [
    { kind: "splice", parent: two!.id, after: null, gone: [], put: [run!.id] },
  ];
  a.take();
  const change = { id: `${a.by}:900`, by: a.by, turn: a.turn!, seen: OPENING, effects };
  expect(server.room.submit(change)?.why).toMatch(/would stand twice/u);
  expect(elements(server.pkg, "p").map(lettersIn)).toEqual(["one", "two"]);
});

it("shows a formula and a field as such in a draft", () => {
  const empty = `${field("begin")}<w:r><w:instrText> SEQ Figure </w:instrText></w:r>${field("end")}`;
  const { a, b, go } = pair([`<w:p>${runXml("A")}${formula}${empty}${runXml("208")}</w:p>`]);
  a.type(0, "X");
  b.without(() => b.type(0, "Y"));
  go();
  expect(b.drafts).toEqual(["YA{formula}{SEQ}208"]);
});

it("keeps a refused field without a result as a draft", () => {
  const { a, b, go } = pair();
  a.type(0, "X");
  const paragraphId = b.place(0);
  const what = { op: "insertComplexField", paragraphId, offset: 0, instruction: "SEQ Figure" };
  b.without(() => b.op(what as Parameters<TestWindow["op"]>[0]));
  go();
  expect(b.told).toHaveLength(1);
  expect(b.drafts).toHaveLength(1);
  expect(b.drafts[0]).toMatch(/^\{.*\}10 mg$/u);
});

const revision = { author: "Ada", date: "2026-12-24T12:00:00Z" };
type Kind = (w: TestWindow) => object;
const table = (w: TestWindow) => elements(w.pkg, "tbl")[0]!;
const rowOf = (w: TestWindow, at: number) => elements(table(w), "tr")[at]!.id;
const inText = (op: string, more: object): [string, Kind] => [
  op,
  (w) => ({ op, paragraphId: w.place(0), ...more }),
];
const inTable = (op: string, more: Kind): [string, Kind] => [
  op,
  (w) => ({ op, tableId: table(w).id, ...more(w) }),
];
const tracked: ReadonlyArray<[string, Kind]> = [
  inText("insertText", { offset: 1, text: "9" }),
  inText("deleteText", { start: 0, end: 2 }),
  inText("insertTab", { offset: 2 }),
  inText("insertHardBreak", { offset: 2 }),
  inText("insertPageBreak", { offset: 2 }),
  inText("insertPageField", { offset: 2, field: "PAGE" }),
  inText("splitParagraphMany", { offsets: [2] }),
  inText("setRunProperties", { start: 0, end: 2, properties: [{ localName: "b" }] }),
  inText("setParagraphProperties", {
    properties: [{ localName: "jc", attributes: { val: "right" } }],
  }),
  [
    "insertTable",
    (w) => ({
      op: "insertTable",
      beforeParagraphId: w.place(1),
      rows: 2,
      cols: 2,
      columnWidthTwips: 1000,
    }),
  ],
  inTable("insertTableRow", (w) => ({ rowId: rowOf(w, 0), where: "below" })),
  inTable("deleteTableRow", (w) => ({ rowId: rowOf(w, 0) })),
  inTable("moveTableRows", (w) => ({ rowIds: [rowOf(w, 1)], beforeRowId: rowOf(w, 0) })),
  inTable("moveTableRowsOut", (w) => ({ rowIds: [rowOf(w, 1)], direction: "down" })),
];
it.each(tracked)("brings all back when someone says no to a tracked %s", (_, op) => {
  const row = (...texts: string[]) =>
    `<w:tr>${texts.map((text) => `<w:tc><w:tcPr/><w:p>${runXml(text)}</w:p></w:tc>`).join("")}</w:tr>`;
  const grid = `<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>`;
  const { a, b, go, apart } = pair([
    "10 mg",
    `<w:tbl><w:tblPr/>${grid}${row("A1", "B1")}${row("A2", "B2")}</w:tbl>`,
    "End",
  ]);
  const before = a.texts;
  const done = a.op({ ...op(a), revision } as Parameters<TestWindow["op"]>[0]);
  go();
  expect(done).toBe(true);
  expect(revisions(b).length).toBeGreaterThan(0);
  decide(b, "reject");
  go();
  expect([revisions(a), b.why, b.told, apart()]).toEqual([[], [], [], []]);
  expect(a.texts.filter((text) => text !== "")).toEqual(before);
});

it("takes a suggested note away with all that others wrote in it, or not at all", () => {
  const { server, a, b, go, apart } = pair();
  const revision = { author: "Ada", date: "2026-12-24T12:00:00Z" };
  a.life({ op: "insertNote", noteKind: "footnote", paragraphId: a.place(0), offset: 1, revision });
  go();
  b.noteText(0, "n0");
  go();
  decide(a, "reject");
  go();
  const marks = elements(server.pkg, "footnoteReference").length;
  const notes = elements(server.pkg, "footnote").filter((each) => !valueOf(each, "type")).length;
  expect([marks, apart()]).toEqual([notes, []]);
});

it("takes a picture back with its file, and brings a deleted one back", async () => {
  const { server, a, go, apart } = pair();
  const ok = await a.picture(0);
  go();
  const state = () => {
    const files = [...server.pkg.partBytes.keys()].filter((name) => name.includes("media"));
    const types = [...server.pkg.contentTypes.overrides.keys()].filter((name) =>
      name.includes("media"),
    );
    return [elements(server.pkg, "drawing").length, files.length, types.length];
  };
  expect([ok, state()]).toEqual([true, [1, 1, 1]]);
  const step = (way: "undo" | "redo") => {
    expect(a.step(way)).toBe(true);
    go();
    return state();
  };
  expect([step("undo"), step("redo"), step("undo"), step("redo")]).toEqual([
    [0, 0, 0],
    [1, 1, 1],
    [0, 0, 0],
    [1, 1, 1],
  ]);
  a.store.deleteImage({ kind: "body" }, elements(a.pkg, "drawing")[0]!.id);
  a.window.flush();
  go();
  expect([state()[0], step("undo"), apart()]).toEqual([0, [1, 1, 1], []]);
});

it("takes everything of a header away that someone else made", () => {
  const { server, a, b, go, apart } = pair();
  a.header("default");
  go();
  b.unheader();
  go();
  expect(
    [...server.pkg.contentTypes.overrides.keys()].filter((name) => /header/u.test(name)),
  ).toEqual([]);
  expect(apart()).toEqual([]);
});

it("refuses a file with a prefix that stands for nothing", () => {
  const { server, a } = pair(["one", "two"]);
  const start = (by: string, id: string, attribute?: string): Change => {
    const [root, entry] = [`${by}~root`, `${by}~entry`];
    const put = (logicalId: string, localName: "comment" | "comments") =>
      ({
        kind: "putNode",
        descriptor: {
          logicalId,
          kind: localName,
          qname: { namespaceUri: WORD, localName, prefix: "w" },
        },
      }) as Effect;
    const bind = (prefix: string, uri: string) =>
      ({ kind: "setNamespaceBinding", logicalId: root, prefix, uri }) as Effect;
    const set = (localName: string, value: string, prefix = "w", namespaceUri = WORD) =>
      ({
        kind: "setAttribute",
        logicalId: entry,
        qname: { namespaceUri, localName, prefix },
        value,
      }) as Effect;
    const effects = [
      put(root, "comments"),
      bind("w", WORD),
      ...(attribute === undefined ? [] : [bind(attribute, "urn:other")]),
      put(entry, "comment"),
      set("id", id),
      ...(attribute === undefined ? [] : [set("more", "1", attribute, "urn:other")]),
      { kind: "splice", parent: root, after: null, gone: [], put: [entry] },
      { kind: "putXmlPart", name: "/word/comments.xml", rootLogicalId: root },
    ] as Effect[];
    return { id: `${by}:900`, by, turn: 1, seen: OPENING, effects };
  };
  const change = start(a.by, "1", "x");
  const unbound = change.effects.filter(
    (each) => !(each.kind === "setNamespaceBinding" && each.prefix === "x"),
  );
  expect(new WordTree(server.pkg).take({ ...change, effects: unbound })).toBe("x is not known");
  expect(new WordTree(server.pkg).take(change)).toBeNull();
});

it("tells everyone of a bookmark that moved along with its text", () => {
  const marked = `<w:p><w:bookmarkStart w:id="1" w:name="here"/>${runXml("10 mg")}<w:bookmarkEnd w:id="1"/></w:p>`;
  const { server, a, go, apart } = pair([marked, "B"]);
  expect(a.drag(0, 5, 1)).toBe(true);
  go();
  expect(a.texts).toEqual(["", "10 mgB"]);
  const saved = reopened(server.pkg);
  for (const mark of ["bookmarkStart", "bookmarkEnd"])
    expect(elements(saved, mark)).toHaveLength(1);
  expect(apart()).toEqual([]);
});

it("ties each UTC timestamp to its comment and removes it only with that comment", () => {
  // Some producers qualify the relationships with a prefix instead of a default namespace.
  const files = unzipSync(smallFile(["one", "two"]));
  const links = "word/_rels/document.xml.rels";
  files[links] = strToU8(
    strFromU8(files[links]!)
      .replaceAll("Relationship", "r:Relationship")
      .replace("xmlns=", "xmlns:r="),
  );
  const server = new TestServer(zipSync(files));
  const a = new TestWindow(server, "ada");
  a.comment(0, "first");
  a.comment(1, "second");
  a.sync();
  const pkg = reopened(server.pkg);
  for (const name of ["/word/commentsIds.xml", "/word/commentsExtensible.xml"])
    expect(server.pkg.parts.get(name)?.contentType).toBe(pkg.parts.get(name)!.contentType);
  const tree = new WordTree(pkg);
  const [root] = elements(pkg, "comments");
  const first = root!.children[0] as WordElement;
  const id = attributeOf(elements(first, "p")[0]!, "paraId")!;
  const entryFor = (name: string) =>
    elements(pkg, name).find((entry) => attributeOf(entry, "paraId") === id)!;
  const mapping = entryFor("commentId");
  expect(elements(pkg, "commentId")).toHaveLength(2);
  const durable = attributeOf(mapping, "durableId");
  expect(durable).toMatch(/^[0-7][0-9A-F]{7}$/u);
  const dates = elements(pkg, "commentExtensible");
  expect(dates).toHaveLength(2);
  const date = dates.find((each) => attributeOf(each, "durableId") === durable)!;
  expect(attributeOf(date, "dateUtc")).toBe(REVISION.date);
  const take = (effects: ReadonlyArray<Effect>) => {
    const { open, make } = tree.plan(effects, true);
    make();
    return [...open];
  };
  let open = take([{ kind: "splice", parent: root!.id, after: null, gone: [first.id], put: [] }]);
  const gone: string[] = [];
  for (let more; (more = leftovers(open, tree)).length > 0; open = take(more))
    gone.push(...more.flatMap((each) => (each.kind === "splice" ? each.gone : [])));
  expect(open).toEqual([]);
  expect(gone.slice(-3)).toEqual([entryFor("commentEx").id, mapping.id, date.id]);
  expect(elements(tree.pkg, "commentExtensible")).toEqual(dates.filter((each) => each !== date));
});

it.each(["with", "without"])("dates a new reply to a Word comment %s a UTC record", (mode) => {
  const { server, a, go } = pair();
  a.comment(0, "first");
  go();
  // Word for Mac wrote local wall time with a Z suffix and true UTC in a separate part.
  const files = unzipSync(writeOoxmlPackage(server.pkg));
  const local = "2026-12-24T13:58:00Z";
  const utc = "2026-12-24T11:58:00Z";
  const comments = "word/comments.xml";
  const ids = "word/commentsIds.xml";
  const dates = "word/commentsExtensible.xml";
  files[comments] = strToU8(strFromU8(files[comments]!).replace(REVISION.date, local));
  let xml = strFromU8(files[dates]!).replace(REVISION.date, utc);
  if (mode === "without") {
    // With no matching row the original wall time is ambiguous. Don't guess the offset.
    files[ids] = strToU8(strFromU8(files[ids]!).replace(/<w16cid:commentId [^>]*\/>/u, ""));
    xml = xml.replace(/<w16cex:commentExtensible [^>]*\/>/u, "");
  }
  files[dates] = strToU8(xml.replace("</w16cex:commentsExtensible>", "<w16cex:extLst/>$&"));
  const returned = new TestServer(zipSync(files));
  const b = new TestWindow(returned, "ben");
  const parent = attributeOf(elements(returned.pkg, "comment")[0]!, "id")!;
  expect(b.comment(0, "second", parent)).toBe(true);
  b.sync();
  const saved = reopened(returned.pkg);
  const [first, reply] = elements(saved, "comment");
  expect(attributeOf(first!, "date")).toBe(local);
  const times = elements(saved, "commentExtensible");
  expect(times.map((row) => attributeOf(row, "dateUtc"))).toEqual(
    mode === "with" ? [utc, REVISION.date] : [REVISION.date],
  );
  expect(elements(saved, "commentsExtensible")[0]!.children.at(-1)).toMatchObject({
    localName: "extLst",
  });
  const paragraph = attributeOf(elements(reply!, "p").at(-1)!, "paraId");
  const rows = elements(saved, "commentId");
  expect(rows).toHaveLength(times.length);
  const row = rows.find((e) => attributeOf(e, "paraId") === paragraph);
  expect(attributeOf(row!, "durableId")).toBe(attributeOf(times.at(-1)!, "durableId"));
});

it("brings a header back whole", () => {
  const { server, a, go, apart } = pair();
  a.header("default");
  a.headerText("h0");
  go();
  a.unheader();
  go();
  expect(elements(server.pkg, "hdr")).toEqual([]);
  expect(a.step("undo")).toBe(true);
  go();
  const file = reopened(server.pkg);
  const id = valueOf(elements(file, "headerReference")[0]!, "id");
  expect(file.relationships.get(file.mainDocumentPart)!.some((link) => link.id === id)).toBe(true);
  expect(elements(file, "hdr").map(lettersIn)).toEqual(["h0"]);
  expect(apart()).toEqual([]);
});

it("settles nothing when a suggestion is made around marks and notes, or on a move", () => {
  const range = `<w:commentRangeStart w:id="1"/>${runXml("noted")}<w:commentRangeEnd w:id="1"/>`;
  const field = citationXml("5");
  const { a, go } = pair([
    `<w:p>${runXml("First ")}${range}${field}${runXml(" end 10")}</w:p>`,
    `<w:p><w:moveFrom w:id="9" w:author="E">${runXml("moved 10")}</w:moveFrom></w:p>`,
  ]);
  const text = lettersIn(a.pkg.parts.get(a.pkg.mainDocumentPart)!.root as never);
  a.op({ op: "deleteText", paragraphId: a.place(0), start: 0, end: 15, revision: REVISION });
  a.type(1, "3", 7);
  go();
  const now = lettersIn(a.pkg.parts.get(a.pkg.mainDocumentPart)!.root as never);
  expect(now.replace("3", "")).toBe(text);
});

it("refuses a kind of change it does not know", () => {
  const { server, a } = pair();
  const effects = [{ kind: "paint", logicalId: a.place(0) } as unknown as Effect];
  a.take();
  const change = { id: `${a.by}:1`, by: a.by, turn: a.turn!, seen: OPENING, effects };
  expect(server.room.submit(change)?.why).toMatch(/paint/u);
});

it("keeps tabs, line breaks and citations in a draft", () => {
  const between = `<w:r><w:tab/></w:r>${runXml("20")}<w:r><w:br/></w:r>${citationXml("5")}`;
  const { a, b, go } = pair([`<w:p>${runXml("10")}${between}</w:p>`]);
  a.type(0, "A");
  b.without(() => b.type(0, "B"));
  go();
  expect(b.drafts).toEqual(["B10\t20\n{5}"]);
  expect(elements(b.window.drafts[0]!.content, "instrText")).toHaveLength(1);
});

it("takes back a setting that was all a step did, and says when a step did nothing", () => {
  const { server, a, go } = pair();
  a.type(1, "earlier ");
  a.life({ op: "setAutoHyphenation", on: true });
  go();
  expect(elements(server.pkg, "autoHyphenation")).toHaveLength(1);
  expect(a.step("undo")).toBe(true);
  go();
  expect(elements(server.pkg, "autoHyphenation")).toHaveLength(0);
  expect([a.step("undo"), a.texts[1]]).toEqual([true, "B"]);
  expect(a.step("undo")).toBe(false);
});

it("takes a note's mark away with it, also in a text box", () => {
  const inside = `<w:txbxContent><w:p>${runXml("Box text")}</w:p></w:txbxContent>`;
  const box = `<v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>${inside}</v:textbox></v:shape>`;
  const { a, b, go, apart } = pair(["One", `<w:p><w:r><w:pict>${box}</w:pict></w:r></w:p>`]);
  const at = a.texts.indexOf("Box text");
  a.footnote(at, 3);
  go();
  expect(elements(b.pkg, "footnoteReference")).toHaveLength(1);
  const noteId = Number(valueOf(elements(b.pkg, "footnoteReference")[0]!, "id"));
  b.life({ op: "deleteNote", noteKind: "footnote", noteId });
  go();
  expect([elements(a.pkg, "footnoteReference"), a.texts[at]]).toEqual([[], "Box text"]);
  a.footnote(at, 3);
  go();
  const notes = () =>
    elements(a.pkg, "footnote").filter((note) => valueOf(note, "type") === undefined);
  expect(notes()).toHaveLength(1);
  b.erase(at, 0, 8);
  go();
  expect([notes(), apart()]).toEqual([[], []]);
});

it("keeps what someone wrote with an edit that cannot be made here", () => {
  const { a, b, go, apart } = pair(["10 mg"]);
  const paragraphId = a.place(0);
  a.op([
    { op: "insertText", paragraphId, text: "777", offset: 0 },
    { op: "setListNumbering", paragraphId, numId: "999", level: 0 },
  ]);
  expect([a.texts, a.drafts]).toEqual([["10 mg"], ["77710 mg"]]);
  a.type(0, "X");
  go();
  expect([b.texts, apart()]).toEqual([["X10 mg"], []]);
});

it("lets someone say no to a deletion of a field that never led anywhere", () => {
  const code = `<w:r><w:instrText xml:space="preserve"> REF nowhere </w:instrText></w:r>`;
  const { a, b, go, apart } = pair([
    `<w:p>${field("begin")}${code}${field("separate")}${runXml("7")}${field("end")}</w:p>`,
    "End",
  ]);
  const paragraphId = a.place(0);
  a.op({ op: "deleteText", paragraphId, start: 0, end: a.texts[0]!.length, revision: REVISION });
  go();
  decide(b, "reject");
  go();
  expect([b.told, revisions(a), apart()]).toEqual([[], [], []]);
});

it("gives two windows numbers that never meet, and refuses a window that was not named", () => {
  const { server, a, b, go, apart } = pair(["one", "two", "three", "four", "five", "six"]);
  for (const [each, at] of [
    [a, 0],
    [b, 3],
  ] as const) {
    each.footnote(at, 1);
    each.comment(at + 1, `from ${each.by}`);
    each.list(at + 2, at === 0 ? "bullet" : "ordered");
  }
  go();
  expect([a.told, b.told, a.why, b.why, apart()]).toEqual([[], [], [], [], []]);
  const numbers = (name: string, by: string) =>
    elements(server.pkg, name).map((e) => valueOf(e, by));
  for (const all of [
    numbers("footnoteReference", "id"),
    numbers("comment", "id"),
    numbers("num", "numId"),
  ])
    expect(new Set(all).size).toBe(2);

  // A previously opened window owns this series. A different name must still be refused.
  const [opened, twin] = ["twin.1298", "twin.2004"] as const;
  expect(seriesOf(twin)).toBe(seriesOf(opened));
  server.room.replay([{ opened }]);
  const other = new TestWindow(server, "", undefined, twin);
  other.type(1, "x");
  other.push();
  other.pull();
  expect(other.why).toEqual([`${twin} was not named here`]);
});
