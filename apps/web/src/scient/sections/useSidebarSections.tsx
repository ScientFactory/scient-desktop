import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import {
  activeSortKeys,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import { EnvironmentId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadSectionProjectRef } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { msg, plural, part, useMessages } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import type { SidebarSection } from "../../components/Sidebar.logic";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import type { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useWindowPreference } from "~/scient/multiWindow/windowPreferences";
import { resolveThreadActionProjectRef } from "../../lib/chatThreadActions";
import { readLocalApi } from "../../localApi";
import { useEnvironmentMachines, useEnvironments } from "../../state/environments";
import { environmentServerConfigsAtom } from "../../state/server";
import { useUiStateStore } from "../../uiStateStore";
import { readThreadShell, useDelegatedUnderParent } from "../../state/entities";
import { sortByPlacement } from "./automaticPlacement";
import { placementEligible } from "./placementEligibility";
import { automaticPlacementThreads } from "./placementThreads";
import { migrateLegacyPlacement } from "./placementMigration";
import { useAutomaticPlacement } from "./useAutomaticPlacement";
import { useThreadSectionActions } from "./actions";
import {
  frozenPlacementEnvironmentsKeyAtom,
  loadedThreadEnvironmentsKeyAtom,
} from "./loadedEnvironments";
import { useThreadSectionCatalogs } from "./catalog";
import {
  arrangeSectionRows,
  environmentGroupOrder,
  groupThreadsBySection,
  knownSectionIds,
  type SectionGroup,
  type SectionRef,
  sectionGroupId,
  sectionGroupIdOf,
  sectionGroupIdsInProjectScope,
  sectionRefFromGroupId,
  SidebarViewMode,
} from "./logic";
import { GENERAL_SECTION_GROUP_ID } from "@t3tools/shared/threadSectionCatalog";
import {
  rememberSectionForNewThread,
  useApplyPendingNewThreadSections,
} from "./pendingNewThreadSections";
import { SidebarSectionsToggle } from "./SidebarSectionsToggle";
import { setSidebarSectionScope } from "./sidebarScope";
import type { SectionMachine, SidebarSectionsViewProps } from "./SidebarSectionsView";
import { useEmptySectionCleanup } from "./useEmptySectionCleanup";
import { useNewSectionForThreads } from "./useNewSectionForThreads";
import { useThreadSectionMenu } from "./useThreadSectionMenu";

const SIDEBAR_VIEW_MODE_KEY = "scient:sidebar:view-mode";
const COLLAPSED_SECTIONS_KEY = "scient:sidebar:collapsed-sections";
const CollapsedSectionIds = Schema.Array(Schema.String);
// Group ids name environments, so one browser-local placement serves every viewer.
const PLACEMENT_SCOPE = "sections";

type Shell = EnvironmentThreadShell;

const keyOf = (thread: Shell) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The section's rows as listed, thread groups together, with where each one lists. */
const arrangeThreads = (threads: readonly Shell[]) =>
  arrangeSectionRows(threads, (thread) => ({
    pinned: thread.pinnedAt != null,
    threadGroupId: thread.group?.id ?? null,
  }));

const NO_ORDER_KEYS: ReadonlyMap<string, string> = new Map();

/**
 * Status gathers thread groups across sections and lists a pinned group's unpinned members under
 * Pinned. Each section places its own part, so this puts the threads back in key order, by pin.
 */
function ungatheredThreads(listedPinned: readonly Shell[], listedActive: readonly Shell[]) {
  if (!listedPinned.some((thread) => thread.group))
    return { pinned: listedPinned, active: listedActive, followerKeys: NO_ORDER_KEYS };
  const pinned = sortPinnedThreadsByOrderKey(
    listedPinned.filter((thread) => thread.pinnedAt != null),
  );
  const followers = listedPinned.filter((thread) => thread.pinnedAt == null);
  if (followers.length === 0) return { pinned, active: listedActive, followerKeys: NO_ORDER_KEYS };
  const active = [...followers, ...listedActive];
  const keys = activeSortKeys(active);
  return {
    pinned,
    active: sortActiveThreadsByOrderKey(active),
    followerKeys: new Map(followers.map((thread) => [keyOf(thread), keys.get(thread)!])),
  };
}

/**
 * A project on the section's environment to start its new thread in: the
 * current context's project when it is there, else the project of a thread
 * already in the section (on any shelf), else one the section was created for.
 */
export function projectRefForSection(
  group: Pick<SectionGroup<Shell>, "environmentId" | "section">,
  contextProjectRef: ScopedProjectRef | null,
  threads: readonly Shell[],
): ScopedProjectRef | null {
  const environmentId = group.environmentId;
  const section = group.section;
  if (environmentId === null || contextProjectRef?.environmentId === environmentId) {
    return contextProjectRef;
  }
  const memberProject = threads.find(
    (thread) =>
      thread.archivedAt === null &&
      thread.projectId !== null &&
      thread.environmentId === environmentId &&
      section !== null &&
      thread.sectionId === section.id,
  )?.projectId;
  if (memberProject != null)
    return scopeProjectRef(EnvironmentId.make(environmentId), memberProject);
  const createdIn = section?.createdInProjects?.find((ref) => ref.environmentId === environmentId);
  return createdIn === undefined
    ? null
    : scopeProjectRef(EnvironmentId.make(environmentId), ProjectId.make(createdIn.projectId));
}

/** The Sections view props the sidebar does not supply itself. */
export type SidebarSectionsOwnViewProps = Pick<
  SidebarSectionsViewProps,
  | "groups"
  | "environmentMachines"
  | "collapsedGroupIds"
  | "routeThreadKey"
  | "onToggleGroup"
  | "onReorderSections"
  | "onSectionMenu"
  | "onNewThreadInSection"
  | "renamingSectionId"
  | "onRenamingSectionChange"
  | "onRenameSection"
  | "onStartCreateSection"
  | "canonicalGroupOrders"
  | "threadGroupOrders"
  | "threadGroupMembers"
  | "onManualPlacements"
  | "onInteractionChange"
>;

export function useSidebarSections(input: {
  /** Every thread shell, for membership. */
  readonly threads: readonly Shell[];
  /** The projects of the sidebar's selected project; null under All projects. */
  readonly scopeProjectRefs: readonly ThreadSectionProjectRef[] | null;
  /** Starred threads the Favorites scope lists whatever their project; null without Favorites. */
  readonly scopeThreadKeys?: ReadonlySet<string> | null;
  readonly pinnedThreads: readonly Shell[];
  readonly activeThreads: readonly Shell[];
  readonly routeThreadKey: string | null;
  readonly now: string;
  readonly newThreadContext: ReturnType<typeof useHandleNewThread>;
  /** Closes the mobile sidebar before navigating to a new draft. */
  readonly onBeforeNewThread: () => void;
}) {
  const {
    activeThreads,
    newThreadContext,
    onBeforeNewThread,
    pinnedThreads,
    routeThreadKey,
    scopeProjectRefs,
  } = input;
  const scopeThreadKeys = input.scopeThreadKeys ?? null;
  // Starred threads can sit in any project, so menus outside the sidebar list every section.
  const menuScopeProjectRefs = scopeThreadKeys === null ? scopeProjectRefs : null;
  const m = useMessages();
  const catalogs = useThreadSectionCatalogs();
  const layouts = catalogs.catalogs;
  const { setThreadSection } = useThreadSectionActions();
  // Section creation outside the sidebar records the same selected project.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the sidebar section scope in the module-level store until unmount
  useEffect(() => {
    setSidebarSectionScope(menuScopeProjectRefs);
    return () => setSidebarSectionScope(null);
  }, [menuScopeProjectRefs]);
  const { environments } = useEnvironments();
  const machineById = useEnvironmentMachines();
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const delegatedUnderParent = useDelegatedUnderParent();
  // One machine catching up or offline holds only its own threads' placement.
  const frozenKey = useAtomValue(frozenPlacementEnvironmentsKeyAtom);
  const frozenEnvironmentIds = frozenKey ? frozenKey.split("\n") : [];
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);

  const [viewMode, setViewMode] = useWindowPreference(
    SIDEBAR_VIEW_MODE_KEY,
    "status" as SidebarViewMode,
    SidebarViewMode,
  );
  const [collapsedIds, setCollapsedIds] = useWindowPreference(
    COLLAPSED_SECTIONS_KEY,
    [] as string[],
    CollapsedSectionIds,
  );
  const onSectionCreated = (section: SectionRef) => {
    const groupId = sectionGroupId(section);
    setCollapsedIds((current) =>
      current.filter((id) => id !== groupId && id !== section.sectionId),
    );
  };
  const newSection = useNewSectionForThreads({ onCreated: onSectionCreated });
  const [renamingSectionId, setRenamingSectionId] = useState<string | null>(null);

  // Grouping needs an environment that stores sections; without one the sidebar stays in Status.
  const supported = catalogs.available;
  const sectionsView = viewMode === "sections" && supported;

  // A project scope lists only that project's sections (see sectionGroupIdsInProjectScope).
  const scopeProjectKeys =
    scopeProjectRefs === null
      ? null
      : new Set(scopeProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`));
  const loadedKey = useAtomValue(loadedThreadEnvironmentsKeyAtom);
  const loadedEnvironmentIds = new Set(loadedKey.length > 0 ? loadedKey.split("\n") : []);
  const listedGroupIds = sectionGroupIdsInProjectScope({
    layouts,
    scopeProjectKeys,
    scopeThreadKeys,
    loadedEnvironmentIds,
    threads: input.threads,
  });
  const ungathered = ungatheredThreads(pinnedThreads, activeThreads);
  const canonicalGroups = groupThreadsBySection({
    layouts,
    pinned: ungathered.pinned,
    active: ungathered.active,
    listedGroupIds,
  });
  // Saved before sections were environment-local, collapsed sections are
  // listed by section id alone; those still collapse every section with it.
  const collapsedGroupIds = (() => {
    const stored = new Set(collapsedIds);
    const collapsed = new Set(collapsedIds);
    for (const group of canonicalGroups) {
      if (group.section !== null && stored.has(group.section.id)) collapsed.add(group.id);
    }
    return collapsed as ReadonlySet<string>;
  })();
  // Machine icons qualify section headers once the listed sections come from
  // more than one environment.
  const environmentMachines = (() => {
    const listed = new Set(
      canonicalGroups.flatMap((group) =>
        group.environmentId === null ? [] : [group.environmentId],
      ),
    );
    if (listed.size < 2) return null;
    return new Map(
      environments.flatMap((environment) =>
        listed.has(environment.environmentId)
          ? [
              [
                environment.environmentId as string,
                {
                  label: environment.label,
                  kind: machineById.get(environment.environmentId) ?? "server",
                },
              ] as const,
            ]
          : [],
      ),
    ) as ReadonlyMap<string, SectionMachine>;
  })();
  const completeGroups = (() => {
    const now = input.now;
    return groupThreadsBySection({
      layouts,
      pinned: [],
      active: automaticPlacementThreads(input.threads, serverConfigs, now, delegatedUnderParent),
    });
  })();
  const placementInputs = completeGroups.map((group) => ({
    id: group.id,
    rows: group.threads.map((thread) => {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      return {
        key,
        orderKey: thread.activeOrderKey ?? null,
        eligible: placementEligible(thread, visits[key], input.now),
      };
    }),
  }));
  const knownPlacementKeys = input.threads
    .filter((thread) => thread.archivedAt === null)
    .map((thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)));
  // Once, before placement first reads its storage.
  useState(() => migrateLegacyPlacement(() => window.localStorage, PLACEMENT_SCOPE));
  const placement = useAutomaticPlacement({
    scope: PLACEMENT_SCOPE,
    groups: placementInputs,
    openKey: routeThreadKey,
    ready: sectionsView && frozenKey !== null,
    frozenEnvironmentIds,
    knownKeys: knownPlacementKeys,
  });
  const placedGroups = (() => {
    if (!placement.enabled) return canonicalGroups;
    return canonicalGroups.map((group) => {
      const order = placement.orders.get(group.id);
      if (order === undefined) return group;
      const pinned = group.threads.filter((thread) => thread.pinnedAt != null);
      const active = sortByPlacement(
        group.threads.filter((thread) => thread.pinnedAt == null),
        (thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        order,
      );
      return { ...group, threads: [...pinned, ...active] };
    });
  })();
  const arrangedGroups = placedGroups.map((group) => ({
    group,
    rows: arrangeThreads(group.threads),
  }));
  const groups = arrangedGroups.map(({ group, rows }) => ({
    ...group,
    threads: rows.map(({ row }) => row),
  }));
  // A drop beside a thread group reads the order that placed the group, not the gathered rows.
  const ordersOf = (entries: readonly SectionGroup<Shell>[]) =>
    new Map(entries.map((group) => [group.id, group.threads.map(keyOf)]));
  const threadGroupOrders = { shown: ordersOf(placedGroups), saved: ordersOf(canonicalGroups) };
  const sectionIds = knownSectionIds(layouts);
  const threadGroupMembers = (threadGroupId: string, groupId: string) =>
    input.threads.filter(
      (thread) =>
        thread.archivedAt === null &&
        thread.group?.id === threadGroupId &&
        sectionGroupIdOf(thread, sectionIds) === groupId,
    );
  const canonicalGroupOrders = placement.enabled
    ? new Map(
        canonicalGroups.map((group) => [
          group.id,
          group.threads
            .filter((thread) => thread.pinnedAt == null)
            .map((thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
        ]),
      )
    : undefined;
  const onManualPlacements = ((drops, orderKeys) => {
    placement.onManualPlacements(
      drops.map((drop) => {
        const ref = parseScopedThreadKey(drop.key);
        const thread = ref === null ? null : readThreadShell(ref);
        return {
          ...drop,
          movedRow:
            thread === null
              ? undefined
              : {
                  key: drop.key,
                  orderKey: thread.activeOrderKey ?? null,
                  eligible: placementEligible(
                    thread,
                    useUiStateStore.getState().threadLastVisitedAtById[drop.key],
                    new Date().toISOString(),
                  ),
                },
        };
      }),
      orderKeys,
    );
  }) as NonNullable<SidebarSectionsViewProps["onManualPlacements"]>;
  /** Rows in display order; a collapsed section still shows the open thread. */
  const visibleGroupThreads = groups.flatMap((group) =>
    collapsedGroupIds.has(group.id)
      ? group.threads.filter(
          (thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeThreadKey,
        )
      : group.threads,
  );
  /** Each open section's rows for its thread group headings; a collapsed one shows none. */
  const outlineSections = arrangedGroups.flatMap(({ group, rows }) =>
    collapsedGroupIds.has(group.id)
      ? []
      : (["pinned", "active"] as const).map(
          (lifecycle) =>
            [
              lifecycle,
              rows.filter((row) => row.lifecycle === lifecycle).map(({ row }) => row),
              group.id,
            ] as readonly [SidebarSection, readonly Shell[], string],
        ),
  );

  const { menuFor, handleMenuAction } = useThreadSectionMenu(newSection.request);

  const applyPendingSection = async (threadRef: ScopedThreadRef, section: SectionRef) =>
    (await setThreadSection(threadRef, section))._tag === "Success";
  useApplyPendingNewThreadSections({ threads: input.threads, apply: applyPendingSection });
  useEmptySectionCleanup({ threads: input.threads });

  /** Files a new draft in the section it was started from, when that is on its machine. */
  const fileNewThread = (threadId: ThreadId, environmentId: EnvironmentId, groupId: string) => {
    const section = sectionRefFromGroupId(groupId);
    if (section?.environmentId === environmentId) rememberSectionForNewThread(threadId, section);
  };

  // General starts an ordinary thread; a section files the new thread, which
  // must therefore start on the section's environment.
  const startNewThreadInSection = (group: SectionGroup<Shell> | null) => {
    const contextProjectRef = resolveThreadActionProjectRef({
      activeDraftThread: newThreadContext.activeDraftThread,
      activeThread: newThreadContext.activeThread ?? undefined,
      defaultProjectRef: newThreadContext.defaultProjectRef,
      handleNewThread: newThreadContext.handleNewThread,
    });
    const projectRef =
      group === null
        ? contextProjectRef
        : projectRefForSection(group, contextProjectRef, input.threads);
    if (projectRef === null) {
      if (group !== null && contextProjectRef !== null) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("No project to start the thread in")),
            description: m(
              msg(
                "This section is on another machine. Open a project there, then start the thread from the section.",
              ),
            ),
          }),
        );
      }
      return;
    }
    onBeforeNewThread();
    void newThreadContext.handleNewThread(projectRef).then((draft) => {
      if (draft !== null && group !== null)
        fileNewThread(draft.threadId, projectRef.environmentId, group.id);
    });
  };

  const renameSection = (groupId: string, name: string) => {
    setRenamingSectionId(null);
    const ref = sectionRefFromGroupId(groupId);
    if (ref === null) return;
    void catalogs.rename(ref, name).then((result) => {
      if (result === null) {
        toastManager.add(
          stackedThreadToast({ type: "error", title: m(msg("Failed to rename section")) }),
        );
      } else if (result.kind === "duplicate") {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg`A section named “${{ name: result.existing.name }}” already exists`),
          }),
        );
      }
    });
  };

  /**
   * Takes the new order of the listed groups; hidden sections keep their
   * slots. Each environment saves its own sections' order and General's place
   * among them; environments whose part is unchanged are not written.
   */
  const reorderSections = (listedOrder: readonly string[]) => {
    const before = canonicalGroups.map((group) => group.id);
    const writes = layouts.flatMap((layout) => {
      const next = environmentGroupOrder(layout.environmentId, listedOrder);
      const previous = environmentGroupOrder(layout.environmentId, before);
      if (
        next === null ||
        (previous !== null &&
          next.length === previous.length &&
          next.every((id, index) => id === previous[index]))
      ) {
        return [];
      }
      return [catalogs.reorder(layout.environmentId, next)];
    });
    void Promise.all(writes).then((saved) => {
      if (saved.some((ok) => !ok)) {
        toastManager.add(
          stackedThreadToast({ type: "error", title: m(msg("Failed to reorder sections")) }),
        );
      }
    });
  };

  const deleteSection = async (group: SectionGroup<Shell>) => {
    const api = readLocalApi();
    const section = group.section;
    if (!api || section === null || group.environmentId === null) return;
    const environmentId = EnvironmentId.make(group.environmentId);
    const memberCount = input.threads.filter(
      (thread) =>
        thread.archivedAt === null &&
        thread.environmentId === environmentId &&
        thread.sectionId === section.id,
    ).length;
    const confirmed = await settlePromise(() =>
      api.dialogs.confirm(
        memberCount === 0
          ? m(msg`Delete the section “${{ name: section.name }}”?`)
          : `${m(msg`Delete the section “${{ name: section.name }}”?`)}\n\n${m(
              msg`${plural({ count: memberCount }, { one: part`Its ${{ count: memberCount }} thread will move to General. No conversations are deleted.`, other: part`Its ${{ count: memberCount }} threads will move to General. No conversations are deleted.` })}`,
            )}`,
        { variant: "destructive" },
      ),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return;
    const removed = await catalogs.remove({ environmentId, sectionId: section.id });
    if (removed === null) {
      toastManager.add(
        stackedThreadToast({ type: "error", title: m(msg("Failed to delete section")) }),
      );
      return;
    }
    toastManager.add({
      type: "success",
      title: m(msg`Deleted section “${{ name: section.name }}”`),
      actionProps: {
        children: m(msg("Undo")),
        onClick: () => {
          void catalogs.restore(environmentId, removed);
        },
      },
    });
  };

  const openSectionMenu = async (
    group: SectionGroup<Shell>,
    position: { x: number; y: number },
  ) => {
    const api = readLocalApi();
    if (!api || group.section === null) return;
    // Moves step over General and the listed sections of the same
    // environment: order between environments is not saved.
    const order = groups
      .filter(
        (candidate) =>
          candidate.id === GENERAL_SECTION_GROUP_ID ||
          candidate.environmentId === group.environmentId,
      )
      .map((candidate) => candidate.id);
    const index = order.indexOf(group.id);
    placement.onInteractionChange(true);
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          {
            id: "new-thread",
            label: m(msg("New thread in section")),
            icon: "message-square-plus",
          },
          {
            id: "rename",
            label: m(msg("Rename section")),
            icon: "pencil",
            separatorBefore: true,
          },
          { id: "move-up", label: m(msg("Move up")), disabled: index <= 0 },
          {
            id: "move-down",
            label: m(msg("Move down")),
            disabled: index < 0 || index >= order.length - 1,
          },
          {
            id: "delete",
            label: m(msg("Delete section")),
            icon: "trash",
            destructive: true,
            separatorBefore: true,
          },
        ],
        position,
      ),
    );
    placement.onInteractionChange(false);
    if (clicked._tag === "Failure" || clicked.value === null) return;
    switch (clicked.value) {
      case "new-thread":
        startNewThreadInSection(group);
        return;
      case "rename":
        setRenamingSectionId(group.id);
        return;
      case "move-up":
      case "move-down": {
        const ids = [...order];
        const target = clicked.value === "move-up" ? index - 1 : index + 1;
        ids.splice(index, 1);
        ids.splice(target, 0, group.id);
        reorderSections(ids);
        return;
      }
      case "delete":
        await deleteSection(group);
        return;
    }
  };

  const toggleGroup = (groupId: string) => {
    const legacyId = sectionRefFromGroupId(groupId)?.sectionId;
    const collapsed = collapsedGroupIds.has(groupId);
    setCollapsedIds((current) => {
      const rest = current.filter((id) => id !== groupId && id !== legacyId);
      return collapsed ? rest : [...rest, groupId];
    });
  };

  const viewProps: SidebarSectionsOwnViewProps = {
    groups,
    environmentMachines,
    canonicalGroupOrders,
    threadGroupOrders,
    threadGroupMembers,
    onManualPlacements,
    onInteractionChange: placement.onInteractionChange,
    collapsedGroupIds,
    routeThreadKey,
    onToggleGroup: toggleGroup,
    onReorderSections: reorderSections,
    onSectionMenu: (group, position) => void openSectionMenu(group, position),
    onNewThreadInSection: startNewThreadInSection,
    renamingSectionId,
    onRenamingSectionChange: setRenamingSectionId,
    onRenameSection: renameSection,
    onStartCreateSection: (anchor) => newSection.request([], anchor),
  };

  const toggle: ReactNode = supported ? (
    <SidebarSectionsToggle
      active={sectionsView}
      onActiveChange={(active) => {
        newSection.close();
        setViewMode(active ? "sections" : "status");
      }}
    />
  ) : null;

  return {
    serverConfigs,
    /** True while the sidebar is grouped by section. */
    sectionsView,
    onInteractionChange: placement.onInteractionChange,
    /** A drag reads every thread's order key. */
    interacting: placement.interacting,
    visibleGroupThreads,
    outlineSections,
    /** Order keys of threads that list with the active rows here and in Pinned in Status. */
    followerOrderKeys: ungathered.followerKeys,
    viewProps,
    /** The header's grouping toggle; null when sections are unavailable. */
    toggle,
    /** The anchored creation form shared by both sidebar modes. */
    popover: newSection.popover,
    sectionMenuFor: menuFor,
    handleSectionMenuAction: handleMenuAction,
    fileNewThread,
  };
}
