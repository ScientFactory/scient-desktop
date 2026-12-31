import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChartNoAxesColumnIcon,
  // SCIENT-FORK:START — Scient Cloud conversations.
  CloudIcon,
  // SCIENT-FORK:END
  EllipsisVerticalIcon,
  ImportIcon,
  GiftIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { T, useGT } from "gt-react";
import { memo } from "react";
// SCIENT-FORK:START — the utility actions moved to scient/sidebar/useSidebarUtilityActions.
import { Link, useLocation, useRouter } from "@tanstack/react-router";
// SCIENT-FORK:END

import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { isHomeDraftOpen } from "../../homeDraft";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
// SCIENT-FORK: the footer and the optional icon rail show the same startup warning.
import { SidebarSettingsIcon } from "../../scient/sidebar/SidebarSettingsIcon";
import { primaryServerKeybindingsAtom } from "../../state/server";
// SCIENT-FORK:START — the environment checks moved with the utility actions.
import { cn } from "../../lib/utils";
// SCIENT-FORK:END
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  type SidebarStageBackdropVariant,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
// SCIENT-FORK:START — the mobile-close helper moved with the utility actions.
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
} from "../ui/sidebar";
// SCIENT-FORK:END
import { IssueGlyph } from "../issue/issuePresentation";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
// SCIENT-FORK:START — the footer row and the Scient icon rail share the utility actions.
import { WrappedIcon } from "../../scient/sidebar/WrappedIcon";
import { useSidebarUtilityActions } from "../../scient/sidebar/useSidebarUtilityActions";
// SCIENT-FORK:END
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

import { APP_BASE_NAME } from "../../branding";
// SCIENT-FORK:START — a development candidate goes by its own name, so that several can be told apart.
const DEV_APP_LABEL = import.meta.env.DEV
  ? import.meta.env.VITE_SCIENT_DEV_APP_LABEL || undefined
  : undefined;
// SCIENT-FORK:END
// SCIENT-FORK:START — the What's new card; its dialog is mounted at app level.
import { ScientReleaseCard } from "../../scient/releaseNotes/ScientReleaseNotes";
import { SidebarUpdateReadyCard } from "../../scient/desktopUpdate/SidebarUpdateReadyCard";
// SCIENT-FORK:END
// SCIENT-FORK:START — Send feedback to Scient.
import { FeedbackIcon } from "../../scient/feedback/FeedbackCoordinator";
// SCIENT-FORK:END
import { ScientSymbol } from "../ScientSymbol";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
  // SCIENT-FORK:START
  updateInBrand = false,
  // SCIENT-FORK:END
}: {
  isElectron: boolean;
  // SCIENT-FORK:START — icon rail: the update button takes the brand name's place while an update waits.
  updateInBrand?: boolean;
  // SCIENT-FORK:END
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const backdropVariant = resolveSidebarStageBackdropVariant(
    stageLabel,
    environmentIdentificationMode,
  );
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;
  // SCIENT-FORK:START — the brand, or with the icon rail the update control around it.
  const brand = (
    <SidebarBrand
      onBackdrop={backdropVariant !== null}
      stageVariant={backdropVariant}
      stageLabel={backdropVariant ? stageLabel : null}
    />
  );
  // SCIENT-FORK:END

  return (
    <div
      // SCIENT-FORK:START — the icon rail's styles find the header by this attribute.
      data-sidebar-chrome-header=""
      // SCIENT-FORK:END
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pe-3",
        isElectron && "drag-region",
      )}
    >
      {backdropVariant ? <SidebarStageBackdrop variant={backdropVariant} /> : null}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ms-[calc(var(--workspace-controls-start)-env(safe-area-inset-left))] rtl:ms-[calc(var(--workspace-controls-start)-env(safe-area-inset-right))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={backdropVariant ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          {...(backdropVariant ? { stage: backdropVariant } : {})}
          data-stage-variant={backdropVariant ?? undefined}
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      <div className="relative z-10 flex h-8 min-w-0 flex-1 flex-wrap content-start items-center gap-x-2 overflow-hidden py-0.5">
        {/* SCIENT-FORK: min-w-0 keeps the brand shrinkable so its stage label truncates. */}
        <div className="flex min-w-0 items-center gap-1">
          {/* SCIENT-FORK:START */}
          {updateInBrand ? (
            <SidebarUpdatePill
              placement="header"
              onStage={backdropVariant !== null}
              idleContent={brand}
              activeLeading={
                <SidebarBrand
                  onBackdrop={backdropVariant !== null}
                  stageVariant={backdropVariant}
                  stageLabel={null}
                  withName={false}
                />
              }
            />
          ) : (
            brand
          )}
          {/* SCIENT-FORK:END */}
          {isElectron ? (
            <div className="hidden items-center md:flex">
              <HistoryNavigationButton direction="back" />
              <HistoryNavigationButton direction="forward" />
            </div>
          ) : null}
        </div>
        {pillLabel ? (
          <div className="ms-1 flex h-7 items-center">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
      </div>
    </div>
  );
});

export function SidebarBrandWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 start-0 flex w-max border-e border-transparent pe-3"
      ref={observeWidth}
    >
      <div className="ms-[var(--workspace-titlebar-content-start)] flex gap-1">
        <SidebarBrandMark onBackdrop={false} />
        {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
      </div>
    </div>
  );
}

function HistoryNavigationButton({ direction }: { direction: HistoryDirection }) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className="[-webkit-app-region:no-drag]"
          disabled={!enabled}
          onClick={() => navigateHistory(direction)}
          size="icon-sm"
          // SCIENT-FORK: Scient's stage keeps theme colors, where white media icons would vanish.
          variant="ghost"
        />
      }
      label={
        <>
          {label}
          {shortcutLabel ? ` (${shortcutLabel})` : ""}
        </>
      }
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function SidebarBrand({
  onBackdrop,
  stageVariant,
  stageLabel,
  // SCIENT-FORK:START
  withName = true,
  // SCIENT-FORK:END
}: {
  readonly onBackdrop: boolean;
  readonly stageVariant: SidebarStageBackdropVariant | null;
  readonly stageLabel: string | null;
  // SCIENT-FORK:START — false keeps only the symbol, which the icon rail's Update button follows.
  readonly withName?: boolean;
  // SCIENT-FORK:END
}) {
  const gt = useGT();
  const router = useRouter();
  return (
    <Link
      aria-label={gt`${{ name: APP_BASE_NAME }} home`}
      className={cn(
        "sidebar-brand relative z-10 ms-[var(--workspace-titlebar-content-start)] h-7 w-fit min-w-0 shrink items-center gap-1.5 overflow-hidden rounded-md outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset group-data-[collapsible=icon]:hidden",
        onBackdrop ? "sidebar-brand-on-stage" : "text-foreground",
      )}
      data-stage-variant={stageVariant ?? undefined}
      // SCIENT-FORK:START — a mark keeps its order right to left.
      data-brand-lockup=""
      // SCIENT-FORK:END
      onClick={(event) => {
        // Modified clicks open another tab or window.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        // Home would replace itself with this same draft, leaving a duplicate Back stop.
        if (isHomeDraftOpen(router)) event.preventDefault();
      }}
      to="/"
    >
      <ScientSymbol className="size-4" />
      {/* SCIENT-FORK:START */}
      {withName ? (
        <span className="truncate text-base font-semibold tracking-tight">
          {DEV_APP_LABEL ?? APP_BASE_NAME}
        </span>
      ) : null}
      {/* SCIENT-FORK:END */}
      {stageLabel ? (
        <span className="sidebar-brand-stage sidebar-brand-stage-label truncate text-2xs font-medium">
          {stageLabel}
        </span>
      ) : null}
    </Link>
  );
}

function SidebarBrandMark({ onBackdrop: _onBackdrop }: { onBackdrop: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" data-brand-lockup="">
      <ScientSymbol className="size-4" />
      <span className="text-base font-semibold tracking-tight">{APP_BASE_NAME}</span>
    </span>
  );
}

function SidebarUtilityItem({
  icon,
  label,
  onClick,
  secondary = false,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  secondary?: boolean;
}) {
  return (
    <SidebarMenuItem
      className="min-w-0 *:max-w-full"
      data-sidebar-utility={secondary ? "secondary" : undefined}
    >
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">
            {icon}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}

// SCIENT-FORK: exported for Scient's update-pill and utility-row tests.
const SidebarUtilityMenu = memo(function SidebarUtilityMenu() {
  // SCIENT-FORK:START — the footer row and the Scient icon rail share the utility actions.
  const navigateToMainApp = useNavigateToMainApp();
  const gt = useGT();
  const isOnUtilityPage = useLocation({
    select: (location) => isSidebarUtilityPage(location.pathname),
  });
  const {
    closeMobileSidebar,
    pullRequestsSupported,
    issuesSupported,
    cloudAvailable,
    canSendFeedback,
    handlePullRequestsClick,
    handleIssuesClick,
    handleSettingsClick,
    handleImportClick,
    handleCloudClick,
    handleFeedbackClick,
    handleUsageClick,
    handleWrappedClick,
  } = useSidebarUtilityActions();
  // Usage's handler moved into useSidebarUtilityActions with the others.
  // SCIENT-FORK:END
  const [hiddenEntries] = useHiddenNavigationEntries();

  const handleBackClick = () => {
    closeMobileSidebar();
    void navigateToMainApp();
  };

  return (
    // Container width follows the sidebar resize, rather than the app window.
    <div className="@container/sidebar-utilities ps-1">
      {/* Keep room for undo and updates at the minimum sidebar width. */}
      <SidebarMenu className="flex-row items-center @max-[14rem]/sidebar-utilities:has-[[data-update-active]]:[&_[data-sidebar-utility=secondary]]:hidden @max-[14rem]/sidebar-utilities:has-[[data-update-active]]:[&_[data-sidebar-utility=overflow]]:block @max-[14.5rem]:has-[[data-host-pressure]]:[&_[data-size=icon]]:max-w-6">
        {isOnUtilityPage ? (
          <SidebarMenuItem className="min-w-0 flex-1">
            <SidebarMenuButton onClick={handleBackClick}>
              <ArrowLeftIcon />
              <span>
                <T>Back</T>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ) : (
          <>
            <SidebarUtilityItem
              icon={<ImportIcon />}
              label={gt`Import conversation`}
              onClick={handleImportClick}
              secondary
            />
            <SidebarUtilityItem
              icon={<SidebarSettingsIcon />}
              label={gt`Settings`}
              onClick={handleSettingsClick}
            />
            {pullRequestsSupported && !hiddenEntries.includes("pullRequests") ? (
              <SidebarUtilityItem
                icon={<PullRequestGlyph.pullRequest />}
                label={gt`Pull Requests`}
                onClick={handlePullRequestsClick}
              />
            ) : null}
            {issuesSupported && !hiddenEntries.includes("issues") ? (
              <SidebarUtilityItem
                icon={<IssueGlyph.issue />}
                label={gt({ context: "sidebar link to the list of issues" })`Issues`}
                onClick={handleIssuesClick}
              />
            ) : null}
            {!hiddenEntries.includes("usage") ? (
              <SidebarUtilityItem
                icon={<ChartNoAxesColumnIcon />}
                label={gt`Usage`}
                onClick={handleUsageClick}
                secondary
              />
            ) : null}
            <SidebarUtilityItem
              icon={<WrappedIcon />}
              label={gt`Wrapped 2026`}
              onClick={handleWrappedClick}
              secondary
            />
            {/* SCIENT-FORK:START — Scient Cloud conversations. */}
            {cloudAvailable ? (
              <SidebarUtilityItem
                icon={<CloudIcon />}
                label={gt`Cloud conversations`}
                onClick={handleCloudClick}
                secondary
              />
            ) : null}
            {/* SCIENT-FORK:END */}
            {/* SCIENT-FORK:START — Send feedback to Scient. */}
            {canSendFeedback ? (
              <SidebarUtilityItem
                icon={<FeedbackIcon />}
                label={gt`Send feedback`}
                onClick={handleFeedbackClick}
                secondary
              />
            ) : null}
            {/* SCIENT-FORK:END */}
            <SidebarMenuItem className="hidden shrink-0" data-sidebar-utility="overflow">
              <Menu>
                <MenuTrigger
                  render={<SidebarMenuButton size="icon" aria-label={gt`More sidebar actions`} />}
                >
                  <EllipsisVerticalIcon />
                </MenuTrigger>
                <MenuPopup side="top" align="start">
                  <MenuItem onClick={handleImportClick}>
                    <ImportIcon />
                    <T>Import conversation</T>
                  </MenuItem>
                  {!hiddenEntries.includes("usage") ? (
                    <MenuItem onClick={handleUsageClick}>
                      <ChartNoAxesColumnIcon />
                      <T>Usage</T>
                    </MenuItem>
                  ) : null}
                  <MenuItem onClick={handleWrappedClick}>
                    <GiftIcon />
                    <T>Wrapped 2026</T>
                  </MenuItem>
                  {/* SCIENT-FORK:START — Scient Cloud conversations. */}
                  {cloudAvailable ? (
                    <MenuItem onClick={handleCloudClick}>
                      <CloudIcon />
                      <T>Cloud conversations</T>
                    </MenuItem>
                  ) : null}
                  {/* SCIENT-FORK:END */}
                  {/* SCIENT-FORK:START — Send feedback to Scient. */}
                  {canSendFeedback ? (
                    <MenuItem onClick={handleFeedbackClick}>
                      <FeedbackIcon />
                      <T>Send feedback</T>
                    </MenuItem>
                  ) : null}
                  {/* SCIENT-FORK:END */}
                </MenuPopup>
              </Menu>
            </SidebarMenuItem>
          </>
        )}
        <SidebarThreadUndoNotice />
        <SidebarHostPressureWarning />
        <SidebarUpdatePill />
      </SidebarMenu>
    </div>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  isElectron,
  // SCIENT-FORK:START — with the icon rail on, the rail holds the utility buttons and the footer
  // keeps only notices.
  utilities = true,
}: {
  isElectron: boolean;
  utilities?: boolean;
  // SCIENT-FORK:END
}) {
  return (
    <SidebarFooter className="@container">
      {/* Half the footer's gap: the icon buttons below already have space above their icons. */}
      {/* SCIENT-FORK: hidden in the collapsed icon sidebar. */}
      <div className="-mb-1 flex flex-col gap-2 empty:hidden group-data-[collapsible=icon]:hidden">
        {/* SCIENT-FORK:START — What's new card and inline ready card (above footer when rail is off). */}
        <ScientReleaseCard />
        {utilities ? <SidebarUpdateReadyCard placement="footer" /> : null}
        {/* SCIENT-FORK:END */}
        <SidebarProviderUpdatePill />
        <SidebarUpdateArchitectureWarning />
      </div>
      <div className={cn(isElectron && "drag-region")}>
        {/* SCIENT-FORK:START */}
        {utilities ? (
          <SidebarUtilityMenu />
        ) : (
          <div className="ps-1">
            <SidebarMenu className="flex-row items-center">
              <SidebarThreadUndoNotice />
              <SidebarHostPressureWarning />
            </SidebarMenu>
          </div>
        )}
        {/* SCIENT-FORK:END */}
      </div>
    </SidebarFooter>
  );
});
