import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { expect, it } from "vite-plus/test";
import { AgentDesk } from "./agentDesk.ts";
import type { OfficeAgentEdit } from "./agentEdits.ts";
import { OfficeDocument, readWord } from "./officeDocument.ts";
import { smallFile, runXml, partOf } from "./testPeers.ts";

// Keep Word's distinct IDs, display names and outline levels without the full manuscript.
function withHeadings(body: string[]) {
  const parts = unzipSync(smallFile(body));
  const styles = [1, 2].map(
    (level) =>
      `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr></w:style>`,
  );
  const xml = strFromU8(parts["word/styles.xml"]!);
  parts["word/styles.xml"] = strToU8(xml.replace("</w:styles>", `${styles.join("")}</w:styles>`));
  return zipSync(parts);
}

function room(file: Uint8Array) {
  const doc = new OfficeDocument(file);
  const read = (name: string) => {
    const desk = new AgentDesk(name);
    const current = doc.read();
    desk.read(current, current);
    return desk;
  };
  const agent = read("agent:1");
  const edit = async (edits: OfficeAgentEdit[], desk = agent, suggest = false) => {
    const call = desk.edit(edits, { author: "Scient agent", suggest });
    try {
      return await call.run(doc, "d");
    } finally {
      call.leave();
    }
  };
  const reopened = () => {
    const saved = doc.save();
    expect(saved.faults).toEqual([]);
    return readWord(saved.bytes);
  };
  return { doc, agent, read, edit, reopened, paragraph: doc.read()[0]!.id };
}

it("targets a repeated quote and rejects a stale thread after another agent replies", async () => {
  const { doc, edit, reopened, paragraph, read } = room(smallFile(["אב x x"]));
  await edit([{ op: "comment", paragraph, text: "x", comment: "Please check", occurrence: 2 }]);
  const root = doc.read()[0]!.comments?.[0];
  expect(root).toMatchObject({
    author: "Scient agent",
    start: 5,
    end: 6,
    text: "Please check",
    resolved: false,
  });
  const commentId = root!.id;
  const stale = read("agent:2");
  await edit([{ op: "replyComment", paragraph, commentId, text: "Checked" }]);
  const resolve = { op: "resolveComment" as const, paragraph, commentId, resolved: true };
  await expect(edit([resolve], stale)).rejects.toThrow(/changed since/u);
  await edit([resolve]);
  expect(reopened()[0]!.comments).toMatchObject([
    { id: commentId, resolved: true },
    { parentId: commentId, text: "Checked", resolved: true },
  ]);
  await edit([{ ...resolve, resolved: false }]);
  expect(reopened()[0]!.comments?.[0]?.resolved).toBe(false);
});

it.each(["before", "after"] as const)(
  "writes paragraphs and a native table %s the anchor and edits one cell",
  async (at) => {
    const { edit, paragraph, reopened } = room(smallFile(["Anchor", "End"]));
    await edit([
      {
        op: "insertBlocks",
        paragraph,
        at,
        blocks: [
          { kind: "paragraph", text: "Intro" },
          {
            kind: "table",
            rows: [
              ["Demo", "Sample"],
              ["א", "א"],
            ],
          },
          { kind: "paragraph", text: "Caption" },
        ],
      },
    ]);
    const paragraphs = reopened();
    const blocks = ["Intro", "Demo", "Sample", "א", "א", "Caption"];
    expect(paragraphs.map((p) => p.text)).toEqual(
      at === "before" ? [...blocks, "Anchor", "End"] : ["Anchor", ...blocks, "End"],
    );
    const cells = paragraphs.filter((p) => p.cell);
    expect(cells[3]?.cell).toEqual({ table: cells[0]!.id, row: 2, column: 2, columnSpan: 1 });
    await edit([{ op: "replace", paragraph: cells[3]!.id, old: "א", new: "ב" }]);
    expect(
      reopened()
        .filter((p) => p.cell)
        .map((p) => p.text),
    ).toEqual(["Demo", "Sample", "א", "ב"]);
  },
);

it("keeps section IDs across an edit, recognizes outline levels and grid spans", async () => {
  const { paragraph, edit, reopened } = room(
    smallFile([
      '<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr>' + runXml("Title") + "</w:p>",
      '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>',
    ]),
  );
  await edit([{ op: "replace", paragraph, old: "Title", new: "Methods" }]);
  const [title, first, other] = reopened();
  expect(title).toMatchObject({ headingLevel: 2, section: paragraph });
  expect(first).toMatchObject({ section: paragraph, cell: { column: 1, columnSpan: 2 } });
  expect(other).toMatchObject({ section: paragraph, cell: { column: 3, columnSpan: 1 } });
});

it("undoes a structured batch as a unit and rejects a ragged grid without writing", async () => {
  const { paragraph, agent, doc, edit, reopened } = room(smallFile(["Root"]));
  const at = "after";
  const intro = { kind: "paragraph" as const, text: "Intro" };
  await expect(
    edit([
      {
        op: "insertBlocks",
        paragraph,
        at,
        blocks: [intro, { kind: "table", rows: [["X", "Y"], ["Z"]] }],
      },
    ]),
  ).rejects.toThrow(/rectangular/u);
  expect(reopened().map((p) => p.text)).toEqual(["Root"]);
  const made = await edit([
    { op: "insertBlocks", paragraph, at, blocks: [intro, { kind: "table", rows: [["X", "Y"]] }] },
  ]);
  // A terminal Word table has a trailing paragraph for the caret.
  expect(reopened().map((p) => p.text)).toEqual(["Root", "Intro", "X", "Y", ""]);
  const undo = agent.undo(made.edit!);
  try {
    await undo.run(doc, "d");
  } finally {
    undo.leave();
  }
  expect(reopened().map((p) => p.text)).toEqual(["Root"]);
});

it("refuses an absent occurrence or a partial number and edits two distinct matches", async () => {
  const { paragraph, edit, reopened } = room(smallFile(["test 10 test 100"]));
  const change = { op: "replace" as const, paragraph, old: "test", new: "a" };
  await expect(edit([{ ...change, occurrence: 3 }])).rejects.toThrow(/now reads/u);
  await expect(edit([{ ...change, old: "10", occurrence: 2 }])).rejects.toThrow(/part of 100/u);
  await edit([
    { ...change, occurrence: 1 },
    { ...change, new: "b", occurrence: 2 },
  ]);
  expect(reopened()[0]?.text).toEqual("a 10 b 100");
});

it("rejects nested and suggested tables without applying a partial edit", async () => {
  const { paragraph, edit, reopened } = room(smallFile(["Root", "End"]));
  const request = {
    op: "insertBlocks" as const,
    paragraph,
    at: "after" as const,
    blocks: [{ kind: "table" as const, rows: [["X"]] }],
  };
  await expect(edit([request], undefined, true)).rejects.toThrow(/without suggest/u);
  await edit([request]);
  const cell = reopened()[1]!;
  await expect(edit([{ ...request, paragraph: cell.id }])).rejects.toThrow(/outside other tables/u);
  expect(reopened().map((p) => p.text)).toEqual(["Root", "X", "End"]);
});

it("addresses the same repeated substring independently in formatting and review", async () => {
  const { edit, paragraph, doc, reopened } = room(smallFile(["word word word"]));
  await edit([
    { op: "format", paragraph, text: "word", occurrence: 2, bold: true },
    { op: "comment", paragraph, text: "word", occurrence: 3, comment: "A" },
  ]);
  expect(reopened()[0]!.comments?.[0]).toMatchObject({ start: 10, end: 14 });
  expect(partOf(doc.save().bytes)).toMatch(
    /word .+?<w:b[^>]*\/>.*?>word<.+?commentRangeStart.+?>word</su,
  );
});

it("preserves styles and order around inserted headings and an existing title", async () => {
  const { edit, paragraph, reopened } = room(withHeadings(["Title", "Body"]));
  await edit([{ op: "setStyle", paragraph, style: "Heading2" }]);
  await edit([
    {
      op: "insertBlocks",
      at: "before",
      paragraph,
      blocks: [
        { kind: "paragraph", text: "Summary", style: "Heading1" },
        { kind: "paragraph", text: "Alpha", style: "Normal" },
        { kind: "paragraph", text: "Beta", style: "Normal" },
      ],
    },
  ]);
  const paragraphs = reopened();
  expect(paragraphs.map((p) => p.text)).toEqual(["Summary", "Alpha", "Beta", "Title", "Body"]);
  expect(paragraphs.map((p) => p.headingLevel)).toEqual([1, undefined, undefined, 2, undefined]);
  expect(paragraphs[3]?.id).toBe(paragraph);
});

it("styles an entire batch and keeps both sides of an anchor in order", async () => {
  const { edit, paragraph, reopened } = room(withHeadings(["Title", "Body"]));
  const made = await edit([
    { op: "insert", before: paragraph, text: ["One", "Two", "Three"], style: "Heading1" },
    { op: "insert", after: paragraph, text: ["Four", "Five"], style: "Heading2" },
  ]);
  const paragraphs = reopened();
  expect(paragraphs[3]?.id).toBe(paragraph);
  expect(made.changed.some((p) => p.id === paragraph)).toBe(false);
  expect(paragraphs.map((p) => p.text)).toEqual([
    "One",
    "Two",
    "Three",
    "Title",
    "Four",
    "Five",
    "Body",
  ]);
  expect(paragraphs.map((p) => p.headingLevel)).toEqual([1, 1, 1, undefined, 2, 2, undefined]);
});

it("returns only the changed heading while guarding stale section targets", async () => {
  const { paragraph, edit, doc, agent, reopened } = room(
    withHeadings(["Title", ...Array.from({ length: 300 }, (_, i) => String(i))]),
  );
  const second = doc.read()[1]!.id;
  const result = await edit([{ op: "setStyle", paragraph, style: "Heading1" }]);
  expect(result.changed.map((p) => p.id)).toEqual([paragraph]);
  expect(reopened()[0]).toMatchObject({ id: paragraph, headingLevel: 1 });
  await expect(edit([{ op: "delete", paragraph: second }])).rejects.toThrow(/changed since/);
  const undo = agent.undo(result.edit!);
  try {
    expect((await undo.run(doc, "d")).changed.map((p) => p.id)).toEqual([paragraph]);
  } finally {
    undo.leave();
  }
});
