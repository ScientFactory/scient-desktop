import { describe, expect, it } from "vite-plus/test";
import { openingFlowCache, planPagedFlow, type PagedPlan, type PagedUnit } from "./latexPagedFlow";

const dimensions = { height: 100, top: 10, bottom: 10, gap: 20 };
const unit = (height: number, rest: Partial<PagedUnit> = {}): PagedUnit => ({
  key: {},
  height,
  gap: 0,
  ...rest,
});
function plan(units: readonly PagedUnit[], previous?: PagedPlan) {
  const iterator = planPagedFlow(units, dimensions, previous);
  let result = iterator.next();
  while (!result.done) result = iterator.next();
  return result.value;
}

it("keeps the most recent exact opening plans within a shared unit budget", () => {
  const open = openingFlowCache();
  const run = (count: number) => {
    const step = open(
      Array.from({ length: count }, () => unit(10)),
      dimensions,
    );
    let result = step.next();
    while (!result.done) result = step.next();
    return result.value;
  };
  const first = run(3000);
  run(3001);
  const again = run(3000);
  expect(again.visited).toBe(0);
  expect(again.placements).toBe(first.placements);
  expect(again.units[0]!.key).not.toBe(first.units[0]!.key);
  run(3002);
  expect(run(3000).visited).toBe(0);
  expect(run(3001).visited).toBe(3001);
});

it("reuses only fully matched opening placements and binds fresh owners", () => {
  const open = openingFlowCache();
  const run = (lines: PagedUnit[], page = dimensions) => {
    const iterator = open(lines, page);
    let result = iterator.next();
    while (!result.done) result = iterator.next();
    return result.value;
  };
  const lines = Array.from({ length: 180 }, (_, i) =>
    unit(10 + (i % 3), {
      gap: 4,
      gapShrink: i % 3,
      noteHeight: i % 7,
    }),
  );
  const first = run(lines);
  expect(first.visited).toBe(lines.length);
  const fresh = lines.map((line) => ({ ...line, key: {} }));
  const second = run(fresh);
  expect(second.visited).toBe(0);
  expect(second.placements).toBe(first.placements);
  expect(second.units).toBe(fresh);
  for (const change of [
    { depth: 1 },
    { breakBefore: true },
    { gapShrink: 9 },
    { columns: 2 as const },
  ]) {
    const changed = fresh.with(89, { ...fresh[89]!, ...change });
    expect(run(changed)).toEqual(plan(changed));
    expect(run(fresh)).toEqual(first);
  }
  expect(run(fresh, { ...dimensions, gap: 21 }).visited).toBe(lines.length);
});

describe("page and column flow", () => {
  it("shrinks elastic display skips before adding a page and replans the same result after an edit", () => {
    const original = [
      unit(20),
      unit(20, { gap: 10, gapShrink: 10 }),
      unit(25, { gap: 10, gapShrink: 10 }),
    ];
    const previous = plan(original);
    expect(previous.pages).toBe(1);
    expect(previous.placements.map((part) => part.height)).toEqual([20, 20, 25]);
    expect(previous.placements.map((part) => part.gap)).toEqual([0, 7.5, 7.5]);
    expect(plan(original, previous)).toBe(previous);
    const changed = original.with(2, unit(35, { gap: 10, gapShrink: 10 }));
    expect(plan(changed, previous).placements).toEqual(plan(changed).placements);
    expect(plan(changed).pages).toBe(1);
    expect(plan(original.with(2, unit(45))).pages).toBe(2);
  });
  it("releases a kept heading, compressed display or vertical fill after deleting the last line", () => {
    for (const kept of [
      [unit(60), unit(10, { keepWithNext: true })],
      [unit(40), unit(20, { gap: 10, gapShrink: 10 })],
      [unit(10), unit(0, { stretch: true })],
      [unit(45, { shrink: 10 }), unit(30)],
    ]) {
      const previous = plan([...kept, unit(20)]);
      expect(plan(kept, previous).placements).toEqual(plan(kept).placements);
    }
  });
  it("starts a chapter on a fresh page without discarding its content height", () => {
    const result = plan([unit(20), unit(30, { breakBefore: true, keepWithNext: true }), unit(20)]);
    expect(result.placements.map((part) => [part.page, part.top])).toEqual([
      [0, 10],
      [1, 130],
      [1, 160],
    ]);
  });
  it("flows from a full-width title through both columns and later pages", () => {
    const result = plan([
      unit(20),
      unit(0, { columns: 2 }),
      ...Array.from({ length: 7 }, () => unit(20)),
      unit(0, { columns: 1 }),
    ]);
    expect(result.placements.slice(2, 9).map((part) => [part.page, part.column, part.top])).toEqual(
      [
        [0, 0, 30],
        [0, 0, 50],
        [0, 0, 70],
        [0, 1, 30],
        [0, 1, 50],
        [0, 1, 70],
        [1, 0, 130],
      ],
    );
    expect(result.pages).toBe(2);
  });
  it("does not add an empty sheet at the end of a two-column region", () => {
    expect(plan([unit(0, { columns: 2 }), unit(60), unit(60), unit(0, { columns: 1 })]).pages).toBe(
      1,
    );
  });
  it("distinguishes a column break from a page break and ignores an empty initial break", () => {
    const result = plan([
      unit(0, { columns: 2 }),
      unit(0, { break: "page" }),
      unit(20),
      unit(0, { break: "column" }),
      unit(20),
      unit(0, { break: "page" }),
      unit(20),
    ]);
    expect(result.placements.map((part) => [part.page, part.column])).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 1],
      [0, 1],
      [1, 0],
      [1, 0],
    ]);
  });
  it("reserves continuation headers and footers and footnotes", () => {
    const result = plan([
      unit(40),
      unit(30, { noteHeight: 15 }),
      unit(20, { continuationHead: 10, continuationFoot: 5 }),
    ]);
    expect(result.placements[1]?.page).toBe(1);
    expect(result.placements[2]?.top).toBe(160);
    const table = plan([unit(60), unit(30, { continuationHead: 10, continuationFoot: 5 })]);
    expect(table.placements[1]?.top).toBe(140);
  });
  it("allocates explicit vertical fill before an authored break", () => {
    const result = plan([
      unit(20),
      unit(0, { stretch: true }),
      unit(10),
      unit(0, { break: "page" }),
      unit(10),
    ]);
    expect(result.placements[1]?.height).toBe(50);
    expect(result.placements[2]?.top).toBe(80);
  });
  it("makes progress past oversized atomic objects", () => {
    const result = plan([unit(250), unit(10)]);
    expect(result.placements[1]!.top).toBeGreaterThanOrEqual(result.placements[0]!.top + 250);
  });
});
