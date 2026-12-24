import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { adjacentGroupMembers } from "@t3tools/client-runtime/state/thread-groups";
import { sortActiveThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  type SidebarListItem,
} from "../../components/Sidebar.logic";
import { makeThreadFixture } from "../../test-fixtures";
import {
  planStatusGroupMove,
  planStatusThreadDrop,
  savedStatusOrders,
  statusDropOrderReleased,
  statusDropPlacements,
} from "./statusAutomaticPlacement";
import {
  EMPTY_PLACEMENT,
  reconcilePlacement,
  type PlacementState,
} from "../sections/automaticPlacement";
import { placementRow } from "../sections/placementRow";
import { automaticPlacementThreads } from "../sections/placementThreads";

const now = "2026-10-25T12:00:00.000Z";
const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");

it("builds the complete manual inbox with each environment's lifecycle capabilities", () => {
  const thread = (id: string, patch: Parameters<typeof makeThreadFixture>[0] = {}) =>
    makeThreadFixture({ id: ThreadId.make(id), environmentId: local, ...patch });
  const configs = new Map([
    [local, { environment: { capabilities: { threadSettlement: true, threadSnooze: true } } }],
  ]) as unknown as ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  const threads = [
    thread("later", { activeOrderKey: "b0", projectId: ProjectId.make("other-project") }),
    thread("first", { activeOrderKey: "a0" }),
    thread("pinned", { pinnedAt: now }),
    thread("settled", { settledOverride: "settled" }),
    thread("snoozed", { snoozedUntil: "2026-10-26T12:00:00.000Z", snoozedAt: now }),
    thread("woke", { snoozedUntil: now, snoozedAt: "2026-10-24T12:00:00.000Z" }),
    thread("old-server", {
      environmentId: remote,
      settledOverride: "settled",
      snoozedUntil: "2026-10-26T12:00:00.000Z",
    }),
    thread("archived", { archivedAt: now }),
    thread("child", {
      lineage: {
        rootThreadId: ThreadId.make("first"),
        parentThreadId: ThreadId.make("first"),
        relationshipToParent: "subagent",
      },
    }),
  ];
  expect(
    automaticPlacementThreads(threads, configs, now, new Set()).map((thread) => thread.id),
  ).toEqual(["old-server", "woke", "first", "later"]);
});

const input = () => ({
  activeKey: "a",
  activeSection: "active" as const,
  pinnedOrder: [],
  pinnedKeysById: new Map<string, string>(),
  reorderableKeys: new Set(["a", "b", "x", "hidden", "y", "shelf"]),
  activeOrder: ["a", "b", "x", "hidden", "y"],
  placement: {
    placementOrder: ["a", "b", "x", "hidden", "y"],
    groupOf: () => null,
    savedAfter: () => ({ order: ["x", "hidden", "a", "y", "b"], keys: new Map<string, string>() }),
  },
  activeKeysById: new Map([
    ["x", "d"],
    ["hidden", "g"],
    ["a", "n"],
    ["y", "t"],
    ["b", "x"],
  ]),
  target: { section: "active" as const, pinnedOrder: [], activeOrder: ["b", "a", "x", "y"] },
});

it("saves only the dragged row between canonical neighbours, retaining hidden manual positions", () => {
  const plan = planStatusThreadDrop(input());
  expect(plan.kind).toBe("move-active");
  if (plan.kind !== "move-active") throw Error("Missing drop");
  expect(plan.order).toEqual(["b", "a", "x", "y"]);
  expect(plan.assignments).toHaveLength(1);
  expect(plan.assignments[0]!.id).toBe("a");
  const keys = new Map(input().activeKeysById);
  for (const assignment of plan.assignments) keys.set(assignment.id, assignment.orderKey);
  expect([...keys.keys()].toSorted((a, b) => keys.get(a)!.localeCompare(keys.get(b)!))).toEqual([
    "x",
    "hidden",
    "y",
    "b",
    "a",
  ]);
});

it("renews a drop whose saved key does not change, while enforcing reorder support", () => {
  const base = input();
  const drop = {
    ...base,
    target: { ...base.target, activeOrder: ["b", "x", "hidden", "a", "y"] },
  };
  expect(planStatusThreadDrop(drop)).toMatchObject({
    kind: "move-active",
    assignments: [{ id: "a", orderKey: "n" }],
  });
  expect(planStatusThreadDrop({ ...drop, activeReorderableKeys: new Set(["b"]) })).toEqual({
    kind: "none",
  });
  expect(
    planStatusThreadDrop({ ...base, target: { ...base.target, activeOrder: base.activeOrder } }),
  ).toEqual({
    kind: "none",
  });
});

it("restores a shelf row at its displayed drop without saving the promoted rows' order", () => {
  const base = input();
  const plan = planStatusThreadDrop({
    ...base,
    activeKey: "shelf",
    activeSection: "settled",
    target: { ...base.target, activeOrder: ["a", "shelf", "b", "x", "y"] },
  });
  expect(plan).toMatchObject({
    kind: "move-active",
    unsettle: true,
    assignments: [{ id: "shelf" }],
  });
});

it("waits for hidden order writes too, and releases a drop superseded by another client or deletion", () => {
  const input = {
    destinationKeys: ["visible"],
    before: new Map([
      ["visible", "d"],
      ["hidden", "g"],
    ]),
    assigned: new Map([
      ["visible", "m"],
      ["hidden", "t"],
    ]),
    current: new Map([
      ["visible", "m"],
      ["hidden", "g"],
    ]),
  };
  expect(statusDropOrderReleased(input)).toBe(false);
  expect(
    statusDropOrderReleased({
      ...input,
      current: new Map(input.assigned),
      presentationPending: true,
      membershipChanged: true,
    }),
  ).toBe(false);
  expect(statusDropOrderReleased({ ...input, current: new Map(input.assigned) })).toBe(true);
  expect(
    statusDropOrderReleased({
      ...input,
      current: new Map([
        ["visible", "m"],
        ["hidden", "x"],
      ]),
    }),
  ).toBe(true);
  expect(statusDropOrderReleased({ ...input, current: new Map([["visible", "m"]]) })).toBe(true);
});

const key = (id: string) => `local:${id}`;
/** Threads named g*, h* or j* start in the group of that letter. */
const groupOf = (id: string) => (/^[ghj]/.test(id) ? id[0]! : null);
const at = (ms: number) => new Date(ms).toISOString();
type Threads = readonly ReturnType<typeof makeThreadFixture>[];

/** `created` lists threads newest first; `active` lists them most recently active first. */
const threadsOf = (created: readonly string[], active: readonly string[]): Threads =>
  created.map((id, index) => {
    const group = groupOf(id);
    return makeThreadFixture({
      id: ThreadId.make(id),
      environmentId: local,
      createdAt: at(1_000_000 - index * 1_000),
      latestUserMessageAt: at(2_000_000 - active.indexOf(id) * 1_000),
      ...(group === null ? {} : { group: { id: group, name: group } }),
    });
  });

/** One window: its threads, the places it remembers and the rows a filter hides. */
const windowOf = (threads: Threads, before: PlacementState, hidden: readonly string[] = []) => {
  const sorted = sortActiveThreadsByOrderKey(threads);
  const state = reconcilePlacement(
    before,
    [{ id: "s", rows: sorted.map((thread) => placementRow(thread, key(thread.id), now, now)) }],
    null,
    0,
  );
  const placed = state.groups[0]!.order.map((id) => sorted.find((t) => key(t.id) === id)!);
  const listed = adjacentGroupMembers(
    placed.filter((thread) => !hidden.includes(thread.id)),
    true,
  );
  const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-divider" }];
  listed.forEach((thread, index) => {
    const group = thread.group?.id;
    if (group !== undefined && listed[index - 1]?.group?.id !== group)
      items.push({ kind: "group", key: `heading:${group}`, group, section: "active" });
    items.push({
      kind: "thread",
      key: key(thread.id),
      section: "active",
      ...(group === undefined ? {} : { group }),
    });
  });
  return { sorted, state, items, shown: listed.map((thread) => key(thread.id)) };
};

/** Drops `from` on `over` and returns the threads as saved, or null when nothing changes. */
const dropped = (window: ReturnType<typeof windowOf>, from: string, over: string, time: number) => {
  const { sorted, state, items, shown } = window;
  const target = resolveSidebarDropTarget(items, from, over);
  if (target?.section !== "active" || target.activeOrder.join() === shown.join()) return null;
  const groups = new Map(sorted.map((thread) => [key(thread.id), thread.group?.id ?? null]));
  const input = {
    target,
    reorderableKeys: new Set(sorted.map((thread) => key(thread.id))),
    placement: {
      placementOrder: state.groups[0]!.order,
      groupOf: (id: string) => groups.get(id) ?? null,
      savedAfter: savedStatusOrders(sorted, sorted),
    },
  };
  const heading = from.startsWith("heading:") ? from.slice("heading:".length) : null;
  const plan =
    heading === null
      ? planStatusThreadDrop({
          ...input,
          activeKey: from,
          activeSection: "active",
          activeOrder: shown,
          pinnedOrder: [],
          pinnedKeysById: new Map(),
          activeKeysById: new Map(),
        })
      : planStatusGroupMove({
          ...input,
          members: shown.filter((id) => groups.get(id) === heading),
          keysById: new Map(),
        });
  if (plan === null || ("kind" in plan && plan.kind !== "move-active"))
    throw Error(`Refused ${from} over ${over}`);
  const writes = new Map(
    ("kind" in plan ? plan.assignments : plan).map((write) => [write.id, write.orderKey]),
  );
  const threads: Threads = sorted.map((thread) => {
    const orderKey = writes.get(key(thread.id));
    const group = target.group === null ? null : { id: target.group, name: target.group };
    return {
      ...thread,
      ...(orderKey === undefined ? {} : { activeOrderKey: orderKey, activeOrderAt: at(time) }),
      ...(key(thread.id) === from ? { group } : {}),
    };
  });
  return { threads, writes: [...writes.keys()], expected: target.activeOrder };
};

it("writes only the dragged thread between rows whose saved order is reversed", () => {
  const window = windowOf(
    threadsOf(["g2", "g1", "a", "b", "c", "x"], ["g1", "g2", "c", "a", "b", "x"]),
    EMPTY_PLACEMENT,
  );
  expect(window.shown).toEqual(["g1", "g2", "c", "a", "b", "x"].map(key));
  expect(dropped(window, key("x"), key("a"), 3_000_000)!.writes).toEqual([key("x")]);
});

it("keeps a shelved thread out of the group it is dropped on, and that group's places alone", () => {
  const threads = threadsOf(["g2", "g1", "x"], ["g2", "g1", "x"]);
  const shelved = threads.find((thread) => thread.id === "x")!;
  const window = windowOf(
    threads.filter((thread) => thread !== shelved),
    EMPTY_PLACEMENT,
  );
  const plan = planStatusThreadDrop({
    activeKey: key("x"),
    activeSection: "settled",
    activeOrder: window.shown,
    pinnedOrder: [],
    pinnedKeysById: new Map(),
    activeKeysById: new Map(),
    reorderableKeys: new Set(threads.map((thread) => key(thread.id))),
    placement: {
      placementOrder: window.state.groups[0]!.order,
      groupOf: (id) => groupOf(id.slice("local:".length)),
      savedAfter: savedStatusOrders(window.sorted, threads),
    },
    target: {
      section: "active",
      pinnedOrder: [],
      activeOrder: ["g2", "x", "g1"].map(key),
      bounds: { before: key("g2"), after: key("g1") },
      above: [key("g2")],
      group: null,
    },
  });
  expect(plan).toMatchObject({ kind: "move-active", assignments: [{ id: key("x") }] });
  expect(plan.kind === "move-active" && plan.assignments).toHaveLength(1);
});

it("moves a group's remembered place only when the group is dragged", () => {
  // The first member leaves: the next one takes its place, then it lands under `a`.
  expect(
    statusDropPlacements({
      keys: ["g1"],
      target: { activeOrder: ["g2", "a", "g1"], group: null },
      heir: "g2",
      placementOrder: ["h1", "g1", "a", "g2"],
      groupOf,
    }),
  ).toEqual([
    { key: "g2", order: ["h1", "g2", "a"] },
    { key: "g1", order: ["a", "g1"] },
  ]);
  // A heading takes every member, each under the one before it.
  expect(
    statusDropPlacements({
      keys: ["g1", "g2"],
      target: { activeOrder: ["h1", "h2", "g1", "g2", "a"], group: "g" },
      heir: undefined,
      placementOrder: [],
      groupOf,
    }),
  ).toEqual([
    { key: "g1", order: ["h1", "g1"] },
    { key: "g2", order: ["h1", "g1", "g2"] },
  ]);
});

const permutations = (ids: string[]): string[][] =>
  ids.length < 2
    ? [ids]
    : ids.flatMap((id) =>
        permutations(ids.filter((other) => other !== id)).map((rest) => [id, ...rest]),
      );

/** Every drop in a window, and how it then shows in windows that remember `states`. */
const checkDrops = (
  window: ReturnType<typeof windowOf>,
  hidden: readonly string[],
  time: number,
  states: readonly PlacementState[],
  visit: (threads: Threads, mismatch: string | null) => void,
) => {
  const ids = window.items.map(sidebarListItemId);
  for (const from of ids.slice(1)) {
    for (const over of ids) {
      const drop = dropped(window, from, over, time);
      if (drop === null) continue;
      const wrong = states
        .map((state) => windowOf(drop.threads, state, hidden).shown)
        .find((shown) => shown.join() !== drop.expected.join());
      visit(
        drop.threads,
        wrong ? `${window.shown} | ${from} over ${over}: ${wrong}, not ${drop.expected}` : null,
      );
    }
  }
};

it.each([
  { created: ["g2", "g1", "h1", "x"], hidden: [] },
  { created: ["x", "g2", "h1", "g1"], hidden: [] },
  { created: ["g3", "g2", "g1", "x"], hidden: [] },
  { created: ["g2", "g1", "h1", "x"], hidden: ["g2"] },
  { created: ["a", "g1", "b", "x"], hidden: ["a"] },
])(
  "shows every drop the same in another window and after a fresh start: $created, $hidden hidden",
  ({ created, hidden }) => {
    const mismatches: string[] = [];
    let drops = 0;
    for (const active of permutations(created)) {
      const window = windowOf(threadsOf(created, active), EMPTY_PLACEMENT, hidden);
      checkDrops(window, hidden, 3_000_000, [window.state, EMPTY_PLACEMENT], (_, mismatch) => {
        drops += 1;
        if (mismatch !== null) mismatches.push(mismatch);
      });
    }
    expect(drops).toBeGreaterThan(50);
    expect(mismatches).toEqual([]);
  },
);

// Not after a fresh start: a thread is saved under one that the second drop can take away.
it.each([
  ["g2", "g1", "x"],
  ["x", "g2", "g1"],
  ["g3", "g2", "g1"],
  ["g1", "h1", "x"],
])("shows a second drop the same in another window: %s, %s, %s", (...created) => {
  const mismatches: string[] = [];
  for (const active of permutations(created)) {
    const first = windowOf(threadsOf(created, active), EMPTY_PLACEMENT);
    checkDrops(first, [], 3_000_000, [], (threads) => {
      const second = windowOf(threads, first.state);
      checkDrops(second, [], 4_000_000, [second.state], (_, mismatch) => {
        if (mismatch !== null) mismatches.push(mismatch);
      });
    });
  }
  expect(mismatches).toEqual([]);
});
