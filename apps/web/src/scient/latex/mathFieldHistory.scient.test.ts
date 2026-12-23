import { describe, expect, it } from "vite-plus/test";
import { Schema, Slice } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { history, undo, redo } from "@tiptap/pm/history";
import { LatexSourceStep } from "./LatexSourceStep";
import { narrowMathFieldEdit } from "./latexMathFieldEdit";
import {
  hasMathSelection,
  markMathEdit,
  takeMathSelection,
  trackMathHistory,
  type MathBookmark,
} from "./mathFieldHistory";

const schema = new Schema({
  nodes: {
    doc: { content: "formula+" },
    formula: { atom: true, attrs: { tex: { default: "x" } } },
    text: {},
  },
});
function bookmark(at: number): MathBookmark {
  return { selection: { ranges: [[at, at]] }, lastOffset: at + 1, signature: "local" };
}
function session() {
  const twin = schema.node("formula");
  let state = EditorState.create({
    schema,
    doc: schema.node("doc", {}, [twin, twin]),
    plugins: [history()],
  });
  const send = (tr: Transaction) => {
    trackMathHistory(tr);
    state = state.apply(tr);
  };
  const type = (tex: string, at: number) => {
    const tr = state.tr.setNodeMarkup(1, undefined, { tex });
    tr.step(new LatexSourceStep(0, 0, Slice.empty, { edit: null, inverse: null }));
    send(markMathEdit(tr, 1, { before: bookmark(at), after: bookmark(at + 1) }));
  };
  return {
    type,
    doc: () => state.doc,
    undo: () => undo(state, send),
    redo: () => redo(state, send),
    shift: () => send(state.tr.insert(0, twin).setMeta("addToHistory", false)),
  };
}

describe("source-owned math selection", () => {
  it("tracks the first and last native ranges of a grouped PM event", () => {
    const s = session();
    s.type("xy", 1);
    s.type("xyz", 2);
    expect(s.undo()).toBe(true);
    expect(s.doc().child(1).attrs.tex).toBe("x");
    expect(takeMathSelection(s.doc(), 0, { lastOffset: 2 }, "local")).toBeUndefined();
    expect(takeMathSelection(s.doc(), 1, { lastOffset: 2 }, "local")).toEqual(
      bookmark(1).selection,
    );
    expect(hasMathSelection(s.doc(), 1)).toBe(false);
    expect(s.redo()).toBe(true);
    expect(takeMathSelection(s.doc(), 1, { lastOffset: 4 }, "local")).toEqual(
      bookmark(3).selection,
    );
  });

  it("declines a remapped event after another identical sibling appears", () => {
    const s = session();
    s.type("xy", 1);
    s.shift();
    s.undo();
    expect(hasMathSelection(s.doc(), 1)).toBe(false);
    expect(hasMathSelection(s.doc(), 2)).toBe(false);
  });

  it.each([
    [2, "changed"],
    [3, "local"],
  ] as const)("discards an incompatible bookmark (%s, %s)", (lastOffset, scope) => {
    const s = session();
    s.type("xy", 1);
    const stale = s.doc();
    s.undo();
    expect(hasMathSelection(stale, 1)).toBe(false);
    expect(takeMathSelection(s.doc(), 1, { lastOffset }, scope)).toBeUndefined();
    expect(hasMathSelection(s.doc(), 1)).toBe(false);
  });

  it("preserves authored braces and space when a digit replacement compacted both arguments", () => {
    expect(narrowMathFieldEdit("\\frac {1}{2}", "\\frac{1}{2}", "\\frac17", null, true)).toBe(
      "\\frac {1}{7}",
    );
    expect(narrowMathFieldEdit("\\other{1}{2}", "\\frac{1}{2}", "\\frac17", null, true)).toBeNull();
  });
});
