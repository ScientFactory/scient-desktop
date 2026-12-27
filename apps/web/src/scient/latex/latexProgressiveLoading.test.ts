import { Schema } from "@tiptap/pm/model";
import { expect, it } from "vite-plus/test";
import { latexWholeDocument } from "./latexProgressiveLoading";

function schema() {
  return new Schema({ nodes: { doc: { content: "paragraph+" }, paragraph: {}, text: {} } });
}

it("shares parsed nodes only between the same schema and immutable projection", () => {
  const document = { type: "doc", content: [{ type: "paragraph" }] };
  const left = schema();
  const right = schema();
  const first = latexWholeDocument(left, document);
  expect(latexWholeDocument(right, document).type.schema).toBe(right);
  expect(latexWholeDocument(left, document)).toBe(first);
  expect(latexWholeDocument(left, structuredClone(document))).not.toBe(first);
});
