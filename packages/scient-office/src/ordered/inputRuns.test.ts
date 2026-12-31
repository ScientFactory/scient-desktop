import type { TreeDocOp } from "@docx-editor.dev/core/store";
import { expect, it } from "vite-plus/test";
import { smallFile } from "../testPeers.ts";
import { childNamed } from "../word/props.ts";
import { rememberInputRuns, withInputRuns } from "./inputRuns.ts";
import { elements, lettersIn, reopened, TestServer, TestWindow, valueOf } from "./testRoom.ts";

function edit(content = "", rtl = true) {
  const body = `<w:p>${rtl ? "<w:pPr><w:bidi/></w:pPr>" : ""}${content}</w:p>`;
  const server = new TestServer(smallFile([body]));
  const page = new TestWindow(server, "Ada");
  const paragraphId = page.place(0);
  function apply(...commands: TreeDocOp[]) {
    const ops = withInputRuns(commands, { kind: "body" }, page.pkg);
    expect(page.op(ops)).toBe(true);
    rememberInputRuns(ops, page.pkg);
    page.sync();
    expect(page.why).toEqual([]);
  }
  const type = (text: string, offset = page.texts[0]!.length) =>
    apply({ op: "insertText", paragraphId, offset, text });
  function saved() {
    const pieces: { rtl: boolean; text: string }[] = [];
    for (const run of elements(reopened(server.pkg), "r")) {
      const pr = childNamed(run, "rPr");
      const flag = pr && childNamed(pr, "rtl");
      const side = !!flag && valueOf(flag, "val") !== "0";
      const last = pieces.at(-1);
      if (last?.rtl === side) last.text += lettersIn(run);
      else pieces.push({ rtl: side, text: lettersIn(run) });
    }
    return pieces.map((p) => (p.rtl ? `<${p.text}>` : p.text)).join("");
  }
  return { paragraphId, type, apply, saved, page, server };
}

it.each([
  ["שלום hello world סוף.", "<שלום >hello world< סוף.>"],
  ["שָׁלוֹם (MRI scan) −3.4%!", "<שָׁלוֹם >(MRI scan) −3.4%<!>"],
  ["תוצאה: [QC-ID-007 (n=12)], 12.5% ± 3.2.", "<תוצאה: >[QC-ID-007 (n=12)], 12.5% ± 3.2<.>"],
  ["هذا اختبار English words ثم العربية.", "<هذا اختبار >English words< ثم العربية.>"],
])("saves the same directional runs for pasted and typed %s", (text, expected) => {
  for (const chunks of [[text], Array.from(text)]) {
    const doc = edit();
    for (const chunk of chunks) doc.type(chunk);
    expect(doc.saved()).toBe(expected);
  }
});

it("keeps combining marks, punctuation and paired brackets in a left-to-right paragraph", () => {
  const doc = edit("", false);
  doc.type("Results (שָׁלוֹם עולם), 42!");
  expect(doc.saved()).toBe("Results <(שָׁלוֹם עולם)>, 42!");
});

it("changes only new punctuation when a bracket is closed, deleted, undone or replaced", () => {
  const doc = edit();
  doc.type("בדיקה (A");
  const before = doc.saved();
  doc.type(")");
  expect(doc.saved()).toBe("<בדיקה >(A)");
  doc.apply({ op: "deleteText", paragraphId: doc.paragraphId, start: 8, end: 9 });
  expect(doc.saved()).toBe(before);
  expect(doc.page.step("undo")).toBe(true);
  doc.page.sync();
  expect(doc.saved()).toBe("<בדיקה >(A)");
  expect(doc.page.step("redo")).toBe(true);
  doc.page.sync();
  expect(doc.saved()).toBe(before);
  doc.type(")");
  doc.apply(
    { op: "insertText", paragraphId: doc.paragraphId, offset: 7, text: "א", bias: "right" },
    { op: "deleteText", paragraphId: doc.paragraphId, start: 8, end: 9 },
  );
  expect(doc.page.texts[0]).toBe("בדיקה (א)");
  expect(doc.saved()).toBe("<בדיקה (א)>");
});

it("leaves imported marks alone and keeps surrounding formatting through split runs", () => {
  const doc = edit('<w:r><w:rPr><w:b/><w:rtl/></w:rPr><w:t xml:space="preserve">ABC </w:t></w:r>');
  doc.type("שלום (test) סוף");
  expect(doc.saved()).toBe("<ABC שלום >(test)< סוף>");
  for (const run of elements(reopened(doc.server.pkg), "r")) {
    expect(elements(run, "b")).toHaveLength(1);
  }
});

it("leaves explicit bidi controls and tracked input to the editor", () => {
  const { paragraphId, page } = edit();
  const op = { op: "insertText", paragraphId, offset: 0, text: "שלום ABC" } as const;
  for (const command of [
    { ...op, text: "\u2066שלום ABC\u2069" },
    { ...op, revision: { author: "Ada" } },
  ]) {
    const ops = [command];
    expect(withInputRuns(ops, { kind: "body" }, page.pkg)).toBe(ops);
  }
});

it.each([
  ["נתונים (5 חולים)", "<נתונים (>5< חולים)>"],
  ["בדיקה (MRI של המוח)", "<בדיקה (>MRI< של המוח)>"],
  ["ב-12 כ-50%", "<ב->12< כ->50%"],
  ["בשנים 2019, 2020, 2021", "<בשנים >2019<, >2020<, >2021"],
  ["מחיר $50 או 50₪", "<מחיר >$50< או >50₪"],
  ["מדד −3.4% ± 0.2", "<מדד >−3.4% ± 0.2"],
  ["טווח 5-10", "<טווח >5-10"],
])("preserves mixed boundaries for %s", (text, expected) => {
  for (const chunks of [[text], Array.from(text)]) {
    const doc = edit();
    for (const chunk of chunks) doc.type(chunk);
    expect(doc.saved()).toBe(expected);
  }
});

it("uses the surrounding LTR direction for mixed brackets", () => {
  const doc = edit("", false);
  doc.type("Study (שלום hello)");
  expect(doc.saved()).toBe("Study (<שלום> hello)");
});

it.each([
  ["12", "34"],
  ["MR", "IS"],
])("extends the imported RTL run %s", (old, added) => {
  for (const offset of [0, 1, 2]) {
    const doc = edit("<w:r><w:rPr><w:rtl/></w:rPr><w:t>" + old + "</w:t></w:r>");
    for (const [i, c] of Array.from(added).entries()) doc.type(c, offset + i);
    expect(doc.saved()).toBe("<" + old.slice(0, offset) + added + old.slice(offset) + ">");
  }
});

it.each(["proofErr", "bookmarkStart", "commentRangeStart"])("allows typing beside %s", (name) => {
  const doc = edit(
    "<w:" + name + ' w:id="1" w:name="mark"/><w:r><w:rPr><w:rtl/></w:rPr><w:t>שלום</w:t></w:r>',
  );
  doc.type(" abc (mri) ok");
  expect(doc.saved()).toBe("<שלום >abc (mri) ok");
  expect(elements(reopened(doc.server.pkg), name)).toHaveLength(1);
});
