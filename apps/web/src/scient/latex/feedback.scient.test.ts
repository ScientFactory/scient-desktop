import { expect, it } from "vite-plus/test";
import { openingBudget } from "./latexInputTiming";

it("yields to input without starving the opening, then recovers its normal growth", () => {
  const typed = openingBudget();
  expect(typed.next(0)).toBe("normal");
  for (const time of [10, 260, 560, 860]) {
    typed.notify(time);
    expect(typed.next(time + 10)).toBe("yield");
  }
  // Steady typing still lets one block through, and quiet time restores the full pace.
  typed.notify(1000);
  expect(typed.next(1010)).toBe("single");
  expect(typed.next(1400)).toBe("normal");

  const slow = openingBudget();
  slow.notify(1);
  expect(slow.next(300)).toBe("single");

  const queued = openingBudget(() => true);
  expect(queued.next(0)).toBe("yield");
  expect(queued.next(16)).toBe("normal");
  expect(queued.next(32)).toBe("yield");
});
