import { expect, it } from "vite-plus/test";
import { AgentDesk, type AgentCall } from "./agentDesk.ts";
import type { OfficeAgentEdit } from "./agentEdits.ts";
import { OfficeDocument, readWord } from "./officeDocument.ts";
import { all, together } from "./testDocument.ts";
import { runXml, citationXml, partOf } from "./testPeers.ts";

function room(first = "Anchor") {
  const { shared, document, ada, ben, everywhere } = together([first, "End"]);
  const paragraph = document.read()[0]!.id;
  const agent = new AgentDesk("agent:1");
  agent.read(document.read(), document.read());
  const run = async (call: AgentCall) => {
    try {
      const done = call.run(document, "d");
      shared.go();
      return await done;
    } finally {
      call.leave();
    }
  };
  const edit = (edits: OfficeAgentEdit[], suggest = false) =>
    run(agent.edit(edits, { author: "Scient", suggest }));
  const verify = (words: string, portText = words) => {
    expect(everywhere()).toEqual({
      ...all(words),
      ada: portText,
      ben: portText,
    });
    const saved = document.save();
    const restart = new OfficeDocument(document.opening, document.record.log);
    try {
      const ids = document.read().map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(readWord(saved.bytes).map((p) => p.id)).toEqual(ids);
      expect(restart.read().map((p) => p.id)).toEqual(ids);
      for (const peer of [ada, ben])
        expect(peer.port.paragraphs().map((p) => p.paragraphId)).toEqual(ids);
    } finally {
      restart.destroy();
    }
    return readWord(saved.bytes);
  };
  return { paragraph, document, edit, verify, undo: (id: string) => run(agent.undo(id)) };
}
it("keeps the same anchor for the next agent command and after undo", async () => {
  const { paragraph, edit, verify, undo } = room();
  await edit([{ op: "insert", before: paragraph, text: ["First", "Second"] }]);
  expect(verify("First|Second|Anchor|End")[2]!.id).toBe(paragraph);
  const changed = await edit([{ op: "insert", after: paragraph, text: ["Third"] }]);
  verify("First|Second|Anchor|Third|End");
  await undo(changed.edit!);
  expect(verify("First|Second|Anchor|End")[2]!.id).toBe(paragraph);
});
it("distinguishes an identical inserted block when deleting by original ID", async () => {
  const { paragraph, edit, verify } = room();
  await edit([
    {
      op: "insertBlocks",
      at: "before",
      paragraph,
      blocks: [
        { kind: "paragraph", text: "Anchor" },
        { kind: "table", rows: [["A"]] },
      ],
    },
  ]);
  const [first, , original] = verify("Anchor|A|Anchor|End");
  expect(first!.id).not.toBe(paragraph);
  expect(original!.id).toBe(paragraph);
  await edit([{ op: "delete", paragraph }]);
  expect(verify("Anchor|A|End")[0]!.id).toBe(first!.id);
});
it("keeps a full-range thread anchored to the original text following a split", async () => {
  const { paragraph, edit, verify } = room();
  await edit([{ op: "comment", paragraph, text: "Anchor", comment: "Check" }]);
  const id = verify("Anchor|End")[0]!.comments![0]!.id;
  await edit([{ op: "insert", before: paragraph, text: ["First"] }]);

  const [first, original] = verify("First|Anchor|End");
  expect(first!.comments).toBeUndefined();
  expect(original).toMatchObject({ id: paragraph, comments: [{ id, start: 0, end: 6 }] });
  await edit([{ op: "replyComment", paragraph, commentId: id, text: "Checked" }]);
  expect(verify("First|Anchor|End")[1]?.comments?.[1]?.parentId).toBe(id);
});
it("keeps imported citation content on the original paragraph", async () => {
  const { paragraph, edit, verify, document } = room(
    "<w:p>" + runXml("Study ") + citationXml("Ref") + "</w:p>",
  );
  const text = document.read()[0]!.text;
  await edit([{ op: "insert", before: paragraph, text: ["New"] }]);
  // The collaboration port counts the whole citation as one object.
  expect(verify("New|" + text + "|End", "New|Study \uFFFC|End")[1]?.id).toBe(paragraph);
  expect(partOf(document.save().bytes)).toContain("ZOTERO_ITEM");
});
it("keeps tracked insertions separate from the original and undoes them as a unit", async () => {
  const { paragraph, edit, verify, undo } = room();
  const insert = await edit([{ op: "insert", before: paragraph, text: ["New"] }], true);
  const [added, original] = verify("New|Anchor|End");
  expect(added!.revisions.length).toBeGreaterThan(0);
  expect(original!.id).toBe(paragraph);
  await undo(insert.edit!);
  expect(verify("Anchor|End")[0]?.id).toBe(paragraph);
});

it("keeps several original IDs and their bookmarks in one command", async () => {
  const { paragraph, document, edit, verify } = room(
    '<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:bookmarkStart w:id="3" w:name="source"/>' +
      runXml("Anchor") +
      '<w:bookmarkEnd w:id="3"/></w:p>',
  );
  const second = document.read()[1]!.id;
  await edit([
    { op: "insert", before: paragraph, text: ["One", "Two"] },
    { op: "insert", before: second, text: ["Three"] },
  ]);
  const result = verify("One|Two|Anchor|Three|End");
  expect(result[2]!.id).toBe(paragraph);
  expect(result[4]!.id).toBe(second);
  const anchor = partOf(document.save().bytes).split("</w:p>")[2]!;
  expect(anchor).toMatch(/pPr>.*bookmarkStart.*Anchor.*bookmarkEnd/su);
});
it("does not leave an old ID on a new paragraph in a combined insert and delete", async () => {
  const { paragraph, edit, verify } = room();
  await edit([
    { op: "insert", before: paragraph, text: ["Replacement"] },
    { op: "delete", paragraph },
  ]);
  expect(verify("Replacement|End")[0]!.id).not.toBe(paragraph);
});
it("can insert at an empty paragraph without giving its ID to new text", async () => {
  const { paragraph, edit, verify } = room("");
  await edit([{ op: "insert", before: paragraph, text: ["Title"] }]);
  expect(verify("Title||End")[1]?.id).toBe(paragraph);
});
it("does not move a leading citation into the new paragraph", async () => {
  const { paragraph, document, edit, verify } = room(
    "<w:p>" + citationXml("Ref") + runXml(" anchor") + "</w:p>",
  );
  const text = document.read()[0]!.text;
  await edit([{ op: "insert", before: paragraph, text: ["New"] }]);
  expect(verify("New|" + text + "|End", "New|\uFFFC anchor|End")[1]?.id).toBe(paragraph);
  const xml = partOf(document.save().bytes).split("</w:p>");
  expect(xml[0]).not.toContain("fldChar");
  expect(xml[1]).toContain("ZOTERO_ITEM");
});

it("leaves the anchor ID on the original paragraph after a table-only insertion", async () => {
  const { paragraph, edit, verify } = room();
  await edit([
    { op: "insertBlocks", paragraph, at: "before", blocks: [{ kind: "table", rows: [["Cell"]] }] },
  ]);
  expect(verify("Cell|Anchor|End")[1]?.id).toBe(paragraph);
});

it("follows the original words when changing their style in a later request", async () => {
  const { paragraph, edit, verify } = room(
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + runXml("Anchor") + "</w:p>",
  );
  await edit([{ op: "insert", before: paragraph, text: ["Intro"] }]);
  await edit([{ op: "setStyle", paragraph, style: "Normal" }]);
  const [added, original] = verify("Intro|Anchor|End");
  expect(added?.style).toBe("Heading1");
  expect(original).toMatchObject({ style: "Normal", id: paragraph });
});
