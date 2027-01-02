import { expect, it } from "vite-plus/test";
import { createHistory, inverseDelta } from "@scientfactory/scientex/compiler/inkHistory";
import { savedInkHistory, matchingInkHistory } from "./inkSavedHistory";

const edit = { start: 2, removed: "x", inserted: "y" };
const undo = { start: 2, removed: "y", inserted: "x" };

it("requires the saved revision and exact source before considering history", () => {
  const row = { source: "A y", revision: "r1", undo: [edit], redo: [] };
  expect(matchingInkHistory(row, "A y", "r1")).toEqual({ undo: [edit], redo: [] });
  expect(matchingInkHistory(row, "A y", "r2")).toBeNull();
  expect(matchingInkHistory(row, "B y", "r1")).toBeNull();
  expect(matchingInkHistory({ ...row, redo: [{ ...edit, start: -1 }] }, "A y", "r1")).toBeNull();
  expect(matchingInkHistory({ ...row, undo: [null] }, "A y", "r1")).toBeNull();
});

it("keeps forward deltas on both sides of the saved undo cursor and drops abandoned redo", () => {
  const journal = createHistory();
  const saved = () => savedInkHistory({ historyEntries: journal.entries });
  journal.accept("edit", undo, edit);
  journal.accept("undo", edit, undo);
  expect(saved()).toEqual({ undo: [], redo: [edit] });
  journal.accept("redo", undo, edit);
  expect(saved()).toEqual({ undo: [edit], redo: [] });
  journal.accept("undo", edit, undo);
  const replacement = { ...edit, inserted: "\\begin{equation}\r\nx\r\n\\end{equation}" };
  journal.accept("edit", inverseDelta(replacement), replacement);
  expect(saved()).toEqual({ undo: [replacement], redo: [] });
});

it("keeps a contiguous bounded window and cannot undo through an omitted large change", () => {
  const journal = createHistory();
  const saved = () => savedInkHistory({ historyEntries: journal.entries }).undo;
  const insert = (start: number, inserted: string) => {
    const delta = { start, removed: "", inserted };
    journal.accept("edit", inverseDelta(delta), delta);
  };
  for (let at = 0; at < 125; at++) insert(at, "a");
  expect(saved()).toHaveLength(100);
  expect(saved()[0]).toMatchObject({ start: 25 });
  insert(0, "a".repeat(300000));
  expect(saved()).toEqual([]);
  insert(0, "b");
  expect(saved()).toEqual([{ start: 0, removed: "", inserted: "b" }]);
});
