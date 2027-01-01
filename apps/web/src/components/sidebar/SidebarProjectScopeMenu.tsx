import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { part, plural, T, useGT } from "gt-react";
import {
  CheckIcon,
  FolderIcon,
  FolderPlusIcon,
  FoldersIcon,
  SettingsIcon,
  StarIcon,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useReducer,
  useRef,
  useState,
} from "react";

import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { shortcutLabelForCommand } from "~/keybindings";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { textDirection } from "~/textDirection";
import { cn } from "~/lib/utils";
// SCIENT-FORK:START — the Favorites row and direct multi-select toggles.
import { FAVORITES_SCOPE_KEY } from "~/scient/sidebar/threadFavorites";
// SCIENT-FORK:END
import { SidebarEnvironmentFilter } from "./SidebarEnvironmentFilter";
import { ProjectRowActions } from "../ProjectComboboxRow";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import { ADD_PROJECT_SCOPE_ITEM_VALUE, reduceSidebarProjectScopeMenuState } from "../Sidebar.logic";
import { useVirtualizedCombobox, VirtualizedComboboxList } from "../VirtualizedComboboxList";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TooltipScrollDismissArea } from "../ui/tooltip";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

const ALL_PROJECTS_SCOPE_VALUE = "all";

const EMPTY_PROJECT_GROUP_MAP: ReadonlyMap<string, SidebarProjectSnapshot> = new Map();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function identityKey(value: string) {
  return value;
}

// SCIENT-FORK:START — every row's icon is followed by one selection slot, so names line up and the
// mark never covers the icon: a filled check on chosen rows, an empty ring on rows the icon toggles,
// and nothing on the rest (Add project, an unchosen All projects).
function ProjectScopeRowIcon(props: {
  readonly isSelected: boolean;
  readonly children: ReactNode;
  /** An empty ring marks a row whose icon adds it to the selection. */
  readonly toggleable?: boolean;
}) {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {props.children}
      <span
        data-testid="project-scope-check"
        data-selected={props.isSelected ? "" : undefined}
        className={cn(
          "pointer-events-none grid size-3.5 shrink-0 place-items-center rounded-full",
          props.isSelected
            ? "bg-primary"
            : props.toggleable
              ? "border border-muted-foreground/55 transition-colors group-hover/scope-toggle:border-primary group-hover/scope-toggle:bg-primary/15 in-data-highlighted:border-foreground/70"
              : null,
        )}
      >
        {props.isSelected ? (
          <CheckIcon className="size-2.5 text-primary-foreground" strokeWidth={3.5} aria-hidden />
        ) : null}
      </span>
    </span>
  );
}
// SCIENT-FORK:END

// SCIENT-FORK:START — a row's icon adds it to or removes it from the selection without closing
// the menu; its name still opens it alone. Keyboard users have Shift+Enter, so the button stays
// out of the tab order like the row's pin.
function ProjectScopeToggle(props: {
  readonly name: string;
  readonly isSelected: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={
        props.isSelected
          ? gt`Remove ${{ name: props.name }} from the selection`
          : gt`Add ${{ name: props.name }} to the selection`
      }
      render={
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="project-scope-toggle"
          className="group/scope-toggle -my-1 -ms-1.5 -me-1 flex shrink-0 cursor-pointer items-center self-stretch rounded-sm ps-1.5 pe-1 outline-none"
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.preventDefault()}
          // Base UI items commit on mouseup once the popup has been open briefly.
          onMouseUp={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            props.onToggle();
          }}
        />
      }
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}
// SCIENT-FORK:END

export interface SidebarProjectScopeMenuProps {
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly environments: readonly { environmentId: EnvironmentId; label: string }[];
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly onChangeEnvironmentFilter: (next: ReadonlySet<EnvironmentId>) => void;
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly scopedProjectGroups: readonly SidebarProjectSnapshot[];
  readonly projectScopeKeys: readonly string[];
  // SCIENT-FORK:START — the Favorites row: starred threads across projects.
  readonly favoritesSelected: boolean;
  // Null while starred threads outside the shells are still being read: no count shows.
  readonly favoriteCount: number | null;
  // SCIENT-FORK:END
  readonly showProjectEnvironments: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
  readonly onToggleProjectScopeKey: (key: string) => void;
  readonly onOpenProjectSettings: (projectGroup: SidebarProjectSnapshot) => void;
  readonly onOpenAddProject: () => void;
}

/**
 * Isolated sidebar project scope dropdown. Keeps transient open/search state and virtualized
 * list work out of `Sidebar` so opening or filtering never re-renders thread rows.
 */
export function SidebarProjectScopeMenu({
  triggerRef,
  environments,
  excludedEnvironmentIds,
  onChangeEnvironmentFilter,
  scopeGroups,
  scopedProjectGroups,
  projectScopeKeys,
  favoritesSelected,
  favoriteCount,
  showProjectEnvironments,
  primaryEnvironmentId,
  environmentMachineById,
  keybindings,
  onSetProjectScopeKeys,
  onToggleProjectScopeKey,
  onOpenProjectSettings,
  onOpenAddProject,
}: SidebarProjectScopeMenuProps) {
  const gt = useGT();
  const selected = environments.filter(
    (environment) => !excludedEnvironmentIds.has(environment.environmentId),
  );
  const filtered = selected.length < environments.length;
  const showEnvironmentFilter = environments.length > 1 || filtered;
  const environmentLabel = !filtered
    ? gt`All environments`
    : selected.length === 0
      ? gt`No environments`
      : selected.length === 1
        ? selected[0]!.label
        : gt`${plural(
            { count: selected.length },
            {
              one: part`${{ count: selected.length }} environments`,
              other: part`${{ count: selected.length }} environments`,
            },
          )}`;

  const scopeNames = [
    ...(favoritesSelected ? [gt`Favorites`] : []),
    ...scopedProjectGroups.map((project) => project.displayName),
  ];
  const projectLabel =
    scopeNames.length > 0 ? gt`Projects: ${{ projects: scopeNames.join(", ") }}` : gt`Projects`;
  const [menuState, dispatchMenu] = useReducer(reduceSidebarProjectScopeMenuState, {
    open: false,
    query: "",
  });
  const [popupMounted, setPopupMounted] = useState(false);
  // SCIENT-FORK: a toggle keeps the menu open, so it offers Done to close it.
  const [toggledWhileOpen, setToggledWhileOpen] = useState(false);
  const hasPopupContent = menuState.open || popupMounted;
  const baseFilter = ComboboxPrimitive.useFilter();
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const combobox = useVirtualizedCombobox();
  // Safari may click after Ctrl+click opens settings; suppress that selection until the picker reopens.
  const suppressNextScopeChangeRef = useRef(false);

  // Keeping string keys available while closed lets Base UI track selectedIndex before open
  // without allocating row maps or search sets.
  const baseKeys: readonly string[] = [
    ADD_PROJECT_SCOPE_ITEM_VALUE,
    ALL_PROJECTS_SCOPE_VALUE,
    FAVORITES_SCOPE_KEY, // SCIENT-FORK
    ...scopeGroups.map((project) => project.projectKey),
  ];
  const projectGroupByScopeKey: ReadonlyMap<string, SidebarProjectSnapshot> = hasPopupContent
    ? new Map(scopeGroups.map((project) => [project.projectKey, project] as const))
    : EMPTY_PROJECT_GROUP_MAP;

  // Pinning from a row keeps rows in place while the menu is open.
  const orderedKeys = useOrderWhileOpen(baseKeys, identityKey, hasPopupContent);

  const projectScopeKeySet: ReadonlySet<string> = hasPopupContent
    ? new Set(projectScopeKeys)
    : EMPTY_STRING_SET;

  // SCIENT-FORK: Favorites counts as one more selected row.
  const selectedRowKeys = favoritesSelected
    ? [FAVORITES_SCOPE_KEY, ...projectScopeKeys]
    : projectScopeKeys;
  const selectedKey =
    selectedRowKeys.length > 1
      ? null
      : (orderedKeys.find((key) => key === (selectedRowKeys[0] ?? ALL_PROJECTS_SCOPE_VALUE)) ??
        ALL_PROJECTS_SCOPE_VALUE);

  const initialSelectedIndex =
    hasPopupContent && selectedRowKeys.length > 0 ? orderedKeys.indexOf(selectedRowKeys[0]!) : -1;

  const normalizedQuery = hasPopupContent ? menuState.query.trim().normalize("NFC") : "";
  const filteredKeys: readonly string[] =
    !hasPopupContent || normalizedQuery.length === 0
      ? orderedKeys
      : orderedKeys.filter((key) => {
          if (
            key === ALL_PROJECTS_SCOPE_VALUE ||
            key === ADD_PROJECT_SCOPE_ITEM_VALUE ||
            key === FAVORITES_SCOPE_KEY
          ) {
            return false;
          }
          const project = projectGroupByScopeKey.get(key);
          return (
            project !== undefined &&
            baseFilter.contains(project.displayName.normalize("NFC"), normalizedQuery)
          );
        });

  const labelForKey = (key: string) => {
    if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) return gt`Add project`;
    if (key === ALL_PROJECTS_SCOPE_VALUE) return gt`All projects`;
    if (key === FAVORITES_SCOPE_KEY) return gt`Favorites`;
    return projectGroupByScopeKey.get(key)?.displayName ?? key;
  };

  const pinShortcutLabel = hasPopupContent
    ? shortcutLabelForCommand(keybindings, "thread.pin")
    : null;

  const handleProjectSettings = (
    event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLInputElement>,
    projectGroup: SidebarProjectSnapshot,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    suppressNextScopeChangeRef.current = true;
    combobox.clearHighlight();
    dispatchMenu({ type: "project-settings-opened" });
    onOpenProjectSettings(projectGroup);
  };

  const toggleScopeKey = (key: string) => {
    setToggledWhileOpen(true);
    onToggleProjectScopeKey(key);
  };

  const commitKeySelection = (key: string) => {
    if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) {
      dispatchMenu({ type: "open-changed", open: false });
      onOpenAddProject();
      return;
    }
    if (key === ALL_PROJECTS_SCOPE_VALUE) {
      onSetProjectScopeKeys([]);
    } else {
      // A row's name, Favorites included, opens it alone.
      onSetProjectScopeKeys([key]);
    }
  };

  const listExtraData = {
    projectScopeKeys,
    favoritesSelected,
    favoriteCount,
    showProjectEnvironments,
    primaryEnvironmentId,
    environmentMachineById,
    pinShortcutLabel,
    scopeGroups,
  };

  return (
    <Combobox
      items={orderedKeys}
      filteredItems={filteredKeys}
      autoHighlight
      virtualized
      itemToStringLabel={labelForKey}
      open={menuState.open}
      onOpenChange={(open, eventDetails) => {
        if (eventDetails.isCanceled) return;
        if (open) {
          suppressNextScopeChangeRef.current = false;
          setPopupMounted(true);
          setToggledWhileOpen(false);
        }
        if (!open) combobox.clearHighlight();
        dispatchMenu({ type: "open-changed", open });
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setPopupMounted(false);
      }}
      onItemHighlighted={(key, eventDetails) => {
        combobox.onItemHighlighted(menuState.open, key, eventDetails);
      }}
      value={selectedKey}
      onValueChange={(key, eventDetails) => {
        if (suppressNextScopeChangeRef.current) {
          suppressNextScopeChangeRef.current = false;
          return;
        }
        if (!key) return;
        if (
          key !== ADD_PROJECT_SCOPE_ITEM_VALUE &&
          key !== ALL_PROJECTS_SCOPE_VALUE &&
          eventDetails.event instanceof MouseEvent &&
          eventDetails.event.shiftKey
        ) {
          // Canceling skips Base UI's commit, which would freeze the search query, and its close.
          eventDetails.cancel();
          toggleScopeKey(key);
          return;
        }
        commitKeySelection(key);
      }}
    >
      <ComboboxTrigger
        ref={triggerRef}
        render={
          <SidebarHeaderIconButton
            label={
              filtered
                ? gt`${{ projects: projectLabel }} · ${{ environments: environmentLabel }}`
                : projectLabel
            }
          />
        }
      >
        {favoritesSelected ? (
          // SCIENT-FORK: Favorites leads the trigger's icons, before the first project.
          <span className="flex shrink-0">
            <StarIcon
              aria-hidden
              className={cn(
                "fill-current text-warning",
                scopedProjectGroups.length > 0 ? "size-3.5" : "size-4",
              )}
            />
            {scopedProjectGroups[0] ? (
              <span className="-ms-1 flex rounded-[25%] bg-sidebar ring-2 ring-sidebar">
                <ProjectFavicon
                  project={scopedProjectGroups[0]}
                  fallbackProjects={groupIconFallbacks(
                    scopedProjectGroups[0].memberProjects,
                    scopedProjectGroups[0],
                  )}
                  className="size-3.5"
                />
              </span>
            ) : null}
          </span>
        ) : scopedProjectGroups.length > 1 ? (
          <span className="flex shrink-0">
            {scopedProjectGroups.slice(0, 2).map((project, index) => (
              <span
                key={project.projectKey}
                className={
                  index === 0 ? "flex" : "-ms-1 flex rounded-[25%] bg-sidebar ring-2 ring-sidebar"
                }
              >
                <ProjectFavicon
                  project={project}
                  fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                  className="size-3.5"
                />
              </span>
            ))}
          </span>
        ) : scopedProjectGroups[0] ? (
          <span className="flex shrink-0">
            <ProjectFavicon
              project={scopedProjectGroups[0]}
              fallbackProjects={groupIconFallbacks(
                scopedProjectGroups[0].memberProjects,
                scopedProjectGroups[0],
              )}
              className="size-4"
            />
          </span>
        ) : (
          // SCIENT-FORK: the project-scope trigger uses a folders icon.
          <FoldersIcon className="size-4" />
        )}
        {filtered ? (
          <span
            aria-hidden
            className="absolute top-1 end-1 size-1.5 rounded-full bg-warning ring-2 ring-sidebar"
          />
        ) : null}
      </ComboboxTrigger>
      {/* Refocusing the trigger after a pointer close shows its focus ring and opens its tooltip. */}
      <ComboboxPopup
        maxHeight={showEnvironmentFilter ? "available" : "default"}
        aria-label={gt`Projects`}
        align="start"
        collisionAvoidance={{ side: "flip", align: "shift" }}
        className="w-[min(18rem,var(--available-width))] overflow-hidden"
        finalFocus={(closeType) => closeType === "keyboard"}
        render={<TooltipScrollDismissArea holdPositionOnExit />}
      >
        <ComboboxSearchInput
          aria-label={gt`Search projects`}
          placeholder={gt`Search projects...`}
          value={menuState.query}
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) {
              return;
            }
            const scopeKey = combobox.getHighlightedKey();
            const project = scopeKey ? projectGroupByScopeKey.get(scopeKey) : null;
            // The thread pin shortcut pins the highlighted project here.
            if (
              project &&
              canPinProjectGroup(project) &&
              isProjectPinShortcut(event, keybindings)
            ) {
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) toggleProjectGroupPin(project);
              return;
            }
            if (event.ctrlKey || event.altKey || event.metaKey) return;
            if (event.shiftKey && event.key === "Enter") {
              // SCIENT-FORK: Favorites toggles like a project.
              const toggleKey = scopeKey === FAVORITES_SCOPE_KEY ? scopeKey : project?.projectKey;
              if (!toggleKey) return;
              event.preventDefault();
              toggleScopeKey(toggleKey);
              return;
            }
            if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) {
              return;
            }
            if (project) handleProjectSettings(event, project);
          }}
          onChange={(event) => {
            dispatchMenu({
              type: "query-changed",
              query: event.target.value,
            });
          }}
          // SCIENT-FORK: a toggle keeps the menu open, so Done closes it.
          endAction={
            toggledWhileOpen ? (
              <Button
                size="micro"
                variant="ghost-primary"
                onClick={() => {
                  combobox.clearHighlight();
                  dispatchMenu({ type: "open-changed", open: false });
                }}
              >
                <T>Done</T>
              </Button>
            ) : null
          }
        />
        <ComboboxEmpty>
          <T>No matching projects.</T>
        </ComboboxEmpty>
        <VirtualizedComboboxList
          items={filteredKeys}
          controller={combobox}
          extraData={listExtraData}
          initialSelectedIndex={initialSelectedIndex}
          searchQuery={menuState.query}
          aria-multiselectable
          aria-label={gt`Projects`}
          renderItem={(key, index) => {
            const label = labelForKey(key);
            if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) {
              return (
                <ComboboxItem
                  key={key}
                  index={index}
                  aria-posinset={index + 1}
                  aria-setsize={filteredKeys.length}
                  hideIndicator
                  value={key}
                >
                  {/* SCIENT-FORK: an empty selection slot keeps its name in line. */}
                  <ProjectScopeRowIcon isSelected={false}>
                    <FolderPlusIcon className="size-4 shrink-0" />
                  </ProjectScopeRowIcon>
                  <span dir="auto" className="min-w-0 truncate text-sm">
                    {label}
                  </span>
                  {/* Keeps "Add project" as tall as the project rows. */}
                  <span className="ms-auto size-7 shrink-0 sm:size-6" />
                </ComboboxItem>
              );
            }
            // SCIENT-FORK:START — the Favorites row, then a rule above the projects.
            if (key === FAVORITES_SCOPE_KEY) {
              return (
                <div key={key} className="flex flex-col">
                  <ComboboxItem
                    index={index}
                    aria-posinset={index + 1}
                    aria-setsize={filteredKeys.length}
                    hideIndicator
                    value={key}
                    aria-selected={favoritesSelected}
                    data-selected={undefined}
                    data-testid="project-scope-favorites"
                  >
                    <ProjectScopeToggle
                      name={label}
                      isSelected={favoritesSelected}
                      onToggle={() => toggleScopeKey(key)}
                    >
                      <ProjectScopeRowIcon isSelected={favoritesSelected} toggleable>
                        <StarIcon className="size-4 shrink-0 fill-current text-warning" />
                      </ProjectScopeRowIcon>
                    </ProjectScopeToggle>
                    <span className="min-w-0 truncate text-sm">{label}</span>
                    {/* A visual count; the list's rows already say how many threads it shows. */}
                    <span
                      aria-hidden
                      className="ms-auto flex h-7 shrink-0 items-center pe-1.5 text-xs text-muted-foreground tabular-nums sm:h-6"
                    >
                      {favoriteCount}
                    </span>
                  </ComboboxItem>
                  <div role="separator" className="mx-2 my-1 border-t border-border/70" />
                </div>
              );
            }
            // SCIENT-FORK:END
            const project = projectGroupByScopeKey.get(key) ?? null;
            const isSelected = project
              ? projectScopeKeySet.has(key)
              : projectScopeKeys.length === 0 && !favoritesSelected;
            return (
              <ComboboxItem
                key={key}
                index={index}
                aria-posinset={index + 1}
                aria-setsize={filteredKeys.length}
                hideIndicator
                value={key}
                aria-selected={isSelected}
                // The icon badge marks selection; Base UI's single value would shade one row.
                data-selected={undefined}
                onContextMenu={(event) => {
                  if (project) handleProjectSettings(event, project);
                }}
              >
                {project ? (
                  <ProjectScopeToggle
                    name={label}
                    isSelected={isSelected}
                    onToggle={() => toggleScopeKey(key)}
                  >
                    <ProjectScopeRowIcon isSelected={isSelected} toggleable>
                      <ProjectFavicon
                        project={project}
                        fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                        className="size-4 shrink-0"
                        defer
                      />
                    </ProjectScopeRowIcon>
                  </ProjectScopeToggle>
                ) : (
                  <ProjectScopeRowIcon isSelected={isSelected}>
                    <FolderIcon className="size-4 shrink-0" />
                  </ProjectScopeRowIcon>
                )}
                <span
                  className="min-w-0 truncate text-sm"
                  dir={project ? textDirection(label) : undefined}
                >
                  {label}
                </span>
                {project && showProjectEnvironments ? (
                  <ProjectEnvironmentBadge
                    group={project}
                    primaryEnvironmentId={primaryEnvironmentId}
                    machineByEnvironmentId={environmentMachineById}
                  />
                ) : null}
                {project ? (
                  <ProjectRowActions
                    pin={
                      canPinProjectGroup(project) ? (
                        <ProjectPinButton
                          name={project.displayName}
                          pinned={project.pinned}
                          shortcutLabel={pinShortcutLabel}
                          onToggle={() => toggleProjectGroupPin(project)}
                        />
                      ) : null
                    }
                    settings={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        tabIndex={-1}
                        aria-hidden="true"
                        title={gt`Project settings for ${{ project: project.displayName }}`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          handleProjectSettings(event, project);
                        }}
                      >
                        <SettingsIcon className="size-3.5" />
                      </Button>
                    }
                  />
                ) : (
                  // Keeps "All projects" as tall as the project rows.
                  <span className="ms-auto size-7 shrink-0 sm:size-6" />
                )}
              </ComboboxItem>
            );
          }}
        />
        {showEnvironmentFilter ? (
          <SidebarEnvironmentFilter
            label={environmentLabel}
            selectedCount={selected.length}
            environments={environments}
            excludedEnvironmentIds={excludedEnvironmentIds}
            machineByEnvironmentId={environmentMachineById}
            primaryEnvironmentId={primaryEnvironmentId}
            onChange={onChangeEnvironmentFilter}
          />
        ) : null}
      </ComboboxPopup>
    </Combobox>
  );
}
