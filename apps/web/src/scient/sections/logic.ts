import {
  GENERAL_SECTION_GROUP_ID,
  projectRefKey,
  clampGeneralIndex,
} from "@t3tools/shared/threadSectionCatalog";
import {
  adjacentGroupMembers,
  placePinnedGroups,
} from "@t3tools/client-runtime/state/thread-groups";
import { planPinnedReorder } from "@t3tools/client-runtime/state/thread-sort";
import type { ThreadSection } from "@t3tools/contracts/settings";
import type { ThreadSectionId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { manualOrderForPlacement } from "./automaticPlacement";

/**
 * Section IDs are unique only within their owning environment's catalog. Resolve a thread against
 * its own environment and use environment-plus-ID group keys in the combined sidebar.
 */

export const SidebarViewMode = Schema.Literals(["status", "sections"]);
export type SidebarViewMode = typeof SidebarViewMode.Type;

/** Names what a new section is for, so threads the user picked are never silently dropped. */
export function newSectionTitle(threadCount: number, resolve: MessageResolver): string {
  if (threadCount === 1) return resolve(msg("New section for this thread"));
  return threadCount > 1
    ? resolve(msg`New section for ${{ count: threadCount }} threads`)
    : resolve(msg("New section"));
}

// ── Environments ───────────────────────────────────────────────────────

/** A section in one environment's catalog. */
export interface SectionRef {
  readonly environmentId: string;
  readonly sectionId: string;
}

/** One environment's catalog: sections in display order, and General's position among them. */
export interface EnvironmentSectionLayout {
  readonly environmentId: string;
  readonly sections: readonly ThreadSection[];
  readonly generalIndex: number;
}

/**
 * The sidebar group id of a section: its id and environment, each URI-encoded
 * around an "@". Colon-free, so it can never collide with a scoped thread key,
 * and never equal to General's id.
 */
export function sectionGroupId(ref: SectionRef): string {
  return `${encodeURIComponent(ref.sectionId)}@${encodeURIComponent(ref.environmentId)}`;
}

/** The section a group id names; null for General and anything else. */
export function sectionRefFromGroupId(groupId: string): SectionRef | null {
  const parts = groupId.split("@");
  if (parts.length !== 2 || parts[0]!.length === 0 || parts[1]!.length === 0) return null;
  try {
    return {
      sectionId: decodeURIComponent(parts[0]!),
      environmentId: decodeURIComponent(parts[1]!),
    };
  } catch {
    return null;
  }
}

/**
 * Group ids in display order across environments, with one General. Each
 * environment keeps its own order and General position: every environment's
 * sections before its General come first, environment by environment, then
 * General, then the rest the same way. `layouts` sets the environment order.
 */
export function combinedSectionLayoutOrder(layouts: readonly EnvironmentSectionLayout[]): string[] {
  const before: string[] = [];
  const after: string[] = [];
  for (const layout of layouts) {
    const general = clampGeneralIndex(layout.generalIndex, layout.sections.length);
    layout.sections.forEach((section, index) => {
      const groupId = sectionGroupId({
        environmentId: layout.environmentId,
        sectionId: section.id,
      });
      (index < general ? before : after).push(groupId);
    });
  }
  return [...before, GENERAL_SECTION_GROUP_ID, ...after];
}

/**
 * One environment's part of a combined group order: its sections (as section
 * ids) and General, in that order. Null when it lists none of its sections,
 * so there is nothing of its own to reorder. Order between environments is
 * not stored anywhere; `combinedSectionLayoutOrder` derives it.
 */
export function environmentGroupOrder(
  environmentId: string,
  combinedOrder: readonly string[],
): string[] | null {
  const ids: string[] = [];
  let listsSections = false;
  for (const groupId of combinedOrder) {
    if (groupId === GENERAL_SECTION_GROUP_ID) {
      ids.push(groupId);
      continue;
    }
    const ref = sectionRefFromGroupId(groupId);
    if (ref?.environmentId !== environmentId) continue;
    ids.push(ref.sectionId);
    listsSections = true;
  }
  return listsSections ? ids : null;
}

// ── Grouping ───────────────────────────────────────────────────────────

export interface SectionGroup<T> {
  /** `sectionGroupId` of the section, or GENERAL_SECTION_GROUP_ID. */
  readonly id: string;
  /** The section's environment; null for General, which holds every environment's threads. */
  readonly environmentId: string | null;
  readonly section: ThreadSection | null;
  readonly threads: readonly T[];
}

type SectionMember = {
  readonly environmentId: string;
  readonly sectionId?: string | null | undefined;
};

/** Section ids per environment, for resolving membership. */
export function knownSectionIds(
  layouts: readonly EnvironmentSectionLayout[],
): ReadonlyMap<string, ReadonlySet<string>> {
  return new Map(
    layouts.map((layout) => [
      layout.environmentId,
      new Set<string>(layout.sections.map((section) => section.id)),
    ]),
  );
}

/**
 * The group a thread renders in: its section in its own environment's
 * catalog. An id that catalog doesn't hold (a removed section, or one filed
 * by a client that resolved it elsewhere) reads as General.
 */
export function sectionGroupIdOf(
  thread: SectionMember,
  known: ReadonlyMap<string, ReadonlySet<string>>,
): string {
  return thread.sectionId != null && known.get(thread.environmentId)?.has(thread.sectionId)
    ? sectionGroupId({ environmentId: thread.environmentId, sectionId: thread.sectionId })
    : GENERAL_SECTION_GROUP_ID;
}

/**
 * A new empty section stays visible in its creation projects. Conclude no threads only with that
 * environment's complete list; otherwise unloaded threads may still place it elsewhere.
 */
export function sectionGroupIdsInProjectScope(input: {
  readonly layouts: readonly EnvironmentSectionLayout[];
  /** The scope's `${environmentId}:${projectId}` keys; null for All projects. */
  readonly scopeProjectKeys: ReadonlySet<string> | null;
  /** Starred threads the Favorites scope lists, whose sections it lists too. */
  readonly scopeThreadKeys?: ReadonlySet<string> | null;
  /** Environments whose threads this client currently holds. */
  readonly loadedEnvironmentIds: ReadonlySet<string>;
  /** Every thread this client knows, across projects and shelves. */
  readonly threads: ReadonlyArray<
    SectionMember & {
      readonly id?: string;
      readonly projectId: string | null;
      readonly archivedAt?: string | null | undefined;
    }
  >;
}): ReadonlySet<string> | null {
  const scope = input.scopeProjectKeys;
  if (scope === null) return null;
  const known = knownSectionIds(input.layouts);
  const inScope = new Set<string>();
  const occupied = new Set<string>();
  for (const thread of input.threads) {
    if (thread.archivedAt != null) continue;
    const groupId = sectionGroupIdOf(thread, known);
    if (groupId === GENERAL_SECTION_GROUP_ID) continue;
    occupied.add(groupId);
    if (
      scope.has(`${thread.environmentId}:${thread.projectId}`) ||
      (thread.id !== undefined &&
        input.scopeThreadKeys?.has(`${thread.environmentId}:${thread.id}`))
    ) {
      inScope.add(groupId);
    }
  }
  for (const layout of input.layouts) {
    if (!input.loadedEnvironmentIds.has(layout.environmentId)) continue;
    for (const section of layout.sections) {
      const groupId = sectionGroupId({
        environmentId: layout.environmentId,
        sectionId: section.id,
      });
      if (occupied.has(groupId)) continue;
      if ((section.createdInProjects ?? []).some((ref) => scope.has(projectRefKey(ref)))) {
        inScope.add(groupId);
      }
    }
  }
  return inScope;
}

/**
 * Applies a new order of the listed groups to the full layout order: hidden
 * sections keep their slots, and the listed ones fill the rest in the new
 * order. Without this, reordering in a project scope would push every hidden
 * section to the end.
 */
export function mergeListedGroupOrder(
  fullOrder: readonly string[],
  listedOrder: readonly string[],
): string[] {
  const listed = new Set(listedOrder);
  const queue = [...listedOrder];
  const merged = fullOrder.map((id) => (listed.has(id) ? queue.shift()! : id));
  return [...merged, ...queue];
}

/**
 * Keep listed sections visible even when empty because they are drop targets. Preserve Status
 * ordering (pinned then active); snoozed/settled threads remain on their own shelves.
 */
export function groupThreadsBySection<T extends SectionMember>(input: {
  readonly layouts: readonly EnvironmentSectionLayout[];
  readonly pinned: readonly T[];
  readonly active: readonly T[];
  readonly listedGroupIds?: ReadonlySet<string> | null;
}): SectionGroup<T>[] {
  const known = knownSectionIds(input.layouts);
  const members = new Map<string, T[]>();
  for (const thread of [...input.pinned, ...input.active]) {
    const groupId = sectionGroupIdOf(thread, known);
    const list = members.get(groupId);
    if (list) list.push(thread);
    else members.set(groupId, [thread]);
  }
  const byGroupId = new Map(
    input.layouts.flatMap((layout) =>
      layout.sections.map(
        (section) =>
          [
            sectionGroupId({ environmentId: layout.environmentId, sectionId: section.id }),
            { environmentId: layout.environmentId, section },
          ] as const,
      ),
    ),
  );
  const listed = input.listedGroupIds ?? null;
  return combinedSectionLayoutOrder(input.layouts)
    .filter(
      (id) =>
        id === GENERAL_SECTION_GROUP_ID ||
        listed === null ||
        listed.has(id) ||
        // Never hide a thread the grouping placed.
        members.has(id),
    )
    .map((id) => ({
      id,
      environmentId: byGroupId.get(id)?.environmentId ?? null,
      section: byGroupId.get(id)?.section ?? null,
      threads: members.get(id) ?? [],
    }));
}

// ── Thread groups ──────────────────────────────────────────────────────

export interface ArrangedRow<T> {
  readonly row: T;
  /** Where the row lists. An unpinned member of a pinned thread group lists with the pinned rows. */
  readonly lifecycle: "pinned" | "active";
  readonly threadGroupId: string | null;
}

/**
 * A section's rows as it lists them: pinned above active, and each thread group's members together
 * at the highest one. A group split between sections lists its own part in each, so only a pinned
 * member in the same section keeps that part among the pinned rows.
 */
export function arrangeSectionRows<T>(
  rows: readonly T[],
  of: (row: T) => { readonly pinned: boolean; readonly threadGroupId: string | null },
): ArrangedRow<T>[] {
  const pinned: Array<{ row: T; group: { id: string; name: string } | null }> = [];
  const active: typeof pinned = [];
  for (const row of rows) {
    const { pinned: isPinned, threadGroupId } = of(row);
    const group = threadGroupId === null ? null : { id: threadGroupId, name: "" };
    (isPinned ? pinned : active).push({ row, group });
  }
  placePinnedGroups(pinned, active);
  const listed = (entries: typeof pinned, lifecycle: "pinned" | "active") =>
    adjacentGroupMembers(entries).map(({ row, group }) => ({
      row,
      lifecycle,
      threadGroupId: group?.id ?? null,
    }));
  return [...listed(pinned, "pinned"), ...listed(active, "active")];
}

/** The row id of a thread group's heading. `part` is the user's section when it lists in one. */
export function threadGroupHeadingId(lifecycle: string, threadGroupId: string, part?: string) {
  return `group:${lifecycle}:${threadGroupId}${part === undefined ? "" : `:${part}`}`;
}

/**
 * Puts each thread group's heading above its rows. A group `headingOf` does not name (its section
 * is collapsed) lists its rows as ungrouped ones. The id names the place, not the outline: a part
 * just dropped into a section still has the outline of the one it left, and drag and drop loses
 * a heading whose id another one takes for a moment.
 */
export function withThreadGroupHeadings(
  rows: readonly SectionsThreadItem[],
  headingOf: (
    threadGroupId: string,
    members: readonly string[],
  ) => { readonly collapsed: boolean } | undefined,
): Array<SectionsThreadItem | SectionsThreadGroupItem> {
  const items: Array<SectionsThreadItem | SectionsThreadGroupItem> = [];
  for (let start = 0; start < rows.length;) {
    const first = rows[start]!;
    const threadGroupId = first.threadGroupId ?? null;
    let end = start + 1;
    while (threadGroupId !== null && rows[end]?.threadGroupId === threadGroupId) end += 1;
    const run = rows.slice(start, end);
    start = end;
    const heading =
      threadGroupId === null
        ? undefined
        : headingOf(
            threadGroupId,
            run.map((row) => row.id),
          );
    if (threadGroupId === null || heading === undefined) {
      items.push(...run.map((row) => ({ ...row, threadGroupId: null })));
      continue;
    }
    items.push(
      {
        kind: "group",
        id: threadGroupHeadingId(first.lifecycle, threadGroupId, first.groupId ?? undefined),
        threadGroupId,
        groupId: first.groupId,
        lifecycle: first.lifecycle,
        collapsed: heading.collapsed,
      },
      ...run,
    );
  }
  return items;
}

// ── Drag and drop ──────────────────────────────────────────────────────

const HEADER_PREFIX = "scient-section-header-";

/** Colon-free, so it can never collide with a scoped thread key. */
export function sectionHeaderItemId(groupId: string): string {
  return `${HEADER_PREFIX}${groupId}`;
}

export function sectionGroupIdFromHeaderItemId(itemId: string): string | null {
  return itemId.startsWith(HEADER_PREFIX) ? itemId.slice(HEADER_PREFIX.length) : null;
}

export type SectionsLifecycle = "pinned" | "active" | "snoozed" | "settled";

export interface SectionsThreadItem {
  readonly kind: "thread";
  readonly id: string;
  /** Where the row lists. */
  readonly lifecycle: SectionsLifecycle;
  /** The group the row renders in; null on the snoozed and settled shelves. */
  readonly groupId: string | null;
  /** Whether the thread is pinned, where its place does not say: a snoozed row that keeps its
   * pin, or an unpinned member of a pinned thread group. */
  readonly pinned?: boolean;
  /** The thread group whose heading the row lists under. */
  readonly threadGroupId?: string | null;
}

/** A thread group's heading. Its rows follow it, except those a collapsed group hides. */
export interface SectionsThreadGroupItem {
  readonly kind: "group";
  readonly id: string;
  readonly threadGroupId: string;
  readonly groupId: string | null;
  readonly lifecycle: SectionsLifecycle;
  readonly collapsed: boolean;
}

export type SectionsListItem =
  | { readonly kind: "header"; readonly id: string; readonly groupId: string }
  | SectionsThreadGroupItem
  | SectionsThreadItem
  | { readonly kind: "shelf"; readonly id: string; readonly shelf: "snoozed" | "settled" };

export type SectionsDropTarget =
  | {
      readonly kind: "section";
      readonly groupId: string;
      readonly order: readonly string[];
      /** The thread group a dropped thread joins; null when it leaves its group. */
      readonly threadGroupId?: string | null | undefined;
    }
  | { readonly kind: "settled" };

export type SectionsDropPlacement = "before" | "after" | "before-header";

const isRow = (
  item: SectionsListItem | undefined,
): item is SectionsThreadItem | SectionsThreadGroupItem =>
  item?.kind === "thread" || item?.kind === "group";

const isMemberOf = (item: SectionsListItem | undefined, threadGroupId: string) =>
  item?.kind === "thread" && item.threadGroupId === threadGroupId;

/** The index after the lifted rows: one thread, or a thread group's heading and the rows under it. */
export function sectionsDragEnd(items: readonly SectionsListItem[], activeIndex: number): number {
  const active = items[activeIndex];
  let end = activeIndex + 1;
  if (active?.kind === "group") while (isMemberOf(items[end], active.threadGroupId)) end += 1;
  return end;
}

/**
 * The thread group a thread dropped at `index` joins: under a heading or between two members.
 * The slot below a group's last row belongs to no group, except for that group's own thread.
 */
function threadGroupAtSlot(
  rest: readonly SectionsListItem[],
  index: number,
  own: string | null,
): string | null {
  const before = rest[index - 1];
  if (!isRow(before) || before.groupId === null) return null;
  if (before.kind === "group") return before.threadGroupId;
  const host = before.threadGroupId ?? null;
  return host !== null && (host === own || isMemberOf(rest[index], host)) ? host : null;
}

/** The insertion slot in the list without the lifted rows. A header
 * lower half means the top of its section; its upper half means the end
 * of the preceding section. Row placement is explicit and independent of drag
 * direction. The slot stays on the dropped row's side of the pin boundary. */
export function sectionsDropIndex(
  items: readonly SectionsListItem[],
  activeIndex: number,
  overIndex: number,
  placement: SectionsDropPlacement = "before",
): number {
  return sectionsDropSlot(items, activeIndex, overIndex, placement).index;
}

/** `held` marks a slot moved back to the row's own side of the pin boundary, not one pointed at. */
function sectionsDropSlot(
  items: readonly SectionsListItem[],
  activeIndex: number,
  overIndex: number,
  placement: SectionsDropPlacement,
): { readonly index: number; readonly held: boolean } {
  const active = items[activeIndex];
  const over = items[overIndex];
  const end = sectionsDragEnd(items, activeIndex);
  if (overIndex >= activeIndex && overIndex < end) return { index: activeIndex, held: false };
  const down = activeIndex < overIndex;
  const remainingIndex = overIndex - (down ? end - activeIndex : 0);
  let index =
    over?.kind === "header"
      ? remainingIndex + (placement === "before-header" && remainingIndex > 0 ? 0 : 1)
      : isRow(over) && over.groupId !== null
        ? remainingIndex + (placement === "after" ? 1 : 0)
        : remainingIndex + (down ? 1 : 0);
  if (!isRow(active)) return { index, held: false };
  const moved = [...items.slice(0, activeIndex), ...items.slice(end)];
  if (active.kind === "group") {
    // A group never lands inside another: it takes the nearer end of that one.
    const host = threadGroupAtSlot(moved, index, null);
    if (host !== null) {
      let start = index - 1;
      while (isMemberOf(moved[start], host)) start -= 1;
      let stop = index;
      while (isMemberOf(moved[stop], host)) stop += 1;
      index = index - start <= stop - index ? start : stop;
    }
  }
  // A drop never changes a pin, and a section lists pinned rows first, so the
  // row lands on its own side of that boundary (where the planner puts it).
  let header = -1;
  for (let position = index - 1; position >= 0; position -= 1) {
    const item = moved[position]!;
    if (isRow(item)) continue;
    header = item.kind === "header" ? position : -1;
    break;
  }
  if (header < 0) return { index, held: false };
  let firstActive = header + 1;
  for (let row = moved[firstActive]; isRow(row) && row.lifecycle === "pinned";) {
    firstActive += 1;
    row = moved[firstActive];
  }
  if (droppedAsPinned(active))
    return { index: Math.min(index, firstActive), held: index > firstActive };
  // An unpinned thread can still join a pinned group, whose heading keeps it among the pinned rows.
  if (
    active.kind === "thread" &&
    threadGroupAtSlot(moved, index, active.threadGroupId ?? null) !== null
  )
    return { index, held: false };
  return { index: Math.max(index, firstActive), held: index < firstActive };
}

/** Whether dropped rows join their section's pinned rows (settling clears a pin). */
function droppedAsPinned(item: SectionsThreadItem | SectionsThreadGroupItem): boolean {
  if (item.kind === "group") return item.lifecycle === "pinned";
  return item.pinned ?? item.lifecycle === "pinned";
}

/**
 * Collapsed sections hide rows, so insert relative to the shown neighbor while preserving full
 * order. Header drops go first; the slot above the next header goes after all hidden rows.
 */
export function expandSectionDropOrder(input: {
  /** The section's rows as shown, with the dropped row in place. */
  readonly shownOrder: readonly string[];
  /** Every row of the section before the drop, in order. */
  readonly fullOrder: readonly string[];
  readonly droppedId: string;
  readonly onHeader?: boolean;
  readonly atEnd?: boolean;
}): string[] {
  const { droppedId, shownOrder } = input;
  const full = input.fullOrder.filter((id) => id !== droppedId);
  if (input.onHeader === true) return [droppedId, ...full];
  if (input.atEnd === true) return [...full, droppedId];
  const at = shownOrder.indexOf(droppedId);
  const next = shownOrder[at + 1];
  const previous = at > 0 ? shownOrder[at - 1] : undefined;
  const nextIndex = next === undefined ? -1 : full.indexOf(next);
  const previousIndex = previous === undefined ? -1 : full.indexOf(previous);
  const insertAt = nextIndex >= 0 ? nextIndex : previousIndex >= 0 ? previousIndex + 1 : 0;
  full.splice(insertAt, 0, droppedId);
  return full;
}

/**
 * A header targets its own section unless the explicit upper slot selects the preceding one.
 * Snoozed is never a drop destination, and a thread group moves between sections only.
 * `fullRowsOf` gives a section's rows with every hidden one, so the order covers all of them.
 */
export function resolveSectionsDropTarget(
  items: readonly SectionsListItem[],
  activeId: string,
  overId: string,
  placement: SectionsDropPlacement = "before",
  fullRowsOf?: (groupId: string) => readonly SectionsListItem[] | undefined,
): SectionsDropTarget | null {
  const activeIndex = items.findIndex((item) => item.id === activeId);
  const overIndex = items.findIndex((item) => item.id === overId);
  const active = items[activeIndex];
  if (activeIndex === -1 || overIndex === -1 || !isRow(active)) return null;
  const { index: dropIndex, held } = sectionsDropSlot(items, activeIndex, overIndex, placement);
  const end = sectionsDragEnd(items, activeIndex);
  const rest = [...items.slice(0, activeIndex), ...items.slice(end)];
  // A lifted group stands in the list as its heading alone until its members are filled in below.
  const moved = [...rest.slice(0, dropIndex), active, ...rest.slice(dropIndex)];
  type Owner = Extract<SectionsListItem, { kind: "header" | "shelf" }>;
  const isOwner = (item: SectionsListItem): item is Owner => !isRow(item);
  let owner: Owner | null = null;
  for (let index = dropIndex - 1; index >= 0; index -= 1) {
    const item = moved[index]!;
    if (isOwner(item)) {
      owner = item;
      break;
    }
  }
  // Above the first header: the top of the first section.
  const aboveFirstHeader = owner === null;
  if (owner === null) owner = moved.find(isOwner) ?? null;
  if (owner === null) return null;
  if (owner.kind === "shelf") {
    return owner.shelf === "settled" && active.kind === "thread" ? { kind: "settled" } : null;
  }
  const { groupId } = owner;
  const shown: string[] = aboveFirstHeader ? [active.id] : [];
  const start = moved.indexOf(owner);
  for (let index = start + 1; index < moved.length; index += 1) {
    const item = moved[index]!;
    if (!isRow(item)) break;
    shown.push(item.id);
  }
  const members =
    active.kind === "thread"
      ? [active]
      : ((active.groupId === null ? undefined : fullRowsOf?.(active.groupId)) ?? items).filter(
          (item) =>
            item.kind === "thread" &&
            isMemberOf(item, active.threadGroupId) &&
            item.groupId === active.groupId,
        );
  const memberIds = members.map((item) => item.id);
  const lifted = new Set(memberIds);
  const fullRows = fullRowsOf?.(groupId);
  const rows =
    fullRows === undefined
      ? shown
      : expandSectionDropOrder({
          shownOrder: shown,
          fullOrder: fullRows.filter((item) => !lifted.has(item.id)).map((item) => item.id),
          droppedId: active.id,
          onHeader: sectionGroupIdFromHeaderItemId(overId) === groupId,
          atEnd: placement === "before-header",
        });
  const headings = new Set(
    [...items, ...(fullRows ?? [])].flatMap((item) => (item.kind === "group" ? [item.id] : [])),
  );
  const order = rows.flatMap((id) => (id === active.id ? memberIds : headings.has(id) ? [] : [id]));
  const own = active.threadGroupId ?? null;
  const host =
    active.kind === "thread" && !aboveFirstHeader ? threadGroupAtSlot(rest, dropIndex, own) : null;
  // A slot the pin boundary chose can be under a collapsed group the drop never pointed at.
  const joined = held && host !== own ? null : host;
  // Within its section a thread dragged clear of its group leaves it. A thread that changes
  // section, or comes back from a shelf, keeps its group wherever it lands.
  const leaves =
    active.kind === "thread" && joined === null && own !== null && active.groupId === groupId;
  return {
    kind: "section",
    groupId,
    order,
    threadGroupId: joined ?? (leaves ? null : undefined),
  };
}

export interface SectionsDragSource {
  readonly key: string;
  readonly lifecycle: SectionsLifecycle;
  readonly groupId: string | null;
  /** Snoozed and settled threads can keep a pin beneath the shelf. */
  readonly pinned: boolean;
}

/** A dropped thread's place among the rows that share its kind of order key. */
export interface SectionsPlacement {
  readonly groupId: string;
  readonly key: string;
  readonly order: readonly string[];
}

export interface SectionsMovePlan {
  readonly kind: "move";
  /** Present when the rows change section; null files them in General. */
  readonly sectionId?: ThreadSectionId | null;
  readonly unsettle: boolean;
  readonly unsnooze: boolean;
  /** Which order key the assignments write. */
  readonly group: "pinned" | "active";
  readonly assignments: ReadonlyArray<{ readonly id: string; readonly orderKey: string }>;
  readonly placements: readonly SectionsPlacement[];
  /** Present when the thread changes its thread group; null takes it out of its own. */
  readonly threadGroupId?: string | null;
}

export type SectionsThreadDropPlan =
  | { readonly kind: "none" }
  | { readonly kind: "settle" }
  | SectionsMovePlan;

/** What a drop reads about thread groups. Each order covers every row of the section. */
export interface SectionsThreadGroups {
  readonly of: (key: string) => string | null;
  /** The section's rows in display order before groups gather their members. */
  readonly shownOrder: (groupId: string) => readonly string[];
  /** The section's rows in the order of their keys, which automatic placement does not follow. */
  readonly savedOrder: (groupId: string) => readonly string[];
  /** Whether the thread stores its own order key; a member without one follows its group's first. */
  readonly hasOwnKey: (key: string, kind: "pinned" | "active") => boolean;
}

const NO_THREAD_GROUPS: Pick<SectionsThreadGroups, "of"> = { of: () => null };

type KeyRow = ArrangedRow<string>;

/**
 * The rows that decide where `key` goes. A group sits at its first member, so another group is
 * only that row; the rest of its members hold keys that say nothing about the group's place.
 * `shownOrder` is the section before groups gather: a row at the top goes above whichever of the
 * others that order puts first, since the next one down can be a member gathered from below.
 */
function rowsAround(
  rows: readonly KeyRow[],
  key: string,
  shownOrder: readonly string[] | undefined,
): string[] {
  const own = rows.find((row) => row.row === key)?.threadGroupId ?? null;
  const order = rows.flatMap(({ row, threadGroupId }, index) =>
    threadGroupId === null ||
    threadGroupId === own ||
    rows[index - 1]?.threadGroupId !== threadGroupId
      ? [row]
      : [],
  );
  if (order[0] !== key || shownOrder === undefined) return order;
  const rank = new Map(shownOrder.map((id, index) => [id, index]));
  const below = order
    .slice(1)
    .toSorted((left, right) => (rank.get(left) ?? Infinity) - (rank.get(right) ?? Infinity));
  return [key, ...below];
}

/** One order-key write per placement, each seeing the keys and order the ones before it left. */
function planOrderKeys(
  placements: readonly SectionsPlacement[],
  keysById: ReadonlyMap<string, string | null | undefined>,
  savedOrder: (groupId: string) => readonly string[] | undefined,
): Array<{ readonly id: string; readonly orderKey: string }> {
  const keys = new Map(keysById);
  const saved = new Map<string, readonly string[]>();
  const assigned = new Map<string, string>();
  for (const { groupId, key, order } of placements) {
    if (order.length < 2) continue;
    const before = saved.get(groupId) ?? savedOrder(groupId);
    const orderedIds =
      before === undefined ? [...order] : manualOrderForPlacement(before, order, key);
    saved.set(groupId, orderedIds);
    for (const { id, orderKey } of planPinnedReorder({
      orderedIds,
      keysById: keys,
      movedId: key,
    })) {
      keys.set(id, orderKey);
      assigned.set(id, orderKey);
    }
  }
  return [...assigned].map(([id, orderKey]) => ({ id, orderKey }));
}

const sameRows = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((key, index) => key === right[index]);

const rowIds = (rows: readonly KeyRow[]) => rows.map(({ row }) => row);

/**
 * A drop never changes a thread's pin: within a section pinned rows stay
 * above active ones, so a row lands at its dropped position among the rows
 * of its own kind. Keys follow the Status view's single-write rule, with
 * every other thread's key reserved.
 */
export function planSectionsThreadDrop(input: {
  readonly source: SectionsDragSource;
  readonly target: SectionsDropTarget;
  /** The target group's rows before the drop, in displayed order. */
  readonly targetOrderBefore: readonly string[];
  /** "pinned" names a pinned thread, not an unpinned member that lists beside one. */
  readonly lifecycleByKey: ReadonlyMap<string, SectionsLifecycle>;
  readonly pinnedKeysById: ReadonlyMap<string, string | null | undefined>;
  readonly activeKeysById: ReadonlyMap<string, string | null | undefined>;
  /** Automatic presentation must not save the whole promoted order on a manual drop. */
  readonly canonicalActiveOrder?: readonly string[] | undefined;
  readonly threadGroups?: SectionsThreadGroups | undefined;
  readonly toSectionId: (groupId: string) => ThreadSectionId | null;
  /** Whether these threads' servers accept order-key writes (default: yes). */
  readonly canWriteOrderKeys?: (ids: readonly string[], group: "pinned" | "active") => boolean;
}): SectionsThreadDropPlan {
  const { source, target } = input;
  if (target.kind === "settled") {
    return source.lifecycle === "settled" ? { kind: "none" } : { kind: "settle" };
  }
  const groupOf = (input.threadGroups ?? NO_THREAD_GROUPS).of;
  const unsettle = source.lifecycle === "settled";
  const unsnooze = source.lifecycle === "snoozed";
  // Settling clears the pin, so an un-settled thread joins the active rows.
  const group = source.pinned && !unsettle ? "pinned" : "active";
  const isPinned = (key: string) =>
    key === source.key ? group === "pinned" : input.lifecycleByKey.get(key) === "pinned";
  const ownGroup = groupOf(source.key);
  const nextGroup = target.threadGroupId === undefined ? ownGroup : target.threadGroupId;
  const before = arrangeSectionRows(input.targetOrderBefore, (key) => ({
    pinned: isPinned(key),
    threadGroupId: groupOf(key),
  }));
  const after = arrangeSectionRows(target.order, (key) => ({
    pinned: isPinned(key),
    threadGroupId: key === source.key ? nextGroup : groupOf(key),
  }));
  const placed = after.find(({ row }) => row === source.key);
  // The rows whose key of the written kind decides the place. An unpinned member of a pinned
  // group lists among that group's unpinned members only.
  const sameKind = (rows: readonly KeyRow[]) =>
    rows.filter((row) =>
      group === "pinned"
        ? isPinned(row.row)
        : !isPinned(row.row) &&
          (placed?.lifecycle === "pinned"
            ? row.threadGroupId === nextGroup
            : row.lifecycle === "active"),
    );
  const ordered = sameKind(after);
  const sectionChanged = source.groupId !== target.groupId;
  const lifecycleChanged = unsettle || unsnooze;
  const threadGroupChanged = nextGroup !== ownGroup;
  // A new thread group alone can move the row, to where its old key lists among the members.
  const unmoved =
    threadGroupChanged && !sectionChanged && input.threadGroups !== undefined
      ? arrangeSectionRows(input.threadGroups.shownOrder(target.groupId), (key) => ({
          pinned: isPinned(key),
          threadGroupId: key === source.key ? nextGroup : groupOf(key),
        }))
      : before;
  const orderChanged = [before, unmoved].some(
    (rows) => !sameRows(rowIds(ordered), rowIds(sameKind(rows))),
  );
  if (!sectionChanged && !lifecycleChanged && !threadGroupChanged && !orderChanged)
    return { kind: "none" };
  const heir = planHeir(input, isPinned, after, threadGroupChanged);
  const placement = {
    groupId: target.groupId,
    key: source.key,
    order: rowsAround(ordered, source.key, input.threadGroups?.shownOrder(target.groupId)),
  };
  const placements = [...(heir === null ? [] : [heir]), ...(orderChanged ? [placement] : [])];
  const savedOrder = (groupId: string) =>
    input.threadGroups !== undefined
      ? input.threadGroups
          .savedOrder(groupId)
          .filter((key) => isPinned(key) === (group === "pinned"))
      : group === "active"
        ? input.canonicalActiveOrder
        : undefined;
  // A thread landing alone (an empty or collapsed section) keeps its key:
  // with no neighbours to sit between, a new key would only move it in the
  // Status view.
  const planned = planOrderKeys(
    placements,
    group === "pinned" ? input.pinnedKeysById : input.activeKeysById,
    savedOrder,
  );
  // Keys are written all or nothing; without them only the move itself remains.
  const writable =
    input.canWriteOrderKeys?.(
      planned.map((assignment) => assignment.id),
      group,
    ) ?? true;
  const assignments = writable ? planned : [];
  if (
    !sectionChanged &&
    !lifecycleChanged &&
    !threadGroupChanged &&
    assignments.length === 0 &&
    !(
      orderChanged &&
      group === "active" &&
      input.canonicalActiveOrder !== undefined &&
      (input.canWriteOrderKeys?.([source.key], group) ?? true)
    )
  )
    return { kind: "none" };
  return {
    kind: "move",
    ...(sectionChanged ? { sectionId: input.toSectionId(target.groupId) } : {}),
    ...(threadGroupChanged ? { threadGroupId: nextGroup } : {}),
    unsettle,
    unsnooze,
    group,
    assignments,
    placements,
  };
}

/**
 * A thread group sits at its first member. When that one is dragged away, the next member takes
 * its place, so the group stays where it is. Null when the group does not move, or has no next
 * member of the same kind to hold its place. A next member without its own key had its place from
 * the thread that `leaves` the group, so it needs one even when the order looks the same.
 */
function planHeir(
  input: Pick<Parameters<typeof planSectionsThreadDrop>[0], "source" | "threadGroups">,
  isPinned: (key: string) => boolean,
  after: readonly KeyRow[],
  leaves: boolean,
): SectionsPlacement | null {
  const { source, threadGroups } = input;
  if (threadGroups === undefined || source.groupId === null) return null;
  const own = threadGroups.of(source.key);
  if (own === null) return null;
  const shown = threadGroups.shownOrder(source.groupId);
  const arrange = (keys: readonly string[]) =>
    arrangeSectionRows(keys, (key) => ({
      pinned: isPinned(key),
      threadGroupId: threadGroups.of(key),
    }));
  const rows = arrange(shown);
  const at = rows.findIndex(({ row }) => row === source.key);
  const next = rows[at + 1];
  if (
    at === -1 ||
    rows[at - 1]?.threadGroupId === own ||
    next?.threadGroupId !== own ||
    isPinned(next.row) !== isPinned(source.key)
  )
    return null;
  // Still first in the same section: the group follows its first member.
  const landed = after.findIndex(({ row }) => row === source.key);
  if (after[landed]?.threadGroupId === own && after[landed + 1]?.row === next.row) return null;
  const rest = rows.filter(({ row }) => row !== source.key);
  const keyed = threadGroups.hasOwnKey(next.row, isPinned(next.row) ? "pinned" : "active");
  if (
    (keyed || !leaves) &&
    sameRows(rowIds(rest), rowIds(arrange(shown.filter((key) => key !== source.key))))
  )
    return null;
  const sameKind = rest.filter(
    (row) => isPinned(row.row) === isPinned(next.row) && row.lifecycle === next.lifecycle,
  );
  return { groupId: source.groupId, key: next.row, order: rowsAround(sameKind, next.row, shown) };
}

/**
 * A dragged heading moves its group's rows of one section as a block. In a pinned part only the
 * pinned members hold a place, so only they take keys.
 */
export function planSectionsThreadGroupDrop(
  input: Pick<
    Parameters<typeof planSectionsThreadDrop>[0],
    | "lifecycleByKey"
    | "pinnedKeysById"
    | "activeKeysById"
    | "canonicalActiveOrder"
    | "toSectionId"
    | "canWriteOrderKeys"
  > & {
    readonly source: Pick<SectionsThreadGroupItem, "threadGroupId" | "lifecycle"> & {
      readonly groupId: string;
    };
    readonly target: Extract<SectionsDropTarget, { kind: "section" }>;
    readonly threadGroups: SectionsThreadGroups;
  },
): { readonly kind: "none" } | SectionsMovePlan {
  const { source, target, threadGroups } = input;
  const isPinned = (key: string) => input.lifecycleByKey.get(key) === "pinned";
  const arrange = (keys: readonly string[]) =>
    arrangeSectionRows(keys, (key) => ({
      pinned: isPinned(key),
      threadGroupId: threadGroups.of(key),
    }));
  const group = source.lifecycle === "pinned" ? "pinned" : "active";
  const movers = arrange(threadGroups.shownOrder(source.groupId)).flatMap(
    ({ row, threadGroupId }) =>
      threadGroupId === source.threadGroupId && isPinned(row) === (group === "pinned") ? [row] : [],
  );
  const after = arrange(target.order);
  const sectionChanged = source.groupId !== target.groupId;
  const orderChanged = !sameRows(
    rowIds(after),
    rowIds(arrange(threadGroups.shownOrder(target.groupId))),
  );
  if (!sectionChanged && !orderChanged) return { kind: "none" };
  const waiting = new Set(movers);
  const sameKind = after.filter((row) =>
    group === "pinned" ? isPinned(row.row) : row.lifecycle === "active" || waiting.has(row.row),
  );
  // With no other row to sit beside, the group keeps its keys.
  const placements = sameKind.every((row) => waiting.has(row.row))
    ? []
    : movers.map((key): SectionsPlacement => {
        waiting.delete(key);
        return {
          groupId: target.groupId,
          key,
          order: rowsAround(
            sameKind.filter((row) => !waiting.has(row.row)),
            key,
            threadGroups.shownOrder(target.groupId),
          ),
        };
      });
  const planned = planOrderKeys(
    placements,
    group === "pinned" ? input.pinnedKeysById : input.activeKeysById,
    (groupId) =>
      threadGroups.savedOrder(groupId).filter((key) => isPinned(key) === (group === "pinned")),
  );
  const writable =
    input.canWriteOrderKeys?.(
      planned.map((assignment) => assignment.id),
      group,
    ) ?? true;
  if (!sectionChanged && !writable) return { kind: "none" };
  return {
    kind: "move",
    ...(sectionChanged ? { sectionId: input.toSectionId(target.groupId) } : {}),
    unsettle: false,
    unsnooze: false,
    group,
    assignments: writable ? planned : [],
    placements,
  };
}

/** A section's rendered extent (header plus rows), in viewport pixels. */
export interface SectionBlock {
  readonly groupId: string;
  readonly top: number;
  readonly height: number;
}

/**
 * Group order while dragging one section: it lands before the first other
 * section whose middle is below the pointer. Blocks are where sections were
 * when the drag began, so the answer never depends on where they are sliding.
 */
export function resolveSectionDragOrder(
  blocks: readonly SectionBlock[],
  draggedGroupId: string,
  pointerY: number,
): string[] {
  const others = blocks.filter((block) => block.groupId !== draggedGroupId);
  const index = others.filter((block) => block.top + block.height / 2 < pointerY).length;
  const order = others.map((block) => block.groupId);
  order.splice(index, 0, draggedGroupId);
  return order;
}

/** How far each block slides so `order` stacks down from the first block's top. */
export function sectionShifts(
  blocks: readonly SectionBlock[],
  order: readonly string[],
): Map<string, number> {
  const byId = new Map(blocks.map((block) => [block.groupId, block]));
  const shifts = new Map<string, number>();
  let top = blocks[0]?.top ?? 0;
  for (const groupId of order) {
    const block = byId.get(groupId);
    if (!block) continue;
    shifts.set(groupId, top - block.top);
    top += block.height;
  }
  return shifts;
}
