import { expect, it } from "vite-plus/test";

import { AgentDesk } from "./agentDesk.ts";
import { canReplaceSelection } from "./agentEdits.ts";
import { OfficeDocument, type WordParagraph } from "./officeDocument.ts";
import { all, together } from "./testDocument.ts";
import { citationXml, runXml, smallFile, wordFile } from "./testPeers.ts";

const select = (p: WordParagraph, offset: number, text: string) => ({
  from: { paragraph: p.id, offset },
  to: { paragraph: p.id, offset: offset + text.length },
  model: [p.offsets[offset]!, p.offsets[offset + text.length - 1]! + 1] as const,
  text,
});

it("uses UTF-16 offsets even for an overlapping match, with one undo in both editors", async () => {
  const original = "🧪 מדד aaa סוף";
  const { shared, document, everywhere } = together([original, "End"]);
  const desk = new AgentDesk("agent:1");
  const target = select(document.read()[0]!, original.lastIndexOf("aa"), "aa");
  // The same two letters one position earlier make an exact but wrong match.
  const other = select(document.read()[0]!, original.indexOf("aa"), "aa");
  expect(canReplaceSelection(document.read()[0]!, { ...other, model: target.model })).toBe(false);
  const request = desk.replaceSelection("handle", " 9 ", () => target);
  const answer = request.run(document, "d");
  shared.go();
  const { edit } = await answer;
  request.leave();
  expect(everywhere()).toEqual(all("🧪 מדד a 9  סוף|End"));
  const undo = desk.undo(edit!);
  const undone = undo.run(document, "d");
  shared.go();
  await undone;
  undo.leave();
  expect(everywhere()).toEqual(all(original + "|End"));
});

it("refuses an inexact range, partial value, field, pending suggestion or header", async () => {
  const document = new OfficeDocument(
    wordFile([
      "🧪 Dose 100 mg",
      `<w:p>${citationXml("(Cohen 2024)")}</w:p>`,
      `<w:p><w:ins w:id="9" w:author="Ada">${runXml("proposed")}</w:ins></w:p>`,
    ]),
  );
  const before = document.read();
  const [p, field, suggestion] = before;
  const header = before.find(({ story }) => story.endsWith("header1.xml"))!;
  const desk = new AgentDesk("agent:1");
  const targets = [
    select(p!, 0, "Dose"),
    select(p!, 0, "🧪".slice(0, 1)),
    select(p!, p!.text.indexOf("100"), "10"),
    select(field!, field!.text.indexOf("Cohen"), "Cohen"),
    select(suggestion!, 0, "proposed"),
    select(header, 0, header.text),
  ];
  for (const target of targets) {
    const paragraph = before.find(({ id }) => id === target.from.paragraph)!;
    expect(canReplaceSelection(paragraph, target)).toBe(false);
    const request = desk.replaceSelection("handle", "replacement", () => target);
    await expect(request.run(document, "d")).rejects.toThrow(/cannot be replaced/u);
    request.leave();
  }
  expect(document.read()).toEqual(before);
  expect(document.isSameSince(0)).toBe(true);
  document.destroy();
});

it("tracks an edit after an insertion even when another author struck part of it", async () => {
  const imported =
    '<w:ins w:id="5" w:author="Ben">' +
    runXml("about ") +
    '<w:del w:id="6" w:author="Ada"><w:r><w:delText>roughly</w:delText></w:r></w:del></w:ins>';
  const { document, shared, everywhere } = together([
    `<w:p>${runXml("Take ")}${imported}${runXml("10 mg daily")}</w:p>`,
  ]);
  const rows = document.read();
  const p = rows[0]!;
  const desk = new AgentDesk("agent:1");
  desk.read(rows, rows);
  const request = desk.edit([{ op: "replace", paragraph: p.id, old: "mg", new: "ml" }], {
    author: "Scient",
    suggest: true,
  });
  const answer = request.run(document, "d");
  shared.go();
  await answer;
  request.leave();
  // The two editors show all markup. The agent reads the proposed text.
  const markup = "Take about roughly10 mgml daily";
  expect(everywhere()).toEqual({ ...all("Take about 10 ml daily"), ada: markup, ben: markup });
  const [next] = document.read();
  expect(next!.revisions).toMatchObject([
    ...p.revisions,
    { author: "Scient", kind: "replace", original: "mg", proposed: "ml" },
  ]);
  expect(canReplaceSelection(p, select(p, p.text.indexOf("mg"), "mg"))).toBe(true);
  expect(canReplaceSelection(p, select(p, p.text.indexOf("about"), "about"))).toBe(false);
  document.destroy();
});

it("discards a proposed edit that would change the wrong duplicate before publication", async () => {
  const document = new OfficeDocument(smallFile(["118 and 118"]));
  const paragraph = document.read()[0]!.id;
  const wrong = document.command("agent:1", (editor) =>
    editor.edit([{ op: "replace", paragraph, start: 0, end: 3, text: "126" }], {
      author: "Scient agent",
      expectedText: { paragraph, text: "118 and 126" },
    }),
  );
  await expect(wrong).rejects.toThrow(/Nothing was changed/u);
  expect(document.isSameSince(0)).toBe(true);
  expect(document.read()[0]!.text).toBe("118 and 118");
  document.destroy();
});
