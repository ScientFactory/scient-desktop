import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { planSidebarGroupMove, planSidebarThreadDrop } from "../../components/Sidebar.logic";

export function statusPlacementKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function statusDropOrderReleased(input: {
  readonly presentationPending?: boolean;
  readonly membershipChanged?: boolean;
  readonly destinationKeys: readonly string[];
  readonly before: ReadonlyMap<string, string | null>;
  readonly assigned: ReadonlyMap<string, string>;
  readonly current: ReadonlyMap<string, string | null>;
}) {
  if (input.presentationPending) return false;
  const checked = new Set([...input.destinationKeys, ...input.assigned.keys()]);
  const superseded = [...checked].some((key) => {
    if (!input.current.has(key)) return true;
    const current = input.current.get(key) ?? null;
    return current !== (input.before.get(key) ?? null) && current !== input.assigned.get(key);
  });
  return (
    input.membershipChanged === true ||
    superseded ||
    [...input.assigned].every(([key, value]) => input.current.get(key) === value)
  );
}

/** What a drop reads while status placement shows threads out of their saved order. */
export interface StatusPlacementContext {
  /** Every unpinned inbox thread in saved order, including those a filter hides. */
  readonly canonicalActiveOrder: readonly string[];
  /** The same threads in the order placement gives them, before groups gather. */
  readonly placementOrder: readonly string[];
  readonly groupOf: (key: string) => string | null;
  /** Whether a thread is, or would be, a group's oldest: members with no saved place follow it. */
  readonly leadsGroup: (key: string, group: string) => boolean;
}

type StatusDropTarget = Parameters<typeof planSidebarThreadDrop>[0]["target"] & {
  readonly group?: string | null;
};

/**
 * The shown rows that decide where `moved` goes. A group sits at its highest member, so another
 * group is only that row. Groups and ungrouped threads list apart, so neither places the other.
 */
function rowsBeside(
  shown: readonly string[],
  moved: string,
  group: string | null,
  groupOf: (key: string) => string | null,
): string[] {
  const seen = new Set<string>();
  return shown.filter((key) => {
    if (key === moved) return true;
    const own = groupOf(key);
    if (own === null || group === null) return own === group;
    const first = !seen.has(own);
    seen.add(own);
    return first || own === group;
  });
}

/** Moves `keys`, in a row, to where the drop shows them, in saved order. */
function canonicalDrop(
  context: StatusPlacementContext,
  shown: readonly string[],
  keys: readonly string[],
  group: string | null,
) {
  const { canonicalActiveOrder, placementOrder, groupOf } = context;
  const lead = keys[0]!;
  const moving = new Set(keys);
  const beside = rowsBeside(
    shown.filter((key) => key === lead || !moving.has(key)),
    lead,
    group,
    groupOf,
  );
  const index = beside.indexOf(lead);
  let above = beside[index - 1] ?? null;
  const below = beside[index + 1];
  if (above === null && below !== undefined) {
    // First among the rows a filter shows: stay below the hidden row that lists above them.
    const visible = new Set(shown);
    above =
      placementOrder
        .slice(0, Math.max(0, placementOrder.indexOf(below)))
        .findLast((key) => !visible.has(key) && (groupOf(key) === null) === (group === null)) ??
      null;
  }
  const rest = canonicalActiveOrder.filter((key) => !moving.has(key));
  const slot = above === null ? 0 : rest.indexOf(above) + 1;
  return {
    order: rest.toSpliced(slot, 0, ...keys),
    bounds: { before: rest[slot - 1] ?? null, after: rest[slot] ?? null },
  };
}

/** The order-key writes that move a thread group's heading, or null when they cannot be saved. */
export function planStatusGroupMove(
  input: Parameters<typeof planSidebarGroupMove>[0] & {
    readonly target: StatusDropTarget;
    readonly placement: StatusPlacementContext | undefined;
  },
): ReturnType<typeof planSidebarGroupMove> {
  const { members, placement, target } = input;
  const lead = members[0];
  if (placement === undefined || target.section !== "active" || lead === undefined)
    return planSidebarGroupMove(input);
  const { bounds } = canonicalDrop(placement, target.activeOrder, members, placement.groupOf(lead));
  return planSidebarGroupMove({ ...input, target: { ...target, bounds } });
}

/**
 * The remembered places a saved drop changes, in turn. The next member of a group takes the place
 * of a dragged first one, and a heading takes its members along, so a group moves only when dragged.
 */
export function statusDropPlacements(input: {
  readonly keys: readonly string[];
  readonly target: Pick<StatusDropTarget, "activeOrder" | "group">;
  readonly heir: string | undefined;
  readonly placementOrder: readonly string[];
  readonly groupOf: (key: string) => string | null;
}): ReadonlyArray<{ readonly key: string; readonly order: readonly string[] }> {
  const { keys, target, heir, placementOrder, groupOf } = input;
  const waiting = new Set(keys);
  return [
    // In the dragged thread's exact slot, which its neighbours describe once both have left it.
    ...(heir === undefined
      ? []
      : [
          {
            key: heir,
            order: placementOrder.flatMap((key) =>
              key === keys[0] ? [heir] : key === heir ? [] : [key],
            ),
          },
        ]),
    ...keys.map((key) => {
      waiting.delete(key);
      const listed = target.activeOrder.filter((other) => !waiting.has(other));
      return { key, order: rowsBeside(listed, key, target.group ?? null, groupOf) };
    }),
  ];
}

export function planStatusThreadDrop(
  input: Parameters<typeof planSidebarThreadDrop>[0] & {
    readonly target: StatusDropTarget;
    readonly placement?: StatusPlacementContext | undefined;
    /** Rows whose server can save an Active position, while status placement runs. */
    readonly activeReorderableKeys?: ReadonlySet<string> | undefined;
  },
): ReturnType<typeof planSidebarThreadDrop> {
  const { placement, target } = input;
  if (placement === undefined || target.section !== "active") return planSidebarThreadDrop(input);
  const order = target.activeOrder;
  if (
    input.activeSection === "active" &&
    target.heir === undefined &&
    order.length === input.activeOrder.length &&
    order.every((key, index) => key === input.activeOrder[index])
  )
    return { kind: "none" };
  const reorderableKeys = input.activeReorderableKeys ?? input.reorderableKeys;
  const { activeKey } = input;
  const group = target.group ?? null;
  // The dragged row is not one a filter hides, so nothing may be placed under it.
  let context: StatusPlacementContext = {
    ...placement,
    placementOrder: placement.placementOrder.filter((key) => key !== activeKey),
  };
  let keysById = input.activeKeysById;
  const kept: Array<{ readonly id: string; readonly orderKey: string }> = [];
  let limit: string | undefined;
  /** The nearer of the next saved row and `limit`. */
  const within = (bounds: { readonly before: string | null; readonly after: string | null }) => {
    if (limit === undefined) return bounds;
    const after = bounds.after === null ? null : keysById.get(bounds.after);
    return after != null && after < keysById.get(limit)! ? bounds : { ...bounds, after: limit };
  };
  /** Saves the place where a row that is not dragged shows, once the dragged one is out. */
  const keep = (key: string, shown: readonly string[], group: string | null) => {
    const place = canonicalDrop(context, shown, [key], group);
    const writes = planSidebarGroupMove({
      members: [key],
      target: {
        section: "active",
        bounds: within(place.bounds),
      },
      keysById,
      reorderableKeys,
    });
    if (writes === null) return false;
    kept.push(...writes);
    context = { ...context, canonicalActiveOrder: place.order };
    keysById = new Map([
      ...keysById,
      ...writes.map((write) => [write.id, write.orderKey] as const),
    ]);
    return true;
  };
  // The next member of a group takes the place where the group shows, not the dragged member's
  // saved one: that can be anywhere, and every other window would move the group there.
  const heir = input.activeSection === "active" ? target.heir : undefined;
  if (heir !== undefined) {
    const shown = input.activeOrder.flatMap((key) =>
      key === activeKey ? [heir] : key === heir ? [] : [key],
    );
    if (!keep(heir, shown, placement.groupOf(heir))) return { kind: "none" };
  }
  // The group's other members would follow its new oldest one, so those above it need their own.
  if (group !== null && placement.leadsGroup(activeKey, group)) {
    const waiting = new Set([activeKey, ...(target.above ?? [])]);
    for (const key of target.above ?? []) {
      waiting.delete(key);
      const shown = order.filter((other) => !waiting.has(other));
      // An offline machine's member cannot take one; the drop still joins the group.
      if (key !== heir && !keep(key, shown, group)) break;
      // Members with no saved place then list from "n" past the first one that has it (see
      // `groupMemberKeys`), so the rows of this drop stay above that.
      if (limit === undefined) {
        limit = "limit";
        keysById = new Map([...keysById, [limit, `${keysById.get(key)!}n`]]);
      }
    }
  }
  const saved = canonicalDrop(context, order, [activeKey], group);
  const { heir: _inherited, ...slot } = target;
  const plan = planSidebarThreadDrop({
    ...input,
    activeKeysById: keysById,
    reorderableKeys,
    // A changed visual slot is a manual exception even when its saved key need not change.
    activeOrder: [],
    target: {
      ...slot,
      activeOrder: saved.order,
      ...(target.bounds ? { bounds: within(saved.bounds) } : {}),
    },
  });
  if (plan.kind !== "move-active") return plan;
  return {
    ...plan,
    order,
    assignments: [
      // The dragged row is written even with its key unchanged: that renews when it was dropped.
      ...plan.assignments.filter(
        ({ id, orderKey }) => id === activeKey || keysById.get(id) !== orderKey,
      ),
      ...kept,
    ],
  };
}
