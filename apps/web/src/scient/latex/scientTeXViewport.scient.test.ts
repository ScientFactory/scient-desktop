import { expect, it } from "vite-plus/test";
import { planPagedFlow, type PagedPlan, type PagedUnit } from "./latexPagedFlow";

const unit = (height: number): PagedUnit => ({ key: {}, height, gap: 0 });
function flow(units: PagedUnit[], previous?: PagedPlan, live = true) {
  const iterator = planPagedFlow(
    units,
    { height: 100, top: 10, bottom: 10, gap: 20 },
    previous,
    live,
  );
  let result = iterator.next();
  while (!result.done) result = iterator.next();
  return result.value;
}

it("reuses placement across owner replacement, split, join, wrapping and breaks", () => {
  const original = Array.from({ length: 400 }, () => unit(20));
  const previous = flow(original);
  const changed = (items: PagedUnit[]) => original.map(() => unit(20)).toSpliced(181, 1, ...items);
  expect(flow(changed([unit(20)]), previous).visited).toBe(0);
  const split = changed([unit(10), unit(10)]);
  expect(flow(split, previous, false).visited).toBe(401);
  const local = flow(split, previous);
  expect(local.visited).toBeLessThan(10);
  expect(local.placements.at(-1)).toBe(previous.placements.at(-1));
  expect(local.units).toBe(split);
  for (const [units, before] of [
    [split, previous],
    [original, local],
    [changed([unit(46)]), previous],
    [changed([{ ...unit(20), breakBefore: true }]), previous],
  ] as const) {
    const incremental = flow(units, before);
    const fresh = flow(units);
    expect(incremental.placements).toEqual(fresh.placements);
    expect(incremental.pages).toBe(fresh.pages);
  }
});
