import { useStableCallback } from "~/hooks/useStableCallback";
import {
  closestCenter,
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  MeasuringStrategy,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  type SortingStrategy,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import { ThreadSectionId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, EllipsisIcon, PlusIcon, SquarePenIcon } from "lucide-react";
import {
  type ComponentProps,
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { EnvironmentMachineIcon } from "../../components/EnvironmentMachineIcon";
import { resolveThreadLastVisitedAt, type SidebarDropVerb } from "../../components/Sidebar.logic";
import type { SidebarThreadGroup } from "../../components/sidebar/SidebarThreadGroup";
import { useSetThreadGroups } from "../../components/ThreadGroupDialog";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useThreadActions } from "../../hooks/useThreadActions";
import { cn } from "../../lib/utils";
import { readEnvironmentThreadGroupsEnabled } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { readEnvironmentSupportsThreadReorder, useThreadSectionActions } from "./actions";
import { FadeTruncate } from "./FadeTruncate";
import {
  arrangeSectionRows,
  type SectionGroup,
  type SectionsDropTarget,
  type SectionsDropPlacement,
  type SectionsLifecycle,
  type SectionsListItem,
  type SectionsPlacement,
  type SectionsThreadGroups,
  planSectionsThreadDrop,
  planSectionsThreadGroupDrop,
  resolveSectionDragOrder,
  resolveSectionsDropTarget,
  type SectionBlock,
  sectionsDragEnd,
  sectionsDropIndex,
  sectionShifts,
  sectionGroupIdFromHeaderItemId,
  sectionHeaderItemId,
  sectionRefFromGroupId,
  threadGroupHeadingId,
  withThreadGroupHeadings,
} from "./logic";
import { GENERAL_SECTION_GROUP_ID } from "@t3tools/shared/threadSectionCatalog";
import type { SectionCreateAnchor } from "./NewSectionPopover";
import { readTypedSectionName } from "./sectionNameInput";
import { type SectionStatusKind, summarizeSectionStatus } from "./sectionStatus";

type Shell = EnvironmentThreadShell;

const keyOf = (thread: Shell) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The subset of a sortable bag a thread row applies to its root. */
export type SectionsRowSortable = Pick<
  ReturnType<typeof useSortable>,
  "listeners" | "setNodeRef" | "transform" | "transition" | "isDragging"
>;

/** The machine a section header names by its icon. */
export interface SectionMachine {
  readonly label: string;
  readonly kind: EnvironmentMachineKind;
}

export interface SidebarSectionsViewProps {
  readonly canonicalGroupOrders?: ReadonlyMap<string, readonly string[]> | undefined;
  /** Each section's rows before thread groups gather them: as placed, and by their saved keys. */
  readonly threadGroupOrders: {
    readonly shown: ReadonlyMap<string, readonly string[]>;
    readonly saved: ReadonlyMap<string, readonly string[]>;
  };
  /** A thread group's unarchived threads in one section, with those a shelf or filter hides. */
  readonly threadGroupMembers: (threadGroupId: string, groupId: string) => readonly Shell[];
  readonly onManualPlacements?: (
    drops: readonly SectionsPlacement[],
    orderKeys: ReadonlyMap<string, string>,
  ) => void;
  readonly onInteractionChange?: (active: boolean) => void;
  readonly groups: readonly SectionGroup<Shell>[];
  /** Machines for section headers, by environment; null when one environment's sections show. */
  readonly environmentMachines?: ReadonlyMap<string, SectionMachine> | null;
  readonly collapsedGroupIds: ReadonlySet<string>;
  /** The open thread stays visible even inside a collapsed section. */
  readonly routeThreadKey: string | null;
  readonly onToggleGroup: (groupId: string) => void;
  readonly snoozedThreads: readonly Shell[];
  readonly settledThreads: readonly Shell[];
  /** Whether each shelf renders its header (the Status view's rule). */
  readonly showSnoozedShelf: boolean;
  /** Retained keys, including hidden rows, so drops never collide with them. */
  readonly pinnedKeysById: ReadonlyMap<string, string | null | undefined>;
  readonly activeKeysById: ReadonlyMap<string, string | null | undefined>;
  readonly canDragThread: (thread: Shell) => boolean;
  readonly renderThreadRow: (
    thread: Shell,
    lifecycle: SectionsLifecycle,
    sortable: SectionsRowSortable | undefined,
    dropVerb: SidebarDropVerb | null,
    threadGroup: SectionsRowThreadGroup,
  ) => ReactNode;
  /** The thread groups' outlines, by thread key. None while Thread groups is off. */
  readonly threadGroupOutlines: ReadonlyMap<string, SectionsThreadGroupOutline>;
  /** The row a collapsed thread group still shows. */
  readonly openRowKey: string | null;
  readonly renderThreadGroupHeading: (
    outline: SectionsThreadGroupOutline,
    state: {
      readonly draggable: boolean;
      readonly shiftY: number | null;
      /** The section the heading lists in; null on a shelf. */
      readonly groupId: string | null;
    },
  ) => ReactNode;
  /** Renders the shared shelf header; it registers itself under `markerId`. */
  readonly renderShelfHeader: (
    shelf: "snoozed" | "settled",
    state: { readonly dragging: boolean; readonly isDropTarget: boolean },
  ) => ReactNode;
  readonly shelfMarkerId: (shelf: "snoozed" | "settled") => string;
  /** Draft rows and other content above the sections. */
  readonly leading?: ReactNode;
  /** "Show more" for the settled shelf. */
  readonly trailing?: ReactNode;
  readonly onSettleThread: (threadRef: ScopedThreadRef) => void;
  readonly onReorderSections: (orderedIds: readonly string[]) => void;
  readonly onSectionMenu: (group: SectionGroup<Shell>, position: { x: number; y: number }) => void;
  /** Null starts an ordinary thread from General. */
  readonly onNewThreadInSection: (group: SectionGroup<Shell> | null) => void;
  /** The group id of the section being renamed. */
  readonly renamingSectionId: string | null;
  readonly onRenamingSectionChange: (groupId: string | null) => void;
  readonly onRenameSection: (groupId: string, name: string) => void;
  readonly onStartCreateSection: (anchor: SectionCreateAnchor) => void;
}

type SectionsThreadGroupOutline = ComponentProps<typeof SidebarThreadGroup>["outline"];

/** How a row draws the thread group it lists under. */
export interface SectionsRowThreadGroup {
  readonly outline: SectionsThreadGroupOutline | undefined;
  /** The last row under its heading ends the group's line. */
  readonly last: boolean;
  /** The group's heading is being dragged, and the row moves with it. */
  readonly followsDrag: boolean;
  /** While this row is dragged: whether the drop leaves it in a group. */
  readonly dragInGroup: boolean | null;
}

export const UNGROUPED_ROW: SectionsRowThreadGroup = {
  outline: undefined,
  last: false,
  followsDrag: false,
  dragInGroup: null,
};

type DragState =
  | {
      /** A thread, or a thread group by its heading's id. */
      readonly kind: "thread";
      readonly key: string;
      readonly target: SectionsDropTarget | null;
      readonly placement: SectionsDropPlacement;
    }
  | {
      readonly kind: "section";
      readonly groupId: string;
      /** Group ids in the order the drop would produce. */
      readonly preview: readonly string[];
      readonly geometry: SectionDragGeometry;
    };

/**
 * Geometry frozen at the start of a section drag. Blocks move by transform
 * only, so nothing reflows under the pointer and targets are judged against
 * where sections were, never against where they are sliding.
 */
type SectionDragGeometry = {
  readonly blocks: readonly SectionBlock[];
  readonly pointerY: number;
  readonly scroller: HTMLElement | null;
  readonly scrollTop: number;
};

function threadDropPlacement(
  event: Pick<DragMoveEvent, "over" | "collisions">,
): SectionsDropPlacement {
  const placement = event.collisions?.find((collision) => collision.id === event.over?.id)?.data
    ?.placement;
  return placement === "after" || placement === "before-header" ? placement : "before";
}

/** Whether a dragged row ends in a thread group; a drop that changes nothing leaves it as it is. */
function draggedIntoGroup(target: SectionsDropTarget | null, own: string | null) {
  if (target === null) return own !== null;
  if (target.kind === "settled") return false;
  return (target.threadGroupId === undefined ? own : target.threadGroupId) !== null;
}

/** The list's `gap-px`. */
const ROW_GAP = 1;

/**
 * Slides rows past a dragged thread group. Its heading and rows, `activeIndex` up to `end`, move
 * together: the heading by the pointer, the rows by the offset it publishes.
 */
function slideAroundBlock(
  { index, activeIndex, rects }: Parameters<SortingStrategy>[0],
  end: number,
  slot: number,
) {
  if (index >= activeIndex && index < end) return null;
  const first = rects[activeIndex];
  const last = rects[end - 1];
  if (!first || !last) return null;
  const height = last.top + last.height - first.top + ROW_GAP;
  const position = index < activeIndex ? index : index - (end - activeIndex);
  const y =
    index < activeIndex && position >= slot
      ? height
      : index >= end && position < slot
        ? -height
        : 0;
  return y === 0 ? null : { x: 0, y, scaleX: 1, scaleY: 1 };
}

const SECTION_SLIDE = "transform 160ms ease";

/**
 * Every header in the Sections view (sections, General and the Settled and
 * Snoozed shelves) sits 4px low in its 32px row: closer to the threads it
 * heads than to the group above, at the same height, so nothing reflows.
 */
export const SECTION_HEADER_OFFSET_CLASS = "pt-2";

function scrollParentOf(element: HTMLElement | null): HTMLElement | null {
  for (let node = element?.parentElement ?? null; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/** Measures each section block from its header to the next one (or the list's end marker). */
function measureSectionBlocks(
  list: HTMLElement,
  groupIds: readonly string[],
): SectionBlock[] | null {
  const tops = groupIds.map(
    (groupId) =>
      list
        .querySelector<HTMLElement>(`[data-section-header="${globalThis.CSS.escape(groupId)}"]`)
        ?.getBoundingClientRect().top,
  );
  const end = list.querySelector<HTMLElement>("[data-sections-end]")?.getBoundingClientRect().top;
  if (end === undefined || tops.some((top) => top === undefined)) return null;
  return groupIds.map((groupId, index) => {
    const top = tops[index]!;
    return { groupId, top, height: (tops[index + 1] ?? end) - top };
  });
}

/** A dropped layout, held until the store reflects it so rows never snap back. */
type HeldLayout = {
  /** Every row of each section, in the dropped order. */
  readonly sections: ReadonlyArray<{ readonly id: string; readonly keys: readonly string[] }>;
  /** The dropped thread's new thread group. */
  readonly threadGroup?: { readonly key: string; readonly to: string | null };
  readonly expiresAt: number;
};

const HELD_LAYOUT_MS = 2_000;

export function SidebarSectionsView(props: SidebarSectionsViewProps) {
  const gt = useGT();
  const {
    activeKeysById,
    canDragThread,
    collapsedGroupIds,
    groups,
    onReorderSections,
    onSettleThread,
    pinnedKeysById,
    settledThreads,
    shelfMarkerId,
    snoozedThreads,
  } = props;
  const { unsettleThread, unsnoozeThread, reorderActiveThread, reorderPinnedThread } =
    useThreadActions();
  const { moveThreadsToSection } = useThreadSectionActions();
  const setThreadGroups = useSetThreadGroups();
  const [drag, setDrag] = useState<DragState | null>(null);
  const [held, setHeld] = useState<HeldLayout | null>(null);
  const [pendingDrops, setPendingDrops] = useState(0);
  const onInteractionChange = props.onInteractionChange;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports drag and pending-drop interaction state to the parent callback
  useEffect(() => {
    onInteractionChange?.(drag !== null || pendingDrops > 0);
  }, [drag, onInteractionChange, pendingDrops]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports interaction end to the parent callback on unmount
  useEffect(() => () => onInteractionChange?.(false), [onInteractionChange]);
  const listRef = useRef<HTMLUListElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const threadByKey = (() => {
    const map = new Map<string, Shell>();
    for (const thread of [
      ...groups.flatMap((group) => group.threads),
      ...snoozedThreads,
      ...settledThreads,
    ]) {
      map.set(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread);
    }
    return map;
  })();

  // A held layout expires on its own, and stops applying (below) as soon as the
  // live order catches up with it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the dragged order on a timer until the live order catches up
  useEffect(() => {
    if (held === null) return;
    const timer = setTimeout(
      () => setHeld((current) => (current === held ? null : current)),
      Math.max(0, held.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [held]);

  const canonicalSections = groups.map((group) => ({
    id: group.id,
    keys: group.threads.map(keyOf) as readonly string[],
  }));
  const groupById = new Map(groups.map((group) => [group.id, group]));
  // The held layout applies only while it still describes the same rows.
  const heldSections = ((): HeldLayout["sections"] | null => {
    if (held === null) return null;
    const heldKeys = new Set(held.sections.flatMap((section) => section.keys));
    if (
      held.sections.length !== groups.length ||
      held.sections.some((section) => !groupById.has(section.id)) ||
      [...heldKeys].some((key) => !threadByKey.has(key)) ||
      canonicalSections.some((section) => section.keys.some((key) => !heldKeys.has(key)))
    )
      return null;
    // Caught up: the live order already matches, so drags are allowed again.
    const caughtUp =
      held.sections.every(
        (section, index) =>
          canonicalSections[index]!.id === section.id &&
          canonicalSections[index]!.keys.length === section.keys.length &&
          canonicalSections[index]!.keys.every((key, at) => key === section.keys[at]),
      ) &&
      (held.threadGroup === undefined ||
        (threadByKey.get(held.threadGroup.key)?.group?.id ?? null) === held.threadGroup.to);
    return caughtUp ? null : held.sections;
  })();
  const holding = heldSections !== null;
  // A row dropped from a shelf shows in its section while the shelf still lists it.
  const heldKeysFromShelves = new Set(heldSections?.flatMap((section) => section.keys));
  const heldThreadGroup = holding ? held?.threadGroup : undefined;
  const threadGroupOf = (key: string) =>
    heldThreadGroup?.key === key ? heldThreadGroup.to : (threadByKey.get(key)?.group?.id ?? null);

  const { threadGroupOutlines } = props;
  const headingOf = (threadGroupId: string, members: readonly string[]) => {
    for (const key of members) {
      const outline = threadGroupOutlines.get(key);
      if (outline?.group.id === threadGroupId) return outline;
    }
    return undefined;
  };
  const isPinned = (key: string) => threadByKey.get(key)?.pinnedAt != null;
  // Every row of each section, including those a collapsed section or thread group hides:
  // a drop is planned against the whole section, not only what it shows.
  const fullRowsByGroup = new Map<string, readonly SectionsListItem[]>(
    (heldSections ?? canonicalSections).map(({ id, keys }) => [
      id,
      withThreadGroupHeadings(
        arrangeSectionRows(keys, (key) => ({
          pinned: isPinned(key),
          threadGroupId: threadGroupOf(key),
        })).map(({ row, lifecycle, threadGroupId }) => ({
          kind: "thread",
          id: row,
          lifecycle,
          groupId: id,
          pinned: isPinned(row),
          threadGroupId,
        })),
        headingOf,
      ),
    ]),
  );
  // The sortable list: headers own the rows after them; shelves end it.
  const items: SectionsListItem[] = ((): SectionsListItem[] => {
    const list: SectionsListItem[] = [];
    // A collapsed thread group keeps its heading and the open thread.
    const pushRows = (rows: readonly SectionsListItem[]) => {
      let collapsed = false;
      for (const row of rows) {
        if (row.kind === "group") collapsed = row.collapsed;
        else if (row.kind === "thread") {
          if (row.threadGroupId == null) collapsed = false;
          if (collapsed && row.id !== props.openRowKey) continue;
        }
        list.push(row);
      }
    };
    for (const [groupId, rows] of fullRowsByGroup) {
      list.push({ kind: "header", id: sectionHeaderItemId(groupId), groupId });
      if (collapsedGroupIds.has(groupId))
        list.push(
          ...rows.filter((row) => row.kind === "thread" && row.id === props.routeThreadKey),
        );
      else pushRows(rows);
    }
    const shelfRows = (
      shelf: "snoozed" | "settled",
      threads: readonly Shell[],
    ): SectionsListItem[] =>
      withThreadGroupHeadings(
        threads
          .filter((thread) => !heldKeysFromShelves.has(keyOf(thread)))
          .map((thread) => ({
            kind: "thread",
            id: keyOf(thread),
            lifecycle: shelf,
            groupId: null,
            ...(shelf === "snoozed" && thread.pinnedAt != null ? { pinned: true } : {}),
            threadGroupId: thread.group?.id ?? null,
          })),
        headingOf,
      );
    if (props.showSnoozedShelf) {
      list.push({ kind: "shelf", id: shelfMarkerId("snoozed"), shelf: "snoozed" });
      pushRows(shelfRows("snoozed", snoozedThreads));
    }
    list.push({ kind: "shelf", id: shelfMarkerId("settled"), shelf: "settled" });
    pushRows(shelfRows("settled", settledThreads));
    return list;
  })();

  const sortableIds = items.map((item) => item.id);
  // Rows and headers slide to the same insertion slot the drop will commit.
  const sortingStrategy = ((args) => {
    const lifted = items[args.activeIndex];
    if (args.overIndex < 0 || (lifted?.kind !== "thread" && lifted?.kind !== "group"))
      return verticalListSortingStrategy(args);
    const overIndex = sectionsDropIndex(
      items,
      args.activeIndex,
      args.overIndex,
      drag?.kind === "thread" ? drag.placement : "before",
    );
    return lifted.kind === "thread"
      ? verticalListSortingStrategy({ ...args, overIndex })
      : slideAroundBlock(args, sectionsDragEnd(items, args.activeIndex), overIndex);
  }) as SortingStrategy;

  // By the thread's own pin: an unpinned member can list beside its group's pinned one.
  const planLifecycleByKey = (() => {
    const map = new Map<string, SectionsLifecycle>(
      items.flatMap((item) => (item.kind === "thread" ? [[item.id, item.lifecycle] as const] : [])),
    );
    for (const { keys } of canonicalSections)
      for (const key of keys) map.set(key, isPinned(key) ? "pinned" : "active");
    return map;
  })();
  const { threadGroupOrders } = props;
  const planThreadGroups: SectionsThreadGroups = {
    of: (key) => threadByKey.get(key)?.group?.id ?? null,
    hasOwnKey: (key, kind) => {
      const thread = threadByKey.get(key);
      return (kind === "pinned" ? thread?.pinOrderKey : thread?.activeOrderKey) != null;
    },
    shownOrder: (groupId) => threadGroupOrders.shown.get(groupId) ?? [],
    savedOrder: (groupId) => threadGroupOrders.saved.get(groupId) ?? [],
  };

  const handleDragStart = (event: DragStartEvent) => {
    const id = String(event.active.id);
    const groupId = sectionGroupIdFromHeaderItemId(id);
    if (groupId === null) {
      onInteractionChange?.(true);
      setDrag({ kind: "thread", key: id, target: null, placement: "before" });
      return;
    }
    const groupIds = groups.map((group) => group.id);
    const list = listRef.current;
    const blocks = list ? measureSectionBlocks(list, groupIds) : null;
    const pointer = event.activatorEvent as PointerEvent | null;
    if (blocks === null || pointer === null || typeof pointer.clientY !== "number") return;
    const scroller = scrollParentOf(list);
    onInteractionChange?.(true);
    setDrag({
      kind: "section",
      groupId,
      preview: groupIds,
      geometry: {
        blocks,
        pointerY: pointer.clientY,
        scroller,
        scrollTop: scroller?.scrollTop ?? 0,
      },
    });
  };

  // Measure against the untransformed droppable rects: preview animations must
  // not change the insertion side beneath a stationary pointer. Use the pointer
  // rather than the lifted card's centre so pickup position cannot bias the slot.
  const collisionDetection = ((args) => {
    if (sectionGroupIdFromHeaderItemId(String(args.active.id)) !== null) return [];
    const pointer = args.pointerCoordinates;
    const rect = args.collisionRect;
    const collisions = closestCenter(
      pointer
        ? {
            ...args,
            collisionRect: {
              ...rect,
              top: pointer.y - rect.height / 2,
              bottom: pointer.y + rect.height / 2,
            },
          }
        : args,
    );
    const nearest = collisions[0];
    if (!nearest) return collisions;
    const item = items.find((entry) => entry.id === nearest.id);
    const targetRect = args.droppableRects.get(nearest.id);
    const placement: SectionsDropPlacement =
      pointer &&
      targetRect &&
      item?.kind === "header" &&
      pointer.y < targetRect.top + targetRect.height / 2
        ? "before-header"
        : (item?.kind === "thread" || item?.kind === "group") &&
            item.groupId !== null &&
            pointer &&
            targetRect &&
            pointer.y >= targetRect.top + targetRect.height / 2
          ? "after"
          : "before";
    return [{ ...nearest, data: { ...nearest.data, placement } }, ...collisions.slice(1)];
  }) as CollisionDetection;

  const reportFailure = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : gt`An error occurred.`,
      }),
    );
  };

  const dropSection = (next: readonly string[]) => {
    const current = groups.map((group) => group.id);
    if (next.every((groupId, index) => groupId === current[index])) return;
    // Hold the new section order, so the blocks stay where they slid while
    // the catalog write travels.
    const keysById = new Map(canonicalSections.map((section) => [section.id, section.keys]));
    setHeld({
      sections: next.map((id) => ({ id, keys: keysById.get(id) ?? [] })),
      expiresAt: Date.now() + HELD_LAYOUT_MS,
    });
    onReorderSections(next);
  };

  /** What dropping the lifted row or thread group over `overId` would do; null when nothing. */
  const planThreadDrop = (activeKey: string, overId: string, placement: SectionsDropPlacement) => {
    const source = items.find((item) => item.id === activeKey);
    const resolved = resolveSectionsDropTarget(items, activeKey, overId, placement, (groupId) =>
      fullRowsByGroup.get(groupId),
    );
    if (resolved === null) return null;
    // A thread joins only its own environment's sections; General takes any.
    const accepts = (threads: readonly Shell[]) => {
      if (resolved.kind !== "section" || resolved.groupId === GENERAL_SECTION_GROUP_ID) return true;
      const environmentId = sectionRefFromGroupId(resolved.groupId)?.environmentId;
      return threads.every((thread) => thread.environmentId === environmentId);
    };
    const shared = {
      lifecycleByKey: planLifecycleByKey,
      pinnedKeysById,
      activeKeysById,
      threadGroups: planThreadGroups,
      toSectionId: (groupId: string) => {
        const ref = sectionRefFromGroupId(groupId);
        return ref === null ? null : ThreadSectionId.make(ref.sectionId);
      },
      canWriteOrderKeys: (ids: readonly string[], group: "pinned" | "active") =>
        ids.every((id) => {
          const row = threadByKey.get(id);
          return (
            row !== undefined && readEnvironmentSupportsThreadReorder(row.environmentId, group)
          );
        }),
      canonicalActiveOrder: props.canonicalGroupOrders?.get(
        resolved.kind === "section" ? resolved.groupId : "",
      ),
    };
    if (source?.kind === "group") {
      if (resolved.kind !== "section" || source.groupId === null) return null;
      const threads = props.threadGroupMembers(source.threadGroupId, source.groupId);
      if (threads.length === 0 || !accepts(threads)) return null;
      const plan = planSectionsThreadGroupDrop({
        ...shared,
        source: { ...source, groupId: source.groupId },
        target: resolved,
      });
      return plan.kind === "none" ? null : { threads, target: resolved, plan };
    }
    const thread = threadByKey.get(activeKey);
    if (thread === undefined || source?.kind !== "thread" || !accepts([thread])) return null;
    // A machine with Thread groups off cannot save the change, so the row only moves.
    const target =
      resolved.kind === "section" && !readEnvironmentThreadGroupsEnabled(thread.environmentId)
        ? { ...resolved, threadGroupId: undefined }
        : resolved;
    const plan = planSectionsThreadDrop({
      ...shared,
      source: {
        key: activeKey,
        lifecycle: source.lifecycle,
        groupId: source.groupId,
        pinned: thread.pinnedAt != null,
      },
      target,
      targetOrderBefore:
        target.kind === "section" ? (groupById.get(target.groupId)?.threads.map(keyOf) ?? []) : [],
    });
    return plan.kind === "none" ? null : { threads: [thread], target, plan };
  };

  // Only a drop that changes something highlights its section or shelf.
  const handleDragOver = (event: DragOverEvent | DragMoveEvent) => {
    const activeId = String(event.active.id);
    if (sectionGroupIdFromHeaderItemId(activeId) !== null) return;
    const placement = threadDropPlacement(event);
    const target = event.over
      ? (planThreadDrop(activeId, String(event.over.id), placement)?.target ?? null)
      : null;
    setDrag((current) =>
      current?.kind === "thread" && current.key === activeId
        ? { ...current, target, placement }
        : current,
    );
  };

  const handleDragMove = (event: DragMoveEvent) => {
    // The hovered id can stay the same while the pointer crosses its midpoint.
    handleDragOver(event);
    setDrag((current) => {
      if (current?.kind !== "section") return current;
      const { geometry } = current;
      const scrolled = (geometry.scroller?.scrollTop ?? 0) - geometry.scrollTop;
      const pointerY = geometry.pointerY + event.delta.y + scrolled;
      const preview = resolveSectionDragOrder(geometry.blocks, current.groupId, pointerY);
      return preview.every((groupId, position) => groupId === current.preview[position])
        ? current
        : { ...current, preview };
    });
  };

  const dropThread = (activeKey: string, overId: string, placement: SectionsDropPlacement) => {
    const planned = planThreadDrop(activeKey, overId, placement);
    if (planned === null) return;
    const { threads, target, plan } = planned;
    const threadRefs = threads.map((thread) => scopeThreadRef(thread.environmentId, thread.id));
    const [thread] = threads;
    const [threadRef] = threadRefs;
    if (thread === undefined || threadRef === undefined) return;
    if (plan.kind === "settle") {
      onSettleThread(threadRef);
      return;
    }
    const nextThreadGroup =
      plan.threadGroupId === undefined || plan.threadGroupId === null
        ? plan.threadGroupId
        : [...threadGroupOutlines.values()].find(({ group }) => group.id === plan.threadGroupId)
            ?.group;
    if (target.kind === "section") {
      // Show the drop where it landed while the writes travel.
      const moved = new Set([activeKey, ...threads.map(keyOf)]);
      setHeld({
        sections: canonicalSections.map(({ id, keys }) => ({
          id,
          keys: id === target.groupId ? target.order : keys.filter((key) => !moved.has(key)),
        })),
        ...(plan.threadGroupId === undefined
          ? {}
          : { threadGroup: { key: activeKey, to: plan.threadGroupId } }),
        expiresAt: Date.now() + HELD_LAYOUT_MS,
      });
    }

    const release = () => setHeld(null);
    setPendingDrops((count) => count + 1);
    void (async () => {
      if (plan.unsettle) {
        const result = await unsettleThread(threadRef);
        if (result._tag === "Failure") {
          release();
          return reportFailure(gt`Failed to un-settle thread`, result);
        }
      }
      if (plan.unsnooze) {
        const result = await unsnoozeThread(threadRef);
        if (result._tag === "Failure") {
          release();
          return reportFailure(gt`Failed to wake thread`, result);
        }
      }
      if (
        plan.sectionId !== undefined &&
        !(await moveThreadsToSection(
          threadRefs,
          plan.sectionId === null
            ? null
            : { environmentId: thread.environmentId, sectionId: plan.sectionId },
        ))
      ) {
        release();
        return;
      }
      // Stop on failure; each successful key write remains a valid placement.
      for (const assignment of plan.assignments) {
        const target = threadByKey.get(assignment.id);
        if (target === undefined) continue;
        const result = await (plan.group === "pinned" ? reorderPinnedThread : reorderActiveThread)(
          scopeThreadRef(target.environmentId, target.id),
          assignment.orderKey,
        );
        if (result._tag === "Failure") {
          reportFailure(
            plan.group === "pinned"
              ? gt`Failed to reorder pinned threads`
              : gt`Failed to reorder threads`,
            result,
          );
          release();
          return;
        }
      }
      if (plan.group === "active") {
        props.onManualPlacements?.(
          plan.placements,
          new Map(plan.assignments.map((assignment) => [assignment.id, assignment.orderKey])),
        );
      }
      // Last, so a failure on the way leaves the thread in its own group. It reports itself.
      if (nextThreadGroup !== undefined)
        await setThreadGroups([{ thread, group: nextThreadGroup }]);
      // Every write has been applied locally by now; show the store's order.
      release();
    })().finally(() => setPendingDrops((count) => count - 1));
  };

  const handleDragEnd = useStableCallback((event: DragEndEvent) => {
    const current = drag;
    setDrag(null);
    if (current === null) return;
    if (current.kind === "section") dropSection(current.preview);
    else if (event.over !== null)
      dropThread(current.key, String(event.over.id), threadDropPlacement(event));
  });
  const handleDragCancel = () => setDrag(null);

  const dragTarget = drag?.kind === "thread" ? drag.target : null;
  const draggingThreadKey = drag?.kind === "thread" ? drag.key : null;
  const lifted = items.find((item) => item.id === draggingThreadKey);
  const liftedHeading = lifted?.kind === "group" ? lifted : undefined;
  const outlineById = new Map(
    [...threadGroupOutlines.values()].map((outline) => [outline.id, outline]),
  );
  // Until a drop is saved the outlines are from before it; the headings show the rows it leaves.
  if (heldSections !== null) {
    for (const [groupId, rows] of fullRowsByGroup) {
      for (const item of rows) {
        if (item.kind !== "group") continue;
        const keys = rows.flatMap((row) =>
          row.kind === "thread" &&
          row.threadGroupId === item.threadGroupId &&
          row.lifecycle === item.lifecycle
            ? [row.id]
            : [],
        );
        const outline = headingOf(item.threadGroupId, keys);
        if (outline === undefined) continue;
        outlineById.set(item.id, {
          ...outline,
          id: threadGroupHeadingId(item.lifecycle, item.threadGroupId, groupId),
          members: keys.flatMap((key) => threadByKey.get(key) ?? []),
          active: props.openRowKey !== null && keys.includes(props.openRowKey),
        });
      }
    }
  }
  const partKey = (item: {
    lifecycle: string;
    groupId: string | null;
    threadGroupId?: string | null;
  }) => JSON.stringify([item.groupId ?? item.lifecycle, item.threadGroupId ?? null]);
  const outlineByPart = new Map(
    items.flatMap((item) =>
      item.kind === "group" ? [[partKey(item), outlineById.get(item.id)] as const] : [],
    ),
  );
  const dropVerbFor = (key: string, lifecycle: SectionsLifecycle): SidebarDropVerb | null => {
    if (draggingThreadKey !== key || dragTarget === null) return null;
    if (dragTarget.kind === "settled") return lifecycle === "settled" ? null : "settle";
    if (lifecycle === "settled") return "unsettle";
    if (lifecycle === "snoozed") return "wake";
    return null;
  };

  const liftedGroup = drag?.kind === "section" ? groupById.get(drag.groupId) : undefined;
  const shifts =
    drag?.kind === "section" ? sectionShifts(drag.geometry.blocks, drag.preview) : null;
  const shiftedSortable = (
    sortable: SectionsRowSortable,
    groupId: string | null,
  ): SectionsRowSortable => {
    const shift = shifts !== null && groupId !== null ? (shifts.get(groupId) ?? 0) : null;
    if (shift === null) return sortable;
    return {
      ...sortable,
      transform: { x: 0, y: shift, scaleX: 1, scaleY: 1 },
      transition: SECTION_SLIDE,
    };
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      modifiers={[restrictToVerticalAxis, restrictToFirstScrollableAncestor]}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <SortableContext items={sortableIds} strategy={sortingStrategy}>
        <ul ref={listRef} role="list" className="relative flex flex-1 flex-col gap-px">
          {props.leading}
          {items.map((item, index) => {
            if (item.kind === "header") {
              const group = groupById.get(item.groupId);
              if (group === undefined) return null;
              return (
                <SectionHeaderRow
                  key={item.id}
                  itemId={item.id}
                  group={group}
                  label={group.section?.name ?? gt({ context: "default sidebar section" })`General`}
                  machine={
                    group.environmentId === null
                      ? null
                      : (props.environmentMachines?.get(group.environmentId) ?? null)
                  }
                  collapsed={collapsedGroupIds.has(group.id)}
                  isDropTarget={dragTarget?.kind === "section" && dragTarget.groupId === group.id}
                  lifted={drag?.kind === "section" && drag.groupId === group.id}
                  shiftY={shifts?.get(group.id) ?? null}
                  renaming={group.section !== null && props.renamingSectionId === group.id}
                  onToggle={() => props.onToggleGroup(group.id)}
                  onStartRename={() => props.onRenamingSectionChange(group.id)}
                  onCancelRename={() => props.onRenamingSectionChange(null)}
                  onRename={(name) => props.onRenameSection(group.id, name)}
                  onMenu={(position) => {
                    if (group.section) props.onSectionMenu(group, position);
                  }}
                  onNewThread={() => {
                    props.onNewThreadInSection(group.section === null ? null : group);
                  }}
                />
              );
            }
            if (item.kind === "shelf") {
              // New sections join the end of the list, so the row sits after the last one.
              const firstShelf = items.findIndex((entry) => entry.kind === "shelf") === index;
              return (
                <Fragment key={item.id}>
                  {firstShelf ? <AddSectionRow onClick={props.onStartCreateSection} /> : null}
                  {props.renderShelfHeader(item.shelf, {
                    dragging: drag?.kind === "thread",
                    isDropTarget: item.shelf === "settled" && dragTarget?.kind === "settled",
                  })}
                </Fragment>
              );
            }
            if (item.kind === "group") {
              const outline = outlineById.get(item.id);
              if (outline === undefined) return null;
              return (
                <Fragment key={item.id}>
                  {props.renderThreadGroupHeading(outline, {
                    draggable:
                      item.groupId !== null && !holding && outline.members.every(canDragThread),
                    shiftY:
                      shifts !== null && item.groupId !== null
                        ? (shifts.get(item.groupId) ?? 0)
                        : null,
                    groupId: item.groupId,
                  })}
                </Fragment>
              );
            }
            const thread = threadByKey.get(item.id);
            if (thread === undefined) return null;
            const threadGroupId = item.threadGroupId ?? null;
            const next = items[index + 1];
            return (
              <SortableSectionsRow
                key={item.id}
                id={item.id}
                disabled={holding || !canDragThread(thread)}
              >
                {(sortable) =>
                  props.renderThreadRow(
                    thread,
                    item.lifecycle,
                    shiftedSortable(sortable, item.groupId),
                    dropVerbFor(item.id, item.lifecycle),
                    {
                      outline: outlineByPart.get(partKey(item)),
                      last: next?.kind !== "thread" || next.threadGroupId !== threadGroupId,
                      followsDrag:
                        liftedHeading !== undefined &&
                        threadGroupId === liftedHeading.threadGroupId &&
                        item.groupId === liftedHeading.groupId,
                      dragInGroup:
                        draggingThreadKey === item.id
                          ? draggedIntoGroup(dragTarget, threadGroupId)
                          : null,
                    },
                  )
                }
              </SortableSectionsRow>
            );
          })}
          {props.trailing}
        </ul>
      </SortableContext>
      {liftedGroup ? (
        <DragOverlay dropAnimation={null}>
          <div className="flex h-8 items-center gap-2 rounded-md bg-sidebar-row-active px-2 text-xs font-medium text-sidebar-foreground/80 shadow-sm">
            <FadeTruncate
              text={
                liftedGroup.section?.name ?? gt({ context: "default sidebar section" })`General`
              }
              className="shrink"
            />
            <span aria-hidden className="h-px min-w-6 flex-1 bg-sidebar-foreground/25" />
          </div>
        </DragOverlay>
      ) : null}
    </DndContext>
  );
}

function SortableSectionsRow(props: {
  id: string;
  disabled: boolean;
  children: (sortable: SectionsRowSortable) => ReactNode;
}) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.id,
    disabled: { draggable: props.disabled },
  });
  // dnd-kit memoizes each field but not the bag; memoized rows need a stable one.
  const sortable = { listeners, setNodeRef, transform, transition, isDragging };
  return props.children(sortable);
}

function SectionHeaderRow(props: {
  itemId: string;
  group: SectionGroup<Shell>;
  label: string;
  /** The section's machine, shown while sections from several machines are listed. */
  machine: SectionMachine | null;
  collapsed: boolean;
  isDropTarget: boolean;
  /** The section being dragged: it slides with its rows and takes the accent. */
  lifted: boolean;
  /** Section-drag slide, in px; null when no section is being dragged. */
  shiftY: number | null;
  renaming: boolean;
  onToggle: () => void;
  onStartRename: () => void;
  onCancelRename: () => void;
  onRename: (name: string) => void;
  onMenu: (position: { x: number; y: number }) => void;
  onNewThread: () => void;
}) {
  const gt = useGT();
  const { group } = props;
  const isUserSection = group.section !== null;
  const { listeners, setNodeRef, transform, transition } = useSortable({
    id: props.itemId,
    disabled: { draggable: props.renaming },
  });
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const status = props.collapsed
    ? summarizeSectionStatus(
        group.threads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            visits[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
          ),
        })),
      )
    : [];
  const openMenu = (event: { clientX: number; clientY: number; preventDefault: () => void }) => {
    event.preventDefault();
    props.onMenu({ x: event.clientX, y: event.clientY });
  };
  // Same look as the Snoozed and Settled shelf headers, labelled with the name.
  return (
    <li
      ref={setNodeRef}
      data-thread-selection-safe
      data-testid={`sidebar-thread-section-${group.id}`}
      data-section-header={group.id}
      className={cn("mx-0.5 h-8 list-none", SECTION_HEADER_OFFSET_CLASS)}
      style={
        props.shiftY === null
          ? { transform: CSS.Translate.toString(transform), transition }
          : { transform: `translate3d(0, ${props.shiftY}px, 0)`, transition: SECTION_SLIDE }
      }
    >
      <div
        className={cn(
          "group/section-header flex h-full w-full items-center gap-2 px-2 text-xs font-medium text-sidebar-muted-foreground/60",
          (props.isDropTarget || props.lifted) && "text-primary",
        )}
        onContextMenu={isUserSection ? openMenu : undefined}
      >
        {props.renaming && group.section ? (
          <SectionNameInput
            initialName={group.section.name}
            ariaLabel={gt`Section name`}
            onSubmit={props.onRename}
            onCancel={props.onCancelRename}
          />
        ) : (
          <button
            type="button"
            aria-expanded={!props.collapsed}
            onClick={(event) => {
              // The second click of a double-click renames instead.
              if (event.detail <= 1) props.onToggle();
            }}
            onDoubleClick={
              isUserSection
                ? () => {
                    // Undo the first click's toggle, then rename in place.
                    props.onToggle();
                    props.onStartRename();
                  }
                : undefined
            }
            // Wraps so the rule can drop to a clipped second line: it shows
            // only while at least 24px are left beside the name, never as a stub.
            className="flex h-full min-w-0 flex-1 cursor-pointer flex-wrap content-start gap-x-2 overflow-hidden text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            {...listeners}
          >
            {/* One unit that shrinks as a whole: long names fade out while the
                collapsed count and chevron stay whole beside them. */}
            <span className="flex h-full min-w-0 items-center gap-2">
              <FadeTruncate text={props.label} className="shrink" />
              {/* An icon, not the name, so a narrow sidebar keeps the section's name. */}
              {props.machine !== null ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        role="img"
                        aria-label={props.machine.label}
                        className="-ms-1 inline-flex shrink-0 opacity-70"
                      />
                    }
                  >
                    <EnvironmentMachineIcon
                      aria-hidden
                      kind={props.machine.kind}
                      className="size-3"
                    />
                  </TooltipTrigger>
                  <TooltipPopup side="top">{props.machine.label}</TooltipPopup>
                </Tooltip>
              ) : null}
              {props.collapsed ? (
                <span className="-ms-1 shrink-0 tabular-nums">({group.threads.length})</span>
              ) : null}
              {/* Points where the section is: right when collapsed, down when
                  open. Shown on hover while open, always while collapsed. */}
              <ChevronRightIcon
                aria-hidden
                className={cn(
                  "-ms-1 size-3 shrink-0 transition-[rotate,opacity]",
                  !props.collapsed &&
                    "rotate-90 opacity-0 group-focus-within/section-header:opacity-100 group-hover/section-header:opacity-100",
                )}
              />
              {status.length > 0 ? <SectionStatusDot status={status} /> : null}
            </span>
            <span aria-hidden className="flex h-full min-w-6 flex-1 items-center">
              <span
                className={cn(
                  "h-px w-full bg-sidebar-border/60",
                  props.isDropTarget && "bg-primary/50",
                )}
              />
            </span>
          </button>
        )}
        {props.renaming ? null : (
          // Always shown, so a section's actions are visible without hovering.
          <span className="flex shrink-0 items-center gap-1.5">
            {/* General can't be renamed or deleted, so it has no section menu. */}
            {isUserSection ? (
              <HeaderIconButton
                label={gt`Section actions`}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  props.onMenu({ x: rect.left, y: rect.bottom + 4 });
                }}
              >
                <EllipsisIcon className="size-3.5" />
              </HeaderIconButton>
            ) : null}
            <HeaderIconButton
              label={isUserSection ? gt`New thread in section` : gt`New thread`}
              onClick={props.onNewThread}
            >
              {/* Same glyph as the sidebar's New thread button. */}
              <SquarePenIcon className="size-3.5" />
            </HeaderIconButton>
          </span>
        )}
      </div>
    </li>
  );
}

const SECTION_STATUS_DOT_CLASS_NAME: Record<SectionStatusKind, string> = {
  attention: "bg-warning",
  failed: "bg-error",
  done: "bg-success",
  working: "bg-info",
  waiting: "border border-muted-foreground",
};

const SECTION_STATUS_LABEL: Record<SectionStatusKind, string> = {
  attention: "needs you",
  failed: "failed",
  done: "done",
  working: "working",
  waiting: "waiting",
};

/** A closed section's most urgent thread state; hovering lists every state's count. */
function SectionStatusDot(props: { status: ReturnType<typeof summarizeSectionStatus> }) {
  const label = props.status
    .map(({ kind, count }) => `${count} ${SECTION_STATUS_LABEL[kind]}`)
    .join(" · ");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              SECTION_STATUS_DOT_CLASS_NAME[props.status[0]!.kind],
            )}
          />
        }
      />
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

function HeaderIconButton(props: {
  label: string;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            onClick={props.onClick}
            className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-(--sidebar-icon-color) hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
          >
            {props.children}
          </button>
        }
      />
      <TooltipPopup side="top">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

function SectionNameInput(props: {
  initialName: string;
  ariaLabel: string;
  placeholder?: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(props.initialName);
  const settledRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses and selects the rename input DOM node on mount
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const finish = (commit: boolean) => {
    if (settledRef.current) return;
    settledRef.current = true;
    const trimmed = name.trim();
    if (commit && trimmed.length > 0) props.onSubmit(trimmed);
    else props.onCancel();
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  };
  return (
    <input
      ref={inputRef}
      aria-label={props.ariaLabel}
      value={name}
      maxLength={80}
      placeholder={props.placeholder}
      onChange={(event) => setName(readTypedSectionName(event))}
      onKeyDown={onKeyDown}
      onBlur={() => finish(true)}
      className="h-6 min-w-0 flex-1 rounded border border-ring bg-background px-1.5 text-xs font-medium text-foreground outline-none"
    />
  );
}

function AddSectionRow(props: { onClick: (anchor: SectionCreateAnchor) => void }) {
  return (
    <li className="mx-0.5 h-8 list-none" data-sections-end>
      <button
        type="button"
        onClick={(event) => props.onClick(event.currentTarget)}
        data-testid="sidebar-add-section"
        className="flex h-full w-full cursor-pointer items-center gap-2 rounded-md px-2 text-start text-xs font-medium text-sidebar-muted-foreground/60 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
      >
        <PlusIcon aria-hidden className="size-3 shrink-0" />
        <T>New section</T>
      </button>
    </li>
  );
}
