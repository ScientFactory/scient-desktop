import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { activeOrderKeyAt } from "@t3tools/client-runtime/state/thread-sort";
import { resolveSidebarDropTarget, type SidebarListItem } from "../../components/Sidebar.logic";
import { makeThreadFixture } from "../../test-fixtures";
import {
  planStatusGroupMove,
  planStatusThreadDrop,
  statusDropOrderReleased,
  statusDropPlacements,
} from "./statusAutomaticPlacement";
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
    canonicalActiveOrder: ["x", "hidden", "a", "y", "b"],
    placementOrder: ["a", "b", "x", "hidden", "y"],
    groupOf: () => null,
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

it("accepts a visual manual exception with no key change, while enforcing reorder support", () => {
  const base = input();
  const drop = {
    ...base,
    target: { ...base.target, activeOrder: ["b", "x", "hidden", "a", "y"] },
  };
  expect(planStatusThreadDrop(drop)).toMatchObject({ kind: "move-active", assignments: [] });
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

/** Saved order `canonical`, shown as `placed` with group members g*, both spanning hidden rows. */
const placed = (canonical: string[], placementOrder: string[], shown: string[], from: string) => {
  const groupOf = (key: string) => (/^[gh]/.test(key) ? key[0]! : null);
  const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-divider" }];
  let open: string | null = null;
  for (const key of shown) {
    const group = groupOf(key);
    if (group !== null && group !== open)
      items.push({ kind: "group", key: `heading:${group}`, group, section: "active" });
    open = group;
    items.push({ kind: "thread", key, section: "active", ...(group === null ? {} : { group }) });
  }
  const activeKeysById = new Map(canonical.map((key, i) => [key, activeOrderKeyAt(10_000 - i)]));
  const context = { canonicalActiveOrder: canonical, placementOrder, groupOf };
  return {
    context,
    /** The saved order after dropping the row on `over`, and which rows were written. */
    drop: (over: string) => {
      const target = resolveSidebarDropTarget(items, from, over);
      if (target === null) throw Error("No target");
      const heading = from.startsWith("heading:") ? from.slice(-1) : null;
      const members = canonical.filter((key) => groupOf(key) === heading);
      const assignments =
        heading === null
          ? planStatusThreadDrop({
              activeKey: from,
              activeSection: "active",
              activeOrder: shown,
              pinnedOrder: [],
              pinnedKeysById: new Map(),
              reorderableKeys: new Set(canonical),
              activeKeysById,
              placement: context,
              target,
            })
          : planStatusGroupMove({
              members,
              target,
              keysById: activeKeysById,
              reorderableKeys: new Set(canonical),
              placement: context,
            });
      if (assignments === null || ("kind" in assignments && assignments.kind !== "move-active"))
        throw Error("Refused");
      const writes = "kind" in assignments ? assignments.assignments : assignments;
      const keys = new Map(activeKeysById);
      for (const write of writes) keys.set(write.id, write.orderKey);
      return {
        target,
        written: writes.map(({ id }) => id),
        saved: canonical.toSorted((a, b) => (keys.get(a)! < keys.get(b)! ? -1 : 1)),
      };
    },
  };
};

it("saves a drop between rows whose saved order is reversed, with a thread group listed", () => {
  const list = ["g1", "g2", "c", "a", "b", "x"];
  const { drop } = placed(["g1", "g2", "a", "b", "c", "x"], list, list, "x");
  expect(drop("a")).toMatchObject({ written: ["x"], saved: ["g1", "g2", "a", "b", "c", "x"] });
  // First of the ungrouped threads is first in saved order, not above whichever comes next.
  expect(drop("c")).toMatchObject({ written: ["x"], saved: ["x", "g1", "g2", "a", "b", "c"] });
});
it("saves a heading's move between groups shown out of their saved order", () => {
  const list = ["h1", "g1", "a"];
  const { drop } = placed(["g1", "a", "h1"], list, list, "heading:h");
  expect(drop("g1").saved).toEqual(["g1", "h1", "a"]);
});
it("keeps a drop at the top of a filtered list below the hidden thread above it", () => {
  const { drop } = placed(["a", "b", "z", "x"], ["z", "a", "b", "x"], ["a", "b", "x"], "x");
  expect(drop("a")).toMatchObject({ written: ["x"], saved: ["a", "b", "z", "x"] });
});
it("moves a group's remembered place only when the group is dragged", () => {
  const { context } = placed(["g1", "g2", "a"], ["g1", "a", "g2"], ["g1", "g2", "a"], "g1");
  const { groupOf } = context;
  // The first member leaves: the next one takes its place, then it lands under `a`.
  expect(
    statusDropPlacements({
      keys: ["g1"],
      target: { activeOrder: ["g2", "a", "g1"], group: null },
      heir: "g2",
      groupOf,
    }),
  ).toEqual([
    { key: "g2", order: ["g1", "g2"] },
    { key: "g1", order: ["a", "g1"] },
  ]);
  // A heading takes every member, each under the one before it.
  expect(
    statusDropPlacements({
      keys: ["g1", "g2"],
      target: { activeOrder: ["h1", "h2", "g1", "g2", "a"], group: "g" },
      heir: undefined,
      groupOf,
    }),
  ).toEqual([
    { key: "g1", order: ["h1", "g1"] },
    { key: "g2", order: ["h1", "g1", "g2"] },
  ]);
});
