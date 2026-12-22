import { Schema } from "@tiptap/pm/model";
import { expect, it, vi } from "vite-plus/test";
import { latexOpeningPlan, latexWholeDocument, stagedSliceLimit } from "./latexProgressiveLoading";

it("caps a slow opening slice even near the end of a large document", () => {
  expect(stagedSliceLimit(12, 8_000)).toBe(48_000);
  expect(stagedSliceLimit(12, 900_000)).toBe(64_000);
  expect(stagedSliceLimit(95, 900_000)).toBe(32_000);
});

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

it("sizes a reopened block once and rechecks a replacement at the same position", () => {
  const large = { type: "paragraph", text: "x".repeat(9_000) };
  const small = { type: "paragraph" };
  const serialize = vi.spyOn(JSON, "stringify");
  try {
    const plan = latexOpeningPlan({ content: [large, small] });
    const reopened = latexOpeningPlan(plan.document);
    const changed = latexOpeningPlan({ content: [{ ...large, text: "a" }, small] });
    expect(serialize.mock.calls.filter(([block]) => block === large)).toHaveLength(1);
    expect([plan.end, reopened.end, changed.end]).toEqual([1, 1, 2]);
  } finally {
    serialize.mockRestore();
  }
});
