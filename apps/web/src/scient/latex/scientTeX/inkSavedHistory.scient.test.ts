import { expect, it } from "vite-plus/test";
import { advanceInkHistory, matchingInkHistory } from "./inkSavedHistory";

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
  const steps = { undo: [], redo: [] };
  advanceInkHistory(steps, "edit", edit);
  advanceInkHistory(steps, "undo", undo);
  expect(steps).toEqual({ undo: [], redo: [edit] });
  advanceInkHistory(steps, "redo", edit);
  expect(steps).toEqual({ undo: [edit], redo: [] });
  advanceInkHistory(steps, "undo", undo);
  const replacement = { ...edit, inserted: "\\begin{equation}\r\nx\r\n\\end{equation}" };
  advanceInkHistory(steps, "edit", replacement);
  expect(steps).toEqual({ undo: [replacement], redo: [] });
});

it("keeps a contiguous bounded window and cannot undo through an omitted large change", () => {
  const steps = { undo: [], redo: [] };
  for (let at = 0; at < 125; at++)
    advanceInkHistory(steps, "edit", { start: at, removed: "", inserted: "a" });
  expect(steps.undo).toHaveLength(100);
  expect(steps.undo[0]).toMatchObject({ start: 25 });
  advanceInkHistory(steps, "edit", { start: 0, removed: "", inserted: "a".repeat(300000) });
  expect(steps.undo).toEqual([]);
});
