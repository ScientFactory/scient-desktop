import { expect, it } from "vite-plus/test";
import { latexCanvasItemIndex, latexListItemsBound } from "./latexListBinding";

/** A list source from its items' openings and bodies. */
function list(items: readonly (readonly [string, string])[]) {
  let raw = "\\begin{itemize}\n";
  const ranges = items.map(([opening, body]) => {
    const from = raw.length;
    raw += opening + body + "\n";
    return { from, bodyFrom: from + opening.length, to: raw.length };
  });
  return { raw: `${raw}\\end{itemize}`, items: ranges };
}

const canvas = list([
  ["\\item<2->[Name] ", "A \\only<+->{AX} tail"],
  ["\\item ", "Next"],
]);

it.each([
  [
    "one item's body changed",
    [
      ["\\item<2->[Name] ", "A \\only<+->{} tail"],
      ["\\item ", "Next"],
    ],
    true,
  ],
  [
    "nothing changed",
    [
      ["\\item<2->[Name] ", "A \\only<+->{AX} tail"],
      ["\\item ", "Next"],
    ],
    false,
  ],
  [
    "two items changed",
    [
      ["\\item<2->[Name] ", "A"],
      ["\\item ", "Later"],
    ],
    false,
  ],
  [
    "an opening changed",
    [
      ["\\item[Name] ", "A \\only<+->{} tail"],
      ["\\item ", "Next"],
    ],
    false,
  ],
  [
    "an item was added",
    [
      ["\\item<2->[Name] ", "A"],
      ["\\item ", "Next"],
      ["\\item ", "New"],
    ],
    false,
  ],
] as const)("binds the canvas's items to the accepted ones when %s: %s", (_case, items, bound) => {
  expect(latexListItemsBound(canvas, list(items))).toBe(bound);
});

it("finds a canvas item by its offset and its bytes", () => {
  const second = canvas.items[1]!;
  const source = canvas.raw.slice(second.from, second.to);
  expect(latexCanvasItemIndex(canvas, { from: second.from, source })).toBe(1);
  expect(latexCanvasItemIndex(canvas, { from: second.from, source: "\\item Other\n" })).toBe(-1);
});
