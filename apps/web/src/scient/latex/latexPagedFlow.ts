/** Browser measurements are immutable inputs; planning never reads or writes DOM. */
export interface PagedUnit {
  readonly key: object;
  readonly height: number;
  readonly gap: number;
  readonly keepWithNext?: boolean | undefined;
  readonly break?: "page" | "column" | undefined;
  readonly breakBefore?: boolean;
  readonly columns?: 1 | 2;
  readonly stretch?: boolean;
  readonly noteHeight?: number;
  readonly continuationHead?: number;
  readonly continuationFoot?: number;
  readonly gapShrink?: number;
  /** Final formula descenders may extend below the last baseline at a page boundary. */
  readonly depth?: number;
}

export interface PagedDimensions {
  readonly height: number;
  readonly gap: number;
  readonly top: number;
  readonly bottom: number;
}

export interface PagedPlacement {
  readonly top: number;
  readonly page: number;
  readonly column: number;
  readonly height: number;
  readonly continued: boolean;
  readonly gap?: number;
  /** End within the page, before rounding to sheet boundaries. */
  readonly bottom: number;
}

export interface PagedPlan {
  readonly dimensions: PagedDimensions;
  readonly units: readonly PagedUnit[];
  readonly placements: readonly PagedPlacement[];
  readonly pages: number;
  readonly visited?: number;
  readonly labels?: readonly string[];
  readonly numbers?: readonly number[];
  readonly sheets?: readonly {
    top: number;
    left: number;
    width: number;
    height: number;
    landscape: boolean;
  }[];
}

// The planner consumes only these scalar inputs. Keep this list exhaustive as
// the unit schema evolves. Never retain the block, its key or source ranges.
const flowFields = Object.keys({
  height: true,
  gap: true,
  keepWithNext: true,
  break: true,
  breakBefore: true,
  columns: true,
  stretch: true,
  noteHeight: true,
  continuationHead: true,
  continuationFoot: true,
  gapShrink: true,
  depth: true,
} satisfies Record<Exclude<keyof PagedUnit, "key">, true>) as Exclude<keyof PagedUnit, "key">[];

/** Keep recent plans within the same total unit budget when switching papers.
 * Length selects one candidate in O(1). Reopening still measures the current DOM.
 * Reuse only a complete numerical match, before any local edits or freezing. */
export function openingFlowCache() {
  const limit = 8192;
  const plans = new Map<
    number,
    {
      dimensions: PagedDimensions;
      values: PagedUnit[(typeof flowFields)[number]][];
      placements: readonly PagedPlacement[];
      pages: number;
    }
  >();
  let retained = 0;
  return function* open(
    units: readonly PagedUnit[],
    dimensions: PagedDimensions,
  ): Generator<void, PagedPlan> {
    if (units.length < 128 || units.length > limit) return yield* planPagedFlow(units, dimensions);
    const cached = plans.get(units.length);
    if (
      cached &&
      cached.dimensions.height === dimensions.height &&
      cached.dimensions.gap === dimensions.gap &&
      cached.dimensions.top === dimensions.top &&
      cached.dimensions.bottom === dimensions.bottom
    ) {
      let index = 0;
      if (
        units.every((unit) => flowFields.every((field) => unit[field] === cached.values[index++]))
      ) {
        plans.delete(units.length);
        plans.set(units.length, cached);
        return {
          units,
          dimensions,
          placements: cached.placements,
          pages: cached.pages,
          visited: 0,
        };
      }
    }
    const plan = yield* planPagedFlow(units, dimensions);
    const values: PagedUnit[(typeof flowFields)[number]][] = [];
    for (const unit of units) for (const field of flowFields) values.push(unit[field]);
    // Other plans may have completed while this generator was suspended.
    if (plans.delete(units.length)) retained -= units.length;
    while (retained + units.length > limit) {
      const oldest = plans.keys().next().value!;
      plans.delete(oldest);
      retained -= oldest;
    }
    plans.set(units.length, {
      dimensions: { ...dimensions },
      values,
      placements: plan.placements,
      pages: plan.pages,
    });
    retained += units.length;
    return plan;
  };
}

/** Reuse identical measurements. A change can affect an earlier heading,
 * a whole column of elastic gaps or any preceding vertical fill. */
export function* planPagedFlow(
  units: readonly PagedUnit[],
  dimensions: PagedDimensions,
  previous?: PagedPlan,
  reuseMeasurements = true,
): Generator<void, PagedPlan> {
  const capacity = Math.max(1, dimensions.height - dimensions.top - dimensions.bottom);
  const stride = dimensions.height + dimensions.gap;
  const compatible =
    previous &&
    (Object.keys(dimensions) as (keyof PagedDimensions)[]).every(
      (key) => previous.dimensions[key] === dimensions[key],
    );
  const matches = (unit: PagedUnit, prior: PagedUnit) =>
    unit === prior || (reuseMeasurements && flowFields.every((key) => unit[key] === prior[key]));
  let prefix = 0;
  let suffix = units.length;
  const shift = (previous?.units.length ?? 0) - units.length;
  // Only plain single-column lines have a complete continuation state in
  // page and bottom. A later float, heading or stretch can move earlier ink.
  const plain = (unit: PagedUnit) =>
    !unit.columns &&
    !unit.stretch &&
    !unit.keepWithNext &&
    !unit.break &&
    !unit.breakBefore &&
    !unit.noteHeight &&
    !unit.gapShrink &&
    !unit.continuationHead &&
    !unit.continuationFoot;
  if (previous && compatible) {
    const count = Math.min(units.length, previous.units.length);
    while (prefix < count && matches(units[prefix]!, previous.units[prefix]!)) prefix++;
    if (prefix === units.length && shift === 0) {
      if (units.every((unit, index) => previous.units[index] === unit)) return previous;
      return { ...previous, units, visited: 0 };
    }
    if (reuseMeasurements && units.every(plain) && previous.units.every(plain)) {
      while (
        suffix > prefix &&
        suffix + shift > prefix &&
        matches(units[suffix - 1]!, previous.units[suffix + shift - 1]!)
      )
        suffix--;
    } else prefix = 0;
  }
  const placements: PagedPlacement[] = previous ? previous.placements.slice(0, prefix) : [];
  const last = placements.at(-1);
  let visited = 0;
  let page = last?.page ?? 0,
    column = 0,
    columns = 1,
    origin = 0,
    cursor = last?.bottom ?? 0,
    notes = 0;
  let deadline = performance.now() + 6;
  for (let index = prefix; index < units.length; index++) {
    if (previous && index >= suffix) {
      const prior = previous.placements[index + shift - 1];
      if (page === (prior?.page ?? 0) && cursor === (prior?.bottom ?? 0)) {
        for (let i = index + shift; i < previous.placements.length; i++)
          placements.push(previous.placements[i]!);
        break;
      }
    }
    visited++;
    // A fixed pause every 128 lines costs over 100 frames for a long book.
    if (index % 128 === 0 && performance.now() >= deadline) {
      yield;
      deadline = performance.now() + 6;
    }
    const unit = units[index]!;
    let continued = false;
    let placedGap = 0;
    const advance = (forcePage = false) => {
      if (!forcePage && columns === 2 && column === 0) column = 1;
      else {
        page++;
        column = 0;
        origin = 0;
      }
      cursor = origin;
      notes = 0;
      continued = true;
    };
    if (unit.columns !== undefined && unit.columns !== columns) {
      if (unit.columns === 1 && column === 1) {
        advance(true);
        cursor = 0;
      }
      columns = unit.columns;
      column = 0;
      origin = cursor;
    }
    if (unit.break) {
      if (cursor > origin + 0.01 || column > 0) advance(unit.break === "page");
    } else {
      if (unit.breakBefore && (cursor > origin + 0.01 || column > 0)) advance(true);
      // Oversized atomic content still makes progress; following content starts below it.
      if (cursor > capacity + 0.5) {
        page += Math.max(1, Math.ceil((cursor + dimensions.top) / stride));
        column = 0;
        origin = 0;
        cursor = 0;
        notes = 0;
        continued = true;
      } else if (cursor >= capacity - notes - 0.01) advance();
      let groupHeight = unit.height;
      let groupNotes = unit.noteHeight ?? 0;
      let group = index;
      while (
        units[group]?.keepWithNext &&
        units[group + 1] &&
        !units[group + 1]!.break &&
        units[group + 1]!.columns === undefined
      ) {
        group++;
        groupHeight += units[group]!.gap + units[group]!.height;
        groupNotes += units[group]!.noteHeight ?? 0;
      }
      if (groupHeight + groupNotes - (units[group]?.depth ?? 0) > capacity - origin) {
        groupHeight = unit.height;
        groupNotes = unit.noteHeight ?? 0;
        group = index;
      }
      const terminalDepth = units[group]?.depth ?? 0;
      let gap = cursor > origin ? unit.gap : 0;
      const overflow =
        cursor +
        gap +
        groupHeight +
        notes +
        groupNotes +
        (unit.continuationFoot ?? 0) -
        terminalDepth -
        capacity;
      if (overflow > 0.5) {
        let start = placements.length;
        while (
          start > 0 &&
          placements[start - 1]?.page === page &&
          placements[start - 1]?.column === column
        )
          start--;
        const gapAvailable = placements.slice(start).map((part, offset) => {
          const source = units[start + offset]!;
          const used = part.gap ?? source.gap;
          return Math.max(
            0,
            Math.min(used, (source.gapShrink ?? 0) - Math.max(0, source.gap - used)),
          );
        });
        const currentGap = Math.min(gap, unit.gapShrink ?? 0);
        const budget = gapAvailable.reduce((sum, amount) => sum + amount, currentGap);
        if (overflow <= budget + 0.01) {
          let shift = 0;
          for (let at = start; at < placements.length; at++) {
            const part = placements[at]!;
            const skip = (overflow * gapAvailable[at - start]!) / budget;
            shift += skip;
            placements[at] = {
              ...part,
              top: part.top - shift,
              gap: (part.gap ?? units[at]!.gap) - skip,
              bottom: part.bottom - shift,
            };
          }
          cursor -= shift;
          gap -= (overflow * currentGap) / budget;
        }
      }
      if (
        cursor + gap + groupHeight + notes + groupNotes + (unit.continuationFoot ?? 0) >
          capacity + terminalDepth + 0.5 &&
        cursor > origin + 0.5
      )
        advance();
      if (continued) cursor += unit.continuationHead ?? 0;
      else if (cursor > origin) {
        placedGap = gap;
        cursor += gap;
      }
    }
    let height = unit.height;
    if (unit.stretch) {
      let tail = 0,
        fills = 0;
      for (
        let at = index;
        at < units.length && !units[at]!.break && units[at]!.columns === undefined;
        at++
      ) {
        tail +=
          units[at]!.height + (at === index ? 0 : units[at]!.gap) + (units[at]!.noteHeight ?? 0);
        fills += Number(Boolean(units[at]!.stretch));
      }
      height += Math.max(0, capacity - cursor - notes - tail) / Math.max(1, fills);
    }
    const top = page * stride + dimensions.top + cursor;
    cursor += height;
    notes += unit.noteHeight ?? 0;
    placements.push({ top, page, column, height, continued, gap: placedGap, bottom: cursor });
  }
  let pages = 1;
  placements.forEach((part, index) => {
    if (units[index]!.columns !== undefined || units[index]!.break) return;
    pages = Math.max(
      pages,
      part.page +
        Math.max(
          1,
          Math.ceil(
            (part.bottom - (units[index]!.depth ?? 0) + dimensions.top + dimensions.bottom) /
              dimensions.height,
          ),
        ),
    );
  });
  return { dimensions, units, placements, pages, visited };
}
