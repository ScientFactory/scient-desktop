import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  activeSortKeys,
  sortActiveThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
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

/** Every unpinned inbox thread in saved order, and the keys that give it. */
interface SavedOrder {
  readonly order: readonly string[];
  readonly keys: ReadonlyMap<string, string>;
}

/** What a drop reads while status placement shows threads out of their saved order. */
export interface StatusPlacementContext {
  /** The inbox in the order placement gives it, before groups gather; a filter hides none of it. */
  readonly placementOrder: readonly string[];
  readonly groupOf: (key: string) => string | null;
  /** The saved order now, or once `writes` and the group of the `moved` thread are saved. */
  readonly savedAfter: (
    writes: ReadonlyMap<string, string>,
    moved?: { readonly key: string; readonly group: string | null },
  ) => SavedOrder;
}

/**
 * Reads saved orders from the shared sort. A group's members without a key take their place from
 * its others, so one write can shift several rows; only the sort itself knows which.
 */
export function savedStatusOrders(
  active: readonly EnvironmentThreadShell[],
  /** Threads of every section, whose groups hold places in Active. */
  context: readonly EnvironmentThreadShell[],
): StatusPlacementContext["savedAfter"] {
  const read = (threads: readonly EnvironmentThreadShell[]): SavedOrder => {
    const keys = new Map(
      [...activeSortKeys(threads, undefined, context)].map(
        ([thread, key]) => [statusPlacementKey(thread), key] as const,
      ),
    );
    return {
      order: sortActiveThreadsByOrderKey(threads, undefined, context).map(statusPlacementKey),
      keys,
    };
  };
  let current: SavedOrder | undefined;
  return (writes, moved) => {
    if (writes.size === 0 && moved === undefined) return (current ??= read(active));
    const now = new Date().toISOString();
    const change = (thread: EnvironmentThreadShell): EnvironmentThreadShell => {
      const key = statusPlacementKey(thread);
      const orderKey = writes.get(key);
      const { group: from, ...rest } = thread;
      const group = moved?.key !== key ? from : moved.group === null ? null : { id: moved.group };
      return {
        ...rest,
        ...(group ? { group: { name: "", ...group } } : {}),
        ...(orderKey === undefined ? {} : { activeOrderKey: orderKey, activeOrderAt: now }),
      };
    };
    const listed = new Set(active.map(statusPlacementKey));
    // A shelved thread joins the order once it has a place.
    const returning = context.filter((thread) => {
      const key = statusPlacementKey(thread);
      return writes.has(key) && !listed.has(key);
    });
    return read([...active, ...returning].map(change));
  };
}

const NO_WRITES: ReadonlyMap<string, string> = new Map();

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

/** The saved rows around where a drop shows `keys`, which move in a row. */
function savedBounds(
  saved: SavedOrder,
  { placementOrder, groupOf }: StatusPlacementContext,
  shown: readonly string[],
  keys: readonly string[],
  group: string | null,
) {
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
    // First among the rows a filter shows: stay below the hidden row that lists above them. A
    // hidden member of the moving group is no neighbour of the group.
    const visible = new Set(shown);
    const inside = group !== null && groupOf(below) === group;
    above =
      placementOrder.slice(0, Math.max(0, placementOrder.indexOf(below))).findLast((key) => {
        if (visible.has(key) || moving.has(key)) return false;
        const own = groupOf(key);
        return own === group ? inside || group === null : own !== null && group !== null;
      }) ?? null;
  }
  const rest = saved.order.filter((key) => !moving.has(key));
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
  const saved = placement.savedAfter(NO_WRITES);
  const { bounds } = savedBounds(
    saved,
    placement,
    target.activeOrder,
    members,
    placement.groupOf(lead),
  );
  return planSidebarGroupMove({
    ...input,
    keysById: new Map([...input.keysById, ...saved.keys]),
    target: { ...target, bounds },
  });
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
    /** `group` is the one the thread is in once the drop is saved. */
    readonly target: StatusDropTarget;
    readonly placement?: StatusPlacementContext | undefined;
    /** Rows whose server can save an Active position, while status placement runs. */
    readonly activeReorderableKeys?: ReadonlySet<string> | undefined;
  },
): ReturnType<typeof planSidebarThreadDrop> {
  const { activeKey, placement, target } = input;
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
  const group = target.group ?? null;
  const above = group === null ? [] : (target.above ?? []);
  const heir = input.activeSection === "active" ? target.heir : undefined;
  const ungrouped = group === null && placement.groupOf(activeKey) === null;
  // The dragged row is not one a filter hides, so nothing may be placed under it.
  const context = {
    ...placement,
    placementOrder: placement.placementOrder.filter((key) => key !== activeKey),
  };
  /** Rows beside the dragged one that need a key for it to mean the place it shows. */
  const kept = new Map<string, string>();
  // Until the dragged thread has its place, read the order without it in the group. Once the row
  // above it has a key, it holds that key meanwhile, since the group's keyless members follow both.
  const saved = (held: string | undefined): SavedOrder => {
    if (ungrouped) return placement.savedAfter(NO_WRITES);
    return held === undefined
      ? placement.savedAfter(kept, { key: activeKey, group: null })
      : placement.savedAfter(new Map([...kept, [activeKey, held]]), { key: activeKey, group });
  };
  const keep = (key: string, shown: readonly string[], keyGroup: string | null, held?: string) => {
    const from = saved(held);
    const writes = planSidebarGroupMove({
      members: [key],
      target: {
        section: "active",
        bounds: savedBounds(from, context, shown, [key], keyGroup).bounds,
      },
      keysById: new Map([...input.activeKeysById, ...from.keys]),
      reorderableKeys,
    });
    for (const { id, orderKey } of writes ?? []) kept.set(id, orderKey);
    return writes !== null;
  };
  const { heir: _kept, ...slot } = target;
  const drop = (held: string | undefined) => {
    const from = saved(held);
    const place = savedBounds(from, context, order, [activeKey], group);
    return planSidebarThreadDrop({
      ...input,
      activeKeysById: new Map([...input.activeKeysById, ...from.keys]),
      reorderableKeys,
      // A changed visual slot is a manual exception even when its saved key need not change.
      activeOrder: [],
      target: {
        ...slot,
        activeOrder: place.order,
        ...(target.bounds ? { bounds: place.bounds } : {}),
      },
    });
  };
  // The next member of a group takes the place where the group shows, not the dragged member's
  // saved one: that can be anywhere, and every other window would move the group there.
  if (heir !== undefined) {
    const shown = input.activeOrder.flatMap((key) =>
      key === activeKey ? [heir] : key === heir ? [] : [key],
    );
    if (!keep(heir, shown, placement.groupOf(heir))) return { kind: "none" };
  }
  const last = above.at(-1);
  let plan = drop(last === undefined ? undefined : kept.get(last));
  if (last !== undefined && plan.kind === "move-active") {
    const own = plan.assignments.find(({ id }) => id === activeKey)?.orderKey;
    const after =
      own === undefined
        ? []
        : placement.savedAfter(new Map([...kept, [activeKey, own]]), { key: activeKey, group })
            .order;
    // Saving its place can shift keyless members past it. Those above it then need their own.
    if (after[after.indexOf(activeKey) - 1] !== last) {
      const waiting = new Set([activeKey, ...above]);
      let held: string | undefined;
      for (const key of above) {
        waiting.delete(key);
        const shown = order.filter((other) => !waiting.has(other));
        // An offline machine's member cannot take one; the drop still joins the group.
        if (key !== heir && !keep(key, shown, group, held)) break;
        held = kept.get(key);
      }
      plan = drop(held);
    }
  }
  if (plan.kind !== "move-active") return plan;
  return {
    ...plan,
    order,
    // The dragged row is written even with its key unchanged: that renews when it was dropped.
    // It goes last, so a window that sees one write at a time finds its neighbours in place.
    assignments: [
      ...[...kept].map(([id, orderKey]) => ({ id, orderKey })),
      ...plan.assignments.filter(
        ({ id, orderKey }) => id === activeKey || input.activeKeysById.get(id) !== orderKey,
      ),
    ],
  };
}
