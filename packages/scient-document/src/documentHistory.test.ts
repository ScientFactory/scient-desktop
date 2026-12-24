import { describe, expect, it } from "vite-plus/test";

import { DocumentHistory, type DocumentHistoryMode } from "./documentHistory.ts";
import { applyExactSourcePatches, exactSourcePatches } from "./sourceChange.ts";
import type { DocumentSourcePatch } from "./sourcePatch.ts";

/** A document driven only through its history, as the coordinator drives it. */
function harness(initial: string, options: ConstructorParameters<typeof DocumentHistory>[0] = {}) {
  const history = new DocumentHistory(options);
  let source = initial;
  let time = 0;
  return {
    history,
    get source() {
      return source;
    },
    edit(
      patches: DocumentSourcePatch[],
      mode: DocumentHistoryMode = "auto",
      origin = "source",
      wait = 10,
    ) {
      time += wait;
      const exact = exactSourcePatches(source, patches);
      history.record(exact, { origin, mode, time });
      source = applyExactSourcePatches(source, exact);
    },
    outside(patches: DocumentSourcePatch[]) {
      const exact = exactSourcePatches(source, patches);
      history.rebase(exact);
      source = applyExactSourcePatches(source, exact);
    },
    undo() {
      const plan = history.planUndo();
      if (plan === null) return null;
      source = applyExactSourcePatches(source, plan.patches);
      history.commitUndo();
      return plan.selection;
    },
    redo() {
      const plan = history.planRedo();
      if (plan === null) return null;
      source = applyExactSourcePatches(source, plan.patches);
      history.commitRedo();
      return plan.selection;
    },
  };
}

describe("DocumentHistory", () => {
  it("groups adjacent typing from one origin and splits on pause, origin or boundary", () => {
    const doc = harness("");
    for (const [index, char] of [..."hello"].entries())
      doc.edit([{ start: index, end: index, replacement: char }]);
    doc.edit([{ start: 5, end: 5, replacement: "!" }], "auto", "source", 600);
    doc.edit([{ start: 6, end: 6, replacement: "?" }], "auto", "rendered");
    doc.history.closeGroup();
    doc.edit([{ start: 7, end: 7, replacement: "." }]);
    expect(doc.source).toBe("hello!?.");
    expect(doc.history.undoDepth).toBe(4);
    doc.undo();
    expect(doc.source).toBe("hello!?");
    doc.undo();
    expect(doc.source).toBe("hello!");
    doc.undo();
    expect(doc.source).toBe("hello");
    expect(doc.undo()).toEqual({ anchor: 0, head: 0 });
    expect(doc.source).toBe("");
    expect(doc.history.canUndo).toBe(false);
    doc.redo();
    expect(doc.source).toBe("hello");
  });

  it("does not join typing that is not next to the last change", () => {
    const doc = harness("abcdef");
    doc.edit([{ start: 0, end: 0, replacement: "1" }]);
    doc.edit([{ start: 7, end: 7, replacement: "2" }]);
    expect(doc.history.undoDepth).toBe(2);
  });

  it("drops a step whose typing was deleted again within its group", () => {
    const doc = harness("x");
    doc.edit([{ start: 1, end: 1, replacement: "y" }]);
    doc.edit([{ start: 1, end: 2, replacement: "" }]);
    expect(doc.history.canUndo).toBe(false);
  });

  it("joins a command's follow-up rewrite, and skips derived changes", () => {
    const doc = harness("[^a]\n\n[^a]: note\n");
    doc.edit([{ start: 2, end: 3, replacement: "b" }], "new", "rendered");
    doc.edit([{ start: 8, end: 9, replacement: "b" }], "join", "rendered");
    doc.edit(
      [
        { start: 0, end: 0, replacement: "" },
        { start: 17, end: 17, replacement: "\n" },
      ],
      "skip",
    );
    expect(doc.source).toBe("[^b]\n\n[^b]: note\n\n");
    expect(doc.history.undoDepth).toBe(1);
    doc.undo();
    expect(doc.source).toBe("[^a]\n\n[^a]: note\n\n");
  });

  it("clears redo on a new step but not on an outside change", () => {
    const doc = harness("abc");
    doc.edit([{ start: 3, end: 3, replacement: "d" }], "new");
    doc.undo();
    doc.outside([{ start: 0, end: 0, replacement: ">" }]);
    expect(doc.history.canRedo).toBe(true);
    doc.redo();
    expect(doc.source).toBe(">abcd");
    doc.undo();
    doc.edit([{ start: 0, end: 0, replacement: "#" }], "new");
    expect(doc.history.canRedo).toBe(false);
  });

  it("moves steps over independent outside changes and maps their selections", () => {
    const doc = harness("one two three");
    doc.edit([{ start: 4, end: 7, replacement: "TWO" }], "new", "source");
    doc.edit([{ start: 13, end: 13, replacement: "!" }], "new", "source");
    doc.outside([
      { start: 0, end: 0, replacement: ">> " },
      { start: 8, end: 13, replacement: "3" },
    ]);
    expect(doc.source).toBe(">> one TWO 3!");
    doc.undo();
    expect(doc.source).toBe(">> one TWO 3");
    expect(doc.undo()).toEqual({ anchor: 10, head: 10 });
    expect(doc.source).toBe(">> one two 3");
    doc.redo();
    doc.redo();
    expect(doc.source).toBe(">> one TWO 3!");
  });

  it("drops a step and everything older when an outside change touches its text", () => {
    const doc = harness("alpha beta gamma");
    doc.edit([{ start: 0, end: 5, replacement: "ALPHA" }], "new");
    doc.edit([{ start: 6, end: 10, replacement: "BETA" }], "new");
    doc.edit([{ start: 16, end: 16, replacement: "." }], "new");
    doc.outside([{ start: 6, end: 10, replacement: "b" }]);
    expect(doc.history.undoDepth).toBe(1);
    doc.undo();
    expect(doc.source).toBe("ALPHA b gamma");
    expect(doc.history.canUndo).toBe(false);
  });

  it("keeps undo exact through random edits, undos, redos and outside changes", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      let state = seed;
      const rand = (max: number) => {
        state = (state * 48_271) % 2_147_483_647;
        return state % max;
      };
      const doc = harness("start\r\n😀 text\n");
      // Model: the source each undoable step started from, newest last, plus
      // outside insertions, which only ever happen at the very start.
      const states: string[] = [];
      const redoStates: string[] = [];
      for (let action = 0; action < 60; action += 1) {
        const roll = rand(10);
        if (roll < 6) {
          const start = rand(doc.source.length + 1);
          let patches;
          try {
            patches = exactSourcePatches(doc.source, [
              {
                start,
                end: Math.min(doc.source.length, start + rand(3)),
                replacement: ["", "a", "\r\n", "😀", "z\n"][rand(5)]!,
              },
            ]);
          } catch {
            continue;
          }
          if (patches.length === 0) continue;
          states.push(doc.source);
          redoStates.length = 0;
          doc.edit(patches, "new");
        } else if (roll < 8) {
          if (states.length === 0) {
            expect(doc.history.canUndo).toBe(false);
            continue;
          }
          redoStates.push(doc.source);
          doc.undo();
          expect(doc.source, `seed ${seed}`).toBe(states.pop());
        } else if (roll < 9) {
          if (redoStates.length === 0) continue;
          states.push(doc.source);
          doc.redo();
          expect(doc.source, `seed ${seed}`).toBe(redoStates.pop());
        } else {
          // An outside insertion at the very start: every step survives, shifted.
          doc.outside([{ start: 0, end: 0, replacement: "@" }]);
          for (let index = 0; index < states.length; index += 1)
            states[index] = "@" + states[index];
          for (let index = 0; index < redoStates.length; index += 1)
            redoStates[index] = "@" + redoStates[index];
          // A step that itself inserted at 0 now conflicts; the model cannot follow that, stop here.
          if (
            doc.history.undoDepth !== states.length ||
            doc.history.redoDepth !== redoStates.length
          )
            break;
        }
      }
    }
  });

  it("bounds the steps it keeps", () => {
    const doc = harness("", { maxSteps: 3 });
    for (let index = 0; index < 10; index += 1)
      doc.edit([{ start: index, end: index, replacement: "x" }], "new");
    expect(doc.history.undoDepth).toBe(3);
    const chars = harness("", { maxChars: 10 });
    for (let index = 0; index < 5; index += 1)
      chars.edit([{ start: index * 4, end: index * 4, replacement: "abcd" }], "new");
    expect(chars.history.undoDepth).toBe(2);
  });
});
