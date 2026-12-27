import { expect, it } from "vite-plus/test";
import { createLatexReadingCacheBudget } from "./latexReadingCache";

it("shares byte pressure across geometry and formulas while protecting reading results", () => {
  const budget = createLatexReadingCacheBudget(1024);
  const formulas = budget.cache<string>("math");
  const geometry = budget.cache<number>("geometry");
  formulas.put("read", "markup", 100, true);
  geometry.put("old", 1, 100);
  formulas.put("new", "later", 100);
  expect(formulas.get("read")).toBe("markup");
  expect(geometry.get("old")).toBeUndefined();
  expect(formulas.get("new")).toBe("later");
  expect(budget.statistics().bytes).toBeLessThanOrEqual(1024);
  geometry.put("oversized", 2, 2048);
  expect(geometry.get("oversized")).toBeUndefined();
  formulas.delete("new");
  expect(budget.statistics().entries).toBe(1);
});

it("pauses background admission at capacity and resumes when retained bytes are released", () => {
  const budget = createLatexReadingCacheBudget(900);
  const cache = budget.cache<string>("math");
  expect(cache.put("first", "a", 100, false, "available")).toBe(true);
  expect(cache.put("second", "b", 100, false, "available")).toBe(true);
  for (let attempt = 0; attempt < 1000; attempt++)
    expect(cache.put("later", "c", 100, false, "available")).toBe(false);
  expect(cache.peek("first")).toBe("a");
  expect(cache.peek("second")).toBe("b");
  expect(budget.statistics().evictions).toBe(0);
  expect(budget.statistics().rejections).toBe(1000);
  cache.delete("first");
  expect(cache.put("later", "c", 100, false, "available")).toBe(true);
  expect(budget.statistics().peakBytes).toBeLessThanOrEqual(900);
});
