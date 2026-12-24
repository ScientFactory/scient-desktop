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
  heir: string | undefined,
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
  // The heir takes over the dragged thread's saved place.
  const rest = canonicalActiveOrder.flatMap((key) =>
    key === heir ? [] : key === lead && heir !== undefined ? [heir] : moving.has(key) ? [] : [key],
  );
  const aboveGroup = above === null ? null : groupOf(above);
  if (aboveGroup !== null && aboveGroup !== group)
    above = rest.find((key) => groupOf(key) === aboveGroup) ?? above;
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
  const { bounds } = canonicalDrop(
    placement,
    target.activeOrder,
    members,
    placement.groupOf(lead),
    undefined,
  );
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
  readonly groupOf: (key: string) => string | null;
}): ReadonlyArray<{ readonly key: string; readonly order: readonly string[] }> {
  const { keys, target, heir, groupOf } = input;
  const waiting = new Set(keys);
  return [
    ...(heir === undefined ? [] : [{ key: heir, order: [...keys, heir] }]),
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
  const heir =
    input.activeSection === "active" &&
    target.heir !== undefined &&
    input.activeKeysById.get(target.heir) != null
      ? target.heir
      : undefined;
  const saved = canonicalDrop(placement, order, [input.activeKey], target.group ?? null, heir);
  const plan = planSidebarThreadDrop({
    ...input,
    reorderableKeys: input.activeReorderableKeys ?? input.reorderableKeys,
    // A changed visual slot is a manual exception even when its saved key need not change.
    activeOrder: [],
    target: {
      ...target,
      activeOrder: saved.order,
      ...(target.bounds ? { bounds: saved.bounds } : {}),
    },
  });
  return plan.kind === "move-active"
    ? {
        ...plan,
        order,
        assignments: plan.assignments.filter(
          ({ id, orderKey }) => input.activeKeysById.get(id) !== orderKey,
        ),
      }
    : plan;
}
