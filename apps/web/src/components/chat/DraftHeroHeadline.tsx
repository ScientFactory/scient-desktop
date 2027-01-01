import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { DraftId } from "~/composerDraftStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
// SCIENT-FORK:START — the project chip above the composer; the sentence no longer embeds it.
import { T, useGT } from "gt-react";
import {
  SquareDashedIcon,
  ChevronDownIcon,
  FolderIcon,
  FolderPlusIcon,
  ListTreeIcon,
  XIcon,
} from "lucide-react";
// SCIENT-FORK:END
import { type ReactElement, useRef, useState } from "react";

import { ProjectStartCards } from "~/scient/onboarding/ProjectStartCards";
import { openCommandPalette } from "~/commandPaletteBus";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { moveDraftToProject } from "~/lib/moveDraftToProject";
import { readNewThreadProject } from "~/lib/newThreadProject";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { useScratchProject } from "~/hooks/useScratchProject";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "~/hooks/useSettings";
import { isTriagePrompt } from "@t3tools/shared/triagePrompt";
import {
  groupIconFallbacks,
  isPickableProjectMember,
  pickableProjectGroups,
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  type SidebarProjectPickerEntry,
  type SidebarProjectSnapshot,
} from "~/sidebarProjectGrouping";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import { useSortedProjectGroups } from "../CommandPaletteLookups";
import { useVirtualizedCombobox, VirtualizedComboboxList } from "../VirtualizedComboboxList";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { Tooltip, TooltipPopup, TooltipScrollDismissArea, TooltipTrigger } from "../ui/tooltip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
// SCIENT-FORK:START — the project chip above the composer replaces the heading's inline picker.
import { Button } from "../ui/button";
import { DraftProjectName } from "./DraftProjectName";
// SCIENT-FORK:END
import { TriageDraftHero } from "./TriageDraftHero";

const ADD_PROJECT_VALUE = "add-project";
// SCIENT-FORK:START — "No project" is the chip's last choice instead of a line under the heading.
const NO_PROJECT_VALUE = "no-project";
// SCIENT-FORK:END

const EMPTY_STRING_LIST: readonly string[] = [];
const EMPTY_PICKER_ENTRY_MAP: ReadonlyMap<string, SidebarProjectPickerEntry> = new Map();

function identityKey(value: string) {
  return value;
}

interface DraftHeroHeadlineProps {
  readonly home?: boolean;
  readonly draftId: DraftId | null;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectTitle: string | null;
}

export function DraftHeroHeadline({
  home,
  draftId,
  activeProjectRef,
  activeProjectTitle,
}: DraftHeroHeadlineProps) {
  const gt = useGT();
  const projects = useProjects();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // A boolean, so typing in a draft does not re-render the hero.
  const isTriageDraftPrompt = useComposerDraftStore((store) =>
    draftId ? isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? "") : false,
  );
  const groupName = useComposerDraftStore((store) =>
    draftId ? (store.getDraftSession(draftId)?.group?.name ?? null) : null,
  );
  // A machine with Thread groups off starts the thread ungrouped, so the draft names no group.
  const sendsToGroup =
    environments.find((entry) => entry.environmentId === activeProjectRef?.environmentId)
      ?.serverConfig?.settings.threadGroupsEnabled === true;
  const openAddProject = () => openCommandPalette({ open: "add-project", draftId });
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const openProjectDraft = useNewThreadHandler();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectGroups = useSortedProjectGroups(environmentLabelById);
  const pickableGroups = pickableProjectGroups(projectGroups);
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const environmentMachineById = new Map(
    environments.map(
      (environment) =>
        [
          environment.environmentId,
          resolveEnvironmentMachineKind(environment.serverConfig),
        ] as const,
    ),
  );
  const activeProjectGroup =
    activeProjectRef?.projectId == null
      ? null
      : (projectGroups.find((group) =>
          group.memberProjectRefs.some(
            (projectRef) =>
              projectRef.environmentId === activeProjectRef.environmentId &&
              projectRef.projectId === activeProjectRef.projectId,
          ),
        ) ?? null);
  const activeProjectKey = activeProjectGroup?.projectKey ?? "";
  const hasResolvedProject =
    activeProjectRef?.projectId != null &&
    (activeProjectGroup !== null || activeProjectTitle !== null);
  // SCIENT-FORK:START — shouldShowProjectMenu moved below, where it also counts No project.
  const canChooseProject = pickableGroups.some((group) =>
    group.memberProjects.some(isPickableProjectMember),
  );
  // SCIENT-FORK:END
  const activeProject =
    activeProjectRef === null
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === activeProjectRef.environmentId &&
            project.id === activeProjectRef.projectId,
        ) ?? null);
  const resolvedProjectTitle = activeProject
    ? resolveProjectDisplayTitle(activeProject, projects, projectGroupingSettings)
    : activeProjectTitle;
  // The selected checkout's title leads; the group name covers a resolved
  // project whose title has not arrived yet.
  const activeProjectDisplayName = resolvedProjectTitle ?? activeProjectGroup?.displayName ?? null;
  const scratchTargetEnvironmentId = scratchEnvironmentId(activeProjectRef?.environmentId ?? null);
  const scratchWorkspaceRoot = scratchWorkspaceRootFor(scratchTargetEnvironmentId);
  const isScratchDraft =
    activeProject !== null &&
    isScratchProject(activeProject, scratchWorkspaceRootFor(activeProject.environmentId));
  // SCIENT-FORK:START — the chip's menu also offers No project, so it shows when only that does.
  const canStartScratch = scratchWorkspaceRoot !== null && !isScratchDraft;
  const shouldShowProjectMenu = canChooseProject || canStartScratch || isScratchDraft;
  // SCIENT-FORK:END

  // The picker can change the draft's target while the no-project home is
  // still being opened; a stale continuation must not retarget it again. Picking
  // a project clears the pending request, and the draft session is compared
  // against the store when the scratch project arrives.
  const pendingScratchRef = useRef<symbol | null>(null);
  const draftTargetKey = () => {
    const session = draftId ? useComposerDraftStore.getState().getDraftSession(draftId) : null;
    return session
      ? `${session.environmentId}:${session.projectId}:${session.logicalProjectKey}`
      : null;
  };
  const selectProject = (project: (typeof projects)[number]) => {
    if (!draftId) {
      return;
    }
    pendingScratchRef.current = null;
    if (!moveDraftToProject(draftId, project)) {
      const projectRef = scopeProjectRef(project.environmentId, project.id);
      const group = useComposerDraftStore.getState().getDraftSession(draftId)?.group;
      return group ? openProjectDraft(projectRef, { group }) : openProjectDraft(projectRef);
    }
  };
  const startScratch = async (): Promise<boolean> => {
    if (scratchTargetEnvironmentId === null || isScratchDraft) {
      return false;
    }
    const request = Symbol("scratch");
    pendingScratchRef.current = request;
    const requestedTarget = draftTargetKey();
    const project = await openScratchProject(scratchTargetEnvironmentId);
    if (!project || pendingScratchRef.current !== request || draftTargetKey() !== requestedTarget) {
      return false;
    }
    pendingScratchRef.current = null;
    await selectProject(project);
    return true;
  };

  const projectSelector = shouldShowProjectMenu ? (
    <DraftHeroProjectPicker
      pickableGroups={pickableGroups}
      activeProjectRef={activeProjectRef}
      activeProjectKey={activeProjectKey}
      activeProjectGroup={activeProjectGroup}
      activeProjectDisplayName={activeProjectDisplayName}
      isScratchDraft={isScratchDraft}
      canStartScratch={canStartScratch}
      showProjectEnvironments={showProjectEnvironments}
      primaryEnvironmentId={primaryEnvironmentId}
      environmentMachineById={environmentMachineById}
      keybindings={keybindings}
      scratchWorkspaceRootFor={scratchWorkspaceRootFor}
      onSelectProject={selectProject}
      onOpenAddProject={openAddProject}
      onStartScratch={() =>
        void startScratch().then((started) => {
          if (started) {
            document.querySelector<HTMLElement>("[data-draft-project-trigger]")?.focus();
          }
        })
      }
    />
  ) : (
    // SCIENT-FORK:START — without projects the chip adds one; the "or start without a project"
    // line is the chip's No project item.
    <Button
      variant="ghost-muted"
      size="compact"
      onClick={openAddProject}
      className="pointer-events-auto min-w-0 max-w-full"
    >
      <FolderPlusIcon className="shrink-0" />
      <DraftProjectName value={activeProjectDisplayName ?? gt`Add a project`} singleLine />
    </Button>
  );
  // SCIENT-FORK:END

  if (isScratchDraft && isTriageDraftPrompt) {
    const environment = environments.find(
      (entry) => entry.environmentId === activeProject.environmentId,
    );
    return (
      <TriageDraftHero
        machineLabel={environment?.label ?? null}
        serverVersion={environment?.serverConfig?.environment.serverVersion ?? null}
        connected={environment?.connection.phase === "connected"}
      />
    );
  }

  // SCIENT-FORK:START — one question, with the project chosen in a chip above the composer.
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col">
      <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl [@media(max-height:28rem)]:sr-only">
        {hasResolvedProject || isScratchDraft || canChooseProject || canStartScratch ? (
          <T>What should we work on?</T>
        ) : (
          <T>Add a project to start</T>
        )}
      </h1>
      {isScratchDraft && !home ? <ProjectStartCards draftId={draftId} mode="start" /> : null}
      <div className="mt-4 flex w-full min-w-0 items-center">{projectSelector}</div>
      {groupName === null || !sendsToGroup ? null : (
        <p className="mt-2 flex max-w-full items-center justify-center gap-1.5 text-muted-foreground text-sm">
          <ListTreeIcon aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 truncate">{gt`In group ${{ name: groupName }}`}</span>
        </p>
      )}
    </div>
  );
  // SCIENT-FORK:END
}

// SCIENT-FORK:START — the same picker behind an action button elsewhere, e.g. New podcast.
/** Picks one of the person's projects (or adds one) from `trigger`, for an action in that project. */
export function ProjectPickerButton({
  trigger,
  onSelectProject,
}: {
  readonly trigger: ReactElement;
  readonly onSelectProject: (project: EnvironmentProject) => void;
}) {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchWorkspaceRootFor } = useScratchProject();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const projectGroups = useSortedProjectGroups(
    new Map(environments.map((environment) => [environment.environmentId, environment.label])),
  );
  return (
    <DraftHeroProjectPicker
      pickableGroups={pickableProjectGroups(projectGroups)}
      activeProjectRef={null}
      activeProjectKey=""
      activeProjectGroup={null}
      activeProjectDisplayName={null}
      isScratchDraft={false}
      canStartScratch={false}
      showProjectEnvironments={projectGroupsSpanEnvironments(projectGroups)}
      primaryEnvironmentId={primaryEnvironmentId}
      environmentMachineById={
        new Map(
          environments.map((environment) => [
            environment.environmentId,
            resolveEnvironmentMachineKind(environment.serverConfig),
          ]),
        )
      }
      keybindings={keybindings}
      scratchWorkspaceRootFor={scratchWorkspaceRootFor}
      onSelectProject={onSelectProject}
      onOpenAddProject={() => openCommandPalette({ open: "add-project", draftId: null })}
      trigger={trigger}
    />
  );
}
// SCIENT-FORK:END

function DraftHeroProjectPicker({
  pickableGroups,
  activeProjectRef,
  activeProjectKey,
  activeProjectGroup,
  activeProjectDisplayName,
  isScratchDraft,
  canStartScratch,
  showProjectEnvironments,
  primaryEnvironmentId,
  environmentMachineById,
  keybindings,
  scratchWorkspaceRootFor,
  onSelectProject,
  onOpenAddProject,
  onStartScratch,
  trigger,
}: {
  readonly pickableGroups: readonly SidebarProjectSnapshot[];
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectKey: string;
  // SCIENT-FORK:START — the chip shows the active project's icon and name, and offers No project.
  readonly activeProjectGroup: SidebarProjectSnapshot | null;
  readonly activeProjectDisplayName: string | null;
  readonly isScratchDraft: boolean;
  readonly canStartScratch: boolean;
  // SCIENT-FORK:END
  readonly showProjectEnvironments: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly scratchWorkspaceRootFor: (environmentId: EnvironmentId) => string | null;
  readonly onSelectProject: (project: EnvironmentProject) => void;
  readonly onOpenAddProject: () => void;
  // SCIENT-FORK:START
  readonly onStartScratch?: () => void;
  readonly trigger?: ReactElement;
  // SCIENT-FORK:END
}) {
  const gt = useGT();
  const triggerLabel = isScratchDraft
    ? gt`No project`
    : (activeProjectDisplayName ?? gt`Choose a workspace`);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [popupMounted, setPopupMounted] = useState(false);
  const hasPopupContent = pickerOpen || popupMounted;
  const [pickerQuery, setPickerQuery] = useState("");
  const baseFilter = ComboboxPrimitive.useFilter();
  const combobox = useVirtualizedCombobox();
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();

  const projectPickerEntries = hasPopupContent
    ? buildSidebarProjectPickerEntries({
        groups: pickableGroups,
        preferredProjectRef: activeProjectRef,
      })
    : [];
  const projectEntryByKey: ReadonlyMap<string, SidebarProjectPickerEntry> = hasPopupContent
    ? new Map(projectPickerEntries.map((entry) => [entry.group.projectKey, entry] as const))
    : EMPTY_PICKER_ENTRY_MAP;
  const menuEntries = hasPopupContent
    ? projectPickerEntries.filter(
        ({ targetProject }) =>
          !isScratchProject(targetProject, scratchWorkspaceRootFor(targetProject.environmentId)),
      )
    : [];
  // The active project always leads buildSidebarProjectPickerEntries, so seeding it while closed
  // lets Base UI resolve selectedIndex = 0 before open without building every picker entry.
  const baseProjectKeys: readonly string[] = hasPopupContent
    ? menuEntries.map(({ group }) => group.projectKey)
    : activeProjectKey.length > 0
      ? [activeProjectKey]
      : EMPTY_STRING_LIST;

  // Pinning from a row keeps rows in place while the picker is open.
  // SCIENT-FORK:START — only project rows keep their order; the actions always come last.
  const orderedProjectKeys = useOrderWhileOpen(baseProjectKeys, identityKey, hasPopupContent);
  const orderedKeys: readonly string[] = hasPopupContent
    ? [...orderedProjectKeys, ADD_PROJECT_VALUE, ...(canStartScratch ? [NO_PROJECT_VALUE] : [])]
    : orderedProjectKeys;
  // SCIENT-FORK:END

  const pickerSearch = hasPopupContent ? pickerQuery.trim().normalize("NFC") : "";
  const filteredKeys =
    !hasPopupContent || pickerSearch.length === 0
      ? orderedKeys
      : orderedKeys.filter((key) => {
          // SCIENT-FORK: No project is an action too, so a search hides it.
          if (key === ADD_PROJECT_VALUE || key === NO_PROJECT_VALUE) return false;
          const entry = projectEntryByKey.get(key);
          return (
            entry !== undefined &&
            baseFilter.contains(entry.group.displayName.normalize("NFC"), pickerSearch)
          );
        });
  const labelForKey = (key: string) =>
    key === ADD_PROJECT_VALUE
      ? gt`Add project`
      : // SCIENT-FORK: No project's label.
        key === NO_PROJECT_VALUE
        ? gt`No project`
        : (projectEntryByKey.get(key)?.group.displayName ?? key);
  const selectedKey =
    activeProjectKey.length > 0 && orderedKeys.includes(activeProjectKey) ? activeProjectKey : null;
  const initialSelectedIndex =
    hasPopupContent && selectedKey !== null ? orderedKeys.indexOf(selectedKey) : -1;
  const pinShortcutLabel = hasPopupContent
    ? shortcutLabelForCommand(keybindings, "thread.pin")
    : null;

  const commitSelection = (key: string, reason: string) => {
    setPickerOpen(false);
    setPickerQuery("");
    combobox.clearHighlight();
    // SCIENT-FORK:START — Add project and No project run only from a click or Enter on their
    // row, never from a letter typed on the closed chip.
    if (key === ADD_PROJECT_VALUE || key === NO_PROJECT_VALUE) {
      if (reason !== "item-press") return;
      if (key === ADD_PROJECT_VALUE) onOpenAddProject();
      else onStartScratch?.();
      return;
    }
    // SCIENT-FORK:END
    const entry = projectEntryByKey.get(key);
    if (!entry || key === activeProjectKey) {
      return;
    }
    onSelectProject(readNewThreadProject(entry.targetProject));
  };

  const listExtraData = {
    showProjectEnvironments,
    primaryEnvironmentId,
    environmentMachineById,
    pinShortcutLabel,
    pickableGroups,
  };

  return (
    <Combobox
      items={orderedKeys}
      filteredItems={filteredKeys}
      autoHighlight
      virtualized
      itemToStringLabel={labelForKey}
      open={pickerOpen}
      onItemHighlighted={(key, eventDetails) => {
        combobox.onItemHighlighted(pickerOpen, key, eventDetails);
      }}
      onOpenChange={(open) => {
        setPickerOpen(open);
        if (open) setPopupMounted(true);
        setPickerQuery("");
        if (!open) combobox.clearHighlight();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setPopupMounted(false);
      }}
      value={selectedKey}
      onValueChange={(key, details) => {
        if (!key) return;
        commitSelection(key, details.reason);
      }}
    >
      {/* SCIENT-FORK:START — the shared picker can open from a podcast action. */}
      {trigger ? (
        <ComboboxTrigger render={trigger} />
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <ComboboxTrigger
                // SCIENT-FORK:START — a chip above the composer, as the strip below it uses.
                render={<Button variant="ghost-muted" size="compact" />}
                aria-label={triggerLabel}
                data-draft-project-trigger=""
                className="pointer-events-auto min-w-0 max-w-full"
                // SCIENT-FORK:END
              />
            }
          >
            {/* SCIENT-FORK:START */}
            {isScratchDraft ? (
              <SquareDashedIcon className="shrink-0" />
            ) : activeProjectGroup ? (
              <ProjectFavicon project={activeProjectGroup} className="size-3.5 shrink-0" />
            ) : (
              <FolderIcon className="shrink-0" />
            )}
            <DraftProjectName value={triggerLabel} singleLine />
            <ChevronDownIcon className="shrink-0 opacity-60" />
            {/* SCIENT-FORK:END */}
          </TooltipTrigger>
          {/* SCIENT-FORK:START — the chip's tooltip names the active project or its group. */}
          {activeProjectDisplayName && !isScratchDraft ? (
            <TooltipPopup side="top" dir={textDirection(activeProjectDisplayName)}>
              {activeProjectDisplayName}
            </TooltipPopup>
          ) : null}
          {/* SCIENT-FORK:END */}
        </Tooltip>
      )}
      {/* SCIENT-FORK:END */}
      {/* SCIENT-FORK:START — opens from the chip's left edge. */}
      <ComboboxPopup
        align="start"
        className="w-72 overflow-hidden"
        render={<TooltipScrollDismissArea holdPositionOnExit />}
      >
        {/* SCIENT-FORK:END */}
        <ComboboxSearchInput
          aria-label={gt`Search projects`}
          placeholder={gt`Search projects...`}
          value={pickerQuery}
          onChange={(event) => setPickerQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const highlighted = combobox.getHighlightedKey();
            const group = highlighted ? projectEntryByKey.get(highlighted)?.group : undefined;
            if (group && canPinProjectGroup(group) && isProjectPinShortcut(event, keybindings)) {
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) toggleProjectGroupPin(group);
            }
          }}
        />
        <ComboboxEmpty>
          <T>No matching projects.</T>
        </ComboboxEmpty>
        <VirtualizedComboboxList
          items={filteredKeys}
          controller={combobox}
          extraData={listExtraData}
          initialSelectedIndex={initialSelectedIndex}
          searchQuery={pickerQuery}
          renderItem={(key, index) => {
            const label = labelForKey(key);
            const entry = projectEntryByKey.get(key);
            return (
              <ComboboxItem
                key={key}
                index={index}
                aria-posinset={index + 1}
                aria-setsize={filteredKeys.length}
                hideIndicator
                value={key}
              >
                {/* SCIENT-FORK:START — No project's icon. */}
                {key === ADD_PROJECT_VALUE ? (
                  <FolderPlusIcon className="size-4 shrink-0" />
                ) : key === NO_PROJECT_VALUE ? (
                  <XIcon className="size-4 shrink-0" />
                ) : entry ? (
                  <ProjectFavicon
                    project={entry.group}
                    fallbackProjects={groupIconFallbacks(entry.group.memberProjects, entry.group)}
                    className="size-4 shrink-0"
                    defer
                  />
                ) : null}
                {/* SCIENT-FORK:END */}
                <SharedTooltipTrigger
                  render={<span className="min-w-0 flex-1 text-sm" />}
                  label={label}
                >
                  <DraftProjectName value={label} />
                </SharedTooltipTrigger>
                {entry && canPinProjectGroup(entry.group) ? (
                  <ProjectPinButton
                    name={entry.group.displayName}
                    pinned={entry.group.pinned}
                    shortcutLabel={pinShortcutLabel}
                    onToggle={() => toggleProjectGroupPin(entry.group)}
                  />
                ) : null}
                {entry && showProjectEnvironments ? (
                  <ProjectEnvironmentBadge
                    group={entry.group}
                    primaryEnvironmentId={primaryEnvironmentId}
                    machineByEnvironmentId={environmentMachineById}
                  />
                ) : null}
              </ComboboxItem>
            );
          }}
        />
      </ComboboxPopup>
    </Combobox>
  );
}
