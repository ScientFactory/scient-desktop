import { expect, it, vi } from "vite-plus/test";
import { positionEquationNumbers } from "./mathEquationNumbers";

it("measures sibling displays before moving tags and drops a cancelled display", async () => {
  const displays = Array.from({ length: 3 }, () => {
    const root = document.createElement("div");
    root.style.height = "80px";
    const preview = document.createElement("span");
    preview.className = "scient-latex-math-preview";
    root.append(preview);
    const rows = Array.from({ length: 2 }, () => {
      const row = document.createElement("span");
      row.dataset.latexEquationRow = "";
      root.append(row);
      return row;
    });
    document.body.append(root);
    return { root, rows, stop: positionEquationNumbers(root, 2) };
  });
  try {
    const first = displays[0]!;
    const second = displays[1]!;
    const removed = displays[2]!;
    removed.stop();
    const before: string[] = [];
    const bounds = second.root.getBoundingClientRect.bind(second.root);
    vi.spyOn(second.root, "getBoundingClientRect").mockImplementation(() => {
      before.push(first.rows[0]!.style.top);
      return bounds();
    });
    await vi.waitFor(() => {
      for (const display of [first, second])
        expect(display.rows.map((row) => row.style.top)).toEqual(["25%", "75%"]);
    });
    expect(before[0]).toBe("");
    expect(removed.rows.map((row) => row.style.top)).toEqual(["", ""]);
  } finally {
    for (const { root, stop } of displays) {
      stop();
      root.remove();
    }
  }
});
