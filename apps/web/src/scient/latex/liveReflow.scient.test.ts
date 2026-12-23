import { it, expect } from "vite-plus/test";
import { planPagedFlow, type PagedPlan, type PagedUnit } from "./latexPagedFlow";
const unit = (height: number): PagedUnit => ({ height, key: {}, gap: 0 });
function plan(units: PagedUnit[], previous?: PagedPlan) {
  const iter = planPagedFlow(units, { height: 100, top: 10, bottom: 10, gap: 10 }, previous);
  let result = iter.next();
  while (!result.done) result = iter.next();
  return result.value;
}
it("reuses converged sheets across split and join with shifted indices", () => {
  const all = Array.from({ length: 1200 }, () => unit(20));
  const split = [...all.slice(0, 801), unit(10), unit(10), ...all.slice(802)];
  for (const [before, after] of [
    [all, split],
    [split, all],
  ] as const) {
    const prev = plan(before),
      incremental = plan(after, prev);
    expect(incremental.placements).toEqual(plan(after).placements);
    expect(incremental.visited).toBeLessThan(10);
    expect(incremental.placements.at(-1)).toBe(prev.placements.at(-1));
  }
});
it("releases the page's shrink budget when deleting the tail", () => {
  const all = [{ ...unit(45), shrink: 10 }, unit(30), unit(10)];
  const cut = all.slice(0, 2);
  expect(plan(cut, plan(all)).placements).toEqual(plan(cut).placements);
});
