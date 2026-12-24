const REVIEW_PLACEMENT_DELAY_MS = 3_000;

export interface PlacementRow {
  readonly key: string;
  readonly eligible: boolean;
  readonly orderKey: string | null;
  /** Last activity in ms. Newer than the saved one on an inactive row: it worked unobserved. */
  readonly activityAt: number;
  /** The user gave it a place, and it has not been active since. */
  readonly arranged: boolean;
}

export interface PlacementInput {
  readonly id: string;
  readonly rows: readonly PlacementRow[];
}

export interface PlacementGroup {
  readonly id: string;
  readonly order: readonly string[];
  /** The active block, kept at the top. */
  readonly upper: readonly string[];
  /** Active threads dragged below inactive ones; they stay put until they go inactive. */
  readonly aside: readonly string[];
  readonly rows: readonly PlacementRow[];
}

export interface PlacementState {
  readonly groups: readonly PlacementGroup[];
  readonly pending: readonly { readonly key: string; readonly dueAt: number | null }[];
}

export const EMPTY_PLACEMENT: PlacementState = { groups: [], pending: [] };

/**
 * Place just the moved row in canonical order, preserving every other row: under the row shown
 * above it, or first. "First" must not mean "above the next row", which can sit anywhere in
 * canonical order and would later read as a place under some unrelated row.
 */
export function manualOrderForPlacement(
  canonical: readonly string[],
  displayed: readonly string[],
  moved: string,
): string[] {
  const order = canonical.filter((key) => key !== moved);
  const present = new Set(order);
  const above = displayed.slice(0, displayed.indexOf(moved)).findLast((key) => present.has(key));
  order.splice(above === undefined ? 0 : order.indexOf(above) + 1, 0, moved);
  return order;
}

/** Place a dropped row in the remembered order, whose rows a filter can hide from `displayed`. */
function placeAsShown(
  order: readonly string[],
  displayed: readonly string[],
  moved: string,
): string[] {
  const present = new Set(order);
  const index = displayed.indexOf(moved);
  if (displayed.slice(0, index).some((key) => key !== moved && present.has(key)))
    return manualOrderForPlacement(order, displayed, moved);
  const rest = order.filter((key) => key !== moved);
  const below = displayed.slice(index + 1).find((key) => present.has(key));
  rest.splice(below === undefined ? 0 : rest.indexOf(below), 0, moved);
  return rest;
}

/**
 * Merge inactive rows into the inactive rows below the active block, each above the first one
 * that was active less recently. Only `anchors`, rows nobody arranged, are compared: an arranged
 * row says nothing about recency and stays under the row above it.
 */
function mergeByActivity(
  order: readonly string[],
  upper: ReadonlySet<string>,
  incoming: readonly PlacementRow[],
  anchors: ReadonlyMap<string, number>,
): string[] {
  if (incoming.length === 0) return [...order];
  const moving = new Set(incoming.map((row) => row.key));
  const queue = incoming.toSorted((left, right) => right.activityAt - left.activityAt);
  const rest = order.filter((key) => !moving.has(key));
  const boundary = rest.findLastIndex((key) => upper.has(key)) + 1;
  const merged = rest.slice(0, boundary);
  let anchored = false;
  let next = 0;
  for (const key of rest.slice(boundary)) {
    const activityAt = anchors.get(key);
    if (activityAt !== undefined) {
      anchored = true;
      while (next < queue.length && queue[next]!.activityAt > activityAt)
        merged.push(queue[next++]!.key);
    }
    merged.push(key);
  }
  const older = queue.slice(next).map((row) => row.key);
  return anchored ? [...merged, ...older] : merged.toSpliced(boundary, 0, ...older);
}

function atBoundary(order: readonly string[], upper: ReadonlySet<string>, key: string): string[] {
  const rest = order.filter((id) => id !== key);
  const last = rest.findLastIndex((id) => upper.has(id));
  rest.splice(last + 1, 0, key);
  return rest;
}

/**
 * Classify a dropped row: an active one within or just below the block stays in it; lower,
 * below inactive rows, it is set aside, and later arrivals no longer join beneath it.
 */
function placeDropped(
  seen: readonly string[],
  upper: Set<string>,
  aside: Set<string>,
  key: string,
  eligible: boolean,
) {
  upper.delete(key);
  aside.delete(key);
  if (!eligible) return;
  const lastUpper = seen.findLastIndex((id) => upper.has(id));
  (seen.indexOf(key) <= lastUpper + 1 ? upper : aside).add(key);
}

/** `awaited` are set-aside rows from an older save that no thread list has supplied yet. */
function keepRows(
  group: PlacementGroup,
  rows: readonly PlacementRow[],
  awaited: readonly string[],
): PlacementGroup {
  const kept = new Set(rows.map((row) => row.key));
  const keep = (keys: readonly string[]) => keys.filter((key) => kept.has(key));
  return {
    ...group,
    rows,
    order: keep(group.order),
    upper: keep(group.upper),
    aside: [...keep(group.aside), ...awaited],
  };
}

/**
 * Reconcile complete membership. Filtering/collapse never enters this model. Rows of an
 * environment without a live thread list (`isFrozen`) keep their last known state: they are
 * neither re-judged from a stale copy nor forgotten while missing.
 */
export function reconcilePlacement(
  state: PlacementState,
  input: readonly PlacementInput[],
  openKey: string | null,
  now: number,
  isFrozen: (key: string) => boolean = () => false,
): PlacementState {
  const pending = new Map(state.pending.map((entry) => [entry.key, entry.dueAt]));
  const retainedPending = new Map<string, number | null>();
  const listed = new Set(input.flatMap((group) => group.rows.map((row) => row.key)));
  const awaitedAside = (group: PlacementGroup | undefined) => {
    if (group === undefined || group.aside.length === 0) return [];
    const seen = new Set(group.rows.map((row) => row.key));
    return group.aside.filter((key) => !seen.has(key) && !listed.has(key));
  };
  const groups = input.map(({ id, rows: current }): PlacementGroup => {
    const previous = state.groups.find((group) => group.id === id);
    const oldRows = new Map(previous?.rows.map((row) => [row.key, row]));
    const rows = [
      ...current.map((row) => (isFrozen(row.key) ? (oldRows.get(row.key) ?? row) : row)),
      ...(previous?.rows.filter((row) => isFrozen(row.key) && !listed.has(row.key)) ?? []),
    ];
    const keys = rows.map((row) => row.key);
    const known = new Set(keys);
    const eligible = new Set(rows.flatMap((row) => (row.eligible ? [row.key] : [])));
    // A list that empties at once is loading, not cleared; forgetting its order would lose every
    // place. Rows that really left are pruned when the next one is listed.
    if (rows.length === 0 && previous !== undefined)
      return keepRows(
        previous,
        previous.rows.filter((row) => !listed.has(row.key)),
        awaitedAside(previous),
      );
    let order = (previous?.order ?? []).filter((key) => known.has(key));
    const departures = new Set<string>();
    const upper = new Set(previous?.upper.filter((key) => known.has(key)));
    const aside = new Set(previous?.aside.filter((key) => known.has(key)));
    const arrivals = new Set<string>();
    /** Inactive rows whose place follows their activity: unseen, or active while unobserved. */
    const incoming: PlacementRow[] = [];
    /** Unseen rows the user gave a place, which follow the row above them in canonical order. */
    const placed = new Set<string>();
    /** Known rows dropped elsewhere, which do the same. */
    const moved = new Set<string>();
    const addUnseen = (row: PlacementRow) => {
      if (row.arranged || aside.has(row.key)) placed.add(row.key);
      else incoming.push(row);
    };
    for (const row of rows) {
      const old = oldRows.get(row.key);
      if (isFrozen(row.key)) {
        // No transitions; a review deadline waits until the environment is live again.
        if (pending.has(row.key)) retainedPending.set(row.key, pending.get(row.key) ?? null);
        if (old === undefined) addUnseen(row);
        continue;
      }
      if (row.eligible) {
        if (aside.has(row.key)) {
          if (old === undefined) addUnseen(row);
        } else if (!upper.has(row.key)) {
          order = atBoundary(order, upper, row.key);
          upper.add(row.key);
          arrivals.add(row.key);
        }
      } else if (aside.delete(row.key)) {
        // A set-aside thread that goes inactive stays where it was dropped.
        if (old === undefined) addUnseen(row);
      } else if (upper.has(row.key)) {
        if (row.key === openKey) retainedPending.set(row.key, null);
        else {
          const held = pending.has(row.key);
          const deadline = pending.get(row.key) ?? now + REVIEW_PLACEMENT_DELAY_MS;
          if (held && deadline > now) retainedPending.set(row.key, deadline);
          else {
            upper.delete(row.key);
            departures.add(row.key);
          }
        }
      } else if (old === undefined) addUnseen(row);
      // It worked and was read while this view was hidden or closed. A drop made since then holds.
      else if (!row.arranged && row.activityAt > old.activityAt) incoming.push(row);
      // Server-backed manual movement from another view/window is a drop like a local one. A drop
      // back on its last place keeps the key and only renews the arrangement.
      if (
        old !== undefined &&
        (old.orderKey !== row.orderKey || (row.arranged && !old.arranged)) &&
        // Active since the drop: placed by that activity above.
        (row.arranged || !row.eligible) &&
        incoming.at(-1) !== row
      ) {
        moved.add(row.key);
        retainedPending.delete(row.key);
        departures.delete(row.key);
        // Its place is the drop's, so it does not re-form the block as an arrival would.
        arrivals.delete(row.key);
      }
    }
    // Prepend a simultaneous departure batch, most recent first, else in its visible order.
    const activityAt = new Map(rows.map((row) => [row.key, row.activityAt]));
    for (const key of order
      .filter((key) => departures.has(key))
      .toSorted((left, right) => activityAt.get(right)! - activityAt.get(left)!)
      .toReversed())
      order = atBoundary(order, upper, key);
    order = mergeByActivity(
      order,
      upper,
      incoming,
      new Map(
        rows.flatMap((row) =>
          row.arranged || moved.has(row.key) || upper.has(row.key) || aside.has(row.key)
            ? []
            : [[row.key, row.activityAt] as const],
        ),
      ),
    );
    // Last and in canonical order, so the row each one follows already has its place.
    if (placed.size > 0 || moved.size > 0) {
      keys.forEach((key, index) => {
        if (moved.has(key)) {
          order = manualOrderForPlacement(order, keys, key);
          placeDropped(order, upper, aside, key, eligible.has(key));
        }
        if (!placed.has(key)) return;
        // Under an active row, an inactive one starts the inactive rows rather than split the block.
        const above = keys[index - 1];
        if (above === undefined || upper.has(above)) order = atBoundary(order, upper, key);
        else order.splice(order.indexOf(above) + 1, 0, key);
      });
    }
    // An arrival re-forms the block at the top, above inactive threads dragged there.
    if (arrivals.size > 0)
      order = [...order.filter((key) => upper.has(key)), ...order.filter((key) => !upper.has(key))];
    return {
      id,
      rows,
      order,
      upper: order.filter((key) => upper.has(key)),
      aside: [
        ...order.filter((key) => aside.has(key)),
        ...awaitedAside(previous).filter((key) => isFrozen(key)),
      ],
    };
  });
  // A frozen environment's whole section can be missing too; keep it as it was, minus
  // rows now listed elsewhere.
  const carried = state.groups.flatMap((group) => {
    if (
      input.some((entry) => entry.id === group.id) ||
      !group.rows.every((row) => isFrozen(row.key))
    )
      return [];
    const rows = group.rows.filter((row) => !listed.has(row.key));
    const kept = new Set(rows.map((row) => row.key));
    for (const key of kept)
      if (pending.has(key)) retainedPending.set(key, pending.get(key) ?? null);
    const awaited = awaitedAside(group).filter((key) => isFrozen(key));
    return rows.length === 0 && awaited.length === 0 ? [] : [keepRows(group, rows, awaited)];
  });
  const next = {
    groups: [...groups, ...carried],
    pending: [...retainedPending].map(([key, dueAt]) => ({ key, dueAt })),
  };
  return JSON.stringify(next) === JSON.stringify(state) ? state : next;
}

/**
 * Each group's order before the layout effect reconciles: the same reconciliation, with known
 * rows' order keys held for the acknowledgement bridges, and every row held while not `live`.
 */
export function displayedPlacementOrders(
  state: PlacementState,
  input: readonly PlacementInput[],
  openKey: string | null,
  now: number,
  isFrozen: (key: string) => boolean,
  live: boolean,
): ReadonlyMap<string, readonly string[]> {
  const saved = new Map(
    state.groups.flatMap((group) => group.rows.map((row) => [row.key, row.orderKey] as const)),
  );
  const next = reconcilePlacement(
    state,
    input.map((group) => ({
      ...group,
      rows: group.rows.map((row) =>
        saved.has(row.key) ? { ...row, orderKey: saved.get(row.key)! } : row,
      ),
    })),
    openKey,
    now,
    live ? isFrozen : () => true,
  );
  return new Map(next.groups.map((group) => [group.id, group.order]));
}

/** `items` in placement order; items outside it keep their relative order at the end. */
export function sortByPlacement<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  order: readonly string[],
): T[] {
  const rank = new Map(order.map((key, index) => [key, index]));
  return items.toSorted(
    (left, right) => (rank.get(keyOf(left)) ?? Infinity) - (rank.get(keyOf(right)) ?? Infinity),
  );
}

/** Commit an acknowledged manual drop; pending review demotion must never undo it. */
export function manuallyPlaceThread(
  state: PlacementState,
  groupId: string,
  displayedOrder: readonly string[],
  key: string,
  currentRows: readonly PlacementInput[],
  isFrozen: (key: string) => boolean = () => false,
): PlacementState {
  const listed = new Set(currentRows.flatMap((entry) => entry.rows.map((row) => row.key)));
  const groups = state.groups.map((group) => {
    const current = currentRows.find((entry) => entry.id === group.id)?.rows;
    const saved = new Map(group.rows.map((row) => [row.key, row]));
    // Frozen rows keep the state reconciliation held, including rows it kept while missing.
    const rows =
      current === undefined
        ? group.rows
        : [
            ...current.map((row) =>
              row.key !== key && isFrozen(row.key) ? (saved.get(row.key) ?? row) : row,
            ),
            ...group.rows.filter((row) => !listed.has(row.key)),
          ];
    if (group.id !== groupId) {
      return {
        ...group,
        rows,
        order: group.order.filter((id) => id !== key),
        upper: group.upper.filter((id) => id !== key),
        aside: group.aside.filter((id) => id !== key),
      };
    }
    const order = placeAsShown(group.order, displayedOrder, key);
    const upper = new Set(group.upper);
    const aside = new Set(group.aside);
    // Judged by the rows the user saw; a filter's hidden rows must not set the drop aside.
    const placed = new Set(order);
    placeDropped(
      displayedOrder.filter((id) => placed.has(id)),
      upper,
      aside,
      key,
      rows.find((row) => row.key === key)?.eligible === true,
    );
    const known = new Set(rows.map((row) => row.key));
    return {
      ...group,
      rows,
      order,
      upper: order.filter((id) => upper.has(id)),
      aside: [
        ...order.filter((id) => aside.has(id)),
        ...group.aside.filter((id) => !known.has(id)),
      ],
    };
  });
  return { groups, pending: state.pending.filter((entry) => entry.key !== key) };
}

/** Persist only positions and eligibility; timers are revalidated, never replayed after restart. */
export function readPlacement(value: unknown): PlacementState {
  if (
    typeof value !== "object" ||
    value === null ||
    !("groups" in value) ||
    !Array.isArray(value.groups)
  )
    return EMPTY_PLACEMENT;
  const groups: PlacementGroup[] = [];
  let count = 0;
  for (const group of value.groups) {
    if (
      typeof group !== "object" ||
      group === null ||
      typeof group.id !== "string" ||
      !Array.isArray(group.rows) ||
      !Array.isArray(group.order) ||
      !Array.isArray(group.upper)
    )
      continue;
    const rows: PlacementRow[] = [];
    for (const row of group.rows) {
      if (
        typeof row !== "object" ||
        row === null ||
        typeof row.key !== "string" ||
        typeof row.eligible !== "boolean" ||
        !(row.orderKey === null || typeof row.orderKey === "string")
      )
        continue;
      if (++count > 10_000) return EMPTY_PLACEMENT;
      // Saved before activity was recorded: which rows missed a move cannot be told apart, so the
      // group reseeds from its live rows, keeping only which ones the user set aside.
      if (typeof row.activityAt !== "number" || typeof row.arranged !== "boolean") continue;
      rows.push({
        key: row.key,
        eligible: row.eligible,
        orderKey: row.orderKey,
        activityAt: row.activityAt,
        arranged: row.arranged,
      });
    }
    const known = new Set(rows.map((row) => row.key));
    const strings = (list: unknown) => [
      ...new Set(
        (Array.isArray(list) ? (list as unknown[]) : []).filter(
          (key: unknown): key is string => typeof key === "string",
        ),
      ),
    ];
    const order = strings(group.order).filter((key) => known.has(key));
    const upper = strings(group.upper).filter((key) => known.has(key));
    // Set-aside rows can wait for a thread list to supply them; see `keepRows`.
    const aside = strings(group.aside).filter((key) => !upper.includes(key));
    if (order.length > 0 || aside.length > 0)
      groups.push({ id: group.id, rows, order, upper, aside });
  }
  return { groups, pending: [] };
}
