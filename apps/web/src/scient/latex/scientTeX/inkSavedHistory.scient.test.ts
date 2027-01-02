import { expect, it } from "vite-plus/test";
import {
  createHistory,
  inverseDelta,
  type Delta,
} from "@scientfactory/scientex/compiler/inkHistory";
import { multiOwnerFixture } from "../inkMultiOwnerFixture";
import { savedProjectHistory } from "./inkProjectHistory";

function journalFor(documentId: string) {
  const journal = createHistory();
  const accept = (action: "edit" | "undo" | "redo", change: Delta) => {
    const { start, removed, inserted } = inverseDelta(change);
    const source = " ".repeat(start) + removed;
    const patches = [
      { start, end: start + removed.length, expected: removed, replacement: inserted },
    ];
    journal.accept(
      action,
      {
        source,
        patches: [],
        physical: [{ path: "old.tex", documentId, source, patches }],
      },
      change,
    );
  };
  return { historyEntries: journal.entries, accept };
}

it("saves physical changes by current path on both sides of undo and drops abandoned redo", () => {
  using f = multiOwnerFixture();
  const journal = journalFor(f.root.documentId);
  const saved = () => savedProjectHistory(journal, [f.root]);
  const edit = { start: 2, removed: "x", inserted: "y" };
  const step = [{ ...edit, path: "main.tex" }];
  journal.accept("edit", edit);
  expect(savedProjectHistory(journal, [f.chapter]).undo).toEqual([]);
  journal.accept("undo", inverseDelta(edit));
  expect(saved()).toEqual({ undo: [], redo: [step] });
  journal.accept("redo", edit);
  expect(saved()).toEqual({ undo: [step], redo: [] });
  journal.accept("undo", inverseDelta(edit));
  const replacement = { ...edit, inserted: "\\begin{equation}\r\nx\r\n\\end{equation}" };
  journal.accept("edit", replacement);
  expect(saved()).toEqual({ undo: [[{ ...replacement, path: "main.tex" }]], redo: [] });
});

it("keeps a contiguous bounded window and cannot undo through an omitted large change", () => {
  using f = multiOwnerFixture();
  const journal = journalFor(f.root.documentId);
  const saved = () => savedProjectHistory(journal, [f.root]).undo;
  const insert = (start: number, inserted: string) =>
    journal.accept("edit", { start, removed: "", inserted });
  for (let at = 0; at < 125; at++) insert(at, "a");
  expect(saved()).toHaveLength(100);
  expect(saved()[0]).toMatchObject([{ start: 25 }]);
  insert(0, "a".repeat(300000));
  expect(saved()).toEqual([]);
  insert(0, "b");
  expect(saved()).toEqual([[{ path: "main.tex", start: 0, removed: "", inserted: "b" }]]);
});
