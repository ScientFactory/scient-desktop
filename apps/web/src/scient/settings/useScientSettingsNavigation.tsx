import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useRouterState } from "@tanstack/react-router";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { Collapsible, CollapsiblePanel } from "../../components/ui/collapsible";
import {
  SidebarMenuAction,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "../../components/ui/sidebar";
import { scrollToSettingsTarget } from "../../components/settings/settingsLayout";
import { validateSettingsScopeSearch } from "../../components/settings/settingsScope";
import {
  SETTINGS_SECTION_LABELS,
  settingsNavGroups,
  type SettingsPath,
  type SettingsSearchItem,
} from "../../components/settings/settingsSearch";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { accountsAvailability, accountsNeedYou } from "../accounts/accountsState";
import { defaultAccountsEnvironmentIdAtom } from "../accounts/defaultAccountsEnvironment";
import { visibleSettingsNavGroups } from "./settingsNavigationVisibility";
import {
  getVisibleSettingsSectionIds,
  observeSettingsSectionVisibility,
  type SettingsSectionVisibilityState,
} from "./settingsSectionVisibility";

// Every page, so a page section list follows whichever page is open.
const SETTINGS_NAV_PATHS = settingsNavGroups(true).flatMap((group) => group.paths);

/** Section labels are `msg()` strings, resolved where they show. */
const SETTINGS_PAGE_SECTIONS: Partial<
  Readonly<Record<SettingsPath, ReadonlyArray<{ label: string | Msg; targetId: string }>>>
> = {
  "/settings/general": [
    { label: msg({ context: "settings section" })`Notifications`, targetId: "notifications" },
    { label: msg({ context: "settings section" })`Sidebar`, targetId: "sidebar" },
    { label: msg("Confirmations"), targetId: "confirmations" },
    {
      label: msg({ context: "settings section about what is shown" })`Display`,
      targetId: "display",
    },
  ],
  "/settings/appearance": [
    { label: msg("Colors & themes"), targetId: "appearance" },
    { label: msg({ context: "settings section" })`Interface`, targetId: "appearance-interface" },
    { label: msg("Typography"), targetId: "typography" },
  ],
  "/settings/threads": [
    { label: msg("New projects"), targetId: "new-projects" },
    { label: msg("New threads"), targetId: "project-defaults" },
    { label: msg("Usage limits"), targetId: "usage-limits" },
    { label: msg("Auto-settle"), targetId: "auto-settle" },
    { label: msg("Text generation"), targetId: "text-generation" },
    { label: msg({ context: "settings section" })`Forks`, targetId: "forks" },
  ],
  "/settings/browser": [
    { label: msg("Agent access"), targetId: "browser-agent-access" },
    { label: msg({ context: "settings section" })`Browsing`, targetId: "browser" },
    { label: msg({ context: "settings section" })`Recordings`, targetId: "browser-recordings" },
  ],
  "/settings/source-control": [
    { label: msg("Repositories"), targetId: "source-control-defaults" },
    { label: msg("Version control"), targetId: "source-control" },
    { label: msg("Writing & review"), targetId: "source-control-text-generation" },
  ],
  "/settings/maintenance": [
    { label: msg({ context: "settings section" })`Updates`, targetId: "updates" },
    { label: msg("Background activity"), targetId: "background" },
    { label: msg("Artifacts and logs"), targetId: "storage-artifacts" },
    { label: msg("Diagnostics"), targetId: "diagnostics-section" },
  ],
  "/settings/about": [
    { label: msg({ context: "settings section about the app" })`App`, targetId: "about" },
    { label: msg({ context: "settings section" })`Legal`, targetId: "legal" },
  ],
};

function SettingsSubmenuCollapse({
  id,
  open,
  children,
}: {
  readonly id: string;
  readonly open: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Collapsible open={open}>
      <CollapsiblePanel id={id} motion="fast">
        {children}
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** Accounts on the computer the Accounts page would open on; older servers do not have it. */
function useSettingsAccounts() {
  const search = useLocation({ select: (location) => location.search });
  const { machine } = validateSettingsScopeSearch(search);
  const defaultEnvironmentId = useAtomValue(defaultAccountsEnvironmentIdAtom);
  const environmentId = machine ? EnvironmentId.make(machine) : defaultEnvironmentId;
  const accountsAvailable = useAtomValue(accountsAvailability(environmentId));
  const accountsWaiting = useAtomValue(accountsNeedYou(environmentId));
  return { accountsAvailable, accountsWaiting };
}

/** What Scient adds to T3's settings nav: which pages show, the Accounts mark and page outlines. */
export function useScientSettingsNavigation(pathname: string) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { accountsAvailable, accountsWaiting } = useSettingsAccounts();
  const { isMobile, setOpenMobile } = useSidebar();
  const resolvedPathname = useRouterState({ select: (state) => state.resolvedLocation?.pathname });
  const [expandedSettingsPath, setExpandedSettingsPath] = useState<SettingsPath | null>(null);
  const [sectionVisibility, setSectionVisibility] = useState<SettingsSectionVisibilityState | null>(
    null,
  );
  const activeSettingsPath = SETTINGS_NAV_PATHS.find(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
  // The page whose content is on screen. The watcher's lifetime is keyed on this string, not
  // on an object built during render: that object's identity follows the compiler's memo
  // grouping, so a report could rebuild it and restart the watcher, which reports again.
  const observedSettingsPath = SETTINGS_NAV_PATHS.find(
    (path) => resolvedPathname === path || resolvedPathname?.startsWith(`${path}/`) === true,
  );
  // Results describe one visit. Dropping them once another page is observed keeps a return
  // visit from showing what was in view last time.
  if (sectionVisibility && sectionVisibility.path !== observedSettingsPath) {
    setSectionVisibility(null);
  }
  const visiblePageSectionIds = getVisibleSettingsSectionIds({
    activePath: activeSettingsPath,
    observedPath: observedSettingsPath,
    visibility: sectionVisibility,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes settings section visibility in the page container DOM and mirrors it into state
  useEffect(() => {
    if (!observedSettingsPath) return;
    const pageSections = SETTINGS_PAGE_SECTIONS[observedSettingsPath];
    if (!pageSections) return;
    const container = document.querySelector<HTMLElement>("[data-settings-page-layout]");
    if (!container) return;

    return observeSettingsSectionVisibility({
      container,
      targetIds: pageSections.map((section) => section.targetId),
      onChange(targetIds) {
        setSectionVisibility({ path: observedSettingsPath, targetIds: new Set(targetIds) });
      },
    });
  }, [observedSettingsPath]);

  const handlePageSectionClick = (to: SettingsPath, targetId: string) => {
    if (isMobile) {
      setOpenMobile(false);
    }
    if (pathname === to && scrollToSettingsTarget(targetId, { highlight: false })) {
      return;
    }
    void navigate({
      to,
      hash: targetId,
      replace: true,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: false },
    });
  };

  const visibleGroups = (groups: ReturnType<typeof settingsNavGroups>) =>
    visibleSettingsNavGroups(groups, { isDesktop: isElectron, accountsAvailable });

  const visibleResults = (results: ReadonlyArray<SettingsSearchItem>) =>
    results.filter((item) => item.to !== "/settings/accounts" || accountsAvailable);

  /** Marks Accounts while a request there waits for the person. */
  const renderAttention = (to: SettingsPath) =>
    to === "/settings/accounts" && accountsWaiting ? (
      <span
        role="img"
        aria-label={gt`Needs you`}
        className="ms-auto size-1.5 shrink-0 rounded-full bg-primary"
      />
    ) : null;

  /** The page's section outline, hidden while the nav is an icon rail. */
  const renderPageSections = (to: SettingsPath, { expanded }: { expanded: boolean }) => {
    const label = messages(SETTINGS_SECTION_LABELS[to]);
    const pageSections = SETTINGS_PAGE_SECTIONS[to];
    const isActive = activeSettingsPath === to;
    const pageSectionsId = `settings-page-sections-${to.slice("/settings/".length)}`;
    const pageSectionsExpanded = isActive && expandedSettingsPath === to;
    return (
      <div className={cn("contents", !expanded && "max-md:hidden")}>
        {isActive && pageSections ? (
          <SidebarMenuAction
            type="button"
            aria-label={
              pageSectionsExpanded
                ? gt`Hide ${{ page: label }} sections`
                : gt`Show ${{ page: label }} sections`
            }
            aria-expanded={pageSectionsExpanded}
            aria-controls={pageSectionsId}
            onClick={() => {
              setExpandedSettingsPath((currentPath) => (currentPath === to ? null : to));
            }}
          >
            <ChevronRightIcon
              className={cn(
                "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                pageSectionsExpanded && "rotate-90",
              )}
            />
          </SidebarMenuAction>
        ) : null}
        {pageSections ? (
          <SettingsSubmenuCollapse id={pageSectionsId} open={pageSectionsExpanded}>
            <SidebarMenuSub variant="plain">
              {pageSections.map((section) => (
                <SidebarMenuSubItem key={section.targetId}>
                  <SidebarMenuSubButton
                    render={<button type="button" />}
                    size="sm"
                    data-visible={visiblePageSectionIds.has(section.targetId)}
                    className={cn(
                      "w-full text-sidebar-muted-foreground/65",
                      visiblePageSectionIds.has(section.targetId) &&
                        "font-medium text-sidebar-foreground",
                    )}
                    onClick={() => handlePageSectionClick(to, section.targetId)}
                  >
                    <span className="ms-0.5">{messages(section.label)}</span>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              ))}
            </SidebarMenuSub>
          </SettingsSubmenuCollapse>
        ) : null}
      </div>
    );
  };

  return { visibleGroups, visibleResults, renderAttention, renderPageSections };
}
