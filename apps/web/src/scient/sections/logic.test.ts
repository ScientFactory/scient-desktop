import { ThreadSectionId } from "@t3tools/contracts/baseSchemas";
import type { ThreadSection } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vitest";

import {
  combinedSectionLayoutOrder,
  environmentGroupOrder,
  groupThreadsBySection,
  mergeListedGroupOrder,
  sectionGroupId,
  sectionGroupIdsInProjectScope,
  sectionRefFromGroupId,
  arrangeSectionRows,
  planSectionsThreadDrop,
  planSectionsThreadGroupDrop,
  threadGroupHeadingId,
  withThreadGroupHeadings,
  type SectionsThreadGroups,
  resolveSectionDragOrder,
  resolveSectionsDropTarget,
  sectionHeaderItemId,
  expandSectionDropOrder,
  type SectionsLifecycle,
  type SectionsListItem,
} from "./logic";
import {
  GENERAL_SECTION_GROUP_ID,
  catalogWithCreatedSection,
  catalogWithOccupiedSection,
  catalogWithRenamedSection,
  catalogWithRestoredSection,
  catalogWithoutSection,
  layoutFromGroupOrder,
  sectionLayoutOrder,
  readThreadSections,
  sweepEmptySections,
} from "@t3tools/shared/threadSectionCatalog";

const sid = (id: string) => ThreadSectionId.make(id);
const section = (id: string, name: string, order: number): ThreadSection => ({
  id: sid(id),
  name,
  order,
});
const RESEARCH = section("research", "Research", 0);
const PERMA = section("perma", "Perma", 1);

describe("catalog edits", () => {
  it("creates a section at the end, reusing an existing name case-insensitively", () => {
    const created = catalogWithCreatedSection([RESEARCH], "  To   look at ", sid("new"));
    expect(created.created).toBe(true);
    expect(created.section).toEqual({ id: "new", name: "To look at", order: 1 });
    expect(created.catalog.map((entry) => entry.id)).toEqual(["research", "new"]);

    const reused = catalogWithCreatedSection([RESEARCH], "research", sid("other"));
    expect(reused.created).toBe(false);
    expect(reused.section).toBe(RESEARCH);
  });

  it("reads older lowercase names capitalized, and edits save them that way", () => {
    const hello = section("hello", "hello", 0);
    expect(readThreadSections([PERMA, hello]).map((entry) => entry.name)).toEqual([
      "Hello",
      "Perma",
    ]);
    // Already-normal entries keep their identity.
    expect(readThreadSections([RESEARCH])[0]).toBe(RESEARCH);
    const created = catalogWithCreatedSection([hello], "notes", sid("notes"));
    expect(created.catalog.map((entry) => entry.name)).toEqual(["Hello", "Notes"]);
  });

  it("renames, rejecting a name another section already uses", () => {
    expect(catalogWithRenamedSection([RESEARCH, PERMA], "perma", "PERMA ")).toEqual({
      kind: "renamed",
      catalog: [RESEARCH, { ...PERMA, name: "PERMA" }],
    });
    expect(catalogWithRenamedSection([RESEARCH, PERMA], "perma", "Perma")).toEqual({
      kind: "unchanged",
    });
    expect(catalogWithRenamedSection([RESEARCH, PERMA], "perma", "research").kind).toBe(
      "duplicate",
    );
    expect(catalogWithRenamedSection([RESEARCH], "missing", "x").kind).toBe("missing");
  });

  it("removes and restores a section, keeping General beside the same neighbors", () => {
    const later = section("later", "Later", 2);
    // Layout: Research, Perma, General, Later.
    const removed = catalogWithoutSection([RESEARCH, PERMA, later], 2, "perma");
    expect(removed.catalog.map((entry) => [entry.id, entry.order])).toEqual([
      ["research", 0],
      ["later", 1],
    ]);
    expect(removed.generalIndex).toBe(1);
    const restored = catalogWithRestoredSection(removed.catalog, removed.removed!);
    expect(restored.catalog.map((entry) => entry.id)).toEqual(["research", "perma", "later"]);
    expect(restored.generalIndex).toBe(2);
  });

  it("applies a dragged order that places General among the sections", () => {
    const later = section("later", "Later", 2);
    const layout = layoutFromGroupOrder(
      [RESEARCH, PERMA, later],
      ["perma", GENERAL_SECTION_GROUP_ID, "research"],
    );
    // Sections the drag did not know about keep their place at the end.
    expect(layout.catalog.map((entry) => [entry.id, entry.order])).toEqual([
      ["perma", 0],
      ["research", 1],
      ["later", 2],
    ]);
    expect(layout.generalIndex).toBe(1);
  });
});

/** A section's group id in environment `a`, the environment most tests use. */
const g = (sectionId: string, environmentId = "a") => sectionGroupId({ environmentId, sectionId });

describe("section group ids", () => {
  it("names a section by its id and environment, and reads both back", () => {
    for (const ref of [
      { environmentId: "a", sectionId: "research" },
      { environmentId: "ssh:host@lab", sectionId: "odd@id:with/parts" },
    ]) {
      const groupId = sectionGroupId(ref);
      // Never a scoped thread key, and never General.
      expect(groupId).not.toContain(":");
      expect(groupId).not.toBe(GENERAL_SECTION_GROUP_ID);
      expect(sectionRefFromGroupId(groupId)).toEqual(ref);
    }
    expect(sectionRefFromGroupId(GENERAL_SECTION_GROUP_ID)).toBeNull();
    expect(sectionRefFromGroupId("research")).toBeNull();
    expect(sectionRefFromGroupId("%E0%A4%A@a")).toBeNull();
  });
});

describe("groupThreadsBySection", () => {
  const thread = (id: string, sectionId: string | null, environmentId = "a") => ({
    id,
    environmentId,
    sectionId,
  });
  const layout = (generalIndex: number, sections = [RESEARCH, PERMA], environmentId = "a") => ({
    environmentId,
    sections,
    generalIndex,
  });

  it("files unknown sections under General, keeps pinned rows first and shows empty sections", () => {
    const groups = groupThreadsBySection({
      layouts: [layout(0)],
      pinned: [thread("p1", "perma")],
      active: [thread("a1", "perma"), thread("a2", "deleted"), thread("a3", null)],
    });
    expect(groups.map((group) => [group.id, group.threads.map((entry) => entry.id)])).toEqual([
      [GENERAL_SECTION_GROUP_ID, ["a2", "a3"]],
      [g("research"), []],
      [g("perma"), ["p1", "a1"]],
    ]);
    expect(groups.map((group) => group.environmentId)).toEqual([null, "a", "a"]);
  });

  it("places General at its stored position, clamped to the list", () => {
    const ids = (generalIndex: number) =>
      groupThreadsBySection({ layouts: [layout(generalIndex)], pinned: [], active: [] }).map(
        (group) => group.id,
      );
    expect(ids(1)).toEqual([g("research"), GENERAL_SECTION_GROUP_ID, g("perma")]);
    expect(ids(9)).toEqual([g("research"), g("perma"), GENERAL_SECTION_GROUP_ID]);
  });

  it("resolves a thread's section only in its own environment's catalog", () => {
    const groups = groupThreadsBySection({
      layouts: [layout(2), layout(1, [RESEARCH], "b")],
      pinned: [],
      active: [
        thread("on-a", "research", "a"),
        thread("on-b", "research", "b"),
        // Filed by a client that resolved it against another catalog.
        thread("foreign", "perma", "b"),
        // An environment without a catalog has no sections.
        thread("old", "research", "old"),
      ],
    });
    expect(groups.map((group) => [group.id, group.threads.map((entry) => entry.id)])).toEqual([
      [g("research", "a"), ["on-a"]],
      [g("perma", "a"), []],
      [g("research", "b"), ["on-b"]],
      [GENERAL_SECTION_GROUP_ID, ["foreign", "old"]],
    ]);
  });
});

describe("combining environments' layouts", () => {
  const A = { environmentId: "a", sections: [RESEARCH, PERMA], generalIndex: 1 };
  const B = {
    environmentId: "b",
    sections: [section("x", "X", 0), section("y", "Y", 1)],
    generalIndex: 2,
  };

  it("lists each environment's sections around one General, keeping each order", () => {
    expect(combinedSectionLayoutOrder([A, B])).toEqual([
      g("research"),
      g("x", "b"),
      g("y", "b"),
      GENERAL_SECTION_GROUP_ID,
      g("perma"),
    ]);
    // One environment reads exactly as its own layout.
    expect(combinedSectionLayoutOrder([A])).toEqual(
      sectionLayoutOrder(A.sections, A.generalIndex).map((id) =>
        id === GENERAL_SECTION_GROUP_ID ? id : g(id),
      ),
    );
    expect(combinedSectionLayoutOrder([])).toEqual([GENERAL_SECTION_GROUP_ID]);
  });

  it("round-trips: a split order rebuilds each environment's stored layout", () => {
    const combined = combinedSectionLayoutOrder([A, B]);
    for (const layout of [A, B]) {
      const own = environmentGroupOrder(layout.environmentId, combined)!;
      const rebuilt = layoutFromGroupOrder(layout.sections, own);
      expect(rebuilt.generalIndex).toBe(layout.generalIndex);
      expect(rebuilt.catalog.map((entry) => entry.id)).toEqual(
        layout.sections.map((entry) => entry.id),
      );
    }
  });
});

describe("Sections view drops", () => {
  const header = (groupId: string): SectionsListItem => ({
    kind: "header",
    id: sectionHeaderItemId(groupId),
    groupId,
  });
  const row = (id: string, lifecycle: SectionsLifecycle, groupId: string | null) =>
    ({ kind: "thread", id, lifecycle, groupId }) as const;
  const items: SectionsListItem[] = [
    header("research"),
    row("r-pin", "pinned", "research"),
    row("r1", "active", "research"),
    row("r2", "active", "research"),
    header("perma"),
    row("p1", "active", "perma"),
    header(GENERAL_SECTION_GROUP_ID),
    row("o1", "active", GENERAL_SECTION_GROUP_ID),
    { kind: "shelf", id: "snoozed", shelf: "snoozed" },
    row("z1", "snoozed", null),
    { kind: "shelf", id: "settled", shelf: "settled" },
    row("s1", "settled", null),
  ];
  const lifecycleByKey = new Map(
    items.flatMap((item) => (item.kind === "thread" ? [[item.id, item.lifecycle] as const] : [])),
  );
  const keys = new Map<string, string | null>([
    ["r1", "g"],
    ["r2", "m"],
    ["p1", "t"],
    ["o1", "w"],
  ]);
  const orderOf = (groupId: string) =>
    items.flatMap((item) => (item.kind === "thread" && item.groupId === groupId ? [item.id] : []));
  const plan = (activeId: string, overId: string) => {
    const source = items.find((item) => item.id === activeId);
    if (source?.kind !== "thread") throw new Error("not a row");
    const target = resolveSectionsDropTarget(items, activeId, overId);
    if (target === null) return null;
    return planSectionsThreadDrop({
      source: {
        key: activeId,
        lifecycle: source.lifecycle,
        groupId: source.groupId,
        pinned: source.lifecycle === "pinned",
      },
      target,
      targetOrderBefore: target.kind === "section" ? orderOf(target.groupId) : [],
      lifecycleByKey,
      pinnedKeysById: new Map(),
      activeKeysById: keys,
      toSectionId: (groupId) => (groupId === GENERAL_SECTION_GROUP_ID ? null : sid(groupId)),
    });
  };

  it.each(["o1", "r1"])(
    "appends %s after the final row without depending on drag direction",
    (source) => {
      expect(resolveSectionsDropTarget(items, source, "r2", "after")).toEqual({
        kind: "section",
        groupId: "research",
        order: source === "r1" ? ["r-pin", "r2", "r1"] : ["r-pin", "r1", "r2", source],
      });
    },
  );

  it("places rows before or after the same neighbour from either direction", () => {
    const list = [
      header("above"),
      row("up", "active", "above"),
      header("target"),
      row("a", "active", "target"),
      row("b", "active", "target"),
      header("below"),
      row("down", "active", "below"),
    ];
    for (const source of ["up", "down"]) {
      expect(resolveSectionsDropTarget(list, source, "b", "before")).toEqual({
        kind: "section",
        groupId: "target",
        order: ["a", source, "b"],
      });
      expect(resolveSectionsDropTarget(list, source, "b", "after")).toEqual({
        kind: "section",
        groupId: "target",
        order: ["a", "b", source],
      });
      expect(resolveSectionsDropTarget(list, source, "a", "after")).toEqual({
        kind: "section",
        groupId: "target",
        order: ["a", source, "b"],
      });
    }
  });

  it("appends a pinned row only within the pinned group", () => {
    const list = [
      header("research"),
      row("p1", "pinned", "research"),
      row("p2", "pinned", "research"),
      row("a1", "active", "research"),
      header("other"),
      row("p3", "pinned", "other"),
    ];
    expect(resolveSectionsDropTarget(list, "p3", "a1", "after")).toEqual({
      kind: "section",
      groupId: "research",
      order: ["p1", "p2", "p3", "a1"],
    });
  });

  it("resolves every row insertion side across sections and lifecycle groups", () => {
    const list: SectionsListItem[] = ["above", "target", "below"].flatMap((group) => [
      header(group),
      row(`${group}-p1`, "pinned", group),
      row(`${group}-p2`, "pinned", group),
      row(`${group}-a1`, "active", group),
      row(`${group}-a2`, "active", group),
    ]);
    list.push(
      { kind: "shelf", id: "snoozed", shelf: "snoozed" },
      row("wake", "snoozed", null),
      { ...row("wake-pin", "snoozed", null), pinned: true },
      { kind: "shelf", id: "settled", shelf: "settled" },
      row("restore", "settled", null),
    );
    const sources = list.filter((item) => item.kind === "thread");
    const targets = sources.filter((item) => item.groupId !== null);
    for (const source of sources)
      for (const over of targets)
        for (const placement of ["before", "after"] as const) {
          const target = resolveSectionsDropTarget(list, source.id, over.id, placement);
          const peers = sources.filter(
            (item) => item.groupId === over.groupId && item.id !== source.id,
          );
          const pinned = source.lifecycle === "pinned" || source.pinned === true;
          const sameKind = peers.filter((item) => (item.lifecycle === "pinned") === pinned);
          const hoveredIndex = sameKind.findIndex((item) => item.id === over.id);
          const insertAt =
            hoveredIndex >= 0
              ? hoveredIndex + (placement === "after" ? 1 : 0)
              : pinned
                ? sameKind.length
                : 0;
          sameKind.splice(insertAt, 0, source);
          const otherKind = peers.filter((item) => (item.lifecycle === "pinned") !== pinned);
          const expected =
            source.id === over.id
              ? sources.filter((item) => item.groupId === over.groupId).map((item) => item.id)
              : (pinned ? [...sameKind, ...otherKind] : [...otherKind, ...sameKind]).map(
                  (item) => item.id,
                );
          expect(target).toEqual({ kind: "section", groupId: over.groupId, order: expected });
        }
  });

  it("moves a thread into another section at the dropped position", () => {
    expect(plan("o1", "r2")).toEqual({
      kind: "move",
      sectionId: "research",
      unsettle: false,
      unsnooze: false,
      group: "active",
      assignments: [{ id: "o1", orderKey: expect.any(String) }],
      placements: [{ groupId: "research", key: "o1", order: ["r1", "o1", "r2"] }],
    });
    const moved = plan("o1", "r2");
    if (moved?.kind !== "move") throw new Error("expected a move");
    const key = moved.assignments[0]!.orderKey;
    expect(key > "g" && key < "m").toBe(true);
  });

  it("places a drop into a collapsed section among all of its rows", () => {
    expect(
      expandSectionDropOrder({ shownOrder: ["x"], fullOrder: ["a", "b", "c"], droppedId: "x" }),
    ).toEqual(["x", "a", "b", "c"]);
    // A collapsed section still shows the open thread: land relative to it.
    expect(
      expandSectionDropOrder({
        shownOrder: ["x", "b"],
        fullOrder: ["a", "b", "c"],
        droppedId: "x",
      }),
    ).toEqual(["a", "x", "b", "c"]);
    expect(
      expandSectionDropOrder({
        shownOrder: ["b", "x"],
        fullOrder: ["a", "b", "c"],
        droppedId: "x",
      }),
    ).toEqual(["a", "b", "x", "c"]);
    // On the header, the top, even above rows hidden above the open thread.
    expect(
      expandSectionDropOrder({
        shownOrder: ["x", "b"],
        fullOrder: ["a", "b", "c"],
        droppedId: "x",
        onHeader: true,
      }),
    ).toEqual(["x", "a", "b", "c"]);
    // Moving within the section: the row is taken out of its old place.
    expect(
      expandSectionDropOrder({ shownOrder: ["c"], fullOrder: ["a", "b", "c"], droppedId: "c" }),
    ).toEqual(["c", "a", "b"]);
  });

  it("drops only the part of a move whose order keys can be written", () => {
    const base = {
      lifecycleByKey,
      pinnedKeysById: new Map(),
      activeKeysById: keys,
      toSectionId: (groupId: string) => sid(groupId),
      canWriteOrderKeys: () => false,
    };
    // A pure reorder that cannot be written is no drop at all.
    expect(
      planSectionsThreadDrop({
        ...base,
        source: { key: "r2", lifecycle: "active", groupId: "research", pinned: false },
        target: { kind: "section", groupId: "research", order: ["r-pin", "r2", "r1"] },
        targetOrderBefore: ["r-pin", "r1", "r2"],
      }),
    ).toEqual({ kind: "none" });
    // A move into another section still files the thread, without keys.
    expect(
      planSectionsThreadDrop({
        ...base,
        source: {
          key: "o1",
          lifecycle: "active",
          groupId: GENERAL_SECTION_GROUP_ID,
          pinned: false,
        },
        target: { kind: "section", groupId: "research", order: ["r-pin", "r1", "o1", "r2"] },
        targetOrderBefore: ["r-pin", "r1", "r2"],
      }),
    ).toMatchObject({ kind: "move", sectionId: "research", assignments: [] });
  });

  it("files a row dropped on a header into that section, at its top, from either side", () => {
    // Dragged up onto Perma's header: into Perma, not the end of Research.
    expect(resolveSectionsDropTarget(items, "o1", sectionHeaderItemId("perma"))).toEqual({
      kind: "section",
      groupId: "perma",
      order: ["o1", "p1"],
    });
    expect(plan("o1", sectionHeaderItemId("perma"))).toMatchObject({
      kind: "move",
      sectionId: "perma",
    });
    // Dragged down onto it: the same place.
    expect(resolveSectionsDropTarget(items, "r2", sectionHeaderItemId("perma"))).toEqual({
      kind: "section",
      groupId: "perma",
      order: ["r2", "p1"],
    });
  });

  it("keeps hidden rows before a drop at the preceding section's end", () => {
    expect(
      expandSectionDropOrder({
        shownOrder: ["o1"],
        fullOrder: ["r1", "r2"],
        droppedId: "o1",
        atEnd: true,
      }),
    ).toEqual(["r1", "r2", "o1"]);
  });

  it("places the upper header slot at the end of the preceding section", () => {
    expect(
      resolveSectionsDropTarget(items, "o1", sectionHeaderItemId("perma"), "before-header"),
    ).toEqual({
      kind: "section",
      groupId: "research",
      order: ["r-pin", "r1", "r2", "o1"],
    });
    expect(
      resolveSectionsDropTarget(items, "o1", sectionHeaderItemId("research"), "before-header"),
    ).toEqual({
      kind: "section",
      groupId: "research",
      order: ["r-pin", "o1", "r1", "r2"],
    });
  });

  it("does nothing when a row is dropped on its own section's header while already on top", () => {
    expect(plan("p1", sectionHeaderItemId("perma"))).toEqual({ kind: "none" });
  });

  it("files a thread in General and reorders within a section", () => {
    expect(plan("p1", "o1")).toMatchObject({ kind: "move", sectionId: null });
    const reorder = plan("r2", "r1");
    expect(reorder).toMatchObject({ kind: "move", group: "active" });
    expect(reorder).not.toHaveProperty("sectionId");
  });

  it("keeps a thread's order key when it lands alone in an empty or collapsed section", () => {
    const moved = planSectionsThreadDrop({
      source: { key: "r1", lifecycle: "active", groupId: "research", pinned: false },
      target: { kind: "section", groupId: "empty", order: ["r1"] },
      targetOrderBefore: [],
      lifecycleByKey,
      pinnedKeysById: new Map(),
      activeKeysById: keys,
      toSectionId: (groupId) => sid(groupId),
    });
    expect(moved).toEqual({
      kind: "move",
      sectionId: "empty",
      unsettle: false,
      unsnooze: false,
      group: "active",
      assignments: [],
      placements: [{ groupId: "empty", key: "r1", order: ["r1"] }],
    });
  });

  it("un-settles or wakes a shelved thread dragged into a section", () => {
    expect(plan("s1", "p1")).toMatchObject({
      kind: "move",
      sectionId: "perma",
      unsettle: true,
      unsnooze: false,
      group: "active",
    });
    expect(plan("z1", "p1")).toMatchObject({ kind: "move", unsnooze: true, unsettle: false });
  });

  it("settles a thread dropped on the settled shelf", () => {
    expect(plan("r1", "s1")).toEqual({ kind: "settle" });
    expect(plan("s1", "s1")).toEqual({ kind: "none" });
  });

  it("orders a dragged section by the frozen block middles, General included", () => {
    const blocks = [
      { groupId: GENERAL_SECTION_GROUP_ID, top: 0, height: 100 },
      { groupId: "research", top: 100, height: 200 },
      { groupId: "perma", top: 300, height: 40 },
    ];
    // Perma lifted from the bottom: above General's middle it goes first.
    expect(resolveSectionDragOrder(blocks, "perma", 40)).toEqual([
      "perma",
      GENERAL_SECTION_GROUP_ID,
      "research",
    ]);
    // Past Research's middle (200) but not below it: after General, before Research.
    expect(resolveSectionDragOrder(blocks, "perma", 150)).toEqual([
      GENERAL_SECTION_GROUP_ID,
      "perma",
      "research",
    ]);
    expect(resolveSectionDragOrder(blocks, GENERAL_SECTION_GROUP_ID, 500)).toEqual([
      "research",
      "perma",
      GENERAL_SECTION_GROUP_ID,
    ]);
  });
});

describe("sweepEmptySections", () => {
  const now = new Date("2026-09-27T12:00:00.000Z");
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  /** `occupied`: section id → environments seen holding its threads (default "a"). */
  const sweep = (
    sections: ThreadSection[],
    occupied: string[] | Record<string, string[]>,
    options: { generalIndex?: number; judge?: boolean } = {},
  ) =>
    sweepEmptySections({
      sections,
      generalIndex: options.generalIndex ?? 0,
      occupancy: new Map(
        Array.isArray(occupied)
          ? occupied.map((id) => [id, new Set(["a"])])
          : Object.entries(occupied).map(([id, environments]) => [id, new Set(environments)]),
      ),
      judge: options.judge ?? true,
      now,
      afterDays: 7,
    });

  it("stamps a newly empty section and clears the stamp once a thread joins", () => {
    const stamped = sweep([RESEARCH, PERMA], ["perma"]);
    expect(stamped?.removed).toEqual([]);
    expect(stamped?.catalog[0]?.emptySince).toBe(now.toISOString());
    expect(stamped?.catalog[1]?.emptySince).toBeUndefined();

    const cleared = sweep(stamped!.catalog, ["research", "perma"]);
    expect(cleared?.catalog.every((entry) => entry.emptySince === undefined)).toBe(true);
    expect(sweep(cleared!.catalog, ["research", "perma"])).toBeNull();
  });

  it("judges a section by its own environment even when older clients recorded others", () => {
    // Written when one primary catalog served every environment.
    const legacy = { ...RESEARCH, environmentIds: ["a", "b"], emptySince: daysAgo(30) };
    expect(sweep([legacy], [])?.removed).toHaveLength(1);
  });

  it("only records when it can't judge, so a brief visit still resets the clock", () => {
    const stale = { ...RESEARCH, emptySince: daysAgo(30) };
    // A thread joins: the record-only pass clears the stamp at once.
    const joined = sweep([stale], ["research"], { judge: false });
    expect(joined?.catalog[0]?.emptySince).toBeUndefined();
    // The thread leaves again: a record-only pass neither stamps nor removes.
    expect(sweep(joined!.catalog, [], { judge: false })).toBeNull();
    // The next judging pass starts a fresh count instead of removing.
    const judged = sweep(joined!.catalog, []);
    expect(judged?.removed).toEqual([]);
    expect(judged?.catalog[0]?.emptySince).toBe(now.toISOString());
  });

  it("removes only sections empty for the whole period, keeping General beside its neighbors", () => {
    const later = section("later", "Later", 2);
    // Layout: Research, Perma, General, Later.
    const swept = sweep(
      [{ ...RESEARCH, emptySince: daysAgo(8) }, { ...PERMA, emptySince: daysAgo(3) }, later],
      ["later"],
      { generalIndex: 2 },
    );
    expect(swept?.removed.map((entry) => entry.section.id)).toEqual(["research"]);
    expect(swept?.catalog.map((entry) => entry.id)).toEqual(["perma", "later"]);
    expect(swept?.generalIndex).toBe(1);
  });

  it("restores a removed section with a fresh clock and its environments", () => {
    const swept = sweep(
      [{ ...RESEARCH, emptySince: daysAgo(9), environmentIds: ["a"] }, PERMA],
      ["perma"],
    );
    const restored = catalogWithRestoredSection(swept!.catalog, swept!.removed[0]!);
    expect(restored.catalog.map((entry) => entry.id)).toEqual(["research", "perma"]);
    expect(restored.catalog[0]?.emptySince).toBeUndefined();
    expect(restored.catalog[0]?.environmentIds).toEqual(["a"]);
  });
});

describe("catalogWithOccupiedSection", () => {
  it("clears an old cleanup deadline when a thread is filed, even once recorded", () => {
    const occupied = catalogWithOccupiedSection(
      [{ ...RESEARCH, environmentIds: ["a"], emptySince: "2020-01-01T00:00:00.000Z" }],
      RESEARCH.id,
      "a",
    );
    expect(occupied?.[0]?.emptySince).toBeUndefined();
    expect(occupied?.[0]?.environmentIds).toEqual(["a"]);
  });
});

describe("creating a section for threads", () => {
  const A = { environmentId: "local", projectId: "project-a" };
  const B = { environmentId: "local", projectId: "project-b" };

  it("records the threads' environments and the projects it was made for", () => {
    const created = catalogWithCreatedSection([RESEARCH], "Design", sid("design"), {
      environmentIds: ["local", "local"],
      createdInProjects: [A, A],
    });
    expect(created.changed).toBe(true);
    expect(created.section).toEqual({
      id: "design",
      name: "Design",
      order: 1,
      environmentIds: ["local"],
      createdInProjects: [A],
    });
  });

  it("reuses a name without a write unless there is something new to record", () => {
    const existing = { ...RESEARCH, createdInProjects: [A] };
    const same = catalogWithCreatedSection([existing], "research", sid("x"), {
      createdInProjects: [A],
    });
    expect(same).toMatchObject({ created: false, changed: false, section: existing });
    const wider = catalogWithCreatedSection([existing], "research", sid("x"), {
      createdInProjects: [B],
    });
    expect(wider.created).toBe(false);
    expect(wider.changed).toBe(true);
    expect(wider.section.createdInProjects).toEqual([A, B]);
    expect(wider.section.id).toBe("research");
  });
});

describe("sections in a project scope", () => {
  const A = { environmentId: "local", projectId: "project-a" };
  const scopeA = new Set(["local:project-a"]);
  const loaded = new Set(["local"]);
  const thread = (
    projectId: string,
    sectionId: string | null,
    archivedAt: string | null = null,
  ) => ({
    environmentId: "local",
    projectId,
    sectionId,
    archivedAt,
  });
  const sections = [
    section("mine", "Mine", 0),
    section("theirs", "Theirs", 1),
    section("shared", "Shared", 2),
    { ...section("fresh", "Fresh", 3), createdInProjects: [A] },
    section("orphan", "Orphan", 4),
    { ...section("moved", "Moved", 5), createdInProjects: [A] },
  ];
  const layouts = [{ environmentId: "local", sections, generalIndex: 0 }];
  /** Section ids of the listed groups. */
  const ids = (listed: ReadonlySet<string> | null) =>
    [...(listed ?? [])].map((groupId) => sectionRefFromGroupId(groupId)?.sectionId).toSorted();
  const threads = [
    thread("project-a", "mine"),
    thread("project-b", "theirs"),
    thread("project-a", "shared"),
    thread("project-b", "shared"),
    // Created in A, but its only thread now lives in B.
    thread("project-b", "moved"),
    // Archived threads don't keep a section listed.
    thread("project-a", "orphan", "2026-09-01T00:00:00.000Z"),
  ];

  it("lists sections with the project's threads, and its own empty ones", () => {
    const listed = sectionGroupIdsInProjectScope({
      layouts,
      scopeProjectKeys: scopeA,
      loadedEnvironmentIds: loaded,
      threads,
    });
    expect(ids(listed)).toEqual(["fresh", "mine", "shared"]);
  });

  it("lists the sections of starred threads under Favorites, alone or with a project", () => {
    const starredTheirs = [{ ...thread("project-b", "theirs"), id: "starred" }];
    const favoritesOnly = sectionGroupIdsInProjectScope({
      layouts,
      scopeProjectKeys: new Set(),
      scopeThreadKeys: new Set(["local:starred"]),
      loadedEnvironmentIds: loaded,
      threads: [...threads, ...starredTheirs],
    });
    expect(ids(favoritesOnly)).toEqual(["theirs"]);
    const withProjectA = sectionGroupIdsInProjectScope({
      layouts,
      scopeProjectKeys: scopeA,
      scopeThreadKeys: new Set(["local:starred"]),
      loadedEnvironmentIds: loaded,
      threads: [...threads, ...starredTheirs],
    });
    expect(ids(withProjectA)).toEqual(["fresh", "mine", "shared", "theirs"]);
  });

  it("does not call a section empty while its environment's threads are not loaded", () => {
    const remoteOnly = { ...section("remote", "Remote", 0), createdInProjects: [A] };
    const args = {
      layouts: [{ environmentId: "remote-env", sections: [remoteOnly], generalIndex: 0 }],
      scopeProjectKeys: scopeA,
      threads: [],
    };
    expect(ids(sectionGroupIdsInProjectScope({ ...args, loadedEnvironmentIds: loaded }))).toEqual(
      [],
    );
    expect(
      ids(
        sectionGroupIdsInProjectScope({
          ...args,
          loadedEnvironmentIds: new Set(["local", "remote-env"]),
        }),
      ),
    ).toEqual(["remote"]);
  });

  it("does not list a section for a thread that resolves it on another environment", () => {
    // The thread on "other" carries an id only the local catalog holds.
    const listed = sectionGroupIdsInProjectScope({
      layouts: [
        { environmentId: "local", sections: [section("mine", "Mine", 0)], generalIndex: 0 },
      ],
      scopeProjectKeys: new Set(["other:project-a"]),
      loadedEnvironmentIds: new Set(["local", "other"]),
      threads: [{ environmentId: "other", projectId: "project-a", sectionId: "mine" }],
    });
    expect(ids(listed)).toEqual([]);
  });

  it("hides unlisted sections but never General or a section holding a shown thread", () => {
    const groups = groupThreadsBySection({
      layouts: [
        {
          environmentId: "local",
          sections: [section("mine", "Mine", 0), section("theirs", "Theirs", 1)],
          generalIndex: 1,
        },
      ],
      pinned: [],
      active: [{ id: "t1", environmentId: "local", sectionId: "theirs" }],
      listedGroupIds: new Set([g("mine", "local")]),
    });
    expect(groups.map((group) => group.id)).toEqual([
      g("mine", "local"),
      GENERAL_SECTION_GROUP_ID,
      g("theirs", "local"),
    ]);
  });

  it("keeps hidden sections in their slots when the listed ones are reordered", () => {
    const full = sectionLayoutOrder(
      [section("a", "A", 0), section("h1", "H1", 1), section("b", "B", 2), section("h2", "H2", 3)],
      4,
    );
    expect(full).toEqual(["a", "h1", "b", "h2", GENERAL_SECTION_GROUP_ID]);
    // The scope lists a, b and General; the user drags General to the top.
    expect(mergeListedGroupOrder(full, [GENERAL_SECTION_GROUP_ID, "a", "b"])).toEqual([
      GENERAL_SECTION_GROUP_ID,
      "h1",
      "a",
      "h2",
      "b",
    ]);
  });
});

describe("thread groups in the Sections view", () => {
  interface Row {
    readonly id: string;
    readonly section: string;
    readonly key: string;
    readonly pinned?: boolean;
    readonly group?: string | null;
    /** `key` is the place its group's first member gives it. */
    readonly keyless?: boolean;
  }
  // Keys are shared by every section. "g" holds the first place in One but scatters its other
  // members, and "h" is split between One and Two.
  const rows: readonly Row[] = [
    { id: "p1", section: "one", key: "c", pinned: true },
    { id: "k1", section: "one", key: "e", pinned: true, group: "k" },
    { id: "p2", section: "one", key: "g", pinned: true },
    { id: "k2", section: "one", key: "z", group: "k" },
    { id: "a1", section: "one", key: "d" },
    { id: "g1", section: "one", key: "f", group: "g" },
    { id: "a2", section: "one", key: "h" },
    { id: "g2", section: "one", key: "k", group: "g" },
    { id: "h1", section: "one", key: "m", group: "h" },
    { id: "g3", section: "one", key: "p", group: "g" },
    { id: "a3", section: "one", key: "r" },
    { id: "b1", section: "two", key: "i" },
    { id: "h2", section: "two", key: "l", group: "h" },
    { id: "b2", section: "two", key: "n" },
    { id: "h3", section: "two", key: "q", group: "h" },
  ];
  const sections = ["one", "two", "empty"];
  const heading = (group: string, section: string, lifecycle = "active") =>
    threadGroupHeadingId(lifecycle, group, section);

  /** The view's list for these threads: `collapsed` thread groups show their heading only. */
  function layout(threads: readonly Row[], collapsed: ReadonlySet<string> = new Set()) {
    const byId = new Map(threads.map((row) => [row.id, row]));
    const saved = new Map(
      sections.map((section) => [
        section,
        threads
          .filter((row) => row.section === section)
          .toSorted(
            (left, right) =>
              Number(right.pinned === true) - Number(left.pinned === true) ||
              (left.key < right.key ? -1 : 1),
          )
          .map((row) => row.id),
      ]),
    );
    const of = (id: string) => ({
      pinned: byId.get(id)?.pinned === true,
      threadGroupId: byId.get(id)?.group ?? null,
    });
    const full = new Map(
      sections.map((section) => [
        section,
        withThreadGroupHeadings(
          arrangeSectionRows(saved.get(section)!, of).map((row) => ({
            kind: "thread",
            id: row.row,
            lifecycle: row.lifecycle,
            groupId: section,
            pinned: of(row.row).pinned,
            threadGroupId: row.threadGroupId,
          })),
          (group) => ({ collapsed: collapsed.has(group) }),
        ),
      ]),
    );
    const items: SectionsListItem[] = sections.flatMap((section) => [
      { kind: "header" as const, id: sectionHeaderItemId(section), groupId: section },
      ...full
        .get(section)!
        .filter((item) => item.kind === "group" || !collapsed.has(item.threadGroupId ?? "")),
    ]);
    const threadGroups: SectionsThreadGroups = {
      of: (id) => byId.get(id)?.group ?? null,
      shownOrder: (section) => saved.get(section) ?? [],
      savedOrder: (section) => saved.get(section) ?? [],
      hasOwnKey: (id) => byId.get(id)?.keyless !== true,
    };
    const order = (section: string) =>
      full.get(section)!.flatMap((item) => (item.kind === "thread" ? [item.id] : []));
    return { byId, full, items, threadGroups, order };
  }

  /** Drops a row as the view does. Returns the threads after its writes, and where it showed. */
  function drop(
    threads: readonly Row[],
    activeId: string,
    overId: string,
    placement: "before" | "after" | "before-header",
    collapsed?: ReadonlySet<string>,
  ) {
    const list = layout(threads, collapsed);
    const target = resolveSectionsDropTarget(list.items, activeId, overId, placement, (section) =>
      list.full.get(section),
    );
    if (target?.kind !== "section") throw new Error("expected a section");
    const source = list.items.find((item) => item.id === activeId)!;
    if (source.kind !== "thread" && source.kind !== "group") throw new Error("not a row");
    const shared = {
      target,
      lifecycleByKey: new Map(
        threads.map((row) => [row.id, row.pinned ? ("pinned" as const) : ("active" as const)]),
      ),
      pinnedKeysById: new Map(threads.map((row) => [row.id, row.key])),
      activeKeysById: new Map(threads.map((row) => [row.id, row.key])),
      threadGroups: list.threadGroups,
      toSectionId: (section: string) => sid(section),
    };
    const plan =
      source.kind === "group"
        ? planSectionsThreadGroupDrop({
            ...shared,
            source: { ...source, groupId: source.groupId! },
          })
        : planSectionsThreadDrop({
            ...shared,
            source: {
              key: activeId,
              lifecycle: source.lifecycle,
              groupId: source.groupId,
              pinned: source.pinned === true,
            },
            targetOrderBefore: list.order(target.groupId),
          });
    if (plan.kind === "settle") throw new Error("not a settle");
    if (plan.kind === "none") return { plan, target, after: threads };
    const keys = new Map(plan.assignments.map(({ id, orderKey }) => [id, orderKey]));
    const moved = new Set(
      source.kind === "group"
        ? threads
            .filter((row) => row.group === source.threadGroupId && row.section === source.groupId)
            .map((row) => row.id)
        : [activeId],
    );
    const after = threads.map((row) => ({
      ...row,
      key: keys.get(row.id) ?? row.key,
      ...(moved.has(row.id) && plan.sectionId !== undefined
        ? { section: String(plan.sectionId) }
        : {}),
      ...(row.id === activeId && plan.threadGroupId !== undefined
        ? { group: plan.threadGroupId }
        : {}),
    }));
    return { plan, target, after };
  }

  it("lists each group once per section, at its highest member", () => {
    expect(layout(rows).items.map((item) => item.id)).toEqual([
      sectionHeaderItemId("one"),
      "p1",
      heading("k", "one", "pinned"),
      "k1",
      "k2",
      "p2",
      "a1",
      heading("g", "one"),
      "g1",
      "g2",
      "g3",
      "a2",
      heading("h", "one"),
      "h1",
      "a3",
      sectionHeaderItemId("two"),
      "b1",
      heading("h", "two"),
      "h2",
      "h3",
      "b2",
      sectionHeaderItemId("empty"),
    ]);
  });

  it("joins a group under its heading or between its members, and leaves it anywhere else", () => {
    const joined = (active: string, over: string, placement: "before" | "after") =>
      drop(rows, active, over, placement).target.threadGroupId;
    expect(joined("a1", heading("g", "one"), "after")).toBe("g");
    expect(joined("a1", "g2", "after")).toBe("g");
    expect(joined("a1", "g3", "after")).toBeUndefined();
    expect(joined("a1", heading("g", "one"), "before")).toBeUndefined();
    // Its own last place stays in the group.
    expect(joined("g1", "g3", "after")).toBe("g");
    expect(joined("g1", "a2", "after")).toBeNull();
    // Another section's group takes it, and a loose place there keeps the group it has.
    expect(joined("g1", "h2", "after")).toBe("h");
    expect(joined("g1", "b1", "before")).toBeUndefined();
    // A pinned row stays among the pinned ones, so it cannot join a group below them.
    expect(joined("p1", "g1", "after")).toBeUndefined();
    expect(joined("a1", "k1", "after")).toBe("k");
  });

  it.each([
    ["open", new Set<string>()],
    ["collapsed", new Set(["g", "h", "k"])],
  ])("shows every drop where it landed once its writes arrive, with groups %s", (_, collapsed) => {
    const { items } = layout(rows, collapsed);
    let drops = 0;
    for (const active of items)
      for (const over of items) {
        if (active.kind === "header" || active.kind === "shelf" || active.id === over.id) continue;
        for (const placement of ["before", "after", "before-header"] as const) {
          if ((placement === "before-header") !== (over.kind === "header")) continue;
          const { plan, target, after } = drop(rows, active.id, over.id, placement, collapsed);
          const label = `${active.id} ${placement} ${over.id}`;
          const landed = layout(after);
          const group = (id: string) => landed.threadGroups.of(id);
          const expected =
            plan.kind === "none"
              ? layout(rows).order(target.groupId)
              : arrangeSectionRows(target.order, (id) => ({
                  pinned: landed.byId.get(id)?.pinned === true,
                  threadGroupId: group(id),
                })).map((row) => row.row);
          // k2 lists with the pinned rows for as long as k1 does, then returns to its own place.
          const placed = (ids: readonly string[]) =>
            active.id === "k1" ? ids.filter((id) => id !== "k2") : ids;
          expect(placed(landed.order(target.groupId)), label).toEqual(placed(expected));
          // The other sections keep their order, without the rows that left.
          for (const section of sections) {
            if (section === target.groupId) continue;
            const stayed = new Set(landed.order(section));
            expect(placed(landed.order(section)), label).toEqual(
              placed(layout(rows).order(section)).filter((id) => stayed.has(id)),
            );
          }
          // No drop changes a pin or puts a group inside another.
          expect(after.map((row) => row.pinned)).toEqual(rows.map((row) => row.pinned));
          drops += 1;
        }
      }
    expect(drops).toBeGreaterThan(100);
  });

  it("moves a dragged heading's rows to the section together", () => {
    const { plan, after } = drop(rows, heading("g", "one"), "b1", "before");
    expect(plan).toMatchObject({ kind: "move", sectionId: "two" });
    expect(plan).not.toHaveProperty("threadGroupId");
    expect(layout(after).order("two")).toEqual(["g1", "g2", "g3", "b1", "h2", "h3", "b2"]);
    expect(layout(after).order("one")).not.toContain("g1");
  });

  it("holds a group's place when its first member is dragged away", () => {
    const { after } = drop(rows, "g1", "a3", "after");
    expect(layout(after).order("one")).toEqual("p1 k1 k2 p2 a1 g2 g3 a2 h1 a3 g1".split(" "));
  });

  it("keys the next member when the thread it took its place from leaves the group", () => {
    const threads: Row[] = [
      { id: "x", section: "one", key: "c" },
      { id: "g1", section: "one", key: "f", group: "g" },
      { id: "g2", section: "one", key: "g", group: "g", keyless: true },
      { id: "h1", section: "two", key: "m", group: "h" },
      { id: "h2", section: "two", key: "p", group: "h" },
    ];
    const { plan } = drop(threads, "g1", "h1", "after");
    if (plan.kind !== "move") throw new Error("expected a move");
    const key = plan.assignments.find(({ id }) => id === "g2")?.orderKey;
    expect(key! > "c").toBe(true);
  });

  it("does not join a collapsed group the pin boundary moved the drop under", () => {
    const threads = rows.filter((row) => row.id !== "p2");
    const collapsed = new Set(["k"]);
    // p1 stops below the pinned rows, whose last one is the collapsed heading of k.
    expect(drop(threads, "p1", "g1", "after", collapsed).target.threadGroupId).toBeUndefined();
    expect(drop(threads, "a3", "p1", "before", collapsed).target.threadGroupId).toBeUndefined();
    // Pointing at that heading still joins it.
    expect(
      drop(threads, "a3", heading("k", "one", "pinned"), "after", collapsed).target.threadGroupId,
    ).toBe("k");
  });
});
