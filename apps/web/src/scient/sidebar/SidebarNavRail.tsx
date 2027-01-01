import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ChartNoAxesColumnIcon,
  CloudIcon,
  createLucideIcon,
  HouseIcon,
  ImportIcon,
  LayoutGridIcon,
} from "lucide-react";
import { lazy, Suspense, useRef, type ReactNode } from "react";

import { isElectron } from "../../env";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import {
  initializeScientProjectForOpening,
  inspectScientProjectForOpening,
} from "../../lib/scientProjectInitialization";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useRightPanelStore } from "~/rightPanelStore";
import { APP_HOVER_DELAY_MS } from "../presentation/AppTooltipTiming";
import { AccountsIcon } from "../accounts/AccountsIcon";
import { accountsAvailability } from "../accounts/accountsState";
import { defaultAccountsEnvironmentIdAtom } from "../accounts/defaultAccountsEnvironment";
import { scientRecordingsSurface } from "../rightPanel/surfaces";
import { openPodcastCollection } from "../podcast/threadPodcastDraft";
import { openWholeLibrary } from "../sources/librarySourceRequest";
import { readPreparedConnection } from "../../state/session";
import { FeedbackIcon } from "../feedback/FeedbackCoordinator";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../../components/ui/sidebar";
import { Menu, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { toastManager } from "../../components/ui/toast";
import { stackedThreadToast } from "../../components/ui/toastHelpers";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { SidebarSettingsIcon } from "./SidebarSettingsIcon";
import { WrappedIcon } from "./WrappedIcon";
import { useSidebarUtilityActions } from "./useSidebarUtilityActions";
import "./sidebarNavRail.css";
import { registerRailOtherUpdatesSlot } from "./railOtherUpdatesSlot";
import { readCodeReviewPage } from "../codeReview/codeReviewPage";
import { CollectionMenuItems } from "./CollectionMenuItems";
import { useRecordScientAnalytics } from "../analytics/client";
import { sidebarEntryEvent, type SidebarEntry } from "../analytics/viewCategories";

const ScheduledTasksRailIcon = createLucideIcon("scheduled-tasks-rail", [
  ["circle", { cx: "12", cy: "12", r: "10", key: "face" }],
  ["path", { d: "M12 7v5l-3 3", key: "hands" }],
]);

const ExtensionsRailIcon = createLucideIcon("extensions-rail", [
  ["path", { d: "M18 20a10 10 0 1 1 4-8c0 4-3.5 5.5-7.5 2.5", key: "cord" }],
  ["path", { d: "m7 12 5-5 3 3a3 3 0 0 1 0 4.24l-.76.76a3 3 0 0 1-4.24 0Z", key: "plug" }],
  ["path", { d: "m6 9 2 2m1-5 2 2", key: "prongs" }],
]);

// Keeps Clerk out of the sidebar's bundle; Settings loads the same module this way.
const T3ConnectRailAccount = lazy(() =>
  import("../../components/clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectRailAccount,
  })),
);

type RailPage =
  | "home"
  | "recordings"
  | "scheduled-tasks"
  | "extensions"
  | "accounts"
  | "code-review"
  | "usage"
  | "wrapped"
  | "cloud"
  | "settings";

function railPageFor(pathname: string): RailPage | null {
  if (pathname === "/") return "home";
  if (pathname === "/settings/scheduled-tasks") return "scheduled-tasks";
  if (pathname === "/settings/extensions" || pathname.startsWith("/settings/extensions/")) {
    return "extensions";
  }
  if (pathname === "/settings/accounts") return "accounts";
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "settings";
  if (pathname === "/pull-requests" || pathname === "/issues") return "code-review";
  if (pathname === "/recordings") return "recordings";
  if (pathname === "/usage") return "usage";
  if (pathname === "/wrapped") return "wrapped";
  if (pathname === "/cloud" || pathname.startsWith("/cloud/")) return "cloud";
  return null;
}

/** Every project's sessions in a full-width tab, as the Library and Podcasts open. */
function openAllSessions(ref: ReturnType<typeof scopeThreadRef>) {
  const panel = useRightPanelStore.getState();
  panel.openScient(ref, scientRecordingsSurface());
  panel.setMaximized(ref, true);
}

/**
 * Opens the Library, Sessions or Podcasts in a tab beside a new thread without a project. The
 * Library lists through a Scient project folder and opens PDFs beside a thread; the scratch project
 * gives it both without borrowing one of the person's projects, so its folder is set up as a Scient
 * project first.
 */
function useOpenCollection() {
  const gt = useGT();
  const router = useRouter();
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, openScratchProject } = useScratchProject();
  const handleNewThread = useNewThreadHandler();
  const locationKey = () =>
    router.state.location.state.__TSR_key ??
    router.state.location.state.key ??
    router.state.location.href;
  return async (collection: "library" | "sessions" | "podcasts") => {
    // A navigation while the scratch folder is set up cancels opening the collection. Claiming the new-thread
    // navigation only once setup is done leaves the page's own navigation alone if setup fails.
    const clickedAt = locationKey();
    const environmentId = scratchEnvironmentId(primaryEnvironmentId);
    const prepared = environmentId === null ? null : readPreparedConnection(environmentId);
    if (environmentId === null || prepared === null) {
      // The Sessions page needs no scratch folder.
      if (collection === "sessions") {
        void navigate({ to: "/recordings" });
        return;
      }
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title:
            collection === "library"
              ? gt`The Library is not available yet`
              : gt`Podcasts are not available yet`,
          description: gt`It opens once this computer's server is connected.`,
        }),
      );
      return;
    }
    const project = await openScratchProject(
      environmentId,
      collection === "library"
        ? gt`Could not open the Library`
        : collection === "sessions"
          ? gt`Could not open recordings.`
          : gt`Could not open Podcasts`,
    );
    if (!project) return;
    if (collection === "library") {
      try {
        const inspection = await inspectScientProjectForOpening(prepared, project.workspaceRoot);
        if (inspection.state !== "initialized" && inspection.canInitialize) {
          await initializeScientProjectForOpening({
            prepared,
            root: project.workspaceRoot,
            title: project.title,
          });
        }
      } catch (cause) {
        // The Library still opens and offers its own setup.
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not set up the Library`,
            description: cause instanceof Error ? cause.message : gt`Scient project setup failed.`,
          }),
        );
      }
    }
    if (locationKey() !== clickedAt) return;
    const started = await handleNewThread(scopeProjectRef(project.environmentId, project.id), {
      collectionDraft: true,
    });
    if (!started) return;
    const threadRef = scopeThreadRef(project.environmentId, started.threadId);
    if (collection === "library") openWholeLibrary({ threadRef, root: project.workspaceRoot });
    else if (collection === "sessions") openAllSessions(threadRef);
    else openPodcastCollection(threadRef, "all");
  };
}

function RailItem({
  icon,
  label,
  onClick,
  active = false,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <SidebarMenuItem className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={label}
              aria-current={active ? "page" : undefined}
              isActive={active}
              onClick={onClick}
              size="icon"
            >
              {icon}
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side="inline-end">{label}</TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}

/**
 * Destinations along the sidebar's edge, in place of the footer's buttons. Inside the sidebar it
 * sits below the header over an inset the thread list and footer leave for it; collapsed, it
 * stands alone at the window's edge, full height, under the sidebar toggle.
 */
export function SidebarNavRail({ collapsed }: { collapsed: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const page = useLocation({ select: (location) => railPageFor(location.pathname) });
  const actions = useSidebarUtilityActions();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const showPullRequests = actions.pullRequestsSupported && !hiddenEntries.includes("pullRequests");
  const showIssues = actions.issuesSupported && !hiddenEntries.includes("issues");
  const accountsAvailable = useAtomValue(
    accountsAvailability(useAtomValue(defaultAccountsEnvironmentIdAtom)),
  );
  const openCollection = useOpenCollection();
  const pinned = useRef(false);
  const record = useRecordScientAnalytics();
  /** Records which destination was pressed, by its stable key, then opens it. */
  const opened = (entry: SidebarEntry, open: () => void) => () => {
    record(sidebarEntryEvent(entry, collapsed));
    open();
  };
  const pickCollection = (name: Parameters<typeof openCollection>[0]) =>
    opened(name, () => {
      actions.closeMobileSidebar();
      void openCollection(name);
    });
  const go = (
    entry: SidebarEntry,
    to: "/" | "/settings/scheduled-tasks" | "/settings/extensions" | "/settings/accounts",
  ) =>
    opened(entry, () => {
      actions.closeMobileSidebar();
      void navigate({ to });
    });

  const nav = (
    <nav
      aria-label={gt`Sidebar destinations`}
      // A short window scrolls the rail rather than cutting off its last buttons.
      className={cn(
        "absolute start-0 top-[var(--workspace-topbar-height)] bottom-0 flex w-[var(--sidebar-nav-rail-width)] flex-col items-center justify-between gap-2 overflow-y-auto border-e border-sidebar-border py-2 [scrollbar-width:none]",
        !collapsed && "z-[2]",
      )}
      data-sidebar-nav-rail={collapsed ? undefined : ""}
    >
      <SidebarMenu className="shrink-0 items-center">
        <RailItem
          icon={<HouseIcon />}
          label={gt`Home`}
          onClick={go("home", "/")}
          active={page === "home"}
        />
        <SidebarMenuItem className="shrink-0">
          <Menu
            modal={false}
            onOpenChange={(open, details) => {
              // The first press pins a hover-opened menu, even after a long hover.
              if (details.reason === "trigger-hover" && pinned.current) {
                details.cancel();
                return;
              }
              if (!open && details.reason === "trigger-press" && !pinned.current) {
                details.cancel();
                pinned.current = true;
                return;
              }
              pinned.current = open && details.reason !== "trigger-hover";
            }}
          >
            <MenuTrigger
              openOnHover
              delay={APP_HOVER_DELAY_MS}
              render={
                <SidebarMenuButton
                  size="icon"
                  aria-label={gt`Collections`}
                  isActive={page === "recordings"}
                />
              }
            >
              <LayoutGridIcon />
            </MenuTrigger>
            <MenuPopup side="inline-end" align="start" className="min-w-40">
              <CollectionMenuItems
                onLibrary={pickCollection("library")}
                onPodcasts={pickCollection("podcasts")}
                onSessions={pickCollection("sessions")}
              />
            </MenuPopup>
          </Menu>
        </SidebarMenuItem>
        <RailItem
          icon={<ScheduledTasksRailIcon />}
          label={gt`Scheduled tasks`}
          onClick={go("scheduled_tasks", "/settings/scheduled-tasks")}
          active={page === "scheduled-tasks"}
        />
        <RailItem
          icon={<ExtensionsRailIcon />}
          label={gt`Extensions`}
          onClick={go("extensions", "/settings/extensions")}
          active={page === "extensions"}
        />
        {accountsAvailable ? (
          <RailItem
            icon={<AccountsIcon />}
            label={gt`Accounts & secrets`}
            onClick={go("accounts", "/settings/accounts")}
            active={page === "accounts"}
          />
        ) : null}
        {showPullRequests || showIssues ? (
          <RailItem
            icon={<PullRequestGlyph.pullRequest />}
            label={gt`Code review`}
            onClick={opened("code_review", () => {
              // Reopens whichever page the title switch last showed.
              if (showIssues && (readCodeReviewPage() === "issues" || !showPullRequests)) {
                actions.handleIssuesClick();
              } else {
                actions.handlePullRequestsClick();
              }
            })}
            active={page === "code-review"}
          />
        ) : null}
      </SidebarMenu>
      {/* On its own, midway between the two groups. */}
      <SidebarMenu className="shrink-0 items-center">
        <RailItem
          icon={<WrappedIcon />}
          label={gt`Wrapped 2026`}
          onClick={actions.handleWrappedClick}
          active={page === "wrapped"}
        />
      </SidebarMenu>
      <SidebarMenu className="shrink-0 items-center">
        {actions.cloudAvailable ? (
          <RailItem
            icon={<CloudIcon />}
            label={gt`Cloud conversations`}
            onClick={opened("cloud", actions.handleCloudClick)}
            active={page === "cloud"}
          />
        ) : null}
        {/* The header's update control renders the circle for other updates here. */}
        <SidebarMenuItem
          className="flex size-8 shrink-0 items-center justify-center empty:hidden"
          ref={registerRailOtherUpdatesSlot}
        />
        <RailItem
          icon={<SidebarSettingsIcon />}
          label={gt`Settings`}
          onClick={opened("settings", actions.handleSettingsClick)}
          active={page === "settings"}
        />
        {!hiddenEntries.includes("usage") ? (
          <RailItem
            icon={<ChartNoAxesColumnIcon />}
            label={gt`Usage`}
            onClick={opened("usage", actions.handleUsageClick)}
            active={page === "usage"}
          />
        ) : null}
        {actions.canSendFeedback ? (
          <RailItem
            icon={<FeedbackIcon />}
            label={gt`Send feedback`}
            onClick={opened("feedback", actions.handleFeedbackClick)}
          />
        ) : null}
        <RailItem
          icon={<ImportIcon />}
          label={gt`Import conversation`}
          onClick={opened("import", actions.handleImportClick)}
        />
        <Suspense fallback={null}>
          <T3ConnectRailAccount />
        </Suspense>
      </SidebarMenu>
    </nav>
  );
  if (!collapsed) return nav;
  return (
    <div
      // The rail's border and fill start below the titlebar, so the window controls sit on the
      // main area's titlebar.
      className="relative h-dvh w-[var(--sidebar-nav-rail-width)] shrink-0 bg-background text-sidebar-foreground"
      data-sidebar-nav-rail-collapsed=""
    >
      {isElectron ? (
        // The window still drags by the strip above the icons, as it does by the sidebar header.
        <div className="drag-region h-[var(--workspace-topbar-height)]" />
      ) : null}
      {nav}
    </div>
  );
}

/** With the rail on, the open sidebar is at least 16.25rem wide, so the thread list keeps 210px. */
const SIDEBAR_MIN_WIDTH_WITH_RAIL = 16.25 * 16;

export function useSidebarMinimumWidthWithRail(minimumWidth: number) {
  const enabled = useClientSettings((settings) => settings.sidebarNavRailEnabled);
  return enabled ? Math.max(minimumWidth, SIDEBAR_MIN_WIDTH_WITH_RAIL) : minimumWidth;
}

/** Keeps the rail at the window's edge while the sidebar is collapsed (desktop widths). */
export function CollapsedSidebarNavRail() {
  const enabled = useClientSettings((settings) => settings.sidebarNavRailEnabled);
  const { open, isMobile } = useSidebar();
  if (!enabled || open || isMobile) return null;
  return <SidebarNavRail collapsed />;
}
