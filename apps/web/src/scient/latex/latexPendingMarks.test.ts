import { Schema, Slice } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { expect, it, vi } from "vite-plus/test";
import { LatexSourceStep } from "./LatexSourceStep";
import { latexPendingMarksAfter } from "./latexPendingMarks";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*" },
    text: {},
  },
});

it("tracks inline input without scanning either document and still detects a split", () => {
  const paragraph = schema.node("paragraph", null, schema.text("a"));
  const doc = schema.node("doc", null, [paragraph, paragraph]);
  const state = EditorState.create({ doc });
  const typing = state.tr.insertText("b", 2);
  typing.step(new LatexSourceStep(0, 0, Slice.empty, { edit: null, inverse: null }));
  const emptied = state.tr.delete(1, 2);
  {
    using before = vi.spyOn(doc, "descendants");
    using after = vi.spyOn(typing.doc, "descendants");
    expect([...latexPendingMarksAfter(typing)]).toEqual([]);
    expect([...latexPendingMarksAfter(emptied)]).toEqual([0]);
    expect(before).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  }
  // A structural step after inline input still needs the full Enter rules.
  expect([...latexPendingMarksAfter(state.tr.insertText("b", 2).split(3))]).toEqual([4]);
});
