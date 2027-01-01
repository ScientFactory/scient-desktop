import { CollectionMenuItems } from "~/scient/sidebar/CollectionMenuItems";
import { useAtomValue } from "@effect/atom-react";
import { mSource, msg, T, useGT, useMessages } from "gt-react";
import { contextMenuSourceOf } from "../contextMenuSource";
import {
  preloadPullRequestDetailPanel,
  preloadRightPanelSurface,
  preloadThreadPullRequestsPanel,
} from "./chat/rightPanelSurfacePreload";
import type { MessageResolver } from "../i18n/messages";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadFollowsConnection,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import * as Atom from "effect/reactivity/Atom";
import { useProjects, useServerConfigs } from "~/state/entities";
import { environmentThreadShells } from "~/state/threads";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { IssueTrackerKind } from "@t3tools/contracts/issue";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import type { PullRequestState } from "@t3tools/contracts/pullRequest";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
// SCIENT-FORK:START — Incognito browser tabs show no hover-card thumbnail.
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
// SCIENT-FORK:END
import { getTerminalLabel } from "@t3tools/shared/terminalLabelsCopy";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { closestCenter, DndContext, type DragEndEvent, useSensor, useSensors } from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import {
  horizontalListSortingStrategy,
  SortableContext,
  type SortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
// SCIENT-FORK:START — tab sorting reads the interface direction.
import { useDirection } from "@base-ui/react/direction-provider";
// SCIENT-FORK:END
import {
  Bot,
  CircleDotIcon,
  Smartphone,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileDiff,
  FileText,
  Files,
  Globe,
  LayoutGrid,
  MessagesSquare,
  Plus,
  Sigma,
  TerminalSquare,
  TriangleAlert,
  Volume2Icon,
  VolumeOffIcon,
  WorkflowIcon,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { isElectron } from "~/env";
import type { DesktopPreviewOverlay } from "~/previewStateStore";
import { linkedThreadTitle } from "~/linkedThreadSurface";
import { isPreviewFileSurface, type RightPanelSurface } from "~/rightPanelStore";
import { cn } from "~/lib/utils";
import { issueStatePresentation } from "~/components/issue/issuePresentation";
import { issueEnvironment } from "~/state/issues";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  type ShortcutMatchContext,
} from "~/keybindings";
import { readLocalApi } from "~/localApi";
import { useStableCallback } from "~/hooks/useStableCallback";
import { Button } from "~/components/ui/button";
import { AndroidIcon, AppleIcon } from "~/components/Icons";
import { Kbd } from "~/components/ui/kbd";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { ScrollArea } from "~/components/ui/scroll-area";
import { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
import { faviconUrlForOrigin } from "@t3tools/shared/favicon";
import { useTheme } from "~/hooks/useTheme";
import { useDeviceState } from "~/state/device";
import type { PreviewPanelInlineSize } from "~/hooks/usePreviewPanelInlineSize";
import {
  pullRequestEnvironment,
  pullRequestObservationReference,
  useHasSavedPullRequestSummary,
  useSharedPullRequestSummary,
} from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { ScientRightPanelSurfaceIcon } from "~/scient/rightPanel/ScientRightPanelSurfaceIcon";
import { scientRightPanelSurfaceTitle } from "~/scient/rightPanel/surfaces";
import type { NewDocumentChoice } from "~/scient/documents/NewDocumentMenuItems";
// SCIENT-FORK:START
import { ScientFilesIcon } from "~/scient/rightPanel/ScientRightPanelSurfaceIcon";
import { ScientNewTabButton, ScientSurfaceLauncher } from "~/scient/rightPanel/SurfaceLauncher";
import { SCIENT_PANEL_TAB_CLASS, useScientTabStrip } from "~/scient/rightPanel/tabStrip";
import { canDuplicatePanelSurface } from "~/scient/rightPanel/panelTabCommands";
import { PanelFilesToggle } from "~/scient/rightPanel/PanelFilesColumn";
import { AllTabsMenu } from "~/scient/rightPanel/AllTabsMenu";
import { useClosedViewStore } from "~/closedViewStore";
import { useTabDragOut } from "~/scient/multiWindow/tabDragOut";
import { BrowserTabHoverCard } from "~/scient/browser/BrowserTabHoverCard";
// SCIENT-FORK:END
import { useScientAnalyticsView } from "~/scient/analytics/client";
import { panelViewProperties } from "~/scient/analytics/viewCategories";

import { fileTabTitles } from "./files/filePath";
import { PreviewPanelShell, type PreviewPanelMode } from "./preview/PreviewPanelShell";
import { FaviconImage } from "./preview/PreviewFaviconIcon";
import { previewBridge } from "./preview/previewBridge";
import { dispatchPreviewAction } from "./preview/previewActionBus";
import { preventThumbButtonFocus, takeThumbButtonNavigation } from "./preview/thumbButtons";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import {
  filePathCopyFormats,
  fileSurfacePath,
  type FilePathCopyFormat,
  type FileSurfacePath,
} from "./files/filePathClipboard";
import { resolvePullRequestState } from "./pullRequest/pullRequestPresentation";
import { resolvePullRequestReferenceHost } from "./pullRequest/pullRequestDetail.logic";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { textDirection } from "~/textDirection";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
// SCIENT-FORK:START
import { horizontalScrollRoom } from "~/scient/bidi/horizontalScrollRoom";
// SCIENT-FORK:END

export interface RightPanelTabsHandle {
  closeSelectedTabs: () => boolean;
}

export interface RightPanelTabsProps {
  ref?: Ref<RightPanelTabsHandle>;
  mode: PreviewPanelMode;
  maximized?: boolean;
  open?: boolean;
  restoreFocusOnUnmount?: (origin: HTMLElement | null) => HTMLElement | null;
  keybindings: ResolvedKeybindingsConfig;
  getShortcutContext: () => ShortcutMatchContext;
  widthStorageKey?: string;
  defaultWidth?: number;
  inlineSize?: PreviewPanelInlineSize;
  layoutControls?: ReactNode;
  selectionScope?: string | null;
  surfaces: readonly RightPanelSurface[];
  environmentId: EnvironmentId | null;
  activeSurfaceId: string | null;
  pendingSurfaceIds: ReadonlySet<string>;
  /** Verified persistence issues only; ordinary Markdown saves stay quiet. */
  attentionSurfaceIds?: ReadonlySet<string>;
  previewSessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  /** Maps server-local session ids to desktop runtime ids; session ids cannot address desktop operations. */
  previewRuntimeTabId?: ((tabId: string) => string) | undefined;
  terminalLabelsById: ReadonlyMap<string, string>;
  onActivate: (surface: RightPanelSurface) => void;
  onKeepFile?: (relativePath: string) => void;
  onRenameDevice?: (surfaceId: string, title: string) => void;
  onCloseSurface: (surface: RightPanelSurface) => void;
  onCloseSelectedSurfaces: (surfaces: readonly RightPanelSurface[]) => void;
  /** Moves a subagent, side chat or linked thread tab to the main screen. */
  onOpenInMainView?: (
    surface: Extract<RightPanelSurface, { kind: "thread" | "linked-thread" }>,
  ) => void;
  onCloseOtherSurfaces: (surface: RightPanelSurface) => void;
  onCloseSurfacesToRight: (surface: RightPanelSurface) => void;
  onCloseAllSurfaces: () => void;
  onMoveSurfaces?: (surfaceIds: readonly string[], targetId: string) => void;
  // SCIENT-FORK:START — when set, "+" and its shortcut open the launcher as a tab
  onAddNewTab?: ((options?: { readonly whenEmpty?: boolean }) => void) | undefined;
  /** Opens a second copy of a browser or terminal tab. */
  onDuplicateSurface?: ((surface: RightPanelSurface) => void) | undefined;
  /** Shows a tab in a new app window; `atCursor` puts the window where a dragged tab was dropped. */
  onOpenSurfaceInNewWindow?:
    | ((
        surface: RightPanelSurface,
        options?: { readonly atCursor?: boolean; readonly dropPoint?: { x: number; y: number } },
      ) => void)
    | undefined;
  // SCIENT-FORK:END
  onCopyFilePath: (path: FileSurfacePath, format: FilePathCopyFormat) => void;
  onAddBrowser: () => void;
  /** Keep separate from the DOM click handler so a MouseEvent cannot become a profile id. */
  onAddBrowserInProfile: (profileId: string) => void;
  onAddTerminal: () => void;
  onAddDiff: () => void;
  onAddFiles: () => void;
  onAddPullRequest: () => void;
  onAddPullRequests: () => void;
  onAddSources: () => void;
  onAddPodcast?: (() => void) | undefined;
  onAddRecordings?: (() => void) | undefined;
  onAddDocuments?: ((format: NewDocumentChoice) => void) | undefined;
  onAddCompute: () => void;

  onAddDevice: () => void;
  /** Absent where subagents are not offered (e.g. non-thread pages). */
  onAddSubagents?: (() => void) | undefined;
  /** Absent where side chats are not offered. */
  onAddSideChat?: (() => void) | undefined;
  browserAvailable: boolean;
  terminalAvailable: boolean;
  diffAvailable: boolean;
  filesAvailable: boolean;
  pullRequestAvailable: boolean;
  pullRequestsAvailable: boolean;
  sourcesAvailable: boolean;
  documentsAvailable?: boolean | undefined;
  computeAvailable: boolean;

  deviceAvailable: boolean;
  subagentsAvailable?: boolean;
  subagentsStatus?: "approval" | "user_input" | "running" | null | undefined;
  sideChatAvailable?: boolean;
  /** Overrides the default reason while side chats are available but cannot start. */
  sideChatDisabledReason?: string | null;
  pullRequestStatusSeeds?: Readonly<Record<string, PullRequestTabStatusSeed>>;
  children: ReactNode;
}

export interface PullRequestTabStatus {
  projectId: string;
  repository: string;
  number: number;
  state: PullRequestState;
  isDraft: boolean;
}

export type PullRequestTabStatusSeed = Pick<PullRequestTabStatus, "state" | "isDraft">;

function shouldOpenDefaultBrowserProfileFromMenuClick(pointerType: string | undefined): boolean {
  return pointerType !== "touch";
}

const SURFACE_DISABLED_REASONS = {
  browser: msg("Browser previews are only available in the Scient desktop app."),
  terminal: msg("Terminal surfaces are unavailable because this thread has no workspace."),
  files: msg("Files are only available when a workspace is open."),
  diff: msg("Diff is only available for server threads in Git repositories."),
  pullRequest: msg("This thread's branch has no pull request yet."),
  pullRequests: msg("This thread has no linked items."),
  agents: msg("Agents are only available from a thread."),
  sources: msg("The Library is only available inside a project workspace."),
  documents: msg("Open a project to create and edit documents."),
  compute: msg("Compute is only available inside a project workspace."),

  device: msg("Devices are only available from a thread."),
  subagents: msg("This thread has no subagents yet."),
  sideChat: msg("Side chats start after the first message."),
} as const;

// Closed keepMounted popups must stop blocking shortcuts once their exit transition ends.
const LAUNCHER_SHORTCUT_BLOCKING_LAYERS = [
  "dialog-popup",
  "media-dialog-popup",
  "alert-dialog-popup",
  "command-dialog-popup",
  "menu-popup",
  "select-popup",
  "popover-popup",
  "combobox-popup",
  "autocomplete-popup",
]
  .map((slot) => `[data-slot="${slot}"]:is([data-open],[data-ending-style])`)
  .concat(
    '[data-context-menu="true"]',
    '[data-slot="sidebar"][data-mobile="true"]:is([data-open],[data-ending-style])',
  )
  .join(",");

const SURFACE_UNAVAILABLE_HINTS = {
  browser: msg("Only available in the desktop app."),
  terminal: msg("Available when a project is open."),
  files: msg("Available when a project is open."),
  diff: msg("Available for Git repositories."),
  pullRequest: msg("No pull request on this branch yet."),
  pullRequests: msg("No linked items available."),
  device: msg("Available from a thread."),
  subagents: msg("No subagents in this thread yet."),
  sideChat: msg("Available after the first message."),
} as const;

type TabContextMenuAction =
  // SCIENT-FORK:START
  | "reopen"
  | "recent"
  | `recent:${string}`
  | "open-in-new-window"
  | "duplicate"
  // SCIENT-FORK:END
  | "open-in-main-view"
  | "keep-open"
  | "rename"
  | "copy-relative-path"
  | "copy-full-path"
  | "toggle-mute"
  | "close"
  | "close-selected"
  | "close-others"
  | "close-to-right"
  | "close-all";

const TAB_SCROLL_EDGE_TOLERANCE = 1;
const TAB_DRAG_MODIFIERS = [restrictToHorizontalAxis, restrictToFirstScrollableAncestor];

function tabScrollViewport(root: HTMLDivElement | null): HTMLDivElement | null {
  return root?.querySelector<HTMLDivElement>('[data-slot="scroll-area-viewport"]') ?? null;
}

function previewTabIdOf(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
): string | null {
  if (surface.kind !== "preview" || !surface.resourceId) return null;
  return sessions[surface.resourceId]?.tabId ?? null;
}

/**
 * Stays disabled until desktop overlay state arrives: a server session id can
 * resolve while the preview manager's createTab is still in flight, and muting
 * then fails with a PreviewTabNotFoundError nothing surfaces to the user.
 */
function tabMuteMenuItem(
  input: {
    overlay: DesktopPreviewOverlay | null;
    canResolveRuntimeTabId: boolean;
  },
  resolve: MessageResolver = mSource,
): { label: string; disabled: boolean } {
  const muted = input.overlay?.audioMuted ?? false;
  return {
    label: muted ? resolve(msg("Unmute tab")) : resolve(msg("Mute tab")),
    disabled: input.overlay === null || !input.canResolveRuntimeTabId,
  };
}

type TabAudioState = "none" | "audible" | "muted";

function tabAudioState(overlay: DesktopPreviewOverlay | null): TabAudioState {
  if (!overlay?.audible) return "none";
  return overlay.audioMuted ? "muted" : "audible";
}

type SurfaceShortcutEvent = Pick<
  KeyboardEvent,
  "altKey" | "ctrlKey" | "defaultPrevented" | "isComposing" | "key" | "metaKey"
> &
  Partial<Pick<KeyboardEvent, "code" | "getModifierState">>;

export function surfaceShortcutActionForKey<
  const Action extends { available: boolean; shortcut: string },
>(actions: readonly Action[], event: SurfaceShortcutEvent): Action | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = surfaceShortcutKey(event);
  return (
    actions.find((action) => action.available && action.shortcut.toLowerCase() === key) ?? null
  );
}

/** Skip contenteditable=false islands to find their editable host, matching the composer typing guard. */
function surfaceShortcutTargetsTypingContext(
  target: { closest(selectors: string): unknown } | null,
): boolean {
  return (
    target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !=
    null
  );
}

export function buildTabContextMenuItems(
  input: {
    /** Path forms the tab can copy; empty for non-file tabs and attachments. */
    readonly pathCopyFormats: readonly FilePathCopyFormat[];
    readonly mute: { readonly label: string; readonly disabled: boolean } | null;
    readonly surfaceIndex: number;
    readonly selected?: boolean;
    readonly surfaceCount: number;
  },
  resolve: MessageResolver = mSource,
): readonly ContextMenuItem<TabContextMenuAction>[] {
  const items: ContextMenuItem<TabContextMenuAction>[] = [];
  if (input.pathCopyFormats.includes("relative")) {
    items.push({ id: "copy-relative-path", label: resolve(msg("Copy relative path")) });
  }
  if (input.pathCopyFormats.includes("full")) {
    items.push({ id: "copy-full-path", label: resolve(msg("Copy full path")) });
  }
  if (input.mute) {
    items.push({ id: "toggle-mute", ...input.mute });
  }
  items.push(
    input.selected
      ? { id: "close-selected", label: resolve(msg("Close selected tabs")) }
      : { id: "close", label: resolve(msg("Close")) },
    {
      id: "close-others",
      label: resolve(msg("Close others")),
      disabled: input.surfaceCount <= 1,
    },
    {
      id: "close-to-right",
      label: resolve(msg("Close to the right")),
      disabled: input.surfaceIndex >= input.surfaceCount - 1,
    },
    {
      id: "close-all",
      label: resolve(msg("Close all")),
      disabled: input.surfaceCount === 0,
    },
  );
  return items;
}

function DisabledReasonTooltip(props: { reason: string; trigger: ReactElement }) {
  return <SharedTooltipTrigger render={props.trigger} label={props.reason} disabled={false} />;
}

function SurfaceMenuItem(props: {
  available: boolean;
  disabledReason?: string;
  shortcut: string;
  onPreload?: () => void;
  onClick: () => void;
  children: ReactNode;
}) {
  const item = (
    <MenuItem
      className={!props.available ? "data-disabled:pointer-events-auto" : undefined}
      onPointerEnter={props.available ? props.onPreload : undefined}
      onFocus={props.available ? props.onPreload : undefined}
      onClick={props.onClick}
      disabled={!props.available}
      aria-keyshortcuts={props.shortcut}
    >
      {props.children}
      <MenuShortcut>{props.shortcut}</MenuShortcut>
    </MenuItem>
  );
  if (props.available || !props.disabledReason) return item;
  return <DisabledReasonTooltip reason={props.disabledReason} trigger={item} />;
}

/** The kinds of document, each with the words that tell them apart. */
function NewDocumentMenuItems(props: { readonly onChoose: (format: NewDocumentChoice) => void }) {
  return (
    <>
      <MenuItem onClick={() => props.onChoose("markdown")}>
        <span className="flex-1">Markdown</span>
        <span className="ps-3 text-muted-foreground/50 text-xs">
          <T>Notes · Word</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => props.onChoose("latex")}>
        <span className="flex-1">LaTeX</span>
        <span className="ps-3 text-muted-foreground/50 text-xs">
          <T>Papers · PDF</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => props.onChoose("notebook")}>
        <span className="flex-1">
          <T>Notebook</T>
        </span>
        <span className="ps-3 text-muted-foreground/50 text-xs">
          <T>Code · Results</T>
        </span>
      </MenuItem>
    </>
  );
}

/**
 * Launcher shortcuts work outside typing contexts; focused arrows/Enter also open surfaces.
 * Unavailable surfaces stay visible with a reason, and highlighting waits for hover or arrow input.
 */
function RightPanelEmptyState(props: {
  open: boolean;
  onAddBrowser: () => void;
  onAddBrowserInProfile: (profileId: string) => void;
  browserProfiles: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  onAddTerminal: () => void;
  onAddDiff: () => void;
  onAddFiles: () => void;
  onAddPullRequest: () => void;
  onAddPullRequests: () => void;
  onAddSources: () => void;
  onAddPodcast?: (() => void) | undefined;
  onAddRecordings?: (() => void) | undefined;
  onAddDocuments?: ((format: NewDocumentChoice) => void) | undefined;
  onAddCompute: () => void;

  onAddDevice: () => void;
  /** Absent where subagents are not offered. */
  onAddSubagents?: (() => void) | undefined;
  /** Absent where side chats are not offered. */
  onAddSideChat?: (() => void) | undefined;
  browserAvailable: boolean;
  terminalAvailable: boolean;
  diffAvailable: boolean;
  filesAvailable: boolean;
  pullRequestAvailable: boolean;
  pullRequestsAvailable: boolean;
  sourcesAvailable: boolean;
  documentsAvailable?: boolean | undefined;
  computeAvailable: boolean;

  deviceAvailable: boolean;
  subagentsAvailable: boolean;
  sideChatAvailable: boolean;
  sideChatDisabledReason: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [highlight, setHighlight] = useState<string | null>(null);
  const rows = useRef(new Map<string, HTMLElement>());
  const [collectionsMenuOpen, setCollectionsMenuOpen] = useState(false);
  const [documentsMenuOpen, setDocumentsMenuOpen] = useState(false);

  const actions = [
    {
      label: msg("Collections"),
      icon: LayoutGrid,
      shortcut: "S",
      available: Boolean(props.sourcesAvailable || props.onAddPodcast || props.onAddRecordings),
      disabledReason: messages(SURFACE_DISABLED_REASONS.sources),
      onClick: () => setCollectionsMenuOpen(true),
    },
    {
      label: msg("Browser"),
      icon: Globe,
      shortcut: "B",
      available: props.browserAvailable,
      disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.browser),
      onClick: props.onAddBrowser,
    },
    {
      label: msg("Terminal"),
      icon: TerminalSquare,
      shortcut: "T",
      available: props.terminalAvailable,
      disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.terminal),
      onClick: props.onAddTerminal,
    },
    {
      label: msg("Files"),
      icon: Files,
      shortcut: "F",
      available: props.filesAvailable,
      disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.files),
      onClick: props.onAddFiles,
    },
    {
      label: msg("Diff"),
      icon: FileDiff,
      shortcut: "D",
      available: props.diffAvailable,
      disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.diff),
      onClick: props.onAddDiff,
    },
    {
      label: msg("Pull request"),
      icon: PullRequestGlyph.pullRequest,
      shortcut: "P",
      available: props.pullRequestAvailable,
      disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.pullRequest),
      onPreload: preloadPullRequestDetailPanel,
      onClick: props.onAddPullRequest,
    },
    {
      label: msg("Linked items"),
      icon: PullRequestGlyph.link,
      shortcut: "L",
      available: props.pullRequestsAvailable,
      disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.pullRequests),
      onPreload: preloadThreadPullRequestsPanel,
      onClick: props.onAddPullRequests,
    },
    {
      label: msg("Device"),
      description: msg("Watch an iOS Simulator or Android Emulator."),
      icon: Smartphone,
      shortcut: "M",
      available: props.deviceAvailable,
      disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.device),
      onClick: props.onAddDevice,
    },
    {
      label: msg("Documents"),
      icon: FileText,
      shortcut: "W",
      available: props.documentsAvailable === true && props.onAddDocuments !== undefined,
      disabledReason: messages(SURFACE_DISABLED_REASONS.documents),
      // Opens the format choice anchored to the row, by click or by its letter.
      onClick: () => setDocumentsMenuOpen(true),
      badgeCount: 0,
    },
    ...(props.onAddSubagents
      ? [
          {
            label: msg("Subagents"),
            description: msg("Watch and open subagents running for this thread."),
            icon: Bot,
            // SCIENT-FORK:START — A opens Side chat in Scient.
            shortcut: "U",
            // SCIENT-FORK:END
            available: props.subagentsAvailable,
            disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.subagents),
            onClick: props.onAddSubagents,
          },
        ]
      : []),
    ...(props.onAddSideChat
      ? [
          {
            label: msg("Side chat"),
            description: msg("Ask a side question while this thread keeps working."),
            icon: MessagesSquare,
            // SCIENT-FORK:START — S opens Collections in Scient.
            shortcut: "A",
            // SCIENT-FORK:END
            available: props.sideChatAvailable && !props.sideChatDisabledReason,
            disabledReason:
              props.sideChatDisabledReason ?? messages(SURFACE_UNAVAILABLE_HINTS.sideChat),
            onClick: props.onAddSideChat,
          },
        ]
      : []),
  ] as const;

  type SurfaceAction = (typeof actions)[number];

  const availableActions = actions.filter((action) => action.available);
  const rowIndex = (target: EventTarget | null) =>
    actions.findIndex((action) => rows.current.get(action.shortcut) === target);
  const setRow = (shortcut: string, row: HTMLElement | null) => {
    if (row) rows.current.set(shortcut, row);
    else rows.current.delete(shortcut);
  };

  // The panel's own window: a thread pop-out's panel must not take the main window's keys.
  const view = useOwnerWindow();
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!props.open) return;
    const action = surfaceShortcutActionForKey(availableActions, event);
    if (!action) return;
    if (view.document.querySelector(LAUNCHER_SHORTCUT_BLOCKING_LAYERS)) return;
    const target = event.composedPath()[0] ?? event.target;
    if (isElementOfAnyWindow(target) && surfaceShortcutTargetsTypingContext(target)) return;
    event.preventDefault();
    event.stopPropagation();
    action.onClick();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a capture-phase window keydown listener for surface shortcuts while the menu is mounted
  useEffect(() => {
    const handler = (event: KeyboardEvent) => handleShortcut(event);
    view.addEventListener("keydown", handler, true);
    return () => view.removeEventListener("keydown", handler, true);
  }, [view]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (availableActions.length === 0) return;
    const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
    if (forward || event.key === "ArrowUp" || event.key === "ArrowLeft") {
      const onLauncher = event.target === event.currentTarget;
      const current = onLauncher
        ? actions.findIndex((action) => action.shortcut === highlight)
        : rowIndex(event.target);
      // Leave the profile trigger and its portaled menu in charge of their own keys.
      if (current === -1 && !onLauncher) return;
      event.preventDefault();
      const next = forward
        ? (actions.slice(current + 1).find((action) => action.available) ?? availableActions[0])
        : (actions.slice(0, Math.max(current, 0)).findLast((action) => action.available) ??
          availableActions.at(-1));
      if (next) rows.current.get(next.shortcut)?.focus();
      return;
    }
    if (event.key === "Enter") {
      if (event.target !== event.currentTarget) return;
      const action = availableActions.find((candidate) => candidate.shortcut === highlight);
      if (!action) return;
      event.preventDefault();
      action.onClick();
    }
  };

  const actionIcon = (action: SurfaceAction, iconClassName = "size-4") => {
    const Icon = action.icon;
    return (
      <span className="relative inline-flex shrink-0">
        <Icon className={iconClassName} />
      </span>
    );
  };

  return (
    <div
      data-workspace-focus-default
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onBlur={() => setHighlight(null)}
      role="group"
      aria-label={gt`Open a surface`}
      data-surface-launcher-keys={
        props.open ? availableActions.map((action) => action.shortcut).join("") : undefined
      }
      className={cn(
        "scient-reading-ui scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 pt-6 outline-none",
        "pb-(--workspace-topbar-content-padding)",
      )}
    >
      <div className="w-full max-w-xs">
        <h3 className="mb-3 text-center font-medium text-foreground text-sm">
          <T>Open a surface</T>
        </h3>
        <div className="flex flex-col gap-0.5">
          {actions.map((action) =>
            action.available ? (
              <div
                key={action.label}
                className="group relative"
                onMouseEnter={() => {
                  if (rowIndex(view.document.activeElement) === -1) setHighlight(action.shortcut);
                }}
                onMouseLeave={() => {
                  if (rowIndex(view.document.activeElement) === -1) setHighlight(null);
                }}
              >
                {action.label === "Documents" || action.label === "Collections" ? (
                  <Menu
                    open={action.label === "Collections" ? collectionsMenuOpen : documentsMenuOpen}
                    onOpenChange={
                      action.label === "Collections" ? setCollectionsMenuOpen : setDocumentsMenuOpen
                    }
                  >
                    <MenuTrigger
                      render={
                        <button
                          ref={(row) => setRow(action.shortcut, row)}
                          onFocus={() => setHighlight(action.shortcut)}
                          type="button"
                          className={cn(
                            "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-start text-sm transition-colors group-hover:bg-accent/60",
                            (highlight === action.shortcut ||
                              (action.label === "Collections"
                                ? collectionsMenuOpen
                                : documentsMenuOpen)) &&
                              "bg-accent/60 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
                          )}
                        />
                      }
                    >
                      {actionIcon(action, "size-4")}
                      <span className="min-w-0 flex-1 truncate">{messages(action.label)}</span>
                      <Kbd>{action.shortcut}</Kbd>
                      <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
                    </MenuTrigger>
                    <MenuPopup align="start" side="bottom" sideOffset={4} className="min-w-0">
                      {action.label === "Collections" ? (
                        <CollectionMenuItems
                          onLibrary={props.sourcesAvailable ? props.onAddSources : undefined}
                          onPodcasts={props.onAddPodcast}
                          onSessions={props.onAddRecordings}
                        />
                      ) : (
                        <NewDocumentMenuItems
                          onChoose={(format) => props.onAddDocuments?.(format)}
                        />
                      )}
                    </MenuPopup>
                  </Menu>
                ) : (
                  <button
                    type="button"
                    onClick={action.onClick}
                    onPointerEnter={"onPreload" in action ? action.onPreload : undefined}
                    ref={(row) => setRow(action.shortcut, row)}
                    onFocus={() => {
                      setHighlight(action.shortcut);
                      if ("onPreload" in action) action.onPreload();
                    }}
                    className={cn(
                      "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-start text-sm transition-colors group-hover:bg-accent/60",
                      highlight === action.shortcut &&
                        "bg-accent/60 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
                    )}
                  >
                    {actionIcon(action, "size-4")}
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate",
                        action.label === "Browser" && props.browserProfiles.length > 1 && "pe-7",
                      )}
                    >
                      {messages(action.label)}
                    </span>
                    <Kbd>{action.shortcut}</Kbd>
                  </button>
                )}
                {/*
                  Same choice the tab bar's "+" menu offers: the row opens the
                  default profile, the chevron picks another. Only worth showing
                  once there is something to choose between.
                */}
                {action.label === "Browser" && props.browserProfiles.length > 1 ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          aria-label={gt`Open browser in a profile`}
                          className="absolute top-1/2 end-8 -translate-y-1/2"
                          size="icon-xs"
                          variant="ghost-muted"
                        />
                      }
                    >
                      <ChevronDown className="size-3.5" />
                    </MenuTrigger>
                    <MenuPopup align="end" side="bottom" sideOffset={6} className="max-w-56">
                      {props.browserProfiles.map((profile) => (
                        <MenuItem
                          key={profile.id}
                          onClick={() => props.onAddBrowserInProfile(profile.id)}
                        >
                          <span className="min-w-0 truncate" dir={textDirection(profile.name)}>
                            {profile.name}
                          </span>
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
            ) : (
              <DisabledReasonTooltip
                key={action.label}
                reason={action.disabledReason}
                trigger={
                  <div
                    ref={(row) => setRow(action.shortcut, row)}
                    role="button"
                    tabIndex={0}
                    aria-disabled="true"
                    className="flex h-8 w-full cursor-default items-center gap-2.5 rounded-(--control-radius) px-2.5 text-start text-sm opacity-50"
                  >
                    {actionIcon(action, "size-4")}
                    <span className="min-w-0 flex-1 truncate">{messages(action.label)}</span>
                    <Kbd>{action.shortcut}</Kbd>
                  </div>
                }
              />
            ),
          )}
        </div>
        {props.computeAvailable ? (
          <div className="mt-3 text-center">
            <SharedTooltipTrigger
              render={
                <button
                  type="button"
                  className="cursor-pointer text-xs text-muted-foreground hover:text-foreground"
                  onClick={props.onAddCompute}
                />
              }
              label={
                <>
                  <T>Run scientific code and inspect results and variables</T>
                </>
              }
            >
              <T>Scientific computing</T>
            </SharedTooltipTrigger>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The file a tab shows, for tabs whose title is that file's name. */
function fileTabPath(surface: RightPanelSurface): string | null {
  if (surface.kind === "file") return surface.attachment ? null : surface.relativePath;
  return surface.kind === "scient" && surface.module === "file" ? surface.path : null;
}

function surfaceTitle(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
  terminalLabelsById: ReadonlyMap<string, string>,
  resolve: MessageResolver = mSource,
): string {
  switch (surface.kind) {
    case "diff":
      return resolve(msg("Diff"));
    case "files":
      return resolve(msg("Files"));
    case "file":
      return surface.relativePath.slice(
        Math.max(surface.relativePath.lastIndexOf("/"), surface.relativePath.lastIndexOf("\\")) + 1,
      );
    case "terminal":
      return (
        terminalLabelsById.get(surface.activeTerminalId) ??
        getTerminalLabel(surface.activeTerminalId, resolve)
      );
    case "pull-request":
      return `#${surface.number}`;
    case "pull-requests":
      return resolve(msg("Linked items"));
    case "subagents":
      return resolve(msg("Subagents"));
    case "issue":
      // A git host numbers its issues; a tracker with keys of its own, such as Linear, names them.
      return /^\d+$/.test(surface.key) ? `#${surface.key}` : surface.key;
    case "scient":
      // SCIENT-FORK: Scient panel titles in the active language.
      return scientRightPanelSurfaceTitle(surface, resolve);

    case "device":
      return surface.title ?? surface.target?.name ?? resolve(msg("Device"));
    case "thread":
      // Until the thread's own title loads.
      return resolve(msg("Thread"));
    case "workflow-run":
      return surface.title;
    case "linked-thread":
      return linkedThreadTitle(surface, resolve(msg`Thread on ${{ label: surface.label }}`));
    case "preview": {
      const snapshot = surface.resourceId ? sessions[surface.resourceId] : null;
      if (!snapshot || snapshot.navStatus._tag === "Idle") return resolve(msg("Browser"));
      if (snapshot.navStatus.title.trim().length > 0) return snapshot.navStatus.title;
      try {
        return new URL(snapshot.navStatus.url).host || resolve(msg("Browser"));
      } catch {
        return resolve(msg("Browser"));
      }
    }
  }
}

function PreviewFavicon({ capturedUrl, url }: { capturedUrl: string | null; url: string | null }) {
  const publicProviderUrl = faviconUrlForOrigin(url, 32);
  return (
    <FaviconImage
      sources={[capturedUrl, publicProviderUrl]}
      fallback={<Globe className="size-3 shrink-0" />}
      // SCIENT-FORK:START — favicons at full 16px in their own shape: no radius
      // clipping or added background, so square and transparent marks stay as
      // the site drew them and read at a glance like other browsers' tabs.
      className="size-4 shrink-0 object-contain"
      // SCIENT-FORK:END
    />
  );
}

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

function previewFaviconOf(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
  desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>,
): { url: string | null; capturedUrl: string | null } {
  const snapshot =
    surface.kind === "preview" && surface.resourceId ? sessions[surface.resourceId] : null;
  const url = !snapshot || snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
  const favicon = snapshot ? (desktopByTabId[snapshot.tabId]?.favicon ?? null) : null;
  const capturedUrl = favicon && url && sameOrigin(favicon.pageUrl, url) ? favicon.dataUrl : null;
  return { url, capturedUrl };
}

// SCIENT-FORK:START — only the built-in Incognito profile is ephemeral; its
// tabs get a text-only hover card and are never captured.
function previewIsIncognitoOf(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
): boolean {
  if (surface.kind !== "preview" || !surface.resourceId) return false;
  return sessions[surface.resourceId]?.profileId === INCOGNITO_BROWSER_PROFILE_ID;
}
// SCIENT-FORK:END

function SurfaceIcon({
  surface,
  previewUrl,
  previewCapturedUrl,
  theme,
  environmentId,
  pullRequestStatusSeed,
  subagentsStatus,
}: {
  surface: RightPanelSurface;
  previewUrl: string | null;
  previewCapturedUrl: string | null;
  theme: "light" | "dark";
  environmentId: EnvironmentId | null;
  pullRequestStatusSeed: PullRequestTabStatusSeed | undefined;
  subagentsStatus?: "approval" | "user_input" | "running" | null | undefined;
}) {
  switch (surface.kind) {
    case "preview":
      return <PreviewFavicon capturedUrl={previewCapturedUrl} url={previewUrl} />;
    case "diff":
      return <FileDiff className="size-3 shrink-0" />;
    case "files":
      // SCIENT-FORK:START — Scient's Files sign, shared with the Files card and the Show files button
      return <ScientFilesIcon className="size-3 shrink-0" />;
    // SCIENT-FORK:END
    case "file":
      return (
        <PierreEntryIcon
          pathValue={surface.relativePath}
          kind="file"
          theme={theme}
          className="size-3"
        />
      );
    case "terminal":
      return <TerminalSquare className="size-3 shrink-0" />;
    case "pull-request":
      return (
        <PullRequestSurfaceIcon
          surface={surface}
          environmentId={environmentId}
          seed={pullRequestStatusSeed}
        />
      );
    case "pull-requests":
      return <PullRequestGlyph.link className="size-3 shrink-0" />;
    case "subagents":
      return (
        <>
          <Bot className="size-3 shrink-0" />
          {subagentsStatus ? (
            <span
              className={cn(
                "absolute -top-0.5 -end-0.5 size-1.5 rounded-full",
                subagentsStatus === "running" ? "bg-muted-foreground" : "bg-info",
              )}
              aria-hidden
            />
          ) : null}
        </>
      );
    case "issue":
      return <IssueSurfaceIcon surface={surface} environmentId={environmentId} />;
    case "scient":
      return <ScientRightPanelSurfaceIcon surface={surface} />;

    case "thread":
      return <SideChatTabIcon environmentId={environmentId} threadId={surface.threadId} />;
    case "linked-thread":
      return <MessagesSquare className="size-3 shrink-0" />;
    case "workflow-run":
      return <WorkflowIcon className="size-3 shrink-0" />;
    case "device":
      return surface.target?.platform === "ios" ? (
        <AppleIcon className="size-3 shrink-0" />
      ) : surface.target?.platform === "android" ? (
        <AndroidIcon className="size-3 shrink-0" />
      ) : (
        <Smartphone className="size-3 shrink-0" />
      );
  }
}

const SIDE_CHAT_STATE_LABELS = {
  "needs approval": msg("needs approval"),
  "needs input": msg("needs input"),
  running: msg({ context: "side chat status" })`running`,
} as const;

/** What a side chat tab's dot shows and its title's accessible name says. */
function sideChatTabState(shell: EnvironmentThreadShell | null) {
  if (shell === null) return null;
  if (shell.hasPendingApprovals || shell.pendingSubagentRequest === "approval") {
    return "needs approval";
  }
  if (shell.hasPendingUserInput || shell.pendingSubagentRequest === "user_input") {
    return "needs input";
  }
  return threadFollowsConnection(shell) || shell.remoteWorking ? "running" : null;
}

const NO_THREAD_SHELL = Atom.make<EnvironmentThreadShell | null>(null);
const selectIsSubagentTab = (shell: EnvironmentThreadShell | null) =>
  shell !== null && shell.lineage.sideChat !== true;
const selectSideChatTabTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null
    ? null
    : shell.lineage.sideChat === true
      ? shell.title
      : formatSubagentDisplayTitle(shell.title);

// Static dots: a side chat or subagent tab can stay open for a whole run.
function SideChatTabIcon(props: { environmentId: EnvironmentId | null; threadId: ThreadId }) {
  const shellAtom =
    props.environmentId === null
      ? NO_THREAD_SHELL
      : environmentThreadShells.quietThreadShellAtom(
          scopeThreadRef(props.environmentId, props.threadId),
        );
  const state = useAtomValue(shellAtom, sideChatTabState);
  const isSubagent = useAtomValue(shellAtom, selectIsSubagentTab);
  const Icon = isSubagent ? Bot : MessagesSquare;
  return (
    <>
      <Icon className="size-3 shrink-0" />
      {state === null ? null : (
        <span
          className={cn(
            "absolute -top-0.5 -end-0.5 size-1.5 rounded-full",
            state === "running" ? "bg-muted-foreground" : "bg-info",
          )}
          aria-hidden
        />
      )}
    </>
  );
}

/** The issue's own state mark, from the detail its panel already reads; a plain dot until then. */
function IssueSurfaceIcon({
  surface,
  environmentId,
}: {
  surface: Extract<RightPanelSurface, { kind: "issue" }>;
  environmentId: EnvironmentId | null;
}) {
  const resolvedEnvironmentId =
    (surface.environmentId as EnvironmentId | undefined) ?? environmentId;
  const detail = useEnvironmentQuery(
    resolvedEnvironmentId === null
      ? null
      : issueEnvironment.detail({
          environmentId: resolvedEnvironmentId,
          input: {
            projectId: surface.projectId as ProjectId,
            tracker: surface.tracker as IssueTrackerKind,
            ...(surface.host ? { host: surface.host } : {}),
            scope: surface.scope,
            key: surface.key,
          },
        }),
  ).data;
  if (detail === null) return <CircleDotIcon className="size-3 shrink-0" />;
  const presentation = issueStatePresentation(detail.state);
  return (
    <presentation.Icon
      role="img"
      aria-label={presentation.label}
      className={cn("size-3 shrink-0", presentation.toneClassName)}
    />
  );
}

function PullRequestSurfaceIcon({
  surface,
  environmentId,
  seed,
}: {
  surface: Extract<RightPanelSurface, { kind: "pull-request" }>;
  environmentId: EnvironmentId | null;
  seed: PullRequestTabStatusSeed | undefined;
}) {
  const m = useMessages();
  const resolvedEnvironmentId =
    (surface.environmentId as EnvironmentId | undefined) ?? environmentId;
  const projects = useProjects();
  const project = projects.find(
    (entry) => entry.environmentId === resolvedEnvironmentId && entry.id === surface.projectId,
  );
  const configs = useServerConfigs();
  const capabilities =
    resolvedEnvironmentId === null
      ? undefined
      : configs.get(resolvedEnvironmentId)?.environment.capabilities;
  const reference = resolvePullRequestReferenceHost(
    {
      projectId: surface.projectId as ProjectId,
      ...(capabilities !== undefined && surface.host ? { host: surface.host } : {}),
      repository: surface.repository,
      number: surface.number,
    },
    capabilities === undefined ? undefined : project?.repositoryIdentity,
  );
  const observationReference = pullRequestObservationReference(
    reference,
    project?.repositoryIdentity,
  );
  const hasLinkedSnapshot = useHasSavedPullRequestSummary(
    resolvedEnvironmentId,
    observationReference,
  );
  useEnvironmentQuery(
    resolvedEnvironmentId === null || capabilities === undefined || hasLinkedSnapshot
      ? null
      : pullRequestEnvironment.detail({
          environmentId: resolvedEnvironmentId,
          input: { ...reference, allowStale: false },
        }),
  );
  const summary = useSharedPullRequestSummary(
    resolvedEnvironmentId,
    capabilities === undefined ? null : reference,
    { restoreDetail: true },
  );
  const status = summary ?? seed ?? null;
  if (status === null) {
    return <PullRequestGlyph.pullRequest className="size-3 shrink-0 text-muted-foreground" />;
  }
  const presentation = resolvePullRequestState(
    {
      state: status.state,
      isDraft: status.isDraft ?? seed?.isDraft ?? false,
    },
    m,
  );
  return <presentation.Icon className={cn("size-3 shrink-0", presentation.toneClassName)} />;
}

function tabSortingStrategy(selectionStart: number, selectionLength: number): SortingStrategy {
  if (selectionLength < 2) return horizontalListSortingStrategy;
  const selectionEnd = selectionStart + selectionLength - 1;
  return (input) => {
    const { activeIndex, overIndex, index, rects } = input;
    if (activeIndex < selectionStart || activeIndex > selectionEnd) {
      return horizontalListSortingStrategy(input);
    }
    const first = rects[selectionStart];
    const last = rects[selectionEnd];
    const second = rects[selectionStart + 1];
    if (!first || !last || !second) return null;
    const stride = last.right - first.left + (second.left - first.right);
    if (index > selectionEnd && index <= overIndex) {
      return { x: -stride, y: 0, scaleX: 1, scaleY: 1 };
    }
    if (index < selectionStart && index >= overIndex) {
      return { x: stride, y: 0, scaleX: 1, scaleY: 1 };
    }
    return null;
  };
}

// `touchNone` keeps the same start distance for a finger as for a mouse.
const TAB_SENSOR_OPTIONS = {
  distance: 6,
  touchNone: true,
  ignoreLoneMove: true,
  commitReleasePosition: true,
  onAttach: () => {},
  onFinish: () => {},
};

function SortableTabList(props: {
  surfaces: readonly RightPanelSurface[];
  selectedIds: readonly string[];
  onClearSelection: () => void;
  onMove: RightPanelTabsProps["onMoveSurfaces"];
  // SCIENT-FORK:START — a tab dropped outside the app window opens in a window of its own
  onOpenInNewWindow: RightPanelTabsProps["onOpenSurfaceInNewWindow"];
  // SCIENT-FORK:END
  children: ReactNode;
}) {
  const sensors = useSensors(useSensor(SidebarPointerSensor, TAB_SENSOR_OPTIONS));
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the document-level pointer sensor can finish after this list unmounts
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const surfaceIds = props.surfaces.map((surface) => surface.id);
  // SCIENT-FORK:START — dnd-kit's sorting reads its items from left to right; right to left the
  // first tab is the rightmost, so it gets the tabs in reverse.
  const sortableIds = useDirection() === "rtl" ? surfaceIds.toReversed() : surfaceIds;
  const { onMove, selectedIds } = props;
  const strategy = tabSortingStrategy(
    sortableIds.findIndex((id) => selectedIds.includes(id)),
    selectedIds.length,
  );
  // SCIENT-FORK:END
  // SCIENT-FORK:START
  const dragOut = useTabDragOut(props.surfaces, props.onOpenInNewWindow);
  // SCIENT-FORK:END
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over) return;
    const activeId = String(active.id);
    const targetId = String(over.id);
    const movingIds = selectedIds.includes(activeId) ? selectedIds : [activeId];
    if (!movingIds.includes(targetId)) onMove?.(movingIds, targetId);
  };
  const dragHandlers = dragOut.handlers(handleDragEnd);
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={TAB_DRAG_MODIFIERS}
      // SCIENT-FORK:START — a drag leaving the window still opens a window of its own.
      {...dragHandlers}
      onDragEnd={(event) => {
        if (mounted.current) dragHandlers.onDragEnd(event);
      }}
      onDragStart={(event) => {
        if (!mounted.current) return;
        dragHandlers.onDragStart(event.activatorEvent);
        if (!selectedIds.includes(String(event.active.id))) props.onClearSelection();
      }}
      // SCIENT-FORK:END
    >
      {/* SCIENT-FORK: sortableIds, see above */}
      <SortableContext items={sortableIds} strategy={strategy}>
        {props.children}
      </SortableContext>
    </DndContext>
  );
}

interface RightPanelTabHandlers {
  onKeepFile: (relativePath: string) => void;
  onActivate: (surface: RightPanelSurface, extendSelection: boolean) => void;
  onClose: (surface: RightPanelSurface) => void;
  onAuxClick: (event: ReactMouseEvent, surface: RightPanelSurface) => void;
  onContextMenu: (event: ReactMouseEvent, surface: RightPanelSurface) => void;
  onStartRename: (surfaceId: string) => void;
  onFinishRename: (surfaceId: string, title: string) => void;
}

// Chromium on Linux only suppresses primary-selection paste when mouseup is cancelled.
function preventTabMiddleButtonDefault(event: ReactMouseEvent) {
  if (event.button !== 1) return;
  event.preventDefault();
}

// Stable handlers and per-tab values let the compiler reuse tabs across parent renders.
function RightPanelTab(
  props: RightPanelTabHandlers & {
    surface: RightPanelSurface;
    dragDisabled: boolean;
    active: boolean;
    selected: boolean;
    tabListRef: RefObject<HTMLDivElement | null>;
    pending: boolean;
    // SCIENT-FORK:START — file persistence attention.
    attention: boolean;
    // SCIENT-FORK:END
    title: string;
    audio: TabAudioState;
    audioRuntimeTabId: string | null;
    previewUrl: string | null;
    previewCapturedUrl: string | null;
    // SCIENT-FORK:START — browser-tab hover card.
    previewThumbnailTabId: string | null;
    previewIncognito: boolean;
    previewNavEpoch: string | null;
    // SCIENT-FORK:END
    theme: "light" | "dark";
    environmentId: EnvironmentId | null;
    pullRequestStatusSeed: PullRequestTabStatusSeed | undefined;
    subagentsStatus?: "approval" | "user_input" | "running" | null | undefined;
    renaming: boolean;
    canRename: boolean;
    ownsDesktopTitleBar: boolean;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const {
    surface,
    audio,
    audioRuntimeTabId,
    onActivate,
    onKeepFile,
    onClose,
    onAuxClick,
    onContextMenu,
    onStartRename,
    onFinishRename,
  } = props;
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: surface.id,
    disabled: props.dragDisabled,
  });
  const translation = CSS.Translate.toString(transform);
  const { tabListRef } = props;
  const groupTranslation = props.selected && isDragging ? translation : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shares the applied drag transform with selected peers before paint, including during autoscroll
  useLayoutEffect(() => {
    if (groupTranslation === undefined) return;
    const strip = tabListRef.current;
    if (!strip) return;
    strip.setAttribute("data-dragging-selection", "");
    strip.style.setProperty("--selected-tab-drag-transform", groupTranslation);
    return () => {
      strip.removeAttribute("data-dragging-selection");
      strip.style.removeProperty("--selected-tab-drag-transform");
    };
  }, [groupTranslation, tabListRef]);
  const sideChatShellAtom =
    surface.kind === "thread" && props.environmentId !== null
      ? environmentThreadShells.quietThreadShellAtom(
          scopeThreadRef(props.environmentId, surface.threadId),
        )
      : NO_THREAD_SHELL;
  const sideChatTitle = useAtomValue(sideChatShellAtom, selectSideChatTabTitle);
  const title = sideChatTitle ?? props.title;
  const sideChatState = useAtomValue(sideChatShellAtom, sideChatTabState);
  const subagentsTabState =
    surface.kind !== "subagents" ||
    props.subagentsStatus === null ||
    props.subagentsStatus === undefined
      ? null
      : props.subagentsStatus === "approval"
        ? "needs approval"
        : props.subagentsStatus === "user_input"
          ? "needs input"
          : "running";
  const tabActivityState = sideChatState ?? subagentsTabState;
  // SCIENT-FORK:START — the tab's title button, shared by the tooltip and the
  // browser-tab hover card below.
  const titleButton = (
    <button
      type="button"
      onDoubleClick={(event) => {
        if (!event.shiftKey && isPreviewFileSurface(surface)) {
          onKeepFile(surface.relativePath);
        }
        if (!event.shiftKey && surface.kind === "device" && props.canRename) {
          onStartRename(surface.id);
        }
      }}
      className="cursor-pointer flex min-w-0 flex-1 items-center before:absolute before:inset-0 before:-z-10 before:rounded-md"
      aria-pressed={props.active || props.selected}
      aria-label={
        props.attention
          ? gt`${{ title }}: changes need attention`
          : tabActivityState === null
            ? undefined
            : gt`${{ title }}, ${{ state: messages(SIDE_CHAT_STATE_LABELS[tabActivityState]) }}`
      }
      onPointerEnter={props.active ? undefined : () => preloadRightPanelSurface(surface.kind)}
      onFocus={props.active ? undefined : () => preloadRightPanelSurface(surface.kind)}
      onClick={(event) => onActivate(surface, event.shiftKey)}
    >
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-start",
          isPreviewFileSurface(surface) && "italic",
        )}
        dir={sideChatTitle === null && surface.kind !== "device" ? "auto" : textDirection(title)}
      >
        {title}
      </span>
      {props.attention ? (
        <TriangleAlert
          className="ms-1 size-3 shrink-0 text-warning dark:text-warning"
          aria-hidden
        />
      ) : null}
    </button>
  );
  // A browser tab explains itself with a hover card (title, site, and — while
  // inactive — a page picture). The card stays mounted across activation so
  // the title button keeps keyboard focus; other tabs keep the title tooltip.
  const titleControl =
    surface.kind === "preview" && props.previewUrl !== null ? (
      <BrowserTabHoverCard
        trigger={titleButton}
        title={title}
        url={props.previewUrl}
        runtimeTabId={props.previewThumbnailTabId}
        incognito={props.previewIncognito}
        active={props.active}
        navEpoch={props.previewNavEpoch}
      />
    ) : (
      <SharedTooltipTrigger
        render={titleButton}
        className="text-start"
        label={
          <span dir={textDirection(title)}>
            {surface.kind === "device" ? (
              <DeviceTabTooltip
                surface={surface}
                environmentId={props.environmentId}
                title={title}
              />
            ) : (
              title
            )}
          </span>
        }
      />
    );
  // SCIENT-FORK:END
  const content = (
    <>
      <PanelTabCloseButton label={gt`Close ${{ title }}`} onClick={() => onClose(surface)}>
        <SurfaceIcon
          surface={surface}
          previewUrl={props.previewUrl}
          previewCapturedUrl={props.previewCapturedUrl}
          theme={props.theme}
          environmentId={props.environmentId}
          pullRequestStatusSeed={props.pullRequestStatusSeed}
          subagentsStatus={props.subagentsStatus}
        />
        {props.pending ? (
          <span
            className="absolute -end-0.5 -bottom-0.5 size-1.5 rounded-full bg-current"
            aria-hidden
          />
        ) : null}
      </PanelTabCloseButton>
      {audio === "none" || !audioRuntimeTabId ? null : (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              className="cursor-pointer flex size-4 shrink-0 items-center justify-center rounded-sm hover:bg-muted"
              aria-label={audio === "muted" ? gt`Unmute ${{ title }}` : gt`Mute ${{ title }}`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                void previewBridge
                  ?.setAudioMuted(audioRuntimeTabId, audio !== "muted")
                  .catch(() => undefined);
              }}
            >
              {audio === "muted" ? (
                <VolumeOffIcon className="size-3" />
              ) : (
                <Volume2Icon className="size-3" />
              )}
            </button>
          }
          label={audio === "muted" ? gt`Unmute tab` : gt`Mute tab`}
        />
      )}
      {props.renaming ? (
        <input
          aria-label={gt`Device tab name`}
          dir={textDirection(title) ?? "auto"}
          className="w-24 min-w-0 rounded-sm bg-background px-1 outline-none ring-1 ring-inset ring-ring"
          defaultValue={title}
          ref={(element) => {
            element?.focus();
            element?.select();
          }}
          onInput={(event) => {
            event.currentTarget.dir = textDirection(event.currentTarget.value) ?? "auto";
          }}
          onBlur={(event) => onFinishRename(surface.id, event.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              event.currentTarget.value = title;
              event.currentTarget.blur();
            }
          }}
        />
      ) : (
        titleControl
      )}
    </>
  );
  return (
    <div
      data-panel-surface={surface.id}
      data-active-tab={props.active}
      dir="auto"
      data-selected-tab={props.selected || undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) onActivate(surface, event.shiftKey);
      }}
      onMouseDown={preventTabMiddleButtonDefault}
      onMouseUp={preventTabMiddleButtonDefault}
      onAuxClick={(event) => onAuxClick(event, surface)}
      onContextMenu={(event) => onContextMenu(event, surface)}
      {...listeners}
      ref={setNodeRef}
      style={{ transform: translation, transition }}
      className={cn(
        "cursor-pointer group/tab relative isolate flex h-6 max-w-36 shrink-0 items-center gap-0.5 rounded-md pe-2 ps-1.5 text-xs",
        // SCIENT-FORK:START — Scient's tab look (scient/rightPanel/tabStrip)
        SCIENT_PANEL_TAB_CLASS,
        // SCIENT-FORK:END
        props.ownsDesktopTitleBar && "[-webkit-app-region:no-drag]",
        props.active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        props.selected &&
          "bg-primary/15 text-foreground ring-1 ring-inset ring-primary/50 hover:bg-primary/20",
        props.selected &&
          !isDragging &&
          "in-data-dragging-selection:relative in-data-dragging-selection:z-10 in-data-dragging-selection:transform-(--selected-tab-drag-transform)! in-data-dragging-selection:transition-none!",
        (props.active || props.selected) &&
          "forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
        isDragging && "relative z-10",
      )}
    >
      {content}
    </div>
  );
}

export function RightPanelTabs({ ref, ...props }: RightPanelTabsProps) {
  const gt = useGT();
  const messages = useMessages();
  const focusedSurface = props.surfaces.find((surface) => surface.id === props.activeSurfaceId);
  const analyticsSurface = props.open === false ? undefined : focusedSurface;
  useScientAnalyticsView(
    analyticsSurface
      ? { name: "panel.viewed", properties: panelViewProperties(analyticsSurface) }
      : null,
    analyticsSurface?.kind === "pull-request" && analyticsSurface.environmentId
      ? (analyticsSurface.environmentId as EnvironmentId)
      : props.environmentId,
    analyticsSurface?.id,
  );
  const ownsDesktopTitleBar = isElectron && props.mode === "inline";
  const browserProfiles = useBrowserDefaults().profiles;
  // SCIENT-FORK:START — the launcher as a New tab, and one for an open, empty panel
  const { activeSurface, activeNewTab, showsLauncher, activeSurfaceKey } = useScientTabStrip(props);
  const emptyLauncher = props.onAddNewTab && props.activeSurfaceId === null;
  // SCIENT-FORK:END
  const { resolvedTheme } = useTheme();
  const tabListRef = useRef<HTMLDivElement>(null);
  // Files with the same name get the folder that tells them apart.
  const fileTitles = fileTabTitles(
    props.surfaces.flatMap((surface) => {
      const path = fileTabPath(surface);
      return path === null ? [] : [path];
    }),
  );
  const addSurfaceTriggerRef = useRef<HTMLButtonElement>(null);
  const [renamingDevice, setRenamingDevice] = useState<string | null>(null);
  const [selection, setSelection] = useState<{
    scope: RightPanelTabsProps["selectionScope"];
    anchorId: string;
    endId: string;
  } | null>(null);
  const [addSurfaceMenuOpen, setAddSurfaceMenuOpen] = useState(false);
  const [collectionsSubmenuOpen, setCollectionsSubmenuOpen] = useState(false);
  const [documentsSubmenuOpen, setDocumentsSubmenuOpen] = useState(false);
  const [tabScrollState, setTabScrollState] = useState({
    hasOverflow: false,
    canScrollLeft: false,
    canScrollRight: false,
  });
  const anchorIndex = selection
    ? props.surfaces.findIndex((surface) => surface.id === selection.anchorId)
    : -1;
  const endIndex = selection
    ? props.surfaces.findIndex((surface) => surface.id === selection.endId)
    : -1;
  const hasSelection =
    selection !== null &&
    props.open !== false &&
    selection.scope === props.selectionScope &&
    selection.anchorId === props.activeSurfaceId &&
    anchorIndex >= 0 &&
    endIndex >= 0;
  if (selection !== null && !hasSelection) setSelection(null);
  const selectedSurfaces = hasSelection
    ? props.surfaces.slice(Math.min(anchorIndex, endIndex), Math.max(anchorIndex, endIndex) + 1)
    : [];
  const selectedIds = selectedSurfaces.map((surface) => surface.id);
  const clearSelection = useStableCallback(() => setSelection(null));
  useImperativeHandle(ref, () => ({
    closeSelectedTabs: () => {
      if (!hasSelection) return false;
      props.onCloseSelectedSurfaces(selectedSurfaces);
      return true;
    },
  }));

  const updateTabScrollState = (viewport: HTMLDivElement, availableWidth: number) => {
    // The arrows take up space in the strip only while the tabs overflow.
    const hasOverflow = viewport.scrollWidth - availableWidth > TAB_SCROLL_EDGE_TOLERANCE;
    // SCIENT-FORK:START — right to left, scrollLeft starts at 0 and goes negative.
    const room = horizontalScrollRoom(viewport);
    const canScrollLeft = hasOverflow && room.left > TAB_SCROLL_EDGE_TOLERANCE;
    const canScrollRight = hasOverflow && room.right > TAB_SCROLL_EDGE_TOLERANCE;
    // SCIENT-FORK:END
    setTabScrollState((current) => {
      if (
        current.hasOverflow === hasOverflow &&
        current.canScrollLeft === canScrollLeft &&
        current.canScrollRight === canScrollRight
      ) {
        return current;
      }
      return { hasOverflow, canScrollLeft, canScrollRight };
    });
  };

  const scrollTabs = (direction: -1 | 1) => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    viewport.scrollBy({
      left: direction * Math.max(120, viewport.clientWidth * 0.75),
      behavior: reduceMotion ? "auto" : "smooth",
    });
  };

  const addSurfaceActions = [
    {
      label: msg("Collections"),
      icon: LayoutGrid,
      shortcut: "S",
      available: Boolean(props.sourcesAvailable || props.onAddPodcast || props.onAddRecordings),
      disabledReason: messages(SURFACE_DISABLED_REASONS.sources),
      onClick: () => setCollectionsSubmenuOpen(true),
    },
    {
      label: msg("Browser"),
      icon: Globe,
      shortcut: "B",
      available: props.browserAvailable,
      disabledReason: messages(SURFACE_DISABLED_REASONS.browser),
      onClick: props.onAddBrowser,
    },
    {
      label: msg("Terminal"),
      icon: TerminalSquare,
      shortcut: "T",
      available: props.terminalAvailable,
      disabledReason: messages(SURFACE_DISABLED_REASONS.terminal),
      onClick: props.onAddTerminal,
    },
    {
      label: msg("Files"),
      icon: Files,
      shortcut: "F",
      available: props.filesAvailable,
      disabledReason: messages(SURFACE_DISABLED_REASONS.files),
      onClick: props.onAddFiles,
    },
    {
      label: msg("Diff"),
      icon: FileDiff,
      shortcut: "D",
      available: props.diffAvailable,
      disabledReason: messages(SURFACE_DISABLED_REASONS.diff),
      onClick: props.onAddDiff,
    },
    {
      label: msg("Pull request"),
      icon: PullRequestGlyph.pullRequest,
      shortcut: "P",
      available: props.pullRequestAvailable,
      disabledReason: messages(SURFACE_DISABLED_REASONS.pullRequest),
      onPreload: preloadPullRequestDetailPanel,
      onClick: props.onAddPullRequest,
    },
    {
      label: msg("Linked items"),
      icon: PullRequestGlyph.link,
      shortcut: "L",
      available: props.pullRequestsAvailable,
      disabledReason: messages(SURFACE_DISABLED_REASONS.pullRequests),
      onPreload: preloadThreadPullRequestsPanel,
      onClick: props.onAddPullRequests,
    },
    {
      label: msg("Device"),
      icon: Smartphone,
      shortcut: "M",
      available: props.deviceAvailable,
      disabledReason: messages(SURFACE_DISABLED_REASONS.device),
      onClick: props.onAddDevice,
    },
    {
      label: msg("Documents"),
      icon: FileText,
      shortcut: "W",
      available: props.documentsAvailable === true && props.onAddDocuments !== undefined,
      disabledReason: messages(SURFACE_DISABLED_REASONS.documents),
      // Its letter opens the format choice; the menu stays open for it.
      onClick: () => setDocumentsSubmenuOpen(true),
      badgeCount: 0,
    },
    ...(props.onAddSubagents
      ? [
          {
            label: msg("Subagents"),
            icon: Bot,
            // SCIENT-FORK:START — A opens Side chat in Scient.
            shortcut: "U",
            // SCIENT-FORK:END
            available: props.subagentsAvailable === true,
            disabledReason: messages(SURFACE_DISABLED_REASONS.subagents),
            onClick: props.onAddSubagents,
          },
        ]
      : []),
    ...(props.onAddSideChat
      ? [
          {
            label: msg("Side chat"),
            icon: MessagesSquare,
            // SCIENT-FORK:START — S opens Collections in Scient.
            shortcut: "A",
            // SCIENT-FORK:END
            available: props.sideChatAvailable === true && !props.sideChatDisabledReason,
            disabledReason:
              props.sideChatDisabledReason ?? messages(SURFACE_DISABLED_REASONS.sideChat),
            onClick: props.onAddSideChat,
          },
        ]
      : []),
  ] as const;
  const canAddSurface = addSurfaceActions.some((action) => action.available);

  if ((props.open === false || !canAddSurface) && addSurfaceMenuOpen) setAddSurfaceMenuOpen(false);

  // The panel is open whenever this button shows, so the label resolves the binding as open.
  const addSurfaceShortcutLabel = shortcutLabelForCommand(props.keybindings, "rightPanel.new", {
    context: { rightPanelOpen: true, terminalFocus: false },
  });

  // The panel's own window: a thread pop-out's panel must not take the main window's keys.
  const view = useOwnerWindow();
  const addSurfaceMenuBlocked = () =>
    !addSurfaceMenuOpen && view.document.querySelector(LAUNCHER_SHORTCUT_BLOCKING_LAYERS) !== null;
  const onNewSurfaceKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (
      resolveShortcutCommand(event, props.keybindings, {
        matchCommand: (candidate) => candidate === "rightPanel.new",
        readContext: () => ({ ...props.getShortcutContext(), rightPanelOpen: true }),
      }) !== "rightPanel.new"
    )
      return;
    if (addSurfaceMenuBlocked()) return;
    event.preventDefault();
    event.stopPropagation();
    // SCIENT-FORK:START
    if (props.onAddNewTab) {
      if (!event.repeat) props.onAddNewTab();
      return;
    }
    // SCIENT-FORK:END
    if (!event.repeat && !addSurfaceMenuOpen) {
      addSurfaceTriggerRef.current?.focus();
      setAddSurfaceMenuOpen(true);
    }
  });
  // Forwarded from a focused browser page. Focusing the trigger here would let ChatView's
  // window-focus handler see a plain button and refocus the composer, closing the menu.
  const onMenuAction = useEffectEvent((action: string) => {
    if (action !== "rightPanel.new" || addSurfaceMenuBlocked()) return;
    // SCIENT-FORK:START — Scient opens a New tab launcher; the menu is not rendered.
    if (props.onAddNewTab) {
      props.onAddNewTab();
      return;
    }
    // SCIENT-FORK:END
    setAddSurfaceMenuOpen(true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes document keydown and the desktop menu action (forwarded from a focused browser page) for the new surface shortcut while the panel is open and can add a surface
  useEffect(() => {
    if (props.open === false || !canAddSurface) return;
    view.document.addEventListener("keydown", onNewSurfaceKeyDown, true);
    // The browser page that forwards the action is in the main window.
    const unsubscribe =
      view === window ? window.desktopBridge?.onMenuAction(onMenuAction) : undefined;
    return () => {
      view.document.removeEventListener("keydown", onNewSurfaceKeyDown, true);
      unsubscribe?.();
    };
  }, [props.open, canAddSurface, view]);

  const extraSessionAction = {
    label: msg("Scientific computing"),
    icon: Sigma,
    shortcut: "C",
    available: props.computeAvailable,
    disabledReason: messages(SURFACE_DISABLED_REASONS.compute),
    onClick: props.onAddCompute,
  } as const;

  const handleAddSurfaceMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const action = surfaceShortcutActionForKey(
      [...addSurfaceActions, extraSessionAction],
      event.nativeEvent,
    );
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action.label !== "Documents" && action.label !== "Collections")
      setAddSurfaceMenuOpen(false);
    action.onClick();
  };

  const handleTabContextMenu = async (event: ReactMouseEvent, surface: RightPanelSurface) => {
    event.preventDefault();
    event.stopPropagation();

    const api = readLocalApi();
    if (!api) return;

    const surfaceIndex = props.surfaces.findIndex((entry) => entry.id === surface.id);
    if (surfaceIndex < 0) return;

    const menuPreviewTabId = previewTabIdOf(surface, props.previewSessions);
    const menuOverlay = menuPreviewTabId ? (props.desktopByTabId[menuPreviewTabId] ?? null) : null;
    const menuMuted = menuOverlay?.audioMuted ?? false;
    const menuFilePath = surface.kind === "file" ? fileSurfacePath(surface) : null;
    const history = useClosedViewStore.getState().entries;
    const shortcut = shortcutLabelForCommand(props.keybindings, "view.reopenClosed");
    const items: readonly ContextMenuItem<TabContextMenuAction>[] = [
      // SCIENT-FORK:START
      ...(props.onOpenSurfaceInNewWindow
        ? ([{ id: "open-in-new-window", label: gt`Open in new window` }] as const)
        : []),
      ...(props.onDuplicateSurface &&
      canDuplicatePanelSurface(surface, { browserAvailable: props.browserAvailable })
        ? ([{ id: "duplicate", label: gt`Duplicate` }] as const)
        : []),
      // SCIENT-FORK:END
      ...((surface.kind === "thread" || surface.kind === "linked-thread") && props.onOpenInMainView
        ? ([{ id: "open-in-main-view", label: gt`Open in main view` }] as const)
        : []),
      ...(isPreviewFileSurface(surface) && props.onKeepFile
        ? ([{ id: "keep-open", label: gt`Keep open` }] as const)
        : []),
      ...(surface.kind === "device" && props.onRenameDevice
        ? ([{ id: "rename", label: gt`Rename` }] as const)
        : []),
      {
        id: "reopen",
        label: gt`Reopen closed tab`,
        ...(shortcut ? { detail: shortcut } : {}),
        disabled: history.length === 0,
      },
      ...(history.length
        ? [
            {
              id: "recent",
              label: gt`Recently closed`,
              children: history.map((entry) => ({
                id: `recent:${entry.id}` as const,
                label:
                  entry.kind === "browser"
                    ? entry.snapshot.navStatus._tag === "Idle"
                      ? gt`Browser`
                      : entry.snapshot.navStatus.title || entry.snapshot.navStatus.url
                    : entry.surface.kind === "file"
                      ? entry.surface.relativePath
                      : surfaceTitle(entry.surface, {}, props.terminalLabelsById, messages),
              })),
            } as const,
          ]
        : []),
      ...buildTabContextMenuItems(
        {
          pathCopyFormats: filePathCopyFormats(menuFilePath),
          // Not gated on audibility: silencing a quiet tab ahead of time is the
          // point, so the item is offered whenever the tab is mutable at all.
          mute:
            surface.kind === "preview"
              ? tabMuteMenuItem(
                  {
                    overlay: menuOverlay,
                    canResolveRuntimeTabId: props.previewRuntimeTabId !== undefined,
                  },
                  messages,
                )
              : null,
          surfaceIndex,
          selected: selectedIds.includes(surface.id),
          surfaceCount: props.surfaces.length,
        },
        messages,
      ),
    ];

    const action = await api.contextMenu.show(
      items,
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (action === "reopen" || action?.startsWith("recent:")) {
      window.dispatchEvent(
        new CustomEvent("scient:reopen-tab", {
          detail: action === "reopen" ? undefined : action.slice(7),
        }),
      );
      return;
    }
    switch (action) {
      case "open-in-main-view":
        if (surface.kind === "thread" || surface.kind === "linked-thread") {
          props.onOpenInMainView?.(surface);
        }
        break;
      case "keep-open":
        if (isPreviewFileSurface(surface)) {
          props.onKeepFile?.(surface.relativePath);
        }
        break;
      // SCIENT-FORK:START
      case "open-in-new-window":
        props.onOpenSurfaceInNewWindow?.(surface);
        break;
      case "duplicate":
        props.onDuplicateSurface?.(surface);
        break;
      // SCIENT-FORK:END
      case "rename":
        if (surface.kind === "device") setRenamingDevice(surface.id);
        break;
      case "copy-relative-path":
        if (menuFilePath) props.onCopyFilePath(menuFilePath, "relative");
        break;
      case "copy-full-path":
        if (menuFilePath) props.onCopyFilePath(menuFilePath, "full");
        break;
      case "toggle-mute": {
        const runtimeTabId =
          menuPreviewTabId && menuOverlay
            ? (props.previewRuntimeTabId?.(menuPreviewTabId) ?? null)
            : null;
        if (runtimeTabId) {
          void previewBridge?.setAudioMuted(runtimeTabId, !menuMuted).catch(() => undefined);
        }
        break;
      }
      case "close":
        props.onCloseSurface(surface);
        break;
      case "close-selected":
        props.onCloseSelectedSurfaces(selectedSurfaces);
        break;
      case "close-others":
        props.onCloseOtherSurfaces(surface);
        break;
      case "close-to-right":
        props.onCloseSurfacesToRight(surface);
        break;
      case "close-all":
        props.onCloseAllSurfaces();
        break;
      case null:
        break;
    }
  };
  const handleTabAuxClick = (event: ReactMouseEvent, surface: RightPanelSurface) => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    props.onCloseSurface(surface);
  };
  const onActivateTab = useStableCallback(
    (surface: RightPanelSurface, extendSelection: boolean) => {
      if (extendSelection && focusedSurface) {
        setSelection(
          surface.id === focusedSurface.id
            ? null
            : { scope: props.selectionScope, anchorId: focusedSurface.id, endId: surface.id },
        );
        return;
      }
      setSelection(null);
      props.onActivate(surface);
    },
  );
  const onCloseTab = useStableCallback(props.onCloseSurface);
  const onKeepFileTab = useStableCallback((relativePath: string) => {
    props.onKeepFile?.(relativePath);
  });
  const onTabAuxClick = useStableCallback(handleTabAuxClick);
  const onTabContextMenu = useStableCallback(
    (event: ReactMouseEvent, surface: RightPanelSurface) => {
      void handleTabContextMenu(event, surface);
    },
  );
  const onStartRenameTab = useStableCallback((surfaceId: string) => setRenamingDevice(surfaceId));
  const onFinishRenameTab = useStableCallback((surfaceId: string, title: string) => {
    props.onRenameDevice?.(surfaceId, title);
    setRenamingDevice(null);
  });

  // A newly active tab, or tabs that start overflowing, can sit outside the scrolled strip.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the active tab DOM node into view after it changes or the tab strip starts overflowing
  useEffect(() => {
    if (!props.activeSurfaceId || !tabScrollState.hasOverflow) return;
    const activeTab = tabListRef.current?.querySelector<HTMLElement>("[data-active-tab='true']");
    activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.activeSurfaceId, tabScrollState.hasOverflow]);

  const attachTabStrip = (strip: HTMLDivElement | null) => {
    const list = strip?.querySelector<HTMLDivElement>("[data-right-panel-tab-list]");
    const viewport = tabScrollViewport(list ?? null);
    if (!strip || !list || !viewport) return;
    tabListRef.current = list;

    const update = () =>
      updateTabScrollState(viewport, props.onAddNewTab ? viewport.clientWidth : strip.clientWidth);
    // Only a vertical mouse wheel is translated. Horizontal input scrolls natively, since
    // consuming it keeps Chromium from starting the gesture scroll that swipe navigation tracks.
    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      let delta = event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
      if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= viewport.clientWidth;

      const previousScrollLeft = viewport.scrollLeft;
      // SCIENT-FORK:START — the wheel moves toward the strip's end, which is left right to left.
      viewport.scrollLeft += viewport.matches(":dir(rtl)") ? -delta : delta;
      // SCIENT-FORK:END
      if (viewport.scrollLeft === previousScrollLeft) return;
      event.preventDefault();
      update();
    };

    const content = viewport.firstElementChild;
    const stopObserving = observeResize(
      content ? [strip, viewport, content] : [strip, viewport],
      update,
    );
    viewport.addEventListener("scroll", update, { passive: true });
    viewport.addEventListener("wheel", handleWheel, { passive: false });
    update();

    return () => {
      tabListRef.current = null;
      stopObserving();
      viewport.removeEventListener("scroll", update);
      viewport.removeEventListener("wheel", handleWheel);
    };
  };

  return (
    <PreviewPanelShell
      workspaceArea
      workspaceFocusKey={`panel:${props.environmentId}:${props.activeSurfaceId ?? "empty"}`}
      workspaceLabel={
        focusedSurface
          ? gt`Workspace panel: ${{
              title: surfaceTitle(
                focusedSurface,
                props.previewSessions,
                props.terminalLabelsById,
                messages,
              ),
            }}`
          : gt`Workspace panel`
      }
      mode={props.mode}
      {...(props.maximized !== undefined ? { maximized: props.maximized } : {})}
      {...(props.open !== undefined ? { open: props.open } : {})}
      {...(props.restoreFocusOnUnmount
        ? { restoreFocusOnUnmount: props.restoreFocusOnUnmount }
        : {})}
      {...(props.widthStorageKey !== undefined ? { widthStorageKey: props.widthStorageKey } : {})}
      {...(props.defaultWidth !== undefined ? { defaultWidth: props.defaultWidth } : {})}
      {...(props.inlineSize ? { inlineSize: props.inlineSize } : {})}
      onMouseDown={preventThumbButtonFocus}
      onMouseUp={(event) =>
        takeThumbButtonNavigation(
          event,
          focusedSurface?.kind === "preview"
            ? (action) => dispatchPreviewAction(action, view)
            : undefined,
        )
      }
    >
      <div
        className={cn(
          "scient-reading-ui flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 ps-2",
          // SCIENT-FORK: the controls' room counts from the window's end edge, past its buttons.
          props.mode === "inline" && !props.layoutControls
            ? "pe-(--workspace-panel-controls-room)"
            : "pe-3",
          ownsDesktopTitleBar && "drag-region",
          ownsDesktopTitleBar &&
            (props.layoutControls
              ? "window-controls-end:pe-(--workspace-native-controls-inset)"
              : "window-controls-end:pe-(--workspace-native-controls-inset-wide)"),
          props.mode === "inline" && props.maximized && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          // SCIENT-FORK:START — a grey tab strip; the open tab rests on its lower edge
          props.onAddNewTab && "bg-sidebar ps-0",
          // SCIENT-FORK:END
        )}
        // SCIENT-FORK:START
        data-scient-tabstrip={
          props.onAddNewTab ? (showsLauncher ? "launcher" : "content") : undefined
        }
        // SCIENT-FORK:END
        data-panel-thread={props.selectionScope}
        data-right-panel-tabbar
      >
        <div ref={attachTabStrip} className="flex h-full min-w-0 flex-1 items-center gap-1">
          <ScrollArea
            radius="none"
            hideScrollbars
            scrollFade
            // SCIENT-FORK:START — with "+" outside it, the list hugs its tabs
            className={cn("min-w-0", props.onAddNewTab ? "h-full w-auto flex-initial" : "flex-1")}
            // SCIENT-FORK:END
            data-drag-region-clipped-no-drag={
              ownsDesktopTitleBar && tabScrollState.hasOverflow ? "" : undefined
            }
            data-right-panel-tab-list
            onKeyDown={(event) => {
              if (!hasSelection || event.key !== "Escape" || event.defaultPrevented) return;
              event.preventDefault();
              event.stopPropagation();
              clearSelection();
            }}
          >
            {/* SCIENT-FORK:START — tabs shrink to fit before anything scrolls, with room
              for the open tab's outward curves */}
            <div
              className={cn(
                props.onAddNewTab
                  ? "flex h-full w-full items-center gap-1 in-data-dragging-selection:overflow-x-clip px-2.5"
                  : "flex h-full w-max min-w-full items-center gap-1 in-data-dragging-selection:overflow-x-clip",
                // Native horizontal panning cancels a finger drag even when there's nothing to scroll.
                props.onMoveSurfaces &&
                  props.surfaces.length > 1 &&
                  !tabScrollState.hasOverflow &&
                  "touch-pan-y touch-pinch-zoom",
              )}
            >
              {/* SCIENT-FORK:END */}
              {/* SCIENT-FORK:START — a tab dropped outside the window opens in a window of its own */}
              <SortableTabList
                key={props.selectionScope}
                surfaces={props.surfaces}
                selectedIds={selectedIds}
                onClearSelection={clearSelection}
                onMove={props.onMoveSurfaces}
                onOpenInNewWindow={props.onOpenSurfaceInNewWindow}
              >
                {/* SCIENT-FORK:END */}
                {props.surfaces.map((surface) => {
                  const previewTabId = previewTabIdOf(surface, props.previewSessions);
                  const favicon = previewFaviconOf(
                    surface,
                    props.previewSessions,
                    props.desktopByTabId,
                  );
                  return (
                    <RightPanelTab
                      key={surface.id}
                      surface={surface}
                      dragDisabled={!props.onMoveSurfaces || renamingDevice === surface.id}
                      active={surface.id === props.activeSurfaceId}
                      selected={selectedIds.includes(surface.id)}
                      tabListRef={tabListRef}
                      pending={props.pendingSurfaceIds.has(surface.id)}
                      // SCIENT-FORK:START — preserve disambiguated file titles and attention across tab extraction.
                      title={
                        fileTitles.get(fileTabPath(surface) ?? "") ??
                        surfaceTitle(
                          surface,
                          props.previewSessions,
                          props.terminalLabelsById,
                          messages,
                        )
                      }
                      attention={
                        surface.id !== props.activeSurfaceId &&
                        (props.attentionSurfaceIds?.has(surface.id) ?? false)
                      }
                      // SCIENT-FORK:END
                      audio={tabAudioState(
                        previewTabId ? (props.desktopByTabId[previewTabId] ?? null) : null,
                      )}
                      audioRuntimeTabId={
                        previewTabId ? (props.previewRuntimeTabId?.(previewTabId) ?? null) : null
                      }
                      previewUrl={favicon.url}
                      previewCapturedUrl={favicon.capturedUrl}
                      // SCIENT-FORK:START — browser-tab hover card.
                      previewThumbnailTabId={
                        previewTabId ? (props.previewRuntimeTabId?.(previewTabId) ?? null) : null
                      }
                      previewIncognito={previewIsIncognitoOf(surface, props.previewSessions)}
                      previewNavEpoch={
                        surface.kind === "preview" && surface.resourceId
                          ? (props.previewSessions[surface.resourceId]?.updatedAt ?? null)
                          : null
                      }
                      // SCIENT-FORK:END
                      theme={resolvedTheme}
                      environmentId={props.environmentId}
                      pullRequestStatusSeed={props.pullRequestStatusSeeds?.[surface.id]}
                      subagentsStatus={props.subagentsStatus}
                      renaming={renamingDevice === surface.id}
                      canRename={props.onRenameDevice !== undefined}
                      ownsDesktopTitleBar={ownsDesktopTitleBar}
                      onActivate={onActivateTab}
                      onKeepFile={onKeepFileTab}
                      onClose={onCloseTab}
                      onAuxClick={onTabAuxClick}
                      onContextMenu={onTabContextMenu}
                      onStartRename={onStartRenameTab}
                      onFinishRename={onFinishRenameTab}
                    />
                  );
                })}
              </SortableTabList>
              {/* SCIENT-FORK:START */}
              {props.open !== false && canAddSurface && !props.onAddNewTab ? (
                /* SCIENT-FORK:END */
                <Menu open={addSurfaceMenuOpen} onOpenChange={setAddSurfaceMenuOpen}>
                  <SharedTooltipTrigger
                    render={
                      <MenuTrigger
                        ref={addSurfaceTriggerRef}
                        render={
                          <Button
                            aria-label={gt`Add panel surface`}
                            className="shrink-0"
                            size="icon-xs"
                            variant="ghost-muted"
                          />
                        }
                      />
                    }
                    label={
                      addSurfaceShortcutLabel
                        ? gt`Add panel surface (${{ shortcut: addSurfaceShortcutLabel }})`
                        : gt`Add panel surface`
                    }
                    side="bottom"
                    disabled={addSurfaceMenuOpen}
                  >
                    <Plus className="size-3.5" />
                  </SharedTooltipTrigger>
                  <MenuPopup
                    align="start"
                    side="bottom"
                    sideOffset={6}
                    onKeyDownCapture={handleAddSurfaceMenuKeyDown}
                  >
                    {addSurfaceActions.map((action) => {
                      const Icon = action.icon;
                      if (action.label === "Browser" && action.available) {
                        return (
                          <MenuSub key={action.label}>
                            <MenuSubTrigger
                              className="[&>svg:last-child]:ms-0"
                              aria-keyshortcuts={action.shortcut}
                              onClick={(event) => {
                                const pointerType =
                                  "pointerType" in event.nativeEvent &&
                                  typeof event.nativeEvent.pointerType === "string"
                                    ? event.nativeEvent.pointerType
                                    : undefined;
                                if (!shouldOpenDefaultBrowserProfileFromMenuClick(pointerType))
                                  return;
                                setAddSurfaceMenuOpen(false);
                                action.onClick();
                              }}
                            >
                              <Icon />
                              {messages(action.label)}
                              <MenuShortcut>{action.shortcut}</MenuShortcut>
                            </MenuSubTrigger>
                            <MenuSubPopup className="max-w-56">
                              {browserProfiles.map((profile) => (
                                <MenuItem
                                  key={profile.id}
                                  onClick={() => props.onAddBrowserInProfile(profile.id)}
                                >
                                  <span
                                    className="min-w-0 truncate"
                                    dir={textDirection(profile.name)}
                                  >
                                    {profile.name}
                                  </span>
                                </MenuItem>
                              ))}
                            </MenuSubPopup>
                          </MenuSub>
                        );
                      }
                      if (
                        (action.label === "Documents" || action.label === "Collections") &&
                        action.available
                      ) {
                        return (
                          <MenuSub
                            key={action.label}
                            open={
                              action.label === "Collections"
                                ? collectionsSubmenuOpen
                                : documentsSubmenuOpen
                            }
                            onOpenChange={
                              action.label === "Collections"
                                ? setCollectionsSubmenuOpen
                                : setDocumentsSubmenuOpen
                            }
                          >
                            <MenuSubTrigger aria-keyshortcuts={action.shortcut}>
                              <Icon />
                              {messages(action.label)}
                              <MenuShortcut>{action.shortcut}</MenuShortcut>
                            </MenuSubTrigger>
                            <MenuSubPopup className="min-w-0">
                              {action.label === "Collections" ? (
                                <CollectionMenuItems
                                  onLibrary={
                                    props.sourcesAvailable ? props.onAddSources : undefined
                                  }
                                  onPodcasts={props.onAddPodcast}
                                  onSessions={props.onAddRecordings}
                                />
                              ) : (
                                <NewDocumentMenuItems
                                  onChoose={(format) => {
                                    setAddSurfaceMenuOpen(false);
                                    props.onAddDocuments?.(format);
                                  }}
                                />
                              )}
                            </MenuSubPopup>
                          </MenuSub>
                        );
                      }
                      return (
                        <SurfaceMenuItem
                          key={action.label}
                          available={action.available}
                          disabledReason={action.disabledReason}
                          shortcut={action.shortcut}
                          {...("onPreload" in action ? { onPreload: action.onPreload } : {})}
                          onClick={action.onClick}
                        >
                          <Icon />
                          {messages(action.label)}
                        </SurfaceMenuItem>
                      );
                    })}
                    <MenuSeparator />
                    <SurfaceMenuItem
                      available={extraSessionAction.available}
                      disabledReason={extraSessionAction.disabledReason}
                      shortcut={extraSessionAction.shortcut}
                      onClick={extraSessionAction.onClick}
                    >
                      <Sigma />
                      <T>Scientific computing</T>
                    </SurfaceMenuItem>
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          </ScrollArea>
          {/* SCIENT-FORK:START — "+" stays in view beside the tabs while they scroll */}
          {props.open !== false && props.onAddNewTab ? (
            <>
              <ScientNewTabButton
                onClick={() => props.onAddNewTab?.()}
                keybindings={props.keybindings}
              />
              {tabScrollState.hasOverflow ? null : <div className="min-w-0 flex-1" />}
            </>
          ) : null}
          {/* SCIENT-FORK:END */}
          {/* SCIENT-FORK:START — one list of every tab instead of scroll arrows */}
          {props.onAddNewTab && tabScrollState.hasOverflow ? (
            <AllTabsMenu
              tabs={props.surfaces}
              activeId={props.activeSurfaceId}
              titleOf={(surface) =>
                fileTitles.get(fileTabPath(surface) ?? "") ??
                surfaceTitle(surface, props.previewSessions, props.terminalLabelsById, messages)
              }
              onSelect={props.onActivate}
              onClose={props.onCloseSurface}
            />
          ) : null}
          {tabScrollState.hasOverflow && !props.onAddNewTab ? (
            /* SCIENT-FORK:END */
            <div
              className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]"
              role="group"
              // SCIENT-FORK:START — "left" and "right" buttons keep their physical order and arrows.
              dir="ltr"
              // SCIENT-FORK:END
              data-panel-tabs-scroll=""
              aria-label={gt`Scroll panel tabs`}
            >
              <SharedTooltipTrigger
                render={
                  <span className="inline-flex">
                    <Button
                      aria-label={gt`Scroll tabs left`}
                      disabled={!tabScrollState.canScrollLeft}
                      onClick={() => scrollTabs(-1)}
                      size="icon-xs"
                      variant="ghost"
                    >
                      <ChevronLeft />
                    </Button>
                  </span>
                }
                label={
                  <>
                    <T>Scroll tabs left</T>
                  </>
                }
              />
              <SharedTooltipTrigger
                render={
                  <span className="inline-flex">
                    <Button
                      aria-label={gt`Scroll tabs right`}
                      disabled={!tabScrollState.canScrollRight}
                      onClick={() => scrollTabs(1)}
                      size="icon-xs"
                      variant="ghost"
                    >
                      <ChevronRight />
                    </Button>
                  </span>
                }
                label={
                  <>
                    <T>Scroll tabs right</T>
                  </>
                }
              />
            </div>
          ) : null}
        </div>
        {/* SCIENT-FORK:START — the file list beside the open tab */}
        {props.open !== false && props.onAddNewTab ? (
          <PanelFilesToggle surface={activeSurface} keybindings={props.keybindings} />
        ) : null}
        {/* SCIENT-FORK:END */}
        {props.layoutControls}
        {ownsDesktopTitleBar ? (
          <span
            aria-hidden
            className="pointer-events-none fixed top-[var(--workspace-controls-top)] end-[var(--workspace-controls-end)] h-[var(--workspace-topbar-height)] w-28 [-webkit-app-region:no-drag]"
          />
        ) : null}
      </div>
      {/* Positioned for the document panels kept behind the selected tab. */}
      {/* SCIENT-FORK:START — lets Scient's stylesheet even out where pages start; the
          opening tag spreads over lines to carry it */}
      <div
        className="relative flex min-h-0 flex-1 flex-col"
        data-right-panel-surface-content
        data-scient-surface={activeSurfaceKey}
      >
        {/* SCIENT-FORK:END */}
        {/* SCIENT-FORK:START — Scient's launcher page, for an empty panel and the New tab */}
        {props.onAddNewTab && showsLauncher ? (
          <ScientSurfaceLauncher
            // The panel's openers and what is available, under the launcher's names.
            {...props}
            {...(activeNewTab ? { onPicked: () => props.onCloseSurface(activeNewTab) } : {})}
          />
        ) : null}
        {/* New tab has no selected tool, but its siblings can hold parked documents. */}
        {emptyLauncher ? null : /* SCIENT-FORK:END */ props.activeSurfaceId === null ? (
          <RightPanelEmptyState
            open={props.open ?? true}
            onAddBrowser={props.onAddBrowser}
            onAddBrowserInProfile={props.onAddBrowserInProfile}
            browserProfiles={browserProfiles}
            onAddTerminal={props.onAddTerminal}
            onAddDiff={props.onAddDiff}
            onAddFiles={props.onAddFiles}
            onAddPullRequest={props.onAddPullRequest}
            onAddPullRequests={props.onAddPullRequests}
            onAddSources={props.onAddSources}
            onAddPodcast={props.onAddPodcast}
            onAddRecordings={props.onAddRecordings}
            onAddDocuments={props.onAddDocuments}
            onAddCompute={props.onAddCompute}

            onAddDevice={props.onAddDevice}
            onAddSubagents={props.onAddSubagents}
            onAddSideChat={props.onAddSideChat}
            browserAvailable={props.browserAvailable}
            terminalAvailable={props.terminalAvailable}
            diffAvailable={props.diffAvailable}
            filesAvailable={props.filesAvailable}
            pullRequestAvailable={props.pullRequestAvailable}
            pullRequestsAvailable={props.pullRequestsAvailable}
            sourcesAvailable={props.sourcesAvailable}
            documentsAvailable={props.documentsAvailable}
            computeAvailable={props.computeAvailable}

            deviceAvailable={props.deviceAvailable}
            subagentsAvailable={props.subagentsAvailable === true}
            sideChatAvailable={props.sideChatAvailable === true}
            sideChatDisabledReason={props.sideChatDisabledReason ?? null}
          />
        ) : (
          props.children
        )}
      </div>
    </PreviewPanelShell>
  );
}

function DeviceTabTooltip(props: {
  surface: Extract<RightPanelSurface, { kind: "device" }>;
  environmentId: EnvironmentId | null;
  title: string;
}) {
  const gt = useGT();
  const target = props.surface.target;
  const { state } = useDeviceState(target ? props.environmentId : null);
  const device = target
    ? state.devices.find((entry) => entry.hostId === target.hostId && entry.id === target.deviceId)
    : undefined;
  const host = target ? state.hosts.find((entry) => entry.id === target.hostId) : undefined;
  return (
    <div className="flex flex-col gap-0.5">
      <span dir={textDirection(props.title)}>{props.title}</span>
      {target ? (
        <span className="text-muted-foreground">
          {host?.label ?? gt`Device host`} ·{" "}
          {device?.version ?? (target.platform === "ios" ? "iOS" : "Android")}
        </span>
      ) : null}
    </div>
  );
}
