import { expect, it } from "vite-plus/test";
import { openingBudget } from "./latexInputTiming";

it("bounds mounting under sustained adjacent input, then restores normal growth", () => {
  const budget = openingBudget();
  expect(budget.next(0)).toBe("normal");
  for (const time of [10, 110, 260, 410, 560, 710, 860, 960]) {
    budget.notify(time);
    expect(budget.next(time + 10)).toBe("yield");
  }
  expect(budget.next(1010)).toBe("single");
  budget.notify(1060);
  expect(budget.next(1090)).toBe("yield");
  expect(budget.next(1280)).toBe("single");
  expect(budget.next(1470)).toBe("normal");
});

it("limits the first slice after a slow handler outlasts the quiet period", () => {
  const budget = openingBudget();
  budget.notify(1);
  expect(budget.next(300)).toBe("single");
});

it("yields once to a queued key before dispatch without starving either pass", () => {
  const opening = openingBudget(() => true);
  expect(opening.next(0)).toBe("yield");
  expect(opening.next(16)).toBe("normal");
  expect(opening.next(32)).toBe("yield");
  opening.notify(40);
  opening.notify(1020);
  expect(opening.next(1040)).toBe("single");
});
