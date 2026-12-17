import { expect, it } from "vite-plus/test";
import { fieldNavigation, latexTableCellVertically } from "./latexFieldNavigation";

// The browser discovers its cases from the live bindings. A missing binding
// would silently drop its own browser test, so pin the keyboard contract here.
it("resolves the navigation keys each kind of field owns", () => {
  const actions = (key: string, shiftKey = false) =>
    (["inline", "description", "title"] as const).map((field) =>
      fieldNavigation(field, { key, shiftKey }),
    );

  expect(actions("Tab")).toEqual(["next", undefined, "next"]);
  expect(actions("Tab", true)).toEqual(["previous", undefined, "previous"]);
  expect(actions("Enter")).toEqual(["next", "split", "exit"]);
  expect(actions("ArrowLeft")).toEqual(["start", undefined, undefined]);
  expect(actions("ArrowRight")).toEqual(["end", undefined, undefined]);
  expect(actions("q")).toEqual([undefined, undefined, undefined]);
});

it("moves Up and Down in the cell's own column, past merged, locked and missing cells", () => {
  // Three columns, four rows. (0,1) spans two columns, (1,0) spans two rows, (2,2) is locked
  // and row 3 has one cell.
  const owner = (row: number, column: number, rowSpan = 1) => ({ row, column, rowSpan });
  const layout = [
    [owner(0, 0), owner(0, 1), owner(0, 1)],
    [owner(1, 0, 2), owner(1, 1), owner(1, 2)],
    [owner(1, 0, 2), owner(2, 1), owner(2, 2)],
    [owner(3, 0)],
  ];
  const editable = [
    [0, 0],
    [0, 1],
    [1, 0],
    [1, 1],
    [1, 2],
    [2, 1],
    [3, 0],
  ].map(([row, column]) => ({ row: row!, column: column! }));
  const move = (row: number, column: number, direction: -1 | 1) =>
    latexTableCellVertically(editable, layout, 4, { row, column }, direction);

  expect(move(0, 0, 1)).toEqual({ row: 1, column: 0 });
  expect(move(1, 0, 1)).toEqual({ row: 3, column: 0 });
  expect(move(3, 0, -1)).toEqual({ row: 1, column: 0 });
  expect(move(1, 2, -1)).toEqual({ row: 0, column: 1 });
  expect(move(1, 2, 1)).toBeNull();
  expect(move(2, 1, 1)).toBeNull();
  expect(move(0, 1, 1)).toEqual({ row: 1, column: 1 });
  expect(move(0, 0, -1)).toBeNull();
  // A table without merged cells has no layout.
  expect(latexTableCellVertically(editable, [], 4, { row: 1, column: 1 }, 1)).toEqual({
    row: 2,
    column: 1,
  });
});
