import { expect, it } from "vite-plus/test";
import { inputBudget, openingBudget } from "./scientTeXSchedule";

it("shares one bounded pause across composer keys and releases it on paper input", () => {
  const layout = inputBudget(() => false);
  layout.notify(0, true);
  expect(layout.defer(16)).toBe(true);
  layout.notify(90, true);
  expect(layout.defer(170)).toBe(true);
  layout.notify(180, true);
  expect(layout.defer(250)).toBe(false);
  layout.notify(270, true);
  expect(layout.defer(288)).toBe(true);
  layout.notify(300);
  expect(layout.defer(333)).toBe(false);
});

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

it("gives a slow input handler its first paint before resuming layout", () => {
  const budget = inputBudget();
  budget.notify(10);
  // The synchronous event consumed the entire time allowance before rAF.
  expect(budget.defer(160)).toBe(true);
  budget.notify(165);
  expect(budget.defer(175)).toBe(false);
  expect(budget.defer(190)).toBe(false);
});

it("keeps one deadline across a burst, then allows another paint after progress", () => {
  const budget = inputBudget();
  budget.notify(10);
  expect(budget.defer(19)).toBe(true);
  budget.notify(85);
  expect(budget.defer(93)).toBe(false);
  budget.notify(95);
  expect(budget.defer(143)).toBe(true);
  expect(budget.defer(159)).toBe(false);
});

it("yields once to a queued key before dispatch without starving either pass", () => {
  const layout = inputBudget(() => true);
  const opening = openingBudget(() => true);
  expect(layout.defer(0)).toBe(true);
  expect(opening.next(0)).toBe("yield");
  expect(layout.defer(16)).toBe(false);
  expect(opening.next(16)).toBe("normal");
  expect(layout.defer(32)).toBe(true);
  expect(opening.next(32)).toBe("yield");
  layout.notify(40);
  opening.notify(40);
  expect(layout.defer(130)).toBe(true);
  expect(layout.defer(146)).toBe(false);
  opening.notify(1020);
  expect(opening.next(1040)).toBe("single");
});
