import { getExtensionField } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";
import { EditorState, type Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { expect, it } from "vite-plus/test";
import { LatexPagedPresentation, latexPagedKey } from "./latexPagedPresentation";

it("planned negative offsets map only to retained paragraphs", () => {
  const schema = new Schema({
    nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*" }, text: {} },
  });
  const lead = schema.node("paragraph", null, schema.text("Lead."));
  const paragraph = schema.node("paragraph", null, schema.text("Before and after the split."));
  const doc = schema.node("doc", null, [lead, paragraph]);
  const start = lead.nodeSize;
  const end = start + paragraph.nodeSize;
  const caret = start + 8;
  const plugins = getExtensionField<() => Plugin[]>(
    LatexPagedPresentation,
    "addProseMirrorPlugins",
    {
      options: LatexPagedPresentation.options,
    },
  )();
  const empty = EditorState.create({ doc, plugins });
  const initial = empty.apply(
    empty.tr.setMeta(latexPagedKey, {
      ...latexPagedKey.getState(empty)!,
      decorations: DecorationSet.create(doc, [
        Decoration.node(start, end, {}, { latexFlowOffset: -16 }),
      ]),
    }),
  );
  const offsets = (state: EditorState) =>
    latexPagedKey
      .getState(state)!
      .decorations.find()
      .map(({ from, to, spec }) => ({
        from,
        to,
        offset: spec.latexFlowOffset,
      }));
  const retained = (state: EditorState) =>
    expect(offsets(state)).toEqual([
      { from: start, to: start + state.doc.nodeAt(start)!.nodeSize, offset: -16 },
    ]);
  retained(initial.apply(initial.tr.insertText("words ", caret)));
  const split = initial.apply(initial.tr.split(caret));
  retained(split);
  retained(split.apply(split.tr.join(start + split.doc.nodeAt(start)!.nodeSize)));
  const replaced = initial.apply(
    initial.tr.replaceWith(
      start,
      end,
      schema.node("paragraph", null, schema.text("Replacement paragraph.")),
    ),
  );
  expect(offsets(replaced)).toEqual([]);
});
