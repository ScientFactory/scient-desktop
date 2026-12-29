import { planRevisionBatch, reviewItemKey, revisionItemsOf } from "@docx-editor.dev/core/store";
import { expect, it } from "vite-plus/test";

import { AgentDesk } from "../agentDesk.ts";
import { OfficeDocument } from "../officeDocument.ts";
import { runXml, smallFile } from "../testPeers.ts";
import { differences } from "../word/compare.ts";
import type { WordPackage } from "../word/tree.ts";
import { pair, reopened, REVISION, type TestWindow } from "./testRoom.ts";

const by = `w:id="5" w:author="Ada" w:date="${REVISION.date}"`;
const inserted = (text: string) => `<w:ins ${by}>${runXml(text)}</w:ins>`;
const deleted = (text: string) =>
  `<w:del ${by}><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
const part = (pkg: WordPackage) => pkg.parts.get(pkg.mainDocumentPart)!;
const cards = (pkg: WordPackage) => revisionItemsOf(part(pkg));
const decide = (w: TestWindow, at: number, action: "accept" | "reject") => {
  const key = reviewItemKey(cards(w.pkg)[at]!);
  const plan = planRevisionBatch(part(w.pkg), action, [key], undefined, {
    countRemaining: false,
    explicit: true,
  });
  expect(w.op(plan.ops)).toBe(true);
};

it.each(["accept", "reject"] as const)(
  "can %s either of two changes with the same number, author and date",
  (action) => {
    for (const mark of [inserted, deleted]) {
      for (const at of [0, 1]) {
        const { a, b, go, server, apart } = pair([
          `<w:p>${runXml("Alpha")}${mark(" first")}${runXml(".")}</w:p>`,
          `<w:p>${runXml("Beta")}${mark(" second")}${runXml(".")}</w:p>`,
        ]);
        const before = cards(a.pkg);
        expect(before.map(({ text }) => text)).toEqual([" first", " second"]);
        decide(a, at, action);
        go();
        const kept = (mark === inserted) === (action === "accept");
        const expected = ["Alpha first.", "Beta second."];
        if (!kept) expected[at] = at === 0 ? "Alpha." : "Beta.";
        expect([a.texts, b.texts, apart(), a.why, a.told]).toEqual([
          expected,
          expected,
          [],
          [],
          [],
        ]);
        const saved = reopened(server.pkg);
        expect(differences(server.pkg, saved)).toEqual([]);
        expect(cards(saved).map(({ text }) => text)).toEqual([before[1 - at]!.text]);
        expect(a.step("undo")).toBe(true);
        go();
        expect(cards(server.pkg)).toEqual(before);
        expect(cards(reopened(server.pkg)).map(({ address }) => address.id)).toEqual(["5", "5"]);
      }
    }
  },
);

it("separates changes in one paragraph while keeping adjacent fragments together", () => {
  const { a, go, server } = pair([
    `<w:p>${inserted("one")}${inserted(" two")}${runXml(" and ")}${inserted("three")}</w:p>`,
  ]);
  expect(cards(a.pkg).map(({ text }) => text)).toEqual(["one two", "three"]);
  decide(a, 0, "reject");
  go();
  expect(a.texts).toEqual([" and three"]);
  expect(cards(reopened(server.pkg)).map(({ text }) => text)).toEqual(["three"]);
});

it("keeps text joined by a tracked paragraph break as one decision", () => {
  const mark = `<w:pPr><w:rPr><w:ins ${by}/></w:rPr></w:pPr>`;
  const { a, go, server } = pair([
    `<w:p>${mark}${runXml("A")}${inserted("one")}</w:p>`,
    `<w:p>${inserted("two")}${runXml("B")}</w:p>`,
  ]);
  expect(cards(a.pkg).map(({ text }) => text)).toEqual(["one\ntwo"]);
  decide(a, 0, "reject");
  go();
  expect(a.texts).toEqual(["AB"]);
  expect(cards(reopened(server.pkg))).toEqual([]);
});

it("keeps a tracked group of rows and their text together", () => {
  const row = (text: string) =>
    `<w:tr><w:trPr><w:ins ${by}/></w:trPr><w:tc><w:tcPr/><w:p>${inserted(text)}</w:p></w:tc></w:tr>`;
  const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${row("one")}${row("two")}</w:tbl>`;
  const { a, go, server } = pair([table, "End"]);
  expect(cards(a.pkg).map(({ text }) => text)).toEqual(["one\ntwo"]);
  decide(a, 0, "accept");
  go();
  expect(a.texts).toEqual(["one", "two", "End"]);
  expect(cards(reopened(server.pkg))).toEqual([]);
});

it("lets an agent decide only the occurrence it read when the words also match", async () => {
  const line = `<w:p>${inserted("same")}</w:p>`;
  const doc = new OfficeDocument(smallFile([line, line]));
  const [first, second] = doc.read();
  const desk = new AgentDesk("agent:1");
  desk.read([second!], doc.read());
  const review = desk.edit(
    [
      {
        op: "review",
        paragraph: second!.id,
        revision: second!.revisions[0]!.id,
        decision: "reject",
      },
    ],
    { author: "Scient agent" },
  );
  await review.run(doc, "d");
  expect(doc.read()[0]!.revisions).toEqual(first!.revisions);
  expect(doc.read()[1]!.text).toBe("");
  expect(doc.save().faults).toEqual([]);
});

it.each([2, 13])(
  "typing inside a change at %i leaves the other change with that number open",
  (offset) => {
    for (const mark of [inserted, deleted]) {
      const { a, go, server, apart } = pair([
        `<w:p>${mark("first")}${runXml(" and ")}${mark("second")}</w:p>`,
      ]);
      a.type(0, "X", offset);
      go();
      const expected = offset === 2 ? "second" : "first";
      expect(cards(reopened(server.pkg)).map(({ text }) => text)).toEqual([expected]);
      expect(apart()).toEqual([]);
      expect(a.step("undo")).toBe(true);
      go();
      expect(cards(server.pkg).map(({ text }) => text)).toEqual(["first", "second"]);
    }
  },
);
