import { expect, it } from "vite-plus/test";

import { runXml, smallFile } from "../testPeers.ts";
import { differences } from "../word/compare.ts";
import { elements, pair, TestServer, TestWindow, valueOf } from "./testRoom.ts";

/** One person and an agent. */
function withAgent(lines: ReadonlyArray<string>) {
  const server = new TestServer(smallFile(lines));
  const [a, agent] = [new TestWindow(server, "ada"), new TestWindow(server, "agent")];
  const go = () => {
    for (let i = 0; i < 4; i += 1) for (const each of [a, agent]) each.sync();
  };
  return { server, a, agent, go };
}

it("goes back to the very document there was, and on again", () => {
  const { a, go, apart } = pair(["Give 10 mg", "B", "C"]);
  const states = [a.pkg];
  const does = [
    () => a.type(0, "x", 3),
    () => a.replace(0, 6, 8, "20"),
    () => a.split(0, 5),
    () => a.table(1),
    () => a.footnote(0, 2),
    () => a.noteText(0, "n"),
    () => a.comment(0, "why"),
    () => a.header("default"),
    () => a.headerText("h"),
    () => a.list(1, "bullet"),
    () => a.link(0, "https://example.org"),
    () => a.propose(0, 0, 2, "z"),
    () => a.op({ op: "acceptAllRevisions" }),
    () => a.life({ op: "setAutoHyphenation", on: true }),
    () => a.drag(0, 2, 2),
  ];
  for (const [at, each] of does.entries()) {
    expect([at, each()]).toEqual([at, true]);
    go();
    states.push(a.window.shown.pkg);
  }
  const back = states.slice(1, -1).toReversed();
  for (const state of back) {
    expect(a.step("undo")).toBe(true);
    expect(differences(a.window.shown.pkg, state)).toEqual([]);
    expect(differences(state, a.window.shown.pkg)).toEqual([]);
  }
  go();
  expect([a.step("undo"), a.step("undo"), a.texts]).toEqual([
    true,
    false,
    ["Give 10 mg", "B", "C"],
  ]);
  for (const state of states.slice(1)) {
    expect(a.step("redo")).toBe(true);
    expect(differences(a.window.shown.pkg, state)).toEqual([]);
  }
  go();
  expect([a.step("redo"), a.why, apart()]).toEqual([false, [], []]);
});

it("ends at the last change by someone else, wherever that was", () => {
  const { a, b, go, apart } = pair(["one", "two", "three"]);
  a.type(0, "A");
  go();
  a.type(2, "A");
  a.step("undo");
  go();
  b.type(1, "B");
  go();
  expect([a.step("undo"), a.step("redo")]).toEqual([false, false]);
  a.type(0, "Z");
  expect([a.step("undo"), a.step("undo")]).toEqual([true, false]);
  go();
  expect([b.texts, apart()]).toEqual([["Aone", "Btwo", "three"], []]);
});

it("takes an agent's command back as one step, and then one's own", () => {
  const { a, agent, go } = withAgent(["one", "two"]);
  a.type(0, "A");
  go();
  // One command in many places.
  agent.op([
    { op: "insertText", paragraphId: agent.place(0), text: "x", offset: 0 },
    { op: "insertText", paragraphId: agent.place(1), text: "y", offset: 0 },
  ]);
  go();
  expect(a.texts).toEqual(["xAone", "ytwo"]);
  a.step("undo");
  go();
  expect(agent.texts).toEqual(["Aone", "two"]);
  a.step("undo");
  go();
  expect([agent.texts, a.step("undo")]).toEqual([["one", "two"], false]);
  expect([a.step("redo"), a.step("redo"), a.texts]).toEqual([true, true, ["xAone", "ytwo"]]);
});

it("takes a drag back as one, and so typing in one go", () => {
  const { a, go } = pair(["-5", "10"]);
  a.drag(0, 1, 1);
  go();
  expect(a.texts).toEqual(["5", "-10"]);
  a.step("undo");
  go();
  expect(a.texts).toEqual(["-5", "10"]);

  const typing = Symbol("typing");
  for (const text of "abc")
    a.op({ op: "insertText", paragraphId: a.place(1), text, offset: 0 }, undefined, typing);
  go();
  a.step("undo");
  expect(a.texts).toEqual(["-5", "10"]);
  a.step("redo");
  expect(a.texts).toEqual(["-5", "cba10"]);
  // It does not go on after that.
  a.op({ op: "insertText", paragraphId: a.place(1), text: "d", offset: 0 }, undefined, typing);
  a.step("undo");
  expect(a.texts).toEqual(["-5", "cba10"]);
});

it("takes the next step back also after an edit that was not made", () => {
  const field = (kind: string) => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
  const { a, go } = pair([
    `<w:p>${field("begin")}${field("separate")}${runXml("7")}</w:p>`,
    `<w:p>${field("end")}</w:p>`,
    "10",
  ]);
  a.type(2, "5", 2);
  a.step("undo");
  a.op({ op: "deleteBlock", blockId: a.place(1) } as never);
  expect(a.told).toHaveLength(1);
  expect(a.step("redo")).toBe(true);
  go();
  expect(a.texts.at(-1)).toBe("105");
});

it("brings a suggestion back that a direct edit took", () => {
  const { a, go, apart } = pair(["Give 10 mg"]);
  a.propose(0, 5, 7, "20");
  go();
  a.erase(0, 8, 9);
  go();
  expect(a.texts).toEqual(["Give 2 mg"]);
  a.step("undo");
  go();
  const marks = ["del", "ins"].map((name) =>
    elements(a.pkg, name).map((e) => valueOf(e, "author")),
  );
  expect([a.texts, marks, apart()]).toEqual([["Give 1020 mg"], [["Ada"], ["Ada"]], []]);
});
